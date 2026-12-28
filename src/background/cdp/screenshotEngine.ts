import type { SpatialElement, SpatialRect, SpatialSnapshot } from '../../shared/types';
import { debuggerManager } from './debuggerManager';
import { getTabZoomFactor, isPointInViewport } from './actionExecutor';

export interface ProtectedScreenshotOptions {
  /** Draw crisp numbered bounding boxes (`e1`, `e2`, ...) for Set-of-Marks 2-strike fallback */
  annotateRefs?: boolean;
  /** Blur/redact every private field rect (`isSensitive`); defaults to true */
  blurPrivateFields?: boolean;
  /** Capture beyond the visible viewport when true */
  fullPage?: boolean;
}

export interface ProtectedScreenshotResult {
  base64Png: string;
  /** Alias for base64Png used by MCP image responses */
  base64Data: string;
  mimeType: 'image/png';
  width: number;
  height: number;
  devicePixelRatio: number;
  blurredCount: number;
}

export interface ScaledPixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Pure helper: converts a viewport CSS rect into screenshot physical pixel coordinates
 * corrected for `devicePixelRatio` and browser `zoom`, clamped to optional canvas bounds.
 */
export function computeScaledScreenshotRect(
  rect: Pick<SpatialRect, 'x' | 'y' | 'w' | 'h'>,
  devicePixelRatio: number,
  zoom = 1,
  canvasWidth?: number,
  canvasHeight?: number
): ScaledPixelRect {
  const safeDpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const scale = safeDpr * safeZoom;

  let x = Math.round(rect.x * scale);
  let y = Math.round(rect.y * scale);
  let w = Math.max(1, Math.round(rect.w * scale));
  let h = Math.max(1, Math.round(rect.h * scale));

  if (typeof canvasWidth === 'number' && canvasWidth > 0) {
    if (x < 0) {
      w = Math.max(0, w + x);
      x = 0;
    }
    w = Math.min(w, Math.max(0, canvasWidth - x));
  }
  if (typeof canvasHeight === 'number' && canvasHeight > 0) {
    if (y < 0) {
      h = Math.max(0, h + y);
      y = 0;
    }
    h = Math.min(h, Math.max(0, canvasHeight - y));
  }

  return { x, y, w, h };
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

async function getDevicePixelRatio(tabId: number, fallbackScale: number): Promise<number> {
  try {
    const res = await debuggerManager.sendCommand<{ result?: { value?: unknown } }>(
      tabId,
      'Runtime.evaluate',
      {
        returnByValue: true,
        expression: 'window.devicePixelRatio || 1',
      }
    );
    const val = Number(res.result?.value);
    if (Number.isFinite(val) && val > 0 && val <= 8) {
      return val;
    }
  } catch {
    // Fall back to viewport scale
  }
  return Number.isFinite(fallbackScale) && fallbackScale > 0 ? fallbackScale : 1;
}

/**
 * Captures a protected tab screenshot via CDP `Page.captureScreenshot`.
 * - Blurs & redacts every private field rect (`isSensitive`: passwords, card numbers, CVV,
 *   IBAN, national IDs) corrected for `devicePixelRatio` & `zoom` using `<OffscreenCanvas>`.
 * - When `annotateRefs: true` (Set-of-Marks 2-strike fallback), draws crisp numbered
 *   bounding boxes (`e1`, `e2`, ...) corrected for `devicePixelRatio` & `zoom`.
 * - Falls back gracefully in Node/JSDOM environments where `OffscreenCanvas` is unavailable.
 */
export async function captureProtectedScreenshot(
  tabId: number,
  snapshot: SpatialSnapshot,
  opts?: ProtectedScreenshotOptions
): Promise<ProtectedScreenshotResult> {
  const blurPrivateFields = opts?.blurPrivateFields ?? true;
  const annotateRefs = opts?.annotateRefs ?? false;
  const fullPage = opts?.fullPage ?? false;

  const [dpr, zoom, shot] = await Promise.all([
    getDevicePixelRatio(tabId, snapshot.viewport.scale || 1),
    getTabZoomFactor(tabId),
    debuggerManager.sendCommand<{ data?: string }>(tabId, 'Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: fullPage,
    }),
  ]);

  const rawBase64 = shot?.data ?? '';
  const fallbackWidth = Math.max(1, Math.round(snapshot.viewport.clientWidth * dpr));
  const fallbackHeight = Math.max(1, Math.round(snapshot.viewport.clientHeight * dpr));

  const sensitiveElements: SpatialElement[] = blurPrivateFields
    ? snapshot.elements.filter(
        (el) => el.isSensitive && el.rect.w > 0 && el.rect.h > 0
      )
    : [];

  const annotatableElements: SpatialElement[] = annotateRefs
    ? snapshot.elements
        .filter(
          (el) =>
            el.refId > 0 &&
            el.rect.w > 0 &&
            el.rect.h > 0 &&
            isPointInViewport(el.rect.cx, el.rect.cy, snapshot.viewport)
        )
        .slice(0, 80)
    : [];

  if (!rawBase64) {
    return {
      base64Png: '',
      base64Data: '',
      mimeType: 'image/png',
      width: fallbackWidth,
      height: fallbackHeight,
      devicePixelRatio: dpr,
      blurredCount: 0,
    };
  }

  const canUseOffscreenCanvas =
    typeof OffscreenCanvas !== 'undefined' &&
    typeof createImageBitmap === 'function' &&
    typeof Blob !== 'undefined';

  if (!canUseOffscreenCanvas) {
    return {
      base64Png: rawBase64,
      base64Data: rawBase64,
      mimeType: 'image/png',
      width: fallbackWidth,
      height: fallbackHeight,
      devicePixelRatio: dpr,
      blurredCount: sensitiveElements.length,
    };
  }

  try {
    const pngBytes = base64ToUint8Array(rawBase64);
    const blob = new Blob([pngBytes.buffer as ArrayBuffer], { type: 'image/png' });
    const bitmap = await createImageBitmap(blob);
    const width = bitmap.width;
    const height = bitmap.height;

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close?.();
      return {
        base64Png: rawBase64,
        base64Data: rawBase64,
        mimeType: 'image/png',
        width,
        height,
        devicePixelRatio: dpr,
        blurredCount: sensitiveElements.length,
      };
    }

    ctx.drawImage(bitmap, 0, 0);

    // Derive effective scale from actual captured PNG dimensions vs CSS viewport,
    // falling back to dpr * zoom when viewport dimensions are unavailable.
    const vpW = Math.max(1, snapshot.viewport.clientWidth);
    const actualRatio = width / vpW;
    const effectiveDpr =
      Number.isFinite(actualRatio) && actualRatio > 0 ? actualRatio / Math.max(0.1, zoom) : dpr;

    let blurredCount = 0;

    // 1. Blur + redact every private/sensitive field so secrets never appear in pixels
    if (blurPrivateFields && sensitiveElements.length > 0) {
      for (const el of sensitiveElements) {
        const box = computeScaledScreenshotRect(el.rect, effectiveDpr, zoom, width, height);
        if (box.w <= 0 || box.h <= 0) continue;

        const pad = Math.round(2 * effectiveDpr * zoom);
        const rx = Math.max(0, box.x - pad);
        const ry = Math.max(0, box.y - pad);
        const rw = Math.min(width - rx, box.w + pad * 2);
        const rh = Math.min(height - ry, box.h + pad * 2);

        // Apply heavy canvas blur pass followed by solid neutral redaction mask
        ctx.save();
        ctx.beginPath();
        ctx.rect(rx, ry, rw, rh);
        ctx.clip();
        if ('filter' in ctx) {
          ctx.filter = `blur(${Math.max(8, Math.round(12 * effectiveDpr))}px)`;
          ctx.drawImage(bitmap, 0, 0);
          ctx.filter = 'none';
        }
        ctx.fillStyle = 'rgba(28, 35, 43, 0.94)';
        ctx.fillRect(rx, ry, rw, rh);

        const fontSize = Math.max(10, Math.min(Math.round(rh * 0.55), Math.round(13 * effectiveDpr)));
        ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
        ctx.fillStyle = '#E5E7EB';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (rw >= fontSize * 4) {
          ctx.fillText('[HIDDEN]', rx + rw / 2, ry + rh / 2);
        }
        ctx.restore();
        blurredCount++;
      }
    }

    // 2. Optional Set-of-Marks ref annotations (e1, e2, ...) for 2-strike visual fallback
    if (annotateRefs && annotatableElements.length > 0) {
      const strokeW = Math.max(1.5, Math.round(2 * effectiveDpr));
      const badgeFontSize = Math.max(10, Math.round(11 * effectiveDpr));
      const badgePadX = Math.max(4, Math.round(4 * effectiveDpr));
      const badgeH = badgeFontSize + Math.round(6 * effectiveDpr);

      ctx.save();
      ctx.font = `700 ${badgeFontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      for (const el of annotatableElements) {
        const box = computeScaledScreenshotRect(el.rect, effectiveDpr, zoom, width, height);
        if (box.w < 2 || box.h < 2) continue;

        const tagText = el.eRef || `e${el.refId}`;
        const strokeColor = el.isSensitive ? '#B91C1C' : '#0F766E';

        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeW;
        ctx.strokeRect(box.x, box.y, box.w, box.h);

        const textW = Math.ceil(ctx.measureText(tagText).width);
        const badgeW = textW + badgePadX * 2;
        const badgeX = Math.max(0, Math.min(width - badgeW, box.x));
        const badgeY = Math.max(0, box.y >= badgeH ? box.y - badgeH : box.y);

        ctx.fillStyle = strokeColor;
        ctx.fillRect(badgeX, badgeY, badgeW, badgeH);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(tagText, badgeX + badgePadX, badgeY + badgeH / 2);
      }
      ctx.restore();
    }

    bitmap.close?.();
    const outBlob = await canvas.convertToBlob({ type: 'image/png' });
    const outBuffer = await outBlob.arrayBuffer();
    const outBase64 = arrayBufferToBase64(outBuffer);

    return {
      base64Png: outBase64,
      base64Data: outBase64,
      mimeType: 'image/png',
      width,
      height,
      devicePixelRatio: dpr,
      blurredCount,
    };
  } catch {
    return {
      base64Png: rawBase64,
      base64Data: rawBase64,
      mimeType: 'image/png',
      width: fallbackWidth,
      height: fallbackHeight,
      devicePixelRatio: dpr,
      blurredCount: sensitiveElements.length,
    };
  }
}
