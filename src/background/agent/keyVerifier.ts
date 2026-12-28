import { GoogleGenAI } from '@google/genai';
import type {
  ApiKeyConfig,
  GeminiModelId,
  KeyVerificationResult,
  ResolvedGeminiProvider,
} from '../../shared/types';
import {
  DEFAULT_FLASH_LITE_MODEL,
  FLASH_LITE_MODEL_CANDIDATES,
  FLASH_MODEL_CANDIDATES,
  isFlashLiteModel,
} from '../../shared/constants';
import { extractHttpStatus } from './ratePacer';

export type VerifyKeyInput = Omit<
  ApiKeyConfig,
  'isVerified' | 'resolvedProvider' | 'verifiedAt'
>;

export interface ProbeModelsOutcome {
  flashLiteModel: GeminiModelId;
  flashModel?: GeminiModelId;
}

export type ProbeFn = (
  apiKey: string,
  provider: ResolvedGeminiProvider,
  customBaseUrl?: string
) => Promise<ProbeModelsOutcome | void>;

function normalizeModelName(name: string): string {
  return name.replace(/^models\//i, '').trim();
}

function isModelUnavailableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const status = extractHttpStatus(err, msg);
  return (
    status === 404 ||
    /not found|no longer available|not supported for generateContent|deprecated/i.test(msg)
  );
}

async function discoverCandidateModels(client: GoogleGenAI): Promise<{
  liteCandidates: string[];
  flashCandidates: string[];
}> {
  const discoveredLite: string[] = [];
  const discoveredFlash: string[] = [];

  try {
    const pager = await client.models.list({ config: { pageSize: 100 } });
    const names: string[] = [];
    for await (const m of pager) {
      if (!m?.name) continue;
      const supported = m.supportedActions ?? [];
      if (
        supported.length > 0 &&
        !supported.some((a) => a.toLowerCase().includes('generatecontent'))
      ) {
        continue;
      }
      const id = normalizeModelName(m.name);
      if (
        /^gemini-/i.test(id) &&
        /flash/i.test(id) &&
        !/tts|image|audio|embedding|live|robotics|computer-use|exp-image/i.test(id)
      ) {
        names.push(id);
      }
    }

    // Prefer newer major/minor versions first (e.g. 3.5 > 3.1 > 3 > 2.5)
    names.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

    for (const id of names) {
      if (/lite/i.test(id)) {
        discoveredLite.push(id);
      } else {
        discoveredFlash.push(id);
      }
    }
  } catch {
    // Some endpoints (Vertex Express or proxies) may not expose models.list(); fall back to static list
  }

  const dedupe = (arr: readonly string[]) => Array.from(new Set(arr));
  return {
    liteCandidates: dedupe([...discoveredLite, ...FLASH_LITE_MODEL_CANDIDATES]),
    flashCandidates: dedupe([...discoveredFlash, ...FLASH_MODEL_CANDIDATES]),
  };
}

async function defaultProbe(
  apiKey: string,
  provider: ResolvedGeminiProvider,
  customBaseUrl?: string
): Promise<ProbeModelsOutcome> {
  const client = buildGenAIClient(apiKey, provider, customBaseUrl);
  const { liteCandidates, flashCandidates } = await discoverCandidateModels(client);

  let workingPrimary: string | null = null;
  let lastError: unknown = null;

  for (const candidate of liteCandidates) {
    try {
      await client.models.generateContent({
        model: candidate,
        contents: 'ping',
        config: {
          maxOutputTokens: 1,
          temperature: 0,
        },
      });
      workingPrimary = candidate;
      break;
    } catch (err) {
      lastError = err;
      // If model is deprecated/404 for this account, try next candidate
      if (isModelUnavailableError(err)) {
        continue;
      }
      // Auth (400/401/403), 429 (valid key, quota full), or network errors stop immediately
      throw err;
    }
  }

  if (!workingPrimary) {
    throw lastError ?? new Error('No supported Gemini Flash model is available for this API key.');
  }

  // Pick a companion non-Lite Flash model for planning, recovery, vision, and quizzes.
  // Never assign a Lite model to the Flash slot; leave undefined if no non-Lite Flash model works.
  let workingFlash: GeminiModelId | undefined = !isFlashLiteModel(workingPrimary)
    ? workingPrimary
    : undefined;
  if (!workingFlash) {
    for (const candidate of flashCandidates) {
      if (isFlashLiteModel(candidate)) continue;
      try {
        await client.models.generateContent({
          model: candidate,
          contents: 'ping',
          config: {
            maxOutputTokens: 1,
            temperature: 0,
          },
        });
        workingFlash = candidate;
        break;
      } catch (err) {
        if (isModelUnavailableError(err)) {
          continue;
        }
        // On 429 for Flash, still accept it if it authenticated; otherwise leave Flash undefined
        const rawMsg = err instanceof Error ? err.message : String(err ?? '');
        const status = extractHttpStatus(err, rawMsg);
        if (status === 429 || /RESOURCE_EXHAUSTED|429/i.test(rawMsg)) {
          workingFlash = candidate;
        }
        break;
      }
    }
  }

  return {
    flashLiteModel: workingPrimary,
    flashModel: workingFlash,
  };
}

