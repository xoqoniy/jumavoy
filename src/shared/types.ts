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
export type BrainBackendMode = 'antigravity-bridge' | 'direct-api';

export interface BridgeConfig {
  /** Which brain powers the extension: local Antigravity CLI bridge (default) or direct Gemini API key */
  backend: BrainBackendMode;
  /** Localhost bridge port (always bound to 127.0.0.1) */
  port: number;
  /** 256-bit shared secret token matching ~/.jumavoy/bridge-token.json */
  token: string;
  /** Preferred agy model slug (default 'gemini-helium-low') */
  agyModel: string;
  /** Preferred agy reasoning effort (default 'low') */
  agyEffort: 'low' | 'medium' | 'high';
  /** User-configured scam/blocked domains */
  blockedDomains?: string[];
}

export type BridgeConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export type RedWarningLevel = 1 | 2;

export type RedWarningCategory =
  | 'send_post_publish'
  | 'delete_account_security'
  | 'file_transfer'
  | 'scam_site'
  | 'excessive_pii'
  | 'payment_money'
  | 'uncertain_risk';

export interface RedWarningPayload {
  warningId: string;
  level: RedWarningLevel;
  category: RedWarningCategory;
  title: string;
  reason: string;
  actionDescription: string;
  domain: string;
  amount?: string;
  dataPreview: Array<{ label: string; value: string }>;
  /** For level 2 (money/cards), user must type this exact domain to confirm */
  requiredDomainInput?: string;
  createdAt: number;
  timeoutMs: number;
}

export interface RedWarningDecision {
  warningId: string;
  approved: boolean;
  /** Must match requiredDomainInput (case-insensitive) for level 2 warnings */
  typedDomain?: string;
}

export interface StepLimitPauseState {
  pauseId: string;
  stepsCompleted: number;
  stepLimit: number;
  conversationId?: string;
  pausedAt: number;
}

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
  /** Canonical string ref ID for mybrowser MCP tools (e.g. "e12") */
  eRef?: string;
  /** CDP backendDOMNodeId used for exact DOM/Runtime targeting & delta matching */
  backendNodeId: number;
  /** Frame ID when element lives inside an iframe (undefined for top-level) */
  frameId?: string;
  /** Numeric frame index from all_frames bridge (0 = top-level, >0 = child/OOPIF frame) */
  frameIndex?: number;
  /** True if element lives inside an open Shadow DOM root */
  inShadowDom?: boolean;
  /** Concise parent card/row context for disambiguating repeating buttons (e.g. "Blue shirt") */
  parentContext?: string;
  /** Owning scrollable pane ID if inside an inner scroll container */
  scrollContainerId?: string;
  role: SpatialElementRole;
  /** Sanitized, truncated accessible name / label (<= 56 chars) */
  label: string;
  /** Current value (redacted to "[hidden]" for passwords / cards / IBAN / ID fields) */
  value?: string;
  /** Active semantic & interaction flags */
  flags: SpatialElementFlag[];
  /** Assigned 2D visual layout zone */
  zone: LayoutZone;
  /** Viewport-relative CSS bounding box and center point */
  rect: SpatialRect;
  /** Paint order from DOMSnapshot for occlusion pruning */
  paintOrder: number;
  /** True if element is password, card, CVV, IBAN, passport, or ID field */
  isSensitive?: boolean;
  /** Specific private field kind when isSensitive is true */
  sensitiveKind?: 'password' | 'card_number' | 'cvv' | 'iban' | 'national_id';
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

export type SiteArchetype =
  | 'lms_course'
  | 'form'
  | 'job_board'
  | 'spa_feed'
  | 'article_docs'
  | 'general';

export interface SiteAdaptationProfile {
  archetype: SiteArchetype;
  confidence: number;
  hasContentIframe: boolean;
  primaryScrollPaneId?: string;
  strategyHint: string;
}

export type MatchVisibilityStatus = 'visible' | 'offscreen' | 'hidden' | 'disabled';

export interface RegisteredElementEntry {
  refId: number;
  backendNodeId: number;
  frameId?: string;
  frameIndex?: number;
  role: SpatialElementRole;
  label: string;
  normalizedLabel: string;
  parentContext?: string;
  paneId?: string;
  rect: SpatialRect;
  visibility: MatchVisibilityStatus;
  lastSeenTurn: number;
  source: 'snapshot' | 'find_on_page' | 'read_section';
}

export type ActionEffectKind = 'navigated' | 'content_changed' | 'no_change';

export interface PageSignature {
  url: string;
  activeHeading: string;
  scrollHeight: number;
  scrollTop: number;
  targetStateHash: string;
  mutationCount: number;
  activeElementTag: string;
}

export interface ActionEffectResult {
  effect: ActionEffectKind;
  detail: string;
  before: PageSignature;
  after: PageSignature;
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
  /** Detected website archetype for adaptive execution efficiency */
  siteProfile?: SiteAdaptationProfile;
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
  /** Text-targeted resolution at execution time (avoids stale ref_id failures) */
  text?: string;
  /** 1-based match index when multiple visible matches share the same text */
  nth?: number;
  /** Optional anchor ref_id to prefer the closest visible match */
  near_ref?: number;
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
  /** Verified page effect after click/press_key/select */
  effect?: ActionEffectKind;
  /** Concise description of observed page change or no_change */
  effectDetail?: string;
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
  /** When false (default), hides non-actionable hidden/disabled duplicate matches */
  include_hidden?: boolean;
}

