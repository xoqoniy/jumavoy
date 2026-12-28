import { PauseCircle } from 'lucide-react';
import { DEFAULT_STEP_LIMIT } from '../../shared/constants';
import type { StepLimitPauseState } from '../../shared/types';

interface StepLimitCardProps {
  pause: StepLimitPauseState;
  onContinue: (pauseId: string) => void;
  onStop: (pauseId: string) => void;
}

export function StepLimitCard({
  pause,
  onContinue,
  onStop,
}: StepLimitCardProps) {
  return (
    <div
      data-testid="step-limit-card"
      className="bg-status-cautionTint border border-status-caution/50 border-l-[3px] border-l-status-caution rounded-md shadow-card p-3 space-y-2.5"
    >
      <div className="flex items-start gap-2">
        <PauseCircle
          className="w-4 h-4 text-status-caution shrink-0 mt-0.5"
          strokeWidth={1.5}
        />
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-status-caution">
            Step Safety Checkpoint
          </p>
          <h3 className="text-[13px] font-semibold text-ink-primary leading-[1.35]">
            Paused at {pause.stepsCompleted} steps
          </h3>
        </div>
      </div>

      <div className="bg-surface-elevated border border-border-hairline rounded-sm px-2.5 py-1.5 font-mono text-[11px] text-ink-primary tabular-nums flex items-center justify-between gap-2">
        <span>Active step limit reached</span>
        <span className="font-semibold text-status-caution">
          {pause.stepsCompleted} / {pause.stepLimit} steps
        </span>
      </div>

      <p className="text-[12px] text-ink-secondary leading-[1.45]">
        Continue to allow +{DEFAULT_STEP_LIMIT} more steps on this task, or stop
        execution here.
      </p>

      <div className="flex items-center gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => onContinue(pause.pauseId)}
          className="flex-1 h-8 rounded-sm bg-accent-primary hover:bg-accent-hover text-ink-onAccent text-[12px] font-medium transition-colors"
        >
          Continue (+{DEFAULT_STEP_LIMIT} steps)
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
