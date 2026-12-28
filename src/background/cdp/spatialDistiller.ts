import type {
  LayoutZone,
  PageOutlineItem,
  ScrollContainerInfo,
  SiteAdaptationProfile,
  SpatialElement,
  SpatialElementFlag,
  SpatialElementRole,
  SpatialRect,
  SpatialSnapshot,
  ViewportMetrics,
} from '../../shared/types';
import { MCP_SNAPSHOT_MAX_TOKENS, TOKEN_BUDGETS } from '../../shared/constants';
import { estimateTokens } from '../../shared/tokenEstimator';
import { debuggerManager } from './debuggerManager';
import {
  collectAllFramesData,
  stampLiveRefsInFrames,
  type FrameBridgeCollection,
} from './frameBridge';
import { classifySiteArchetype } from './siteAdapter';

// ============================================================================
// Raw CDP Payload Shapes (Subset needed for O(N) Fusion)
// ============================================================================

export interface CdpDOMSnapshotNodeTree {
  parentIndex?: number[];
  nodeType?: number[];
  nodeName?: number[];
  nodeValue?: number[];
  backendNodeId?: number[];
  attributes?: number[][];
  isClickable?: { index: number[] };
  inputValue?: { index: number[]; value: number[] };
  inputChecked?: { index: number[] };
  optionSelected?: { index: number[] };
  contentDocumentIndex?: { index: number[]; value: number[] };
  shadowRootType?: { index: number[]; value: number[] };
}

export interface CdpDOMSnapshotLayout {
  nodeIndex: number[];
  styles: number[][];
  bounds: number[][];
  text?: number[];
  paintOrders?: number[];
}

export interface CdpDOMSnapshotDocument {
  documentURL?: number;
  title?: number;
  frameId?: number;
  scrollOffsetX?: number;
  scrollOffsetY?: number;
  contentWidth?: number;
  contentHeight?: number;
  nodes: CdpDOMSnapshotNodeTree;
  layout: CdpDOMSnapshotLayout;
}

export interface CdpDOMSnapshotResult {
  documents: CdpDOMSnapshotDocument[];
  strings: string[];
}

export interface CdpAXProperty {
  name: string;
  value?: { type?: string; value?: unknown };
}

export interface CdpAXNode {
  nodeId: string;
  ignored?: boolean;
  role?: { type?: string; value?: string };
  name?: { type?: string; value?: string };
  value?: { type?: string; value?: string };
  properties?: CdpAXProperty[];
  backendDOMNodeId?: number;
  childIds?: string[];
}

export interface CdpAXTreeResult {
  nodes: CdpAXNode[];
}

export interface CdpLayoutMetricsResult {
  cssVisualViewport?: {
    pageX?: number;
    pageY?: number;
    clientWidth?: number;
    clientHeight?: number;
    scale?: number;
  };
  cssContentSize?: {
    width?: number;
    height?: number;
  };
}

export interface DistillInput {
  tabId: number;
  url: string;
  title: string;
  domSnapshot: CdpDOMSnapshotResult;
  axTree: CdpAXTreeResult;
  layoutMetrics: CdpLayoutMetricsResult;
  /** Optional all-frames OOPIF, scroll-pane, outline, and viewport prose payload */
  frameBridge?: FrameBridgeCollection | null;
  /** Optional map of backendNodeId -> refId from prior snapshot to keep ref IDs stable */
  previousRefMap?: Map<number, number>;
  /** Starting monotonic refId for newly discovered elements */
  nextRefStart?: number;
}

// Computed styles requested in exact index order
export const SNAPSHOT_COMPUTED_STYLES = [
  'display',
  'visibility',
  'opacity',
  'pointer-events',
  'overflow',
  'overflow-y',
  'position',
  'z-index',
  'cursor',
  'background-color',
] as const;

const PASSWORD_RE = /password|passcode|\bpin\b|secret\s*key/i;
const CARD_NUMBER_RE = /card\s*num(?:ber)?|credit\s*card|debit\s*card|card\s*no\b|\bpan\b|cc[-_\s]?num/i;
const CVV_RE = /\bcvv\b|\bcvc\b|\bcid\b|security\s*code|card\s*code|cc[-_\s]?csc/i;
const IBAN_RE = /\biban\b|routing\s*num(?:ber)?|bank\s*account|account\s*num(?:ber)?|\bswift\b|\bbic\b/i;
const NATIONAL_ID_RE =
  /\bssn\b|social\s*security|passport|national\s*id|tax\s*id|\btin\b|\bein\b|\bnin\b|pesel|aadhaar|driver'?s?\s*licen[cs]e|id\s*num(?:ber)?/i;

export type SensitiveFieldKind = NonNullable<SpatialElement['sensitiveKind']>;

/**
 * Classifies whether a form control is a private/sensitive field (password, card number,
 * CVV/CVC, IBAN/bank account, or national ID/passport/SSN/tax ID).
 */
export function detectSensitiveField(
  attrs: Record<string, string>,
  label: string,
  tag?: string
): { isSensitive: boolean; sensitiveKind?: SensitiveFieldKind } {
  const lowerTag = (tag ?? '').toLowerCase();
  const inputType = (attrs['type'] ?? '').toLowerCase();
  const autocomplete = (attrs['autocomplete'] ?? '').toLowerCase();
  const combined = `${label} ${attrs['name'] ?? ''} ${attrs['id'] ?? ''} ${attrs['placeholder'] ?? ''}`;

  if (lowerTag === 'input' && inputType === 'password') {
    return { isSensitive: true, sensitiveKind: 'password' };
  }
  if (/current-password|new-password/.test(autocomplete)) {
    return { isSensitive: true, sensitiveKind: 'password' };
  }
  if (/cc-csc/.test(autocomplete) || CVV_RE.test(combined)) {
    return { isSensitive: true, sensitiveKind: 'cvv' };
  }
  if (/cc-number/.test(autocomplete) || CARD_NUMBER_RE.test(combined)) {
    return { isSensitive: true, sensitiveKind: 'card_number' };
  }
  if (/cc-exp/.test(autocomplete)) {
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
}

const ICON_SEMANTIC_TOKENS = new Set([
  'cart',
  'basket',
  'bag',
  'close',
  'dismiss',
  'cancel',
  'menu',
  'hamburger',
  'nav',
  'search',
  'find',
  'filter',
  'sort',
  'settings',
  'gear',
  'cog',
  'user',
  'profile',
  'account',
  'login',
  'logout',
  'edit',
  'pencil',
  'delete',
  'trash',
  'remove',
  'add',
  'plus',
  'minus',
  'check',
  'confirm',
  'save',
  'share',
  'download',
  'upload',
  'refresh',
  'reload',
  'back',
  'prev',
  'previous',
  'next',
  'forward',
  'play',
  'pause',
  'stop',
  'mute',
  'volume',
  'bell',
  'notification',
  'notifications',
  'heart',
  'like',
  'favorite',
  'star',
  'bookmark',
  'info',
  'help',
  'question',
  'expand',
  'collapse',
  'chevron',
  'arrow',
  'home',
  'mail',
  'message',
  'chat',
  'copy',
  'print',
  'lock',
  'unlock',
  'eye',
  'show',
  'hide',
  'calendar',
  'clock',
  'more',
  'dots',
  'ellipsis',
]);

/**
 * Synthesizes a crisp, human-readable label for icon-only buttons from available
 * attributes, SVG <title>, data-testid, id, or semantic icon class names.
 */
export function synthesizeIconButtonLabel(sources: {
  ariaLabel?: string;
  ariaLabelledByText?: string;
  title?: string;
  svgTitle?: string;
  imgAlt?: string;
  dataTestId?: string;
  id?: string;
  name?: string;
  classNames?: string;
}): string {
  const direct =
    sources.ariaLabel ||
    sources.ariaLabelledByText ||
    sources.title ||
    sources.svgTitle ||
    sources.imgAlt ||
    sources.dataTestId ||
    sources.name ||
    sources.id;

  if (direct && direct.trim()) {
    const cleaned = sanitizeWireText(direct.trim(), 48);
    if (cleaned) return cleaned;
  }

  if (sources.classNames) {
    const rawTokens = sources.classNames
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean);

    // Prefer explicit icon-* / fa-* / bi-* / lucide-* / mdi-* class tokens
    for (const tok of rawTokens) {
      const prefixMatch = tok.match(/^(?:icon|fa|fas|far|fab|bi|lucide|mdi|ri|ti|feather|heroicon|btn)[-_]+([a-z0-9-]+)$/i);
      if (prefixMatch && prefixMatch[1]) {
        const core = prefixMatch[1].replace(/^(?:solid|regular|outline|filled|icon)[-_]+/i, '');
        if (core && core.length >= 2 && !/^(sm|md|lg|xl|xs|primary|secondary|ghost|default|active|disabled|button|btn)$/i.test(core)) {
          return sanitizeWireText(core.toLowerCase(), 32);
        }
      }
    }

    // Otherwise scan split words for known semantic icon keywords
    for (const tok of rawTokens) {
      const parts = tok
        .replace(/([a-z])([A-Z])/g, '$1-$2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
      for (const p of parts) {
        if (ICON_SEMANTIC_TOKENS.has(p)) {
          return sanitizeWireText(tok.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, ''), 32) || p;
        }
      }
    }
  }

  return 'icon-button';
}

