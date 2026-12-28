import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Mic,
  Pencil,
  X,
} from 'lucide-react';
import type { VoiceSummaryResult } from '../../shared/types';

interface VoiceSummaryCardProps {
  result: VoiceSummaryResult;
  autoDispatched?: boolean;
  disabled?: boolean;
  onRunTask: (prompt: string) => void;
  onEditInPrompt: (prompt: string) => void;
  onDiscard: () => void;
}

export function VoiceSummaryCard({
  result,
  autoDispatched = false,
  disabled = false,
  onRunTask,
  onEditInPrompt,
  onDiscard,
}: VoiceSummaryCardProps) {
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [editedTranscript, setEditedTranscript] = useState(result.transcript);
  const [wasEdited, setWasEdited] = useState(false);

  useEffect(() => {
    setEditedTranscript(result.transcript);
    setWasEdited(false);
    setTranscriptOpen(false);
  }, [result]);

  const effectivePrompt = (
    wasEdited ? editedTranscript : result.actionPrompt || editedTranscript
  ).trim();

  if (!result.success) {
    return (
      <div className="mx-2.5 mt-2.5 rounded-md border border-status-danger/35 bg-status-dangerTint px-3 py-2.5 shadow-card">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2 text-[12px] text-status-danger">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
            <div>
              <p className="font-semibold leading-tight">Voice Transcription Failed</p>
              <p className="text-[11.5px] mt-0.5 text-ink-primary">
                {result.error || 'Could not transcribe audio. Please try recording again.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDiscard}
            aria-label="Dismiss voice error"
            className="text-ink-secondary hover:text-ink-primary p-0.5"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="voice-summary-card"
      className="mx-2.5 mt-2.5 rounded-md border border-border-hairline bg-surface-elevated shadow-card overflow-hidden"
    >
      <div className="px-3 py-2 bg-surface-muted border-b border-border-hairline flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Mic className="w-3.5 h-3.5 text-accent-primary shrink-0" strokeWidth={1.5} />
          <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary">
            Voice Summary
          </span>
          {autoDispatched && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-status-successTint text-status-success text-[10px] font-medium">
              <CheckCircle2 className="w-3 h-3" strokeWidth={1.5} />
              Auto-run
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {result.tokensUsed > 0 && (
            <span className="font-mono text-[10px] text-ink-tertiary tabular-nums">
              {result.tokensUsed} tok
            </span>
          )}
          <button
            type="button"
            onClick={onDiscard}
            aria-label="Discard voice summary"
            className="text-ink-tertiary hover:text-ink-primary p-0.5 transition-colors"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      <div className="p-3 space-y-2.5">
        {result.mainPoints.length > 0 && (
          <div className="space-y-1">
            <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-ink-tertiary">
              Main Points
            </p>
            <ul className="space-y-1">
              {result.mainPoints.map((point, idx) => (
                <li
                  key={idx}
                  className="flex items-start gap-2 text-[12px] text-ink-primary leading-[1.4]"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-accent-primary mt-[6px] shrink-0" />
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="border-t border-border-hairline pt-2">
          <button
            type="button"
            onClick={() => setTranscriptOpen((open) => !open)}
            className="flex items-center gap-1 text-[11px] font-medium text-ink-secondary hover:text-ink-primary transition-colors"
          >
            {transcriptOpen ? (
              <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
            <span>{transcriptOpen ? 'Hide Transcript' : 'Show & Edit Transcript'}</span>
          </button>

          {transcriptOpen && (
            <textarea
              rows={3}
              value={editedTranscript}
              onChange={(e) => {
                setEditedTranscript(e.target.value);
                setWasEdited(true);
              }}
              aria-label="Editable voice transcript"
              className="mt-1.5 w-full resize-none rounded-sm border border-border-hairline focus:border-border-strong focus:outline-none bg-canvas px-2 py-1.5 text-[12px] text-ink-primary leading-[1.4]"
            />
          )}
        </div>

        <div className="flex items-center gap-1.5 pt-0.5">
          <button
            type="button"
            disabled={disabled || effectivePrompt.length === 0}
            onClick={() => onRunTask(effectivePrompt)}
            className="flex-1 h-8 px-2.5 rounded-sm bg-accent-primary hover:bg-accent-hover disabled:opacity-40 text-ink-onAccent text-[11.5px] font-medium flex items-center justify-center gap-1.5 transition-colors"
          >
            <ArrowUp className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Run Task</span>
          </button>

          <button
            type="button"
            disabled={effectivePrompt.length === 0}
            onClick={() => onEditInPrompt(effectivePrompt)}
            className="h-8 px-2.5 rounded-sm bg-canvas border border-border-hairline hover:border-border-strong text-[11.5px] font-medium text-ink-primary flex items-center gap-1.5 transition-colors"
          >
            <Pencil className="w-3 h-3 text-ink-secondary" strokeWidth={1.5} />
            <span>Edit in Prompt</span>
          </button>

          <button
            type="button"
            onClick={onDiscard}
            className="h-8 px-2 rounded-sm border border-border-hairline hover:border-status-danger/50 text-[11.5px] font-medium text-ink-secondary hover:text-status-danger transition-colors"
          >
            Discard
          </button>
        </div>
      </div>
    </div>
  );
}
