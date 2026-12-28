import { useRef, useState } from 'react';
import { AlertCircle, ArrowUp, ExternalLink, Square } from 'lucide-react';
import type {
  AgentTaskStatus,
  TokenMetrics,
  VoiceSummaryResult,
  VoiceTranscribeRequest,
} from '../../shared/types';
import { TokenUsageBar } from './TokenUsageBar';
import {
  AudioLevelMeter,
  VoiceRecorderButton,
  type VoiceRecordingLiveState,
  formatElapsedTimer,
  openChromeMicSettingsTab,
} from './VoiceRecorderButton';
import { VoiceSummaryCard } from './VoiceSummaryCard';

interface ComposerFooterProps {
  status: AgentTaskStatus;
  activeTabDomain: string | null;
  debuggerAttached: boolean;
  metrics: TokenMetrics;
  tokenBudgetCap: number;
  isTranscribingVoice: boolean;
  voiceSummary: VoiceSummaryResult | null;
  voiceAutoDispatched: boolean;
  onSend: (prompt: string) => void;
  onStop: () => void;
  onTranscribeVoice: (payload: VoiceTranscribeRequest) => void;
  onClearVoiceSummary: () => void;
}

export function ComposerFooter({
  status,
  activeTabDomain,
  debuggerAttached,
  metrics,
  tokenBudgetCap,
  isTranscribingVoice,
  voiceSummary,
  voiceAutoDispatched,
  onSend,
  onStop,
  onTranscribeVoice,
  onClearVoiceSummary,
}: ComposerFooterProps) {
  const [text, setText] = useState('');
  const [liveVoice, setLiveVoice] = useState<VoiceRecordingLiveState>({
    isRecording: false,
    elapsedSec: 0,
    levels: [0.18, 0.28, 0.4, 0.28, 0.18],
    interimTranscript: '',
    permissionNotice: null,
  });
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isBusy = status === 'running' || status === 'rate_limited';
  const isAwaitingBudget = status === 'awaiting_budget';
  const isAwaitingRedWarning = status === 'awaiting_red_warning';
  const isAwaitingStepLimit = status === 'awaiting_step_limit';
  const isInputDisabled =
    isBusy || isAwaitingBudget || isAwaitingRedWarning || isAwaitingStepLimit;

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed || isInputDisabled) return;
    onSend(trimmed);
    setText('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const handleRunVoiceTask = (prompt: string) => {
    if (isInputDisabled) return;
    onSend(prompt);
    onClearVoiceSummary();
  };

  const handleEditVoiceInPrompt = (prompt: string) => {
    setText(prompt);
    onClearVoiceSummary();
    window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 0);
  };

  return (
    <footer className="shrink-0 bg-surface-elevated border-t border-border-hairline">
      {voiceSummary && (
        <VoiceSummaryCard
          result={voiceSummary}
          autoDispatched={voiceAutoDispatched}
          disabled={isInputDisabled}
          onRunTask={handleRunVoiceTask}
          onEditInPrompt={handleEditVoiceInPrompt}
          onDiscard={onClearVoiceSummary}
        />
      )}

      {liveVoice.isRecording && (
        <div className="mx-2.5 mt-2.5 rounded-md border border-accent-primary/35 bg-accent-tint px-3 py-2 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-status-danger animate-pulse" />
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-primary">
                Listening
              </span>
              <AudioLevelMeter levels={liveVoice.levels} />
            </div>
            <span className="font-mono text-[11px] font-medium text-ink-primary tabular-nums">
              {formatElapsedTimer(liveVoice.elapsedSec)}
            </span>
          </div>
          {liveVoice.interimTranscript && (
            <p className="text-[11.5px] text-ink-secondary line-clamp-2 leading-[1.35]">
              {liveVoice.interimTranscript}
            </p>
          )}
        </div>
      )}

      {!liveVoice.isRecording && isTranscribingVoice && (
        <div className="mx-2.5 mt-2.5 rounded-md border border-border-hairline bg-surface-muted px-3 py-2 text-[11.5px] text-ink-secondary flex items-center justify-between">
          <span>Transcribing and extracting main points...</span>
          <span className="font-mono text-[10.5px] text-ink-tertiary">Gemini Audio</span>
        </div>
      )}

      {!liveVoice.isRecording && liveVoice.permissionNotice && (
        <div
          className={`mx-2.5 mt-2.5 rounded-md border px-3 py-2 text-[11.5px] flex items-start justify-between gap-2 ${
            liveVoice.permissionNotice.kind === 'denied'
              ? 'bg-status-dangerTint border-status-danger/35 text-status-danger'
              : 'bg-status-cautionTint border-status-caution/35 text-ink-primary'
          }`}
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.5} />
            <div className="space-y-1">
              <p className="leading-[1.35]">{liveVoice.permissionNotice.message}</p>
              {liveVoice.permissionNotice.kind === 'denied' && (
                <button
                  type="button"
                  onClick={openChromeMicSettingsTab}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold underline underline-offset-2 text-status-danger hover:opacity-80"
                >
                  <span>Open Chrome Microphone Settings</span>
                  <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="p-2.5 flex items-end gap-1.5">
        <textarea
          ref={textareaRef}
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={isInputDisabled}
          placeholder={
            isAwaitingRedWarning
              ? 'Red Warning active — confirm or cancel above...'
              : isAwaitingStepLimit
                ? 'Paused at step limit — choose Continue or Stop above...'
                : isAwaitingBudget
                  ? 'Budget cap reached — choose Continue or Stop above...'
                  : 'Describe a task or tap Mic to speak...'
          }
          className="flex-1 resize-none text-[12.5px] leading-[1.4] bg-canvas text-ink-primary placeholder:text-ink-tertiary border border-border-hairline focus:border-border-strong focus:outline-none rounded-md px-2.5 py-2 disabled:opacity-60"
        />

        {!isBusy && (
          <VoiceRecorderButton
            disabled={isInputDisabled}
            isTranscribing={isTranscribingVoice}
            onRecordingComplete={onTranscribeVoice}
            onLiveStateChange={setLiveVoice}
          />
        )}

        {isBusy ? (
          <button
            type="button"
            onClick={onStop}
            title="Emergency Stop — abort and detach debugger"
            className="h-[54px] px-3 rounded-md bg-status-danger hover:bg-status-danger/90 text-ink-onAccent text-[12px] font-medium flex flex-col items-center justify-center gap-1 shrink-0 transition-colors"
          >
            <Square className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
            <span>Stop</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={
              isInputDisabled || text.trim().length === 0 || liveVoice.isRecording
            }
            aria-label="Send prompt"
            className="h-[54px] w-11 rounded-md bg-accent-primary hover:bg-accent-hover disabled:opacity-40 text-ink-onAccent flex items-center justify-center shrink-0 transition-colors"
          >
            <ArrowUp className="w-4 h-4" strokeWidth={1.75} />
          </button>
        )}
      </div>

      <TokenUsageBar
        metrics={metrics}
        tokenBudgetCap={tokenBudgetCap}
        status={status}
        activeTabDomain={activeTabDomain}
        debuggerAttached={debuggerAttached}
      />
    </footer>
  );
}
