import { Lock } from 'lucide-react';
import type { HumanHandoffState } from '../../shared/types';

interface HandoffBannerProps {
  handoff: HumanHandoffState;
  onResume: (handoffId: string) => void;
  onCancel: (handoffId: string) => void;
}

export function HandoffBanner({ handoff, onResume, onCancel }: HandoffBannerProps) {
  return (
    <div className="bg-status-cautionTint border border-status-caution rounded-md p-3 space-y-2.5">
      <div className="flex items-start gap-2">
        <Lock
          className="w-4 h-4 text-status-caution shrink-0 mt-0.5"
          strokeWidth={1.5}
        />
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-status-caution">
            Human Verification Required
          </p>
          <p className="text-[12.5px] font-medium text-ink-primary mt-0.5">
            {handoff.domain}
          </p>
        </div>
      </div>

      <p className="text-[12px] text-ink-secondary leading-[1.45]">{handoff.message}</p>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onResume(handoff.handoffId)}
          className="flex-1 h-8 rounded-sm bg-ink-primary hover:bg-ink-primary/90 text-ink-onAccent text-[12px] font-medium transition-colors"
        >
          I&apos;ve Completed It — Resume
        </button>
        <button
          type="button"
          onClick={() => onCancel(handoff.handoffId)}
          className="h-8 px-2.5 rounded-sm bg-surface-elevated border border-border-hairline hover:border-border-strong text-[12px] font-medium text-ink-secondary hover:text-ink-primary transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
