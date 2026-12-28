/**
 * Jumavoy x Antigravity CLI Runner (`agyRunner.mjs`)
 *
 * Spawns the official `agy` CLI from the isolated browser-only workspace:
 *   agy -p <prompt> --output-format stream-json --model <model> --effort <effort> --disable-slash-commands
 *   (+ --conversation <id> ONLY for follow-up turns on the same task)
 *
 * Security invariants:
 *   - Runs exclusively inside the isolated workspace (`cwd: workspaceDir`)
 *   - Relies on `.agents/hooks.json` (`guard-pre-tool.mjs`) + `settings.json` allowlist
 *   - Never passes permission-bypass flags
 *   - Immediately terminates the full process tree on `stop()`
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { DEFAULT_WORKSPACE_DIR } from './workspaceSetup.mjs';

export const DEFAULT_AGY_MODEL = 'gemini-helium-low';
export const FALLBACK_AGY_MODEL = 'gemini-4-hydrogen-low';
export const DEFAULT_AGY_EFFORT = 'low';
export const DEFAULT_STEP_LIMIT = 25;

const MODEL_FALLBACK_RE =
  /invalid\s+model\s+selection|quota\s+reached|third-party\s+quota|model\s+.*not\s+recognized|not\s+available/i;

/**
 * Builds the exact CLI argument array for `agy`.
 */
export function buildAgyArgs({
  prompt,
  model = DEFAULT_AGY_MODEL,
  effort = DEFAULT_AGY_EFFORT,
  conversationId,
}) {
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    throw new Error('Prompt must be a non-empty string.');
  }

  const args = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--model',
    model || DEFAULT_AGY_MODEL,
    '--effort',
    effort || DEFAULT_AGY_EFFORT,
    '--disable-slash-commands',
  ];

  if (typeof conversationId === 'string' && conversationId.trim().length > 0) {
    args.push('--conversation', conversationId.trim());
  }

  return args;
}

/**
 * Kills a process and its entire child process tree immediately.
 * Windows: `taskkill /PID <pid> /T /F`
 * POSIX:   `process.kill(-pid, 'SIGKILL')` with `process.kill(pid, 'SIGKILL')` fallback.
 */
