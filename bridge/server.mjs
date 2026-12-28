#!/usr/bin/env node
/**
 * Jumavoy x Antigravity Local Bridge Server (`server.mjs`)
 *
 * Single Node ESM process bound strictly to 127.0.0.1:<port>:
 *   - HTTP  /health  -> Local bridge health status (never exposes secret token)
 *   - HTTP  /mcp     -> Streamable HTTP MCP 2025-03-26 server (11 safe tools only)
 *   - WS    /ws      -> Authenticated Chrome extension bridge channel
 *
 * Security:
 *   - Bound strictly to loopback 127.0.0.1
 *   - WS upgrades require exact ?token=<secret> (or Bearer header) AND either
 *     Origin: chrome-extension://... or absent Origin (for local Node tests)
 *   - MCP requests require Bearer token AND reject web page http(s):// Origins
 */

import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

import {
  AgyRunner,
  DEFAULT_AGY_EFFORT,
  DEFAULT_AGY_MODEL,
  DEFAULT_STEP_LIMIT,
} from './agyRunner.mjs';
import {
  createMcpHandler,
  DEFAULT_TOOL_TIMEOUT_MS,
  MCP_PROTOCOL_VERSION,
  timingSafeTokenEqual,
} from './mcpServer.mjs';
import {
  DEFAULT_BRIDGE_PORT,
  ensureAgyWorkspace,
  ensureBridgeToken,
} from './workspaceSetup.mjs';

const CHROME_EXTENSION_ORIGIN_RE = /^chrome-extension:\/\/[a-z0-9_-]+$/i;

function extractWsToken(req, parsedUrl) {
  const queryToken = parsedUrl.searchParams.get('token');
  if (queryToken) return queryToken;

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1].trim();
  }
  return null;
}

/**
 * Validates WebSocket Origin header:
 * - Absent Origin header: allowed (local Node clients / tests)
 * - Present Origin header: MUST be a valid `chrome-extension://<id>` origin
 */
export function isAllowedWsOrigin(originHeader) {
  if (originHeader === undefined || originHeader === null || originHeader === '') {
    return true;
  }
  if (typeof originHeader !== 'string') {
    return false;
  }
  return CHROME_EXTENSION_ORIGIN_RE.test(originHeader.trim());
}

function rejectUpgrade(socket, statusCode, statusText) {
  try {
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
        'Connection: close\r\n' +
        'Content-Type: text/plain; charset=utf-8\r\n' +
        `Content-Length: ${Buffer.byteLength(statusText)}\r\n` +
        '\r\n' +
        statusText
    );
  } catch {
    // ignore
  }
  socket.destroy();
}

/**
 * Starts an isolated or default Jumavoy Local Bridge Server instance.
 *
 * @param {object} [options]
 * @param {number} [options.port=17892] - Loopback port (use 0 in tests for ephemeral port)
 * @param {string} [options.token] - Explicit 256-bit hex secret (defaults to ensureBridgeToken())
 * @param {string} [options.tokenFile] - Custom token file path
 * @param {string} [options.workspaceDir] - Custom isolated agy workspace directory
 * @param {boolean} [options.skipSettingsUpdate=false] - Skip updating ~/.gemini/antigravity-cli/settings.json
 * @param {string} [options.settingsFile] - Custom agy settings.json path
 * @param {string} [options.agyBinary='agy'] - Custom agy executable path/name
 * @param {Function} [options.spawnImpl] - Optional custom spawn implementation for tests
 * @param {number} [options.toolTimeoutMs=90000] - Tool RPC timeout in ms
 */
