import type {
  ActionEffectResult,
  PageSignature,
  RegisteredElementEntry,
  SpatialElement,
} from '../../shared/types';
import { debuggerManager } from './debuggerManager';

/**
 * Pure comparison of before/after PageSignatures to classify whether an action
 * navigated, changed DOM/content, or had no observable effect (fixes R4).
 */
export function comparePageSignatures(
  before: PageSignature,
  after: PageSignature
): ActionEffectResult {
  if (before.url !== after.url) {
    return {
      effect: 'navigated',
      detail: `Navigated to ${after.url}`,
      before,
      after,
    };
  }

  const diffs: string[] = [];
  if (before.activeHeading !== after.activeHeading) {
    diffs.push(`heading -> "${after.activeHeading}"`);
  }
  if (before.scrollHeight !== after.scrollHeight) {
    diffs.push(`scrollHeight ${before.scrollHeight} -> ${after.scrollHeight}`);
  }
  if (before.targetStateHash !== after.targetStateHash) {
    diffs.push('target state changed');
  }
  if (before.mutationCount !== after.mutationCount) {
    diffs.push(`mutations ${before.mutationCount} -> ${after.mutationCount}`);
  }

  if (diffs.length > 0) {
    return {
      effect: 'content_changed',
      detail: `Content changed (${diffs.join(', ')})`,
      before,
      after,
    };
  }

  return {
    effect: 'no_change',
    detail: 'No observable page, heading, or DOM change after action.',
    before,
    after,
  };
}

interface RawFrameSignature {
  url: string;
  activeHeading: string;
  scrollHeight: number;
  scrollTop: number;
  targetStateHash: string;
  mutationCount: number;
  activeElementTag: string;
  isTop: boolean;
}

