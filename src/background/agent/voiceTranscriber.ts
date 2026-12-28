import type { Part } from '@google/genai';
import type {
  ApiKeyConfig,
  GeminiModelId,
  VoiceSummaryResult,
  VoiceTranscribeRequest,
} from '../../shared/types';
import { DEFAULT_FLASH_LITE_MODEL } from '../../shared/constants';
import { estimateTokens } from '../../shared/tokenEstimator';
import { logger } from '../../shared/logger';
import { buildGenAIClient } from './keyVerifier';
import { computeThinkingConfig } from './geminiClient';

export interface ParsedVoiceSummary {
  transcript: string;
  mainPoints: string[];
  actionPrompt: string;
}

export interface VoiceGenerateInput {
  model: GeminiModelId;
  parts: Part[];
  thinkingBudget: number;
  responseMimeType: 'application/json';
}

export interface VoiceGenerateOutput {
  text: string;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
}

export type VoiceGenerateFn = (input: VoiceGenerateInput) => Promise<VoiceGenerateOutput>;

const VOICE_SUMMARIZER_PROMPT = `Transcribe the user's spoken browser task accurately and distill it into structured JSON.
Return ONLY valid JSON with this exact schema:
{
  "transcript": "verbatim speech-to-text preserving exact names, emails, phone numbers, URLs, and handles",
  "mainPoints": ["2 to 5 concise bulleted objectives or constraints"],
  "actionPrompt": "clean, direct, ready-to-run task instruction for the browser automation agent"
}
Do not wrap in markdown fences. Do not add extra keys.`;

function stripDataUrlPrefix(base64: string): string {
  const trimmed = base64.trim();
  const commaIdx = trimmed.indexOf(',');
  if (trimmed.startsWith('data:') && commaIdx !== -1) {
    return trimmed.slice(commaIdx + 1).trim();
  }
  return trimmed;
}

function normalizePoints(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const points: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.replace(/^[-•*\d.)\s]+/, '').trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    points.push(cleaned);
    if (points.length >= 5) break;
  }
  return points;
}

function deriveMainPointsFromText(text: string): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const segments = cleaned
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[-•*\d.)\s]+/, '').trim())
    .filter((s) => s.length >= 3);
  if (segments.length === 0) return [cleaned];
  return segments.slice(0, 5);
}

function extractJsonCandidate(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

/**
 * Pure unit-testable parser for Gemini's structured voice transcription JSON.
 * Handles raw JSON, markdown-fenced JSON, snake_case aliases, and plain-text fallbacks.
 */
export function parseVoiceSummaryJson(
  rawText: string,
  fallbackTranscript = ''
): ParsedVoiceSummary {
  const fallback = fallbackTranscript.trim();
  const trimmedRaw = (rawText ?? '').trim();

  if (trimmedRaw) {
    const candidate = extractJsonCandidate(trimmedRaw);
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rawTranscript =
          typeof parsed.transcript === 'string' ? parsed.transcript.trim() : '';
        const rawAction =
          typeof parsed.actionPrompt === 'string'
            ? parsed.actionPrompt.trim()
            : typeof parsed.action_prompt === 'string'
              ? parsed.action_prompt.trim()
              : '';
        const rawPoints = normalizePoints(parsed.mainPoints ?? parsed.main_points);

        const transcript = rawTranscript || fallback || rawAction;
        const actionPrompt = rawAction || transcript || rawPoints.join('; ');
        const mainPoints =
          rawPoints.length > 0 ? rawPoints : deriveMainPointsFromText(transcript || actionPrompt);

        return {
          transcript,
          mainPoints,
          actionPrompt,
        };
      }
    } catch {
      // Fall through to plain-text recovery below
    }
  }

  // Fallback when response is plain text or empty
  const plain = trimmedRaw.replace(/^```(?:json)?|```$/gi, '').trim() || fallback;
  return {
    transcript: plain,
    mainPoints: deriveMainPointsFromText(plain),
    actionPrompt: plain,
  };
}

/**
 * Transcribes compact Opus audio (32 tokens/sec on Gemini Flash-Lite) with thinkingBudget: 0
 * and distills it into { transcript, mainPoints, actionPrompt }.
 * Gracefully falls back to interimTranscript if audioBase64 is empty.
 */
