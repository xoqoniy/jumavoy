import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ApiKeyConfig,
  BridgeConfig,
  ExecutionMode,
  KeyVerificationResult,
  PortMessageToSidePanel,
  ProfileVault,
  RedWarningDecision,
  SessionState,
  UserPreferences,
  VoiceSummaryResult,
  VoiceTranscribeRequest,
} from '../../shared/types';
import {
  DEFAULT_API_CONFIG,
  DEFAULT_BRIDGE_CONFIG,
  DEFAULT_PROFILE_VAULT,
  DEFAULT_USER_PREFS,
  createInitialSessionState,
} from '../../shared/constants';
import {
  loadApiKeyConfig,
  loadBridgeConfig,
  loadExecutionMode,
  loadProfileVault,
  loadUserPreferences,
  saveBridgeConfig as persistBridgeConfig,
  saveProfileVault,
  saveUserPreferences,
} from '../../shared/storage';
import { useBackgroundPort } from './useBackgroundPort';

export function useExtensionState() {
  const [hydrated, setHydrated] = useState(false);
  const [apiConfig, setApiConfig] = useState<ApiKeyConfig>(DEFAULT_API_CONFIG);
  const [bridgeConfig, setBridgeConfig] = useState<BridgeConfig>(DEFAULT_BRIDGE_CONFIG);
  const [profile, setProfile] = useState<ProfileVault>(DEFAULT_PROFILE_VAULT);
  const [userPrefs, setUserPrefs] = useState<UserPreferences>(DEFAULT_USER_PREFS);
  const [session, setSession] = useState<SessionState>(() => createInitialSessionState('review'));
  const [verifyingKey, setVerifyingKey] = useState(false);
  const [verificationResult, setVerificationResult] = useState<KeyVerificationResult | null>(null);
  const [isTranscribingVoice, setIsTranscribingVoice] = useState(false);
  const [voiceSummary, setVoiceSummary] = useState<VoiceSummaryResult | null>(null);
  const [voiceAutoDispatched, setVoiceAutoDispatched] = useState(false);

  const userPrefsRef = useRef<UserPreferences>(userPrefs);
  userPrefsRef.current = userPrefs;
  const bridgeConfigRef = useRef<BridgeConfig>(bridgeConfig);
  bridgeConfigRef.current = bridgeConfig;
  const sessionModeRef = useRef<ExecutionMode>(session.mode);
  sessionModeRef.current = session.mode;
  const sendRef = useRef<(msg: Parameters<ReturnType<typeof useBackgroundPort>['send']>[0]) => void>(
    () => {}
  );

  const handlePortMessage = useCallback((msg: PortMessageToSidePanel) => {
    switch (msg.type) {
      case 'SESSION_SYNC':
        setSession(msg.payload);
        break;
      case 'SESSION_PATCH':
        setSession((prev) => ({ ...prev, ...msg.payload }));
        break;
      case 'MESSAGE_APPEND':
        setSession((prev) => ({
          ...prev,
          messages: [...prev.messages, msg.payload].slice(-80),
        }));
        break;
      case 'MESSAGE_UPDATE':
        setSession((prev) => ({
          ...prev,
          messages: prev.messages.map((m) =>
            m.id === msg.payload.id ? { ...m, ...msg.payload.patch } : m
          ),
        }));
        break;
      case 'METRICS_UPDATE':
        setSession((prev) => ({ ...prev, metrics: msg.payload }));
        break;
      case 'KEY_VERIFICATION_RESULT':
        setVerifyingKey(false);
        setVerificationResult(msg.payload);
        if (msg.payload.valid) {
          void loadApiKeyConfig().then((cfg) => setApiConfig(cfg));
        }
        break;
      case 'BRIDGE_CONFIG_SYNC':
        setBridgeConfig(msg.payload);
        break;
      case 'USER_PREFS_SYNC':
        setUserPrefs(msg.payload);
        break;
      case 'VOICE_TRANSCRIPTION_RESULT': {
        setIsTranscribingVoice(false);
        setVoiceSummary(msg.payload);
        const promptToRun = (
          msg.payload.actionPrompt || msg.payload.transcript
        ).trim();
        if (
          msg.payload.success &&
          userPrefsRef.current.autoRunVoice &&
          promptToRun.length > 0
        ) {
          setVoiceAutoDispatched(true);
          sendRef.current({
            type: 'START_TASK',
            payload: { prompt: promptToRun, mode: sessionModeRef.current },
          });
        } else {
          setVoiceAutoDispatched(false);
        }
        break;
      }
    }
  }, []);

  const { send } = useBackgroundPort(handlePortMessage);
  sendRef.current = send;

  useEffect(() => {
    let active = true;
    Promise.all([
      loadApiKeyConfig(),
      loadBridgeConfig(),
      loadProfileVault(),
      loadExecutionMode(),
      loadUserPreferences(),
    ])
      .then(([cfg, bCfg, vault, mode, prefs]) => {
        if (!active) return;
        setApiConfig(cfg);
        setBridgeConfig(bCfg);
        setProfile(vault);
        setUserPrefs(prefs);
        setSession((prev) => ({ ...prev, mode }));
        setHydrated(true);
      })
      .catch(() => {
        if (active) setHydrated(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const verifyApiKey = useCallback(
    (payload: Omit<ApiKeyConfig, 'isVerified' | 'resolvedProvider' | 'verifiedAt'>) => {
      setVerifyingKey(true);
      setVerificationResult(null);
      send({ type: 'VERIFY_API_KEY', payload });
    },
    [send]
  );

  const saveBridgeConfig = useCallback(
    async (patch: Partial<BridgeConfig>) => {
      const next: BridgeConfig = { ...bridgeConfigRef.current, ...patch };
      setBridgeConfig(next);
      await persistBridgeConfig(next);
      send({ type: 'SAVE_BRIDGE_CONFIG', payload: patch });
    },
    [send]
  );

  const connectBridge = useCallback(
    async (patch?: Partial<BridgeConfig>) => {
      if (patch) {
        const next: BridgeConfig = { ...bridgeConfigRef.current, ...patch };
        setBridgeConfig(next);
        await persistBridgeConfig(next);
        send({ type: 'SAVE_BRIDGE_CONFIG', payload: patch });
      }
      setSession((prev) => ({ ...prev, bridgeStatus: 'connecting' }));
      send({ type: 'CONNECT_BRIDGE' });
    },
    [send]
  );

  const updateMode = useCallback(
    (mode: ExecutionMode) => {
      setSession((prev) => ({ ...prev, mode }));
      send({ type: 'SET_MODE', payload: { mode } });
    },
    [send]
  );

  const startTask = useCallback(
    (prompt: string) => {
      send({ type: 'START_TASK', payload: { prompt, mode: session.mode } });
    },
    [send, session.mode]
  );

  const stopTask = useCallback(() => {
    send({ type: 'STOP_TASK' });
  }, [send]);

  const submitRedWarningDecision = useCallback(
    (decision: RedWarningDecision) => {
      send({
        type: 'SUBMIT_RED_WARNING_DECISION',
        payload: decision,
      });
    },
    [send]
  );

  const continueStepLimit = useCallback(
    (pauseId: string) => {
      send({
        type: 'CONTINUE_STEP_LIMIT',
        payload: { pauseId },
      });
    },
    [send]
  );

  const stopStepLimit = useCallback(
    (pauseId: string) => {
      send({
        type: 'STOP_STEP_LIMIT',
        payload: { pauseId },
      });
    },
    [send]
  );

  const continueBudget = useCallback(
    (pauseId: string, extraTokens?: number) => {
      send({
        type: 'CONTINUE_BUDGET',
        payload: { pauseId, extraTokens },
      });
    },
    [send]
  );

  const stopBudget = useCallback(
    (pauseId: string) => {
      send({
        type: 'STOP_BUDGET',
        payload: { pauseId },
      });
    },
    [send]
  );

  const updateProfile = useCallback(
    async (next: ProfileVault) => {
      setProfile(next);
      await saveProfileVault(next);
      send({ type: 'SAVE_PROFILE_VAULT', payload: next });
    },
    [send]
  );

  const updateUserPrefs = useCallback(
    async (patch: Partial<UserPreferences>) => {
      const next: UserPreferences = { ...userPrefsRef.current, ...patch };
      setUserPrefs(next);
      await saveUserPreferences(next);
      send({ type: 'SAVE_USER_PREFS', payload: patch });
    },
    [send]
  );

  const resetTokenCounter = useCallback(() => {
    setSession((prev) => ({
      ...prev,
      metrics: {
        ...prev.metrics,
        sessionTotalTokens: 0,
        lastTurnInputTokens: 0,
        lastTurnOutputTokens: 0,
        lastTurnThoughtsTokens: 0,
        lastSnapshotTokens: 0,
        apiCallsCount: 0,
      },
    }));
    send({ type: 'RESET_TOKEN_COUNTER' });
  }, [send]);

  const transcribeVoice = useCallback(
    (payload: VoiceTranscribeRequest) => {
      setIsTranscribingVoice(true);
      setVoiceSummary(null);
      setVoiceAutoDispatched(false);
      send({ type: 'TRANSCRIBE_VOICE', payload });
    },
    [send]
  );

  const clearVoiceSummary = useCallback(() => {
    setVoiceSummary(null);
    setVoiceAutoDispatched(false);
  }, []);

  return {
    hydrated,
    apiConfig,
    setApiConfig,
    bridgeConfig,
    saveBridgeConfig,
    connectBridge,
    profile,
    updateProfile,
    userPrefs,
    updateUserPrefs,
    session,
    verifyingKey,
    verificationResult,
    setVerificationResult,
    verifyApiKey,
    updateMode,
    startTask,
    stopTask,
    submitRedWarningDecision,
    continueStepLimit,
    stopStepLimit,
    continueBudget,
    stopBudget,
    resetTokenCounter,
    transcribeVoice,
    isTranscribingVoice,
    voiceSummary,
    voiceAutoDispatched,
    clearVoiceSummary,
    send,
  };
}
