import { describe, expect, it, vi } from 'vitest';
import { ThinkingLevel } from '@google/genai';
import { computeThinkingConfig } from '../src/background/agent/geminiClient';
import {
  parseVoiceSummaryJson,
  transcribeAndSummarizeVoice,
  type VoiceGenerateInput,
} from '../src/background/agent/voiceTranscriber';
import {
  DEFAULT_API_CONFIG,
  getTokenUsageBarState,
  TOKEN_BAR_COLORS,
} from '../src/shared/constants';
import { formatTokenCount } from '../src/sidepanel/components/TokenUsageBar';
import type { ApiKeyConfig } from '../src/shared/types';

describe('Gate 4, Gate 5 & Gate 6: ThinkingConfig, Token Usage Bar & Voice-to-Task Pipeline', () => {
  it('computes Gemini-version-aware thinkingConfig (thinkingLevel LOW on Gemini 3+, thinkingBudget 0/256 on 2.5)', () => {
    expect(computeThinkingConfig('gemini-3.1-flash-lite-preview')).toEqual({
      thinkingLevel: ThinkingLevel.LOW,
    });
    expect(computeThinkingConfig('gemini-3-flash-preview')).toEqual({
      thinkingLevel: ThinkingLevel.LOW,
    });
    expect(computeThinkingConfig('gemini-2.5-flash-lite')).toEqual({
      thinkingBudget: 0,
    });
    expect(computeThinkingConfig('gemini-2.5-flash')).toEqual({
      thinkingBudget: 256,
    });
  });

  it('evaluates Color-Coded Token Usage Bar thresholds across Green (0-50%), Yellow (50-80%), and Red (>80%)', () => {
    const cap = 50_000;

    // Green zone: 0%, 25%, 50% -> #2E7D5B
    for (const [used, expectedPct] of [
      [0, 0],
      [12_500, 25],
      [25_000, 50],
    ] as const) {
      const st = getTokenUsageBarState(used, cap);
      expect(st.zone).toBe('green');
      expect(st.colorHex).toBe('#2E7D5B');
      expect(st.colorHex).toBe(TOKEN_BAR_COLORS.green);
      expect(st.percent).toBe(expectedPct);
      expect(st.clampedPercent).toBe(expectedPct);
    }

    // Yellow zone: 50.1%, 65%, 80% -> #C98A24
    for (const [used, expectedPct] of [
      [25_050, 50.1],
      [32_500, 65],
      [40_000, 80],
    ] as const) {
      const st = getTokenUsageBarState(used, cap);
      expect(st.zone).toBe('yellow');
      expect(st.colorHex).toBe('#C98A24');
      expect(st.colorHex).toBe(TOKEN_BAR_COLORS.yellow);
      expect(st.percent).toBe(expectedPct);
      expect(st.clampedPercent).toBe(expectedPct);
    }

    // Red zone: 80.1%, 100%, 120% (clamped to 100%) -> #C23B3B
    for (const [used, expectedPct, expectedClamped] of [
      [40_050, 80.1, 80.1],
      [50_000, 100, 100],
      [60_000, 120, 100],
    ] as const) {
      const st = getTokenUsageBarState(used, cap);
      expect(st.zone).toBe('red');
      expect(st.colorHex).toBe('#C23B3B');
      expect(st.colorHex).toBe(TOKEN_BAR_COLORS.red);
      expect(st.percent).toBe(expectedPct);
      expect(st.clampedPercent).toBeCloseTo(expectedClamped, 5);
    }

    // Compact number formatting helper
    expect(formatTokenCount(0)).toBe('0');
    expect(formatTokenCount(842)).toBe('842');
    expect(formatTokenCount(1500)).toBe('1.5k');
    expect(formatTokenCount(50_000)).toBe('50k');
    expect(formatTokenCount(1_250_000)).toBe('1.3M');
  });

  it('parses raw JSON, markdown-fenced JSON, multilingual entities, and plain-text fallbacks in parseVoiceSummaryJson', () => {
    // 1. Raw JSON preserving multilingual names, emails, and synthetic phone numbers
    const rawJson = JSON.stringify({
      transcript:
        'Fill the registration form for José García and Alisher Navoiy using jane.doe@example.com and phone +1 555-014-7788.',
      mainPoints: [
        '- Fill registration form for José García and Alisher Navoiy',
        '2. Use email jane.doe@example.com',
        '• Enter phone number +1 555-014-7788',
      ],
      actionPrompt:
        'Fill the registration form with name José García (co-applicant Alisher Navoiy), email jane.doe@example.com, and phone +1 555-014-7788.',
    });

    const parsedRaw = parseVoiceSummaryJson(rawJson);
    expect(parsedRaw.transcript).toContain('José García');
    expect(parsedRaw.transcript).toContain('Alisher Navoiy');
    expect(parsedRaw.transcript).toContain('jane.doe@example.com');
    expect(parsedRaw.transcript).toContain('+1 555-014-7788');
    expect(parsedRaw.mainPoints).toEqual([
      'Fill registration form for José García and Alisher Navoiy',
      'Use email jane.doe@example.com',
      'Enter phone number +1 555-014-7788',
    ]);
    expect(parsedRaw.actionPrompt).toContain('jane.doe@example.com');

    // 2. Markdown-fenced JSON with snake_case keys & duplicate bullet pruning
    const fencedJson = [
      '```json',
      JSON.stringify({
        transcript: 'Open Module 3 and complete the quiz.',
        main_points: ['Open Module 3', 'open module 3', 'Complete the quiz'],
        action_prompt: 'Navigate to Module 3 and complete the quiz.',
      }),
      '```',
    ].join('\n');

    const parsedFenced = parseVoiceSummaryJson(fencedJson);
    expect(parsedFenced.transcript).toBe('Open Module 3 and complete the quiz.');
    expect(parsedFenced.mainPoints).toEqual(['Open Module 3', 'Complete the quiz']);
    expect(parsedFenced.actionPrompt).toBe('Navigate to Module 3 and complete the quiz.');

    // 3. Empty/invalid response falls back cleanly to interimTranscript
    const parsedFallback = parseVoiceSummaryJson(
      '',
      'Scroll down to the summary section. Click Start Quiz.'
    );
    expect(parsedFallback.transcript).toBe('Scroll down to the summary section. Click Start Quiz.');
    expect(parsedFallback.mainPoints).toEqual([
      'Scroll down to the summary section.',
      'Click Start Quiz.',
    ]);
    expect(parsedFallback.actionPrompt).toBe(
      'Scroll down to the summary section. Click Start Quiz.'
    );
  });

  it('transcribes audio via transcribeAndSummarizeVoice with thinkingBudget: 0, full usageMetadata accounting, and interimTranscript fallback', async () => {
    const verifiedConfig: ApiKeyConfig = {
      ...DEFAULT_API_CONFIG,
      apiKey: 'AIzaSyDummyKeyForVoiceUnitTest123456',
      isVerified: true,
      resolvedFlashLiteModel: 'gemini-3.1-flash-lite-preview',
    };

    const capturedInputs: VoiceGenerateInput[] = [];
    const mockGenerate = vi.fn(async (input: VoiceGenerateInput) => {
      capturedInputs.push(input);
      return {
        text: JSON.stringify({
          transcript: 'Apply to the Staff Engineer role using jane.doe@example.com.',
          mainPoints: ['Open Staff Engineer role', 'Submit email jane.doe@example.com'],
          actionPrompt: 'Apply to the Staff Engineer role with email jane.doe@example.com.',
        }),
        usageMetadata: {
          promptTokenCount: 540,
          candidatesTokenCount: 68,
          thoughtsTokenCount: 0,
          totalTokenCount: 608,
        },
      };
    });

    const res = await transcribeAndSummarizeVoice(
      verifiedConfig,
      {
        audioBase64: 'data:audio/webm;codecs=opus;base64,T2dnUwACAAAAAAAAAAA=',
        mimeType: 'audio/webm;codecs=opus',
        durationSec: 15,
      },
      mockGenerate
    );

    expect(res.success).toBe(true);
    expect(res.tokensUsed).toBe(608);
    expect(res.mainPoints).toEqual([
      'Open Staff Engineer role',
      'Submit email jane.doe@example.com',
    ]);
    expect(res.actionPrompt).toContain('Staff Engineer');

    // Verify Gemini Flash-Lite call used thinkingBudget: 0, JSON mode, and stripped data URL prefix
    expect(capturedInputs).toHaveLength(1);
    expect(capturedInputs[0].thinkingBudget).toBe(0);
    expect(capturedInputs[0].responseMimeType).toBe('application/json');
    expect(capturedInputs[0].parts[0]).toEqual({
      inlineData: {
        mimeType: 'audio/webm;codecs=opus',
        data: 'T2dnUwACAAAAAAAAAAA=',
      },
    });

    // Fallback to interimTranscript when generateFn throws
    const failingGenerate = vi.fn(async () => {
      throw new Error('Network timeout');
    });
    const fallbackRes = await transcribeAndSummarizeVoice(
      verifiedConfig,
      {
        audioBase64: 'T2dnUwACAAAAAAAAAAA=',
        mimeType: 'audio/webm;codecs=opus',
        durationSec: 5,
        interimTranscript: 'Find Module 3 and click Go to activity.',
      },
      failingGenerate
    );
    expect(fallbackRes.success).toBe(true);
    expect(fallbackRes.transcript).toBe('Find Module 3 and click Go to activity.');
    expect(fallbackRes.mainPoints).toEqual(['Find Module 3 and click Go to activity.']);
    expect(fallbackRes.error).toContain('live transcript fallback');

    // Empty audio + empty interim returns clean failure
    const emptyRes = await transcribeAndSummarizeVoice(
      verifiedConfig,
      {
        audioBase64: '',
        mimeType: 'audio/webm;codecs=opus',
        durationSec: 0,
      },
      mockGenerate
    );
    expect(emptyRes.success).toBe(false);
    expect(emptyRes.tokensUsed).toBe(0);
  });
});
