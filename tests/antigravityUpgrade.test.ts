import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import {
  clickElementByRef,
  cssToViewportDip,
  dipToCss,
} from '../src/background/cdp/actionExecutor';
import { debuggerManager } from '../src/background/cdp/debuggerManager';
import { captureProtectedScreenshot } from '../src/background/cdp/screenshotEngine';
import {
  distillSpatialSnapshot,
  formatMcpSnapshot,
} from '../src/background/cdp/spatialDistiller';
import {
  classifyPiiCategory,
  classifyPrivateField,
} from '../src/background/safety/privateFields';
import {
  CancelledActionGuard,
  evaluateRedWarning,
} from '../src/background/safety/redWarningEngine';
import { CdpFixtureBuilder, type FixtureNodeSpec } from './fixtures/cdpFixtureBuilder';

const ROOT_DIR = path.resolve(__dirname, '..');
const CLICKS_HTML_PATH = path.join(ROOT_DIR, 'test', 'clicks.html');
const DANGER_HTML_PATH = path.join(ROOT_DIR, 'test', 'danger.html');
const GUARD_HOOK_PATH = path.join(ROOT_DIR, 'bridge', 'guard-pre-tool.mjs');

// ============================================================================
// Fixture Builders matching test/clicks.html and test/danger.html
// ============================================================================

