import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Loader2,
  Lock,
} from 'lucide-react';
import type {
  ApiKeyConfig,
  GeminiProviderMode,
  KeyVerificationResult,
} from '../../shared/types';
import { BrandMark } from './BrandMark';

interface OnboardingViewProps {
  initialConfig: ApiKeyConfig;
  verifying: boolean;
  verificationResult: KeyVerificationResult | null;
  onVerify: (
    payload: Omit<ApiKeyConfig, 'isVerified' | 'resolvedProvider' | 'verifiedAt'>
  ) => void;
}

export function OnboardingView({
  initialConfig,
  verifying,
  verificationResult,
  onVerify,
}: OnboardingViewProps) {
  const [apiKey, setApiKey] = useState(initialConfig.apiKey);
  const [showKey, setShowKey] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [providerMode, setProviderMode] = useState<GeminiProviderMode>(
    initialConfig.providerMode
  );
  const [customBaseUrl, setCustomBaseUrl] = useState(initialConfig.customBaseUrl ?? '');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onVerify({
      apiKey: apiKey.trim(),
      providerMode,
      customBaseUrl: customBaseUrl.trim(),
      modelPreference: initialConfig.modelPreference,
    });
  };

  return (
    <div className="min-h-full bg-canvas flex flex-col items-center justify-center px-4 py-8">
      <div className="w-full max-w-[340px] bg-surface-elevated border border-border-hairline rounded-lg shadow-card p-5">
        <div className="flex flex-col items-center text-center mb-5">
          <BrandMark size={44} className="mb-3" />
          <h1 className="font-sans font-bold text-[18px] tracking-[-0.02em] text-ink-primary">
            Jumavoy
          </h1>
          <p className="text-[12.5px] text-ink-secondary mt-1">
            Browser automation powered by your Gemini API key.
          </p>
        </div>

        <div className="bg-surface-muted border border-border-hairline rounded-md p-3 mb-4 flex items-start gap-2.5">
          <Lock
            className="w-4 h-4 text-ink-secondary shrink-0 mt-0.5"
            strokeWidth={1.5}
          />
          <p className="text-[11.5px] leading-[1.45] text-ink-secondary">
            Your API key is stored locally on this device only. Distilled page layouts are
            sent directly to Google&apos;s Gemini API.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label
              htmlFor="jumavoy-api-key"
              className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1.5"
            >
              Gemini API Key
            </label>
            <div className="relative">
              <input
                id="jumavoy-api-key"
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="AIza... or AQ...."
                autoComplete="off"
                spellCheck={false}
                className="w-full font-mono text-[11.5px] bg-surface-elevated text-ink-primary placeholder:text-ink-tertiary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm pl-2.5 pr-9 py-2"
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-tertiary hover:text-ink-primary p-1"
              >
                {showKey ? (
                  <EyeOff className="w-3.5 h-3.5" strokeWidth={1.5} />
                ) : (
                  <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
                )}
              </button>
            </div>
          </div>

          <div className="border-t border-border-hairline pt-2.5">
            <button
              type="button"
              onClick={() => setAdvancedOpen((o) => !o)}
              className="w-full flex items-center justify-between text-[11.5px] font-medium text-ink-secondary hover:text-ink-primary"
            >
              <span>Advanced Endpoint</span>
              {advancedOpen ? (
                <ChevronUp className="w-3.5 h-3.5" strokeWidth={1.5} />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
              )}
            </button>

            {advancedOpen && (
              <div className="mt-2.5 space-y-2.5">
                <div>
                  <label
                    htmlFor="jumavoy-provider-mode"
                    className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1"
                  >
                    Provider Mode
                  </label>
                  <select
                    id="jumavoy-provider-mode"
                    value={providerMode}
                    onChange={(e) =>
                      setProviderMode(e.target.value as GeminiProviderMode)
                    }
                    className="w-full text-[12px] bg-surface-elevated text-ink-primary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2.5 py-1.5"
                  >
                    <option value="auto">Auto (Recommended)</option>
                    <option value="gemini-dev">Gemini Developer API (AI Studio)</option>
                    <option value="vertex-express">Vertex AI Express</option>
                    <option value="custom">Custom Base URL</option>
                  </select>
                </div>

                {providerMode === 'custom' && (
                  <div>
                    <label
                      htmlFor="jumavoy-custom-url"
                      className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1"
                    >
                      Custom Base URL
                    </label>
                    <input
                      id="jumavoy-custom-url"
                      type="url"
                      value={customBaseUrl}
                      onChange={(e) => setCustomBaseUrl(e.target.value)}
                      placeholder="https://proxy.example.com"
                      className="w-full font-mono text-[11.5px] bg-surface-elevated text-ink-primary placeholder:text-ink-tertiary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2.5 py-1.5"
                    />
                  </div>
                )}
              </div>
            )}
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
            className="w-full h-9 rounded-md bg-accent-primary hover:bg-accent-hover disabled:opacity-50 text-ink-onAccent font-medium text-[13px] flex items-center justify-center gap-2 transition-colors"
          >
            {verifying ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
                <span>Verifying key...</span>
              </>
            ) : (
              <span>Verify &amp; Connect</span>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
