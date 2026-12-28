import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DebuggerManager } from '../src/background/cdp/debuggerManager';
import { DEBUGGER_IDLE_DETACH_MS } from '../src/shared/constants';

const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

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

describe('Gate 1: Build, Chrome Web Store Integrity, Design Audit & CDP Idle Detach', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('verifies dist/manifest.json is valid MV3 with all required fields and icons', () => {
    const manifestPath = path.join(DIST_DIR, 'manifest.json');
    expect(fs.existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe('Jumavoy');
    expect(typeof manifest.version).toBe('string');
    expect(manifest.background?.service_worker).toBe('background.js');
    expect(manifest.side_panel?.default_path).toBe('sidepanel.html');
    expect(manifest.permissions).toEqual(
      expect.arrayContaining(['debugger', 'sidePanel', 'tabGroups', 'tabs', 'storage', 'scripting'])
    );
    expect(manifest.content_security_policy?.extension_pages).toContain("script-src 'self'");

    // Built entrypoints exist
    expect(fs.existsSync(path.join(DIST_DIR, 'background.js'))).toBe(true);
    expect(fs.existsSync(path.join(DIST_DIR, 'sidepanel.html'))).toBe(true);
    expect(fs.existsSync(path.join(DIST_DIR, 'content', 'overlay.js'))).toBe(true);

    // All 4 PNG icons exist and have valid PNG magic bytes
    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const size of [16, 32, 48, 128]) {
      const iconPath = path.join(DIST_DIR, 'icons', `icon-${size}.png`);
      expect(fs.existsSync(iconPath)).toBe(true);
      const buf = fs.readFileSync(iconPath);
      expect(buf.length).toBeGreaterThan(64);
      expect(buf.subarray(0, 8).equals(pngMagic)).toBe(true);
    }
  });

  it('confirms ZERO hardcoded Gemini API keys (AIza... or AQ....) across src/ and dist/', () => {
    const files = [
      ...walkFiles(SRC_DIR, ['.ts', '.tsx', '.css', '.html']),
      ...walkFiles(DIST_DIR, ['.js', '.css', '.html', '.json']),
    ];

    const secretPatterns = [
      /AIza[0-9A-Za-z_-]{30,}/g,
      /AQ\.[0-9A-Za-z_-]{20,}/g,
    ];

    const findings: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const re of secretPatterns) {
        const matches = content.match(re);
        if (matches) {
          findings.push(`${path.relative(ROOT_DIR, file)}: ${matches.join(', ')}`);
        }
      }
    }

    expect(findings).toEqual([]);
  });

  it('confirms ZERO eval(), new Function(), or remote script URLs in src/ and dist/sidepanel.html', () => {
    const srcFiles = walkFiles(SRC_DIR, ['.ts', '.tsx']);
    const evalViolations: string[] = [];

    for (const file of srcFiles) {
      const content = fs.readFileSync(file, 'utf8');
      if (/\beval\s*\(/.test(content) || /\bnew\s+Function\s*\(/.test(content)) {
        evalViolations.push(path.relative(ROOT_DIR, file));
      }
    }
    expect(evalViolations).toEqual([]);

    const sidepanelHtml = fs.readFileSync(path.join(DIST_DIR, 'sidepanel.html'), 'utf8');
    expect(sidepanelHtml).not.toMatch(/https?:\/\/fonts\.googleapis\.com/i);
    expect(sidepanelHtml).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
  });

  it('confirms ZERO emojis in UI source and ZERO generic purple/violet/indigo Tailwind classes', () => {
    const uiFiles = walkFiles(path.join(SRC_DIR, 'sidepanel'), ['.ts', '.tsx', '.css']);
    const emojiRe = /\p{Extended_Pictographic}/u;
    const purpleRe = /\b(?:bg|text|border|ring|from|to|via)-(?:purple|violet|indigo|fuchsia)-\d{2,3}\b/;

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

  it('verifies DebuggerManager automatically detaches after 60s of idle time', async () => {
    vi.useFakeTimers();

    const detachMock = vi.fn(async () => {});
    const attachMock = vi.fn(async () => {});
    const sendCmdMock = vi.fn(async () => ({}));

    (globalThis as unknown as { chrome: unknown }).chrome = {
      tabs: {
        get: vi.fn(async (tabId: number) => ({ id: tabId, url: 'https://example.com' })),
        onRemoved: { addListener: vi.fn() },
      },
      debugger: {
        attach: attachMock,
        detach: detachMock,
        sendCommand: sendCmdMock,
        onDetach: { addListener: vi.fn() },
      },
    };

    const mgr = new DebuggerManager();
    await mgr.attach(77);
    expect(mgr.isAttached(77)).toBe(true);
    expect(attachMock).toHaveBeenCalledTimes(1);

    // Advance just past DEBUGGER_IDLE_DETACH_MS (60,000 ms)
    await vi.advanceTimersByTimeAsync(DEBUGGER_IDLE_DETACH_MS + 100);

    expect(detachMock).toHaveBeenCalledWith({ tabId: 77 });
    expect(mgr.isAttached(77)).toBe(false);
  });
});