export interface FindOnPageMatch {
  refId?: number;
  text: string;
  snippet: string;
  y: number;
  frameId?: string;
  frameIndex?: number;
  paneId?: string;
  visibility?: MatchVisibilityStatus;
  inViewport?: boolean;
  distanceFromActive?: number;
  isDisabled?: boolean;
  isCompleted?: boolean;
}

export type RoutineStopReason =
  | 'target_absent'
  | 'no_effect_twice'
  | 'quiz_detected'
  | 'url_outside_scope'
  | 'max_iterations'
  | 'budget_reached'
  | 'handoff_required'
  | 'review_required'
  | 'user_stopped'
  | 'completed';

export interface RoutineStepSpec {
  action: 'scroll_to' | 'click' | 'wait' | 'press_key';
  text?: string;
  nth?: number;
  ref_id?: number;
  position?: 'top' | 'middle' | 'bottom' | 'next_page' | 'prev_page';
  pane?: string;
  value?: string;
  wait_ms?: number;
}

export interface RunRoutineArgs {
  name?: string;
  steps: RoutineStepSpec[];
  until?: RoutineStopReason[];
  max_iterations?: number;
  url_scope_prefix?: string;
}

export interface RoutineIterationRecord {
  iteration: number;
  heading: string;
  effect: ActionEffectKind;
  detail: string;
  timestamp: number;
}

export interface RoutineProgressState {
  routineId: string;
  name: string;
  running: boolean;
  currentIteration: number;
  maxIterations: number;
  completedPages: number;
  stopReason?: RoutineStopReason;
  iterations: RoutineIterationRecord[];
}

export interface RoutineResult {
  completedIterations: number;
  completedPages: number;
  stopReason: RoutineStopReason;
  detail: string;
  iterations: RoutineIterationRecord[];
}

export interface BudgetPauseState {
  pauseId: string;
  sessionTotalTokens: number;
  budgetCap: number;
  percentUsed: number;
  extensionAmount: number;
  reason: 'session_cap' | 'task_cap';
  pausedAt: number;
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
  | 'awaiting_red_warning'
  | 'awaiting_step_limit'
  | 'awaiting_handoff'
  | 'awaiting_budget'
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
    | 'scroll_to'
    | 'run_routine';
  refId?: number;
  label: string;
  coords?: { cx: number; cy: number };
  status: MacroStepStatus;
  detail?: string;
}

export type AgentMessageRole = 'user' | 'agent' | 'system';

export interface TaskCompletionSummary {
  taskTotalTokens: number;
  taskLlmCalls: number;
  routinePagesCompleted?: number;
}

export interface AgentMessage {
  id: string;
  role: AgentMessageRole;
  text: string;
  timestamp: number;
  /** Model used for this agent turn */
  model?: GeminiModelId;
  /** Tokens consumed on this turn */
  turnTokens?: number;
  /** Per-task totals displayed on completion messages */
  taskSummary?: TaskCompletionSummary;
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
  activeSiteArchetype?: SiteArchetype;
  tabGroupId: number | null;
  debuggerAttached: boolean;
  /** Local Antigravity bridge connection status */
  bridgeStatus?: BridgeConnectionStatus;
  /** Active agy conversation_id for follow-up turns on the current task */
  agyConversationId?: string | null;
  /** Current step count within the active task (pauses at 25) */
  stepCount?: number;
  stepLimit?: number;
  messages: AgentMessage[];
  pendingReview: ReviewRequest | null;
  pendingRedWarning?: RedWarningPayload | null;
  pendingStepLimitPause?: StepLimitPauseState | null;
  pendingHandoff: HumanHandoffState | null;
  pendingBudgetPause?: BudgetPauseState | null;
  routineProgress?: RoutineProgressState | null;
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
  | { type: 'START_TASK'; payload: { prompt: string; mode: ExecutionMode; isFollowUp?: boolean } }
  | { type: 'STOP_TASK' }
  | { type: 'SET_MODE'; payload: { mode: ExecutionMode } }
  | { type: 'SUBMIT_REVIEW_DECISION'; payload: ReviewResponse }
  | { type: 'SUBMIT_RED_WARNING_DECISION'; payload: RedWarningDecision }
  | { type: 'CONTINUE_STEP_LIMIT'; payload: { pauseId: string } }
  | { type: 'STOP_STEP_LIMIT'; payload: { pauseId: string } }
  | { type: 'RESUME_HANDOFF'; payload: { handoffId: string } }
  | { type: 'CANCEL_HANDOFF'; payload: { handoffId: string } }
  | { type: 'CONTINUE_BUDGET'; payload: { pauseId: string; extraTokens?: number } }
  | { type: 'STOP_BUDGET'; payload: { pauseId: string } }
  | { type: 'SAVE_BRIDGE_CONFIG'; payload: Partial<BridgeConfig> }
  | { type: 'CONNECT_BRIDGE' }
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
  | { type: 'BRIDGE_CONFIG_SYNC'; payload: BridgeConfig }
  | { type: 'VOICE_TRANSCRIPTION_RESULT'; payload: VoiceSummaryResult }
  | { type: 'USER_PREFS_SYNC'; payload: UserPreferences }
  | { type: 'METRICS_UPDATE'; payload: TokenMetrics };
