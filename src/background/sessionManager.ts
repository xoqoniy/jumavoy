import type {
  AgentMessage,
  ExecutionMode,
  PortMessageToSidePanel,
  SessionState,
  TokenMetrics,
  UserPreferences,
} from '../shared/types';
import {
  DEFAULT_USER_PREFS,
  createInitialSessionState,
} from '../shared/constants';
import {
  loadExecutionMode,
  loadPersistedTokenUsage,
  loadSessionState,
  loadUserPreferences,
  saveExecutionMode,
  savePersistedTokenUsage,
  saveSessionState,
  saveUserPreferences,
} from '../shared/storage';
import { logger } from '../shared/logger';

export class SessionManager {
  private state: SessionState = createInitialSessionState('review');
  private userPrefs: UserPreferences = { ...DEFAULT_USER_PREFS };
  private ports = new Set<chrome.runtime.Port>();
  private portDisconnectListeners = new Set<() => void>();
  private hydrated = false;

  async hydrate(): Promise<SessionState> {
    if (this.hydrated) return this.state;
    const [savedMode, savedPrefs, savedUsage] = await Promise.all([
      loadExecutionMode(),
      loadUserPreferences(),
      loadPersistedTokenUsage(),
    ]);
    const savedSession = await loadSessionState(savedMode);
    this.userPrefs = savedPrefs;
    this.state = {
      ...savedSession,
      mode: savedMode,
      metrics: {
        ...savedSession.metrics,
        sessionTotalTokens: Math.max(
          savedSession.metrics.sessionTotalTokens,
          savedUsage.sessionTotalTokens
        ),
        apiCallsCount: Math.max(savedSession.metrics.apiCallsCount, savedUsage.apiCallsCount),
        lastTurnInputTokens:
          savedSession.metrics.lastTurnInputTokens || savedUsage.lastTurnInputTokens,
        lastTurnOutputTokens:
          savedSession.metrics.lastTurnOutputTokens || savedUsage.lastTurnOutputTokens,
        lastTurnThoughtsTokens:
          savedSession.metrics.lastTurnThoughtsTokens || savedUsage.lastTurnThoughtsTokens,
        sessionTokenBudgetCap:
          savedPrefs.tokenBudgetCap ?? savedSession.metrics.sessionTokenBudgetCap ?? DEFAULT_USER_PREFS.tokenBudgetCap,
      },
    };
    this.hydrated = true;
    return this.state;
  }

  getState(): SessionState {
    return this.state;
  }

  getUserPrefs(): UserPreferences {
    return this.userPrefs;
  }

  hasConnectedPorts(): boolean {
    return this.ports.size > 0;
  }

  onPortDisconnect(callback: () => void): () => void {
    this.portDisconnectListeners.add(callback);
    return () => {
      this.portDisconnectListeners.delete(callback);
    };
  }

  attachPort(port: chrome.runtime.Port): void {
    this.ports.add(port);
    port.onDisconnect.addListener(() => {
      this.ports.delete(port);
      if (this.ports.size === 0) {
        for (const cb of this.portDisconnectListeners) {
          try {
            cb();
          } catch (err) {
            logger.warn('Session', 'Port disconnect listener error', err);
          }
        }
      }
    });
    this.postToPort(port, { type: 'SESSION_SYNC', payload: this.state });
    this.postToPort(port, { type: 'USER_PREFS_SYNC', payload: this.userPrefs });
  }

  private postToPort(port: chrome.runtime.Port, msg: PortMessageToSidePanel): void {
    try {
      port.postMessage(msg);
    } catch (err) {
      logger.warn('Session', 'Failed posting message to disconnected port', err);
      this.ports.delete(port);
    }
  }

  broadcast(msg: PortMessageToSidePanel): void {
    for (const port of this.ports) {
      this.postToPort(port, msg);
    }
  }

  async setMode(mode: ExecutionMode): Promise<void> {
    this.state = { ...this.state, mode };
    await saveExecutionMode(mode);
    await this.persist();
    this.broadcast({ type: 'SESSION_PATCH', payload: { mode } });
  }

  async patch(partial: Partial<SessionState>): Promise<void> {
    this.state = { ...this.state, ...partial };
    await this.persist();
    this.broadcast({ type: 'SESSION_PATCH', payload: partial });
  }

  async appendMessage(message: AgentMessage): Promise<void> {
    const messages = [...this.state.messages, message].slice(-80);
    this.state = { ...this.state, messages };
    await this.persist();
    this.broadcast({ type: 'MESSAGE_APPEND', payload: message });
  }