export function buildGenAIClient(
  apiKey: string,
  provider: ResolvedGeminiProvider,
  customBaseUrl?: string
): GoogleGenAI {
  if (provider === 'vertex-express') {
    return new GoogleGenAI({
      vertexai: true,
      apiKey,
    });
  }
  if (provider === 'custom' && customBaseUrl && customBaseUrl.trim().length > 0) {
    return new GoogleGenAI({
      apiKey,
      httpOptions: {
        baseUrl: customBaseUrl.trim().replace(/\/+$/, ''),
      },
    });
  }
  return new GoogleGenAI({ apiKey });
}

/**
 * Verifies AIza... and AQ.... keys with zero brittle prefix rejection.
 * In 'auto' mode, probes Gemini Developer API first and automatically falls back
 * to Vertex AI Express when an AQ.... key returns 401/403.
 */
export async function verifyGeminiApiKey(
  input: VerifyKeyInput,
  probeFn: ProbeFn = defaultProbe
): Promise<KeyVerificationResult> {
  const trimmedKey = (input.apiKey ?? '').trim();
  if (trimmedKey.length < 20) {
    return {
      valid: false,
      message: 'API key looks too short. Paste your full Gemini API key (AIza... or AQ....).',
      errorCode: 'KEY_TOO_SHORT',
    };
  }

  if (input.providerMode === 'custom') {
    const baseUrl = (input.customBaseUrl ?? '').trim();
    if (!/^https?:\/\/.+/i.test(baseUrl)) {
      return {
        valid: false,
        message: 'Enter a valid Custom Base URL starting with https://.',
        errorCode: 'INVALID_BASE_URL',
      };
    }
    return runSingleProbe(trimmedKey, 'custom', baseUrl, probeFn);
  }

  if (input.providerMode === 'gemini-dev') {
    return runSingleProbe(trimmedKey, 'gemini-dev', undefined, probeFn);
  }

  if (input.providerMode === 'vertex-express') {
    return runSingleProbe(trimmedKey, 'vertex-express', undefined, probeFn);
  }

  // Auto mode (default): probe Gemini Developer API first
  const devResult = await runSingleProbe(trimmedKey, 'gemini-dev', undefined, probeFn);
  if (devResult.valid) {
    return devResult;
  }

  // Auto-probe Vertex AI Express if key starts with AQ. and Developer API returned auth/permission error
  if (
    trimmedKey.startsWith('AQ.') &&
    (devResult.errorCode === '401' ||
      devResult.errorCode === '403' ||
      devResult.errorCode === '400')
  ) {
    const vertexResult = await runSingleProbe(trimmedKey, 'vertex-express', undefined, probeFn);
    if (vertexResult.valid) {
      return vertexResult;
    }
  }

  return devResult;
}

async function runSingleProbe(
  apiKey: string,
  provider: ResolvedGeminiProvider,
  customBaseUrl: string | undefined,
  probeFn: ProbeFn
): Promise<KeyVerificationResult> {
  const providerLabel =
    provider === 'vertex-express'
      ? 'Vertex AI Express'
      : provider === 'custom'
        ? 'Custom Endpoint'
        : 'Gemini AI Studio';

  try {
    const probed = await probeFn(apiKey, provider, customBaseUrl);
    const resolvedFlashLiteModel = probed?.flashLiteModel ?? DEFAULT_FLASH_LITE_MODEL;
    const rawFlash = probed?.flashModel;
    const resolvedFlashModel =
      rawFlash && !isFlashLiteModel(rawFlash) ? rawFlash : undefined;
    const modelSummary = resolvedFlashModel
      ? `${resolvedFlashLiteModel} + ${resolvedFlashModel}`
      : `${resolvedFlashLiteModel}`;
    return {
      valid: true,
      resolvedProvider: provider,
      resolvedFlashLiteModel,
      resolvedFlashModel,
      message: `Connected · ${providerLabel} (${modelSummary})`,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err ?? '');
    const status = extractHttpStatus(err, rawMsg);

    // 429 means the key authenticated cleanly, just currently at Free-Tier quota
    if (status === 429 || /RESOURCE_EXHAUSTED|429/i.test(rawMsg)) {
      return {
        valid: true,
        resolvedProvider: provider,
        resolvedFlashLiteModel: DEFAULT_FLASH_LITE_MODEL,
        resolvedFlashModel: undefined,
        rateLimited: true,
        message: `Key verified (${providerLabel}). Free-Tier quota is temporarily full — Jumavoy will pace requests automatically.`,
        errorCode: '429',
      };
    }

    if (status === 400 || /API_KEY_INVALID/i.test(rawMsg)) {
      return {
        valid: false,
        message:
          'API key not recognized. Check for extra spaces or generate a new key in Google AI Studio.',
        errorCode: String(status ?? '400'),
      };
    }

    if (status === 401 || status === 403 || /PERMISSION_DENIED|UNAUTHENTICATED/i.test(rawMsg)) {
      return {
        valid: false,
        message:
          'Key lacks Gemini API access. Enable the Generative Language API or choose Vertex AI Express in Advanced Endpoint.',
        errorCode: String(status ?? '403'),
      };
    }

    if (/failed to fetch|networkerror|enotfound|cors/i.test(rawMsg)) {
      return {
        valid: false,
        message: 'Network error reaching Google APIs. Check your internet connection and retry.',
        errorCode: 'NETWORK_ERROR',
      };
    }

    return {
      valid: false,
      message: `Verification failed: ${rawMsg.slice(0, 300)}`,
      errorCode: status ? String(status) : 'UNKNOWN',
    };
  }
}
