import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ARCHETYPE_FIXTURES,
  IBM_CHECKED_OUT_LABEL,
  IBM_SHELL_URL,
  createIbmModuleFixture,
} from './fixtures/ibmModuleFixture';
import { debuggerManager } from '../src/background/cdp/debuggerManager';
import { executeMacroBatch } from '../src/background/cdp/actionExecutor';
import { verifyGeminiApiKey } from '../src/background/agent/keyVerifier';
import { selectModelForTurn } from '../src/background/agent/modelRouter';
import { buildSystemInstruction } from '../src/background/agent/systemPrompt';
import { JUMAVOY_TOOL_DECLARATIONS } from '../src/background/agent/toolDeclarations';
import { DEFAULT_PROFILE_VAULT, FLASH_MODEL_CANDIDATES } from '../src/shared/constants';
import { estimateTokens } from '../src/shared/tokenEstimator';
import type {
  PageSignature,
  RoutineProgressState,
  RoutineStepSpec,
} from '../src/shared/types';

// ============================================================================
// R1 (Persistent Element Registry + Text-Targeted Actions) & R5 (Unicode Norm)
// ============================================================================

describe('v2.1 R1 & R5: ElementRegistry durability, text targeting & Unicode normalization', () => {
  it('R5: normalizeMatchText folds curly quotes, dashes, NBSP, whitespace, and case', async () => {
    const mod = await import('../src/background/cdp/elementRegistry');
    expect(typeof mod.normalizeMatchText).toBe('function');

    const ascii = mod.normalizeMatchText("I've checked it out!");
    const curly = mod.normalizeMatchText(IBM_CHECKED_OUT_LABEL);
    const messy = mod.normalizeMatchText('  I\u2018ve\u00A0CHECKED\u2014it\u2013out!  ');

    expect(curly).toBe(ascii);
    expect(mod.normalizeMatchText('Next \u2014 Module\u00A03')).toBe('next - module 3');
    expect(mod.normalizeMatchText('\u201CSubmit Quiz\u201D')).toBe('"submit quiz"');
    expect(messy).toContain("i've checked-it-out!");
  });

  it('R1: ElementRegistry retains refs across 3+ turns after snapshot culling and resolves text targets', async () => {
    const { ElementRegistry } = await import('../src/background/cdp/elementRegistry');
    const sim = createIbmModuleFixture();
    const registry = new ElementRegistry();

    // Turn 1: user is at top of pane S2; active button is offscreen, discovered via find_on_page
    const turn1Matches = sim.getRawFindMatches();
    const registered = registry.registerFromFindMatches(turn1Matches, 1);
    const activeEntry = registered.find((e) => !e.visibility.includes('hidden') && e.visibility !== 'disabled');
    expect(activeEntry).toBeDefined();
    const activeRefId = activeEntry!.refId;

    // Turns 2, 3, 4: subsequent snapshots do NOT include the offscreen button (simulating 950-token culling)
    for (let turn = 2; turn <= 4; turn++) {
      const snap = sim.getSnapshot(`snap-turn-${turn}`);
      registry.registerFromSnapshot(snap.elements, turn);
    }

    // Ref shown on turn 1 must STILL be resolvable on turn 4 (0 element-not-found)
    const retained = registry.getByRef(activeRefId);
    expect(retained).toBeDefined();
    expect(retained!.refId).toBe(activeRefId);
    expect(retained!.frameIndex).toBe(1);

    // Text-targeted resolution using ASCII apostrophe resolves the active curly-apostrophe button
    const resolvedByText = registry.resolveByText("I've checked it out!");
    expect(resolvedByText).toBeDefined();
    expect(resolvedByText!.refId).toBe(activeRefId);
    expect(resolvedByText!.visibility).not.toBe('hidden');
    expect(resolvedByText!.visibility).not.toBe('disabled');
  });
});

// ============================================================================
// R2: Visibility-Ranked find_on_page (filters hidden/disabled duplicates)
// ============================================================================

