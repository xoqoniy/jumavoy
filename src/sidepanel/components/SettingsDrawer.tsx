import { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  RotateCcw,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { TOKEN_BUDGET_CAP_OPTIONS } from '../../shared/constants';
import type {
  ApiKeyConfig,
  GeminiProviderMode,
  KeyVerificationResult,
  ModelRoutingPreference,
  UserPreferences,
} from '../../shared/types';
import { formatTokenCount } from './TokenUsageBar';

interface SettingsDrawerProps {
  apiConfig: ApiKeyConfig;
  userPrefs: UserPreferences;
  sessionTotalTokens: number;
  debuggerAttached: boolean;
  verifying: boolean;
  verificationResult: KeyVerificationResult | null;
  onVerify: (
    payload: Omit<ApiKeyConfig, 'isVerified' | 'resolvedProvider' | 'verifiedAt'>
  ) => void;
  onUpdateUserPrefs: (patch: Partial<UserPreferences>) => void;
  onResetTokenCounter: () => void;
  onDetachDebugger: () => void;
  onClearHistory: () => void;
  onClose: () => void;
}

export function SettingsDrawer({
  apiConfig,
  userPrefs,
  sessionTotalTokens,
  debuggerAttached,
  verifying,
  verificationResult,
  onVerify,
  onUpdateUserPrefs,
  onResetTokenCounter,
  onDetachDebugger,
  onClearHistory,
  onClose,
}: SettingsDrawerProps) {
  const [apiKey, setApiKey] = useState(apiConfig.apiKey);
  const [showKey, setShowKey] = useState(false);
  const [providerMode, setProviderMode] = useState<GeminiProviderMode>(
    apiConfig.providerMode
  );
  const [customBaseUrl, setCustomBaseUrl] = useState(apiConfig.customBaseUrl ?? '');
  const [modelPreference, setModelPreference] = useState<ModelRoutingPreference>(
    apiConfig.modelPreference
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onVerify({
      apiKey: apiKey.trim(),
      providerMode,
      customBaseUrl: customBaseUrl.trim(),
      modelPreference,
    });
  };

  return (
    <div className="fixed inset-0 z-40 bg-surface-elevated flex flex-col shadow-drawer">
      <div className="h-[52px] shrink-0 px-3.5 border-b border-border-hairline flex items-center justify-between">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-ink-secondary">
            Configuration
          </p>
          <h2 className="text-[14px] font-semibold text-ink-primary leading-tight">
            API &amp; Engine Settings
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Settings"
          className="w-7 h-7 rounded-sm border border-border-hairline flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:border-border-strong"
        >
          <X className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1">
              Gemini API Key
            </label>
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="AIza... or AQ...."
                autoComplete="off"
                spellCheck={false}
                className="w-full font-mono text-[11.5px] bg-canvas text-ink-primary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm pl-2.5 pr-9 py-1.5"
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                aria-label={showKey ? 'Hide key' : 'Show key'}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-tertiary hover:text-ink-primary p-1"
              >
                {showKey ? (
                  <EyeOff className="w-3.5 h-3.5" strokeWidth={1.5} />
                ) : (
                  <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
                )}
              </button>
            </div>
            {apiConfig.resolvedProvider && (
              <div className="mt-1.5 space-y-1 font-mono text-[10.5px] text-status-success">
                <p>Endpoint: {apiConfig.resolvedProvider}</p>
                {(apiConfig.resolvedFlashLiteModel || apiConfig.resolvedFlashModel) && (
                  <p className="text-ink-secondary break-all">
                    {apiConfig.resolvedFlashLiteModel
                      ? `Lite: ${apiConfig.resolvedFlashLiteModel}`
                      : ''}
                    {apiConfig.resolvedFlashLiteModel && apiConfig.resolvedFlashModel
                      ? ' · '
                      : ''}
                    {apiConfig.resolvedFlashModel
                      ? `Flash: ${apiConfig.resolvedFlashModel}`
                      : ''}
                  </p>
                )}
              </div>
            )}

            {apiConfig.isVerified && !apiConfig.resolvedFlashModel && (
              <div
                data-testid="no-flash-model-notice"
                className="mt-2 rounded-sm border border-status-caution/40 bg-status-cautionTint px-2.5 py-2 text-[11.5px] text-status-caution flex items-start gap-2 leading-[1.4]"
              >
                <AlertTriangle
                  className="w-3.5 h-3.5 shrink-0 mt-0.5"
                  strokeWidth={1.5}
                />
                <span>
                  No Flash model available on this key — complex planning and quiz turns will fall back to Flash-Lite.
                </span>
              </div>
            )}
          </div>

          <div>
            <label className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1">
              Provider Mode
            </label>
            <select
              value={providerMode}
              onChange={(e) => setProviderMode(e.target.value as GeminiProviderMode)}
              className="w-full text-[12px] bg-canvas text-ink-primary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2.5 py-1.5"
            >
              <option value="auto">Auto (Recommended)</option>
              <option value="gemini-dev">Gemini Developer API (AI Studio)</option>
              <option value="vertex-express">Vertex AI Express</option>
              <option value="custom">Custom Base URL</option>
            </select>
          </div>

          {providerMode === 'custom' && (
            <div>
              <label className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1">
                Custom Base URL
              </label>
              <input
                type="url"
                value={customBaseUrl}
                onChange={(e) => setCustomBaseUrl(e.target.value)}
                placeholder="https://proxy.example.com"
                className="w-full font-mono text-[11.5px] bg-canvas text-ink-primary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2.5 py-1.5"
              />
            </div>
          )}

          <div>
            <label className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1">
              Model Router
            </label>
            <select
              value={modelPreference}
              onChange={(e) =>
                setModelPreference(e.target.value as ModelRoutingPreference)
              }
              className="w-full text-[12px] bg-canvas text-ink-primary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2.5 py-1.5"
            >
              <option value="auto">Auto (Flash-Lite + Flash)</option>
              <option value="flash-lite">Flash-Lite Only (15 RPM)</option>
              <option value="flash">Flash Only (10 RPM)</option>
            </select>
          </div>

          {verificationResult && (
            <div
              className={`rounded-md px-3 py-2 text-[12px] flex items-start gap-2 border ${
                verificationResult.valid
                  ? 'bg-status-successTint border-status-success/30 text-status-success'
                  : 'bg-status-dangerTint border-status-danger/30 text-status-danger'
              }`}
            >
              {verificationResult.valid ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
              )}
              <span>{verificationResult.message}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={verifying || apiKey.trim().length === 0}
            className="w-full h-9 rounded-md bg-accent-primary hover:bg-accent-hover disabled:opacity-50 text-ink-onAccent font-medium text-[12.5px] flex items-center justify-center gap-2 transition-colors"
          >
            {verifying ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
                <span>Verifying...</span>
              </>
            ) : (
              <span>Save &amp; Re-verify Key</span>
            )}
          </button>
        </form>

        <div className="border-t border-border-hairline pt-3.5 space-y-3">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary">
            Token Budget &amp; Voice
          </p>

          <div>
            <label className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1.5">
              Token Budget Cap
            </label>
            <div className="grid grid-cols-4 gap-1.5">
              {TOKEN_BUDGET_CAP_OPTIONS.map((cap) => {
                const active = userPrefs.tokenBudgetCap === cap;
                return (
                  <button
                    key={cap}
                    type="button"
                    onClick={() => onUpdateUserPrefs({ tokenBudgetCap: cap })}
                    className={`h-8 rounded-sm border font-mono text-[11.5px] font-medium transition-colors ${
                      active
                        ? 'bg-accent-primary border-accent-primary text-ink-onAccent'
                        : 'bg-canvas border-border-hairline text-ink-primary hover:border-border-strong'
                    }`}
                  >
                    {formatTokenCount(cap)}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-[11px] text-ink-tertiary">
              Bar shifts Green (0-50%), Yellow (50-80%), and Red (80%+).
            </p>
          </div>

          <button
            type="button"
            onClick={onResetTokenCounter}
            className="w-full h-8 px-3 rounded-sm bg-surface-elevated border border-border-hairline hover:border-border-strong text-[12px] font-medium text-ink-primary flex items-center justify-between transition-colors"
          >
            <span className="flex items-center gap-2">
              <RotateCcw className="w-3.5 h-3.5 text-ink-secondary" strokeWidth={1.5} />
              <span>Reset Token Counter</span>
            </span>
            <span className="font-mono text-[10.5px] text-ink-secondary tabular-nums">
              {formatTokenCount(sessionTotalTokens)} tok
            </span>
          </button>

          <div className="flex items-center justify-between gap-3 rounded-sm border border-border-hairline bg-canvas px-3 py-2">
            <div className="min-w-0">
              <p className="text-[12px] font-medium text-ink-primary leading-tight">
                Auto-Run Voice Commands
              </p>
              <p className="text-[11px] text-ink-secondary leading-[1.35] mt-0.5">
                Dispatch summarized voice tasks immediately after transcription.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={userPrefs.autoRunVoice}
              aria-label="Auto-Run Voice Commands"
              onClick={() =>
                onUpdateUserPrefs({ autoRunVoice: !userPrefs.autoRunVoice })
              }
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                userPrefs.autoRunVoice
                  ? 'bg-accent-primary border-accent-primary'
                  : 'bg-surface-muted border-border-strong'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-surface-elevated transition-transform ${
                  userPrefs.autoRunVoice ? 'translate-x-4' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
        </div>

        <div className="border-t border-border-hairline pt-3.5 space-y-2">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary">
            Session &amp; Debugger Controls
          </p>

          <button
            type="button"
            onClick={onDetachDebugger}
            className="w-full h-8 px-3 rounded-sm bg-surface-elevated border border-border-hairline hover:border-border-strong text-[12px] font-medium text-ink-primary flex items-center justify-between transition-colors"
          >
            <span className="flex items-center gap-2">
              <Unplug className="w-3.5 h-3.5 text-ink-secondary" strokeWidth={1.5} />
              <span>Detach Debugger Now</span>
            </span>
            <span className="font-mono text-[10.5px] text-ink-secondary">
              {debuggerAttached ? 'Attached' : 'Idle'}
            </span>
          </button>

          <button
            type="button"
            onClick={onClearHistory}
            className="w-full h-8 px-3 rounded-sm bg-surface-elevated border border-border-hairline hover:border-status-danger/50 text-[12px] font-medium text-status-danger flex items-center gap-2 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>Clear Session History</span>
          </button>
        </div>
      </div>
    </div>
  );
}
