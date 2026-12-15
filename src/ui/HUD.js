import { SURFACE } from '../game/TrackLoader.js';

export function formatTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--.---';
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const millis = Math.floor(ms % 1000);
  return `${mins}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export class HUD {
  constructor(trackProgress) {
    this.trackProgress = trackProgress;

    this.elHud = document.getElementById('hud');
    this.elPosBox = document.getElementById('hud-pos-box');
    this.elPos = document.getElementById('hud-pos');
    this.elLap = document.getElementById('hud-lap');
    this.elCurLap = document.getElementById('hud-cur-lap');
    this.elBestLap = document.getElementById('hud-best-lap');
    this.elSurface = document.getElementById('hud-surface');
    this.elFps = document.getElementById('hud-fps');
    this.elGear = document.getElementById('hud-gear');
    this.elSpeed = document.getElementById('hud-speed');
    this.elRpmFill = document.getElementById('hud-rpm-fill');
    this.elThr = document.getElementById('bar-thr');
    this.elBrk = document.getElementById('bar-brk');
    this.elWrongWay = document.getElementById('wrong-way');
    this.elLapBanner = document.getElementById('lap-banner');
    this.elStartLights = document.getElementById('start-lights');
    this.elLightsText = document.getElementById('lights-text');
    this.lightPods = Array.from(document.querySelectorAll('#start-lights .light-pod'));
    this.sectors = [
      document.getElementById('sec-1'),
      document.getElementById('sec-2'),
      document.getElementById('sec-3')
    ];

    this.minimap = document.getElementById('minimap-canvas');
    this.mctx = this.minimap.getContext('2d');
    this.elTrackTag = document.querySelector('.track-tag');
    this.bannerTimer = 0;
    this._minimapFrame = 0;

    this.trackBg = document.createElement('canvas');
    this.trackBg.width = this.minimap.width;
    this.trackBg.height = this.minimap.height;
    this.setTrackProgress(trackProgress, 'GRAND PRIX');
  }

  setTrackProgress(trackProgress, trackTag = 'GRAND PRIX') {
    this.trackProgress = trackProgress;
    if (this.elTrackTag) this.elTrackTag.textContent = trackTag;

    const pad = 16;
    const w = this.minimap.width - pad * 2;
    const h = this.minimap.height - pad * 2;
    const spanX = trackProgress.maxX - trackProgress.minX || 1;
    const spanZ = trackProgress.maxZ - trackProgress.minZ || 1;
    this.mapScale = Math.min(w / spanX, h / spanZ);
    this.mapOffsetX = (this.minimap.width - spanX * this.mapScale) * 0.5;
    this.mapOffsetZ = (this.minimap.height - spanZ * this.mapScale) * 0.5;

    const bctx = this.trackBg.getContext('2d');
    bctx.clearRect(0, 0, this.trackBg.width, this.trackBg.height);
    const pts = this.trackProgress.points;
    bctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const [mx, my] = this.toMap(pts[i].x, pts[i].z);
      if (i === 0) bctx.moveTo(mx, my);
      else bctx.lineTo(mx, my);
    }
    if (!this.trackProgress.isPointToPoint) bctx.closePath();
    bctx.lineWidth = 6.5;
    bctx.strokeStyle = 'rgba(56, 189, 248, 0.24)';
    bctx.stroke();
    bctx.lineWidth = 3;
    bctx.strokeStyle = '#e2e8f0';
    bctx.stroke();
    const [sx, sy] = this.toMap(pts[0].x, pts[0].z);
    bctx.fillStyle = '#ffffff';
    bctx.fillRect(sx - 4, sy - 4, 8, 8);
  }

  show(isRaceMode) {
    this.elHud.classList.remove('hidden');
    this.elPosBox.style.display = isRaceMode ? 'block' : 'none';
  }

  hide() {
    this.elHud.classList.add('hidden');
  }

  setStartLights(litCount, go = false, visible = true) {
    if (!visible) {
      this.elStartLights.classList.add('hidden');
      return;
    }
    this.elStartLights.classList.remove('hidden');
    // Hide bulky 2D light pods so the real 3D gantry light board on the track is front & center!
    const gantryBox = this.elStartLights.querySelector('.lights-gantry');
    if (gantryBox) gantryBox.style.display = 'none';
    this.elLightsText.classList.remove('red', 'set', 'go');
    if (go) {
      this.elLightsText.textContent = 'GREEN LIGHT — GO! GO! GO!';
      this.elLightsText.classList.add('go');
    } else if (litCount <= 2) {
      this.elLightsText.textContent = 'RED LIGHTS ON — GET READY';
      this.elLightsText.classList.add('red');
    } else {
      this.elLightsText.textContent = 'YELLOW LIGHTS — SET...';
      this.elLightsText.classList.add('set');
    }
  }

  showBanner(text, duration = 2.6) {
    this.elLapBanner.textContent = text;
    this.elLapBanner.classList.remove('hidden');
    this.bannerTimer = duration;
  }

  update({
    dt,
    speedKmh,
    gear,
    rpm,
    throttle,
    brake,
    surface,
    lap,
    totalLaps,
    isRaceMode,
    position,
    totalCars,
    currentLapMs,
    bestLapMs,
    sectorMask,
    wrongWay,
    playerPos,
    aiCars,
    fps
  }) {
    this.elSpeed.textContent = speedKmh;
    this.elGear.textContent = gear === -1 ? 'R' : gear === 0 ? 'N' : String(gear);
    this.elRpmFill.style.width = `${Math.min(100, (rpm / 7400) * 100).toFixed(1)}%`;
    this.elThr.style.width = throttle ? '100%' : '0%';
    this.elBrk.style.width = brake ? '100%' : '0%';

    this.elSurface.textContent =
      surface === SURFACE.ROAD ? 'TARMAC' : surface === SURFACE.CURB ? 'KERB' : 'GRAVEL / GRASS';
    if (this.elFps && fps !== undefined) this.elFps.textContent = String(fps);

    this.elLap.textContent = isRaceMode ? `${Math.min(lap, totalLaps)} / ${totalLaps}` : `${lap}`;
    if (isRaceMode) {
      this.elPos.textContent = `P${position}/${totalCars}`;
    }

    this.elCurLap.textContent = formatTime(currentLapMs);
    this.elBestLap.textContent = formatTime(bestLapMs);

    for (let i = 0; i < 3; i++) {
      this.sectors[i].classList.toggle('done', Boolean(sectorMask & (1 << i)));
    }

    this.elWrongWay.classList.toggle('hidden', !wrongWay);

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.elLapBanner.classList.add('hidden');
    }

    this._minimapFrame = (this._minimapFrame + 1) & 1;
    if (this._minimapFrame === 0) {
      this.drawMinimap(playerPos, aiCars);
    }
  }

  toMap(x, z) {
    return [
      this.mapOffsetX + (x - this.trackProgress.minX) * this.mapScale,
      this.mapOffsetZ + (z - this.trackProgress.minZ) * this.mapScale
    ];
  }

  drawMinimap(playerPos, aiCars) {
    const ctx = this.mctx;
    ctx.clearRect(0, 0, this.minimap.width, this.minimap.height);
    ctx.drawImage(this.trackBg, 0, 0);

    // AI dots
    for (const ai of aiCars) {
      const [ax, ay] = this.toMap(ai.position.x, ai.position.z);
      ctx.beginPath();
      ctx.arc(ax, ay, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
    }

    // Player dot
    const [px, py] = this.toMap(playerPos.x, playerPos.z);
    ctx.beginPath();
    ctx.arc(px, py, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ef4444';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
}
