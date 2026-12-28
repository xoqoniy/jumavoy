import { ShieldCheck, SlidersHorizontal, User, Zap } from 'lucide-react';
import { DEFAULT_STEP_LIMIT } from '../../shared/constants';
import type {
  BrainBackendMode,
  BridgeConnectionStatus,
  ExecutionMode,
} from '../../shared/types';
import { BrandMark } from './BrandMark';

interface TopBarProps {
  mode: ExecutionMode;
  onModeChange: (mode: ExecutionMode) => void;
  onOpenVault: () => void;
  onOpenSettings: () => void;
  hasProfileData: boolean;
  backend?: BrainBackendMode;
  bridgeStatus?: BridgeConnectionStatus;
  stepCount?: number;
  stepLimit?: number;
}

export function TopBar({
  mode,
  onModeChange,
  onOpenVault,
  onOpenSettings,
  hasProfileData,
  backend = 'antigravity-bridge',
  bridgeStatus = 'disconnected',
  stepCount = 0,
  stepLimit = DEFAULT_STEP_LIMIT,
}: TopBarProps) {
  const isBridgeBackend = backend === 'antigravity-bridge';
  const bridgeDotColor =
    bridgeStatus === 'connected'
      ? '#2E7D5B'
      : bridgeStatus === 'connecting'
        ? '#C98A24'
        : '#C23B3B';

  const bridgeLabel =
    bridgeStatus === 'connected'
      ? 'Bridge'
      : bridgeStatus === 'connecting'
        ? 'Bridge...'
        : 'Bridge offline';

  return (
    <header className="shrink-0 bg-surface-elevated border-b border-border-hairline">
      <div className="h-[50px] px-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <BrandMark size={24} className="shrink-0" />
          <span className="font-sans font-bold text-[15px] tracking-[-0.02em] text-ink-primary truncate">
            Jumavoy
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <div
            className="flex items-center bg-surface-muted p-0.5 rounded-md border border-border-hairline"
            role="group"
            aria-label="Execution mode"
          >
            <button
              type="button"
              onClick={() => onModeChange('turbo')}
              title="Runs end-to-end autonomously. Pauses only on CAPTCHA, 2FA, or missing login."
              className={`flex items-center gap-1 px-2 py-1 rounded-[5px] text-[11.5px] font-medium transition-colors ${
                mode === 'turbo'
                  ? 'bg-accent-primary text-ink-onAccent'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <Zap className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>Turbo</span>
            </button>

            <button
              type="button"
              onClick={() => onModeChange('review')}
              title="Pauses before Submit, Send, Pay, or Delete with an approval card."
              className={`flex items-center gap-1 px-2 py-1 rounded-[5px] text-[11.5px] font-medium transition-colors ${
                mode === 'review'
                  ? 'bg-ink-primary text-ink-onAccent'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>Review</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenVault}
            title="Profile Vault & Resume"
            aria-label="Open Profile Vault"
            className="relative w-7 h-7 flex items-center justify-center rounded-sm border border-border-hairline bg-surface-elevated text-ink-secondary hover:text-ink-primary hover:border-border-strong transition-colors"
          >
            <User className="w-3.5 h-3.5" strokeWidth={1.5} />
            {hasProfileData && (
              <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-status-success" />
            )}
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            title="Brain & Engine Settings"
            aria-label="Open Settings"
            className="w-7 h-7 flex items-center justify-center rounded-sm border border-border-hairline bg-surface-elevated text-ink-secondary hover:text-ink-primary hover:border-border-strong transition-colors"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      <div className="h-[26px] px-3 bg-surface-muted/70 border-t border-border-hairline flex items-center justify-between gap-2 font-mono text-[10.5px] text-ink-secondary tabular-nums">
        <button
          type="button"
          onClick={onOpenSettings}
          data-testid="topbar-bridge-status"
          title={
            isBridgeBackend
              ? `Antigravity Bridge status: ${bridgeStatus}`
              : 'Using Direct Gemini API'
          }
          className="inline-flex items-center gap-1.5 hover:text-ink-primary transition-colors truncate"
        >
          {isBridgeBackend ? (
            <>
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: bridgeDotColor }}
              />
              <span className="truncate">{bridgeLabel}</span>
            </>
          ) : (
            <>
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: '#2E7D5B' }}
              />
              <span className="truncate">Direct API</span>
            </>
          )}
        </button>

        <span
          data-testid="topbar-step-counter"
          className={`inline-flex items-center px-1.5 py-0.5 rounded-sm border text-[10px] font-medium ${
            stepCount >= stepLimit
              ? 'bg-status-cautionTint border-status-caution/40 text-status-caution'
              : 'bg-surface-elevated border-border-hairline text-ink-primary'
          }`}
        >
          Step {stepCount}/{stepLimit}
        </span>
      </div>
    </header>
  );
}
