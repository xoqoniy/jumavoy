import type { CompressedHistoryEntry } from '../../shared/types';
import { TOKEN_BUDGETS } from '../../shared/constants';
import { estimateTokens, truncateToTokenBudget } from '../../shared/tokenEstimator';

export interface AssembleTurnContextInput {
  systemInstruction: string;
  userPrompt: string;
  profileSummary: string;
  history: CompressedHistoryEntry[];
  pageWireText: string;
  toolResultNote?: string;
  extraImageTokens?: number;
}

export interface AssembledTurnContext {
  userTurnText: string;
  estimatedInputTokens: number;
  historyBlock: string;
}

/**
 * Compresses rolling task history into a compact <= 260-token chronological ledger.
 * Older turns collapse into a single summary line while the last 4 turns remain itemized.
 */
export function formatCompressedHistory(
  entries: CompressedHistoryEntry[],
  maxTokens: number = TOKEN_BUDGETS.HISTORY_MAX_TOKENS
): string {
  if (entries.length === 0) return '';

  const recentCount = 4;
  const header = 'RECENT_STEPS:';
  const recent = entries.slice(-recentCount);

  const formatRecentLine = (e: CompressedHistoryEntry, maxActionLen: number, maxOutcomeLen: number): string => {
    let host = e.url;
    try {
      host = new URL(e.url).hostname.replace(/^www\./, '');
    } catch {
      // keep raw
    }
    const action =
      e.actionSummary.length > maxActionLen
        ? e.actionSummary.slice(0, maxActionLen - 1).trimEnd() + '…'
        : e.actionSummary;
    const outcome =
      e.outcome.length > maxOutcomeLen
        ? e.outcome.slice(0, maxOutcomeLen - 1).trimEnd() + '…'
        : e.outcome;
    return `- T${e.turn} [${host}] ${action} -> ${outcome}`;
  };

  // Reserve budget for the last 4 turns FIRST so the newest turns are never dropped
  let recentLines = recent.map((e) => formatRecentLine(e, 72, 56));
  if (estimateTokens([header, ...recentLines].join('\n')) > maxTokens) {
    recentLines = recent.map((e) => formatRecentLine(e, 40, 32));
  }

  // If budget is still tight, keep newest turns from the end so T_latest is always intact
  const keptRecent: string[] = [];
  for (let i = recentLines.length - 1; i >= 0; i--) {
    const candidate = [header, recentLines[i], ...keptRecent].join('\n');
    if (estimateTokens(candidate) <= maxTokens || keptRecent.length === 0) {
      keptRecent.unshift(recentLines[i]);
    } else {
      break;
    }
  }

  // Allocate only remaining budget to the "Earlier (N turns)" summary line
  const outputLines: string[] = [header];
  if (entries.length > recentCount) {
    const older = entries.slice(0, entries.length - recentCount);
    const recentBlockTokens = estimateTokens([header, ...keptRecent].join('\n'));
    const remainingForEarlier = maxTokens - recentBlockTokens - 2;

    if (remainingForEarlier >= 12) {
      const condensed = older
        .map((e) => `T${e.turn}:${e.actionSummary.slice(0, 28)}`)
        .join('; ');
      const rawEarlier = `- Earlier (${older.length} turns): ${condensed}`;
      const fittedEarlier = truncateToTokenBudget(rawEarlier, remainingForEarlier, '...');
      const combined = [header, fittedEarlier, ...keptRecent].join('\n');
      if (estimateTokens(combined) <= maxTokens) {
        outputLines.push(fittedEarlier);
      }
    }
  }

  outputLines.push(...keptRecent);
  const finalText = outputLines.join('\n');
  return estimateTokens(finalText) <= maxTokens
    ? finalText
    : truncateToTokenBudget(finalText, maxTokens, '...');
}

/**
 * Assembles the full turn prompt and strictly enforces the <= 1,800-token total input budget
 * (System Prompt + Profile + Rolling History + Spatial-DOM/Delta + User Prompt + optional vision tile).
 */
export function assembleTurnContext(input: AssembleTurnContextInput): AssembledTurnContext {
  const sysTokens = estimateTokens(input.systemInstruction);
  const imgTokens = input.extraImageTokens ?? 0;
  const promptBlock = `USER_GOAL: ${input.userPrompt.trim()}`;
  const noteBlock = input.toolResultNote ? `LAST_TOOL_OUTPUT:\n${input.toolResultNote}` : '';

  const fixedTokens =
    sysTokens +
    imgTokens +
    estimateTokens(promptBlock) +
    estimateTokens(input.profileSummary) +
    estimateTokens(input.pageWireText) +
    16; // framing overhead

  const remainingForHistoryAndNote = Math.max(
    80,
    TOKEN_BUDGETS.TOTAL_TURN_INPUT_MAX - fixedTokens
  );

  const historyBudget = Math.min(
    TOKEN_BUDGETS.HISTORY_MAX_TOKENS,
    Math.floor(remainingForHistoryAndNote * (noteBlock ? 0.45 : 1))
  );
  const historyBlock = formatCompressedHistory(input.history, historyBudget);

  let trimmedNote = noteBlock;
  if (noteBlock) {
    const noteBudget = Math.max(40, remainingForHistoryAndNote - estimateTokens(historyBlock));
    trimmedNote = truncateToTokenBudget(noteBlock, noteBudget, '...');
  }

  const parts = [promptBlock, input.profileSummary, historyBlock, trimmedNote, input.pageWireText].filter(
    Boolean
  );
  let userTurnText = parts.join('\n\n');

  // Final hard ceiling guard <= 1,800 tokens total
  const allowedTurnTokens = Math.max(200, TOKEN_BUDGETS.TOTAL_TURN_INPUT_MAX - sysTokens - imgTokens);
  if (estimateTokens(userTurnText) > allowedTurnTokens) {
    userTurnText = truncateToTokenBudget(userTurnText, allowedTurnTokens, '\n</PAGE_STATE>');
  }

  const estimatedInputTokens = sysTokens + imgTokens + estimateTokens(userTurnText);
  return {
    userTurnText,
    estimatedInputTokens,
    historyBlock,
  };
}
