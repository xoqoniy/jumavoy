import type {
  LayoutZone,
  SpatialDelta,
  SpatialDeltaChange,
  SpatialElement,
  SpatialSnapshot,
} from '../../shared/types';
import { TOKEN_BUDGETS } from '../../shared/constants';
import { estimateTokens } from '../../shared/tokenEstimator';
import { formatElementLine, isSameBaseUrl } from './spatialDistiller';

/**
 * Pure, unit-testable Same-Page Spatial Delta Differ.
 * Emits <= 250-token <PAGE_DELTA>...</PAGE_DELTA> when URL matches and < 60% of elements changed.
 * Automatically falls back to full Spatial-DOM (<PAGE_STATE>) if delta exceeds 250 tokens or page navigated.
 */
export function computeSpatialDelta(
  prev: SpatialSnapshot,
  curr: SpatialSnapshot
): SpatialDelta {
  // Different base route -> full snapshot
  if (!isSameBaseUrl(prev.url, curr.url)) {
    return {
      baseSnapshotId: prev.snapshotId,
      newSnapshotId: curr.snapshotId,
      url: curr.url,
      fallbackToFull: true,
      changes: [],
      wireText: curr.wireText,
      estimatedTokens: curr.estimatedTokens,
    };
  }

  const prevByBackend = new Map<number, SpatialElement>();
  for (const el of prev.elements) {
    prevByBackend.set(el.backendNodeId, el);
  }

  const currByBackend = new Map<number, SpatialElement>();
  for (const el of curr.elements) {
    currByBackend.set(el.backendNodeId, el);
  }

  const added: SpatialElement[] = [];
  const modified: Array<{ el: SpatialElement; changedFields: NonNullable<SpatialDeltaChange['changedFields']> }> = [];
  const removedRefIds: number[] = [];
  const changes: SpatialDeltaChange[] = [];

  for (const el of curr.elements) {
    const prior = prevByBackend.get(el.backendNodeId);
    if (!prior) {
      added.push(el);
      changes.push({ kind: 'added', refId: el.refId, element: el });
    } else {
      const changedFields = diffElement(prior, el);
      if (changedFields.length > 0) {
        modified.push({ el, changedFields });
        changes.push({ kind: 'modified', refId: el.refId, element: el, changedFields });
      }
    }
  }

  for (const el of prev.elements) {
    if (!currByBackend.has(el.backendNodeId)) {
      removedRefIds.push(el.refId);
      changes.push({ kind: 'removed', refId: el.refId });
    }
  }

  // If >60% of elements changed (major SPA transition), fall back to full snapshot
  const denominator = Math.max(1, prev.elements.length, curr.elements.length);
  const churnRatio = (added.length + removedRefIds.length) / denominator;
  if (churnRatio > 0.6 && changes.length > 6) {
    return {
      baseSnapshotId: prev.snapshotId,
      newSnapshotId: curr.snapshotId,
      url: curr.url,
      fallbackToFull: true,
      changes,
      wireText: curr.wireText,
      estimatedTokens: curr.estimatedTokens,
    };
  }

  const maxScrollY = Math.max(0, curr.viewport.contentHeight - curr.viewport.clientHeight);
  const lines: string[] = [
    '<PAGE_DELTA>',
    `DELTA: VP:${curr.viewport.clientWidth}x${curr.viewport.clientHeight} | SCROLL:${curr.viewport.scrollY}/${maxScrollY}px`,
  ];

  if (changes.length === 0) {
    lines.push('  (no DOM changes)');
  } else {
    // Group newly added elements by zone (especially +[MODAL ...])
    const addedByZone = new Map<LayoutZone, SpatialElement[]>();
    for (const el of added) {
      const arr = addedByZone.get(el.zone) ?? [];
      arr.push(el);
      addedByZone.set(el.zone, arr);
    }

    for (const [zone, els] of addedByZone.entries()) {
      const zb = curr.zoneBounds[zone];
      if (zb) {
        lines.push(`+[${zone} x:${zb.x0}..${zb.x1} y:${zb.y0}..${zb.y1}]`);
      } else {
        lines.push(`+[${zone}]`);
      }
      for (const el of els) {
        lines.push(formatElementLine(el, '  +'));
      }
    }

    for (const { el } of modified) {
      lines.push(formatElementLine(el, '~'));
    }

    if (removedRefIds.length > 0) {
      lines.push(`-[${removedRefIds.join(',')}]`);
    }
  }

  lines.push('</PAGE_DELTA>');
  const wireText = lines.join('\n');
  const estimatedTokens = estimateTokens(wireText);

  if (estimatedTokens > TOKEN_BUDGETS.DELTA_MAX) {
    return {
      baseSnapshotId: prev.snapshotId,
      newSnapshotId: curr.snapshotId,
      url: curr.url,
      fallbackToFull: true,
      changes,
      wireText: curr.wireText,
      estimatedTokens: curr.estimatedTokens,
    };
  }

  return {
    baseSnapshotId: prev.snapshotId,
    newSnapshotId: curr.snapshotId,
    url: curr.url,
    fallbackToFull: false,
    changes,
    wireText,
    estimatedTokens,
  };
}

function diffElement(
  a: SpatialElement,
  b: SpatialElement
): NonNullable<SpatialDeltaChange['changedFields']> {
  const fields: NonNullable<SpatialDeltaChange['changedFields']> = [];
  if (a.value !== b.value) fields.push('value');
  if (a.label !== b.label) fields.push('label');
  if (a.zone !== b.zone) fields.push('zone');
  if (a.flags.join(',') !== b.flags.join(',')) fields.push('flags');
  if (
    Math.abs(a.rect.cx - b.rect.cx) > 8 ||
    Math.abs(a.rect.cy - b.rect.cy) > 8
  ) {
    fields.push('rect');
  }
  return fields;
}
