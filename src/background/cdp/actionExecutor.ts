import type {
  ActionEffectKind,
  ContentScriptMessage,
  ExecutionMode,
  FindOnPageArgs,
  FindOnPageMatch,
  FindOnPageResult,
  MacroAction,
  MacroResult,
  MacroStepOutcome,
  PageSignature,
  ProfileVault,
  ReadSectionArgs,
  ScrollToArgs,
  ScrollToResult,
  SpatialElement,
  SpatialSnapshot,
  ViewportMetrics,
} from '../../shared/types';
import { KEY_LOOKUP_TABLE, MAX_MACRO_STEPS } from '../../shared/constants';
import { logger } from '../../shared/logger';
import { debuggerManager } from './debuggerManager';
import {
  collectAllFramesData,
  fallbackDomClickInFrame,
  findOnPageAcrossFrames,
  locateLiveRefInFrames,
  rankAndFilterFindMatches,
  scrollContainerByDelta,
  scrollElementInFrameAndGetTopRect,
  scrollToAcrossFrames,
} from './frameBridge';
import { ElementRegistry, normalizeMatchText } from './elementRegistry';
import { capturePageSignature, comparePageSignatures } from './effectVerifier';
import { evaluateStepSafety } from '../agent/safetyGate';

export interface ExecuteMacroOptions {
  tabId: number;
  steps: MacroAction[];
  snapshot: SpatialSnapshot;
  mode: ExecutionMode;
  profile: ProfileVault;
  signal: AbortSignal;
  /** Optional persistent element registry for cross-turn ref durability & text targeting */
  registry?: ElementRegistry;
  /** Skip safety gate on the very first step when resuming from user approval */
  approvedFirstStep?: boolean;
  onStepUpdate?: (outcome: MacroStepOutcome) => void;
}

const injectedOverlayTabs = new Set<number>();

async function ensureOverlayInjected(tabId: number): Promise<void> {
  if (injectedOverlayTabs.has(tabId)) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/overlay.js'],
    });
    injectedOverlayTabs.add(tabId);
  } catch {
    // Non-fatal if page blocks script injection
  }
}

export async function sendOverlayHighlight(
  tabId: number,
  el: SpatialElement,
  actionLabel: string
): Promise<void> {
  await ensureOverlayInjected(tabId);
  const msg: ContentScriptMessage = {
    type: 'OVERLAY_HIGHLIGHT',
    payload: {
      rect: { x: el.rect.x, y: el.rect.y, w: el.rect.w, h: el.rect.h },
      label: `Jumavoy · ${actionLabel} [${el.refId}]`,
      durationMs: 850,
    },
  };
  try {
    await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    injectedOverlayTabs.delete(tabId);
  }
}

export async function clearOverlay(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'OVERLAY_CLEAR' } satisfies ContentScriptMessage);
  } catch {
    // Ignore
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function resolveRemoteObjectId(tabId: number, backendNodeId: number): Promise<string | null> {
  try {
    const res = await debuggerManager.sendCommand<{ object?: { objectId?: string } }>(
      tabId,
      'DOM.resolveNode',
      { backendNodeId }
    );
    return res.object?.objectId ?? null;
  } catch {
    return null;
  }
}

/**
 * Pure helper: converts CSS pixels (e.g. getBoundingClientRect / DOM.getContentQuads)
 * into CDP Viewport DIPs for `Input.dispatchMouseEvent`.
 */
export function cssToViewportDip(
  x: number,
  y: number,
  zoom: number
): { x: number; y: number } {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return {
    x: Math.round(x * safeZoom * 100) / 100,
    y: Math.round(y * safeZoom * 100) / 100,
  };
}

/**
 * Pure helper: converts CDP Viewport DIPs back into CSS pixels for `document.elementFromPoint`.
 */
export function dipToCss(
  x: number,
  y: number,
  zoom: number
): { x: number; y: number } {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return {
    x: Math.round((x / safeZoom) * 100) / 100,
    y: Math.round((y / safeZoom) * 100) / 100,
  };
}

/**
 * Resolves the active browser zoom factor for `tabId` using `chrome.tabs.getZoom`,
 * falling back to CDP `Page.getLayoutMetrics` (`layoutViewport / cssVisualViewport`),
 * and finally `1`.
 */
export async function getTabZoomFactor(tabId: number): Promise<number> {
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.tabs?.getZoom === 'function') {
      const z = await chrome.tabs.getZoom(tabId);
      if (typeof z === 'number' && Number.isFinite(z) && z > 0) {
        return z;
      }
    }
  } catch {
    // Fall through to CDP layout metrics fallback
  }

  try {
    const metrics = await debuggerManager.sendCommand<{
      layoutViewport?: { clientWidth?: number };
      cssVisualViewport?: { clientWidth?: number };
      cssLayoutViewport?: { clientWidth?: number };
    }>(tabId, 'Page.getLayoutMetrics');
    const layoutW = metrics?.layoutViewport?.clientWidth;
    const cssW = metrics?.cssLayoutViewport?.clientWidth ?? metrics?.cssVisualViewport?.clientWidth;
    if (
      typeof layoutW === 'number' &&
      typeof cssW === 'number' &&
      layoutW > 0 &&
      cssW > 0
    ) {
      const ratio = layoutW / cssW;
      if (Number.isFinite(ratio) && ratio > 0.2 && ratio < 10) {
        return Math.round(ratio * 1000) / 1000;
      }
    }
  } catch {
    // Default to 1
  }

  return 1;
}

/**
 * Pure helper: formats a human-readable blocker description for an occluding element,
 * e.g. `div#cookie-banner ("Accept cookies")`.
 */
export function formatCovererDescription(el: {
  tagName?: string;
  id?: string;
  textContent?: string | null;
  ariaLabel?: string | null;
}): string {
  const tag = (el.tagName || 'element').toLowerCase();
  const idPart = el.id ? `#${el.id}` : '';
  const raw = (el.ariaLabel || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return raw ? `${tag}${idPart} ("${raw}")` : `${tag}${idPart}`;
}

/**
 * Pure viewport bounds check to prevent dispatching hardware clicks to negative or offscreen coords.
 */
export function isPointInViewport(
  cx: number,
  cy: number,
  viewport: Pick<ViewportMetrics, 'clientWidth' | 'clientHeight'>
): boolean {
  return (
    Number.isFinite(cx) &&
    Number.isFinite(cy) &&
    cx >= 0 &&
    cx <= viewport.clientWidth &&
    cy >= 0 &&
    cy <= viewport.clientHeight
  );
}

/**
 * Pure pagination helper for read_section chunk_index slicing.
 */
export function paginateSectionText(
  fullText: string,
  maxChars: number,
  chunkIndex = 0
): { chunk: string; chunkIndex: number; totalChunks: number; hasMore: boolean } {
  const safeMax = Math.max(200, Math.min(2400, maxChars));
  const normalized = fullText.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return { chunk: '', chunkIndex: 0, totalChunks: 1, hasMore: false };
  }
  const totalChunks = Math.max(1, Math.ceil(normalized.length / safeMax));
  const safeIdx = Math.max(0, Math.min(totalChunks - 1, Math.floor(chunkIndex)));
  const start = safeIdx * safeMax;
  const chunk = normalized.slice(start, start + safeMax);
  return {
    chunk,
    chunkIndex: safeIdx,
    totalChunks,
    hasMore: safeIdx + 1 < totalChunks,
  };
}

/**
 * Pure snapshot-level search fallback/enrichment for find_on_page (Unicode-normalized).
 */
