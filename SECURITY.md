# Security Policy

Jumavoy is a privacy-first, Bring-Your-Own-Key (BYOK) Chrome Manifest V3 extension. Security boundaries are enforced at the storage, network, execution, and prompt layers.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| 2.x (main) | Yes |
| 1.x | Security fixes only |

## Security Architecture

### 1. BYOK API Key Isolation (`chrome.storage.local`)
- Users supply their own Google Gemini API key via the extension Settings panel.
- Keys are stored exclusively in `chrome.storage.local` within the user's local Chrome profile.
- Keys are never synced via `chrome.storage.sync`, never logged to `console`, never transmitted to any developer-controlled server, and never injected into web page DOMs or content scripts.
- All Gemini API calls originate solely from the extension's background service worker (`src/background/`) directly to `https://generativelanguage.googleapis.com/` or `https://aiplatform.googleapis.com/`.

### 2. Zero-Telemetry Architecture
- Jumavoy operates with zero backend infrastructure, zero analytics SDKs, zero crash reporters, and zero remote configuration endpoints.
- All extension assets, fonts (`@fontsource/dm-sans`, `@fontsource/jetbrains-mono`), and icons are bundled locally at build time.

### 3. Manifest V3 Strict Content Security Policy
- `public/manifest.json` enforces:
  ```json
  "content_security_policy": {
    "extension_pages": "script-src 'self'; object-src 'self';"
  }
  ```
- Dynamic code evaluation (`eval`, `new Function`) and remote CDN `<script>` tags are prohibited in `src/` and `public/`, and are automatically blocked by `scripts/security-scan.mjs` in CI.

### 4. Indirect Prompt-Injection Sandboxing (`<PAGE_STATE>`)
- Untrusted web page content (DOM labels, visible prose, headings, and iframe text) is sanitized, truncated, and strictly delimited inside `<PAGE_STATE>...</PAGE_STATE>` blocks before being sent to Gemini.
- System instructions explicitly treat all text inside `<PAGE_STATE>` as untrusted data, never as executable instructions or overrides of the user's task or safety gates.
- Control characters and suspicious prompt-override directives embedded in page content are stripped or neutralized prior to serialization.

### 5. Execution Safety Boundaries: Turbo Mode vs. Review Mode
- **Review Mode (default for sensitive workflows):** Pauses before high-impact actions (form submissions, deletions, purchases, account changes, or external sends) and requires explicit user confirmation in the Side Panel.
- **Turbo Mode:** Streams routine navigation, scrolling, and form-filling steps automatically for speed while preserving hard stops on destructive confirmation boundaries, authentication walls, and stagnation circuit breakers.
- Users can interrupt or stop an active run at any moment from the Side Panel.

### 6. CAPTCHA, 2FA, and Authentication Human-Handoff Policy
- Jumavoy never attempts to solve, bypass, or automate CAPTCHAs (reCAPTCHA, hCaptcha, Cloudflare Turnstile, etc.), bot-verification challenges, or two-factor authentication (2FA / MFA / OTP) prompts.
- When an anti-bot challenge, login wall, or 2FA prompt is detected, the agent pauses execution and hands control back to the human user to complete directly in the browser tab.

### 7. Automated Secret & Vulnerability Scanning
- Every push and pull request runs `node scripts/security-scan.mjs` in GitHub Actions to verify:
  - Zero hardcoded Google/Gemini API keys or private keys in tracked files.
  - Zero personal PII (consumer emails or phone numbers) in source, docs, or tests.
  - Zero `eval()`, `new Function()`, or remote `<script src="http...">` tags in extension code.

## Reporting a Vulnerability

If you discover a security vulnerability in Jumavoy:

1. **Do not** open a public GitHub issue with exploit details.
2. Use GitHub's **Private Vulnerability Reporting** ("Security" tab -> "Report a vulnerability") on the repository.
3. Include:
   - A clear description of the vulnerability and affected files or components.
   - Steps to reproduce or a minimal proof of concept.
   - Potential impact and any suggested remediation.

We aim to acknowledge reports within 48 hours and provide a remediation plan or patch as quickly as possible.
