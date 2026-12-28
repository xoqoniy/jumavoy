import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  Loader2,
  Pause,
  X,
} from 'lucide-react';
import type {
  AgentMessage,
  AgentTaskStatus,
  TaskCompletionSummary,
  TimelineStepItem,
} from '../../shared/types';
import { formatTokenCount } from './TokenUsageBar';

interface TimelineViewProps {
  messages: AgentMessage[];
  status: AgentTaskStatus;
  onQuickPrompt: (prompt: string) => void;
  children?: React.ReactNode;
}

const QUICK_STARTS = [
  {
    title: 'Fill current application form',
    prompt:
      'Fill out the visible application form on this page using my Profile Vault details and pause before submitting.',
  },
  {
    title: 'Compare open tabs',
    prompt:
      'List my open tabs, summarize the key differences between the current pages, and report back.',
  },
  {
    title: 'Extract page summary',
    prompt:
      'Read the main content of this page and give me a structured summary of key requirements and next steps.',
  },
];

export function TimelineView({
  messages,
  status,
  onQuickPrompt,
  children,
}: TimelineViewProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, status, children]);

  if (messages.length === 0 && !children) {
    return (
      <div className="flex-1 overflow-y-auto px-3.5 py-5 flex flex-col justify-between">
        <div>
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-2">
            Ready on Active Tab
          </p>
          <p className="text-[13px] text-ink-primary font-medium leading-[1.45]">
            Give Jumavoy a multi-step browser task. Actions run locally via Chrome DevTools
            Protocol with compact Spatial-DOM perception.
          </p>

          <div className="mt-4 space-y-2">
            <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary">
              Quick Starts
            </p>
            {QUICK_STARTS.map((item) => (
              <button
                key={item.title}
                type="button"
                onClick={() => onQuickPrompt(item.prompt)}
                className="w-full text-left bg-surface-elevated border border-border-hairline hover:border-border-strong rounded-md px-3 py-2.5 shadow-card flex items-center justify-between gap-2 transition-colors group"
              >
                <span className="text-[12.5px] font-medium text-ink-primary">
                  {item.title}
                </span>
                <ArrowRight
                  className="w-3.5 h-3.5 text-ink-tertiary group-hover:text-accent-primary shrink-0 transition-colors"
                  strokeWidth={1.5}
                />
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-3.5 py-3.5 space-y-2.5">
      {messages.map((msg) => (
        <MessageCard key={msg.id} message={msg} />
      ))}

      {status === 'running' && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-surface-elevated border border-border-hairline text-[12px] text-ink-secondary">
          <Loader2 className="w-3.5 h-3.5 text-accent-primary animate-spin" strokeWidth={1.5} />
          <span>Perceiving Spatial-DOM and planning next batch...</span>
        </div>
      )}

      {status === 'rate_limited' && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-status-cautionTint border border-status-caution/40 text-[12px] text-status-caution">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" strokeWidth={1.5} />
          <span>Pacing Free-Tier RPM quota — resuming automatically...</span>
        </div>
      )}

      {children}
      <div ref={bottomRef} />
    </div>
  );
}

function MessageCard({ message }: { message: AgentMessage }) {
  const [expanded, setExpanded] = useState(true);
  const [copied, setCopied] = useState(false);

  const handleCopyPrompt = () => {
    void navigator.clipboard?.writeText(message.text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  if (message.role === 'user') {
    return (
      <div className="bg-surface-muted border border-border-hairline rounded-md px-3 py-2.5">
        <div className="flex items-center justify-between gap-2 mb-1">
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-ink-secondary">
            Task Prompt
          </p>
          <button
            type="button"
            onClick={handleCopyPrompt}
            title={copied ? 'Copied' : 'Copy prompt'}
            aria-label={copied ? 'Copied prompt' : 'Copy prompt'}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-[10.5px] text-ink-tertiary hover:text-ink-primary hover:bg-surface-elevated transition-colors"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-status-success" strokeWidth={1.75} />
                <span className="text-status-success font-medium">Copied</span>
              </>
            ) : (
              <Copy className="w-3 h-3" strokeWidth={1.5} />
            )}
          </button>
        </div>
        <p className="text-[13px] font-medium text-ink-primary whitespace-pre-wrap">
          {message.text}
        </p>
      </div>
    );
  }

  if (message.role === 'system') {
    const toneClass =
      message.tone === 'danger'
        ? 'bg-status-dangerTint border-status-danger/35 text-status-danger'
        : message.tone === 'caution'
          ? 'bg-status-cautionTint border-status-caution/35 text-status-caution'
          : message.tone === 'success'
            ? 'bg-status-successTint border-status-success/35 text-status-success'
            : 'bg-surface-muted border-border-hairline text-ink-secondary';

    return (
      <div className={`rounded-md border px-3 py-2 text-[12px] leading-[1.45] space-y-1.5 ${toneClass}`}>
        <p className="whitespace-pre-wrap">{message.text}</p>
        {message.taskSummary && (
          <TaskSummaryPill summary={message.taskSummary} />
        )}
      </div>
    );
  }

  const hasSteps = Boolean(message.steps && message.steps.length > 0);
  const shortModel = message.model
    ? message.model.toLowerCase().includes('lite')
      ? 'flash-lite'
      : 'flash'
    : undefined;

  return (
    <div className="bg-surface-elevated border border-border-hairline rounded-md shadow-card overflow-hidden">
      <div className="px-3 py-2.5 flex items-start justify-between gap-2">
        <div className="flex items-start gap-1.5 min-w-0">
          {hasSteps && (
            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              aria-label={expanded ? 'Collapse batch steps' : 'Expand batch steps'}
              className="mt-0.5 text-ink-tertiary hover:text-ink-primary shrink-0"
            >
              {expanded ? (
                <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
              )}
            </button>
          )}
          <p className="text-[12.5px] font-medium text-ink-primary leading-[1.45] whitespace-pre-wrap">
            {message.text}
          </p>
        </div>

        {(shortModel || typeof message.turnTokens === 'number') && (
          <span className="shrink-0 font-mono text-[10.5px] text-ink-tertiary tabular-nums">
            {shortModel ?? ''}
            {shortModel && typeof message.turnTokens === 'number' ? ' · ' : ''}
            {typeof message.turnTokens === 'number' ? `${message.turnTokens}t` : ''}
          </span>
        )}
      </div>

      {hasSteps && expanded && (
        <div className="border-t border-border-hairline divide-y divide-border-hairline/70 bg-canvas/40">
          {message.steps!.map((step) => (
            <StepRow key={step.id} step={step} />
          ))}
        </div>
      )}

      {message.taskSummary && (
        <div className="border-t border-border-hairline px-3 py-1.5 bg-surface-muted/70">
          <TaskSummaryPill summary={message.taskSummary} />
        </div>
      )}
    </div>
  );
}

function TaskSummaryPill({ summary }: { summary: TaskCompletionSummary }) {
  const callsLabel =
    summary.taskLlmCalls === 1 ? '1 LLM call' : `${summary.taskLlmCalls} LLM calls`;
  const routinePages = summary.routinePagesCompleted ?? 0;
  const routineLabel =
    routinePages > 0
      ? ` · ${routinePages} ${routinePages === 1 ? 'page' : 'pages'} via routine`
      : '';

  return (
    <div
      data-testid="task-summary-pill"
      className="inline-flex items-center flex-wrap gap-1 font-mono text-[10.5px] text-ink-secondary tabular-nums bg-surface-elevated border border-border-hairline rounded-sm px-2 py-0.5"
    >
      <span className="text-ink-primary font-medium">
        Task total: {formatTokenCount(summary.taskTotalTokens)} tok
      </span>
      <span>· {callsLabel}{routineLabel}</span>
    </div>
  );
}

function StepRow({ step }: { step: TimelineStepItem }) {
  return (
    <div className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11.5px]">
      <div className="flex items-center gap-1.5 min-w-0">
        <StepStatusIcon status={step.status} />
        <span className="font-mono text-[10.5px] uppercase text-ink-secondary shrink-0">
          {step.action}
        </span>
        {typeof step.refId === 'number' && (
          <span className="font-mono text-[10.5px] text-accent-primary shrink-0">
            [{step.refId}]
          </span>
        )}
        <span className="text-ink-primary truncate">{step.label}</span>
      </div>

      {step.coords && (
        <span className="font-mono text-[10.5px] text-ink-tertiary tabular-nums shrink-0">
          @{step.coords.cx},{step.coords.cy}
        </span>
      )}
    </div>
  );
}

function StepStatusIcon({ status }: { status: TimelineStepItem['status'] }) {
  switch (status) {
    case 'done':
      return <Check className="w-3 h-3 text-status-success shrink-0" strokeWidth={2} />;
    case 'failed':
      return <X className="w-3 h-3 text-status-danger shrink-0" strokeWidth={2} />;
    case 'paused_review':
      return <Pause className="w-3 h-3 text-status-caution shrink-0" strokeWidth={2} />;
    case 'running':
      return (
        <Loader2
          className="w-3 h-3 text-accent-primary animate-spin shrink-0"
          strokeWidth={2}
        />
      );
    default:
      return <Circle className="w-2.5 h-2.5 text-ink-tertiary shrink-0" strokeWidth={1.5} />;
  }
}
