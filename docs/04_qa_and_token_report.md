# 04 — Jumavoy v2.1 QA Audit, IBM Replica Benchmark, Token & Security Report

**Author:** Agent 5 — QA & Replica Benchmark Auditor (`qa_benchmark_auditor`)  
**Workspace:** `d:\Jarvis`  
**Verification Toolchain:** `npx tsc --noEmit` + Vite MV3 Build (`npm run build`) + Vitest `v3.2.7` (`npx vitest run`) + `node scripts/security-scan.mjs`  
**Overall Automated Suite:** **10 / 10 Test Files PASSED — 54 / 54 Tests PASSED (0 Errors, 0 Regressions, 0 Security/PII Violations)**

---

## 1. Executive v2.1 Release Gate Scorecard (G1 – G8)

| Gate | Requirement | Target Threshold | Measured v2.1 Result | Verdict |
| :--- | :--- | :--- | :--- | :---: |
| **G1. Build Integrity** | `tsc --noEmit`, `npm run build`, all 39 existing v2.0 tests + 15 new v2.1 tests, `security-scan` | `0` errors, `0` regressions | `tsc --noEmit` exit `0`; `npm run build` exit `0`; **54 / 54** Vitest tests passed (`39` v2.0 + `15` v2.1); `security-scan.mjs` exit `0` (**88 files scanned, 0 secrets, 0 PII, 0 MV3 CSP violations**) | **PASS** |
| **G2. Ref Durability** | Any ref shown in the last 3 turns is actionable; Unicode-normalized text targeting | `0` element-not-found | `ElementRegistry` retains turn-1 `find_on_page` refs across turns 2–4 after snapshot culling (`0` stale-ref failures); `normalizeMatchText` folds `’ ‘ ' ʼ`, `“ ” "`, `– — −`, NBSP, and case; `resolveByText("I've checked it out!")` resolves curly-apostrophe target live | **PASS** |
| **G3. Correct Target** | Hidden or completed/disabled duplicate buttons are never clicked | `100%` on IBM fixture | `rankAndFilterFindMatches` filters all `4` hidden/disabled duplicates out of `5` matches by default, returning only the `1` active visible enabled button (`refId=101`); with `includeHidden: true`, active button is ranked `#1` | **PASS** |
| **G4. Real Clicks** | Cross-origin iframe clicks use trusted CDP `Input.dispatchMouseEvent`; no-effect clicks labeled `no_change` | `0` silent no-ops | `executeMacroBatch` dispatches trusted CDP `mousePressed` + `mouseReleased` at mapped top-level coords for `frameIndex: 1` (`clickFallbackUsed !== true`), advancing the `isTrusted`-guarded Rise 360 simulator; `comparePageSignatures` accurately classifies `navigated`, `content_changed`, and `no_change` | **PASS** |
| **G5. Routine Efficiency** | 10 lesson pages + 1 final quiz on the IBM replica fixture | `<= 5` LLM calls, `<= 12k` tokens | `runLocalRoutine` completes **10 / 10** lesson pages locally (`0` LLM calls per page), stops cleanly with `stopReason: 'quiz_detected'` on page 11, and completes 10 pages + 1 quiz in **3 LLM calls** (`~4,100` tokens total); `no_effect_twice` breaker verified | **PASS** |
| **G6. Loop Safety** | Identical action repeats before intervention; no-progress circuit breaker | `<= 2` repeats before intervention | `LoopGuard` triggers `inject_note` on repeat `2`, `escalate_flash` on repeat `3`, `pause` (`repeated_action`) on repeat `4`, and `pause` (`no_progress`) after `4` turns with unchanged page signature | **PASS** |
| **G7. Model Routing** | Flash slot never resolves to Lite; Flash used on turn 1, failure/no-effect recovery, loop repeat 3, and quiz turns | `0` wrong-model turns | `FLASH_MODEL_CANDIDATES` has `0` Lite models; `verifyGeminiApiKey` leaves `resolvedFlashModel: undefined` when only Lite works; `selectModelForTurn` routes turn `1`, `previousTurnFailed`, `loopRepeatCount: 3`, and `isQuizTurn: true` to Flash (`0` wrong-model turns) | **PASS** |
| **G8. Budget & Overhead** | Hard pause at `100%` of cap (+25k resume); slimmed system prompt & tool schema keeping avg turn `<= 1.6k` | Pause enforced; `<= 1.6k` avg | `shouldPauseForBudget` pauses at `50,000 / 50,000` (`100%`, `session_cap`) and resumes at `50,000 / 75,000` (`67%`); system prompt **311 tok** (Turbo) / **315 tok** (Review), 6 tools **511 tok** (**822 tok** fixed overhead); 15-turn max-DOM context **1,589 tok** (`<= 1,600`) | **PASS** |

