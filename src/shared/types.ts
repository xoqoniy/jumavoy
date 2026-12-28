/**
 * Jumavoy Chrome Extension — Shared TypeScript Contracts
 * Author: Agent 2 (Planner & Extension Designer Agent)
 *
 * Shared across:
 *  - Side Panel UI (src/sidepanel/)
 *  - Background Service Worker & Orchestrator (src/background/)
 *  - CDP Perception & Execution Engine (src/background/cdp/)
 *  - Content Script Highlight Overlay (src/content/)
 */

// ============================================================================
// 1. Execution Modes, Provider Config & BYOK Verification
// ============================================================================

/**
 * 'turbo'  -> Autonomous end-to-end execution; pauses only on CAPTCHA/2FA/login walls.
 * 'review' -> Autonomously navigates & fills forms, pausing before Submit/Send/Pay/Delete.
 */
export type ExecutionMode = 'turbo' | 'review';

export type GeminiProviderMode = 'auto' | 'gemini-dev' | 'vertex-express' | 'custom';

export type ResolvedGeminiProvider = 'gemini-dev' | 'vertex-express' | 'custom';

export type GeminiModelId = string;

export type ModelRoutingPreference = 'auto' | 'flash-lite' | 'flash';

export interface ApiKeyConfig {
  /** User's Gemini API key (AIza... or AQ....), stored exclusively in chrome.storage.local */
  apiKey: string;
  /** User-selected provider mode (defaults to 'auto') */
  providerMode: GeminiProviderMode;
  /** Actual endpoint resolved during key verification */
  resolvedProvider: ResolvedGeminiProvider | null;
  /** Dynamically verified Flash-Lite model ID for this key */
  resolvedFlashLiteModel?: GeminiModelId;
  /** Dynamically verified Flash model ID for this key */
  resolvedFlashModel?: GeminiModelId;
  /** Optional custom proxy base URL when providerMode === 'custom' */
  customBaseUrl?: string;
  /** Model routing preference (defaults to 'auto') */
  modelPreference: ModelRoutingPreference;
  /** True once verifyKey() succeeds (including 429 valid-but-quota-full) */
  isVerified: boolean;
  /** Epoch ms of last successful verification */
  verifiedAt?: number;
}

export interface KeyVerificationResult {
  valid: boolean;
  resolvedProvider?: ResolvedGeminiProvider;
  /** Dynamically discovered working Flash-Lite model ID */
  resolvedFlashLiteModel?: GeminiModelId;
  /** Dynamically discovered working Flash model ID */
  resolvedFlashModel?: GeminiModelId;
  /** True when the key is valid but currently hitting Free-Tier 429 limits */
  rateLimited?: boolean;
  /** Human-readable status or actionable error message */
  message: string;
  /** Optional HTTP/RPC error code for telemetry */
  errorCode?: string;
}

// ============================================================================
// 2. Local Profile Vault (Autofill & File Stager)
// ============================================================================

export interface StagedFile {
  /** Logical identifier (e.g. 'resume') */
  key: string;
  /** Original filename (e.g. 'Jane_Doe_Resume.pdf') */
  name: string;
  /** MIME type (e.g. 'application/pdf') */
  mimeType: string;
  /** File size in bytes */
  sizeBytes: number;
  /** Base64-encoded file payload for in-page DataTransfer injection */
  base64Data: string;
  /** Optional local OS path for CDP DOM.setFileInputFiles fallback */
  localPath?: string;
  updatedAt: number;
}

export interface ProfileVault {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  linkedinUrl: string;
  portfolioUrl: string;
  yearsOfExperience: string;
  workAuthorization: string;
  shortBio: string;
  /** Custom user Q&A pairs for recurring application questions */
  customNotes: string;
  /** Locally staged resume / document for <input type="file"> uploads */
  resumeFile?: StagedFile;
}

// ============================================================================
// 3. Spatial-DOM Perception & Delta Wire Format
// ============================================================================

export type LayoutZone =
  | 'MODAL'
  | 'HEADER'
  | 'LEFT-LIST'
  | 'MAIN'
  | 'SIDEBAR'
  | 'FOOTER';

