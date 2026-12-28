import type {
  FindOnPageMatch,
  FindOnPageResult,
  PageOutlineItem,
  ScrollContainerInfo,
  ScrollToArgs,
  ScrollToResult,
  SpatialElement,
  SpatialElementFlag,
  SpatialElementRole,
  SpatialRect,
} from '../../shared/types';

// ============================================================================
// Types & Pure Exported Helpers
// ============================================================================

export interface IframeSlotRect {
  src: string;
  name: string;
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FrameCollectedElement {
  frameIndex: number;
  frameId: string;
  frameUrl: string;
  syntheticBackendNodeId: number;
  role: SpatialElementRole;
  label: string;
  value?: string;
  parentContext?: string;
  flags: SpatialElementFlag[];
  rect: SpatialRect;
  isSensitive?: boolean;
  isIrreversibleHint?: boolean;
  scrollContainerId?: string;
}

export interface SingleFrameRawPayload {
  url: string;
  isTop: boolean;
  viewportWidth: number;
  viewportHeight: number;
  iframes: IframeSlotRect[];
  elements: Array<{
    localKey: string;
    role: SpatialElementRole;
    label: string;
    value?: string;
    parentContext?: string;
    flags: SpatialElementFlag[];
    rect: SpatialRect;
    isSensitive?: boolean;
    isIrreversibleHint?: boolean;
    scrollContainerId?: string;
  }>;
  scrollContainers: ScrollContainerInfo[];
  outline: PageOutlineItem[];
  viewportText: string;
}

export interface FrameBridgeCollection {
  elements: FrameCollectedElement[];
  scrollContainers: ScrollContainerInfo[];
  outline: PageOutlineItem[];
  viewportText: string;
  frameCount: number;
}

export interface ScrollDeltaOutcome {
  movedPx: number;
  scrollTop: number;
  maxScrollTop: number;
  boundaryReached?: 'top' | 'bottom';
  paneId?: string;
}

/**
 * Deterministic 32-bit FNV-1a hash mapped into a high non-colliding integer range
 * (2,000,000 .. 999,999,999) for cross-origin OOPIF synthetic backendNodeIds.
 */
export function computeSyntheticBackendNodeId(frameIndex: number, localKey: string): number {
  let hash = 0x811c9dc5;
  const input = `${frameIndex}:${localKey}`;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const positive = hash >>> 0;
  return 2_000_000 + (positive % 997_000_000);
}

/**
 * Maps a frame-local bounding box to top-level viewport CSS coordinates.
 */
export function mapIframeRectToViewport(
  localRect: SpatialRect,
  offset: { x: number; y: number }
): SpatialRect {
  const x = Math.round(localRect.x + offset.x);
  const y = Math.round(localRect.y + offset.y);
  const w = Math.round(localRect.w);
  const h = Math.round(localRect.h);
  return {
    x,
    y,
    w,
    h,
    cx: Math.round(x + w / 2),
    cy: Math.round(y + h / 2),
  };
}

/**
 * Matches child frame URLs against top-level <iframe> slots to compute viewport offsets.
 */
export function resolveFrameOffsets(
  topIframes: IframeSlotRect[],
  childFrames: Array<{ frameId: number; url: string }>
): Map<number, { x: number; y: number }> {
  const offsets = new Map<number, { x: number; y: number }>();
  const usedSlots = new Set<number>();

  const normalizeUrl = (raw: string): string => {
    try {
      const u = new URL(raw);
      return `${u.origin}${u.pathname}`;
    } catch {
      return raw.split('#')[0].split('?')[0];
    }
  };

  for (const child of childFrames) {
    const childNorm = normalizeUrl(child.url);
    let matchedIdx = -1;

    // 1. Exact URL match
    for (let i = 0; i < topIframes.length; i++) {
      if (usedSlots.has(i)) continue;
      if (topIframes[i].src && topIframes[i].src === child.url) {
        matchedIdx = i;
        break;
      }
    }

    // 2. Origin + pathname match
    if (matchedIdx === -1 && childNorm) {
      for (let i = 0; i < topIframes.length; i++) {
        if (usedSlots.has(i)) continue;
        if (topIframes[i].src && normalizeUrl(topIframes[i].src) === childNorm) {
          matchedIdx = i;
          break;
        }
      }
    }

    // 3. Same-origin fallback
    if (matchedIdx === -1) {
      let childOrigin = '';
      try {
        childOrigin = new URL(child.url).origin;
      } catch {
        childOrigin = '';
      }
      if (childOrigin) {
        for (let i = 0; i < topIframes.length; i++) {
          if (usedSlots.has(i)) continue;
          try {
            if (topIframes[i].src && new URL(topIframes[i].src).origin === childOrigin) {
              matchedIdx = i;
              break;
            }
          } catch {
            // ignore
          }
        }
      }
    }

    // 4. Positional fallback for the first unused visible iframe
    if (matchedIdx === -1) {
      for (let i = 0; i < topIframes.length; i++) {
        if (!usedSlots.has(i) && topIframes[i].w >= 80 && topIframes[i].h >= 60) {
          matchedIdx = i;
          break;
        }
      }
    }

    if (matchedIdx !== -1) {
      usedSlots.add(matchedIdx);
      offsets.set(child.frameId, {
        x: topIframes[matchedIdx].x,
        y: topIframes[matchedIdx].y,
      });
    } else {
      offsets.set(child.frameId, { x: 0, y: 0 });
    }
  }

  return offsets;
}

/**
 * Pure merger that combines per-frame execution results into a unified FrameBridgeCollection.
 */
export function mergeFrameResults(
  frameResults: Array<{ frameId: number; result?: SingleFrameRawPayload | null }>
): FrameBridgeCollection {
  const valid = frameResults.filter(
    (r): r is { frameId: number; result: SingleFrameRawPayload } => Boolean(r.result)
  );
  if (valid.length === 0) {
    return {
      elements: [],
      scrollContainers: [],
      outline: [],
      viewportText: '',
      frameCount: 0,
    };
  }

  const topEntry = valid.find((r) => r.frameId === 0 || r.result.isTop);
  const topIframes = topEntry?.result.iframes ?? [];
  const childEntries = valid.filter((r) => r !== topEntry);

  const offsets = resolveFrameOffsets(
    topIframes,
    childEntries.map((c) => ({ frameId: c.frameId, url: c.result.url }))
  );

  const elements: FrameCollectedElement[] = [];
  const scrollContainers: ScrollContainerInfo[] = [];
  const outline: PageOutlineItem[] = [];
  const seenOutline = new Set<string>();
  const proseChunks: string[] = [];
  const seenProse = new Set<string>();
  let paneCounter = 1;

  for (const entry of valid) {
    const isTop = entry === topEntry;
    const offset = isTop ? { x: 0, y: 0 } : (offsets.get(entry.frameId) ?? { x: 0, y: 0 });
    const frameTag = isTop ? undefined : `oopif-${entry.frameId}`;

    // Collect interactive elements from child/OOPIF frames (top-level elements come from CDP DOMSnapshot)
    if (!isTop) {
      for (const el of entry.result.elements) {
        elements.push({
          frameIndex: entry.frameId,
          frameId: frameTag!,
          frameUrl: entry.result.url,
          syntheticBackendNodeId: computeSyntheticBackendNodeId(entry.frameId, el.localKey),
          role: el.role,
          label: el.label,
          value: el.value,
          parentContext: el.parentContext,
          flags: el.flags,
          rect: mapIframeRectToViewport(el.rect, offset),
          isSensitive: el.isSensitive,
          isIrreversibleHint: el.isIrreversibleHint,
          scrollContainerId: el.scrollContainerId,
        });
      }
    }

    // Merge scroll containers with global pane IDs
    for (const sc of entry.result.scrollContainers) {
      scrollContainers.push({
        ...sc,
        paneId: sc.paneId || `S${paneCounter}`,
        frameId: frameTag,
        rect: {
          cx: Math.round(sc.rect.cx + offset.x),
          cy: Math.round(sc.rect.cy + offset.y),
          w: sc.rect.w,
          h: sc.rect.h,
        },
      });
      paneCounter++;
    }

    // Merge full-page outline headings
    for (const h of entry.result.outline) {
      const key = h.text.toLowerCase();
      if (!key || seenOutline.has(key)) continue;
      seenOutline.add(key);
      outline.push({
        level: h.level,
        text: h.text,
        y: Math.round(h.y + (isTop ? 0 : offset.y)),
        statusHint: h.statusHint,
      });
    }

    // Merge visible viewport prose
    if (entry.result.viewportText) {
      const norm = entry.result.viewportText.trim();
      if (norm && !seenProse.has(norm)) {
        seenProse.add(norm);
        proseChunks.push(norm);
      }
    }
  }

  // Sort scroll containers by largest scrollable area first
  scrollContainers.sort((a, b) => b.scrollHeight - a.scrollHeight);
  // Re-number S1..Sn cleanly if needed while keeping existing data-jumavoy-pane hints intact
  outline.sort((a, b) => a.y - b.y);

  return {
    elements,
    scrollContainers: scrollContainers.slice(0, 6),
    outline: outline.slice(0, 24),
    viewportText: proseChunks.join(' | ').slice(0, 1100),
    frameCount: valid.length,
  };
}

// ============================================================================
// Self-Contained In-Page Collector Script (Executed across all_frames: true)
// ============================================================================

function collectSingleFrameScript(): SingleFrameRawPayload {
  const cleanText = (raw: string | null | undefined, maxLen: number): string => {
    if (!raw) return '';
    const s = raw
      .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
      .replace(/<\/?PAGE_(?:STATE|DELTA)>/gi, '')
      .replace(/\s+/g, ' ')
      .replace(/"/g, "'")
      .trim();
    if (s.length <= maxLen) return s;
    return s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
  };

  const GENERIC_BTN_RE =
    /^(go\s*to\s*activity|apply(\s*now)?|easy\s*apply|continue|start|resume|select|open|view(\s*details)?|edit|next|launch|begin|details|learn\s*more|more\s*info|enroll|register|download|review|take\s*quiz|complete)$/i;
  const STATUS_BADGE_RE =
    /\b(completed|not\s*started|in\s*progress|locked|unlocked|pending|overdue|passed|failed|optional|required|done|active|upcoming|submitted|draft)\b/i;
  const IRREVERSIBLE_RE =
    /\b(submit|send|pay|purchase|place\s*order|checkout|confirm\s*order|delete|remove\s*account|apply\s*now|submit\s*application|post\s*comment|publish|wire\s*transfer)\b/i;
  const PRIMARY_RE =
    /\b(apply|easy\s*apply|next|continue|submit|save|search|sign\s*in|log\s*in|confirm|review|send|checkout|pay)\b/i;
  const SENSITIVE_RE =
    /password|passcode|pin\b|cvv|cvc|security\s*code|card\s*number|credit\s*card|ssn|social\s*security/i;

  const isVisible = (el: Element): boolean => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }
    if (parseFloat(style.opacity || '1') === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= 2 && rect.height >= 2;
  };

  // Traverse document + open Shadow DOMs iteratively
  const allElements: Element[] = [];
  const stack: Array<Document | ShadowRoot> = [document];
  let safetyLimit = 0;
  while (stack.length > 0 && safetyLimit < 5000) {
    const root = stack.pop()!;
    const children = root.querySelectorAll('*');
    for (let i = 0; i < children.length && safetyLimit < 5000; i++) {
      const el = children[i];
      allElements.push(el);
      safetyLimit++;
      if ((el as HTMLElement).shadowRoot) {
        stack.push((el as HTMLElement).shadowRoot!);
      }
    }
  }

  const vw = window.innerWidth || document.documentElement?.clientWidth || 1280;
  const vh = window.innerHeight || document.documentElement?.clientHeight || 800;
  const isTop = window.self === window.top;

  // 1. Collect iframe bounding boxes (for parent -> child offset mapping)
  const iframes: IframeSlotRect[] = [];
  for (const el of allElements) {
    if (el.tagName === 'IFRAME') {
      const r = el.getBoundingClientRect();
      if (r.width >= 20 && r.height >= 20) {
        iframes.push({
          src: el.getAttribute('src') || '',
          name: el.getAttribute('name') || '',
          id: el.id || '',
          x: Math.round(r.left),
          y: Math.round(r.top),
          w: Math.round(r.width),
          h: Math.round(r.height),
        });
      }
    }
  }

  // 2. Detect scrollable containers (overflow-y: auto|scroll|overlay with scrollHeight > clientHeight + 4)
  const scrollContainers: ScrollContainerInfo[] = [];
  const scrollPaneEls: Array<{ el: Element; paneId: string }> = [];
  let paneIdx = 1;

  for (const el of allElements) {
    if (el === document.documentElement || el === document.body) continue;
    const htmlEl = el as HTMLElement;
    if (htmlEl.scrollHeight <= htmlEl.clientHeight + 4) continue;
    if (htmlEl.clientHeight < 60 || htmlEl.clientWidth < 100) continue;
    const style = window.getComputedStyle(el);
    const oy = style.overflowY;
    if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') continue;
    if (style.display === 'none' || style.visibility === 'hidden') continue;

    const r = htmlEl.getBoundingClientRect();
    if (r.width < 100 || r.height < 60) continue;

    const paneId = htmlEl.getAttribute('data-jumavoy-pane') || `S${paneIdx++}`;
    try {
      htmlEl.setAttribute('data-jumavoy-pane', paneId);
    } catch {
      // ignore read-only attributes
    }
    const maxScrollTop = Math.max(0, htmlEl.scrollHeight - htmlEl.clientHeight);
    const scrollTop = Math.round(htmlEl.scrollTop);
    const scrollPercent = maxScrollTop > 0 ? Math.round((scrollTop / maxScrollTop) * 100) : 0;
    const tag = htmlEl.tagName.toLowerCase();
    const idHint = htmlEl.id ? `#${htmlEl.id}` : '';
    const roleHint = htmlEl.getAttribute('role') ? `[role=${htmlEl.getAttribute('role')}]` : '';
    const clsHint =
      !idHint && typeof htmlEl.className === 'string' && htmlEl.className.trim()
        ? `.${htmlEl.className.trim().split(/\s+/)[0].slice(0, 24)}`
        : '';

    scrollContainers.push({
      paneId,
      tag,
      selectorHint: `${tag}${idHint || clsHint || roleHint}`.slice(0, 36),
      rect: {
        cx: Math.round(r.left + r.width / 2),
        cy: Math.round(r.top + r.height / 2),
        w: Math.round(r.width),
        h: Math.round(r.height),
      },
      scrollTop,
      scrollHeight: Math.round(htmlEl.scrollHeight),
      clientHeight: Math.round(htmlEl.clientHeight),
      maxScrollTop: Math.round(maxScrollTop),
      scrollPercent,
    });
    scrollPaneEls.push({ el, paneId });
  }

  // 3. Full-Page Outline (H1-H3 + [role="heading"]) including offscreen y-offsets
  const outline: PageOutlineItem[] = [];
  const seenHeadings = new Set<string>();
  const docScrollY = window.scrollY || document.documentElement?.scrollTop || 0;

  for (const el of allElements) {
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();
    let level: 1 | 2 | 3 | null = null;
    if (tag === 'h1') level = 1;
    else if (tag === 'h2') level = 2;
    else if (tag === 'h3') level = 3;
    else if (role === 'heading') {
      const ariaLvl = parseInt(el.getAttribute('aria-level') || '2', 10);
      level = ariaLvl <= 1 ? 1 : ariaLvl === 2 ? 2 : 3;
    }
    if (!level) continue;
    if (!isVisible(el)) continue;

    const text = cleanText((el as HTMLElement).innerText || el.textContent, 54);
    if (!text || text.length < 2) continue;
    const key = text.toLowerCase();
    if (seenHeadings.has(key)) continue;
    seenHeadings.add(key);

    const r = el.getBoundingClientRect();
    let statusHint: string | undefined;
    const cardParent = el.closest('article, li, tr, section, [role="listitem"]');
    if (cardParent) {
      const badgeMatch = (cardParent.textContent || '').match(STATUS_BADGE_RE);
      if (badgeMatch) statusHint = cleanText(badgeMatch[1], 20);
    }

    outline.push({
      level,
      text,
      y: Math.round(r.top + docScrollY),
      statusHint,
    });
    if (outline.length >= 24) break;
  }

  // 4. Visible Viewport Prose Digest (non-button readable text currently on screen)
  const proseParts: string[] = [];
  const seenProse = new Set<string>();
  let proseChars = 0;
  const PROSE_TAGS = new Set([
    'p',
    'li',
    'span',
    'td',
    'th',
    'dd',
    'dt',
    'blockquote',
    'figcaption',
    'label',
    'legend',
    'h1',
    'h2',
    'h3',
    'h4',
  ]);

  for (const el of allElements) {
    if (proseChars >= 850) break;
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (!PROSE_TAGS.has(tag) && role !== 'status' && role !== 'alert') continue;
    // Skip elements inside nav/header/footer buttons to keep signal high
    if (el.closest('button, a, nav, script, style, noscript, svg')) continue;
    if (!isVisible(el)) continue;

    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;

    // Prefer leaf-ish text containers to avoid duplicating whole page wrappers
    if (el.children.length > 4 && tag === 'li') continue;
    const raw = (el as HTMLElement).innerText || el.textContent || '';
    const cleaned = cleanText(raw, 160);
    if (cleaned.length < 4) continue;
    const norm = cleaned.toLowerCase();
    if (seenProse.has(norm)) continue;

    // Avoid adding substrings of already captured text
    let isDup = false;
    for (const prev of seenProse) {
      if (prev.includes(norm) || norm.includes(prev)) {
        isDup = true;
        break;
      }
    }
    if (isDup) continue;

    seenProse.add(norm);
    proseParts.push(cleaned);
    proseChars += cleaned.length + 3;
  }

  // 5. Collect interactive controls inside child/OOPIF frames
  const elements: SingleFrameRawPayload['elements'] = [];
  if (!isTop) {
    const extractParentContext = (el: Element, ownLabel: string): string | undefined => {
      let cur: Element | null = el.parentElement;
      for (let depth = 0; depth < 5 && cur; depth++, cur = cur.parentElement) {
        const tag = cur.tagName.toLowerCase();
        const role = (cur.getAttribute('role') || '').toLowerCase();
        const cls = typeof cur.className === 'string' ? cur.className : '';
        const isSemanticCard =
          tag === 'article' ||
          tag === 'li' ||
          tag === 'tr' ||
          role === 'listitem' ||
          role === 'row' ||
          role === 'article' ||
          /card|item|row|module|lesson|activity|unit|tile/i.test(cls);

        if (!isSemanticCard) continue;

        const heading = cur.querySelector('h1, h2, h3, h4, [role="heading"], strong, .title');
        let titleText = heading ? cleanText(heading.textContent, 32) : '';
        if (!titleText) {
          const rawCard = cleanText(cur.textContent, 64);
          titleText = rawCard.replace(ownLabel, '').trim().slice(0, 32);
        }
        const statusMatch = (cur.textContent || '').match(STATUS_BADGE_RE);
        const statusText = statusMatch ? cleanText(statusMatch[1], 16) : '';

        if (titleText && statusText && !titleText.toLowerCase().includes(statusText.toLowerCase())) {
          return cleanText(`${titleText} · ${statusText}`, 44);
        }
        if (titleText) return cleanText(titleText, 44);
      }
      return undefined;
    };

    const findOwningPane = (el: Element): string | undefined => {
      for (const pane of scrollPaneEls) {
        if (pane.el.contains(el)) return pane.paneId;
      }
      return undefined;
    };

    let idx = 0;
    for (const el of allElements) {
      if (elements.length >= 60) break;
      const tag = el.tagName.toLowerCase();
      const roleAttr = (el.getAttribute('role') || '').toLowerCase();
      const inputType = (el.getAttribute('type') || '').toLowerCase();

      let role: SpatialElementRole | null = null;
      if (tag === 'button' || roleAttr === 'button') role = 'btn';
      else if (tag === 'a' && el.getAttribute('href')) role = 'link';
      else if (tag === 'input' && inputType === 'file') role = 'file';
      else if (tag === 'input' && inputType === 'checkbox') role = 'checkbox';
      else if (tag === 'input' && inputType === 'radio') role = 'radio';
      else if (tag === 'input' && inputType === 'search') role = 'search';
      else if (tag === 'input' && (inputType === 'submit' || inputType === 'button')) role = 'btn';
      else if (tag === 'input' && inputType !== 'hidden') role = 'input';
      else if (tag === 'textarea') role = 'textarea';
      else if (tag === 'select') role = 'select';
      else if (roleAttr === 'combobox') role = 'combobox';
      else if (roleAttr === 'checkbox') role = 'checkbox';
      else if (roleAttr === 'radio') role = 'radio';
      else if (roleAttr === 'switch') role = 'switch';
      else if (roleAttr === 'tab') role = 'tab';

      if (!role) continue;
      if (role !== 'file' && !isVisible(el)) continue;

      const r = el.getBoundingClientRect();
      if (role !== 'file' && (r.bottom < -80 || r.top > vh + 120)) continue;

      const label = cleanText(
        el.getAttribute('aria-label') ||
          el.getAttribute('placeholder') ||
          el.getAttribute('title') ||
          (el as HTMLElement).innerText ||
          el.textContent ||
          el.getAttribute('name'),
        56
      );
      if (!label && role !== 'input' && role !== 'textarea' && role !== 'select' && role !== 'file') {
        continue;
      }

      const isSensitive =
        (tag === 'input' && inputType === 'password') ||
        SENSITIVE_RE.test(label) ||
        SENSITIVE_RE.test(el.getAttribute('name') || '');

      let value: string | undefined;
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        const rawVal = (el as HTMLInputElement).value || '';
        value = isSensitive && rawVal ? '••••' : cleanText(rawVal, 48);
      }

      const flags: SpatialElementFlag[] = [];
      if (el.hasAttribute('required') || el.getAttribute('aria-required') === 'true') flags.push('req');
      if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') flags.push('dis');
      if ((el as HTMLInputElement).checked || el.getAttribute('aria-checked') === 'true') flags.push('chk');
      if (el.getAttribute('aria-selected') === 'true') flags.push('sel');
      if (role === 'btn' && (inputType === 'submit' || PRIMARY_RE.test(label))) flags.push('pri');

      const parentContext =
        (role === 'btn' || role === 'link') && GENERIC_BTN_RE.test(label)
          ? extractParentContext(el, label)
          : undefined;

      elements.push({
        localKey: `${tag}:${role}:${label}:${idx++}`,
        role,
        label,
        value,
        parentContext,
        flags,
        rect: {
          x: Math.round(r.left),
          y: Math.round(r.top),
          w: Math.round(Math.max(1, r.width)),
          h: Math.round(Math.max(1, r.height)),
          cx: Math.round(r.left + Math.max(1, r.width) / 2),
          cy: Math.round(r.top + Math.max(1, r.height) / 2),
        },
        isSensitive: isSensitive || undefined,
        isIrreversibleHint:
          ((role === 'btn' || role === 'link') && IRREVERSIBLE_RE.test(label)) || undefined,
        scrollContainerId: findOwningPane(el),
      });
    }
  }

