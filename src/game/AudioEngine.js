function makeSaturationCurve(amount = 14) {
  const n = 256;
  const curve = new Float32Array(n);
  const k = Math.max(0.5, amount);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
  }
  return curve;
}

const CAR_SOUND_PROFILES = {
  cartoon_sports: {
    // AE86 Levin GT: 4A-GE twin-cam 4-cyl induction rasp & sharp exhaust bark
    osc1Type: 'sawtooth',
    osc2Type: 'triangle',
    osc3Type: 'sine',
    baseHz: 34,
    spanHz: 148,
    ratio2: 1.504,
    ratio3: 0.5,
    gain1: 0.54,
    gain2: 0.42,
    gain3: 0.34,
    cutoffBase: 240,
    cutoffSpan: 1180,
    exhaustHz: 145,
    drive: 12,
    q: 3.4,
    volMul: 0.98
  },
  awesome_jdm: {
    // Nissan 180SX: SR20DET inline-4 street drift + turbo spool & BOV flutter
    osc1Type: 'sawtooth',
    osc2Type: 'square',
    osc3Type: 'sine',
    baseHz: 38,
    spanHz: 178,
    ratio2: 2.003,
    ratio3: 0,
    turboWhistle: true,
    hasBov: true,
    gain1: 0.50,
    gain2: 0.16,
    gain3: 0.14,
    cutoffBase: 280,
    cutoffSpan: 1420,
    exhaustHz: 165,
    drive: 16,
    q: 4.1,
    volMul: 0.96
  },
  fennec: {
    // Fennec GT: Uneven Flat-4 Boxer rally growl + turbo boost & anti-lag pops
    osc1Type: 'sawtooth',
    osc2Type: 'sawtooth',
    osc3Type: 'triangle',
    baseHz: 32,
    spanHz: 144,
    ratio2: 1.252,
    ratio3: 0.504,
    hasBov: true,
    gain1: 0.48,
    gain2: 0.38,
    gain3: 0.36,
    cutoffBase: 220,
    cutoffSpan: 1160,
    exhaustHz: 120,
    drive: 18,
    q: 4.5,
    volMul: 0.98
  },
  cyberpunk: {
    // Quadra Turbo-R: Dual-inverter EV hypercar turbine + deep resonant synth bass
    osc1Type: 'sine',
    osc2Type: 'triangle',
    osc3Type: 'sawtooth',
    baseHz: 58,
    spanHz: 265,
    ratio2: 2.02,
    ratio3: 0.5,
    gain1: 0.56,
    gain2: 0.44,
    gain3: 0.22,
    cutoffBase: 360,
    cutoffSpan: 1950,
    exhaustHz: 230,
    drive: 3,
    q: 5.2,
    volMul: 0.94
  },
  modern_sports: {
    // Ferrari 488 GTB: Flat-plane crank twin-turbo V8 Italian exotic scream
    osc1Type: 'sawtooth',
    osc2Type: 'sawtooth',
    osc3Type: 'triangle',
    baseHz: 48,
    spanHz: 232,
    ratio2: 1.498,
    ratio3: 2.995,
    hasBov: true,
    gain1: 0.48,
    gain2: 0.38,
    gain3: 0.24,
    cutoffBase: 350,
    cutoffSpan: 1880,
    exhaustHz: 205,
    drive: 15,
    q: 3.1,
    volMul: 0.96
  },
  cartoon_racer: {
    // Abarth 595 Corsa: Brappy Italian 1.4T Record Monza dual-exhaust burble
    osc1Type: 'square',
    osc2Type: 'sawtooth',
    osc3Type: 'sine',
    baseHz: 40,
    spanHz: 185,
    ratio2: 1.335,
    ratio3: 0.5,
    hasBov: true,
    gain1: 0.34,
    gain2: 0.46,
    gain3: 0.32,
    cutoffBase: 300,
    cutoffSpan: 1480,
    exhaustHz: 155,
    drive: 15,
    q: 3.8,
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
    if (this.exhaustResonator) {
      this.exhaustResonator.frequency.setTargetAtTime(p.exhaustHz || 155, now, 0.05);
    }
    if (this.engineDrive) {
      this.engineDrive.curve = makeSaturationCurve(p.drive || 12);
    }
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

    this.engineDrive = this.ctx.createWaveShaper ? this.ctx.createWaveShaper() : null;
    if (this.engineDrive) {
      this.engineDrive.curve = makeSaturationCurve(12);
      this.engineDrive.oversample = '2x';
    }

    // Resonant exhaust tailpipe formant boost
    this.exhaustResonator = this.ctx.createBiquadFilter();
    this.exhaustResonator.type = 'peaking';
    this.exhaustResonator.frequency.value = 155;
    this.exhaustResonator.Q.value = 1.8;
    this.exhaustResonator.gain.value = 5.5;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;

    this.osc1.connect(this.osc1Gain);
    this.osc2.connect(this.osc2Gain);
    this.osc3.connect(this.osc3Gain);
    if (this.engineDrive) {
      this.osc1Gain.connect(this.engineDrive);
      this.osc2Gain.connect(this.engineDrive);
      this.engineDrive.connect(this.engineFilter);
    } else {
      this.osc1Gain.connect(this.engineFilter);
      this.osc2Gain.connect(this.engineFilter);
    }
    this.osc3Gain.connect(this.engineFilter);
    this.engineFilter.connect(this.exhaustResonator);
    this.exhaustResonator.connect(this.engineGain);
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
    this._rampGain(this.engineGain?.gain, 0, 0.025);
    this._rampGain(this.screechGain?.gain, 0, 0.025);
    if (this.profile?.turboWhistle) {
      this._rampGain(this.osc3Gain?.gain, 0, 0.025);
    }
  }

  /**
   * Controls whether gameplay audio is allowed (false in menu/paused/finished).
   */
  setActive(active) {
    this._clearFanfareTimer();
    this.active = Boolean(active);
    if (!this.started || !this.ctx) return;

    if (!this.active) {
      this.silenceDriveLoops();
      this._rampGain(this.master?.gain, 0, 0.04);
      this._fanfareTimer = setTimeout(() => {
        if (!this.active && this.ctx && this.ctx.state === 'running') {
          this.ctx.suspend().catch(() => {});
        }
      }, 65);
    } else if (!this.muted) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      this._rampGain(this.master?.gain, 0.32, 0.05);
      this._rampGain(this.engineGain?.gain, 0.06, 0.08);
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

  update({ rpm, throttle, boost = false, slip = 0, curbRumble = 0, wallImpact = 0 }) {
    if (!this.started || !this.ctx) return;
    if (this.muted || !this.active) {
      this.silenceDriveLoops();
      return;
    }
    const now = this.ctx.currentTime;
    const p = this.profile;
    const rpmFrac = Math.max(0, Math.min(1.05, rpm / 7400));

    const baseFreq = p.baseHz + rpmFrac * p.spanHz + (boost ? 18 : 0);
    this.osc1.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.osc2.frequency.setTargetAtTime(baseFreq * p.ratio2, now, 0.03);

    if (p.turboWhistle) {
      const whistleFreq = 820 + rpmFrac * 1750 + (boost ? 420 : 0);
      const whistleGain = (throttle || boost) && rpmFrac > 0.35 ? (rpmFrac - 0.35) * p.gain3 * 1.4 : 0;
      this.osc3.frequency.setTargetAtTime(whistleFreq, now, 0.04);
      this.osc3Gain.gain.setTargetAtTime(whistleGain, now, 0.04);
    } else {
      this.osc3.frequency.setTargetAtTime(baseFreq * p.ratio3, now, 0.03);
    }

    const cutoff = p.cutoffBase + rpmFrac * p.cutoffSpan + (throttle ? 340 : 0) + (boost ? 420 : 0);
    this.engineFilter.frequency.setTargetAtTime(cutoff, now, 0.04);
    // Keep idle drone very subtle when off-throttle so stationary engine never sounds like a nonstop buzz
    const idleMul = rpmFrac > 0.24 ? 0.11 : 0.045;
    const targetGain = (throttle || boost ? 0.32 : idleMul) * p.volMul;
    this.engineGain.gain.setTargetAtTime(targetGain, now, 0.05);

    // Tire screech + curb rumble (zeroed cleanly when not sliding or hitting curbs)
    const screechLevel = Math.max(0, slip - 0.28) * 0.28 + (curbRumble > 0.22 ? curbRumble * 0.07 : 0);
    this.screechGain.gain.setTargetAtTime(screechLevel > 0.004 ? Math.min(0.28, screechLevel) : 0, now, 0.04);
    this.screechFilter.frequency.setTargetAtTime(curbRumble > 0.22 ? 220 : 1200, now, 0.05);

    if (wallImpact > 0.28 && now - this.lastImpactAt > 0.28) {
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
    osc.frequency.setValueAtTime(125, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.19);
    g.gain.setValueAtTime(Math.min(0.6, 0.22 + strength * 0.42), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.23);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.25);

    // Metallic crunch/scrape transient on heavier hits
    if (strength > 0.25) {
      const len = Math.floor(this.ctx.sampleRate * 0.16);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 1.5);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(950 + strength * 800, now);
      bp.Q.setValueAtTime(1.4, now);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(Math.min(0.38, strength * 0.34), now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.master);
      src.start(now);
    }
  }

  playExhaustPop(intensity = 0.8) {
    if (!this.started || !this.ctx || this.muted || !this.active) return;
    const now = this.ctx.currentTime;
    // Subtle crisp exhaust overrun crackle (never low-frequency crash boom)
    const len = Math.floor(this.ctx.sampleRate * 0.065);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.8);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(520 + Math.random() * 180, now);
    bp.Q.setValueAtTime(1.8, now);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(Math.min(0.14, 0.11 * intensity), now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    src.connect(bp);
    bp.connect(ng);
    ng.connect(this.master);
    src.start(now);
  }

  playTurboBlowOff() {
    if (!this.started || !this.ctx || this.muted || !this.active || !this.profile?.hasBov) return;
    const now = this.ctx.currentTime;
    const len = Math.floor(this.ctx.sampleRate * 0.22);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      // Fluttering BOV chirp modulation
      const flutter = 0.65 + 0.35 * Math.sin(i * 0.018);
      ch[i] = (Math.random() * 2 - 1) * flutter * Math.pow(1 - i / len, 1.4);
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(3400, now);
    hp.frequency.exponentialRampToValueAtTime(1550, now + 0.20);
    hp.Q.setValueAtTime(2.6, now);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.master);
    src.start(now);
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
    const isCryo = weaponId === 'snowball';
    const isEnergy = weaponId === 'energy';

    // Deep sub-bass concussion wave
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = isEnergy ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(isCryo ? 280 : isEnergy ? 210 : 140, now);
    osc.frequency.exponentialRampToValueAtTime(24, now + 0.52);
    g.gain.setValueAtTime(0.62, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.56);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.58);

    // Filtered blast roar + shrapnel/ice shatter crackle
    const dur = isCryo ? 0.38 : 0.62;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, isCryo ? 1.4 : 1.15);
      ch[i] = (Math.random() * 2 - 1) * env;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = isCryo ? 'bandpass' : 'lowpass';
    filt.frequency.setValueAtTime(isCryo ? 2400 : isEnergy ? 1850 : 950, now);
    filt.frequency.exponentialRampToValueAtTime(isCryo ? 900 : 160, now + dur);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.50, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + dur);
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
