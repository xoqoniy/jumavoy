import type {
  ManageTabsArgs,
  ManageTabsResult,
  ManagedTabInfo,
} from '../shared/types';
import { isRestrictedUrl } from '../shared/constants';
import { logger } from '../shared/logger';
import { debuggerManager } from './cdp/debuggerManager';

const GROUP_TITLE = 'Jumavoy';

export class TabGroupManager {
  private groupId: number | null = null;
  private managedTabIds = new Set<number>();

  getGroupId(): number | null {
    return this.groupId;
  }

  async ensureTabInGroup(tabId: number): Promise<number | null> {
    this.managedTabIds.add(tabId);
    if (!chrome.tabs?.group || !chrome.tabGroups) return null;

    try {
      if (this.groupId !== null) {
        // Verify existing group still exists
        const existing = await chrome.tabGroups.get(this.groupId).catch(() => null);
        if (!existing) {
          this.groupId = null;
        }
      }

      if (this.groupId !== null) {
        await chrome.tabs.group({ groupId: this.groupId, tabIds: [tabId] });
      } else {
        const newGroupId = await chrome.tabs.group({ tabIds: [tabId] });
        this.groupId = newGroupId;
        await chrome.tabGroups.update(newGroupId, {
          title: GROUP_TITLE,
          color: 'red',
          collapsed: false,
        });
      }
      return this.groupId;
    } catch (err) {
      logger.warn('TabGroup', 'Could not add tab to Jumavoy group', err);
      return null;
    }
  }

  async waitForTabLoad(tabId: number, timeoutMs = 12_000): Promise<void> {
    const current = await chrome.tabs.get(tabId).catch(() => null);
    if (!current || current.status === 'complete') return;

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }, timeoutMs);

      const listener = (updatedTabId: number, info: chrome.tabs.TabChangeInfo) => {
        if (updatedTabId === tabId && info.status === 'complete') {
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      };
      chrome.tabs.onUpdated.addListener(listener);
    });
  }

  async executeTabOperation(
    args: ManageTabsArgs,
    currentTabId: number
  ): Promise<ManageTabsResult> {
    try {
      switch (args.operation) {
        case 'open': {
          if (!args.url || !/^https?:\/\//i.test(args.url)) {
            return {
              success: false,
              operation: 'open',
              error: 'A valid http:// or https:// URL is required to open a tab.',
            };
          }
          if (isRestrictedUrl(args.url)) {
            return {
              success: false,
              operation: 'open',
              error: `Cannot automate restricted URL: ${args.url}`,
            };
          }
          const tab = await chrome.tabs.create({ url: args.url, active: true });
          if (typeof tab.id !== 'number') {
            return { success: false, operation: 'open', error: 'Chrome did not return a tab ID.' };
          }
          await this.ensureTabInGroup(tab.id);
          await this.waitForTabLoad(tab.id);
          return { success: true, operation: 'open', activeTabId: tab.id };
        }

        case 'navigate': {
          if (!args.url || !/^https?:\/\//i.test(args.url)) {
            return {
              success: false,
              operation: 'navigate',
              error: 'A valid http:// or https:// URL is required to navigate.',
            };
          }
          if (isRestrictedUrl(args.url)) {
            return {
              success: false,
              operation: 'navigate',
              error: `Cannot automate restricted URL: ${args.url}`,
            };
          }
          await chrome.tabs.update(currentTabId, { url: args.url, active: true });
          await this.ensureTabInGroup(currentTabId);
          await this.waitForTabLoad(currentTabId);
          return { success: true, operation: 'navigate', activeTabId: currentTabId };
        }

        case 'switch': {
          if (typeof args.tab_id !== 'number') {
            return { success: false, operation: 'switch', error: 'tab_id is required for switch.' };
          }
          await chrome.tabs.update(args.tab_id, { active: true });
          await this.ensureTabInGroup(args.tab_id);
          return { success: true, operation: 'switch', activeTabId: args.tab_id };
        }

        case 'go_back': {
          await chrome.tabs.goBack(currentTabId);
          await this.waitForTabLoad(currentTabId, 6000);
          return { success: true, operation: 'go_back', activeTabId: currentTabId };
        }

        case 'reload': {
          await chrome.tabs.reload(currentTabId);
          await this.waitForTabLoad(currentTabId);
          return { success: true, operation: 'reload', activeTabId: currentTabId };
        }

        case 'close': {
          const targetId = typeof args.tab_id === 'number' ? args.tab_id : currentTabId;
          await debuggerManager.detach(targetId);
          this.managedTabIds.delete(targetId);
          await chrome.tabs.remove(targetId);
          const [fallback] = await chrome.tabs.query({ active: true, currentWindow: true });
          return {
            success: true,
            operation: 'close',
            activeTabId: fallback?.id,
          };
        }

        case 'list': {
          const allTabs = await chrome.tabs.query({ currentWindow: true });
          const tabs: ManagedTabInfo[] = allTabs
            .filter((t) => typeof t.id === 'number')
            .map((t) => ({
              tabId: t.id!,
              title: (t.title ?? '').slice(0, 60),
              url: (t.url ?? '').slice(0, 90),
              active: Boolean(t.active),
              inJumavoyGroup:
                (this.groupId !== null && t.groupId === this.groupId) ||
                this.managedTabIds.has(t.id!),
            }));
          return {
            success: true,
            operation: 'list',
            activeTabId: currentTabId,
            tabs,
          };
        }
      }
    } catch (err) {
      return {
        success: false,
        operation: args.operation,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export const tabGroupManager = new TabGroupManager();
