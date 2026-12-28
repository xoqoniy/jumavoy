import { useEffect, useRef } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Repeat,
  Square,
} from 'lucide-react';
import type {
  ActionEffectKind,
  RoutineProgressState,
  RoutineStopReason,
} from '../../shared/types';

interface RoutineProgressCardProps {
  progress: RoutineProgressState;
  onStop: () => void;
}

const STOP_REASON_LABELS: Record<RoutineStopReason, string> = {
  completed: 'Completed',
  quiz_detected: 'Quiz detected',
  target_absent: 'Target absent',
  no_effect_twice: 'No effect (2x)',
  url_outside_scope: 'Left scope',
  max_iterations: 'Max iterations',
  budget_reached: 'Budget reached',
  handoff_required: 'Handoff required',
  review_required: 'Review required',
  user_stopped: 'Stopped',
};

function getStopBadgeClasses(reason: RoutineStopReason): string {
  switch (reason) {
    case 'completed':
      return 'bg-status-successTint border-status-success/35 text-status-success';
    case 'quiz_detected':
    case 'review_required':
    case 'handoff_required':
    case 'target_absent':
      return 'bg-status-cautionTint border-status-caution/35 text-status-caution';
    case 'no_effect_twice':
    case 'budget_reached':
    case 'url_outside_scope':
      return 'bg-status-dangerTint border-status-danger/35 text-status-danger';
    default:
      return 'bg-surface-muted border-border-hairline text-ink-secondary';
  }
}

function getEffectBadgeClasses(effect: ActionEffectKind): string {
  switch (effect) {
    case 'navigated':
      return 'bg-status-successTint border-status-success/30 text-status-success';
    case 'content_changed':
      return 'bg-status-successTint border-status-success/30 text-status-success';
    case 'no_change':
      return 'bg-status-cautionTint border-status-caution/35 text-status-caution';
  }
}

export function RoutineProgressCard({
  progress,
  onStop,
}: RoutineProgressCardProps) {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [progress.iterations.length]);

  const headerTitle =
    progress.completedPages > 0
      ? `Routine: page ${progress.completedPages} completed`
      : progress.running
        ? `Routine running · ${progress.name || 'Local loop'}`
        : `Routine finished · ${progress.name || 'Local loop'}`;

  return (
    <div
      data-testid="routine-progress-card"
      className="bg-surface-elevated border border-border-hairline border-l-[3px] border-l-accent-primary rounded-md shadow-card overflow-hidden"
    >
      <div className="px-3 py-2.5 flex items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0">
          {progress.running ? (
            <Loader2
              className="w-4 h-4 text-accent-primary animate-spin shrink-0 mt-0.5"
              strokeWidth={1.5}
            />
          ) : progress.stopReason === 'completed' ? (
            <CheckCircle2
              className="w-4 h-4 text-status-success shrink-0 mt-0.5"
              strokeWidth={1.5}
            />
          ) : progress.stopReason ? (
            <AlertCircle
              className="w-4 h-4 text-status-caution shrink-0 mt-0.5"
              strokeWidth={1.5}
            />
          ) : (
            <Repeat
              className="w-4 h-4 text-ink-secondary shrink-0 mt-0.5"
              strokeWidth={1.5}
            />
          )}

          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-ink-secondary">
                {progress.name || 'Local Routine'}
              </p>
              <span className="font-mono text-[10px] text-ink-tertiary tabular-nums">
                {progress.currentIteration}/{progress.maxIterations}
              </span>
            </div>
            <h3 className="text-[12.5px] font-semibold text-ink-primary leading-[1.35] truncate">
              {headerTitle}
            </h3>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!progress.running && progress.stopReason && (
            <span
              data-stop-reason={progress.stopReason}
              className={`px-2 py-0.5 rounded-sm border font-mono text-[10px] font-medium ${getStopBadgeClasses(
                progress.stopReason
              )}`}
            >
              {STOP_REASON_LABELS[progress.stopReason] ?? progress.stopReason}
            </span>
          )}

          {progress.running && (
            <button
              type="button"
              onClick={onStop}
              className="h-7 px-2.5 rounded-sm bg-status-dangerTint border border-status-danger/40 hover:border-status-danger text-status-danger text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <Square className="w-3 h-3 fill-current" strokeWidth={1.5} />
              <span>Stop</span>
            </button>
          )}
        </div>
      </div>

      {progress.iterations.length > 0 && (
        <div
          ref={listRef}
          className="max-h-[144px] overflow-y-auto border-t border-border-hairline divide-y divide-border-hairline/70 bg-canvas/40"
        >
          {progress.iterations.map((item) => (
            <div
              key={`${item.iteration}-${item.timestamp}`}
              className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11.5px]"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono text-[10.5px] text-ink-tertiary tabular-nums shrink-0">
                  #{item.iteration}
                </span>
                <span
                  className="text-ink-primary truncate"
                  title={item.heading || item.detail}
                >
                  {item.heading || item.detail || 'Routine step'}
                </span>
              </div>

              <span
                className={`shrink-0 px-1.5 py-0.5 rounded-sm border font-mono text-[10px] ${getEffectBadgeClasses(
                  item.effect
                )}`}
              >
                {item.effect}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