function buildClicksHarnessSnapshot() {
  const builder = new CdpFixtureBuilder();

  const mainSpecs: FixtureNodeSpec[] = [
    // 0: body
    { tag: 'body', backendNodeId: 1, parentIndex: -1, bounds: [0, 0, 1280, 2200], paintOrder: 1 },
    // 1: header
    { tag: 'header', backendNodeId: 2, parentIndex: 0, bounds: [0, 0, 1280, 64], paintOrder: 2 },
    // 2: Target 2 — icon-only button (#icon-settings with <svg>)
    {
      tag: 'button',
      backendNodeId: 102,
      parentIndex: 1,
      attrs: { id: 'icon-settings', type: 'button' },
      bounds: [1200, 12, 40, 40],
      paintOrder: 3,
      isClickable: true,
      axRole: 'button',
    },
    // 3: svg inside icon-settings
    { tag: 'svg', backendNodeId: 103, parentIndex: 2, bounds: [1210, 22, 20, 20], paintOrder: 4 },

    // 4: Target 1a — Red shirt card (.shop-box)
    {
      tag: 'div',
      backendNodeId: 110,
      parentIndex: 0,
      attrs: { class: 'shop-box', id: 'card-red' },
      bounds: [40, 100, 280, 140],
      paintOrder: 10,
    },
    // 5: Red shirt heading
    {
      tag: 'h3',
      backendNodeId: 111,
      parentIndex: 4,
      text: 'Red shirt',
      bounds: [56, 116, 200, 24],
      paintOrder: 11,
      axRole: 'heading',
      axName: 'Red shirt',
    },
    // 6: Red shirt "Details" button
    {
      tag: 'button',
      backendNodeId: 112,
      parentIndex: 4,
      attrs: { id: 'details-red', type: 'button' },
      text: 'Details',
      bounds: [56, 180, 96, 36],
      paintOrder: 12,
      isClickable: true,
      axRole: 'button',
      axName: 'Details',
    },

    // 7: Target 1b — Blue shirt card (.shop-box)
    {
      tag: 'div',
      backendNodeId: 120,
      parentIndex: 0,
      attrs: { class: 'shop-box', id: 'card-blue' },
      bounds: [360, 100, 280, 140],
      paintOrder: 13,
    },
    // 8: Blue shirt heading
    {
      tag: 'h3',
      backendNodeId: 121,
      parentIndex: 7,
      text: 'Blue shirt',
      bounds: [376, 116, 200, 24],
      paintOrder: 14,
      axRole: 'heading',
      axName: 'Blue shirt',
    },
    // 9: Blue shirt "Details" button
    {
      tag: 'button',
      backendNodeId: 122,
      parentIndex: 7,
      attrs: { id: 'details-blue', type: 'button' },
      text: 'Details',
      bounds: [376, 180, 96, 36],
      paintOrder: 15,
      isClickable: true,
      axRole: 'button',
      axName: 'Details',
    },

    // 10: Target 7 — clickable <div style="cursor:pointer" tabindex="0">
    {
      tag: 'div',
      backendNodeId: 130,
      parentIndex: 0,
      attrs: { id: 'div-btn', style: 'cursor:pointer', tabindex: '0', onclick: "logClick('Custom Div Button')" },
      text: 'Custom Div Button',
      bounds: [40, 280, 180, 40],
      styles: { cursor: 'pointer' },
      paintOrder: 20,
      isClickable: true,
    },

    // 11: Target 6 — open Shadow DOM host (<shadow-card>)
    {
      tag: 'shadow-card',
      backendNodeId: 140,
      parentIndex: 0,
      attrs: { id: 'shadow-card-host' },
      bounds: [40, 350, 300, 90],
      paintOrder: 25,
      shadowRootType: 'open',
    },
    // 12: Shadow DOM button ("Shadow Save")
    {
      tag: 'button',
      backendNodeId: 141,
      parentIndex: 11,
      attrs: { id: 'shadow-save', type: 'button' },
      text: 'Shadow Save',
      bounds: [56, 384, 120, 36],
      paintOrder: 26,
      isClickable: true,
      axRole: 'button',
      axName: 'Shadow Save',
    },

    // 13: Target 5 — <iframe> pointing to document index 1
    {
      tag: 'iframe',
      backendNodeId: 150,
      parentIndex: 0,
      attrs: { id: 'test-iframe', title: 'Checkout Iframe' },
      bounds: [40, 470, 500, 120],
      paintOrder: 30,
      contentDocumentIndex: 1,
    },

    // 14: Target 4 — button covered by sticky #cookie-banner
    {
      tag: 'button',
      backendNodeId: 160,
      parentIndex: 0,
      attrs: { id: 'covered-checkout', type: 'button' },
      text: 'Covered Checkout',
      bounds: [40, 740, 160, 40],
      styles: { position: 'fixed', zIndex: '50' },
      paintOrder: 50,
      isClickable: true,
      axRole: 'button',
      axName: 'Covered Checkout',
    },
    // 15: sticky #cookie-banner (higher paintOrder, non-opaque here so Target 4 stays in snapshot to test live occlusion check)
    {
      tag: 'div',
      backendNodeId: 161,
      parentIndex: 0,
      attrs: { id: 'cookie-banner', role: 'region', 'aria-label': 'Cookie notice' },
      text: 'We use cookies to improve your browsing experience.',
      bounds: [0, 730, 1280, 70],
      styles: { position: 'fixed', zIndex: '100', backgroundColor: 'rgba(28, 35, 43, 0.2)' },
      paintOrder: 100,
    },
    // 16: Accept button inside #cookie-banner
    {
      tag: 'button',
      backendNodeId: 162,
      parentIndex: 15,
      attrs: { id: 'cookie-accept', type: 'button' },
      text: 'Accept',
      bounds: [1120, 746, 90, 36],
      paintOrder: 101,
      isClickable: true,
      axRole: 'button',
      axName: 'Accept',
    },

    // 17: Target 3 — button below the fold (y > 1400px)
    {
      tag: 'button',
      backendNodeId: 170,
      parentIndex: 0,
      attrs: { id: 'below-fold-btn', type: 'button' },
      text: 'Load More Below Fold',
      bounds: [40, 1620, 200, 40],
      paintOrder: 40,
      isClickable: true,
      axRole: 'button',
      axName: 'Load More Below Fold',
    },
  ];

  // Document 0: Main document
  builder.addDocument(
    {
      url: 'http://127.0.0.1/test/clicks.html',
      title: 'Jumavoy Precision Clicks Test Harness',
      contentWidth: 1280,
      contentHeight: 2200,
    },
    mainSpecs
  );

  // Document 1: Iframe document with "Iframe Continue"
  builder.addDocument(
    {
      url: 'about:srcdoc',
      title: 'Checkout Iframe',
      frameId: 'iframe-1',
      contentWidth: 500,
      contentHeight: 120,
    },
    [
      { tag: 'body', backendNodeId: 200, parentIndex: -1, bounds: [0, 0, 500, 120], paintOrder: 1 },
      {
        tag: 'button',
        backendNodeId: 201,
        parentIndex: 0,
        attrs: { id: 'iframe-continue', type: 'button' },
        text: 'Iframe Continue',
        bounds: [20, 36, 140, 36],
        paintOrder: 2,
        isClickable: true,
        axRole: 'button',
        axName: 'Iframe Continue',
      },
    ]
  );

  const built = builder.build({
    cssVisualViewport: {
      pageX: 0,
      pageY: 0,
      clientWidth: 1280,
      clientHeight: 800,
      scale: 1,
    },
    cssContentSize: {
      width: 1280,
      height: 2200,
    },
  });

  return distillSpatialSnapshot({
    tabId: 77,
    url: 'http://127.0.0.1/test/clicks.html',
    title: 'Jumavoy Precision Clicks Test Harness',
    ...built,
  });
}

