import {
  DEFAULT_USER_PREFS,
  getTokenUsageBarState,
} from '../../shared/constants';
import type { AgentTaskStatus, TokenMetrics } from '../../shared/types';

interface TokenUsageBarProps {
  metrics: TokenMetrics;
  tokenBudgetCap?: number;
  status: AgentTaskStatus;
  activeTabDomain: string | null;
  debuggerAttached: boolean;
}

export function formatTokenCount(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(1)}M`;
  }
  if (safe >= 1_000) {
    const k = safe / 1_000;
    return k >= 100 || Number.isInteger(k) ? `${Math.round(k)}k` : `${k.toFixed(1)}k`;
  }
  return String(safe);
}

export function TokenUsageBar({
  metrics,
  tokenBudgetCap,
  status,
  activeTabDomain,
  debuggerAttached,
}: TokenUsageBarProps) {
  const cap =
    tokenBudgetCap ??
    metrics.sessionTokenBudgetCap ??
    DEFAULT_USER_PREFS.tokenBudgetCap;

  const barState = getTokenUsageBarState(metrics.sessionTotalTokens, cap);

  const lastTurnTokens =
    metrics.lastTurnInputTokens +
    metrics.lastTurnOutputTokens +
    (metrics.lastTurnThoughtsTokens ?? 0);
  const displayLastTurn =
    lastTurnTokens > 0 ? lastTurnTokens : metrics.lastSnapshotTokens;

  const rpmRatio =
    metrics.rpmStatus.safeLimit > 0
      ? metrics.rpmStatus.usedInWindow / metrics.rpmStatus.safeLimit
      : 0;
  const rpmDotColor =
    status === 'rate_limited' || rpmRatio >= 0.9
      ? '#C23B3B'
      : rpmRatio >= 0.7
        ? '#C98A24'
        : '#2E7D5B';

  const zoneLabel =
    barState.zone === 'red'
      ? 'High usage'
      : barState.zone === 'yellow'
        ? 'Moderate usage'
        : 'Healthy budget';

  return (
    <div className="bg-surface-muted border-t border-border-hairline px-3 pt-1.5 pb-2 space-y-1.5 select-none">
      <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-ink-secondary tabular-nums">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              debuggerAttached ? 'bg-accent-primary' : 'bg-ink-tertiary'
            }`}
            title={debuggerAttached ? 'CDP Debugger Attached' : 'CDP Debugger Detached'}
          />
          <span className="truncate max-w-[100px]" title={activeTabDomain || 'Idle'}>
            {activeTabDomain || 'Idle'}
          </span>
        </div>

        <div
          className="flex items-center gap-1.5 shrink-0"
          title={`Session: ${metrics.sessionTotalTokens.toLocaleString()} / ${cap.toLocaleString()} tokens (${zoneLabel})`}
        >
          <span className="text-ink-primary font-medium">
            {formatTokenCount(metrics.sessionTotalTokens)} / {formatTokenCount(cap)} tok
          </span>
          <span
            className="font-semibold"
            style={{ color: barState.colorHex }}
            data-testid="token-bar-percent"
          >
            {barState.percent.toFixed(barState.percent >= 10 || barState.percent === 0 ? 0 : 1)}%
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-ink-tertiary tabular-nums">
        <span>
          {displayLastTurn > 0
            ? `Last turn: ${formatTokenCount(displayLastTurn)}t`
            : 'Last turn: 0t'}
        </span>

        <div className="flex items-center gap-1.5 shrink-0 text-ink-secondary">
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{ backgroundColor: rpmDotColor }}
          />
          <span>
            {metrics.retryAfterSeconds
              ? `Wait ${metrics.retryAfterSeconds}s`
              : `${metrics.rpmStatus.usedInWindow}/${metrics.rpmStatus.safeLimit} RPM`}
          </span>
        </div>
      </div>

      <div
        role="progressbar"
        aria-label="Session token budget usage"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(barState.clampedPercent)}
        data-zone={barState.zone}
        data-testid="token-usage-bar"
        className="w-full h-1.5 rounded-full bg-border-hairline overflow-hidden"
      >
        <div
          data-testid="token-usage-fill"
          className="h-full rounded-full transition-all duration-300 ease-out"
          style={{
            width: `${barState.clampedPercent}%`,
            backgroundColor: barState.colorHex,
          }}
        />
      </div>
    </div>
  );
}
