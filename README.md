<p align="center">
  <img src="public/icons/jumavoy-mark.svg" alt="Jumavoy mark" width="72" height="72" />
</p>

<h1 align="center">Jumavoy</h1>

<p align="center">
  <strong>Low-token, privacy-first browser automation powered by your own Gemini API key and Chrome DevTools Protocol.</strong>
</p>

<p align="center">
  Manifest V3 &middot; Bring-Your-Own-Key &middot; Deep-Context Spatial DOM &middot; Voice-to-Task &middot; MIT License
</p>

---

Jumavoy is an open-source Chrome Side Panel extension that automates multi-step web workflows directly inside your browser without sending screenshots on every turn or routing traffic through third-party servers. By combining a spatial DOM distiller, cross-origin iframe perception, inner-container scroll intelligence, and bounded Gemini reasoning budgets, Jumavoy keeps real billed token usage lean while reliably navigating complex single-page applications.

## Architecture Overview

```text
+-----------------------------------------------------------------------+
|  Chrome Side Panel (React + Tailwind, Local Fonts, Zero Telemetry)    |
|  - Prompt Composer & Voice-to-Task (Opus Audio -> Summary Card)       |
|  - Live Step Timeline & Turbo / Review Safety Controls                |
|  - Color-Coded Token Usage Bar (Green / Yellow / Red Budget Meter)    |
+-----------------------------------+-----------------------------------+
                                    | chrome.runtime messages
                                    v
+-----------------------------------------------------------------------+
|  MV3 Background Service Worker (src/background/)                      |
|  - Agent Orchestrator + Stagnation Circuit Breaker                    |
|  - Gemini Client (thinkingBudget: 0 Lite / 256 Flash, Direct HTTPS)   |
|  - Voice Transcriber (32 tok/sec Opus Audio -> Structured JSON)       |
|  - CDP Session Manager & Hybrid Action Executor                       |
+-------------------+-------------------------------+-------------------+
                    | Chrome DevTools Protocol      | chrome.scripting
                    v                               v
+-----------------------------------+   +-------------------------------+
|  Active Tab & Cross-Origin Frames |   |  All-Frames DOM Bridge        |
|  - Spatial Distiller (<PAGE_STATE>)|   |  - Inner Scroll Pane Mapping  |
|  - Parent Card Context (ctx="...") |   |  - Occlusion & Click Fallback |
|  - [PAGE_OUTLINE] + [VIEWPORT_TEXT]|   |  - find_on_page / scroll_to   |
+-----------------------------------+   +-------------------------------+
                                    |
                                    | Direct HTTPS (BYOK from chrome.storage.local)
                                    v
                  https://generativelanguage.googleapis.com/
```

## Deep-Context Spatial-DOM & Token Efficiency

Traditional screenshot-based browser agents burn thousands of tokens per step and frequently lose track of scrollable panes, repeating buttons, or cross-origin iframes. Jumavoy v2.0 replaces blind scrolling and raw DOM dumps with a compact, structured `<PAGE_STATE>` representation:

| Capability | Naive Screenshot / DOM Loop | Jumavoy v2.0 Engine |
| :--- | :--- | :--- |
| **Average Real Billed Tokens / Turn** | 3,500 – 8,000+ tokens | **1,100 – 1,750 tokens** (`thinkingBudget: 0` on Flash-Lite, `256` on Flash) |
| **Repeating Button Disambiguation** | Ambiguous (`[btn "Continue"]`) | **Parent Card Context** (`ctx="Module 3: Deployment · Not started"`) |
| **Long-Page Navigation** | Blind `500px` scroll loops | **`[PAGE_OUTLINE]` + `find_on_page` (<25ms) + `scroll_to`** in 1 turn |
| **Inner Scroll Containers & OOPIFs** | Stuck at `window.scrollY = 0` | **All-frames bridge + `SCROLL_PANES` map + 0px dead-scroll circuit breaker** |
| **Click Precision** | Negative-coord & sticky-header misses | **Viewport bounds + `elementFromPoint` occlusion check + DOM `.click()` fallback** |
| **Visible Prose Awareness** | Button-only or top-of-page `<main>` slice | **`[VIEWPORT_TEXT]` (~200 tok) + scroll-aware paginated `read_section`** |

## Key Features

### Voice-to-Task (Speech-to-Text + Main-Point Summarizer)
- **One-Time MV3 Mic Handshake:** Cleanly resolves Chrome's Side Panel microphone permission flow via `public/mic-permission.html`, unlocking direct Side Panel recording permanently.
- **Low-Token Multimodal Audio:** Captures compact `audio/webm;codecs=opus` with a live 5-bar SVG audio level meter and processes speech on Gemini Flash-Lite at **32 tokens/sec** (~480 tokens for 15 seconds of speech).
- **Structured Voice Summary Card:** Distills spoken instructions into **Main Points** bullets, an editable verbatim transcript, and a ready-to-run task prompt with **Run Task**, **Edit in Composer**, and optional **Auto-Run**.

### Color-Coded Token Usage Bar
Integrated directly below the composer footer to keep real-time API spend transparent:
- **0% – 50%:** Natural Forest Green (`#2E7D5B`)
- **50% – 80%:** Warm Ochre Yellow (`#C98A24`)
- **80% – 100%+:** Brick Alert Red (`#C23B3B`)
- Displays exact session token consumption (including Gemini `thoughtsTokenCount`), last-turn cost, live RPM pace, and a configurable session budget cap (`25k`, `50k`, `100k`, or `250k` tokens) with one-click reset.

### Execution Modes & Safety Boundaries
- **Review Mode:** Pauses before high-impact actions (form submissions, deletions, purchases, account updates, or outbound sends) and waits for explicit user approval in the Side Panel.
- **Turbo Mode:** Executes routine navigation, scrolling, and form filling at full speed while retaining hard stops for destructive actions and stagnation circuit breakers.
- **CAPTCHA & 2FA Human Handoff:** Jumavoy never attempts to solve or bypass CAPTCHAs, bot checks, or 2FA/MFA prompts. Execution pauses cleanly so you can complete verification directly in the tab.
- **Prompt-Injection Sandboxing:** Untrusted web page text is sanitized and fenced inside `<PAGE_STATE>...</PAGE_STATE>` blocks so page content cannot override user instructions.

## Installation (Unpacked Chrome Extension)

### Prerequisites
- Node.js **20+** and npm **10+**
- Google Chrome
- A Google Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey)

### Build & Load

```bash
git clone https://github.com/<owner>/jumavoy.git
cd jumavoy
npm install
npm run build
```

1. Open `chrome://extensions` in Google Chrome.
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the `d:\Jarvis\dist` (or `./dist`) directory.
4. Click the Jumavoy toolbar icon to open the Side Panel.
5. Open **Settings**, paste your Gemini API key (stored locally in `chrome.storage.local` only), and run your first task.

## Verification & Development

```bash
# Run automated secret, PII, and MV3 CSP security scan
node scripts/security-scan.mjs

# Type-check TypeScript sources
npm run typecheck

# Run the Vitest test suite
npm test

# Production MV3 build
npm run build
```

## Security, Privacy & Contributing

- **Security Policy:** See [SECURITY.md](SECURITY.md) for BYOK storage isolation, MV3 CSP, `<PAGE_STATE>` prompt-injection sandboxing, and vulnerability reporting.
- **Privacy Policy:** See [PRIVACY.md](PRIVACY.md) for our Chrome Web Store-ready zero-telemetry disclosure.
- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, coding standards, and pull request requirements.

## License

Jumavoy is released under the [MIT License](LICENSE). Copyright (c) 2026 Jumavoy Contributors.
