import cidLeLeSfx from '../audio/cid-le-le-mc.mp3';
import oyeMummyReSfx from '../audio/oye-mummy-re.mp3';
import enterCarSfx from '../audio/teri-maa-ki-teri-behen-ki-haath-be.mp3';
import evilCatLaughSfx from '../audio/evil-cat-laugh.mp3';
import tehelkaOmletteSfx from '../audio/tehelka-omlette.mp3';
import chalooSfx from '../audio/chaloo.mp3';
import freezeHitSfx from '../audio/teri-maa-ka-bosda-fat-jaga.mp3';
import ammaBehenSfx from '../audio/amma-behen-py-ajaunga.mp3';

const CUSTOM_SFX_URLS = {
  attackHit: cidLeLeSfx,
  carExplode: oyeMummyReSfx,
  enterCar: enterCarSfx,
  flipRival: evilCatLaughSfx,
  collision: tehelkaOmletteSfx,
  raceStart: chalooSfx,
  freezeHit: freezeHitSfx,
  repeatHit: ammaBehenSfx
};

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
  },
  flintstone: {
    // Prehistoric Stone & Log Cart: no engine/motor — procedural rolling boulder & rock-grit audio
    noEngine: true,
    isStoneRoller: true,
    isWoodCar: true,
    osc1Type: 'triangle',
    osc2Type: 'sawtooth',
    osc3Type: 'sine',
    baseHz: 26,
    spanHz: 120,
    ratio2: 1.5,
    ratio3: 0.5,
    hasBov: false,
    gain1: 0,
    gain2: 0,
    gain3: 0,
    cutoffBase: 210,
    cutoffSpan: 920,
    exhaustHz: 95,
    drive: 1,
    q: 1.0,
    volMul: 1.0
  },
  steam_car: {
    // Old-Model Vintage Wood Carriage: slow warm putt-putt pulse & wooden carriage clatter
    isOldModel: true,
    isWoodCar: true,
    osc1Type: 'triangle',
    osc2Type: 'sine',
    osc3Type: 'triangle',
    baseHz: 21,
    spanHz: 50,
    ratio2: 1.5,
    ratio3: 0.5,
    hasBov: false,
    gain1: 0.44,
    gain2: 0.24,
    gain3: 0.30,
    cutoffBase: 145,
    cutoffSpan: 315,
    exhaustHz: 80,
    drive: 2.2,
    q: 1.4,
    chuffBaseHz: 3.1,
    chuffSpanHz: 10.2,
    volMul: 1.06
  }
};

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.active = false;
    this.started = false;
    this.lastImpactAt = 0;
    this._lastUpdateMs = 0;
    this._noiseBufCache = new Map();
    this._customSfxCache = new Map();
    this._customSfxLastAt = new Map();
    this._victimLastHitAt = new Map();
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
    if (!p.isOldModel) {
      this.chuffFilterDepth?.gain.setTargetAtTime(0, now, 0.03);
      this.chuffNoiseDepth?.gain.setTargetAtTime(0, now, 0.03);
      this.chuffMixGain?.gain.setTargetAtTime(0, now, 0.03);
    }
    if (!p.isStoneRoller) {
      this.stoneRumbleGain?.gain.setTargetAtTime(0, now, 0.03);
      this.stoneGritGain?.gain.setTargetAtTime(0, now, 0.03);
    }
    if (p.silentDrive || p.noEngine) {
      this.engineGain?.gain.setTargetAtTime(0, now, 0.025);
    }
    if (p.silentDrive) {
      this.screechGain?.gain.setTargetAtTime(0, now, 0.025);
    }
  }

  init() {
    this.preloadCustomSfx();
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

    // Old-model vintage putt-putt LFO & wooden carriage chuff layer
    this.chuffLfo = this.ctx.createOscillator();
    this.chuffLfo.type = 'sine';
    this.chuffLfo.frequency.value = 3.2;

    this.chuffFilterDepth = this.ctx.createGain();
    this.chuffFilterDepth.gain.value = 0;
    this.chuffLfo.connect(this.chuffFilterDepth);
    this.chuffFilterDepth.connect(this.engineFilter.frequency);

    this.chuffNoiseSrc = this.ctx.createBufferSource();
    this.chuffNoiseSrc.buffer = noiseBuf;
    this.chuffNoiseSrc.loop = true;

    this.chuffNoiseFilter = this.ctx.createBiquadFilter();
    this.chuffNoiseFilter.type = 'bandpass';
    this.chuffNoiseFilter.frequency.value = 420;
    this.chuffNoiseFilter.Q.value = 1.9;

    this.chuffPulseGain = this.ctx.createGain();
    this.chuffPulseGain.gain.value = 0.55;

    this.chuffNoiseDepth = this.ctx.createGain();
    this.chuffNoiseDepth.gain.value = 0;
    this.chuffLfo.connect(this.chuffNoiseDepth);
    this.chuffNoiseDepth.connect(this.chuffPulseGain.gain);

    this.chuffMixGain = this.ctx.createGain();
    this.chuffMixGain.gain.value = 0;

    this.chuffNoiseSrc.connect(this.chuffNoiseFilter);
    this.chuffNoiseFilter.connect(this.chuffPulseGain);
    this.chuffPulseGain.connect(this.chuffMixGain);
    this.chuffMixGain.connect(this.master);

    this.chuffLfo.start();
    this.chuffNoiseSrc.start();

    // Heavy stone-roller synthesis graph (deep granite rumble + uneven roller revolution thump + coarse rock grit)
    const stoneLen = Math.floor(this.ctx.sampleRate * 2.0);
    const stoneRumbleBuf = this.ctx.createBuffer(1, stoneLen, this.ctx.sampleRate);
    const srData = stoneRumbleBuf.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < stoneLen; i++) {
      brown = brown * 0.965 + (Math.random() * 2 - 1) * 0.16;
      srData[i] = Math.max(-1, Math.min(1, brown * 1.9));
    }
    const xfLen = Math.min(2048, stoneLen >> 3);
    for (let i = 0; i < xfLen; i++) {
      const w = i / xfLen;
      const tail = srData[stoneLen - xfLen + i];
      srData[i] = srData[i] * w + tail * (1 - w);
    }

    const stoneGritBuf = this.ctx.createBuffer(1, stoneLen, this.ctx.sampleRate);
    const sgData = stoneGritBuf.getChannelData(0);
    let grain = 0;
    for (let i = 0; i < stoneLen; i++) {
      if (Math.random() < 0.032) {
        grain = (Math.random() * 2 - 1) * (0.45 + 0.55 * Math.random());
      } else {
        grain *= 0.84;
      }
      sgData[i] = Math.max(-1, Math.min(1, grain + (Math.random() * 2 - 1) * 0.12));
    }

    this.stoneRumbleSrc = this.ctx.createBufferSource();
    this.stoneRumbleSrc.buffer = stoneRumbleBuf;
    this.stoneRumbleSrc.loop = true;

    this.stoneRumbleFilter = this.ctx.createBiquadFilter();
    this.stoneRumbleFilter.type = 'lowpass';
    this.stoneRumbleFilter.frequency.value = 115;
    this.stoneRumbleFilter.Q.value = 1.65;

    this.stoneRumbleModGain = this.ctx.createGain();
    this.stoneRumbleModGain.gain.value = 0.72;

    this.stoneRumbleGain = this.ctx.createGain();
    this.stoneRumbleGain.gain.value = 0;

    this.stoneGritSrc = this.ctx.createBufferSource();
    this.stoneGritSrc.buffer = stoneGritBuf;
    this.stoneGritSrc.loop = true;

    this.stoneGritFilter = this.ctx.createBiquadFilter();
    this.stoneGritFilter.type = 'bandpass';
    this.stoneGritFilter.frequency.value = 540;
    this.stoneGritFilter.Q.value = 1.7;

    this.stoneGritGain = this.ctx.createGain();
    this.stoneGritGain.gain.value = 0;

    this.stoneLfo = this.ctx.createOscillator();
    this.stoneLfo.type = 'sine';
    this.stoneLfo.frequency.value = 2.4;

    this.stoneLfoFilterDepth = this.ctx.createGain();
    this.stoneLfoFilterDepth.gain.value = 28;
    this.stoneLfoAmpDepth = this.ctx.createGain();
    this.stoneLfoAmpDepth.gain.value = 0.24;

    this.stoneLfo.connect(this.stoneLfoFilterDepth);
    this.stoneLfoFilterDepth.connect(this.stoneRumbleFilter.frequency);
    this.stoneLfo.connect(this.stoneLfoAmpDepth);
    this.stoneLfoAmpDepth.connect(this.stoneRumbleModGain.gain);

    this.stoneRumbleSrc.connect(this.stoneRumbleFilter);
    this.stoneRumbleFilter.connect(this.stoneRumbleModGain);
    this.stoneRumbleModGain.connect(this.stoneRumbleGain);
    this.stoneRumbleGain.connect(this.master);

    this.stoneGritSrc.connect(this.stoneGritFilter);
    this.stoneGritFilter.connect(this.stoneGritGain);
    this.stoneGritGain.connect(this.master);

    this.stoneRumbleSrc.start();
    this.stoneGritSrc.start();
    this.stoneLfo.start();

    this.started = true;
    this._applyProfile();
  }

  _getNoiseBuffer(dur, shapeFn, key) {
    const k = `${key}:${dur}`;
    let buf = this._noiseBufCache.get(k);
    if (buf) return buf;
    const len = Math.max(128, Math.floor(this.ctx.sampleRate * dur));
    buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * shapeFn(i, len);
    }
    this._noiseBufCache.set(k, buf);
    return buf;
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
    this._rampGain(this.chuffMixGain?.gain, 0, 0.025);
    this._rampGain(this.chuffFilterDepth?.gain, 0, 0.025);
    this._rampGain(this.stoneRumbleGain?.gain, 0, 0.025);
    this._rampGain(this.stoneGritGain?.gain, 0, 0.025);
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
      this.stopCustomSfx();
      this._rampGain(this.master?.gain, 0, 0.04);
      this._fanfareTimer = setTimeout(() => {
        if (!this.active && this.ctx && this.ctx.state === 'running') {
          this.ctx.suspend().catch(() => { });
        }
      }, 65);
    } else if (!this.muted) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => { });
      this._rampGain(this.master?.gain, 0.32, 0.05);
      const noMotor = Boolean(this.profile?.silentDrive || this.profile?.noEngine);
      this._rampGain(this.engineGain?.gain, noMotor ? 0 : 0.06, 0.08);
    }
  }

  setMuted(muted) {
    this.muted = muted;
    if (!this.started || !this.ctx) return;
    if (muted) {
      this.silenceDriveLoops();
      this.stopCustomSfx();
      this._rampGain(this.master?.gain, 0, 0.04);
      setTimeout(() => {
        if (this.muted && this.ctx && this.ctx.state === 'running') {
          this.ctx.suspend().catch(() => { });
        }
      }, 70);
    } else if (this.active) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => { });
      this._rampGain(this.master?.gain, 0.32, 0.05);
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  update({ rpm, throttle, boost = false, slip = 0, curbRumble = 0, wallImpact = 0, speedMs = 0, airborne = false }) {
    if (!this.started || !this.ctx) return;
    if (this.muted || !this.active) {
      this.silenceDriveLoops();
      return;
    }
    const nowMs = performance.now();
    const hasImpact = wallImpact > 0.28;
    if (!hasImpact && nowMs - this._lastUpdateMs < 32) return;
    this._lastUpdateMs = nowMs;
    const now = this.ctx.currentTime;
    const p = this.profile;
    if (p.silentDrive) {
      this.silenceDriveLoops();
      return;
    }

    if (p.isStoneRoller) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.025);
      this.chuffMixGain?.gain.setTargetAtTime(0, now, 0.025);
      this.chuffFilterDepth?.gain.setTargetAtTime(0, now, 0.025);

      const rollSpd = airborne ? 0 : Math.abs(speedMs);
      const spdFrac = Math.min(1, rollSpd / 28);
      if (rollSpd < 0.25) {
        this.stoneRumbleGain?.gain.setTargetAtTime(0, now, 0.045);
        this.stoneGritGain?.gain.setTargetAtTime(0, now, 0.045);
        this.screechGain.gain.setTargetAtTime(0, now, 0.03);
      } else {
        const curbBoost = curbRumble > 0.18 ? 1 + curbRumble * 0.28 : 1;
        const lfoHz = 1.6 + spdFrac * 11.4;
        const rumbleCut = 78 + spdFrac * 115 + (curbRumble > 0.18 ? curbRumble * 48 : 0);
        const gritFreq = 380 + spdFrac * 620 + (curbRumble > 0.18 ? 140 : 0);
        const rumbleVol = Math.min(0.46, (0.12 + 0.32 * Math.pow(spdFrac, 0.72)) * curbBoost);
        const gritVol = Math.min(0.22, (0.04 + 0.14 * Math.pow(spdFrac, 0.85)) * curbBoost);

        this.stoneLfo?.frequency.setTargetAtTime(lfoHz, now, 0.04);
        this.stoneLfoFilterDepth?.gain.setTargetAtTime(18 + spdFrac * 34, now, 0.04);
        this.stoneRumbleFilter?.frequency.setTargetAtTime(rumbleCut, now, 0.05);
        this.stoneGritFilter?.frequency.setTargetAtTime(gritFreq, now, 0.05);
        this.stoneRumbleGain?.gain.setTargetAtTime(rumbleVol, now, 0.05);
        this.stoneGritGain?.gain.setTargetAtTime(gritVol, now, 0.05);

        // Coarse stone scrape on drift/curb (instead of slick rubber screech)
        const scrapeLvl = Math.max(0, slip - 0.30) * 0.22 + (curbRumble > 0.20 ? curbRumble * 0.09 : 0);
        this.screechGain.gain.setTargetAtTime(scrapeLvl > 0.004 ? Math.min(0.24, scrapeLvl) : 0, now, 0.04);
        this.screechFilter.frequency.setTargetAtTime(curbRumble > 0.20 ? 185 : 320, now, 0.05);
      }

      if (wallImpact > 0.28 && now - this.lastImpactAt > 0.28) {
        this.lastImpactAt = now;
        this.playImpact(wallImpact);
      }
      return;
    }

    if (this.stoneRumbleGain) this.stoneRumbleGain.gain.setTargetAtTime(0, now, 0.03);
    if (this.stoneGritGain) this.stoneGritGain.gain.setTargetAtTime(0, now, 0.03);
    const rpmFrac = Math.max(0, Math.min(1.05, rpm / 7400));

    const boostPitch = p.isOldModel ? (boost ? 6 : 0) : (boost ? 18 : 0);
    const baseFreq = p.baseHz + rpmFrac * p.spanHz + boostPitch;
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

    const throttleCut = p.isOldModel ? (throttle ? 110 : 0) : (throttle ? 340 : 0);
    const boostCut = p.isOldModel ? (boost ? 85 : 0) : (boost ? 420 : 0);
    const cutoff = p.cutoffBase + rpmFrac * p.cutoffSpan + throttleCut + boostCut;
    this.engineFilter.frequency.setTargetAtTime(cutoff, now, 0.04);
    // Keep idle drone very subtle when off-throttle so stationary engine never sounds like a nonstop buzz
    const idleMul = rpmFrac > 0.24 ? 0.11 : 0.045;
    const targetGain = (throttle || boost ? 0.32 : idleMul) * p.volMul;
    this.engineGain.gain.setTargetAtTime(targetGain, now, 0.05);

    if (this.chuffLfo && this.chuffFilterDepth && this.chuffMixGain) {
      if (p.isOldModel) {
        const chuffHz = (p.chuffBaseHz ?? 3.1) + rpmFrac * (p.chuffSpanHz ?? 10.2) + (boost ? 1.8 : 0);
        const filterDepth = (throttle || boost || rpmFrac > 0.22) ? (65 + rpmFrac * 135) : 35;
        const mixLvl = (throttle || boost ? 0.14 : (rpmFrac > 0.24 ? 0.065 : 0.022)) * p.volMul;
        this.chuffLfo.frequency.setTargetAtTime(chuffHz, now, 0.04);
        this.chuffFilterDepth.gain.setTargetAtTime(filterDepth, now, 0.05);
        this.chuffNoiseDepth?.gain.setTargetAtTime(0.42, now, 0.04);
        this.chuffNoiseFilter?.frequency.setTargetAtTime(360 + rpmFrac * 240, now, 0.05);
        this.chuffMixGain.gain.setTargetAtTime(mixLvl, now, 0.05);
      } else {
        this.chuffFilterDepth.gain.setTargetAtTime(0, now, 0.04);
        this.chuffNoiseDepth?.gain.setTargetAtTime(0, now, 0.04);
        this.chuffMixGain.gain.setTargetAtTime(0, now, 0.04);
      }
    }

    // Tire screech + curb rumble (wood cars produce low timber rattle instead of slick tire shriek)
    const screechLevel = Math.max(0, slip - 0.28) * 0.28 + (curbRumble > 0.22 ? curbRumble * 0.07 : 0);
    this.screechGain.gain.setTargetAtTime(screechLevel > 0.004 ? Math.min(0.28, screechLevel) : 0, now, 0.04);
    const screechFreq = p.isWoodCar ? (curbRumble > 0.22 ? 155 : 540) : (curbRumble > 0.22 ? 220 : 1200);
    this.screechFilter.frequency.setTargetAtTime(screechFreq, now, 0.05);

    if (wallImpact > 0.28 && now - this.lastImpactAt > 0.28) {
      this.lastImpactAt = now;
      this.playImpact(wallImpact);
    }
  }

  playWallHit(strength) {
    this.playImpact(strength);
  }

  playImpact(strength) {
    if (!this.started || !this.ctx || this.muted || !this.active || this.profile?.silentDrive) return;
    if (this._activeCustomEl && !this._activeCustomEl.paused && !this._activeCustomEl.ended) return;
    const now = this.ctx.currentTime;
    const isStone = Boolean(this.profile?.isStoneRoller);
    const isWood = Boolean(this.profile?.isWoodCar);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isStone ? 96 : isWood ? 185 : 125, now);
    osc.frequency.exponentialRampToValueAtTime(isStone ? 28 : isWood ? 52 : 32, now + (isStone ? 0.21 : isWood ? 0.14 : 0.19));
    g.gain.setValueAtTime(Math.min(0.62, 0.22 + strength * 0.42), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + (isStone ? 0.24 : isWood ? 0.17 : 0.23));
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.26);

    if (isWood) {
      // Secondary hollow wooden frame knock
      const knock = this.ctx.createOscillator();
      const kg = this.ctx.createGain();
      knock.type = 'sine';
      knock.frequency.setValueAtTime(265, now + 0.025);
      knock.frequency.exponentialRampToValueAtTime(105, now + 0.11);
      kg.gain.setValueAtTime(Math.min(0.32, 0.12 + strength * 0.22), now + 0.025);
      kg.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      knock.connect(kg);
      kg.connect(this.master);
      knock.start(now + 0.025);
      knock.stop(now + 0.14);
    }

    // Timber splinter crackle on wood cars vs metallic crunch transient on metal cars
    if (strength > 0.25) {
      const buf = this._getNoiseBuffer(isWood ? 0.12 : 0.16, (i, len) => Math.pow(1 - i / len, isWood ? 2.1 : 1.5), isWood ? 'wimp' : 'imp');
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(isWood ? (520 + strength * 260) : (950 + strength * 800), now);
      bp.Q.setValueAtTime(isWood ? 2.6 : 1.4, now);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(Math.min(0.38, strength * (isWood ? 0.30 : 0.34)), now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + (isWood ? 0.12 : 0.16));
      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.master);
      src.start(now);
    }
  }

  playExhaustPop(intensity = 0.8) {
    if (!this.started || !this.ctx || this.muted || !this.active || this.profile?.isOldModel || this.profile?.silentDrive || this.profile?.noEngine) return;
    if (!this.started || !this.ctx || this.muted || !this.active) return;
    const now = this.ctx.currentTime;
    // Subtle crisp exhaust overrun crackle (never low-frequency crash boom)
    const buf = this._getNoiseBuffer(0.065, (i, len) => Math.pow(1 - i / len, 2.8), 'pop');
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
    const buf = this._getNoiseBuffer(
      0.22,
      (i, len) => (0.65 + 0.35 * Math.sin(i * 0.018)) * Math.pow(1 - i / len, 1.4),
      'bov'
    );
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
    const buf = this._getNoiseBuffer(dur, (i, len) => Math.pow(1 - i / len, isCryo ? 1.4 : 1.15), isCryo ? 'cryo' : 'blast');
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
    this.stopCustomSfx();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => { });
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
            this.ctx.suspend().catch(() => { });
          }
        }, 80);
      }
    }, 1050);
  }

  _getOrCreateCustomAudio(key, url) {
    if (!this._customSfxCache) this._customSfxCache = new Map();
    let el = this._customSfxCache.get(key);
    if (!el && url && typeof Audio !== 'undefined') {
      try {
        el = new Audio(url);
        el.preload = 'auto';
        el.addEventListener?.('ended', () => {
          if (this._activeCustomEl === el) {
            this._activeCustomEl = null;
            this._activeCustomPriority = 0;
          }
        });
        this._customSfxCache.set(key, el);
      } catch {
        return null;
      }
    }
    return el || null;
  }

  preloadCustomSfx() {
    if (typeof Audio === 'undefined') return;
    for (const [key, url] of Object.entries(CUSTOM_SFX_URLS)) {
      if (url) this._getOrCreateCustomAudio(key, url);
    }
  }

  stopCustomSfx() {
    if (this._activeCustomStopTimer) {
      clearTimeout(this._activeCustomStopTimer);
      this._activeCustomStopTimer = null;
    }
    if (this._activeCustomEl) {
      try {
        this._activeCustomEl.pause();
        this._activeCustomEl.currentTime = 0;
      } catch {
        // Ignore pause errors
      }
      this._activeCustomEl = null;
    }
    this._activeCustomPriority = 0;
  }

  resetHitTracking() {
    this._victimLastHitAt?.clear();
  }

  _playCustomSfx(key, volume = 0.85, cooldownMs = 700, priority = 1, maxDurationMs = 0, nowMs = performance.now()) {
    if (this.muted || typeof Audio === 'undefined') return false;
    const url = CUSTOM_SFX_URLS[key];
    if (!url) return false;
    if (!this._customSfxLastAt) this._customSfxLastAt = new Map();
    const last = this._customSfxLastAt.get(key);
    if (last !== undefined && nowMs - last < cooldownMs) return false;

    // Single-voice rule: never let two custom SFX clips play over each other.
    if (this._activeCustomEl && !this._activeCustomEl.paused && !this._activeCustomEl.ended) {
      if (priority < (this._activeCustomPriority || 0)) return false;
      try {
        this._activeCustomEl.pause();
        this._activeCustomEl.currentTime = 0;
      } catch {
        // Ignore pause errors
      }
    }
    if (this._activeCustomStopTimer) {
      clearTimeout(this._activeCustomStopTimer);
      this._activeCustomStopTimer = null;
    }

    const el = this._getOrCreateCustomAudio(key, url);
    if (!el) return false;
    this._customSfxLastAt.set(key, nowMs);
    this._activeCustomEl = el;
    this._activeCustomPriority = priority;
    try {
      el.pause();
      el.currentTime = 0;
      el.volume = Math.max(0, Math.min(1, volume));
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => { });
      if (maxDurationMs > 0) {
        this._activeCustomStopTimer = setTimeout(() => {
          this._activeCustomStopTimer = null;
          if (this._activeCustomEl === el) {
            try {
              el.pause();
              el.currentTime = 0;
            } catch {
              // Ignore pause errors
            }
            this._activeCustomEl = null;
            this._activeCustomPriority = 0;
          }
        }, maxDurationMs);
      }
      return true;
    } catch {
      return false;
    }
  }

  playAttackHitSfx() {
    return this._playCustomSfx('attackHit', 0.9, 650, 3);
  }

  playCarExplodeSfx(nowMs = performance.now()) {
    // Stop around ~1.35s
    return this._playCustomSfx('carExplode', 0.95, 1550, 5, 1350, nowMs);
  }

  playEnterCarSfx() {
    return this._playCustomSfx('enterCar', 0.85, 1200, 2);
  }

  playFlipRivalSfx() {
    // Play once for 2 seconds when player flips a rival car
    return this._playCustomSfx('flipRival', 0.95, 2200, 4, 2000);
  }

  playCollisionSfx() {
    return this._playCustomSfx('collision', 0.9, 1400, 1);
  }

  playRaceStartSfx() {
    return this._playCustomSfx('raceStart', 0.95, 1500, 2);
  }

  playFreezeHitSfx(nowMs = performance.now()) {
    return this._playCustomSfx('freezeHit', 0.95, 1600, 5, 0, nowMs);
  }

  playRepeatHitSfx(nowMs = performance.now()) {
    return this._playCustomSfx('repeatHit', 0.95, 6000, 6, 0, nowMs);
  }

  /**
   * Plays `amma-behen-py-ajaunga.mp3` once when an attacker hits a local player
   * a second time within 5 seconds of a prior hit; otherwise plays normal hit SFX.
   */
  playPlayerWeaponHitSfx({ targetId = 'player', shooterId = null, weaponId = 'rocket', nowMs = performance.now(), windowMs = 5000 } = {}) {
    const victimKey = targetId == null ? 'player' : String(targetId);
    const isSelfHit = shooterId != null && targetId != null && String(shooterId) === victimKey;
    if (!isSelfHit) {
      if (!this._victimLastHitAt) this._victimLastHitAt = new Map();
      const prevAt = this._victimLastHitAt.get(victimKey);
      if (prevAt !== undefined) {
        const elapsedMs = nowMs - prevAt;
        if (elapsedMs >= 0 && elapsedMs <= windowMs) {
          this._victimLastHitAt.delete(victimKey);
          if (this.playRepeatHitSfx(nowMs)) return 'repeatHit';
        }
      }
      this._victimLastHitAt.set(victimKey, nowMs);
    }

    if (weaponId === 'snowball') {
      this.playFreezeHitSfx(nowMs);
      return 'freezeHit';
    }
    this.playCarExplodeSfx(nowMs);
    return 'carExplode';
  }
}
