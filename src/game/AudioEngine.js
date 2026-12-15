const CAR_SOUND_PROFILES = {
  cartoon_sports: {
    // Punchy V8 Muscle Coupe: deep throaty rumble + fifth + sub-octave
    osc1Type: 'sawtooth',
    osc2Type: 'triangle',
    osc3Type: 'sine',
    baseHz: 30,
    spanHz: 135,
    ratio2: 1.505,
    ratio3: 0.5,
    gain1: 0.55,
    gain2: 0.42,
    gain3: 0.36,
    cutoffBase: 220,
    cutoffSpan: 1050,
    q: 3.6,
    volMul: 1.0
  },
  awesome_jdm: {
    // Widebody JDM: high-revving inline-6 rasp + turbo whistle at boost/high RPM
    osc1Type: 'sawtooth',
    osc2Type: 'square',
    osc3Type: 'sine',
    baseHz: 42,
    spanHz: 192,
    ratio2: 2.004,
    ratio3: 0, // Special turbo spool whistle
    turboWhistle: true,
    gain1: 0.52,
    gain2: 0.16,
    gain3: 0.14,
    cutoffBase: 300,
    cutoffSpan: 1450,
    q: 4.4,
    volMul: 0.96
  },
  fennec: {
    // Fennec RL: choppy rally boxer growl + rocket boost punch
    osc1Type: 'sawtooth',
    osc2Type: 'sawtooth',
    osc3Type: 'triangle',
    baseHz: 35,
    spanHz: 155,
    ratio2: 1.26,
    ratio3: 0.506,
    gain1: 0.48,
    gain2: 0.36,
    gain3: 0.34,
    cutoffBase: 250,
    cutoffSpan: 1220,
    q: 4.8,
    volMul: 0.98
  },
  cyberpunk: {
    // Cyberpunk GT: futuristic EV turbine whine + resonant synth bass
    osc1Type: 'sine',
    osc2Type: 'triangle',
    osc3Type: 'sawtooth',
    baseHz: 62,
    spanHz: 275,
    ratio2: 2.02,
    ratio3: 0.498,
    gain1: 0.56,
    gain2: 0.44,
    gain3: 0.24,
    cutoffBase: 360,
    cutoffSpan: 1950,
    q: 5.4,
    volMul: 0.94
  },
  modern_sports: {
    // 488 Cartoon: exotic Italian flat-plane supercar howl
    osc1Type: 'sawtooth',
    osc2Type: 'sawtooth',
    osc3Type: 'triangle',
    baseHz: 46,
    spanHz: 230,
    ratio2: 1.498,
    ratio3: 2.99,
    gain1: 0.48,
    gain2: 0.38,
    gain3: 0.22,
    cutoffBase: 340,
    cutoffSpan: 1800,
    q: 3.2,
    volMul: 0.96
  },
  cartoon_racer: {
    // Aero Racer: zippy high-RPM track rotary / kart buzz
    osc1Type: 'square',
    osc2Type: 'sawtooth',
    osc3Type: 'sine',
    baseHz: 52,
    spanHz: 240,
    ratio2: 1.335,
    ratio3: 0.5,
    gain1: 0.34,
    gain2: 0.46,
    gain3: 0.30,
    cutoffBase: 360,
    cutoffSpan: 1620,
    q: 4.0,
    volMul: 0.94
  }
};

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.active = false;
    this.started = false;
    this.lastImpactAt = 0;
    this._fanfareTimer = null;
    this.carId = 'cartoon_sports';
    this.profile = CAR_SOUND_PROFILES.cartoon_sports;
  }

  setCarProfile(carId = 'cartoon_sports') {
    this.carId = carId;
    this.profile = CAR_SOUND_PROFILES[carId] || CAR_SOUND_PROFILES.cartoon_sports;
    this._applyProfile();
  }

  _applyProfile() {
    if (!this.started || !this.ctx) return;
    const p = this.profile;
    const now = this.ctx.currentTime;
    this.osc1.type = p.osc1Type;
    this.osc2.type = p.osc2Type;
    this.osc3.type = p.osc3Type;
    this.osc1Gain.gain.setTargetAtTime(p.gain1, now, 0.04);
    this.osc2Gain.gain.setTargetAtTime(p.gain2, now, 0.04);
    this.osc3Gain.gain.setTargetAtTime(p.turboWhistle ? 0 : p.gain3, now, 0.04);
    this.engineFilter.Q.setTargetAtTime(p.q, now, 0.04);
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

    // 3-oscillator car engine synth + lowpass exhaust filter
    this.osc1 = this.ctx.createOscillator();
    this.osc2 = this.ctx.createOscillator();
    this.osc3 = this.ctx.createOscillator();

    this.osc1Gain = this.ctx.createGain();
    this.osc2Gain = this.ctx.createGain();
    this.osc3Gain = this.ctx.createGain();

    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 340;
    this.engineFilter.Q.value = 3.5;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;

    this.osc1.connect(this.osc1Gain);
    this.osc2.connect(this.osc2Gain);
    this.osc3.connect(this.osc3Gain);
    this.osc1Gain.connect(this.engineFilter);
    this.osc2Gain.connect(this.engineFilter);
    // Route turbo whistle (osc3 when turboWhistle) post-filter or through filter cleanly
    this.osc3Gain.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.master);

    this.osc1.start();
    this.osc2.start();
    this.osc3.start();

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
    this._applyProfile();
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

  update({ rpm, throttle, boost = false, slip, curbRumble, wallImpact }) {
    if (!this.started || !this.ctx || this.muted || !this.active) return;
    const now = this.ctx.currentTime;
    const p = this.profile;
    const rpmFrac = Math.max(0, Math.min(1.05, rpm / 7400));

    const baseFreq = p.baseHz + rpmFrac * p.spanHz + (boost ? 18 : 0);
    this.osc1.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.osc2.frequency.setTargetAtTime(baseFreq * p.ratio2, now, 0.03);

    if (p.turboWhistle) {
      const whistleFreq = 820 + rpmFrac * 1750 + (boost ? 420 : 0);
      const whistleGain = throttle || boost ? Math.max(0, (rpmFrac - 0.35) * p.gain3 * 1.4) : 0.01;
      this.osc3.frequency.setTargetAtTime(whistleFreq, now, 0.04);
      this.osc3Gain.gain.setTargetAtTime(whistleGain, now, 0.05);
    } else {
      this.osc3.frequency.setTargetAtTime(baseFreq * p.ratio3, now, 0.03);
    }

    const cutoff = p.cutoffBase + rpmFrac * p.cutoffSpan + (throttle ? 340 : 0) + (boost ? 420 : 0);
    this.engineFilter.frequency.setTargetAtTime(cutoff, now, 0.04);
    const targetGain = (throttle || boost ? 0.34 : 0.17) * p.volMul;
    this.engineGain.gain.setTargetAtTime(targetGain, now, 0.05);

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

  playPickup() {
    if (!this.started || !this.ctx || this.muted || !this.active) return;
    const now = this.ctx.currentTime;
    const notes = [659.25, 880.0, 1174.66];
    notes.forEach((freq, idx) => {
      const start = now + idx * 0.055;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.26, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.14);
      osc.connect(g);
      g.connect(this.master);
      osc.start(start);
      osc.stop(start + 0.16);
    });
  }

  playWeaponFire(weaponId = 'rocket') {
    if (!this.started || !this.ctx || this.muted || !this.active) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    if (weaponId === 'energy') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(980, now);
      osc.frequency.exponentialRampToValueAtTime(190, now + 0.16);
      g.gain.setValueAtTime(0.24, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    } else if (weaponId === 'snowball') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(125, now + 0.14);
      g.gain.setValueAtTime(0.28, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(260, now);
      osc.frequency.exponentialRampToValueAtTime(62, now + 0.24);
      g.gain.setValueAtTime(0.32, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    }
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  playExplosion(weaponId = 'rocket') {
    if (!this.started || !this.ctx || this.muted || !this.active) return;
    const now = this.ctx.currentTime;

    // Deep sub-bass boom
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = weaponId === 'energy' ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(weaponId === 'snowball' ? 240 : 155, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.42);
    g.gain.setValueAtTime(0.55, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.48);

    // Filtered explosion crunch burst
    const len = Math.floor(this.ctx.sampleRate * 0.36);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = weaponId === 'snowball' ? 'bandpass' : 'lowpass';
    filt.frequency.setValueAtTime(weaponId === 'snowball' ? 1600 : 780, now);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.42, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    src.connect(filt);
    filt.connect(ng);
    ng.connect(this.master);
    src.start(now);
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