const IRREVERSIBLE_LABEL_RE =
  /\b(submit|send|pay|purchase|place\s*order|checkout|confirm\s*order|delete|remove\s*account|apply\s*now|submit\s*application|post\s*comment|publish|wire\s*transfer)\b/i;
const PRIMARY_CTA_RE =
  /\b(apply|easy\s*apply|next|continue|submit|save|search|sign\s*in|log\s*in|confirm|review|send|checkout|pay)\b/i;
export const GENERIC_ACTION_LABEL_RE =
  /^(go\s*to\s*activity|apply(\s*now)?|easy\s*apply|continue|start|resume|select|open|view(\s*details)?|edit|next|launch|begin|details|learn\s*more|more\s*info|enroll|register|download|review|take\s*quiz|complete)$/i;
const STATUS_BADGE_RE =
  /\b(completed|not\s*started|in\s*progress|locked|unlocked|pending|overdue|passed|failed|optional|required|done|active|upcoming|submitted|draft)\b/i;
const CARD_CONTAINER_CLASS_RE =
  /\b(card|item|row|module|lesson|activity|unit|tile|entry|course|task|job-card|box|shop-box|product|panel|cell|grid-item|listing|offer)\b/i;

export function isGenericActionLabel(label: string): boolean {
  return GENERIC_ACTION_LABEL_RE.test(label.trim());
}

const ZONE_ORDER: LayoutZone[] = ['MODAL', 'HEADER', 'LEFT-LIST', 'MAIN', 'SIDEBAR', 'FOOTER'];

const INTERACTIVE_ROLES = new Set<SpatialElementRole>([
  'btn',
  'link',
  'input',
  'search',
  'textarea',
  'select',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'option',
  'file',
  'card',
  'alert',
]);

const FORM_CONTROL_ROLES = new Set<SpatialElementRole>([
  'input',
  'search',
  'textarea',
  'select',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'file',
  'btn',
  'alert',
  'option',
]);

/**
 * Sanitizes untrusted webpage text to defuse prompt injections and keep wire tokens compact.
 */
