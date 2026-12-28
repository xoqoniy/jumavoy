import { describe, expect, it } from 'vitest';
import { computeSpatialDelta } from '../src/background/cdp/deltaDiffer';
import type { SpatialElement, SpatialSnapshot } from '../src/shared/types';
import { TOKEN_BUDGETS } from '../src/shared/constants';

function makeElement(
  refId: number,
  backendNodeId: number,
  overrides: Partial<SpatialElement> = {}
): SpatialElement {
  return {
    refId,
    backendNodeId,
    role: 'btn',
    label: `Element ${refId}`,
    flags: [],
    zone: 'MAIN',
    rect: { x: 100, y: 100 + refId * 44, w: 180, h: 36, cx: 190, cy: 118 + refId * 44 },
    paintOrder: refId,
    ...overrides,
  };
}

function makeSnapshot(
  id: string,
  url: string,
  elements: SpatialElement[],
  hasActiveModal = false
): SpatialSnapshot {
  const wireLines = [
    '<PAGE_STATE>',
    `PAGE: Test Page | ${url} | VP:1440x900 | SCROLL:0/1500px`,
    '[MAIN x:100..1200 y:60..860]',
    ...elements.map(
      (e) =>
        `  [${e.refId}] ${e.role} "${e.label}"${e.value !== undefined ? ` val="${e.value}"` : ''} @${e.rect.cx},${e.rect.cy} (${e.rect.w}x${e.rect.h})`
    ),
    '</PAGE_STATE>',
  ];
  const wireText = wireLines.join('\n');
  return {
    snapshotId: id,
    tabId: 1,
    url,
    title: 'Test Page',
    capturedAt: Date.now(),
    viewport: {
      clientWidth: 1440,
      clientHeight: 900,
      scrollX: 0,
      scrollY: 0,
      contentWidth: 1440,
      contentHeight: 2400,
      scale: 1,
    },
    hasActiveModal,
    elements,
    zoneBounds: {
      MAIN: { x0: 100, x1: 1200, y0: 60, y1: 860 },
      MODAL: hasActiveModal ? { x0: 420, x1: 1020, y0: 190, y1: 710 } : undefined,
    },
    wireText,
    estimatedTokens: Math.ceil(wireText.length / 3.8),
    wasTruncated: false,
  };
}

describe('Gate 3: Same-Page Spatial Delta Differ', () => {
  it('emits a compact <= 250-token <PAGE_DELTA> for same-page modal/input mutations', () => {
    const baseElements: SpatialElement[] = Array.from({ length: 12 }, (_, idx) =>
      makeElement(idx + 1, 1000 + idx, {
        role: idx === 4 ? 'btn' : 'card',
        label: idx === 4 ? 'Easy Apply' : `Job Listing #${idx + 1}`,
        flags: idx === 4 ? ['pri'] : [],
      })
    );

    const prev = makeSnapshot('snap-1', 'https://linkedin.com/jobs/search', baseElements);

    // Same page: Easy Apply becomes disabled, and 3 modal inputs + Next button appear
    const nextElements: SpatialElement[] = [
      ...baseElements.map((e) =>
        e.refId === 5 ? { ...e, flags: ['dis' as const] } : e
      ),
      makeElement(13, 2001, {
        role: 'input',
        label: 'Phone number',
        value: '',
        flags: ['req'],
        zone: 'MODAL',
        rect: { x: 480, y: 260, w: 480, h: 40, cx: 720, cy: 280 },
      }),
      makeElement(14, 2002, {
        role: 'select',
        label: 'Years of React experience',
        value: '',
        flags: ['req'],
        zone: 'MODAL',
        rect: { x: 480, y: 330, w: 480, h: 40, cx: 720, cy: 350 },
      }),
      makeElement(15, 2003, {
        role: 'file',
        label: 'Upload resume (PDF)',
        zone: 'MODAL',
        rect: { x: 480, y: 400, w: 220, h: 36, cx: 590, cy: 418 },
      }),
      makeElement(16, 2004, {
        role: 'btn',
        label: 'Next',
        flags: ['pri'],
        zone: 'MODAL',
        rect: { x: 890, y: 640, w: 100, h: 40, cx: 940, cy: 660 },
      }),
    ];

    const curr = makeSnapshot('snap-2', 'https://linkedin.com/jobs/search', nextElements, true);
    const delta = computeSpatialDelta(prev, curr);
    console.info(
      `[BENCHMARK:Delta] prevTokens=${prev.estimatedTokens} currTokens=${curr.estimatedTokens} deltaTokens=${delta.estimatedTokens} fallback=${delta.fallbackToFull}`
    );

    expect(delta.fallbackToFull).toBe(false);
    expect(delta.estimatedTokens).toBeLessThanOrEqual(TOKEN_BUDGETS.DELTA_MAX);
    expect(delta.wireText).toContain('<PAGE_DELTA>');
    expect(delta.wireText).toContain('</PAGE_DELTA>');
    expect(delta.wireText).toContain('+[MODAL ');
    expect(delta.wireText).toContain('+[13] input "Phone number"');
    expect(delta.wireText).toContain('~[5] btn "Easy Apply" (dis)');
  });

  it('falls back to full Spatial-DOM when >60% of elements churn on the same URL', () => {
    const prevEls = Array.from({ length: 12 }, (_, i) => makeElement(i + 1, 100 + i));
    // Replace 10 of 12 elements (>80% churn)
    const currEls = [
      ...prevEls.slice(0, 2),
      ...Array.from({ length: 10 }, (_, i) => makeElement(20 + i, 500 + i)),
    ];

    const prev = makeSnapshot('snap-a', 'https://app.example.com/dashboard', prevEls);
    const curr = makeSnapshot('snap-b', 'https://app.example.com/dashboard', currEls);
    const delta = computeSpatialDelta(prev, curr);

    expect(delta.fallbackToFull).toBe(true);
    expect(delta.wireText).toContain('<PAGE_STATE>');
  });

  it('falls back to full Spatial-DOM when delta wireText exceeds 250 tokens', () => {
    // 40 stable elements + 18 newly added verbose elements -> churn = 18/58 = 31% (<60%),
    // but serialized delta exceeds 250 tokens -> must trigger token-ceiling fallback
    const prevEls = Array.from({ length: 40 }, (_, i) => makeElement(i + 1, 100 + i));
    const addedEls = Array.from({ length: 18 }, (_, i) =>
      makeElement(50 + i, 900 + i, {
        role: 'input',
        label: `Detailed Custom Questionnaire Field Number ${i + 1}`,
        value: 'Sample existing response value',
        flags: ['req'],
      })
    );
    const prev = makeSnapshot('snap-c', 'https://app.example.com/form', prevEls);
    const curr = makeSnapshot('snap-d', 'https://app.example.com/form', [...prevEls, ...addedEls]);

    const delta = computeSpatialDelta(prev, curr);
    expect(delta.fallbackToFull).toBe(true);
    expect(delta.wireText).toBe(curr.wireText);
  });

  it('falls back to full Spatial-DOM on base URL route navigation', () => {
    const els = [makeElement(1, 101)];
    const prev = makeSnapshot('snap-e', 'https://example.com/step-1', els);
    const curr = makeSnapshot('snap-f', 'https://example.com/step-2', els);

    const delta = computeSpatialDelta(prev, curr);
    expect(delta.fallbackToFull).toBe(true);
    expect(delta.wireText).toContain('<PAGE_STATE>');
  });
});