export async function transcribeAndSummarizeVoice(
  config: ApiKeyConfig,
  req: VoiceTranscribeRequest,
  generateFn?: VoiceGenerateFn
): Promise<VoiceSummaryResult> {
  const interim = (req.interimTranscript ?? '').trim();
  const cleanAudio = stripDataUrlPrefix(req.audioBase64 ?? '');
  const hasAudio = cleanAudio.length > 0;

  if (!hasAudio && !interim) {
    return {
      success: false,
      transcript: '',
      mainPoints: [],
      actionPrompt: '',
      tokensUsed: 0,
      error: 'No audio or speech transcript was captured.',
    };
  }

  if (!generateFn && (!config.apiKey || !config.isVerified)) {
    if (interim) {
      const fallbackParsed = parseVoiceSummaryJson('', interim);
      return {
        success: true,
        ...fallbackParsed,
        tokensUsed: 0,
      };
    }
    return {
      success: false,
      transcript: '',
      mainPoints: [],
      actionPrompt: '',
      tokensUsed: 0,
      error: 'Connect and verify your Gemini API key before transcribing voice input.',
    };
  }

  const model: GeminiModelId = config.resolvedFlashLiteModel || DEFAULT_FLASH_LITE_MODEL;
  const mimeType = req.mimeType?.trim() || 'audio/webm;codecs=opus';

  const parts: Part[] = [];
  if (hasAudio) {
    parts.push({
      inlineData: {
        mimeType,
        data: cleanAudio,
      },
    });
    const promptWithHint = interim
      ? `${VOICE_SUMMARIZER_PROMPT}\n\nOptional live draft hint (verify against audio): ${interim}`
      : VOICE_SUMMARIZER_PROMPT;
    parts.push({ text: promptWithHint });
  } else {
    parts.push({
      text: `${VOICE_SUMMARIZER_PROMPT}\n\nSpoken transcript to clean and summarize:\n${interim}`,
    });
  }

  const runGenerate: VoiceGenerateFn =
    generateFn ??
    (async (input) => {
      const resolvedProvider = config.resolvedProvider ?? 'gemini-dev';
      const client = buildGenAIClient(config.apiKey, resolvedProvider, config.customBaseUrl);
      const callWithConfig = async (useThinking: boolean) =>
        client.models.generateContent({
          model: input.model,
          contents: [{ role: 'user', parts: input.parts }],
          config: {
            temperature: 0.1,
            maxOutputTokens: 768,
            ...(useThinking ? { thinkingConfig: computeThinkingConfig(input.model) } : {}),
            responseMimeType: input.responseMimeType,
          },
        });

      let response;
      try {
        response = await callWithConfig(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (/400|INVALID_ARGUMENT/i.test(msg)) {
          response = await callWithConfig(false);
        } else {
          throw err;
        }
      }
      return {
        text: response.text ?? '',
        usageMetadata: response.usageMetadata,
      };
    });

  try {
    const result = await runGenerate({
      model,
      parts,
      thinkingBudget: 0,
      responseMimeType: 'application/json',
    });

    const parsed = parseVoiceSummaryJson(result.text, interim);
    const usage = result.usageMetadata;
    const sumFromUsage =
      (usage?.promptTokenCount ?? 0) +
      (usage?.candidatesTokenCount ?? 0) +
      (usage?.thoughtsTokenCount ?? 0);
    const reportedTotal = Math.max(usage?.totalTokenCount ?? 0, sumFromUsage);

    const estimatedAudioTokens = hasAudio ? Math.ceil(Math.max(1, req.durationSec || 1) * 32) : 0;
    const fallbackTokens =
      estimatedAudioTokens +
      estimateTokens(VOICE_SUMMARIZER_PROMPT) +
      estimateTokens(interim) +
      estimateTokens(result.text);

    const tokensUsed = reportedTotal > 0 ? reportedTotal : fallbackTokens;

    return {
      success: true,
      transcript: parsed.transcript,
      mainPoints: parsed.mainPoints,
      actionPrompt: parsed.actionPrompt,
      tokensUsed,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err ?? 'Voice transcription failed');
    logger.warn('Voice', 'Voice transcription failed', err);
    if (interim) {
      const fallbackParsed = parseVoiceSummaryJson('', interim);
      return {
        success: true,
        ...fallbackParsed,
        tokensUsed: 0,
        error: `Used live transcript fallback (${errMsg})`,
      };
    }
    return {
      success: false,
      transcript: '',
      mainPoints: [],
      actionPrompt: '',
      tokensUsed: 0,
      error: errMsg,
    };
  }
}
