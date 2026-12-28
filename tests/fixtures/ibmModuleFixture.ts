import type {
  FindOnPageMatch,
  PageOutlineItem,
  PageSignature,
  ScrollContainerInfo,
  SiteArchetype,
  SpatialElement,
  SpatialSnapshot,
} from '../../src/shared/types';

export const IBM_SHELL_URL = 'https://alm.ibm.com/ibm-skillsbuildadult/training';
export const IBM_IFRAME_URL = 'https://rise.articulate.com/share/ibm-ai-fundamentals/index.html';
export const IBM_IFRAME_OFFSET = { x: 240, y: 60, w: 1040, h: 740 } as const;
export const IBM_CHECKED_OUT_LABEL = 'I\u2019ve checked it out!'; // Curly apostrophe U+2019

export interface IbmClickDispatchInput {
  cx: number;
  cy: number;
  isTrusted: boolean;
}

export interface IbmClickDispatchResult {
  hitTarget: 'active_button' | 'quiz_option_1' | 'quiz_option_2' | 'submit_quiz' | 'none';
  advanced: boolean;
  ignoredUntrusted: boolean;
  currentPage: number;
  quizSubmitted: boolean;
}

export interface IbmSimulatorState {
  currentPage: number;
  totalPages: number;
  completedPages: number;
  scrollTop: number;
  maxScrollTop: number;
  activeHeading: string;
  url: string;
  quizAnswers: [boolean, boolean];
  quizSubmitted: boolean;
  mutationCount: number;
}

const LESSON_TITLES = [
  'Lesson 1: What Is Artificial Intelligence?',
  'Lesson 2: Machine Learning Foundations',
  'Lesson 3: Supervised vs. Unsupervised Learning',
  'Lesson 4: Neural Networks Overview',
  'Lesson 5: Natural Language Processing',
  'Lesson 6: Computer Vision Basics',
  'Lesson 7: Generative AI & Foundation Models',
  'Lesson 8: Prompt Engineering Essentials',
  'Lesson 9: AI Ethics & Bias Mitigation',
  'Lesson 10: Deploying Responsible AI',
  'Final Quiz: AI Fundamentals Knowledge Check',
];

/**
 * Stateful replica of the IBM SkillsBuild / Articulate Rise 360 module:
 * - Outer shell hosting cross-origin iframe `pfplayer_frame` (frameIndex: 1, offset x: 240, y: 60).
 * - Inner scrollable lesson pane `S2` (scrollHeight: 2400, clientHeight: 740, maxScrollTop: 1660).
 * - 10 lesson pages + 1 final Quiz page (page 11, 2 radio questions + "Submit Quiz").
 * - On each lesson page, 5 buttons labeled "I’ve checked it out!" (curly U+2019):
 *   3 hidden (display:none), 1 completed/disabled, and 1 active enabled button at document y=2160
 *   (frame-local cy=520 after scrolling S2 to bottom).
 * - `isTrusted`-guarded click handler: synthetic .click() (`isTrusted: false`) is ignored.
 */
export class IbmModuleSimulator {
  private currentPage = 1;
  private completedPages = 0;
  private scrollTop = 0;
  private readonly scrollHeight = 2400;
  private readonly clientHeight = 740;
  private readonly maxScrollTop = 1660;
  private mutationCount = 0;
  private quizAnswers: [boolean, boolean] = [false, false];
  private quizSubmitted = false;
  private activeElementTag = 'BODY';
  private forceNoEffectOnNextClick = false;

  public getState(): IbmSimulatorState {
    return {
      currentPage: this.currentPage,
      totalPages: LESSON_TITLES.length,
      completedPages: this.completedPages,
      scrollTop: this.scrollTop,
      maxScrollTop: this.maxScrollTop,
      activeHeading: this.getActiveHeading(),
      url: this.getUrl(),
      quizAnswers: [...this.quizAnswers] as [boolean, boolean],
      quizSubmitted: this.quizSubmitted,
      mutationCount: this.mutationCount,
    };
  }

  public getUrl(): string {
    return `${IBM_SHELL_URL}#page-${this.currentPage}`;
  }

  public getActiveHeading(): string {
    return LESSON_TITLES[this.currentPage - 1] ?? 'Module Complete';
  }