export function sanitizeWireText(raw: string | undefined | null, maxLen: number): string {
  if (!raw) return '';
  const cleaned = raw
    // Strip zero-width & directional override chars
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
    // Neutralize tag spoofing inside untrusted content before collapsing whitespace
    .replace(/<\/?PAGE_(?:STATE|DELTA)>/gi, '')
    // Normalize whitespace & newlines
    .replace(/\s+/g, ' ')
    // Escape quotes
    .replace(/"/g, "'")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

function shortenUrl(rawUrl: string, maxLen = 90): string {
  try {
    const parsed = new URL(rawUrl);
    const combined = `${parsed.host}${parsed.pathname}${parsed.search ? parsed.search.slice(0, 24) : ''}`;
    return sanitizeWireText(combined, maxLen);
  } catch {
    return sanitizeWireText(rawUrl, maxLen);
  }
}

function mapAxRoleToCompact(
  axRole: string | undefined,
  tagName: string,
  attrs: Record<string, string>,
  isClickable: boolean
): SpatialElementRole | null {
  const role = (axRole ?? attrs['role'] ?? '').toLowerCase();
  const tag = tagName.toLowerCase();
  const inputType = (attrs['type'] ?? '').toLowerCase();

  if (tag === 'input' && inputType === 'file') return 'file';
  if (tag === 'input' && inputType === 'checkbox') return 'checkbox';
  if (tag === 'input' && inputType === 'radio') return 'radio';
  if (tag === 'input' && inputType === 'search') return 'search';
  if (tag === 'input' && (inputType === 'submit' || inputType === 'button' || inputType === 'reset')) {
    return 'btn';
  }
  if (tag === 'textarea') return 'textarea';
  if (tag === 'select') return 'select';
  if (tag === 'button') return 'btn';
  if (tag === 'h1') return 'h1';
  if (tag === 'h2') return 'h2';
  if (tag === 'h3') return 'h3';

  switch (role) {
    case 'button':
    case 'menuitem':
      return 'btn';
    case 'link':
      return 'link';
    case 'searchbox':
      return 'search';
    case 'textbox':
    case 'spinbutton':
      return tag === 'textarea' ? 'textarea' : 'input';
    case 'combobox':
    case 'listbox':
      return 'combobox';
    case 'checkbox':
    case 'menuitemcheckbox':
      return 'checkbox';
    case 'radio':
    case 'menuitemradio':
      return 'radio';
    case 'switch':
      return 'switch';
    case 'tab':
      return 'tab';
    case 'option':
    case 'treeitem':
      return 'option';
    case 'alert':
    case 'status':
      return 'alert';
    case 'heading': {
      return tag === 'h1' ? 'h1' : tag === 'h2' ? 'h2' : 'h3';
    }
    default:
      break;
  }

  const STRUCTURAL_NON_CLICKABLE_TAGS = new Set([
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

  if (tag === 'input' && inputType !== 'hidden') return 'input';
  if (tag === 'a' && (attrs['href'] || isClickable)) return 'link';
  if (isClickable && !STRUCTURAL_NON_CLICKABLE_TAGS.has(tag)) {
    if (
      (tag === 'div' || tag === 'li' || tag === 'article') &&
      (attrs['data-job-id'] || attrs['aria-selected'] !== undefined || tag === 'article' || tag === 'li')
    ) {
      return 'card';
    }
    return 'btn';
  }

  return null;
}

function getAxPropBool(axNode: CdpAXNode | undefined, propName: string): boolean {
  if (!axNode?.properties) return false;
  const prop = axNode.properties.find((p) => p.name === propName);
  if (!prop?.value) return false;
  const v = prop.value.value;
  return v === true || v === 'true' || v === 'mixed';
}

function isOpaqueBackground(bg: string | undefined): boolean {
  if (!bg) return false;
  const trimmed = bg.trim().toLowerCase();
  if (trimmed === 'transparent' || trimmed === 'rgba(0, 0, 0, 0)') return false;
  const rgbaMatch = trimmed.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([\d.]+)\s*\)/);
  if (rgbaMatch) {
    return parseFloat(rgbaMatch[1]) >= 0.45;
  }
  return trimmed.startsWith('rgb(') || trimmed.startsWith('#');
}

interface OccluderBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  paintOrder: number;
  nodeIndex: number;
  docIndex: number;
  isModal: boolean;
}

interface InternalCandidate {
  element: SpatialElement;
  docIndex: number;
  nodeIndex: number;
  parentIndex: number;
  isOffscreen: boolean;
  priorityScore: number;
}

/**
 * Pure, unit-testable Spatial-DOM Distiller.
 * Fuses DOMSnapshot + AXTree + LayoutMetrics into a <=950-token SpatialSnapshot.
 */
export function distillSpatialSnapshot(input: DistillInput): SpatialSnapshot {
  const { domSnapshot, axTree, layoutMetrics, tabId, url, title, previousRefMap } = input;
  const strings = domSnapshot.strings ?? [];
  const getStr = (idx: number | undefined): string =>
    typeof idx === 'number' && idx >= 0 && idx < strings.length ? strings[idx] : '';

  const vpRaw = layoutMetrics.cssVisualViewport ?? {};
  const csRaw = layoutMetrics.cssContentSize ?? {};
  const viewport: ViewportMetrics = {
    clientWidth: Math.max(1, Math.round(vpRaw.clientWidth ?? 1280)),
    clientHeight: Math.max(1, Math.round(vpRaw.clientHeight ?? 800)),
    scrollX: Math.round(vpRaw.pageX ?? 0),
    scrollY: Math.round(vpRaw.pageY ?? 0),
    contentWidth: Math.round(csRaw.width ?? vpRaw.clientWidth ?? 1280),
    contentHeight: Math.round(csRaw.height ?? vpRaw.clientHeight ?? 800),
    scale: vpRaw.scale && vpRaw.scale > 0 ? vpRaw.scale : 1,
  };

  // 1. Index AXNodes by backendDOMNodeId in O(N)
  const axByBackendId = new Map<number, CdpAXNode>();
  for (const axNode of axTree.nodes ?? []) {
    if (axNode.ignored) continue;
    if (typeof axNode.backendDOMNodeId === 'number') {
      axByBackendId.set(axNode.backendDOMNodeId, axNode);
    }
  }

  // 2. Compute iframe document offsets across documents[]
  const docOffsets = new Map<number, { x: number; y: number; frameId?: string }>();
  docOffsets.set(0, { x: 0, y: 0, frameId: undefined });

  // Pre-index layout rects per document so iframe offset lookup is O(1)
  const docLayoutRectByNode = new Map<number, Map<number, number[]>>();
  for (let di = 0; di < (domSnapshot.documents?.length ?? 0); di++) {
    const doc = domSnapshot.documents[di];
    const rectMap = new Map<number, number[]>();
    const nodeIndices = doc.layout?.nodeIndex ?? [];
    const bounds = doc.layout?.bounds ?? [];
    for (let li = 0; li < nodeIndices.length; li++) {
      rectMap.set(nodeIndices[li], bounds[li]);
    }
    docLayoutRectByNode.set(di, rectMap);
  }

  for (let di = 0; di < (domSnapshot.documents?.length ?? 0); di++) {
    const doc = domSnapshot.documents[di];
    const parentOffset = docOffsets.get(di) ?? { x: 0, y: 0 };
    const scrollX = doc.scrollOffsetX ?? (di === 0 ? viewport.scrollX : 0);
    const scrollY = doc.scrollOffsetY ?? (di === 0 ? viewport.scrollY : 0);
    const cdIndices = doc.nodes?.contentDocumentIndex?.index ?? [];
    const cdValues = doc.nodes?.contentDocumentIndex?.value ?? [];
    const rectMap = docLayoutRectByNode.get(di);

    for (let k = 0; k < cdIndices.length; k++) {
      const iframeNodeIdx = cdIndices[k];
      const childDocIdx = cdValues[k];
      const iframeRect = rectMap?.get(iframeNodeIdx);
      const childDoc = domSnapshot.documents[childDocIdx];
      if (iframeRect && childDoc) {
        docOffsets.set(childDocIdx, {
          x: parentOffset.x + iframeRect[0] - (di === 0 ? 0 : scrollX),
          y: parentOffset.y + iframeRect[1] - (di === 0 ? 0 : scrollY),
          frameId: getStr(childDoc.frameId) || `frame-${childDocIdx}`,
        });
      }
    }
  }

  // 3. Collect candidates, modal containers, occluders, outline, scroll panes & viewport prose
  const modalBoxes: OccluderBox[] = [];
  const occluders: OccluderBox[] = [];
  const rawCandidates: InternalCandidate[] = [];
  const docParentArrays: Array<number[]> = [];
  const docContextExtractors: Array<
    (nodeIdx: number, ownLabel: string, opts?: { allowGenericDiv?: boolean; excludedAncestors?: Set<number> }) => string | undefined
  > = [];
  const cdpOutline: PageOutlineItem[] = [];
  const seenOutlineKeys = new Set<string>();
  const cdpScrollPanes: ScrollContainerInfo[] = [];
  const cdpProsePieces: string[] = [];
  const seenProseNorm = new Set<string>();
  let cdpProseChars = 0;

  for (let di = 0; di < (domSnapshot.documents?.length ?? 0); di++) {
    const doc = domSnapshot.documents[di];
    const nodes = doc.nodes ?? {};
    const layout = doc.layout ?? { nodeIndex: [], styles: [], bounds: [] };
    const parentIndices = nodes.parentIndex ?? [];
    docParentArrays[di] = parentIndices;

    const frameOffset = docOffsets.get(di) ?? { x: 0, y: 0 };
    const clickableSet = new Set<number>(nodes.isClickable?.index ?? []);
    const shadowRootSet = new Set<number>(nodes.shadowRootType?.index ?? []);
    const checkedSet = new Set<number>(nodes.inputChecked?.index ?? []);
    const selectedSet = new Set<number>(nodes.optionSelected?.index ?? []);
    const inputValueMap = new Map<number, string>();
    const ivIdx = nodes.inputValue?.index ?? [];
    const ivVal = nodes.inputValue?.value ?? [];
    for (let k = 0; k < ivIdx.length; k++) {
      inputValueMap.set(ivIdx[k], getStr(ivVal[k]));
    }

    // Build children adjacency list for O(1) parent-card context lookup
    const childrenByParent = new Map<number, number[]>();
    for (let ni = 0; ni < parentIndices.length; ni++) {
      const pIdx = parentIndices[ni];
      if (typeof pIdx === 'number' && pIdx >= 0 && pIdx !== ni) {
        const arr = childrenByParent.get(pIdx);
        if (arr) arr.push(ni);
        else childrenByParent.set(pIdx, [ni]);
      }
    }

    // Parse attributes lazily and cache by nodeIndex
    const attrCache = new Map<number, Record<string, string>>();
    const getAttrs = (ni: number): Record<string, string> => {
      const cached = attrCache.get(ni);
      if (cached) return cached;
      const rawPairs = nodes.attributes?.[ni] ?? [];
      const parsed: Record<string, string> = {};
      for (let a = 0; a + 1 < rawPairs.length; a += 2) {
        const k = getStr(rawPairs[a]).toLowerCase();
        const v = getStr(rawPairs[a + 1]);
        if (k) parsed[k] = v;
      }
      attrCache.set(ni, parsed);
      return parsed;
    };

    // Map <label for="id"> rects to support visually hidden radio/checkbox inputs
    const labelRectByForId = new Map<string, { rect: SpatialRect; text: string }>();
    const layoutTextByNode = new Map<number, string>();
    for (let li = 0; li < layout.nodeIndex.length; li++) {
      const ni = layout.nodeIndex[li];
      const txtIdx = layout.text?.[li];
      if (typeof txtIdx === 'number' && txtIdx >= 0) {
        const txt = getStr(txtIdx).trim();
        if (txt) layoutTextByNode.set(ni, txt);
      }
    }

    // Helper to collect immediate child text if AX name is missing
    const childTextByParent = new Map<number, string>();
    for (let ni = 0; ni < (nodes.nodeType?.length ?? 0); ni++) {
      if (nodes.nodeType?.[ni] === 3) {
        const pIdx = parentIndices[ni];
        const t = getStr(nodes.nodeValue?.[ni]).trim();
        if (t && typeof pIdx === 'number' && pIdx >= 0) {
          const prev = childTextByParent.get(pIdx);
          childTextByParent.set(pIdx, prev ? `${prev} ${t}` : t);
        }
      }
    }

    // Index element id -> nodeIndex for aria-labelledby resolution
    const nodeIndexById = new Map<string, number>();
    for (let ni = 0; ni < (nodes.nodeName?.length ?? 0); ni++) {
      if (nodes.nodeType?.[ni] === 1 || nodes.nodeType === undefined) {
        const idVal = getAttrs(ni)['id'];
        if (idVal) nodeIndexById.set(idVal, ni);
      }
    }

    const resolveAriaLabelledBy = (labelledByAttr: string | undefined): string => {
      if (!labelledByAttr) return '';
      const parts: string[] = [];
      for (const idRef of labelledByAttr.trim().split(/\s+/)) {
        const refNode = nodeIndexById.get(idRef);
        if (typeof refNode !== 'number') continue;
        const t = childTextByParent.get(refNode) || layoutTextByNode.get(refNode) || '';
        if (t) parts.push(t);
      }
      return parts.join(' ').trim();
    };

    const inspectDescendantIconHints = (
      rootIdx: number
    ): { svgTitle: string; imgAlt: string; iconClasses: string } => {
      let svgTitle = '';
      let imgAlt = '';
      const clsParts: string[] = [];
      const queue: number[] = [...(childrenByParent.get(rootIdx) ?? [])];
      let visited = 0;
      while (queue.length > 0 && visited < 24) {
        const sub = queue.shift()!;
        visited++;
        const sTag = getStr(nodes.nodeName?.[sub]).toLowerCase();
        const sAttrs = getAttrs(sub);
        if (sTag === 'title' && !svgTitle) {
          const t = childTextByParent.get(sub) || layoutTextByNode.get(sub) || '';
          if (t) svgTitle = t;
        } else if (sTag === 'img' && sAttrs['alt'] && !imgAlt) {
          imgAlt = sAttrs['alt'];
        } else if (sAttrs['aria-label'] && !svgTitle) {
          svgTitle = sAttrs['aria-label'];
        }
        if (sAttrs['class']) {
          clsParts.push(sAttrs['class']);
        }
        const kids = childrenByParent.get(sub);
        if (kids) {
          for (const k of kids) queue.push(k);
        }
      }
      return { svgTitle, imgAlt, iconClasses: clsParts.join(' ') };
    };

    const isInsideShadowRoot = (nodeIdx: number): boolean => {
      if (shadowRootSet.size === 0) return false;
      let cur = parentIndices[nodeIdx];
      let guard = 0;
      while (typeof cur === 'number' && cur >= 0 && guard < 40) {
        if (shadowRootSet.has(cur)) return true;
        const p = parentIndices[cur];
        if (p === cur) break;
        cur = p;
        guard++;
      }
      return false;
    };

    // Helper to extract concise text from a card ancestor subtree (title + status badge)
    const extractParentCardContext = (
      nodeIdx: number,
      ownLabel: string,
      opts?: { allowGenericDiv?: boolean; excludedAncestors?: Set<number> }
    ): string | undefined => {
      const lowerOwn = ownLabel.trim().toLowerCase();
      const allowGenericDiv = Boolean(opts?.allowGenericDiv);
      const excluded = opts?.excludedAncestors;
      let cur = parentIndices[nodeIdx];
      for (let depth = 0; depth < 5 && typeof cur === 'number' && cur >= 0; depth++) {
        if (excluded?.has(cur)) break;
        const cTag = getStr(nodes.nodeName?.[cur]).toLowerCase();
        if (cTag === 'body' || cTag === 'html' || cTag === 'main') break;
        const cAttrs = getAttrs(cur);
        const cRole = (cAttrs['role'] ?? '').toLowerCase();
        const cClass = cAttrs['class'] ?? '';

        const isSemanticCard =
          cTag === 'article' ||
          cTag === 'li' ||
          cTag === 'tr' ||
          cTag === 'section' ||
          cRole === 'listitem' ||
          cRole === 'row' ||
          cRole === 'article' ||
          (cTag === 'div' && CARD_CONTAINER_CLASS_RE.test(cClass)) ||
          (allowGenericDiv && (cTag === 'div' || cTag === 'td' || cTag === 'figure' || cTag === 'fieldset'));

        if (isSemanticCard) {
          // BFS limited to 40 descendants to find heading title + status badge
          let titleText = '';
          let statusText = '';
          const queue: number[] = [cur];
          let visited = 0;
          while (queue.length > 0 && visited < 40) {
            const sub = queue.shift()!;
            visited++;
            if (sub === nodeIdx) continue;
            const subTag = getStr(nodes.nodeName?.[sub]).toLowerCase();
            const subAttrs = getAttrs(sub);
            const subRole = (subAttrs['role'] ?? '').toLowerCase();
            const subBackend = nodes.backendNodeId?.[sub];
            const subAxName =
              typeof subBackend === 'number' ? axByBackendId.get(subBackend)?.name?.value : undefined;

            const rawSubText =
              subAxName || childTextByParent.get(sub) || layoutTextByNode.get(sub) || '';
            const cleanedSub = sanitizeWireText(rawSubText, 48);

            if (cleanedSub && cleanedSub.toLowerCase() !== lowerOwn) {
              const isHeading =
                subTag === 'h1' ||
                subTag === 'h2' ||
                subTag === 'h3' ||
                subTag === 'h4' ||
                subTag === 'h5' ||
                subTag === 'h6' ||
                subRole === 'heading' ||
                subTag === 'strong' ||
                /\b(title|name|heading)\b/i.test(subAttrs['class'] ?? '');
              const statusMatch = cleanedSub.match(STATUS_BADGE_RE);

              if (statusMatch && !statusText) {
                statusText = sanitizeWireText(statusMatch[1], 18);
              }
              if (isHeading && !titleText) {
                titleText = sanitizeWireText(cleanedSub, 34);
              } else if (
                !titleText &&
                subTag !== 'button' &&
                subTag !== 'a' &&
                subRole !== 'button' &&
                subRole !== 'link' &&
                !STATUS_BADGE_RE.test(cleanedSub) &&
                cleanedSub.length >= 3
              ) {
                titleText = sanitizeWireText(cleanedSub, 34);
              }
            }

            const kids = childrenByParent.get(sub);
            if (kids) {
              for (const k of kids) {
                if (k !== nodeIdx) queue.push(k);
              }
            }
          }

          if (titleText && statusText && !titleText.toLowerCase().includes(statusText.toLowerCase())) {
            return sanitizeWireText(`${titleText} · ${statusText}`, 44);
          }
          if (titleText) return sanitizeWireText(titleText, 44);
          if (statusText) return sanitizeWireText(statusText, 30);
        }

        const nextP = parentIndices[cur];
        if (nextP === cur) break;
        cur = nextP;
      }
      return undefined;
    };
    docContextExtractors[di] = extractParentCardContext;

    // First pass over layout to capture labels, modals, opaque occluders, scroll panes & prose
    const landmarkByNode = new Map<number, LayoutZone>();
    for (let li = 0; li < layout.nodeIndex.length; li++) {
      const ni = layout.nodeIndex[li];
      const rectArr = layout.bounds[li];
      if (!rectArr || rectArr.length < 4) continue;

      const styleRow = layout.styles[li] ?? [];
      const display = getStr(styleRow[0]);
      const visibility = getStr(styleRow[1]);
      const opacity = parseFloat(getStr(styleRow[2]) || '1');
      const pointerEvents = getStr(styleRow[3]);
      const overflow = getStr(styleRow[4]);
      const overflowY = getStr(styleRow[5]);
      const position = getStr(styleRow[6]);
      const zIndex = parseInt(getStr(styleRow[7]) || '0', 10) || 0;
      const bgColor = getStr(styleRow[9]);

      if (display === 'none' || visibility === 'hidden' || visibility === 'collapse' || opacity === 0) {
        continue;
      }

      const vx = rectArr[0] + frameOffset.x - viewport.scrollX;
      const vy = rectArr[1] + frameOffset.y - viewport.scrollY;
      const w = rectArr[2];
      const h = rectArr[3];
      const paintOrder = layout.paintOrders?.[li] ?? li;

      const tag = getStr(nodes.nodeName?.[ni]).toLowerCase();
      const attrs = getAttrs(ni);
      const role = (attrs['role'] ?? '').toLowerCase();

      // Detect inner scrollable containers from CDP computed styles (fallback when frameBridge absent)
      if (
        tag !== 'body' &&
        tag !== 'html' &&
        w >= 140 &&
        h >= 120 &&
        (overflowY === 'auto' ||
          overflowY === 'scroll' ||
          overflowY === 'overlay' ||
          overflow === 'auto' ||
          overflow === 'scroll') &&
        cdpScrollPanes.length < 4
      ) {
        const idHint = attrs['id'] ? `#${attrs['id']}` : '';
        const clsHint =
          !idHint && attrs['class'] ? `.${attrs['class'].trim().split(/\s+/)[0].slice(0, 20)}` : '';
        cdpScrollPanes.push({
          paneId: `S${cdpScrollPanes.length + 1}`,
          tag,
          selectorHint: `${tag}${idHint || clsHint}`.slice(0, 32),
          frameId: frameOffset.frameId,
          rect: {
            cx: Math.round(vx + w / 2),
            cy: Math.round(vy + h / 2),
            w: Math.round(w),
            h: Math.round(h),
          },
          scrollTop: 0,
          scrollHeight: Math.round(h),
          clientHeight: Math.round(h),
          maxScrollTop: 0,
          scrollPercent: 0,
        });
      }

      // Collect visible non-button viewport prose from CDP DOMSnapshot (when frameBridge prose is absent)
      if (
        !input.frameBridge?.viewportText &&
        cdpProseChars < 680 &&
        vy + h >= 0 &&
        vy <= viewport.clientHeight &&
        vx + w >= 0 &&
        vx <= viewport.clientWidth &&
        (tag === 'p' ||
          tag === 'span' ||
          tag === 'td' ||
          tag === 'th' ||
          tag === 'dd' ||
          tag === 'dt' ||
          tag === 'blockquote' ||
          role === 'status' ||
          role === 'alert')
      ) {
        const rawProse = childTextByParent.get(ni) || layoutTextByNode.get(ni) || '';
        const cleanedProse = sanitizeWireText(rawProse, 140);
        if (cleanedProse.length >= 6) {
          const norm = cleanedProse.toLowerCase();
          if (!seenProseNorm.has(norm)) {
            seenProseNorm.add(norm);
            cdpProsePieces.push(cleanedProse);
            cdpProseChars += cleanedProse.length + 3;
          }
        }
      }

      if (tag === 'label' && attrs['for'] && w >= 4 && h >= 4) {
        labelRectByForId.set(attrs['for'], {
          rect: {
            x: Math.round(vx),
            y: Math.round(vy),
            w: Math.round(w),
            h: Math.round(h),
            cx: Math.round(vx + w / 2),
            cy: Math.round(vy + h / 2),
          },
          text: childTextByParent.get(ni) ?? layoutTextByNode.get(ni) ?? '',
        });
      }

      // Landmark classification for ancestor lookup
      const isDialog =
        role === 'dialog' ||
        role === 'alertdialog' ||
        attrs['aria-modal'] === 'true' ||
        (tag === 'dialog' && attrs['open'] !== undefined);

      if (isDialog && w >= 120 && h >= 80) {
        landmarkByNode.set(ni, 'MODAL');
        modalBoxes.push({
          x0: vx,
          y0: vy,
          x1: vx + w,
          y1: vy + h,
          paintOrder,
          nodeIndex: ni,
          docIndex: di,
          isModal: true,
        });
      } else if (tag === 'header' || role === 'banner' || (tag === 'nav' && vy < 120)) {
        landmarkByNode.set(ni, 'HEADER');
      } else if (tag === 'footer' || role === 'contentinfo') {
        landmarkByNode.set(ni, 'FOOTER');
      } else if (tag === 'aside' || role === 'complementary') {
        landmarkByNode.set(ni, vx >= viewport.clientWidth * 0.55 ? 'SIDEBAR' : 'LEFT-LIST');
      } else if (tag === 'main' || role === 'main') {
        landmarkByNode.set(ni, 'MAIN');
      }

      // Record high-layer opaque occluders (modals, sticky bars, fixed drawers)
      if (
        (isDialog || position === 'fixed' || position === 'sticky' || zIndex >= 10) &&
        pointerEvents !== 'none' &&
        opacity > 0.1 &&
        (isDialog || isOpaqueBackground(bgColor)) &&
        w >= 40 &&
        h >= 24
      ) {
        occluders.push({
          x0: vx,
          y0: vy,
          x1: vx + w,
          y1: vy + h,
          paintOrder,
          nodeIndex: ni,
          docIndex: di,
          isModal: isDialog,
        });
      }
    }

    const resolveZone = (ni: number, rect: SpatialRect): LayoutZone => {
      let cur = ni;
      let depth = 0;
      while (cur >= 0 && depth < 40) {
        const lm = landmarkByNode.get(cur);
        if (lm) return lm;
        const p = parentIndices[cur];
        if (typeof p !== 'number' || p < 0 || p === cur) break;
        cur = p;
        depth++;
      }

      // Geometric fallback when no explicit landmark ancestor exists
      if (rect.y >= 0 && rect.y < 100 && rect.h <= 110) return 'HEADER';
      if (rect.y > viewport.clientHeight - 75 && rect.y <= viewport.clientHeight + 20) return 'FOOTER';
      if (rect.x + rect.w <= viewport.clientWidth * 0.45 && rect.x < 120) return 'LEFT-LIST';
      if (rect.x >= viewport.clientWidth * 0.65) return 'SIDEBAR';
      return 'MAIN';
    };

    // Second pass: extract semantic interactive & heading elements
    for (let li = 0; li < layout.nodeIndex.length; li++) {
      const ni = layout.nodeIndex[li];
      const rectArr = layout.bounds[li];
      if (!rectArr || rectArr.length < 4) continue;

      const styleRow = layout.styles[li] ?? [];
      const display = getStr(styleRow[0]);
      const visibility = getStr(styleRow[1]);
      const opacity = parseFloat(getStr(styleRow[2]) || '1');
      const pointerEvents = getStr(styleRow[3]);

      const tag = getStr(nodes.nodeName?.[ni]).toLowerCase();
      const attrs = getAttrs(ni);
      const inputType = (attrs['type'] ?? '').toLowerCase();
      const isFileInput = tag === 'input' && inputType === 'file';
      const isRadioOrCheckbox = tag === 'input' && (inputType === 'radio' || inputType === 'checkbox');

      // File inputs are frequently styled display:none or 1x1px; keep them if present
      if (!isFileInput) {
        if (display === 'none' || visibility === 'hidden' || visibility === 'collapse') continue;
        if (opacity === 0 && !isRadioOrCheckbox) continue;
        if (pointerEvents === 'none' && !isRadioOrCheckbox) continue;
      }

      let vx = rectArr[0] + frameOffset.x - viewport.scrollX;
      let vy = rectArr[1] + frameOffset.y - viewport.scrollY;
      let w = rectArr[2];
      let h = rectArr[3];
      let boundLabelText = '';

      // Bind visually hidden radio/checkbox to its associated <label>
      if (isRadioOrCheckbox && (w <= 2 || h <= 2 || opacity === 0)) {
        const forLabel = attrs['id'] ? labelRectByForId.get(attrs['id']) : undefined;
        if (forLabel) {
          vx = forLabel.rect.x;
          vy = forLabel.rect.y;
          w = forLabel.rect.w;
          h = forLabel.rect.h;
          boundLabelText = forLabel.text;
        }
      }

      if (!isFileInput && (w < 2 || h < 2)) continue;

      const backendNodeId = nodes.backendNodeId?.[ni] ?? di * 100_000 + ni;
      const axNode = axByBackendId.get(backendNodeId);
      const tabIndexNum =
        attrs['tabindex'] !== undefined ? parseInt(attrs['tabindex'], 10) : Number.NaN;
      const hasInteractiveTabIndex = Number.isFinite(tabIndexNum) && tabIndexNum >= 0;
      const isClickable =
        clickableSet.has(ni) ||
        getStr(styleRow[8]) === 'pointer' ||
        attrs['onclick'] !== undefined ||
        hasInteractiveTabIndex;

      const compactRole = mapAxRoleToCompact(
        axNode?.role?.value,
        tag,
        attrs,
        isClickable
      );
      if (!compactRole) continue;

      const ariaLabelledByText = resolveAriaLabelledBy(attrs['aria-labelledby']);
      const rawLabel =
        axNode?.name?.value ||
        attrs['aria-label'] ||
        ariaLabelledByText ||
        attrs['placeholder'] ||
        attrs['title'] ||
        boundLabelText ||
        childTextByParent.get(ni) ||
        layoutTextByNode.get(ni) ||
        attrs['name'] ||
        attrs['data-automation-id'] ||
        '';

      let label = sanitizeWireText(rawLabel, 56);
      // Icon-only button labeling: never drop or leave "" on icon-only buttons!
      if (!label && compactRole === 'btn') {
        const iconHints = inspectDescendantIconHints(ni);
        label = synthesizeIconButtonLabel({
          ariaLabel: attrs['aria-label'],
          ariaLabelledByText,
          title: attrs['title'],
          svgTitle: iconHints.svgTitle,
          imgAlt: iconHints.imgAlt,
          dataTestId: attrs['data-testid'] || attrs['data-test'] || attrs['data-action'],
          id: attrs['id'],
          name: attrs['name'],
          classNames: `${attrs['class'] ?? ''} ${iconHints.iconClasses}`.trim(),
        });
      }
      // Skip nameless non-form decorative cards/links/headings
      if (!label && !FORM_CONTROL_ROLES.has(compactRole)) continue;

      const rect: SpatialRect = {
        x: Math.round(vx),
        y: Math.round(vy),
        w: Math.round(Math.max(1, w)),
        h: Math.round(Math.max(1, h)),
        cx: Math.round(vx + Math.max(1, w) / 2),
        cy: Math.round(vy + Math.max(1, h) / 2),
      };

      const sensitiveInfo = detectSensitiveField(attrs, label, tag);
      const isSensitive = sensitiveInfo.isSensitive;
      const sensitiveKind = sensitiveInfo.sensitiveKind;

      const rawVal =
        inputValueMap.get(ni) ??
        (typeof axNode?.value?.value === 'string' ? axNode.value.value : undefined) ??
        (tag === 'input' || tag === 'textarea' ? attrs['value'] : undefined);

      let value: string | undefined;
      if (isSensitive && rawVal && rawVal.length > 0) {
        value = '••••';
      } else if (
        compactRole === 'input' ||
        compactRole === 'search' ||
        compactRole === 'textarea' ||
        compactRole === 'select' ||
        compactRole === 'combobox'
      ) {
        value = sanitizeWireText(rawVal ?? '', 48);
      }

      const flags: SpatialElementFlag[] = [];
      if (attrs['required'] !== undefined || attrs['aria-required'] === 'true' || getAxPropBool(axNode, 'required')) {
        flags.push('req');
      }
      if (attrs['disabled'] !== undefined || attrs['aria-disabled'] === 'true' || getAxPropBool(axNode, 'disabled')) {
        flags.push('dis');
      }
      if (checkedSet.has(ni) || attrs['aria-checked'] === 'true' || getAxPropBool(axNode, 'checked')) {
        flags.push('chk');
      }
      if (selectedSet.has(ni) || attrs['aria-selected'] === 'true' || getAxPropBool(axNode, 'selected')) {
        flags.push('sel');
      }
      if (attrs['aria-expanded'] === 'true' || getAxPropBool(axNode, 'expanded')) {
        flags.push('exp');
      }
      if (attrs['aria-invalid'] === 'true' || getAxPropBool(axNode, 'invalid')) {
        flags.push('inv');
      }
      if (getAxPropBool(axNode, 'focused')) {
        flags.push('foc');
      }

      const isIrreversibleHint =
        (compactRole === 'btn' || compactRole === 'link') && IRREVERSIBLE_LABEL_RE.test(label);

      const isPrimaryCta =
        compactRole === 'btn' &&
        (inputType === 'submit' ||
          PRIMARY_CTA_RE.test(label) ||
          /primary|cta|submit/i.test(attrs['class'] ?? ''));
      if (isPrimaryCta) {
        flags.push('pri');
      }

      const zone = resolveZone(ni, rect);
      const paintOrder = layout.paintOrders?.[li] ?? li;
      const isOffscreen =
        !isFileInput &&
        (rect.cy < -100 ||
          rect.cy > viewport.clientHeight + 150 ||
          rect.cx < -100 ||
          rect.cx > viewport.clientWidth + 150);

      // Record all H1-H3 headings (including offscreen) into whole-page outline
      if ((compactRole === 'h1' || compactRole === 'h2' || compactRole === 'h3') && label) {
        const outlineKey = label.toLowerCase();
        if (!seenOutlineKeys.has(outlineKey) && cdpOutline.length < 24) {
          seenOutlineKeys.add(outlineKey);
          const absY = Math.round(rectArr[1] + frameOffset.y);
          cdpOutline.push({
            level: compactRole === 'h1' ? 1 : compactRole === 'h2' ? 2 : 3,
            text: sanitizeWireText(label, 52),
            y: absY,
          });
        }
      }

      // Bind parent card/row context for generic action buttons/links
      let parentContext: string | undefined;
      if ((compactRole === 'btn' || compactRole === 'link') && isGenericActionLabel(label)) {
        parentContext = extractParentCardContext(ni, label);
      }

      // Defer compact refId assignment until AFTER occlusion pruning & culling
      const refId = 0;

      const priorityScore = computePriorityScore(compactRole, zone, flags, isOffscreen);

      const inShadowDom = isInsideShadowRoot(ni);

      rawCandidates.push({
        element: {
          refId,
          backendNodeId,
          frameId: frameOffset.frameId,
          ...(inShadowDom ? { inShadowDom: true } : {}),
          parentContext,
          role: compactRole,
          label,
          value,
          flags,
          zone,
          rect,
          paintOrder,
          isSensitive: isSensitive || undefined,
          sensitiveKind: sensitiveKind || undefined,
          isIrreversibleHint: isIrreversibleHint || undefined,
        },
        docIndex: di,
        nodeIndex: ni,
        parentIndex: parentIndices[ni] ?? -1,
        isOffscreen,
        priorityScore,
      });
    }
  }

  // Merge cross-origin OOPIF elements from frameBridge (avoiding duplicates with CDP nodes)
  if (input.frameBridge?.elements?.length) {
    let oopifPaint = 50_000;
    for (const fe of input.frameBridge.elements) {
      const duplicate = rawCandidates.some(
        (c) =>
          c.element.label.toLowerCase() === fe.label.toLowerCase() &&
          Math.abs(c.element.rect.cx - fe.rect.cx) <= 16 &&
          Math.abs(c.element.rect.cy - fe.rect.cy) <= 16
      );
      if (duplicate) continue;

      const isOffscreen =
        fe.role !== 'file' &&
        (fe.rect.cy < -100 ||
          fe.rect.cy > viewport.clientHeight + 150 ||
          fe.rect.cx < -100 ||
          fe.rect.cx > viewport.clientWidth + 150);

      const zone: LayoutZone =
        fe.rect.y >= 0 && fe.rect.y < 100 && fe.rect.h <= 110
          ? 'HEADER'
          : fe.rect.x + fe.rect.w <= viewport.clientWidth * 0.45 && fe.rect.x < 120
            ? 'LEFT-LIST'
            : fe.rect.x >= viewport.clientWidth * 0.65
              ? 'SIDEBAR'
              : 'MAIN';

      rawCandidates.push({
        element: {
          refId: 0,
          backendNodeId: fe.syntheticBackendNodeId,
          frameId: fe.frameId,
          frameIndex: fe.frameIndex,
          ...(fe.inShadowDom ? { inShadowDom: true } : {}),
          parentContext: fe.parentContext,
          scrollContainerId: fe.scrollContainerId,
          role: fe.role,
          label: sanitizeWireText(fe.label, 56),
          value: fe.value,
          flags: fe.flags,
          zone,
          rect: fe.rect,
          paintOrder: oopifPaint++,
          isSensitive: fe.isSensitive,
          sensitiveKind: fe.sensitiveKind,
          isIrreversibleHint: fe.isIrreversibleHint,
        },
        docIndex: -1,
        nodeIndex: -1,
        parentIndex: -1,
        isOffscreen,
        priorityScore: computePriorityScore(fe.role, zone, fe.flags, isOffscreen),
      });
    }
  }

  // Helper to check if occluderNodeIdx is an ancestor of candidateNodeIdx in the same document
  const isAncestor = (docIndex: number, ancestorIdx: number, nodeIdx: number): boolean => {
    const parents = docParentArrays[docIndex];
    if (!parents) return false;
    let cur = nodeIdx;
    let guard = 0;
    while (cur >= 0 && guard < 60) {
      if (cur === ancestorIdx) return true;
      const p = parents[cur];
      if (typeof p !== 'number' || p < 0 || p === cur) return false;
      cur = p;
      guard++;
    }
    return false;
  };

  // 4. Modal Isolation & Paint-Order Hit-Test Occlusion Pruning
  const topModal =
    modalBoxes.length > 0
      ? modalBoxes.reduce((best, cur) => (cur.paintOrder >= best.paintOrder ? cur : best), modalBoxes[0])
      : null;

  const hasActiveModal = topModal !== null;

  const unoccluded = rawCandidates.filter((cand) => {
    const el = cand.element;

    // Modal shortcut: when a modal is open, keep only modal elements (and alerts)
    if (topModal) {
      const insideModal =
        el.zone === 'MODAL' ||
        el.role === 'alert' ||
        (cand.docIndex === topModal.docIndex &&
          isAncestor(cand.docIndex, topModal.nodeIndex, cand.nodeIndex)) ||
        el.paintOrder >= topModal.paintOrder;
      if (!insideModal) return false;
      if (el.zone !== 'MODAL' && el.paintOrder >= topModal.paintOrder) {
        el.zone = 'MODAL';
      }
    }

    // General paint-order occlusion check
    if (el.role !== 'file') {
      for (const occ of occluders) {
        if (occ.paintOrder <= el.paintOrder) continue;
        if (occ.docIndex === cand.docIndex && isAncestor(cand.docIndex, occ.nodeIndex, cand.nodeIndex)) {
          continue;
        }
        if (
          el.rect.cx > occ.x0 &&
          el.rect.cx < occ.x1 &&
          el.rect.cy > occ.y0 &&
          el.rect.cy < occ.y1
        ) {
          return false;
        }
      }
    }

    return true;
  });

  // Deduplicate by backendNodeId (keep higher paintOrder)
  const dedupedMap = new Map<number, InternalCandidate>();
  for (const cand of unoccluded) {
    const existing = dedupedMap.get(cand.element.backendNodeId);
    if (!existing || cand.element.paintOrder > existing.element.paintOrder) {
      dedupedMap.set(cand.element.backendNodeId, cand);
    }
  }
  const kept = Array.from(dedupedMap.values());

  // 4b. Disambiguate ALL duplicate interactive elements sharing the same role + normalized label
  //     by walking up 1-5 ancestor containers (including plain <div> cards) while excluding
  //     any ancestor that wraps multiple duplicates in the same group.
  const duplicateGroups = new Map<string, InternalCandidate[]>();
  for (const cand of kept) {
    if (!INTERACTIVE_ROLES.has(cand.element.role)) continue;
    const normLbl = cand.element.label.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!normLbl) continue;
    const key = `${cand.element.role}:${normLbl}`;
    const grp = duplicateGroups.get(key);
    if (grp) grp.push(cand);
    else duplicateGroups.set(key, [cand]);
  }

  for (const group of duplicateGroups.values()) {
    if (group.length < 2) continue;

    // Group duplicates by document so we can compute shared ancestors to exclude
    const byDoc = new Map<number, InternalCandidate[]>();
    for (const c of group) {
      if (c.docIndex < 0 || c.nodeIndex < 0) continue;
      const arr = byDoc.get(c.docIndex);
      if (arr) arr.push(c);
      else byDoc.set(c.docIndex, [c]);
    }

    for (const [docIdx, docGroup] of byDoc.entries()) {
      const extractor = docContextExtractors[docIdx];
      const parents = docParentArrays[docIdx];
      if (!extractor || !parents) continue;

      // Count how many duplicates in this group descend from each ancestor node
      const ancestorCounts = new Map<number, number>();
      for (const c of docGroup) {
        let cur = parents[c.nodeIndex];
        let depth = 0;
        while (typeof cur === 'number' && cur >= 0 && depth < 10) {
          ancestorCounts.set(cur, (ancestorCounts.get(cur) ?? 0) + 1);
          const next = parents[cur];
          if (next === cur) break;
          cur = next;
          depth++;
        }
      }

      const sharedAncestors = new Set<number>();
      for (const [ancIdx, cnt] of ancestorCounts.entries()) {
        if (cnt > 1) sharedAncestors.add(ancIdx);
      }

      for (const c of docGroup) {
        if (!c.element.parentContext) {
          c.element.parentContext = extractor(c.nodeIndex, c.element.label, {
            allowGenericDiv: true,
            excludedAncestors: sharedAncestors,
          });
        }
      }
    }
  }

  // Merge outline & scroll panes from frameBridge + CDP
  const mergedOutline: PageOutlineItem[] = [];
  const mergedOutlineSeen = new Set<string>();
  for (const item of [...(input.frameBridge?.outline ?? []), ...cdpOutline]) {
    const k = item.text.toLowerCase();
    if (!k || mergedOutlineSeen.has(k)) continue;
    mergedOutlineSeen.add(k);
    mergedOutline.push(item);
  }
  mergedOutline.sort((a, b) => a.y - b.y);

  const scrollContainers: ScrollContainerInfo[] =
    input.frameBridge?.scrollContainers && input.frameBridge.scrollContainers.length > 0
      ? input.frameBridge.scrollContainers
      : cdpScrollPanes;

  const rawViewportText = input.frameBridge?.viewportText
    ? sanitizeWireText(input.frameBridge.viewportText, 760)
    : sanitizeWireText(cdpProsePieces.join(' · '), 760);

  const preSnapshot: SpatialSnapshot = {
    snapshotId: '',
    tabId,
    url,
    title: sanitizeWireText(title, 60),
    capturedAt: 0,
    viewport,
    hasActiveModal,
    elements: kept.map((c) => c.element),
    outline: mergedOutline.length > 0 ? mergedOutline : undefined,
    scrollContainers: scrollContainers.length > 0 ? scrollContainers : undefined,
    viewportText: rawViewportText || undefined,
    zoneBounds: {},
    wireText: '',
    estimatedTokens: 0,
    wasTruncated: false,
  };
  const siteProfile = classifySiteArchetype(preSnapshot);

  // 5. Serialize with Priority Culling & Compact Ref ID Assignment to guarantee <= 950 tokens
  const { wireText, elements, zoneBounds, estimatedTokens, wasTruncated } = serializeWithBudget(
    kept,
    title,
    url,
    viewport,
    {
      outline: mergedOutline,
      scrollContainers,
      viewportText: rawViewportText,
      siteProfile,
      previousRefMap,
      nextRefStart: input.nextRefStart,
    }
  );

  return {
    snapshotId: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    tabId,
    url,
    title: sanitizeWireText(title, 60),
    capturedAt: Date.now(),
    viewport,
    hasActiveModal,
    siteProfile,
    elements,
    outline: mergedOutline.length > 0 ? mergedOutline : undefined,
    scrollContainers: scrollContainers.length > 0 ? scrollContainers : undefined,
    viewportText: rawViewportText || undefined,
    zoneBounds,
    wireText,
    estimatedTokens,
    wasTruncated,
  };
}

