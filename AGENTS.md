# Multi-Agent Engineering Team Specification — Jumavoy v2.0 (`AGENTS.md`)

This document defines the **6-Agent Engineering System** responsible for upgrading **Jumavoy** (`d:\Jarvis`) with Deep Long-Context Page Comprehension, Cross-Origin Iframe & Inner-Container Scrolling, Voice-to-Task Transcription & Summarization, the Green/Yellow/Red Token Usage Bar, and Open-Source GitHub Security & Release.

---

## 1. Team Topology & Parallel Orchestration Flow

```text
                ┌──────────────────────────────────────────────┐
                │            6. Engineering Manager            │
                │ (Freezes src/shared/types.ts & Dispatches)   │
                └──────┬──────────┬──────────┬──────────┬──────┘
                       │          │          │          │
        ┌──────────────▼─┐  ┌─────▼────────┐ │ ┌────────▼───────┐
        │ 1. Deep-DOM &  │  │ 2. Token &   │ │ │ 4. Open-Source │
        │ Scroll Engine  │  │ Voice Agent  │ │ │ Security/DevOps│
        │ (cdp/content)  │  │ (agent/)     │ │ │ (OSS/CI/Docs)  │
        └──────────────┬─┘  └─────┬────────┘ │ └────────┬───────┘
                       │          │          ▼          │
                       │          │  ┌───────────────┐  │
                       │          │  │ 3. UI, Token  │  │
                       │          │  │ Bar & Voice UX│  │
                       │          │  │ (sidepanel/)  │  │
                       │          │  └───────┬───────┘  │
                       └──────────┴────┬─────┴──────────┘
                                       ▼
                ┌──────────────────────────────────────────────┐
                │    5. QA, Long-Page & Security Auditor       │
                │ (Vitest Suite, Benchmarks, Zero-Secret Scan) │
                └──────────────────────┬───────────────────────┘
                                       ▼
                ┌──────────────────────────────────────────────┐
                │            6. Engineering Manager            │
                │  (Audits 8 Gates → Supervised GitHub Push)   │
                └──────────────────────────────────────────────┘
```

---

## 2. The 6 Agents — Ownership Boundaries & Contracts

### Agent 1: Deep-DOM & Long-Context Engine Specialist (`perception_engine_agent`)
- **File Ownership:** `src/background/cdp/*`, `src/content/*`
- **Deliverables:**
  1. **All-Frames & OOPIF Collector (`frameBridge.ts` + CDP `Target.setAutoAttach`):** Maps interactive elements, prose, and scrollable panes inside nested & cross-origin iframes to main viewport coordinates.
  2. **Contextual Spatial Distiller (`spatialDistiller.ts`):**
     - Parent card/row context (`ctx="Title · Status"`) bound to repeating buttons (`"Go to activity"`, `"Apply"`, `"Continue"`).
     - `[PAGE_OUTLINE]` (global H1–H3 headings with offscreen `y` offsets + `SCROLL_PANES` map).
     - `[VIEWPORT_TEXT]` (~180–220 tokens of visible prose/instructions currently on screen).
     - Compact viewport-emitted `refId` numbering.
  3. **Deterministic Navigation & Hybrid Action Executor (`actionExecutor.ts`):**
     - `find_on_page(query)` and `scroll_to(ref_id | text | pane_id | position)` across inner scroll panes & iframes.
     - Inner-container `scroll` measurement + `SCROLL_BOUNDARY_REACHED` feedback on `0px` movement.
     - Viewport bounds + `elementFromPoint` occlusion check before click, with automatic in-frame DOM `.click()` fallback (fixing negative-coordinate misses).
     - Viewport-offset-aware `read_section` with pagination.

### Agent 2: Token Optimizer & Voice Intelligence Specialist (`voice_and_agent_loop_specialist`)
- **File Ownership:** `src/background/agent/*`, `src/background/index.ts`, `src/background/sessionManager.ts`
- **Deliverables:**
  1. **`thinkingConfig` & Token Accounting (`geminiClient.ts`, `historyCompressor.ts`):** `thinkingBudget: 0` on routine `flash-lite` turns, `256` on `flash` planning/recovery turns; full `thoughtsTokenCount` tracking.
  2. **Multimodal Voice Transcriber & Summarizer (`voiceTranscriber.ts`):** Processes `audio/webm;codecs=opus` (32 tok/sec on Gemini Flash-Lite) into structured `{ transcript, mainPoints, actionPrompt }`.
  3. **Stagnation Circuit Breaker (`orchestrator.ts`, `toolDeclarations.ts`, `systemPrompt.ts`):** Wires `find_on_page` & `scroll_to` and blocks repeated `0px` dead scrolls after 2 attempts.