export type SpatialElementRole =
  | 'btn'
  | 'link'
  | 'input'
  | 'search'
  | 'textarea'
  | 'select'
  | 'combobox'
  | 'checkbox'
  | 'radio'
  | 'switch'
  | 'tab'
  | 'option'
  | 'file'
  | 'card'
  | 'alert'
  | 'h1'
  | 'h2'
  | 'h3';

export type SpatialElementFlag =
  | 'req'
  | 'dis'
  | 'chk'
  | 'sel'
  | 'exp'
  | 'inv'
  | 'pri'
  | 'foc';

/** Viewport-relative CSS pixel geometry */
export interface SpatialRect {
  /** Top-left X in viewport CSS pixels */
  x: number;
  /** Top-left Y in viewport CSS pixels */
  y: number;
  /** Element width in CSS pixels */
  w: number;
  /** Element height in CSS pixels */
  h: number;
  /** Rounded center X for Input.dispatchMouseEvent */
  cx: number;
  /** Rounded center Y for Input.dispatchMouseEvent */
  cy: number;
}

export interface SpatialElement {
  /** Compact monotonic numeric reference ID used in wire format: [12] */
  refId: number;
  /** CDP backendDOMNodeId used for exact DOM/Runtime targeting & delta matching */
  backendNodeId: number;
  /** Frame ID when element lives inside an iframe (undefined for top-level) */
  frameId?: string;
  /** Numeric frame index from all_frames bridge (0 = top-level, >0 = child/OOPIF frame) */
  frameIndex?: number;
  /** Concise parent card/row context for disambiguating repeating buttons (e.g. "Module 3 · Not started") */
  parentContext?: string;
  /** Owning scrollable pane ID if inside an inner scroll container */
  scrollContainerId?: string;
  role: SpatialElementRole;
  /** Sanitized, truncated accessible name / label (<= 56 chars) */
  label: string;
  /** Current value (redacted to "••••" for passwords / sensitive fields) */
  value?: string;
  /** Active semantic & interaction flags */
  flags: SpatialElementFlag[];
  /** Assigned 2D visual layout zone */
  zone: LayoutZone;
  /** Viewport-relative CSS bounding box and center point */
  rect: SpatialRect;
  /** Paint order from DOMSnapshot for occlusion pruning */
  paintOrder: number;
  /** True if element is <input type="password"> or sensitive payment field */
  isSensitive?: boolean;
  /** True if heuristics flag this element as an irreversible CTA (Submit/Send/Pay/Delete) */
  isIrreversibleHint?: boolean;
}

export interface ViewportMetrics {
  clientWidth: number;
  clientHeight: number;
  scrollX: number;
  scrollY: number;
  contentWidth: number;
  contentHeight: number;
  scale: number;
}

export interface ScrollContainerInfo {
  paneId: string;
  tag: string;
  selectorHint: string;
  frameId?: string;
  rect: { cx: number; cy: number; w: number; h: number };
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  maxScrollTop: number;
  scrollPercent: number;
}

export interface PageOutlineItem {
  level: 1 | 2 | 3;
  text: string;
  y: number;
  statusHint?: string;
}

export interface SpatialSnapshot {
  snapshotId: string;
  tabId: number;
  url: string;
  title: string;
  capturedAt: number;
  viewport: ViewportMetrics;
  /** True when a modal/dialog is open and background elements were pruned */
  hasActiveModal: boolean;
  /** Ordered list of visible, unoccluded spatial elements */
  elements: SpatialElement[];
  /** Whole-page document outline (H1-H3 headings including offscreen y-offsets) */
  outline?: PageOutlineItem[];
  /** Detected scrollable inner containers & root document scroll state */
  scrollContainers?: ScrollContainerInfo[];
  /** Deduplicated visible viewport prose digest (~180-220 tokens) */
  viewportText?: string;
  /** Lookup map from refId -> SpatialElement (serialized as plain record across JSON boundaries if needed) */
  zoneBounds: Partial<Record<LayoutZone, { x0: number; x1: number; y0: number; y1: number }>>;
  /** Compact Spatial-DOM wire string wrapped in <PAGE_STATE>...</PAGE_STATE> */
  wireText: string;
  /** Estimated token count of wireText */
  estimatedTokens: number;
  /** True if priority culling truncated lower-priority elements to stay within budget */
  wasTruncated: boolean;
}

