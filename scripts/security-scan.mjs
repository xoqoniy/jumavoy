#!/usr/bin/env node
/**
 * Jumavoy Automated Security, Secret, PII & MV3 CSP Scanner
 *
 * Scans workspace source, docs, scripts, configs, and tests (excluding
 * node_modules/, dist/, .git/, coverage/, and binary assets) for:
 *   1. Hardcoded Google / Gemini API keys (AIza..., AQ....)
 *   2. Private key blocks
 *   3. Personal consumer email / phone number PII leaks
 *   4. Dangerous eval() / new Function() / remote CDN <script> tags in src/ & public/
 *
 * Exits 0 when clean, 1 with exact file:line diagnostics when any violation is found.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  'coverage',
]);

const IGNORED_FILES = new Set([
  'package-lock.json',
]);

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.zip',
  '.crx',
  '.pdf',
  '.mp3',
  '.wav',
  '.webm',
  '.ogg',
  '.mp4',
]);

// Synthetic placeholder emails allowed in tests/docs
const SAFE_EMAIL_LOCAL_PARTS = new Set([
  'example',
  'user',
  'test',
  'demo',
  'placeholder',
  'noreply',
  'no-reply',
  'jane.doe',
  'john.doe',
  'alice',
  'bob',
]);

// Build secret regexes dynamically so this scanner never false-positives on its own source.
const GOOGLE_API_KEY_RE = new RegExp(['AI', 'za[0-9A-Za-z_-]{25,}'].join(''), 'g');
const VERTEX_API_KEY_RE = new RegExp(['A', 'Q\\.[A-Za-z0-9_-]{20,}'].join(''), 'g');
const PRIVATE_KEY_RE = new RegExp(['BEG', 'IN\\s+[A-Z0-9 ]*PRI', 'VATE\\s+KEY'].join(''), 'g');

const PERSONAL_EMAIL_RE =
  /\b([a-zA-Z0-9._%+-]+)@(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|protonmail|proton|yandex|mail)\.[a-z]{2,}\b/gi;

// Matches realistic US/international phone numbers while ignoring dates/versions/synthetic 555-01xx.
const PHONE_US_RE =
  /(?<![\w./-])(?:\+1[\s.-]?)?(?:\(\d{3}\)|\b[2-9]\d{2})[\s.-][2-9]\d{2}[\s.-]\d{4}\b(?![\w.-])/g;
const PHONE_INTL_RE =
  /(?<![\w./-])\+(?:[2-9]\d{0,2}|1)[\s.-]\(?\d{2,4}\)?[\s.-]\d{3,4}[\s.-]\d{2,4}\b(?![\w.-])/g;

// MV3 CSP / dynamic code rules (applied to src/, public/, and root *.html)
const EVAL_RE = /\beval\s*\(/g;
const NEW_FUNCTION_RE = /\bnew\s+Function\s*\(/g;
const REMOTE_SCRIPT_RE = /<script\b[^>]*\bsrc\s*=\s*["']https?:\/\//gi;

function isExtensionRuntimeFile(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  return (
    normalized.startsWith('src/') ||
    normalized.startsWith('public/') ||
    (!normalized.includes('/') && normalized.endsWith('.html'))
  );
}

function isSyntheticPhone(match) {
  const digits = match.replace(/\D/g, '');
  // NANP fictional 555 area/exchange placeholders (e.g., +1 555 ..., 555-01xx)
  if (digits.length === 10 && (digits.startsWith('555') || digits.slice(3, 8) === '55501')) {
    return true;
  }
  if (
    digits.length === 11 &&
    digits.startsWith('1') &&
    (digits.slice(1, 4) === '555' || digits.slice(4, 9) === '55501')
  ) {
    return true;
  }
  // All identical digits or simple 123-456-7890
  if (/^(\d)\1+$/.test(digits) || digits.endsWith('1234567890') || digits.endsWith('0000000000')) {
    return true;
  }
  return false;
}

function isSyntheticTestKey(relPath, matchedKey) {
  return (
    relPath.startsWith('tests/') &&
    /(?:DummyKey|FakeKey|MockKey|TestKey|PlaceholderKey)/i.test(matchedKey)
  );
}

function walkFiles(dir, collected = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walkFiles(path.join(dir, entry.name), collected);
    } else if (entry.isFile()) {
      if (IGNORED_FILES.has(entry.name)) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext)) continue;
      collected.push(path.join(dir, entry.name));
    }
  }
  return collected;
}

function scanFile(absPath) {
  const relPath = path.relative(ROOT_DIR, absPath).replace(/\\/g, '/');
  const content = fs.readFileSync(absPath, 'utf8');
  const lines = content.split(/\r?\n/);
  const findings = [];
  const checkRuntimeCsp = isExtensionRuntimeFile(relPath);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    GOOGLE_API_KEY_RE.lastIndex = 0;
    let googleKeyMatch;
    while ((googleKeyMatch = GOOGLE_API_KEY_RE.exec(line)) !== null) {
      if (!isSyntheticTestKey(relPath, googleKeyMatch[0])) {
        findings.push({
          file: relPath,
          line: lineNum,
          rule: 'SECRET_GOOGLE_API_KEY',
          detail: 'Hardcoded Google/Gemini API key detected',
        });
      }
    }

    VERTEX_API_KEY_RE.lastIndex = 0;
    let vertexKeyMatch;
    while ((vertexKeyMatch = VERTEX_API_KEY_RE.exec(line)) !== null) {
      if (!isSyntheticTestKey(relPath, vertexKeyMatch[0])) {
        findings.push({
          file: relPath,
          line: lineNum,
          rule: 'SECRET_VERTEX_API_KEY',
          detail: 'Hardcoded Vertex/Gemini API key detected',
        });
      }
    }

    PRIVATE_KEY_RE.lastIndex = 0;
    if (PRIVATE_KEY_RE.test(line)) {
      findings.push({
        file: relPath,
        line: lineNum,
        rule: 'SECRET_PRIVATE_KEY',
        detail: 'Private key header detected',
      });
    }

    PERSONAL_EMAIL_RE.lastIndex = 0;
    let emailMatch;
    while ((emailMatch = PERSONAL_EMAIL_RE.exec(line)) !== null) {
      const localPart = emailMatch[1].toLowerCase();
      if (!SAFE_EMAIL_LOCAL_PARTS.has(localPart)) {
        findings.push({
          file: relPath,
          line: lineNum,
          rule: 'PII_PERSONAL_EMAIL',
          detail: `Personal consumer email address detected (${emailMatch[0]})`,
        });
      }
    }

    PHONE_US_RE.lastIndex = 0;
    let phoneMatch;
    while ((phoneMatch = PHONE_US_RE.exec(line)) !== null) {
      if (!isSyntheticPhone(phoneMatch[0])) {
        findings.push({
          file: relPath,
          line: lineNum,
          rule: 'PII_PHONE_NUMBER',
          detail: `Potential phone number PII detected (${phoneMatch[0]})`,
        });
      }
    }

    PHONE_INTL_RE.lastIndex = 0;
    while ((phoneMatch = PHONE_INTL_RE.exec(line)) !== null) {
      if (!isSyntheticPhone(phoneMatch[0])) {
        findings.push({
          file: relPath,
          line: lineNum,
          rule: 'PII_PHONE_NUMBER',
          detail: `Potential international phone number PII detected (${phoneMatch[0]})`,
        });
      }
    }

    if (checkRuntimeCsp) {
      EVAL_RE.lastIndex = 0;
      if (EVAL_RE.test(line)) {
        findings.push({
          file: relPath,
          line: lineNum,
          rule: 'CSP_EVAL',
          detail: 'Forbidden eval() call in extension runtime code',
        });
      }

      NEW_FUNCTION_RE.lastIndex = 0;
      if (NEW_FUNCTION_RE.test(line)) {
        findings.push({
          file: relPath,
          line: lineNum,
          rule: 'CSP_NEW_FUNCTION',
          detail: 'Forbidden new Function() call in extension runtime code',
        });
      }

      REMOTE_SCRIPT_RE.lastIndex = 0;
      if (REMOTE_SCRIPT_RE.test(line)) {
        findings.push({
          file: relPath,
          line: lineNum,
          rule: 'CSP_REMOTE_SCRIPT',
          detail: 'Forbidden remote CDN <script src="http..."> tag in extension code',
        });
      }
    }
  }

  return findings;
}

function main() {
  const files = walkFiles(ROOT_DIR);
  const allFindings = [];

  for (const file of files) {
    allFindings.push(...scanFile(file));
  }

  if (allFindings.length > 0) {
    console.error(`[security-scan] FAILED — ${allFindings.length} violation(s) found across ${files.length} files:\n`);
    for (const f of allFindings) {
      console.error(`  ${f.file}:${f.line} [${f.rule}] ${f.detail}`);
    }
    console.error('\nRemove all secrets, PII, or forbidden MV3 CSP patterns before committing.');
    process.exit(1);
  }

  console.log(`[security-scan] PASS — Scanned ${files.length} files, 0 secrets, 0 PII leaks, 0 MV3 CSP violations.`);
  process.exit(0);
}

main();
