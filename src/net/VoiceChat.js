const ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }
];

export class VoiceChat {
  constructor({ sendSignal, sendVoiceState, onStateChange } = {}) {
    this.sendSignal = sendSignal || (() => {});
    this.sendVoiceState = sendVoiceState || (() => {});
    this.onStateChange = onStateChange || (() => {});

    this.localId = null;
    this.micEnabled = false;
    this.localSpeaking = false;
    this.speakerMuted = false;

    this._localStream = null;
    this._localTrack = null;
    this._audioCtx = null;
    this._localAnalyser = null;
    this._localFreqBuf = null;
    this._speakHoldUntil = 0;
    this._meterTimer = null;

    // peerId -> { pc, audioEl, makingOffer, ignoreOffer, sender, stream }
    this._peers = new Map();
    // peerId -> { micEnabled, speaking }
    this.peerStates = new Map();
  }

  setLocalPlayerId(id) {
    this.localId = id || null;
  }

  isPeerMicOn(peerId) {
    return Boolean(this.peerStates.get(peerId)?.micEnabled);
  }

  isPeerSpeaking(peerId) {
    const st = this.peerStates.get(peerId);
    return Boolean(st?.micEnabled && st?.speaking);
  }

  applyRemoteVoiceState({ playerId, micEnabled, speaking }) {
    if (!playerId) return;
    this.peerStates.set(playerId, {
      micEnabled: Boolean(micEnabled),
      speaking: Boolean(speaking)
    });
    this.onStateChange();
  }

