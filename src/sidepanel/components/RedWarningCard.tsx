import { useEffect, useRef, useState } from 'react';
import { AlertOctagon, Clock, Lock, ShieldAlert } from 'lucide-react';
import type {
  RedWarningDecision,
  RedWarningPayload,
} from '../../shared/types';

interface RedWarningCardProps {
  warning: RedWarningPayload;
  onDecision: (decision: RedWarningDecision) => void;
}

export function RedWarningCard({ warning, onDecision }: RedWarningCardProps) {
  const [step, setStep] = useState<1 | 2>(1);
  const [typedDomain, setTypedDomain] = useState('');
  const [remainingSec, setRemainingSec] = useState(() => {
    const msLeft = Math.max(0, warning.createdAt + warning.timeoutMs - Date.now());
    return Math.ceil(msLeft / 1000);
  });
  const submittedRef = useRef(false);

  const isLevel2 = warning.level === 2;
  const expectedDomain = (warning.requiredDomainInput || warning.domain || '').trim();
  const domainMatches =
    expectedDomain.length > 0 &&
    typedDomain.trim().toLowerCase() === expectedDomain.toLowerCase();

  useEffect(() => {
    submittedRef.current = false;
    setStep(1);
    setTypedDomain('');

    const updateCountdown = () => {
      const msLeft = Math.max(0, warning.createdAt + warning.timeoutMs - Date.now());
      const sec = Math.ceil(msLeft / 1000);
      setRemainingSec(sec);
      if (msLeft <= 0 && !submittedRef.current) {
        submittedRef.current = true;
        onDecision({
          warningId: warning.warningId,
          approved: false,
        });
      }
    };

    updateCountdown();
    const timerId = window.setInterval(updateCountdown, 500);
    return () => window.clearInterval(timerId);
  }, [warning.warningId, warning.createdAt, warning.timeoutMs, onDecision]);

  const handleCancel = () => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    onDecision({
      warningId: warning.warningId,
      approved: false,
    });
  };

  const handleConfirm = () => {
    if (submittedRef.current) return;
    if (isLevel2 && !domainMatches) return;
    submittedRef.current = true;
    onDecision({
      warningId: warning.warningId,
      approved: true,
      typedDomain: isLevel2 ? typedDomain.trim() : undefined,
    });
  };

  return (
    <div
      data-testid="red-warning-card"
      role="alertdialog"
      aria-labelledby={`red-warning-title-${warning.warningId}`}
      className="bg-[#F9E8E8] border-2 border-[#C23B3B] rounded-md shadow-card p-3.5 space-y-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0">
          {isLevel2 ? (
            <AlertOctagon
              className="w-4 h-4 text-[#C23B3B] shrink-0 mt-0.5"
              strokeWidth={1.5}
            />
          ) : (
            <ShieldAlert
              className="w-4 h-4 text-[#C23B3B] shrink-0 mt-0.5"
              strokeWidth={1.5}
            />
          )}
          <div className="min-w-0">
            <span className="inline-flex items-center px-1.5 py-0.5 rounded-sm bg-[#C23B3B] text-ink-onAccent text-[10px] font-semibold uppercase tracking-[0.06em]">
              {isLevel2 ? 'Double Confirmation · Money / Card' : 'Red Warning'}
            </span>
            <h3
              id={`red-warning-title-${warning.warningId}`}
              className="mt-1 text-[13.5px] font-bold text-ink-primary leading-[1.3]"
            >
              {warning.title}
            </h3>
          </div>
        </div>

        <div
          data-testid="red-warning-countdown"
          title="Auto-cancels when timer reaches 0s"
          className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm bg-surface-elevated border border-[#C23B3B]/40 font-mono text-[10.5px] font-semibold text-[#C23B3B] tabular-nums"
        >
          <Clock className="w-3 h-3" strokeWidth={1.5} />
          <span>{remainingSec}s</span>
        </div>
      </div>

      <p className="text-[12px] text-ink-primary leading-[1.45]">
        {warning.reason}
      </p>

      <div className="bg-surface-elevated border border-[#C23B3B]/30 rounded-sm divide-y divide-border-hairline text-[11.5px]">
        <div className="px-2.5 py-1.5 flex items-start justify-between gap-2">
          <span className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-ink-secondary shrink-0">
            Action
          </span>
          <span className="font-medium text-ink-primary text-right break-words">
            {warning.actionDescription}
          </span>
        </div>

        <div className="px-2.5 py-1.5 flex items-center justify-between gap-2">
          <span className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-ink-secondary shrink-0">
            Domain
          </span>
          <span className="font-mono text-[11px] font-semibold text-ink-primary truncate">
            {warning.domain}
          </span>
        </div>

        {warning.amount && (
          <div className="px-2.5 py-1.5 flex items-center justify-between gap-2 bg-[#F9E8E8]/60">
            <span className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-[#C23B3B] shrink-0">
              Amount
            </span>
            <span className="font-mono text-[12px] font-bold text-[#C23B3B] tabular-nums">
              {warning.amount}
            </span>
          </div>
        )}
      </div>

      {warning.dataPreview.length > 0 && (
        <div className="space-y-1">
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-ink-secondary">
            Data Being Sent
          </p>
          <div className="bg-surface-elevated border border-border-hairline rounded-sm overflow-hidden">
            <table className="w-full text-left border-collapse text-[11.5px]">
              <tbody className="divide-y divide-border-hairline">
                {warning.dataPreview.map((row, idx) => (
                  <tr key={`${row.label}-${idx}`}>
                    <th className="px-2.5 py-1.5 font-medium text-ink-secondary w-[38%] align-top">
                      {row.label}
                    </th>
                    <td className="px-2.5 py-1.5 font-mono text-[11px] text-ink-primary break-all align-top">
                      {row.value}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!isLevel2 && (
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={handleCancel}
            className="flex-1 h-9 rounded-sm bg-surface-elevated border border-border-strong hover:bg-surface-muted text-ink-primary text-[12px] font-semibold transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className="flex-1 h-9 rounded-sm bg-[#C23B3B] hover:bg-[#A63030] text-ink-onAccent text-[12px] font-semibold transition-colors"
          >
            Confirm Action
          </button>
        </div>
      )}

      {isLevel2 && step === 1 && (
        <div className="space-y-2 pt-0.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCancel}
              className="flex-1 h-9 rounded-sm bg-surface-elevated border border-border-strong hover:bg-surface-muted text-ink-primary text-[12px] font-semibold transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="flex-1 h-9 rounded-sm bg-[#C23B3B] hover:bg-[#A63030] text-ink-onAccent text-[12px] font-semibold transition-colors"
            >
              Continue to Domain Check
            </button>
          </div>
        </div>
      )}

      {isLevel2 && step === 2 && (
        <div className="space-y-2.5 pt-1 border-t border-[#C23B3B]/30">
          <div className="space-y-1">
            <label
              htmlFor={`domain-confirm-${warning.warningId}`}
              className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-primary"
            >
              <Lock className="w-3.5 h-3.5 text-[#C23B3B]" strokeWidth={1.5} />
              <span>
                Type <span className="font-mono text-[#C23B3B]">{expectedDomain}</span> to unlock confirmation
              </span>
            </label>
            <input
              id={`domain-confirm-${warning.warningId}`}
              type="text"
              value={typedDomain}
              onChange={(e) => setTypedDomain(e.target.value)}
              placeholder={expectedDomain}
              autoComplete="off"
              spellCheck={false}
              className="w-full font-mono text-[12px] bg-surface-elevated text-ink-primary placeholder:text-ink-tertiary border border-[#C23B3B]/60 focus:border-[#C23B3B] focus:outline-none rounded-sm px-2.5 py-1.5"
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCancel}
              className="h-9 px-3.5 rounded-sm bg-surface-elevated border border-border-strong hover:bg-surface-muted text-ink-primary text-[12px] font-semibold transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={!domainMatches}
              className="flex-1 h-9 rounded-sm bg-[#C23B3B] hover:bg-[#A63030] disabled:opacity-40 disabled:cursor-not-allowed text-ink-onAccent text-[12px] font-semibold transition-colors"
            >
              Confirm Payment / Action
            </button>
          </div>
        </div>
      )}

      <p className="text-[10.5px] text-ink-secondary">
        Auto-cancels in {remainingSec}s if no action is taken.
      </p>
    </div>
  );
}
