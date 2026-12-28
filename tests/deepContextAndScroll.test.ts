import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  distillSpatialSnapshot,
  isGenericActionLabel,
} from '../src/background/cdp/spatialDistiller';
import {
  mapIframeRectToViewport,
  mergeFrameResults,
  type SingleFrameRawPayload,
} from '../src/background/cdp/frameBridge';
import {
  executeMacroBatch,
  findOnPage,
  isPointInViewport,
  paginateSectionText,
  scrollToTarget,
  searchSnapshotMatches,
} from '../src/background/cdp/actionExecutor';
import { debuggerManager } from '../src/background/cdp/debuggerManager';
import {
  evaluateScrollStagnation,
  type ScrollStagnationState,
} from '../src/background/agent/orchestrator';
import { DEFAULT_PROFILE_VAULT, TOKEN_BUDGETS } from '../src/shared/constants';
import type { SpatialElement, SpatialSnapshot } from '../src/shared/types';
import { CdpFixtureBuilder, type FixtureNodeSpec } from './fixtures/cdpFixtureBuilder';

function buildModuleCardsFixture() {
  const b = new CdpFixtureBuilder();
  const specs: FixtureNodeSpec[] = [
    { tag: 'html', backendNodeId: 1, parentIndex: -1, bounds: [0, 0, 1440, 3600] },
    { tag: 'body', backendNodeId: 2, parentIndex: 0, bounds: [0, 0, 1440, 3600] },
    {
      tag: 'main',
      backendNodeId: 3,
      parentIndex: 1,
      attrs: { id: 'content-pane', role: 'main' },
      bounds: [120, 80, 1120, 760],
      styles: { overflowY: 'auto' },
    },
    {
      tag: 'h1',
      backendNodeId: 4,
      parentIndex: 2,
      text: 'Cloud Architecture Path',
      axRole: 'heading',
      axName: 'Cloud Architecture Path',
      bounds: [140, 100, 600, 36],
    },
    {
      tag: 'p',
      backendNodeId: 5,
      parentIndex: 2,
      text: 'Complete each module activity in sequence to earn your certificate.',
      bounds: [140, 142, 720, 22],
    },
  ];

  const modules = [
    { title: 'Module 1: Cloud Overview', status: 'Completed', y: 190 },
    { title: 'Module 2: IAM Basics', status: 'Completed', y: 310 },
    { title: 'Module 3: Deployment Models', status: 'Not started', y: 430 },
    { title: 'Module 4: Virtual Networking', status: 'Not started', y: 550 },
    { title: 'Module 5: Cloud Monitoring', status: 'Not started', y: 670 },
  ];

  let nextId = 100;
  for (const mod of modules) {
    const cardIdx = specs.length;
    specs.push({
      tag: 'article',
      backendNodeId: nextId++,
      parentIndex: 2,
      attrs: { class: 'module-card', role: 'listitem' },
      bounds: [140, mod.y, 960, 100],
    });
    specs.push({
      tag: 'h3',
      backendNodeId: nextId++,
      parentIndex: cardIdx,
      text: mod.title,
      axRole: 'heading',
      axName: mod.title,
      bounds: [160, mod.y + 12, 520, 26],
    });
    specs.push({
      tag: 'span',
      backendNodeId: nextId++,
      parentIndex: cardIdx,
      text: mod.status,
      attrs: { class: 'status-badge' },
      bounds: [160, mod.y + 48, 120, 22],
    });
    specs.push({
      tag: 'button',
      backendNodeId: nextId++,
      parentIndex: cardIdx,
      text: 'Go to activity',
      axRole: 'button',
      axName: 'Go to activity',
      isClickable: true,
      bounds: [860, mod.y + 30, 180, 38],
    });
  }

  // Add an offscreen heading to confirm [PAGE_OUTLINE] captures deep sections
  specs.push({
    tag: 'h2',
    backendNodeId: 900,
    parentIndex: 2,
    text: 'Final Summary & Assessment',
    axRole: 'heading',
    axName: 'Final Summary & Assessment',
    bounds: [140, 3100, 500, 32],
  });

  b.addDocument(
    {
      url: 'https://learn.example.org/paths/cloud-arch',
      title: 'Cloud Architecture Path',
      contentWidth: 1440,
      contentHeight: 3600,
    },
    specs
  );

  return b.build();
}