export type DeltaChangeKind = 'added' | 'modified' | 'removed';

export interface SpatialDeltaChange {
  kind: DeltaChangeKind;
  refId: number;
  element?: SpatialElement;
  changedFields?: Array<'value' | 'flags' | 'rect' | 'label' | 'zone'>;
}

export interface SpatialDelta {
  baseSnapshotId: string;
  newSnapshotId: string;
  url: string;
  /** True if delta exceeded 250 tokens or >60% changed and fell back to a full snapshot */
  fallbackToFull: boolean;
  changes: SpatialDeltaChange[];
  /** Compact <= 250-token <PAGE_DELTA>...</PAGE_DELTA> string (or full <PAGE_STATE> if fallbackToFull) */
  wireText: string;
  estimatedTokens: number;
}

// ============================================================================
// 4. Gemini Tool Calls & Macro Execution
// ============================================================================

export type MacroActionType =
  | 'click'
  | 'fill'
  | 'select'
  | 'press_key'
  | 'scroll'
  | 'upload_file'
  | 'wait';

export interface MacroAction {
  action: MacroActionType;
  ref_id?: number;
  value?: string;
  delta_y?: number;
  wait_ms?: number;
  is_irreversible?: boolean;
}

export interface MacroBatchArgs {
  steps: MacroAction[];
  rationale: string;
}

export type MacroStepStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'skipped'
  | 'paused_review'
  | 'failed';

export interface MacroStepOutcome {
  index: number;
  action: MacroAction;
  status: MacroStepStatus;
  targetLabel?: string;
  targetCoords?: { cx: number; cy: number };
  durationMs: number;
  /** Actual pixels scrolled for 'scroll' actions */
  movedPx?: number;
  /** Set when a scroll action hits the top or bottom of its scroll pane */
  boundaryReached?: 'top' | 'bottom';
  /** True if DOM .click() fallback was used due to sticky header/negative coords */
  clickFallbackUsed?: boolean;
  error?: string;
}

export interface MacroResult {
  success: boolean;
  completedCount: number;
  totalCount: number;
  abortedReason?:
    | 'navigation'
    | 'validation_error'
    | 'element_not_found'
    | 'review_gate'
    | 'captcha_detected'
    | 'user_stopped'
    | 'execution_error';
  validationAlertText?: string;
  outcomes: MacroStepOutcome[];
  /** Set when Review Mode intercepted an irreversible step inside the batch */
  interceptedReview?: ReviewRequest;
}

export type TabActionType =
  | 'open'
  | 'switch'
  | 'navigate'
  | 'go_back'
  | 'reload'
  | 'close'
  | 'list';

export interface ManageTabsArgs {
  operation: TabActionType;
  url?: string;
  tab_id?: number;
}

export interface ManagedTabInfo {
  tabId: number;
  title: string;
  url: string;
  active: boolean;
  inJumavoyGroup: boolean;
}

export interface ManageTabsResult {
  success: boolean;
  operation: TabActionType;
  activeTabId?: number;
  tabs?: ManagedTabInfo[];
  error?: string;
}

export interface InspectRegionCropArgs {
  ref_id?: number;
  x?: number;
  y?: number;
  reason: string;
}

export interface MicroCropResult {
  success: boolean;
  mimeType: 'image/webp';
  base64Data: string;
  clip: { x: number; y: number; width: number; height: number };
  estimatedTokens: number;
  error?: string;
}

export interface ReadSectionArgs {
  zone?: LayoutZone;
  ref_id?: number;
  max_chars?: number;
  scope?: 'viewport' | 'element' | 'full_outline';
  chunk_index?: number;
}

export interface FindOnPageArgs {
  query: string;
  max_results?: number;
  auto_scroll?: boolean;
}

