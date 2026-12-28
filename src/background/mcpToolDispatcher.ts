/**
 * Jumavoy — MCP Tool Dispatcher (`mybrowser` 11-tool implementation)
 *
 * Dispatches incoming MCP tool calls from the local Antigravity bridge:
 *   snapshot, click, type, fill_form, select, scroll,
 *   navigate, back, tabs, wait, screenshot
 *
 * Security & Reliability invariants:
 *  - Every risky action passes through `evaluateRedWarning` + `CancelledActionGuard`
 *    in extension code BEFORE any CDP call (holds in ALL modes including Turbo).
 *  - Fail-closed Red Warning confirmation: 60s timeout, Side Panel close, or
 *    port disconnect automatically resolves as Cancel.
 *  - Level 2 warnings strictly verify typed domain matches `requiredDomainInput`.
 *  - `navigate` / `tabs(open)` strictly allow only `http://` and `https://` URLs.
 *  - 2-strike numbered-box screenshot escalation: 2nd failure on same target ref
 *    attaches one DPR-corrected annotated screenshot; 3rd failure stops & asks user.
 */

import type {
  MacroAction,
  RedWarningDecision,
  RedWarningPayload,
  SpatialElement,
  SpatialSnapshot,
} from '../shared/types';
import {
  MCP_SNAPSHOT_MAX_TOKENS,
  RED_WARNING_TIMEOUT_MS,
  isRestrictedUrl,
} from '../shared/constants';
import { loadBridgeConfig, loadProfileVault } from '../shared/storage';
import { logger } from '../shared/logger';
import { debuggerManager } from './cdp/debuggerManager';
import { captureSpatialSnapshot, formatMcpSnapshot } from './cdp/spatialDistiller';
import {
  clickElementByRef,
  executeMacroBatch,
  scrollToTarget,
} from './cdp/actionExecutor';
import { captureProtectedScreenshot } from './cdp/screenshotEngine';
import { tabGroupManager } from './tabGroupManager';
import { sessionManager } from './sessionManager';
import {
  classifyPiiCategory,
  classifyPrivateField,
  type PiiCategory,
} from './safety/privateFields';
import {
  CancelledActionGuard,
  evaluateRedWarning,
  extractHostname,
  type RedWarningEvalContext,
  type RedWarningFormField,
} from './safety/redWarningEngine';

export type McpContentItem =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface McpToolResult {
  content: McpContentItem[];
  isError?: boolean;
}

interface PendingRedWarningEntry {
  warning: RedWarningPayload;
  domain: string;
  actionKey: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (approved: boolean) => void;
}

const HTTP_URL_RE = /^https?:\/\//i;

export function parseRefId(ref: unknown): number | undefined {
  if (typeof ref === 'number' && Number.isFinite(ref) && ref > 0) {
    return Math.floor(ref);
  }
  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    const match = trimmed.match(/^e?(\d+)$/i);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
    }
  }
  return undefined;
}