function computePriorityScore(
  role: SpatialElementRole,
  zone: LayoutZone,
  flags: SpatialElementFlag[],
  isOffscreen: boolean
): number {
  let score = 50;
  if (zone === 'MODAL') score += 40;
  else if (zone === 'MAIN') score += 20;
  else if (zone === 'HEADER') score += 10;
  else if (zone === 'LEFT-LIST') score += 5;
  else if (zone === 'FOOTER') score -= 10;

  if (FORM_CONTROL_ROLES.has(role)) score += 25;
  if (role === 'alert') score += 35;
  if (flags.includes('pri')) score += 20;
  if (flags.includes('req') || flags.includes('inv')) score += 15;
  if (role === 'h1' || role === 'h2' || role === 'h3') score -= 15;
  if (isOffscreen) score -= 35;
  return score;
}

export function formatElementLine(el: SpatialElement, prefix = '  '): string {
  if (el.role === 'h1' || el.role === 'h2' || el.role === 'h3') {
    return `${prefix}${el.role} "${el.label}" @${el.rect.cx},${el.rect.cy}`;
  }
  const ctxPart = el.parentContext ? ` ctx="${el.parentContext}"` : '';
  const flagPart = el.flags.length > 0 ? ` (${el.flags.join(',')})` : '';
  const valPart = el.value !== undefined ? ` val="${el.value}"` : '';
  return `${prefix}[${el.refId}] ${el.role} "${el.label}"${ctxPart}${flagPart}${valPart} @${el.rect.cx},${el.rect.cy} (${el.rect.w}x${el.rect.h})`;
}

