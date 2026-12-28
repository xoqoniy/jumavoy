/**
 * Structured logger that strictly redacts API keys (AIza..., AQ....) and sensitive secrets.
 */

const SECRET_PATTERNS = [
  /\bAIza[0-9A-Za-z\-_]{16,}\b/g,
  /\bAQ\.[0-9A-Za-z\-_.]{16,}\b/g,
  /(apiKey["']?\s*[:=]\s*["']?)[^"',}\s]+/gi,
  /(x-goog-api-key["']?\s*[:=]\s*["']?)[^"',}\s]+/gi,
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, prefix) => {
      if (typeof prefix === 'string' && prefix.length > 0 && match.startsWith(prefix)) {
        return `${prefix}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  return out;
}

function sanitizeArg(arg: unknown): unknown {
  if (typeof arg === 'string') return redactSecrets(arg);
  if (arg instanceof Error) {
    return `${arg.name}: ${redactSecrets(arg.message)}`;
  }
  if (arg && typeof arg === 'object') {
    try {
      return JSON.parse(redactSecrets(JSON.stringify(arg)));
    } catch {
      return '[Unserializable Object]';
    }
  }
  return arg;
}

export const logger = {
  info(scope: string, message: string, ...args: unknown[]): void {
    console.info(`[Jumavoy:${scope}] ${redactSecrets(message)}`, ...args.map(sanitizeArg));
  },
  warn(scope: string, message: string, ...args: unknown[]): void {
    console.warn(`[Jumavoy:${scope}] ${redactSecrets(message)}`, ...args.map(sanitizeArg));
  },
  error(scope: string, message: string, ...args: unknown[]): void {
    console.error(`[Jumavoy:${scope}] ${redactSecrets(message)}`, ...args.map(sanitizeArg));
  },
};
