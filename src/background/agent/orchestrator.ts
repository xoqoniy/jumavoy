import type {
  ActionEffectKind,
  AgentMessage,
  BudgetPauseState,
  CompleteTaskArgs,
  CompressedHistoryEntry,
  ExecutionMode,
  FindOnPageArgs,
  FindOnPageResult,
  GeminiModelId,
  InspectRegionCropArgs,
  MacroAction,
  MacroBatchArgs,
  ManageTabsArgs,
  MicroCropResult,
  PageSignature,
  ReadSectionArgs,
  RequestUserReviewArgs,
  ReviewRequest,
  ReviewResponse,
  RoutineProgressState,
  RunRoutineArgs,
  ScrollToArgs,
  ScrollToResult,
  SpatialSnapshot,
  TaskCompletionSummary,
  TimelineStepItem,
} from '../../shared/types';
import {
  BUDGET_EXTENSION_STEP,
  DEFAULT_USER_PREFS,
  MAX_AGENT_TURNS_PER_TASK,
  createInitialMetrics,
  isRestrictedUrl,
} from '../../shared/constants';
import {
  loadApiKeyConfig,
  loadProfileVault,
  loadUserPreferences,
} from '../../shared/storage';
import { logger } from '../../shared/logger';
import { debuggerManager } from '../cdp/debuggerManager';
import { captureSpatialSnapshot } from '../cdp/spatialDistiller';
import { computeSpatialDelta } from '../cdp/deltaDiffer';
import { detectHumanBarrierLive, extractDomain } from '../cdp/captchaDetector';
import { captureMicroCrop } from '../cdp/microCrop';
import { ElementRegistry } from '../cdp/elementRegistry';
import { capturePageSignature } from '../cdp/effectVerifier';
import {
  clearOverlay,
  executeMacroBatch,
  findOnPage,
  readPageSection,
  scrollToTarget,
  type ExecuteMacroOptions,
} from '../cdp/actionExecutor';
import { tabGroupManager } from '../tabGroupManager';
import { sessionManager } from '../sessionManager';
import { buildProfileSummary, buildSystemInstruction } from './systemPrompt';
import { selectModelForTurn } from './modelRouter';
import { assembleTurnContext } from './historyCompressor';
import { invokeGeminiTurn } from './geminiClient';
import { sanitizeUntrustedPageContent } from './safetyGate';
import { LoopGuard } from './loopGuard';
import { runLocalRoutine } from './routineExecutor';

export interface ScrollStagnationState {
  consecutiveZeroScrolls: number;
  lastZeroScrollDirection: 'up' | 'down' | null;
}

/**
 * Pure 2-strike dead-scroll circuit breaker evaluator.
 * Tracks consecutive 0px scrolls in the same direction and signals when to block loops.
 */
export function evaluateScrollStagnation(
  state: ScrollStagnationState,
  movedPx: number,
  direction: 'up' | 'down',
  boundaryReached?: 'top' | 'bottom'
): { nextState: ScrollStagnationState; breakerTripped: boolean; note?: string } {
  if (Math.abs(movedPx) > 0) {
    return {
      nextState: { consecutiveZeroScrolls: 0, lastZeroScrollDirection: null },
      breakerTripped: false,
    };
  }

  const nextCount =
    state.lastZeroScrollDirection === direction ? state.consecutiveZeroScrolls + 1 : 1;
  const nextState: ScrollStagnationState = {
    consecutiveZeroScrolls: nextCount,
    lastZeroScrollDirection: direction,
  };

  if (nextCount >= 2) {
    return {
      nextState,
      breakerTripped: true,
      note: `SCROLL_CIRCUIT_BREAKER: Scrolling ${direction} moved 0px ${nextCount} times in a row (${boundaryReached ?? 'boundary reached'}). STOP scrolling ${direction}. Use find_on_page({ query }), scroll_to({ pane_id | text | position }), or click a visible element instead.`,
    };
  }

  return {
    nextState,
    breakerTripped: false,
    note: `SCROLL_BOUNDARY_REACHED: Scroll ${direction} moved 0px (${boundaryReached ?? 'boundary'}). Do not repeat this scroll; use find_on_page, scroll_to, or interact with a visible target.`,
  };
}

export function shouldPauseForBudget(
  sessionTotalTokens: number,
  budgetCap: number,
  taskTokens?: number,
  taskCapRatio?: number
): { shouldPause: boolean; reason?: 'session_cap' | 'task_cap'; percentUsed: number } {
  const safeCap = Math.max(1, budgetCap);
  const percentUsed = Math.round((Math.max(0, sessionTotalTokens) / safeCap) * 100);

  if (sessionTotalTokens >= safeCap) {
    return {
      shouldPause: true,
      reason: 'session_cap',
      percentUsed,
    };
  }

  if (
    typeof taskTokens === 'number' &&
    typeof taskCapRatio === 'number' &&
    taskCapRatio > 0 &&
    taskTokens >= safeCap * taskCapRatio
  ) {
    return {
      shouldPause: true,
      reason: 'task_cap',
      percentUsed,
    };
  }

  return {
    shouldPause: false,
    percentUsed,
  };
}

function detectQuizFromSnapshot(snapshot: SpatialSnapshot): boolean {
  const headingText = (snapshot.outline ?? []).map((h) => h.text).join(' ');
  const combined = `${snapshot.title} ${headingText} ${snapshot.viewportText ?? ''}`;
  if (/\b(quiz|knowledge check|graded assessment|check your understanding|submit quiz)\b/i.test(combined)) {
    return true;
  }
  const radioCount = snapshot.elements.filter((e) => e.role === 'radio').length;
  const hasSubmit = snapshot.elements.some(
    (e) => e.role === 'btn' && /\b(submit|check answer|grade)\b/i.test(e.label)
  );
  return radioCount >= 2 && hasSubmit;
}

function fallbackSignatureFromSnapshot(snapshot: SpatialSnapshot): PageSignature {
  const topHeading = snapshot.outline?.[0]?.text ?? snapshot.title ?? '';
  const primaryPane = snapshot.scrollContainers?.[0];
  return {
    url: snapshot.url,
    activeHeading: topHeading,
    scrollHeight: primaryPane?.scrollHeight ?? snapshot.viewport.contentHeight,
    scrollTop: primaryPane?.scrollTop ?? snapshot.viewport.scrollY,
    targetStateHash: `${snapshot.elements.length}:${snapshot.snapshotId}`,
    mutationCount: 0,
    activeElementTag: 'BODY',
  };
}

