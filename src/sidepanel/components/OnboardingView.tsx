import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Plug,
  Shield,
  Terminal,
} from 'lucide-react';
import { DEFAULT_BRIDGE_PORT } from '../../shared/constants';
import type {
  ApiKeyConfig,
  BrainBackendMode,
  BridgeConfig,
  BridgeConnectionStatus,
  GeminiProviderMode,
  KeyVerificationResult,
} from '../../shared/types';
import { BrandMark } from './BrandMark';

interface OnboardingViewProps {
  initialConfig: ApiKeyConfig;
  initialBridgeConfig: BridgeConfig;
  bridgeStatus: BridgeConnectionStatus;
  verifying: boolean;
  verificationResult: KeyVerificationResult | null;
  onVerify: (
    payload: Omit<ApiKeyConfig, 'isVerified' | 'resolvedProvider' | 'verifiedAt'>
  ) => void;
  onSaveBridgeConfig: (patch: Partial<BridgeConfig>) => void;
  onConnectBridge: (patch?: Partial<BridgeConfig>) => void;
}

function parseBlockedDomains(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const cleaned = part.trim().toLowerCase();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

export function OnboardingView({
  initialConfig,
  initialBridgeConfig,
  bridgeStatus,
  verifying,
  verificationResult,
  onVerify,
  onSaveBridgeConfig,
  onConnectBridge,
}: OnboardingViewProps) {
  const [backendTab, setBackendTab] = useState<BrainBackendMode>(
    initialBridgeConfig.backend || 'antigravity-bridge'
  );

  // Bridge fields
  const [port, setPort] = useState(
    String(initialBridgeConfig.port || DEFAULT_BRIDGE_PORT)
  );
  const [token, setToken] = useState(initialBridgeConfig.token || '');
  const [showToken, setShowToken] = useState(false);
  const [agyModel, setAgyModel] = useState(
    initialBridgeConfig.agyModel || 'gemini-helium-low'
  );
  const [agyEffort, setAgyEffort] = useState<'low' | 'medium' | 'high'>(
    initialBridgeConfig.agyEffort || 'low'
  );
  const [blockedDomainsText, setBlockedDomainsText] = useState(
    (initialBridgeConfig.blockedDomains ?? []).join('\n')
  );
  const [bridgeAdvancedOpen, setBridgeAdvancedOpen] = useState(false);

  // Direct API fields
  const [apiKey, setApiKey] = useState(initialConfig.apiKey);
  const [showKey, setShowKey] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [providerMode, setProviderMode] = useState<GeminiProviderMode>(
    initialConfig.providerMode
  );
  const [customBaseUrl, setCustomBaseUrl] = useState(
    initialConfig.customBaseUrl ?? ''
  );

  const handleBridgeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedPort = Number.parseInt(port, 10);
    const safePort =
      Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort < 65536
        ? parsedPort
        : DEFAULT_BRIDGE_PORT;
    onConnectBridge({
      backend: 'antigravity-bridge',
      port: safePort,
      token: token.trim(),
      agyModel: agyModel.trim() || 'gemini-helium-low',
      agyEffort,
      blockedDomains: parseBlockedDomains(blockedDomainsText),
    });
  };

  const handleDirectApiSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveBridgeConfig({ backend: 'direct-api' });
    onVerify({
      apiKey: apiKey.trim(),
      providerMode,
      customBaseUrl: customBaseUrl.trim(),
      modelPreference: initialConfig.modelPreference,
    });
  };

  const bridgeDotColor =
    bridgeStatus === 'connected'
      ? '#2E7D5B'
      : bridgeStatus === 'connecting'
        ? '#C98A24'
        : '#C23B3B';

  const bridgeStatusLabel =
    bridgeStatus === 'connected'
      ? 'Connected'
      : bridgeStatus === 'connecting'
        ? 'Connecting...'
        : bridgeStatus === 'error'
          ? 'Connection error'
          : 'Disconnected';

  return (
    <div className="min-h-full bg-canvas flex flex-col items-center justify-center px-4 py-6">
      <div className="w-full max-w-[356px] bg-surface-elevated border border-border-hairline rounded-lg shadow-card p-5">
        <div className="flex flex-col items-center text-center mb-4">
          <BrandMark size={42} className="mb-2.5" />
          <h1 className="font-sans font-bold text-[18px] tracking-[-0.02em] text-ink-primary">
            Jumavoy
          </h1>
          <p className="text-[12.5px] text-ink-secondary mt-1">
            Choose your browser automation brain to begin.
          </p>
        </div>

        <div
          className="grid grid-cols-2 gap-1 p-1 bg-surface-muted border border-border-hairline rounded-md mb-4"
          role="tablist"
          aria-label="Brain backend selection"
        >
          <button
            type="button"
            role="tab"
            aria-selected={backendTab === 'antigravity-bridge'}
            onClick={() => setBackendTab('antigravity-bridge')}
            className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-[5px] text-[11.5px] font-medium transition-colors ${
              backendTab === 'antigravity-bridge'
                ? 'bg-surface-elevated text-ink-primary shadow-card border border-border-hairline'
                : 'text-ink-secondary hover:text-ink-primary'
            }`}
          >
            <Terminal className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span className="truncate">Antigravity</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={backendTab === 'direct-api'}
            onClick={() => setBackendTab('direct-api')}
            className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-[5px] text-[11.5px] font-medium transition-colors ${
              backendTab === 'direct-api'
                ? 'bg-surface-elevated text-ink-primary shadow-card border border-border-hairline'
                : 'text-ink-secondary hover:text-ink-primary'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span className="truncate">Gemini API</span>
          </button>
        </div>

        {backendTab === 'antigravity-bridge' ? (
          <form onSubmit={handleBridgeSubmit} className="space-y-3.5">
            <div className="bg-surface-muted border border-border-hairline rounded-md p-3 flex items-start justify-between gap-2">
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-ink-primary">
                    Antigravity Bridge (agy)
                  </span>
                  <span className="px-1.5 py-0.5 rounded-sm bg-status-successTint text-status-success text-[9.5px] font-semibold uppercase tracking-[0.05em]">
                    Recommended
                  </span>
                </div>
                <p className="text-[11px] leading-[1.4] text-ink-secondary">
                  Run <span className="font-mono text-ink-primary">npm run bridge</span> locally and paste the secret token below.
                </p>
              </div>
              <span
                className="inline-flex items-center gap-1 shrink-0 font-mono text-[10px] text-ink-secondary pt-0.5"
                data-testid="onboarding-bridge-status"
              >
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: bridgeDotColor }}
                />
                <span>{bridgeStatusLabel}</span>
              </span>
            </div>

            <div>
              <label
                htmlFor="jumavoy-bridge-token"
                className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1"
              >
                Bridge Secret Token
              </label>
              <div className="relative">
                <input
                  id="jumavoy-bridge-token"
                  type={showToken ? 'text' : 'password'}
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="Paste token from npm run bridge"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full font-mono text-[11.5px] bg-surface-elevated text-ink-primary placeholder:text-ink-tertiary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm pl-2.5 pr-9 py-2"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((s) => !s)}
                  aria-label={showToken ? 'Hide token' : 'Show token'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-tertiary hover:text-ink-primary p-1"
                >
                  {showToken ? (
                    <EyeOff className="w-3.5 h-3.5" strokeWidth={1.5} />
                  ) : (
                    <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
                  )}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label
                  htmlFor="jumavoy-bridge-port"
                  className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1"
                >
                  Localhost Port
                </label>
                <input
                  id="jumavoy-bridge-port"
                  type="number"
                  min={1024}
                  max={65535}
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  className="w-full font-mono text-[11.5px] bg-surface-elevated text-ink-primary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2.5 py-1.5 tabular-nums"
                />
              </div>

              <div>
                <label
                  htmlFor="jumavoy-bridge-effort"
                  className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1"
                >
                  Effort
                </label>
                <select
                  id="jumavoy-bridge-effort"
                  value={agyEffort}
                  onChange={(e) =>
                    setAgyEffort(e.target.value as 'low' | 'medium' | 'high')
                  }
                  className="w-full text-[12px] bg-surface-elevated text-ink-primary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2 py-1.5"
                >
                  <option value="low">Low (Fast)</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="jumavoy-bridge-model"
                className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1"
              >
                Model Slug
              </label>
              <input
                id="jumavoy-bridge-model"
                type="text"
                value={agyModel}
                onChange={(e) => setAgyModel(e.target.value)}
                placeholder="gemini-helium-low"
                spellCheck={false}
                className="w-full font-mono text-[11.5px] bg-surface-elevated text-ink-primary placeholder:text-ink-tertiary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2.5 py-1.5"
              />
            </div>

            <div className="border-t border-border-hairline pt-2.5">
              <button
                type="button"
                onClick={() => setBridgeAdvancedOpen((o) => !o)}
                className="w-full flex items-center justify-between text-[11.5px] font-medium text-ink-secondary hover:text-ink-primary"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>Blocked Domains (Scam Protection)</span>
                </span>
                {bridgeAdvancedOpen ? (
                  <ChevronUp className="w-3.5 h-3.5" strokeWidth={1.5} />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
                )}
              </button>

              {bridgeAdvancedOpen && (
                <div className="mt-2">
                  <textarea
                    rows={2}
                    value={blockedDomainsText}
                    onChange={(e) => setBlockedDomainsText(e.target.value)}
                    placeholder="example-scam.com, phishing-site.net"
                    spellCheck={false}
                    className="w-full font-mono text-[11px] bg-surface-elevated text-ink-primary placeholder:text-ink-tertiary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2.5 py-1.5 resize-none"
                  />
                  <p className="mt-1 text-[10.5px] text-ink-tertiary">
                    Comma or newline separated. Actions on these domains trigger a Red Warning.
                  </p>
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={bridgeStatus === 'connecting' || token.trim().length === 0}
              className="w-full h-9 rounded-md bg-accent-primary hover:bg-accent-hover disabled:opacity-50 text-ink-onAccent font-medium text-[13px] flex items-center justify-center gap-2 transition-colors"
            >
              {bridgeStatus === 'connecting' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
                  <span>Connecting Bridge...</span>
                </>
              ) : (
                <>
                  <Plug className="w-4 h-4" strokeWidth={1.5} />
                  <span>Save &amp; Connect Bridge</span>
                </>
              )}
            </button>
          </form>
        ) : (
          <>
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

            <form onSubmit={handleDirectApiSubmit} className="space-y-3.5">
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
          </>
        )}
      </div>
    </div>
  );
}
