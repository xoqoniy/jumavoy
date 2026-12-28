/**
 * Jumavoy Streamable HTTP MCP Server (Protocol 2025-03-26)
 *
 * Exposes ONLY the 11 safe browser tools over /mcp (POST, GET, DELETE):
 *   snapshot, click, type, fill_form, select, scroll,
 *   navigate, back, tabs, wait, screenshot
 *
 * ZERO arbitrary JavaScript evaluation tools.
 * Security:
 *   - Rejects any request with an http:// or https:// Origin header (HTTP 403)
 *   - Requires Authorization: Bearer <token> verified via crypto.timingSafeEqual (HTTP 401)
 */

import crypto from 'node:crypto';
import { SAFE_BROWSER_TOOLS } from './workspaceSetup.mjs';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const DEFAULT_TOOL_TIMEOUT_MS = 90_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB

const ALLOWED_TOOL_SET = new Set(SAFE_BROWSER_TOOLS);

export const MCP_TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'snapshot',
    description:
      'Capture a compact Spatial-DOM accessibility snapshot of the active browser tab with interactive element refs (e.g. e1, e2, e12).',
    inputSchema: {
      type: 'object',
      properties: {
        include_text: {
          type: 'boolean',
          description: 'Include visible viewport prose digest in the snapshot.',
        },
        max_tokens: {
          type: 'number',
          description: 'Soft token budget for the snapshot output (max 4000).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'click',
    description:
      'Click an interactive element by its ref (e.g. e12) or visible text label. Never guess coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: {
          type: 'string',
          description: 'Element ref from snapshot (e.g. "e12").',
        },
        text: {
          type: 'string',
          description: 'Visible text fallback when ref is not available.',
        },
        double_click: {
          type: 'boolean',
          description: 'Perform a double-click instead of a single click.',
        },
        button: {
          type: 'string',
          enum: ['left', 'right', 'middle'],
          description: 'Mouse button to click (default: "left").',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'type',
    description: 'Type text into an input, search box, or textarea identified by ref.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: {
          type: 'string',
          description: 'Element ref from snapshot (e.g. "e5").',
        },
        text: {
          type: 'string',
          description: 'Text to type into the field.',
        },
        clear: {
          type: 'boolean',
          description: 'Clear existing field contents before typing (default: true).',
        },
        submit: {
          type: 'boolean',
          description: 'Press Enter after typing.',
        },
      },
      required: ['ref', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'fill_form',
    description: 'Fill multiple form fields in a single batch using element refs.',
    inputSchema: {
      type: 'object',
      properties: {
        fields: {
          type: 'array',
          description: 'List of ref/value pairs to fill.',
          items: {
            type: 'object',
            properties: {
              ref: {
                type: 'string',
                description: 'Element ref from snapshot (e.g. "e4").',
              },
              value: {
                type: 'string',
                description: 'Value to enter into the field.',
              },
            },
            required: ['ref', 'value'],
            additionalProperties: false,
          },
          minItems: 1,
        },
      },
      required: ['fields'],
      additionalProperties: false,
    },
  },
  {
    name: 'select',
    description: 'Select an option in a <select> dropdown or combobox by ref.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: {
          type: 'string',
          description: 'Select element ref from snapshot (e.g. "e8").',
        },
        value: {
          type: 'string',
          description: 'Option value attribute to select.',
        },
        label: {
          type: 'string',
          description: 'Visible option label to select.',
        },
      },
      required: ['ref'],
      additionalProperties: false,
    },
  },
  {
    name: 'scroll',
    description: 'Scroll the active page or a specific scrollable container.',
    inputSchema: {
      type: 'object',
      properties: {
        direction: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
          description: 'Scroll direction (default: "down").',
        },
        amount: {
          type: 'number',
          description: 'Scroll distance in CSS pixels.',
        },
        ref: {
          type: 'string',
          description: 'Optional element or container ref to scroll.',
        },
        position: {
          type: 'string',
          enum: ['top', 'middle', 'bottom'],
          description: 'Jump to a named scroll position.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'navigate',
    description: 'Navigate the active tab to an http:// or https:// URL.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Destination http:// or https:// URL.',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'back',
    description: 'Navigate back one entry in the active tab history.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'tabs',
    description: 'List, open, switch to, or close browser tabs.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'open', 'switch', 'close'],
          description: 'Tab operation to perform.',
        },
        url: {
          type: 'string',
          description: 'URL to open when action is "open".',
        },
        tab_id: {
          type: 'number',
          description: 'Target tab ID for "switch" or "close".',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'wait',
    description: 'Wait for a short duration or until specific text appears on the page.',
    inputSchema: {
      type: 'object',
      properties: {
        ms: {
          type: 'number',
          description: 'Duration in milliseconds (clamped safely by the extension).',
        },
        text: {
          type: 'string',
          description: 'Wait until this text is visible on the page.',
        },
        timeout_ms: {
          type: 'number',
          description: 'Maximum wait time in milliseconds when waiting for text.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'screenshot',
    description: 'Capture a PNG screenshot of the active tab viewport.',
    inputSchema: {
      type: 'object',
      properties: {
        full_page: {
          type: 'boolean',
          description: 'Capture full scrollable page when supported (default: false).',
        },
      },
      additionalProperties: false,
    },
  },
]);

/**
 * Constant-time string equality check using crypto.timingSafeEqual.
 */
export function timingSafeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') {
    return false;
  }
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

/**
 * Returns true if the request carries a forbidden web page Origin header (http:// or https://).
 */
export function isForbiddenWebOrigin(originHeader) {
  if (typeof originHeader !== 'string') return false;
  const trimmed = originHeader.trim();
  if (!trimmed) return false;
  return /^https?:\/\//i.test(trimmed);
}

function extractBearerToken(authHeader) {
  if (typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function sendJson(res, statusCode, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function jsonRpcResult(id, result) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    result,
  };
}

function jsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: err,
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        const err = new Error('Empty request body');
        err.statusCode = 400;
        reject(err);
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

function formatToolCallResult(toolName, rawResult) {
  if (rawResult && typeof rawResult === 'object' && Array.isArray(rawResult.content)) {
    return {
      content: rawResult.content,
      ...(rawResult.isError ? { isError: true } : {}),
    };
  }

  if (toolName === 'screenshot' && rawResult && typeof rawResult === 'object') {
    const base64Data =
      rawResult.base64Data || rawResult.data || rawResult.imageBase64 || rawResult.pngBase64;
    if (typeof base64Data === 'string' && base64Data.length > 0) {
      const content = [
        {
          type: 'image',
          data: base64Data,
          mimeType: rawResult.mimeType || 'image/png',
        },
      ];
      if (typeof rawResult.text === 'string' && rawResult.text.length > 0) {
        content.push({ type: 'text', text: rawResult.text });
      }
      return { content, ...(rawResult.isError ? { isError: true } : {}) };
    }
  }

  if (typeof rawResult === 'string') {
    return {
      content: [{ type: 'text', text: rawResult }],
    };
  }

  if (rawResult && typeof rawResult === 'object') {
    const isError = Boolean(rawResult.isError || (rawResult.error && !rawResult.ok));
    const text =
      typeof rawResult.text === 'string'
        ? rawResult.text
        : typeof rawResult.error === 'string' && isError
          ? rawResult.error
          : JSON.stringify(rawResult);
    return {
      content: [{ type: 'text', text }],
      ...(isError ? { isError: true } : {}),
    };
  }

  return {
    content: [{ type: 'text', text: String(rawResult ?? '') }],
  };
}

/**
 * Creates a Streamable HTTP MCP 2025-03-26 request handler.
 *
 * @param {object} options
 * @param {string} options.token - Required 256-bit bearer token
 * @param {(name: string, args: object, opts: { timeoutMs: number }) => Promise<any>} options.invokeTool
 * @param {number} [options.toolTimeoutMs=90000]
 */
export function createMcpHandler({
  token,
  invokeTool,
  toolTimeoutMs = DEFAULT_TOOL_TIMEOUT_MS,
}) {
  if (!token || typeof token !== 'string') {
    throw new Error('createMcpHandler requires a non-empty token.');
  }
  if (typeof invokeTool !== 'function') {
    throw new Error('createMcpHandler requires an invokeTool function.');
  }

  const sessions = new Set();
  const sseClients = new Set();

  async function processRpcMessage(message) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
      return {
        isNotification: false,
        response: jsonRpcError(message?.id ?? null, -32600, 'Invalid Request'),
      };
    }

    const { id, method, params } = message;
    const isNotification = id === undefined || id === null && method?.startsWith('notifications/');

    if (typeof method !== 'string') {
      return {
        isNotification: false,
        response: jsonRpcError(id ?? null, -32600, 'Invalid Request: missing method'),
      };
    }

    // Notifications (no response body)
    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return { isNotification: true };
    }

    if (method === 'initialize') {
      const sessionId = crypto.randomUUID();
      sessions.add(sessionId);
      return {
        isNotification: false,
        sessionId,
        response: jsonRpcResult(id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'mybrowser',
            version: '1.0.0',
          },
        }),
      };
    }

    if (method === 'ping') {
      return {
        isNotification: false,
        response: jsonRpcResult(id, {}),
      };
    }

    if (method === 'tools/list') {
      return {
        isNotification: false,
        response: jsonRpcResult(id, {
          tools: MCP_TOOL_DEFINITIONS,
        }),
      };
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};

      if (typeof toolName !== 'string' || !ALLOWED_TOOL_SET.has(toolName)) {
        return {
          isNotification: false,
          response: jsonRpcError(
            id,
            -32602,
            `Tool not permitted or unknown: ${String(toolName ?? '')}`
          ),
        };
      }

      if (typeof toolArgs !== 'object' || toolArgs === null || Array.isArray(toolArgs)) {
        return {
          isNotification: false,
          response: jsonRpcError(id, -32602, 'Tool arguments must be a JSON object.'),
        };
      }

      try {
        const rawResult = await invokeTool(toolName, toolArgs, { timeoutMs: toolTimeoutMs });
        const formatted = formatToolCallResult(toolName, rawResult);
        return {
          isNotification: false,
          response: jsonRpcResult(id, formatted),
        };
      } catch (err) {
        const messageText = err instanceof Error ? err.message : String(err);
        return {
          isNotification: false,
          response: jsonRpcResult(id, {
            content: [{ type: 'text', text: `Tool execution failed: ${messageText}` }],
            isError: true,
          }),
        };
      }
    }

    if (isNotification) {
      return { isNotification: true };
    }

    return {
      isNotification: false,
      response: jsonRpcError(id, -32601, `Method not found: ${method}`),
    };
  }

  async function handleMcpRequest(req, res) {
    // 1. Block any web page Origin header (anti-CSRF / anti-DNS-rebinding)
    if (isForbiddenWebOrigin(req.headers.origin)) {
      sendJson(res, 403, { error: 'Forbidden origin: web pages cannot access local MCP bridge.' });
      return;
    }

    // 2. Enforce strict Bearer token auth (timing-safe)
    const bearer = extractBearerToken(req.headers.authorization);
    if (!timingSafeTokenEqual(bearer, token)) {
      sendJson(res, 401, { error: 'Unauthorized: invalid or missing Bearer token.' });
      return;
    }

    const method = (req.method || '').toUpperCase();

    if (method === 'DELETE') {
      const sessionId = req.headers['mcp-session-id'];
      if (typeof sessionId === 'string') {
        sessions.delete(sessionId);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (method === 'GET') {
      const accept = String(req.headers.accept || '');
      if (!accept.includes('text/event-stream')) {
        res.writeHead(405, { Allow: 'POST, GET, DELETE' });
        res.end();
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');

      const keepAliveTimer = setInterval(() => {
        try {
          res.write(': keepalive\n\n');
        } catch {
          clearInterval(keepAliveTimer);
        }
      }, 25_000);
      keepAliveTimer.unref?.();

      const clientEntry = { res, timer: keepAliveTimer };
      sseClients.add(clientEntry);

      req.on('close', () => {
        clearInterval(keepAliveTimer);
        sseClients.delete(clientEntry);
      });
      return;
    }

    if (method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, GET, DELETE' });
      res.end();
      return;
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      const status = err?.statusCode || 400;
      sendJson(res, status, jsonRpcError(null, -32700, err?.message || 'Parse error'));
      return;
    }

    if (Array.isArray(body)) {
      if (body.length === 0) {
        sendJson(res, 400, jsonRpcError(null, -32600, 'Empty batch request'));
        return;
      }
      const responses = [];
      let newSessionId;
      for (const item of body) {
        const outcome = await processRpcMessage(item);
        if (outcome.sessionId) newSessionId = outcome.sessionId;
        if (!outcome.isNotification && outcome.response) {
          responses.push(outcome.response);
        }
      }
      if (responses.length === 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      const headers = newSessionId ? { 'Mcp-Session-Id': newSessionId } : {};
      sendJson(res, 200, responses, headers);
      return;
    }

    const outcome = await processRpcMessage(body);
    if (outcome.isNotification) {
      res.writeHead(202);
      res.end();
      return;
    }

    const headers = outcome.sessionId ? { 'Mcp-Session-Id': outcome.sessionId } : {};
    sendJson(res, 200, outcome.response, headers);
  }

  function close() {
    for (const client of sseClients) {
      clearInterval(client.timer);
      try {
        client.res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    sessions.clear();
  }

  return {
    handleMcpRequest,
    close,
    getActiveSessionCount: () => sessions.size,
  };
}
