import type {
  ActionEffectKind,
  PageSignature,
  RoutineIterationRecord,
  RoutineProgressState,
  RoutineResult,
  RoutineStepSpec,
  RoutineStopReason,
  RunRoutineArgs,
} from '../../shared/types';
import { DEFAULT_MAX_ROUTINE_ITERATIONS } from '../../shared/constants';

export interface RoutineStepExecutionResult {
  ok: boolean;
  effect?: ActionEffectKind;
  detail?: string;
  targetAbsent?: boolean;
}

export interface RoutineExecutionHooks {
  executeStep: (step: RoutineStepSpec) => Promise<RoutineStepExecutionResult>;
  getPageSignature: () => Promise<PageSignature>;
  detectQuiz: () => Promise<boolean>;
  getCurrentUrl: () => Promise<string>;
  isBudgetReached?: () => boolean;
  isAborted?: () => boolean;
  onProgress?: (progress: RoutineProgressState) => void;
}

const DEFAULT_UNTIL: RoutineStopReason[] = [
  'target_absent',
  'no_effect_twice',
  'quiz_detected',
  'url_outside_scope',
];

function rankEffect(effect: ActionEffectKind): number {
  if (effect === 'navigated') return 2;
  if (effect === 'content_changed') return 1;
  return 0;
}

function inferSignatureEffect(before: PageSignature, after: PageSignature): ActionEffectKind {
  if (after.url && before.url && after.url !== before.url) {
    return 'navigated';
  }
  if (
    after.activeHeading !== before.activeHeading ||
    after.targetStateHash !== before.targetStateHash ||
    after.scrollHeight !== before.scrollHeight
  ) {
    return 'content_changed';
  }
  return 'no_change';
}

export async function runLocalRoutine(
  args: RunRoutineArgs,
  hooks: RoutineExecutionHooks
): Promise<RoutineResult> {
  const maxIterations = Math.max(
    1,
    Math.min(50, Math.round(args.max_iterations ?? DEFAULT_MAX_ROUTINE_ITERATIONS))
  );
  const steps = args.steps ?? [];
  const untilSet = new Set<RoutineStopReason>(
    args.until && args.until.length > 0 ? args.until : DEFAULT_UNTIL
  );
  const routineId = `routine-${Date.now()}`;
  const routineName = args.name?.trim() || 'Local Routine';

  const iterations: RoutineIterationRecord[] = [];
  let completedPages = 0;
  let completedIterations = 0;
  let consecutiveNoEffect = 0;
  let stopReason: RoutineStopReason = 'max_iterations';
  let stopDetail = `Reached max_iterations (${maxIterations}).`;

  const emitProgress = (running: boolean, reason?: RoutineStopReason) => {
    hooks.onProgress?.({
      routineId,
      name: routineName,
      running,
      currentIteration: completedIterations,
      maxIterations,
      completedPages,
      stopReason: reason,
      iterations: [...iterations],
    });
  };

  if (steps.length === 0) {
    stopReason = 'completed';
    stopDetail = 'No steps provided to run_routine.';
    emitProgress(false, stopReason);
    return {
      completedIterations: 0,
      completedPages: 0,
      stopReason,
      detail: stopDetail,
      iterations,
    };
  }

  emitProgress(true);

  const hasActionStep = steps.some((s) => s.action === 'click' || s.action === 'press_key');

  for (let iter = 1; iter <= maxIterations; iter++) {
    if (hooks.isAborted?.()) {
      stopReason = 'user_stopped';
      stopDetail = 'Routine stopped by user.';
      break;
    }

    if (hooks.isBudgetReached?.()) {
      stopReason = 'budget_reached';
      stopDetail = 'Token budget cap reached during routine.';
      break;
    }

    if (args.url_scope_prefix) {
      const currentUrl = await hooks.getCurrentUrl();
      if (currentUrl && !currentUrl.startsWith(args.url_scope_prefix)) {
        stopReason = 'url_outside_scope';
        stopDetail = `Navigated outside url_scope_prefix (${currentUrl}).`;
        break;
      }
    }

    if (untilSet.has('quiz_detected')) {
      const isQuiz = await hooks.detectQuiz();
      if (isQuiz) {
        stopReason = 'quiz_detected';
        stopDetail = 'Quiz or knowledge check detected; returning control to LLM.';
        break;
      }
    }

    const beforeSig = await hooks.getPageSignature();
    let bestOverallEffect: ActionEffectKind = 'no_change';
    let bestActionEffect: ActionEffectKind = 'no_change';
    let lastDetail = '';
    let abortedMidIter: RoutineStopReason | null = null;

    for (const step of steps) {
      if (hooks.isAborted?.()) {
        abortedMidIter = 'user_stopped';
        lastDetail = 'Routine stopped by user.';
        break;
      }

      const stepRes = await hooks.executeStep(step);
      if (stepRes.detail) {
        lastDetail = stepRes.detail;
      }

      if (stepRes.targetAbsent) {
        abortedMidIter = 'target_absent';
        lastDetail = stepRes.detail || `Target "${step.text ?? step.ref_id ?? step.action}" not found.`;
        break;
      }

      const eff: ActionEffectKind = stepRes.effect ?? 'no_change';
      if (rankEffect(eff) > rankEffect(bestOverallEffect)) {
        bestOverallEffect = eff;
      }
      if (
        (step.action === 'click' || step.action === 'press_key') &&
        rankEffect(eff) > rankEffect(bestActionEffect)
      ) {
        bestActionEffect = eff;
      }
    }

    if (abortedMidIter) {
      stopReason = abortedMidIter;
      stopDetail = lastDetail || `Stopped: ${abortedMidIter}`;
      break;
    }

    const afterSig = await hooks.getPageSignature();
    const sigEffect = inferSignatureEffect(beforeSig, afterSig);

    // If the routine has a click/press_key step, require either that action or the page signature
    // (URL/heading/targetStateHash/scrollHeight) to report a change so pure scrolling doesn't mask a dead click.
    let iterEffect: ActionEffectKind;
    if (hasActionStep) {
      iterEffect =
        rankEffect(bestActionEffect) >= rankEffect(sigEffect) ? bestActionEffect : sigEffect;
    } else {
      iterEffect =
        rankEffect(bestOverallEffect) >= rankEffect(sigEffect) ? bestOverallEffect : sigEffect;
    }

    completedIterations = iter;
    if (iterEffect === 'navigated' || iterEffect === 'content_changed') {
      completedPages += 1;
      consecutiveNoEffect = 0;
    } else {
      consecutiveNoEffect += 1;
    }

    iterations.push({
      iteration: iter,
      heading: beforeSig.activeHeading || afterSig.activeHeading || `Page ${iter}`,
      effect: iterEffect,
      detail: lastDetail || iterEffect,
      timestamp: Date.now(),
    });

    emitProgress(true);

    if (untilSet.has('no_effect_twice') && consecutiveNoEffect >= 2) {
      stopReason = 'no_effect_twice';
      stopDetail = `Two consecutive routine iterations produced no_change (at "${afterSig.activeHeading || afterSig.url}").`;
      break;
    }
  }

  emitProgress(false, stopReason);

  return {
    completedIterations,
    completedPages,
    stopReason,
    detail: stopDetail,
    iterations,
  };
}
