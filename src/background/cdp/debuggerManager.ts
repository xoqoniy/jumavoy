import {
  CDP_PROTOCOL_VERSION,
  DEBUGGER_IDLE_DETACH_MS,
  isRestrictedUrl,
} from '../../shared/constants';
import { logger } from '../../shared/logger';

export class DebuggerError extends Error {
  constructor(
    public readonly code:
      | 'RESTRICTED_PAGE'
      | 'ALREADY_ATTACHED'
      | 'POLICY_BLOCKED'
      | 'TAB_CLOSED'
      | 'COMMAND_FAILED',
    message: string
  ) {
    super(message);
    this.name = 'DebuggerError';
  }
}

interface AttachedTabState {
  tabId: number;
  domainsEnabled: boolean;
  lastActivityAt: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

type DetachCallback = (tabId: number, reason: string) => void;

export class DebuggerManager {
  private attachedTabs = new Map<number, AttachedTabState>();
  private detachListeners = new Set<DetachCallback>();
  private listenerRegistered = false;

  constructor() {
    this.registerChromeListeners();
  }

  private registerChromeListeners(): void {
    if (this.listenerRegistered || typeof chrome === 'undefined' || !chrome.debugger) {
      return;
    }
    this.listenerRegistered = true;

    chrome.debugger.onDetach.addListener((source, reason) => {
      const tabId = source.tabId;
      if (typeof tabId !== 'number') return;
      const state = this.attachedTabs.get(tabId);
      if (state?.idleTimer) {
        clearTimeout(state.idleTimer);
      }
      this.attachedTabs.delete(tabId);
      logger.info('Debugger', `Tab ${tabId} detached (${reason})`);
      for (const cb of this.detachListeners) {
        try {
          cb(tabId, reason);
        } catch (err) {
          logger.warn('Debugger', 'Detach listener error', err);
        }
      }
    });

    chrome.tabs?.onRemoved?.addListener((tabId) => {
      const state = this.attachedTabs.get(tabId);
      if (state?.idleTimer) {
        clearTimeout(state.idleTimer);
      }
      this.attachedTabs.delete(tabId);
    });
  }

  onDetach(callback: DetachCallback): () => void {
    this.detachListeners.add(callback);
    return () => this.detachListeners.delete(callback);
  }

  isAttached(tabId: number): boolean {
    return this.attachedTabs.has(tabId);
  }

  hasAnyAttached(): boolean {
    return this.attachedTabs.size > 0;
  }

  getAttachedTabIds(): number[] {
    return Array.from(this.attachedTabs.keys());
  }

  async attach(tabId: number): Promise<void> {
    const existing = this.attachedTabs.get(tabId);
    if (existing) {
      this.bumpIdleTimer(tabId);
      if (!existing.domainsEnabled) {
        await this.enableDomains(tabId);
        existing.domainsEnabled = true;
      }
      return;
    }

    let tab: chrome.tabs.Tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      throw new DebuggerError('TAB_CLOSED', `Target tab ${tabId} no longer exists.`);
    }

    if (isRestrictedUrl(tab.url)) {
      throw new DebuggerError(
        'RESTRICTED_PAGE',
        `Chrome prevents automation on restricted pages (${tab.url ?? 'unknown'}). Navigate to a standard http:// or https:// website first.`
      );
    }

    try {
      await chrome.debugger.attach({ tabId }, CDP_PROTOCOL_VERSION);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/already attached/i.test(msg)) {
        // Another DevTools instance or prior session is attached
        logger.warn('Debugger', `Tab ${tabId} already had a debugger attached: ${msg}`);
        throw new DebuggerError(
          'ALREADY_ATTACHED',
          'Another debugger (such as Chrome DevTools) is attached to this tab. Close DevTools on this tab and retry.'
        );
      }
      if (/cannot attach|cannot access|policy|enterprise/i.test(msg)) {
        throw new DebuggerError(
          'POLICY_BLOCKED',
          `Chrome blocked debugger attachment on this tab: ${msg}`
        );
      }
      throw new DebuggerError('COMMAND_FAILED', `Failed to attach debugger: ${msg}`);
    }

    const state: AttachedTabState = {
      tabId,
      domainsEnabled: false,
      lastActivityAt: Date.now(),
      idleTimer: null,
    };
    this.attachedTabs.set(tabId, state);
    this.bumpIdleTimer(tabId);

    try {
      await this.enableDomains(tabId);
      state.domainsEnabled = true;
    } catch (err) {
      await this.detach(tabId);
      throw err;
    }
  }

  private async enableDomains(tabId: number): Promise<void> {
    const domains = ['DOM.enable', 'Accessibility.enable', 'Page.enable', 'DOMSnapshot.enable'];
    for (const method of domains) {
      try {
        await chrome.debugger.sendCommand({ tabId }, method);
      } catch (err) {
        // DOMSnapshot.enable can be a no-op on some Chrome builds; only fail on core domains
        if (method !== 'DOMSnapshot.enable') {
          const msg = err instanceof Error ? err.message : String(err);
          throw new DebuggerError('COMMAND_FAILED', `CDP ${method} failed: ${msg}`);
        }
      }
    }

    // Enable flattened OOPIF auto-attach when supported (non-fatal if restricted by Chrome policy)
    try {
      await chrome.debugger.sendCommand({ tabId }, 'Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
      });
    } catch {
      // Non-fatal: frameBridge.ts provides universal all_frames fallback for cross-origin iframes
    }
  }

  async sendCommand<T = Record<string, unknown>>(
    tabId: number,
    method: string,
    params?: Record<string, unknown>
  ): Promise<T> {
    if (!this.attachedTabs.has(tabId)) {
      await this.attach(tabId);
    }
    this.bumpIdleTimer(tabId);

    try {
      const result = await chrome.debugger.sendCommand({ tabId }, method, params);
      return (result ?? {}) as T;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/not attached|detached|target closed/i.test(msg)) {
        this.cleanupLocalState(tabId);
        throw new DebuggerError('TAB_CLOSED', `Debugger detached during ${method}: ${msg}`);
      }
      throw new DebuggerError('COMMAND_FAILED', `CDP ${method} error: ${msg}`);
    }
  }

  async detach(tabId: number): Promise<void> {
    const state = this.attachedTabs.get(tabId);
    if (state?.idleTimer) {
      clearTimeout(state.idleTimer);
    }
    this.attachedTabs.delete(tabId);

    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // Ignore if already detached or tab already closed
    }
  }

  async detachAll(): Promise<void> {
    const ids = Array.from(this.attachedTabs.keys());
    await Promise.all(ids.map((id) => this.detach(id)));
  }

  private cleanupLocalState(tabId: number): void {
    const state = this.attachedTabs.get(tabId);
    if (state?.idleTimer) {
      clearTimeout(state.idleTimer);
    }
    this.attachedTabs.delete(tabId);
  }

  private bumpIdleTimer(tabId: number): void {
    const state = this.attachedTabs.get(tabId);
    if (!state) return;
    state.lastActivityAt = Date.now();
    if (state.idleTimer) {
      clearTimeout(state.idleTimer);
    }
    state.idleTimer = setTimeout(() => {
      logger.info('Debugger', `Idle timeout (${DEBUGGER_IDLE_DETACH_MS}ms) reached for tab ${tabId}; detaching.`);
      void this.detach(tabId);
    }, DEBUGGER_IDLE_DETACH_MS);
  }
}

export const debuggerManager = new DebuggerManager();
