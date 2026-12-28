import type { PageSignature } from '../../shared/types';

export type LoopGuardAction = 'allow' | 'inject_note' | 'escalate_flash' | 'pause';

export type LoopGuardPauseReason = 'repeated_action' | 'no_progress';

export interface LoopGuardInput {
  tool: string;
  args: unknown;
  signature: PageSignature;
  progressKey?: string;
}

export interface LoopGuardDecision {
  repeatCount: number;
  turnsWithoutProgress: number;
  action: LoopGuardAction;
  note?: string;
  reason?: LoopGuardPauseReason;
}

function stableNormalize(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.trim().replace(/\s+/g, ' ').toLowerCase();
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(stableNormalize);
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    const v = obj[key];
    if (v !== undefined) {
      sorted[key] = stableNormalize(v);
    }
  }
  return sorted;
}

function summarizeCall(tool: string, args: unknown): string {
  try {
    const raw = JSON.stringify(args ?? {});
    const compact = raw.length > 120 ? `${raw.slice(0, 117)}...` : raw;
    return `${tool}(${compact})`;
  } catch {
    return `${tool}(...)`;
  }
}

export class LoopGuard {
  private fingerprintCounts = new Map<string, number>();
  private recentFailedCalls: string[] = [];
  private lastProgressKey: string | null = null;
  private turnsWithoutProgress = 0;

  reset(): void {
    this.fingerprintCounts.clear();
    this.recentFailedCalls = [];
    this.lastProgressKey = null;
    this.turnsWithoutProgress = 0;
  }

  recordTurn(input: LoopGuardInput): LoopGuardDecision {
    const { tool, args, signature } = input;
    const normalizedArgs = JSON.stringify(stableNormalize(args ?? {}));
    const sigKey = `${signature.url}|${signature.activeHeading}|${signature.scrollHeight}|${signature.targetStateHash}`;
    const fingerprint = `${tool}|${normalizedArgs}|${sigKey}`;

    const repeatCount = (this.fingerprintCounts.get(fingerprint) ?? 0) + 1;
    this.fingerprintCounts.set(fingerprint, repeatCount);

    const progressKey =
      input.progressKey ??
      `${signature.url}|${signature.activeHeading}|${signature.targetStateHash}`;

    if (this.lastProgressKey === null || this.lastProgressKey !== progressKey) {
      this.lastProgressKey = progressKey;
      this.turnsWithoutProgress = 1;
    } else {
      this.turnsWithoutProgress += 1;
    }

    const callLabel = summarizeCall(tool, args);

    if (repeatCount >= 4) {
      return {
        repeatCount,
        turnsWithoutProgress: this.turnsWithoutProgress,
        action: 'pause',
        reason: 'repeated_action',
        note: `LOOP_GUARD_PAUSE: Repeated ${callLabel} ${repeatCount} times with no page state change. Pausing for user guidance.`,
      };
    }

    if (repeatCount === 3) {
      this.trackFailedCall(callLabel);
      return {
        repeatCount,
        turnsWithoutProgress: this.turnsWithoutProgress,
        action: 'escalate_flash',
        note: `LOOP_GUARD_ESCALATE: ${callLabel} repeated 3 times without changing the page. Escalating to Flash model. Previously failed: ${this.recentFailedCalls.join('; ')}. Try a different tool, text-targeted click, or inspect the page state carefully.`,
      };
    }

    if (repeatCount === 2) {
      this.trackFailedCall(callLabel);
      return {
        repeatCount,
        turnsWithoutProgress: this.turnsWithoutProgress,
        action: 'inject_note',
        note: `LOOP_GUARD_NOTE: You already called ${callLabel} on this exact page state with no change. Do NOT repeat it. Previously failed: ${this.recentFailedCalls.join('; ')}. Switch strategy (e.g. use text-targeted click, scroll_to, run_routine, or click a different visible element).`,
      };
    }

    if (this.turnsWithoutProgress >= 4) {
      return {
        repeatCount,
        turnsWithoutProgress: this.turnsWithoutProgress,
        action: 'pause',
        reason: 'no_progress',
        note: `PROGRESS_GUARD_PAUSE: ${this.turnsWithoutProgress} consecutive turns elapsed without any URL, heading, or target state progress. Pausing for user guidance.`,
      };
    }

    return {
      repeatCount,
      turnsWithoutProgress: this.turnsWithoutProgress,
      action: 'allow',
    };
  }

  private trackFailedCall(label: string): void {
    if (!this.recentFailedCalls.includes(label)) {
      this.recentFailedCalls.push(label);
      if (this.recentFailedCalls.length > 5) {
        this.recentFailedCalls.shift();
      }
    }
  }
}