export interface FindOnPageMatch {
  refId?: number;
  text: string;
  snippet: string;
  y: number;
  frameId?: string;
  paneId?: string;
}

export interface FindOnPageResult {
  query: string;
  totalMatches: number;
  matches: FindOnPageMatch[];
  scrolledToFirst: boolean;
}

export interface ScrollToArgs {
  ref_id?: number;
  text?: string;
  pane_id?: string;
  position?: 'top' | 'middle' | 'bottom' | 'next_page' | 'prev_page';
}

export interface ScrollToResult {
  success: boolean;
  paneId?: string;
  movedPx: number;
  scrollTop: number;
  maxScrollTop: number;
  boundaryReached?: 'top' | 'bottom';
  message: string;
}

export interface RequestUserReviewArgs {
  title: string;
  summary: string;
  target_ref_id?: number;
  fields_preview?: ReviewFieldPreview[];
}

export interface CompleteTaskArgs {
  status: 'success' | 'partial' | 'blocked';
  summary: string;
}

// ============================================================================
// 5. Safety Gates: Review Requests Mode & Human Handoff (CAPTCHA / 2FA)
// ============================================================================

export interface ReviewFieldPreview {
  label: string;
  value: string;
  ref_id?: number;
}

export interface ReviewRequest {
  reviewId: string;
  title: string;
  summary: string;
  targetRefId?: number;
  targetLabel?: string;
  targetCoords?: { cx: number; cy: number };
  /** Pending irreversible action that will execute if user clicks Approve */
  pendingAction?: MacroAction;
  /** Remaining macro steps queued after the intercepted action */
  remainingSteps?: MacroAction[];
  fieldsPreview: ReviewFieldPreview[];
  createdAt: number;
}

export type ReviewDecision = 'approve' | 'edit' | 'skip';

export interface ReviewResponse {
  reviewId: string;
  decision: ReviewDecision;
  /** Updated field values supplied when decision === 'edit' */
  editedFields?: ReviewFieldPreview[];
}

export type HandoffReason =
  | 'captcha'
  | 'two_factor'
  | 'login_required'
  | 'payment_gate'
  | 'user_requested';

export interface HumanHandoffState {
  handoffId: string;
  reason: HandoffReason;
  domain: string;
  tabId: number;
  /** Plain-language instruction shown in the Warm Ochre handoff banner */
  message: string;
  detectedAt: number;
}

// ============================================================================
// 6. Session State, Timeline Messages, History Compression & Telemetry
// ============================================================================

export type AgentTaskStatus =
  | 'idle'
  | 'running'
  | 'awaiting_review'
  | 'awaiting_handoff'
  | 'rate_limited'
  | 'completed'
  | 'error'
  | 'stopped';

export interface TimelineStepItem {
  id: string;
  action:
    | MacroActionType
    | TabActionType
    | 'read_section'
    | 'inspect_crop'
    | 'find_on_page'
    | 'scroll_to';
  refId?: number;
  label: string;
  coords?: { cx: number; cy: number };
  status: MacroStepStatus;
  detail?: string;
}

export type AgentMessageRole = 'user' | 'agent' | 'system';

export interface AgentMessage {
  id: string;
  role: AgentMessageRole;
  text: string;
  timestamp: number;
  /** Model used for this agent turn */
  model?: GeminiModelId;
  /** Tokens consumed on this turn */
  turnTokens?: number;
  /** Optional structured batch steps for expandable editorial timeline cards */
  steps?: TimelineStepItem[];
  /** Severity for system/status notices */
  tone?: 'neutral' | 'success' | 'caution' | 'danger';
}

export interface RpmBucketStatus {
  model: GeminiModelId;
  /** Requests made in the current 60-second sliding window */
  usedInWindow: number;
  /** Safe client-side ceiling (flash-lite: 12, flash: 8) */
  safeLimit: number;
  /** Next available slot timestamp (ms) if currently pacing */
  nextAvailableAt?: number;
}

export type TokenBarZone = 'green' | 'yellow' | 'red';

export interface UserPreferences {
  /** Session token budget ceiling for the color-coded Token Usage Bar (default 50,000) */
  tokenBudgetCap: number;
  /** When true, transcribed voice commands dispatch automatically without extra click */
  autoRunVoice: boolean;
}