describe('Gate 2 & Gate 3: Deep Long-Context Comprehension, Scroll Panes, OOPIF & Hybrid Clicks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('disambiguates 5 repeating "Go to activity" buttons via parent card ctx="..." and keeps refIds compact (<= 20)', () => {
    expect(isGenericActionLabel('Go to activity')).toBe(true);
    expect(isGenericActionLabel('Apply now')).toBe(true);
    expect(isGenericActionLabel('Download Q4 Report')).toBe(false);

    const { domSnapshot, axTree, layoutMetrics } = buildModuleCardsFixture();
    const snapshot = distillSpatialSnapshot({
      tabId: 10,
      url: 'https://learn.example.org/paths/cloud-arch',
      title: 'Cloud Architecture Path',
      domSnapshot,
      axTree,
      layoutMetrics,
    });

    const activityButtons = snapshot.elements.filter((el) => el.label === 'Go to activity');
    expect(activityButtons).toHaveLength(5);

    const contexts = activityButtons.map((b) => b.parentContext ?? '');
    expect(contexts[0]).toContain('Module 1: Cloud Overview');
    expect(contexts[0]).toContain('Completed');
    expect(contexts[2]).toContain('Module 3: Deployment Models');
    expect(contexts[2]).toContain('Not started');

    // All 5 repeating buttons must have unique disambiguating parent contexts
    expect(new Set(contexts).size).toBe(5);

    // Compact refId numbering: max refId stays <= 20 (never climbing to 1600+)
    const maxRefId = Math.max(...snapshot.elements.map((e) => e.refId));
    expect(maxRefId).toBeGreaterThanOrEqual(5);
    expect(maxRefId).toBeLessThanOrEqual(20);

    // Wire format must emit ctx="..." and stay within <= 950 token ceiling
    expect(snapshot.wireText).toContain('ctx="Module 1: Cloud Overview · Completed"');
    expect(snapshot.wireText).toContain('ctx="Module 3: Deployment Models · Not started"');
    expect(snapshot.wireText).toContain('[PAGE_OUTLINE]');
    expect(snapshot.wireText).toContain('SCROLL_PANES:');
    expect(snapshot.wireText).toContain('y:3100 "Final Summary & Assessment"');
    expect(snapshot.wireText).toContain('[VIEWPORT_TEXT]');
    expect(snapshot.wireText).toContain('Complete each module activity in sequence');
    expect(snapshot.estimatedTokens).toBeLessThanOrEqual(TOKEN_BUDGETS.FULL_SNAPSHOT_MAX);

    console.log(
      `[BENCHMARK:CardContext] buttons=${activityButtons.length} maxRefId=${maxRefId} tokens=${snapshot.estimatedTokens}`
    );
  });

  it('maps cross-origin OOPIF coordinates via mapIframeRectToViewport & mergeFrameResults into [PAGE_OUTLINE] and [VIEWPORT_TEXT]', () => {
    const mapped = mapIframeRectToViewport(
      { x: 40, y: 60, w: 160, h: 40, cx: 120, cy: 80 },
      { x: 240, y: 120 }
    );
    expect(mapped).toEqual({ x: 280, y: 180, w: 160, h: 40, cx: 360, cy: 200 });

    const topPayload: SingleFrameRawPayload = {
      url: 'https://portal.example.org/workspace',
      isTop: true,
      viewportWidth: 1440,
      viewportHeight: 900,
      iframes: [
        {
          src: 'https://embed.partner.org/course/module-3?token=abc',
          name: 'course-frame',
          id: 'course-iframe',
          x: 240,
          y: 120,
          w: 960,
          h: 720,
        },
      ],
      elements: [],
      scrollContainers: [
        {
          paneId: 'S1',
          tag: 'div',
          selectorHint: 'div#outer-pane',
          rect: { cx: 720, cy: 480, w: 1100, h: 740 },
          scrollTop: 320,
          scrollHeight: 4200,
          clientHeight: 740,
          maxScrollTop: 3460,
          scrollPercent: 9,
        },
      ],
      outline: [
        { level: 1, text: 'Workspace Home', y: 40 },
      ],
      viewportText: 'Select a module from the embedded course player below.',
    };

    const childPayload: SingleFrameRawPayload = {
      url: 'https://embed.partner.org/course/module-3?token=abc',
      isTop: false,
      viewportWidth: 960,
      viewportHeight: 720,
      iframes: [],
      elements: [
        {
          localKey: 'button:btn:Go to activity:0',
          role: 'btn',
          label: 'Go to activity',
          parentContext: 'Module 3: Deployment · Not started',
          flags: ['pri'],
          rect: { x: 40, y: 60, w: 160, h: 40, cx: 120, cy: 80 },
          scrollContainerId: 'S2',
        },
      ],
      scrollContainers: [
        {
          paneId: 'S2',
          tag: 'div',
          selectorHint: 'div.course-scroll',
          rect: { cx: 480, cy: 360, w: 940, h: 700 },
          scrollTop: 1200,
          scrollHeight: 5400,
          clientHeight: 700,
          maxScrollTop: 4700,
          scrollPercent: 26,
        },
      ],
      outline: [
        { level: 2, text: 'Cloud Deployment Models', y: 1360, statusHint: 'Not started' },
      ],
      viewportText: 'Deployment models include public, private, and hybrid cloud.',
    };

    const merged = mergeFrameResults([
      { frameId: 0, result: topPayload },
      { frameId: 12, result: childPayload },
    ]);

    expect(merged.frameCount).toBe(2);
    expect(merged.elements).toHaveLength(1);
    expect(merged.elements[0].frameId).toBe('oopif-12');
    expect(merged.elements[0].frameIndex).toBe(12);
    expect(merged.elements[0].syntheticBackendNodeId).toBeGreaterThanOrEqual(2_000_000);
    expect(merged.elements[0].rect).toEqual({ x: 280, y: 180, w: 160, h: 40, cx: 360, cy: 200 });

    // Sorted by scrollHeight descending (S2=5400 before S1=4200)
    expect(merged.scrollContainers.map((s) => s.paneId)).toEqual(['S2', 'S1']);
    expect(merged.scrollContainers[0].rect.cx).toBe(720); // 480 + 240
    expect(merged.scrollContainers[0].rect.cy).toBe(480); // 360 + 120

    // Outline y offset adjusted for child frame (+120)
    expect(merged.outline).toEqual([
      { level: 1, text: 'Workspace Home', y: 40, statusHint: undefined },
      { level: 2, text: 'Cloud Deployment Models', y: 1480, statusHint: 'Not started' },
    ]);

    // Distill with frameBridge attached
    const emptyBuilder = new CdpFixtureBuilder();
    emptyBuilder.addDocument({ url: topPayload.url, title: 'Workspace' }, [
      { tag: 'html', backendNodeId: 1, parentIndex: -1, bounds: [0, 0, 1440, 900] },
      { tag: 'body', backendNodeId: 2, parentIndex: 0, bounds: [0, 0, 1440, 900] },
    ]);
    const built = emptyBuilder.build();
    const snap = distillSpatialSnapshot({
      tabId: 11,
      url: topPayload.url,
      title: 'Workspace',
      ...built,
      frameBridge: merged,
    });

    expect(snap.elements).toHaveLength(1);
    expect(snap.elements[0].frameId).toBe('oopif-12');
    expect(snap.elements[0].rect.cx).toBe(360);
    expect(snap.elements[0].rect.cy).toBe(200);
    expect(snap.wireText).toContain('[PAGE_OUTLINE]');
    expect(snap.wireText).toContain('[S2] div.course-scroll');
    expect(snap.wireText).toContain('y:1480 "Cloud Deployment Models" (Not started)');
    expect(snap.wireText).toContain('[VIEWPORT_TEXT]');
    expect(snap.wireText).toContain('Deployment models include public, private, and hybrid cloud.');
  });

  it('supports findOnPage / searchSnapshotMatches, scrollToTarget on inner panes, and paginateSectionText chunking', async () => {
    const { domSnapshot, axTree, layoutMetrics } = buildModuleCardsFixture();
    const snapshot = distillSpatialSnapshot({
      tabId: 12,
      url: 'https://learn.example.org/paths/cloud-arch',
      title: 'Cloud Architecture Path',
      domSnapshot,
      axTree,
      layoutMetrics,
    });

    // Pure snapshot search finds both parentContext-bound buttons and offscreen outline headings
    const mod3Matches = searchSnapshotMatches(snapshot, 'Module 3');
    expect(mod3Matches.length).toBeGreaterThanOrEqual(2);
    const mod3BtnMatch = mod3Matches.find((m) => typeof m.refId === 'number' && m.refId > 0);
    expect(mod3BtnMatch).toBeDefined();
    expect(mod3BtnMatch!.snippet).toContain('Module 3: Deployment Models');

    const summaryMatches = searchSnapshotMatches(snapshot, 'Final Summary');
    expect(summaryMatches).toHaveLength(1);
    expect(summaryMatches[0].y).toBe(3100);

    // findOnPage enriches frameBridge matches with snapshot refId
    const executeScriptMock = vi.fn(async (injection: { args?: unknown[] }) => {
      // Distinguish findOnPageAcrossFrames (3 args) vs scrollToAcrossFrames (4 args)
      if (Array.isArray(injection.args) && injection.args.length === 3) {
        return [
          {
            frameId: 0,
            result: {
              total: 1,
              matches: [
                {
                  text: 'Go to activity',
                  snippet: 'Module 3: Deployment Models · Not started',
                  y: 460,
                  paneId: 'S1',
                },
              ],
              scrolled: true,
            },
          },
        ];
      }
      // scrollToAcrossFrames response (boundary reached at bottom of S1)
      return [
        {
          frameId: 0,
          result: {
            success: true,
            paneId: 'S1',
            movedPx: 0,
            scrollTop: 2800,
            maxScrollTop: 2800,
            boundaryReached: 'bottom',
            message: 'SCROLL_BOUNDARY_REACHED (bottom, 0px moved) on [S1].',
          },
        },
      ];
    });

    (globalThis as unknown as { chrome: unknown }).chrome = {
      scripting: { executeScript: executeScriptMock },
    };

    const found = await findOnPage(
      12,
      { query: 'Module 3', max_results: 5, auto_scroll: true },
      snapshot
    );
    expect(found.totalMatches).toBe(1);
    expect(found.scrolledToFirst).toBe(true);
    expect(found.matches[0].refId).toBeGreaterThan(0);

    const scrollRes = await scrollToTarget(
      12,
      { pane_id: 'S1', position: 'bottom' },
      snapshot
    );
    expect(scrollRes.success).toBe(true);
    expect(scrollRes.paneId).toBe('S1');
    expect(scrollRes.movedPx).toBe(0);
    expect(scrollRes.boundaryReached).toBe('bottom');
    expect(scrollRes.message).toContain('SCROLL_BOUNDARY_REACHED');

    // paginateSectionText chunking on a 3,200-char prose section
    const longText = Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1}: cloud systems scale cleanly.`).join(' ');
    const page0 = paginateSectionText(longText, 1000, 0);
    const page1 = paginateSectionText(longText, 1000, 1);
    const lastPage = paginateSectionText(longText, 1000, page0.totalChunks - 1);

    expect(page0.totalChunks).toBeGreaterThanOrEqual(3);
    expect(page0.chunkIndex).toBe(0);
    expect(page0.hasMore).toBe(true);
    expect(page1.chunkIndex).toBe(1);
    expect(page1.chunk).not.toBe(page0.chunk);
    expect(lastPage.hasMore).toBe(false);
    expect(lastPage.chunk.length).toBeGreaterThan(0);
  });

  it('trips the 2-strike 0px dead-scroll stagnation circuit breaker and resets on movement or reversal', () => {
    let state: ScrollStagnationState = {
      consecutiveZeroScrolls: 0,
      lastZeroScrollDirection: null,
    };

    // Strike 1: 0px down
    const s1 = evaluateScrollStagnation(state, 0, 'down', 'bottom');
    expect(s1.breakerTripped).toBe(false);
    expect(s1.nextState).toEqual({ consecutiveZeroScrolls: 1, lastZeroScrollDirection: 'down' });
    expect(s1.note).toContain('SCROLL_BOUNDARY_REACHED');
    state = s1.nextState;

    // Strike 2: 0px down again -> circuit breaker trips
    const s2 = evaluateScrollStagnation(state, 0, 'down', 'bottom');
    expect(s2.breakerTripped).toBe(true);
    expect(s2.nextState).toEqual({ consecutiveZeroScrolls: 2, lastZeroScrollDirection: 'down' });
    expect(s2.note).toContain('SCROLL_CIRCUIT_BREAKER');
    expect(s2.note).toContain('find_on_page');
    state = s2.nextState;

    // Direction change (0px up) restarts streak at 1
    const s3 = evaluateScrollStagnation(state, 0, 'up', 'top');
    expect(s3.breakerTripped).toBe(false);
    expect(s3.nextState).toEqual({ consecutiveZeroScrolls: 1, lastZeroScrollDirection: 'up' });
    state = s3.nextState;

    // Actual pixel movement resets stagnation completely
    const s4 = evaluateScrollStagnation(state, 420, 'down');
    expect(s4.breakerTripped).toBe(false);
    expect(s4.nextState).toEqual({ consecutiveZeroScrolls: 0, lastZeroScrollDirection: null });
    expect(s4.note).toBeUndefined();
  });

  it('blocks negative-coordinate (cy < 0) and sticky-header occluded clicks from hardware dispatch and uses DOM .click() fallback', async () => {
    const vp = { clientWidth: 1280, clientHeight: 800 };
    expect(isPointInViewport(220, -168, vp)).toBe(false);
    expect(isPointInViewport(672, -268, vp)).toBe(false);
    expect(isPointInViewport(1400, 400, vp)).toBe(false);
    expect(isPointInViewport(640, 400, vp)).toBe(true);
    expect(isPointInViewport(0, 0, vp)).toBe(true);
    expect(isPointInViewport(1280, 800, vp)).toBe(true);

    const makeSnapshot = (el: SpatialElement): SpatialSnapshot => ({
      snapshotId: 'snap-click-test',
      tabId: 55,
      url: 'https://learn.example.org/module/3',
      title: 'Module 3',
      capturedAt: Date.now(),
      viewport: {
        clientWidth: 1280,
        clientHeight: 800,
        scrollX: 0,
        scrollY: 0,
        contentWidth: 1280,
        contentHeight: 3200,
        scale: 1,
      },
      hasActiveModal: false,
      elements: [el],
      zoneBounds: {},
      wireText: '<PAGE_STATE></PAGE_STATE>',
      estimatedTokens: 30,
      wasTruncated: false,
    });

    (globalThis as unknown as { chrome: unknown }).chrome = {
      scripting: { executeScript: vi.fn(async () => []) },
      tabs: {
        sendMessage: vi.fn(async () => {}),
        get: vi.fn(async () => ({ id: 55, url: 'https://learn.example.org/module/3' })),
      },
    };

    // Case A: Negative coordinate (cy = -168) even after ancestor scroll -> must NOT call Input.dispatchMouseEvent
    const mouseCallsA: unknown[] = [];
    const domFallbackCallsA: string[] = [];
    vi.spyOn(debuggerManager, 'sendCommand').mockImplementation(
      async (_tabId: number, method: string, params?: Record<string, unknown>) => {
        if (method === 'Input.dispatchMouseEvent') {
          mouseCallsA.push(params);
          return {};
        }
        if (method === 'DOM.resolveNode') {
          return { object: { objectId: 'obj-neg-1' } };
        }
        if (method === 'DOM.getBoxModel') {
          // Still negative above sticky header
          return { model: { border: [180, -180, 260, -180, 260, -156, 180, -156] } };
        }
        if (method === 'Runtime.callFunctionOn') {
          const decl = String(params?.functionDeclaration ?? '');
          if (decl.includes('this.click()')) {
            domFallbackCallsA.push(decl);
            return { result: { value: true } };
          }
          return { result: { value: undefined } };
        }
        return {};
      }
    );

    const negEl: SpatialElement = {
      refId: 7,
      backendNodeId: 707,
      role: 'btn',
      label: 'Go to activity',
      parentContext: 'Module 3 · Not started',
      flags: ['pri'],
      zone: 'MAIN',
      rect: { x: 180, y: -180, w: 80, h: 24, cx: 220, cy: -168 },
      paintOrder: 10,
    };

    const resA = await executeMacroBatch({
      tabId: 55,
      steps: [{ action: 'click', ref_id: 7 }],
      snapshot: makeSnapshot(negEl),
      mode: 'turbo',
      profile: DEFAULT_PROFILE_VAULT,
      signal: new AbortController().signal,
    });

    expect(resA.success).toBe(true);
    expect(resA.outcomes[0].clickFallbackUsed).toBe(true);
    expect(mouseCallsA).toHaveLength(0);
    expect(domFallbackCallsA).toHaveLength(1);

    // Case B: Inside viewport (640, 40) but occluded by a sticky header -> must use DOM .click() fallback
    vi.restoreAllMocks();
    const mouseCallsB: unknown[] = [];
    const domFallbackCallsB: string[] = [];
    vi.spyOn(debuggerManager, 'sendCommand').mockImplementation(
      async (_tabId: number, method: string, params?: Record<string, unknown>) => {
        if (method === 'Input.dispatchMouseEvent') {
          mouseCallsB.push(params);
          return {};
        }
        if (method === 'DOM.resolveNode') {
          return { object: { objectId: 'obj-occ-2' } };
        }
        if (method === 'DOM.getBoxModel') {
          return { model: { border: [600, 28, 680, 28, 680, 52, 600, 52] } };
        }
        if (method === 'Runtime.callFunctionOn') {
          const decl = String(params?.functionDeclaration ?? '');
          if (decl.includes('document.elementFromPoint')) {
            return { result: { value: { occluded: true } } };
          }
          if (decl.includes('this.click()')) {
            domFallbackCallsB.push(decl);
            return { result: { value: true } };
          }
          return { result: { value: undefined } };
        }
        return {};
      }
    );

    const occEl: SpatialElement = {
      refId: 8,
      backendNodeId: 808,
      role: 'btn',
      label: 'Continue',
      flags: ['pri'],
      zone: 'MAIN',
      rect: { x: 600, y: 28, w: 80, h: 24, cx: 640, cy: 40 },
      paintOrder: 12,
    };

    const resB = await executeMacroBatch({
      tabId: 55,
      steps: [{ action: 'click', ref_id: 8 }],
      snapshot: makeSnapshot(occEl),
      mode: 'turbo',
      profile: DEFAULT_PROFILE_VAULT,
      signal: new AbortController().signal,
    });

    expect(resB.success).toBe(true);
    expect(resB.outcomes[0].clickFallbackUsed).toBe(true);
    expect(mouseCallsB).toHaveLength(0);
    expect(domFallbackCallsB).toHaveLength(1);
  });
});
