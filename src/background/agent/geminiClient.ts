import {
  FunctionCallingConfigMode,
  ThinkingLevel,
  type Part,
  type ThinkingConfig,
} from '@google/genai';
import type {
  ApiKeyConfig,
  GeminiModelId,
  MicroCropResult,
  RpmBucketStatus,
} from '../../shared/types';
import { isFlashLiteModel } from '../../shared/constants';
import { estimateTokens } from '../../shared/tokenEstimator';
import { logger } from '../../shared/logger';
import { buildGenAIClient } from './keyVerifier';
import { JUMAVOY_TOOL_DECLARATIONS } from './toolDeclarations';
import { ratePacer, type RateLimitWaitInfo } from './ratePacer';
import { getAlternateModel } from './modelRouter';

/**
 * Bounds hidden Gemini reasoning tokens so real billed usage stays lean:
 *  - Gemini 3+ models: thinkingLevel = LOW (Gemini 3 rejects legacy numeric thinkingBudget with 400 INVALID_ARGUMENT)
 *  - Gemini 2.5 Flash-Lite: thinkingBudget = 0 (disabled)
 *  - Gemini 2.5 Flash:      thinkingBudget = 256 (compact reasoning)
 */
export function computeThinkingConfig(model: GeminiModelId): ThinkingConfig {
  if (/^gemini-(?:[3-9]|\d{2,})/i.test(model)) {
    return { thinkingLevel: ThinkingLevel.LOW };
  }
  return isFlashLiteModel(model) ? { thinkingBudget: 0 } : { thinkingBudget: 256 };
}

export interface GeminiToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface GeminiTurnRequest {
  config: ApiKeyConfig;
  model: GeminiModelId;
  systemInstruction: string;
  userTurnText: string;
  microCrop?: MicroCropResult | null;
  signal?: AbortSignal;
  exhaustedModels: Set<GeminiModelId>;
  onRateLimitWait?: (info: RateLimitWaitInfo) => void;
}

export interface GeminiTurnResponse {
  modelUsed: GeminiModelId;
  text: string;
  toolCalls: GeminiToolCall[];
  inputTokens: number;
  outputTokens: number;
  thoughtsTokens: number;
  totalTokens: number;
  rpmStatus: RpmBucketStatus;
}

/**
 * Calls Gemini via @google/genai with strict FunctionCallingConfigMode.AUTO,
 * sliding-window RPM pacing, HTTP 429 Retry-After backoff, and cross-model fallback.
 */
export async function invokeGeminiTurn(req: GeminiTurnRequest): Promise<GeminiTurnResponse> {
  const resolvedProvider = req.config.resolvedProvider ?? 'gemini-dev';
  const client = buildGenAIClient(req.config.apiKey, resolvedProvider, req.config.customBaseUrl);

  let activeModel: GeminiModelId = req.model;
  let attempt = 0;
  let omitThinkingConfig = false;

  while (true) {
    if (req.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const rpmStatus = await ratePacer.acquireSlot(activeModel, req.signal, req.onRateLimitWait);

    const parts: Part[] = [{ text: req.userTurnText }];
    if (req.microCrop?.success && req.microCrop.base64Data) {
      parts.push({
        inlineData: {
          mimeType: 'image/webp',
          data: req.microCrop.base64Data,
        },
      });
    }

    try {
      const response = await client.models.generateContent({
        model: activeModel,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction: req.systemInstruction,
          temperature: 0.1,
          maxOutputTokens: 1024,
          ...(omitThinkingConfig ? {} : { thinkingConfig: computeThinkingConfig(activeModel) }),
          tools: [{ functionDeclarations: JUMAVOY_TOOL_DECLARATIONS }],
          toolConfig: {
            functionCallingConfig: {
              mode: FunctionCallingConfigMode.AUTO,
            },
          },
        },
      });

      const toolCalls: GeminiToolCall[] = [];
      const rawCalls = response.functionCalls ?? [];
      for (const call of rawCalls) {
        if (call.name) {
          toolCalls.push({
            name: call.name,
            args: (call.args ?? {}) as Record<string, unknown>,
          });
        }
      }

      const text = response.text ?? '';
      const usage = response.usageMetadata;
      const inputTokens =
        usage?.promptTokenCount ??
        estimateTokens(req.systemInstruction) +
          estimateTokens(req.userTurnText) +
          (req.microCrop?.estimatedTokens ?? 0);
      const outputTokens =
        usage?.candidatesTokenCount ??
        estimateTokens(text + JSON.stringify(toolCalls));
      const thoughtsTokens = usage?.thoughtsTokenCount ?? 0;
      const sumTokens = inputTokens + outputTokens + thoughtsTokens;
      const totalTokens = Math.max(usage?.totalTokenCount ?? 0, sumTokens);

      return {
        modelUsed: activeModel,
        text,
        toolCalls,
        inputTokens,
        outputTokens,
        thoughtsTokens,
        totalTokens,
        rpmStatus,
      };
    } catch (err) {
      if (req.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw err;
      }

      const directive = ratePacer.computeRetryDirective(err, attempt);
      const errMsg = err instanceof Error ? err.message : String(err ?? '');
      const isInvalidArg = /400|INVALID_ARGUMENT/i.test(errMsg);

      if (isInvalidArg && !omitThinkingConfig) {
        logger.warn(
          'Gemini',
          `${activeModel} rejected thinkingConfig (400 INVALID_ARGUMENT); retrying without thinkingConfig.`
        );
        omitThinkingConfig = true;
        continue;
      }

      const isModel404 =
        /404|not found|no longer available/i.test(errMsg);

      const resolvedLite = req.config.resolvedFlashLiteModel;
      const resolvedFlash = req.config.resolvedFlashModel;

      if (isModel404) {
        req.exhaustedModels.add(activeModel);
        const alt = getAlternateModel(activeModel, resolvedLite, resolvedFlash);
        if (!req.exhaustedModels.has(alt)) {
          logger.warn('Gemini', `${activeModel} unavailable (404); switching to ${alt}.`);
          activeModel = alt;
          attempt = 0;
          continue;
        }
      }

      if (directive.isDailyQuotaExhausted) {
        req.exhaustedModels.add(activeModel);
        const alt = getAlternateModel(activeModel, resolvedLite, resolvedFlash);
        if (!req.exhaustedModels.has(alt)) {
          logger.warn('Gemini', `${activeModel} daily quota reached; switching to ${alt}.`);
          activeModel = alt;
          attempt = 0;
          continue;
        }
        throw new Error(
          'Daily Free-Tier quota exhausted on both Gemini Flash and Flash-Lite. Try again after quota reset or switch to a billing-enabled key.'
        );
      }

      if (directive.shouldRetry) {
        if (directive.suggestAlternateModel && !req.microCrop?.success) {
          const alt = getAlternateModel(activeModel, resolvedLite, resolvedFlash);
          if (!req.exhaustedModels.has(alt)) {
            logger.info('Gemini', `Rate limited on ${activeModel}; degrading turn to ${alt}.`);
            activeModel = alt;
          }
        }
        await ratePacer.waitForBackoff(
          activeModel,
          directive.waitMs,
          req.signal,
          req.onRateLimitWait
        );
        attempt++;
        continue;
      }

      throw err;
    }
  }
}