  public isQuizPage(): boolean {
    return this.currentPage === 11 && !this.quizSubmitted;
  }

  /** Test helper to simulate a stuck/dead button that produces no_change */
  public setForceNoEffect(enabled: boolean): void {
    this.forceNoEffectOnNextClick = enabled;
  }

  public scrollPane(
    paneId: string,
    position: 'top' | 'middle' | 'bottom' | 'next_page' | 'prev_page'
  ): {
    movedPx: number;
    scrollTop: number;
    maxScrollTop: number;
    boundaryReached?: 'top' | 'bottom';
  } {
    if (paneId !== 'S2' && paneId !== 'active') {
      return {
        movedPx: 0,
        scrollTop: this.scrollTop,
        maxScrollTop: this.maxScrollTop,
      };
    }

    const prev = this.scrollTop;
    let next = prev;
    switch (position) {
      case 'top':
        next = 0;
        break;
      case 'middle':
        next = Math.round(this.maxScrollTop / 2);
        break;
      case 'bottom':
        next = this.maxScrollTop;
        break;
      case 'next_page':
        next = Math.min(this.maxScrollTop, prev + Math.round(this.clientHeight * 0.85));
        break;
      case 'prev_page':
        next = Math.max(0, prev - Math.round(this.clientHeight * 0.85));
        break;
    }

    this.scrollTop = next;
    const movedPx = next - prev;
    if (movedPx !== 0) {
      this.mutationCount++;
    }
    const boundaryReached =
      next >= this.maxScrollTop ? 'bottom' : next <= 0 ? 'top' : undefined;

    return {
      movedPx,
      scrollTop: this.scrollTop,
      maxScrollTop: this.maxScrollTop,
      boundaryReached,
    };
  }

  /**
   * Computes the active "I’ve checked it out!" button rect in frame-local and top-level coords.
   * Document y=2160, h=40 -> when scrollTop=1660, frame-local y=500, cy=520, top-level cy=580.
   */
  public getActiveButtonRects(): {
    docY: number;
    frameRect: { x: number; y: number; w: number; h: number; cx: number; cy: number };
    topViewportRect: { x: number; y: number; w: number; h: number; cx: number; cy: number };
    inViewport: boolean;
  } {
    const docY = 2160;
    const w = 220;
    const h = 40;
    const frameX = 410;
    const frameY = docY - this.scrollTop;
    const frameCx = frameX + w / 2; // 520
    const frameCy = frameY + h / 2; // 520 when scrollTop === 1660

    const topX = IBM_IFRAME_OFFSET.x + frameX; // 650
    const topY = IBM_IFRAME_OFFSET.y + frameY; // 560 when scrollTop === 1660
    const topCx = Math.round(topX + w / 2); // 760
    const topCy = Math.round(topY + h / 2); // 580

    const inViewport =
      frameCy >= 0 &&
      frameCy <= this.clientHeight &&
      topCy >= IBM_IFRAME_OFFSET.y &&
      topCy <= IBM_IFRAME_OFFSET.y + IBM_IFRAME_OFFSET.h;

    return {
      docY,
      frameRect: { x: frameX, y: frameY, w, h, cx: Math.round(frameCx), cy: Math.round(frameCy) },
      topViewportRect: { x: topX, y: topY, w, h, cx: topCx, cy: topCy },
      inViewport,
    };
  }

