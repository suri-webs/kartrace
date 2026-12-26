export const DEFAULT_LIVE_WS_URL = 'wss://kartrace-backend.onrender.com/ws';

export function normalizeWsUrl(rawInput) {
  let raw = String(rawInput || '').trim();
  if (!raw) return '';
  if (raw.startsWith('http://')) raw = 'ws://' + raw.slice(7);
  else if (raw.startsWith('https://')) raw = 'wss://' + raw.slice(8);
  else if (!raw.startsWith('ws://') && !raw.startsWith('wss://') && !raw.startsWith('/')) {
    const isSecure = typeof window !== 'undefined' && window.location.protocol === 'https:';
    raw = (isSecure ? 'wss://' : 'ws://') + raw;
  }

  if (raw.startsWith('/')) {
    if (typeof window === 'undefined') return raw;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}${raw}`;
  }

  try {
    const u = new URL(raw);
    if (!u.pathname || u.pathname === '/') {
      u.pathname = '/ws';
    }
    return u.toString();
  } catch {
    return raw;
  }
}

export function getDefaultWsUrl() {
  if (typeof window !== 'undefined') {
    const q = new URLSearchParams(window.location.search).get('ws');
    if (q) return normalizeWsUrl(q);
    try {
      const saved = window.localStorage.getItem('gp_ws_url_v2');
      if (saved) return normalizeWsUrl(saved);
    } catch {
      // ignore storage restrictions
    }
  }
  const envUrl = import.meta?.env?.VITE_WS_URL;
  if (envUrl) return normalizeWsUrl(envUrl);

  return DEFAULT_LIVE_WS_URL;
}

export class SocketClient {
  constructor() {
    this.ws = null;
    this.url = getDefaultWsUrl();
    this.status = 'disconnected'; // 'disconnected' | 'connecting' | 'connected' | 'error'
    this.playerId = null;
    this.room = null;
    this.rooms = [];
    this.rttMs = 0;
    this.clockOffsetMs = 0;
    this._listeners = new Map();
    this._pingTimer = null;
    this._retryTimer = null;
    this._manualClose = false;
  }

  on(type, fn) {
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  _emit(type, payload) {
    const set = this._listeners.get(type);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch (err) {
        console.error('Socket listener error:', err);
      }
    }
  }

  get isConnected() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  get isHost() {
    return Boolean(this.room && this.playerId && this.room.hostId === this.playerId);
  }

  serverNow() {
    return Date.now() + this.clockOffsetMs;
  }

  setServerUrl(nextUrl) {
    const normalized = normalizeWsUrl(nextUrl);
    if (!normalized) return this.url;
    this.url = normalized;
    try {
      window.localStorage.setItem('gp_ws_url_v2', normalized);
    } catch {
      // ignore
    }
    return normalized;
  }

  _warmUpHttpHealth() {
    if (typeof fetch !== 'function' || !this.url) return;
    try {
      const u = new URL(this.url);
      u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:';
      u.pathname = '/health';
      u.search = '';
      fetch(u.toString(), { mode: 'cors', cache: 'no-store' }).catch(() => { });
    } catch {
      // ignore invalid URL
    }
  }

  connect(overrideUrl = null, attempt = 0) {
    if (overrideUrl) this.setServerUrl(overrideUrl);
    if (!this.url) this.url = getDefaultWsUrl();

    this.disconnect();
    this._manualClose = false;
    this.status = 'connecting';
    this._emit('status', { status: this.status, url: this.url, waking: attempt > 0, attempt });

    if (attempt === 0 && this.url.startsWith('wss://')) {
      this._warmUpHttpHealth();
    }

    let sock;
    let openedOnce = false;
    try {
      sock = new WebSocket(this.url);
    } catch (err) {
      this.status = 'error';
      this._emit('status', { status: 'error', url: this.url, error: err?.message || 'Invalid WebSocket URL' });
      return;
    }

    this.ws = sock;

    sock.addEventListener('open', () => {
      if (this.ws !== sock) return;
      openedOnce = true;
      this.status = 'connected';
      this._emit('status', { status: 'connected', url: this.url, waking: false, attempt: 0 });
      this._startPingLoop();
      this.send('list_rooms');
    });

    sock.addEventListener('message', (ev) => {
      if (this.ws !== sock) return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'welcome') {
        this.playerId = msg.playerId;
        this.rooms = Array.isArray(msg.rooms) ? msg.rooms : [];
        if (msg.serverTs) {
          this.clockOffsetMs = msg.serverTs - Date.now();
        }
        this._emit('welcome', msg);
        this._emit('room_list', this.rooms);
      } else if (msg.type === 'pong') {
        const now = Date.now();
        const rtt = Math.max(0, now - (Number(msg.clientTs) || now));
        this.rttMs = this.rttMs > 0 ? Math.round(this.rttMs * 0.65 + rtt * 0.35) : rtt;
        if (msg.serverTs) {
          const sampleOffset = msg.serverTs + rtt * 0.5 - now;
          this.clockOffsetMs = Math.round(this.clockOffsetMs * 0.7 + sampleOffset * 0.3);
        }
        this._emit('ping_update', { rttMs: this.rttMs });
      } else if (msg.type === 'room_list') {
        this.rooms = Array.isArray(msg.rooms) ? msg.rooms : [];
        this._emit('room_list', this.rooms);
      } else if (msg.type === 'room_state') {
        this.room = msg.room || null;
        this._emit('room_state', this.room);
      } else if (msg.type === 'room_left') {
        this.room = null;
        this._emit('room_state', null);
      } else if (msg.type === 'race_countdown') {
        if (msg.room) this.room = msg.room;
        this._emit('race_countdown', msg);
      } else {
        this._emit(msg.type, msg);
      }
    });

    sock.addEventListener('error', () => {
      if (this.ws !== sock) return;
      // Suppress transient error flash while auto-retrying cold Render wakeup
      if (!openedOnce && !this._manualClose && attempt < 4) return;
      this.status = 'error';
      this._emit('status', { status: 'error', url: this.url });
    });

    sock.addEventListener('close', () => {
      if (this.ws !== sock) return;
      this._stopPingLoop();
      this.ws = null;
      this.playerId = null;
      this.room = null;
      if (!openedOnce && !this._manualClose && attempt < 4) {
        this.status = 'connecting';
        this._emit('status', { status: 'connecting', url: this.url, waking: true, attempt: attempt + 1 });
        this._retryTimer = setTimeout(() => {
          this._retryTimer = null;
          if (!this._manualClose) {
            this.connect(null, attempt + 1);
          }
        }, 2500);
        return;
      }
      this.status = this._manualClose ? 'disconnected' : 'error';
      this._emit('status', { status: this.status, url: this.url });
      this._emit('room_state', null);
    });
  }

  disconnect() {
    this._manualClose = true;
    this._stopPingLoop();
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.playerId = null;
    this.room = null;
    this.status = 'disconnected';
    this._emit('status', { status: 'disconnected', url: this.url });
  }

  send(type, data = {}) {
    if (!this.isConnected) return false;
    try {
      this.ws.send(JSON.stringify({ type, ...data }));
      return true;
    } catch {
      return false;
    }
  }

  sendPacket(packet) {
    if (!this.isConnected || !packet) return false;
    try {
      this.ws.send(JSON.stringify(packet));
      return true;
    } catch {
      return false;
    }
  }

  _startPingLoop() {
    this._stopPingLoop();
    this.send('ping', { clientTs: Date.now() });
    this._pingTimer = setInterval(() => {
      if (this.isConnected) {
        this.send('ping', { clientTs: Date.now() });
      }
    }, 3000);
  }

  _stopPingLoop() {
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
  }
}
