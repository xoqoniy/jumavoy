import { describe, expect, it } from 'vitest';
import {
  assembleTurnContext,
  formatCompressedHistory,
} from '../src/background/agent/historyCompressor';
import {
  buildProfileSummary,
  buildSystemInstruction,
} from '../src/background/agent/systemPrompt';
import { TOKEN_BUDGETS } from '../src/shared/constants';
import { estimateTokens } from '../src/shared/tokenEstimator';
import type { CompressedHistoryEntry, ProfileVault } from '../src/shared/types';

const SAMPLE_PROFILE: ProfileVault = {
  fullName: 'Jane Doe',
  email: 'jane.doe@example.com',
  phone: '+1-415-555-0199',
  location: 'San Francisco, CA',
  linkedinUrl: 'https://linkedin.com/in/janedoe',
  portfolioUrl: 'https://janedoe.dev',
  yearsOfExperience: '7',
  workAuthorization: 'US Citizen',
  shortBio: 'Staff Frontend Engineer specializing in React, TypeScript, and browser automation.',
  customNotes: 'Available to start in 2 weeks. Open to hybrid or remote.',
  resumeFile: {
    key: 'resume',
    name: 'Jane_Doe_Resume_2026.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 124_000,
    base64Data: 'JVBERi0xLjQK',
    updatedAt: Date.now(),
  },
};

function make15TurnMultiTabHistory(): CompressedHistoryEntry[] {
  const urls = [
    'https://www.linkedin.com/jobs/search/?keywords=React',
    'https://boards.greenhouse.io/acme/jobs/12345',
    'https://jobs.lever.co/globex/98765/apply',
    'https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Frontend',
  ];
  return Array.from({ length: 15 }, (_, idx) => ({
    turn: idx + 1,
    url: urls[idx % urls.length],
    actionSummary: `Macro(9 steps): filled personal info, experience, work auth, uploaded resume & clicked Next on form step ${(idx % 4) + 1}`,
    outcome: `9/9 steps completed cleanly; transitioned to step ${(idx % 4) + 2}`,
  }));
}

describe('Gate 3: Rolling History Compressor & <=1,800-Token Turn Budget', () => {
  it('compresses a 15-turn multi-tab session into <= 260 tokens while keeping the last 4 turns itemized', () => {
    const history = make15TurnMultiTabHistory();
    const compressed = formatCompressedHistory(history);
    const tokens = estimateTokens(compressed);

    expect(tokens).toBeLessThanOrEqual(TOKEN_BUDGETS.HISTORY_MAX_TOKENS);
    expect(compressed).toContain('Earlier (11 turns):');
    expect(compressed).toContain('T12 ');
    expect(compressed).toContain('T13 ');
    expect(compressed).toContain('T14 ');
    expect(compressed).toContain('T15 ');
  });

  it('keeps total assembled turn context strictly <= 1,800 tokens across 15 turns with a max-size 940-token Spatial-DOM', () => {
    const systemInstruction = buildSystemInstruction('review');
    const profileSummary = buildProfileSummary(SAMPLE_PROFILE);
    expect(estimateTokens(profileSummary)).toBeLessThanOrEqual(
      TOKEN_BUDGETS.PROFILE_SUMMARY_MAX_TOKENS
    );

    // Construct a near-ceiling (~920 token) full Spatial-DOM
    const denseLines = Array.from(
      { length: 42 },
      (_, i) =>
        `  [${i + 1}] input "Application Question Field ${i + 1}" (req) val="" @420,${120 + i * 20} (480x36)`
    );
    const maxPageWireText = [
      '<PAGE_STATE>',
      'PAGE: Senior Frontend Application | boards.greenhouse.io/acme/jobs/12345 | VP:1440x900 | SCROLL:0/2400px',
      '[MAIN x:180..1260 y:80..900]',
      ...denseLines,
      '</PAGE_STATE>',
    ].join('\n');

    const history = make15TurnMultiTabHistory();
    const assembled = assembleTurnContext({
      systemInstruction,
      userPrompt:
        'Open the top 3 Senior React Engineer jobs in separate tabs, fill out each Easy Apply / Greenhouse application using my Profile Vault, upload my resume, and pause before submitting.',
      profileSummary,
      history,
      pageWireText: maxPageWireText,
      toolResultNote:
        '<SECTION_TEXT>\nWe require 5+ years of TypeScript, React 19, Chrome Extensions, and automated testing experience.\n</SECTION_TEXT>',
    });

    expect(assembled.estimatedInputTokens).toBeLessThanOrEqual(
      TOKEN_BUDGETS.TOTAL_TURN_INPUT_MAX
    );
    console.info(
      `[BENCHMARK:TurnBudget15] totalInputTokens=${assembled.estimatedInputTokens} systemTokens=${estimateTokens(systemInstruction)} profileTokens=${estimateTokens(profileSummary)} historyTokens=${estimateTokens(assembled.historyBlock)} pageTokens=${estimateTokens(maxPageWireText)}`
    );
    expect(assembled.userTurnText).toContain('USER_GOAL:');
    expect(assembled.userTurnText).toContain('USER_PROFILE:');
  });

  it('still enforces <= 1,800 total tokens even when a 258-token micro-crop vision tile is attached', () => {
    const systemInstruction = buildSystemInstruction('turbo');
    const profileSummary = buildProfileSummary(SAMPLE_PROFILE);
    const history = make15TurnMultiTabHistory();
    const deltaWire = [
      '<PAGE_DELTA>',
      'DELTA: VP:1440x900 | SCROLL:0/1800px',
      '+[MODAL x:420..1020 y:190..710]',
      '  +[21] btn "Confirm & Submit" (pri) @920,660 (140x40)',
      '</PAGE_DELTA>',
    ].join('\n');

    const assembled = assembleTurnContext({
      systemInstruction,
      userPrompt: 'Inspect the unlabeled icon button and submit the application.',
      profileSummary,
      history,
      pageWireText: deltaWire,
      extraImageTokens: TOKEN_BUDGETS.MICRO_CROP_TOKENS,
    });

    expect(assembled.estimatedInputTokens).toBeLessThanOrEqual(
      TOKEN_BUDGETS.TOTAL_TURN_INPUT_MAX
    );
    console.info(
      `[BENCHMARK:TurnBudgetVision] totalInputTokens=${assembled.estimatedInputTokens} visionTokens=${TOKEN_BUDGETS.MICRO_CROP_TOKENS} pageTokens=${estimateTokens(deltaWire)}`
    );
  });
});
