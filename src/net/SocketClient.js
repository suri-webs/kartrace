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
      const saved = window.localStorage.getItem('gp_ws_url');
      if (saved) return normalizeWsUrl(saved);
    } catch {
      // ignore storage restrictions
    }
  }
  const envUrl = import.meta?.env?.VITE_WS_URL;
  if (envUrl) return normalizeWsUrl(envUrl);

  if (typeof window !== 'undefined') {
    const port = window.location.port;
    const isLocalVite = port === '5173' || port === '4173';
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    if (isLocalVite) {
      return `${proto}//${window.location.host}/ws`;
    }
    return `${proto}//${window.location.hostname}:3001/ws`;
  }
  return 'ws://localhost:3001/ws';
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
      window.localStorage.setItem('gp_ws_url', normalized);
    } catch {
      // ignore
    }
    return normalized;
  }

  connect(overrideUrl = null) {
    if (overrideUrl) this.setServerUrl(overrideUrl);
    if (!this.url) this.url = getDefaultWsUrl();

    this.disconnect();
    this._manualClose = false;
    this.status = 'connecting';
    this._emit('status', { status: this.status, url: this.url });

    let sock;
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
      this.status = 'connected';
      this._emit('status', { status: 'connected', url: this.url });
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
      this.status = 'error';
      this._emit('status', { status: 'error', url: this.url });
    });

    sock.addEventListener('close', () => {
      if (this.ws !== sock) return;
      this._stopPingLoop();
      this.ws = null;
      this.playerId = null;
      this.room = null;
      this.status = this._manualClose ? 'disconnected' : 'error';
      this._emit('status', { status: this.status, url: this.url });
      this._emit('room_state', null);
    });
  }

  disconnect() {
    this._manualClose = true;
    this._stopPingLoop();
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