  async updateMessage(id: string, patch: Partial<AgentMessage>): Promise<void> {
    const messages = this.state.messages.map((m) => (m.id === id ? { ...m, ...patch } : m));
    this.state = { ...this.state, messages };
    await this.persist();
    this.broadcast({ type: 'MESSAGE_UPDATE', payload: { id, patch } });
  }

  async updateMetrics(metrics: TokenMetrics): Promise<void> {
    this.state = { ...this.state, metrics };
    await this.persist();
    this.broadcast({ type: 'METRICS_UPDATE', payload: metrics });
  }

  async addVoiceTokens(tokensUsed: number): Promise<void> {
    if (!Number.isFinite(tokensUsed) || tokensUsed <= 0) return;
    const nextMetrics: TokenMetrics = {
      ...this.state.metrics,
      sessionTotalTokens: this.state.metrics.sessionTotalTokens + Math.round(tokensUsed),
      sessionTokenBudgetCap:
        this.state.metrics.sessionTokenBudgetCap ?? this.userPrefs.tokenBudgetCap,
      apiCallsCount: this.state.metrics.apiCallsCount + 1,
    };
    await this.updateMetrics(nextMetrics);
  }

  async saveUserPrefs(partial: Partial<UserPreferences>): Promise<UserPreferences> {
    const nextCap =
      typeof partial.tokenBudgetCap === 'number' && Number.isFinite(partial.tokenBudgetCap)
        ? Math.max(1_000, Math.round(partial.tokenBudgetCap))
        : this.userPrefs.tokenBudgetCap;
    const merged: UserPreferences = {
      ...this.userPrefs,
      ...partial,
      tokenBudgetCap: nextCap,
    };
    this.userPrefs = merged;
    await saveUserPreferences(merged);

    const nextMetrics: TokenMetrics = {
      ...this.state.metrics,
      sessionTokenBudgetCap: merged.tokenBudgetCap,
    };
    this.state = { ...this.state, metrics: nextMetrics };
    await this.persist();

    this.broadcast({ type: 'USER_PREFS_SYNC', payload: merged });
    this.broadcast({ type: 'METRICS_UPDATE', payload: nextMetrics });
    return merged;
  }

  async resetTokenCounter(): Promise<void> {
    const nextMetrics: TokenMetrics = {
      ...this.state.metrics,
      lastTurnInputTokens: 0,
      lastTurnOutputTokens: 0,
      lastTurnThoughtsTokens: 0,
      sessionTotalTokens: 0,
      sessionTokenBudgetCap: this.userPrefs.tokenBudgetCap,
      apiCallsCount: 0,
    };
    await savePersistedTokenUsage({
      sessionTotalTokens: 0,
      apiCallsCount: 0,
      lastTurnInputTokens: 0,
      lastTurnOutputTokens: 0,
      lastTurnThoughtsTokens: 0,
    }).catch(() => {});
    await this.updateMetrics(nextMetrics);
  }

  async clearHistory(): Promise<void> {
    const fresh = createInitialSessionState(this.state.mode);
    fresh.activeTabId = this.state.activeTabId;
    fresh.activeTabDomain = this.state.activeTabDomain;
    fresh.activeTabTitle = this.state.activeTabTitle;
    fresh.debuggerAttached = this.state.debuggerAttached;
    fresh.bridgeStatus = this.state.bridgeStatus ?? 'disconnected';
    fresh.metrics.sessionTokenBudgetCap = this.userPrefs.tokenBudgetCap;
    this.state = fresh;
    await this.persist();
    this.broadcast({ type: 'SESSION_SYNC', payload: this.state });
  }

  private async persist(): Promise<void> {
    await Promise.all([
      saveSessionState(this.state).catch((err) => {
        logger.warn('Session', 'Could not persist session state', err);
      }),
      savePersistedTokenUsage({
        sessionTotalTokens: this.state.metrics.sessionTotalTokens,
        apiCallsCount: this.state.metrics.apiCallsCount,
        lastTurnInputTokens: this.state.metrics.lastTurnInputTokens,
        lastTurnOutputTokens: this.state.metrics.lastTurnOutputTokens,
        lastTurnThoughtsTokens: this.state.metrics.lastTurnThoughtsTokens ?? 0,
      }).catch(() => {}),
    ]);
  }
}

export const sessionManager = new SessionManager();