function captureFrameSignatureScript(targetLabel: string, targetPaneId: string): RawFrameSignature {
  const w = window as unknown as {
    __jumavoyMutCount?: number;
    __jumavoyMutObserver?: MutationObserver;
  };
  if (typeof w.__jumavoyMutCount !== 'number') {
    w.__jumavoyMutCount = 0;
  }
  if (!w.__jumavoyMutObserver && typeof MutationObserver !== 'undefined' && document.body) {
    try {
      const obs = new MutationObserver((records) => {
        w.__jumavoyMutCount = (w.__jumavoyMutCount ?? 0) + records.length;
      });
      obs.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled', 'aria-disabled', 'aria-checked', 'aria-selected', 'aria-expanded', 'class', 'hidden'],
      });
      w.__jumavoyMutObserver = obs;
    } catch {
      // ignore observer errors in restricted frames
    }
  }

  const vh = window.innerHeight || document.documentElement?.clientHeight || 800;

  // 1. Active heading (prefer visible H1-H3 in viewport, fallback to first visible heading)
  let activeHeading = '';
  const headings = document.querySelectorAll('h1, h2, h3, [role="heading"]');
  let fallbackHeading = '';
  for (let i = 0; i < headings.length && i < 60; i++) {
    const h = headings[i] as HTMLElement;
    const st = window.getComputedStyle(h);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') === 0) {
      continue;
    }
    const txt = (h.innerText || h.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!txt) continue;
    if (!fallbackHeading) fallbackHeading = txt;
    const r = h.getBoundingClientRect();
    if (r.height > 0 && r.bottom >= 0 && r.top <= vh) {
      activeHeading = txt;
      break;
    }
  }
  if (!activeHeading) activeHeading = fallbackHeading;

  // 2. Active scroll pane metrics
  let pane: HTMLElement | null = null;
  if (targetPaneId) {
    const byAttr = document.querySelector(`[data-jumavoy-pane="${targetPaneId}"]`);
    if (byAttr instanceof HTMLElement) pane = byAttr;
  }
  if (!pane) {
    let bestArea = 0;
    const all = document.querySelectorAll('[data-jumavoy-pane], main, article, section, div');
    for (let i = 0; i < all.length && i < 1500; i++) {
      const el = all[i];
      if (!(el instanceof HTMLElement)) continue;
      if (el.scrollHeight <= el.clientHeight + 4) continue;
      if (el.clientHeight < 60 || el.clientWidth < 100) continue;
      const st = window.getComputedStyle(el);
      if (st.overflowY !== 'auto' && st.overflowY !== 'scroll' && st.overflowY !== 'overlay') {
        continue;
      }
      const area = el.clientWidth * el.clientHeight;
      if (area > bestArea) {
        bestArea = area;
        pane = el;
      }
    }
  }
  const scroller = pane || (document.scrollingElement as HTMLElement | null) || document.documentElement;
  const scrollHeight = Math.round(scroller?.scrollHeight ?? 0);
  const scrollTop = Math.round(scroller?.scrollTop ?? 0);

  // 3. Target state hash (label + disabled + aria states + visible button count)
  let targetStateHash = '';
  if (targetLabel) {
    const norm = (s: string) =>
      s
        .replace(/[\u2018\u2019\u02BC`]/g, "'")
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    const want = norm(targetLabel);
    const controls = document.querySelectorAll(
      'button, a, input, select, textarea, [role="button"], [role="link"], [role="radio"], [role="checkbox"], [role="tab"]'
    );
    const states: string[] = [];
    for (let i = 0; i < controls.length && i < 600; i++) {
      const el = controls[i] as HTMLElement;
      const txt = norm(
        el.getAttribute('aria-label') || el.innerText || el.textContent || el.getAttribute('title') || ''
      );
      if (!txt || (txt !== want && !txt.includes(want))) continue;
      const st = window.getComputedStyle(el);
      const vis = st.display !== 'none' && st.visibility !== 'hidden' ? 'v' : 'h';
      const dis = el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true' ? 'd' : 'e';
      const chk = (el as HTMLInputElement).checked || el.getAttribute('aria-checked') === 'true' ? 'c' : 'u';
      const sel = el.getAttribute('aria-selected') === 'true' ? 's' : 'n';
      const exp = el.getAttribute('aria-expanded') === 'true' ? 'x' : 'o';
      states.push(`${vis}${dis}${chk}${sel}${exp}`);
    }
    targetStateHash = `${states.length}:${states.slice(0, 8).join(',')}`;
  }

  return {
    url: window.location.href,
    activeHeading,
    scrollHeight,
    scrollTop,
    targetStateHash,
    mutationCount: w.__jumavoyMutCount ?? 0,
    activeElementTag: (document.activeElement?.tagName || 'BODY').toUpperCase(),
    isTop: window.self === window.top,
  };
}

/**
 * Captures a lightweight PageSignature across the target frame (or top + content frames)
 * with graceful fallback to CDP Runtime.evaluate when chrome.scripting is unavailable.
 */
export async function capturePageSignature(
  tabId: number,
  targetRef?: SpatialElement | RegisteredElementEntry
): Promise<PageSignature> {
  let tabUrl = '';
  if (typeof chrome !== 'undefined' && chrome.tabs?.get) {
    try {
      const tab = await chrome.tabs.get(tabId);
      tabUrl = tab?.url ?? '';
    } catch {
      // ignore
    }
  }

  const targetLabel = targetRef?.label ?? '';
  const targetPaneId =
    (targetRef && 'paneId' in targetRef ? targetRef.paneId : undefined) ??
    (targetRef && 'scrollContainerId' in targetRef ? targetRef.scrollContainerId : undefined) ??
    '';
  const preferredFrameIndex =
    typeof targetRef?.frameIndex === 'number' && targetRef.frameIndex >= 0
      ? targetRef.frameIndex
      : -1;

  if (typeof chrome !== 'undefined' && chrome.scripting?.executeScript) {
    try {
      const rawResults = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        args: [targetLabel, targetPaneId],
        func: captureFrameSignatureScript,
      });

      const valid = (rawResults ?? [])
        .map((r) => ({
          frameId: typeof r.frameId === 'number' ? r.frameId : 0,
          sig: r.result as RawFrameSignature | null | undefined,
        }))
        .filter((x): x is { frameId: number; sig: RawFrameSignature } => Boolean(x.sig));

      if (valid.length > 0) {
        const top = valid.find((v) => v.frameId === 0 || v.sig.isTop);
        const preferred =
          preferredFrameIndex >= 0
            ? valid.find((v) => v.frameId === preferredFrameIndex)
            : undefined;
        const primary =
          preferred ??
          valid
            .slice()
            .sort((a, b) => b.sig.scrollHeight - a.sig.scrollHeight)[0] ??
          top!;

        const totalMutations = valid.reduce((sum, v) => sum + (v.sig.mutationCount || 0), 0);
        return {
          url: tabUrl || top?.sig.url || primary.sig.url,
          activeHeading: primary.sig.activeHeading || top?.sig.activeHeading || '',
          scrollHeight: primary.sig.scrollHeight,
          scrollTop: primary.sig.scrollTop,
          targetStateHash: primary.sig.targetStateHash || top?.sig.targetStateHash || '',
          mutationCount: totalMutations,
          activeElementTag: primary.sig.activeElementTag || 'BODY',
        };
      }
    } catch {
      // Fall through to CDP Runtime.evaluate
    }
  }

  try {
    const evalRes = await debuggerManager.sendCommand<{ result?: { value?: RawFrameSignature } }>(
      tabId,
      'Runtime.evaluate',
      {
        returnByValue: true,
        expression: `(${captureFrameSignatureScript.toString()})(${JSON.stringify(targetLabel)}, ${JSON.stringify(targetPaneId)})`,
      }
    );
    const sig = evalRes?.result?.value;
    if (sig && typeof sig === 'object') {
      return {
        url: tabUrl || sig.url || '',
        activeHeading: sig.activeHeading || '',
        scrollHeight: Number(sig.scrollHeight) || 0,
        scrollTop: Number(sig.scrollTop) || 0,
        targetStateHash: sig.targetStateHash || '',
        mutationCount: Number(sig.mutationCount) || 0,
        activeElementTag: sig.activeElementTag || 'BODY',
      };
    }
  } catch {
    // ignore
  }

  return {
    url: tabUrl,
    activeHeading: '',
    scrollHeight: 0,
    scrollTop: 0,
    targetStateHash: '',
    mutationCount: 0,
    activeElementTag: 'BODY',
  };
}