export function searchSnapshotMatches(
  snapshot: SpatialSnapshot,
  query: string,
  maxResults = 8
): FindOnPageMatch[] {
  const cleanQ = normalizeMatchText(query);
  if (!cleanQ) return [];

  const ranked: Array<{ match: FindOnPageMatch; score: number }> = [];
  const seen = new Set<string>();

  for (const el of snapshot.elements) {
    const labelNorm = normalizeMatchText(el.label);
    const ctxNorm = normalizeMatchText(el.parentContext ?? '');
    if (!labelNorm.includes(cleanQ) && !ctxNorm.includes(cleanQ)) continue;

    const key = `el:${el.refId}:${labelNorm}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const isDisabled = el.flags.includes('dis');
    const inViewport = isPointInViewport(el.rect.cx, el.rect.cy, snapshot.viewport);
    const score =
      (labelNorm === cleanQ ? 100 : labelNorm.includes(cleanQ) ? 75 : 55) +
      (el.flags.includes('pri') ? 10 : 0) -
      (isDisabled ? 50 : 0);
    ranked.push({
      score,
      match: {
        refId: el.refId,
        text: el.label,
        snippet: el.parentContext ? `${el.label} (${el.parentContext})` : el.label,
        y: Math.round(el.rect.y + snapshot.viewport.scrollY),
        frameId: el.frameId,
        frameIndex: el.frameIndex,
        paneId: el.scrollContainerId,
        visibility: isDisabled ? 'disabled' : inViewport ? 'visible' : 'offscreen',
        inViewport,
        isDisabled,
        isCompleted: false,
      },
    });
  }

  for (const h of snapshot.outline ?? []) {
    const hNorm = normalizeMatchText(h.text);
    if (!hNorm.includes(cleanQ)) continue;
    const key = `h:${hNorm}`;
    if (seen.has(key)) continue;
    seen.add(key);

    ranked.push({
      score: hNorm === cleanQ ? 95 : 65,
      match: {
        text: h.text,
        snippet: h.statusHint ? `${h.text} (${h.statusHint})` : h.text,
        y: h.y,
        visibility: 'visible',
        inViewport: true,
        isDisabled: false,
        isCompleted: false,
      },
    });
  }

  ranked.sort((a, b) => b.score - a.score || a.match.y - b.match.y);
  return ranked.slice(0, maxResults).map((r) => r.match);
}

async function scrollElementAncestorsIntoView(
  tabId: number,
  backendNodeId: number
): Promise<string | null> {
  try {
    await debuggerManager.sendCommand(tabId, 'DOM.scrollIntoViewIfNeeded', {
      backendNodeId,
    });
  } catch {
    // Continue to JS ancestor scroll fallback
  }

  const objId = await resolveRemoteObjectId(tabId, backendNodeId);
  if (objId) {
    await debuggerManager
      .sendCommand(tabId, 'Runtime.callFunctionOn', {
        objectId: objId,
        functionDeclaration: `function() {
          let anc = this.parentElement;
          while (anc && anc !== document.documentElement) {
            const st = window.getComputedStyle(anc);
            if ((st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') &&
                anc.scrollHeight > anc.clientHeight + 4) {
              const r = this.getBoundingClientRect();
              const ar = anc.getBoundingClientRect();
              if (r.top < ar.top + 8 || r.bottom > ar.bottom - 8) {
                anc.scrollTop += r.top - ar.top - ar.height / 2 + r.height / 2;
              }
            }
            anc = anc.parentElement;
          }
          if (typeof this.scrollIntoView === 'function') {
            this.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
          }
        }`,
      })
      .catch(() => {});
  }
  return objId;
}

export interface OcclusionCheckResult {
  occluded: boolean;
  coveredBy?: string;
}

/**
 * Shadow-piercing occlusion check at CDP Viewport DIP coordinates `(cx, cy)`.
 * Converts DIPs back to CSS px (`/ zoom`) before calling `document.elementFromPoint`,
 * recursively pierces open `shadowRoot.elementFromPoint`, checks composed `parentNode`/`host`
 * ancestry so Shadow DOM controls are never falsely flagged as occluded, and reports
 * `coveredBy` (e.g. `div#cookie-banner ("Accept cookies")`) when genuinely covered.
 */
export async function checkElementOccludedAtPoint(
  tabId: number,
  objId: string | null,
  cx: number,
  cy: number,
  zoom = 1
): Promise<OcclusionCheckResult> {
  if (!objId) return { occluded: false };
  const cssPt = dipToCss(cx, cy, zoom);
  try {
    const res = await debuggerManager.sendCommand<{
      result?: { value?: { occluded?: boolean; coveredBy?: string } | unknown };
    }>(tabId, 'Runtime.callFunctionOn', {
      objectId: objId,
      returnByValue: true,
      arguments: [{ value: cssPt.x }, { value: cssPt.y }],
      functionDeclaration: `function(x, y) {
        let hit = document.elementFromPoint(x, y);
        let depth = 0;
        while (hit && hit.shadowRoot && depth < 12) {
          const inner = hit.shadowRoot.elementFromPoint(x, y);
          if (!inner || inner === hit) break;
          hit = inner;
          depth++;
        }
        if (!hit) return { occluded: true, coveredBy: 'offscreen' };

        const isComposedAncestor = (anc, node) => {
          let cur = node;
          let guard = 0;
          while (cur && guard < 60) {
            if (cur === anc) return true;
            if (cur.parentNode) {
              cur = cur.parentNode;
            } else if (cur.host) {
              cur = cur.host;
            } else {
              break;
            }
            guard++;
          }
          return false;
        };

        const unoccluded =
          hit === this ||
          (typeof this.contains === 'function' && this.contains(hit)) ||
          (typeof hit.contains === 'function' && hit.contains(this)) ||
          isComposedAncestor(this, hit) ||
          isComposedAncestor(hit, this);

        if (unoccluded) return { occluded: false };

        const tag = (hit.tagName || 'element').toLowerCase();
        const idPart = hit.id ? '#' + hit.id : '';
        const rawTxt =
          (typeof hit.getAttribute === 'function' && hit.getAttribute('aria-label')) ||
          hit.innerText ||
          hit.textContent ||
          '';
        const txt = String(rawTxt).replace(/\\s+/g, ' ').trim().slice(0, 40);
        const coveredBy = txt ? tag + idPart + ' ("' + txt + '")' : tag + idPart;
        return { occluded: true, coveredBy };
      }`,
    });
    const val = res.result?.value;
    if (val && typeof val === 'object' && 'occluded' in val) {
      const parsed = val as { occluded?: boolean; coveredBy?: string };
      return {
        occluded: Boolean(parsed.occluded),
        ...(typeof parsed.coveredBy === 'string' && parsed.coveredBy
          ? { coveredBy: parsed.coveredBy }
          : {}),
      };
    }
    return { occluded: false };
  } catch {
    return { occluded: false };
  }
}

async function dispatchDomClickFallback(
  tabId: number,
  el: SpatialElement,
  objId: string | null,
  coords: { cx: number; cy: number }
): Promise<boolean> {
  // 1. If we have a valid CDP objectId (same-origin / main frame), dispatch pointer/mouse + .click()
  if (objId && !(typeof el.frameIndex === 'number' && el.frameIndex > 0)) {
    try {
      const res = await debuggerManager.sendCommand<{ result?: { value?: boolean } }>(
        tabId,
        'Runtime.callFunctionOn',
        {
          objectId: objId,
          returnByValue: true,
          functionDeclaration: `function() {
            if (typeof this.scrollIntoView === 'function') {
              this.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
            }
            const r = this.getBoundingClientRect();
            const opts = {
              bubbles: true,
              cancelable: true,
              composed: true,
              clientX: Math.round(r.left + r.width / 2),
              clientY: Math.round(r.top + r.height / 2),
              button: 0,
            };
            try { this.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch {}
            this.dispatchEvent(new MouseEvent('mousedown', opts));
            try { this.dispatchEvent(new PointerEvent('pointerup', opts)); } catch {}
            this.dispatchEvent(new MouseEvent('mouseup', opts));
            if (typeof this.click === 'function') this.click();
            return true;
          }`,
        }
      );
      if (res.result?.value === true) return true;
    } catch {
      // Fall through to frameBridge click
    }
  }

  // 2. All-frames / OOPIF fallback via frameBridge
  return fallbackDomClickInFrame(tabId, {
    label: el.label,
    role: el.role,
    cx: coords.cx,
    cy: coords.cy,
    frameIndex: el.frameIndex,
    parentContext: el.parentContext,
  });
}

/**
 * Computes the center of the largest valid quad from CDP `DOM.getContentQuads`
 * (handles wrapped inline links and CSS-transformed elements accurately).
 */
function pickBestQuadCenter(quads: number[][] | undefined): { cx: number; cy: number } | null {
  if (!Array.isArray(quads) || quads.length === 0) return null;
  let bestCenter: { cx: number; cy: number } | null = null;
  let bestArea = -1;

  for (const q of quads) {
    if (!Array.isArray(q) || q.length < 8) continue;
    const xs = [q[0], q[2], q[4], q[6]];
    const ys = [q[1], q[3], q[5], q[7]];
    if (xs.some((v) => !Number.isFinite(v)) || ys.some((v) => !Number.isFinite(v))) continue;
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    const area = w * h;
    if (area > bestArea) {
      bestArea = area;
      bestCenter = {
        cx: Math.round((q[0] + q[2] + q[4] + q[6]) / 4),
        cy: Math.round((q[1] + q[3] + q[5] + q[7]) / 4),
      };
    }
  }
  return bestCenter;
}

async function getLiveElementCssCenter(
  tabId: number,
  backendNodeId: number
): Promise<{ cx: number; cy: number } | null> {
  // Primary: DOM.getContentQuads (exact clickable quad even for wrapped inline links & CSS transforms)
  try {
    const res = await debuggerManager.sendCommand<{ quads?: number[][] }>(
      tabId,
      'DOM.getContentQuads',
      { backendNodeId }
    );
    const quadCenter = pickBestQuadCenter(res?.quads);
    if (quadCenter) return quadCenter;
  } catch {
    // Fall through to DOM.getBoxModel
  }

  // Fallback: DOM.getBoxModel
  try {
    const box = await debuggerManager.sendCommand<{
      model?: { border?: number[] };
    }>(tabId, 'DOM.getBoxModel', {
      backendNodeId,
    });
    const border = box?.model?.border;
    if (border && border.length >= 8) {
      const cx = Math.round((border[0] + border[2] + border[4] + border[6]) / 4);
      const cy = Math.round((border[1] + border[3] + border[5] + border[7]) / 4);
      if (Number.isFinite(cx) && Number.isFinite(cy)) {
        return { cx, cy };
      }
    }
  } catch {
    // Caller falls back to snapshot coordinates
  }

  return null;
}

async function refreshElementCenter(
  tabId: number,
  el: SpatialElement,
  viewport: SpatialSnapshot['viewport']
): Promise<{ cx: number; cy: number; objId: string | null }> {
  const outOfView = !isPointInViewport(el.rect.cx, el.rect.cy, viewport);
  let objId: string | null = null;

  if (outOfView && !(typeof el.frameIndex === 'number' && el.frameIndex > 0)) {
    objId = await scrollElementAncestorsIntoView(tabId, el.backendNodeId);
    await sleep(90);
  }

  if (!(typeof el.frameIndex === 'number' && el.frameIndex > 0)) {
    const liveCenter = await getLiveElementCssCenter(tabId, el.backendNodeId);
    if (liveCenter) {
      return { cx: liveCenter.cx, cy: liveCenter.cy, objId };
    }
  }

  return { cx: el.rect.cx, cy: el.rect.cy, objId };
}

async function dispatchTrustedClick(
  tabId: number,
  cx: number,
  cy: number,
  opts?: { doubleClick?: boolean; button?: 'left' | 'right' | 'middle' }
): Promise<void> {
  const btn = opts?.button ?? 'left';
  const buttonsMask = btn === 'right' ? 2 : btn === 'middle' ? 4 : 1;
  await debuggerManager.sendCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: cx,
    y: cy,
    button: 'none',
    buttons: 0,
    modifiers: 0,
    pointerType: 'mouse',
  });
  await debuggerManager.sendCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: cx,
    y: cy,
    button: btn,
    buttons: buttonsMask,
    clickCount: 1,
    modifiers: 0,
    pointerType: 'mouse',
  });
  await debuggerManager.sendCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: cx,
    y: cy,
    button: btn,
    buttons: 0,
    clickCount: 1,
    modifiers: 0,
    pointerType: 'mouse',
  });
  if (opts?.doubleClick) {
    await debuggerManager.sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: cx,
      y: cy,
      button: btn,
      buttons: buttonsMask,
      clickCount: 2,
      modifiers: 0,
      pointerType: 'mouse',
    });
    await debuggerManager.sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: cx,
      y: cy,
      button: btn,
      buttons: 0,
      clickCount: 2,
      modifiers: 0,
      pointerType: 'mouse',
    });
  }
}