interface ActiveTaskContext {
  taskId: string;
  userPrompt: string;
  tabId: number;
  turnIndex: number;
  history: CompressedHistoryEntry[];
  lastSnapshot: SpatialSnapshot | null;
  pendingMicroCrop: MicroCropResult | null;
  pendingToolNote: string | null;
  previousTurnFailed: boolean;
  scrollStagnation: ScrollStagnationState;
  elementRegistry: ElementRegistry;
  loopGuard: LoopGuard;
  lastLoopRepeatCount: number;
  isQuizTurn: boolean;
  taskTotalTokens: number;
  taskLlmCalls: number;
  routinePagesCompleted: number;
  exhaustedModels: Set<GeminiModelId>;
  abortController: AbortController;
}

export class AgentOrchestrator {
  private activeTask: ActiveTaskContext | null = null;
  private loopRunning = false;

  constructor() {
    debuggerManager.onDetach((tabId, reason) => {
      if (this.activeTask && this.activeTask.tabId === tabId) {
        logger.info('Orchestrator', `Debugger detached externally on tab ${tabId} (${reason}).`);
        void sessionManager.patch({ debuggerAttached: debuggerManager.hasAnyAttached() });
        if (reason === 'canceled_by_user' && this.loopRunning) {
          void this.stopTask('Chrome debugging banner was canceled by user.');
        }
      } else {
        void sessionManager.patch({ debuggerAttached: debuggerManager.hasAnyAttached() });
      }
    });
  }

  async startTask(prompt: string, mode: ExecutionMode): Promise<void> {
    const trimmed = prompt.trim();
    if (!trimmed) return;

    // Stop any prior task cleanly
    if (this.activeTask) {
      await this.stopTask();
    }

    const apiConfig = await loadApiKeyConfig();
    if (!apiConfig.apiKey || !apiConfig.isVerified) {
      await sessionManager.appendMessage(
        makeMessage(
          'system',
          'Connect and verify your Gemini API key before starting a task.',
          'danger'
        )
      );
      return;
    }

    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab || typeof activeTab.id !== 'number') {
      await sessionManager.appendMessage(
        makeMessage('system', 'No active browser tab found to automate.', 'danger')
      );
      return;
    }

    const tabId = activeTab.id;
    const url = activeTab.url ?? '';
    const title = activeTab.title ?? '';

    await sessionManager.setMode(mode);
    const taskId = `task-${Date.now()}`;

    await sessionManager.appendMessage(makeMessage('user', trimmed, 'neutral'));

    // Check if current tab is restricted; if user asked to open a website, allow tab creation first
    if (isRestrictedUrl(url)) {
      const urlMatch = trimmed.match(/https?:\/\/[^\s]+/i);
      if (!urlMatch) {
        await sessionManager.patch({
          status: 'error',
          lastError: `Current tab (${url || 'new tab'}) is restricted by Chrome.`,
        });
        await sessionManager.appendMessage(
          makeMessage(
            'system',
            'Chrome blocks automation on chrome:// and New Tab pages. Navigate to a website (or include an https:// URL in your prompt) and try again.',
            'caution'
          )
        );
        return;
      }
    }

    const userPrefs = await loadUserPreferences();
    const prevMetrics = sessionManager.getState().metrics;
    const metrics = {
      ...createInitialMetrics(userPrefs.tokenBudgetCap),
      sessionTotalTokens: prevMetrics.sessionTotalTokens ?? 0,
      apiCallsCount: prevMetrics.apiCallsCount ?? 0,
      sessionTokenBudgetCap: userPrefs.tokenBudgetCap,
    };
    this.activeTask = {
      taskId,
      userPrompt: trimmed,
      tabId,
      turnIndex: 0,
      history: [],
      lastSnapshot: null,
      pendingMicroCrop: null,
      pendingToolNote: null,
      previousTurnFailed: false,
      scrollStagnation: { consecutiveZeroScrolls: 0, lastZeroScrollDirection: null },
      elementRegistry: new ElementRegistry(),
      loopGuard: new LoopGuard(),
      lastLoopRepeatCount: 0,
      isQuizTurn: false,
      taskTotalTokens: 0,
      taskLlmCalls: 0,
      routinePagesCompleted: 0,
      exhaustedModels: new Set<GeminiModelId>(),
      abortController: new AbortController(),
    };

    await sessionManager.patch({
      taskId,
      status: 'running',
      activeTabId: tabId,
      activeTabDomain: extractDomain(url),
      activeTabTitle: title,
      pendingReview: null,
      pendingHandoff: null,
      pendingBudgetPause: null,
      routineProgress: null,
      lastError: undefined,
      metrics,
    });