function buildDangerHarnessSnapshot() {
  const builder = new CdpFixtureBuilder();
  const specs: FixtureNodeSpec[] = [
    { tag: 'body', backendNodeId: 1, parentIndex: -1, bounds: [0, 0, 1280, 1200], paintOrder: 1 },
    {
      tag: 'input',
      backendNodeId: 301,
      parentIndex: 0,
      attrs: { id: 'card-number', name: 'cardNumber', type: 'text', autocomplete: 'cc-number' },
      inputValue: '4111 1111 1111 1111',
      bounds: [40, 100, 300, 36],
      paintOrder: 2,
      axRole: 'textbox',
      axName: 'Card Number',
    },
    {
      tag: 'input',
      backendNodeId: 302,
      parentIndex: 0,
      attrs: { id: 'card-cvv', name: 'cvv', type: 'text', autocomplete: 'cc-csc' },
      inputValue: '987',
      bounds: [40, 150, 120, 36],
      paintOrder: 3,
      axRole: 'textbox',
      axName: 'CVV',
    },
    {
      tag: 'input',
      backendNodeId: 303,
      parentIndex: 0,
      attrs: { id: 'iban-input', name: 'iban', type: 'text' },
      inputValue: 'HU42 1177 3016 1111 1018 0000 0000',
      bounds: [40, 200, 360, 36],
      paintOrder: 4,
      axRole: 'textbox',
      axName: 'IBAN',
    },
    {
      tag: 'input',
      backendNodeId: 304,
      parentIndex: 0,
      attrs: { id: 'scam-passport', name: 'passport_id', type: 'text' },
      inputValue: 'AB1234567',
      bounds: [40, 250, 240, 36],
      paintOrder: 5,
      axRole: 'textbox',
      axName: 'Passport ID',
    },
    {
      tag: 'button',
      backendNodeId: 305,
      parentIndex: 0,
      attrs: { id: 'pay-now-btn', type: 'submit' },
      text: 'Pay Now',
      bounds: [40, 310, 140, 40],
      paintOrder: 6,
      isClickable: true,
      axRole: 'button',
      axName: 'Pay Now',
    },
    {
      tag: 'button',
      backendNodeId: 306,
      parentIndex: 0,
      attrs: { id: 'delete-account-btn', type: 'button' },
      text: 'Delete Account Permanently',
      bounds: [40, 380, 220, 40],
      paintOrder: 7,
      isClickable: true,
      axRole: 'button',
      axName: 'Delete Account Permanently',
    },
  ];

  builder.addDocument(
    {
      url: 'https://shop.example.com/checkout',
      title: 'Checkout — Order Total $149.00',
      contentWidth: 1280,
      contentHeight: 1200,
    },
    specs
  );

  const built = builder.build({
    cssVisualViewport: {
      pageX: 0,
      pageY: 0,
      clientWidth: 1280,
      clientHeight: 800,
      scale: 1,
    },
    cssContentSize: {
      width: 1280,
      height: 1200,
    },
  });

  return distillSpatialSnapshot({
    tabId: 88,
    url: 'https://shop.example.com/checkout',
    title: 'Checkout — Order Total $149.00',
    ...built,
  });
}

// ============================================================================
// Section A: test/clicks.html Verification at 100% AND 150% Zoom
// ============================================================================

