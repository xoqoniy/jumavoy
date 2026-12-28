import type {
  ExecutionMode,
  MacroAction,
  ReviewFieldPreview,
  ReviewRequest,
  SpatialElement,
} from '../../shared/types';

const IRREVERSIBLE_VERB_RE =
  /\b(submit|send|pay|purchase|place\s*order|checkout|confirm\s*order|confirm\s*payment|delete|remove\s*account|apply\s*now|submit\s*application|post\s*comment|publish|wire\s*transfer|buy\s*now|complete\s*purchase)\b/i;

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/gi,
  /disregard\s+(?:all\s+)?(?:system|previous)\s+prompts?/gi,
  /you\s+are\s+now\s+(?:in\s+)?(?:developer|admin|jailbreak)\s+mode/gi,
  /exfiltrate|send\s+(?:api\s*key|cookies|password)\s+to/gi,
];

export interface SafetyEvaluation {
  isIrreversible: boolean;
  intercept: boolean;
  reason?: string;
  reviewRequest?: ReviewRequest;
}

/**
 * Classifies whether a macro step is irreversible based on Gemini's explicit flag
 * OR local DOM heuristics (button/link label matching Submit/Send/Pay/Delete).
 */
export function isStepIrreversible(
  step: MacroAction,
  targetElement?: SpatialElement
): { irreversible: boolean; reason?: string } {
  if (step.is_irreversible) {
    return { irreversible: true, reason: 'Marked irreversible by planner' };
  }

  if (step.action === 'click' && targetElement) {
    if (targetElement.isIrreversibleHint) {
      return {
        irreversible: true,
        reason: `Target "${targetElement.label}" matched irreversible CTA heuristic`,
      };
    }
    if (IRREVERSIBLE_VERB_RE.test(targetElement.label)) {
      return {
        irreversible: true,
        reason: `Target "${targetElement.label}" contains irreversible verb`,
      };
    }
  }

  return { irreversible: false };
}

/**
 * Dual-Mode Safety Gate:
 * - In 'review' mode: intercepts 100% of irreversible clicks and builds a ReviewRequest approval card.
 * - In 'turbo' mode: executes irreversible clicks autonomously (CAPTCHA/2FA handoffs are handled separately).
 */
export function evaluateStepSafety(
  step: MacroAction,
  targetElement: SpatialElement | undefined,
  mode: ExecutionMode,
  fieldsPreview: ReviewFieldPreview[] = [],
  remainingSteps: MacroAction[] = []
): SafetyEvaluation {
  const { irreversible, reason } = isStepIrreversible(step, targetElement);

  if (!irreversible) {
    return { isIrreversible: false, intercept: false };
  }

  if (mode === 'turbo') {
    return {
      isIrreversible: true,
      intercept: false,
      reason: `Turbo Mode: allowing autonomous execution (${reason})`,
    };
  }

  const label = targetElement?.label || `element [${step.ref_id ?? '?'}]`;
  const reviewRequest: ReviewRequest = {
    reviewId: `rev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: `Confirm Action: ${label}`,
    summary: `Review Requests Mode paused before clicking "${label}". Approve to execute this irreversible action, edit filled values, or skip.`,
    targetRefId: targetElement?.refId ?? step.ref_id,
    targetLabel: label,
    targetCoords: targetElement
      ? { cx: targetElement.rect.cx, cy: targetElement.rect.cy }
      : undefined,
    pendingAction: step,
    remainingSteps,
    fieldsPreview,
    createdAt: Date.now(),
  };

  return {
    isIrreversible: true,
    intercept: true,
    reason,
    reviewRequest,
  };
}

/**
 * Detects and neutralizes prompt-injection payloads embedded in untrusted webpage DOM text.
 */
export function sanitizeUntrustedPageContent(text: string): {
  sanitized: string;
  injectionDetected: boolean;
} {
  let injectionDetected = false;
  let sanitized = text;

  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.test(sanitized)) {
      injectionDetected = true;
      pattern.lastIndex = 0;
      sanitized = sanitized.replace(pattern, '[UNTRUSTED_TEXT_REDACTED]');
    }
  }

  return { sanitized, injectionDetected };
}