async function dispatchKeyPress(tabId: number, keyName: string): Promise<void> {
  const def = KEY_LOOKUP_TABLE[keyName] ?? {
    key: keyName,
    code: keyName.length === 1 ? `Key${keyName.toUpperCase()}` : keyName,
    windowsVirtualKeyCode: keyName.length === 1 ? keyName.toUpperCase().charCodeAt(0) : 0,
    text: keyName.length === 1 ? keyName : undefined,
  };

  await debuggerManager.sendCommand(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.windowsVirtualKeyCode,
    nativeVirtualKeyCode: def.windowsVirtualKeyCode,
  });

  if (def.text) {
    await debuggerManager.sendCommand(tabId, 'Input.dispatchKeyEvent', {
      type: 'char',
      text: def.text,
      unmodifiedText: def.text,
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.windowsVirtualKeyCode,
    });
  }

  await debuggerManager.sendCommand(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.windowsVirtualKeyCode,
  });
}

async function fillElement(
  tabId: number,
  el: SpatialElement,
  text: string,
  viewport: SpatialSnapshot['viewport']
): Promise<{ cx: number; cy: number }> {
  const coords = await refreshElementCenter(tabId, el, viewport);
  await dispatchTrustedClick(tabId, coords.cx, coords.cy);
  try {
    await debuggerManager.sendCommand(tabId, 'DOM.focus', { backendNodeId: el.backendNodeId });
  } catch {
    // Already focused via click
  }

  // Clear existing input text cleanly via CDP editing command
  await debuggerManager.sendCommand(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    modifiers: 2,
    commands: ['selectAll'],
  });
  await debuggerManager.sendCommand(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    modifiers: 2,
  });
  await dispatchKeyPress(tabId, 'Backspace');

  // Primary trusted text insertion
  if (text.length > 0) {
    await debuggerManager.sendCommand(tabId, 'Input.insertText', { text });
  }

  // Verify value stuck; if React/Vue controlled input ignored it, apply prototype-safe fallback
  const objId = await resolveRemoteObjectId(tabId, el.backendNodeId);
  if (objId) {
    const check = await debuggerManager
      .sendCommand<{ result?: { value?: string } }>(tabId, 'Runtime.callFunctionOn', {
        objectId: objId,
        functionDeclaration: `function() { return typeof this.value === 'string' ? this.value : (this.textContent || ''); }`,
        returnByValue: true,
      })
      .catch(() => ({ result: { value: text } }));

    if (check.result?.value !== text) {
      await debuggerManager.sendCommand(tabId, 'Runtime.callFunctionOn', {
        objectId: objId,
        arguments: [{ value: text }],
        functionDeclaration: `function(val) {
          const el = this;
          el.focus();
          const proto =
            el instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : el instanceof HTMLSelectElement
                ? HTMLSelectElement.prototype
                : HTMLInputElement.prototype;
          const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (nativeSetter) {
            nativeSetter.call(el, val);
          } else if ('value' in el) {
            el.value = val;
          } else {
            el.textContent = val;
          }
          if (el._valueTracker) {
            el._valueTracker.setValue('');
          }
          el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: val }));
          el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        }`,
      });
    }
  }

  return coords;
}

