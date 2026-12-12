import { useEffect, useRef, useCallback } from 'react';
import { useGameStore } from '../stores/gameStore';

const WS_URL = import.meta.env.VITE_WS_URL || 'ws://localhost:8080';
const MAX_RECONNECT_DELAY = 10000;

/**
 * wsNotify: called after any local tx to trigger an immediate re-poll.
 * Works even with no WS server — fires a local event directly.
 * If WS is connected, also notifies peers so they re-poll too.
 */
let _wsRef: WebSocket | null = null;

export function wsNotify() {
  window.dispatchEvent(new Event('state-changed'));
  if (_wsRef?.readyState === WebSocket.OPEN) {
    try { _wsRef.send(JSON.stringify({ type: 'stateChanged' })); } catch {}
  }
}

export function wsThinking(address?: string | null, action = '') {
  if (!address || _wsRef?.readyState !== WebSocket.OPEN) return;
  try {
    _wsRef.send(JSON.stringify({ type: 'thinking', address, action }));
  } catch {}
}

export interface UseWebSocketOptions {
  onStateChanged?: () => void;
  onPrices?: (prices: Record<string, number>) => void;
  onThinking?: (address: string, action: string) => void;
}

export function useWebSocket(customRoomId?: string | number | null, options?: UseWebSocketOptions) {
  const storeGameId = useGameStore((s) => s.gameId);
  const roomId = customRoomId !== undefined ? customRoomId : storeGameId;

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptsRef = useRef(0);
  const optsRef = useRef(options);
  optsRef.current = options;

  useEffect(() => {
    if (roomId === null || roomId === undefined) return;
    let disposed = false;

    const connect = () => {
      if (disposed || wsRef.current?.readyState === WebSocket.OPEN) return;

      try {
        const ws = new WebSocket(WS_URL);
        wsRef.current = ws;
        _wsRef = ws;

        ws.onopen = () => {
          attemptsRef.current = 0;
          ws.send(JSON.stringify({ type: 'join', gameId: roomId }));
        };

        ws.onmessage = (e) => {
          try {
            const msg = JSON.parse(e.data);
            if (msg.type === 'stateChanged') {
              window.dispatchEvent(new Event('state-changed'));
              optsRef.current?.onStateChanged?.();
            } else if (msg.type === 'prices' && msg.prices) {
              optsRef.current?.onPrices?.(msg.prices);
            } else if (msg.type === 'thinking' && msg.address) {
              optsRef.current?.onThinking?.(String(msg.address).toLowerCase(), String(msg.action || ''));
            }
          } catch {}
        };

        ws.onclose = () => {
          wsRef.current = null;
          if (_wsRef === ws) _wsRef = null;
          if (disposed) return;
          const delay = Math.min(1000 * 2 ** attemptsRef.current, MAX_RECONNECT_DELAY);
          attemptsRef.current++;
          reconnectRef.current = setTimeout(connect, delay);
        };

        ws.onerror = () => ws.close();
      } catch {
        // WS server not available — polling fallback handles standalone mode
      }
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
      wsRef.current?.close();
      wsRef.current = null;
      _wsRef = null;
    };
  }, [roomId]);

  const notifyStateChanged = useCallback(() => wsNotify(), []);
  return { notifyStateChanged };
}