function textResult(text: string, isError = false): McpToolResult {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class McpToolDispatcher {
  private lastSnapshot: SpatialSnapshot | null = null;
  private cancelledGuard = new CancelledActionGuard();
  private sessionPiiCategories = new Set<PiiCategory>();
  private failureCountsByRef = new Map<string, number>();
  private pendingWarning: PendingRedWarningEntry | null = null;
  private activeAbortController: AbortController | null = null;

  resetForNewTask(): void {
    this.cancelledGuard.reset();
    this.sessionPiiCategories.clear();
    this.failureCountsByRef.clear();
    this.cancelPendingRedWarning('New task started');
    this.activeAbortController?.abort();
    this.activeAbortController = new AbortController();
  }

  abortActiveOperations(): void {
    this.cancelPendingRedWarning('Task stopped');
    this.activeAbortController?.abort();
    this.activeAbortController = null;
  }

  hasPendingRedWarning(): boolean {
    return this.pendingWarning !== null;
  }

  /**
   * Resolves a pending Red Warning from the Side Panel.
   * Strictly enforces Level 2 exact domain match (case-insensitive).
   */
  resolveRedWarningDecision(decision: RedWarningDecision): boolean {
    const entry = this.pendingWarning;
    if (!entry || entry.warning.warningId !== decision.warningId) {
      return false;
    }

    let approved = Boolean(decision.approved);
    if (approved && entry.warning.level === 2 && entry.warning.requiredDomainInput) {
      const expected = entry.warning.requiredDomainInput.trim().toLowerCase();
      const provided = (decision.typedDomain ?? '').trim().toLowerCase();
      if (!provided || provided !== expected) {
        logger.warn(
          'RedWarning',
          `Level 2 domain confirmation mismatch (expected="${expected}", got="${provided}"); failing closed.`
        );
        approved = false;
      }
    }

    clearTimeout(entry.timer);
    this.pendingWarning = null;

    if (!approved) {
      this.cancelledGuard.recordCancellation(
        entry.domain,
        entry.actionKey,
        entry.warning.category
      );
    }

    void sessionManager.patch({
      pendingRedWarning: null,
      status: 'running',
    });

    entry.resolve(approved);
    return true;
  }

  /**
   * Fail-closed cancellation invoked on Side Panel close, port disconnect,
   * 60s timeout, or user Stop.
   */
  cancelPendingRedWarning(reason = 'Cancelled'): void {
    const entry = this.pendingWarning;
    if (!entry) return;

    clearTimeout(entry.timer);
    this.pendingWarning = null;

    this.cancelledGuard.recordCancellation(
      entry.domain,
      entry.actionKey,
      entry.warning.category
    );

    logger.info('RedWarning', `Auto-cancelled warning ${entry.warning.warningId}: ${reason}`);

    void sessionManager.patch({
      pendingRedWarning: null,
      status: sessionManager.getState().status === 'awaiting_red_warning'
        ? 'running'
        : sessionManager.getState().status,
    });

    entry.resolve(false);
  }

  /**
   * Requests explicit user confirmation in the Side Panel.
   * Defaults strictly to Cancel (false) on timeout, closed panel, or disconnect.
   */
  async requestRedWarningConfirmation(
    warning: RedWarningPayload,
    actionKey: string
  ): Promise<boolean> {
    // Fail closed if Side Panel is not open/connected
    if (!sessionManager.hasConnectedPorts()) {
      logger.warn('RedWarning', 'No Side Panel port connected; auto-cancelling Red Warning.');
      this.cancelledGuard.recordCancellation(warning.domain, actionKey, warning.category);
      return false;
    }

    // Cancel any stale prior warning before posting a new one
    if (this.pendingWarning) {
      this.cancelPendingRedWarning('Superseded by newer warning');
    }

    const timeoutMs = warning.timeoutMs || RED_WARNING_TIMEOUT_MS;

    await sessionManager.patch({
      pendingRedWarning: warning,
      status: 'awaiting_red_warning',
    });

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingWarning?.warning.warningId === warning.warningId) {
          this.cancelPendingRedWarning(`Timed out after ${Math.round(timeoutMs / 1000)}s`);
        }
      }, timeoutMs);

      this.pendingWarning = {
        warning,
        domain: warning.domain,
        actionKey,
        timer,
        resolve,
      };
    });
  }

  private getSignal(): AbortSignal {
    if (!this.activeAbortController || this.activeAbortController.signal.aborted) {
      this.activeAbortController = new AbortController();
    }
    return this.activeAbortController.signal;
  }

  private async resolveActiveTabId(): Promise<number> {
    const sessionTabId = sessionManager.getState().activeTabId;
    if (typeof sessionTabId === 'number') {
      const existing = await chrome.tabs.get(sessionTabId).catch(() => null);
      if (existing && typeof existing.id === 'number' && !isRestrictedUrl(existing.url)) {
        return existing.id;
      }
    }

    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab || typeof activeTab.id !== 'number') {
      throw new Error('No active browser tab found.');
    }
    return activeTab.id;
  }

  private async ensureAttachedTab(): Promise<number> {
    const tabId = await this.resolveActiveTabId();
    await debuggerManager.attach(tabId);
    await tabGroupManager.ensureTabInGroup(tabId);

    const tab = await chrome.tabs.get(tabId).catch(() => null);
    await sessionManager.patch({
      activeTabId: tabId,
      activeTabDomain: tab?.url ? extractHostname(tab.url) : sessionManager.getState().activeTabDomain,
      activeTabTitle: tab?.title ?? sessionManager.getState().activeTabTitle,
      debuggerAttached: true,
    });
    return tabId;
  }

  private async ensureSnapshot(tabId: number, forceFresh = false): Promise<SpatialSnapshot> {
    if (!forceFresh && this.lastSnapshot && this.lastSnapshot.tabId === tabId) {
      return this.lastSnapshot;
    }
    const snap = await captureSpatialSnapshot(tabId, this.lastSnapshot);
    this.lastSnapshot = snap;
    return snap;
  }

  private hasFormInSnapshot(snapshot: SpatialSnapshot | null): boolean {
    if (!snapshot) return false;
    return snapshot.elements.some((el) =>
      ['input', 'textarea', 'select', 'combobox', 'checkbox', 'radio', 'file'].includes(el.role)
    );
  }

  private hasCardOrIbanInSnapshot(snapshot: SpatialSnapshot | null): boolean {
    if (!snapshot) return false;
    return snapshot.elements.some((el) => {
      if (el.sensitiveKind === 'card_number' || el.sensitiveKind === 'cvv' || el.sensitiveKind === 'iban') {
        return true;
      }
      const cls = classifyPrivateField({ label: el.label });
      return cls.kind === 'card_number' || cls.kind === 'cvv' || cls.kind === 'iban';
    });
  }

  private findFormSubmitLabel(snapshot: SpatialSnapshot | null): string | undefined {
    if (!snapshot) return undefined;
    const submitBtn = snapshot.elements.find(
      (el) => el.role === 'btn' && (el.isIrreversibleHint || /submit|send|pay|buy|order|confirm|save|apply|login|sign\s*in/i.test(el.label))
    );
    return submitBtn?.label;
  }

  private async runRedWarningGate(
    ctx: RedWarningEvalContext,
    actionKey: string
  ): Promise<{ allowed: boolean; errorText?: string }> {
    const bridgeConfig = await loadBridgeConfig();
    const evalCtx: RedWarningEvalContext = {
      ...ctx,
      sessionPiiCategories: this.sessionPiiCategories,
      blockedDomains: bridgeConfig.blockedDomains ?? [],
    };

    const domain = extractHostname(evalCtx.url);
    const evaluation = evaluateRedWarning(evalCtx);

    if (evaluation.action === 'refuse_private') {
      return {
        allowed: false,
        errorText:
          evaluation.refusalReason ??
          'Refused: private field ([hidden]) must be filled manually or via Chrome autofill.',
      };
    }

    // Check CancelledActionGuard before allowing OR re-prompting
    const blocked = this.cancelledGuard.isBlocked(
      domain,
      actionKey,
      evaluation.warning?.category
    );
    if (blocked.blocked) {
      return {
        allowed: false,
        errorText:
          blocked.reason ??
          `Action blocked: user previously cancelled this action on ${domain}. Do not retry via another route.`,
      };
    }

    if (evaluation.action === 'warn' && evaluation.warning) {
      const approved = await this.requestRedWarningConfirmation(evaluation.warning, actionKey);
      if (!approved) {
        return {
          allowed: false,
          errorText: `Action cancelled by user (Red Warning Level ${evaluation.warning.level}: ${evaluation.warning.title}). Do NOT retry this action via Enter key or another button.`,
        };
      }
    }

    return { allowed: true };
  }

  /**
   * 2-strike numbered-box screenshot escalation:
   *  - Strike 1: return error + hint to call snapshot()
   *  - Strike 2: attach 1 DPR-corrected annotated screenshot (with private fields blurred)
   *  - Strike 3+: stop and ask the user for help
   */
  private async handleTargetFailure(
    tabId: number,
    targetKey: string,
    errorMessage: string
  ): Promise<McpToolResult> {
    const strikes = (this.failureCountsByRef.get(targetKey) ?? 0) + 1;
    this.failureCountsByRef.set(targetKey, strikes);

    if (strikes >= 3) {
      return textResult(
        `Target "${targetKey}" failed 3 consecutive times (${errorMessage}). Stop retrying and ask the user for help.`,
        true
      );
    }

    if (strikes === 2) {
      try {
        const snap = await this.ensureSnapshot(tabId, true);
        const shot = await captureProtectedScreenshot(tabId, snap, {
          annotateRefs: true,
          blurPrivateFields: true,
        });
        if (shot?.base64Data) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Target "${targetKey}" failed twice (${errorMessage}). Attached an annotated numbered-box screenshot (strike 2/3) to help locate the correct element ref.`,
              },
              {
                type: 'image',
                data: shot.base64Data,
                mimeType: shot.mimeType ?? 'image/png',
              },
            ],
          };
        }
      } catch (err) {
        logger.warn('McpDispatcher', 'Annotated fallback screenshot failed', err);
      }
    }

    return textResult(
      `Action failed on "${targetKey}" (strike ${strikes}/3): ${errorMessage}. Try calling snapshot() to refresh element refs.`,
      true
    );
  }

  private clearTargetFailure(targetKey: string): void {
    this.failureCountsByRef.delete(targetKey);
  }

  /**
   * Main entrypoint for all 11 `mybrowser` MCP tool calls.
   */
  async dispatch(tool: string, rawArgs: Record<string, unknown> = {}): Promise<McpToolResult> {
    try {
      switch (tool) {
        case 'snapshot':
          return await this.handleSnapshot(rawArgs);
        case 'click':
          return await this.handleClick(rawArgs);
        case 'type':
          return await this.handleType(rawArgs);
        case 'fill_form':
          return await this.handleFillForm(rawArgs);
        case 'select':
          return await this.handleSelect(rawArgs);
        case 'scroll':
          return await this.handleScroll(rawArgs);
        case 'navigate':
          return await this.handleNavigate(rawArgs);
        case 'back':
          return await this.handleBack();
        case 'tabs':
          return await this.handleTabs(rawArgs);
        case 'wait':
          return await this.handleWait(rawArgs);
        case 'screenshot':
          return await this.handleScreenshot(rawArgs);
        default:
          return textResult(`Unsupported tool: ${tool}`, true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn('McpDispatcher', `Tool "${tool}" threw error: ${msg}`);
      return textResult(`Tool "${tool}" failed: ${msg}`, true);
    }
  }

  private async handleSnapshot(args: Record<string, unknown>): Promise<McpToolResult> {
    const tabId = await this.ensureAttachedTab();
    const snapshot = await this.ensureSnapshot(tabId, true);
    const maxTokens =
      typeof args.max_tokens === 'number' && Number.isFinite(args.max_tokens)
        ? Math.min(MCP_SNAPSHOT_MAX_TOKENS, Math.max(400, Math.floor(args.max_tokens)))
        : MCP_SNAPSHOT_MAX_TOKENS;

    let formatted = formatMcpSnapshot(snapshot);
    const maxChars = maxTokens * 4;
    if (formatted.length > maxChars) {
      formatted = `${formatted.slice(0, maxChars)}\n... (truncated to ${maxTokens} tokens)`;
    }

    return textResult(formatted);
  }

  private async handleClick(args: Record<string, unknown>): Promise<McpToolResult> {
    const tabId = await this.ensureAttachedTab();
    const snapshot = await this.ensureSnapshot(tabId);
    const refId = parseRefId(args.ref);
    const textQuery = typeof args.text === 'string' ? args.text.trim() : undefined;

    if (!refId && !textQuery) {
      return textResult('click requires either "ref" (e.g. "e12") or "text".', true);
    }

    const targetEl: SpatialElement | undefined = refId
      ? snapshot.elements.find((e) => e.refId === refId)
      : snapshot.elements.find((e) =>
          textQuery ? e.label.toLowerCase().includes(textQuery.toLowerCase()) : false
        );

    const targetKey = refId ? `e${refId}` : `text:${textQuery}`;
    const gate = await this.runRedWarningGate(
      {
        tool: 'click',
        url: snapshot.url,
        pageTitle: snapshot.title,
        pageText: snapshot.viewportText,
        targetElement: targetEl ?? (textQuery ? { label: textQuery, role: 'btn' } : undefined),
        hasForm: this.hasFormInSnapshot(snapshot),
        hasCardOrIbanField: this.hasCardOrIbanInSnapshot(snapshot),
        formSubmitLabel: this.findFormSubmitLabel(snapshot),
        actionDescription: `Click ${targetEl?.label ? `"${targetEl.label}"` : targetKey}`,
      },
      `click:${targetEl?.label || targetKey}`
    );

    if (!gate.allowed) {
      return textResult(gate.errorText ?? 'Click blocked by safety gate.', true);
    }

    if (refId) {
      const refStr = `e${refId}`;
      const res = await clickElementByRef(tabId, refStr, snapshot, undefined, {
        signal: this.getSignal(),
      });
      if (!res.ok) {
        const errDetail = res.coveredBy
          ? `Element ${refStr} is covered by ${res.coveredBy}`
          : res.error ?? (res.stale ? `Element ${refStr} is stale/detached` : 'Element click failed');
        return this.handleTargetFailure(tabId, targetKey, errDetail);
      }
      this.clearTargetFailure(targetKey);
      return textResult(
        `Clicked ${targetKey}${targetEl?.label ? ` ("${targetEl.label}")` : ''}${res.effect ? ` -> ${res.effect}` : ''}${res.effectDetail ? ` (${res.effectDetail})` : ''}.`
      );
    }

    // Text-targeted fallback via executeMacroBatch
    const profile = await loadProfileVault();
    const batch = await executeMacroBatch({
      tabId,
      steps: [{ action: 'click', text: textQuery }],
      snapshot,
      mode: 'turbo', // Red Warning already enforced above
      profile,
      signal: this.getSignal(),
      approvedFirstStep: true,
    });
    const outcome = batch.outcomes[0];
    if (!batch.success || outcome?.status === 'failed') {
      return this.handleTargetFailure(
        tabId,
        targetKey,
        outcome?.error ?? batch.abortedReason ?? 'Click failed'
      );
    }
    this.clearTargetFailure(targetKey);
    return textResult(
      `Clicked "${outcome?.targetLabel ?? textQuery}"${outcome?.effect ? ` -> ${outcome.effect}` : ''}.`
    );
  }

  private async handleType(args: Record<string, unknown>): Promise<McpToolResult> {
    const tabId = await this.ensureAttachedTab();
    const snapshot = await this.ensureSnapshot(tabId);
    const refId = parseRefId(args.ref);
    const text = typeof args.text === 'string' ? args.text : '';
    const pressEnter = Boolean(args.submit ?? args.press_enter);

    if (!refId) {
      return textResult('type requires a valid "ref" (e.g. "e5").', true);
    }

    const targetEl = snapshot.elements.find((e) => e.refId === refId);
    const targetKey = `e${refId}`;

    const gate = await this.runRedWarningGate(
      {
        tool: 'type',
        url: snapshot.url,
        pageTitle: snapshot.title,
        pageText: snapshot.viewportText,
        targetElement: targetEl,
        value: text,
        pressEnter,
        hasForm: this.hasFormInSnapshot(snapshot),
        hasCardOrIbanField: this.hasCardOrIbanInSnapshot(snapshot),
        formSubmitLabel: this.findFormSubmitLabel(snapshot),
        actionDescription: `Type into ${targetEl?.label ? `"${targetEl.label}"` : targetKey}${pressEnter ? ' and press Enter' : ''}`,
      },
      `type:${targetKey}${pressEnter ? ':enter' : ''}`
    );

    if (!gate.allowed) {
      return textResult(gate.errorText ?? 'Type blocked by safety gate.', true);
    }

    if (targetEl) {
      const pii = classifyPiiCategory({ label: targetEl.label });
      if (pii) this.sessionPiiCategories.add(pii);
    }

    const steps: MacroAction[] = [{ action: 'fill', ref_id: refId, value: text }];
    if (pressEnter) {
      steps.push({ action: 'press_key', ref_id: refId, value: 'Enter' });
    }

    const profile = await loadProfileVault();
    const batch = await executeMacroBatch({
      tabId,
      steps,
      snapshot,
      mode: 'turbo',
      profile,
      signal: this.getSignal(),
      approvedFirstStep: true,
    });

    const failed = batch.outcomes.find((o) => o.status === 'failed');
    if (!batch.success && failed) {
      return this.handleTargetFailure(tabId, targetKey, failed.error ?? 'Typing failed');
    }

    this.clearTargetFailure(targetKey);
    return textResult(
      `Typed into ${targetKey}${targetEl?.label ? ` ("${targetEl.label}")` : ''}${pressEnter ? ' and pressed Enter' : ''}.`
    );
  }

  private async handleFillForm(args: Record<string, unknown>): Promise<McpToolResult> {
    const tabId = await this.ensureAttachedTab();
    const snapshot = await this.ensureSnapshot(tabId);
    const rawFields = Array.isArray(args.fields) ? args.fields : [];
    if (rawFields.length === 0) {
      return textResult('fill_form requires a non-empty "fields" array.', true);
    }

    const parsedFields: Array<{ refId: number; value: string; element?: SpatialElement }> = [];
    const formFieldsForEval: RedWarningFormField[] = [];

    for (const item of rawFields) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const refId = parseRefId(rec.ref);
      const value = typeof rec.value === 'string' ? rec.value : String(rec.value ?? '');
      if (!refId) {
        return textResult(`fill_form contains an invalid ref: ${String(rec.ref ?? '')}`, true);
      }
      const element = snapshot.elements.find((e) => e.refId === refId);
      parsedFields.push({ refId, value, element });
      formFieldsForEval.push({
        element,
        label: element?.label ?? `e${refId}`,
        value,
      });
    }

    const gate = await this.runRedWarningGate(
      {
        tool: 'fill_form',
        url: snapshot.url,
        pageTitle: snapshot.title,
        pageText: snapshot.viewportText,
        formFields: formFieldsForEval,
        hasForm: true,
        hasCardOrIbanField: this.hasCardOrIbanInSnapshot(snapshot),
        formSubmitLabel: this.findFormSubmitLabel(snapshot),
        actionDescription: `Fill ${parsedFields.length} form field(s)`,
      },
      `fill_form:${parsedFields.map((f) => `e${f.refId}`).join(',')}`
    );

    if (!gate.allowed) {
      return textResult(gate.errorText ?? 'fill_form blocked by safety gate.', true);
    }

    for (const f of parsedFields) {
      if (f.element) {
        const pii = classifyPiiCategory({ label: f.element.label });
        if (pii) this.sessionPiiCategories.add(pii);
      }
    }

    const steps: MacroAction[] = parsedFields.map((f) => ({
      action: 'fill',
      ref_id: f.refId,
      value: f.value,
    }));

    const profile = await loadProfileVault();
    const batch = await executeMacroBatch({
      tabId,
      steps,
      snapshot,
      mode: 'turbo',
      profile,
      signal: this.getSignal(),
      approvedFirstStep: true,
    });

    const failed = batch.outcomes.find((o) => o.status === 'failed');
    if (failed) {
      const targetKey = failed.action.ref_id ? `e${failed.action.ref_id}` : 'fill_form';
      return this.handleTargetFailure(
        tabId,
        targetKey,
        failed.error ?? `Filled ${batch.completedCount}/${batch.totalCount} fields before failure`
      );
    }

    return textResult(`Filled ${batch.completedCount}/${batch.totalCount} form field(s).`);
  }

  private async handleSelect(args: Record<string, unknown>): Promise<McpToolResult> {
    const tabId = await this.ensureAttachedTab();
    const snapshot = await this.ensureSnapshot(tabId);
    const refId = parseRefId(args.ref);
    const optionValue =
      typeof args.label === 'string' && args.label.trim()
        ? args.label.trim()
        : typeof args.value === 'string'
          ? args.value
          : '';

    if (!refId || !optionValue) {
      return textResult('select requires "ref" and either "value" or "label".', true);
    }

    const targetEl = snapshot.elements.find((e) => e.refId === refId);
    const targetKey = `e${refId}`;

    const gate = await this.runRedWarningGate(
      {
        tool: 'select',
        url: snapshot.url,
        pageTitle: snapshot.title,
        pageText: snapshot.viewportText,
        targetElement: targetEl,
        value: optionValue,
        hasForm: this.hasFormInSnapshot(snapshot),
        actionDescription: `Select "${optionValue}" in ${targetEl?.label ?? targetKey}`,
      },
      `select:${targetKey}`
    );

    if (!gate.allowed) {
      return textResult(gate.errorText ?? 'select blocked by safety gate.', true);
    }

    const profile = await loadProfileVault();
    const batch = await executeMacroBatch({
      tabId,
      steps: [{ action: 'select', ref_id: refId, value: optionValue }],
      snapshot,
      mode: 'turbo',
      profile,
      signal: this.getSignal(),
      approvedFirstStep: true,
    });

    const failed = batch.outcomes.find((o) => o.status === 'failed');
    if (failed) {
      return this.handleTargetFailure(tabId, targetKey, failed.error ?? 'Select failed');
    }

    this.clearTargetFailure(targetKey);
    return textResult(`Selected "${optionValue}" on ${targetKey}.`);
  }

  private async handleScroll(args: Record<string, unknown>): Promise<McpToolResult> {
    const tabId = await this.ensureAttachedTab();
    const snapshot = await this.ensureSnapshot(tabId);
    const refId = parseRefId(args.ref);
    const position =
      args.position === 'top' || args.position === 'middle' || args.position === 'bottom'
        ? args.position
        : undefined;

    if (position || refId) {
      const res = await scrollToTarget(
        tabId,
        {
          ref_id: refId,
          position,
        },
        snapshot
      );
      return textResult(res.message, !res.success);
    }

    const direction = typeof args.direction === 'string' ? args.direction.toLowerCase() : 'down';
    const rawAmount =
      typeof args.amount === 'number' && Number.isFinite(args.amount)
        ? Math.min(3000, Math.max(50, Math.abs(args.amount)))
        : 520;
    const deltaY = direction === 'up' ? -rawAmount : rawAmount;

    const profile = await loadProfileVault();
    const batch = await executeMacroBatch({
      tabId,
      steps: [{ action: 'scroll', delta_y: deltaY }],
      snapshot,
      mode: 'turbo',
      profile,
      signal: this.getSignal(),
      approvedFirstStep: true,
    });
    const out = batch.outcomes[0];
    return textResult(
      `Scrolled ${direction} (${out?.movedPx ?? rawAmount}px)${out?.boundaryReached ? ` [reached ${out.boundaryReached}]` : ''}.`
    );
  }

  private async handleNavigate(args: Record<string, unknown>): Promise<McpToolResult> {
    const url = typeof args.url === 'string' ? args.url.trim() : '';
    if (!url || !HTTP_URL_RE.test(url)) {
      return textResult(
        'Navigation refused: only http:// and https:// URLs are permitted.',
        true
      );
    }
    if (isRestrictedUrl(url)) {
      return textResult(`Navigation refused: restricted URL "${url}".`, true);
    }

    const gate = await this.runRedWarningGate(
      {
        tool: 'navigate',
        url,
        hasForm: false,
        actionDescription: `Navigate to ${url}`,
      },
      `navigate:${extractHostname(url)}`
    );

    if (!gate.allowed) {
      return textResult(gate.errorText ?? 'Navigation blocked by safety gate.', true);
    }

    const tabId = await this.resolveActiveTabId();
    const res = await tabGroupManager.executeTabOperation({ operation: 'navigate', url }, tabId);
    if (!res.success) {
      return textResult(res.error ?? 'Navigation failed.', true);
    }

    this.lastSnapshot = null;
    await this.ensureAttachedTab();
    return textResult(`Navigated to ${url}.`);
  }

  private async handleBack(): Promise<McpToolResult> {
    const tabId = await this.resolveActiveTabId();
    const res = await tabGroupManager.executeTabOperation({ operation: 'go_back' }, tabId);
    if (!res.success) {
      return textResult(res.error ?? 'Go back failed.', true);
    }
    this.lastSnapshot = null;
    return textResult('Navigated back in tab history.');
  }

  private async handleTabs(args: Record<string, unknown>): Promise<McpToolResult> {
    const action = typeof args.action === 'string' ? args.action : 'list';
    const currentTabId = await this.resolveActiveTabId();

    if (action === 'open') {
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      if (!url || !HTTP_URL_RE.test(url)) {
        return textResult('tabs(open) refused: only http:// and https:// URLs are permitted.', true);
      }
      if (isRestrictedUrl(url)) {
        return textResult(`tabs(open) refused: restricted URL "${url}".`, true);
      }
      const gate = await this.runRedWarningGate(
        {
          tool: 'navigate',
          url,
          hasForm: false,
          actionDescription: `Open new tab to ${url}`,
        },
        `navigate:${extractHostname(url)}`
      );
      if (!gate.allowed) {
        return textResult(gate.errorText ?? 'Open tab blocked by safety gate.', true);
      }
    }

    const operation =
      action === 'open' || action === 'switch' || action === 'close' || action === 'list'
        ? action
        : 'list';

    const res = await tabGroupManager.executeTabOperation(
      {
        operation,
        url: typeof args.url === 'string' ? args.url : undefined,
        tab_id: typeof args.tab_id === 'number' ? args.tab_id : undefined,
      },
      currentTabId
    );

    if (!res.success) {
      return textResult(res.error ?? `tabs(${operation}) failed.`, true);
    }

    if (res.activeTabId && res.activeTabId !== currentTabId) {
      this.lastSnapshot = null;
      await sessionManager.patch({ activeTabId: res.activeTabId });
    }

    if (operation === 'list' && res.tabs) {
      const summary = res.tabs
        .map((t) => `[${t.tabId}]${t.active ? ' *' : ''} ${t.title} (${t.url})`)
        .join('\n');
      return textResult(summary || 'No open tabs found.');
    }

    return textResult(`Tab action "${operation}" succeeded (activeTabId=${res.activeTabId ?? currentTabId}).`);
  }

  private async handleWait(args: Record<string, unknown>): Promise<McpToolResult> {
    const waitText = typeof args.text === 'string' ? args.text.trim() : '';
    if (waitText) {
      const timeoutMs =
        typeof args.timeout_ms === 'number' && Number.isFinite(args.timeout_ms)
          ? Math.min(30_000, Math.max(500, args.timeout_ms))
          : 10_000;
      const deadline = Date.now() + timeoutMs;
      const tabId = await this.ensureAttachedTab();
      const needle = waitText.toLowerCase();

      while (Date.now() < deadline) {
        const snap = await this.ensureSnapshot(tabId, true);
        const hay = `${snap.title} ${snap.viewportText ?? ''} ${snap.elements.map((e) => e.label).join(' ')}`.toLowerCase();
        if (hay.includes(needle)) {
          return textResult(`Found text "${waitText}" on page.`);
        }
        await sleep(600);
      }
      return textResult(`Timed out waiting for text "${waitText}" after ${timeoutMs}ms.`, true);
    }

    const ms =
      typeof args.ms === 'number' && Number.isFinite(args.ms)
        ? Math.min(15_000, Math.max(50, Math.floor(args.ms)))
        : 1000;
    await sleep(ms);
    return textResult(`Waited ${ms}ms.`);
  }

  private async handleScreenshot(args: Record<string, unknown>): Promise<McpToolResult> {
    const tabId = await this.ensureAttachedTab();
    const snapshot = await this.ensureSnapshot(tabId);
    const shot = await captureProtectedScreenshot(tabId, snapshot, {
      fullPage: Boolean(args.full_page),
      annotateRefs: false,
      blurPrivateFields: true,
    });
    return {
      content: [
        {
          type: 'image',
          data: shot.base64Data,
          mimeType: shot.mimeType ?? 'image/png',
        },
      ],
    };
  }
}

export const mcpToolDispatcher = new McpToolDispatcher();
