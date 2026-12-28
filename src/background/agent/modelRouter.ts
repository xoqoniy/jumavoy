import type { GeminiModelId, ModelRoutingPreference } from '../../shared/types';
import {
  DEFAULT_FLASH_LITE_MODEL,
  isFlashLiteModel,
} from '../../shared/constants';

export interface RouteContext {
  preference: ModelRoutingPreference;
  turnIndex: number;
  hasVisionCrop: boolean;
  previousTurnFailed: boolean;
  isMultiTabPlanning?: boolean;
  loopRepeatCount?: number;
  isQuizTurn?: boolean;
  exhaustedModels?: Set<GeminiModelId>;
  flashLiteModel?: GeminiModelId;
  flashModel?: GeminiModelId;
}

/**
 * Routes routine form fills & delta turns to the resolved Flash-Lite model,
 * escalating turn 1 planning, vision micro-crops, error/no-effect recovery,
 * loop repeat 3+, and quiz turns to a non-Lite Flash model when available.
 */
export function selectModelForTurn(ctx: RouteContext): GeminiModelId {
  const exhausted = ctx.exhaustedModels ?? new Set<GeminiModelId>();
  const liteModel = ctx.flashLiteModel || DEFAULT_FLASH_LITE_MODEL;
  const flashModel =
    ctx.flashModel && !isFlashLiteModel(ctx.flashModel) ? ctx.flashModel : undefined;

  if (!flashModel) {
    return liteModel;
  }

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
    Boolean(ctx.isMultiTabPlanning) ||
    (ctx.loopRepeatCount ?? 0) >= 3 ||
    ctx.isQuizTurn === true;

  const preferred: GeminiModelId = needsFlash ? flashModel : liteModel;
  if (!exhausted.has(preferred)) return preferred;

  return preferred === flashModel ? liteModel : flashModel;
}

export function getAlternateModel(
  model: GeminiModelId,
  flashLiteModel: GeminiModelId = DEFAULT_FLASH_LITE_MODEL,
  flashModel?: GeminiModelId
): GeminiModelId {
  const validFlash =
    flashModel && !isFlashLiteModel(flashModel) ? flashModel : undefined;
  if (!validFlash) return flashLiteModel;
  return model === validFlash ? flashLiteModel : validFlash;
}