interface SerializeExtras {
  outline: PageOutlineItem[];
  scrollContainers: ScrollContainerInfo[];
  viewportText: string;
  siteProfile?: SiteAdaptationProfile;
  previousRefMap?: Map<number, number>;
  nextRefStart?: number;
}

/**
 * Assigns compact monotonic refIds strictly to emitted interactive elements while
 * preserving prior refIds from previousRefMap for same-page delta stability.
 */
export function assignCompactRefIds(
  elements: SpatialElement[],
  previousRefMap?: Map<number, number>,
  nextRefStart?: number
): void {
  const usedRefs = new Set<number>();

  // First pass: restore stable refIds for elements present in previousRefMap
  if (previousRefMap && previousRefMap.size > 0) {
    for (const el of elements) {
      if (!INTERACTIVE_ROLES.has(el.role)) {
        el.refId = 0;
        continue;
      }
      const prior = previousRefMap.get(el.backendNodeId);
      if (typeof prior === 'number' && prior > 0) {
        el.refId = prior;
        usedRefs.add(prior);
      } else {
        el.refId = 0;
      }
    }
  } else {
    for (const el of elements) {
      el.refId = 0;
    }
  }

  // Second pass: assign compact monotonic refIds to newly emitted interactive elements
  let cursor =
    previousRefMap && previousRefMap.size > 0
      ? Math.max(nextRefStart ?? 1, ...Array.from(usedRefs), 0) + (usedRefs.size > 0 && !nextRefStart ? 1 : 0)
      : 1;
  if (previousRefMap && previousRefMap.size > 0 && !nextRefStart) {
    let maxPrior = 0;
    for (const r of previousRefMap.values()) {
      if (r > maxPrior) maxPrior = r;
    }
    cursor = maxPrior + 1;
  }

  for (const el of elements) {
    if (!INTERACTIVE_ROLES.has(el.role)) {
      el.refId = 0;
      el.eRef = undefined;
      continue;
    }
    if (el.refId > 0) {
      el.eRef = `e${el.refId}`;
      continue;
    }
    while (usedRefs.has(cursor)) cursor++;
    el.refId = cursor++;
    el.eRef = `e${el.refId}`;
    usedRefs.add(el.refId);
  }
}

