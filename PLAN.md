# Jumavoy v2.0 Master Plan — Long-Context Comprehension, Voice-to-Task, Token Bar & Open-Source Release

## 1. Forensic Diagnosis: Why Google Forms Took 1 Second, While Complex Scrollable Sites Struggled

Live testing exposed **five exact engineering bottlenecks** that explain both why single-page forms execute in ~1 second and why deep, scrollable, multi-container web applications stalled:

| # | Symptom Observed in Live Testing | Exact Root Cause in Codebase |
| :--- | :--- | :--- |
| **1** | Clicks dispatched to negative coordinates (`@220,-168`, `@672,-268`) | **Negative / Occluded Click Coordinates:** In `actionExecutor.ts`, `DOM.scrollIntoViewIfNeeded` inside nested sticky headers/containers left target `cy < 0` (above viewport). `Input.dispatchMouseEvent` clicked outside the viewport with no bounds check and no JS `.click()` fallback. |
| **2** | `Scroll 500px` repeated 20+ times in a row with zero progress | **Inner Scroll Container & Cross-Origin Iframe (OOPIF) Blindness:** Complex SPAs and embedded apps lock `window.scrollY` at `0/0px` and scroll inside an inner `overflow-y: auto` `<div>` or a **cross-origin `<iframe>`**. Single-target `DOMSnapshot` misses cross-origin iframes, and `mouseWheel` lacked inner-container detection and a `0px`-movement circuit breaker. |
| **3** | Clicking the wrong repeated button or re-reading top header text via `read_section(MAIN)` | **"Button-Only Tunnel Vision" (Missing Prose & Card Context):** `spatialDistiller.ts` dropped non-heading text (`<span>`, `<p>`, status badges like `"Completed"` vs `"Not started"`), leaving identical `[btn "Go to activity"]` entries without parent card context. Meanwhile `read_section(MAIN)` always sliced chars `0..1400` from the **top** of `<main>`, ignoring scroll position. |
| **4** | Ref IDs climbed past `[1600]` while offscreen targets stayed hidden | **No Whole-Page Map or `find_on_page` Tool:** Without a global section outline or DOM search tool, the model had to scroll 500px at a time blindly instead of jumping directly to the target section. |
| **5** | Real turns consumed `3,100 – 4,160` tokens despite `<=1,800` text estimate | **Uncapped Gemini Thinking Tokens + Tool Schema Overhead:** Gemini Flash dynamic `thinkingTokenCount` added `1,200–2,200` hidden reasoning tokens per turn because `thinkingConfig.thinkingBudget` wasn't bounded, and tool schemas (~620 tokens) weren't included in local estimates. |

---

## 2. Solution Architecture: Deep Page Comprehension & Token Optimization

### Six Core Engine Upgrades

1. **Universal All-Frames & Cross-Origin Iframe Perception (`all_frames: true` + CDP Flatten)**
   - Adds a lightweight `all_frames: true` frame collector alongside CDP `Target.setAutoAttach({ flatten: true })`.
   - Maps interactive elements, scrollable containers, and visible prose inside nested cross-origin `<iframe>`s into top-level viewport coordinates and routes fallback clicks/scrolls to the owning frame.

2. **Parent Card Context Binding (`ctx="..."`) + Viewport Prose Digest**
   - **Card Context Disambiguation:** Repeating action buttons (`"Go to activity"`, `"Apply"`, `"Continue"`, `"Select"`, `"Start"`) inherit concise context from their enclosing card/row/list-item (`article`, `li`, `tr`, `[role="listitem"]`):
     ```text
     [14] btn "Go to activity" ctx="Module 1: Cloud Overview · Completed" @672,210
     [15] btn "Go to activity" ctx="Module 3: Cloud Deployment Models · Not started" (pri) @672,490
     ```
   - **Visible Viewport Prose Digest (`[VIEWPORT_TEXT]`):** Reserves `~180–220` tokens in `<PAGE_STATE>` for deduplicated visible paragraphs, prompts, status labels, and instructions currently on screen.
   - **Viewport-Aware `read_section`:** Upgrades `read_section` to support `scope: "viewport" | "element" | "full_outline"` + pagination chunks so reading `MAIN` reads what is **currently visible at the active scroll offset**, never stuck at character 0.

3. **Whole-Page Document Outline & Scroll-Container Map (`[PAGE_OUTLINE]`)**
   - Adds a compact `~90-token` global header to `<PAGE_STATE>` listing:
     - **Active Scrollable Panes:** `SCROLL_PANES: [S1] div#content-pane @640,450 (1200/5400px, 22%)`
     - **Full-Page Landmarks (including offscreen `y` offsets):** `OUTLINE: y:120 "Completed (2)" | y:1480 "Cloud Deployment Models" | y:3100 "Summary"`

4. **Instant Jump Tools: `find_on_page` & `scroll_to`**
   - **`find_on_page({ query })`:** Searches all text & interactive labels across the entire DOM (including inner scroll containers, Shadow DOM, and iframes) in `<25ms`, returning ranked matches with `ref_id`, surrounding context, and `y` position.
   - **`scroll_to({ ref_id | text | pane_id | position })`:** Programmatically scrolls the exact inner scrollable ancestor (`overflow-y: auto/scroll`) to bring any match, section, or `top`/`bottom`/`50%` offset into the center of the viewport in **1 turn**.

