import type {
  ApiKeyConfig,
  BridgeConfig,
  ExecutionMode,
  GeminiModelId,
  ProfileVault,
  SessionState,
  TokenBarZone,
  TokenMetrics,
  UserPreferences,
} from './types';

export const PORT_NAME = 'jumavoy-sidepanel';

export const STORAGE_KEYS = {
  API_CONFIG: 'jumavoy_api_config',
  BRIDGE_CONFIG: 'jumavoy_bridge_config',
  PROFILE_VAULT: 'jumavoy_profile_vault',
  EXECUTION_MODE: 'jumavoy_execution_mode',
  SESSION_STATE: 'jumavoy_session_state',
  USER_PREFS: 'jumavoy_user_prefs',
  TOKEN_USAGE: 'jumavoy_token_usage',
} as const;

export const DEFAULT_BRIDGE_PORT = 17892;
export const DEFAULT_STEP_LIMIT = 25;
export const RED_WARNING_TIMEOUT_MS = 60_000;
export const MCP_SNAPSHOT_MAX_TOKENS = 4_000;

export const DEFAULT_BRIDGE_CONFIG: BridgeConfig = {
  backend: 'antigravity-bridge',
  port: DEFAULT_BRIDGE_PORT,
  token: '',
  agyModel: 'gemini-helium-low',
  agyEffort: 'low',
  blockedDomains: [],
};

export const DEFAULT_USER_PREFS: UserPreferences = {
  tokenBudgetCap: 50_000,
  autoRunVoice: false,
};

export const TOKEN_BUDGET_CAP_OPTIONS = [25_000, 50_000, 100_000, 250_000] as const;

export const TOKEN_BAR_COLORS: Record<TokenBarZone, string> = {
  green: '#2E7D5B',
  yellow: '#C98A24',
  red: '#C23B3B',
};

export interface TokenUsageBarState {
  percent: number;
  clampedPercent: number;
  zone: TokenBarZone;
  colorHex: string;
}

/**
 * Computes color-coded Token Usage Bar state:
 *  - 0%  .. 50% : Natural Forest Green (#2E7D5B)
 *  - 50% .. 80% : Warm Ochre Yellow (#C98A24)
 *  - > 80%      : Brick Alert Red (#C23B3B)
 */
export function getTokenUsageBarState(
  usedTokens: number,
  budgetCap = DEFAULT_USER_PREFS.tokenBudgetCap
): TokenUsageBarState {
  const safeCap = Math.max(1, budgetCap);
  const rawPct = (Math.max(0, usedTokens) / safeCap) * 100;
  const percent = Math.round(rawPct * 10) / 10;
  const clampedPercent = Math.min(100, Math.max(0, rawPct));
  const zone: TokenBarZone = rawPct > 80 ? 'red' : rawPct > 50 ? 'yellow' : 'green';
  return {
    percent,
    clampedPercent,
    zone,
    colorHex: TOKEN_BAR_COLORS[zone],
  };
}

export const TOKEN_BUDGETS = {
  FULL_SNAPSHOT_MAX: 950,
  FULL_SNAPSHOT_SOFT_GUARD: 915,
  DELTA_MAX: 250,
  MICRO_CROP_TOKENS: 258,
  TOTAL_TURN_INPUT_MAX: 1800,
  HISTORY_MAX_TOKENS: 260,
  PROFILE_SUMMARY_MAX_TOKENS: 110,
} as const;

export interface RateLimitTier {
  safeRpm: number;
  minSpacingMs: number;
  freeTierRpm: number;
  freeTierRpd: number;
}

export const DEFAULT_FLASH_LITE_MODEL = 'gemini-3.1-flash-lite-preview';
export const DEFAULT_FLASH_MODEL = 'gemini-3-flash-preview';

export const FLASH_LITE_MODEL_CANDIDATES: readonly string[] = [
  'gemini-3.1-flash-lite-preview',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-flash-latest',
];

export const FLASH_MODEL_CANDIDATES: readonly string[] = [
  'gemini-3-flash-preview',
  'gemini-3-flash',
  'gemini-3.5-flash',
  'gemini-2.5-flash',
  'gemini-flash-latest',
];

