# Jumavoy v2.1 Fix Plan: Repetitive Multi-Page Tasks (IBM Module Failure)

## 1. What happened

Task: *"complete this module, click I've checked it out at the end of each page, do quizzes"*.

Result: 24 turns, **66.1k tokens (132% of the 50k cap)**, RPM saturated at 12/12, and only **1 page confirmed advanced** (turn 1). Every other turn either searched, clicked something that didn't exist anymore, or clicked something that did nothing.

| Turns | Pattern in the log | Turns spent |
| :--- | :--- | :--- |
| 1 | Click `[16]` at `@708,450`: worked | 1 |
| 2, 11–13 | Clicks at **negative coordinates** (`@708,-41`, `-107`, `-88`) | 4 |
| 3–5, 7, 9, 14–15, 17, 19, 21, 24 | `find_on_page` repeated, mostly the **same query** ("checked" x5, "checked it out" x3) | 12 |
| 6, 8, 10, 16, 18, 20, 22 | Clicks on refs from search results (`[126]` x3, `[101]`, `[185]`, `[524]`, `[175]`) **failed: element not found** | 7 |

## 2. Root causes (confirmed in code)

| # | Root cause | Where | Effect in the log |
| :--- | :--- | :--- | :--- |
| **R1** | **Search results return refs that can't be clicked.** `findOnPage` attaches refIds from the *current* snapshot by loose text matching. The next turn takes a *new* snapshot, and offscreen elements in pane S2 are culled by the 950-token budget, so those refs don't exist anymore. `executeMacroBatch` only resolves refs from the current snapshot, so it fails with `element_not_found`. | `actionExecutor.ts` L1054–1064, L752–768 | 7 failed clicks after "successful" searches |
| **R2** | **Duplicate hidden buttons.** The module renders several "I’ve checked it out!" buttons (5 matches): previous pages, collapsed pages, or pages that are already done. `find_on_page` doesn't report visibility, enabled state, or which one belongs to the active page, so the model kept choosing the wrong one. | `frameBridge.ts` `findOnPageAcrossFrames` | `[35]` clicked 3 times; the page never advanced |
| **R3** | **Untrusted clicks inside iframes.** For iframe (OOPIF) elements, the click path *always* uses a synthetic DOM `.click()`. LMS players often ignore events where `isTrusted === false`. Also, `refreshElementCenter` can't resolve synthetic iframe node IDs, so it reuses stale snapshot coordinates, which is where the negative `y` values come from. CDP `Input.dispatchMouseEvent` at correct top-level coordinates *does* reach iframe content as a trusted click. | `actionExecutor.ts` L783–815 | Clicks marked "done" with no effect |
| **R4** | **No check that a click did anything.** A click is reported as `done` as soon as the event is sent. The model gets no signal like "nothing changed", so it keeps retrying blind. | `executeMacroBatch` | Repeated identical clicks |
| **R5** | **Curly apostrophe mismatch.** The page uses `’` (U+2019). The model searched with `'` (ASCII) and got 0 matches. | `findOnPageAcrossFrames` | Turn 3 wasted |
| **R6** | **No loop detection.** Identical tool calls with no page change aren't detected, so the 24-turn cap is the only stop. | `orchestrator.ts` | 12 repeated searches |
| **R7** | **Flash escalation never happens.** The key verifier's Flash fallback list contains the Lite model, and any non-404 probe error falls back to the Lite model. So the "Flash" slot resolves to Flash-Lite, and turn 1, failure recovery, and quizzes all run on the weakest model. | `keyVerifier.ts` L134–150, `constants.ts` `FLASH_MODEL_CANDIDATES` | All 24 turns show `flash-lite` |
| **R8** | **Token budget isn't enforced.** The bar turns red, but nothing pauses the task at 100%. | `orchestrator.ts` | Continued to 132% |
| **R9** | **Fixed overhead per turn is too large.** 9 tool declarations with long descriptions plus a 491-token system prompt are re-sent every turn. Real usage was **2.4k–3.7k per turn**, against a target of ≤1.8k. | `toolDeclarations.ts`, `systemPrompt.ts` | ~1k tokens of overhead x 24 turns |
| **R10** | **One LLM call per page for a mechanical loop.** "Scroll to the bottom, click X, wait, repeat" needs no reasoning after the first page, but every iteration costs a full turn. | Architecture | 24+ calls for a 10-page module |

## 3. Fix architecture

```mermaid
flowchart TD
    P["User prompt"] --> F["Turn 1 on Flash: understand the page and identify the routine"]
    F -->|"run_routine(steps, until)"| R["Local Routine Executor (0 LLM tokens per page)"]
    R --> T["Text-targeted action: find a visible, enabled match near the active section"]
    T --> C["Trusted CDP click at fresh coordinates (inside iframes too)"]
    C --> V{"Effect verified? (DOM, URL, or heading changed)"}
    V -->|"Yes"| R
    V -->|"No change, target missing, or quiz detected"| H["Return control to the LLM with an exact reason"]
    H --> Q["Flash handles quiz or recovery"] --> R
    R -->|"Done or limit reached"| D["complete_task"]
    G["Guards: loop detector, progress tracker, token budget stop"] -.-> F & R & H
```

