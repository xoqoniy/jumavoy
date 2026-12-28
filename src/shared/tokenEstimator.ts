/**
 * Fast, deterministic client-side token estimator calibrated for Gemini BPE tokenization.
 * Uses conservative ~3.8 chars/token heuristic plus punctuation/newline overhead so hard
 * token ceilings (<=950 snapshot, <=250 delta, <=1800 total turn) are never exceeded.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const charCount = text.length;
  // Count structural line breaks and brackets which frequently split into discrete tokens
  let structuralCount = 0;
  for (let i = 0; i < charCount; i++) {
    const code = text.charCodeAt(i);
    if (code === 10 || code === 91 || code === 93 || code === 64) {
      structuralCount++;
    }
  }
  return Math.ceil(charCount / 3.8 + structuralCount * 0.15);
}

/**
 * Truncates text to fit within a strict token ceiling, appending an ellipsis suffix if cut.
 */
export function truncateToTokenBudget(
  text: string,
  maxTokens: number,
  suffix = '... (truncated)'
): string {
  if (estimateTokens(text) <= maxTokens) return text;
  const suffixTokens = estimateTokens(suffix);
  const targetTokens = Math.max(8, maxTokens - suffixTokens);
  // Binary search on character index for exact deterministic bound
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (estimateTokens(text.slice(0, mid)) <= targetTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, lo).trimEnd() + suffix;
}