  async toggleMic() {
    if (this.micEnabled) {
      this.micEnabled = false;
      this.localSpeaking = false;
      if (this._localTrack) {
        this._localTrack.enabled = false;
      }
      this.sendVoiceState({ micEnabled: false, speaking: false });
      this.onStateChange();
      return { ok: true, micEnabled: false };
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      return { ok: false, error: 'Microphone or WebRTC not supported in this browser.' };
    }

    try {
      if (!this._localStream) {
        this._localStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          },
          video: false
        });
        this._localTrack = this._localStream.getAudioTracks()[0] || null;
        this._initLocalMeter();
      }
      if (!this._localTrack) {
        return { ok: false, error: 'No audio input track detected.' };
      }
      this._localTrack.enabled = true;
      this.micEnabled = true;

      // Attach local audio track to all existing peer connections
      for (const [, peer] of this._peers) {
        if (!peer.sender) {
          peer.sender = peer.pc.addTrack(this._localTrack, this._localStream);
        } else if (peer.sender.track !== this._localTrack) {
          await peer.sender.replaceTrack(this._localTrack);
        }
      }

      this.sendVoiceState({ micEnabled: true, speaking: false });
      this.onStateChange();
      return { ok: true, micEnabled: true };
    } catch (err) {
      const msg =
        err?.name === 'NotAllowedError'
          ? 'Microphone permission denied by browser.'
          : err?.message || 'Unable to access microphone.';
      return { ok: false, error: msg };
    }
  }

  toggleSpeakerMute() {
    this.speakerMuted = !this.speakerMuted;
    for (const peer of this._peers.values()) {
      if (peer.audioEl) peer.audioEl.muted = this.speakerMuted;
    }
    this.onStateChange();
    return this.speakerMuted;
  }

  _initLocalMeter() {
    if (this._meterTimer || !this._localStream) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        this._audioCtx = new Ctx();
        const src = this._audioCtx.createMediaStreamSource(this._localStream);
        this._localAnalyser = this._audioCtx.createAnalyser();
        this._localAnalyser.fftSize = 256;
        src.connect(this._localAnalyser);
        this._localFreqBuf = new Uint8Array(this._localAnalyser.fftSize);
      }
    } catch {
      // meter optional
    }

    this._meterTimer = setInterval(() => {
      if (!this.micEnabled || !this._localAnalyser || !this._localFreqBuf) {
        if (this.localSpeaking) {
          this.localSpeaking = false;
          this.sendVoiceState({ micEnabled: this.micEnabled, speaking: false });
          this.onStateChange();
        }
        return;
      }
      if (this._audioCtx?.state === 'suspended') {
        this._audioCtx.resume().catch(() => {});
      }
      this._localAnalyser.getByteTimeDomainData(this._localFreqBuf);
      let sumSq = 0;
      for (let i = 0; i < this._localFreqBuf.length; i++) {
        const v = (this._localFreqBuf[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / this._localFreqBuf.length);
      const now = performance.now();
      if (rms > 0.022) {
        this._speakHoldUntil = now + 380;
      }
      const nextSpeaking = now < this._speakHoldUntil;
      if (nextSpeaking !== this.localSpeaking) {
        this.localSpeaking = nextSpeaking;
        this.sendVoiceState({ micEnabled: this.micEnabled, speaking: nextSpeaking });
        this.onStateChange();
      }
    }, 110);
  }

  _ensurePeer(peerId) {
    if (!peerId || peerId === this.localId || typeof RTCPeerConnection === 'undefined') return null;
    let entry = this._peers.get(peerId);
    if (entry) return entry;

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.muted = this.speakerMuted;
    audioEl.style.display = 'none';
    document.body.appendChild(audioEl);

    entry = {
      pc,
      audioEl,
      makingOffer: false,
      ignoreOffer: false,
      sender: null
    };

    if (this._localTrack && this._localStream) {
      entry.sender = pc.addTrack(this._localTrack, this._localStream);
    } else if (this.localId && this.localId < peerId) {
      // Allow listening to remote peers even before enabling our own mic
      try {
        pc.addTransceiver('audio', { direction: 'recvonly' });
      } catch {
        // ignore older browsers
      }
    }

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        this.sendSignal(peerId, { candidate: candidate.toJSON ? candidate.toJSON() : candidate });
      }
    };

    pc.onnegotiationneeded = async () => {
      try {
        entry.makingOffer = true;
        await pc.setLocalDescription();
        this.sendSignal(peerId, { desc: pc.localDescription?.toJSON ? pc.localDescription.toJSON() : pc.localDescription });
      } catch {
        // ignore transient negotiation errors
      } finally {
        entry.makingOffer = false;
      }
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams?.[0] || new MediaStream([ev.track]);
      if (audioEl.srcObject !== stream) {
        audioEl.srcObject = stream;
        audioEl.play().catch(() => {});
      }
    };

    this._peers.set(peerId, entry);
    return entry;
  }

  syncPeers(roomPlayers = []) {
    const activeIds = new Set();
    for (const p of roomPlayers) {
      if (!p?.id) continue;
      if (p.id === this.localId) continue;
      activeIds.add(p.id);
      if (!this.peerStates.has(p.id)) {
        this.peerStates.set(p.id, { micEnabled: Boolean(p.mic), speaking: false });
      } else if (typeof p.mic === 'boolean') {
        const cur = this.peerStates.get(p.id);
        cur.micEnabled = p.mic;
      }
      this._ensurePeer(p.id);
    }

    for (const [peerId] of this._peers) {
      if (!activeIds.has(peerId)) {
        this._removePeer(peerId);
      }
    }
  }

  async handleSignal({ fromId, desc, candidate }) {
    if (!fromId) return;
    const entry = this._ensurePeer(fromId);
    if (!entry) return;
    const pc = entry.pc;
    const polite = Boolean(this.localId && fromId && this.localId > fromId);

    try {
      if (desc) {
        const offerCollision = desc.type === 'offer' && (entry.makingOffer || pc.signalingState !== 'stable');
        entry.ignoreOffer = !polite && offerCollision;
        if (entry.ignoreOffer) return;

        await pc.setRemoteDescription(desc);
        if (desc.type === 'offer') {
          if (this._localTrack && this._localStream && !entry.sender) {
            entry.sender = pc.addTrack(this._localTrack, this._localStream);
          }
          await pc.setLocalDescription();
          this.sendSignal(fromId, { desc: pc.localDescription?.toJSON ? pc.localDescription.toJSON() : pc.localDescription });
        }
      } else if (candidate) {
        try {
          await pc.addIceCandidate(candidate);
        } catch {
          if (!entry.ignoreOffer) throw new Error('ICE failed');
        }
      }
    } catch {
      // ignore transient signaling race
    }
  }

  _removePeer(peerId) {
    const entry = this._peers.get(peerId);
    if (!entry) return;
    try {
      entry.pc.close();
    } catch {
      // ignore
    }
    entry.audioEl?.remove();
    this._peers.delete(peerId);
    this.peerStates.delete(peerId);
  }

  disposeAll() {
    this.micEnabled = false;
    this.localSpeaking = false;
    if (this._meterTimer) {
      clearInterval(this._meterTimer);
      this._meterTimer = null;
    }
    if (this._localStream) {
      for (const t of this._localStream.getTracks()) {
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
      this._localStream = null;
      this._localTrack = null;
    }
    if (this._audioCtx) {
      this._audioCtx.close().catch(() => {});
      this._audioCtx = null;
      this._localAnalyser = null;
    }
    for (const peerId of [...this._peers.keys()]) {
      this._removePeer(peerId);
    }
    this.peerStates.clear();
    this.onStateChange();
  }
}