  /**
   * Returns all 5 raw "I’ve checked it out!" matches on a lesson page:
   * - 3 hidden (display:none from previous/collapsed pages)
   * - 1 completed/disabled
   * - 1 active enabled button at bottom of pane S2 (visible if scrolled, offscreen if not)
   */
  public getRawFindMatches(): FindOnPageMatch[] {
    if (this.currentPage > 10) {
      return [];
    }

    const active = this.getActiveButtonRects();
    const activeVisibility = active.inViewport ? 'visible' : 'offscreen';

    return [
      {
        refId: 901,
        text: IBM_CHECKED_OUT_LABEL,
        snippet: 'Lesson 1 (archived) — I\u2019ve checked it out!',
        y: -420,
        frameId: 'frame-1',
        frameIndex: 1,
        paneId: 'S2',
        visibility: 'hidden',
        inViewport: false,
        distanceFromActive: 2580,
        isDisabled: false,
        isCompleted: true,
      },
      {
        refId: 902,
        text: IBM_CHECKED_OUT_LABEL,
        snippet: 'Lesson 2 (collapsed) — I\u2019ve checked it out!',
        y: -210,
        frameId: 'frame-1',
        frameIndex: 1,
        paneId: 'S2',
        visibility: 'hidden',
        inViewport: false,
        distanceFromActive: 2370,
        isDisabled: false,
        isCompleted: true,
      },
      {
        refId: 903,
        text: IBM_CHECKED_OUT_LABEL,
        snippet: 'Previous block (completed) — I\u2019ve checked it out!',
        y: 340,
        frameId: 'frame-1',
        frameIndex: 1,
        paneId: 'S2',
        visibility: 'disabled',
        inViewport: this.scrollTop < 360,
        distanceFromActive: 1820,
        isDisabled: true,
        isCompleted: true,
      },
      {
        refId: 904,
        text: IBM_CHECKED_OUT_LABEL,
        snippet: 'Future lesson (hidden) — I\u2019ve checked it out!',
        y: 3100,
        frameId: 'frame-1',
        frameIndex: 1,
        paneId: 'S2',
        visibility: 'hidden',
        inViewport: false,
        distanceFromActive: 940,
        isDisabled: false,
        isCompleted: false,
      },
      {
        refId: 100 + this.currentPage,
        text: IBM_CHECKED_OUT_LABEL,
        snippet: `${this.getActiveHeading()} — ${IBM_CHECKED_OUT_LABEL}`,
        y: active.topViewportRect.cy,
        frameId: 'frame-1',
        frameIndex: 1,
        paneId: 'S2',
        visibility: activeVisibility,
        inViewport: active.inViewport,
        distanceFromActive: 0,
        isDisabled: false,
        isCompleted: false,
      },
    ];
  }

  /**
   * Simulates a click dispatched into the page.
   * `isTrusted: false` (synthetic DOM .click()) is explicitly IGNORED by the Rise 360 handler!
   */
  public dispatchClick(input: IbmClickDispatchInput): IbmClickDispatchResult {
    const { cx, cy, isTrusted } = input;

    if (this.currentPage <= 10) {
      const active = this.getActiveButtonRects();
      const r = active.topViewportRect;
      const hitsActive =
        active.inViewport &&
        cx >= r.x &&
        cx <= r.x + r.w &&
        cy >= r.y &&
        cy <= r.y + r.h;

      if (!hitsActive) {
        return {
          hitTarget: 'none',
          advanced: false,
          ignoredUntrusted: false,
          currentPage: this.currentPage,
          quizSubmitted: this.quizSubmitted,
        };
      }

      if (!isTrusted) {
        return {
          hitTarget: 'active_button',
          advanced: false,
          ignoredUntrusted: true,
          currentPage: this.currentPage,
          quizSubmitted: this.quizSubmitted,
        };
      }

      if (this.forceNoEffectOnNextClick) {
        return {
          hitTarget: 'active_button',
          advanced: false,
          ignoredUntrusted: false,
          currentPage: this.currentPage,
          quizSubmitted: this.quizSubmitted,
        };
      }

      this.completedPages++;
      this.currentPage++;
      this.scrollTop = 0;
      this.mutationCount++;
      this.activeElementTag = 'BUTTON';

      return {
        hitTarget: 'active_button',
        advanced: true,
        ignoredUntrusted: false,
        currentPage: this.currentPage,
        quizSubmitted: this.quizSubmitted,
      };
    }

    // Page 11: Final Quiz
    if (!isTrusted) {
      return {
        hitTarget: 'none',
        advanced: false,
        ignoredUntrusted: true,
        currentPage: this.currentPage,
        quizSubmitted: this.quizSubmitted,
      };
    }

    // Quiz radio Q1 at top-level (500, 320), Q2 at (500, 440), Submit Quiz at (560, 560)
    if (cx >= 380 && cx <= 720 && cy >= 300 && cy <= 340) {
      this.quizAnswers[0] = true;
      this.mutationCount++;
      this.activeElementTag = 'INPUT';
      return {
        hitTarget: 'quiz_option_1',
        advanced: false,
        ignoredUntrusted: false,
        currentPage: this.currentPage,
        quizSubmitted: this.quizSubmitted,
      };
    }

    if (cx >= 380 && cx <= 720 && cy >= 420 && cy <= 460) {
      this.quizAnswers[1] = true;
      this.mutationCount++;
      this.activeElementTag = 'INPUT';
      return {
        hitTarget: 'quiz_option_2',
        advanced: false,
        ignoredUntrusted: false,
        currentPage: this.currentPage,
        quizSubmitted: this.quizSubmitted,
      };
    }

    if (cx >= 460 && cx <= 660 && cy >= 540 && cy <= 584) {
      if (this.quizAnswers[0] && this.quizAnswers[1]) {
        this.quizSubmitted = true;
        this.mutationCount++;
        this.activeElementTag = 'BUTTON';
        return {
          hitTarget: 'submit_quiz',
          advanced: true,
          ignoredUntrusted: false,
          currentPage: this.currentPage,
          quizSubmitted: true,
        };
      }
    }

    return {
      hitTarget: 'none',
      advanced: false,
      ignoredUntrusted: false,
      currentPage: this.currentPage,
      quizSubmitted: this.quizSubmitted,
    };
  }