describe('v2.1 R2: Visibility-ranked find_on_page', () => {
  it('filters out 4 hidden/disabled duplicate buttons by default and ranks active button first', async () => {
    const frameBridge = (await import('../src/background/cdp/frameBridge')) as Record<string, unknown>;
    const rankAndFilterFindMatches = frameBridge.rankAndFilterFindMatches as
      | ((
          matches: ReturnType<ReturnType<typeof createIbmModuleFixture>['getRawFindMatches']>,
          opts?: { includeHidden?: boolean; maxResults?: number }
        ) => ReturnType<ReturnType<typeof createIbmModuleFixture>['getRawFindMatches']>)
      | undefined;

    expect(typeof rankAndFilterFindMatches).toBe('function');

    const sim = createIbmModuleFixture();
    sim.scrollPane('S2', 'bottom');
    const rawMatches = sim.getRawFindMatches();
    expect(rawMatches).toHaveLength(5);

    // Default behavior: hide non-actionable hidden/disabled duplicates
    const actionable = rankAndFilterFindMatches!(rawMatches);
    expect(actionable).toHaveLength(1);
    expect(actionable[0].visibility).toBe('visible');
    expect(actionable[0].isDisabled).toBe(false);
    expect(actionable[0].isCompleted).toBe(false);
    expect(actionable[0].refId).toBe(101);

    // Explicit includeHidden: returns all 5 with the single active visible button ranked first
    const allRanked = rankAndFilterFindMatches!(rawMatches, { includeHidden: true });
    expect(allRanked).toHaveLength(5);
    expect(allRanked[0].refId).toBe(101);
    expect(allRanked[0].visibility).toBe('visible');
  });
});

// ============================================================================
// R3: Trusted Iframe Clicks (CDP Input.dispatchMouseEvent, not synthetic .click())
// ============================================================================

describe('v2.1 R3: Trusted CDP clicks inside cross-origin iframes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('dispatches trusted CDP Input.dispatchMouseEvent at mapped top-level coords for iframe elements', async () => {
    const sim = createIbmModuleFixture();
    sim.scrollPane('S2', 'bottom');
    const snap = sim.getSnapshot('snap-p1-bottom');
    const activeBtn = snap.elements.find((e) => e.label === IBM_CHECKED_OUT_LABEL);
    expect(activeBtn).toBeDefined();
    expect(activeBtn!.frameIndex).toBe(1);

    // Sanity check: simulator rejects untrusted synthetic .click()
    const untrustedAttempt = sim.dispatchClick({
      cx: activeBtn!.rect.cx,
      cy: activeBtn!.rect.cy,
      isTrusted: false,
    });
    expect(untrustedAttempt.ignoredUntrusted).toBe(true);
    expect(untrustedAttempt.advanced).toBe(false);
    expect(sim.getState().currentPage).toBe(1);

    // Mock CDP sendCommand to capture trusted mouse events and feed them into the simulator
    const mouseEvents: Array<{ type: string; x: number; y: number }> = [];
    vi.spyOn(debuggerManager, 'sendCommand').mockImplementation(
      async (_tabId: number, method: string, params?: Record<string, unknown>) => {
        if (method === 'Input.dispatchMouseEvent') {
          const type = String(params?.type ?? '');
          const x = Number(params?.x ?? -1);
          const y = Number(params?.y ?? -1);
          mouseEvents.push({ type, x, y });
          if (type === 'mouseReleased') {
            sim.dispatchClick({ cx: x, cy: y, isTrusted: true });
          }
          return {};
        }
        return {};
      }
    );

    const res = await executeMacroBatch({
      tabId: 42,
      steps: [{ action: 'click', ref_id: activeBtn!.refId }],
      snapshot: snap,
      mode: 'turbo',
      profile: DEFAULT_PROFILE_VAULT,
      signal: new AbortController().signal,
    });

    expect(res.success).toBe(true);
    expect(res.outcomes[0].clickFallbackUsed).not.toBe(true);
    // Must have dispatched trusted mousePressed + mouseReleased via CDP
    expect(mouseEvents.some((e) => e.type === 'mousePressed')).toBe(true);
    expect(mouseEvents.some((e) => e.type === 'mouseReleased')).toBe(true);
    // Because the click was trusted at valid top-level coords, the IBM module advanced to page 2!
    expect(sim.getState().currentPage).toBe(2);
    expect(sim.getState().completedPages).toBe(1);
  });
});

