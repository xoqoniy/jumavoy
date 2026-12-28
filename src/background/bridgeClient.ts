/**
 * Jumavoy — Local Antigravity Bridge WebSocket Client (`bridgeClient.ts`)
 *
 * Maintains an authenticated loopback WebSocket connection from the Chrome
 * Extension Service Worker to `ws://127.0.0.1:<port>/ws?token=<secret>`.
 *
 * Responsibilities:
 *  - Sync `bridgeStatus` to `sessionManager` with reconnect backoff & heartbeat.
 *  - Send `start_task` (with `agyModel`, `agyEffort`, and `conversationId` ONLY on follow-ups),
 *    `stop_task` (kills `agy` + detaches `chrome.debugger`), and `continue_step_limit`.
 *  - Receive `tool_call` / `mcp_tool_call` -> dispatch via `mcpToolDispatcher` -> return `tool_result`.
 *  - Receive `agy_event` / `step_limit_reached` / `task_complete` / `task_error` ->
 *    update `sessionManager` timeline, `stepCount` (N/25), `agyConversationId`, and
 *    `pendingStepLimitPause`.
 */

import type {
  AgentMessage,
  BridgeConfig,
  BridgeConnectionStatus,
  StepLimitPauseState,
} from '../shared/types';
import { DEFAULT_BRIDGE_PORT, DEFAULT_STEP_LIMIT } from '../shared/constants';
import { loadBridgeConfig } from '../shared/storage';
import { logger } from '../shared/logger';
import { debuggerManager } from './cdp/debuggerManager';
import { sessionManager } from './sessionManager';
import { mcpToolDispatcher } from './mcpToolDispatcher';

interface IncomingBridgeMessage {
  type: string;
  callId?: string;
  tool?: string;
  args?: Record<string, unknown>;
  taskId?: string;
  model?: string;
  effort?: string;
  stepLimit?: number;
  stepsCompleted?: number;
  conversationId?: string;
  fromModel?: string;
  toModel?: string;
  result?: unknown;
  error?: string;
  event?: Record<string, unknown>;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function extractEventText(event: Record<string, unknown>): string | null {
  if (typeof event.text === 'string' && event.text.trim()) return event.text.trim();
  if (typeof event.message === 'string' && event.message.trim()) return event.message.trim();
  if (typeof event.delta === 'string' && event.delta.trim()) return event.delta.trim();
  if (typeof event.content === 'string' && event.content.trim()) return event.content.trim();
  if (event.message && typeof event.message === 'object') {
    const m = event.message as Record<string, unknown>;
    if (typeof m.text === 'string' && m.text.trim()) return m.text.trim();
    if (Array.isArray(m.content)) {
      const joined = m.content
        .map((c) => (c && typeof c === 'object' && typeof (c as Record<string, unknown>).text === 'string'
          ? String((c as Record<string, unknown>).text)
          : ''))
        .filter(Boolean)
        .join('\n')
        .trim();
      if (joined) return joined;
    }
  }
  return null;
}

export class BridgeClient {
  private ws: WebSocket | null = null;
  private connectedUrl: string | null = null;
  private status: BridgeConnectionStatus = 'disconnected';
  private activeTaskId: string | null = null;
  private activeAgentMessageId: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempt = 0;
  private intentionalClose = false;
  private connectPromise: Promise<boolean> | null = null;

