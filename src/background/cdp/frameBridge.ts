import type {
  FindOnPageMatch,
  FindOnPageResult,
  MatchVisibilityStatus,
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
  inShadowDom?: boolean;
  role: SpatialElementRole;
  label: string;
  value?: string;
  parentContext?: string;
  flags: SpatialElementFlag[];
  rect: SpatialRect;
  isSensitive?: boolean;
  sensitiveKind?: SpatialElement['sensitiveKind'];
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
    inShadowDom?: boolean;
    role: SpatialElementRole;
    label: string;
    value?: string;
    parentContext?: string;
    flags: SpatialElementFlag[];
    rect: SpatialRect;
    isSensitive?: boolean;
    sensitiveKind?: SpatialElement['sensitiveKind'];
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

const MATCH_VISIBILITY_RANK: Record<MatchVisibilityStatus, number> = {
  visible: 0,
  offscreen: 1,
  disabled: 2,
  hidden: 3,
};

/**
 * Filters non-actionable (hidden, disabled, completed) duplicate matches by default
 * and ranks remaining matches: visible > offscreen > disabled > hidden, breaking ties
 * by smaller distanceFromActive (fixes R2).
 */
export function rankAndFilterFindMatches(
  matches: FindOnPageMatch[],
  opts?: { includeHidden?: boolean; maxResults?: number }
): FindOnPageMatch[] {
  const includeHidden = Boolean(opts?.includeHidden);

  const filtered = includeHidden
    ? matches.slice()
    : matches.filter((m) => {
        if (m.visibility === 'hidden' || m.visibility === 'disabled') return false;
        if (m.isDisabled === true) return false;
        if (m.isCompleted === true) return false;
        return true;
      });

  filtered.sort((a, b) => {
    const visA = MATCH_VISIBILITY_RANK[a.visibility ?? (a.inViewport === false ? 'offscreen' : 'visible')];
    const visB = MATCH_VISIBILITY_RANK[b.visibility ?? (b.inViewport === false ? 'offscreen' : 'visible')];
    if (visA !== visB) return visA - visB;

    const disA = a.isDisabled ? 1 : 0;
    const disB = b.isDisabled ? 1 : 0;
    if (disA !== disB) return disA - disB;

    const compA = a.isCompleted ? 1 : 0;
    const compB = b.isCompleted ? 1 : 0;
    if (compA !== compB) return compA - compB;

    const distA = typeof a.distanceFromActive === 'number' ? a.distanceFromActive : Number.MAX_SAFE_INTEGER;
    const distB = typeof b.distanceFromActive === 'number' ? b.distanceFromActive : Number.MAX_SAFE_INTEGER;
    if (distA !== distB) return distA - distB;

    const vpA = a.inViewport ? 0 : 1;
    const vpB = b.inViewport ? 0 : 1;
    if (vpA !== vpB) return vpA - vpB;

    return a.y - b.y;
  });

  if (typeof opts?.maxResults === 'number' && opts.maxResults > 0) {
    return filtered.slice(0, opts.maxResults);
  }
  return filtered;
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

    // Collect interactive elements from child/OOPIF frames (and open Shadow DOMs in top frame)
    for (const el of entry.result.elements) {
      if (isTop && !el.inShadowDom) continue;
      elements.push({
        frameIndex: isTop ? 0 : entry.frameId,
        frameId: frameTag ?? 'top-shadow',
        frameUrl: entry.result.url,
        syntheticBackendNodeId: computeSyntheticBackendNodeId(
          isTop ? 0 : entry.frameId,
          el.localKey
        ),
        inShadowDom: el.inShadowDom || undefined,
        role: el.role,
        label: el.label,
        value: el.value,
        parentContext: el.parentContext,
        flags: el.flags,
        rect: isTop ? el.rect : mapIframeRectToViewport(el.rect, offset),
        isSensitive: el.isSensitive,
        sensitiveKind: el.sensitiveKind,
        isIrreversibleHint: el.isIrreversibleHint,
        scrollContainerId: el.scrollContainerId,
      });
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
  const PASSWORD_RE = /password|passcode|\bpin\b|secret\s*key/i;
  const CARD_NUMBER_RE = /card\s*num(?:ber)?|credit\s*card|debit\s*card|card\s*no\b|\bpan\b|cc[-_\s]?num/i;
  const CVV_RE = /\bcvv\b|\bcvc\b|\bcid\b|security\s*code|card\s*code|cc[-_\s]?csc/i;
  const IBAN_RE = /\biban\b|routing\s*num(?:ber)?|bank\s*account|account\s*num(?:ber)?|\bswift\b|\bbic\b/i;
  const NATIONAL_ID_RE =
    /\bssn\b|social\s*security|passport|national\s*id|tax\s*id|\btin\b|\bein\b|\bnin\b|pesel|aadhaar|driver'?s?\s*licen[cs]e|id\s*num(?:ber)?/i;

  const detectSensitive = (
    el: Element,
    tag: string,
    inputType: string,
    label: string
  ): { isSensitive: boolean; sensitiveKind?: SpatialElement['sensitiveKind'] } => {
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    const combined = `${label} ${el.getAttribute('name') || ''} ${el.id || ''} ${el.getAttribute('placeholder') || ''}`;
    if (tag === 'input' && inputType === 'password') {
      return { isSensitive: true, sensitiveKind: 'password' };
    }
    if (/current-password|new-password/.test(ac)) {
      return { isSensitive: true, sensitiveKind: 'password' };
    }
    if (/cc-csc/.test(ac) || CVV_RE.test(combined)) {
      return { isSensitive: true, sensitiveKind: 'cvv' };
    }
    if (/cc-number|cc-exp/.test(ac) || CARD_NUMBER_RE.test(combined)) {
      return { isSensitive: true, sensitiveKind: 'card_number' };
    }
    if (IBAN_RE.test(combined)) {
      return { isSensitive: true, sensitiveKind: 'iban' };
    }
    if (NATIONAL_ID_RE.test(combined)) {
      return { isSensitive: true, sensitiveKind: 'national_id' };
    }
    if (PASSWORD_RE.test(combined)) {
      return { isSensitive: true, sensitiveKind: 'password' };
    }
    return { isSensitive: false };
  };

  const synthesizeIconLabel = (el: Element): string => {
    const labelledBy = el.getAttribute('aria-labelledby');
    let labelledByText = '';
    if (labelledBy) {
      const root = el.getRootNode() as Document | ShadowRoot;
      labelledByText = labelledBy
        .trim()
        .split(/\s+/)
        .map((id) => root.getElementById?.(id)?.textContent?.trim() || '')
        .filter(Boolean)
        .join(' ');
    }
    const svgTitle = el.querySelector('svg title')?.textContent?.trim() || '';
    const imgAlt = el.querySelector('img[alt]')?.getAttribute('alt')?.trim() || '';
    const direct =
      el.getAttribute('aria-label') ||
      labelledByText ||
      el.getAttribute('title') ||
      svgTitle ||
      imgAlt ||
      el.getAttribute('data-testid') ||
      el.getAttribute('data-test') ||
      el.getAttribute('data-action') ||
      el.getAttribute('name') ||
      el.id;
    if (direct && direct.trim()) {
      const cleaned = cleanText(direct, 48);
      if (cleaned) return cleaned;
    }
    const clsParts: string[] = [];
    if (typeof el.className === 'string' && el.className) clsParts.push(el.className);
    const iconChild = el.querySelector('svg, i, span');
    if (iconChild) {
      const c =
        typeof (iconChild as HTMLElement).className === 'string'
          ? (iconChild as HTMLElement).className
          : iconChild.getAttribute('class') || '';
      if (c) clsParts.push(c);
    }
    const tokens = clsParts.join(' ').split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      const m = tok.match(/^(?:icon|fa|fas|far|fab|bi|lucide|mdi|ri|ti|feather|heroicon|btn)[-_]+([a-z0-9-]+)$/i);
      if (m && m[1] && m[1].length >= 2 && !/^(sm|md|lg|xl|xs|primary|secondary|ghost|default|active|disabled|button|btn)$/i.test(m[1])) {
        return cleanText(m[1].toLowerCase(), 32);
      }
    }
    return 'icon-button';
  };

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

  // 5. Collect interactive & acting-clickable controls inside child/OOPIF frames AND open Shadow DOMs
  const elements: SingleFrameRawPayload['elements'] = [];
  const collectedDomEls: Element[] = [];
  const STRUCTURAL_SKIP = new Set([
    'html',
    'body',
    'main',
    'form',
    'header',
    'footer',
    'nav',
    'aside',
    'ul',
    'ol',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'script',
    'style',
    'noscript',
  ]);

  const extractParentContext = (
    el: Element,
    ownLabel: string,
    opts?: { allowGenericDiv?: boolean; excludedAncestors?: Set<Element> }
  ): string | undefined => {
    const allowGenericDiv = Boolean(opts?.allowGenericDiv);
    const excluded = opts?.excludedAncestors;
    const lowerOwn = ownLabel.trim().toLowerCase();
    let cur: Element | null = el.parentElement;
    for (let depth = 0; depth < 5 && cur; depth++, cur = cur.parentElement) {
      if (excluded?.has(cur)) break;
      const tag = cur.tagName.toLowerCase();
      if (tag === 'body' || tag === 'html' || tag === 'main') break;
      const role = (cur.getAttribute('role') || '').toLowerCase();
      const cls = typeof cur.className === 'string' ? cur.className : '';
      const isSemanticCard =
        tag === 'article' ||
        tag === 'li' ||
        tag === 'tr' ||
        tag === 'section' ||
        role === 'listitem' ||
        role === 'row' ||
        role === 'article' ||
        /card|item|row|module|lesson|activity|unit|tile|box|shop-box|product|panel|cell|listing|offer/i.test(cls) ||
        (allowGenericDiv && (tag === 'div' || tag === 'td' || tag === 'figure' || tag === 'fieldset'));

      if (!isSemanticCard) continue;

      const heading = cur.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"], strong, .title, .name');
      let titleText = heading ? cleanText(heading.textContent, 34) : '';
      if (titleText.toLowerCase() === lowerOwn) titleText = '';
      if (!titleText) {
        const rawCard = cleanText(cur.textContent, 64);
        titleText = rawCard.replace(ownLabel, '').trim().slice(0, 34);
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
    if (elements.length >= 80) break;
    const inShadowDom = el.getRootNode() instanceof ShadowRoot;
    // In top frame, only collect open Shadow DOM elements here (light DOM comes from CDP DOMSnapshot)
    if (isTop && !inShadowDom) continue;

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
    else if (!STRUCTURAL_SKIP.has(tag)) {
      // Acting-clickable detection: cursor: pointer, inline onclick, or tabindex >= 0
      const st = window.getComputedStyle(el);
      const tabIdxAttr = el.getAttribute('tabindex');
      const tabIdx = tabIdxAttr !== null ? parseInt(tabIdxAttr, 10) : Number.NaN;
      const actsClickable =
        st.cursor === 'pointer' ||
        el.hasAttribute('onclick') ||
        typeof (el as HTMLElement).onclick === 'function' ||
        (Number.isFinite(tabIdx) && tabIdx >= 0);
      if (actsClickable) {
        role = 'btn';
      }
    }

    if (!role) continue;

    let targetRectEl: Element = el;
    let boundLabelText = '';
    if (role === 'radio' || role === 'checkbox') {
      if (!isVisible(el)) {
        const idAttr = el.getAttribute('id');
        const root = el.getRootNode() as Document | ShadowRoot;
        const associatedLabel =
          el.closest('label') ||
          (idAttr ? root.querySelector(`label[for="${CSS.escape(idAttr)}"]`) : null);
        if (associatedLabel && isVisible(associatedLabel)) {
          targetRectEl = associatedLabel;
          boundLabelText = cleanText(
            (associatedLabel as HTMLElement).innerText || associatedLabel.textContent,
            56
          );
        } else {
          continue;
        }
      }
    } else if (role !== 'file' && !isVisible(el)) {
      continue;
    }

    const r = targetRectEl.getBoundingClientRect();
    if (role !== 'file' && (r.bottom < -80 || r.top > vh + 120)) continue;

    let label = cleanText(
      el.getAttribute('aria-label') ||
        boundLabelText ||
        el.getAttribute('placeholder') ||
        el.getAttribute('title') ||
        (el as HTMLElement).innerText ||
        el.textContent ||
        el.getAttribute('name'),
      56
    );
    if (!label && role === 'btn') {
      label = synthesizeIconLabel(el);
    }
    if (!label && role !== 'input' && role !== 'textarea' && role !== 'select' && role !== 'file') {
      continue;
    }

    const sensitiveInfo = detectSensitive(el, tag, inputType, label);
    const isSensitive = sensitiveInfo.isSensitive;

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
      inShadowDom: inShadowDom || undefined,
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
      sensitiveKind: sensitiveInfo.sensitiveKind || undefined,
      isIrreversibleHint:
        ((role === 'btn' || role === 'link') && IRREVERSIBLE_RE.test(label)) || undefined,
      scrollContainerId: findOwningPane(el),
    });
    collectedDomEls.push(el);
  }

  // Duplicate disambiguation pass inside this frame (handles <div class="shop-box"> & plain <div> cards)
  const dupGroups = new Map<string, number[]>();
  for (let i = 0; i < elements.length; i++) {
    const key = `${elements[i].role}:${elements[i].label.trim().toLowerCase()}`;
    const arr = dupGroups.get(key);
    if (arr) arr.push(i);
    else dupGroups.set(key, [i]);
  }
  for (const indices of dupGroups.values()) {
    if (indices.length < 2) continue;
    const ancCounts = new Map<Element, number>();
    for (const i of indices) {
      let cur = collectedDomEls[i]?.parentElement;
      let depth = 0;
      while (cur && depth < 10) {
        ancCounts.set(cur, (ancCounts.get(cur) ?? 0) + 1);
        cur = cur.parentElement;
        depth++;
      }
    }
    const shared = new Set<Element>();
    for (const [anc, cnt] of ancCounts.entries()) {
      if (cnt > 1) shared.add(anc);
    }
    for (const i of indices) {
      if (!elements[i].parentContext) {
        elements[i].parentContext = extractParentContext(collectedDomEls[i], elements[i].label, {
          allowGenericDiv: true,
          excludedAncestors: shared,
        });
      }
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
 * Searches all text, headings, and interactive elements across all frames & Shadow DOMs
 * using Unicode-normalized matching and visibility-ranked filtering (fixes R2 & R5).
 */
export async function findOnPageAcrossFrames(
  tabId: number,
  query: string,
  maxResults = 8,
  autoScroll = false,
  includeHidden = false
): Promise<FindOnPageResult> {
  const cleanQuery = query.trim();
  if (!cleanQuery || typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    return { query: cleanQuery, totalMatches: 0, matches: [], scrolledToFirst: false };
  }

  try {
    const rawResults = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      args: [cleanQuery, Math.max(1, Math.min(25, maxResults * 3)), autoScroll],
      func: (q: string, limit: number, doScroll: boolean) => {
        const normText = (raw: string): string =>
          raw
            .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
            .replace(/[\u2018\u2019\u201B\u02BC\u2032`´]/g, "'")
            .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
            .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
            .replace(/[\u00A0\u2007\u202F]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();

        const normQ = normText(q);
        const matches: Array<{
          text: string;
          snippet: string;
          y: number;
          paneId?: string;
          visibility: 'visible' | 'offscreen' | 'hidden' | 'disabled';
          inViewport: boolean;
          distanceFromActive: number;
          isDisabled: boolean;
          isCompleted: boolean;
          score: number;
        }> = [];
        let bestActionableEl: Element | null = null;
        let bestActionableScore = -Infinity;
        let scrolled = false;

        const clean = (s: string, max: number) =>
          s.replace(/\s+/g, ' ').replace(/"/g, "'").trim().slice(0, max);

        const vw = window.innerWidth || document.documentElement?.clientWidth || 1280;
        const vh = window.innerHeight || document.documentElement?.clientHeight || 800;
        const activeCenterY = vh / 2;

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
          const tag = el.tagName.toLowerCase();
          const isInteractiveOrHeading =
            tag === 'h1' ||
            tag === 'h2' ||
            tag === 'h3' ||
            tag === 'button' ||
            tag === 'a' ||
            el.getAttribute('role') === 'button' ||
            el.getAttribute('role') === 'link' ||
            el.getAttribute('role') === 'heading';
          if (!isInteractiveOrHeading && el.children.length > 3) continue;

          const rawText = (
            el.getAttribute('aria-label') ||
            (el as HTMLElement).innerText ||
            el.textContent ||
            ''
          ).trim();
          if (!rawText) continue;

          const normRaw = normText(rawText);
          const pos = normRaw.indexOf(normQ);
          if (pos === -1) continue;

          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          const isCssHidden =
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            style.visibility === 'collapse' ||
            parseFloat(style.opacity || '1') === 0 ||
            rect.width < 2 ||
            rect.height < 2 ||
            Boolean(el.closest('[hidden], [aria-hidden="true"]'));

          const isDisabled =
            el.hasAttribute('disabled') ||
            el.getAttribute('aria-disabled') === 'true' ||
            /\bdisabled\b/i.test(typeof el.className === 'string' ? el.className : '');

          const isCompleted =
            el.getAttribute('data-completed') === 'true' ||
            el.getAttribute('aria-pressed') === 'true' ||
            /\b(completed|is-complete|done)\b/i.test(typeof el.className === 'string' ? el.className : '');

          const inViewport =
            !isCssHidden &&
            rect.bottom >= 0 &&
            rect.top <= vh &&
            rect.right >= 0 &&
            rect.left <= vw;

          const visibility: 'visible' | 'offscreen' | 'hidden' | 'disabled' = isCssHidden
            ? 'hidden'
            : isDisabled
              ? 'disabled'
              : inViewport
                ? 'visible'
                : 'offscreen';

          const text = clean(rawText, 72);
          const yRounded = Math.round(rect.top + scrollY);
          // Dedup only identical matches at essentially the same position & visibility
          const dedupKey = `${normText(text)}:${visibility}:${Math.round(yRounded / 20)}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);

          const start = Math.max(0, pos - 30);
          const snippet = clean(rawText.slice(start, start + 110), 110);
          const paneEl = el.closest('[data-jumavoy-pane]');
          const paneId = paneEl?.getAttribute('data-jumavoy-pane') || undefined;
          const distanceFromActive = Math.round(
            Math.abs((rect.top + rect.height / 2) - activeCenterY)
          );

          const score =
            (visibility === 'visible' ? 200 : visibility === 'offscreen' ? 120 : visibility === 'disabled' ? 20 : 0) +
            (normRaw === normQ ? 100 : 50) +
            (isInteractiveOrHeading ? 25 : 0) -
            (isCompleted ? 60 : 0) -
            Math.min(50, Math.round(distanceFromActive / 50));

          if (visibility !== 'hidden' && visibility !== 'disabled' && !isCompleted && score > bestActionableScore) {
            bestActionableScore = score;
            bestActionableEl = el;
          }

          matches.push({
            text,
            snippet,
            y: yRounded,
            paneId,
            visibility,
            inViewport,
            distanceFromActive,
            isDisabled,
            isCompleted,
            score,
          });
        }

        matches.sort((a, b) => b.score - a.score || a.distanceFromActive - b.distanceFromActive);

        if (doScroll && bestActionableEl) {
          let anc: Element | null = bestActionableEl.parentElement;
          while (anc && anc !== document.documentElement) {
            const st = window.getComputedStyle(anc);
            if (
              (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') &&
              anc.scrollHeight > anc.clientHeight + 4
            ) {
              const targetR = bestActionableEl.getBoundingClientRect();
              const ancR = anc.getBoundingClientRect();
              const delta = targetR.top - ancR.top - ancR.height / 2 + targetR.height / 2;
              anc.scrollTop += delta;
            }
            anc = anc.parentElement;
          }
          try {
            bestActionableEl.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
            scrolled = true;
          } catch {
            // ignore
          }
        }

        return {
          total: matches.length,
          scrolled,
          matches: matches.slice(0, limit).map(
            ({
              text,
              snippet,
              y,
              paneId,
              visibility,
              inViewport,
              distanceFromActive,
              isDisabled,
              isCompleted,
            }) => ({
              text,
              snippet,
              y,
              paneId,
              visibility,
              inViewport,
              distanceFromActive,
              isDisabled,
              isCompleted,
            })
          ),
        };
      },
    });

    const allMatches: FindOnPageMatch[] = [];
    let scrolledToFirst = false;

    for (const r of rawResults ?? []) {
      const payload = r.result as
        | {
            total: number;
            scrolled: boolean;
            matches: Array<{
              text: string;
              snippet: string;
              y: number;
              paneId?: string;
              visibility: MatchVisibilityStatus;
              inViewport: boolean;
              distanceFromActive: number;
              isDisabled: boolean;
              isCompleted: boolean;
            }>;
          }
        | undefined;
      if (!payload) continue;
      if (payload.scrolled) scrolledToFirst = true;
      const frameIdx = typeof r.frameId === 'number' ? r.frameId : 0;
      const fId = frameIdx > 0 ? `oopif-${frameIdx}` : undefined;
      for (const m of payload.matches) {
        allMatches.push({
          ...m,
          frameId: fId,
          frameIndex: frameIdx,
        });
      }
    }

    const ranked = rankAndFilterFindMatches(allMatches, { includeHidden, maxResults });
    const actionableTotal = rankAndFilterFindMatches(allMatches, { includeHidden }).length;

    return {
      query: cleanQuery,
      totalMatches: actionableTotal,
      matches: ranked,
      scrolledToFirst,
    };
  } catch {
    return { query: cleanQuery, totalMatches: 0, matches: [], scrolledToFirst: false };
  }
}

/**
 * Scrolls an element inside its frame (including inner scroll containers), reads its live
 * bounding rect, and maps it to top-level viewport coordinates so CDP Input.dispatchMouseEvent
 * can deliver a trusted click even inside cross-origin iframes (fixes R3).
 */
export async function scrollElementInFrameAndGetTopRect(
  tabId: number,
  frameIndex: number,
  target: { text?: string; parentContext?: string; nth?: number }
): Promise<{ cx: number; cy: number; inViewport: boolean; rect: SpatialRect } | null> {
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    return null;
  }
  const text = (target.text ?? '').trim();
  if (!text) return null;

  try {
    const frameTarget: chrome.scripting.InjectionTarget =
      frameIndex >= 0 ? { tabId, frameIds: [frameIndex] } : { tabId, allFrames: true };

    const frameResults = await chrome.scripting.executeScript({
      target: frameTarget,
      args: [text, target.parentContext ?? '', Math.max(1, target.nth ?? 1)],
      func: (
        label: string,
        parentCtx: string,
        nth: number
      ): { url: string; localRect: SpatialRect; inFrameViewport: boolean } | null => {
        const normText = (raw: string): string =>
          raw
            .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
            .replace(/[\u2018\u2019\u201B\u02BC\u2032`´]/g, "'")
            .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
            .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
            .replace(/[\u00A0\u2007\u202F]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();

        const want = normText(label);
        const wantCtx = normText(parentCtx.split('·')[0] ?? '');

        const candidates = Array.from(
          document.querySelectorAll(
            'button, a, label, input, select, textarea, [role="button"], [role="link"], [role="tab"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"]'
          )
        );

        const scored: Array<{ el: HTMLElement; score: number }> = [];
        const vh = window.innerHeight || document.documentElement?.clientHeight || 800;
        const vw = window.innerWidth || document.documentElement?.clientWidth || 1280;

        for (const el of candidates) {
          if (!(el instanceof HTMLElement)) continue;
          const st = window.getComputedStyle(el);
          if (
            st.display === 'none' ||
            st.visibility === 'hidden' ||
            st.visibility === 'collapse' ||
            parseFloat(st.opacity || '1') === 0 ||
            el.closest('[hidden], [aria-hidden="true"]')
          ) {
            continue;
          }
          if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') {
            continue;
          }
          const r = el.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) continue;

          const txt = normText(
            el.getAttribute('aria-label') || el.innerText || el.textContent || el.getAttribute('title') || ''
          );
          if (!txt) continue;

          let score = 0;
          if (txt === want) score += 100;
          else if (txt.includes(want)) score += 60;
          else continue;

          if (wantCtx) {
            const card = el.closest('article, li, tr, section, [role="listitem"], [role="row"]');
            if (card && normText(card.textContent || '').includes(wantCtx)) {
              score += 50;
            }
          }
          if (r.bottom >= 0 && r.top <= vh && r.right >= 0 && r.left <= vw) {
            score += 40;
          }
          scored.push({ el, score });
        }

        if (scored.length === 0) return null;
        scored.sort((a, b) => b.score - a.score);
        const chosen = (scored[nth - 1] ?? scored[0]).el;

        // Scroll all scrollable ancestors into center view inside this frame
        let anc: Element | null = chosen.parentElement;
        while (anc && anc !== document.documentElement) {
          const st = window.getComputedStyle(anc);
          if (
            anc instanceof HTMLElement &&
            (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') &&
            anc.scrollHeight > anc.clientHeight + 4
          ) {
            const br = chosen.getBoundingClientRect();
            const ar = anc.getBoundingClientRect();
            if (br.top < ar.top + 8 || br.bottom > ar.bottom - 8) {
              anc.scrollTop += br.top - ar.top - ar.height / 2 + br.height / 2;
            }
          }
          anc = anc.parentElement;
        }
        try {
          chosen.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
        } catch {
          // ignore
        }

        const finalR = chosen.getBoundingClientRect();
        const localRect: SpatialRect = {
          x: Math.round(finalR.left),
          y: Math.round(finalR.top),
          w: Math.round(Math.max(1, finalR.width)),
          h: Math.round(Math.max(1, finalR.height)),
          cx: Math.round(finalR.left + Math.max(1, finalR.width) / 2),
          cy: Math.round(finalR.top + Math.max(1, finalR.height) / 2),
        };
        const inFrameViewport =
          localRect.cx >= 0 && localRect.cx <= vw && localRect.cy >= 0 && localRect.cy <= vh;

        return { url: window.location.href, localRect, inFrameViewport };
      },
    });

    const hit = (frameResults ?? []).find((r) => r.result);
    if (!hit?.result) return null;
    const hitFrameId = typeof hit.frameId === 'number' ? hit.frameId : frameIndex;
    const payload = hit.result as {
      url: string;
      localRect: SpatialRect;
      inFrameViewport: boolean;
    };

    if (hitFrameId <= 0) {
      return {
        cx: payload.localRect.cx,
        cy: payload.localRect.cy,
        inViewport: payload.inFrameViewport,
        rect: payload.localRect,
      };
    }

    // Read top-level iframe slots to map child frame coordinates to top-level viewport
    const topRes = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (): { iframes: IframeSlotRect[]; vw: number; vh: number } => {
        const iframes: IframeSlotRect[] = [];
        const nodes = document.querySelectorAll('iframe');
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i];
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
        return {
          iframes,
          vw: window.innerWidth || document.documentElement?.clientWidth || 1280,
          vh: window.innerHeight || document.documentElement?.clientHeight || 800,
        };
      },
    });

    const topData = topRes?.[0]?.result as
      | { iframes: IframeSlotRect[]; vw: number; vh: number }
      | undefined;
    const offsets = resolveFrameOffsets(topData?.iframes ?? [], [
      { frameId: hitFrameId, url: payload.url },
    ]);
    const offset = offsets.get(hitFrameId) ?? { x: 0, y: 0 };
    const mapped = mapIframeRectToViewport(payload.localRect, offset);
    const vw = topData?.vw ?? 1280;
    const vh = topData?.vh ?? 800;
    const inTopViewport =
      payload.inFrameViewport &&
      mapped.cx >= 0 &&
      mapped.cx <= vw &&
      mapped.cy >= 0 &&
      mapped.cy <= vh;

    return {
      cx: mapped.cx,
      cy: mapped.cy,
      inViewport: inTopViewport,
      rect: mapped,
    };
  } catch {
    return null;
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
        const normText = (raw: string): string =>
          raw
            .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
            .replace(/[\u2018\u2019\u201B\u02BC\u2032`´]/g, "'")
            .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
            .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
            .replace(/[\u00A0\u2007\u202F]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();

        const lowerLabel = normText(label);
        const lowerCtx = normText(parentCtx.split('·')[0] ?? '');

        const candidates = Array.from(
          document.querySelectorAll(
            'button, a, label, input, select, textarea, [role="button"], [role="link"], [role="tab"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"]'
          )
        );

        let best: HTMLElement | null = null;
        let bestScore = -1;

        for (const el of candidates) {
          if (!(el instanceof HTMLElement)) continue;
          const st = window.getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') === 0) {
            continue;
          }
          if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') {
            continue;
          }

          const txt = normText(
            el.getAttribute('aria-label') ||
              el.innerText ||
              el.textContent ||
              el.getAttribute('title') ||
              ''
          );

          if (!txt) continue;
          let score = 0;
          if (txt === lowerLabel) score += 100;
          else if (lowerLabel && txt.includes(lowerLabel)) score += 60;
          else continue;

          if (lowerCtx) {
            const card = el.closest('article, li, tr, section, [role="listitem"], [role="row"]');
            if (card && normText(card.textContent || '').includes(lowerCtx)) {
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

export interface LiveRefLocationResult {
  found: boolean;
  eRef: string;
  frameId: number;
  rect: SpatialRect;
  inViewport: boolean;
  inShadowDom?: boolean;
  occluded?: boolean;
  coveredBy?: string;
}

/**
 * Stamps `data-jv-ref="e<N>"` and stores isolated-world WeakRef handles onto live DOM
 * elements across all frames and open Shadow DOMs so re-locating `e12` later finds the
 * exact DOM node without text-guessing.
 */
export async function stampLiveRefsInFrames(
  tabId: number,
  elements: SpatialElement[]
): Promise<number> {
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    return 0;
  }
  const stampSpecs = elements
    .filter((el) => el.refId > 0)
    .map((el) => ({
      eRef: el.eRef || `e${el.refId}`,
      frameIndex: typeof el.frameIndex === 'number' ? el.frameIndex : 0,
      label: el.label,
      cx: el.rect.cx,
      cy: el.rect.cy,
      w: el.rect.w,
      h: el.rect.h,
    }));
  if (stampSpecs.length === 0) return 0;

  try {
    // Group specs by frameIndex so child frames get their frame-local targets
    const topRes = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (): IframeSlotRect[] => {
        const iframes: IframeSlotRect[] = [];
        document.querySelectorAll('iframe').forEach((el) => {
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
        });
        return iframes;
      },
    });
    const topIframes = (topRes?.[0]?.result as IframeSlotRect[] | undefined) ?? [];

    const rawResults = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      args: [stampSpecs, topIframes],
      func: (
        specs: Array<{
          eRef: string;
          frameIndex: number;
          label: string;
          cx: number;
          cy: number;
          w: number;
          h: number;
        }>,
        iframes: IframeSlotRect[]
      ): number => {
        const isTop = window.self === window.top;
        // Estimate this frame's top-level offset when running inside a child iframe
        let offsetX = 0;
        let offsetY = 0;
        if (!isTop && iframes.length > 0) {
          const curUrl = window.location.href;
          const exact = iframes.find((f) => f.src && f.src === curUrl);
          const byPath =
            exact ||
            iframes.find((f) => {
              try {
                const a = new URL(f.src);
                const b = new URL(curUrl);
                return a.origin === b.origin && a.pathname === b.pathname;
              } catch {
                return false;
              }
            }) ||
            iframes.find((f) => f.w >= 80 && f.h >= 60);
          if (byPath) {
            offsetX = byPath.x;
            offsetY = byPath.y;
          }
        }

        const win = window as unknown as { __jumavoyLiveRefs?: Map<string, WeakRef<Element>> };
        if (!win.__jumavoyLiveRefs) {
          win.__jumavoyLiveRefs = new Map<string, WeakRef<Element>>();
        }
        const refMap = win.__jumavoyLiveRefs;

        // Collect all visible elements across document + open Shadow DOMs
        const allEls: Element[] = [];
        const stack: Array<Document | ShadowRoot> = [document];
        let count = 0;
        while (stack.length > 0 && count < 4500) {
          const root = stack.pop()!;
          const list = root.querySelectorAll('*');
          for (let i = 0; i < list.length && count < 4500; i++) {
            const el = list[i];
            allEls.push(el);
            count++;
            if ((el as HTMLElement).shadowRoot) {
              stack.push((el as HTMLElement).shadowRoot!);
            }
          }
        }

        const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
        const usedEls = new Set<Element>();
        let stamped = 0;

        for (const spec of specs) {
          if (isTop && spec.frameIndex > 0) continue;
          if (!isTop && spec.frameIndex === 0) continue;

          const localCx = spec.cx - offsetX;
          const localCy = spec.cy - offsetY;
          const wantLbl = norm(spec.label);

          let bestEl: Element | null = null;
          let bestDist = Infinity;

          for (const el of allEls) {
            if (usedEls.has(el)) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) continue;
            const ecx = r.left + r.width / 2;
            const ecy = r.top + r.height / 2;
            const dist = Math.hypot(ecx - localCx, ecy - localCy);
            if (dist > 28) continue;

            const sizeDelta = Math.abs(r.width - spec.w) + Math.abs(r.height - spec.h);
            const rawLbl = norm(
              el.getAttribute('aria-label') ||
                (el as HTMLElement).innerText ||
                el.textContent ||
                el.getAttribute('title') ||
                el.getAttribute('placeholder') ||
                ''
            );
            const lblPenalty = wantLbl && rawLbl && rawLbl.includes(wantLbl) ? 0 : 12;
            const score = dist + sizeDelta * 0.15 + lblPenalty;
            if (score < bestDist) {
              bestDist = score;
              bestEl = el;
            }
          }

          if (bestEl) {
            usedEls.add(bestEl);
            try {
              bestEl.setAttribute('data-jv-ref', spec.eRef);
            } catch {
              // ignore read-only attributes
            }
            if (typeof WeakRef !== 'undefined') {
              refMap.set(spec.eRef, new WeakRef(bestEl));
            }
            stamped++;
          }
        }

        return stamped;
      },
    });

    return (rawResults ?? []).reduce(
      (sum, r) => sum + (typeof r.result === 'number' ? r.result : 0),
      0
    );
  } catch {
    return 0;
  }
}

/**
 * Re-locates an exact stamped `e<N>` DOM node across frames & open Shadow DOMs using
 * the isolated-world WeakRef map or `[data-jv-ref="e<N>"]` attribute, scrolls it into view,
 * performs a Shadow-piercing occlusion check, and returns its top-level CSS viewport rect.
 */
export async function locateLiveRefInFrames(
  tabId: number,
  eRef: string,
  frameIndex?: number
): Promise<LiveRefLocationResult | null> {
  if (typeof chrome === 'undefined' || !chrome.scripting?.executeScript) {
    return null;
  }
  const canonicalRef = eRef.startsWith('e') ? eRef : `e${eRef}`;

  try {
    const target: chrome.scripting.InjectionTarget =
      typeof frameIndex === 'number' && frameIndex >= 0
        ? { tabId, frameIds: [frameIndex] }
        : { tabId, allFrames: true };

    const rawResults = await chrome.scripting.executeScript({
      target,
      args: [canonicalRef],
      func: (
        refKey: string
      ): {
        url: string;
        localRect: SpatialRect;
        inFrameViewport: boolean;
        inShadowDom: boolean;
        occluded: boolean;
        coveredBy?: string;
      } | null => {
        const win = window as unknown as { __jumavoyLiveRefs?: Map<string, WeakRef<Element>> };
        let el: Element | null = win.__jumavoyLiveRefs?.get(refKey)?.deref() ?? null;
        if (el && !el.isConnected) {
          el = null;
        }

        if (!el) {
          // Search document + open Shadow DOMs for [data-jv-ref="e<N>"]
          const stack: Array<Document | ShadowRoot> = [document];
          let guard = 0;
          while (stack.length > 0 && guard < 400 && !el) {
            const root = stack.pop()!;
            guard++;
            const found = root.querySelector(`[data-jv-ref="${refKey}"]`);
            if (found) {
              el = found;
              break;
            }
            const hosts = root.querySelectorAll('*');
            for (let i = 0; i < hosts.length; i++) {
              const sr = (hosts[i] as HTMLElement).shadowRoot;
              if (sr) stack.push(sr);
            }
          }
        }

        if (!el || !el.isConnected) return null;

        // Scroll scrollable ancestors into view
        let anc: Element | null = el.parentElement;
        while (anc && anc !== document.documentElement) {
          const st = window.getComputedStyle(anc);
          if (
            anc instanceof HTMLElement &&
            (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') &&
            anc.scrollHeight > anc.clientHeight + 4
          ) {
            const br = el.getBoundingClientRect();
            const ar = anc.getBoundingClientRect();
            if (br.top < ar.top + 8 || br.bottom > ar.bottom - 8) {
              anc.scrollTop += br.top - ar.top - ar.height / 2 + br.height / 2;
            }
          }
          anc = anc.parentElement;
        }
        try {
          el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
        } catch {
          // ignore
        }

        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return null;

        const vw = window.innerWidth || document.documentElement?.clientWidth || 1280;
        const vh = window.innerHeight || document.documentElement?.clientHeight || 800;
        const localRect: SpatialRect = {
          x: Math.round(r.left),
          y: Math.round(r.top),
          w: Math.round(Math.max(1, r.width)),
          h: Math.round(Math.max(1, r.height)),
          cx: Math.round(r.left + Math.max(1, r.width) / 2),
          cy: Math.round(r.top + Math.max(1, r.height) / 2),
        };
        const inFrameViewport =
          localRect.cx >= 0 && localRect.cx <= vw && localRect.cy >= 0 && localRect.cy <= vh;

        // Shadow-piercing occlusion check at center point
        let occluded = false;
        let coveredBy: string | undefined;
        if (inFrameViewport) {
          let hit: Element | null = document.elementFromPoint(localRect.cx, localRect.cy);
          let depth = 0;
          while (hit && (hit as HTMLElement).shadowRoot && depth < 12) {
            const inner: Element | null = (hit as HTMLElement).shadowRoot!.elementFromPoint(
              localRect.cx,
              localRect.cy
            );
            if (!inner || inner === hit) break;
            hit = inner;
            depth++;
          }

          const isSameOrComposedAncestor = (a: Node, b: Node): boolean => {
            let cur: Node | null = b;
            let steps = 0;
            while (cur && steps < 60) {
              if (cur === a) return true;
              if (cur.parentNode) {
                cur = cur.parentNode;
              } else if (cur instanceof ShadowRoot) {
                cur = cur.host;
              } else {
                break;
              }
              steps++;
            }
            return false;
          };

          if (!hit) {
            occluded = true;
            coveredBy = 'offscreen';
          } else {
            const unoccluded =
              hit === el || isSameOrComposedAncestor(el, hit) || isSameOrComposedAncestor(hit, el);
            if (!unoccluded) {
              occluded = true;
              const tag = (hit.tagName || 'element').toLowerCase();
              const idPart = hit.id ? `#${hit.id}` : '';
              const txt = (
                hit.getAttribute('aria-label') ||
                (hit as HTMLElement).innerText ||
                hit.textContent ||
                ''
              )
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 40);
              coveredBy = txt ? `${tag}${idPart} ("${txt}")` : `${tag}${idPart}`;
            }
          }
        }

        return {
          url: window.location.href,
          localRect,
          inFrameViewport,
          inShadowDom: el.getRootNode() instanceof ShadowRoot,
          occluded,
          coveredBy,
        };
      },
    });

    const hit = (rawResults ?? []).find((r) => r.result);
    if (!hit?.result) return null;
    const hitFrameId = typeof hit.frameId === 'number' ? hit.frameId : (frameIndex ?? 0);
    const payload = hit.result as {
      url: string;
      localRect: SpatialRect;
      inFrameViewport: boolean;
      inShadowDom: boolean;
      occluded: boolean;
      coveredBy?: string;
    };

    if (hitFrameId <= 0) {
      return {
        found: true,
        eRef: canonicalRef,
        frameId: 0,
        rect: payload.localRect,
        inViewport: payload.inFrameViewport,
        inShadowDom: payload.inShadowDom,
        occluded: payload.occluded,
        coveredBy: payload.coveredBy,
      };
    }

    const topRes = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (): { iframes: IframeSlotRect[]; vw: number; vh: number } => {
        const iframes: IframeSlotRect[] = [];
        document.querySelectorAll('iframe').forEach((el) => {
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
        });
        return {
          iframes,
          vw: window.innerWidth || document.documentElement?.clientWidth || 1280,
          vh: window.innerHeight || document.documentElement?.clientHeight || 800,
        };
      },
    });
    const topData = topRes?.[0]?.result as
      | { iframes: IframeSlotRect[]; vw: number; vh: number }
      | undefined;
    const offsets = resolveFrameOffsets(topData?.iframes ?? [], [
      { frameId: hitFrameId, url: payload.url },
    ]);
    const offset = offsets.get(hitFrameId) ?? { x: 0, y: 0 };
    const mapped = mapIframeRectToViewport(payload.localRect, offset);
    const vw = topData?.vw ?? 1280;
    const vh = topData?.vh ?? 800;
    const inTopViewport =
      payload.inFrameViewport &&
      mapped.cx >= 0 &&
      mapped.cx <= vw &&
      mapped.cy >= 0 &&
      mapped.cy <= vh;

    return {
      found: true,
      eRef: canonicalRef,
      frameId: hitFrameId,
      rect: mapped,
      inViewport: inTopViewport,
      inShadowDom: payload.inShadowDom,
      occluded: payload.occluded,
      coveredBy: payload.coveredBy,
    };
  } catch {
    return null;
  }
}
