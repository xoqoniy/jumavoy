#!/usr/bin/env node
/**
 * Jumavoy x Antigravity PreToolUse Security Hook
 *
 * Enforces a strict browser-only sandbox for `agy` sessions.
 * Allows ONLY `mybrowser` MCP tools:
 *   - toolCall.name matching /^mcp_mybrowser_/i
 *   - toolCall.name === 'call_mcp_tool' && toolCall.args?.ServerName === 'mybrowser'
 *
 * Every other tool (run_command, write_file, write_to_file, edit_file, read_file,
 * invoke_subagent, etc.) is denied with exit code 0 and a JSON deny decision.
 *
 * IMPORTANT: Never exit non-zero on deny — Antigravity workspace hooks fail open
 * on non-zero exit codes.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DENY_REASON =
  'Blocked by Jumavoy browser-only sandbox: only mybrowser MCP tools are permitted.';

export const DENY_RESPONSE = Object.freeze({
  decision: 'deny',
  reason: DENY_REASON,
});

export const ALLOW_RESPONSE = Object.freeze({
  decision: 'allow',
});

const EAGER_MYBROWSER_RE = /^mcp_mybrowser_/i;

/**
 * Evaluates a PreToolUse hook payload and returns `{ decision: 'allow' }` or
 * `{ decision: 'deny', reason: DENY_REASON }`.
 *
 * Fail-closed: malformed or missing toolCall payloads are denied.
 */
export function evaluatePreToolUse(payload) {
  if (!payload || typeof payload !== 'object') {
    return DENY_RESPONSE;
  }

  const toolCall = payload.toolCall;
  if (!toolCall || typeof toolCall !== 'object') {
    return DENY_RESPONSE;
  }

  const name = typeof toolCall.name === 'string' ? toolCall.name.trim() : '';
  if (!name) {
    return DENY_RESPONSE;
  }

  // 1. Eager mybrowser MCP tools (e.g. mcp_mybrowser_snapshot, mcp_mybrowser_click)
  if (EAGER_MYBROWSER_RE.test(name)) {
    return ALLOW_RESPONSE;
  }

  // 2. Deferred MCP call routed strictly to the mybrowser server
  if (name === 'call_mcp_tool' && toolCall.args?.ServerName === 'mybrowser') {
    return ALLOW_RESPONSE;
  }

  return DENY_RESPONSE;
}

async function readStdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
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

async function main() {
  try {
    const raw = await readStdinText();
    const trimmed = raw.trim();
    if (!trimmed) {
      process.stdout.write(`${JSON.stringify(DENY_RESPONSE)}\n`);
      process.exit(0);
    }

    const payload = JSON.parse(trimmed);
    const decision = evaluatePreToolUse(payload);
    process.stdout.write(`${JSON.stringify(decision)}\n`);
    process.exit(0);
  } catch {
    // Fail closed with exit code 0 (never non-zero!)
    process.stdout.write(`${JSON.stringify(DENY_RESPONSE)}\n`);
    process.exit(0);
  }
}

if (isDirectExecution()) {
  main();
}
