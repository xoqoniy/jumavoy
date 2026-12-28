# Privacy Policy

**Effective Date:** January 1, 2026
**Extension:** Jumavoy (Chrome Manifest V3 Extension)

Jumavoy is built on a strict local-first, zero-telemetry architecture. The developers of Jumavoy do not operate any backend servers, do not collect personal data, and cannot access your browsing activity, prompts, voice recordings, or API keys.

## 1. Data We Do Not Collect

Jumavoy collects **zero** data on developer-owned or third-party analytics servers:
- No telemetry, usage analytics, or crash reports.
- No account registration, user profiles, or tracking identifiers.
- No remote logging of visited URLs, page contents, prompts, or audio recordings.
- No sale, rental, or sharing of user data with advertisers or data brokers.

## 2. Local-Only Storage

All configuration and session state are stored locally in your browser via `chrome.storage.local`:
- Your Google Gemini API key (Bring-Your-Own-Key).
- Extension preferences (execution mode, model selection, token budget cap, and voice preferences).
- Ephemeral task session state and token usage counters.

You may clear this data at any time from the extension Settings panel or by removing the extension from Chrome.

## 3. Direct Browser-to-Google-Gemini Communication

When you explicitly initiate a task or use Voice-to-Task:
- Your browser communicates **directly** with Google's official Gemini API endpoints (`https://generativelanguage.googleapis.com/` or `https://aiplatform.googleapis.com/`) using your own API key.
- Requests include only the task prompt, compact distilled page state (`<PAGE_STATE>`) from the active tab you chose to automate, or the audio clip you explicitly recorded for transcription.
- No intermediate proxy or developer server sits between your browser and Google's API.
- Data sent to Google's Gemini API is governed by Google's API Terms of Service and Privacy Policy for your own API key and billing tier.

## 4. Chrome Permissions Justification

Jumavoy requests only the permissions required for user-initiated browser automation:
- `debugger`: Attaches Chrome DevTools Protocol (CDP) to the active tab during a user-initiated task for spatial DOM perception and verified input dispatch.
- `sidePanel`: Renders the Jumavoy workspace in Chrome's native Side Panel.
- `tabs`, `tabGroups`, `activeTab`: Identifies the active tab and organizes automation tabs when requested.
- `scripting`: Injects the local frame bridge into the active tab to read visible layout and scroll containers across frames.
- `storage`: Persists your API key and preferences locally in `chrome.storage.local`.
- Microphone access (optional, requested only if you click the Voice-to-Task button): Captures short audio clips on demand for speech-to-text task creation; audio is never recorded in the background.

## 5. Chrome Web Store Limited Use Compliance

Jumavoy's use of information received from Chrome APIs adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements.

## 6. Changes to This Policy

Material changes to this Privacy Policy will be documented in this repository's `PRIVACY.md` file with an updated effective date.

## 7. Contact

For privacy questions or inquiries, please open a discussion or issue in the Jumavoy GitHub repository.
