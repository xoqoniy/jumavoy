# 01 — Research Findings & Technical Specification (`Jumavoy` Chrome Extension)

**Author:** Agent 1 — Research Agent (`browser_researcher`)  
**Target Workspace:** `d:\Jarvis`  
**Audience:** Agent 2 (Architect & Designer), Agent 3 (Extension Coder), Agent 4 (QA & Benchmark Tester)

---

## 1. Chrome DevTools Protocol (CDP) via `chrome.debugger`

### 1.1 Lifecycle & Protocol Version
- **Attach:** `await chrome.debugger.attach({ tabId }, '1.3')`
- **Detach:** `await chrome.debugger.detach({ tabId })` — **must** be called immediately when a task finishes, is stopped, or idles (>60s) so the Chrome infobar ("Jumavoy started debugging this browser") disappears cleanly.
- **Event Listener:** Subscribe to `chrome.debugger.onDetach` to handle manual user cancellation ("Cancel" on Chrome's banner) or tab closure without leaving dangling session state.
- **Restricted URLs:** Never attach to `chrome://`, `chrome-extension://`, `edge://`, `about:`, or `https://chromewebstore.google.com/` (Chrome throws `Cannot access a chrome:// URL` or `Cannot attach to this target`). Detect and return a structured `RESTRICTED_PAGE` error before calling `attach`.
- **Domain Enablement (lazy, per tab session):**
  - `DOM.enable` (required before `DOM.setFileInputFiles` or `DOM.describeNode`)
  - `Accessibility.enable` (required before `Accessibility.getFullAXTree`)
  - `Page.enable` (required for `Page.captureScreenshot` & `Page.getLayoutMetrics`)
  - `DOMSnapshot.enable` (optional/idempotent; safe to call once per attach)

---

### 1.2 Exact CDP Payloads & Return Parsing

#### A. `DOMSnapshot.captureSnapshot`
Captures the flattened DOM, computed CSS properties, layout rectangles, and paint order in a single round-trip (<15ms locally).

```ts
// Command
const snapshot = await chrome.debugger.sendCommand(
  { tabId },
  'DOMSnapshot.captureSnapshot',
  {
    computedStyles: [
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
    ],
    includeDOMRects: true,
    includePaintOrder: true,
    includeBlendedBackgroundColors: false,
    includeTextColorOpacities: false,
  }
);
```

**Response Structure & Critical Pitfalls:**
- Returns `{ documents: DocumentSnapshot[], strings: string[] }`. All string fields (`nodeName`, `attributes`, `text`, style values) are integer indices into `snapshot.strings`.
- `documents[0]` is the top-level document; `documents[1..n]` are **same-origin and OOPIF iframes** captured in the same call! Each iframe document carries `frameId` and its parent node's `contentDocumentIndex` links the `<iframe>` element in `documents[0]` to `documents[k]`.
- **Coordinate System Normalization:**
  - `doc.layout.bounds[i]` is `[x, y, width, height]` in **document (page) CSS pixels** (or iframe-local CSS pixels for child documents).
  - Call `Page.getLayoutMetrics` once per snapshot to get `cssVisualViewport: { pageX, pageY, clientWidth, clientHeight, scale }` and `cssContentSize: { width, height }`.
  - **Viewport-relative coordinates for `Input.dispatchMouseEvent`:**
    ```ts
    const viewportX = docBoundsX + iframeOffsetX - cssVisualViewport.pageX;
    const viewportY = docBoundsY + iframeOffsetY - cssVisualViewport.pageY;
    const centerX = Math.round(viewportX + width / 2);
    const centerY = Math.round(viewportY + height / 2);
    ```
  - **Device Pixel Ratio (DPI) safety:** `DOMSnapshot.layout.bounds` and `Input.dispatchMouseEvent` both operate in **CSS pixels** (NOT physical device pixels), so do **not** multiply by `window.devicePixelRatio`. However, `cssVisualViewport.scale` (pinch-zoom) should be accounted for if `scale !== 1`.
- **Joining `layout` to `nodes`:**
  - `doc.layout.nodeIndex[li]` gives the index `ni` into `doc.nodes.*` (`nodeType`, `nodeName`, `backendNodeId`, `attributes`, `isClickable`, `inputValue`, `inputChecked`, `optionSelected`).
  - `doc.layout.paintOrders[li]` gives an integer paint order (higher = painted later = visually on top).
  - `doc.layout.styles[li]` is an array of string indices parallel to the `computedStyles` input array.
- **Hidden / Non-Rendered Filtering (drop immediately before serialization):**
  - `display === 'none'`, `visibility === 'hidden' | 'collapse'`, `parseFloat(opacity) === 0`, or `width < 2 || height < 2`.
  - Elements completely outside the viewport + scroll buffer (keep a modest margin or tag as `offscreen` only if landmark/submit button; otherwise omit to stay ≤ 950 tokens).

#### B. `Accessibility.getFullAXTree`
Provides semantic ARIA roles, accessible names (computed from `<label for>`, `aria-labelledby`, `aria-label`, `placeholder`, `title`, inner text), and states (`disabled`, `checked`, `expanded`, `selected`, `required`, `invalid`, `focused`).

```ts
// Command (top-level frame; optionally pass frameId for child frames)
const axTree = await chrome.debugger.sendCommand(
  { tabId },
  'Accessibility.getFullAXTree',
  {
    depth: -1, // full tree; omit or -1 for unbounded
  }
);
```

**Fusion Key (`backendDOMNodeId`):**
- Every `AXNode` has `backendDOMNodeId?: number`, `role: { value: string }`, `name?: { value: string }`, `value?: { value: string }`, and `properties?: Array<{ name: string; value: { value: unknown } }>`.
- Join `AXNode.backendDOMNodeId` directly against `doc.nodes.backendNodeId[ni]` from `DOMSnapshot.captureSnapshot`.
- **O(N) Fusion:** Build `Map<number, AXNode>` keyed by `backendDOMNodeId`, then iterate `doc.layout.nodeIndex` once. This avoids double-counting and merges semantic role/name/state with exact `(x, y, w, h)` + `paintOrder`.
- **Interactive AX Roles to Prioritize:** `button`, `link`, `textbox`, `searchbox`, `combobox`, `listbox`, `option`, `checkbox`, `radio`, `switch`, `tab`, `menuitem`, `menuitemcheckbox`, `menuitemradio`, `slider`, `spinbutton`, `treeitem`.
- **Structural / Landmark Roles for 2D Zones:** `banner` (header), `navigation`, `main`, `complementary` (sidebar), `contentinfo` (footer), `dialog` / `alertdialog` (modal), `form`, `region`, `heading` (`level` 1–3).

#### C. `Input.dispatchMouseEvent`
Generates **trusted** (`event.isTrusted === true`) hardware-level pointer events that bypass React/Vue synthetic event quirks and anti-bot `isTrusted` checks.

```ts
// 1. Move cursor onto target (triggers :hover menus & tooltips)
await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
  type: 'mouseMoved',
  x: centerX,
  y: centerY,
  button: 'none',
  buttons: 0,
  modifiers: 0,
  pointerType: 'mouse',
});

// 2. Press left mouse button
await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
  type: 'mousePressed',
  x: centerX,
  y: centerY,
  button: 'left',
  buttons: 1,
  clickCount: 1,
  modifiers: 0, // bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8
  pointerType: 'mouse',
});

// 3. Release left mouse button
await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
  type: 'mouseReleased',
  x: centerX,
  y: centerY,
  button: 'left',
  buttons: 0,
  clickCount: 1,
  modifiers: 0,
  pointerType: 'mouse',
});

// 4. Wheel scroll at viewport coordinate (deltaY > 0 scrolls down)
await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
  type: 'mouseWheel',
  x: viewportCenterX,
  y: viewportCenterY,
  deltaX: 0,
  deltaY: 500,
  modifiers: 0,
});
```

- **Pre-click Scroll-into-View:** If `(centerX, centerY)` is outside `[0, clientWidth] × [0, clientHeight]`, call `DOM.scrollIntoViewIfNeeded({ backendNodeId })` first, wait 80ms, then re-fetch box via `DOM.getBoxModel({ backendNodeId })` before dispatching mouse events.

#### D. `Input.dispatchKeyEvent` & `Input.insertText`
- **Fast, Unicode-safe text insertion (preferred for form fields):** Focus the element (via `DOM.focus({ backendNodeId })` or trusted click), select-all + backspace to clear existing text, then call `Input.insertText`:
  ```ts
  // Clear existing value reliably (works on React/Vue/contenteditable)
  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    modifiers: 2, // Ctrl on Windows/Linux (use 4 for Meta on macOS)
    commands: ['selectAll'], // Cross-platform CDP editing command!
  });
  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    modifiers: 2,
  });
  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
  });
  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
  });

  // Insert full string cleanly (handles UTF-8, emojis, accents, triggers trusted InputEvent)
  await chrome.debugger.sendCommand({ tabId }, 'Input.insertText', {
    text: 'Jane Doe',
  });
  ```
- **Special Navigation Keys (`Enter`, `Tab`, `Escape`, `ArrowDown`, `ArrowUp`, `Space`):**
  ```ts
  // Example: Enter key (note: Enter requires 'keyDown' with text:'\r' or rawKeyDown+char+keyUp for form submission)
  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  });
  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
    type: 'char',
    text: '\r',
    unmodifiedText: '\r',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  ```
- **Key Lookup Table (minimum required):** `Enter (13)`, `Tab (9)`, `Escape (27)`, `Backspace (8)`, `Delete (46)`, `ArrowDown (40)`, `ArrowUp (38)`, `ArrowLeft (37)`, `ArrowRight (39)`, `Space (32)`.

#### E. `DOM.setFileInputFiles`
Attaches local files to `<input type="file">` without triggering the native OS file picker dialog (which CDP cannot control).

```ts
// Prerequisite: DOM.enable called for this tab session
await chrome.debugger.sendCommand({ tabId }, 'DOM.setFileInputFiles', {
  backendNodeId: targetBackendNodeId, // preferred over nodeId (no DOM.getDocument needed)
  files: ['C:\\Users\\jane\\Documents\\Resume.pdf'], // absolute OS file paths
});
```
- **MV3 Extension Note (Crucial):** In a public Chrome Web Store extension without a local companion binary, the browser's `<input type="file">` in the Side Panel only gives a `File` object (not an absolute OS filesystem path due to browser sandboxing).
  - **Pattern A (In-Page `DataTransfer` Injection — Works for 100% of public CWS users):** Store the user's resume PDF/DOCX as base64 in `chrome.storage.local` (or IndexedDB in the extension origin). When uploading to a target `<input type="file">`, use `Runtime.callFunctionOn` (via `DOM.resolveNode({ backendNodeId })`) to construct a `new File([bytes], filename, { type })`, attach via `const dt = new DataTransfer(); dt.items.add(file); el.files = dt.files;`, and dispatch `new Event('input', { bubbles: true })` + `new Event('change', { bubbles: true })`.
  - **Pattern B (`DOM.setFileInputFiles`):** Use when the user explicitly provides an absolute local path in Profile Vault or in automated QA tests. Implement Pattern A as primary for staged Side Panel files and Pattern B when an absolute path is supplied.

#### F. `Page.captureScreenshot` (350×250 WebP Micro-Crop Fallback)
Used **only** when the agent encounters `<canvas>`, unlabeled icon buttons, or repeated click failures.

```ts
const { data } = await chrome.debugger.sendCommand(
  { tabId },
  'Page.captureScreenshot',
  {
    format: 'webp',
    quality: 75, // 0..100; 70-75 gives crisp UI text at ~6-12 KB
    clip: {
      x: Math.max(0, Math.round(cropX)),      // CSS pixels (document-relative if captureBeyondViewport, viewport-relative otherwise)
      y: Math.max(0, Math.round(cropY)),
      width: Math.min(350, Math.round(cropW)),
      height: Math.min(250, Math.round(cropH)),
      scale: 1,
    },
    fromSurface: true,
    captureBeyondViewport: false,
  }
);
// Returns { data: "<base64-encoded webp>" }
```
- **Gemini Image Token Math:** Gemini 2.5 models tokenize images with both dimensions ≤ 384px as a **single fixed 258-token tile** (whereas a 1440×900 full-page screenshot splits into ~6–12 tiles = 1,548–3,096 tokens). A **350×250px WebP crop** fits cleanly under the 384×384px single-tile boundary, guaranteeing a strict **258-token ceiling** per vision fallback call and ~8–15 KB network payload.

---

## 2. Complex Real-World DOM Quirks & Mitigation Playbook

### 2.1 Target Site Quirks

| Platform | Observed DOM Quirks | Required Engine Mitigation |
| :--- | :--- | :--- |
| **LinkedIn Easy Apply** | 1. Multi-step modal inside `.artdeco-modal` (`role="dialog"`) with internal scroll container (`.jobs-easy-apply-modal__content`) — `window.scrollBy` does **not** scroll the modal.<br>2. Ember/React custom typeahead inputs (`aria-autocomplete="list"`) where typing opens a detached listbox portal at `<body>` end.<br>3. Radio button groups (`<fieldset>`) with visually hidden `<input type="radio">` (`opacity: 0; width: 1px`) styled via sibling `<label>`.<br>4. Inline validation errors (`.artdeco-inline-feedback--error`) block "Next" / "Review". | 1. Scroll the nearest scrollable ancestor (`overflow-y: auto/scroll` with `scrollHeight > clientHeight`) or dispatch `mouseWheel` over the modal's center coordinates.<br>2. After `Input.insertText` into a `combobox`, wait 300ms, capture a Delta Diff, and click the matching `[role="option"]`.<br>3. If an `<input type="radio|checkbox">` has `w<=2 || h<=2` or `opacity:0`, bind its clickable rect to its associated `<label>` (via `for` or wrapping `<label>`).<br>4. Detect `aria-invalid="true"` or `[role="alert"]` after each macro step and abort batch immediately. |
| **Greenhouse (`boards.greenhouse.io` / embedded iframe)** | 1. Frequently embedded inside a **cross-origin or same-origin `<iframe>`** (`#grnhse_iframe`).<br>2. React-Select (`select__control`) custom dropdowns: `<input role="combobox">` is not a native `<select>`; options render in a portal (`div[id^="react-select-"][role="option"]`).<br>3. Hidden `<input type="file">` triggered by an "Attach" button. | 1. Traverse all `documents[]` in `DOMSnapshot.captureSnapshot`; accumulate parent `<iframe>` `(x, y)` offsets so CDP `Input.dispatchMouseEvent` hits exact top-level viewport coordinates.<br>2. For `combobox` / React-Select: click container → `Input.insertText` filter text → wait 250ms → press `Enter` or click `[role="option"]`.<br>3. Never click the "Attach" button (opens OS dialog); instead target the `<input type="file">` directly via `backendNodeId` + `DataTransfer` / `DOM.setFileInputFiles`. |
| **Lever (`jobs.lever.co`)** | 1. Clean semantic HTML forms, but resume upload triggers async parsing that overwrites Name/Email/Phone fields 1–2s after upload.<br>2. hCaptcha / Cloudflare Turnstile widget at bottom of form. | 1. Upload resume **first** before filling text fields, or re-verify filled values after upload.<br>2. Detect `iframe[src*="hcaptcha"]`, `iframe[src*="recaptcha"]`, `iframe[src*="challenges.cloudflare.com"]`, or `.cf-turnstile` → immediately trigger `HUMAN_HANDOFF` pause (never attempt to bypass). |
| **Workday (`*.myworkdayjobs.com`)** | 1. Heavy `data-automation-id` attributes, multi-page wizard, and custom `<button aria-haspopup="listbox">` dropdowns (no `<select>`).<br>2. Repeated "Add" sections (Work Experience, Education) that dynamically insert DOM nodes.<br>3. Sticky footer covering lower inputs when scrolled. | 1. Prioritize `data-automation-id` / `aria-label` in AXTree name extraction; interact with `aria-haspopup="listbox"` by clicking → waiting for `[role="listbox"]` Delta → clicking `[role="option"]`.<br>2. Rely on Delta Diffing after "Add" clicks so newly spawned inputs get fresh numeric `[ref_id]`s.<br>3. Hit-test occlusion pruning automatically detects sticky footer overlap and scrolls the target to vertical center (`block: 'center'`) before clicking. |

### 2.2 React / Vue / Angular Controlled Input Value Setter Fallback
When `Input.insertText` fails or a site uses a masked/controlled input that ignores synthetic `.value = ...` assignments:

```js
// Executed via Runtime.callFunctionOn on the resolved RemoteObject (backendNodeId)
function setControlledValue(value) {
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
    nativeSetter.call(el, value);
  } else {
    el.value = value;
  }
  // Reset React 16+ internal _valueTracker so React detects a state diff
  if (el._valueTracker) {
    el._valueTracker.setValue('');
  }
  el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
  el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  el.dispatchEvent(new FocusEvent('blur', { bubbles: true, composed: true }));
}
```
- **Execution Order:** Always try **CDP `Input.insertText`** first (produces `isTrusted: true` events). Verify the value by reading `el.value`; if it did not stick, automatically fall back to `setControlledValue` above.

### 2.3 Shadow DOM & Same-Origin Iframe Traversal
- **Shadow DOM:** `DOMSnapshot.captureSnapshot` **natively pierces open and closed Shadow DOMs**! Shadow hosts have `doc.nodes.shadowRootType` (`"open"` or `"closed"`), and shadow children appear inline in `doc.nodes` and `doc.layout` with real computed coordinates and `backendNodeId`s. No recursive `shadowRoot` JS injection is needed for perception.
- **Same-Origin & Cross-Origin Iframes:**
  - `DOMSnapshot.captureSnapshot` returns every frame as an entry in `snapshot.documents[]`.
  - Build a frame offset table: for each node `ni` in `doc` that has `contentDocumentIndex >= 0`, record `frameOffset[contentDocumentIndex] = { x: parentOffset.x + nodeRect.x - parentScrollX, y: parentOffset.y + nodeRect.y - parentScrollY }`.
  - For `Accessibility.getFullAXTree`, call it for the main frame, and for any visible interactive iframe (width > 100 && height > 100), optionally call `Accessibility.getFullAXTree({ frameId })` to enrich iframe nodes with ARIA names.

### 2.4 Hit-Test Occlusion Pruning (Zero-Cost Local Algorithm)
Prevents the agent from wasting tokens or clicking buttons hidden behind modals, cookie banners, or sticky headers:
1. From `DOMSnapshot.captureSnapshot` (`includePaintOrder: true`), every rendered element has `{ rect: [x, y, w, h], paintOrder: number, pointerEvents: string, backgroundColor: string }`.
2. **Modal/Dialog Shortcut:** If a visible `[role="dialog"]` or `[aria-modal="true"]` exists with high `paintOrder`, mark all lower-`paintOrder` background elements as occluded (and emit only the modal zone + minimal page header).
3. **General Paint-Order Occlusion Check:** Sort candidate interactive elements descending by `paintOrder`. Maintain a list of opaque occluder rects (`pointer-events !== 'none'`, `opacity > 0.1`, non-transparent `background-color` or modal backdrop). For each lower-`paintOrder` interactive element, test its center point `(cx, cy)` against higher-`paintOrder` occluder rects:
   - If `(cx, cy)` is strictly inside a higher-`paintOrder` opaque/modal occluder (that is not an ancestor/descendant of the element), prune the element as occluded.
   - This runs in **<2ms** locally in JS with zero extra CDP round-trips, cutting noisy background DOM nodes by 40–70% whenever a modal or dropdown is open.

---

## 3. Gemini API (`@google/genai`) & Free-Tier Optimization

### 3.1 SDK Setup & Function Calling Tool Schemas
Use the official `@google/genai` TypeScript SDK (v1.x) bundled cleanly via Vite (zero remote CDN imports).

```ts
import { GoogleGenAI, Type, type FunctionDeclaration, FunctionCallingConfigMode } from '@google/genai';

const executeMacroTool: FunctionDeclaration = {
  name: 'execute_macro',
  description:
    'Execute a deterministic batch of browser actions on the current page in one turn. Aborts immediately on validation error or navigation.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      steps: {
        type: Type.ARRAY,
        description: 'Ordered list of 1-12 atomic actions to execute sequentially.',
        items: {
          type: Type.OBJECT,
          properties: {
            action: {
              type: Type.STRING,
              enum: ['click', 'fill', 'select', 'press_key', 'scroll', 'upload_file', 'wait'],
            },
            ref_id: { type: Type.INTEGER, description: 'Element [ref_id] from Spatial-DOM.' },
            value: { type: Type.STRING, description: 'Text to fill, option label to select, key name, or file key.' },
            delta_y: { type: Type.INTEGER, description: 'Vertical scroll pixels (+down, -up).' },
            is_irreversible: {
              type: Type.BOOLEAN,
              description: 'True if this step submits an application, sends a message, pays, or deletes data.',
            },
          },
          required: ['action'],
        },
      },
      rationale: { type: Type.STRING, description: '1-sentence summary of this batch.' },
    },
    required: ['steps', 'rationale'],
  },
};

// Calling generateContent:
const response = await ai.models.generateContent({
  model: selectedModel, // 'gemini-2.5-flash' | 'gemini-2.5-flash-lite'
  contents,
  config: {
    systemInstruction,
    temperature: 0.1,
    maxOutputTokens: 1024,
    tools: [{ functionDeclarations: [executeMacroTool, /* ... */] }],
    toolConfig: {
      functionCallingConfig: {
        mode: FunctionCallingConfigMode.AUTO,
      },
    },
  },
});
```

### 3.2 Free-Tier Rate Limits & Model Routing (`gemini-2.5-flash` vs `gemini-2.5-flash-lite`)

| Model | Free-Tier RPM | Free-Tier TPM | Free-Tier RPD | Routing Role in Jumavoy |
| :--- | :--- | :--- | :--- | :--- |
| **`gemini-2.5-flash-lite`** | **15 RPM** | **250,000** | **1,000 RPD** | **Default workhorse (75% of calls):** Form field mapping, multi-field macro filling, pagination/scrolling, delta-diff continuation, rolling history summarization. |
| **`gemini-2.5-flash`** | **10 RPM** | **250,000** | **250 RPD** | **Escalation / complex reasoning (25% of calls):** Initial multi-tab task planning, job-fit matching/evaluation, micro-crop vision inspection (`inspect_region_crop`), error recovery after a failed macro batch. |

**Routing Rules:**
1. Start turn 1 (initial plan) or any turn with an attached WebP micro-crop or prior step failure on `gemini-2.5-flash`.
2. Route routine same-domain form fills, delta updates, and simple navigation to `gemini-2.5-flash-lite` to preserve the 250 RPD budget on `gemini-2.5-flash` and maximize RPM headroom (15 RPM).
3. **Automatic Cross-Model Fallback:** If `gemini-2.5-flash` returns `429` (`RESOURCE_EXHAUSTED` due to RPM/RPD), automatically degrade non-vision turns to `gemini-2.5-flash-lite` (and vice versa) while honoring backoff.

### 3.3 Token-Bucket RPM Pacer & `Retry-After` / HTTP 429 Backoff
- **Client-Side Pacer:** Maintain separate sliding-window timestamps per model (`flash`: safe target **8 RPM** / min 7.5s spacing; `flash-lite`: safe target **12 RPM** / min 5.0s spacing) so we proactively smooth bursts instead of slamming into `429`.
- **HTTP 429 / 503 Recovery:**
  1. Inspect error headers/body for `Retry-After` (seconds or HTTP date) or Google RPC `RetryInfo.retryDelay` (e.g., `"23s"` in error details JSON).
  2. If `Retry-After` is present, sleep `retryAfterMs + randomJitter(250..750ms)` and notify the Side Panel (`"Rate limited — resuming in 12s..."`).
  3. Otherwise apply exponential backoff: `base = 2000ms * 2^attempt + jitter`, capped at `60_000ms`, max `4` retries.
  4. Distinguish **per-minute (`RPM`/`TPM`)** vs **daily (`RPD`)** exhaustion (check `quotaId` / error message for `PerDay`): if RPD is exhausted on one model, immediately switch to the sibling model; if both are exhausted, pause gracefully and inform the user without losing task state.

### 3.4 API Key Formats: Standard `AIza...` vs. Modern `AQ....` (AI Studio & Vertex Express)

Google now issues two valid key prefixes, and **Jumavoy MUST NOT reject keys based on an `AIza` prefix regex**:

| Key Format | Origin & Auth Mechanism | Default Endpoint | `@google/genai` Config |
| :--- | :--- | :--- | :--- |
| **`AIza...`** | Classic Google AI Studio / GCP project-level API key. | `https://generativelanguage.googleapis.com` | `new GoogleGenAI({ apiKey })` |
| **`AQ....`** *(AI Studio Auth Key)* | Newer default Google AI Studio service-account-bound Auth Key. Works natively with `generativelanguage.googleapis.com` via `x-goog-api-key` header. | `https://generativelanguage.googleapis.com` | `new GoogleGenAI({ apiKey })` |
| **`AQ....`** *(Vertex AI Express Mode Key)* | Google Cloud Vertex AI Express Mode key bound to `aiplatform.googleapis.com`. | `https://aiplatform.googleapis.com` | `new GoogleGenAI({ vertexai: true, apiKey })` |

**Clean Verification & Auth Error Handling Strategy (Zero User Friction):**
1. **No brittle regex:** Accept any trimmed non-empty string ≥ 20 chars.
2. **Optional Endpoint / Provider Selector in Settings (Advanced toggle, collapsed by default):**
   - `Auto (Recommended)` — default.
   - `Gemini Developer API (generativelanguage.googleapis.com)`
   - `Vertex AI Express (aiplatform.googleapis.com)`
   - Optional `Custom Base URL` override (`httpOptions: { baseUrl }`) for enterprise proxies.
3. **1-Click "Verify Key" Auto-Detection Flow:**
   - First probe `generativelanguage.googleapis.com` (`ai.models.generateContent({ model: 'gemini-2.5-flash-lite', contents: 'ping', config: { maxOutputTokens: 1 } })` or lightweight `models.get`).
   - If that returns `401`/`403` (`API_KEY_INVALID` or `ACCESS_TOKEN_SCOPE_INSUFFICIENT`) **and** the key starts with `AQ.` (and mode is `Auto`), automatically probe Vertex AI Express (`new GoogleGenAI({ vertexai: true, apiKey })`). If that succeeds, persist `providerMode: 'vertex-express'` in `chrome.storage.local` and display `"Connected (Vertex AI Express)"`.
   - **Clear Actionable Error Messages:**
     - `400 API_KEY_INVALID`: *"API key not recognized. Check for extra spaces or generate a new key in Google AI Studio."*
     - `403 PERMISSION_DENIED`: *"Key lacks Gemini API access. Enable the Generative Language API (or select Vertex AI Express in Advanced Settings)."*
     - `429 RESOURCE_EXHAUSTED`: *"Key is valid, but your Free-Tier quota is temporarily full. Jumavoy will auto-pace requests."*
     - `Failed to fetch` / CORS: *"Network error reaching Google APIs. Verify host_permissions and internet connection."*
4. **Manifest Host Permissions:** Include both `"https://generativelanguage.googleapis.com/*"` and `"https://aiplatform.googleapis.com/*"` in `host_permissions` so both standard AI Studio and Vertex Express keys work out of the box without CORS errors in the MV3 Service Worker.

---

## 4. Chrome Web Store (CWS) Manifest V3 Compliance Checklist

### 4.1 Permissions & Single-Purpose Justification
Every permission in `manifest.json` must be strictly necessary and justified in the CWS Developer Dashboard privacy tab:

| Manifest Field | Value | CWS Compliance & Justification Notes |
| :--- | :--- | :--- |
| `manifest_version` | `3` | Required for all CWS submissions. |
| `permissions` | `["debugger", "sidePanel", "tabGroups", "tabs", "storage", "scripting", "activeTab"]` | - `debugger`: Core CDP perception (`DOMSnapshot`, `Accessibility`) and trusted input execution; **must** attach only during active user-initiated tasks and detach immediately on completion/idle.<br>- `sidePanel`: Primary persistent UI for prompts, mode toggle, approval cards, and BYOK settings.<br>- `tabGroups` + `tabs`: Organizes agent-opened tabs into a dedicated `"Jumavoy"` color-coded tab group and coordinates multi-tab workflows.<br>- `storage`: Stores user's BYOK Gemini API key, Profile Vault, and preferences locally (`chrome.storage.local` only — **never** `chrome.storage.sync` for API keys).<br>- `scripting`: Injects the lightweight, bundled highlight ring overlay (`content/overlay.ts`) when a task targets a tab. |
| `host_permissions` | `["<all_urls>"]` (or `["http://*/*", "https://*/*"]`) | Required because users can automate workflows across arbitrary websites (job boards, docs, SaaS apps) and call `generativelanguage.googleapis.com` / `aiplatform.googleapis.com`. Using `["http://*/*", "https://*/*"]` is cleaner than `<all_urls>` because it avoids requesting `file://` or `ftp://` unnecessarily. |
| `background` | `{ "service_worker": "background.js", "type": "module" }` | Pure ES module Service Worker; state persisted to `chrome.storage.session` / `chrome.storage.local` to survive MV3 30s idle termination. |
| `side_panel` | `{ "default_path": "sidepanel.html" }` | Also call `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` on `runtime.onInstalled`. |

### 4.2 Zero Remote Code & Bundling Rules (Strict CWS Rejection Triggers)
- **Zero Remote Scripts or Stylesheets:** Do **not** load Google Fonts (`fonts.googleapis.com`), Tailwind CDN, Lucide CDN, or any external JS/CSS in `sidepanel.html`.
  - **Fonts:** Use system UI font stacks (`Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`) or bundle local `.woff2` files inside `dist/assets/`.
  - **Icons & SDKs:** Bundle `@google/genai`, `react`, `lucide-react`, and compiled Tailwind CSS completely inside `dist/` via Vite.
- **No `eval` / `new Function` / Inline Scripts:**
  - `content_security_policy.extension_pages`: `"script-src 'self'; object-src 'self';"` (MV3 default).
  - No inline `<script>` tags or `onclick="..."` handlers in `sidepanel.html`.
  - All CDP `Runtime.callFunctionOn` snippets must be static function literals compiled into the extension bundle (never dynamic code fetched from Gemini or remote URLs).
- **Privacy & Data Handling Disclosure (CWS Requirement):**
  - **BYOK Architecture:** API key is stored exclusively in `chrome.storage.local` on the user's device and transmitted **only** to Google's Gemini/Vertex endpoint over HTTPS (`x-goog-api-key` header).
  - **Zero Telemetry / Zero Developer Backend:** No analytics, no third-party tracking pixels, no external servers owned by the developer.
  - **Prominent In-App Disclosure:** First-run onboarding screen clearly states that distilled page layout snippets (and optional micro-crops) are sent to Google's Gemini API using the user's own API key.
  - **Sensitive Field Redaction:** Never log or send `<input type="password">` values or credit card CVV/PAN values back to Gemini in Spatial-DOM snapshots (mask as `val="••••"`).

### 4.3 MV3 Service Worker Keep-Alive During Long Tasks
Chrome terminates an idle MV3 Service Worker after ~30 seconds. During an active multi-step automation task:
- Keep an open `chrome.runtime.Port` from the Side Panel to the Service Worker (active `Port` messaging resets the idle timer).
- Mirror active task state (`taskId`, `status`, `stepHistory`, `tabGroupId`) to `chrome.storage.session` after every macro step so if the Side Panel closes or the worker restarts, the task can recover or cleanly detach `chrome.debugger`.