### Agent 3: Editorial UI, Token Bar & Voice UX Engineer (`ui_ux_engineer`)
- **File Ownership:** `src/sidepanel/*`, `public/mic-permission.html`, `src/mic-permission/*`, `vite.config.ts`
- **Deliverables:**
  1. **Color-Coded Token Usage Bar (`TokenUsageBar.tsx`):** Bottom progress bar shifting Natural Green `#2E7D5B` (`0–50%`), Warm Ochre Yellow `#C98A24` (`50–80%`), and Brick Red `#C23B3B` (`80–100%+`), with configurable budget cap in Settings.
  2. **Voice-to-Task UI (`VoiceRecorderButton.tsx`, `VoiceSummaryCard.tsx`, `mic-permission.html`):** One-time MV3 tab mic-permission handshake, 5-bar SVG live audio meter, and Voice Summary Card (Main Points bullets + editable transcript + Run / Auto-Run). Zero emojis, zero purple gradients.

### Agent 4: Open-Source Security, Licensing & GitHub DevOps Agent (`oss_security_devops_agent`)
- **File Ownership:** `LICENSE`, `SECURITY.md`, `PRIVACY.md`, `CONTRIBUTING.md`, `README.md`, `.gitignore`, `.github/workflows/ci.yml`, `scripts/security-scan.mjs`
- **Deliverables:** MIT `LICENSE`, security & CWS privacy disclosures, automated secret/PII scanner (`0` leaked keys/emails/phones), open-source `README.md`, and GitHub Actions CI + release `.zip` builder.

### Agent 5: QA, Long-Page Stress & Security Auditor (`qa_benchmark_auditor`)
- **File Ownership:** `tests/*`, `docs/04_qa_and_token_report.md`
- **Deliverables:** Automated Vitest tests for card-context disambiguation, inner-container scrolling & `0px` circuit breaker, `find_on_page` / `scroll_to`, negative-coord click fallback, `thinkingConfig` budgets, Green/Yellow/Red token bar thresholds, voice JSON distillation, and repo-wide secret/PII scan.

### Agent 6: Engineering Manager & Release Gatekeeper (`engineering_manager`)
- **Deliverables:** Shared contract freeze, parallel agent orchestration, 8-Gate release verification, clean `git init`, and supervised `gh repo create` public release.

---

## 3. Manager's v2.0 Release Gate Rubric

| Gate | Requirement | Target Threshold |
| :--- | :--- | :--- |
| **G1. Build & MV3 Integrity** | Clean TS + Vite build (`dist/`), valid MV3 manifest, `mic-permission.html` bundled, zero remote code | `0` build/lint errors |
| **G2. Long-Page & SPA Mastery** | Inner scroll containers, cross-origin frame bridge, `[PAGE_OUTLINE]`, `find_on_page`, `scroll_to`, `0px` breaker | `100%` pass |
| **G3. Context & Click Precision** | Parent card context (`ctx="..."`), `[VIEWPORT_TEXT]`, scroll-aware `read_section`, zero negative-coord misses | `100%` pass |
| **G4. Real Token Efficiency** | Bounded `thinkingBudget` (`0` Lite / `256` Flash) keeps real Gemini turn usage lean | `≤ 1,800` avg real tok/turn |
| **G5. Color-Coded Token Bar** | Bottom progress bar shifts Green (`0–50%`), Yellow (`50–80%`), Red (`>80%`) accurately | Verified across all 3 zones |
| **G6. Voice-to-Task Pipeline** | MV3 mic permission handshake + Gemini Audio transcription + Main-Point bullet summary | Verified end-to-end |
| **G7. Dual-Mode & Safety** | `Turbo` vs `Review` gates, CAPTCHA/2FA handoff, prompt-injection stripping, zero emojis/purple UI | `100%` pass |
| **G8. Open-Source & Security** | MIT `LICENSE`, `SECURITY.md`, `PRIVACY.md`, `README.md`, CI workflow, `0` secrets/PII in repo | `0` leaks in `security-scan` |
