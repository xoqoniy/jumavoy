import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const SRC_DIR = path.join(ROOT_DIR, 'src');

function walkFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe('Gate 1 & Gate 8: v2.0 Open-Source Governance, Security Scan & MV3 Bundle Audit', () => {
  it('verifies all required open-source governance, CI, and security files exist and are non-empty', () => {
    const requiredFiles = [
      'LICENSE',
      'SECURITY.md',
      'PRIVACY.md',
      'CONTRIBUTING.md',
      'README.md',
      '.gitignore',
      '.github/workflows/ci.yml',
      'scripts/security-scan.mjs',
    ];

    for (const rel of requiredFiles) {
      const abs = path.join(ROOT_DIR, rel);
      expect(fs.existsSync(abs), `Missing required file: ${rel}`).toBe(true);
      const content = fs.readFileSync(abs, 'utf8').trim();
      expect(content.length, `File is empty: ${rel}`).toBeGreaterThan(20);
    }

    const license = fs.readFileSync(path.join(ROOT_DIR, 'LICENSE'), 'utf8');
    expect(license).toContain('MIT License');
    expect(license).toContain('Permission is hereby granted');

    const ci = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ci).toContain('security-scan');
    expect(ci).toContain('npm run typecheck');
    expect(ci).toContain('npm test');
    expect(ci).toContain('npm run build');
  });

  it('verifies dist/manifest.json is version 2.0.0 and mic-permission.html + mic-permission.js are bundled cleanly', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(DIST_DIR, 'manifest.json'), 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.version).toBe('2.0.0');

    const micHtmlPath = path.join(DIST_DIR, 'mic-permission.html');
    const micJsPath = path.join(DIST_DIR, 'mic-permission.js');
    expect(fs.existsSync(micHtmlPath)).toBe(true);
    expect(fs.existsSync(micJsPath)).toBe(true);

    const micHtml = fs.readFileSync(micHtmlPath, 'utf8');
    expect(micHtml).toContain('mic-permission.js');
    expect(micHtml).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
  });

  it('verifies zero emojis in UI, mic-permission, and README.md, and zero purple/violet/indigo styles', () => {
    const emojiRe = /\p{Extended_Pictographic}/u;
    const purpleRe =
      /\b(?:bg|text|border|ring|from|to|via)-(?:purple|violet|indigo|fuchsia)-\d{2,3}\b/;

    const uiFiles = [
      ...walkFiles(path.join(SRC_DIR, 'sidepanel'), ['.ts', '.tsx', '.css']),
      ...walkFiles(path.join(SRC_DIR, 'mic-permission'), ['.ts', '.tsx', '.css']),
      path.join(ROOT_DIR, 'public', 'mic-permission.html'),
      path.join(ROOT_DIR, 'README.md'),
    ].filter((f) => fs.existsSync(f));

    const emojiViolations: string[] = [];
    const purpleViolations: string[] = [];

    for (const file of uiFiles) {
      const content = fs.readFileSync(file, 'utf8');
      if (emojiRe.test(content)) {
        emojiViolations.push(path.relative(ROOT_DIR, file));
      }
      if (purpleRe.test(content)) {
        purpleViolations.push(path.relative(ROOT_DIR, file));
      }
    }

    expect(emojiViolations).toEqual([]);
    expect(purpleViolations).toEqual([]);
  });

  it('runs node scripts/security-scan.mjs and confirms exit code 0 with zero secrets, PII, or CSP violations', () => {
    const stdout = execFileSync(process.execPath, [path.join(ROOT_DIR, 'scripts', 'security-scan.mjs')], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    expect(stdout).toContain('[security-scan] PASS');
    expect(stdout).toContain('0 secrets, 0 PII leaks, 0 MV3 CSP violations');
  });
});
