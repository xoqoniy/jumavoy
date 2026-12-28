import type { PortMessageToBackground } from '../shared/types';
import { PORT_NAME } from '../shared/constants';
import { loadApiKeyConfig, saveApiKeyConfig, saveProfileVault } from '../shared/storage';
import { logger } from '../shared/logger';
import { debuggerManager } from './cdp/debuggerManager';
import { sessionManager } from './sessionManager';
import { verifyGeminiApiKey } from './agent/keyVerifier';
import { orchestrator } from './agent/orchestrator';
import { transcribeAndSummarizeVoice } from './agent/voiceTranscriber';

// Open Side Panel when the user clicks the Jumavoy toolbar icon
chrome.runtime.onInstalled.addListener(() => {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch((err) => logger.warn('Background', 'setPanelBehavior failed', err));
  }
  logger.info('Background', 'Jumavoy Service Worker installed.');
});

// Hydrate session state immediately on worker wake
void sessionManager.hydrate();

// Persistent Port channel for Side Panel <-> Service Worker communication
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;

  void sessionManager.hydrate().then(() => {
    sessionManager.attachPort(port);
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
      port.postMessage({ type: 'SESSION_SYNC', payload: sessionManager.getState() });
      port.postMessage({ type: 'USER_PREFS_SYNC', payload: sessionManager.getUserPrefs() });
      break;
    }

    case 'SET_MODE': {
      await sessionManager.setMode(msg.payload.mode);
      break;
    }

    case 'START_TASK': {
      await orchestrator.startTask(msg.payload.prompt, msg.payload.mode);
      break;
    }

    case 'STOP_TASK': {
      await orchestrator.stopTask();
      break;
    }

    case 'SUBMIT_REVIEW_DECISION': {
      await orchestrator.handleReviewDecision(msg.payload);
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