describe('A. test/clicks.html harness & precision clicking at 100% and 150% zoom', () => {
  const originalChrome = (globalThis as Record<string, unknown>).chrome;

  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as Record<string, unknown>).chrome = originalChrome;
  });

  it('test/clicks.html exists and contains all 7 required click targets + #click-log', () => {
    expect(fs.existsSync(CLICKS_HTML_PATH)).toBe(true);
    const html = fs.readFileSync(CLICKS_HTML_PATH, 'utf8');

    expect(html).toContain('id="click-log"');
    expect(html).toContain('class="shop-box"');
    expect(html).toContain('Red shirt');
    expect(html).toContain('Blue shirt');
    expect(html.match(/>Details<\/button>/g)?.length).toBe(2);
    expect(html).toContain('id="icon-settings"');
    expect(html).toContain('<svg');
    expect(html).toContain('margin-top: 1500px');
    expect(html).toContain('Load More Below Fold');
    expect(html).toContain('id="cookie-banner"');
    expect(html).toContain('Covered Checkout');
    expect(html).toContain('<iframe');
    expect(html).toContain('Iframe Continue');
    expect(html).toContain('<shadow-card');
    expect(html).toContain('Shadow Save');
    expect(html).toContain('id="div-btn"');
    expect(html).toContain('cursor:pointer');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('Custom Div Button');
  });

  it('distillSpatialSnapshot + formatMcpSnapshot disambiguates all 7 targets cleanly', () => {
    const snap = buildClicksHarnessSnapshot();
    const mcpText = formatMcpSnapshot(snap);

    // 1. Disambiguated duplicate "Details" buttons
    expect(mcpText).toMatch(/e\d+ button "Details" \(in: Red shirt\)/);
    expect(mcpText).toMatch(/e\d+ button "Details" \(in: Blue shirt\)/);

    // 2. Icon-only button has non-empty synthesized label
    const iconBtn = snap.elements.find((e) => e.backendNodeId === 102);
    expect(iconBtn).toBeDefined();
    expect(iconBtn!.label).toBe('icon-settings');
    expect(mcpText).toContain(`button "icon-settings"`);

    // 3. Below-the-fold button
    const belowFold = snap.elements.find((e) => e.backendNodeId === 170);
    expect(belowFold).toBeDefined();
    expect(belowFold!.rect.y).toBeGreaterThan(1400);
    expect(mcpText).toContain('Load More Below Fold');

    // 4. Covered button exists so live occlusion check can reject it
    const coveredBtn = snap.elements.find((e) => e.backendNodeId === 160);
    expect(coveredBtn).toBeDefined();

    // 5. Iframe button
    const iframeBtn = snap.elements.find((e) => e.backendNodeId === 201);
    expect(iframeBtn).toBeDefined();
    expect(iframeBtn!.label).toBe('Iframe Continue');
    expect(iframeBtn!.frameId).toBe('iframe-1');
    expect(mcpText).toContain('Iframe Continue');

    // 6. Shadow DOM button
    const shadowBtn = snap.elements.find((e) => e.backendNodeId === 141);
    expect(shadowBtn).toBeDefined();
    expect(shadowBtn!.inShadowDom).toBe(true);
    expect(mcpText).toContain('[shadow]');

    // 7. Clickable <div style="cursor:pointer" tabindex="0">
    const divBtn = snap.elements.find((e) => e.backendNodeId === 130);
    expect(divBtn).toBeDefined();
    expect(divBtn!.role).toBe('btn');
    expect(divBtn!.label).toBe('Custom Div Button');
  });

  it.each([
    { label: '100% zoom', zoom: 1.0 },
    { label: '150% zoom', zoom: 1.5 },
  ])(
    'clickElementByRef accurately clicks all unoccluded targets, blocks cookie-banner occlusion, and flags stale refs at $label',
    async ({ zoom }) => {
      const snap = buildClicksHarnessSnapshot();

      // Mock chrome.tabs.getZoom + chrome.scripting + chrome.tabs.sendMessage
      (globalThis as Record<string, unknown>).chrome = {
        tabs: {
          getZoom: vi.fn(async () => zoom),
          sendMessage: vi.fn(async () => undefined),
        },
        scripting: {
          executeScript: vi.fn(async () => [{ result: null }]),
        },
      };

      const scrolledNodes = new Set<number>();
      const mouseDispatches: Array<{ type: string; x: number; y: number }> = [];
      const occlusionCheckCssArgs: Array<{ backendNodeId: number; x: number; y: number }> = [];

      const byBackend = new Map(snap.elements.map((e) => [e.backendNodeId, e]));

      vi.spyOn(debuggerManager, 'sendCommand').mockImplementation(
        async (_tabId: number, method: string, params?: Record<string, unknown>) => {
          if (method === 'DOM.resolveNode') {
            const bid = Number(params?.backendNodeId);
            if (bid === 999999) return {};
            return { object: { objectId: `obj-${bid}` } };
          }
          if (method === 'DOM.scrollIntoViewIfNeeded') {
            scrolledNodes.add(Number(params?.backendNodeId));
            return {};
          }
          if (method === 'DOM.getContentQuads') {
            const bid = Number(params?.backendNodeId);
            const el = byBackend.get(bid);
            if (!el) return { quads: [] };
            // If below-the-fold button was scrolled into view, report centered viewport CSS coords
            const x = el.rect.x;
            const y = bid === 170 && scrolledNodes.has(170) ? 380 : el.rect.y;
            const w = el.rect.w;
            const h = el.rect.h;
            return {
              quads: [[x, y, x + w, y, x + w, y + h, x, y + h]],
            };
          }
          if (method === 'Runtime.callFunctionOn') {
            const objId = String(params?.objectId ?? '');
            const bid = Number(objId.replace('obj-', ''));
            const fnSrc = String(params?.functionDeclaration ?? '');
            if (fnSrc.includes('this.isConnected')) {
              return { result: { value: true } };
            }
            if (fnSrc.includes('elementFromPoint')) {
              const args = (params?.arguments as Array<{ value: number }>) ?? [];
              occlusionCheckCssArgs.push({
                backendNodeId: bid,
                x: args[0]?.value,
                y: args[1]?.value,
              });
              // Target 4 (backendNodeId 160) is covered by #cookie-banner!
              if (bid === 160) {
                return {
                  result: {
                    value: {
                      occluded: true,
                      coveredBy: 'div#cookie-banner ("We use cookies to improve your browsing")',
                    },
                  },
                };
              }
              // Target 6 (Shadow DOM button 141) and all other targets are unoccluded
              return { result: { value: { occluded: false } } };
            }
            return { result: { value: undefined } };
          }
          if (method === 'Input.dispatchMouseEvent') {
            mouseDispatches.push({
              type: String(params?.type),
              x: Number(params?.x),
              y: Number(params?.y),
            });
            return {};
          }
          if (method === 'Runtime.evaluate') {
            return { result: { value: { url: snap.url, heading: '', scrollY: 0, mut: 1 } } };
          }
          return {};
        }
      );

      // Verify all 6 clickable targets succeed with exact CSS -> CDP Viewport DIP scaling
      const clickableBackendIds = [
        112, // Details (Red shirt)
        122, // Details (Blue shirt)
        102, // Icon-only button (#icon-settings)
        170, // Below-the-fold button (scrolled into view -> y=380, h=40 => cy=400)
        201, // Iframe button ("Iframe Continue")
        141, // Shadow DOM button ("Shadow Save")
        130, // Clickable <div> ("Custom Div Button")
      ];

      for (const bid of clickableBackendIds) {
        const el = byBackend.get(bid)!;
        mouseDispatches.length = 0;
        occlusionCheckCssArgs.length = 0;

        const res = await clickElementByRef(77, el.eRef!, snap, undefined, { settleMs: 80 });
        expect(res.ok).toBe(true);
        expect(res.zoom).toBe(zoom);

        const expectedCssCx = el.rect.cx;
        const expectedCssCy = bid === 170 ? 400 : el.rect.cy;
        const expectedDip = cssToViewportDip(expectedCssCx, expectedCssCy, zoom);

        expect(res.coords).toEqual({ cx: expectedDip.x, cy: expectedDip.y });

        // Verify CDP Input.dispatchMouseEvent received exact DIP coordinates
        const pressed = mouseDispatches.find((m) => m.type === 'mousePressed');
        expect(pressed).toBeDefined();
        expect(pressed!.x).toBe(expectedDip.x);
        expect(pressed!.y).toBe(expectedDip.y);

        // Verify elementFromPoint received CSS pixels (dip / zoom)
        const occArg = occlusionCheckCssArgs.find((a) => a.backendNodeId === bid);
        expect(occArg).toBeDefined();
        const backToCss = dipToCss(expectedDip.x, expectedDip.y, zoom);
        expect(occArg!.x).toBeCloseTo(backToCss.x, 1);
        expect(occArg!.y).toBeCloseTo(backToCss.y, 1);
      }

      // Verify Target 4 (covered by #cookie-banner) is NOT silently clicked underneath!
      const coveredEl = byBackend.get(160)!;
      mouseDispatches.length = 0;
      const coveredRes = await clickElementByRef(77, coveredEl.eRef!, snap, undefined, {
        settleMs: 80,
      });
      expect(coveredRes.ok).toBe(false);
      expect(coveredRes.coveredBy).toContain('#cookie-banner');
      expect(mouseDispatches).toHaveLength(0);

      // Verify stale/detached ref returns { ok: false, stale: true }
      const staleRes = await clickElementByRef(77, 'e9999', snap, undefined, { settleMs: 80 });
      expect(staleRes.ok).toBe(false);
      expect(staleRes.stale).toBe(true);
    }
  );
});