async function selectOption(
  tabId: number,
  el: SpatialElement,
  optionLabel: string,
  viewport: SpatialSnapshot['viewport']
): Promise<{ cx: number; cy: number }> {
  const coords = await refreshElementCenter(tabId, el, viewport);
  const objId = await resolveRemoteObjectId(tabId, el.backendNodeId);

  // Native <select> fast path
  if (el.role === 'select' && objId) {
    const matched = await debuggerManager
      .sendCommand<{ result?: { value?: boolean } }>(tabId, 'Runtime.callFunctionOn', {
        objectId: objId,
        arguments: [{ value: optionLabel }],
        returnByValue: true,
        functionDeclaration: `function(target) {
          if (!(this instanceof HTMLSelectElement)) return false;
          const lower = String(target).trim().toLowerCase();
          const opts = Array.from(this.options);
          const match =
            opts.find(o => o.text.trim().toLowerCase() === lower || o.value.trim().toLowerCase() === lower) ||
            opts.find(o => o.text.trim().toLowerCase().includes(lower));
          if (!match) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
          if (setter) setter.call(this, match.value);
          else this.value = match.value;
          if (this._valueTracker) this._valueTracker.setValue('');
          this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
          return true;
        }`,
      })
      .catch(() => ({ result: { value: false } }));

    if (matched.result?.value) {
      return coords;
    }
  }

  // Custom React-Select / Radix / Workday combobox path
  await dispatchTrustedClick(tabId, coords.cx, coords.cy);
  await sleep(220);

  // Try typing filter text if combobox accepts text input
  if (el.role === 'combobox' || el.role === 'input') {
    await debuggerManager.sendCommand(tabId, 'Input.insertText', { text: optionLabel }).catch(() => {});
    await sleep(260);
  }

  // Click matching [role="option"] if visible in portal, else press Enter
  const clickedPortal = await debuggerManager
    .sendCommand<{ result?: { value?: boolean } }>(tabId, 'Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const target = ${JSON.stringify(optionLabel.trim().toLowerCase())};
        const options = Array.from(document.querySelectorAll('[role="option"], li[data-value], .select__option'));
        const match =
          options.find(o => (o.textContent || '').trim().toLowerCase() === target) ||
          options.find(o => (o.textContent || '').trim().toLowerCase().includes(target));
        if (match && match instanceof HTMLElement) {
          match.click();
          return true;
        }
        return false;
      })()`,
    })
    .catch(() => ({ result: { value: false } }));

  if (!clickedPortal.result?.value) {
    await dispatchKeyPress(tabId, 'Enter');
  }

  return coords;
}

async function uploadFile(
  tabId: number,
  el: SpatialElement,
  profile: ProfileVault
): Promise<void> {
  const staged = profile.resumeFile;
  if (!staged) {
    throw new Error(
      'No resume file staged in Profile Vault. Open Profile Vault in the Side Panel to attach a PDF/DOCX file.'
    );
  }

  // Pattern B: If an absolute OS file path is provided, use native CDP DOM.setFileInputFiles
  if (staged.localPath && staged.localPath.trim().length > 0) {
    await debuggerManager.sendCommand(tabId, 'DOM.setFileInputFiles', {
      backendNodeId: el.backendNodeId,
      files: [staged.localPath.trim()],
    });
    return;
  }

  // Pattern A (100% public CWS compatible): DataTransfer injection via Runtime.callFunctionOn
  const objId = await resolveRemoteObjectId(tabId, el.backendNodeId);
  if (!objId) {
    throw new Error('Could not resolve file input node for upload.');
  }

  const res = await debuggerManager.sendCommand<{ result?: { value?: boolean } }>(
    tabId,
    'Runtime.callFunctionOn',
    {
      objectId: objId,
      returnByValue: true,
      arguments: [
        { value: staged.base64Data },
        { value: staged.name },
        { value: staged.mimeType || 'application/pdf' },
      ],
      functionDeclaration: `function(b64, fileName, mimeType) {
        const el = this;
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const file = new File([bytes], fileName, { type: mimeType });
        const dt = new DataTransfer();
        dt.items.add(file);
        el.files = dt.files;
        el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        return el.files && el.files.length > 0;
      }`,
    }
  );

  if (!res.result?.value) {
    throw new Error('File input rejected DataTransfer assignment.');
  }
}

async function checkValidationAlert(tabId: number): Promise<string | null> {
  try {
    const res = await debuggerManager.sendCommand<{ result?: { value?: string | null } }>(
      tabId,
      'Runtime.evaluate',
      {
        returnByValue: true,
        expression: `(() => {
          const invalid = document.querySelector('[aria-invalid="true"], .artdeco-inline-feedback--error');
          const alert = document.querySelector('[role="alert"]');
          const candidate = alert || invalid;
          if (!candidate) return null;
          const style = window.getComputedStyle(candidate);
          if (style.display === 'none' || style.visibility === 'hidden') return null;
          const text = (candidate.textContent || '').replace(/\\s+/g, ' ').trim();
          return text ? text.slice(0, 140) : null;
        })()`,
      }
    );
    return res.result?.value ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolves a macro step's target element from:
 *  1. Current SpatialSnapshot by ref_id
 *  2. Persistent ElementRegistry by ref_id (survives snapshot culling)
 *  3. Text-targeted { text, nth, near_ref } via current snapshot -> ElementRegistry -> live findOnPage
 */
async function resolveStepTarget(
  tabId: number,
  step: MacroAction,
  snapshot: SpatialSnapshot,
  registry?: ElementRegistry
): Promise<SpatialElement | undefined> {
  if (typeof step.ref_id === 'number') {
    const inSnap = snapshot.elements.find((e) => e.refId === step.ref_id);
    if (inSnap) return inSnap;
    const inReg = registry?.getByRef(step.ref_id);
    if (inReg && registry) {
      return registry.toSpatialElement(inReg);
    }
  }

  const textQuery = step.text?.trim();
  if (textQuery) {
    const normQuery = normalizeMatchText(textQuery);
    const nth = Math.max(1, Math.floor(step.nth ?? 1));
    const anchorEl =
      typeof step.near_ref === 'number'
        ? snapshot.elements.find((e) => e.refId === step.near_ref) ??
          (registry?.getByRef(step.near_ref)
            ? registry.toSpatialElement(registry.getByRef(step.near_ref)!)
            : undefined)
        : undefined;

    // Try current snapshot elements first (exact + substring, excluding disabled)
    const snapCandidates = snapshot.elements
      .filter((el) => !el.flags.includes('dis'))
      .map((el) => {
        const normLabel = normalizeMatchText(el.label);
        const normCtx = normalizeMatchText(el.parentContext ?? '');
        const matchRank =
          normLabel === normQuery
            ? 0
            : normLabel.includes(normQuery)
              ? 1
              : normCtx.includes(normQuery)
                ? 2
                : -1;
        if (matchRank === -1) return null;
        const dist = anchorEl
          ? Math.hypot(el.rect.cx - anchorEl.rect.cx, el.rect.cy - anchorEl.rect.cy)
          : 0;
        return { el, matchRank, dist };
      })
      .filter((x): x is { el: SpatialElement; matchRank: number; dist: number } => Boolean(x));

    if (snapCandidates.length > 0) {
      snapCandidates.sort((a, b) => a.matchRank - b.matchRank || a.dist - b.dist);
      const chosen = snapCandidates[nth - 1]?.el;
      if (chosen) return chosen;
    }

    // Try persistent ElementRegistry next
    const regEntry = registry?.resolveByText(textQuery, {
      nth,
      nearRefId: step.near_ref,
    });
    if (regEntry && registry) {
      return registry.toSpatialElement(regEntry);
    }

    // Live all-frames findOnPage fallback
    const live = await findOnPage(
      tabId,
      { query: textQuery, max_results: Math.max(5, nth), auto_scroll: false },
      snapshot,
      registry
    );
    const matched = live.matches[nth - 1];
    if (matched) {
      if (typeof matched.refId === 'number' && registry) {
        const reg = registry.getByRef(matched.refId);
        if (reg) return registry.toSpatialElement(reg);
      }
      return {
        refId: matched.refId ?? 0,
        backendNodeId: 0,
        frameId: matched.frameId,
        frameIndex: matched.frameIndex,
        scrollContainerId: matched.paneId,
        role: 'btn',
        label: matched.text,
        flags: matched.isDisabled ? ['dis'] : [],
        zone: 'MAIN',
        rect: { x: 0, y: matched.y, w: 120, h: 32, cx: 60, cy: matched.y },
        paintOrder: 0,
      };
    }
  }

  return undefined;
}

/**
 * Executes a deterministic macro batch (1-12 steps) with safety gating, highlight rings,
 * trusted iframe clicks, effect verification, and automatic batch-abort on navigation,
 * validation errors, or user stop.
 */
export async function executeMacroBatch(options: ExecuteMacroOptions): Promise<MacroResult> {
  const { tabId, snapshot, mode, profile, signal, registry, approvedFirstStep, onStepUpdate } = options;
  const steps = options.steps.slice(0, MAX_MACRO_STEPS);
  const outcomes: MacroStepOutcome[] = [];
  const startUrl = snapshot.url;
  const filledPreview: Array<{ label: string; value: string; ref_id?: number }> = [];

  for (let i = 0; i < steps.length; i++) {
    if (signal.aborted) {
      await clearOverlay(tabId);
      return {
        success: false,
        completedCount: outcomes.filter((o) => o.status === 'done').length,
        totalCount: steps.length,
        abortedReason: 'user_stopped',
        outcomes,
      };
    }

    const step = steps[i];
    const targetEl = await resolveStepTarget(tabId, step, snapshot, registry);

    // Review Requests Mode Gate (skips only on step 0 if explicitly approved by user)
    if (!(i === 0 && approvedFirstStep)) {
      const gate = evaluateStepSafety(step, targetEl, mode, filledPreview, steps.slice(i + 1));
      if (gate.intercept && gate.reviewRequest) {
        const pausedOutcome: MacroStepOutcome = {
          index: i,
          action: step,
          status: 'paused_review',
          targetLabel: targetEl?.label,
          targetCoords: targetEl ? { cx: targetEl.rect.cx, cy: targetEl.rect.cy } : undefined,
          durationMs: 0,
        };
        outcomes.push(pausedOutcome);
        onStepUpdate?.(pausedOutcome);
        return {
          success: false,
          completedCount: outcomes.filter((o) => o.status === 'done').length,
          totalCount: steps.length,
          abortedReason: 'review_gate',
          outcomes,
          interceptedReview: gate.reviewRequest,
        };
      }
    }

    const stepStart = Date.now();
    const needsRef =
      step.action === 'click' ||
      step.action === 'fill' ||
      step.action === 'select' ||
      step.action === 'upload_file';

    if (needsRef && !targetEl) {
      const targetDesc =
        typeof step.ref_id === 'number'
          ? `[${step.ref_id}]`
          : step.text
            ? `"${step.text}"`
            : '[?]';
      const failedOutcome: MacroStepOutcome = {
        index: i,
        action: step,
        status: 'failed',
        durationMs: Date.now() - stepStart,
        error: `Element ${targetDesc} not found in current Spatial-DOM snapshot or registry.`,
      };
      outcomes.push(failedOutcome);
      onStepUpdate?.(failedOutcome);
      return {
        success: false,
        completedCount: outcomes.filter((o) => o.status === 'done').length,
        totalCount: steps.length,
        abortedReason: 'element_not_found',
        outcomes,
      };
    }

    try {
      let coords: { cx: number; cy: number } | undefined;
      let movedPx: number | undefined;
      let boundaryReached: 'top' | 'bottom' | undefined;
      let clickFallbackUsed: boolean | undefined;
      let effect: ActionEffectKind | undefined;
      let effectDetail: string | undefined;

      const shouldVerifyEffect =
        step.action === 'click' || step.action === 'press_key' || step.action === 'select';
      let beforeSig: PageSignature | undefined;
      if (shouldVerifyEffect) {
        beforeSig = await capturePageSignature(tabId, targetEl);
      }

      if (targetEl) {
        await sendOverlayHighlight(tabId, targetEl, step.action);
      }

      switch (step.action) {
        case 'click': {
          const isOopif = typeof targetEl!.frameIndex === 'number' && targetEl!.frameIndex > 0;
          const zoom = await getTabZoomFactor(tabId);
          let inViewport = false;
          let objId: string | null = null;
          let occluded = false;

          if (isOopif) {
            // R3: Scroll inside the iframe, get fresh mapped top-level viewport coords,
            // normalize CSS -> Viewport DIPs (* zoom), and dispatch trusted CDP Input.dispatchMouseEvent!
            const liveIframeRect = await scrollElementInFrameAndGetTopRect(
              tabId,
              targetEl!.frameIndex!,
              {
                text: targetEl!.label,
                parentContext: targetEl!.parentContext,
                nth: step.nth,
              }
            );
            if (liveIframeRect) {
              coords = { cx: liveIframeRect.cx, cy: liveIframeRect.cy };
              inViewport =
                liveIframeRect.inViewport &&
                isPointInViewport(coords.cx, coords.cy, snapshot.viewport);
            } else {
              coords = { cx: targetEl!.rect.cx, cy: targetEl!.rect.cy };
              inViewport = isPointInViewport(coords.cx, coords.cy, snapshot.viewport);
            }

            if (inViewport) {
              const dip = cssToViewportDip(coords.cx, coords.cy, zoom);
              await dispatchTrustedClick(tabId, dip.x, dip.y);
              // Self-heal if fullscreen resize or overlay caused CDP coords to miss
              if (beforeSig) {
                await sleep(140, signal);
                const midSig = await capturePageSignature(tabId, targetEl);
                const midEffect = comparePageSignatures(beforeSig, midSig);
                if (midEffect.effect === 'no_change') {
                  const healed = await dispatchDomClickFallback(tabId, targetEl!, null, coords);
                  if (healed) {
                    clickFallbackUsed = true;
                  }
                }
              }
            } else {
              const fallbackOk = await dispatchDomClickFallback(tabId, targetEl!, null, coords);
              clickFallbackUsed = true;
              if (!fallbackOk) {
                throw new Error(
                  `Iframe target "${targetEl!.label}" is offscreen (${coords.cx},${coords.cy}) and DOM click fallback failed.`
                );
              }
            }
          } else {
            const refreshed = await refreshElementCenter(tabId, targetEl!, snapshot.viewport);
            coords = { cx: refreshed.cx, cy: refreshed.cy };
            inViewport = isPointInViewport(coords.cx, coords.cy, snapshot.viewport);
            objId = refreshed.objId;

            // If still offscreen/negative after initial refresh, force ancestor scroll and re-check
            if (!inViewport && targetEl!.backendNodeId > 0) {
              objId = await scrollElementAncestorsIntoView(tabId, targetEl!.backendNodeId);
              await sleep(90, signal);
              const secondCheck = await refreshElementCenter(tabId, targetEl!, snapshot.viewport);
              coords = { cx: secondCheck.cx, cy: secondCheck.cy };
              inViewport = isPointInViewport(coords.cx, coords.cy, snapshot.viewport);
            }

            const dip = cssToViewportDip(coords.cx, coords.cy, zoom);

            if (inViewport) {
              if (!objId && targetEl!.backendNodeId > 0) {
                objId = await resolveRemoteObjectId(tabId, targetEl!.backendNodeId);
              }
              const occCheck = await checkElementOccludedAtPoint(tabId, objId, dip.x, dip.y, zoom);
              occluded = occCheck.occluded;
            }

            if (!inViewport || occluded) {
              const fallbackOk = await dispatchDomClickFallback(tabId, targetEl!, objId, coords);
              clickFallbackUsed = true;
              if (!fallbackOk && inViewport) {
                await dispatchTrustedClick(tabId, dip.x, dip.y);
              }
            } else {
              await dispatchTrustedClick(tabId, dip.x, dip.y);
            }
          }
          await sleep(160, signal);
          break;
        }
        case 'fill': {
          const val = step.value ?? '';
          coords = await fillElement(tabId, targetEl!, val, snapshot.viewport);
          filledPreview.push({
            label: targetEl!.label || `Field [${targetEl!.refId}]`,
            value: targetEl!.isSensitive ? '••••' : val,
            ref_id: targetEl!.refId,
          });
          await sleep(80, signal);
          break;
        }
        case 'select': {
          const val = step.value ?? '';
          coords = await selectOption(tabId, targetEl!, val, snapshot.viewport);
          filledPreview.push({
            label: targetEl!.label || `Select [${targetEl!.refId}]`,
            value: val,
            ref_id: targetEl!.refId,
          });
          await sleep(120, signal);
          break;
        }
        case 'press_key': {
          if (targetEl) {
            coords = await refreshElementCenter(tabId, targetEl, snapshot.viewport);
            await dispatchTrustedClick(tabId, coords.cx, coords.cy);
          }
          await dispatchKeyPress(tabId, step.value ?? 'Enter');
          await sleep(120, signal);
          break;
        }
        case 'scroll': {
          const scrollX = targetEl
            ? targetEl.rect.cx
            : Math.round(snapshot.viewport.clientWidth / 2);
          const scrollY = targetEl
            ? targetEl.rect.cy
            : Math.round(snapshot.viewport.clientHeight / 2);
          const deltaY = step.delta_y ?? 480;

          // 1. Try direct inner-container & cross-frame measured scroll via frameBridge
          const bridgeScroll = await scrollContainerByDelta(
            tabId,
            deltaY,
            { cx: scrollX, cy: scrollY },
            targetEl?.frameIndex
          );

          if (bridgeScroll) {
            movedPx = bridgeScroll.movedPx;
            boundaryReached = bridgeScroll.boundaryReached;
          } else {
            // 2. Fallback: measure deepest scrollable container via CDP Runtime.evaluate + mouseWheel
            const measureScroll = async (): Promise<{ scrollTop: number; maxScrollTop: number } | null> => {
              const res = await debuggerManager
                .sendCommand<{ result?: { value?: unknown } }>(tabId, 'Runtime.evaluate', {
                  returnByValue: true,
                  expression: `(() => {
                    const isScr = (el) => {
                      if (!el || !(el instanceof HTMLElement)) return false;
                      if (el.scrollHeight <= el.clientHeight + 4) return false;
                      if (el === document.scrollingElement || el === document.documentElement || el === document.body) return true;
                      const st = window.getComputedStyle(el);
                      return st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay';
                    };
                    let cur = document.elementFromPoint(${scrollX}, ${scrollY});
                    let container = null;
                    while (cur) {
                      if (isScr(cur)) { container = cur; break; }
                      cur = cur.parentElement;
                    }
                    if (!container) container = document.scrollingElement || document.documentElement;
                    if (!container) return null;
                    return {
                      scrollTop: Math.round(container.scrollTop),
                      maxScrollTop: Math.max(0, Math.round(container.scrollHeight - container.clientHeight)),
                    };
                  })()`,
                })
                .catch(() => ({ result: { value: null } }));
              const v = res.result?.value;
              if (v && typeof v === 'object' && 'scrollTop' in v && 'maxScrollTop' in v) {
                return v as { scrollTop: number; maxScrollTop: number };
              }
              return null;
            };

            const before = await measureScroll();
            await debuggerManager.sendCommand(tabId, 'Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: scrollX,
              y: scrollY,
              deltaX: 0,
              deltaY,
              modifiers: 0,
            });
            await sleep(160, signal);
            const after = await measureScroll();

            if (before && after) {
              movedPx = after.scrollTop - before.scrollTop;
              if (movedPx === 0) {
                if (deltaY > 0 && after.scrollTop >= after.maxScrollTop - 2) {
                  boundaryReached = 'bottom';
                } else if (deltaY < 0 && after.scrollTop <= 2) {
                  boundaryReached = 'top';
                }
              }
            }
          }
          await sleep(120, signal);
          break;
        }
        case 'upload_file': {
          await uploadFile(tabId, targetEl!, profile);
          filledPreview.push({
            label: targetEl!.label || 'File upload',
            value: profile.resumeFile?.name ?? 'resume',
            ref_id: targetEl!.refId,
          });
          await sleep(400, signal);
          break;
        }
        case 'wait': {
          const ms = Math.max(100, Math.min(3000, step.wait_ms ?? 500));
          await sleep(ms, signal);
          break;
        }
      }

      if (shouldVerifyEffect && beforeSig) {
        const afterSig = await capturePageSignature(tabId, targetEl);
        const eff = comparePageSignatures(beforeSig, afterSig);
        effect = eff.effect;
        effectDetail = eff.detail;
      }

      const doneOutcome: MacroStepOutcome = {
        index: i,
        action: step,
        status: 'done',
        targetLabel: targetEl?.label,
        targetCoords: coords ?? (targetEl ? { cx: targetEl.rect.cx, cy: targetEl.rect.cy } : undefined),
        durationMs: Date.now() - stepStart,
        ...(movedPx !== undefined ? { movedPx } : {}),
        ...(boundaryReached ? { boundaryReached } : {}),
        ...(clickFallbackUsed ? { clickFallbackUsed } : {}),
        ...(effect ? { effect } : {}),
        ...(effectDetail ? { effectDetail } : {}),
      };
      outcomes.push(doneOutcome);
      onStepUpdate?.(doneOutcome);

      // Post-step checks if more steps remain
      if (i < steps.length - 1) {
        if (step.action === 'click' || step.action === 'press_key') {
          const currentTab = await chrome.tabs.get(tabId).catch(() => null);
          if (currentTab?.url && currentTab.url !== startUrl) {
            logger.info('Executor', `Navigation detected mid-macro (${startUrl} -> ${currentTab.url}); aborting remaining steps.`);
            return {
              success: true,
              completedCount: outcomes.length,
              totalCount: steps.length,
              abortedReason: 'navigation',
              outcomes,
            };
          }

          const alertText = await checkValidationAlert(tabId);
          if (alertText) {
            return {
              success: false,
              completedCount: outcomes.length,
              totalCount: steps.length,
              abortedReason: 'validation_error',
              validationAlertText: alertText,
              outcomes,
            };
          }
        }
      }
    } catch (err) {
      if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        await clearOverlay(tabId);
        return {
          success: false,
          completedCount: outcomes.filter((o) => o.status === 'done').length,
          totalCount: steps.length,
          abortedReason: 'user_stopped',
          outcomes,
        };
      }
      const failedOutcome: MacroStepOutcome = {
        index: i,
        action: step,
        status: 'failed',
        targetLabel: targetEl?.label,
        durationMs: Date.now() - stepStart,
        error: err instanceof Error ? err.message : String(err),
      };
      outcomes.push(failedOutcome);
      onStepUpdate?.(failedOutcome);
      return {
        success: false,
        completedCount: outcomes.filter((o) => o.status === 'done').length,
        totalCount: steps.length,
        abortedReason: 'execution_error',
        outcomes,
      };
    }
  }

  return {
    success: true,
    completedCount: outcomes.length,
    totalCount: steps.length,
    outcomes,
  };
}

/**
 * Searches all text, headings, and interactive elements across all frames, Shadow DOMs,
 * and inner scroll containers, enriching matches with snapshot refIds and registering them
 * in the persistent ElementRegistry (fixes R1, R2, R5).
 */
export async function findOnPage(
  tabId: number,
  args: FindOnPageArgs,
  snapshot: SpatialSnapshot,
  registry?: ElementRegistry,
  turn = 0
): Promise<FindOnPageResult> {
  const maxResults = Math.max(1, Math.min(20, args.max_results ?? 8));
  const query = (args.query ?? '').trim();
  const includeHidden = Boolean(args.include_hidden);
  if (!query) {
    return { query: '', totalMatches: 0, matches: [], scrolledToFirst: false };
  }

  const domResult = await findOnPageAcrossFrames(
    tabId,
    query,
    maxResults,
    Boolean(args.auto_scroll),
    includeHidden
  );

  if (domResult.matches.length > 0) {
    // Enrich DOM matches with refIds from current SpatialSnapshot where possible (Unicode-normalized)
    const enriched = domResult.matches.map((m) => {
      const mNorm = normalizeMatchText(m.text);
      const matchedEl = snapshot.elements.find((el) => {
        const elNorm = normalizeMatchText(el.label);
        if (elNorm === mNorm || (el.parentContext && mNorm.includes(normalizeMatchText(el.parentContext)))) {
          return true;
        }
        const absElY = el.rect.y + snapshot.viewport.scrollY;
        return elNorm.includes(mNorm) && Math.abs(absElY - m.y) <= 80;
      });
      return matchedEl ? { ...m, refId: matchedEl.refId } : m;
    });

    const ranked = rankAndFilterFindMatches(enriched, { includeHidden, maxResults });
    if (registry) {
      const registered = registry.registerFromFindMatches(ranked, turn);
      for (let idx = 0; idx < ranked.length; idx++) {
        if (registered[idx]) {
          ranked[idx] = { ...ranked[idx], refId: registered[idx].refId };
        }
      }
    }

    return {
      ...domResult,
      matches: ranked,
    };
  }

  // Fallback to searching current SpatialSnapshot elements + outline
  const rawSnapMatches = searchSnapshotMatches(snapshot, query, maxResults);
  const snapMatches = rankAndFilterFindMatches(rawSnapMatches, { includeHidden, maxResults });
  if (registry && snapMatches.length > 0) {
    const registered = registry.registerFromFindMatches(snapMatches, turn);
    for (let idx = 0; idx < snapMatches.length; idx++) {
      if (registered[idx]) {
        snapMatches[idx] = { ...snapMatches[idx], refId: registered[idx].refId };
      }
    }
  }

  let scrolledToFirst = false;
  if (args.auto_scroll && snapMatches.length > 0 && typeof snapMatches[0].refId === 'number') {
    const firstEl = snapshot.elements.find((e) => e.refId === snapMatches[0].refId);
    if (firstEl) {
      await scrollElementAncestorsIntoView(tabId, firstEl.backendNodeId);
      scrolledToFirst = true;
    }
  }

  return {
    query,
    totalMatches: snapMatches.length,
    matches: snapMatches,
    scrolledToFirst,
  };
}

/**
 * Deterministically scrolls a specific inner scroll pane, target text, ref_id, or page position
 * into view and reports measured pixel movement + boundary status.
 */
export async function scrollToTarget(
  tabId: number,
  args: ScrollToArgs,
  snapshot: SpatialSnapshot
): Promise<ScrollToResult> {
  const targetEl =
    typeof args.ref_id === 'number'
      ? snapshot.elements.find((e) => e.refId === args.ref_id)
      : undefined;

  // 1. Try all-frames inner-container scroll via frameBridge
  const bridgeRes = await scrollToAcrossFrames(tabId, args, targetEl);
  if (bridgeRes) {
    return bridgeRes;
  }

  // 2. Fallback for ref_id via CDP DOM ancestor scroll
  if (targetEl) {
    await scrollElementAncestorsIntoView(tabId, targetEl.backendNodeId);
    return {
      success: true,
      paneId: targetEl.scrollContainerId,
      movedPx: 0,
      scrollTop: snapshot.viewport.scrollY,
      maxScrollTop: Math.max(0, snapshot.viewport.contentHeight - snapshot.viewport.clientHeight),
      message: `Scrolled element [${targetEl.refId}] "${targetEl.label}" into view.`,
    };
  }

  // 3. Fallback for position / pane_id / text via CDP Runtime.evaluate in main frame
  const position = args.position ?? 'next_page';
  const evalRes = await debuggerManager
    .sendCommand<{ result?: { value?: ScrollToResult } }>(tabId, 'Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const container = document.scrollingElement || document.documentElement;
        if (!container) return null;
        const beforeTop = Math.round(container.scrollTop);
        const maxScrollTop = Math.max(0, Math.round(container.scrollHeight - container.clientHeight));
        const step = Math.max(200, Math.round(container.clientHeight * 0.82));
        const pos = ${JSON.stringify(position)};
        let nextTop = beforeTop;
        if (pos === 'top') nextTop = 0;
        else if (pos === 'middle') nextTop = Math.round(maxScrollTop / 2);
        else if (pos === 'bottom') nextTop = maxScrollTop;
        else if (pos === 'prev_page') nextTop = Math.max(0, beforeTop - step);
        else nextTop = Math.min(maxScrollTop, beforeTop + step);
        container.scrollTop = nextTop;
        const afterTop = Math.round(container.scrollTop);
        const movedPx = afterTop - beforeTop;
        const boundaryReached =
          movedPx === 0 ? (afterTop <= 2 ? 'top' : afterTop >= maxScrollTop - 2 ? 'bottom' : undefined) : undefined;
        return {
          success: true,
          movedPx,
          scrollTop: afterTop,
          maxScrollTop,
          boundaryReached,
          message: boundaryReached
            ? 'SCROLL_BOUNDARY_REACHED (' + boundaryReached + ', 0px moved).'
            : 'Scrolled ' + pos + ' by ' + movedPx + 'px (' + afterTop + '/' + maxScrollTop + 'px).',
        };
      })()`,
    })
    .catch(() => ({ result: { value: undefined } }));

  if (evalRes.result?.value && typeof evalRes.result.value === 'object') {
    return evalRes.result.value;
  }

  return {
    success: false,
    movedPx: 0,
    scrollTop: snapshot.viewport.scrollY,
    maxScrollTop: Math.max(0, snapshot.viewport.contentHeight - snapshot.viewport.clientHeight),
    message: 'Unable to locate a scrollable container for the requested target.',
  };
}