export function killProcessTree(pid, childRef) {
  if (!pid || typeof pid !== 'number') {
    try {
      childRef?.kill('SIGKILL');
    } catch {
      // ignore
    }
    return;
  }

  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {
        try {
          childRef?.kill('SIGKILL');
        } catch {
          // ignore
        }
      });
    } catch {
      try {
        childRef?.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
  try {
    childRef?.kill('SIGKILL');
  } catch {
    // ignore
  }
}

function extractConversationId(event) {
  if (!event || typeof event !== 'object') return null;
  const candidate =
    event.conversation_id ??
    event.conversationId ??
    event.session_id ??
    event.sessionId ??
    event.step_update?.conversation_id ??
    event.result?.conversation_id ??
    event.data?.conversation_id ??
    event.data?.conversationId;
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

function getEventKind(event) {
  return String(event?.event || event?.type || '').toLowerCase();
}

function isToolStepUpdate(event) {
  if (!event || typeof event !== 'object') return false;
  if (getEventKind(event) !== 'step_update') return false;

  const su = event.step_update && typeof event.step_update === 'object' ? event.step_update : event;
  if (su.toolCall || su.tool_call || su.toolName || su.tool_name || su.tool_info) {
    return true;
  }
  if (su.step?.toolCall || su.step?.tool_call || su.step?.toolName) {
    return true;
  }
  const kind = String(su.stepType || su.step_type || su.kind || su.category || '').toLowerCase();
  if (kind.includes('tool') || kind.includes('mcp')) {
    return true;
  }
  return false;
}

function getStepDedupeId(event) {
  const su = event.step_update && typeof event.step_update === 'object' ? event.step_update : event;
  const id =
    su.toolCallId ??
    su.tool_call_id ??
    su.callId ??
    su.call_id ??
    su.stepId ??
    su.step_id ??
    su.step_index ??
    su.toolCall?.id ??
    su.tool_call?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
}

export class AgyRunner {
  constructor({
    workspaceDir = DEFAULT_WORKSPACE_DIR,
    agyBinary = 'agy',
    stepLimit = DEFAULT_STEP_LIMIT,
    spawnImpl = spawn,
  } = {}) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.agyBinary = agyBinary;
    this.defaultStepLimit = stepLimit;
    this.spawnImpl = spawnImpl;

    this.activeChild = null;
    this.activeConversationId = null;
    this.stepCount = 0;
    this.stepLimit = stepLimit;
    this.countedStepIds = new Set();
    this.stopRequested = false;
    this.pausedAtStepLimit = false;
    this.lastRunOptions = null;
  }

  isRunning() {
    return this.activeChild !== null;
  }

  getState() {
    return {
      running: this.isRunning(),
      conversationId: this.activeConversationId,
      stepCount: this.stepCount,
      stepLimit: this.stepLimit,
      pausedAtStepLimit: this.pausedAtStepLimit,
    };
  }

  /**
   * Immediately stops any active `agy` child process tree.
   */
  stop() {
    this.stopRequested = true;
    const child = this.activeChild;
    this.activeChild = null;
    if (child) {
      killProcessTree(child.pid, child);
    }
  }

  /**
   * Starts a new `agy` task or follow-up turn and streams parsed NDJSON events.
   *
   * @param {object} options
   * @param {string} options.prompt
   * @param {string} [options.model='gemini-helium-low']
   * @param {'low'|'medium'|'high'} [options.effort='low']
   * @param {string} [options.conversationId] - Provided ONLY for follow-up turns
   * @param {number} [options.stepLimit=25]
   * @param {(event: object) => void} [options.onEvent]
   */
  async run({
    prompt,
    model = DEFAULT_AGY_MODEL,
    effort = DEFAULT_AGY_EFFORT,
    conversationId,
    stepLimit = this.defaultStepLimit,
    onEvent,
    _isContinuation = false,
  }) {
    if (this.activeChild) {
      this.stop();
    }

    this.stopRequested = false;
    this.pausedAtStepLimit = false;

    if (!_isContinuation) {
      this.stepCount = 0;
      this.countedStepIds.clear();
      this.stepLimit = Math.max(1, Number(stepLimit) || this.defaultStepLimit);
      this.activeConversationId = conversationId || null;
    }

    this.lastRunOptions = {
      prompt,
      model,
      effort,
      onEvent,
    };

    const firstAttempt = await this._spawnSingleRun({
      prompt,
      model,
      effort,
      conversationId: this.activeConversationId || undefined,
      onEvent,
    });

    // Automatic fallback from gemini-helium-low (or any third-party/unavailable model) -> gemini-4-hydrogen-low
    if (
      !firstAttempt.ok &&
      !firstAttempt.stopped &&
      !firstAttempt.pausedAtStepLimit &&
      model !== FALLBACK_AGY_MODEL &&
      MODEL_FALLBACK_RE.test(firstAttempt.errorText || '')
    ) {
      onEvent?.({
        type: 'model_fallback',
        fromModel: model,
        toModel: FALLBACK_AGY_MODEL,
        reason: firstAttempt.errorText || 'model unavailable or quota reached',
      });

      this.lastRunOptions.model = FALLBACK_AGY_MODEL;
      return this._spawnSingleRun({
        prompt,
        model: FALLBACK_AGY_MODEL,
        effort,
        conversationId: this.activeConversationId || undefined,
        onEvent,
      });
    }

    return firstAttempt;
  }

  /**
   * Resumes a task that paused cleanly at the 25-step limit using its tracked conversation_id.
   */
  async continueAfterStepLimit({ extraSteps = DEFAULT_STEP_LIMIT, onEvent } = {}) {
    if (!this.lastRunOptions) {
      throw new Error('No paused task to continue.');
    }
    this.stepLimit += Math.max(1, Number(extraSteps) || DEFAULT_STEP_LIMIT);
    this.pausedAtStepLimit = false;

    return this.run({
      prompt: 'Continue the current browser task from where you paused.',
      model: this.lastRunOptions.model,
      effort: this.lastRunOptions.effort,
      conversationId: this.activeConversationId || undefined,
      stepLimit: this.stepLimit,
      onEvent: onEvent || this.lastRunOptions.onEvent,
      _isContinuation: true,
    });
  }

  _spawnSingleRun({ prompt, model, effort, conversationId, onEvent }) {
    const args = buildAgyArgs({ prompt, model, effort, conversationId });

    return new Promise((resolve) => {
      let child;
      try {
        child = this.spawnImpl(this.agyBinary, args, {
          cwd: this.workspaceDir,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          detached: process.platform !== 'win32',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        resolve({
          ok: false,
          exitCode: -1,
          stopped: false,
          pausedAtStepLimit: false,
          conversationId: this.activeConversationId,
          stepsCompleted: this.stepCount,
          errorText: msg,
        });
        return;
      }

      this.activeChild = child;

      let stdoutBuffer = '';
      let stderrText = '';
      let lastResultEvent = null;
      let emittedErrorText = '';
      let settled = false;

      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        if (this.activeChild === child) {
          this.activeChild = null;
        }
        resolve(outcome);
      };

      const handleParsedLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;

        let event;
        try {
          event = JSON.parse(trimmed);
        } catch {
          // Non-JSON log line from stdout; ignore safely
          return;
        }

        const convId = extractConversationId(event);
        if (convId) {
          this.activeConversationId = convId;
        }

        const evKind = getEventKind(event);
        if (evKind === 'result') {
          lastResultEvent = event.result && typeof event.result === 'object' ? event.result : event;
          if (lastResultEvent.is_error || lastResultEvent.error || lastResultEvent.status === 'ERROR') {
            emittedErrorText += ` ${String(lastResultEvent.error || lastResultEvent.response || '')}`;
          }
        } else if (evKind === 'error') {
          emittedErrorText += ` ${String(event.message || event.error || '')}`;
        }

        onEvent?.(event);

        // Count tool steps and pause cleanly at stepLimit (default 25)
        if (isToolStepUpdate(event) && !this.pausedAtStepLimit && !this.stopRequested) {
          const dedupeId = getStepDedupeId(event);
          const isNewStep = dedupeId ? !this.countedStepIds.has(dedupeId) : true;
          if (isNewStep) {
            if (dedupeId) this.countedStepIds.add(dedupeId);
            this.stepCount += 1;
          }

          if (this.stepCount >= this.stepLimit) {
            this.pausedAtStepLimit = true;
            onEvent?.({
              type: 'step_limit_reached',
              stepsCompleted: this.stepCount,
              stepLimit: this.stepLimit,
              conversationId: this.activeConversationId,
            });
            killProcessTree(child.pid, child);
          }
        }
      };

      child.stdout?.on('data', (chunk) => {
        stdoutBuffer += chunk.toString('utf8');
        let newlineIdx;
        while ((newlineIdx = stdoutBuffer.indexOf('\n')) !== -1) {
          const line = stdoutBuffer.slice(0, newlineIdx);
          stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
          handleParsedLine(line);
        }
      });

      child.stderr?.on('data', (chunk) => {
        stderrText += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        finish({
          ok: false,
          exitCode: -1,
          stopped: this.stopRequested,
          pausedAtStepLimit: this.pausedAtStepLimit,
          conversationId: this.activeConversationId,
          stepsCompleted: this.stepCount,
          result: lastResultEvent,
          errorText: `${stderrText} ${msg}`.trim(),
        });
      });

      child.on('close', (code) => {
        if (stdoutBuffer.trim().length > 0) {
          handleParsedLine(stdoutBuffer);
          stdoutBuffer = '';
        }

        const combinedError = `${stderrText} ${emittedErrorText}`.trim();
        const ok =
          !this.stopRequested &&
          !this.pausedAtStepLimit &&
          code === 0 &&
          !lastResultEvent?.is_error &&
          lastResultEvent?.status !== 'ERROR';

        finish({
          ok,
          exitCode: code ?? (ok ? 0 : 1),
          stopped: this.stopRequested,
          pausedAtStepLimit: this.pausedAtStepLimit,
          conversationId: this.activeConversationId,
          stepsCompleted: this.stepCount,
          result: lastResultEvent,
          errorText: combinedError,
        });
      });
    });
  }
}

export function createAgyRunner(options) {
  return new AgyRunner(options);
}
