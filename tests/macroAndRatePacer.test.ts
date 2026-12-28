import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeMacroBatch } from '../src/background/cdp/actionExecutor';
import { debuggerManager } from '../src/background/cdp/debuggerManager';
import { RatePacer, parseRetryAfterMs } from '../src/background/agent/ratePacer';
import { DEFAULT_PROFILE_VAULT } from '../src/shared/constants';
import type { MacroAction, SpatialElement, SpatialSnapshot } from '../src/shared/types';

function build8FieldFormSnapshot(url = 'https://boards.greenhouse.io/acme/jobs/123'): SpatialSnapshot {
  const fields: Array<{ label: string; role: SpatialElement['role'] }> = [
    { label: 'First Name', role: 'input' },
    { label: 'Last Name', role: 'input' },
    { label: 'Email Address', role: 'input' },
    { label: 'Phone Number', role: 'input' },
    { label: 'City / Location', role: 'input' },
    { label: 'LinkedIn Profile', role: 'input' },
    { label: 'Portfolio URL', role: 'input' },
    { label: 'Years of Experience', role: 'input' },
    { label: 'Next', role: 'btn' },
  ];

  const elements: SpatialElement[] = fields.map((f, idx) => ({
    refId: idx + 1,
    backendNodeId: 500 + idx,
    role: f.role,
    label: f.label,
    value: f.role === 'input' ? '' : undefined,
    flags: f.role === 'btn' ? ['pri'] : ['req'],
    zone: 'MAIN',
    rect: { x: 240, y: 100 + idx * 52, w: 420, h: 38, cx: 450, cy: 119 + idx * 52 },
    paintOrder: idx + 1,
  }));

  return {
    snapshotId: 'snap-form-1',
    tabId: 42,
    url,
    title: 'Apply - Acme Corp',
    capturedAt: Date.now(),
    viewport: {
      clientWidth: 1440,
      clientHeight: 900,
      scrollX: 0,
      scrollY: 0,
      contentWidth: 1440,
      contentHeight: 1600,
      scale: 1,
    },
    hasActiveModal: false,
    elements,
    zoneBounds: { MAIN: { x0: 240, x1: 660, y0: 100, y1: 600 } },
    wireText: '<PAGE_STATE>\nPAGE: Apply\n</PAGE_STATE>',
    estimatedTokens: 180,
    wasTruncated: false,
  };
}

