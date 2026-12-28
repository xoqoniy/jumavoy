import type { GeminiModelId, RpmBucketStatus } from '../../shared/types';
import { getRateLimitConfig } from '../../shared/constants';

export interface RateLimitWaitInfo {
  model: GeminiModelId;
  waitMs: number;
  reason: 'rpm_pacer' | 'http_429_backoff';
}

export interface RetryDirective {
  shouldRetry: boolean;
  waitMs: number;
  isDailyQuotaExhausted: boolean;
  suggestAlternateModel: boolean;
}

/**
 * Sliding-window client-side RPM pacer + HTTP 429 Retry-After / exponential backoff calculator.
 * Pure clock injection makes it 100% deterministic for unit tests.
 */
export class RatePacer {
  private windowTimestamps: Record<string, number[]> = {};
  private lastRequestAt: Record<string, number> = {};
  private nowFn: () => number;
  private sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(
    nowFn: () => number = () => Date.now(),
    sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>
  ) {
    this.nowFn = nowFn;
    this.sleepFn = sleepFn ?? defaultAbortableSleep;
  }

  private pruneWindow(model: GeminiModelId, now: number): number[] {
    const cutoff = now - 60_000;
    const current = this.windowTimestamps[model] ?? [];
    const filtered = current.filter((ts) => ts > cutoff);
    this.windowTimestamps[model] = filtered;
    return filtered;
  }

  getStatus(model: GeminiModelId): RpmBucketStatus {
    const now = this.nowFn();
    const active = this.pruneWindow(model, now);
    const limit = getRateLimitConfig(model).safeRpm;
    const nextAvailableAt =
      active.length >= limit ? active[0] + 60_000 : undefined;

    return {
      model,
      usedInWindow: active.length,
      safeLimit: limit,
      nextAvailableAt,
    };
  }

  /**
   * Computes how long to wait before issuing the next request on `model`,
   * then waits (abortable) and records the timestamp.
   */
  async acquireSlot(
    model: GeminiModelId,
    signal?: AbortSignal,
    onWait?: (info: RateLimitWaitInfo) => void
  ): Promise<RpmBucketStatus> {
    const config = getRateLimitConfig(model);
    const now = this.nowFn();
    const active = this.pruneWindow(model, now);

    let waitMs = 0;

    // 1. Check 60s sliding window ceiling
    if (active.length >= config.safeRpm) {
      const oldest = active[0];
      waitMs = Math.max(waitMs, oldest + 60_000 - now + 150);
    }

    // 2. Smooth burst spacing when >= 50% of window is already used
    if (active.length >= Math.floor(config.safeRpm / 2)) {
      const elapsedSinceLast = now - (this.lastRequestAt[model] ?? 0);
      const targetSpacing = Math.round(config.minSpacingMs * 0.65);
      if (elapsedSinceLast < targetSpacing) {
        waitMs = Math.max(waitMs, targetSpacing - elapsedSinceLast);
      }
    }

    if (waitMs > 0) {
      onWait?.({ model, waitMs, reason: 'rpm_pacer' });
      await this.sleepFn(waitMs, signal);
    }

    const acquiredAt = this.nowFn();
    this.pruneWindow(model, acquiredAt);
    if (!this.windowTimestamps[model]) {
      this.windowTimestamps[model] = [];
    }
    this.windowTimestamps[model].push(acquiredAt);
    this.lastRequestAt[model] = acquiredAt;
    return this.getStatus(model);
  }

  /**
   * Parses HTTP 429 / 503 errors, Retry-After headers, or Google RPC RetryInfo.retryDelay
   * and returns the exact backoff directive.
   */
  computeRetryDirective(
    err: unknown,
    attempt: number,
    maxRetries = 4
  ): RetryDirective {
    const message = err instanceof Error ? err.message : String(err ?? '');
    const status = extractHttpStatus(err, message);
    const isRateLimit = status === 429 || /RESOURCE_EXHAUSTED|429|rate limit/i.test(message);
    const isTransient = status === 503 || status === 500 || /UNAVAILABLE|503|overloaded/i.test(message);

    if (!isRateLimit && !isTransient) {
      return {
        shouldRetry: false,
        waitMs: 0,
        isDailyQuotaExhausted: false,
        suggestAlternateModel: false,
      };
    }

    const isDailyQuotaExhausted = /PerDay|RequestsPerDay|daily/i.test(message);
    if (isDailyQuotaExhausted) {
      return {
        shouldRetry: false,
        waitMs: 0,
        isDailyQuotaExhausted: true,
        suggestAlternateModel: true,
      };
    }

    if (attempt >= maxRetries) {
      return {
        shouldRetry: false,
        waitMs: 0,
        isDailyQuotaExhausted: false,
        suggestAlternateModel: isRateLimit,
      };
    }

    const parsedRetryMs = parseRetryAfterMs(err, message);
    const jitter = 250 + Math.floor(Math.random() * 500);
    const expBackoff = Math.min(60_000, 2000 * Math.pow(2, attempt) + jitter);
    const waitMs = parsedRetryMs !== null ? Math.min(60_000, parsedRetryMs + jitter) : expBackoff;

    return {
      shouldRetry: true,
      waitMs,
      isDailyQuotaExhausted: false,
      suggestAlternateModel: isRateLimit && attempt >= 1,
    };
  }

  async waitForBackoff(
    model: GeminiModelId,
    waitMs: number,
    signal?: AbortSignal,
    onWait?: (info: RateLimitWaitInfo) => void
  ): Promise<void> {
    onWait?.({ model, waitMs, reason: 'http_429_backoff' });
    await this.sleepFn(waitMs, signal);
  }
}

export function extractHttpStatus(err: unknown, message = ''): number | null {
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    if (typeof obj.status === 'number') return obj.status;
    if (typeof obj.statusCode === 'number') return obj.statusCode;
    if (typeof obj.code === 'number') return obj.code;
  }
  const match = message.match(/\b(400|401|403|404|429|500|503)\b/);
  return match ? parseInt(match[1], 10) : null;
}

export function parseRetryAfterMs(err: unknown, message = ''): number | null {
  // Check structured header if present
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    const headers = obj.headers as Record<string, string> | Headers | undefined;
    if (headers) {
      const val =
        headers instanceof Headers
          ? headers.get('retry-after')
          : headers['retry-after'] ?? headers['Retry-After'];
      if (val) {
        const parsed = parseRetryHeaderValue(val);
        if (parsed !== null) return parsed;
      }
    }
  }

  // Check Google RPC RetryInfo format in message: retryDelay: "23s" or "retry in 12.5s"
  const rpcMatch = message.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i);
  if (rpcMatch) {
    return Math.ceil(parseFloat(rpcMatch[1]) * 1000);
  }
  const textMatch = message.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*s/i);
  if (textMatch) {
    return Math.ceil(parseFloat(textMatch[1]) * 1000);
  }
  return null;
}

function parseRetryHeaderValue(value: string): number | null {
  const num = Number(value.trim());
  if (Number.isFinite(num) && num >= 0) {
    return Math.ceil(num * 1000);
  }
  const dateMs = Date.parse(value);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function defaultAbortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export const ratePacer = new RatePacer();
