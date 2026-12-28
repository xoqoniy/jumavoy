# Contributing to Jumavoy

Thank you for your interest in contributing to Jumavoy. This guide covers local development, architecture boundaries, coding standards, and the pull request checklist.

## Prerequisites

- **Node.js 20+** (LTS recommended)
- **npm 10+**
- **Google Chrome** (or Chromium-based browser supporting Manifest V3 Side Panel and Chrome DevTools Protocol)

## Local Setup

```bash
git clone https://github.com/<owner>/jumavoy.git
cd jumavoy
npm install
```

### Common Commands

| Command | Purpose |
| :--- | :--- |
| `npm run build` | Generates icons, builds the MV3 Side Panel/background bundle, and builds the content script into `dist/` |
| `npm run typecheck` | Runs TypeScript type checking (`tsc --noEmit`) |
| `npm test` | Runs the Vitest unit and integration test suite |
| `node scripts/security-scan.mjs` | Runs the secret, PII, and MV3 CSP security scanner across the workspace |
| `npm run dev` | Starts Vite in development mode |

To load your local build in Chrome:
1. Run `npm run build`.
2. Open `chrome://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the `dist/` directory.

## Architecture Overview

```text
src/
├── background/
│   ├── cdp/          # Chrome DevTools Protocol session, spatial distiller, action executor
│   ├── agent/        # Gemini client, orchestrator, tool declarations, voice transcriber
│   ├── index.ts      # MV3 service worker message router
│   └── sessionManager.ts
├── content/          # Lightweight all-frames DOM bridge for cross-origin & inner scroll panes
├── sidepanel/        # React + Tailwind editorial UI, TokenUsageBar, Voice-to-Task components
├── mic-permission/   # One-time MV3 microphone permission handshake page
└── shared/           # Frozen TypeScript contracts, message types, constants
public/
├── manifest.json     # MV3 manifest with strict CSP
├── mic-permission.html
└── icons/            # Brand mark SVG and generated PNG icons
scripts/
├── generate-icons.mjs
└── security-scan.mjs # Automated secret, PII, and CSP compliance scanner
tests/                # Vitest test suite
```

## Coding & Design Standards

1. **Zero Hardcoded Secrets or PII**
   - Never commit API keys (`AIza...`, `AQ....`), private keys, `.env` files, personal email addresses, or real phone numbers in source, tests, or documentation.
   - Always use synthetic placeholders (for example, `user@example.com` or `555-0100`) in test fixtures.
   - Run `node scripts/security-scan.mjs` before opening a pull request.

2. **Strict MV3 Content Security Policy**
   - Never use `eval()`, `new Function()`, inline event handlers, or remote `<script src="https://...">` tags in `src/` or `public/`.
   - Bundle all fonts, icons, and dependencies locally.

3. **Editorial UI Aesthetic**
   - **Zero emojis** in the extension UI, tooltips, system messages, and documentation. Use crisp vector icons (`lucide-react` or custom inline SVG).
   - **Zero generic purple styling** (no purple gradients, purple glow shadows, or purple-indigo accent themes). Follow Jumavoy's natural RGB editorial palette:
     - Natural Forest Green: `#2E7D5B`
     - Warm Ochre Yellow: `#C98A24`
     - Brick Alert Red: `#C23B3B`
     - Neutral stone/paper surfaces and high-contrast ink typography (`DM Sans` + `JetBrains Mono`).

4. **Token Efficiency First**
   - Keep `<PAGE_STATE>` payloads compact and bounded.
   - Do not add unbounded DOM dumps or full-page screenshots to routine execution turns.
   - Preserve `thinkingConfig` budgets on routine `flash-lite` turns.

5. **Safety Boundaries**
   - Never bypass Review Mode confirmation gates, prompt-injection `<PAGE_STATE>` delimiters, or CAPTCHA/2FA human-handoff pauses.

## Pull Request Checklist

Before submitting a pull request, verify every item below:

- [ ] `node scripts/security-scan.mjs` exits with code `0` (zero leaks or CSP violations).
- [ ] `npm run typecheck` passes with zero errors.
- [ ] `npm test` passes with zero failures.
- [ ] `npm run build` completes cleanly and `dist/` loads in Chrome without console errors.
- [ ] New behavior is covered by Vitest tests in `tests/`.
- [ ] UI changes contain zero emojis and follow the natural editorial color palette.
- [ ] Documentation (`README.md`, `SECURITY.md`, `PRIVACY.md`) is updated if permissions or user-facing behavior changed.