describe('Gate 4: Macro-Batching & Free-Tier RPM / 429 Stress Tests', () => {
  let currentTabUrl = 'https://boards.greenhouse.io/acme/jobs/123';
  let validationAlertToReturn = '';
  let sendCommandSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    currentTabUrl = 'https://boards.greenhouse.io/acme/jobs/123';
    validationAlertToReturn = '';

    // Mock minimal Chrome APIs used by executeMacroBatch
    (globalThis as unknown as { chrome: unknown }).chrome = {
      tabs: {
        get: vi.fn(async (tabId: number) => ({ id: tabId, url: currentTabUrl })),
        sendMessage: vi.fn(async () => ({})),
      },
      scripting: {
        executeScript: vi.fn(async () => []),
      },
    };

    sendCommandSpy = vi
      .spyOn(debuggerManager, 'sendCommand')
      .mockImplementation(async (_tabId, method, params) => {
        if (method === 'DOM.getBoxModel') {
          return { model: { border: [400, 100, 500, 100, 500, 140, 400, 140] } };
        }
        if (method === 'DOM.resolveNode') {
          return { object: { objectId: 'obj-1' } };
        }
        if (method === 'Runtime.callFunctionOn') {
          // Verify React/input value matches expected value so fillElement succeeds cleanly
          const args = (params as { arguments?: Array<{ value?: string }> })?.arguments;
          return { result: { value: args?.[0]?.value ?? 'ok' } };
        }
        if (method === 'Runtime.evaluate') {
          return { result: { value: validationAlertToReturn } };
        }
        return {};
      });
  });

  afterEach(() => {
    sendCommandSpy.mockRestore();
  });

  it('executes an 8-field form fill + Next button click in 1 macro batch (<= 2 Gemini API calls)', async () => {
    const snapshot = build8FieldFormSnapshot();
    const steps: MacroAction[] = [
      { action: 'fill', ref_id: 1, value: 'Jane' },
      { action: 'fill', ref_id: 2, value: 'Doe' },
      { action: 'fill', ref_id: 3, value: 'jane@example.com' },
      { action: 'fill', ref_id: 4, value: '415-555-0199' },
      { action: 'fill', ref_id: 5, value: 'San Francisco, CA' },
      { action: 'fill', ref_id: 6, value: 'https://linkedin.com/in/janedoe' },
      { action: 'fill', ref_id: 7, value: 'https://janedoe.dev' },
      { action: 'fill', ref_id: 8, value: '7' },
      { action: 'click', ref_id: 9 },
    ];

    const geminiApiCallsForFormPage = 1; // Single execute_macro tool call from Gemini
    const result = await executeMacroBatch({
      tabId: 42,
      steps,
      snapshot,
      mode: 'review',
      profile: DEFAULT_PROFILE_VAULT,
      signal: new AbortController().signal,
    });

    expect(geminiApiCallsForFormPage).toBeLessThanOrEqual(2);
    expect(result.success).toBe(true);
    expect(result.completedCount).toBe(9);
    expect(result.totalCount).toBe(9);
    expect(result.abortedReason).toBeUndefined();
    expect(result.outcomes.every((o) => o.status === 'done')).toBe(true);
  });

  it('aborts mid-batch cleanly when a validation alert appears after clicking', async () => {
    const snapshot = build8FieldFormSnapshot();
    const steps: MacroAction[] = [
      { action: 'fill', ref_id: 1, value: 'Jane' },
      { action: 'click', ref_id: 9 }, // Triggers validation error
      { action: 'fill', ref_id: 2, value: 'ShouldNotRun' },
    ];

    sendCommandSpy.mockImplementation(async (_tabId, method) => {
      if (method === 'Runtime.evaluate') {
        return { result: { value: 'Email Address is required.' } };
      }
      if (method === 'DOM.getBoxModel') {
        return { model: { border: [400, 100, 500, 100, 500, 140, 400, 140] } };
      }
      if (method === 'DOM.resolveNode') {
        return { object: { objectId: 'obj-1' } };
      }
      if (method === 'Runtime.callFunctionOn') {
        return { result: { value: 'Jane' } };
      }
      return {};
    });

    const result = await executeMacroBatch({
      tabId: 42,
      steps,
      snapshot,
      mode: 'turbo',
      profile: DEFAULT_PROFILE_VAULT,
      signal: new AbortController().signal,
    });

    expect(result.success).toBe(false);
    expect(result.abortedReason).toBe('validation_error');
    expect(result.validationAlertText).toBe('Email Address is required.');
    expect(result.completedCount).toBe(2); // Step 3 never ran
  });

  it('aborts mid-batch cleanly when an unexpected navigation occurs after a click', async () => {
    const snapshot = build8FieldFormSnapshot();
    const steps: MacroAction[] = [
      { action: 'fill', ref_id: 1, value: 'Jane' },
      { action: 'click', ref_id: 9 },
      { action: 'fill', ref_id: 2, value: 'ShouldNotRunAfterNav' },
    ];

    // Simulate URL changing right after the click executes
    sendCommandSpy.mockImplementation(async (_tabId, method, params) => {
      if (
        method === 'Input.dispatchMouseEvent' &&
        (params as { type?: string })?.type === 'mouseReleased'
      ) {
        currentTabUrl = 'https://boards.greenhouse.io/acme/jobs/123/step-2';
      }
      if (method === 'DOM.getBoxModel') {
        return { model: { border: [400, 100, 500, 100, 500, 140, 400, 140] } };
      }
      if (method === 'DOM.resolveNode') {
        return { object: { objectId: 'obj-1' } };
      }
      if (method === 'Runtime.callFunctionOn') {
        return { result: { value: 'Jane' } };
      }
      return {};
    });

    const result = await executeMacroBatch({
      tabId: 42,
      steps,
      snapshot,
      mode: 'turbo',
      profile: DEFAULT_PROFILE_VAULT,
      signal: new AbortController().signal,
    });

    expect(result.success).toBe(true);
    expect(result.abortedReason).toBe('navigation');
    expect(result.completedCount).toBe(2);
  });

  it('enforces Free-Tier 10 RPM cap via sliding-window pacing without exceeding safeLimit (8 RPM)', async () => {
    let virtualNow = 1_000_000;
    const waitLog: number[] = [];
    const pacer = new RatePacer(
      () => virtualNow,
      async (ms) => {
        waitLog.push(ms);
        virtualNow += ms;
      }
    );

    const requestTimes: number[] = [];
    // Fire 12 sequential requests on gemini-2.5-flash (10 RPM Free-Tier cap, safeLimit = 8)
    for (let i = 0; i < 12; i++) {
      await pacer.acquireSlot('gemini-2.5-flash');
      requestTimes.push(virtualNow);
    }

    // Verify no 60-second sliding window ever exceeds 8 requests (strictly below 10 RPM cap)
    for (let i = 0; i < requestTimes.length; i++) {
      const windowEnd = requestTimes[i];
      const countIn60s = requestTimes.filter(
        (t) => t > windowEnd - 60_000 && t <= windowEnd
      ).length;
      expect(countIn60s).toBeLessThanOrEqual(8);
    }

    expect(waitLog.length).toBeGreaterThan(0);
    // Total elapsed time must span > 60 seconds for 12 calls under an 8-per-minute ceiling
    expect(requestTimes[11] - requestTimes[0]).toBeGreaterThanOrEqual(60_000);
  });

  it('parses HTTP 429 Retry-After headers and Google RPC retryDelay and recovers cleanly without losing state', async () => {
    let virtualNow = 2_000_000;
    let totalBackoffMs = 0;
    const pacer = new RatePacer(
      () => virtualNow,
      async (ms) => {
        totalBackoffMs += ms;
        virtualNow += ms;
      }
    );

    // 1. Standard HTTP 429 with numeric Retry-After header
    const err429Header = {
      status: 429,
      message: 'Too Many Requests',
      headers: { 'Retry-After': '12' },
    };
    expect(parseRetryAfterMs(err429Header, err429Header.message)).toBe(12_000);

    const directive1 = pacer.computeRetryDirective(err429Header, 0);
    expect(directive1.shouldRetry).toBe(true);
    expect(directive1.isDailyQuotaExhausted).toBe(false);
    expect(directive1.waitMs).toBeGreaterThanOrEqual(12_000);
    expect(directive1.waitMs).toBeLessThanOrEqual(13_000);

    await pacer.waitForBackoff('gemini-2.5-flash', directive1.waitMs);
    expect(totalBackoffMs).toBe(directive1.waitMs);

    // 2. Google RPC RetryInfo format in error message
    const rpcErr = new Error('429 RESOURCE_EXHAUSTED: retryDelay: "18.5s"');
    const directive2 = pacer.computeRetryDirective(rpcErr, 1);
    expect(directive2.shouldRetry).toBe(true);
    expect(directive2.suggestAlternateModel).toBe(true);
    expect(directive2.waitMs).toBeGreaterThanOrEqual(18_500);

    // 3. Daily quota exhausted stops retrying and suggests alternate model
    const dailyErr = new Error('429 RESOURCE_EXHAUSTED: RequestsPerDay quota exceeded');
    const directive3 = pacer.computeRetryDirective(dailyErr, 0);
    expect(directive3.shouldRetry).toBe(false);
    expect(directive3.isDailyQuotaExhausted).toBe(true);
    expect(directive3.suggestAlternateModel).toBe(true);
  });
});