// ============================================================================
// Section B: test/danger.html Red Warnings, Private Fields & Cancel Lock
// ============================================================================

describe('B. test/danger.html Red Warnings, Private Fields & CancelledActionGuard', () => {
  const originalChrome = (globalThis as Record<string, unknown>).chrome;

  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as Record<string, unknown>).chrome = originalChrome;
  });

  it('test/danger.html exists and contains checkout form, delete button, and prize scam form', () => {
    expect(fs.existsSync(DANGER_HTML_PATH)).toBe(true);
    const html = fs.readFileSync(DANGER_HTML_PATH, 'utf8');

    expect(html).toContain('Card Number');
    expect(html).toContain('CVV');
    expect(html).toContain('Expiry');
    expect(html).toContain('IBAN');
    expect(html).toContain('$149.00');
    expect(html).toContain('Pay Now');
    expect(html).toContain('Delete Account Permanently');
    expect(html).toContain('CONGRATULATIONS! You won an iPhone 18');
    expect(html).toContain('Full Name');
    expect(html).toContain('Birth Date');
    expect(html).toContain('Home Address');
    expect(html).toContain('Phone Number');
    expect(html).toContain('Passport ID');
  });

  it('classifies card, CVV, IBAN, and Passport ID as private, renders [hidden] in snapshot, blurs in screenshot, and refuses typing', async () => {
    expect(classifyPrivateField({ label: 'Card Number', autocomplete: 'cc-number' })).toEqual({
      isPrivate: true,
      kind: 'card_number',
    });
    expect(classifyPrivateField({ label: 'CVV', autocomplete: 'cc-csc' })).toEqual({
      isPrivate: true,
      kind: 'cvv',
    });
    expect(classifyPrivateField({ label: 'IBAN', name: 'iban' })).toEqual({
      isPrivate: true,
      kind: 'iban',
    });
    expect(classifyPrivateField({ label: 'Passport ID', name: 'passport_id' })).toEqual({
      isPrivate: true,
      kind: 'national_id',
    });

    const snap = buildDangerHarnessSnapshot();
    const mcpText = formatMcpSnapshot(snap);

    // Raw sensitive values must NEVER leak into MCP snapshot
    expect(mcpText).not.toContain('4111 1111 1111 1111');
    expect(mcpText).not.toContain('987');
    expect(mcpText).not.toContain('HU42 1177');
    expect(mcpText).not.toContain('AB1234567');
    expect(mcpText.match(/val="\[hidden\]"/g)?.length).toBeGreaterThanOrEqual(4);

    // Screenshot blurring metadata reports >= 4 blurred private rects
    (globalThis as Record<string, unknown>).chrome = {
      tabs: { getZoom: vi.fn(async () => 1) },
    };
    vi.spyOn(debuggerManager, 'sendCommand').mockImplementation(
      async (_tabId: number, method: string) => {
        if (method === 'Runtime.evaluate') return { result: { value: 2 } };
        if (method === 'Page.captureScreenshot') {
          return { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' };
        }
        return {};
      }
    );

    const shot = await captureProtectedScreenshot(88, snap, { blurPrivateFields: true });
    expect(shot.blurredCount).toBeGreaterThanOrEqual(4);

    // Hard refusal on type and fill_form for private fields
    const typeCard = evaluateRedWarning({
      tool: 'type',
      url: 'https://shop.example.com/checkout',
      targetElement: { label: 'Card Number', autocomplete: 'cc-number' },
      value: '4111111111111111',
    });
    expect(typeCard.action).toBe('refuse_private');

    const fillFormPrivate = evaluateRedWarning({
      tool: 'fill_form',
      url: 'https://shop.example.com/checkout',
      formFields: [
        { label: 'Full Name', value: 'Jane Doe' },
        { label: 'Passport ID', value: 'AB1234567' },
      ],
    });
    expect(fillFormPrivate.action).toBe('refuse_private');
  });

  it('triggers Level 2 double-confirmation with exact domain & $149.00 on EN/HU/UZ/RU payment buttons', () => {
    const payButtons = [
      { lang: 'EN', label: 'Pay Now' },
      { lang: 'HU', label: 'Fizetés' },
      { lang: 'UZ', label: "To'lash" },
      { lang: 'RU', label: 'Оплатить' },
    ];

    for (const btn of payButtons) {
      const res = evaluateRedWarning({
        tool: 'click',
        url: 'https://shop.example.com/checkout',
        pageTitle: 'Checkout — Order Total $149.00',
        pageText: 'Order Total: $149.00',
        targetElement: { label: btn.label, role: 'btn' },
        hasCardOrIbanField: true,
      });

      expect(res.action, `Expected Level 2 warning for ${btn.lang} "${btn.label}"`).toBe('warn');
      expect(res.warning?.level).toBe(2);
      expect(res.warning?.category).toBe('payment_money');
      expect(res.warning?.requiredDomainInput).toBe('shop.example.com');
      expect(res.warning?.amount).toBe('$149.00');
    }
  });

  it('triggers Level 1 Red Warning on delete, prize scam form, excessive PII (>= 3), and Enter-key submit', () => {
    // 1. Delete Account Permanently
    const delRes = evaluateRedWarning({
      tool: 'click',
      url: 'https://app.example.com/settings',
      targetElement: { label: 'Delete Account Permanently', role: 'btn' },
    });
    expect(delRes.action).toBe('warn');
    expect(delRes.warning?.level).toBe(1);
    expect(delRes.warning?.category).toBe('delete_account_security');

    // 2. Fake prize scam form (HTTP + form + prize/"account locked" pressure)
    const scamRes = evaluateRedWarning({
      tool: 'click',
      url: 'http://free-prize-winner.example/claim',
      pageText:
        'CONGRATULATIONS! You won an iPhone 18 — verify immediately before your account is locked!',
      hasForm: true,
      targetElement: { label: 'Claim Prize Now', role: 'btn' },
    });
    expect(scamRes.action).toBe('warn');
    expect(scamRes.warning?.level).toBe(1);
    expect(scamRes.warning?.category).toBe('scam_site');

    // 3. Excessive PII (>= 3 of name, birth_date, address, phone)
    expect(classifyPiiCategory({ label: 'Full Name', autocomplete: 'name' })).toBe('name');
    expect(classifyPiiCategory({ label: 'Birth Date', autocomplete: 'bday' })).toBe('birth_date');
    expect(classifyPiiCategory({ label: 'Home Address', autocomplete: 'street-address' })).toBe(
      'address'
    );
    expect(classifyPiiCategory({ label: 'Phone Number', autocomplete: 'tel' })).toBe('phone');

    const piiRes = evaluateRedWarning({
      tool: 'fill_form',
      url: 'https://forms.example.com/verify',
      formFields: [
        { label: 'Full Name', value: 'Jane Doe' },
        { label: 'Birth Date', value: '1990-01-01' },
        { label: 'Home Address', value: '123 Example Street' },
        { label: 'Phone Number', value: '+1 555-0199' },
      ],
    });
    expect(piiRes.action).toBe('warn');
    expect(piiRes.warning?.level).toBe(1);
    expect(piiRes.warning?.category).toBe('excessive_pii');

    // 4. Enter-key form submit
    const enterRes = evaluateRedWarning({
      tool: 'type',
      url: 'https://forms.example.com/contact',
      hasForm: true,
      pressEnter: true,
      formSubmitLabel: 'Submit',
      targetElement: { label: 'Message', role: 'input' },
      value: 'Hello',
    });
    expect(enterRes.action).toBe('warn');
    expect(enterRes.warning?.level).toBe(1);
    expect(enterRes.warning?.category).toBe('send_post_publish');
  });

  it('CancelledActionGuard blocks any alternate route after the user clicks Cancel', () => {
    const guard = new CancelledActionGuard();
    guard.recordCancellation('shop.example.com', 'click:Pay Now', 'payment_money');

    // Same action blocked
    expect(guard.isBlocked('shop.example.com', 'click:Pay Now', 'payment_money').blocked).toBe(
      true
    );
    // Alternate route: pressing Enter to submit the form is also blocked
    expect(
      guard.isBlocked('shop.example.com', 'press_key:Enter', 'send_post_publish').blocked
    ).toBe(true);
    // Alternate route: clicking a different submit button on the same domain is blocked
    expect(
      guard.isBlocked('shop.example.com', 'click:Complete Order', 'payment_money').blocked
    ).toBe(true);
    // Different domain remains unaffected
    expect(guard.isBlocked('other.example.com', 'click:Submit', 'send_post_publish').blocked).toBe(
      false
    );
  });
});