  public getPageSignature(): PageSignature {
    return {
      url: this.getUrl(),
      activeHeading: this.getActiveHeading(),
      scrollHeight: this.scrollHeight,
      scrollTop: this.scrollTop,
      targetStateHash: `p${this.currentPage}:c${this.completedPages}:q${this.quizSubmitted ? 1 : 0}:a${this.quizAnswers.map(Number).join('')}`,
      mutationCount: this.mutationCount,
      activeElementTag: this.activeElementTag,
    };
  }

  public getSnapshot(snapshotId = `snap-p${this.currentPage}`): SpatialSnapshot {
    const active = this.getActiveButtonRects();
    const elements: SpatialElement[] = [];

    // Left sidebar lesson navigation links inside pfplayer_frame
    for (let i = 1; i <= 3; i++) {
      elements.push({
        refId: i,
        backendNodeId: 2_100_000 + i,
        frameId: 'frame-1',
        frameIndex: 1,
        role: 'link',
        label: LESSON_TITLES[i - 1],
        flags: i === this.currentPage ? ['sel'] : [],
        zone: 'LEFT-LIST',
        rect: { x: 250, y: 100 + i * 38, w: 200, h: 32, cx: 350, cy: 116 + i * 38 },
        paintOrder: i,
      });
    }

    if (this.currentPage <= 10) {
      // Active button only visible in snapshot when S2 is scrolled near bottom
      if (active.inViewport) {
        elements.push({
          refId: 100 + this.currentPage,
          backendNodeId: 2_200_000 + this.currentPage,
          frameId: 'frame-1',
          frameIndex: 1,
          parentContext: `${this.getActiveHeading()} · Active`,
          scrollContainerId: 'S2',
          role: 'btn',
          label: IBM_CHECKED_OUT_LABEL,
          flags: ['pri'],
          zone: 'MAIN',
          rect: active.topViewportRect,
          paintOrder: 50,
        });
      }
    } else {
      // Quiz page (page 11)
      elements.push(
        {
          refId: 301,
          backendNodeId: 2_300_301,
          frameId: 'frame-1',
          frameIndex: 1,
          parentContext: 'Q1: Which learning paradigm uses labeled data?',
          scrollContainerId: 'S2',
          role: 'radio',
          label: 'Supervised learning',
          flags: this.quizAnswers[0] ? ['chk'] : [],
          zone: 'MAIN',
          rect: { x: 380, y: 300, w: 340, h: 40, cx: 550, cy: 320 },
          paintOrder: 51,
        },
        {
          refId: 302,
          backendNodeId: 2_300_302,
          frameId: 'frame-1',
          frameIndex: 1,
          parentContext: 'Q2: What reduces bias in AI datasets?',
          scrollContainerId: 'S2',
          role: 'radio',
          label: 'Diverse representative training data',
          flags: this.quizAnswers[1] ? ['chk'] : [],
          zone: 'MAIN',
          rect: { x: 380, y: 420, w: 340, h: 40, cx: 550, cy: 440 },
          paintOrder: 52,
        },
        {
          refId: 303,
          backendNodeId: 2_300_303,
          frameId: 'frame-1',
          frameIndex: 1,
          parentContext: 'Final Quiz',
          scrollContainerId: 'S2',
          role: 'btn',
          label: 'Submit Quiz',
          flags: ['pri'],
          zone: 'MAIN',
          rect: { x: 460, y: 540, w: 200, h: 44, cx: 560, cy: 562 },
          paintOrder: 53,
          isIrreversibleHint: true,
        }
      );
    }

    const outline: PageOutlineItem[] = LESSON_TITLES.map((text, idx) => ({
      level: idx === this.currentPage - 1 ? 1 : 2,
      text,
      y: 120 + idx * 44,
      statusHint: idx + 1 < this.currentPage ? 'Completed' : idx + 1 === this.currentPage ? 'In progress' : 'Not started',
    }));

    const scrollContainers: ScrollContainerInfo[] = [
      {
        paneId: 'S2',
        tag: 'div',
        selectorHint: '#pfplayer_frame .lesson-scroll-pane',
        frameId: 'frame-1',
        rect: {
          cx: IBM_IFRAME_OFFSET.x + IBM_IFRAME_OFFSET.w / 2,
          cy: IBM_IFRAME_OFFSET.y + IBM_IFRAME_OFFSET.h / 2,
          w: IBM_IFRAME_OFFSET.w,
          h: IBM_IFRAME_OFFSET.h,
        },
        scrollTop: this.scrollTop,
        scrollHeight: this.scrollHeight,
        clientHeight: this.clientHeight,
        maxScrollTop: this.maxScrollTop,
        scrollPercent: Math.round((this.scrollTop / this.maxScrollTop) * 100),
      },
    ];

    const viewportText = this.isQuizPage()
      ? 'Final Quiz: AI Fundamentals Knowledge Check. Answer both multiple-choice questions and click Submit Quiz.'
      : `${this.getActiveHeading()}. Read the lesson content and click "${IBM_CHECKED_OUT_LABEL}" at the bottom to continue.`;

    return {
      snapshotId,
      tabId: 42,
      url: this.getUrl(),
      title: 'IBM SkillsBuild — AI Fundamentals',
      capturedAt: Date.now(),
      viewport: {
        clientWidth: 1280,
        clientHeight: 800,
        scrollX: 0,
        scrollY: 0,
        contentWidth: 1280,
        contentHeight: 800,
        scale: 1,
      },
      hasActiveModal: false,
      elements,
      outline,
      scrollContainers,
      viewportText,
      zoneBounds: {},
      wireText: `<PAGE_STATE url="${this.getUrl()}">\n${viewportText}\n</PAGE_STATE>`,
      estimatedTokens: 280,
      wasTruncated: false,
    };
  }
}

