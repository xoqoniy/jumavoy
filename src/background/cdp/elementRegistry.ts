import type {
  FindOnPageMatch,
  MatchVisibilityStatus,
  RegisteredElementEntry,
  SpatialElement,
  SpatialRect,
} from '../../shared/types';

/**
 * Unicode-normalizes text for deterministic matching across curly quotes, dashes,
 * non-breaking spaces, zero-width characters, extra whitespace, and casing.
 */
export function normalizeMatchText(input: string): string {
  if (!input) return '';
  return input
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
    .replace(/[\u2018\u2019\u201B\u02BC\u2032`´]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
    .replace(/[\u00A0\u2007\u202F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const VISIBILITY_RANK: Record<MatchVisibilityStatus, number> = {
  visible: 0,
  offscreen: 1,
  disabled: 2,
  hidden: 3,
};

export interface ResolveByTextOptions {
  nth?: number;
  nearRefId?: number;
  includeHidden?: boolean;
}

/**
 * Per-task persistent Element Registry (fixes R1 & R5).
 * Retains every element shown to the model across snapshots, find_on_page, and read_section
 * so refs shown in earlier turns remain resolvable even after 950-token snapshot culling.
 */
export class ElementRegistry {
  private readonly entries = new Map<number, RegisteredElementEntry>();
  private readonly completedRefs = new Set<number>();
  private nextRefId = 1;

  public registerFromSnapshot(elements: SpatialElement[], turn: number): void {
    for (const el of elements) {
      if (typeof el.refId !== 'number' || el.refId <= 0) continue;
      if (el.refId >= this.nextRefId) {
        this.nextRefId = el.refId + 1;
      }

      let visibility: MatchVisibilityStatus = 'visible';
      if (el.flags.includes('dis')) {
        visibility = 'disabled';
      } else if (el.rect.w < 2 || el.rect.h < 2) {
        visibility = 'hidden';
      } else if (el.rect.cy < 0 || el.rect.cx < 0) {
        visibility = 'offscreen';
      }

      const entry: RegisteredElementEntry = {
        refId: el.refId,
        backendNodeId: el.backendNodeId,
        frameId: el.frameId,
        frameIndex: el.frameIndex,
        role: el.role,
        label: el.label,
        normalizedLabel: normalizeMatchText(el.label),
        parentContext: el.parentContext,
        paneId: el.scrollContainerId,
        rect: { ...el.rect },
        visibility,
        lastSeenTurn: turn,
        source: 'snapshot',
      };

      this.entries.set(el.refId, entry);
      if (el.flags.includes('dis')) {
        this.completedRefs.add(el.refId);
      } else {
        this.completedRefs.delete(el.refId);
      }
    }
  }

  public registerFromFindMatches(
    matches: FindOnPageMatch[],
    turn: number
  ): RegisteredElementEntry[] {
    const registered: RegisteredElementEntry[] = [];

    for (const match of matches) {
      const normLabel = normalizeMatchText(match.text);
      let refId = typeof match.refId === 'number' && match.refId > 0 ? match.refId : undefined;
      let existing = refId !== undefined ? this.entries.get(refId) : undefined;

      if (refId === undefined) {
        for (const candidate of this.entries.values()) {
          if (
            candidate.normalizedLabel === normLabel &&
            (candidate.frameIndex ?? 0) === (match.frameIndex ?? 0) &&
            Math.abs(candidate.rect.y - match.y) <= 24
          ) {
            refId = candidate.refId;
            existing = candidate;
            break;
          }
        }
      }

      if (refId === undefined) {
        refId = this.nextRefId++;
      } else if (refId >= this.nextRefId) {
        this.nextRefId = refId + 1;
      }

      const visibility: MatchVisibilityStatus =
        match.visibility ??
        (match.isDisabled
          ? 'disabled'
          : match.inViewport === false
            ? 'offscreen'
            : 'visible');

      const rect: SpatialRect = existing
        ? { ...existing.rect, y: match.y, cy: existing.rect.cy || match.y }
        : {
            x: 0,
            y: match.y,
            w: 120,
            h: 32,
            cx: 60,
            cy: match.y,
          };

      const entry: RegisteredElementEntry = {
        refId,
        backendNodeId: existing?.backendNodeId ?? 0,
        frameId: match.frameId ?? existing?.frameId,
        frameIndex: match.frameIndex ?? existing?.frameIndex,
        role: existing?.role ?? 'btn',
        label: match.text,
        normalizedLabel: normLabel,
        parentContext: existing?.parentContext ?? (match.snippet !== match.text ? match.snippet : undefined),
        paneId: match.paneId ?? existing?.paneId,
        rect,
        visibility,
        lastSeenTurn: turn,
        source: 'find_on_page',
      };

      this.entries.set(refId, entry);
      if (match.isCompleted) {
        this.completedRefs.add(refId);
      } else {
        this.completedRefs.delete(refId);
      }

      registered.push(entry);
    }

    return registered;
  }

  public getByRef(refId: number): RegisteredElementEntry | undefined {
    return this.entries.get(refId);
  }

  public resolveByText(
    query: string,
    opts?: ResolveByTextOptions
  ): RegisteredElementEntry | undefined {
    const normQuery = normalizeMatchText(query);
    if (!normQuery) return undefined;

    const includeHidden = Boolean(opts?.includeHidden);
    const nth = Math.max(1, Math.floor(opts?.nth ?? 1));
    const anchor =
      typeof opts?.nearRefId === 'number' ? this.entries.get(opts.nearRefId) : undefined;

    const scored: Array<{
      entry: RegisteredElementEntry;
      visRank: number;
      matchRank: number;
      distance: number;
    }> = [];

    for (const entry of this.entries.values()) {
      if (!includeHidden) {
        if (
          entry.visibility === 'hidden' ||
          entry.visibility === 'disabled' ||
          this.completedRefs.has(entry.refId)
        ) {
          continue;
        }
      }

      let matchRank = -1;
      if (entry.normalizedLabel === normQuery) {
        matchRank = 0;
      } else if (entry.normalizedLabel.includes(normQuery)) {
        matchRank = 1;
      } else if (
        entry.parentContext &&
        normalizeMatchText(entry.parentContext).includes(normQuery)
      ) {
        matchRank = 2;
      }
      if (matchRank === -1) continue;

      const distance = anchor
        ? Math.hypot(entry.rect.cx - anchor.rect.cx, entry.rect.cy - anchor.rect.cy)
        : 0;

      scored.push({
        entry,
        visRank: VISIBILITY_RANK[entry.visibility] ?? 3,
        matchRank,
        distance,
      });
    }

    if (scored.length === 0) return undefined;

    scored.sort((a, b) => {
      if (a.visRank !== b.visRank) return a.visRank - b.visRank;
      if (a.matchRank !== b.matchRank) return a.matchRank - b.matchRank;
      if (anchor && Math.abs(a.distance - b.distance) > 1) return a.distance - b.distance;
      if (a.entry.lastSeenTurn !== b.entry.lastSeenTurn) {
        return b.entry.lastSeenTurn - a.entry.lastSeenTurn;
      }
      return a.entry.refId - b.entry.refId;
    });

    return scored[nth - 1]?.entry;
  }

  public toSpatialElement(entry: RegisteredElementEntry): SpatialElement {
    return {
      refId: entry.refId,
      eRef: entry.refId > 0 ? `e${entry.refId}` : undefined,
      backendNodeId: entry.backendNodeId,
      frameId: entry.frameId,
      frameIndex: entry.frameIndex,
      parentContext: entry.parentContext,
      scrollContainerId: entry.paneId,
      role: entry.role,
      label: entry.label,
      flags: entry.visibility === 'disabled' ? ['dis'] : [],
      zone: 'MAIN',
      rect: { ...entry.rect },
      paintOrder: 0,
    };
  }

  public clear(): void {
    this.entries.clear();
    this.completedRefs.clear();
    this.nextRefId = 1;
  }

  public size(): number {
    return this.entries.size;
  }
}