  return {
    url: window.location.href,
    isTop,
    viewportWidth: vw,
    viewportHeight: vh,
    iframes,
    elements,
    scrollContainers,
    outline,
    viewportText: proseParts.join(' · ').slice(0, 950),
  };
}

// ============================================================================
// Public Chrome Scripting Bridge Functions
// ============================================================================

/**
 * Collects cross-origin iframe controls, inner scroll containers, whole-page outline,
 * and visible viewport prose across all frames of a tab.
 */
export async function collectAllFramesData(tabId: number): Promise<FrameBridgeCollection | null> {
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    return null;
  }
  try {
    const rawResults = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: collectSingleFrameScript,
    });
    if (!Array.isArray(rawResults) || rawResults.length === 0) {
      return null;
    }
    return mergeFrameResults(
      rawResults.map((r) => ({
        frameId: typeof r.frameId === 'number' ? r.frameId : 0,
        result: r.result as SingleFrameRawPayload | null | undefined,
      }))
    );
  } catch {
    return null;
  }
}

/**
 * Searches all text, headings, and interactive elements across all frames & Shadow DOMs.
 */
export async function findOnPageAcrossFrames(
  tabId: number,
  query: string,
  maxResults = 8,
  autoScroll = false
): Promise<FindOnPageResult> {
  const cleanQuery = query.trim();
  if (!cleanQuery || typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    return { query: cleanQuery, totalMatches: 0, matches: [], scrolledToFirst: false };
  }

  try {
    const rawResults = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      args: [cleanQuery, Math.max(1, Math.min(20, maxResults)), autoScroll],
      func: (q: string, limit: number, doScroll: boolean) => {
        const lowerQ = q.toLowerCase();
        const matches: Array<{
          text: string;
          snippet: string;
          y: number;
          paneId?: string;
          score: number;
        }> = [];
        let firstMatchEl: Element | null = null;
        let scrolled = false;

        const clean = (s: string, max: number) =>
          s.replace(/\s+/g, ' ').replace(/"/g, "'").trim().slice(0, max);

        // Traverse document + open Shadow DOMs
        const nodes: Element[] = [];
        const stack: Array<Document | ShadowRoot> = [document];
        let count = 0;
        while (stack.length > 0 && count < 6000) {
          const root = stack.pop()!;
          const list = root.querySelectorAll(
            'h1,h2,h3,h4,button,a,label,p,li,td,th,span,div,[role="button"],[role="link"],[role="heading"],[role="listitem"]'
          );
          for (let i = 0; i < list.length && count < 6000; i++) {
            nodes.push(list[i]);
            count++;
            if ((list[i] as HTMLElement).shadowRoot) {
              stack.push((list[i] as HTMLElement).shadowRoot!);
            }
          }
        }

        const seen = new Set<string>();
        const scrollY = window.scrollY || document.documentElement?.scrollTop || 0;

        for (const el of nodes) {
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;

          // Prefer leaf-ish or heading/interactive elements
          const tag = el.tagName.toLowerCase();
          const isInteractiveOrHeading =
            tag === 'h1' ||
            tag === 'h2' ||
            tag === 'h3' ||
            tag === 'button' ||
            tag === 'a' ||
            el.getAttribute('role') === 'button' ||
            el.getAttribute('role') === 'heading';
          if (!isInteractiveOrHeading && el.children.length > 3) continue;

          const rawText = (
            el.getAttribute('aria-label') ||
            (el as HTMLElement).innerText ||
            el.textContent ||
            ''
          ).trim();
          if (!rawText) continue;

          const lowerText = rawText.toLowerCase();
          const pos = lowerText.indexOf(lowerQ);
          if (pos === -1) continue;

          const text = clean(rawText, 72);
          const dedupKey = text.toLowerCase();
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);

          const start = Math.max(0, pos - 30);
          const snippet = clean(rawText.slice(start, start + 110), 110);
          const rect = el.getBoundingClientRect();
          const paneEl = el.closest('[data-jumavoy-pane]');
          const paneId = paneEl?.getAttribute('data-jumavoy-pane') || undefined;

          const score =
            (lowerText === lowerQ ? 100 : 50) +
            (isInteractiveOrHeading ? 25 : 0) +
            (rect.width > 0 && rect.height > 0 ? 10 : 0);

          if (!firstMatchEl) firstMatchEl = el;
          matches.push({
            text,
            snippet,
            y: Math.round(rect.top + scrollY),
            paneId,
            score,
          });
        }

        matches.sort((a, b) => b.score - a.score || a.y - b.y);

        if (doScroll && firstMatchEl) {
          // Scroll all scrollable ancestors + target into center view
          let anc: Element | null = firstMatchEl.parentElement;
          while (anc && anc !== document.documentElement) {
            const st = window.getComputedStyle(anc);
            if (
              (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') &&
              anc.scrollHeight > anc.clientHeight + 4
            ) {
              const targetR = firstMatchEl.getBoundingClientRect();
              const ancR = anc.getBoundingClientRect();
              const delta = targetR.top - ancR.top - ancR.height / 2 + targetR.height / 2;
              anc.scrollTop += delta;
            }
            anc = anc.parentElement;
          }
          try {
            firstMatchEl.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
            scrolled = true;
          } catch {
            // ignore
          }
        }

        return {
          total: matches.length,
          scrolled,
          matches: matches.slice(0, limit).map(({ text, snippet, y, paneId }) => ({
            text,
            snippet,
            y,
            paneId,
          })),
        };
      },
    });

    const allMatches: FindOnPageMatch[] = [];
    let totalMatches = 0;
    let scrolledToFirst = false;

    for (const r of rawResults ?? []) {
      const payload = r.result as
        | {
            total: number;
            scrolled: boolean;
            matches: Array<{ text: string; snippet: string; y: number; paneId?: string }>;
          }
        | undefined;
      if (!payload) continue;
      totalMatches += payload.total;
      if (payload.scrolled) scrolledToFirst = true;
      const fId = r.frameId && r.frameId > 0 ? `oopif-${r.frameId}` : undefined;
      for (const m of payload.matches) {
        allMatches.push({
          ...m,
          frameId: fId,
        });
      }
    }

    return {
      query: cleanQuery,
      totalMatches,
      matches: allMatches.slice(0, maxResults),
      scrolledToFirst,
    };
  } catch {
    return { query: cleanQuery, totalMatches: 0, matches: [], scrolledToFirst: false };
  }
}

