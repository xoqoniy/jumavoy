/**
 * Jumavoy — Private Field & PII Classification Engine
 *
 * Classifies sensitive form inputs (passwords, payment cards, CVVs, IBANs,
 * national/tax/passport IDs) and PII categories so the extension can:
 *  1. Redact values to '[hidden]' in every snapshot/preview/log.
 *  2. Refuse any automated typing into private fields (manual or Chrome autofill only).
 *  3. Trigger a Level 1 Red Warning when excessive PII is being entered.
 */

export type PrivateFieldKind =
  | 'password'
  | 'card_number'
  | 'cvv'
  | 'iban'
  | 'national_id';

export type PiiCategory =
  | 'name'
  | 'birth_date'
  | 'address'
  | 'phone'
  | 'national_id';

export interface PrivateFieldInput {
  tag?: string;
  type?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
  label?: string;
  placeholder?: string;
}

export interface PrivateFieldClassification {
  isPrivate: boolean;
  kind?: PrivateFieldKind;
}

export interface PiiFieldInput {
  label?: string;
  name?: string;
  autocomplete?: string;
  type?: string;
  id?: string;
  placeholder?: string;
}

const PASSWORD_AUTOCOMPLETE_RE = /\b(current-password|new-password|password)\b/i;
const PASSWORD_TEXT_RE =
  /(^|[^a-z\u00c0-\u024f\u0400-\u04ff])(password|passwd|passcode|passphrase|pin\s*code|jelsz[oó]|parol|пароль|секретн\w*\s*код)([^a-z\u00c0-\u024f\u0400-\u04ff]|$)/i;

const CVV_AUTOCOMPLETE_RE = /\bcc-csc\b/i;
const CVV_TEXT_RE =
  /(^|[^a-z\u00c0-\u024f\u0400-\u04ff])(cvv|cvc|csc|cvn|cid|security\s*code|card\s*security|card\s*verification|biztons[aá]gi\s*k[oó]d|xavfsizlik\s*kodi|код\s*безопасности)([^a-z\u00c0-\u024f\u0400-\u04ff]|$)/i;

const CARD_AUTOCOMPLETE_RE = /\b(cc-number|cc-exp|cc-exp-month|cc-exp-year)\b/i;
const CARD_TEXT_RE =
  /(^|[^a-z\u00c0-\u024f\u0400-\u04ff])(card\s*number|credit\s*card|debit\s*card|card\s*no|card\s*num|cc[\s_-]*num|cardnumber|pan\s*number|k[aá]rtya\s*sz[aá]m|k[aá]rtyasz[aá]m|bankk[aá]rtya|karta\s*raqam|номер\s*карт[ыа])([^a-z\u00c0-\u024f\u0400-\u04ff]|$)/i;

const IBAN_TEXT_RE =
  /(^|[^a-z\u00c0-\u024f\u0400-\u04ff])(iban|swift\s*code|bic\s*code|routing\s*number|bank\s*account|account\s*number|sz[aá]mlasz[aá]m|banksz[aá]mla|hisob\s*raqam|банковский\s*сч[её]т|номер\s*сч[её]та)([^a-z\u00c0-\u024f\u0400-\u04ff]|$)/i;

const NATIONAL_ID_TEXT_RE =
  /(^|[^a-z\u00c0-\u024f\u0400-\u04ff])(ssn|social\s*security|passport(\s*(number|no|id))?|national\s*id|government\s*id|id\s*card\s*number|tax\s*id|taxpayer\s*id|tin\b|ein\b|nin\b|pesel|taj\s*sz[aá]m|ad[oó]azonos[ií]t[oó]|ad[oó]sz[aá]m|szem[eé]lyi\s*(igazolv[aá]ny|sz[aá]m)|pasport|jshshir|pinfl|stir|инн|снилс|паспорт)([^a-z\u00c0-\u024f\u0400-\u04ff]|$)/i;

