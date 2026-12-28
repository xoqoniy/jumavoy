import type { BridgeConfig, PortMessageToBackground } from '../shared/types';
import { PORT_NAME } from '../shared/constants';
import {
  loadApiKeyConfig,
  loadBridgeConfig,
  saveApiKeyConfig,
  saveBridgeConfig,
  saveProfileVault,
} from '../shared/storage';
import { logger } from '../shared/logger';
import { debuggerManager } from './cdp/debuggerManager';
import { sessionManager } from './sessionManager';
import { verifyGeminiApiKey } from './agent/keyVerifier';
import { orchestrator } from './agent/orchestrator';
import { transcribeAndSummarizeVoice } from './agent/voiceTranscriber';
import { bridgeClient } from './bridgeClient';
import { mcpToolDispatcher } from './mcpToolDispatcher';

// Open Side Panel when the user clicks the Jumavoy toolbar icon
chrome.runtime.onInstalled.addListener(() => {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch((err) => logger.warn('Background', 'setPanelBehavior failed', err));
  }
  logger.info('Background', 'Jumavoy Service Worker installed.');
});

// Fail-closed: if the Side Panel closes/disconnects while a Red Warning is open,
// immediately auto-cancel the pending Red Warning.
sessionManager.onPortDisconnect(() => {
  if (mcpToolDispatcher.hasPendingRedWarning()) {
    mcpToolDispatcher.cancelPendingRedWarning('Side Panel disconnected');
  }
});

// Hydrate session state immediately on worker wake and reconnect bridge if configured
void sessionManager.hydrate().then(async () => {
  const bridgeCfg = await loadBridgeConfig();
  if (bridgeCfg.backend === 'antigravity-bridge' && bridgeCfg.token.trim()) {
    void bridgeClient.connect(bridgeCfg);
  }
});

// Persistent Port channel for Side Panel <-> Service Worker communication
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;

  void sessionManager.hydrate().then(async () => {
    sessionManager.attachPort(port);
    const bridgeCfg = await loadBridgeConfig();
    try {
      port.postMessage({ type: 'BRIDGE_CONFIG_SYNC', payload: bridgeCfg });
    } catch {
      // ignore disconnected port
    }
  });

  port.onMessage.addListener((rawMsg: PortMessageToBackground) => {
    void handlePortMessage(port, rawMsg);
  });
});

