const iconBadge = document.getElementById('icon-badge');
const titleEl = document.getElementById('title');
const statusBox = document.getElementById('status-box');
const retryBtn = document.getElementById('retry-btn');
const closeBtn = document.getElementById('close-btn');

function setUiState(
  state: 'requesting' | 'granted' | 'denied',
  titleText: string,
  statusText: string
): void {
  if (titleEl) {
    titleEl.textContent = titleText;
  }
  if (statusBox) {
    statusBox.textContent = statusText;
    statusBox.classList.remove('granted', 'denied');
    if (state === 'granted' || state === 'denied') {
      statusBox.classList.add(state);
    }
  }
  if (iconBadge) {
    iconBadge.classList.remove('granted', 'denied');
    if (state === 'granted' || state === 'denied') {
      iconBadge.classList.add(state);
    }
  }
  if (retryBtn) {
    retryBtn.classList.toggle('hidden', state !== 'denied');
  }
}

async function requestMicrophonePermission(): Promise<void> {
  setUiState(
    'requesting',
    'Enable Microphone Access',
    'Please click "Allow" in the Chrome permission prompt above.'
  );

  if (!navigator.mediaDevices?.getUserMedia) {
    setUiState(
      'denied',
      'Microphone Unavailable',
      'This browser context does not expose navigator.mediaDevices.getUserMedia.'
    );
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // Stop all tracks immediately; this tab only performs the one-time permission handshake.
    for (const track of stream.getTracks()) {
      track.stop();
    }

    setUiState(
      'granted',
      'Microphone Ready',
      'Permission granted. Returning to the Jumavoy Side Panel...'
    );

    window.setTimeout(() => {
      window.close();
    }, 600);
  } catch (err) {
    const errorName = err instanceof DOMException ? err.name : '';
    const detail =
      errorName === 'NotFoundError'
        ? 'No microphone device was detected. Connect a microphone and try again.'
        : 'Microphone permission was blocked or dismissed. Click the site settings icon in Chrome\'s address bar to allow Microphone, then click "Request Again".';

    setUiState('denied', 'Microphone Access Needed', detail);
  }
}

retryBtn?.addEventListener('click', () => {
  void requestMicrophonePermission();
});

closeBtn?.addEventListener('click', () => {
  window.close();
});

void requestMicrophonePermission();