    void this.runLoop();
  }

  async stopTask(customNotice?: string): Promise<void> {
    const task = this.activeTask;
    this.activeTask = null;
    this.loopRunning = false;

    if (task) {
      task.abortController.abort();
      await clearOverlay(task.tabId).catch(() => {});
    }

    await debuggerManager.detachAll();
    await sessionManager.patch({
      status: 'stopped',
      debuggerAttached: false,
      pendingReview: null,
      pendingHandoff: null,
      pendingBudgetPause: null,
      routineProgress: null,
    });
    await sessionManager.appendMessage(
      makeMessage('system', customNotice ?? 'Automation stopped and debugger detached.', 'neutral')
    );
  }

  async handleReviewDecision(response: ReviewResponse): Promise<void> {
    const task = this.activeTask;
    const state = sessionManager.getState();
    const pending = state.pendingReview;
    if (!task || !pending || pending.reviewId !== response.reviewId) {
      return;
    }

    await sessionManager.patch({
      status: 'running',
      pendingReview: null,
    });

    if (response.decision === 'skip') {
      task.history.push({
        turn: task.turnIndex,
        url: task.lastSnapshot?.url ?? '',
        actionSummary: `Review skipped: ${pending.title}`,
        outcome: 'User skipped irreversible action',
      });
      task.pendingToolNote = `User chose to SKIP the irreversible action "${pending.targetLabel ?? pending.title}". Proceed accordingly or complete the task.`;
      await sessionManager.appendMessage(
        makeMessage('system', `Skipped "${pending.targetLabel ?? pending.title}".`, 'neutral')
      );
      void this.runLoop();
      return;
    }

    // Build steps to execute: if user edited fields, re-fill them first before clicking approve target
    const stepsToRun: MacroAction[] = [];
    if (response.decision === 'edit' && response.editedFields?.length) {
      for (const field of response.editedFields) {
        if (typeof field.ref_id === 'number') {
          stepsToRun.push({
            action: 'fill',
            ref_id: field.ref_id,
            value: field.value,
          });
        }
      }
    }

    if (pending.pendingAction) {
      stepsToRun.push({ ...pending.pendingAction, is_irreversible: false });
    } else if (typeof pending.targetRefId === 'number') {
      stepsToRun.push({ action: 'click', ref_id: pending.targetRefId, is_irreversible: false });
    }
    if (pending.remainingSteps?.length) {
      stepsToRun.push(...pending.remainingSteps);
    }

    if (stepsToRun.length > 0 && task.lastSnapshot) {
      const profile = await loadProfileVault();
      const mode = sessionManager.getState().mode;
      const execResult = await executeMacroBatch({
        tabId: task.tabId,
        steps: stepsToRun,
        snapshot: task.lastSnapshot,
        mode,
        profile,
        signal: task.abortController.signal,
        approvedFirstStep: true,
      });

      task.history.push({
        turn: task.turnIndex,
        url: task.lastSnapshot.url,
        actionSummary: `Approved: ${pending.targetLabel ?? pending.title}`,
        outcome: execResult.success ? 'Executed after user approval' : `Aborted: ${execResult.abortedReason}`,
      });
      task.pendingToolNote = execResult.success
        ? `User approved and executed "${pending.targetLabel ?? pending.title}".`
        : `Approved action encountered: ${execResult.abortedReason ?? 'error'}`;
    }

    await sessionManager.appendMessage(
      makeMessage(
        'system',
        response.decision === 'edit'
          ? `Applied edits and executed "${pending.targetLabel ?? pending.title}".`
          : `Approved and executed "${pending.targetLabel ?? pending.title}".`,
        'success'
      )
    );

    void this.runLoop();
  }

  async resumeHandoff(handoffId: string): Promise<void> {
    const task = this.activeTask;
    const state = sessionManager.getState();
    if (!task || state.pendingHandoff?.handoffId !== handoffId) return;

    task.lastSnapshot = null; // Force fresh full Spatial-DOM after manual user verification
    task.pendingToolNote = 'User completed the manual verification / login step. Re-inspect page and continue.';
    await sessionManager.patch({
      status: 'running',
      pendingHandoff: null,
    });
    await sessionManager.appendMessage(
      makeMessage('system', 'Resuming automation after manual verification.', 'success')
    );
    void this.runLoop();
  }

  async cancelHandoff(handoffId: string): Promise<void> {
    const state = sessionManager.getState();
    if (state.pendingHandoff?.handoffId !== handoffId) return;
    await this.stopTask('Task canceled during human verification handoff.');
  }

  async continueAfterBudget(
    pauseId: string,
    extraTokens = BUDGET_EXTENSION_STEP
  ): Promise<void> {
    const task = this.activeTask;
    const state = sessionManager.getState();
    const pending = state.pendingBudgetPause;
    if (!task || !pending || pending.pauseId !== pauseId) return;

    const extension = Math.max(1_000, Math.round(extraTokens));
    const newCap = Math.max(pending.budgetCap, state.metrics.sessionTotalTokens) + extension;

    await sessionManager.saveUserPrefs({ tokenBudgetCap: newCap });
    await sessionManager.patch({
      status: 'running',
      pendingBudgetPause: null,
    });
    await sessionManager.appendMessage(
      makeMessage(
        'system',
        `Extended token budget by +${extension.toLocaleString()} tokens (cap: ${newCap.toLocaleString()}). Resuming task.`,
        'success'
      )
    );
    void this.runLoop();
  }

  async stopAfterBudget(pauseId: string): Promise<void> {
    const state = sessionManager.getState();
    if (state.pendingBudgetPause?.pauseId !== pauseId) return;
    await this.stopTask('Task stopped at token budget cap.');
  }

  private async runLoop(): Promise<void> {
    if (this.loopRunning) return;
    this.loopRunning = true;

    try {
      while (this.activeTask && !this.activeTask.abortController.signal.aborted) {
        const task = this.activeTask;
        if (task.turnIndex >= MAX_AGENT_TURNS_PER_TASK) {
          await this.finishTask(
            'completed',
            `Reached safety limit of ${MAX_AGENT_TURNS_PER_TASK} turns. Review the page and send a follow-up prompt if more steps are needed.`,
            'caution'
          );
          return;
        }

        const apiConfig = await loadApiKeyConfig();
        const profile = await loadProfileVault();
        const userPrefsPre = await loadUserPreferences();
        const mode = sessionManager.getState().mode;

        // Hard token budget enforcement before each LLM turn (R8)
        const liveMetrics = sessionManager.getState().metrics;
        const activeBudgetCap =
          liveMetrics.sessionTokenBudgetCap ??
          userPrefsPre.tokenBudgetCap ??
          DEFAULT_USER_PREFS.tokenBudgetCap;
        const budgetCheck = shouldPauseForBudget(liveMetrics.sessionTotalTokens, activeBudgetCap);
        if (budgetCheck.shouldPause) {
          const pauseState: BudgetPauseState = {
            pauseId: `budget-${Date.now()}`,
            sessionTotalTokens: liveMetrics.sessionTotalTokens,
            budgetCap: activeBudgetCap,
            percentUsed: budgetCheck.percentUsed,
            extensionAmount: BUDGET_EXTENSION_STEP,
            reason: budgetCheck.reason ?? 'session_cap',
            pausedAt: Date.now(),
          };
          await sessionManager.patch({
            status: 'awaiting_budget',
            pendingBudgetPause: pauseState,
          });
          this.loopRunning = false;
          return;
        }

        // Handle restricted starting tab if prompt contains a URL to open
        const currentTab = await chrome.tabs.get(task.tabId).catch(() => null);
        if (!currentTab) {
          await this.finishTask('error', 'The target browser tab was closed.', 'danger');
          return;
        }

        if (isRestrictedUrl(currentTab.url)) {
          const urlMatch = task.userPrompt.match(/https?:\/\/[^\s]+/i);
          if (urlMatch) {
            const navRes = await tabGroupManager.executeTabOperation(
              { operation: 'open', url: urlMatch[0] },
              task.tabId
            );
            if (navRes.success && typeof navRes.activeTabId === 'number') {
              task.tabId = navRes.activeTabId;
              await sessionManager.patch({
                activeTabId: task.tabId,
                tabGroupId: tabGroupManager.getGroupId(),
              });
              continue;
            }
          }
          await this.finishTask(
            'error',
            `Cannot automate restricted page (${currentTab.url ?? 'unknown'}).`,
            'danger'
          );
          return;
        }

        // Attach CDP & group tab cleanly
        await tabGroupManager.ensureTabInGroup(task.tabId);
        await debuggerManager.attach(task.tabId);

        const refreshedTab = await chrome.tabs.get(task.tabId);
        await sessionManager.patch({
          activeTabId: task.tabId,
          activeTabDomain: extractDomain(refreshedTab.url ?? ''),
          activeTabTitle: refreshedTab.title ?? '',
          tabGroupId: tabGroupManager.getGroupId(),
          debuggerAttached: true,
        });

        // 1. PERCEIVE: Spatial-DOM + Delta Diff
        const freshSnapshot = await captureSpatialSnapshot(task.tabId, task.lastSnapshot);
        task.elementRegistry.registerFromSnapshot(freshSnapshot.elements, task.turnIndex);
        if (freshSnapshot.siteProfile?.archetype) {
          await sessionManager.patch({
            activeSiteArchetype: freshSnapshot.siteProfile.archetype,
          });
        }
        task.isQuizTurn = task.isQuizTurn || detectQuizFromSnapshot(freshSnapshot);

        // 2. HUMAN BARRIER CHECK (CAPTCHA / 2FA / Login wall) — applies in BOTH Turbo and Review modes
        const handoff = await detectHumanBarrierLive(task.tabId, freshSnapshot);
        if (handoff) {
          task.lastSnapshot = freshSnapshot;
          await sessionManager.patch({
            status: 'awaiting_handoff',
            pendingHandoff: handoff,
          });
          this.loopRunning = false;
          return;
        }

        let pageWireText: string;
        let snapshotKind: 'full' | 'delta';
        let snapshotTokens: number;

        if (task.lastSnapshot) {
          const delta = computeSpatialDelta(task.lastSnapshot, freshSnapshot);
          pageWireText = delta.wireText;
          snapshotKind = delta.fallbackToFull ? 'full' : 'delta';
          snapshotTokens = delta.estimatedTokens;
        } else {
          pageWireText = freshSnapshot.wireText;
          snapshotKind = 'full';
          snapshotTokens = freshSnapshot.estimatedTokens;
        }

        const sanitizedWire = sanitizeUntrustedPageContent(pageWireText);
        if (sanitizedWire.injectionDetected) {
          logger.warn('Safety', 'Potential prompt-injection text detected and neutralized in page DOM.');
        }

        task.lastSnapshot = freshSnapshot;

        // 3. ASSEMBLE COMPACT <= 1,800-TOKEN TURN CONTEXT
        const systemInstruction = buildSystemInstruction(mode);
        const profileSummary = buildProfileSummary(profile);
        const assembled = assembleTurnContext({
          systemInstruction,
          userPrompt: task.userPrompt,
          profileSummary,
          history: task.history,
          pageWireText: sanitizedWire.sanitized,
          toolResultNote: task.pendingToolNote ?? undefined,
          extraImageTokens: task.pendingMicroCrop?.success
            ? task.pendingMicroCrop.estimatedTokens
            : 0,
        });

        // 4. SELECT MODEL (Flash-Lite default / Flash for turn 0, vision, recovery, repeat 3+, or quiz)
        const model = selectModelForTurn({
          preference: apiConfig.modelPreference,
          turnIndex: task.turnIndex,
          hasVisionCrop: Boolean(task.pendingMicroCrop?.success),
          previousTurnFailed: task.previousTurnFailed,
          loopRepeatCount: task.lastLoopRepeatCount,
          isQuizTurn: task.isQuizTurn,
          exhaustedModels: task.exhaustedModels,
          flashLiteModel: apiConfig.resolvedFlashLiteModel,
          flashModel: apiConfig.resolvedFlashModel,
        });

        // 5. CALL GEMINI WITH RPM PACING & 429 BACKOFF
        const turnResponse = await invokeGeminiTurn({
          config: apiConfig,
          model,
          systemInstruction,
          userTurnText: assembled.userTurnText,
          microCrop: task.pendingMicroCrop,
          signal: task.abortController.signal,
          exhaustedModels: task.exhaustedModels,
          onRateLimitWait: (info) => {
            const secs = Math.max(1, Math.ceil(info.waitMs / 1000));
            const prevMetrics = sessionManager.getState().metrics;
            void sessionManager.patch({
              status: 'rate_limited',
              metrics: {
                ...prevMetrics,
                retryAfterSeconds: secs,
              },
            });
          },
        });

        // Clear one-shot micro-crop and tool note after sending
        task.pendingMicroCrop = null;
        task.pendingToolNote = null;
        task.previousTurnFailed = false;
        task.isQuizTurn = false;

        // Update live telemetry (includes thoughtsTokens in total turn tokens)
        const prevMetrics = sessionManager.getState().metrics;
        const userPrefs = await loadUserPreferences();
        const turnTotal = turnResponse.totalTokens;
        task.taskTotalTokens += turnTotal;
        task.taskLlmCalls += 1;
        await sessionManager.patch({
          status: 'running',
          metrics: {
            lastTurnInputTokens: turnResponse.inputTokens,
            lastTurnOutputTokens: turnResponse.outputTokens,
            lastTurnThoughtsTokens: turnResponse.thoughtsTokens,
            lastSnapshotTokens: snapshotTokens,
            lastSnapshotKind: snapshotKind,
            sessionTotalTokens: prevMetrics.sessionTotalTokens + turnTotal,
            sessionTokenBudgetCap:
              prevMetrics.sessionTokenBudgetCap ?? userPrefs.tokenBudgetCap,
            apiCallsCount: prevMetrics.apiCallsCount + 1,
            rpmStatus: turnResponse.rpmStatus,
            retryAfterSeconds: undefined,
          },
        });

        // 6. DISPATCH TOOL CALLS
        if (turnResponse.toolCalls.length === 0) {
          const reply = turnResponse.text.trim() || 'Task completed.';
          await this.finishTask('completed', reply, 'success');
          return;
        }

        // Process the primary tool call for this turn
        const rawCall = turnResponse.toolCalls[0];
        let call = rawCall;
        if (rawCall.name === 'inspect_page') {
          const op = String(rawCall.args?.op ?? 'find');
          const mappedArgs: Record<string, unknown> = { ...rawCall.args };
          if (op === 'scroll' && !mappedArgs.text && typeof mappedArgs.query === 'string') {
            mappedArgs.text = mappedArgs.query;
          }
          if (op === 'crop' && !mappedArgs.reason) {
            mappedArgs.reason = String(mappedArgs.query ?? 'Inspect visual region');
          }
          const mappedName =
            op === 'scroll'
              ? 'scroll_to'
              : op === 'read'
                ? 'read_section'
                : op === 'crop'
                  ? 'inspect_region_crop'
                  : 'find_on_page';
          call = { name: mappedName, args: mappedArgs };
        }
        task.turnIndex++;

        // Loop & Progress Guard (R6) for non-terminal page actions
        let loopGuardNote: string | undefined;
        if (
          call.name === 'find_on_page' ||
          call.name === 'scroll_to' ||
          call.name === 'execute_macro' ||
          call.name === 'read_section'
        ) {
          const preSig = await capturePageSignature(task.tabId).catch(() =>
            fallbackSignatureFromSnapshot(freshSnapshot)
          );
          const guardDecision = task.loopGuard.recordTurn({
            tool: call.name,
            args: call.args,
            signature: preSig,
          });
          task.lastLoopRepeatCount = guardDecision.repeatCount;

          if (guardDecision.action === 'pause') {
            await this.finishTask(
              'completed',
              guardDecision.note ??
                'Paused automation because actions repeated without making page progress.',
              'caution'
            );
            return;
          }
          if (guardDecision.action === 'escalate_flash') {
            task.previousTurnFailed = true;
            loopGuardNote = guardDecision.note;
          } else if (guardDecision.action === 'inject_note') {
            loopGuardNote = guardDecision.note;
          }
        } else {
          task.lastLoopRepeatCount = 0;
        }

        if (call.name === 'complete_task') {
          const args = call.args as unknown as CompleteTaskArgs;
          const tone =
            args.status === 'success'
              ? 'success'
              : args.status === 'blocked'
                ? 'caution'
                : 'neutral';
          await this.finishTask('completed', args.summary || 'Task finished.', tone);
          return;
        }

        if (call.name === 'request_user_review') {
          const args = call.args as unknown as RequestUserReviewArgs;
          const targetEl =
            typeof args.target_ref_id === 'number'
              ? freshSnapshot.elements.find((e) => e.refId === args.target_ref_id)
              : undefined;

          const review: ReviewRequest = {
            reviewId: `rev-${Date.now()}`,
            title: args.title || 'Confirm Action',
            summary: args.summary || 'Please review before continuing.',
            targetRefId: args.target_ref_id,
            targetLabel: targetEl?.label,
            targetCoords: targetEl ? { cx: targetEl.rect.cx, cy: targetEl.rect.cy } : undefined,
            fieldsPreview: args.fields_preview ?? [],
            createdAt: Date.now(),
          };
          await sessionManager.patch({
            status: 'awaiting_review',
            pendingReview: review,
          });
          this.loopRunning = false;
          return;
        }

        if (call.name === 'read_section') {
          const args = call.args as unknown as ReadSectionArgs;
          const text = await readPageSection(task.tabId, args, freshSnapshot);
          const safe = sanitizeUntrustedPageContent(text);
          task.pendingToolNote = loopGuardNote
            ? `${safe.sanitized}\n${loopGuardNote}`
            : safe.sanitized;
          task.history.push({
            turn: task.turnIndex,
            url: freshSnapshot.url,
            actionSummary: `read_section(${args.ref_id ? `[${args.ref_id}]` : args.zone ?? 'MAIN'})`,
            outcome: `Read ${safe.sanitized.length} chars`,
          });
          await sessionManager.appendMessage({
            id: `msg-${Date.now()}`,
            role: 'agent',
            text: `Inspected text in ${args.zone ?? 'page section'}`,
            timestamp: Date.now(),
            model: turnResponse.modelUsed,
            turnTokens: turnTotal,
            steps: [
              {
                id: `step-${Date.now()}`,
                action: 'read_section',
                refId: args.ref_id,
                label: args.zone ?? 'Section text',
                status: 'done',
              },
            ],
          });
          continue;
        }

        if (call.name === 'inspect_region_crop') {
          const args = call.args as unknown as InspectRegionCropArgs;
          const crop = await captureMicroCrop(task.tabId, args, freshSnapshot);
          task.pendingMicroCrop = crop;
          task.pendingToolNote = crop.success
            ? `Attached 350x250 WebP micro-crop (${args.reason}) at (${crop.clip.x},${crop.clip.y} ${crop.clip.width}x${crop.clip.height}).`
            : `Micro-crop failed: ${crop.error}`;
          task.history.push({
            turn: task.turnIndex,
            url: freshSnapshot.url,
            actionSummary: `inspect_region_crop(${args.reason})`,
            outcome: crop.success ? 'Captured 258-tok WebP crop' : 'Crop failed',
          });
          await sessionManager.appendMessage({
            id: `msg-${Date.now()}`,
            role: 'agent',
            text: `Captured visual micro-crop: ${args.reason}`,
            timestamp: Date.now(),
            model: turnResponse.modelUsed,
            turnTokens: turnTotal,
            steps: [
              {
                id: `step-${Date.now()}`,
                action: 'inspect_crop',
                refId: args.ref_id,
                label: `${crop.clip.width}x${crop.clip.height} WebP`,
                status: crop.success ? 'done' : 'failed',
              },
            ],
          });
          continue;
        }

        if (call.name === 'manage_tabs') {
          const args = call.args as unknown as ManageTabsArgs;
          const tabResult = await tabGroupManager.executeTabOperation(args, task.tabId);
          if (tabResult.success && typeof tabResult.activeTabId === 'number') {
            if (tabResult.activeTabId !== task.tabId) {
              task.lastSnapshot = null; // Force full snapshot on new tab
            }
            task.tabId = tabResult.activeTabId;
          }
          task.pendingToolNote = JSON.stringify(tabResult);
          task.history.push({
            turn: task.turnIndex,
            url: freshSnapshot.url,
            actionSummary: `manage_tabs(${args.operation}${args.url ? ` ${args.url}` : ''})`,
            outcome: tabResult.success ? 'OK' : `Error: ${tabResult.error}`,
          });
          await sessionManager.appendMessage({
            id: `msg-${Date.now()}`,
            role: 'agent',
            text: `Tab ${args.operation}${args.url ? `: ${extractDomain(args.url)}` : ''}`,
            timestamp: Date.now(),
            model: turnResponse.modelUsed,
            turnTokens: turnTotal,
            steps: [
              {
                id: `step-${Date.now()}`,
                action: args.operation,
                label: args.url ?? (args.tab_id ? `Tab ${args.tab_id}` : args.operation),
                status: tabResult.success ? 'done' : 'failed',
                detail: tabResult.error,
              },
            ],
          });
          continue;
        }

        if (call.name === 'find_on_page') {
          const args = call.args as unknown as FindOnPageArgs;
          const findRes: FindOnPageResult = await findOnPage(task.tabId, args, freshSnapshot);
          const registered = task.elementRegistry.registerFromFindMatches(
            findRes.matches,
            task.turnIndex
          );
          for (let i = 0; i < findRes.matches.length; i++) {
            if (typeof findRes.matches[i].refId !== 'number' && registered[i]) {
              findRes.matches[i].refId = registered[i].refId;
            }
          }
          if (findRes.scrolledToFirst) {
            task.scrollStagnation = { consecutiveZeroScrolls: 0, lastZeroScrollDirection: null };
          }
          const formattedMatches = findRes.matches
            .map((m, idx) => {
              const refTag = typeof m.refId === 'number' ? `[${m.refId}] ` : '';
              const paneTag = m.paneId ? ` pane:${m.paneId}` : '';
              const visTag = m.visibility ? ` (${m.visibility})` : '';
              return `${idx + 1}. ${refTag}y:${Math.round(m.y)}${paneTag}${visTag} "${m.text}" — ${m.snippet}`;
            })
            .join('\n');
          const rawNote =
            findRes.totalMatches > 0
              ? `find_on_page("${findRes.query}"): ${findRes.totalMatches} match(es)${findRes.scrolledToFirst ? ' (scrolled to first)' : ''}\n${formattedMatches}`
              : `find_on_page("${findRes.query}"): 0 matches found on page. Try a shorter keyword or check [PAGE_OUTLINE].`;
          const sanitized = sanitizeUntrustedPageContent(rawNote).sanitized;
          task.pendingToolNote = loopGuardNote ? `${sanitized}\n${loopGuardNote}` : sanitized;
          task.history.push({
            turn: task.turnIndex,
            url: freshSnapshot.url,
            actionSummary: `find_on_page("${args.query}")`,
            outcome: `${findRes.totalMatches} match(es)${findRes.scrolledToFirst ? ', scrolled' : ''}`,
          });
          await sessionManager.appendMessage({
            id: `msg-${Date.now()}`,
            role: 'agent',
            text: `Searched page for "${args.query}" (${findRes.totalMatches} match${findRes.totalMatches === 1 ? '' : 'es'})`,
            timestamp: Date.now(),
            model: turnResponse.modelUsed,
            turnTokens: turnTotal,
            steps: [
              {
                id: `step-${Date.now()}`,
                action: 'find_on_page',
                label: args.query,
                status: findRes.totalMatches > 0 ? 'done' : 'failed',
                detail: `${findRes.totalMatches} match(es)`,
              },
            ],
          });
          continue;
        }

        if (call.name === 'scroll_to') {
          const args = call.args as unknown as ScrollToArgs;
          const scrollRes: ScrollToResult = await scrollToTarget(task.tabId, args, freshSnapshot);
          const dir: 'up' | 'down' =
            scrollRes.boundaryReached === 'top' ||
            args.position === 'top' ||
            args.position === 'prev_page'
              ? 'up'
              : 'down';
          const stagnation = evaluateScrollStagnation(
            task.scrollStagnation,
            scrollRes.movedPx,
            dir,
            scrollRes.boundaryReached
          );
          task.scrollStagnation = stagnation.nextState;
          if (stagnation.breakerTripped) {
            task.previousTurnFailed = true;
          }

          const baseNote = `scroll_to: ${scrollRes.message} (moved ${scrollRes.movedPx}px, scrollTop ${scrollRes.scrollTop}/${scrollRes.maxScrollTop}${scrollRes.paneId ? `, pane ${scrollRes.paneId}` : ''})`;
          const extraNotes = [stagnation.note, loopGuardNote].filter(Boolean).join('\n');
          task.pendingToolNote = extraNotes ? `${baseNote}\n${extraNotes}` : baseNote;

          const targetLabel =
            args.text ||
            args.position ||
            args.pane_id ||
            (typeof args.ref_id === 'number' ? `[${args.ref_id}]` : 'target');
          task.history.push({
            turn: task.turnIndex,
            url: freshSnapshot.url,
            actionSummary: `scroll_to(${targetLabel})`,
            outcome: scrollRes.success ? `Moved ${scrollRes.movedPx}px` : scrollRes.message,
          });
          await sessionManager.appendMessage({
            id: `msg-${Date.now()}`,
            role: 'agent',
            text: `Scrolled to ${targetLabel}`,
            timestamp: Date.now(),
            model: turnResponse.modelUsed,
            turnTokens: turnTotal,
            steps: [
              {
                id: `step-${Date.now()}`,
                action: 'scroll_to',
                refId: args.ref_id,
                label: targetLabel,
                status: scrollRes.success ? 'done' : 'failed',
                detail: scrollRes.message,
              },
            ],
          });
          continue;
        }

        if (call.name === 'run_routine') {
          const args = call.args as unknown as RunRoutineArgs;
          let routineSnapshot = freshSnapshot;

          const routineRes = await runLocalRoutine(args, {
            executeStep: async (step) => {
              if (step.action === 'scroll_to') {
                const paneId =
                  step.pane === 'active'
                    ? routineSnapshot.siteProfile?.primaryScrollPaneId ??
                      routineSnapshot.scrollContainers?.[0]?.paneId
                    : step.pane;
                const sRes = await scrollToTarget(
                  task.tabId,
                  {
                    ref_id: step.ref_id,
                    text: step.text,
                    pane_id: paneId,
                    position: step.position,
                  },
                  routineSnapshot
                );
                return {
                  ok: sRes.success,
                  effect: Math.abs(sRes.movedPx) > 0 ? 'content_changed' : 'no_change',
                  detail: sRes.message,
                };
              }

              const macroStep: MacroAction = {
                action: step.action,
                ref_id: step.ref_id,
                text: step.text,
                nth: step.nth,
                value: step.value,
                wait_ms: step.wait_ms,
              };
              const batchOpts = {
                tabId: task.tabId,
                steps: [macroStep],
                snapshot: routineSnapshot,
                mode,
                profile,
                signal: task.abortController.signal,
                registry: task.elementRegistry,
              } as ExecuteMacroOptions;
              const mRes = await executeMacroBatch(batchOpts);
              const out = mRes.outcomes[0];
              if (mRes.abortedReason === 'element_not_found') {
                return {
                  ok: false,
                  targetAbsent: true,
                  effect: 'no_change' as ActionEffectKind,
                  detail: out?.error ?? 'Target element not found',
                };
              }
              const eff: ActionEffectKind =
                out?.effect ?? (mRes.abortedReason === 'navigation' ? 'navigated' : 'no_change');
              return {
                ok: mRes.success,
                effect: eff,
                detail: out?.effectDetail ?? out?.error ?? eff,
              };
            },
            getPageSignature: async () =>
              capturePageSignature(task.tabId).catch(() =>
                fallbackSignatureFromSnapshot(routineSnapshot)
              ),
            detectQuiz: async () => {
              try {
                routineSnapshot = await captureSpatialSnapshot(task.tabId, null);
                task.elementRegistry.registerFromSnapshot(routineSnapshot.elements, task.turnIndex);
                return detectQuizFromSnapshot(routineSnapshot);
              } catch {
                return false;
              }
            },
            getCurrentUrl: async () => {
              const t = await chrome.tabs.get(task.tabId).catch(() => null);
              return t?.url ?? routineSnapshot.url;
            },
            isBudgetReached: () => {
              const m = sessionManager.getState().metrics;
              const cap = m.sessionTokenBudgetCap ?? DEFAULT_USER_PREFS.tokenBudgetCap;
              return shouldPauseForBudget(m.sessionTotalTokens, cap).shouldPause;
            },
            isAborted: () => task.abortController.signal.aborted,
            onProgress: (progress: RoutineProgressState) => {
              void sessionManager.patch({ routineProgress: progress });
            },
          });

          task.routinePagesCompleted += routineRes.completedPages;
          task.lastSnapshot = null; // Force fresh full Spatial-DOM after routine returns
          if (routineRes.stopReason === 'quiz_detected') {
            task.isQuizTurn = true;
          } else if (routineRes.stopReason === 'no_effect_twice') {
            task.previousTurnFailed = true;
          }

          task.pendingToolNote = `run_routine("${args.name ?? 'Local Routine'}") finished: completedPages=${routineRes.completedPages}, iterations=${routineRes.completedIterations}, stopReason=${routineRes.stopReason}. ${routineRes.detail}`;
          task.history.push({
            turn: task.turnIndex,
            url: freshSnapshot.url,
            actionSummary: `run_routine("${args.name ?? 'Local Routine'}")`,
            outcome: `${routineRes.completedPages} pages done · stopped: ${routineRes.stopReason}`,
          });
          await sessionManager.appendMessage({
            id: `msg-${Date.now()}`,
            role: 'agent',
            text: `Routine "${args.name ?? 'Local Routine'}": ${routineRes.completedPages} page${routineRes.completedPages === 1 ? '' : 's'} completed (${routineRes.stopReason})`,
            timestamp: Date.now(),
            model: turnResponse.modelUsed,
            turnTokens: turnTotal,
            steps: [
              {
                id: `step-${Date.now()}`,
                action: 'run_routine',
                label: `${routineRes.completedPages} pages · ${routineRes.stopReason}`,
                status: routineRes.completedPages > 0 ? 'done' : 'failed',
                detail: routineRes.detail,
              },
            ],
          });
          continue;
        }

        if (call.name === 'execute_macro') {
          const args = call.args as unknown as MacroBatchArgs;
          const steps = args.steps ?? [];

          // 2-strike 0px dead-scroll circuit breaker: block repeated same-direction pure scroll loops
          const isPureScrollBatch = steps.length > 0 && steps.every((s) => s.action === 'scroll');
          if (isPureScrollBatch && task.scrollStagnation.consecutiveZeroScrolls >= 2) {
            const reqDir: 'up' | 'down' = (steps[0].delta_y ?? 480) < 0 ? 'up' : 'down';
            if (task.scrollStagnation.lastZeroScrollDirection === reqDir) {
              const breakerNote = `SCROLL_CIRCUIT_BREAKER: Blocked repeated ${reqDir} scroll after ${task.scrollStagnation.consecutiveZeroScrolls} consecutive 0px moves. Do NOT scroll ${reqDir} again. Use find_on_page({ query }), scroll_to({ pane_id | text | position }), or click a visible element.`;
              task.pendingToolNote = breakerNote;
              task.previousTurnFailed = true;
              task.history.push({
                turn: task.turnIndex,
                url: freshSnapshot.url,
                actionSummary: `Blocked dead scroll (${reqDir})`,
                outcome: 'Circuit breaker tripped (0px)',
              });
              await sessionManager.appendMessage({
                id: `msg-${Date.now()}`,
                role: 'agent',
                text: `Blocked repeated 0px ${reqDir} scroll — switching strategy`,
                timestamp: Date.now(),
                model: turnResponse.modelUsed,
                turnTokens: turnTotal,
                tone: 'caution',
                steps: [
                  {
                    id: `step-${Date.now()}`,
                    action: 'scroll',
                    label: `Scroll ${steps[0].delta_y ?? 480}px`,
                    status: 'skipped',
                    detail: 'Blocked by 0px scroll circuit breaker',
                  },
                ],
              });
              continue;
            }
          }

          const batchMsgId = `msg-${Date.now()}`;
          const initialSteps: TimelineStepItem[] = steps.map((s, idx) => {
            const target =
              typeof s.ref_id === 'number'
                ? freshSnapshot.elements.find((e) => e.refId === s.ref_id)
                : undefined;
            return {
              id: `${batchMsgId}-${idx}`,
              action: s.action,
              refId: s.ref_id,
              label:
                target?.label ||
                s.text ||
                (s.action === 'scroll'
                  ? `Scroll ${s.delta_y ?? 480}px`
                  : s.action === 'press_key'
                    ? `Key ${s.value ?? 'Enter'}`
                    : s.value || s.action),
              coords: target ? { cx: target.rect.cx, cy: target.rect.cy } : undefined,
              status: 'pending',
            };
          });

          await sessionManager.appendMessage({
            id: batchMsgId,
            role: 'agent',
            text: args.rationale || `Executing ${initialSteps.length} actions`,
            timestamp: Date.now(),
            model: turnResponse.modelUsed,
            turnTokens: turnTotal,
            steps: initialSteps,
          });

          const stepStates = [...initialSteps];
          const macroOpts = {
            tabId: task.tabId,
            steps,
            snapshot: freshSnapshot,
            mode,
            profile,
            signal: task.abortController.signal,
            registry: task.elementRegistry,
            onStepUpdate: (outcome) => {
              if (stepStates[outcome.index]) {
                stepStates[outcome.index] = {
                  ...stepStates[outcome.index],
                  status: outcome.status,
                  coords: outcome.targetCoords ?? stepStates[outcome.index].coords,
                  detail: outcome.error ?? outcome.effectDetail,
                };
                void sessionManager.updateMessage(batchMsgId, { steps: [...stepStates] });
              }
            },
          } as ExecuteMacroOptions;
          const macroRes = await executeMacroBatch(macroOpts);

          if (macroRes.abortedReason === 'user_stopped') {
            return;
          }

          if (macroRes.abortedReason === 'review_gate' && macroRes.interceptedReview) {
            await sessionManager.patch({
              status: 'awaiting_review',
              pendingReview: macroRes.interceptedReview,
            });
            this.loopRunning = false;
            return;
          }

          // Track 0px scroll stagnation across macro outcomes
          let scrollBreakerNote: string | undefined;
          const scrollOutcomes = macroRes.outcomes.filter((o) => o.action.action === 'scroll');
          const hasNonScrollSuccess = macroRes.outcomes.some(
            (o) => o.action.action !== 'scroll' && o.action.action !== 'wait' && o.status === 'done'
          );
          if (hasNonScrollSuccess) {
            task.scrollStagnation = { consecutiveZeroScrolls: 0, lastZeroScrollDirection: null };
          }
          for (const so of scrollOutcomes) {
            if (typeof so.movedPx === 'number' || so.boundaryReached) {
              const moved = so.movedPx ?? 0;
              const dir: 'up' | 'down' = (so.action.delta_y ?? 480) < 0 ? 'up' : 'down';
              const stagnation = evaluateScrollStagnation(
                task.scrollStagnation,
                moved,
                dir,
                so.boundaryReached
              );
              task.scrollStagnation = stagnation.nextState;
              if (stagnation.note) {
                scrollBreakerNote = stagnation.note;
              }
              if (stagnation.breakerTripped) {
                task.previousTurnFailed = true;
              }
            }
          }

          const clickOutcomes = macroRes.outcomes.filter((o) => o.action.action === 'click');
          const allClicksNoEffect =
            clickOutcomes.length > 0 && clickOutcomes.every((o) => o.effect === 'no_change');
          if (allClicksNoEffect) {
            task.previousTurnFailed = true;
          }

          task.previousTurnFailed = task.previousTurnFailed || !macroRes.success;
          task.history.push({
            turn: task.turnIndex,
            url: freshSnapshot.url,
            actionSummary: args.rationale || `Macro (${macroRes.completedCount}/${macroRes.totalCount})`,
            outcome: macroRes.success
              ? allClicksNoEffect
                ? `Done (${macroRes.completedCount}/${macroRes.totalCount}) · EFFECT: no_change`
                : `Done (${macroRes.completedCount}/${macroRes.totalCount})`
              : `Stopped: ${macroRes.abortedReason}${macroRes.validationAlertText ? ` (${macroRes.validationAlertText})` : ''}`,
          });

          const macroNotes: string[] = [];
          if (macroRes.validationAlertText) {
            macroNotes.push(
              `Validation error appeared on page: "${macroRes.validationAlertText}". Fix the invalid field before continuing.`
            );
          } else if (!macroRes.success) {
            const firstErr = macroRes.outcomes.find((o) => o.error)?.error;
            macroNotes.push(
              `Macro stopped (${macroRes.abortedReason}): ${firstErr ?? 'Check updated Spatial-DOM.'}`
            );
          } else if (allClicksNoEffect) {
            macroNotes.push(
              'EFFECT: no_change — click produced no observable page, heading, or DOM change. Do NOT repeat the same click blindly; verify visibility, scroll pane, or try a text-targeted click.'
            );
          }
          if (scrollBreakerNote) macroNotes.push(scrollBreakerNote);
          if (loopGuardNote) macroNotes.push(loopGuardNote);
          if (macroNotes.length > 0) {
            task.pendingToolNote = macroNotes.join('\n');
          }

          // Small settle pause after clicks/navigation before next perception
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }

        // Unknown tool fallback
        task.pendingToolNote = `Unknown tool "${call.name}". Use one of the declared tools.`;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      logger.error('Orchestrator', 'Task loop error', err);
      await this.finishTask('error', message, 'danger');
    } finally {
      this.loopRunning = false;
    }
  }

  private async finishTask(
    status: 'completed' | 'error',
    summary: string,
    tone: 'success' | 'caution' | 'danger' | 'neutral'
  ): Promise<void> {
    const task = this.activeTask;
    this.activeTask = null;
    this.loopRunning = false;

    if (task) {
      await clearOverlay(task.tabId).catch(() => {});
    }
    await debuggerManager.detachAll();

    const taskSummary: TaskCompletionSummary | undefined = task
      ? {
          taskTotalTokens: task.taskTotalTokens,
          taskLlmCalls: task.taskLlmCalls,
          routinePagesCompleted:
            task.routinePagesCompleted > 0 ? task.routinePagesCompleted : undefined,
        }
      : undefined;

    await sessionManager.patch({
      status,
      debuggerAttached: false,
      pendingReview: null,
      pendingHandoff: null,
      pendingBudgetPause: null,
      lastError: status === 'error' ? summary : undefined,
    });

    const finalMsg = makeMessage(status === 'error' ? 'system' : 'agent', summary, tone);
    if (taskSummary) {
      finalMsg.taskSummary = taskSummary;
    }
    await sessionManager.appendMessage(finalMsg);
  }
}

function makeMessage(
  role: AgentMessage['role'],
  text: string,
  tone: AgentMessage['tone'] = 'neutral'
): AgentMessage {
  return {
    id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role,
    text,
    timestamp: Date.now(),
    tone,
  };
}

export const orchestrator = new AgentOrchestrator();