/**
 * Viewport-offset-aware on-demand prose reader (`read_section`) with chunk_index pagination
 * and full_outline mode so verbose pages never bloat the <=950-token Spatial-DOM snapshot.
 */
export async function readPageSection(
  tabId: number,
  args: ReadSectionArgs,
  snapshot: SpatialSnapshot
): Promise<string> {
  const maxChars = Math.max(200, Math.min(2400, args.max_chars ?? 1400));
  const chunkIndex = Math.max(0, Math.floor(args.chunk_index ?? 0));
  const scope = args.scope ?? (typeof args.ref_id === 'number' ? 'element' : 'viewport');

  // 1. Full-outline scope: return global H1-H3 headings & scroll panes
  if (scope === 'full_outline') {
    let outline = snapshot.outline ?? [];
    let panes = snapshot.scrollContainers ?? [];
    if (outline.length === 0 && panes.length === 0) {
      const fresh = await collectAllFramesData(tabId);
      if (fresh) {
        outline = fresh.outline;
        panes = fresh.scrollContainers;
      }
    }
    const lines: string[] = [];
    if (panes.length > 0) {
      lines.push(
        'SCROLL_PANES: ' +
          panes
            .map(
              (p) =>
                `[${p.paneId}] ${p.selectorHint} (${p.scrollTop}/${p.maxScrollTop}px, ${p.scrollPercent}%)`
            )
            .join(' | ')
      );
    }
    if (outline.length > 0) {
      for (const h of outline) {
        lines.push(`H${h.level} y:${h.y} "${h.text}"${h.statusHint ? ` [${h.statusHint}]` : ''}`);
      }
    }
    const body = lines.length > 0 ? lines.join('\n') : '(no headings or scroll panes detected)';
    return `<SECTION_TEXT scope="full_outline">\n${body.slice(0, maxChars)}\n</SECTION_TEXT>`;
  }

  // 2. Element scope (when ref_id is specified)
  if (typeof args.ref_id === 'number') {
    const el = snapshot.elements.find((e) => e.refId === args.ref_id);
    if (el) {
      const objId = await resolveRemoteObjectId(tabId, el.backendNodeId);
      if (objId) {
        const res = await debuggerManager
          .sendCommand<{ result?: { value?: string } }>(tabId, 'Runtime.callFunctionOn', {
            objectId: objId,
            returnByValue: true,
            functionDeclaration: `function() {
              return (this.innerText || this.textContent || '').replace(/\\s+/g, ' ').trim();
            }`,
          })
          .catch(() => ({ result: { value: '' } }));
        if (res.result?.value) {
          const page = paginateSectionText(res.result.value, maxChars, chunkIndex);
          return `<SECTION_TEXT scope="element" chunk="${page.chunkIndex + 1}/${page.totalChunks}"${page.hasMore ? ' more_chunks="true"' : ''}>\n${page.chunk}\n</SECTION_TEXT>`;
        }
      }
    }
  }

  // 3. Viewport-offset-aware zone text extraction (never stuck at char 0 of <main>)
  const selectorByZone: Record<string, string> = {
    MODAL: '[role="dialog"], [aria-modal="true"], dialog[open]',
    HEADER: 'header, [role="banner"]',
    MAIN: 'main, [role="main"], article, form',
    SIDEBAR: 'aside, [role="complementary"]',
    FOOTER: 'footer, [role="contentinfo"]',
    'LEFT-LIST': 'nav, aside, ul',
  };
  const selector = selectorByZone[args.zone ?? 'MAIN'] ?? 'main, article, body';

  const evalRes = await debuggerManager
    .sendCommand<{ result?: { value?: string } }>(tabId, 'Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const root = document.querySelector(${JSON.stringify(selector)}) || document.body;
        if (!root) return '';
        const vh = window.innerHeight || document.documentElement.clientHeight || 800;
        const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
        const blocks = root.querySelectorAll('h1,h2,h3,h4,p,li,td,th,dd,dt,blockquote,pre,figcaption,label,[role="status"],[role="alert"]');
        const visibleParts = [];
        const seen = new Set();
        for (let i = 0; i < blocks.length && i < 2000; i++) {
          const b = blocks[i];
          const st = window.getComputedStyle(b);
          if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') === 0) continue;
          const r = b.getBoundingClientRect();
          if (r.height < 2 || r.width < 2) continue;
          // Keep text intersecting current viewport (with small lookahead buffer)
          if (r.bottom < -40 || r.top > vh + 240 || r.right < 0 || r.left > vw) continue;
          if (b.children.length > 4 && b.tagName === 'LI') continue;
          const txt = (b.innerText || b.textContent || '').replace(/\\s+/g, ' ').trim();
          if (txt.length < 2) continue;
          const key = txt.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          visibleParts.push(txt);
        }
        if (visibleParts.length > 0) {
          return visibleParts.join(' ');
        }
        // Fallback: slice proportional to current scroll offset if no leaf blocks matched
        const full = (root.innerText || '').replace(/\\s+/g, ' ').trim();
        const scroller = root.scrollHeight > root.clientHeight + 4
          ? root
          : (document.scrollingElement || document.documentElement);
        const maxScroll = Math.max(1, (scroller?.scrollHeight || 1) - (scroller?.clientHeight || 0));
        const ratio = Math.min(0.95, Math.max(0, (scroller?.scrollTop || 0) / maxScroll));
        const startOffset = Math.floor(full.length * ratio);
        return full.slice(startOffset);
      })()`,
    })
    .catch(() => ({ result: { value: '' } }));

  const rawText = evalRes.result?.value || snapshot.viewportText || '';
  if (!rawText) {
    return `<SECTION_TEXT scope="${scope}" chunk="1/1">\n(no readable text found in section)\n</SECTION_TEXT>`;
  }

  const page = paginateSectionText(rawText, maxChars, chunkIndex);
  return `<SECTION_TEXT scope="${scope}" chunk="${page.chunkIndex + 1}/${page.totalChunks}"${page.hasMore ? ' more_chunks="true"' : ''}>\n${page.chunk}\n</SECTION_TEXT>`;
}

export interface ClickByRefOptions {
  settleMs?: number;
  signal?: AbortSignal;
  doubleClick?: boolean;
  button?: 'left' | 'right' | 'middle';
}

export interface ClickByRefResult {
  ok: boolean;
  /** Alias for `ok` used by MCP tool dispatcher */
  success: boolean;
  ref: string;
  targetLabel?: string;
  stale?: boolean;
  coveredBy?: string;
  coords?: { cx: number; cy: number };
  zoom?: number;
  effect?: ActionEffectKind;
  effectDetail?: string;
  error?: string;
}

function parseRefString(refStr: string | number): { refId: number; eRef: string } | null {
  const cleaned = String(refStr ?? '').trim();
  const match = cleaned.match(/^e?(\d+)$/i);
  if (!match) return null;
  const refId = parseInt(match[1], 10);
  if (!Number.isFinite(refId) || refId <= 0) return null;
  return { refId, eRef: `e${refId}` };
}

/**
 * Precision MCP ref clicker (`clickElementByRef`):
 * 1. Resolves `e<N>` from the current snapshot or persistent ElementRegistry.
 * 2. Re-locates the exact live DOM node (via stamped `data-jv-ref` / WeakRef inside
 *    iframes & Shadow DOMs, or `DOM.resolveNode` + `isConnected` check in main frame).
 *    If stale/detached, returns `{ ok: false, stale: true }` so the caller captures a fresh snapshot.
 * 3. Scrolls into view and computes the live clickable quad center via `DOM.getContentQuads`
 *    (falling back to `DOM.getBoxModel`).
 * 4. Runs a Shadow-piercing occlusion check; if covered by an unrelated overlay (e.g. `#cookie-banner`),
 *    returns `{ ok: false, coveredBy }` instead of silently clicking underneath.
 * 5. Converts CSS px -> CDP Viewport DIPs (`* zoom`), dispatches real trusted
 *    `Input.dispatchMouseEvent`, waits for page settle, and returns what changed.
 */