const MCP_ROLE_DISPLAY: Record<SpatialElementRole, string> = {
  btn: 'button',
  link: 'link',
  input: 'textbox',
  search: 'searchbox',
  textarea: 'textbox',
  select: 'combobox',
  combobox: 'combobox',
  checkbox: 'checkbox',
  radio: 'radio',
  switch: 'switch',
  tab: 'tab',
  option: 'option',
  file: 'file',
  card: 'card',
  alert: 'alert',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
};

const MCP_FLAG_DISPLAY: Partial<Record<SpatialElementFlag, string>> = {
  req: 'required',
  dis: 'disabled',
  chk: 'checked',
  sel: 'selected',
  exp: 'expanded',
  inv: 'invalid',
  foc: 'focused',
};

/**
 * Formats a SpatialSnapshot into a compact (< 4,000 tokens) accessibility + clickable
 * snapshot using canonical `e<N>` refs:
 *   e12 button "Details" (in: Blue shirt)
 * Visible (in-viewport) elements are emitted first; private/sensitive field values
 * are strictly rendered as `[hidden]`.
 */
export function formatMcpSnapshot(snapshot: SpatialSnapshot): string {
  const vp = snapshot.viewport;
  const maxScrollY = Math.max(0, vp.contentHeight - vp.clientHeight);
  const lines: string[] = [
    `PAGE: ${sanitizeWireText(snapshot.title, 72)} | ${shortenUrl(snapshot.url, 100)}`,
    `VIEWPORT: ${vp.clientWidth}x${vp.clientHeight} | SCROLL: ${vp.scrollY}/${maxScrollY}px${snapshot.hasActiveModal ? ' | MODAL: active' : ''}`,
  ];

  if (snapshot.outline && snapshot.outline.length > 0) {
    const headings = snapshot.outline
      .slice(0, 10)
      .map((h) => `h${h.level} "${sanitizeWireText(h.text, 48)}"`)
      .join(' | ');
    lines.push(`HEADINGS: ${headings}`);
  }

  const isInViewport = (el: SpatialElement): boolean =>
    el.rect.cx >= 0 &&
    el.rect.cx <= vp.clientWidth &&
    el.rect.cy >= 0 &&
    el.rect.cy <= vp.clientHeight;

  const interactive = snapshot.elements.filter((el) => el.refId > 0);
  const visible = interactive.filter(isInViewport);
  const offscreen = interactive.filter((el) => !isInViewport(el));
  const ordered = [...visible, ...offscreen];

  const formatLine = (el: SpatialElement): string => {
    const eRef = el.eRef || `e${el.refId}`;
    const roleName = MCP_ROLE_DISPLAY[el.role] ?? el.role;
    const ctxPart = el.parentContext ? ` (in: ${el.parentContext})` : '';
    const flagNames = el.flags
      .map((f) => MCP_FLAG_DISPLAY[f])
      .filter((f): f is string => Boolean(f));
    const flagsPart = flagNames.length > 0 ? ` [${flagNames.join(', ')}]` : '';
    const framePart =
      typeof el.frameIndex === 'number' && el.frameIndex > 0
        ? ` [iframe:${el.frameIndex}]`
        : el.inShadowDom
          ? ' [shadow]'
          : '';
    let valPart = '';
    if (el.isSensitive) {
      valPart = ' val="[hidden]"';
    } else if (el.value !== undefined && el.value.length > 0) {
      valPart = ` val="${el.value}"`;
    }
    return `${eRef} ${roleName} "${el.label}"${ctxPart}${valPart}${flagsPart}${framePart}`;
  };

  let omitted = 0;
  for (const el of ordered) {
    const line = formatLine(el);
    const projected = estimateTokens([...lines, line, `...(+1 more)`].join('\n'));
    if (projected > MCP_SNAPSHOT_MAX_TOKENS) {
      omitted++;
      continue;
    }
    lines.push(line);
  }

  if (omitted > 0) {
    lines.push(`...(+${omitted} more elements omitted to stay under ${MCP_SNAPSHOT_MAX_TOKENS} tokens)`);
  }

  return lines.join('\n');
}