export const BUDGET_EXTENSION_STEP = 25_000;
export const DEFAULT_MAX_ROUTINE_ITERATIONS = 30;

export const FLASH_LITE_RATE_TIER: RateLimitTier = {
  safeRpm: 12,
  minSpacingMs: 5000,
  freeTierRpm: 15,
  freeTierRpd: 1000,
};

export const FLASH_RATE_TIER: RateLimitTier = {
  safeRpm: 8,
  minSpacingMs: 7500,
  freeTierRpm: 10,
  freeTierRpd: 250,
};

export const RATE_LIMITS: Record<string, RateLimitTier> = {
  'gemini-3.1-flash-lite-preview': FLASH_LITE_RATE_TIER,
  'gemini-3.1-flash-lite': FLASH_LITE_RATE_TIER,
  'gemini-3-flash-preview': FLASH_RATE_TIER,
  'gemini-3-flash': FLASH_RATE_TIER,
  'gemini-2.5-flash-lite': FLASH_LITE_RATE_TIER,
  'gemini-2.5-flash': FLASH_RATE_TIER,
};

export function isFlashLiteModel(model: GeminiModelId): boolean {
  return model.toLowerCase().includes('lite');
}

export function getRateLimitConfig(model: GeminiModelId): RateLimitTier {
  if (RATE_LIMITS[model]) return RATE_LIMITS[model];
  return isFlashLiteModel(model) ? FLASH_LITE_RATE_TIER : FLASH_RATE_TIER;
}

export const CDP_PROTOCOL_VERSION = '1.3';
export const DEBUGGER_IDLE_DETACH_MS = 60_000;
export const MAX_AGENT_TURNS_PER_TASK = 24;
export const MAX_MACRO_STEPS = 12;

export const RESTRICTED_URL_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'edge://',
  'about:',
  'devtools://',
  'view-source:',
  'https://chromewebstore.google.com/',
  'https://chrome.google.com/webstore',
] as const;

export function isRestrictedUrl(url?: string | null): boolean {
  if (!url) return true;
  const lower = url.toLowerCase();
  return RESTRICTED_URL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export interface KeyDefinition {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
}

export const KEY_LOOKUP_TABLE: Record<string, KeyDefinition> = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
};

export const DEFAULT_API_CONFIG: ApiKeyConfig = {
  apiKey: '',
  providerMode: 'auto',
  resolvedProvider: null,
  customBaseUrl: '',
  modelPreference: 'auto',
  isVerified: false,
};

export const DEFAULT_PROFILE_VAULT: ProfileVault = {
  fullName: '',
  email: '',
  phone: '',
  location: '',
  linkedinUrl: '',
  portfolioUrl: '',
  yearsOfExperience: '',
  workAuthorization: '',
  shortBio: '',
  customNotes: '',
};

export function createInitialMetrics(
  tokenBudgetCap = DEFAULT_USER_PREFS.tokenBudgetCap
): TokenMetrics {
  return {
    lastTurnInputTokens: 0,
    lastTurnOutputTokens: 0,
    lastTurnThoughtsTokens: 0,
    lastSnapshotTokens: 0,
    lastSnapshotKind: 'none',
    sessionTotalTokens: 0,
    sessionTokenBudgetCap: tokenBudgetCap,
    apiCallsCount: 0,
    rpmStatus: {
      model: DEFAULT_FLASH_LITE_MODEL,
      usedInWindow: 0,
      safeLimit: getRateLimitConfig(DEFAULT_FLASH_LITE_MODEL).safeRpm,
    },
  };
}

export function createInitialSessionState(mode: ExecutionMode = 'review'): SessionState {
  return {
    taskId: null,
    status: 'idle',
    mode,
    activeTabId: null,
    activeTabDomain: null,
    activeTabTitle: null,
    tabGroupId: null,
    debuggerAttached: false,
    bridgeStatus: 'disconnected',
    agyConversationId: null,
    stepCount: 0,
    stepLimit: DEFAULT_STEP_LIMIT,
    messages: [],
    pendingReview: null,
    pendingRedWarning: null,
    pendingStepLimitPause: null,
    pendingHandoff: null,
    pendingBudgetPause: null,
    routineProgress: null,
    metrics: createInitialMetrics(),
  };
}
