import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type {
  ReviewFieldPreview,
  ReviewRequest,
  ReviewResponse,
} from '../../shared/types';

interface ReviewApprovalCardProps {
  review: ReviewRequest;
  onDecision: (response: ReviewResponse) => void;
}

export function ReviewApprovalCard({ review, onDecision }: ReviewApprovalCardProps) {
  const [editing, setEditing] = useState(false);
  const [fields, setFields] = useState<ReviewFieldPreview[]>(review.fieldsPreview ?? []);

  const handleFieldChange = (index: number, value: string) => {
    setFields((prev) => prev.map((f, i) => (i === index ? { ...f, value } : f)));
  };

  return (
    <div className="bg-surface-elevated border border-border-hairline border-l-[3px] border-l-status-caution rounded-md shadow-card p-3 space-y-2.5">
      <div className="flex items-start gap-2">
        <ShieldAlert
          className="w-4 h-4 text-status-caution shrink-0 mt-0.5"
          strokeWidth={1.5}
        />
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-status-caution">
            Review Request
          </p>
          <h3 className="text-[13px] font-semibold text-ink-primary leading-[1.35]">
            {review.title}
          </h3>
        </div>
      </div>

      <p className="text-[12px] text-ink-secondary leading-[1.45]">{review.summary}</p>

      {(typeof review.targetRefId === 'number' || review.targetLabel) && (
        <div className="bg-surface-muted border border-border-hairline rounded-sm px-2.5 py-1.5 font-mono text-[11px] text-ink-primary tabular-nums flex items-center justify-between gap-2">
          <span className="truncate">
            {typeof review.targetRefId === 'number' ? `[${review.targetRefId}] ` : ''}
            {review.targetLabel ? `"${review.targetLabel}"` : 'Target action'}
          </span>
          {review.targetCoords && (
            <span className="text-ink-secondary shrink-0">
              @{review.targetCoords.cx},{review.targetCoords.cy}
            </span>
          )}
        </div>
      )}

      {fields.length > 0 && (
        <div className="space-y-1.5 border-t border-border-hairline pt-2">
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-ink-secondary">
            Filled Values
          </p>
          {fields.map((field, idx) => (
            <div key={`${field.label}-${idx}`} className="flex flex-col gap-0.5">
              <span className="text-[11px] text-ink-secondary">{field.label}</span>
              {editing ? (
                <input
                  type="text"
                  value={field.value}
                  onChange={(e) => handleFieldChange(idx, e.target.value)}
                  className="text-[12px] bg-surface-elevated border border-border-strong rounded-sm px-2 py-1 text-ink-primary focus:outline-none"
                />
              ) : (
                <span className="text-[12px] font-medium text-ink-primary truncate">
                  {field.value}
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          onClick={() =>
            onDecision({
              reviewId: review.reviewId,
              decision: editing ? 'edit' : 'approve',
              editedFields: editing ? fields : undefined,
            })
          }
          className="flex-1 h-8 rounded-sm bg-accent-primary hover:bg-accent-hover text-ink-onAccent text-[12px] font-medium transition-colors"
        >
          {editing ? 'Apply & Continue' : 'Approve & Continue'}
        </button>

        {fields.length > 0 && (
          <button
            type="button"
            onClick={() => setEditing((e) => !e)}
            className="h-8 px-2.5 rounded-sm bg-surface-elevated border border-border-hairline hover:border-border-strong text-[12px] font-medium text-ink-primary transition-colors"
          >
            {editing ? 'Done' : 'Edit'}
          </button>
        )}

        <button
          type="button"
          onClick={() =>
            onDecision({
              reviewId: review.reviewId,
              decision: 'skip',
            })
          }
          className="h-8 px-2 text-[12px] font-medium text-ink-secondary hover:text-ink-primary transition-colors"
        >
          Skip
        </button>
      </div>
    </div>
  );
}