export async function startBridgeServer({
  port = DEFAULT_BRIDGE_PORT,
  token,
  tokenFile,
  workspaceDir,
  skipSettingsUpdate = false,
  settingsFile,
  agyBinary = 'agy',
  spawnImpl,
  toolTimeoutMs = DEFAULT_TOOL_TIMEOUT_MS,
} = {}) {
  const bridgeToken = token || ensureBridgeToken(tokenFile);

  let activeExtensionSocket = null;
  const pendingToolCalls = new Map();

  function sendToExtension(payload) {
    if (activeExtensionSocket && activeExtensionSocket.readyState === WebSocket.OPEN) {
      activeExtensionSocket.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function rejectAllPendingToolCalls(reason) {
    for (const [callId, entry] of pendingToolCalls.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pendingToolCalls.delete(callId);
    }
  }

  function invokeExtensionTool(toolName, args, { timeoutMs = toolTimeoutMs } = {}) {
    if (!activeExtensionSocket || activeExtensionSocket.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new Error('Jumavoy Chrome extension is not connected to the local bridge.')
      );
    }

    const callId = crypto.randomUUID();

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingToolCalls.delete(callId);
        reject(new Error(`Tool "${toolName}" timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      timer.unref?.();

      pendingToolCalls.set(callId, { resolve, reject, timer });

      const sent = sendToExtension({
        type: 'tool_call',
        callId,
        tool: toolName,
        args,
      });

      if (!sent) {
        clearTimeout(timer);
        pendingToolCalls.delete(callId);
        reject(new Error('Failed to send tool_call: extension socket is closed.'));
      }
    });
  }

  const mcpHandler = createMcpHandler({
    token: bridgeToken,
    invokeTool: invokeExtensionTool,
    toolTimeoutMs,
  });

  // Bound port is resolved after server.listen() (supports port: 0 in tests)
  let boundPort = port;
  let workspace = null;
  let agyRunner = null;

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${boundPort || 80}`);

    if (parsedUrl.pathname === '/health' && req.method === 'GET') {
      const health = {
        ok: true,
        service: 'jumavoy-bridge',
        port: boundPort,
        protocolVersion: MCP_PROTOCOL_VERSION,
        extensionConnected:
          activeExtensionSocket !== null && activeExtensionSocket.readyState === WebSocket.OPEN,
        activeRun: agyRunner ? agyRunner.isRunning() : false,
      };
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(health));
      return;
    }

    if (parsedUrl.pathname === '/mcp') {
      await mcpHandler.handleMcpRequest(req, res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${boundPort || 80}`);

    if (parsedUrl.pathname !== '/ws') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    // 1. Validate Origin header (only chrome-extension://... or absent for local Node tests)
    if (!isAllowedWsOrigin(req.headers.origin)) {
      rejectUpgrade(socket, 403, 'Forbidden Origin');
      return;
    }

    // 2. Validate exact secret token via timing-safe comparison
    const providedToken = extractWsToken(req, parsedUrl);
    if (!timingSafeTokenEqual(providedToken, bridgeToken)) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  function handleExtensionMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'ping': {
        sendToExtension({ type: 'pong', timestamp: Date.now() });
        break;
      }

      case 'tool_result': {
        const entry = pendingToolCalls.get(msg.callId);
        if (!entry) return;
        clearTimeout(entry.timer);
        pendingToolCalls.delete(msg.callId);

        if (msg.error && !msg.result) {
          entry.reject(new Error(String(msg.error)));
        } else {
          entry.resolve(msg.result ?? { ok: true, ...(msg.isError ? { isError: true } : {}) });
        }
        break;
      }

      case 'start_task': {
        const taskId = msg.taskId || crypto.randomUUID();
        const prompt = typeof msg.prompt === 'string' ? msg.prompt : '';
        const model = msg.model || DEFAULT_AGY_MODEL;
        const effort = msg.effort || DEFAULT_AGY_EFFORT;
        const stepLimit = msg.stepLimit || DEFAULT_STEP_LIMIT;
        const conversationId = msg.conversationId || undefined;

        if (!prompt.trim()) {
          sendToExtension({
            type: 'task_error',
            taskId,
            error: 'Prompt must be a non-empty string.',
          });
          return;
        }

        sendToExtension({
          type: 'task_started',
          taskId,
          model,
          effort,
          stepLimit,
        });

        agyRunner
          .run({
            prompt,
            model,
            effort,
            conversationId,
            stepLimit,
            onEvent: (event) => {
              if (event.type === 'step_limit_reached') {
                sendToExtension({
                  type: 'step_limit_reached',
                  taskId,
                  stepsCompleted: event.stepsCompleted,
                  stepLimit: event.stepLimit,
                  conversationId: event.conversationId,
                });
              } else if (event.type === 'model_fallback') {
                sendToExtension({
                  type: 'model_fallback',
                  taskId,
                  fromModel: event.fromModel,
                  toModel: event.toModel,
                });
              } else {
                sendToExtension({
                  type: 'agy_event',
                  taskId,
                  event,
                });
              }
            },
          })
          .then((outcome) => {
            if (outcome.stopped || outcome.pausedAtStepLimit) {
              return;
            }
            if (outcome.ok) {
              sendToExtension({
                type: 'task_complete',
                taskId,
                conversationId: outcome.conversationId,
                stepsCompleted: outcome.stepsCompleted,
                result: outcome.result,
              });
            } else {
              sendToExtension({
                type: 'task_error',
                taskId,
                error: outcome.errorText || `agy exited with code ${outcome.exitCode}`,
                code: outcome.exitCode,
                conversationId: outcome.conversationId,
              });
            }
          })
          .catch((err) => {
            sendToExtension({
              type: 'task_error',
              taskId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        break;
      }

      case 'continue_step_limit': {
        const taskId = msg.taskId || crypto.randomUUID();
        const extraSteps = msg.extraSteps || DEFAULT_STEP_LIMIT;

        agyRunner
          .continueAfterStepLimit({
            extraSteps,
            onEvent: (event) => {
              if (event.type === 'step_limit_reached') {
                sendToExtension({
                  type: 'step_limit_reached',
                  taskId,
                  stepsCompleted: event.stepsCompleted,
                  stepLimit: event.stepLimit,
                  conversationId: event.conversationId,
                });
              } else {
                sendToExtension({
                  type: 'agy_event',
                  taskId,
                  event,
                });
              }
            },
          })
          .then((outcome) => {
            if (outcome.stopped || outcome.pausedAtStepLimit) {
              return;
            }
            if (outcome.ok) {
              sendToExtension({
                type: 'task_complete',
                taskId,
                conversationId: outcome.conversationId,
                stepsCompleted: outcome.stepsCompleted,
                result: outcome.result,
              });
            } else {
              sendToExtension({
                type: 'task_error',
                taskId,
                error: outcome.errorText || `agy exited with code ${outcome.exitCode}`,
                code: outcome.exitCode,
              });
            }
          })
          .catch((err) => {
            sendToExtension({
              type: 'task_error',
              taskId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        break;
      }

      case 'stop_task': {
        agyRunner?.stop();
        sendToExtension({
          type: 'task_stopped',
          taskId: msg.taskId || null,
        });
        break;
      }

      default:
        break;
    }
  }

  wss.on('connection', (ws) => {
    if (activeExtensionSocket && activeExtensionSocket !== ws) {
      try {
        activeExtensionSocket.close(1000, 'Replaced by newer extension connection');
      } catch {
        // ignore
      }
    }
    activeExtensionSocket = ws;

    sendToExtension({
      type: 'bridge_ready',
      port: boundPort,
      protocolVersion: MCP_PROTOCOL_VERSION,
    });

    ws.on('message', (data) => {
      try {
        const text = typeof data === 'string' ? data : data.toString('utf8');
        const parsed = JSON.parse(text);
        handleExtensionMessage(parsed);
      } catch {
        // Ignore malformed messages safely
      }
    });

    ws.on('close', () => {
      if (activeExtensionSocket === ws) {
        activeExtensionSocket = null;
        rejectAllPendingToolCalls('Extension WebSocket disconnected.');
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address();
      boundPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve();
    });
  });

  workspace = ensureAgyWorkspace({
    port: boundPort,
    token: bridgeToken,
    workspaceDir,
    skipSettingsUpdate,
    settingsFile,
  });

  agyRunner = new AgyRunner({
    workspaceDir: workspace.workspaceDir,
    agyBinary,
    spawnImpl,
  });

  async function close() {
    agyRunner?.stop();
    rejectAllPendingToolCalls('Bridge server shutting down.');
    mcpHandler.close();

    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // ignore
      }
    }

    await new Promise((resolve) => {
      wss.close(() => {
        server.close(() => resolve());
      });
    });
  }

  return {
    server,
    wss,
    port: boundPort,
    token: bridgeToken,
    workspace,
    agyRunner,
    close,
  };
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  const invokedPath = path.resolve(process.argv[1]);
  if (process.platform === 'win32') {
    return selfPath.toLowerCase() === invokedPath.toLowerCase();
  }
  return selfPath === invokedPath;
}

if (isDirectExecution()) {
  const cliPort = Number(process.env.JUMAVOY_BRIDGE_PORT || DEFAULT_BRIDGE_PORT);

  startBridgeServer({ port: Number.isFinite(cliPort) ? cliPort : DEFAULT_BRIDGE_PORT })
    .then((instance) => {
      console.log('============================================================');
      console.log(' Jumavoy x Antigravity Local Bridge Running');
      console.log('============================================================');
      console.log(` Bind Host : 127.0.0.1`);
      console.log(` Port      : ${instance.port}`);
      console.log(` MCP URL   : http://127.0.0.1:${instance.port}/mcp`);
      console.log(` WS URL    : ws://127.0.0.1:${instance.port}/ws`);
      console.log(` Workspace : ${instance.workspace.workspaceDir}`);
      console.log(` Token     : ${instance.token}`);
      console.log('============================================================');

      const shutdown = async () => {
        console.log('\n[jumavoy-bridge] Shutting down cleanly...');
        await instance.close();
        process.exit(0);
      };

      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[jumavoy-bridge] Failed to start:', err);
      process.exit(1);
    });
}
