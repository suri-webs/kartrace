import { CAR_CATALOG } from '../data/carCatalog.js';

const P_ACCENTS = ['#a6ff24', '#38bdf8', '#fb923c'];

function ordinal(n) {
  if (n === 1) return '1ST';
  if (n === 2) return '2ND';
  if (n === 3) return '3RD';
  return `${n}TH`;
}

export class SplitHUD {
  constructor() {
    this.root = document.getElementById('split-hud-layer');
    this.dividerV = document.getElementById('split-divider-v');
    this.dividerH = document.getElementById('split-divider-h');
    this.telemetryQuad = document.getElementById('split-telemetry-quad');
    this.rosterList = document.getElementById('split-quad-roster');
    this.mapCanvas = document.getElementById('split-minimap-canvas');
    this.mapCtx = this.mapCanvas ? this.mapCanvas.getContext('2d') : null;
    this.quadTrackEl = document.getElementById('split-quad-track');

    this.panes = [0, 1, 2].map((idx) => {
      const el = document.getElementById(`split-pane-${idx}`);
      if (!el) return null;
      return {
        idx,
        el,
        tagEl: el.querySelector('.sp-badge'),
        posEl: el.querySelector('.sp-pos'),
        lapEl: el.querySelector('.sp-lap'),
        devEl: el.querySelector('.sp-dev'),
        dmgFillEl: el.querySelector('.sp-dmg-fill'),
        statusEl: el.querySelector('.sp-status-pill'),
        wrongWayEl: el.querySelector('.sp-wrong-way'),
        bannerEl: el.querySelector('.sp-banner'),
        footPromptEl: el.querySelector('.sp-drive-prompt'),
        aimLockEl: el.querySelector('.sp-aim-lock'),
        weaponBoxEl: el.querySelector('.sp-weapon-box'),
        weaponNameEl: el.querySelector('.sp-weapon-name'),
        weaponAmmoEl: el.querySelector('.sp-weapon-ammo'),
        gearEl: el.querySelector('.sp-gear'),
        speedEl: el.querySelector('.sp-speed'),
        thrFillEl: el.querySelector('.sp-thr-fill'),
        brkFillEl: el.querySelector('.sp-brk-fill'),
        bannerTimer: 0,
        lastSpeed: -1,
        lastGear: '',
        lastPos: -1,
        lastLap: -1,
        lastTotalLaps: -1,
        lastDmgPct: -1,
        lastDev: '',
        lastWeaponText: '',
        lastAmmoText: '',
        lastWrongWay: false,
        lastStatus: '',
        lastFootVis: false,
        lastFootCanDrive: false,
        lastLockText: ''
      };
    });

    this.trackProgress = null;
    this.mapBounds = null;
    this.mapPts = [];
    this._rosterCacheKey = '';
  }