function formatOutlineBlock(
  outline: PageOutlineItem[],
  scrollContainers: ScrollContainerInfo[],
  maxHeadings: number
): string[] {
  const block: string[] = [];
  const panes = scrollContainers.slice(0, 3);
  const headings = outline.slice(0, maxHeadings);

  if (panes.length === 0 && headings.length === 0) return block;

  block.push('[PAGE_OUTLINE]');
  if (panes.length > 0) {
    const paneStr = panes
      .map(
        (p) =>
          `[${p.paneId}] ${p.selectorHint} @${p.rect.cx},${p.rect.cy} (${p.scrollTop}/${p.maxScrollTop}px, ${p.scrollPercent}%)`
      )
      .join(' | ');
    block.push(`  SCROLL_PANES: ${paneStr}`);
  }
  if (headings.length > 0) {
    const headingStr = headings
      .map((h) => `y:${h.y} "${h.text}"${h.statusHint ? ` (${h.statusHint})` : ''}`)
      .join(' | ');
    block.push(`  OUTLINE: ${headingStr}`);
  }
  return block;
}

function serializeWithBudget(
  candidates: InternalCandidate[],
  title: string,
  url: string,
  viewport: ViewportMetrics,
  extras: SerializeExtras
): {
  wireText: string;
  elements: SpatialElement[];
  zoneBounds: Partial<Record<LayoutZone, { x0: number; x1: number; y0: number; y1: number }>>;
  estimatedTokens: number;
  wasTruncated: boolean;
} {
  const maxScrollY = Math.max(0, viewport.contentHeight - viewport.clientHeight);
  const headerLine = `PAGE: ${sanitizeWireText(title, 60)} | ${shortenUrl(url, 90)} | VP:${viewport.clientWidth}x${viewport.clientHeight} | SCROLL:${viewport.scrollY}/${maxScrollY}px`;

  // Apply staged culling passes if raw list is large
  let working = candidates.slice();
  let wasTruncated = false;

  const tryRender = (
    list: InternalCandidate[],
    enforceHardGuard: boolean,
    maxOutlineHeadings: number,
    maxProseChars: number
  ) => {
    const byZone = new Map<LayoutZone, SpatialElement[]>();
    for (const c of list) {
      const arr = byZone.get(c.element.zone) ?? [];
      arr.push(c.element);
      byZone.set(c.element.zone, arr);
    }

    // Sort items per zone and assign compact refIds strictly to this candidate render order
    const orderedForRefs: SpatialElement[] = [];
    for (const zone of ZONE_ORDER) {
      const items = byZone.get(zone);
      if (!items || items.length === 0) continue;
      items.sort((a, b) =>
        Math.abs(a.rect.y - b.rect.y) > 12 ? a.rect.y - b.rect.y : a.rect.x - b.rect.x
      );
      orderedForRefs.push(...items);
    }
    assignCompactRefIds(orderedForRefs, extras.previousRefMap, extras.nextRefStart);

    const lines: string[] = ['<PAGE_STATE>', headerLine];
    if (extras.siteProfile) {
      lines.push(
        `SITE: ${extras.siteProfile.archetype} | ${sanitizeWireText(extras.siteProfile.strategyHint, 90)}`
      );
    }

    // Append compact [PAGE_OUTLINE] header (headings + inner scroll panes)
    if (maxOutlineHeadings > 0 || extras.scrollContainers.length > 0) {
      const outlineLines = formatOutlineBlock(
        extras.outline,
        extras.scrollContainers,
        maxOutlineHeadings
      );
      lines.push(...outlineLines);
    }

    // Append compact [VIEWPORT_TEXT] digest
    if (maxProseChars > 0 && extras.viewportText) {
      const proseSnippet = sanitizeWireText(extras.viewportText, maxProseChars);
      if (proseSnippet) {
        lines.push('[VIEWPORT_TEXT]');
        lines.push(`  ${proseSnippet}`);
      }
    }

    const emittedElements: SpatialElement[] = [];
    const zoneBounds: Partial<Record<LayoutZone, { x0: number; x1: number; y0: number; y1: number }>> = {};
    let truncatedHere = false;

    for (const zone of ZONE_ORDER) {
      const items = byZone.get(zone);
      if (!items || items.length === 0) continue;

      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const el of items) {
        x0 = Math.min(x0, el.rect.x);
        y0 = Math.min(y0, el.rect.y);
        x1 = Math.max(x1, el.rect.x + el.rect.w);
        y1 = Math.max(y1, el.rect.y + el.rect.h);
      }
      zoneBounds[zone] = {
        x0: Math.max(0, Math.round(x0)),
        y0: Math.max(0, Math.round(y0)),
        x1: Math.round(x1),
        y1: Math.round(y1),
      };

      const zoneHeader = `[${zone} x:${zoneBounds[zone]!.x0}..${zoneBounds[zone]!.x1} y:${zoneBounds[zone]!.y0}..${zoneBounds[zone]!.y1}]`;
      if (enforceHardGuard) {
        const projected = estimateTokens([...lines, zoneHeader, '</PAGE_STATE>'].join('\n'));
        if (projected >= TOKEN_BUDGETS.FULL_SNAPSHOT_SOFT_GUARD) {
          truncatedHere = true;
          break;
        }
      }
      lines.push(zoneHeader);

      let omittedInZone = 0;
      for (const el of items) {
        const line = formatElementLine(el);
        if (enforceHardGuard) {
          const projected = estimateTokens(
            [...lines, line, '  ... (truncated to budget)', '</PAGE_STATE>'].join('\n')
          );
          if (projected >= TOKEN_BUDGETS.FULL_SNAPSHOT_MAX) {
            omittedInZone++;
            truncatedHere = true;
            continue;
          }
        }
        lines.push(line);
        if (INTERACTIVE_ROLES.has(el.role)) {
          emittedElements.push(el);
        }
      }

      if (omittedInZone > 0) {
        lines.push(`  ...(+${omittedInZone} more)`);
      }
    }

    lines.push('</PAGE_STATE>');
    const wireText = lines.join('\n');
    const estimatedTokens = estimateTokens(wireText);
    return { wireText, elements: emittedElements, zoneBounds, estimatedTokens, truncatedHere };
  };

  // Pass 0: Try full set with generous outline (8 headings) + prose (680 chars ~175 tokens)
  let attempt = tryRender(working, false, 8, 680);
  if (attempt.estimatedTokens <= TOKEN_BUDGETS.FULL_SNAPSHOT_MAX) {
    return {
      wireText: attempt.wireText,
      elements: attempt.elements,
      zoneBounds: attempt.zoneBounds,
      estimatedTokens: attempt.estimatedTokens,
      wasTruncated: false,
    };
  }

  wasTruncated = true;

  // Pass 1: Drop non-interactive headings in FOOTER & SIDEBAR + trim prose slightly
  working = working.filter(
    (c) =>
      !(
        (c.element.zone === 'FOOTER' || c.element.zone === 'SIDEBAR') &&
        (c.element.role === 'h1' || c.element.role === 'h2' || c.element.role === 'h3')
      )
  );
  attempt = tryRender(working, false, 6, 480);
  if (attempt.estimatedTokens <= TOKEN_BUDGETS.FULL_SNAPSHOT_MAX) {
    return { ...attempt, wasTruncated };
  }

  // Pass 2: Drop offscreen elements except primary CTAs & form controls
  working = working.filter(
    (c) => !c.isOffscreen || c.element.flags.includes('pri') || c.element.role === 'file'
  );
  attempt = tryRender(working, false, 6, 360);
  if (attempt.estimatedTokens <= TOKEN_BUDGETS.FULL_SNAPSHOT_MAX) {
    return { ...attempt, wasTruncated };
  }

  // Pass 3: Cap LEFT-LIST / SIDEBAR to 12 items and MAIN links to 25 while preserving 100% of form controls
  let leftCount = 0;
  let sidebarCount = 0;
  let mainLinkCount = 0;
  working = working.filter((c) => {
    if (FORM_CONTROL_ROLES.has(c.element.role)) return true;
    if (c.element.zone === 'LEFT-LIST') {
      leftCount++;
      return leftCount <= 12;
    }
    if (c.element.zone === 'SIDEBAR') {
      sidebarCount++;
      return sidebarCount <= 12;
    }
    if (c.element.zone === 'MAIN' && c.element.role === 'link') {
      mainLinkCount++;
      return mainLinkCount <= 25;
    }
    return true;
  });
  attempt = tryRender(working, false, 5, 280);
  if (attempt.estimatedTokens <= TOKEN_BUDGETS.FULL_SNAPSHOT_MAX) {
    return { ...attempt, wasTruncated };
  }

  // Pass 4: Sort by priorityScore and apply strict line-level hard guard <= 950 tokens
  working.sort((a, b) => b.priorityScore - a.priorityScore);
  attempt = tryRender(working, true, 4, 220);
  return {
    wireText: attempt.wireText,
    elements: attempt.elements,
    zoneBounds: attempt.zoneBounds,
    estimatedTokens: attempt.estimatedTokens,
    wasTruncated: true,
  };
}