  getStatus(): BridgeConnectionStatus {
    return this.status;
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private async setStatus(next: BridgeConnectionStatus, forceBroadcast = false): Promise<void> {
    if (this.status === next && !forceBroadcast) return;
    this.status = next;
    await sessionManager.patch({ bridgeStatus: next });
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.isConnected()) {
        this.sendRaw({ type: 'ping' });
      }
    }, 25_000);
  }

  private scheduleReconnect(): void {
    if (this.intentionalClose || this.reconnectTimer) return;
    const delayMs = Math.min(30_000, 1_500 * Math.pow(2, Math.min(this.reconnectAttempt, 4)));
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void loadBridgeConfig().then((cfg) => {
        if (cfg.backend === 'antigravity-bridge' && cfg.token.trim()) {
          void this.connect(cfg);
        }
      });
    }, delayMs);
  }

  private sendRaw(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch (err) {
      logger.warn('BridgeClient', 'Failed sending WS message', err);
      return false;
    }
  }

  async connect(configOverride?: Partial<BridgeConfig>): Promise<boolean> {
    const saved = await loadBridgeConfig();
    const cfg: BridgeConfig = { ...saved, ...configOverride };
    const token = cfg.token.trim();
    const port = Number.isFinite(cfg.port) && cfg.port > 0 ? cfg.port : DEFAULT_BRIDGE_PORT;
    const targetUrl = token ? `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}` : '';

    if (this.isConnected() && this.connectedUrl === targetUrl) {
      await this.setStatus('connected', true);
      return true;
    }
    if (this.connectPromise) {
      const ok = await this.connectPromise;
      await this.setStatus(ok ? 'connected' : this.status, true);
      return ok;
    }

    this.connectPromise = this.openSocket(configOverride).finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async openSocket(configOverride?: Partial<BridgeConfig>): Promise<boolean> {
    const saved = await loadBridgeConfig();
    const cfg: BridgeConfig = { ...saved, ...configOverride };
    const token = cfg.token.trim();
    const port = Number.isFinite(cfg.port) && cfg.port > 0 ? cfg.port : DEFAULT_BRIDGE_PORT;

    if (!token) {
      await this.setStatus('error');
      logger.warn('BridgeClient', 'Cannot connect: bridge token is empty.');
      return false;
    }

    this.disconnect();
    this.intentionalClose = false;
    await this.setStatus('connecting');

    const wsUrl = `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`;

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      const connectTimeout = setTimeout(() => {
        if (!settled) {
          logger.warn('BridgeClient', `WebSocket connect timeout (${wsUrl})`);
          try {
            ws.close();
          } catch {
            // ignore
          }
          void this.setStatus('error');
          finish(false);
        }
      }, 8_000);

      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl);
      } catch (err) {
        clearTimeout(connectTimeout);
        logger.warn('BridgeClient', 'WebSocket constructor failed', err);
        void this.setStatus('error');
        finish(false);
        return;
      }

      this.ws = ws;

      ws.addEventListener('open', () => {
        clearTimeout(connectTimeout);
        this.connectedUrl = wsUrl;
        this.reconnectAttempt = 0;
        this.startHeartbeat();
        void this.setStatus('connected', true);
        logger.info('BridgeClient', `Connected to local bridge on 127.0.0.1:${port}`);
        finish(true);
      });

      ws.addEventListener('message', (ev) => {
        const raw = typeof ev.data === 'string' ? ev.data : '';
        if (!raw) return;
        try {
          const parsed = JSON.parse(raw) as IncomingBridgeMessage;
          void this.handleBridgeMessage(parsed);
        } catch (err) {
          logger.warn('BridgeClient', 'Malformed JSON from bridge', err);
        }
      });

      ws.addEventListener('error', () => {
        clearTimeout(connectTimeout);
        void this.setStatus('error');
        finish(false);
      });

      ws.addEventListener('close', () => {
        clearTimeout(connectTimeout);
        if (this.ws === ws) {
          this.ws = null;
          this.connectedUrl = null;
        }
        this.clearTimers();
        if (!this.intentionalClose) {
          void this.setStatus('disconnected');
          this.scheduleReconnect();
        }
        finish(false);
      });
    });
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, 'Client disconnect');
      } catch {
        // ignore
      }
      this.ws = null;
    }
    void this.setStatus('disconnected');
  }

  async startTask(
    prompt: string,
    options: { isFollowUp?: boolean } = {}
  ): Promise<void> {
    const trimmed = prompt.trim();
    if (!trimmed) return;

    const cfg = await loadBridgeConfig();
    const connected = await this.connect(cfg);
    if (!connected) {
      await sessionManager.patch({
        status: 'error',
        lastError:
          'Local Antigravity bridge is not connected. Start the bridge (npm run bridge) and verify the port and token in Settings.',
      });
      await sessionManager.appendMessage({
        id: makeId('sys'),
        role: 'system',
        text: 'Could not connect to local Antigravity bridge on 127.0.0.1. Please start the bridge and click Connect in Settings.',
        timestamp: Date.now(),
        tone: 'danger',
      });
      return;
    }

    const taskId = makeId('task');
    this.activeTaskId = taskId;
    this.activeAgentMessageId = null;

    if (!options.isFollowUp) {
      mcpToolDispatcher.resetForNewTask();
    }

    const conversationId =
      options.isFollowUp && sessionManager.getState().agyConversationId
        ? sessionManager.getState().agyConversationId!
        : undefined;

    await sessionManager.appendMessage({
      id: makeId('user'),
      role: 'user',
      text: trimmed,
      timestamp: Date.now(),
    });

    await sessionManager.patch({
      taskId,
      status: 'running',
      stepCount: 0,
      stepLimit: DEFAULT_STEP_LIMIT,
      pendingStepLimitPause: null,
      pendingRedWarning: null,
      pendingReview: null,
      lastError: undefined,
      ...(options.isFollowUp ? {} : { agyConversationId: null }),
    });

    const sent = this.sendRaw({
      type: 'start_task',
      taskId,
      prompt: trimmed,
      model: cfg.agyModel,
      effort: cfg.agyEffort,
      stepLimit: DEFAULT_STEP_LIMIT,
      ...(conversationId ? { conversationId } : {}),
    });

    if (!sent) {
      await sessionManager.patch({
        status: 'error',
        lastError: 'Failed to send task to Antigravity bridge.',
      });
    }
  }

  async stopTask(): Promise<void> {
    const taskId = this.activeTaskId ?? sessionManager.getState().taskId;
    this.sendRaw({
      type: 'stop_task',
      ...(taskId ? { taskId } : {}),
    });

    mcpToolDispatcher.abortActiveOperations();
    await debuggerManager.detachAll();

    this.activeTaskId = null;
    this.activeAgentMessageId = null;

    await sessionManager.patch({
      status: 'stopped',
      debuggerAttached: false,
      pendingRedWarning: null,
      pendingStepLimitPause: null,
      pendingReview: null,
    });

    await sessionManager.appendMessage({
      id: makeId('sys'),
      role: 'system',
      text: 'Task stopped and browser debugger detached.',
      timestamp: Date.now(),
      tone: 'neutral',
    });
  }

  async continueStepLimit(pauseId: string): Promise<void> {
    const pause = sessionManager.getState().pendingStepLimitPause;
    if (!pause || pause.pauseId !== pauseId) return;

    await sessionManager.patch({
      status: 'running',
      pendingStepLimitPause: null,
      stepLimit: (pause.stepLimit || DEFAULT_STEP_LIMIT) + DEFAULT_STEP_LIMIT,
    });

    this.sendRaw({
      type: 'continue_step_limit',
      taskId: this.activeTaskId ?? sessionManager.getState().taskId ?? makeId('task'),
      extraSteps: DEFAULT_STEP_LIMIT,
    });
  }

  async stopStepLimit(_pauseId: string): Promise<void> {
    await this.stopTask();
  }

  private async handleBridgeMessage(msg: IncomingBridgeMessage): Promise<void> {
    switch (msg.type) {
      case 'bridge_ready': {
        await this.setStatus('connected');
        break;
      }

      case 'pong':
        break;

      case 'tool_call':
      case 'mcp_tool_call': {
        const callId = msg.callId;
        const tool = msg.tool;
        if (!callId || !tool) return;

        const currentSteps = (sessionManager.getState().stepCount ?? 0) + 1;
        await sessionManager.patch({ stepCount: currentSteps });

        const result = await mcpToolDispatcher.dispatch(tool, msg.args ?? {});
        this.sendRaw({
          type: 'tool_result',
          callId,
          result,
          ...(result.isError ? { isError: true } : {}),
        });
        break;
      }

      case 'task_started': {
        await sessionManager.patch({
          status: 'running',
          stepLimit: msg.stepLimit ?? DEFAULT_STEP_LIMIT,
        });
        break;
      }

      case 'model_fallback': {
        await sessionManager.appendMessage({
          id: makeId('sys'),
          role: 'system',
          text: `Model fallback: switched from ${msg.fromModel ?? 'default'} to ${msg.toModel ?? 'fallback'}.`,
          timestamp: Date.now(),
          tone: 'caution',
        });
        break;
      }

      case 'agy_event': {
        await this.handleAgyEvent(msg.event ?? {});
        break;
      }

      case 'step_limit_reached': {
        const pauseState: StepLimitPauseState = {
          pauseId: makeId('step_pause'),
          stepsCompleted: msg.stepsCompleted ?? sessionManager.getState().stepCount ?? DEFAULT_STEP_LIMIT,
          stepLimit: msg.stepLimit ?? sessionManager.getState().stepLimit ?? DEFAULT_STEP_LIMIT,
          conversationId: msg.conversationId ?? sessionManager.getState().agyConversationId ?? undefined,
          pausedAt: Date.now(),
        };
        await sessionManager.patch({
          status: 'awaiting_step_limit',
          stepCount: pauseState.stepsCompleted,
          stepLimit: pauseState.stepLimit,
          ...(pauseState.conversationId ? { agyConversationId: pauseState.conversationId } : {}),
          pendingStepLimitPause: pauseState,
        });
        break;
      }

      case 'task_complete': {
        const resObj =
          msg.result && typeof msg.result === 'object'
            ? (msg.result as Record<string, unknown>)
            : null;
        const resultText =
          typeof msg.result === 'string' && msg.result.trim()
            ? msg.result.trim()
            : typeof resObj?.response === 'string' && resObj.response.trim()
              ? resObj.response.trim()
              : null;
        if (resultText && !this.activeAgentMessageId) {
          await sessionManager.appendMessage({
            id: makeId('agent'),
            role: 'agent',
            text: resultText,
            timestamp: Date.now(),
          });
        } else if (resultText && this.activeAgentMessageId) {
          await sessionManager.updateMessage(this.activeAgentMessageId, {
            text: resultText,
          });
        }

        await sessionManager.patch({
          status: 'completed',
          ...(msg.conversationId ? { agyConversationId: msg.conversationId } : {}),
          ...(typeof msg.stepsCompleted === 'number' ? { stepCount: msg.stepsCompleted } : {}),
          pendingStepLimitPause: null,
          pendingRedWarning: null,
        });
        this.activeAgentMessageId = null;
        break;
      }

      case 'task_error': {
        const errText = msg.error || 'Antigravity task failed.';
        await sessionManager.patch({
          status: 'error',
          lastError: errText,
          ...(msg.conversationId ? { agyConversationId: msg.conversationId } : {}),
          pendingStepLimitPause: null,
          pendingRedWarning: null,
        });
        await sessionManager.appendMessage({
          id: makeId('sys'),
          role: 'system',
          text: errText,
          timestamp: Date.now(),
          tone: 'danger',
        });
        this.activeAgentMessageId = null;
        break;
      }

      case 'task_stopped': {
        await sessionManager.patch({
          status: 'stopped',
          pendingStepLimitPause: null,
          pendingRedWarning: null,
        });
        this.activeAgentMessageId = null;
        break;
      }

      default:
        break;
    }
  }

  private async handleAgyEvent(event: Record<string, unknown>): Promise<void> {
    const su =
      event.step_update && typeof event.step_update === 'object'
        ? (event.step_update as Record<string, unknown>)
        : null;
    const resObj =
      event.result && typeof event.result === 'object'
        ? (event.result as Record<string, unknown>)
        : null;

    const convId =
      (typeof event.conversation_id === 'string' && event.conversation_id) ||
      (typeof event.conversationId === 'string' && event.conversationId) ||
      (typeof su?.conversation_id === 'string' && su.conversation_id) ||
      (typeof resObj?.conversation_id === 'string' && resObj.conversation_id) ||
      null;

    const patch: Partial<import('../shared/types').SessionState> = {};
    if (convId && convId !== sessionManager.getState().agyConversationId) {
      patch.agyConversationId = convId;
    }
    if (typeof event.stepsCompleted === 'number') {
      patch.stepCount = event.stepsCompleted;
    }
    if (Object.keys(patch).length > 0) {
      await sessionManager.patch(patch);
    }

    const eventType = String(event.event ?? event.type ?? '').toLowerCase();

    // Handle live agy stream-json step_update events
    if (eventType === 'step_update' && su) {
      const stepType = String(su.step_type ?? '').toLowerCase();
      if (stepType === 'agent_response' && typeof su.text_delta === 'string' && su.text_delta) {
        if (!this.activeAgentMessageId) {
          const msgId = makeId('agent');
          this.activeAgentMessageId = msgId;
          await sessionManager.appendMessage({
            id: msgId,
            role: 'agent',
            text: su.text_delta,
            timestamp: Date.now(),
          });
        } else {
          const existing = sessionManager
            .getState()
            .messages.find((m) => m.id === this.activeAgentMessageId);
          await sessionManager.updateMessage(this.activeAgentMessageId, {
            text: `${existing?.text ?? ''}${su.text_delta}`,
          });
        }
        return;
      }
      if (stepType === 'tool' && su.state === 'DONE' && typeof su.tool_name === 'string') {
        const cleanTool = su.tool_name.replace(/^mcp_mybrowser_/i, '');
        await sessionManager.appendMessage({
          id: makeId('tool'),
          role: 'agent',
          text: `Executed ${cleanTool}`,
          timestamp: Date.now(),
        });
        this.activeAgentMessageId = null;
        return;
      }
    }

    // Handle terminal result event
    if (eventType === 'result' && resObj) {
      const finalResp = typeof resObj.response === 'string' ? resObj.response.trim() : '';
      if (finalResp) {
        if (!this.activeAgentMessageId) {
          await sessionManager.appendMessage({
            id: makeId('agent'),
            role: 'agent',
            text: finalResp,
            timestamp: Date.now(),
          });
        } else {
          await sessionManager.updateMessage(this.activeAgentMessageId, { text: finalResp });
        }
      }
      return;
    }

    const text = extractEventText(event);

    if (
      text &&
      (eventType === 'assistant' ||
        eventType === 'message' ||
        eventType === 'text' ||
        eventType === 'result' ||
        eventType === 'assistant_message')
    ) {
      if (!this.activeAgentMessageId) {
        const msgId = makeId('agent');
        this.activeAgentMessageId = msgId;
        const agentMsg: AgentMessage = {
          id: msgId,
          role: 'agent',
          text,
          timestamp: Date.now(),
        };
        await sessionManager.appendMessage(agentMsg);
      } else {
        await sessionManager.updateMessage(this.activeAgentMessageId, { text });
      }
    }
  }
}

export const bridgeClient = new BridgeClient();