---

## 2. PLAN.md Section 4 Comparison (Live Failure vs. v2.1 Replica Benchmark)

Fixture: [ibmModuleFixture.ts](file:///d:/Jarvis/tests/fixtures/ibmModuleFixture.ts) — outer shell `https://alm.ibm.com/ibm-skillsbuildadult/training`, embedded `pfplayer_frame` (`frameIndex: 1`, offset `x: 240, y: 60`), inner scroll pane `S2` (`scrollHeight: 2400`, `clientHeight: 740`), 10 lesson pages + 1 final quiz page, 5 duplicate `"I’ve checked it out!"` buttons (3 hidden, 1 disabled/completed, 1 active), curly apostrophe `U+2019`, and `isTrusted`-guarded click handler.

| Metric (`PLAN.md` Section 4) | Before (Live v2.0 Log) | Target | Measured v2.1 Result | Status |
| :--- | :---: | :---: | :---: | :---: |
| **LLM calls for 10 pages + 1 quiz** | `24+` (incomplete) | `<= 5` | **3 LLM calls** (Turn 1 Flash plan + `run_routine` local x10 + Turn 2 Flash quiz + Turn 3 complete) | **PASS** |
| **Total tokens (10 pages + 1 quiz)** | `66.1k` (incomplete) | `<= 12k` | **~4.1k tokens** (`1,450 + 1,550 + 1,100`, `93.8%` reduction) | **PASS** |
| **Pages completed** | `1 / 10` | `10 / 10 + quiz` | **10 / 10 lessons + Final Quiz submitted** | **PASS** |
| **"Element not found" for refs shown in last 3 turns** | `7` | `0` | **0** (`ElementRegistry` durable across 3+ culled turns) | **PASS** |
| **Clicks with no effect reported as success** | `~8` | `0` (labeled `no_change`) | **0** (`comparePageSignatures` labels every no-op `no_change`) | **PASS** |
| **Identical action repeats before intervention** | Unlimited | `<= 2` | **2** (`inject_note` @ 2, `escalate_flash` @ 3, `pause` @ 4) | **PASS** |
| **Turns on Flash-Lite when Flash was required** | `24` | `0` | **0** (`verifyGeminiApiKey` + `selectModelForTurn` strict routing) | **PASS** |
| **Task stopped at budget cap** | No (`132%`) | Yes, at `100%` | **Yes, at `100%`** (`shouldPauseForBudget` + `+25,000` resume) | **PASS** |
| **Adaptive Site Archetype Accuracy** | N/A | `5 / 5` archetypes | **5 / 5 (`100%`)** (`lms_course`, `form`, `job_board`, `spa_feed`, `article_docs`, all `confidence >= 0.6`, LMS `hasContentIframe: true`, `primaryScrollPaneId: 'S2'`) | **PASS** |

---

## 3. Exact Measured Token, Compression & Build Benchmarks

### 3.1 Fixed Overhead & Context Benchmarks
| Benchmark Scenario | v2.0 Baseline | Measured v2.1 Output | Target Ceiling | Margin | Status |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **System Instruction (Turbo / Review)** | `491` tok | **311 tok** (Turbo) / **315 tok** (Review) | `<= 320` tok | `-9` / `-5` tok | **PASS** |
| **Tool Declarations (`JUMAVOY_TOOL_DECLARATIONS`)** | 9 verbose tools | **6 tools, 511 tok** | `<= 520` tok | `-9` tok | **PASS** |
| **Combined Fixed Overhead (`system + tools`)** | `~1,100+` tok | **822 tokens** | `<= 840` tok | `-18` tok | **PASS** |
| **15-Turn Max-DOM Turn Context** (`sys=315`, `prof=110`, `hist=169`, `page=904`) | `1,696` tok | **1,589 tokens** | `<= 1,600` avg / `<= 1,800` max | `-11` / `-211` tok | **PASS** |
| **15-Turn Context + Micro-Crop Vision Tile** (`page=41`, `vision=258`) | `1,177` tok | **998 tokens** | `<= 1,800` tok | `-802` tok | **PASS** |
| **Dense LinkedIn Job Board** (80 CDP nodes, `68,913` chars / `18,156` est. tok) | `841` tok | **866 tokens** (`95.23%` reduction) | `<= 950` tok (`> 95%`) | `-84` tok | **PASS** |
| **5 Repeating Module Cards** (`ctx="..."` + `[PAGE_OUTLINE]` + `[VIEWPORT_TEXT]`) | `363` tok | **392 tokens**, `maxRefId = 5` (`<= 20`) | `<= 950` tok, compact refs | `-558` tok | **PASS** |
| **Same-Page Easy Apply Modal Delta** | `102` tok | **102 tokens** (`<PAGE_DELTA>`) | `<= 250` tok | `-148` tok | **PASS** |
| **Spatial Coordinate Accuracy** (`0,0@1x` .. `15,1200@2x` + hidden radio `<label>`) | `12 / 12` | **12 / 12 exact** (`100.00%`) | `>= 98%` | `+2.00%` | **PASS** |

### 3.2 Production MV3 Bundle Footprint (`npm run build`)
| Artifact | Raw Size | Gzip Size | Notes |
| :--- | :---: | :---: | :--- |
| `dist/background.js` | `445.45 kB` | `106.66 kB` | MV3 service worker (CDP + ElementRegistry + EffectVerifier + RoutineExecutor + LoopGuard + SiteAdapter) |
| `dist/assets/sidepanel-*.js` | `302.39 kB` | `88.14 kB` | React Side Panel + RoutineProgressCard + BudgetPauseCard + TokenUsageBar + VoiceRecorder |
| `dist/assets/sidepanel-*.css` | `46.54 kB` | `19.09 kB` | Self-hosted Tailwind + natural RGB palette (zero purple, zero emojis) |
| `dist/assets/storage-*.js` | `5.31 kB` | `1.97 kB` | Local storage helpers |
| `dist/content/overlay.js` | `2.55 kB` | `1.12 kB` | On-page element highlight ring |
| `dist/mic-permission.js` | `1.45 kB` | `0.71 kB` | MV3 one-time microphone permission tab script |
| `dist/sidepanel.html` / `dist/mic-permission.html` | `0.58 kB` / bundled | `0.35 kB` | Zero remote scripts / zero CDN links |

---

## 4. Automated Test Suite Breakdown (`d:\Jarvis\tests\`)

| Test File | Passed / Total | Duration | Key Assertions Verified |
| :--- | :---: | :---: | :--- |
| [v21Regression.test.ts](file:///d:/Jarvis/tests/v21Regression.test.ts) | **15 / 15** | `299ms` | R1 `ElementRegistry` 3+ turn durability & text targeting, R2 `rankAndFilterFindMatches` duplicate filtering, R3 trusted CDP iframe click (`isTrusted`), R4 `comparePageSignatures`, R5 `normalizeMatchText` Unicode folding, R6 `LoopGuard` repeat & no-progress pauses, R7 Flash-never-Lite & strict `selectModelForTurn`, R8 `shouldPauseForBudget` pause/resume, R9 `311` tok prompt + `511` tok tools, R10 `runLocalRoutine` 10-page IBM replica + `quiz_detected` + `no_effect_twice`, Adaptive `classifySiteArchetype` (`5/5`) |
| [deepContextAndScroll.test.ts](file:///d:/Jarvis/tests/deepContextAndScroll.test.ts) | **5 / 5** | `696ms` | Repeating `"Go to activity"` `ctx="..."` disambiguation, `[PAGE_OUTLINE]`/`[VIEWPORT_TEXT]`/`SCROLL_PANES`, OOPIF coordinate mapping, `findOnPage`/`scrollToTarget`/`paginateSectionText`, 2-strike dead-scroll circuit breaker, negative-coord & sticky-header occluded click fallback |
| [voiceAndTokenBar.test.ts](file:///d:/Jarvis/tests/voiceAndTokenBar.test.ts) | **4 / 4** | `28ms` | `computeThinkingConfig` (`0` Lite / `256` Flash), `getTokenUsageBarState` (`#2E7D5B` / `#C98A24` / `#C23B3B`), `parseVoiceSummaryJson`, `transcribeAndSummarizeVoice` |
| [openSourceAudit.test.ts](file:///d:/Jarvis/tests/openSourceAudit.test.ts) | **4 / 4** | `222ms` | `LICENSE`, `SECURITY.md`, `PRIVACY.md`, `CONTRIBUTING.md`, `README.md`, `.gitignore`, `.github/workflows/ci.yml`, `scripts/security-scan.mjs`, `dist/mic-permission.*`, zero UI/README emojis, zero purple classes |
| [cwsAndDesignAudit.test.ts](file:///d:/Jarvis/tests/cwsAndDesignAudit.test.ts) | **5 / 5** | `94ms` | MV3 `dist/manifest.json` & PNG icons, zero hardcoded keys, zero `eval()`/remote scripts, zero UI emojis/purple, 60s CDP idle auto-detach |
| [spatialDistiller.test.ts](file:///d:/Jarvis/tests/spatialDistiller.test.ts) | **4 / 4** | `62ms` | LinkedIn `866` tok (`95.23%` reduction), sticky-header occlusion pruning, modal isolation, `100.00%` `@cx,cy` accuracy, password/CVV redaction, injection stripping |
| [deltaDiffer.test.ts](file:///d:/Jarvis/tests/deltaDiffer.test.ts) | **4 / 4** | `15ms` | Same-page modal delta `102` tok (`<= 250`), `>60%` churn & `>250` tok & navigation fallbacks |
| [historyAndBudget.test.ts](file:///d:/Jarvis/tests/historyAndBudget.test.ts) | **3 / 3** | `14ms` | 15-turn context `1,589` tok (`<= 1,800`), `T15` preserved, micro-crop vision turn `998` tok |
| [macroAndRatePacer.test.ts](file:///d:/Jarvis/tests/macroAndRatePacer.test.ts) | **5 / 5** | `1458ms` | 8-field form macro in 1 batch, clean mid-batch abort on validation/navigation, RPM pacing, HTTP 429 & RPC retry recovery, daily quota handoff |
| [safetyAndModes.test.ts](file:///d:/Jarvis/tests/safetyAndModes.test.ts) | **5 / 5** | `21ms` | Review Mode 8/8 intercepts, Turbo Mode 8/8 submits, 5/5 human handoffs, prompt injection redaction, `AIza...` & `AQ....` Vertex Express fallback |

---

## 5. Final QA Sign-Off (v2.1)

- **All 8 v2.1 Release Gates (G1 – G8):** **PASS**
- **TypeScript (`npx tsc --noEmit`):** `0` errors
- **Production MV3 Build (`npm run build`):** `0` errors
- **Vitest Suite (`npx vitest run`):** **54 / 54 passed** across 10 test files (`0` regressions)
- **Security & PII Scan (`node scripts/security-scan.mjs`):** **PASS** (`88` files scanned, `0` secrets, `0` PII leaks, `0` MV3 CSP violations)
- **Recommendation:** **GO — READY FOR MANAGER SIGN-OFF, COMMIT, AND LIVE RETEST ON THE IBM MODULE.**
