export interface ExternalTabState {
  playing: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  title: string;
  hostname: string;
  tabId?: number;
}

export type TabCommandAction =
  | "play"
  | "pause"
  | "toggle"
  | "seek"
  | "seekDelta"
  | "volume"
  | "mute"
  | "getState";

export class KinoTabBridge {
  private connected = false;
  private listeners = new Set<(state: ExternalTabState) => void>();
  private connectionListeners = new Set<(connected: boolean) => void>();
  private pending = new Map<string, (res: { ok: boolean; state?: ExternalTabState | null }) => void>();
  private boundHandler: (event: MessageEvent) => void;

  constructor() {
    this.boundHandler = this.onMessage.bind(this);
    if (typeof window !== "undefined") {
      document.documentElement.dataset.kinoApp = "true";
      window.addEventListener("message", this.boundHandler);
      window.postMessage({ type: "KINO_BRIDGE_PING" }, "*");
    }
  }

  private onMessage(event: MessageEvent) {
    if (event.source !== window || !event.data || typeof event.data !== "object") {
      return;
    }
    const msg = event.data as Record<string, unknown>;
    if (msg.type === "KINO_BRIDGE_READY") {
      if (!this.connected) {
        this.connected = true;
        this.connectionListeners.forEach((fn) => fn(true));
      }
      return;
    }

    if (msg.type === "KINO_TAB_STATE" && msg.state) {
      if (!this.connected) {
        this.connected = true;
        this.connectionListeners.forEach((fn) => fn(true));
      }
      const state = msg.state as ExternalTabState;
      this.listeners.forEach((fn) => fn(state));
      return;
    }

    if (msg.type === "KINO_TAB_CMD_RESULT" && typeof msg.requestId === "string") {
      const resolver = this.pending.get(msg.requestId);
      if (resolver) {
        this.pending.delete(msg.requestId);
        resolver({
          ok: Boolean(msg.ok),
          state: (msg.state as ExternalTabState | null) ?? null,
        });
      }
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  ping() {
    if (typeof window !== "undefined") {
      window.postMessage({ type: "KINO_BRIDGE_PING" }, "*");
    }
  }

  onConnectionChange(cb: (connected: boolean) => void): () => void {
    this.connectionListeners.add(cb);
    cb(this.connected);
    return () => this.connectionListeners.delete(cb);
  }

  onTabState(cb: (state: ExternalTabState) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  sendCommand(
    action: TabCommandAction,
    value?: number | boolean
  ): Promise<{ ok: boolean; state?: ExternalTabState | null }> {
    if (typeof window === "undefined" || !this.connected) {
      return Promise.resolve({ ok: false });
    }
    const requestId = `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve({ ok: false });
      }, 1500);

      this.pending.set(requestId, (res) => {
        clearTimeout(timer);
        resolve(res);
      });

      window.postMessage(
        { type: "KINO_TAB_CMD", requestId, action, value },
        "*"
      );
    });
  }

  destroy() {
    if (typeof window !== "undefined") {
      window.removeEventListener("message", this.boundHandler);
    }
    this.listeners.clear();
    this.connectionListeners.clear();
    this.pending.clear();
  }
}