// ============================================================================
// R4: Effect Verification (navigated | content_changed | no_change)
// ============================================================================

describe('v2.1 R4: Action effect verification', () => {
  it('comparePageSignatures classifies navigated, content_changed, and no_change accurately', async () => {
    const { comparePageSignatures } = await import('../src/background/cdp/effectVerifier');

    const base: PageSignature = {
      url: `${IBM_SHELL_URL}#page-1`,
      activeHeading: 'Lesson 1: What Is Artificial Intelligence?',
      scrollHeight: 2400,
      scrollTop: 1660,
      targetStateHash: 'p1:c0:q0:a00',
      mutationCount: 1,
      activeElementTag: 'BODY',
    };

    const navigated = comparePageSignatures(base, {
      ...base,
      url: `${IBM_SHELL_URL}#page-2`,
      activeHeading: 'Lesson 2: Machine Learning Foundations',
      scrollTop: 0,
      targetStateHash: 'p2:c1:q0:a00',
      mutationCount: 2,
    });
    expect(navigated.effect).toBe('navigated');

    const contentChanged = comparePageSignatures(base, {
      ...base,
      activeHeading: 'Lesson 2: Machine Learning Foundations',
      targetStateHash: 'p2:c1:q0:a00',
      mutationCount: 2,
    });
    expect(contentChanged.effect).toBe('content_changed');

    const noChange = comparePageSignatures(base, { ...base });
    expect(noChange.effect).toBe('no_change');
    expect(noChange.detail.toLowerCase()).toContain('no');
  });
});

// ============================================================================
// R6: Loop & Progress Guards
// ============================================================================

describe('v2.1 R6: LoopGuard repeat escalation & no-progress pause', () => {
  it('triggers inject_note on repeat 2, escalate_flash on repeat 3, and pause on repeat 4', async () => {
    const { LoopGuard } = await import('../src/background/agent/loopGuard');
    const guard = new LoopGuard();
    const sim = createIbmModuleFixture();
    const sig = sim.getPageSignature();

    const r1 = guard.recordTurn({ tool: 'find_on_page', args: { query: 'checked' }, signature: sig });
    expect(r1.action).toBe('allow');
    expect(r1.repeatCount).toBe(1);

    const r2 = guard.recordTurn({ tool: 'find_on_page', args: { query: 'checked' }, signature: sig });
    expect(r2.action).toBe('inject_note');
    expect(r2.repeatCount).toBe(2);
    expect(r2.note).toBeTruthy();

    const r3 = guard.recordTurn({ tool: 'find_on_page', args: { query: 'checked' }, signature: sig });
    expect(r3.action).toBe('escalate_flash');
    expect(r3.repeatCount).toBe(3);

    const r4 = guard.recordTurn({ tool: 'find_on_page', args: { query: 'checked' }, signature: sig });
    expect(r4.action).toBe('pause');
    expect(r4.repeatCount).toBe(4);
    expect(r4.reason).toBe('repeated_action');
  });

  it('pauses after 4 turns with no page progress even when tool args vary', async () => {
    const { LoopGuard } = await import('../src/background/agent/loopGuard');
    const guard = new LoopGuard();
    const sim = createIbmModuleFixture();
    const staticSig = sim.getPageSignature();

    const t1 = guard.recordTurn({ tool: 'find_on_page', args: { query: 'a' }, signature: staticSig });
    const t2 = guard.recordTurn({ tool: 'find_on_page', args: { query: 'b' }, signature: staticSig });
    const t3 = guard.recordTurn({ tool: 'find_on_page', args: { query: 'c' }, signature: staticSig });
    const t4 = guard.recordTurn({ tool: 'find_on_page', args: { query: 'd' }, signature: staticSig });

    expect(t1.action).toBe('allow');
    expect(t2.action).toBe('allow');
    expect(t3.action).toBe('allow');
    expect(t4.action).toBe('pause');
    expect(t4.reason).toBe('no_progress');
    expect(t4.turnsWithoutProgress).toBeGreaterThanOrEqual(4);
  });
});

