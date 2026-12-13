import type { FactionId } from './tuning';
import type { ConnectionStatus, ManagerInput, MatchSnapshot, RoomStatePayload } from './types';

export interface NetClientCallbacks {
  onStatus: (status: ConnectionStatus, detail?: string) => void;
  onWelcome: (clientId: string) => void;
  onRoomState: (room: RoomStatePayload) => void;
  onMatchSnapshot: (snapshot: MatchSnapshot) => void;
  onError: (message: string) => void;
}

export function getDefaultWsUrl(): string {
  if (typeof window === 'undefined') return 'ws://localhost:3000/ws';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

export class PrivateRoomClient {
  private ws: WebSocket | null = null;
  private callbacks: NetClientCallbacks;
  public clientId: string | null = null;
  public status: ConnectionStatus = 'disconnected';
  public serverUrl: string;

  constructor(callbacks: NetClientCallbacks, serverUrl = getDefaultWsUrl()) {
    this.callbacks = callbacks;
    this.serverUrl = serverUrl;
  }

  public connect(url?: string): void {
    if (url) this.serverUrl = url.trim();
    this.disconnect();

    this.setStatus('connecting', `Connecting to ${this.serverUrl}`);
    try {
      const ws = new WebSocket(this.serverUrl);
      this.ws = ws;

      const connectTimeout = window.setTimeout(() => {
        if (this.ws === ws && ws.readyState === WebSocket.CONNECTING) {
          ws.close();
          this.setStatus('error', 'Server did not respond. Check Server URL or use Quick Play.');
        }
      }, 4500);

      ws.onopen = () => {
        window.clearTimeout(connectTimeout);
        if (this.ws !== ws) return;
        this.setStatus('connected', 'Connected to Tesseract server');
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg.type === 'welcome') {
            this.clientId = msg.clientId;
            this.callbacks.onWelcome(msg.clientId);
          } else if (msg.type === 'room:state') {
            this.callbacks.onRoomState(msg.room);
          } else if (msg.type === 'match:state') {
            this.callbacks.onMatchSnapshot(msg.snapshot);
          } else if (msg.type === 'error') {
            this.callbacks.onError(msg.message || 'Server error');
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onerror = () => {
        window.clearTimeout(connectTimeout);
        if (this.ws !== ws) return;
        this.setStatus('error', 'Unable to reach WebSocket server');
      };

      ws.onclose = () => {
        window.clearTimeout(connectTimeout);
        if (this.ws !== ws) return;
        this.ws = null;
        if (this.status !== 'error') {
          this.setStatus('disconnected', 'Disconnected from server');
        }
      };
    } catch {
      this.setStatus('error', 'Invalid WebSocket URL');
    }
  }

  public disconnect(): void {
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }
    this.clientId = null;
    this.setStatus('disconnected');
  }

  private setStatus(status: ConnectionStatus, detail?: string): void {
    this.status = status;
    this.callbacks.onStatus(status, detail);
  }

  private send(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  public createRoom(playerName: string): void {
    this.send({ type: 'room:create', name: playerName });
  }

  public joinRoom(code: string, playerName: string): void {
    this.send({ type: 'room:join', code: code.trim().toUpperCase(), name: playerName });
  }

  public leaveRoom(): void {
    this.send({ type: 'room:leave' });
  }

  public pickFaction(faction: FactionId): void {
    this.send({ type: 'room:pick_faction', faction });
  }

  public toggleReady(): void {
    this.send({ type: 'room:ready' });
  }

  public sendInput(input: ManagerInput): void {
    this.send({ type: 'match:input', input });
  }

  public requestRematch(): void {
    this.send({ type: 'match:rematch' });
  }
}
