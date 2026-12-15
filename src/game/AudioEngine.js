export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.active = false;
    this.started = false;
    this.lastImpactAt = 0;
    this._fanfareTimer = null;
  }

  init() {
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended' && this.active && !this.muted) {
        this.ctx.resume();
      }
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(this.ctx.destination);

    // V8 engine dual oscillators + lowpass exhaust filter
    this.osc1 = this.ctx.createOscillator();
    this.osc2 = this.ctx.createOscillator();
    this.osc1.type = 'sawtooth';
    this.osc2.type = 'triangle';

    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 340;
    this.engineFilter.Q.value = 3.5;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;

    this.osc1.connect(this.engineFilter);
    this.osc2.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.master);

    this.osc1.start();
    this.osc2.start();

    // Tire screech noise generator
    const bufLen = this.ctx.sampleRate * 1.5;
    const noiseBuf = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) data[i] = Math.random() * 2 - 1;

    this.screechSrc = this.ctx.createBufferSource();
    this.screechSrc.buffer = noiseBuf;
    this.screechSrc.loop = true;

    this.screechFilter = this.ctx.createBiquadFilter();
    this.screechFilter.type = 'bandpass';
    this.screechFilter.frequency.value = 1150;
    this.screechFilter.Q.value = 4.2;

    this.screechGain = this.ctx.createGain();
    this.screechGain.gain.value = 0;

    this.screechSrc.connect(this.screechFilter);
    this.screechFilter.connect(this.screechGain);
    this.screechGain.connect(this.master);
    this.screechSrc.start();

    this.started = true;
  }

  _clearFanfareTimer() {
    if (this._fanfareTimer) {
      clearTimeout(this._fanfareTimer);
      this._fanfareTimer = null;
    }
  }

  _rampGain(param, target, duration = 0.05) {
    if (!this.ctx || !param) return;
    const now = this.ctx.currentTime;
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    param.linearRampToValueAtTime(target, now + duration);
  }

  silenceDriveLoops() {
    if (!this.started || !this.ctx) return;
    this._rampGain(this.engineGain?.gain, 0, 0.04);
    this._rampGain(this.screechGain?.gain, 0, 0.03);
  }

  /**
   * Controls whether gameplay audio is allowed (false in menu/paused/finished).
   */
  setActive(active) {
    this._clearFanfareTimer();
    this.active = active;
    if (!this.started || !this.ctx) return;

    if (!active) {
      this.silenceDriveLoops();
      this._rampGain(this.master?.gain, 0, 0.05);
      this._fanfareTimer = setTimeout(() => {
        if (!this.active && this.ctx && this.ctx.state === 'running') {
          this.ctx.suspend().catch(() => {});
        }
      }, 90);
    } else if (!this.muted) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      this._rampGain(this.master?.gain, 0.32, 0.05);
      this._rampGain(this.engineGain?.gain, 0.16, 0.08);
    }
  }

  setMuted(muted) {
    this.muted = muted;
    if (!this.started || !this.ctx) return;
    if (muted) {
      this.silenceDriveLoops();
      this._rampGain(this.master?.gain, 0, 0.04);
      setTimeout(() => {
        if (this.muted && this.ctx && this.ctx.state === 'running') {
          this.ctx.suspend().catch(() => {});
        }
      }, 70);
    } else if (this.active) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      this._rampGain(this.master?.gain, 0.32, 0.05);
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  update({ rpm, throttle, slip, curbRumble, wallImpact }) {
    if (!this.started || !this.ctx || this.muted || !this.active) return;
    const now = this.ctx.currentTime;

    // V8 firing frequency approximation
    const baseFreq = 32 + (rpm / 7400) * 145;
    this.osc1.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.osc2.frequency.setTargetAtTime(baseFreq * 1.505, now, 0.03);

    const cutoff = 240 + (rpm / 7400) * 1100 + (throttle ? 320 : 0);
    this.engineFilter.frequency.setTargetAtTime(cutoff, now, 0.04);
    this.engineGain.gain.setTargetAtTime(throttle ? 0.34 : 0.17, now, 0.05);

    // Tire screech + curb rumble
    const screechLevel = Math.max(0, slip - 0.18) * 0.25 + curbRumble * 0.08;
    this.screechGain.gain.setTargetAtTime(Math.min(0.28, screechLevel), now, 0.04);
    this.screechFilter.frequency.setTargetAtTime(curbRumble > 0.2 ? 220 : 1200, now, 0.05);

    if (wallImpact > 0.12 && now - this.lastImpactAt > 0.22) {
      this.lastImpactAt = now;
      this.playImpact(wallImpact);
    }
  }

  playImpact(strength) {
    if (!this.started || !this.ctx || this.muted || !this.active) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.18);
    g.gain.setValueAtTime(Math.min(0.55, 0.2 + strength * 0.4), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  playBeep(freq = 520, duration = 0.12) {
    if (!this.started || !this.ctx || this.muted || !this.active) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playFinishFanfare(isWinner = true) {
    this._clearFanfareTimer();
    this.active = false;
    if (!this.started || !this.ctx || this.muted) {
      this.setActive(false);
      return;
    }

    // Immediately zero out continuous engine & tire screech loops
    this.silenceDriveLoops();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    this._rampGain(this.master?.gain, 0.32, 0.02);

    const notes = isWinner
      ? [523.25, 659.25, 783.99, 1046.5]
      : [392.0, 493.88, 587.33, 783.99];
    const now = this.ctx.currentTime;
    notes.forEach((freq, idx) => {
      const start = now + idx * 0.11;
      const dur = idx === notes.length - 1 ? 0.55 : 0.18;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = idx === notes.length - 1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.28, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + dur);
      osc.connect(g);
      g.connect(this.master);
      osc.start(start);
      osc.stop(start + dur + 0.03);
    });

    // Fully suspend AudioContext once fanfare finishes so zero background sound stays alive
    this._fanfareTimer = setTimeout(() => {
      if (!this.active && this.ctx) {
        this._rampGain(this.master?.gain, 0, 0.06);
        setTimeout(() => {
          if (!this.active && this.ctx && this.ctx.state === 'running') {
            this.ctx.suspend().catch(() => {});
          }
        }, 80);
      }
    }, 1050);
  }
}