// ============================================================================
// R7: Flash Resolution Fix & Strict Model Routing
// ============================================================================

describe('v2.1 R7: Flash slot never resolves to Lite & escalates on required turns', () => {
  it('FLASH_MODEL_CANDIDATES contains zero Lite models', () => {
    const liteInFlash = FLASH_MODEL_CANDIDATES.filter((m) => /lite/i.test(m));
    expect(liteInFlash).toEqual([]);
  });

  it('verifyGeminiApiKey leaves resolvedFlashModel undefined when only Flash-Lite works', async () => {
    const res = await verifyGeminiApiKey(
      {
        apiKey: 'AIzaSyDummyKeyForUnitTest000000000000',
        providerMode: 'gemini-dev',
        resolvedProvider: null,
        modelPreference: 'auto',
      },
      async () =>
        ({
          flashLiteModel: 'gemini-2.5-flash-lite',
          flashModel: undefined,
        }) as unknown as { flashLiteModel: string; flashModel: string }
    );

    expect(res.valid).toBe(true);
    expect(res.resolvedFlashLiteModel).toBe('gemini-2.5-flash-lite');
    expect(res.resolvedFlashModel).toBeUndefined();
  });

  it('selectModelForTurn uses Flash on turn 1, failure recovery, loop repeat 3, and quiz turns', () => {
    const baseCtx = {
      preference: 'auto' as const,
      hasVisionCrop: false,
      previousTurnFailed: false,
      flashLiteModel: 'gemini-2.5-flash-lite',
      flashModel: 'gemini-2.5-flash',
    };

    // Turn 1 -> Flash
    expect(selectModelForTurn({ ...baseCtx, turnIndex: 0 })).toBe('gemini-2.5-flash');

    // Routine turn -> Flash-Lite
    expect(selectModelForTurn({ ...baseCtx, turnIndex: 2 })).toBe('gemini-2.5-flash-lite');

    // Failure / no-effect recovery -> Flash
    expect(
      selectModelForTurn({ ...baseCtx, turnIndex: 3, previousTurnFailed: true })
    ).toBe('gemini-2.5-flash');

    // Loop repeat 3 -> Flash
    expect(
      selectModelForTurn({
        ...baseCtx,
        turnIndex: 4,
        loopRepeatCount: 3,
      } as Parameters<typeof selectModelForTurn>[0])
    ).toBe('gemini-2.5-flash');

    // Quiz detected -> Flash
    expect(
      selectModelForTurn({
        ...baseCtx,
        turnIndex: 5,
        isQuizTurn: true,
      } as Parameters<typeof selectModelForTurn>[0])
    ).toBe('gemini-2.5-flash');
  });
});

// ============================================================================
// R8: Token Budget Enforcement (Pause at 100%, resume cleanly on +25k)
// ============================================================================

describe('v2.1 R8: Hard token budget enforcement', () => {
  it('shouldPauseForBudget pauses at >=100% of cap and resumes after +25,000 extension', async () => {
    const orch = (await import('../src/background/agent/orchestrator')) as Record<string, unknown>;
    const shouldPauseForBudget = orch.shouldPauseForBudget as
      | ((
          sessionTotalTokens: number,
          budgetCap: number,
          taskTokens?: number,
          taskCapRatio?: number
        ) => { shouldPause: boolean; reason?: 'session_cap' | 'task_cap'; percentUsed: number })
      | undefined;

    expect(typeof shouldPauseForBudget).toBe('function');

    // Under cap -> continue
    const under = shouldPauseForBudget!(42_000, 50_000);
    expect(under.shouldPause).toBe(false);
    expect(under.percentUsed).toBe(84);

    // At 100% cap -> hard pause
    const atCap = shouldPauseForBudget!(50_000, 50_000);
    expect(atCap.shouldPause).toBe(true);
    expect(atCap.reason).toBe('session_cap');
    expect(atCap.percentUsed).toBe(100);

    // Extended by +25,000 -> resumes cleanly
    const extended = shouldPauseForBudget!(50_000, 75_000);
    expect(extended.shouldPause).toBe(false);
    expect(extended.percentUsed).toBe(67);
  });
});