async function handlePortMessage(
  port: chrome.runtime.Port,
  msg: PortMessageToBackground
): Promise<void> {
  await sessionManager.hydrate();

  switch (msg.type) {
    case 'GET_SESSION': {
      const bridgeCfg = await loadBridgeConfig();
      port.postMessage({ type: 'SESSION_SYNC', payload: sessionManager.getState() });
      port.postMessage({ type: 'USER_PREFS_SYNC', payload: sessionManager.getUserPrefs() });
      port.postMessage({ type: 'BRIDGE_CONFIG_SYNC', payload: bridgeCfg });
      break;
    }

    case 'SET_MODE': {
      await sessionManager.setMode(msg.payload.mode);
      break;
    }

    case 'START_TASK': {
      const bridgeCfg = await loadBridgeConfig();
      if (bridgeCfg.backend === 'antigravity-bridge') {
        await bridgeClient.startTask(msg.payload.prompt, {
          isFollowUp: msg.payload.isFollowUp,
        });
      } else {
        await orchestrator.startTask(msg.payload.prompt, msg.payload.mode);
      }
      break;
    }

    case 'STOP_TASK': {
      const bridgeCfg = await loadBridgeConfig();
      if (bridgeCfg.backend === 'antigravity-bridge') {
        await bridgeClient.stopTask();
      } else {
        await orchestrator.stopTask();
      }
      break;
    }

    case 'SUBMIT_REVIEW_DECISION': {
      await orchestrator.handleReviewDecision(msg.payload);
      break;
    }

    case 'SUBMIT_RED_WARNING_DECISION': {
      mcpToolDispatcher.resolveRedWarningDecision(msg.payload);
      break;
    }

    case 'CONTINUE_STEP_LIMIT': {
      await bridgeClient.continueStepLimit(msg.payload.pauseId);
      break;
    }

    case 'STOP_STEP_LIMIT': {
      await bridgeClient.stopStepLimit(msg.payload.pauseId);
      break;
    }

    case 'RESUME_HANDOFF': {
      await orchestrator.resumeHandoff(msg.payload.handoffId);
      break;
    }

    case 'CANCEL_HANDOFF': {
      await orchestrator.cancelHandoff(msg.payload.handoffId);
      break;
    }

    case 'CONTINUE_BUDGET': {
      await orchestrator.continueAfterBudget(msg.payload.pauseId, msg.payload.extraTokens);
      break;
    }

    case 'STOP_BUDGET': {
      await orchestrator.stopAfterBudget(msg.payload.pauseId);
      break;
    }

    case 'SAVE_BRIDGE_CONFIG': {
      const current = await loadBridgeConfig();
      const merged: BridgeConfig = {
        ...current,
        ...msg.payload,
        port:
          typeof msg.payload.port === 'number' && Number.isFinite(msg.payload.port)
            ? Math.max(1024, Math.min(65535, Math.floor(msg.payload.port)))
            : current.port,
        token: typeof msg.payload.token === 'string' ? msg.payload.token.trim() : current.token,
        blockedDomains: Array.isArray(msg.payload.blockedDomains)
          ? msg.payload.blockedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean)
          : current.blockedDomains ?? [],
      };
      await saveBridgeConfig(merged);
      sessionManager.broadcast({ type: 'BRIDGE_CONFIG_SYNC', payload: merged });
      if (merged.backend === 'antigravity-bridge' && merged.token) {
        void bridgeClient.connect(merged);
      } else if (merged.backend === 'direct-api') {
        bridgeClient.disconnect();
      }
      break;
    }

    case 'CONNECT_BRIDGE': {
      const cfg = await loadBridgeConfig();
      await bridgeClient.connect(cfg);
      port.postMessage({ type: 'BRIDGE_CONFIG_SYNC', payload: cfg });
      break;
    }

    case 'VERIFY_API_KEY': {
      const result = await verifyGeminiApiKey(msg.payload);
      if (result.valid && result.resolvedProvider) {
        await saveApiKeyConfig({
          apiKey: msg.payload.apiKey.trim(),
          providerMode: msg.payload.providerMode,
          resolvedProvider: result.resolvedProvider,
          resolvedFlashLiteModel: result.resolvedFlashLiteModel,
          resolvedFlashModel: result.resolvedFlashModel,
          customBaseUrl: msg.payload.customBaseUrl?.trim() || '',
          modelPreference: msg.payload.modelPreference,
          isVerified: true,
          verifiedAt: Date.now(),
        });
      }
      port.postMessage({ type: 'KEY_VERIFICATION_RESULT', payload: result });
      break;
    }

    case 'SAVE_PROFILE_VAULT': {
      await saveProfileVault(msg.payload);
      break;
    }

    case 'SAVE_USER_PREFS': {
      await sessionManager.saveUserPrefs(msg.payload);
      break;
    }

    case 'TRANSCRIBE_VOICE': {
      const apiConfig = await loadApiKeyConfig();
      const result = await transcribeAndSummarizeVoice(apiConfig, msg.payload);
      if (result.tokensUsed > 0) {
        await sessionManager.addVoiceTokens(result.tokensUsed);
      }
      port.postMessage({ type: 'VOICE_TRANSCRIPTION_RESULT', payload: result });
      break;
    }

    case 'RESET_TOKEN_COUNTER': {
      await sessionManager.resetTokenCounter();
      break;
    }

    case 'DETACH_DEBUGGER': {
      await debuggerManager.detachAll();
      await sessionManager.patch({ debuggerAttached: false });
      break;
    }

    case 'CLEAR_HISTORY': {
      await sessionManager.clearHistory();
      break;
    }
  }
}
