import { AlertTriangle } from 'lucide-react';
import { BUDGET_EXTENSION_STEP } from '../../shared/constants';
import type { BudgetPauseState } from '../../shared/types';
import { formatTokenCount } from './TokenUsageBar';

interface BudgetPauseCardProps {
  pause: BudgetPauseState;
  onContinue: (pauseId: string, extraTokens?: number) => void;
  onStop: (pauseId: string) => void;
}

export function BudgetPauseCard({
  pause,
  onContinue,
  onStop,
}: BudgetPauseCardProps) {
  const extraTokens =
    pause.extensionAmount > 0 ? pause.extensionAmount : BUDGET_EXTENSION_STEP;
  const roundedPercent = Math.round(pause.percentUsed);

  return (
    <div
      data-testid="budget-pause-card"
      className="bg-status-dangerTint border border-status-danger/50 border-l-[3px] border-l-status-danger rounded-md shadow-card p-3 space-y-2.5"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle
          className="w-4 h-4 text-status-danger shrink-0 mt-0.5"
          strokeWidth={1.5}
        />
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-status-danger">
            {pause.reason === 'task_cap'
              ? 'Task Token Ceiling Reached'
              : 'Token Budget Cap Reached'}
          </p>
          <h3 className="text-[13px] font-semibold text-ink-primary leading-[1.35]">
            Task paused to protect your token budget
          </h3>
        </div>
      </div>

      <div className="bg-surface-elevated border border-border-hairline rounded-sm px-2.5 py-1.5 font-mono text-[11px] text-ink-primary tabular-nums flex items-center justify-between gap-2">
        <span>
          {formatTokenCount(pause.sessionTotalTokens)} /{' '}
          {formatTokenCount(pause.budgetCap)} tok
        </span>
        <span className="font-semibold text-status-danger">
          {roundedPercent}%
        </span>
      </div>

      <p className="text-[12px] text-ink-secondary leading-[1.45]">
        Continue to add +{formatTokenCount(extraTokens)} tokens to the active
        cap, or stop the task here.
      </p>

      <div className="flex items-center gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => onContinue(pause.pauseId, extraTokens)}
          className="flex-1 h-8 rounded-sm bg-accent-primary hover:bg-accent-hover text-ink-onAccent text-[12px] font-medium transition-colors"
        >
          Continue (+{formatTokenCount(extraTokens)})
        </button>
        <button
          type="button"
          onClick={() => onStop(pause.pauseId)}
          className="h-8 px-3 rounded-sm bg-surface-elevated border border-border-hairline hover:border-border-strong text-[12px] font-medium text-ink-primary transition-colors"
        >
          Stop
        </button>
      </div>
    </div>
  );
}