export function createIbmModuleFixture(): IbmModuleSimulator {
  return new IbmModuleSimulator();
}

// ============================================================================
// Lightweight Site Archetype Fixtures (for Adaptive Site Detection tests)
// ============================================================================

function makeBaseSnapshot(overrides: Partial<SpatialSnapshot>): SpatialSnapshot {
  return {
    snapshotId: 'snap-archetype',
    tabId: 1,
    url: 'https://example.com',
    title: 'Example',
    capturedAt: Date.now(),
    viewport: {
      clientWidth: 1280,
      clientHeight: 800,
      scrollX: 0,
      scrollY: 0,
      contentWidth: 1280,
      contentHeight: 2000,
      scale: 1,
    },
    hasActiveModal: false,
    elements: [],
    outline: [],
    scrollContainers: [],
    viewportText: '',
    zoneBounds: {},
    wireText: '<PAGE_STATE></PAGE_STATE>',
    estimatedTokens: 150,
    wasTruncated: false,
    ...overrides,
  };
}

export const ARCHETYPE_FIXTURES: Record<Exclude<SiteArchetype, 'general'>, SpatialSnapshot> = {
  lms_course: createIbmModuleFixture().getSnapshot('snap-lms'),

  form: makeBaseSnapshot({
    url: 'https://boards.greenhouse.io/acme/jobs/12345#app',
    title: 'Apply for Frontend Engineer — Acme Corp',
    viewportText: 'Submit your application. Fill in required personal details and upload your resume.',
    elements: [
      { refId: 1, backendNodeId: 101, role: 'input', label: 'First Name', flags: ['req'], zone: 'MAIN', rect: { x: 200, y: 140, w: 300, h: 36, cx: 350, cy: 158 }, paintOrder: 1 },
      { refId: 2, backendNodeId: 102, role: 'input', label: 'Last Name', flags: ['req'], zone: 'MAIN', rect: { x: 200, y: 190, w: 300, h: 36, cx: 350, cy: 208 }, paintOrder: 2 },
      { refId: 3, backendNodeId: 103, role: 'input', label: 'Email', flags: ['req'], zone: 'MAIN', rect: { x: 200, y: 240, w: 300, h: 36, cx: 350, cy: 258 }, paintOrder: 3 },
      { refId: 4, backendNodeId: 104, role: 'input', label: 'Phone', flags: [], zone: 'MAIN', rect: { x: 200, y: 290, w: 300, h: 36, cx: 350, cy: 308 }, paintOrder: 4 },
      { refId: 5, backendNodeId: 105, role: 'file', label: 'Resume / CV', flags: ['req'], zone: 'MAIN', rect: { x: 200, y: 340, w: 300, h: 36, cx: 350, cy: 358 }, paintOrder: 5 },
      { refId: 6, backendNodeId: 106, role: 'select', label: 'Work Authorization', flags: ['req'], zone: 'MAIN', rect: { x: 200, y: 390, w: 300, h: 36, cx: 350, cy: 408 }, paintOrder: 6 },
      { refId: 7, backendNodeId: 107, role: 'textarea', label: 'Cover Letter', flags: [], zone: 'MAIN', rect: { x: 200, y: 440, w: 300, h: 90, cx: 350, cy: 485 }, paintOrder: 7 },
      { refId: 8, backendNodeId: 108, role: 'btn', label: 'Submit Application', flags: ['pri'], zone: 'MAIN', rect: { x: 200, y: 550, w: 180, h: 42, cx: 290, cy: 571 }, paintOrder: 8, isIrreversibleHint: true },
    ],
  }),

  job_board: makeBaseSnapshot({
    url: 'https://www.linkedin.com/jobs/search/?keywords=typescript',
    title: 'TypeScript Engineer Jobs | LinkedIn',
    viewportText: '1,240 results for TypeScript Engineer. Easy Apply available on selected roles.',
    elements: [
      { refId: 1, backendNodeId: 201, role: 'search', label: 'Search jobs', flags: [], zone: 'HEADER', rect: { x: 160, y: 16, w: 320, h: 36, cx: 320, cy: 34 }, paintOrder: 1 },
      { refId: 2, backendNodeId: 202, role: 'card', label: 'Senior TypeScript Engineer — Acme', parentContext: 'Remote · $150k', flags: ['sel'], zone: 'LEFT-LIST', rect: { x: 40, y: 100, w: 360, h: 90, cx: 220, cy: 145 }, paintOrder: 2 },
      { refId: 3, backendNodeId: 203, role: 'card', label: 'Staff Frontend Engineer — Globex', parentContext: 'Hybrid · $175k', flags: [], zone: 'LEFT-LIST', rect: { x: 40, y: 200, w: 360, h: 90, cx: 220, cy: 245 }, paintOrder: 3 },
      { refId: 4, backendNodeId: 204, role: 'card', label: 'Full Stack Developer — Initech', parentContext: 'Remote · $140k', flags: [], zone: 'LEFT-LIST', rect: { x: 40, y: 300, w: 360, h: 90, cx: 220, cy: 345 }, paintOrder: 4 },
      { refId: 5, backendNodeId: 205, role: 'btn', label: 'Easy Apply', flags: ['pri'], zone: 'MAIN', rect: { x: 480, y: 180, w: 140, h: 40, cx: 550, cy: 200 }, paintOrder: 5 },
      { refId: 6, backendNodeId: 206, role: 'btn', label: 'Save', flags: [], zone: 'MAIN', rect: { x: 640, y: 180, w: 100, h: 40, cx: 690, cy: 200 }, paintOrder: 6 },
    ],
  }),

  spa_feed: makeBaseSnapshot({
    url: 'https://x.com/home',
    title: 'Home / X',
    viewportText: 'For you · Following. Latest posts from your feed. Like, repost, or reply.',
    viewport: {
      clientWidth: 1280,
      clientHeight: 800,
      scrollX: 0,
      scrollY: 1200,
      contentWidth: 1280,
      contentHeight: 9600,
      scale: 1,
    },
    elements: [
      { refId: 1, backendNodeId: 301, role: 'tab', label: 'For you', flags: ['sel'], zone: 'HEADER', rect: { x: 380, y: 12, w: 120, h: 36, cx: 440, cy: 30 }, paintOrder: 1 },
      { refId: 2, backendNodeId: 302, role: 'tab', label: 'Following', flags: [], zone: 'HEADER', rect: { x: 520, y: 12, w: 120, h: 36, cx: 580, cy: 30 }, paintOrder: 2 },
      { refId: 3, backendNodeId: 303, role: 'btn', label: 'Like', parentContext: '@dev_news · 2m', flags: [], zone: 'MAIN', rect: { x: 420, y: 260, w: 60, h: 28, cx: 450, cy: 274 }, paintOrder: 3 },
      { refId: 4, backendNodeId: 304, role: 'btn', label: 'Repost', parentContext: '@dev_news · 2m', flags: [], zone: 'MAIN', rect: { x: 500, y: 260, w: 60, h: 28, cx: 530, cy: 274 }, paintOrder: 4 },
      { refId: 5, backendNodeId: 305, role: 'btn', label: 'Like', parentContext: '@ai_weekly · 8m', flags: [], zone: 'MAIN', rect: { x: 420, y: 520, w: 60, h: 28, cx: 450, cy: 534 }, paintOrder: 5 },
      { refId: 6, backendNodeId: 306, role: 'btn', label: 'Repost', parentContext: '@ai_weekly · 8m', flags: [], zone: 'MAIN', rect: { x: 500, y: 520, w: 60, h: 28, cx: 530, cy: 534 }, paintOrder: 6 },
    ],
  }),

  article_docs: makeBaseSnapshot({
    url: 'https://developer.chrome.com/docs/extensions/reference/api/debugger',
    title: 'chrome.debugger | Chrome Extensions Documentation',
    viewportText:
      'The chrome.debugger API serves as an alternate transport for Chrome remote debugging protocol. Use chrome.debugger to attach to one or more tabs to instrument network interaction, debug JavaScript, mutate the DOM and CSS, and more.',
    viewport: {
      clientWidth: 1280,
      clientHeight: 800,
      scrollX: 0,
      scrollY: 0,
      contentWidth: 1280,
      contentHeight: 5400,
      scale: 1,
    },
    outline: [
      { level: 1, text: 'chrome.debugger', y: 80 },
      { level: 2, text: 'Overview', y: 240 },
      { level: 2, text: 'Manifest', y: 620 },
      { level: 2, text: 'Types', y: 1200 },
      { level: 2, text: 'Methods', y: 2100 },
      { level: 3, text: 'attach()', y: 2300 },
      { level: 3, text: 'sendCommand()', y: 3100 },
    ],
    elements: [
      { refId: 1, backendNodeId: 401, role: 'h1', label: 'chrome.debugger', flags: [], zone: 'MAIN', rect: { x: 300, y: 80, w: 500, h: 40, cx: 550, cy: 100 }, paintOrder: 1 },
      { refId: 2, backendNodeId: 402, role: 'link', label: 'Overview', flags: [], zone: 'SIDEBAR', rect: { x: 960, y: 140, w: 180, h: 24, cx: 1050, cy: 152 }, paintOrder: 2 },
      { refId: 3, backendNodeId: 403, role: 'link', label: 'Methods', flags: [], zone: 'SIDEBAR', rect: { x: 960, y: 176, w: 180, h: 24, cx: 1050, cy: 188 }, paintOrder: 3 },
    ],
  }),
};
