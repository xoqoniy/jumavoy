import type { ContentScriptMessage, OverlayHighlightPayload } from '../shared/types';

/**
 * Lightweight, Shadow-DOM isolated target highlight ring overlay.
 * Programmatically injected only into tabs targeted by an active task.
 * Warm Terracotta (#C8553D) ring + Deep Charcoal (#1C1D20) label pill, zero emojis, zero CSS leakage.
 */
(function initJumavoyOverlay() {
  const HOST_ID = 'jumavoy-overlay-host';
  const GLOBAL_FLAG = '__jumavoyOverlayInitialized__';

  if ((window as unknown as Record<string, boolean>)[GLOBAL_FLAG]) {
    return;
  }
  (window as unknown as Record<string, boolean>)[GLOBAL_FLAG] = true;

  let fadeTimer: ReturnType<typeof setTimeout> | null = null;
  let boxEl: HTMLDivElement | null = null;
  let pillEl: HTMLDivElement | null = null;

  function ensureElements(): { box: HTMLDivElement; pill: HTMLDivElement } {
    if (boxEl && pillEl && document.getElementById(HOST_ID)) {
      return { box: boxEl, pill: pillEl };
    }

    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:2147483647;margin:0;padding:0;';

    const shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      .j-box {
        position: fixed;
        box-sizing: border-box;
        border: 2px solid #C8553D;
        background: rgba(200, 85, 61, 0.08);
        border-radius: 6px;
        pointer-events: none;
        opacity: 0;
        transition: opacity 140ms ease, transform 140ms ease;
        box-shadow: 0 0 0 2px rgba(247, 246, 242, 0.75);
      }
      .j-box.visible {
        opacity: 1;
      }
      .j-pill {
        position: fixed;
        background: #1C1D20;
        color: #FFFFFF;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 10px;
        font-weight: 500;
        line-height: 1;
        letter-spacing: 0.01em;
        padding: 4px 7px;
        border-radius: 4px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        pointer-events: none;
        white-space: nowrap;
        opacity: 0;
        transition: opacity 140ms ease;
      }
      .j-pill.visible {
        opacity: 1;
      }
    `;

    const box = document.createElement('div');
    box.className = 'j-box';

    const pill = document.createElement('div');
    pill.className = 'j-pill';

    shadow.appendChild(style);
    shadow.appendChild(box);
    shadow.appendChild(pill);
    (document.documentElement || document.body).appendChild(host);

    boxEl = box;
    pillEl = pill;
    return { box, pill };
  }

  function showHighlight(payload: OverlayHighlightPayload): void {
    const { box, pill } = ensureElements();
    const pad = 3;
    const x = Math.max(0, payload.rect.x - pad);
    const y = Math.max(0, payload.rect.y - pad);
    const w = Math.max(8, payload.rect.w + pad * 2);
    const h = Math.max(8, payload.rect.h + pad * 2);

    box.style.left = `${x}px`;
    box.style.top = `${y}px`;
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
    box.classList.add('visible');

    pill.textContent = payload.label;
    const pillTop = y >= 24 ? y - 22 : y + h + 6;
    const pillLeft = Math.max(4, Math.min(window.innerWidth - 180, x));
    pill.style.left = `${pillLeft}px`;
    pill.style.top = `${pillTop}px`;
    pill.classList.add('visible');

    if (fadeTimer) clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {
      box.classList.remove('visible');
      pill.classList.remove('visible');
    }, payload.durationMs ?? 750);
  }

  function clearHighlight(): void {
    if (fadeTimer) {
      clearTimeout(fadeTimer);
      fadeTimer = null;
    }
    if (boxEl) boxEl.classList.remove('visible');
    if (pillEl) pillEl.classList.remove('visible');
  }

  chrome.runtime.onMessage.addListener((message: ContentScriptMessage) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'OVERLAY_HIGHLIGHT') {
      showHighlight(message.payload);
    } else if (message.type === 'OVERLAY_CLEAR') {
      clearHighlight();
    }
  });
})();
