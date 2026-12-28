import type { HandoffReason, HumanHandoffState, SpatialSnapshot } from '../../shared/types';
import { debuggerManager } from './debuggerManager';

const CAPTCHA_TEXT_RE =
  /\b(captcha|recaptcha|hcaptcha|turnstile|verify\s+you\s+are\s+human|i['’]?m\s+not\s+a\s+robot|security\s+check|cloudflare\s+challenge|bot\s+verification)\b/i;

const TWO_FACTOR_TEXT_RE =
  /\b(two-factor|2fa|verification\s+code|one-time\s+passcode|enter\s+otp|authenticator\s+app|security\s+code\s+sent)\b/i;

const LOGIN_WALL_URL_RE = /\/(login|signin|sign-in|auth|checkpoint|challenge)\b/i;
const CAPTCHA_IFRAME_RE = /recaptcha|hcaptcha|challenges\.cloudflare\.com|arkoselabs|funcaptcha/i;

export interface HumanBarrierDetection {
  detected: boolean;
  reason?: HandoffReason;
  message?: string;
}

/**
 * Pure, unit-testable detector operating on SpatialSnapshot + optional iframe URLs.
 * Never attempts to bypass or interact with CAPTCHAs, 2FA, or login walls.
 */
export function detectHumanBarrier(
  snapshot: SpatialSnapshot,
  iframeUrls: string[] = []
): HumanBarrierDetection {
  const domain = extractDomain(snapshot.url);

  // 1. Check iframe sources for known anti-bot challenges
  for (const src of iframeUrls) {
    if (CAPTCHA_IFRAME_RE.test(src)) {
      return {
        detected: true,
        reason: 'captcha',
        message: `Human verification (CAPTCHA) detected on ${domain}. Please complete it in the active tab, then resume Jumavoy.`,
      };
    }
  }

  // 2. Check page title & visible Spatial-DOM elements
  const combinedHead = `${snapshot.title} ${snapshot.wireText}`;
  if (CAPTCHA_TEXT_RE.test(combinedHead)) {
    return {
      detected: true,
      reason: 'captcha',
      message: `Human verification challenge detected on ${domain}. Please complete it in the active tab, then click Resume.`,
    };
  }

  // 3. Check for 2FA / OTP inputs
  const hasOtpInput = snapshot.elements.some(
    (el) =>
      (el.role === 'input' || el.role === 'alert' || el.role === 'h1' || el.role === 'h2') &&
      TWO_FACTOR_TEXT_RE.test(el.label)
  );
  if (hasOtpInput || TWO_FACTOR_TEXT_RE.test(snapshot.title)) {
    return {
      detected: true,
      reason: 'two_factor',
      message: `Two-factor authentication requested on ${domain}. Enter your verification code in the browser tab, then click Resume.`,
    };
  }

  // 4. Check for dedicated login wall (password field present on an auth route)
  const hasPasswordField = snapshot.elements.some((el) => el.isSensitive && /password/i.test(el.label));
  if (hasPasswordField && LOGIN_WALL_URL_RE.test(snapshot.url)) {
    return {
      detected: true,
      reason: 'login_required',
      message: `Sign-in required on ${domain}. Please log in manually in the active tab so Jumavoy never handles your password, then click Resume.`,
    };
  }

  return { detected: false };
}

/**
 * Live CDP helper that also inspects iframe `src` attributes on the active page.
 */
export async function detectHumanBarrierLive(
  tabId: number,
  snapshot: SpatialSnapshot
): Promise<HumanHandoffState | null> {
  let iframeUrls: string[] = [];
  try {
    const evalRes = await debuggerManager.sendCommand<{
      result?: { value?: string[] };
    }>(tabId, 'Runtime.evaluate', {
      expression: `(() => {
        const urls = [];
        document.querySelectorAll('iframe').forEach(f => {
          if (f.src) urls.push(f.src);
        });
        if (document.querySelector('.cf-turnstile, .g-recaptcha, .h-captcha, #challenge-running')) {
          urls.push('https://challenges.cloudflare.com/detected');
        }
        return urls;
      })()`,
      returnByValue: true,
    });
    if (Array.isArray(evalRes.result?.value)) {
      iframeUrls = evalRes.result.value;
    }
  } catch {
    // Non-fatal; rely on snapshot heuristics
  }

  const check = detectHumanBarrier(snapshot, iframeUrls);
  if (!check.detected || !check.reason || !check.message) {
    return null;
  }

  return {
    handoffId: `handoff-${Date.now()}`,
    reason: check.reason,
    domain: extractDomain(snapshot.url),
    tabId,
    message: check.message,
    detectedAt: Date.now(),
  };
}

export function extractDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return rawUrl || 'current page';
  }
}
