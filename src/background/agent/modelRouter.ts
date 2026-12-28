import type { GeminiModelId, ModelRoutingPreference } from '../../shared/types';
import {
  DEFAULT_FLASH_LITE_MODEL,
  DEFAULT_FLASH_MODEL,
} from '../../shared/constants';

export interface RouteContext {
  preference: ModelRoutingPreference;
  turnIndex: number;
  hasVisionCrop: boolean;
  previousTurnFailed: boolean;
  isMultiTabPlanning?: boolean;
  exhaustedModels?: Set<GeminiModelId>;
  flashLiteModel?: GeminiModelId;
  flashModel?: GeminiModelId;
}

/**
 * Routes routine form fills & delta turns to the resolved Flash-Lite model,
 * escalating turn 1 planning, vision micro-crops, and error recovery to Flash.
 */
export function selectModelForTurn(ctx: RouteContext): GeminiModelId {
  const exhausted = ctx.exhaustedModels ?? new Set<GeminiModelId>();
  const liteModel = ctx.flashLiteModel || DEFAULT_FLASH_LITE_MODEL;
  const flashModel = ctx.flashModel || DEFAULT_FLASH_MODEL;

  if (ctx.preference === 'flash-lite' && !ctx.hasVisionCrop) {
    if (!exhausted.has(liteModel)) return liteModel;
    return flashModel;
  }
  if (ctx.preference === 'flash') {
    if (!exhausted.has(flashModel)) return flashModel;
    return liteModel;
  }

  // Auto router
  const needsFlash =
    ctx.hasVisionCrop ||
    ctx.turnIndex === 0 ||
    ctx.previousTurnFailed ||
    Boolean(ctx.isMultiTabPlanning);

  const preferred: GeminiModelId = needsFlash ? flashModel : liteModel;
  if (!exhausted.has(preferred)) return preferred;

  return preferred === flashModel ? liteModel : flashModel;
}

export function getAlternateModel(
  model: GeminiModelId,
  flashLiteModel: GeminiModelId = DEFAULT_FLASH_LITE_MODEL,
  flashModel: GeminiModelId = DEFAULT_FLASH_MODEL
): GeminiModelId {
  return model === flashModel ? flashLiteModel : flashModel;
}