  setTrackProgress(trackProgress, trackName = 'CIRCUIT') {
    this.trackProgress = trackProgress;
    if (this.quadTrackEl) this.quadTrackEl.textContent = String(trackName || 'CIRCUIT').toUpperCase();
    if (!trackProgress?.samples?.length) {
      this.mapBounds = null;
      this.mapPts = [];
      return;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const pts = [];
    const total = trackProgress.samples.length;
    const step = Math.max(1, Math.floor(total / 150));
    for (let i = 0; i < total; i += step) {
      const p = trackProgress.samples[i].pos;
      pts.push({ x: p.x, z: p.z });
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    this.mapPts = pts;
    this.mapBounds = {
      minX,
      maxX,
      minZ,
      maxZ,
      spanX: Math.max(10, maxX - minX),
      spanZ: Math.max(10, maxZ - minZ)
    };
  }

  configureLayout(playerCount = 2, layoutMode = 'single') {
    if (!this.root) return;
    this.root.classList.remove('hidden');

    const isSingleWindow = layoutMode === 'single';
    this.root.classList.toggle('single-window', isSingleWindow);

    if (isSingleWindow) {
      this.dividerV?.classList.add('hidden');
      this.dividerH?.classList.add('hidden');
      this.telemetryQuad?.classList.add('hidden');

      const dockRects = playerCount >= 3
        ? [
            { left: '14px', right: 'auto', bottom: '12px', top: 'auto', width: '252px', height: 'auto', transform: 'none' },
            { left: '50%', right: 'auto', bottom: '12px', top: 'auto', width: '252px', height: 'auto', transform: 'translateX(-50%)' },
            { left: 'auto', right: '14px', bottom: '12px', top: 'auto', width: '252px', height: 'auto', transform: 'none' }
          ]
        : [
            { left: '14px', right: 'auto', bottom: '12px', top: 'auto', width: '270px', height: 'auto', transform: 'none' },
            { left: 'auto', right: '14px', bottom: '12px', top: 'auto', width: '270px', height: 'auto', transform: 'none' }
          ];

      for (let i = 0; i < this.panes.length; i++) {
        const pane = this.panes[i];
        if (!pane) continue;
        if (i < playerCount && dockRects[i]) {
          const r = dockRects[i];
          pane.el.classList.remove('hidden');
          pane.el.style.left = r.left;
          pane.el.style.right = r.right;
          pane.el.style.top = r.top;
          pane.el.style.bottom = r.bottom;
          pane.el.style.width = r.width;
          pane.el.style.height = r.height;
          pane.el.style.transform = r.transform;
          pane.el.style.setProperty('--sp-accent', P_ACCENTS[i % P_ACCENTS.length]);
        } else {
          pane.el.classList.add('hidden');
        }
      }
      return;
    }

    const isTriple = playerCount >= 3;
    const isTopBottom = !isTriple && layoutMode === 'top';

    if (isTriple) {
      this.dividerV?.classList.remove('hidden');
      this.dividerH?.classList.remove('hidden');
      this.telemetryQuad?.classList.remove('hidden');
    } else if (isTopBottom) {
      this.dividerV?.classList.add('hidden');
      this.dividerH?.classList.remove('hidden');
      this.telemetryQuad?.classList.add('hidden');
    } else {
      this.dividerV?.classList.remove('hidden');
      this.dividerH?.classList.add('hidden');
      this.telemetryQuad?.classList.add('hidden');
    }

    const rects = isTriple
      ? [
          { left: '0%', top: '0%', width: '50%', height: '50%' },
          { left: '50%', top: '0%', width: '50%', height: '50%' },
          { left: '0%', top: '50%', width: '50%', height: '50%' }
        ]
      : isTopBottom
        ? [
            { left: '0%', top: '0%', width: '100%', height: '50%' },
            { left: '0%', top: '50%', width: '100%', height: '50%' }
          ]
        : [
            { left: '0%', top: '0%', width: '50%', height: '100%' },
            { left: '50%', top: '0%', width: '50%', height: '100%' }
          ];

    for (let i = 0; i < this.panes.length; i++) {
      const pane = this.panes[i];
      if (!pane) continue;
      if (i < playerCount && rects[i]) {
        const r = rects[i];
        pane.el.classList.remove('hidden');
        pane.el.style.left = r.left;
        pane.el.style.right = 'auto';
        pane.el.style.top = r.top;
        pane.el.style.bottom = 'auto';
        pane.el.style.width = r.width;
        pane.el.style.height = r.height;
        pane.el.style.transform = 'none';
        pane.el.style.setProperty('--sp-accent', P_ACCENTS[i % P_ACCENTS.length]);
      } else {
        pane.el.classList.add('hidden');
      }
    }
  }

  hide() {
    if (!this.root) return;
    this.root.classList.add('hidden');
  }

  showBanner(paneIdx, msg, duration = 2.0) {
    const pane = this.panes[paneIdx];
    if (!pane || !pane.bannerEl) return;
    pane.bannerEl.textContent = msg;
    pane.bannerEl.classList.remove('hidden');
    pane.bannerTimer = Math.max(0.4, duration);
  }

  clearBanners() {
    for (const pane of this.panes) {
      if (!pane) continue;
      pane.bannerTimer = 0;
      pane.bannerEl?.classList.add('hidden');
    }
  }

  updatePane(paneIdx, data) {
    const pane = this.panes[paneIdx];
    if (!pane) return;
    const {
      dt = 0.016,
      speedKmh = 0,
      gear = 1,
      throttle = 0,
      brake = 0,
      position = 1,
      totalCars = 4,
      lap = 1,
      totalLaps = 3,
      isRaceMode = true,
      damage = 0,
      frozen = false,
      wrongWay = false,
      isOnFoot = false,
      nearCarDoor = false,
      repairPct = 100,
      canDrive = true,
      weapon = null,
      aimLockName = '',
      aimLockDist = 0,
      deviceLabel = 'PAD',
      finished = false
    } = data;

    if (pane.bannerTimer > 0) {
      pane.bannerTimer -= dt;
      if (pane.bannerTimer <= 0) {
        pane.bannerTimer = 0;
        pane.bannerEl?.classList.add('hidden');
      }
    }

    const spd = Math.max(0, Math.round(speedKmh));
    if (spd !== pane.lastSpeed && pane.speedEl) {
      pane.lastSpeed = spd;
      pane.speedEl.textContent = String(spd);
    }

    const gearTxt = gear === -1 ? 'R' : gear === 0 ? 'N' : String(gear);
    if (gearTxt !== pane.lastGear && pane.gearEl) {
      pane.lastGear = gearTxt;
      pane.gearEl.textContent = `G${gearTxt}`;
    }

    if (pane.thrFillEl) {
      const tw = typeof throttle === 'number' ? Math.round(throttle * 100) : (throttle ? 100 : 0);
      if (tw !== pane.lastThrW) {
        pane.lastThrW = tw;
        pane.thrFillEl.style.width = `${tw}%`;
      }
    }
    if (pane.brkFillEl) {
      const bw = typeof brake === 'number' ? Math.round(brake * 100) : (brake ? 100 : 0);
      if (bw !== pane.lastBrkW) {
        pane.lastBrkW = bw;
        pane.brkFillEl.style.width = `${bw}%`;
      }
    }

    if (position !== pane.lastPos && pane.posEl) {
      pane.lastPos = position;
      pane.posEl.textContent = `${ordinal(position)} / ${totalCars}`;
    }

    const clampedLap = Math.min(lap, totalLaps);
    if ((clampedLap !== pane.lastLap || totalLaps !== pane.lastTotalLaps) && pane.lapEl) {
      pane.lastLap = clampedLap;
      pane.lastTotalLaps = totalLaps;
      pane.lapEl.textContent = isRaceMode ? `LAP ${clampedLap}/${totalLaps}` : `LAP ${lap}`;
    }

    if (deviceLabel !== pane.lastDev && pane.devEl) {
      pane.lastDev = deviceLabel;
      pane.devEl.textContent = deviceLabel;
    }

    const hpPct = Math.max(0, Math.min(100, Math.round((1 - (damage || 0)) * 100)));
    if (hpPct !== pane.lastDmgPct && pane.dmgFillEl) {
      pane.lastDmgPct = hpPct;
      pane.dmgFillEl.style.width = `${hpPct}%`;
      pane.dmgFillEl.style.background =
        hpPct > 55 ? '#84cc16' : hpPct > 25 ? '#f59e0b' : '#ef4444';
    }

    let statusText = '';
    if (finished) statusText = 'FINISHED';
    else if (frozen) statusText = 'FROZEN!';
    else if (isOnFoot && !canDrive) statusText = `REPAIR ${repairPct}%`;
    else if (isOnFoot) statusText = 'ON FOOT';
    if (statusText !== pane.lastStatus && pane.statusEl) {
      pane.lastStatus = statusText;
      if (statusText) {
        pane.statusEl.textContent = statusText;
        pane.statusEl.classList.remove('hidden');
      } else {
        pane.statusEl.classList.add('hidden');
      }
    }

    if (wrongWay !== pane.lastWrongWay && pane.wrongWayEl) {
      pane.lastWrongWay = wrongWay;
      pane.wrongWayEl.classList.toggle('hidden', !wrongWay);
    }

    const showFootPrompt = isOnFoot && !finished;
    if (showFootPrompt !== pane.lastFootVis || canDrive !== pane.lastFootCanDrive) {
      pane.lastFootVis = showFootPrompt;
      pane.lastFootCanDrive = canDrive;
      if (pane.footPromptEl) {
        pane.footPromptEl.classList.toggle('hidden', !showFootPrompt);
        if (showFootPrompt) {
          pane.footPromptEl.textContent = !canDrive
            ? `REPAIRING CAR ${repairPct}% — WAIT`
            : nearCarDoor
              ? 'PRESS [Y] OR [E] TO DRIVE CAR'
              : 'WALK BACK TO CAR DOOR [LS] • JUMP [A]';
          pane.footPromptEl.classList.toggle('ready', canDrive && nearCarDoor);
        }
      }
    }

    const lockText = aimLockName ? `LOCKED: ${aimLockName.toUpperCase()} (${aimLockDist}M)` : '';
    if (lockText !== pane.lastLockText && pane.aimLockEl) {
      pane.lastLockText = lockText;
      if (lockText) {
        pane.aimLockEl.textContent = lockText;
        pane.aimLockEl.classList.remove('hidden');
      } else {
        pane.aimLockEl.classList.add('hidden');
      }
    }

    const wName = weapon ? weapon.def.name : '';
    const wAmmo = weapon ? `${weapon.ammo}/${weapon.maxAmmo}` : '';
    if (wName !== pane.lastWeaponText || wAmmo !== pane.lastAmmoText) {
      pane.lastWeaponText = wName;
      pane.lastAmmoText = wAmmo;
      if (pane.weaponBoxEl) {
        pane.weaponBoxEl.classList.toggle('hidden', !weapon);
        if (weapon) {
          if (pane.weaponNameEl) pane.weaponNameEl.textContent = wName;
          if (pane.weaponAmmoEl) pane.weaponAmmoEl.textContent = wAmmo;
        }
      }
    }
  }

  updateQuadBoard(racers = [], lootboxes = []) {
    if (!this.telemetryQuad || this.telemetryQuad.classList.contains('hidden')) return;

    if (this.rosterList) {
      let key = '';
      for (let i = 0; i < racers.length; i++) {
        const r = racers[i];
        key += `${r.name}|${r.lap}|${Math.round((r.hp ?? 1) * 20)}|${r.kills || 0}|${r.finished ? 1 : 0};`;
      }
      if (key !== this._rosterCacheKey) {
        this._rosterCacheKey = key;
        this.rosterList.innerHTML = racers
          .map((r, idx) => {
            const hpPct = Math.round(Math.max(0, Math.min(1, r.hp ?? 1)) * 100);
            return `
              <div class="sq-row${r.isHuman ? ' is-human' : ''}">
                <span class="sq-rank">${idx + 1}</span>
                <span class="sq-dot" style="background:${r.colorHex || '#94a3b8'}"></span>
                <span class="sq-name">${r.name}</span>
                <span class="sq-lap">L${r.lap}</span>
                <span class="sq-hp"><i style="width:${hpPct}%"></i></span>
              </div>
            `;
          })
          .join('');
      }
    }

    if (!this.mapCtx || !this.mapBounds || !this.mapPts.length) return;
    this._mapFrame = ((this._mapFrame || 0) + 1) & 3;
    if (this._mapFrame !== 0) return;

    const ctx = this.mapCtx;
    const w = this.mapCanvas.width;
    const h = this.mapCanvas.height;
    const pad = 12;
    const b = this.mapBounds;
    const scale = Math.min((w - pad * 2) / b.spanX, (h - pad * 2) / b.spanZ);
    const ox = (w - b.spanX * scale) * 0.5;
    const oz = (h - b.spanZ * scale) * 0.5;

    const bgKey = `${w}x${h}:${this.mapPts.length}:${b.minX}:${b.minZ}:${b.spanX}:${b.spanZ}`;
    if (!this._trackBgCanvas) {
      this._trackBgCanvas = document.createElement('canvas');
      this._trackBgCtx = this._trackBgCanvas.getContext('2d');
    }
    if (this._trackBgKey !== bgKey) {
      this._trackBgKey = bgKey;
      this._trackBgCanvas.width = w;
      this._trackBgCanvas.height = h;
      const bctx = this._trackBgCtx;
      bctx.clearRect(0, 0, w, h);
      const strokeSplitPath = () => {
        bctx.strokeStyle = 'rgba(255,255,255,0.22)';
        bctx.lineWidth = 7;
        bctx.lineCap = 'round';
        bctx.lineJoin = 'round';
        bctx.stroke();

        bctx.strokeStyle = 'rgba(241,245,249,0.92)';
        bctx.lineWidth = 3;
        bctx.stroke();
      };

      bctx.beginPath();
      for (let i = 0; i < this.mapPts.length; i++) {
        const mx = ox + (this.mapPts[i].x - b.minX) * scale;
        const mz = oz + (this.mapPts[i].z - b.minZ) * scale;
        if (i === 0) bctx.moveTo(mx, mz);
        else bctx.lineTo(mx, mz);
      }
      if (!this.trackProgress?.isPointToPoint) bctx.closePath();
      strokeSplitPath();

      const branches = this.trackProgress?.mapConfig?.minimapBranches;
      if (Array.isArray(branches)) {
        for (const branch of branches) {
          if (!Array.isArray(branch) || branch.length < 2) continue;
          bctx.beginPath();
          for (let i = 0; i < branch.length; i++) {
            const mx = ox + (branch[i][0] - b.minX) * scale;
            const mz = oz + (branch[i][2] - b.minZ) * scale;
            if (i === 0) bctx.moveTo(mx, mz);
            else bctx.lineTo(mx, mz);
          }
          strokeSplitPath();
        }
      }
    }

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(this._trackBgCanvas, 0, 0);

    for (const lb of lootboxes) {
      if (!lb.active) continue;
      const lx = ox + (lb.pos.x - b.minX) * scale;
      const lz = oz + (lb.pos.z - b.minZ) * scale;
      ctx.fillStyle = '#facc15';
      ctx.fillRect(lx - 3, lz - 3, 6, 6);
    }

    for (let i = racers.length - 1; i >= 0; i--) {
      const r = racers[i];
      if (!r.pos) continue;
      const rx = ox + (r.pos.x - b.minX) * scale;
      const rz = oz + (r.pos.z - b.minZ) * scale;
      ctx.beginPath();
      ctx.arc(rx, rz, r.isHuman ? 5.2 : 3.8, 0, Math.PI * 2);
      ctx.fillStyle = r.colorHex || '#38bdf8';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#0f172a';
      ctx.stroke();
    }
  }
}

export function getCarLabel(carId) {
  return CAR_CATALOG.find((c) => c.id === carId)?.name || carId;
}
