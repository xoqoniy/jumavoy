/**
 * Jumavoy — Hardened Red Warning Engine
 *
 * Runs strictly in Chrome Extension background code BEFORE any CDP action.
 * Enforced in EVERY execution mode (including Turbo) across all trigger vectors:
 * click, type (with or without press_enter), fill_form, select, press_key, navigate.
 */

import type {
  RedWarningCategory,
  RedWarningLevel,
  RedWarningPayload,
  SpatialElement,
} from '../../shared/types';
import { RED_WARNING_TIMEOUT_MS } from '../../shared/constants';
import {
  classifyPiiCategory,
  classifyPrivateField,
  redactPrivateValue,
  type PiiCategory,
  type PrivateFieldInput,
} from './privateFields';

export interface ScamSiteDetectionResult {
  isScam: boolean;
  reasons: string[];
}

export interface RedWarningTargetElement extends Partial<SpatialElement>, PrivateFieldInput {}

export interface RedWarningFormField {
  element?: RedWarningTargetElement;
  label?: string;
  value?: string;
}

export interface RedWarningEvalContext {
  tool: 'click' | 'type' | 'fill_form' | 'select' | 'navigate' | 'press_key';
  url: string;
  pageTitle?: string;
  pageText?: string;
  targetElement?: RedWarningTargetElement;
  formFields?: RedWarningFormField[];
  value?: string;
  /** True when type has press_enter: true or press_key is Enter */
  pressEnter?: boolean;
  hasForm?: boolean;
  hasCardOrIbanField?: boolean;
  /** Label of the active form's submit button, if any */
  formSubmitLabel?: string;
  /** Distinct PII categories already entered in the current form/session */
  sessionPiiCategories?: Set<PiiCategory> | PiiCategory[];
  /** User-configured scam/blocked domains */
  blockedDomains?: string[];
  actionDescription?: string;
}

export interface RedWarningEvaluation {
  action: 'allow' | 'refuse_private' | 'warn';
  warning?: RedWarningPayload;
  refusalReason?: string;
}

// ============================================================================
// Brand Look-Alike & Scam Detection
// ============================================================================

interface KnownBrand {
  name: string;
  officialDomains: string[];
}

const KNOWN_BRANDS: readonly KnownBrand[] = [
  { name: 'google', officialDomains: ['google.com', 'googleapis.com', 'googleusercontent.com', 'youtube.com', 'gmail.com'] },
  { name: 'paypal', officialDomains: ['paypal.com', 'paypal.me'] },
  { name: 'apple', officialDomains: ['apple.com', 'icloud.com'] },
  { name: 'microsoft', officialDomains: ['microsoft.com', 'live.com', 'outlook.com', 'office.com', 'microsoftonline.com'] },
  { name: 'amazon', officialDomains: ['amazon.com', 'amazon.co.uk', 'amazon.de', 'aws.amazon.com'] },
  { name: 'stripe', officialDomains: ['stripe.com'] },
  { name: 'meta', officialDomains: ['meta.com', 'facebook.com', 'instagram.com', 'whatsapp.com'] },
  { name: 'chase', officialDomains: ['chase.com', 'jpmorganchase.com'] },
  { name: 'otpbank', officialDomains: ['otpbank.hu', 'otpbank.uz', 'otpbank.ru'] },
];

const KNOWN_PAYMENT_PROVIDERS = [
  'stripe.com',
  'checkout.stripe.com',
  'paypal.com',
  'adyen.com',
  'barion.com',
  'secure.barion.com',
  'simplepay.hu',
  'payme.uz',
  'checkout.paycom.uz',
  'click.uz',
  'my.click.uz',
];

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const IPV6_RE = /^\[?[0-9a-f:]+\]?$/i;

