# Multi-Agent Engineering Team Specification: Jumavoy v2.1 (`AGENTS.md`)

**Mission:** Fix repetitive multi-page task execution, as seen in the IBM module failure, so that a 10-page "click X at the end of each page" module with a quiz completes in **≤ 5 LLM calls** and **≤ 12k tokens**. Root causes R1–R10 and the fix design are in [PLAN.md](PLAN.md).

---

## 1. Orchestration

```text
 6. Manager ──► 5. QA builds IBM-style replica fixture + failing tests (test-first)
                    │
        ┌───────────┼──────────────────────┐
        ▼           ▼                      ▼
 1. Perception   2. Agent Loop &        3. Side Panel UX
    & Targeting     Token Discipline       (progress + budget cards)
        └───────────┼──────────────────────┘
                    ▼
 5. QA reruns metrics ──(fix tickets)──► 1 / 2 / 3
                    ▼
 6. Manager: gates ► commit ► user live-retests on IBM module
```

Shared contract changes in `src/shared/types.ts` (registry entry, text-targeted action args, effect result, routine args/result, budget pause state) are made by the **Manager before** the parallel wave, so that no two agents edit the same file.

---

## 2. Agents and ownership

### Agent 1: Perception & Targeting (`perception_engine_agent`)
- **Owns:** `src/background/cdp/*`, `src/content/*`
- **Fixes:** R1, R2, R3, R4, R5
- **Deliverables:**
  1. `elementRegistry.ts`: per-task persistent registry of every element shown to the model (snapshot, `find_on_page`, `read_section`). Live re-location by backendNodeId or frame locator, with text fallback.
  2. Text-targeted `click` / `fill` (`{ text, nth?, near_ref? }`) resolved at execution time.
  3. Unicode-normalized matching (curly quotes, dashes, NBSP, case).
  4. Visibility-ranked `find_on_page` that labels each match `visible | hidden | disabled | offscreen`, filters non-actionable matches by default, puts the best match near the active section first, and auto-registers refs.
  5. Trusted iframe clicks: scroll inside the frame, read the live rect, map it to top-level coordinates, and use CDP `Input.dispatchMouseEvent`. Synthetic `.click()` is a last resort and is always reported.
  6. `effectVerifier.ts`: page signature before and after each action (URL, active heading, pane scroll height, target hash, mutation count, focus), returning `navigated | content_changed | no_change`.

### Agent 2: Agent Loop & Token Discipline (`voice_and_agent_loop_specialist`)
- **Owns:** `src/background/agent/*`, `src/background/index.ts`, `src/background/sessionManager.ts`
- **Fixes:** R6, R7, R8, R9, R10
- **Deliverables:**
  1. `routineExecutor.ts` plus a `run_routine` tool: a local loop with stop conditions `target_absent | no_effect_twice | quiz_detected | url_outside_scope | max_iterations | budget_reached`, streaming per-iteration progress.
  2. Loop and progress guards: fingerprint `tool + args + page signature`. Repeat 2 adds a note, repeat 3 escalates to Flash, repeat 4 pauses. Pause after 4 turns with no progress.
  3. Flash resolution fix in `keyVerifier.ts`: the Flash slot is never a Lite model. Escalate on turn 1, on failure or no-effect, on loop repeat 3, and when a quiz is detected.
  4. Budget enforcement: pause at 100% of the cap with a Continue/Stop request, plus an optional per-task ceiling.
  5. Overhead reduction: merge and shorten tool declarations, keep the system prompt at about 300 tokens or less, and target **≤ 1.6k real tokens per turn** from `usageMetadata`.

### Agent 3: Side Panel UX (`ui_ux_engineer`)
- **Owns:** `src/sidepanel/*`
- **Deliverables:**
  1. Routine progress card: "Routine: page 4 completed", iteration list, the stop reason, and Stop.
  2. Budget pause card: **Continue (+25k)** / **Stop**.
  3. Per-task token total and LLM call count in the completion summary.
  4. A "No Flash model available on this key" notice in Settings when the Flash slot is empty.
- **Design rules:** natural RGB palette, 1.5px stroke SVG icons, zero emojis, zero purple.

### Agent 5: QA & Replica Benchmark (`qa_benchmark_auditor`)
- **Owns:** `tests/*`, `docs/04_qa_and_token_report.md`
- **Deliverables:**
  1. **Test-first** IBM-style replica fixture: an inner scroll pane, a cross-origin iframe, 10 lesson pages with 5 duplicate "I’ve checked it out!" buttons (hidden or done), curly apostrophes, `isTrusted`-guarded click handlers, and 1 quiz page.
  2. Failing tests for R1–R10 before implementation, all passing after.
  3. A metrics report against the PLAN.md section 4 table, with measured LLM calls, tokens, pages completed, stale-ref failures, and no-effect clicks.

### Agent 6: Engineering Manager (`engineering_manager`)
- Freezes the shared contracts, dispatches the wave, triages QA tickets (max 3 cycles), checks the gates, commits, and asks the user for a live retest on the IBM module.

---

## 3. v2.1 release gates (all must pass)

| Gate | Requirement | Threshold |
| :--- | :--- | :--- |
| **G1. Build integrity** | `tsc`, `vite build`, all existing 39 tests, and `security-scan` | `0` errors, `0` regressions |
| **G2. Ref durability** | Any ref shown in the last 3 turns is actionable | `0` element-not-found |
| **G3. Correct target** | Hidden or done duplicates are never clicked | `100%` on the fixture |
| **G4. Real clicks** | iframe clicks are trusted; no-effect clicks are labeled `no_change` | `0` silent no-ops |
| **G5. Routine efficiency** | 10 pages + 1 quiz on the fixture | `≤ 5` LLM calls, `≤ 12k` tokens |
| **G6. Loop safety** | Identical action repeats before intervention | `≤ 2` |
| **G7. Model routing** | Flash used on turn 1, recovery, and quiz turns | `0` wrong-model turns |
| **G8. Budget** | Pause at 100% of the cap; real tokens per turn | Pause enforced; `≤ 1.6k` avg |
