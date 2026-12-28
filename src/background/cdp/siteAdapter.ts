import type {
  SiteAdaptationProfile,
  SiteArchetype,
  SpatialSnapshot,
} from '../../shared/types';

const LMS_URL_OR_TEXT_RE =
  /\b(skillsbuild|articulate|rise|coursera|udemy|edx|canvas|blackboard|moodle|scorm|lms|training|lesson\s*\d|module\s*\d|knowledge\s*check|course|checked\s*it\s*out)\b/i;

const JOB_BOARD_RE =
  /\b(linkedin\.com\/jobs|indeed\.com|glassdoor|ziprecruiter|wellfound|easy\s*apply|search\s*jobs|job\s*board|careers|open\s*roles)\b/i;

const SPA_FEED_RE =
  /\b(x\.com\/|twitter\.com|reddit\.com|threads\.net|bsky\.app|instagram\.com|facebook\.com|for\s*you|following|repost|retweet|upvote|timeline|feed)\b/i;

const DOCS_URL_OR_TITLE_RE =
  /\b(\/docs\/|documentation|reference|developer\.|mdn|wikipedia|wiki|guide|tutorial|manual|specification|changelog|blog|article)\b/i;

const FEED_ACTION_RE = /^(like|repost|retweet|reply|share|upvote|downvote|bookmark|comment|follow)$/i;

/**
 * Classifies a SpatialSnapshot into a website archetype so the agent can adapt its
 * execution strategy (e.g. local routines for LMS courses, macro batches for forms).
 */