/**
 * Live CDP + all-frames OOPIF capture helper used by the Background Orchestrator.
 */
export async function captureSpatialSnapshot(
  tabId: number,
  previousSnapshot?: SpatialSnapshot | null
): Promise<SpatialSnapshot> {
  const tab = await chrome.tabs.get(tabId);
  const url = tab.url ?? '';
  const title = tab.title ?? '';

  const [domSnapshot, axTree, layoutMetrics, frameBridge] = await Promise.all([
    debuggerManager.sendCommand<CdpDOMSnapshotResult>(tabId, 'DOMSnapshot.captureSnapshot', {
      computedStyles: [...SNAPSHOT_COMPUTED_STYLES],
      includeDOMRects: true,
      includePaintOrder: true,
      includeBlendedBackgroundColors: false,
      includeTextColorOpacities: false,
    }),
    debuggerManager.sendCommand<CdpAXTreeResult>(tabId, 'Accessibility.getFullAXTree', {
      depth: -1,
    }),
    debuggerManager.sendCommand<CdpLayoutMetricsResult>(tabId, 'Page.getLayoutMetrics'),
    collectAllFramesData(tabId).catch(() => null),
  ]);

  let previousRefMap: Map<number, number> | undefined;
  let nextRefStart = 1;
  if (previousSnapshot && isSameBaseUrl(previousSnapshot.url, url)) {
    previousRefMap = new Map<number, number>();
    for (const el of previousSnapshot.elements) {
      if (el.refId > 0) {
        previousRefMap.set(el.backendNodeId, el.refId);
        if (el.refId >= nextRefStart) nextRefStart = el.refId + 1;
      }
    }
  }

  const snapshot = distillSpatialSnapshot({
    tabId,
    url,
    title,
    domSnapshot,
    axTree,
    layoutMetrics,
    frameBridge,
    previousRefMap,
    nextRefStart,
  });

  // Stamp live data-jv-ref="e<N>" attributes + isolated-world ref map across all frames & Shadow DOMs
  await stampLiveRefsInFrames(tabId, snapshot.elements).catch(() => 0);

  return snapshot;
}

export function isSameBaseUrl(urlA: string, urlB: string): boolean {
  try {
    const a = new URL(urlA);
    const b = new URL(urlB);
    return a.origin === b.origin && a.pathname === b.pathname;
  } catch {
    return urlA === urlB;
  }
}