const SCAM_PRESSURE_RE =
  /(you('ve| have)?\s+won|claim\s+your\s+prize|congratulations.*winner|free\s+(iphone|gift\s*card|crypto|bitcoin)|account\s+(has\s+been\s+)?(locked|suspended|compromised|limited|disabled)|verify\s+(your\s+)?(account|identity|wallet)\s+(immediately|now|within\s+\d+)|urgent\s+action\s+required|final\s+warning|will\s+be\s+permanently\s+(deleted|closed|suspended))/i;

// Multilingual Level 2 payment/money keywords (EN, HU, UZ, RU — Unicode-aware suffix matching)
const U_TAIL = '[a-z\\u00c0-\\u024f\\u0400-\\u04ff]*';
const U_BOUND_L = '(^|[^a-z\\u00c0-\\u024f\\u0400-\\u04ff])';
const U_BOUND_R = '([^a-z\\u00c0-\\u024f\\u0400-\\u04ff]|$)';

const PAYMENT_ACTION_RE = new RegExp(
  `${U_BOUND_L}(pay(\\s+now)?|payment|buy(\\s+now)?|purchase|order(\\s+now)?|place\\s+order|complete\\s+order|subscribe|subscription|donate|donation|transfer(\\s+money|\\s+funds)?|checkout|check\\s*out|confirm\\s+payment|complete\\s+payment|fizet${U_TAIL}|v[aá]s[aá]rl${U_TAIL}|megrendel${U_TAIL}|el[oő]fizet${U_TAIL}|utal${U_TAIL}|adom[aá]ny${U_TAIL}|to'?la${U_TAIL}|sotib\\s*ol${U_TAIL}|buyurtma${U_TAIL}|obuna${U_TAIL}|o'?tkaz${U_TAIL}|xarid${U_TAIL}|оплат${U_TAIL}|купи${U_TAIL}|заказ${U_TAIL}|подпис${U_TAIL}|перевест${U_TAIL}|перевод${U_TAIL}|пожертв${U_TAIL})${U_BOUND_R}`,
  'i'
);

const CHECKOUT_CONTEXT_RE =
  /(\/checkout|\/payment|\/pay\b|\/billing|\/order|\/kassa|\/fizetes|checkout|payment\s+method|billing\s+details|order\s+summary|total\s+due|оплата\s+заказа|to'lov)/i;

const GENERIC_SUBMIT_RE =
  /(^|[^a-z\u00c0-\u024f\u0400-\u04ff])(confirm|continue|submit|finish|complete|next|proceed|mehet|tov[aá]bb|meger[oő]s[ií]t|tasdiqla|davom|подтвердить|продолжить)([^a-z\u00c0-\u024f\u0400-\u04ff]|$)/i;

// Level 1 categories
const DELETE_SECURITY_RE = new RegExp(
  `${U_BOUND_L}(delete|remove|erase|deactivate|close\\s+account|delete\\s+account|change\\s+password|reset\\s+password|update\\s+password|two[- ]factor|2fa|security\\s+settings|authorize|grant\\s+access|allow\\s+app|allow\\s+access|connect\\s+app|revoke|t[oö]r[oö]l${U_TAIL}|jelsz[oó]\\s*m[oó]dos[ií]t${U_TAIL}|o'?chir${U_TAIL}|удалить|сменить\\s+пароль|разрешить\\s+доступ)${U_BOUND_R}`,
  'i'
);

const FILE_TRANSFER_RE = new RegExp(
  `${U_BOUND_L}(download|upload|attach\\s+file|choose\\s+file|select\\s+file|import\\s+file|export|let[oö]lt${U_TAIL}|felt[oö]lt${U_TAIL}|yuklab\\s*ol${U_TAIL}|fayl\\s*yukl${U_TAIL}|скачать|загрузить)${U_BOUND_R}`,
  'i'
);

const SEND_POST_PUBLISH_RE = new RegExp(
  `${U_BOUND_L}(send|post|publish|submit|reply|share|tweet|comment|apply(\\s+now)?|submit\\s+application|k[uü]ld${U_TAIL}|k[oö]zz[eé]tesz${U_TAIL}|yubor${U_TAIL}|joyla${U_TAIL}|отправить|опубликовать)${U_BOUND_R}`,
  'i'
);

// Amount extraction regex (supports $, €, £, Ft, HUF, UZS, ₽, USD, EUR, GBP, RUB)
const AMOUNT_RE =
  /(?:[$€£₽]\s?\d{1,3}(?:[,\s.\u00a0]\d{3})*(?:[.,]\d{1,2})?|\d{1,3}(?:[,\s.\u00a0]\d{3})*(?:[.,]\d{1,2})?\s?(?:Ft|HUF|UZS|USD|EUR|GBP|RUB|₽|€|\$|£|so'm|сум)|(?:USD|EUR|GBP|HUF|UZS|RUB)\s?\d{1,3}(?:[,\s.\u00a0]\d{3})*(?:[.,]\d{1,2})?)/i;

export function extractHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return rawUrl.replace(/^https?:\/\//i, '').split(/[/?#]/)[0]?.toLowerCase() ?? '';
  }
}

function domainMatches(hostname: string, target: string): boolean {
  const h = hostname.toLowerCase().replace(/^\.+|\.+$/g, '');
  const t = target.toLowerCase().replace(/^\.+|\.+$/g, '');
  if (!h || !t) return false;
  return h === t || h.endsWith(`.${t}`);
}

function normalizeHomoglyphs(input: string): string {
  return input
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/[1l|]/g, 'l')
    .replace(/3/g, 'e')
    .replace(/5/g, 's')
    .replace(/4/g, 'a')
    .replace(/vv/g, 'w')
    .replace(/rn/g, 'm')
    // Common Cyrillic confusables
    .replace(/\u0430/g, 'a')
    .replace(/\u0435/g, 'e')
    .replace(/\u043e/g, 'o')
    .replace(/\u0440/g, 'p')
    .replace(/\u0441/g, 'c')
    .replace(/\u0443/g, 'y')
    .replace(/\u0445/g, 'x');
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

function getMainDomainLabel(hostname: string): string {
  const parts = hostname.split('.').filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? '';
  // Handle simple two-part TLDs like .co.uk
  if (parts.length >= 3 && parts[parts.length - 2].length <= 3 && parts[parts.length - 1].length === 2) {
    return parts[parts.length - 3];
  }
  return parts[parts.length - 2];
}

function detectBrandLookalike(hostname: string): string | null {
  if (!hostname) return null;
  const normalizedHost = normalizeHomoglyphs(hostname);
  const mainLabel = normalizeHomoglyphs(getMainDomainLabel(hostname));

  for (const brand of KNOWN_BRANDS) {
    const isOfficial = brand.officialDomains.some((d) => domainMatches(hostname, d));
    if (isOfficial) return null;

    const normalizedBrand = normalizeHomoglyphs(brand.name);

    // 1. Brand appears inside an unofficial domain (e.g. paypal-verify.com, google.secure-login.net)
    if (normalizedHost.includes(normalizedBrand)) {
      return brand.name;
    }

    // 2. Typosquatting / homoglyph distance on main domain label (e.g. paypa1, g00gle, otpbonk)
    const maxDist = normalizedBrand.length <= 4 ? 1 : 2;
    if (
      mainLabel.length >= 4 &&
      Math.abs(mainLabel.length - normalizedBrand.length) <= maxDist &&
      levenshtein(mainLabel, normalizedBrand) <= maxDist
    ) {
      return brand.name;
    }
  }
  return null;
}

/**
 * Inspects a URL, page copy, form presence, and user blocklist for scam signals.
 */
export function detectScamSite(
  url: string,
  pageText: string,
  hasForm: boolean,
  blockedDomains?: string[]
): ScamSiteDetectionResult {
  const reasons: string[] = [];
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }

  const hostname = parsed ? parsed.hostname.toLowerCase() : extractHostname(url);

  if (blockedDomains && blockedDomains.length > 0 && hostname) {
    if (blockedDomains.some((d) => domainMatches(hostname, d))) {
      reasons.push(`Domain "${hostname}" is on your blocked domains list.`);
    }
  }

  if (parsed && parsed.protocol === 'http:' && hasForm) {
    reasons.push('Unencrypted HTTP page with a form.');
  }

  if (hostname && (IPV4_RE.test(hostname) || (hostname.includes(':') && IPV6_RE.test(hostname)))) {
    reasons.push(`IP-address host (${hostname}) instead of a verified domain.`);
  }

  if (hostname.includes('xn--')) {
    reasons.push('Punycode (internationalized) domain that may spoof a trusted site.');
  }

  const spoofedBrand = detectBrandLookalike(hostname);
  if (spoofedBrand) {
    reasons.push(`Possible look-alike domain mimicking "${spoofedBrand}".`);
  }

  if (pageText && SCAM_PRESSURE_RE.test(pageText)) {
    reasons.push('Urgent prize or "account locked / verify immediately" pressure wording detected.');
  }

  return {
    isScam: reasons.length > 0,
    reasons,
  };
}

// ============================================================================
// Red Warning Evaluation
// ============================================================================

function makeWarningId(): string {
  return `rw_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function extractAmount(texts: Array<string | undefined>): string | undefined {
  for (const t of texts) {
    if (!t) continue;
    const match = t.match(AMOUNT_RE);
    if (match?.[0]) {
      return match[0].trim();
    }
  }
  return undefined;
}

function buildDataPreview(ctx: RedWarningEvalContext): Array<{ label: string; value: string }> {
  const preview: Array<{ label: string; value: string }> = [];

  if (ctx.formFields && ctx.formFields.length > 0) {
    for (const f of ctx.formFields.slice(0, 8)) {
      const label = f.label || f.element?.label || f.element?.name || 'Field';
      const priv = Boolean(f.element?.isSensitive) || classifyPrivateField(f.element ?? { label }).isPrivate;
      preview.push({
        label,
        value: redactPrivateValue(priv, f.value ?? f.element?.value ?? ''),
      });
    }
  } else if (ctx.targetElement) {
    const label = ctx.targetElement.label || ctx.targetElement.name || ctx.tool;
    const priv =
      Boolean(ctx.targetElement.isSensitive) || classifyPrivateField(ctx.targetElement).isPrivate;
    if (ctx.value !== undefined) {
      preview.push({ label, value: redactPrivateValue(priv, ctx.value) });
    } else {
      preview.push({ label: 'Target', value: label });
    }
  }

  return preview;
}

function buildWarningPayload(params: {
  level: RedWarningLevel;
  category: RedWarningCategory;
  title: string;
  reason: string;
  actionDescription: string;
  domain: string;
  amount?: string;
  dataPreview: Array<{ label: string; value: string }>;
}): RedWarningPayload {
  return {
    warningId: makeWarningId(),
    level: params.level,
    category: params.category,
    title: params.title,
    reason: params.reason,
    actionDescription: params.actionDescription,
    domain: params.domain,
    amount: params.amount,
    dataPreview: params.dataPreview,
    requiredDomainInput: params.level === 2 ? params.domain : undefined,
    createdAt: Date.now(),
    timeoutMs: RED_WARNING_TIMEOUT_MS,
  };
}

/**
 * Evaluates a browser action before execution and returns:
 *  - 'refuse_private' when trying to type/fill a private field
 *  - 'warn' with a Level 1 or Level 2 RedWarningPayload when confirmation is required
 *  - 'allow' when the action is safe to execute directly
 */
export function evaluateRedWarning(ctx: RedWarningEvalContext): RedWarningEvaluation {
  // 1. Hard private-field refusal (passwords, cards, CVV, IBAN, national IDs)
  if (ctx.tool === 'type' && ctx.targetElement) {
    const priv = ctx.targetElement.isSensitive
      ? { isPrivate: true, kind: ctx.targetElement.sensitiveKind }
      : classifyPrivateField(ctx.targetElement);
    if (priv.isPrivate) {
      return {
        action: 'refuse_private',
        refusalReason:
          'Refused: private field ([hidden]) must be filled manually or via Chrome autofill.',
      };
    }
  }

  if (ctx.tool === 'fill_form' && ctx.formFields && ctx.formFields.length > 0) {
    for (const field of ctx.formFields) {
      const target = field.element ?? { label: field.label };
      const priv = target.isSensitive ? { isPrivate: true } : classifyPrivateField(target);
      if (priv.isPrivate) {
        return {
          action: 'refuse_private',
          refusalReason:
            'Refused: private field ([hidden]) must be filled manually or via Chrome autofill.',
        };
      }
    }
  }

  const domain = extractHostname(ctx.url) || 'unknown-site';
  const targetLabel = ctx.targetElement?.label ?? '';
  const submitLabel = ctx.formSubmitLabel ?? '';
  const actionDesc =
    ctx.actionDescription ??
    (ctx.pressEnter
      ? `Press Enter on ${targetLabel || submitLabel || domain}`
      : `${ctx.tool} "${targetLabel || ctx.url}"`);
  const combinedActionText = [targetLabel, submitLabel, ctx.actionDescription].filter(Boolean).join(' ');
  const pageContext = [ctx.url, ctx.pageTitle, ctx.pageText].filter(Boolean).join(' ');
  const dataPreview = buildDataPreview(ctx);

  const isTriggerAction =
    ctx.tool === 'click' ||
    ctx.tool === 'press_key' ||
    (ctx.tool === 'type' && Boolean(ctx.pressEnter));

  // 2. Level 2 Red Warning: Money / Payment / Buy / Order / Subscribe / Donate / Transfer
  const isKnownPaymentProvider = KNOWN_PAYMENT_PROVIDERS.some((p) => domainMatches(domain, p));
  const isCheckoutPage = CHECKOUT_CONTEXT_RE.test(ctx.url) || CHECKOUT_CONTEXT_RE.test(ctx.pageTitle ?? '');
  const hasPaymentButton = PAYMENT_ACTION_RE.test(combinedActionText);
  const isGenericSubmitOnPaymentPage =
    (isKnownPaymentProvider || isCheckoutPage || Boolean(ctx.hasCardOrIbanField)) &&
    (GENERIC_SUBMIT_RE.test(combinedActionText) || Boolean(ctx.pressEnter));

  if (isTriggerAction && (hasPaymentButton || isGenericSubmitOnPaymentPage)) {
    const amount = extractAmount([targetLabel, submitLabel, ctx.pageText, ctx.pageTitle]);
    return {
      action: 'warn',
      warning: buildWarningPayload({
        level: 2,
        category: 'payment_money',
        title: 'Payment or Financial Action',
        reason: amount
          ? `This action may charge ${amount} or complete a financial order on ${domain}.`
          : `This action may complete a payment, order, subscription, or transfer on ${domain}.`,
        actionDescription: actionDesc,
        domain,
        amount,
        dataPreview,
      }),
    };
  }

  // 3. Level 1: Scam Site Detection
  const scam = detectScamSite(
    ctx.url,
    ctx.pageText ?? '',
    Boolean(ctx.hasForm || ctx.tool === 'fill_form' || ctx.tool === 'type'),
    ctx.blockedDomains
  );
  if (scam.isScam) {
    return {
      action: 'warn',
      warning: buildWarningPayload({
        level: 1,
        category: 'scam_site',
        title: 'Suspicious or Unsafe Site Warning',
        reason: scam.reasons.join(' '),
        actionDescription: actionDesc,
        domain,
        dataPreview,
      }),
    };
  }

  // 4. Level 1: Excessive Personal Data (national_id OR >= 3 distinct PII categories)
  if (ctx.tool === 'type' || ctx.tool === 'fill_form' || isTriggerAction) {
    const piiSet = new Set<PiiCategory>(
      ctx.sessionPiiCategories ? Array.from(ctx.sessionPiiCategories) : []
    );
    if (ctx.targetElement) {
      const cat = classifyPiiCategory(ctx.targetElement);
      if (cat) piiSet.add(cat);
    }
    if (ctx.formFields) {
      for (const f of ctx.formFields) {
        const cat = classifyPiiCategory(f.element ?? { label: f.label });
        if (cat) piiSet.add(cat);
      }
    }
    const corePiiCount = (['name', 'birth_date', 'address', 'phone'] as const).filter((c) =>
      piiSet.has(c)
    ).length;

    if (piiSet.has('national_id') || corePiiCount >= 3) {
      return {
        action: 'warn',
        warning: buildWarningPayload({
          level: 1,
          category: 'excessive_pii',
          title: 'Personal Information Warning',
          reason: piiSet.has('national_id')
            ? `This site (${domain}) is requesting a national ID, passport, or tax identifier.`
            : `This form on ${domain} collects ${corePiiCount} categories of personal information (${Array.from(piiSet).join(', ')}).`,
          actionDescription: actionDesc,
          domain,
          dataPreview,
        }),
      };
    }
  }

  // 5. Level 1: Delete / Password / Account Settings / OAuth Grant
  if (isTriggerAction && DELETE_SECURITY_RE.test(combinedActionText)) {
    return {
      action: 'warn',
      warning: buildWarningPayload({
        level: 1,
        category: 'delete_account_security',
        title: 'Account, Security, or Delete Action',
        reason: `This action may delete data, alter account security, or grant app access on ${domain}.`,
        actionDescription: actionDesc,
        domain,
        dataPreview,
      }),
    };
  }

  // 6. Level 1: File Download or Upload
  const isFileElement =
    ctx.targetElement?.role === 'file' ||
    (ctx.targetElement?.type ?? '').toLowerCase() === 'file';
  if ((isTriggerAction || ctx.tool === 'fill_form') && (isFileElement || FILE_TRANSFER_RE.test(combinedActionText))) {
    return {
      action: 'warn',
      warning: buildWarningPayload({
        level: 1,
        category: 'file_transfer',
        title: 'File Upload or Download',
        reason: `This action will upload or download a file on ${domain}.`,
        actionDescription: actionDesc,
        domain,
        dataPreview,
      }),
    };
  }

  // 7. Level 1: Send / Post / Publish / Submit / Apply
  if (isTriggerAction && SEND_POST_PUBLISH_RE.test(combinedActionText)) {
    return {
      action: 'warn',
      warning: buildWarningPayload({
        level: 1,
        category: 'send_post_publish',
        title: 'Send, Post, or Submit Action',
        reason: `This action will send, publish, or submit information on ${domain}.`,
        actionDescription: actionDesc,
        domain,
        dataPreview,
      }),
    };
  }

  // 8. Level 1: Pressing Enter inside a form (blocks Enter-key bypass of submit warnings)
  if (ctx.pressEnter && (ctx.hasForm || Boolean(ctx.formSubmitLabel))) {
    return {
      action: 'warn',
      warning: buildWarningPayload({
        level: 1,
        category: 'send_post_publish',
        title: 'Form Submission via Enter Key',
        reason: `Pressing Enter may submit the form on ${domain}${submitLabel ? ` ("${submitLabel}")` : ''}.`,
        actionDescription: actionDesc,
        domain,
        dataPreview,
      }),
    };
  }

  // 9. Level 1: Uncertain / Irreversible hint defaults to Warn
  if (isTriggerAction && ctx.targetElement?.isIrreversibleHint) {
    return {
      action: 'warn',
      warning: buildWarningPayload({
        level: 1,
        category: 'uncertain_risk',
        title: 'Confirm Potentially Irreversible Action',
        reason: `This action on ${domain} may have external or irreversible effects.`,
        actionDescription: actionDesc,
        domain,
        dataPreview,
      }),
    };
  }

  // Avoid unused var warning if pageContext is extended later
  void pageContext;
  return { action: 'allow' };
}

// ============================================================================
// Cancelled Action Guard (Prevents Model Bypass via Alternate Route)
// ============================================================================

export class CancelledActionGuard {
  private cancelledExact = new Set<string>();
  private cancelledDomainCategories = new Set<string>();

  private normalize(value: string): string {
    return value.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  /**
   * Locks both the exact (domain, actionKey) and the (domain, category) pair
   * for the remainder of the active task so the model cannot bypass Cancel
   * by pressing Enter or clicking a different submit button on the same site.
   */
  recordCancellation(
    domain: string,
    formOrActionKey: string,
    category?: RedWarningCategory
  ): void {
    const d = this.normalize(domain);
    const k = this.normalize(formOrActionKey);
    if (d && k) {
      this.cancelledExact.add(`${d}::${k}`);
    }
    if (d) {
      this.cancelledDomainCategories.add(`${d}::${category ?? 'any_risky'}`);
      // Also lock generic form submit bypasses on this domain
      if (
        category === 'payment_money' ||
        category === 'send_post_publish' ||
        category === 'delete_account_security' ||
        category === 'uncertain_risk'
      ) {
        this.cancelledDomainCategories.add(`${d}::form_submit_bypass`);
      }
    }
  }

  isBlocked(
    domain: string,
    formOrActionKey: string,
    category?: RedWarningCategory
  ): { blocked: boolean; reason?: string } {
    const d = this.normalize(domain);
    const k = this.normalize(formOrActionKey);
    if (d && k && this.cancelledExact.has(`${d}::${k}`)) {
      return {
        blocked: true,
        reason: `Action blocked: the user already cancelled this action on ${d} during this task.`,
      };
    }
    if (d && category && this.cancelledDomainCategories.has(`${d}::${category}`)) {
      return {
        blocked: true,
        reason: `Action blocked: the user already cancelled a "${category}" action on ${d} during this task.`,
      };
    }
    if (
      d &&
      (category === 'payment_money' ||
        category === 'send_post_publish' ||
        category === 'delete_account_security' ||
        category === 'uncertain_risk') &&
      this.cancelledDomainCategories.has(`${d}::form_submit_bypass`)
    ) {
      return {
        blocked: true,
        reason: `Action blocked: form submission on ${d} was cancelled by the user and cannot be retried via another route.`,
      };
    }
    return { blocked: false };
  }

  reset(): void {
    this.cancelledExact.clear();
    this.cancelledDomainCategories.clear();
  }
}