export interface VoiceTranscribeRequest {
  /** Base64-encoded audio/webm;codecs=opus recording */
  audioBase64: string;
  mimeType: string;
  durationSec: number;
  /** Optional interim transcript from browser Web Speech API */
  interimTranscript?: string;
}

export interface VoiceSummaryResult {
  success: boolean;
  transcript: string;
  mainPoints: string[];
  actionPrompt: string;
  tokensUsed: number;
  error?: string;
}

export interface TokenMetrics {
  lastTurnInputTokens: number;
  lastTurnOutputTokens: number;
  lastTurnThoughtsTokens?: number;
  lastSnapshotTokens: number;
  lastSnapshotKind: 'full' | 'delta' | 'none';
  sessionTotalTokens: number;
  sessionTokenBudgetCap?: number;
  apiCallsCount: number;
  rpmStatus: RpmBucketStatus;
  /** Active backoff countdown in seconds when status === 'rate_limited' */
  retryAfterSeconds?: number;
}

export interface CompressedHistoryEntry {
  turn: number;
  url: string;
  actionSummary: string;
  outcome: string;
}

export interface SessionState {
  taskId: string | null;
  status: AgentTaskStatus;
  mode: ExecutionMode;
  activeTabId: number | null;
  activeTabDomain: string | null;
  activeTabTitle: string | null;
  tabGroupId: number | null;
  debuggerAttached: boolean;
  messages: AgentMessage[];
  pendingReview: ReviewRequest | null;
  pendingHandoff: HumanHandoffState | null;
  metrics: TokenMetrics;
  lastError?: string;
}

// ============================================================================
// 7. Cross-Context Messaging (chrome.runtime.Port & Content Script Overlay)
// ============================================================================

export interface OverlayHighlightPayload {
  rect: { x: number; y: number; w: number; h: number };
  label: string;
  durationMs?: number;
}

export type ContentScriptMessage =
  | { type: 'OVERLAY_HIGHLIGHT'; payload: OverlayHighlightPayload }
  | { type: 'OVERLAY_CLEAR' };

export type PortMessageToBackground =
  | { type: 'GET_SESSION' }
  | { type: 'START_TASK'; payload: { prompt: string; mode: ExecutionMode } }
  | { type: 'STOP_TASK' }
  | { type: 'SET_MODE'; payload: { mode: ExecutionMode } }
  | { type: 'SUBMIT_REVIEW_DECISION'; payload: ReviewResponse }
  | { type: 'RESUME_HANDOFF'; payload: { handoffId: string } }
  | { type: 'CANCEL_HANDOFF'; payload: { handoffId: string } }
  | { type: 'VERIFY_API_KEY'; payload: Omit<ApiKeyConfig, 'isVerified' | 'resolvedProvider' | 'verifiedAt'> }
  | { type: 'SAVE_PROFILE_VAULT'; payload: ProfileVault }
  | { type: 'SAVE_USER_PREFS'; payload: Partial<UserPreferences> }
  | { type: 'TRANSCRIBE_VOICE'; payload: VoiceTranscribeRequest }
  | { type: 'RESET_TOKEN_COUNTER' }
  | { type: 'DETACH_DEBUGGER' }
  | { type: 'CLEAR_HISTORY' };

export type PortMessageToSidePanel =
  | { type: 'SESSION_SYNC'; payload: SessionState }
  | { type: 'SESSION_PATCH'; payload: Partial<SessionState> }
  | { type: 'MESSAGE_APPEND'; payload: AgentMessage }
  | { type: 'MESSAGE_UPDATE'; payload: { id: string; patch: Partial<AgentMessage> } }
  | { type: 'KEY_VERIFICATION_RESULT'; payload: KeyVerificationResult }
  | { type: 'VOICE_TRANSCRIPTION_RESULT'; payload: VoiceSummaryResult }
  | { type: 'USER_PREFS_SYNC'; payload: UserPreferences }
  | { type: 'METRICS_UPDATE'; payload: TokenMetrics };
