import { useState } from 'react';
import { useExtensionState } from './hooks/useExtensionState';
import { OnboardingView } from './components/OnboardingView';
import { TopBar } from './components/TopBar';
import { TimelineView } from './components/TimelineView';
import { ReviewApprovalCard } from './components/ReviewApprovalCard';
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

  if (!apiConfig.isVerified || !apiConfig.apiKey) {
    return (
      <OnboardingView
        initialConfig={apiConfig}
        verifying={verifyingKey}
        verificationResult={verificationResult}
        onVerify={verifyApiKey}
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
          userPrefs={userPrefs}
          sessionTotalTokens={session.metrics.sessionTotalTokens}
          debuggerAttached={session.debuggerAttached}
          verifying={verifyingKey}
          verificationResult={verificationResult}
          onVerify={verifyApiKey}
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