export async function clickElementByRef(
  tabId: number,
  refStr: string | number,
  snapshot: SpatialSnapshot,
  registry?: ElementRegistry,
  opts?: ClickByRefOptions
): Promise<ClickByRefResult>;
export async function clickElementByRef(
  tabId: number,
  snapshot: SpatialSnapshot,
  refStr: string | number,
  opts?: ClickByRefOptions
): Promise<ClickByRefResult>;
export async function clickElementByRef(
  tabId: number,
  refOrSnapshot: string | number | SpatialSnapshot,
  snapshotOrRef: SpatialSnapshot | string | number,
  registryOrOpts?: ElementRegistry | ClickByRefOptions,
  maybeOpts?: ClickByRefOptions
): Promise<ClickByRefResult> {
  const isSnapSecond = typeof refOrSnapshot === 'string' || typeof refOrSnapshot === 'number';
  const refStr: string | number = isSnapSecond ? refOrSnapshot : (snapshotOrRef as string | number);
  const snapshot: SpatialSnapshot = isSnapSecond
    ? (snapshotOrRef as SpatialSnapshot)
    : (refOrSnapshot as SpatialSnapshot);
  const registry: ElementRegistry | undefined =
    registryOrOpts instanceof ElementRegistry ? registryOrOpts : undefined;
  const opts: ClickByRefOptions | undefined =
    maybeOpts ?? (registryOrOpts instanceof ElementRegistry ? undefined : registryOrOpts);

  const parsed = parseRefString(refStr);
  if (!parsed) {
    return {
      ok: false,
      success: false,
      ref: String(refStr ?? ''),
      stale: true,
      error: `Invalid ref "${refStr}". Expected format "e12".`,
    };
  }
  const { refId, eRef } = parsed;

  let targetEl =
    snapshot.elements.find((e) => e.eRef === eRef || e.refId === refId) ??
    (registry?.getByRef(refId) ? registry.toSpatialElement(registry.getByRef(refId)!) : undefined);

  if (!targetEl) {
    return {
      ok: false,
      success: false,
      ref: eRef,
      stale: true,
      error: `Element ${eRef} not found in current snapshot or registry.`,
    };
  }

  const beforeSig = await capturePageSignature(tabId, targetEl);
  const zoom = await getTabZoomFactor(tabId);
  const isOopif = typeof targetEl.frameIndex === 'number' && targetEl.frameIndex > 0;

  let cssCx = targetEl.rect.cx;
  let cssCy = targetEl.rect.cy;
  let dipPt = cssToViewportDip(cssCx, cssCy, zoom);

  if (isOopif || targetEl.inShadowDom || targetEl.backendNodeId <= 0) {
    // Re-locate exact DOM node via live ref stamp (data-jv-ref / isolated-world WeakRef)
    const liveLoc = await locateLiveRefInFrames(
      tabId,
      eRef,
      isOopif ? targetEl.frameIndex : undefined
    );

    if (liveLoc && liveLoc.found) {
      cssCx = liveLoc.rect.cx;
      cssCy = liveLoc.rect.cy;
      dipPt = cssToViewportDip(cssCx, cssCy, zoom);
      if (liveLoc.occluded && liveLoc.coveredBy) {
        return {
          ok: false,
          success: false,
          ref: eRef,
          targetLabel: targetEl.label,
          coveredBy: liveLoc.coveredBy,
          coords: { cx: dipPt.x, cy: dipPt.y },
          zoom,
          error: `Element ${eRef} is covered by ${liveLoc.coveredBy}.`,
        };
      }
    } else if (isOopif) {
      // Fallback to frame scroll + top-rect mapping
      const iframeRect = await scrollElementInFrameAndGetTopRect(tabId, targetEl.frameIndex!, {
        text: targetEl.label,
        parentContext: targetEl.parentContext,
      });
      if (!iframeRect) {
        return {
          ok: false,
          success: false,
          ref: eRef,
          targetLabel: targetEl.label,
          stale: true,
          error: `Element ${eRef} in iframe ${targetEl.frameIndex} is stale or detached.`,
        };
      }
      cssCx = iframeRect.cx;
      cssCy = iframeRect.cy;
      dipPt = cssToViewportDip(cssCx, cssCy, zoom);
    } else if (targetEl.backendNodeId <= 0) {
      return {
        ok: false,
        success: false,
        ref: eRef,
        targetLabel: targetEl.label,
        stale: true,
        error: `Element ${eRef} is detached or no longer present.`,
      };
    }
  }

  // Main-frame / same-origin CDP path: verify node is live & connected, scroll, getContentQuads, check occlusion
  if (!isOopif && targetEl.backendNodeId > 0) {
    let objId = await resolveRemoteObjectId(tabId, targetEl.backendNodeId);
    if (!objId) {
      // Try live ref stamp before declaring stale
      const liveLoc = await locateLiveRefInFrames(tabId, eRef, 0);
      if (!liveLoc?.found) {
        return {
          ok: false,
          success: false,
          ref: eRef,
          targetLabel: targetEl.label,
          stale: true,
          error: `Element ${eRef} (backendNodeId=${targetEl.backendNodeId}) is detached or stale.`,
        };
      }
      cssCx = liveLoc.rect.cx;
      cssCy = liveLoc.rect.cy;
      dipPt = cssToViewportDip(cssCx, cssCy, zoom);
      if (liveLoc.occluded && liveLoc.coveredBy) {
        return {
          ok: false,
          success: false,
          ref: eRef,
          targetLabel: targetEl.label,
          coveredBy: liveLoc.coveredBy,
          coords: { cx: dipPt.x, cy: dipPt.y },
          zoom,
          error: `Element ${eRef} is covered by ${liveLoc.coveredBy}.`,
        };
      }
    } else {
      // Verify the resolved DOM node is still connected to the document
      const connCheck = await debuggerManager
        .sendCommand<{ result?: { value?: boolean } }>(tabId, 'Runtime.callFunctionOn', {
          objectId: objId,
          returnByValue: true,
          functionDeclaration: `function() { return this.isConnected !== false; }`,
        })
        .catch(() => ({ result: { value: true } }));

      if (connCheck.result?.value === false) {
        return {
          ok: false,
          success: false,
          ref: eRef,
          targetLabel: targetEl.label,
          stale: true,
          error: `Element ${eRef} is detached from the DOM.`,
        };
      }

      // Scroll into view if needed, then fetch live DOM.getContentQuads (with DOM.getBoxModel fallback)
      const outOfView = !isPointInViewport(targetEl.rect.cx, targetEl.rect.cy, snapshot.viewport);
      if (outOfView) {
        objId = (await scrollElementAncestorsIntoView(tabId, targetEl.backendNodeId)) ?? objId;
        await sleep(90, opts?.signal);
      }

      const liveCenter = await getLiveElementCssCenter(tabId, targetEl.backendNodeId);
      if (liveCenter) {
        cssCx = liveCenter.cx;
        cssCy = liveCenter.cy;
      }

      if (!isPointInViewport(cssCx, cssCy, snapshot.viewport)) {
        objId = (await scrollElementAncestorsIntoView(tabId, targetEl.backendNodeId)) ?? objId;
        await sleep(90, opts?.signal);
        const retryCenter = await getLiveElementCssCenter(tabId, targetEl.backendNodeId);
        if (retryCenter) {
          cssCx = retryCenter.cx;
          cssCy = retryCenter.cy;
        }
      }

      dipPt = cssToViewportDip(cssCx, cssCy, zoom);

      // Shadow-piercing occlusion check (never silently click underneath an unrelated blocker!)
      const occ = await checkElementOccludedAtPoint(tabId, objId, dipPt.x, dipPt.y, zoom);
      if (occ.occluded) {
        return {
          ok: false,
          success: false,
          ref: eRef,
          targetLabel: targetEl.label,
          coveredBy: occ.coveredBy ?? 'unknown overlay',
          coords: { cx: dipPt.x, cy: dipPt.y },
          zoom,
          error: `Element ${eRef} is covered by ${occ.coveredBy ?? 'another element'}.`,
        };
      }
    }
  }

  await sendOverlayHighlight(tabId, targetEl, 'click');
  await dispatchTrustedClick(tabId, dipPt.x, dipPt.y, {
    doubleClick: opts?.doubleClick,
    button: opts?.button,
  });

  // Wait for DOM/network settle
  const settleMs = Math.max(80, Math.min(2000, opts?.settleMs ?? 180));
  await sleep(settleMs, opts?.signal);

  const afterSig = await capturePageSignature(tabId, targetEl);
  const eff = comparePageSignatures(beforeSig, afterSig);

  return {
    ok: true,
    success: true,
    ref: eRef,
    targetLabel: targetEl.label,
    coords: { cx: dipPt.x, cy: dipPt.y },
    zoom,
    effect: eff.effect,
    effectDetail: eff.detail,
  };
}
