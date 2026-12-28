import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Square } from 'lucide-react';
import type { VoiceTranscribeRequest } from '../../shared/types';

export interface VoiceRecordingLiveState {
  isRecording: boolean;
  elapsedSec: number;
  levels: number[];
  interimTranscript: string;
  permissionNotice: {
    kind: 'prompt' | 'denied' | 'error';
    message: string;
  } | null;
}

interface VoiceRecorderButtonProps {
  disabled?: boolean;
  isTranscribing?: boolean;
  onRecordingComplete: (payload: VoiceTranscribeRequest) => void;
  onLiveStateChange?: (state: VoiceRecordingLiveState) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
  isFinal: boolean;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

const MAX_RECORDING_SECONDS = 60;
const IDLE_LEVELS = [0.18, 0.28, 0.4, 0.28, 0.18];

function pickPreferredAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) {
    return 'audio/webm;codecs=opus';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return 'audio/webm';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode recorded audio.'));
    reader.readAsDataURL(blob);
  });
}

function openExtensionMicPermissionTab(): void {
  if (typeof chrome !== 'undefined' && chrome.tabs?.create && chrome.runtime?.getURL) {
    const url = chrome.runtime.getURL('mic-permission.html');
    void chrome.tabs.create({ url });
  }
}

export function openChromeMicSettingsTab(): void {
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    void chrome.tabs.create({ url: 'chrome://settings/content/microphone' });
  }
}

export function formatElapsedTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function AudioLevelMeter({ levels }: { levels: number[] }) {
  const safeLevels = levels.length === 5 ? levels : IDLE_LEVELS;
  return (
    <svg
      width="26"
      height="16"
      viewBox="0 0 26 16"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      {safeLevels.map((lvl, idx) => {
        const clamped = Math.max(0.15, Math.min(1, lvl));
        const h = Math.round(3 + clamped * 11);
        const y = Math.round((16 - h) / 2);
        const x = 1 + idx * 5;
        return (
          <rect
            key={idx}
            x={x}
            y={y}
            width="3"
            height={h}
            rx="1.5"
            fill="#C8553D"
          />
        );
      })}
    </svg>
  );
}