### A. Make every ref clickable (fixes R1, R5)
1. **Persistent Element Registry** (per task, keyed by refId). Stores `{ backendNodeId | frame locator, text, role, frameId, paneId, last rect }` for **every element the model has ever been shown**, including `find_on_page` and `read_section` results. The executor resolves refs from the registry, not just the current snapshot, and re-locates the element live before acting.
2. **Text-targeted actions.** `click`/`fill` accept `{ text, nth?, near_ref? }` as well as `ref_id`, and are resolved at execution time. This removes the "ref went stale between turns" class of bugs entirely.
3. **Unicode-normalized search.** Fold `’ ‘ ' ʼ`, `“ ” "`, en/em dashes, NBSP, and case before comparing.

### B. Choose the right element and click it for real (fixes R2, R3)
4. **Visibility-ranked `find_on_page`.** Each match reports `visible | hidden | disabled | offscreen`, its in-viewport status, and its distance from the active section. Hidden and disabled matches are filtered out by default, and the **best actionable match** is returned first, with `[n]` refs already registered.
5. **Trusted iframe clicks.** Scroll the element into view *inside its frame*, re-read its live rect, map it to top-level viewport coordinates, and dispatch CDP `Input.dispatchMouseEvent`. The synthetic `.click()` is a last resort, and the result reports when it was used.

### C. Verify, then decide (fixes R4, R6)
6. **Click effect verification.** Before and after each click, compare a cheap page signature: URL, active heading, scroll height of the active pane, a hash of the target's text and attributes, mutation count, and focus. Report `EFFECT: navigated | content_changed | no_change`. The second consecutive `no_change` on the same target becomes a hard tool note.
7. **Loop and progress guards.** Fingerprint each turn as `tool + normalized args + page signature`.
   - **Repeat 2:** inject a note listing what already failed.
   - **Repeat 3:** escalate to Flash.
   - **Repeat 4:** pause and ask the user.

   Progress means a new URL, a new outline heading, a changed progress %, or one fewer remaining target. If there's no progress for 4 turns, the task pauses.

### D. Run repetitive work locally (fixes R10, the main token saver)
8. **`run_routine` tool.** The model sends the loop once, for example:
   ```json
   { "steps": [
       { "action": "scroll_to", "position": "bottom", "pane": "active" },
       { "action": "click", "text": "I’ve checked it out!" } ],
     "until": ["target_absent", "no_effect_twice", "quiz_detected", "url_outside_course"],
     "max_iterations": 30 }
   ```
   The executor loops locally with effect verification after each iteration and streams progress ("Page 4 done") to the side panel. It returns to the LLM only when a stop condition fires, for example a quiz page, which Flash then answers before resuming the routine.

### E. Model and token discipline (fixes R7, R8, R9)
9. **Fix Flash resolution.** The Flash slot must be a non-Lite model, otherwise it stays empty. If no Flash model is available, the UI says so. Escalate to Flash on turn 1, after any failed or no-effect turn, on loop repeat 3, and when a quiz is detected.
10. **Enforce the budget.** At 100% of the cap, pause with a **Continue (+25k)** / **Stop** card. Add an optional per-task ceiling (default 40% of the cap) and per-task token totals in the summary.
11. **Slim the fixed overhead.** Merge `find_on_page`, `scroll_to`, and `read_section` into fewer tools with short descriptions. Cut the system prompt to about 300 tokens. Target **≤1.6k real tokens per turn** (measured from `usageMetadata`, not estimated).

## 4. Success metrics (on a local IBM-style replica fixture)

The fixture includes an inner scroll pane, a cross-origin iframe, 5 duplicate buttons (4 hidden or done), curly apostrophes, `isTrusted`-guarded handlers, and 1 quiz page.

| Metric | Before (live log) | Target |
| :--- | :--- | :--- |
| LLM calls for 10 pages + 1 quiz | 24+ (incomplete) | **≤ 5** |
| Total tokens | 66.1k (incomplete) | **≤ 12k** |
| Pages completed | 1 | **10 / 10 + quiz** |
| "Element not found" for any ref shown in the last 3 turns | 7 | **0** |
| Clicks with no effect reported as success | ~8 | **0** (all labeled `no_change`) |
| Identical action repeats before intervention | unlimited | **≤ 2** |
| Turns on Flash-Lite when Flash was required | 24 | **0** |
| Task stopped at budget cap | No (132%) | **Yes, at 100%** |

## 5. Execution order

1. **Agent 5 (QA)** builds the replica fixture and writes failing tests for R1–R10 first.
2. **Parallel wave:**
   - **Agent 1** (cdp/content): A, B, and C6.
   - **Agent 2** (agent loop): C7, D, and E.
   - **Agent 3** (side panel): routine progress card, budget pause card, per-task totals.
3. **Agent 5** reruns everything against the metrics table.
4. **Agent 6** checks the gates, commits, and you do a live retest on the IBM module.