/**
 * Programmatically scrolls an inner scrollable container or target text/element across all frames.
 */
export async function scrollToAcrossFrames(
  tabId: number,
  args: ScrollToArgs,
  targetElement?: SpatialElement
): Promise<ScrollToResult | null> {
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    return null;
  }

  try {
    const rawResults = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      args: [
        args.pane_id ?? '',
        args.text ?? targetElement?.label ?? '',
        args.position ?? '',
        typeof targetElement?.frameIndex === 'number' ? targetElement.frameIndex : -1,
      ],
      func: (
        paneId: string,
        targetText: string,
        position: string,
        preferredFrameIndex: number
      ): ScrollToResult | null => {
        const findBestScrollContainer = (): HTMLElement | null => {
          if (paneId) {
            const byAttr = document.querySelector(`[data-jumavoy-pane="${paneId}"]`);
            if (byAttr instanceof HTMLElement) return byAttr;
          }
          // Find largest visible inner scrollable container
          let best: HTMLElement | null = null;
          let bestArea = 0;
          const all = document.querySelectorAll('*');
          for (let i = 0; i < all.length && i < 4000; i++) {
            const el = all[i];
            if (el === document.documentElement || el === document.body) continue;
            if (!(el instanceof HTMLElement)) continue;
            if (el.scrollHeight <= el.clientHeight + 4) continue;
            if (el.clientHeight < 60 || el.clientWidth < 100) continue;
            const st = window.getComputedStyle(el);
            if (st.overflowY !== 'auto' && st.overflowY !== 'scroll' && st.overflowY !== 'overlay') {
              continue;
            }
            if (st.display === 'none' || st.visibility === 'hidden') continue;
            const area = el.clientWidth * el.clientHeight;
            if (area > bestArea) {
              bestArea = area;
              best = el;
            }
          }
          const root = (document.scrollingElement || document.documentElement) as HTMLElement | null;
          if (root && root.scrollHeight > root.clientHeight + 4) {
            if (!best || root.scrollHeight > best.scrollHeight) {
              return root;
            }
          }
          return best || root;
        };

        // Case 1: Scroll to matching text / element label
        if (targetText && !position) {
          const lower = targetText.trim().toLowerCase();
          const candidates = document.querySelectorAll(
            'h1,h2,h3,h4,button,a,label,p,li,span,div,[role="button"],[role="heading"],[role="listitem"]'
          );
          let matchEl: Element | null = null;
          for (let i = 0; i < candidates.length && i < 4000; i++) {
            const el = candidates[i];
            const st = window.getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden') continue;
            const txt = (
              el.getAttribute('aria-label') ||
              (el as HTMLElement).innerText ||
              el.textContent ||
              ''
            )
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
            if (!txt) continue;
            if (txt === lower || (txt.includes(lower) && el.children.length <= 3)) {
              matchEl = el;
              if (txt === lower) break;
            }
          }

          if (matchEl) {
            // Find deepest scrollable ancestor
            let scroller: HTMLElement | null = null;
            let anc: Element | null = matchEl.parentElement;
            while (anc && anc !== document.documentElement) {
              const st = window.getComputedStyle(anc);
              if (
                anc instanceof HTMLElement &&
                (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') &&
                anc.scrollHeight > anc.clientHeight + 4
              ) {
                scroller = anc;
                break;
              }
              anc = anc.parentElement;
            }
            if (!scroller) {
              scroller = (document.scrollingElement || document.documentElement) as HTMLElement;
            }

            const beforeTop = Math.round(scroller.scrollTop);
            if (scroller !== document.scrollingElement && scroller !== document.documentElement) {
              const targetR = matchEl.getBoundingClientRect();
              const scrollerR = scroller.getBoundingClientRect();
              scroller.scrollTop += targetR.top - scrollerR.top - scrollerR.height / 2 + targetR.height / 2;
            }
            try {
              matchEl.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
            } catch {
              // ignore
            }
            const afterTop = Math.round(scroller.scrollTop);
            const maxScrollTop = Math.max(0, Math.round(scroller.scrollHeight - scroller.clientHeight));
            const movedPx = afterTop - beforeTop;

            return {
              success: true,
              paneId: scroller.getAttribute('data-jumavoy-pane') || undefined,
              movedPx,
              scrollTop: afterTop,
              maxScrollTop,
              message: `Scrolled to "${targetText.slice(0, 40)}" (moved ${movedPx}px, scrollTop=${afterTop}/${maxScrollTop}px).`,
            };
          }
          // Not found in this frame
          if (preferredFrameIndex >= 0 || window.self !== window.top) {
            return null;
          }
        }

        // Case 2: Scroll a pane (or best scrollable container) to top/middle/bottom/next_page/prev_page
        const container = findBestScrollContainer();
        if (!container || container.scrollHeight <= container.clientHeight + 4) {
          return null;
        }

        const beforeTop = Math.round(container.scrollTop);
        const maxScrollTop = Math.max(0, Math.round(container.scrollHeight - container.clientHeight));
        const pageStep = Math.max(200, Math.round(container.clientHeight * 0.82));

        let nextTop = beforeTop;
        switch (position) {
          case 'top':
            nextTop = 0;
            break;
          case 'middle':
            nextTop = Math.round(maxScrollTop / 2);
            break;
          case 'bottom':
            nextTop = maxScrollTop;
            break;
          case 'prev_page':
            nextTop = Math.max(0, beforeTop - pageStep);
            break;
          case 'next_page':
          default:
            nextTop = Math.min(maxScrollTop, beforeTop + pageStep);
            break;
        }

        container.scrollTop = nextTop;
        const afterTop = Math.round(container.scrollTop);
        const movedPx = afterTop - beforeTop;
        let boundaryReached: 'top' | 'bottom' | undefined;
        if (movedPx === 0) {
          boundaryReached = afterTop <= 2 ? 'top' : afterTop >= maxScrollTop - 2 ? 'bottom' : undefined;
        }

        return {
          success: true,
          paneId: container.getAttribute('data-jumavoy-pane') || paneId || undefined,
          movedPx,
          scrollTop: afterTop,
          maxScrollTop,
          boundaryReached,
          message:
            movedPx === 0 && boundaryReached
              ? `SCROLL_BOUNDARY_REACHED (${boundaryReached}, 0px moved at ${afterTop}/${maxScrollTop}px).`
              : `Scrolled ${position || 'next_page'} by ${movedPx}px (${afterTop}/${maxScrollTop}px).`,
        };
      },
    });

    // Prefer the first successful frame result (or matching preferred frame)
    for (const r of rawResults ?? []) {
      const val = r.result as ScrollToResult | null | undefined;
      if (val && val.success) {
        if (typeof targetElement?.frameIndex === 'number' && r.frameId !== targetElement.frameIndex) {
          continue;
        }
        return val;
      }
    }
    for (const r of rawResults ?? []) {
      const val = r.result as ScrollToResult | null | undefined;
      if (val && val.success) return val;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Scrolls the deepest scrollable container at (cx, cy) (or largest scrollable pane if window is locked)
 * by deltaY pixels and returns measured movement + boundary state.
 */
export async function scrollContainerByDelta(
  tabId: number,
  deltaY: number,
  targetCoords?: { cx: number; cy: number },
  frameIndex?: number
): Promise<ScrollDeltaOutcome | null> {
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    return null;
  }

  try {
    const target: chrome.scripting.InjectionTarget =
      typeof frameIndex === 'number' && frameIndex >= 0
        ? { tabId, frameIds: [frameIndex] }
        : { tabId, allFrames: true };

    const rawResults = await chrome.scripting.executeScript({
      target,
      args: [deltaY, targetCoords?.cx ?? -1, targetCoords?.cy ?? -1],
      func: (dy: number, cx: number, cy: number): ScrollDeltaOutcome | null => {
        const isScrollable = (el: Element): el is HTMLElement => {
          if (!(el instanceof HTMLElement)) return false;
          if (el.scrollHeight <= el.clientHeight + 4) return false;
          if (el === document.scrollingElement || el === document.documentElement || el === document.body) {
            return true;
          }
          const st = window.getComputedStyle(el);
          return (
            (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') &&
            st.display !== 'none' &&
            st.visibility !== 'hidden'
          );
        };

        let container: HTMLElement | null = null;

        // 1. Hit-test deepest scrollable container at (cx, cy)
        if (cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight) {
          let cur: Element | null = document.elementFromPoint(cx, cy);
          while (cur) {
            if (isScrollable(cur)) {
              container = cur;
              break;
            }
            cur = cur.parentElement;
          }
        }

        // 2. Fallback: largest visible inner scrollable container if window isn't scrollable
        if (!container) {
          const root = (document.scrollingElement || document.documentElement) as HTMLElement | null;
          let bestInner: HTMLElement | null = null;
          let bestArea = 0;
          const all = document.querySelectorAll('*');
          for (let i = 0; i < all.length && i < 4000; i++) {
            const el = all[i];
            if (el === document.documentElement || el === document.body) continue;
            if (!isScrollable(el)) continue;
            if (el.clientHeight < 60 || el.clientWidth < 100) continue;
            const area = el.clientWidth * el.clientHeight;
            if (area > bestArea) {
              bestArea = area;
              bestInner = el;
            }
          }
          if (root && root.scrollHeight > root.clientHeight + 4) {
            container = bestInner && bestInner.scrollHeight > root.scrollHeight ? bestInner : root;
          } else {
            container = bestInner;
          }
        }

        if (!container) return null;

        const beforeTop = Math.round(container.scrollTop);
        const maxScrollTop = Math.max(0, Math.round(container.scrollHeight - container.clientHeight));
        container.scrollTop = Math.max(0, Math.min(maxScrollTop, beforeTop + dy));
        const afterTop = Math.round(container.scrollTop);
        const movedPx = afterTop - beforeTop;

        let boundaryReached: 'top' | 'bottom' | undefined;
        if (movedPx === 0) {
          if (dy > 0 && afterTop >= maxScrollTop - 2) boundaryReached = 'bottom';
          else if (dy < 0 && afterTop <= 2) boundaryReached = 'top';
        }

        return {
          movedPx,
          scrollTop: afterTop,
          maxScrollTop,
          boundaryReached,
          paneId: container.getAttribute('data-jumavoy-pane') || undefined,
        };
      },
    });

    // Prefer a frame that actually moved; otherwise return the first scrollable container outcome
    let fallbackOutcome: ScrollDeltaOutcome | null = null;
    for (const r of rawResults ?? []) {
      const val = r.result as ScrollDeltaOutcome | null | undefined;
      if (!val) continue;
      if (val.movedPx !== 0) return val;
      if (!fallbackOutcome) fallbackOutcome = val;
    }
    return fallbackOutcome;
  } catch {
    return null;
  }
}

/**
 * Fallback in-frame DOM .click() + pointer/mouse events when an element is inside an OOPIF,
 * occluded by a sticky header, or stuck at negative coordinates.
 */
export async function fallbackDomClickInFrame(
  tabId: number,
  target: {
    label: string;
    role?: string;
    cx: number;
    cy: number;
    frameIndex?: number;
    parentContext?: string;
  }
): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    return false;
  }

  try {
    const injectionTarget: chrome.scripting.InjectionTarget =
      typeof target.frameIndex === 'number' && target.frameIndex >= 0
        ? { tabId, frameIds: [target.frameIndex] }
        : { tabId, allFrames: true };

    const rawResults = await chrome.scripting.executeScript({
      target: injectionTarget,
      args: [target.label, target.parentContext ?? '', target.cx, target.cy],
      func: (label: string, parentCtx: string, cx: number, cy: number): boolean => {
        const lowerLabel = label.trim().toLowerCase();
        const lowerCtx = parentCtx.trim().toLowerCase().split('·')[0]?.trim() || '';

        const candidates = Array.from(
          document.querySelectorAll(
            'button, a, input, select, textarea, [role="button"], [role="link"], [role="tab"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"]'
          )
        );

        let best: HTMLElement | null = null;
        let bestScore = -1;

        for (const el of candidates) {
          if (!(el instanceof HTMLElement)) continue;
          const st = window.getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden') continue;

          const txt = (
            el.getAttribute('aria-label') ||
            el.innerText ||
            el.textContent ||
            el.getAttribute('title') ||
            ''
          )
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();

          if (!txt) continue;
          let score = 0;
          if (txt === lowerLabel) score += 100;
          else if (lowerLabel && txt.includes(lowerLabel)) score += 60;
          else continue;

          if (lowerCtx) {
            const card = el.closest('article, li, tr, section, [role="listitem"], [role="row"]');
            if (card && (card.textContent || '').toLowerCase().includes(lowerCtx)) {
              score += 50;
            }
          }

          const r = el.getBoundingClientRect();
          const dist = Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy);
          score -= Math.min(40, dist / 25);

          if (score > bestScore) {
            bestScore = score;
            best = el;
          }
        }

        if (!best) return false;

        // Scroll all scrollable ancestors into view
        let anc: Element | null = best.parentElement;
        while (anc && anc !== document.documentElement) {
          const st = window.getComputedStyle(anc);
          if (
            anc instanceof HTMLElement &&
            (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') &&
            anc.scrollHeight > anc.clientHeight + 4
          ) {
            const br = best.getBoundingClientRect();
            const ar = anc.getBoundingClientRect();
            anc.scrollTop += br.top - ar.top - ar.height / 2 + br.height / 2;
          }
          anc = anc.parentElement;
        }
        try {
          best.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        } catch {
          // ignore
        }

        const r = best.getBoundingClientRect();
        const evOpts = {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: Math.round(r.left + r.width / 2),
          clientY: Math.round(r.top + r.height / 2),
          button: 0,
        };
        try {
          best.dispatchEvent(new PointerEvent('pointerdown', evOpts));
        } catch {
          // PointerEvent may not exist in older environments
        }
        best.dispatchEvent(new MouseEvent('mousedown', evOpts));
        try {
          best.dispatchEvent(new PointerEvent('pointerup', evOpts));
        } catch {
          // ignore
        }
        best.dispatchEvent(new MouseEvent('mouseup', evOpts));
        best.click();
        return true;
      },
    });

    return (rawResults ?? []).some((r) => r.result === true);
  } catch {
    return false;
  }
}
