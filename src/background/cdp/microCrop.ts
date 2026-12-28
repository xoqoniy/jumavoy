import type { InspectRegionCropArgs, MicroCropResult, SpatialSnapshot } from '../../shared/types';
import { TOKEN_BUDGETS } from '../../shared/constants';
import { debuggerManager } from './debuggerManager';

const MAX_CROP_W = 350;
const MAX_CROP_H = 250;

/**
 * Captures a compact <=350x250px WebP micro-crop centered on a ref_id or (x,y) coordinate.
 * Fits inside Gemini's single 384x384px vision tile -> fixed 258-token ceiling.
 */
export async function captureMicroCrop(
  tabId: number,
  args: InspectRegionCropArgs,
  snapshot: SpatialSnapshot
): Promise<MicroCropResult> {
  let centerX = args.x ?? Math.round(snapshot.viewport.clientWidth / 2);
  let centerY = args.y ?? Math.round(snapshot.viewport.clientHeight / 2);
  let cropW = MAX_CROP_W;
  let cropH = MAX_CROP_H;

  if (typeof args.ref_id === 'number') {
    const el = snapshot.elements.find((e) => e.refId === args.ref_id);
    if (el) {
      centerX = el.rect.cx;
      centerY = el.rect.cy;
      cropW = Math.min(MAX_CROP_W, Math.max(180, el.rect.w + 80));
      cropH = Math.min(MAX_CROP_H, Math.max(120, el.rect.h + 60));
    }
  }

  const vpW = Math.max(1, snapshot.viewport.clientWidth);
  const vpH = Math.max(1, snapshot.viewport.clientHeight);
  cropW = Math.min(MAX_CROP_W, vpW);
  cropH = Math.min(MAX_CROP_H, vpH);

  const clipX = Math.max(0, Math.min(vpW - cropW, Math.round(centerX - cropW / 2)));
  const clipY = Math.max(0, Math.min(vpH - cropH, Math.round(centerY - cropH / 2)));

  try {
    const response = await debuggerManager.sendCommand<{ data?: string }>(
      tabId,
      'Page.captureScreenshot',
      {
        format: 'webp',
        quality: 75,
        clip: {
          x: clipX,
          y: clipY,
          width: cropW,
          height: cropH,
          scale: 1,
        },
        fromSurface: true,
        captureBeyondViewport: false,
      }
    );

    if (!response.data) {
      return {
        success: false,
        mimeType: 'image/webp',
        base64Data: '',
        clip: { x: clipX, y: clipY, width: cropW, height: cropH },
        estimatedTokens: 0,
        error: 'Page.captureScreenshot returned empty image data.',
      };
    }

    return {
      success: true,
      mimeType: 'image/webp',
      base64Data: response.data,
      clip: { x: clipX, y: clipY, width: cropW, height: cropH },
      estimatedTokens: TOKEN_BUDGETS.MICRO_CROP_TOKENS,
    };
  } catch (err) {
    return {
      success: false,
      mimeType: 'image/webp',
      base64Data: '',
      clip: { x: clipX, y: clipY, width: cropW, height: cropH },
      estimatedTokens: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