5. **Dead-Scroll Circuit Breaker & Verified Hybrid Clicks**
   - **Measured Inner-Container Scrolling:** Automatically targets the deepest scrollable container (`scrollHeight > clientHeight + 4`), measures `actualMovedPx = afterScrollTop - beforeScrollTop`, and returns `SCROLL_BOUNDARY_REACHED (0px moved)` when at the end. Blocks repeated same-direction `0px` scrolls after 2 attempts.
   - **Zero Negative-Coordinate Clicks:** Scrolls all ancestor containers into view, verifies `0 <= cx <= clientWidth` and `0 <= cy <= clientHeight`, checks `document.elementFromPoint(cx, cy)` for sticky-header occlusion, and falls back to direct in-frame DOM `.click()` when hardware coordinates are occluded or offscreen.

6. **Real Token Optimization (`thinkingConfig` + Full Usage Accounting)**
   - Configures `thinkingConfig: { thinkingBudget: 0 }` on routine `flash-lite` execution turns and `thinkingConfig: { thinkingBudget: 256 }` on `flash` planning/recovery turns.
   - Accounts for tool declaration tokens (`~620` tok) and `thoughtsTokenCount` so real billed tokens drop from `~4,000t` to `~1,100–1,750t` per turn.

---

## 3. Color-Coded Token Usage Bar (`0–50%` Green · `50–80%` Yellow · `80–100%` Red)

Integrated directly below the prompt composer in `ComposerFooter.tsx` using Jumavoy's natural RGB palette (zero emojis, zero purple):

- **`0% – 50%`:** Natural Forest Green (`#2E7D5B`)
- **`50% – 80%`:** Warm Ochre / Amber Yellow (`#C98A24`)
- **`80% – 100%+`:** Brick Alert Red (`#C23B3B`)
- Displays smooth fill percentage, exact session token usage vs. configurable budget cap (default `50,000` tokens, customizable in Settings to `25k / 50k / 100k / 250k` with 1-click reset), last turn tokens, and live RPM pace.

---

## 4. Voice-to-Task: Speech-to-Text + Main-Point Summarizer

1. **MV3 Side Panel Microphone Handshake (`public/mic-permission.html`):**
   - Solves Chrome's MV3 Side Panel `Permission dismissed` quirk cleanly: on first click, if mic permission is `'prompt'`, opens a lightweight extension permission tab that requests `getUserMedia({ audio: true })` and auto-closes immediately once granted—unlocking direct Side Panel recording permanently.
2. **Low-Token Multimodal Audio Capture & Summarization (`voiceTranscriber.ts`):**
   - Records `audio/webm;codecs=opus` via `MediaRecorder` with a clean 5-bar live SVG audio level indicator and timer (plus optional live interim `webkitSpeechRecognition` preview).
   - Sends compact Opus audio to Gemini Flash-Lite (**32 tokens/sec** — ~480 tokens for 15s of speech, supporting multilingual names, emails, phone numbers, and handles) with `thinkingBudget: 0` and structured JSON schema returning:
     - `transcript` (verbatim speech-to-text)
     - `mainPoints` (2–5 concise bulleted objectives)
     - `actionPrompt` (clean, ready-to-run task prompt)
3. **Voice Summary Review Card (`VoiceSummaryCard.tsx`):**
   - Shows the **Main Points** summary + editable **Transcript** above the composer with **Run Task**, **Edit in Composer**, and an optional **Auto-Run Voice Tasks** setting.

---

## 5. Open-Source GitHub Readiness, Security Hardening & Licensing

- **License:** `LICENSE` (**MIT License**) — standard permissive open-source license with full warranty/liability disclaimer.
- **Security & Zero-Leak Audit:**
  - Automated regex + AST audit across the entire workspace ensuring **zero** API keys (`AIza...`, `AQ....`), personal emails, phone numbers, or handles exist anywhere in tracked files before `git init`.
  - Hardened `.gitignore`, `SECURITY.md` (threat model, BYOK storage isolation, prompt-injection sandboxing, vulnerability reporting), and `PRIVACY.md` (Chrome Web Store zero-telemetry disclosure).
- **Documentation & CI/CD:**
  - Production `README.md`, `CONTRIBUTING.md`, and `.github/workflows/ci.yml` (runs secret scan, `tsc --noEmit`, `vitest run`, `npm run build`, and packages `jumavoy-extension.zip`).
  - Clean Git repository initialization and publication via `gh` CLI (with explicit user confirmation before pushing public).

---

## 6. Execution Sequence (6-Agent Team in `AGENTS.md`)

1. **Step 1 — Freeze Shared Contracts (`src/shared/types.ts` & `constants.ts`)**
2. **Step 2 — Parallel Build Wave:**
   - **Agent 1 (`perception_engine_agent`):** Deep-DOM context, `all_frames` bridge, `[PAGE_OUTLINE]`, `find_on_page`, `scroll_to`, dead-scroll circuit breaker, hybrid click fallback.
   - **Agent 2 (`voice_and_agent_loop_specialist`):** Gemini Audio STT + Main-Point Summarizer, `thinkingConfig` optimization, upgraded orchestrator.
   - **Agent 3 (`ui_ux_engineer`):** Green/Yellow/Red Token Usage Bar, Mic recorder + `mic-permission.html` + Voice Summary Card.
   - **Agent 4 (`oss_security_devops_agent`):** `LICENSE`, `SECURITY.md`, `PRIVACY.md`, `CONTRIBUTING.md`, `README.md`, `.gitignore`, `.github/workflows/ci.yml`.
3. **Step 3 — QA Benchmark & Open-Source Release Wave:**
   - **Agent 5 (`qa_benchmark_auditor`):** Long-page scroll/iframe/context tests, voice & token-bar tests, zero-secret scan.
   - **Agent 6 (`engineering_manager`):** Final 8-Gate sign-off & supervised GitHub repository push.
