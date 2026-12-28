import { ShieldCheck, SlidersHorizontal, User, Zap } from 'lucide-react';
import type { ExecutionMode } from '../../shared/types';
import { BrandMark } from './BrandMark';

interface TopBarProps {
  mode: ExecutionMode;
  onModeChange: (mode: ExecutionMode) => void;
  onOpenVault: () => void;
  onOpenSettings: () => void;
  hasProfileData: boolean;
}

export function TopBar({
  mode,
  onModeChange,
  onOpenVault,
  onOpenSettings,
  hasProfileData,
}: TopBarProps) {
  return (
    <header className="h-[52px] shrink-0 bg-surface-elevated border-b border-border-hairline px-3 flex items-center justify-between gap-2">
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
          title="API Key & Settings"
          aria-label="Open Settings"
          className="w-7 h-7 flex items-center justify-center rounded-sm border border-border-hairline bg-surface-elevated text-ink-secondary hover:text-ink-primary hover:border-border-strong transition-colors"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      </div>
    </header>
  );
}