export function VoiceRecorderButton({
  disabled = false,
  isTranscribing = false,
  onRecordingComplete,
  onLiveStateChange,
}: VoiceRecorderButtonProps) {
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [levels, setLevels] = useState<number[]>(IDLE_LEVELS);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [permissionNotice, setPermissionNotice] =
    useState<VoiceRecordingLiveState['permissionNotice']>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const timerIdRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const interimRef = useRef<string>('');
  const isStoppingRef = useRef<boolean>(false);

  useEffect(() => {
    onLiveStateChange?.({
      isRecording,
      elapsedSec,
      levels,
      interimTranscript,
      permissionNotice,
    });
  }, [isRecording, elapsedSec, levels, interimTranscript, permissionNotice, onLiveStateChange]);

  const cleanupMediaResources = useCallback(() => {
    if (timerIdRef.current !== null) {
      window.clearInterval(timerIdRef.current);
      timerIdRef.current = null;
    }
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore speech recognition stop errors
      }
      recognitionRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    mediaRecorderRef.current = null;
    setIsRecording(false);
    setLevels(IDLE_LEVELS);
  }, []);

  useEffect(() => {
    return () => {
      cleanupMediaResources();
    };
  }, [cleanupMediaResources]);

  const stopRecording = useCallback(() => {
    if (isStoppingRef.current) return;
    isStoppingRef.current = true;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        cleanupMediaResources();
      }
    } else {
      cleanupMediaResources();
    }
  }, [cleanupMediaResources]);

  const startLiveAudioMeter = useCallback((stream: MediaStream) => {
    try {
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioContextCtor) return;

      const ctx = new AudioContextCtor();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.7;
      source.connect(analyser);

      const bins = new Uint8Array(analyser.frequencyBinCount);
      const sampleIndices = [1, 3, 6, 10, 14];

      const tick = () => {
        analyser.getByteFrequencyData(bins);
        const nextLevels = sampleIndices.map((binIdx) => {
          const val = bins[Math.min(binIdx, bins.length - 1)] ?? 0;
          return Math.max(0.15, Math.min(1, val / 180));
        });
        setLevels(nextLevels);
        rafIdRef.current = window.requestAnimationFrame(tick);
      };
      rafIdRef.current = window.requestAnimationFrame(tick);
    } catch {
      // AudioContext meter is visual-only; ignore if unavailable
    }
  }, []);

  const startOptionalSpeechPreview = useCallback(() => {
    try {
      const win = window as unknown as {
        SpeechRecognition?: SpeechRecognitionConstructor;
        webkitSpeechRecognition?: SpeechRecognitionConstructor;
      };
      const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
      if (!SpeechCtor) return;

      const recognition = new SpeechCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = navigator.language || 'en-US';
      recognition.onresult = (event) => {
        const parts: string[] = [];
        for (let i = 0; i < event.results.length; i += 1) {
          const text = event.results[i]?.[0]?.transcript?.trim();
          if (text) parts.push(text);
        }
        const combined = parts.join(' ').trim();
        interimRef.current = combined;
        setInterimTranscript(combined);
      };
      recognition.onerror = () => {
        // Optional preview only; MediaRecorder remains the source of truth
      };
      recognition.start();
      recognitionRef.current = recognition;
    } catch {
      // SpeechRecognition unsupported in this environment
    }
  }, []);

  const startRecording = useCallback(async () => {
    setPermissionNotice(null);

    if (navigator.permissions?.query) {
      try {
        const permStatus = await navigator.permissions.query({
          name: 'microphone' as PermissionName,
        });
        if (permStatus.state === 'prompt') {
          openExtensionMicPermissionTab();
          setPermissionNotice({
            kind: 'prompt',
            message:
              'Allow microphone access in the Jumavoy permission tab, then click Mic again.',
          });
          return;
        }
        if (permStatus.state === 'denied') {
          setPermissionNotice({
            kind: 'denied',
            message: 'Microphone permission is blocked in Chrome settings.',
          });
          return;
        }
      } catch {
        // Some contexts reject permissions.query({ name: 'microphone' }); proceed to getUserMedia
      }
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setPermissionNotice({
        kind: 'error',
        message: 'Microphone capture is unavailable in this browser.',
      });
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      interimRef.current = '';
      setInterimTranscript('');
      isStoppingRef.current = false;

      const mimeType = pickPreferredAudioMimeType();
      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        const elapsed = Math.max(
          1,
          Math.round((Date.now() - startedAtRef.current) / 1000)
        );
        const recordedMime = recorder.mimeType || mimeType;
        const blob = new Blob(chunksRef.current, { type: recordedMime });
        const capturedInterim = interimRef.current.trim() || undefined;

        cleanupMediaResources();

        if (blob.size === 0) {
          setPermissionNotice({
            kind: 'error',
            message: 'No audio captured. Hold or speak clearly and try again.',
          });
          return;
        }

        try {
          const audioBase64 = await blobToBase64(blob);
          onRecordingComplete({
            audioBase64,
            mimeType: recordedMime,
            durationSec: elapsed,
            interimTranscript: capturedInterim,
          });
        } catch {
          setPermissionNotice({
            kind: 'error',
            message: 'Could not encode audio recording.',
          });
        }
      };

      startedAtRef.current = Date.now();
      setElapsedSec(0);
      setIsRecording(true);
      recorder.start(250);

      startLiveAudioMeter(stream);
      startOptionalSpeechPreview();

      timerIdRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setElapsedSec(secs);
        if (secs >= MAX_RECORDING_SECONDS) {
          stopRecording();
        }
      }, 250);
    } catch (err) {
      cleanupMediaResources();
      const name = err instanceof DOMException ? err.name : '';
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (name === 'NotAllowedError' || msg.includes('dismissed') || msg.includes('denied')) {
        openExtensionMicPermissionTab();
        setPermissionNotice({
          kind: 'prompt',
          message:
            'Microphone permission needed. Complete the one-time grant in the opened tab, then tap Mic again.',
        });
        return;
      }
      setPermissionNotice({
        kind: 'error',
        message: 'Could not access microphone. Check that a mic is connected.',
      });
    }
  }, [
    cleanupMediaResources,
    onRecordingComplete,
    startLiveAudioMeter,
    startOptionalSpeechPreview,
    stopRecording,
  ]);

  const handleClick = () => {
    if (disabled || isTranscribing) return;
    if (isRecording) {
      stopRecording();
    } else {
      void startRecording();
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={disabled || isTranscribing}
      aria-label={
        isTranscribing
          ? 'Transcribing voice recording'
          : isRecording
            ? 'Stop voice recording'
            : 'Record voice task'
      }
      title={
        isTranscribing
          ? 'Transcribing voice note...'
          : isRecording
            ? 'Stop recording and summarize'
            : 'Speak a task (Voice-to-Task)'
      }
      className={`h-[54px] w-10 rounded-md border flex items-center justify-center shrink-0 transition-colors disabled:opacity-40 ${
        isRecording
          ? 'bg-status-danger border-status-danger text-ink-onAccent hover:bg-status-danger/90'
          : 'bg-canvas border-border-hairline text-ink-secondary hover:text-ink-primary hover:border-border-strong'
      }`}
    >
      {isTranscribing ? (
        <Loader2 className="w-4 h-4 animate-spin text-accent-primary" strokeWidth={1.5} />
      ) : isRecording ? (
        <Square className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
      ) : (
        <Mic className="w-4 h-4" strokeWidth={1.5} />
      )}
    </button>
  );
}