export function classifySiteArchetype(snapshot: SpatialSnapshot): SiteAdaptationProfile {
  const url = snapshot.url || '';
  const title = snapshot.title || '';
  const prose = snapshot.viewportText || '';
  const elements = snapshot.elements ?? [];
  const outline = snapshot.outline ?? [];
  const scrollContainers = snapshot.scrollContainers ?? [];

  const combinedText = `${url} ${title} ${prose} ${outline.map((o) => o.text).join(' ')}`;

  const hasContentIframe =
    elements.some((el) => (typeof el.frameIndex === 'number' && el.frameIndex > 0) || Boolean(el.frameId)) ||
    scrollContainers.some((sc) => Boolean(sc.frameId));

  const primaryScrollPaneId =
    scrollContainers.length > 0
      ? scrollContainers
          .slice()
          .sort((a, b) => b.maxScrollTop - a.maxScrollTop || b.scrollHeight - a.scrollHeight)[0]
          .paneId
      : undefined;

  // Count structural signals
  const formInputCount = elements.filter(
    (el) =>
      el.role === 'input' ||
      el.role === 'textarea' ||
      el.role === 'select' ||
      el.role === 'combobox' ||
      el.role === 'file'
  ).length;
  const requiredCount = elements.filter((el) => el.flags.includes('req')).length;
  const hasSubmitCta = elements.some(
    (el) =>
      el.role === 'btn' &&
      (el.isIrreversibleHint || /\b(submit|apply|register|sign\s*up|checkout|send)\b/i.test(el.label))
  );

  const cardCount = elements.filter((el) => el.role === 'card').length;
  const leftListCount = elements.filter((el) => el.zone === 'LEFT-LIST').length;
  const hasEasyApply = elements.some((el) => /easy\s*apply/i.test(el.label));

  const feedActionCount = elements.filter(
    (el) => el.role === 'btn' && FEED_ACTION_RE.test(el.label.trim())
  ).length;
  const hasFeedTabs = elements.some(
    (el) => el.role === 'tab' && /^(for\s*you|following|latest|top|hot|new)$/i.test(el.label.trim())
  );

  const outlineLessonHints = outline.filter(
    (o) => /\b(lesson|module|unit|chapter|quiz)\b/i.test(o.text) || Boolean(o.statusHint)
  ).length;

  const isTallScrollable =
    snapshot.viewport.contentHeight >= snapshot.viewport.clientHeight * 3;

  // Score each archetype in [0, 1]
  const scores: Record<Exclude<SiteArchetype, 'general'>, number> = {
    lms_course: 0,
    form: 0,
    job_board: 0,
    spa_feed: 0,
    article_docs: 0,
  };

  // 1. LMS / Course
  if (LMS_URL_OR_TEXT_RE.test(combinedText)) scores.lms_course += 0.45;
  if (hasContentIframe) scores.lms_course += 0.25;
  if (outlineLessonHints >= 2) scores.lms_course += 0.25;
  if (primaryScrollPaneId) scores.lms_course += 0.1;

  // 2. Multi-field Form
  if (formInputCount >= 4) scores.form += 0.5;
  else if (formInputCount >= 2) scores.form += 0.3;
  if (requiredCount >= 2) scores.form += 0.25;
  if (hasSubmitCta) scores.form += 0.2;
  if (elements.some((el) => el.role === 'file')) scores.form += 0.15;

  // 3. Job Board
  if (JOB_BOARD_RE.test(combinedText)) scores.job_board += 0.45;
  if (cardCount >= 2 && leftListCount >= 2) scores.job_board += 0.3;
  if (hasEasyApply) scores.job_board += 0.25;
  if (elements.some((el) => el.role === 'search')) scores.job_board += 0.1;
  // Penalize job_board if this is actually the application form itself
  if (formInputCount >= 4) scores.job_board -= 0.35;

  // 4. SPA Feed
  if (SPA_FEED_RE.test(combinedText)) scores.spa_feed += 0.4;
  if (feedActionCount >= 2) scores.spa_feed += 0.35;
  if (hasFeedTabs) scores.spa_feed += 0.2;
  if (isTallScrollable && feedActionCount >= 1) scores.spa_feed += 0.1;

  // 5. Article / Docs
  if (DOCS_URL_OR_TITLE_RE.test(url) || DOCS_URL_OR_TITLE_RE.test(title)) {
    scores.article_docs += 0.45;
  }
  if (outline.length >= 4 && outlineLessonHints < 3) scores.article_docs += 0.3;
  if (prose.length >= 120 && formInputCount === 0 && feedActionCount === 0 && !hasContentIframe) {
    scores.article_docs += 0.2;
  }
  if (isTallScrollable && formInputCount === 0 && cardCount === 0 && !hasContentIframe) {
    scores.article_docs += 0.1;
  }

  // Pick highest scoring archetype
  let bestArchetype: Exclude<SiteArchetype, 'general'> | null = null;
  let bestScore = 0;

  (Object.keys(scores) as Array<Exclude<SiteArchetype, 'general'>>).forEach((arch) => {
    const val = Math.min(0.99, Math.max(0, scores[arch]));
    if (val > bestScore) {
      bestScore = val;
      bestArchetype = arch;
    }
  });

  if (!bestArchetype || bestScore < 0.6) {
    return {
      archetype: 'general',
      confidence: Number(Math.max(0.5, bestScore).toFixed(2)),
      hasContentIframe,
      primaryScrollPaneId,
      strategyHint: 'General page: batch safe actions in execute_macro and verify effects.',
    };
  }

  const hints: Record<Exclude<SiteArchetype, 'general'>, string> = {
    lms_course: hasContentIframe
      ? 'LMS/Course iframe detected: use run_routine to scroll pane & click continue button; hand off quizzes to Flash.'
      : 'LMS/Course module: use run_routine for repetitive lesson pages; hand off quizzes to Flash.',
    form: 'Multi-field form: batch fill/select/upload_file in execute_macro; pause before submit.',
    job_board: 'Job board list: pick cards in LEFT-LIST, use Easy Apply or batch form fields.',
    spa_feed: 'Infinite SPA feed: scroll incrementally and target items by text + context.',
    article_docs: 'Docs/Article page: use find_on_page or scroll_to headings and read_section.',
  };

  return {
    archetype: bestArchetype,
    confidence: Number(bestScore.toFixed(2)),
    hasContentIframe,
    primaryScrollPaneId,
    strategyHint: hints[bestArchetype],
  };
}