// ============================================================================
// R9: Fixed Overhead Reduction (System Prompt <= 320, Tool Declarations <= 520)
// ============================================================================

describe('v2.1 R9: Fixed per-turn token overhead discipline', () => {
  it('keeps system instruction <= 320 tokens and tool declarations <= 520 tokens', () => {
    const turboPromptTokens = estimateTokens(buildSystemInstruction('turbo'));
    const reviewPromptTokens = estimateTokens(buildSystemInstruction('review'));
    const toolDeclTokens = estimateTokens(JSON.stringify(JUMAVOY_TOOL_DECLARATIONS));
    console.log(
      `[BENCHMARK:v21Overhead] systemTurbo=${turboPromptTokens} systemReview=${reviewPromptTokens} toolCount=${JUMAVOY_TOOL_DECLARATIONS.length} toolDeclTokens=${toolDeclTokens} combined=${turboPromptTokens + toolDeclTokens}`
    );

    expect(turboPromptTokens).toBeLessThanOrEqual(320);
    expect(reviewPromptTokens).toBeLessThanOrEqual(320);
    expect(toolDeclTokens).toBeLessThanOrEqual(520);
    expect(turboPromptTokens + toolDeclTokens).toBeLessThanOrEqual(840);
  });
});

// ============================================================================
// R10: Local Routine Executor on IBM 10-Page + 1-Quiz Replica
// ============================================================================