const BIRTH_DATE_AUTOCOMPLETE_RE = /\bbday(-day|-month|-year)?\b/i;
const BIRTH_DATE_TEXT_RE =
  /(^|[^a-z\u00c0-\u024f\u0400-\u04ff])(birth\s*date|date\s*of\s*birth|birthday|dob|sz[uü]let[eé]si\s*(d[aá]tum|id[oő])|tug'?ilgan\s*(sana|kun)|дата\s*рождения)([^a-z\u00c0-\u024f\u0400-\u04ff]|$)/i;

const PHONE_AUTOCOMPLETE_RE = /\btel(-national|-country-code|-local|-area-code)?\b/i;
const PHONE_TEXT_RE =
  /(^|[^a-z\u00c0-\u024f\u0400-\u04ff])(phone|mobile|cell\s*phone|telephone|tel\s*no|telefon(sz[aá]m)?|telefon\s*raqam|телефон|мобильн)([^a-z\u00c0-\u024f\u0400-\u04ff]|$)/i;

const ADDRESS_AUTOCOMPLETE_RE =
  /\b(street-address|address-line1|address-line2|address-line3|address-level1|address-level2|postal-code|country-name)\b/i;
const ADDRESS_TEXT_RE =
  /(^|[^a-z\u00c0-\u024f\u0400-\u04ff])(street\s*address|home\s*address|mailing\s*address|billing\s*address|shipping\s*address|address(\s*line)?|postal\s*code|zip\s*code|lakc[ií]m|c[ií]m|ir[aá]ny[ií]t[oó]sz[aá]m|manzil|адрес|почтовый\s*индекс)([^a-z\u00c0-\u024f\u0400-\u04ff]|$)/i;

const NAME_AUTOCOMPLETE_RE = /\b(name|given-name|family-name|additional-name)\b/i;
const NAME_EXCLUDE_RE =
  /\b(user\s*name|username|company\s*name|org(anization)?\s*name|business\s*name|domain\s*name|file\s*name|project\s*name|product\s*name|cardholder\s*name|account\s*name|site\s*name)\b/i;
const NAME_TEXT_RE =
  /(^|[^a-z\u00c0-\u024f\u0400-\u04ff])(full\s*name|first\s*name|last\s*name|given\s*name|family\s*name|surname|your\s*name|teljes\s*n[eé]v|vezet[eé]kn[eé]v|keresztn[eé]v|ism|familiya|имя|фамилия|фио)([^a-z\u00c0-\u024f\u0400-\u04ff]|$)/i;

function combineMetadata(parts: Array<string | undefined>): string {
  return parts
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .join(' ')
    .replace(/[_-]+/g, ' ')
    .trim();
}

/**
 * Determines whether a DOM field is a private/sensitive field that Jumavoy
 * must never read in plaintext or fill automatically.
 */
export function classifyPrivateField(input: PrivateFieldInput): PrivateFieldClassification {
  const type = (input.type ?? '').trim().toLowerCase();
  const autocomplete = (input.autocomplete ?? '').trim().toLowerCase();
  const combined = combineMetadata([
    input.name,
    input.id,
    input.label,
    input.placeholder,
  ]);

  if (type === 'password' || PASSWORD_AUTOCOMPLETE_RE.test(autocomplete) || PASSWORD_TEXT_RE.test(combined)) {
    return { isPrivate: true, kind: 'password' };
  }

  if (CVV_AUTOCOMPLETE_RE.test(autocomplete) || CVV_TEXT_RE.test(combined)) {
    return { isPrivate: true, kind: 'cvv' };
  }

  if (CARD_AUTOCOMPLETE_RE.test(autocomplete) || CARD_TEXT_RE.test(combined)) {
    return { isPrivate: true, kind: 'card_number' };
  }

  if (IBAN_TEXT_RE.test(combined)) {
    return { isPrivate: true, kind: 'iban' };
  }

  if (NATIONAL_ID_TEXT_RE.test(combined)) {
    return { isPrivate: true, kind: 'national_id' };
  }

  return { isPrivate: false };
}

/**
 * Classifies a form field into a personal-data (PII) category for
 * excessive-personal-data Red Warning checks.
 */
export function classifyPiiCategory(input: PiiFieldInput): PiiCategory | null {
  const privateCheck = classifyPrivateField(input);
  if (privateCheck.kind === 'national_id') {
    return 'national_id';
  }

  const type = (input.type ?? '').trim().toLowerCase();
  const autocomplete = (input.autocomplete ?? '').trim().toLowerCase();
  const combined = combineMetadata([
    input.label,
    input.name,
    input.id,
    input.placeholder,
  ]);

  if (BIRTH_DATE_AUTOCOMPLETE_RE.test(autocomplete) || BIRTH_DATE_TEXT_RE.test(combined)) {
    return 'birth_date';
  }

  if (type === 'tel' || PHONE_AUTOCOMPLETE_RE.test(autocomplete) || PHONE_TEXT_RE.test(combined)) {
    return 'phone';
  }

  if (ADDRESS_AUTOCOMPLETE_RE.test(autocomplete) || ADDRESS_TEXT_RE.test(combined)) {
    return 'address';
  }

  if (!NAME_EXCLUDE_RE.test(combined)) {
    if (NAME_AUTOCOMPLETE_RE.test(autocomplete) || NAME_TEXT_RE.test(combined)) {
      return 'name';
    }
  }

  return null;
}

/**
 * Redacts private field values unconditionally to '[hidden]'.
 */
export function redactPrivateValue(isPrivate: boolean, rawValue?: string): string {
  if (isPrivate) {
    return '[hidden]';
  }
  return rawValue ?? '';
}