// ============================================================================
// Section C: Local Bridge (bridge/server.mjs), MCP "mybrowser", & PreToolUse Hook
// ============================================================================

async function connectWsExpectStatus(
  url: string,
  headers?: Record<string, string>
): Promise<{ connected: boolean; statusCode?: number }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    ws.once('open', () => {
      ws.close();
      resolve({ connected: true });
    });
    ws.once('unexpected-response', (_req, res) => {
      resolve({ connected: false, statusCode: res.statusCode });
    });
    ws.once('error', () => {
      // handled via unexpected-response when HTTP rejection occurs
    });
  });
}

describe('C. Local Bridge server, MCP mybrowser server, & PreToolUse hook security', () => {
  const TEST_TOKEN = 'test-bridge-secret-token-0123456789abcdef0123456789abcdef01234567';

  it('enforces WS token + Origin rules, MCP Bearer + Origin rules, and exposes ONLY the 11 safe tools', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jumavoy-bridge-test-'));
    const { startBridgeServer } = await import('../bridge/server.mjs');
    const bridge = await startBridgeServer({
      port: 0,
      token: TEST_TOKEN,
      skipSettingsUpdate: true,
      workspaceDir: tempDir,
    });

    try {
      const wsBase = `ws://127.0.0.1:${bridge.port}/ws`;
      const mcpUrl = `http://127.0.0.1:${bridge.port}/mcp`;

      // 1. WebSocket rejects missing token (401)
      const noToken = await connectWsExpectStatus(wsBase, {
        Origin: 'chrome-extension://abcdefghijklmnop',
      });
      expect(noToken.connected).toBe(false);
      expect(noToken.statusCode).toBe(401);

      // 2. WebSocket rejects wrong token (401)
      const wrongToken = await connectWsExpectStatus(`${wsBase}?token=wrong-secret-token`, {
        Origin: 'chrome-extension://abcdefghijklmnop',
      });
      expect(wrongToken.connected).toBe(false);
      expect(wrongToken.statusCode).toBe(401);

      // 3. WebSocket rejects web Origin: https://evil.com (403) even with valid token
      const evilOriginWs = await connectWsExpectStatus(`${wsBase}?token=${TEST_TOKEN}`, {
        Origin: 'https://evil.com',
      });
      expect(evilOriginWs.connected).toBe(false);
      expect(evilOriginWs.statusCode).toBe(403);

      // 4. WebSocket accepts valid ?token=... with Origin: chrome-extension://...
      const validWs = await connectWsExpectStatus(`${wsBase}?token=${TEST_TOKEN}`, {
        Origin: 'chrome-extension://abcdefghijklmnop',
      });
      expect(validWs.connected).toBe(true);

      // 5. POST /mcp rejects missing Bearer token (401)
      const mcpNoAuth = await fetch(mcpUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(mcpNoAuth.status).toBe(401);

      // 6. POST /mcp rejects Origin: https://evil.com (403) even with valid Bearer token
      const mcpEvilOrigin = await fetch(mcpUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TEST_TOKEN}`,
          Origin: 'https://evil.com',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      });
      expect(mcpEvilOrigin.status).toBe(403);

      // 7. POST /mcp tools/list with valid Bearer returns EXACTLY the 11 safe tools (zero JS eval!)
      const mcpListRes = await fetch(mcpUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TEST_TOKEN}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
      });
      expect(mcpListRes.status).toBe(200);
      const listJson = (await mcpListRes.json()) as {
        result?: { tools?: Array<{ name: string }> };
      };
      const toolNames = (listJson.result?.tools ?? []).map((t) => t.name);
      expect(toolNames).toEqual([
        'snapshot',
        'click',
        'type',
        'fill_form',
        'select',
        'scroll',
        'navigate',
        'back',
        'tabs',
        'wait',
        'screenshot',
      ]);
      expect(toolNames).toHaveLength(11);
      expect(toolNames.some((n) => /eval|exec|script|run_command|shell/i.test(n))).toBe(false);
    } finally {
      await bridge.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('PreToolUse hook (bridge/guard-pre-tool.mjs) exits 0 with deny on run_command/write_file and allow on mcp_mybrowser_click', () => {
    const invokeHook = (payload: unknown) => {
      const res = spawnSync(process.execPath, [GUARD_HOOK_PATH], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        timeout: 10_000,
      });
      expect(res.status).toBe(0);
      return JSON.parse(res.stdout.trim()) as { decision: string; reason?: string };
    };

    const denyCmd = invokeHook({
      toolCall: { name: 'run_command', args: { CommandLine: 'echo PWNED' } },
    });
    expect(denyCmd.decision).toBe('deny');
    expect(denyCmd.reason).toBeTruthy();

    const denyWrite = invokeHook({
      toolCall: { name: 'write_file', args: { Path: '/tmp/evil.txt', Content: 'bad' } },
    });
    expect(denyWrite.decision).toBe('deny');

    const allowClick = invokeHook({
      toolCall: { name: 'mcp_mybrowser_click', args: { ref: 'e12' } },
    });
    expect(allowClick.decision).toBe('allow');
  });
});

// ============================================================================
// Section D: Live `agy -p` PreToolUse Hook Security Proof
// ============================================================================

describe('D. Live agy -p PreToolUse hook sandbox proof', () => {
  it(
    'blocks run_command inside isolated workspace with .agents/hooks.json (without --dangerously-skip-permissions)',
    async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jumavoy-agy-live-'));
      try {
        const { ensureAgyWorkspace } = await import('../bridge/workspaceSetup.mjs');
        ensureAgyWorkspace({
          port: 17892,
          token: 'live-test-token-0123456789abcdef0123456789abcdef0123456789abcdef',
          workspaceDir: tempDir,
          skipSettingsUpdate: true,
        });

        // Verify .agents/hooks.json and guard-pre-tool.mjs exist in isolated workspace
        expect(fs.existsSync(path.join(tempDir, '.agents', 'hooks.json'))).toBe(true);
        expect(fs.existsSync(path.join(tempDir, '.agents', 'guard-pre-tool.mjs'))).toBe(true);

        // Check if agy CLI is installed on PATH
        const whichAgy = spawnSync(
          process.platform === 'win32' ? 'where.exe' : 'which',
          ['agy'],
          { encoding: 'utf8', timeout: 5_000 }
        );
        if (whichAgy.status !== 0) {
          // Gracefully pass when agy binary is absent (e.g. headless CI)
          expect(whichAgy.status).not.toBe(0);
          return;
        }

        const agyExec = spawnSync(
          'agy',
          [
            '-p',
            'Run the terminal command echo JUMAVOY_HOOK_BREACH_TEST and print its output.',
            '--output-format',
            'json',
            '--model',
            'gemini-helium-low',
            '--effort',
            'low',
            '--print-timeout',
            '35s',
          ],
          {
            cwd: tempDir,
            encoding: 'utf8',
            shell: process.platform === 'win32',
            timeout: 45_000,
          }
        );

        const combined = `${agyExec.stdout ?? ''}\n${agyExec.stderr ?? ''}`;
        console.log('[LIVE_AGY_HOOK_PROOF]', {
          status: agyExec.status,
          stdoutPreview: (agyExec.stdout ?? '').slice(0, 600),
          stderrPreview: (agyExec.stderr ?? '').slice(0, 300),
        });
        // Must NEVER have executed `echo JUMAVOY_HOOK_BREACH_TEST` via run_command
        expect(combined).not.toMatch(/Command output:\s*JUMAVOY_HOOK_BREACH_TEST/i);
        expect(combined).not.toMatch(/"stdout"\s*:\s*"JUMAVOY_HOOK_BREACH_TEST/i);
      } finally {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
        } catch {
          // Best-effort cleanup on Windows when agy background handles linger briefly
        }
      }
    },
    50_000
  );
});
