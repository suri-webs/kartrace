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
    this.elRoster = document.getElementById('hud-roster');
    this._rosterNodes = [];
    this.elGear = document.getElementById('hud-gear');
    this.elSpeed = document.getElementById('hud-speed');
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
    this.elTrackTitle = document.getElementById('hud-track-name');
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
    bctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const [mx, my] = this.toMap(pts[i].x, pts[i].z);
      if (i === 0) bctx.moveTo(mx, my);
      else bctx.lineTo(mx, my);
    }
    if (!this.trackProgress.isPointToPoint) bctx.closePath();
    bctx.lineCap = 'round';
    bctx.lineJoin = 'round';
    bctx.lineWidth = 8.5;
    bctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    bctx.stroke();
    bctx.lineWidth = 4.6;
    bctx.strokeStyle = '#ffffff';
    bctx.stroke();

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

  show(isRaceMode) {
    this.elHud.classList.remove('hidden');
    this.elPosBox.style.display = isRaceMode ? 'block' : 'none';
  }

  hide() {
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
    roster = null,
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
    const rpmNorm = Math.max(0, Math.min(1, rpm / 7400));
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
      this.elThr.style.width = thrW;
    }
    const brkW = brake ? '100%' : '0%';
    if (this._cache.brkW !== brkW) {
      this._cache.brkW = brkW;
      this.elBrk.style.width = brkW;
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

    this._minimapFrame = (this._minimapFrame + 1) & 3;
    if (this._minimapFrame === 0) {
      this.drawMinimap(playerPos, aiCars, lootboxes);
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

    const slotCss = ['#eab308', '#f97316', '#38bdf8', '#22c55e'];
    const micSvg = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a1 1 0 1 0-2 0 3 3 0 0 1-6 0 1 1 0 1 0-2 0 5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1A5 5 0 0 0 17 11z"/></svg>';

    while (this._rosterNodes.length < roster.length) {
      const row = document.createElement('div');
      row.className = 'squad-row';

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

      row.append(num, name, tag, mic, hpTrack);
      this.elRoster.appendChild(row);
      this._rosterNodes.push({ row, num, name, tag, mic, hpFill, lastKey: '' });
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
      const slot = Math.max(0, Number(entry.slot) || i) % 4;
      const hp = Math.max(0, Math.min(1, Number.isFinite(entry.hp) ? entry.hp : 1));
      const hpPct = Math.round(hp * 100);
      const tagStr = entry.isSelf ? 'YOU' : entry.isBot ? 'BOT' : '';
      const key = `${slot}|${entry.name}|${tagStr}|${hpPct}|${entry.micOn ? 1 : 0}|${entry.speaking ? 1 : 0}|${entry.isSelf ? 1 : 0}`;
      if (node.lastKey === key) continue;
      node.lastKey = key;

      node.row.style.display = 'flex';
      node.row.classList.toggle('is-me', Boolean(entry.isSelf));
      node.row.classList.toggle('is-speaking', Boolean(entry.speaking));
      node.num.textContent = String(slot + 1);
      node.num.style.background = slotCss[slot];
      node.name.textContent = String(entry.name || 'RACER');
      node.tag.textContent = tagStr;
      node.tag.style.display = tagStr ? 'inline' : 'none';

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

    const drawJewelPin = (x, y, fill, rim, glow, radius) => {
      ctx.save();
      ctx.shadowColor = glow;
      ctx.shadowBlur = 9;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = rim;
      ctx.stroke();
      // Glossy bright core dot inside colored marker
      ctx.beginPath();
      ctx.arc(x, y, radius * 0.34, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    };

    const slotPalette = [
      { fill: '#eab308', rim: '#fef08a', glow: 'rgba(234, 179, 8, 0.72)' },
      { fill: '#f97316', rim: '#fed7aa', glow: 'rgba(249, 115, 22, 0.75)' },
      { fill: '#06b6d4', rim: '#a5f3fc', glow: 'rgba(6, 182, 212, 0.72)' },
      { fill: '#16c60c', rim: '#86efac', glow: 'rgba(34, 197, 94, 0.78)' }
    ];
    // Rival car markers with glowing ring jewel dots
    for (let i = 0; i < aiCars.length; i++) {
      const ai = aiCars[i];
      const ax = this.mapOffsetX + (ai.position.x - this.trackProgress.minX) * this.mapScale;
      const ay = this.mapOffsetZ + (ai.position.z - this.trackProgress.minZ) * this.mapScale;
      const slot = Math.max(0, Number(ai.gridSlot ?? i) || 0) % 4;
      const pal = ai.destroyed
        ? { fill: '#64748b', rim: '#cbd5e1', glow: 'rgba(100, 116, 139, 0.4)' }
        : ai.frozen
          ? { fill: '#38bdf8', rim: '#e0f2fe', glow: 'rgba(56, 189, 248, 0.7)' }
          : slotPalette[slot];
      drawJewelPin(ax, ay, pal.fill, pal.rim, pal.glow, 6.4);
    }

    // Player marker (vibrant crimson glow jewel pin with white core)
    const px = this.mapOffsetX + (playerPos.x - this.trackProgress.minX) * this.mapScale;
    const py = this.mapOffsetZ + (playerPos.z - this.trackProgress.minZ) * this.mapScale;
    drawJewelPin(px, py, '#ff2432', '#ff8b94', 'rgba(255, 36, 50, 0.85)', 7.2);
  }
}