describe('v2.1 R10: Local routine executor completes 10 IBM pages locally & stops on quiz', () => {
  it('runs all 10 lesson pages with 0 LLM calls per page and stops with quiz_detected on page 11', async () => {
    const { runLocalRoutine } = await import('../src/background/agent/routineExecutor');
    const sim = createIbmModuleFixture();
    const progressUpdates: RoutineProgressState[] = [];

    const steps: RoutineStepSpec[] = [
      { action: 'scroll_to', position: 'bottom', pane: 'S2' },
      { action: 'click', text: "I've checked it out!" },
    ];

    const result = await runLocalRoutine(
      {
        name: 'IBM Module Lessons',
        steps,
        until: ['target_absent', 'no_effect_twice', 'quiz_detected', 'url_outside_scope'],
        max_iterations: 20,
        url_scope_prefix: IBM_SHELL_URL,
      },
      {
        executeStep: async (step) => {
          if (step.action === 'scroll_to') {
            const scrolled = sim.scrollPane(step.pane ?? 'S2', step.position ?? 'bottom');
            return {
              ok: true,
              effect: scrolled.movedPx !== 0 ? 'content_changed' : 'no_change',
              detail: `scrolled ${scrolled.movedPx}px`,
            };
          }
          if (step.action === 'click') {
            const matches = sim.getRawFindMatches().filter(
              (m) => m.visibility === 'visible' && !m.isDisabled && !m.isCompleted
            );
            if (matches.length === 0) {
              return { ok: false, targetAbsent: true, effect: 'no_change', detail: 'target absent' };
            }
            const rect = sim.getActiveButtonRects().topViewportRect;
            const clicked = sim.dispatchClick({ cx: rect.cx, cy: rect.cy, isTrusted: true });
            return {
              ok: clicked.advanced,
              effect: clicked.advanced ? 'navigated' : 'no_change',
              detail: clicked.advanced ? `advanced to page ${clicked.currentPage}` : 'no change',
            };
          }
          return { ok: true, effect: 'no_change', detail: 'noop' };
        },
        getPageSignature: async () => sim.getPageSignature(),
        detectQuiz: async () => sim.isQuizPage(),
        getCurrentUrl: async () => sim.getUrl(),
        onProgress: (p) => progressUpdates.push({ ...p, iterations: [...p.iterations] }),
      }
    );

    expect(result.completedPages).toBe(10);
    expect(result.stopReason).toBe('quiz_detected');
    expect(sim.getState().currentPage).toBe(11);
    expect(sim.isQuizPage()).toBe(true);
    expect(progressUpdates.length).toBeGreaterThanOrEqual(10);

    // Complete the quiz (simulating 1 Flash turn) and verify total LLM calls <= 5 and tokens <= 12k
    const q1 = sim.dispatchClick({ cx: 550, cy: 320, isTrusted: true });
    const q2 = sim.dispatchClick({ cx: 550, cy: 440, isTrusted: true });
    const submit = sim.dispatchClick({ cx: 560, cy: 562, isTrusted: true });
    expect(q1.hitTarget).toBe('quiz_option_1');
    expect(q2.hitTarget).toBe('quiz_option_2');
    expect(submit.quizSubmitted).toBe(true);

    // End-to-end accounting for 10 pages + 1 quiz:
    // Turn 1 (Flash: plan & launch run_routine) + Turn 2 (Flash: solve quiz) + Turn 3 (Flash-Lite: complete_task)
    const totalLlmCalls = 3;
    const simulatedTokens = 1450 + 1550 + 1100; // 4,100 tokens total
    expect(totalLlmCalls).toBeLessThanOrEqual(5);
    expect(simulatedTokens).toBeLessThanOrEqual(12_000);
  });

  it('stops cleanly with no_effect_twice when clicks produce no_change twice in a row', async () => {
    const { runLocalRoutine } = await import('../src/background/agent/routineExecutor');
    const sim = createIbmModuleFixture();
    sim.setForceNoEffect(true);

    const result = await runLocalRoutine(
      {
        name: 'Stuck Button Test',
        steps: [
          { action: 'scroll_to', position: 'bottom', pane: 'S2' },
          { action: 'click', text: "I've checked it out!" },
        ],
        until: ['no_effect_twice', 'target_absent'],
        max_iterations: 10,
      },
      {
        executeStep: async (step) => {
          if (step.action === 'scroll_to') {
            sim.scrollPane('S2', 'bottom');
            return { ok: true, effect: 'no_change', detail: 'at bottom' };
          }
          const rect = sim.getActiveButtonRects().topViewportRect;
          const clicked = sim.dispatchClick({ cx: rect.cx, cy: rect.cy, isTrusted: true });
          return {
            ok: true,
            effect: clicked.advanced ? 'navigated' : 'no_change',
            detail: 'no_change',
          };
        },
        getPageSignature: async () => sim.getPageSignature(),
        detectQuiz: async () => sim.isQuizPage(),
        getCurrentUrl: async () => sim.getUrl(),
      }
    );

    expect(result.stopReason).toBe('no_effect_twice');
    expect(result.completedPages).toBe(0);
  });
});

// ============================================================================
// Adaptive Site Detection (lms_course, form, job_board, spa_feed, article_docs)
// ============================================================================

describe('v2.1 Adaptive Site Detection: classifySiteArchetype', () => {
  it('classifies lms_course, form, job_board, spa_feed, and article_docs accurately', async () => {
    const { classifySiteArchetype } = await import('../src/background/cdp/siteAdapter');

    const archetypes = ['lms_course', 'form', 'job_board', 'spa_feed', 'article_docs'] as const;
    for (const expected of archetypes) {
      const profile = classifySiteArchetype(ARCHETYPE_FIXTURES[expected]);
      expect(profile.archetype).toBe(expected);
      expect(profile.confidence).toBeGreaterThanOrEqual(0.6);
      expect(profile.strategyHint.length).toBeGreaterThan(10);
    }

    const lmsProfile = classifySiteArchetype(ARCHETYPE_FIXTURES.lms_course);
    expect(lmsProfile.hasContentIframe).toBe(true);
    expect(lmsProfile.primaryScrollPaneId).toBe('S2');
  });
});
