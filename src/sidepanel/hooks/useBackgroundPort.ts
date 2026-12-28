import { useCallback, useEffect, useRef } from 'react';
import type {
  PortMessageToBackground,
  PortMessageToSidePanel,
} from '../../shared/types';
import { PORT_NAME } from '../../shared/constants';

export function useBackgroundPort(
  onMessage: (msg: PortMessageToSidePanel) => void
): {
  send: (msg: PortMessageToBackground) => void;
} {
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;

  const connect = useCallback(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.connect) return;
    try {
      const port = chrome.runtime.connect({ name: PORT_NAME });
      portRef.current = port;

      port.onMessage.addListener((raw: PortMessageToSidePanel) => {
        onMessageRef.current(raw);
      });

      port.onDisconnect.addListener(() => {
        portRef.current = null;
        // Reconnect gently if MV3 service worker cycled
        setTimeout(() => {
          connect();
        }, 400);
      });

      port.postMessage({ type: 'GET_SESSION' } satisfies PortMessageToBackground);
    } catch {
      // Ignore outside extension context
    }
  }, []);

  useEffect(() => {
    connect();
    return () => {
      if (portRef.current) {
        try {
          portRef.current.disconnect();
        } catch {
          // ignore
        }
        portRef.current = null;
      }
    };
  }, [connect]);

  const send = useCallback(
    (msg: PortMessageToBackground) => {
      if (!portRef.current) {
        connect();
      }
      try {
        portRef.current?.postMessage(msg);
      } catch {
        connect();
        portRef.current?.postMessage(msg);
      }
    },
    [connect]
  );

  return { send };
}
