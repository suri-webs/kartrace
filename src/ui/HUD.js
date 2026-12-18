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
    this.elPingRow = document.getElementById('hud-ping-row');
    this.elPing = document.getElementById('hud-ping');
    this.elGear = document.getElementById('hud-gear');
    this.elSpeed = document.getElementById('hud-speed');
    this.elRpmFill = document.getElementById('hud-rpm-fill');
    this.elThr = document.getElementById('bar-thr');
    this.elBrk = document.getElementById('bar-brk');
    this.elWrongWay = document.getElementById('wrong-way');
    this.elLapBanner = document.getElementById('lap-banner');
    this.elDrivePrompt = document.getElementById('drive-prompt');
    this.elFootHint = document.getElementById('foot-hint');
    this.elWeaponPanel = document.getElementById('weapon-panel');
    this.elWeaponIcon = document.getElementById('weapon-icon');
    this.elWeaponName = document.getElementById('weapon-name');
    this.elWeaponAmmo = document.getElementById('weapon-ammo');
    this.elWeaponKills = document.getElementById('weapon-kills');
    this.elTouchFire = document.getElementById('t-fire');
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
    this._cache = {};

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

  setOnFootState({ isOnFoot = false, nearCarDoor = false, repairPct = 100, canDrive = true } = {}) {
    if (
      this._cache.onFoot !== isOnFoot ||
      this._cache.nearDoor !== nearCarDoor ||
      this._cache.repairPct !== repairPct ||
      this._cache.canDrive !== canDrive
    ) {
      this._cache.onFoot = isOnFoot;
      this._cache.nearDoor = nearCarDoor;
      this._cache.repairPct = repairPct;
      this._cache.canDrive = canDrive;
      if (this.elDrivePrompt) {
        const showPrompt = isOnFoot && nearCarDoor && canDrive;
        this.elDrivePrompt.classList.toggle('hidden', !showPrompt);
        if (showPrompt) {
          this.elDrivePrompt.classList.remove('repairing');
          this.elDrivePrompt.innerHTML = '<kbd>E</kbd> DRIVE CAR';
        }
      }
      if (this.elFootHint) {
        this.elFootHint.classList.add('hidden');
      }
    }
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
    fps,
    pingMs = null,
    weapon,
    kills = 0,
    lootboxes = []
  }) {
    if (this._cache.speed !== speedKmh) {
      this._cache.speed = speedKmh;
      this.elSpeed.textContent = speedKmh;
    }
    const gearText = gear === -1 ? 'R' : gear === 0 ? 'N' : String(gear);
    if (this._cache.gear !== gearText) {
      this._cache.gear = gearText;
      this.elGear.textContent = gearText;
    }
    const rpmPct = `${Math.min(100, (rpm / 7400) * 100).toFixed(0)}%`;
    if (this._cache.rpmPct !== rpmPct) {
      this._cache.rpmPct = rpmPct;
      this.elRpmFill.style.width = rpmPct;
    }
    const thrW = throttle ? '100%' : '0%';
    if (this._cache.thrW !== thrW) {
      this._cache.thrW = thrW;
      this.elThr.style.width = thrW;
    }
    const brkW = brake ? '100%' : '0%';
    if (this._cache.brkW !== brkW) {
      this._cache.brkW = brkW;
      this.elBrk.style.width = brkW;
    }

    const surfText = surface === SURFACE.ROAD ? 'TARMAC' : surface === SURFACE.CURB ? 'KERB' : 'GRAVEL / GRASS';
    if (this._cache.surfText !== surfText) {
      this._cache.surfText = surfText;
      this.elSurface.textContent = surfText;
    }
    if (this.elFps && fps !== undefined && this._cache.fps !== fps) {
      this._cache.fps = fps;
      this.elFps.textContent = String(fps);
    }
    if (this.elPingRow && this.elPing) {
      const showPing = pingMs !== null && pingMs !== undefined;
      if (this._cache.showPing !== showPing) {
        this._cache.showPing = showPing;
        this.elPingRow.classList.toggle('hidden', !showPing);
      }
      if (showPing && this._cache.pingMs !== pingMs) {
        this._cache.pingMs = pingMs;
        this.elPing.textContent = `${pingMs} ms`;
      }
    }

    const lapText = isRaceMode ? `${Math.min(lap, totalLaps)} / ${totalLaps}` : `${lap}`;
    if (this._cache.lapText !== lapText) {
      this._cache.lapText = lapText;
      this.elLap.textContent = lapText;
    }
    if (isRaceMode) {
      const posText = `P${position}/${totalCars}`;
      if (this._cache.posText !== posText) {
        this._cache.posText = posText;
        this.elPos.textContent = posText;
      }
    }

    const lapBucket = currentLapMs > 0 ? ((currentLapMs / 47) | 0) : 0;
    if (this._cache.lapBucket !== lapBucket) {
      this._cache.lapBucket = lapBucket;
      this.elCurLap.textContent = formatTime(currentLapMs);
    }
    const bestText = formatTime(bestLapMs);
    if (this._cache.bestText !== bestText) {
      this._cache.bestText = bestText;
      this.elBestLap.textContent = bestText;
    }

    if (this._cache.sectorMask !== sectorMask) {
      this._cache.sectorMask = sectorMask;
      for (let i = 0; i < 3; i++) {
        this.sectors[i].classList.toggle('done', Boolean(sectorMask & (1 << i)));
      }
    }

    if (this._cache.wrongWay !== wrongWay) {
      this._cache.wrongWay = wrongWay;
      this.elWrongWay.classList.toggle('hidden', !wrongWay);
    }

    if (this.elWeaponPanel) {
      const nextIcon = weapon?.def?.iconImg || '';
      if (weapon && nextIcon) {
        if (!this._cache.weaponShown) {
          this._cache.weaponShown = true;
          this.elWeaponPanel.classList.remove('hidden');
        }
        if (this._cache.weaponIcon !== nextIcon) {
          this._cache.weaponIcon = nextIcon;
          this.elWeaponIcon.src = nextIcon;
          this.elWeaponIcon.alt = weapon.def.name;
        }
        if (this.elWeaponName && this._cache.weaponName !== weapon.def.name) {
          this._cache.weaponName = weapon.def.name;
          this.elWeaponName.textContent = weapon.def.name;
        }
        const ammoText = weapon.ammo > 0 ? `${weapon.ammo}/${weapon.maxAmmo}` : 'FIRING!';
        if (this.elWeaponAmmo && this._cache.weaponAmmo !== ammoText) {
          this._cache.weaponAmmo = ammoText;
          this.elWeaponAmmo.textContent = ammoText;
        }
        const hideTouchFire = weapon.ammo <= 0;
        if (this.elTouchFire && this._cache.hideTouchFire !== hideTouchFire) {
          this._cache.hideTouchFire = hideTouchFire;
          this.elTouchFire.classList.toggle('hidden', hideTouchFire);
        }
      } else {
        if (this._cache.weaponShown !== false) {
          this._cache.weaponShown = false;
          this.elWeaponPanel.classList.add('hidden');
        }
        const hideTouchFire = !(weapon && weapon.ammo > 0);
        if (this.elTouchFire && this._cache.hideTouchFire !== hideTouchFire) {
          this._cache.hideTouchFire = hideTouchFire;
          this.elTouchFire.classList.toggle('hidden', hideTouchFire);
        }
      }
      if (this.elWeaponKills && this._cache.kills !== kills) {
        this._cache.kills = kills;
        this.elWeaponKills.classList.toggle('hidden', kills <= 0);
        if (kills > 0) this.elWeaponKills.textContent = `${kills}`;
      }
    }

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.elLapBanner.classList.add('hidden');
    }

    this._minimapFrame = (this._minimapFrame + 1) & 3;
    if (this._minimapFrame === 0) {
      this.drawMinimap(playerPos, aiCars, lootboxes);
    }
  }

  toMap(x, z) {
    return [
      this.mapOffsetX + (x - this.trackProgress.minX) * this.mapScale,
      this.mapOffsetZ + (z - this.trackProgress.minZ) * this.mapScale
    ];
  }

  drawMinimap(playerPos, aiCars, lootboxes = []) {
    const ctx = this.mctx;
    ctx.clearRect(0, 0, this.minimap.width, this.minimap.height);
    ctx.drawImage(this.trackBg, 0, 0);

    // Active ? Lootboxes on minimap
    for (const lb of lootboxes) {
      if (!lb.active) continue;
      const bx = this.mapOffsetX + (lb.pos.x - this.trackProgress.minX) * this.mapScale;
      const by = this.mapOffsetZ + (lb.pos.z - this.trackProgress.minZ) * this.mapScale;
      ctx.fillStyle = '#facc15';
      ctx.fillRect(bx - 3.5, by - 3.5, 7, 7);
      ctx.strokeStyle = '#78350f';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx - 3.5, by - 3.5, 7, 7);
    }

    // AI dots (grey if destroyed, frost-blue if frozen, cyan if active)
    for (const ai of aiCars) {
      const ax = this.mapOffsetX + (ai.position.x - this.trackProgress.minX) * this.mapScale;
      const ay = this.mapOffsetZ + (ai.position.z - this.trackProgress.minZ) * this.mapScale;
      ctx.beginPath();
      ctx.arc(ax, ay, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = ai.destroyed ? '#64748b' : ai.frozen ? '#bae6fd' : '#38bdf8';
      ctx.fill();
    }

    // Player dot
    const px = this.mapOffsetX + (playerPos.x - this.trackProgress.minX) * this.mapScale;
    const py = this.mapOffsetZ + (playerPos.z - this.trackProgress.minZ) * this.mapScale;
    ctx.beginPath();
    ctx.arc(px, py, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ef4444';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
}
