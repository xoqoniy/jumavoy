import type {
  ApiKeyConfig,
  BridgeConfig,
  ExecutionMode,
  ProfileVault,
  SessionState,
  UserPreferences,
} from './types';
import {
  DEFAULT_API_CONFIG,
  DEFAULT_BRIDGE_CONFIG,
  DEFAULT_PROFILE_VAULT,
  DEFAULT_USER_PREFS,
  STORAGE_KEYS,
  createInitialSessionState,
} from './constants';

/**
 * Strictly uses chrome.storage.local for API keys and Profile Vault (never chrome.storage.sync).
 */
export async function loadApiKeyConfig(): Promise<ApiKeyConfig> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.API_CONFIG);
  const saved = result[STORAGE_KEYS.API_CONFIG] as Partial<ApiKeyConfig> | undefined;
  if (!saved) return { ...DEFAULT_API_CONFIG };
  return {
    ...DEFAULT_API_CONFIG,
    ...saved,
  };
}

export async function saveApiKeyConfig(config: ApiKeyConfig): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.API_CONFIG]: config,
  });
}

export async function loadBridgeConfig(): Promise<BridgeConfig> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.BRIDGE_CONFIG);
  const saved = result[STORAGE_KEYS.BRIDGE_CONFIG] as Partial<BridgeConfig> | undefined;
  if (!saved) return { ...DEFAULT_BRIDGE_CONFIG };
  return {
    ...DEFAULT_BRIDGE_CONFIG,
    ...saved,
  };
}

export async function saveBridgeConfig(config: BridgeConfig): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.BRIDGE_CONFIG]: config,
  });
}

export async function loadProfileVault(): Promise<ProfileVault> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.PROFILE_VAULT);
  const saved = result[STORAGE_KEYS.PROFILE_VAULT] as Partial<ProfileVault> | undefined;
  if (!saved) return { ...DEFAULT_PROFILE_VAULT };
  return {
    ...DEFAULT_PROFILE_VAULT,
    ...saved,
  };
}

export async function saveProfileVault(vault: ProfileVault): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.PROFILE_VAULT]: vault,
  });
}

export async function loadExecutionMode(): Promise<ExecutionMode> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.EXECUTION_MODE);
  const mode = result[STORAGE_KEYS.EXECUTION_MODE];
  return mode === 'turbo' || mode === 'review' ? mode : 'review';
}

export async function saveExecutionMode(mode: ExecutionMode): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.EXECUTION_MODE]: mode,
  });
}

/**
 * Mirrors active task state into chrome.storage.session so MV3 Service Worker
 * restarts or Side Panel reconnects recover gracefully.
 */
export async function loadSessionState(fallbackMode: ExecutionMode = 'review'): Promise<SessionState> {
  if (!chrome.storage?.session) {
    return createInitialSessionState(fallbackMode);
  }
  const result = await chrome.storage.session.get(STORAGE_KEYS.SESSION_STATE);
  const saved = result[STORAGE_KEYS.SESSION_STATE] as SessionState | undefined;
  if (!saved) return createInitialSessionState(fallbackMode);
  return saved;
}

export async function loadUserPreferences(): Promise<UserPreferences> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.USER_PREFS);
  const saved = result[STORAGE_KEYS.USER_PREFS] as Partial<UserPreferences> | undefined;
  if (!saved) return { ...DEFAULT_USER_PREFS };
  return {
    ...DEFAULT_USER_PREFS,
    ...saved,
  };
}

export async function saveUserPreferences(prefs: UserPreferences): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.USER_PREFS]: prefs,
  });
}

export interface PersistedTokenUsage {
  sessionTotalTokens: number;
  apiCallsCount: number;
  lastTurnInputTokens: number;
  lastTurnOutputTokens: number;
  lastTurnThoughtsTokens: number;
}

export async function loadPersistedTokenUsage(): Promise<PersistedTokenUsage> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.TOKEN_USAGE);
  const saved = result[STORAGE_KEYS.TOKEN_USAGE] as Partial<PersistedTokenUsage> | undefined;
  return {
    sessionTotalTokens: Math.max(0, Number(saved?.sessionTotalTokens ?? 0) || 0),
    apiCallsCount: Math.max(0, Number(saved?.apiCallsCount ?? 0) || 0),
    lastTurnInputTokens: Math.max(0, Number(saved?.lastTurnInputTokens ?? 0) || 0),
    lastTurnOutputTokens: Math.max(0, Number(saved?.lastTurnOutputTokens ?? 0) || 0),
    lastTurnThoughtsTokens: Math.max(0, Number(saved?.lastTurnThoughtsTokens ?? 0) || 0),
  };
}

export async function savePersistedTokenUsage(usage: PersistedTokenUsage): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.TOKEN_USAGE]: usage,
  });
}

export async function saveSessionState(state: SessionState): Promise<void> {
  if (!chrome.storage?.session) return;
  await chrome.storage.session.set({
    [STORAGE_KEYS.SESSION_STATE]: state,
  });
}
