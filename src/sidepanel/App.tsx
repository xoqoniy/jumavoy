import { useState } from 'react';
import { useExtensionState } from './hooks/useExtensionState';
import { OnboardingView } from './components/OnboardingView';
import { TopBar } from './components/TopBar';
import { TimelineView } from './components/TimelineView';
import { ReviewApprovalCard } from './components/ReviewApprovalCard';
import { RedWarningCard } from './components/RedWarningCard';
import { StepLimitCard } from './components/StepLimitCard';
import { HandoffBanner } from './components/HandoffBanner';
import { RoutineProgressCard } from './components/RoutineProgressCard';
import { BudgetPauseCard } from './components/BudgetPauseCard';
import { ComposerFooter } from './components/ComposerFooter';
import { ProfileVaultDrawer } from './components/ProfileVaultDrawer';
import { SettingsDrawer } from './components/SettingsDrawer';

export function App() {
  const {
    hydrated,
    apiConfig,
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
  } = useExtensionState();

  const [vaultOpen, setVaultOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  if (!hydrated) {
    return (
      <div className="h-full bg-canvas flex items-center justify-center text-[12px] text-ink-secondary">
        Loading Jumavoy...
      </div>
    );
  }

  const isBridgeConfigured =
    bridgeConfig.backend === 'antigravity-bridge' &&
    (bridgeConfig.token.trim().length > 0 || session.bridgeStatus === 'connected');
  const isDirectApiConfigured = apiConfig.isVerified && Boolean(apiConfig.apiKey);

  if (!isBridgeConfigured && !isDirectApiConfigured) {
    return (
      <OnboardingView
        initialConfig={apiConfig}
        initialBridgeConfig={bridgeConfig}
        bridgeStatus={session.bridgeStatus ?? 'disconnected'}
        verifying={verifyingKey}
        verificationResult={verificationResult}
        onVerify={verifyApiKey}
        onSaveBridgeConfig={(patch) => void saveBridgeConfig(patch)}
        onConnectBridge={(patch) => void connectBridge(patch)}
      />
    );
  }

  const hasProfileData = Boolean(
    profile.fullName || profile.email || profile.resumeFile
  );

  return (
    <div className="h-full bg-canvas flex flex-col overflow-hidden relative">
      <TopBar
        mode={session.mode}
        onModeChange={updateMode}
        onOpenVault={() => setVaultOpen(true)}
        onOpenSettings={() => {
          setVerificationResult(null);
          setSettingsOpen(true);
        }}
        hasProfileData={hasProfileData}
        backend={bridgeConfig.backend}
        bridgeStatus={session.bridgeStatus ?? 'disconnected'}
        stepCount={session.stepCount ?? 0}
        stepLimit={session.stepLimit ?? 25}
      />

      <TimelineView
        messages={session.messages}
        status={session.status}
        onQuickPrompt={startTask}
      >
        {session.routineProgress && (
          <RoutineProgressCard
            progress={session.routineProgress}
            onStop={stopTask}
          />
        )}

        {session.status === 'awaiting_red_warning' && session.pendingRedWarning && (
          <RedWarningCard
            warning={session.pendingRedWarning}
            onDecision={submitRedWarningDecision}
          />
        )}

        {session.status === 'awaiting_step_limit' && session.pendingStepLimitPause && (
          <StepLimitCard
            pause={session.pendingStepLimitPause}
            onContinue={continueStepLimit}
            onStop={stopStepLimit}
          />
        )}

        {session.status === 'awaiting_budget' && session.pendingBudgetPause && (
          <BudgetPauseCard
            pause={session.pendingBudgetPause}
            onContinue={continueBudget}
            onStop={stopBudget}
          />
        )}

        {session.status === 'awaiting_review' && session.pendingReview && (
          <ReviewApprovalCard
            review={session.pendingReview}
            onDecision={(response) =>
              send({ type: 'SUBMIT_REVIEW_DECISION', payload: response })
            }
          />
        )}

        {session.status === 'awaiting_handoff' && session.pendingHandoff && (
          <HandoffBanner
            handoff={session.pendingHandoff}
            onResume={(handoffId) =>
              send({ type: 'RESUME_HANDOFF', payload: { handoffId } })
            }
            onCancel={(handoffId) =>
              send({ type: 'CANCEL_HANDOFF', payload: { handoffId } })
            }
          />
        )}
      </TimelineView>

      <ComposerFooter
        status={session.status}
        activeTabDomain={session.activeTabDomain}
        debuggerAttached={session.debuggerAttached}
        metrics={session.metrics}
        tokenBudgetCap={userPrefs.tokenBudgetCap}
        isTranscribingVoice={isTranscribingVoice}
        voiceSummary={voiceSummary}
        voiceAutoDispatched={voiceAutoDispatched}
        onSend={startTask}
        onStop={stopTask}
        onTranscribeVoice={transcribeVoice}
        onClearVoiceSummary={clearVoiceSummary}
      />

      {vaultOpen && (
        <ProfileVaultDrawer
          profile={profile}
          onSave={updateProfile}
          onClose={() => setVaultOpen(false)}
        />
      )}

      {settingsOpen && (
        <SettingsDrawer
          apiConfig={apiConfig}
          bridgeConfig={bridgeConfig}
          bridgeStatus={session.bridgeStatus ?? 'disconnected'}
          userPrefs={userPrefs}
          sessionTotalTokens={session.metrics.sessionTotalTokens}
          debuggerAttached={session.debuggerAttached}
          verifying={verifyingKey}
          verificationResult={verificationResult}
          onVerify={verifyApiKey}
          onSaveBridgeConfig={(patch) => void saveBridgeConfig(patch)}
          onConnectBridge={(patch) => void connectBridge(patch)}
          onUpdateUserPrefs={(patch) => void updateUserPrefs(patch)}
          onResetTokenCounter={resetTokenCounter}
          onDetachDebugger={() => send({ type: 'DETACH_DEBUGGER' })}
          onClearHistory={() => {
            send({ type: 'CLEAR_HISTORY' });
            setSettingsOpen(false);
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
