import { SURFACE } from '../game/TrackLoader.js';
import { CHARACTER_AVATARS, getCharacterAvatar } from '../data/characterCatalog.js';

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
    this.elRoster = document.getElementById('hud-roster');
    this._rosterNodes = [];
    this.elGear = document.getElementById('hud-gear');
    this.elSpeed = document.getElementById('hud-speed');
    this.elRpmArc = document.getElementById('hud-rpm-arc');
    this.elRpmNeedle = document.getElementById('hud-rpm-needle');
    this.elDialTicks = document.getElementById('hud-dial-ticks');
    this.elModeLabel = document.getElementById('hud-mode-label');
    this._dialArcLen = 343.48;
    this._buildDialTicks();
    this.elRpmFill = document.getElementById('hud-rpm-fill');
    this.rpmSegs = Array.from(document.querySelectorAll('#hud-rpm-segs .rpm-seg'));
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
    this.elAimOverlay = document.getElementById('aim-overlay');
    this.elAimReticle = document.getElementById('aim-reticle');
    this.elAimTargetBox = document.getElementById('aim-target-box');
    this.elAimTargetTag = document.getElementById('aim-target-tag');
    this.aimCandNodes = Array.from({ length: 6 }, (_, i) => {
      const el = document.getElementById(`aim-cand-${i}`);
      return el ? { el, distEl: el.querySelector('.aim-cand-dist'), shown: false, text: '' } : null;
    });
    this.elStartLights = document.getElementById('start-lights');
    this.elLightsGantry = this.elStartLights?.querySelector('.lights-gantry') || null;
    this.elLightsText = document.getElementById('lights-text');
    this._viewW = window.innerWidth || 1280;
    this._viewH = window.innerHeight || 720;
    this.lightPods = Array.from(document.querySelectorAll('#start-lights .light-pod'));
    this.sectors = [
      document.getElementById('sec-1'),
      document.getElementById('sec-2'),
      document.getElementById('sec-3')
    ];

    this.minimap = document.getElementById('minimap-canvas');
    this.mctx = this.minimap.getContext('2d');
    this.elMinimapLap = document.getElementById('hud-mm-lap');
    this.elTrackTag = document.querySelector('.track-tag');
    this.elTrackTitle = document.getElementById('hud-track-name');
    this.bannerTimer = 0;
    this._minimapFrame = 0;
    this._minimapAccum = 0.1;
    this._smoothRpm = 1100;
    this._cache = {};

    // Preload driver portraits & pre-bake 56x56 circular offscreen canvases (zero runtime clip/blur stalls!)
    this._avatarImgs = new Map();
    this._headSpriteCache = new Map();
    for (const [charId, url] of Object.entries(CHARACTER_AVATARS)) {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => { this._headSpriteCache.clear(); };
      img.src = url;
      this._avatarImgs.set(charId, img);
    }

    this.trackBg = document.createElement('canvas');
    this.trackBg.width = this.minimap.width;
    this.trackBg.height = this.minimap.height;
    this.setTrackProgress(trackProgress, 'GRAND PRIX');
  }

  setTrackProgress(trackProgress, trackTag = 'GRAND PRIX') {
    this.trackProgress = trackProgress;
    if (this.elTrackTag) this.elTrackTag.textContent = trackTag;
    if (this.elTrackTitle) {
      this.elTrackTitle.textContent = String(trackTag || 'Grand Prix')
        .toLowerCase()
        .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
    }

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
    const strokeTrackPath = () => {
      bctx.lineCap = 'round';
      bctx.lineJoin = 'round';
      bctx.lineWidth = 11.5;
      bctx.strokeStyle = 'rgba(15, 23, 42, 0.58)';
      bctx.stroke();
      bctx.lineWidth = 8.4;
      bctx.strokeStyle = '#dbe4ef';
      bctx.stroke();
    };

    bctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const [mx, my] = this.toMap(pts[i].x, pts[i].z);
      if (i === 0) bctx.moveTo(mx, my);
      else bctx.lineTo(mx, my);
    }
    if (!this.trackProgress.isPointToPoint) bctx.closePath();
    strokeTrackPath();

    const branches = this.trackProgress.mapConfig?.minimapBranches;
    if (Array.isArray(branches)) {
      for (const branch of branches) {
        if (!Array.isArray(branch) || branch.length < 2) continue;
        bctx.beginPath();
        for (let i = 0; i < branch.length; i++) {
          const [bx, by] = this.toMap(branch[i][0], branch[i][2]);
          if (i === 0) bctx.moveTo(bx, by);
          else bctx.lineTo(bx, by);
        }
        strokeTrackPath();
      }
    }

    // Start/finish checkered flag cleanly beside start line
    const [sx, sy] = this.toMap(pts[0].x, pts[0].z);
    const nextPt = pts[Math.min(1, pts.length - 1)] || pts[0];
    const [nx, ny] = this.toMap(nextPt.x, nextPt.z);
    const tx = nx - sx;
    const ty = ny - sy;
    const tl = Math.hypot(tx, ty) || 1;
    // Perpendicular offset out from track edge
    const perpX = ty / tl;
    const perpY = -tx / tl;
    const tickX = perpX * 4.5;
    const tickY = perpY * 4.5;
    bctx.beginPath();
    bctx.moveTo(sx - tickX, sy - tickY);
    bctx.lineTo(sx + tickX, sy + tickY);
    bctx.lineWidth = 2.6;
    bctx.strokeStyle = '#0f172a';
    bctx.stroke();

    const fx = Math.max(12, Math.min(this.trackBg.width - 22, sx + (sx < this.trackBg.width * 0.72 ? 12 : -18)));
    const fy = Math.max(14, Math.min(this.trackBg.height - 16, sy - 6));
    bctx.fillStyle = '#ffffff';
    bctx.fillRect(fx, fy - 2, 1.8, 13);
    const cols = 4;
    const rows = 3;
    const cell = 3;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        bctx.fillStyle = (r + c) % 2 === 0 ? '#ffffff' : '#0f172a';
        bctx.fillRect(fx + 2 + c * cell, fy - 2 + r * cell, cell, cell);
      }
    }
    bctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    bctx.lineWidth = 0.8;
    bctx.strokeRect(fx + 2, fy - 2, cols * cell, rows * cell);
  }

  _buildDialTicks() {
    if (!this.elDialTicks || this.elDialTicks.childNodes.length > 0) return;
    const svgNS = 'http://www.w3.org/2000/svg';
    const cx = 100;
    const cy = 100;
    const rOuter = 79.5;
    const rMajor = 71;
    const rMinor = 74.5;
    const rNum = 59.5;
    const totalUnits = 8;
    const minorPerUnit = 4;
    const totalTicks = totalUnits * minorPerUnit;
    const startDeg = 150;
    const sweepDeg = 240;

    for (let i = 0; i <= totalTicks; i++) {
      const frac = i / totalTicks;
      const deg = startDeg + frac * sweepDeg;
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const isMajor = i % minorPerUnit === 0;
      const unitVal = i / minorPerUnit;
      const isRed = unitVal >= 7;

      const line = document.createElementNS(svgNS, 'line');
      line.setAttribute('x1', (cx + cos * rOuter).toFixed(2));
      line.setAttribute('y1', (cy + sin * rOuter).toFixed(2));
      line.setAttribute('x2', (cx + cos * (isMajor ? rMajor : rMinor)).toFixed(2));
      line.setAttribute('y2', (cy + sin * (isMajor ? rMajor : rMinor)).toFixed(2));
      line.setAttribute('class', `${isMajor ? 'dial-tick-major' : 'dial-tick-minor'}${isRed ? ' dial-tick-red' : ''}`);
      this.elDialTicks.appendChild(line);

      if (isMajor) {
        const txt = document.createElementNS(svgNS, 'text');
        txt.setAttribute('x', (cx + cos * rNum).toFixed(2));
        txt.setAttribute('y', (cy + sin * rNum).toFixed(2));
        txt.setAttribute('class', isRed ? 'dial-num red' : 'dial-num');
        txt.textContent = String(unitVal);
        this.elDialTicks.appendChild(txt);
      }
    }
  }

  show(isRaceMode) {
    this.elHud.classList.remove('hidden');
    this.elPosBox.style.display = isRaceMode ? 'block' : 'none';
    if (this.elModeLabel) {
      this.elModeLabel.textContent = isRaceMode ? 'RACE' : 'TOUR';
    }
  }

  setViewportSize(w, h) {
    if (w > 0) this._viewW = w;
    if (h > 0) this._viewH = h;
  }

  setAimState(aim = null) {
    if (!this.elAimOverlay) return;
    if (!aim || !aim.active) {
      if (this._cache.aimShown !== false) {
        this._cache.aimShown = false;
        this.elAimOverlay.classList.add('hidden');
      }
      return;
    }
    if (this._cache.aimShown !== true) {
      this._cache.aimShown = true;
      this.elAimOverlay.classList.remove('hidden');
    }

    const vw = this._viewW || window.innerWidth || 1280;
    const vh = this._viewH || window.innerHeight || 720;
    if (this.elAimReticle) {
      const rx = (aim.screenX * vw - 24).toFixed(1);
      const ry = (aim.screenY * vh - 24).toFixed(1);
      this.elAimReticle.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
      const isLocked = Boolean(aim.lockedTargetId);
      if (this._cache.aimLocked !== isLocked) {
        this._cache.aimLocked = isLocked;
        this.elAimReticle.classList.toggle('is-locked', isLocked);
      }
    }

    if (this.elAimTargetBox) {
      const showBox = Boolean(aim.lockedTargetId);
      if (this._cache.aimBoxShown !== showBox) {
        this._cache.aimBoxShown = showBox;
        this.elAimTargetBox.classList.toggle('hidden', !showBox);
      }
      if (showBox) {
        const bx = (aim.lockX * vw - 33).toFixed(1);
        const by = (aim.lockY * vh - 33).toFixed(1);
        this.elAimTargetBox.style.transform = `translate3d(${bx}px, ${by}px, 0)`;
        const lockLabel = `LOCKED • ${String(aim.lockName || 'TARGET').toUpperCase()} • ${aim.lockDist}M`;
        if (this.elAimTargetTag && this._cache.aimLockLabel !== lockLabel) {
          this._cache.aimLockLabel = lockLabel;
          this.elAimTargetTag.textContent = lockLabel;
        }
      }
    }

    let slotIdx = 0;
    const count = aim.candidateCount || 0;
    for (let i = 0; i < count && slotIdx < this.aimCandNodes.length; i++) {
      const c = aim.candidates[i];
      if (!c || c.locked) continue;
      const node = this.aimCandNodes[slotIdx++];
      if (!node) continue;
      if (!node.shown) {
        node.shown = true;
        node.el.classList.remove('hidden');
      }
      const cx = (c.sx * vw - 21).toFixed(1);
      const cy = (c.sy * vh - 21).toFixed(1);
      node.el.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
      const dText = `${c.dist}M`;
      if (node.distEl && node.text !== dText) {
        node.text = dText;
        node.distEl.textContent = dText;
      }
    }
    for (let i = slotIdx; i < this.aimCandNodes.length; i++) {
      const node = this.aimCandNodes[i];
      if (node && node.shown) {
        node.shown = false;
        node.el.classList.add('hidden');
      }
    }
  }

  hide() {
    this.setAimState(null);
    this.elHud.classList.add('hidden');
  }

  setMuted(muted) {
    const elMuteBtn = document.getElementById('btn-mute');
    if (elMuteBtn) elMuteBtn.classList.toggle('is-muted', Boolean(muted));
  }

  setStartLights(litCount, go = false, visible = true) {
    if (!visible) {
      this.elStartLights.classList.add('hidden');
      return;
    }
    this.elStartLights.classList.remove('hidden');
    if (this.elLightsGantry && this.elLightsGantry.style.display !== 'none') {
      this.elLightsGantry.style.display = 'none';
    }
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
        const showPrompt = isOnFoot && (!canDrive || nearCarDoor);
        this.elDrivePrompt.classList.toggle('hidden', !showPrompt);
        if (showPrompt) {
          if (!canDrive) {
            this.elDrivePrompt.classList.add('repairing');
            this.elDrivePrompt.textContent = `🔧 REPAIRING ${repairPct}%`;
          } else {
            this.elDrivePrompt.classList.remove('repairing');
            this.elDrivePrompt.innerHTML = '<kbd>E</kbd> DRIVE CAR';
          }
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
    roster = null,
    playerCharacterId = 'racer_girl',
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
    const safeDt = Math.min(0.05, Math.max(0.002, dt || 0.016));
    this._smoothRpm += (rpm - this._smoothRpm) * (1 - Math.exp(-18 * safeDt));
    const rpmNorm = Math.max(0, Math.min(1, this._smoothRpm / 7400));
    if (this.elRpmArc) {
      const dashOff = String(Math.round(this._dialArcLen * (1 - rpmNorm)));
      if (this._cache.rpmDash !== dashOff) {
        this._cache.rpmDash = dashOff;
        this.elRpmArc.setAttribute('stroke-dashoffset', dashOff);
      }
    }
    if (this.elRpmNeedle) {
      const needleDeg = (Math.round((-120 + rpmNorm * 240) * 2) * 0.5).toFixed(1);
      if (this._cache.needleDeg !== needleDeg) {
        this._cache.needleDeg = needleDeg;
        this.elRpmNeedle.style.transform = `rotate(${needleDeg}deg)`;
      }
    }
    const rpmPct = `${(rpmNorm * 100).toFixed(0)}%`;
    if (this._cache.rpmPct !== rpmPct) {
      this._cache.rpmPct = rpmPct;
      if (this.elRpmFill) this.elRpmFill.style.width = rpmPct;
    }
    if (this.rpmSegs.length) {
      const litCount = rpm > 350 ? Math.max(1, Math.min(this.rpmSegs.length, Math.round(rpmNorm * this.rpmSegs.length))) : 0;
      if (this._cache.rpmLit !== litCount) {
        this._cache.rpmLit = litCount;
        for (let i = 0; i < this.rpmSegs.length; i++) {
          this.rpmSegs[i].classList.toggle('lit', i < litCount);
        }
      }
    }
    const thrW = throttle ? '100%' : '0%';
    if (this._cache.thrW !== thrW) {
      this._cache.thrW = thrW;
      if (this.elThr) this.elThr.style.width = thrW;
    }
    const brkW = brake ? '100%' : '0%';
    if (this._cache.brkW !== brkW) {
      this._cache.brkW = brkW;
      if (this.elBrk) this.elBrk.style.width = brkW;
    }

    const surfText = surface === SURFACE.ROAD ? 'Tarmac' : surface === SURFACE.CURB ? 'Kerb' : 'Gravel / Grass';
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
      if (this.elMinimapLap) {
        this.elMinimapLap.textContent = isRaceMode ? `${Math.min(lap, totalLaps)}/${totalLaps}` : `${lap}`;
      }
    }
    if (isRaceMode) {
      const posText = `P${position} / ${totalCars}`;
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

    if (this.elRoster) {
      this.updateRoster(roster);
    }

    this._minimapAccum = (this._minimapAccum || 0) + (dt || 0.016);
    if (this._minimapAccum >= 0.075) {
      this._minimapAccum = 0;
      this.drawMinimap(playerPos, aiCars, lootboxes, playerCharacterId);
    }
  }

  updateRoster(roster) {
    if (!this.elRoster) return;
    if (!Array.isArray(roster) || roster.length === 0) {
      if (this._cache.rosterVisible !== false) {
        this._cache.rosterVisible = false;
        this.elRoster.classList.add('hidden');
      }
      return;
    }
    if (this._cache.rosterVisible !== true) {
      this._cache.rosterVisible = true;
      this.elRoster.classList.remove('hidden');
    }

    const micSvg = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a1 1 0 1 0-2 0 3 3 0 0 1-6 0 1 1 0 1 0-2 0 5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1A5 5 0 0 0 17 11z"/></svg>';

    while (this._rosterNodes.length < roster.length) {
      const row = document.createElement('div');
      row.className = 'squad-row';

      const portraitClip = document.createElement('div');
      portraitClip.className = 'squad-portrait-clip';
      const avatar = document.createElement('img');
      avatar.className = 'squad-avatar';
      avatar.alt = '';
      portraitClip.appendChild(avatar);

      const num = document.createElement('span');
      num.className = 'squad-num';

      const name = document.createElement('span');
      name.className = 'squad-name';

      const tag = document.createElement('span');
      tag.className = 'squad-tag';

      const mic = document.createElement('span');
      mic.className = 'squad-mic';
      mic.innerHTML = micSvg;

      const hpTrack = document.createElement('div');
      hpTrack.className = 'squad-hp-track';
      const hpFill = document.createElement('div');
      hpFill.className = 'squad-hp-fill';
      hpTrack.appendChild(hpFill);
      portraitClip.appendChild(hpTrack);

      row.append(portraitClip, num, name, tag, mic);
      this.elRoster.appendChild(row);
      this._rosterNodes.push({ row, avatar, num, name, tag, mic, hpFill, lastKey: '' });
    }

    for (let i = 0; i < this._rosterNodes.length; i++) {
      const node = this._rosterNodes[i];
      if (i >= roster.length) {
        if (node.lastKey !== 'hidden') {
          node.lastKey = 'hidden';
          node.row.style.display = 'none';
        }
        continue;
      }
      const entry = roster[i];
      const rankNum = Number(entry.rank) || i + 1;
      const charId = entry.characterId || 'racer_girl';
      const avatarSrc = getCharacterAvatar(charId);
      const hp = Math.max(0, Math.min(1, Number.isFinite(entry.hp) ? entry.hp : 1));
      const hpPct = Math.round(hp * 100);
      const gapVal = Number.isFinite(entry.gapMeters) ? Math.max(0, Math.round(entry.gapMeters)) : 0;
      const tagStr = entry.isSelf ? 'YOU' : `${gapVal}m`;
      const rawName = String(entry.name || (entry.isSelf ? 'YOU' : `RACER ${rankNum}`)).trim();
      const showName = entry.isSelf && rawName.toUpperCase() === 'YOU' ? '' : rawName;
      const key = `${rankNum}|${charId}|${showName}|${tagStr}|${hpPct}|${entry.micOn ? 1 : 0}|${entry.speaking ? 1 : 0}|${entry.isSelf ? 1 : 0}|${entry.isBot ? 1 : 0}`;
      if (node.lastKey === key) continue;
      node.lastKey = key;

      node.row.style.display = 'flex';
      node.row.classList.toggle('is-me', Boolean(entry.isSelf));
      node.row.classList.toggle('is-leader', rankNum === 1 && !entry.isSelf);
      node.row.classList.toggle('is-speaking', Boolean(entry.speaking));
      if (node.avatar.getAttribute('src') !== avatarSrc) {
        node.avatar.src = avatarSrc;
      }
      node.num.textContent = String(rankNum);
      node.name.textContent = showName;
      node.name.style.display = showName ? 'block' : 'none';
      node.tag.textContent = tagStr;
      node.tag.style.display = 'inline-block';

      node.mic.style.display = entry.isBot ? 'none' : 'inline-flex';
      node.mic.classList.toggle('is-on', Boolean(entry.micOn));
      node.mic.classList.toggle('is-speaking', Boolean(entry.speaking));

      node.hpFill.style.width = `${hpPct}%`;
      node.hpFill.classList.toggle('hp-warn', hpPct <= 65 && hpPct > 35);
      node.hpFill.classList.toggle('hp-crit', hpPct <= 35);
    }
  }

  toMap(x, z) {
    return [
      this.mapOffsetX + (x - this.trackProgress.minX) * this.mapScale,
      this.mapOffsetZ + (z - this.trackProgress.minZ) * this.mapScale
    ];
  }

  drawMinimap(playerPos, aiCars, lootboxes = [], playerCharacterId = 'racer_girl') {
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

    const getHeadSprite = (charId, rimColor, radius, dimmed) => {
      const key = `${charId}|${rimColor}|${radius}|${dimmed ? 1 : 0}`;
      let sprite = this._headSpriteCache.get(key);
      if (sprite) return sprite;

      const pad = 4;
      const size = Math.ceil((radius + pad) * 2);
      const off = document.createElement('canvas');
      off.width = size;
      off.height = size;
      const octx = off.getContext('2d');
      const mid = size * 0.5;
      const img = this._avatarImgs.get(charId) || this._avatarImgs.get('racer_girl');

      octx.save();
      octx.beginPath();
      octx.arc(mid, mid, radius + 1.2, 0, Math.PI * 2);
      octx.fillStyle = '#0f172a';
      octx.fill();

      octx.beginPath();
      octx.arc(mid, mid, radius, 0, Math.PI * 2);
      octx.clip();
      if (img && img.complete && img.naturalWidth > 0) {
        if (dimmed) octx.globalAlpha = 0.55;
        const iw = img.naturalWidth;
        const ih = img.naturalHeight;
        const cropW = iw * 0.78;
        const cropH = ih * 0.78;
        octx.drawImage(img, (iw - cropW) * 0.5, ih * 0.04, cropW, cropH, mid - radius, mid - radius, radius * 2, radius * 2);
        octx.globalAlpha = 1;
      } else {
        octx.fillStyle = rimColor;
        octx.fillRect(mid - radius, mid - radius, radius * 2, radius * 2);
      }
      octx.restore();

      octx.beginPath();
      octx.arc(mid, mid, radius, 0, Math.PI * 2);
      octx.lineWidth = 2.0;
      octx.strokeStyle = rimColor;
      octx.stroke();

      if (img && img.complete && img.naturalWidth > 0) {
        this._headSpriteCache.set(key, off);
      }
      return off;
    };

    const drawDriverHeadPin = (x, y, charId, rimColor, radius, dimmed = false) => {
      const sprite = getHeadSprite(charId, rimColor, radius, dimmed);
      const half = sprite.width * 0.5;
      const cx = Math.max(half, Math.min(this.minimap.width - half, x));
      const cy = Math.max(half, Math.min(this.minimap.height - half, y));
      ctx.drawImage(sprite, cx - half, cy - half);
    };

    const slotRims = ['#e879f9', '#38bdf8', '#fb923c', '#a855f7'];
    for (let i = 0; i < aiCars.length; i++) {
      const ai = aiCars[i];
      const ax = this.mapOffsetX + (ai.position.x - this.trackProgress.minX) * this.mapScale;
      const ay = this.mapOffsetZ + (ai.position.z - this.trackProgress.minZ) * this.mapScale;
      const slot = Math.max(0, Number(ai.gridSlot ?? i) || 0) % 4;
      const rim = ai.destroyed ? '#64748b' : ai.frozen ? '#38bdf8' : slotRims[slot];
      drawDriverHeadPin(ax, ay, ai.characterId || 'racer_girl', rim, 11.5, Boolean(ai.destroyed));
    }

    // Player head always rendered prominently on top with golden rim
    const px = this.mapOffsetX + (playerPos.x - this.trackProgress.minX) * this.mapScale;
    const py = this.mapOffsetZ + (playerPos.z - this.trackProgress.minZ) * this.mapScale;
    drawDriverHeadPin(px, py, playerCharacterId || 'racer_girl', '#fde047', 14.0, false);
  }
}
