/**
 * Lightweight Phoenix v1.0.0 WebSocket client matching server-kopie/realtime.py.
 * Built specifically for iOS Safari Home Screen PWA resilience:
 * - Instant reconnect + re-subscribe on visibilitychange, pageshow, and online events.
 * - Automatic 20s heartbeat to stay well inside server's 120s IDLE_TIMEOUT.
 * - Shared single WebSocket multiplexed across watch-party, friends, and remote channels.
 */

export interface ChannelCallbacks {
  presenceKey?: string;
  onBroadcast?: (event: string, payload: Record<string, unknown>) => void;
  onPresenceState?: (state: Record<string, { metas: Record<string, unknown>[] }>) => void;
  onPresenceDiff?: (diff: {
    joins?: Record<string, { metas: Record<string, unknown>[] }>;
    leaves?: Record<string, { metas: Record<string, unknown>[] }>;
  }) => void;
  onStatus?: (joined: boolean) => void;
}

interface SubscribedTopic {
  topic: string;
  callbacks: ChannelCallbacks;
  joined: boolean;
  lastTracked?: Record<string, unknown>;
}

export class RealtimeHub {
  private ws: WebSocket | null = null;
  private tokenGetter: () => Promise<string | null> = async () => null;
  private topics = new Map<string, SubscribedTopic>();
  private refCounter = 1;
  private heartbeatTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private reconnectDelay = 800;
  private active = false;
  private listenersBound = false;

  configure(tokenGetter: () => Promise<string | null>) {
    this.tokenGetter = tokenGetter;
    if (!this.listenersBound && typeof window !== 'undefined') {
      this.listenersBound = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.active) {
          this.ensureConnected(true);
        }
      });
      window.addEventListener('pageshow', () => {
        if (this.active) this.ensureConnected(true);
      });
      window.addEventListener('online', () => {
        if (this.active) this.ensureConnected(true);
      });
    }
  }

  start() {
    this.active = true;
    this.ensureConnected(false);
  }

  stop() {
    this.active = false;
    this.clearTimers();
    this.topics.forEach((t) => {
      t.joined = false;
      t.callbacks.onStatus?.(false);
    });
    this.topics.clear();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  subscribe(topic: string, callbacks: ChannelCallbacks): () => void {
    const entry: SubscribedTopic = { topic, callbacks, joined: false };
    this.topics.set(topic, entry);
    this.active = true;
    if (this.ws?.readyState === WebSocket.OPEN) {
      void this.sendJoin(entry);
    } else {
      this.ensureConnected(false);
    }
    return () => this.unsubscribe(topic);
  }

  unsubscribe(topic: string) {
    const entry = this.topics.get(topic);
    if (!entry) return;
    this.topics.delete(topic);
    if (this.ws?.readyState === WebSocket.OPEN && entry.joined) {
      this.rawSend({ topic, event: 'phx_leave', payload: {}, ref: this.nextRef() });
    }
    entry.joined = false;
    entry.callbacks.onStatus?.(false);
  }

  broadcast(topic: string, event: string, payload: Record<string, unknown>) {
    const entry = this.topics.get(topic);
    if (!entry?.joined || this.ws?.readyState !== WebSocket.OPEN) return;
    this.rawSend({
      topic,
      event: 'broadcast',
      payload: { type: 'broadcast', event, payload },
      ref: this.nextRef(),
    });
  }

  track(topic: string, state: Record<string, unknown>) {
    const entry = this.topics.get(topic);
    if (!entry) return;
    entry.lastTracked = state;
    if (!entry.joined || this.ws?.readyState !== WebSocket.OPEN) return;
    this.rawSend({
      topic,
      event: 'presence',
      payload: { event: 'track', payload: state },
      ref: this.nextRef(),
    });
  }

  private nextRef(): string {
    return String(this.refCounter++);
  }

  private clearTimers() {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private ensureConnected(forceFresh: boolean) {
    if (!this.active || this.topics.size === 0) return;
    if (forceFresh && this.ws) {
      // On iOS Safari wake-up, a seemingly OPEN socket is often half-dead; probe or recycle
      if (this.ws.readyState === WebSocket.OPEN) {
        this.rawSend({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: this.nextRef() });
        // Also refresh tokens on active topics
        void this.pushFreshTokens();
        return;
      }
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/realtime/v1/websocket?vsn=1.0.0`;
    try {
      const ws = new WebSocket(url);
      this.ws = ws;
      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.reconnectDelay = 800;
        this.startHeartbeat();
        this.topics.forEach((entry) => {
          void this.sendJoin(entry);
        });
      };
      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        this.handleMessage(String(ev.data || ''));
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.clearTimers();
        this.topics.forEach((entry) => {
          if (entry.joined) {
            entry.joined = false;
            entry.callbacks.onStatus?.(false);
          }
        });
        if (this.active && this.topics.size > 0) {
          this.scheduleReconnect();
        }
      };
      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer !== null) return;
    const wait = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 1.6, 10_000);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.ensureConnected(false);
    }, wait);
  }

  private startHeartbeat() {
    if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = window.setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.rawSend({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: this.nextRef() });
      }
    }, 20_000);
  }

  private async pushFreshTokens() {
    const token = await this.tokenGetter();
    if (!token || this.ws?.readyState !== WebSocket.OPEN) return;
    this.topics.forEach((entry) => {
      if (entry.joined) {
        this.rawSend({ topic: entry.topic, event: 'access_token', payload: { access_token: token }, ref: this.nextRef() });
      }
    });
  }

  private async sendJoin(entry: SubscribedTopic) {
    const token = await this.tokenGetter();
    if (!token || this.ws?.readyState !== WebSocket.OPEN) return;
    this.rawSend({
      topic: entry.topic,
      event: 'phx_join',
      payload: {
        access_token: token,
        config: {
          broadcast: { self: false, ack: false },
          presence: { key: entry.callbacks.presenceKey || '' },
          private: true,
        },
      },
      ref: this.nextRef(),
    });
  }

  private rawSend(obj: Record<string, unknown>) {
    try {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify(obj));
      }
    } catch {
      // ignore
    }
  }

  private handleMessage(raw: string) {
    let msg: { topic?: string; event?: string; payload?: Record<string, unknown> };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const topic = msg.topic || '';
    const event = msg.event || '';
    const payload = msg.payload || {};
    const entry = this.topics.get(topic);
    if (!entry) return;

    if (event === 'phx_reply') {
      if (payload.status === 'ok' && !entry.joined) {
        entry.joined = true;
        entry.callbacks.onStatus?.(true);
        if (entry.lastTracked) {
          this.track(topic, entry.lastTracked);
        }
      }
      return;
    }
    if (event === 'phx_close') {
      entry.joined = false;
      entry.callbacks.onStatus?.(false);
      return;
    }
    if (event === 'broadcast') {
      const bEvent = String(payload.event || '');
      const bPayload = (payload.payload && typeof payload.payload === 'object' ? payload.payload : {}) as Record<string, unknown>;
      entry.callbacks.onBroadcast?.(bEvent, bPayload);
      return;
    }
    if (event === 'presence_state') {
      entry.callbacks.onPresenceState?.(payload as unknown as Record<string, { metas: Record<string, unknown>[] }>);
      return;
    }
    if (event === 'presence_diff') {
      entry.callbacks.onPresenceDiff?.(
        payload as unknown as {
          joins?: Record<string, { metas: Record<string, unknown>[] }>;
          leaves?: Record<string, { metas: Record<string, unknown>[] }>;
        },
      );
    }
  }
}

export const realtimeHub = new RealtimeHub();
