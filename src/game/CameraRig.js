import * as THREE from 'three';

const MODES = [
  { name: 'Sport Chase', dist: 5.35, height: 1.82, lookAhead: 10.5, lookHeight: 0.72, baseFov: 62, lateral: 0 },
  { name: 'Wide Chase', dist: 6.4, height: 2.15, lookAhead: 10.5, lookHeight: 0.88, baseFov: 60, lateral: 0 },
  { name: 'Low Bumper', dist: 4.15, height: 1.32, lookAhead: 12.0, lookHeight: 0.72, baseFov: 66, lateral: 0 },
  { name: 'Cockpit', dist: -0.02, height: 0.90, lookAhead: 14.0, lookHeight: 0.85, baseFov: 68, lateral: 0 }
];

export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.modeIdx = 0;
    this.smoothPos = new THREE.Vector3();
    this.smoothLook = new THREE.Vector3();
    this._desiredPos = new THREE.Vector3();
    this._desiredLook = new THREE.Vector3();
    this._airCarPos = new THREE.Vector3();
    this._focusPos = new THREE.Vector3();
    this._clampedPos = new THREE.Vector3();
    this.initialized = false;
    this.shake = 0;
    this.camYaw = 0;
    this.lookYaw = 0;
    this.smoothCarX = 0;
    this.smoothCarY = 0;
    this.smoothCarZ = 0;
    this.smoothLookY = 0;
    this.smoothDist = MODES[0].dist;
    this.smoothHeight = MODES[0].height;
    this.smoothLookAhead = MODES[0].lookAhead;
    this.smoothLookHeight = MODES[0].lookHeight;
    this.wallZoomFrac = 1;
    this.wallCheckFrame = 0;
    this.targetWallZoomFrac = 1;
    this.airCamBlend = 0;
    this.cockpit = { x: 0, y: 0.96, z: -0.24, lookHeight: 0.89 };
    this.carDistBias = 0;
    this.carHeightBias = 0;
    this.carFovBias = 0;
    this.carTopSpeedScale = 1.0;
    this.mapSpeedScale = 1.0;
    this._carBumpBlend = 0;
    this._upVec = new THREE.Vector3(0, 1, 0);
    this._sideAxis = new THREE.Vector3();
    this._ejectBlend = 0;
    this._shoulderBlend = 0;
    this.footAnchorYaw = null;
    this.targetUserYaw = 0;
    this.targetUserPitch = 0;
    this.userYawOffset = 0;
    this.userPitchOffset = 0;
    this.userZoomOffset = 0;
    this.manualLookTimer = 0;
    this.footAnchorYaw = null;
  }

  getControlYaw() {
    return this.camYaw + this.userYawOffset;
  }

  getCrosshairRay(outOrigin, outDir) {
    outOrigin.copy(this.camera.position);
    this.camera.getWorldDirection(outDir);
  }

  addMouseDelta() {
    // Mouse camera control disabled per user request
  }

  addZoomDelta() {
    // Mouse wheel camera zoom disabled per user request
  }

  addDragOrbit(dx = 0, dy = 0) {
    if (this.footAnchorYaw === null) return;
    const yawStep = dx * 0.0052;
    this.camYaw -= yawStep;
    this.lookYaw -= yawStep;
    this.targetUserPitch = THREE.MathUtils.clamp(this.targetUserPitch + dy * 0.0038, -0.52, 0.85);
    this.manualLookTimer = 1.6;
  }

  addControllerLook(rx = 0, ry = 0, dt = 0.016, allowFullOrbit = false) {
    if (Math.abs(rx) < 0.08 && Math.abs(ry) < 0.08) return;
    const isOnFoot = this.footAnchorYaw !== null;
    if (isOnFoot) {
      const yawStep = rx * 2.1 * dt;
      this.camYaw -= yawStep;
      this.lookYaw -= yawStep;
      this.targetUserPitch = THREE.MathUtils.clamp(this.targetUserPitch + ry * 0.85 * dt, -0.52, 0.85);
      this.manualLookTimer = 1.4;
      return;
    }
    this.targetUserYaw -= rx * 1.9 * dt;
    if (!allowFullOrbit) {
      this.targetUserYaw = THREE.MathUtils.clamp(this.targetUserYaw, -1.25, 1.25);
    }
    this.targetUserPitch = THREE.MathUtils.clamp(this.targetUserPitch + ry * 1.2 * dt, -0.48, 0.58);
    this.manualLookTimer = 1.4;
  }

  resetMouseOffsets() {
    this.targetUserYaw = 0;
    this.targetUserPitch = 0;
    this.userYawOffset = 0;
    this.userPitchOffset = 0;
    this.userZoomOffset = 0;
    this.manualLookTimer = 0;
    this.footAnchorYaw = null;
  }

  setCockpitConfig(cockpit) {
    if (cockpit) {
      this.cockpit = {
        x: cockpit.x ?? 0,
        y: cockpit.y ?? 0.96,
        z: cockpit.z ?? -0.24,
        lookHeight: cockpit.lookHeight ?? ((cockpit.y ?? 0.96) - 0.07)
      };
    }
  }

  setMapSpeedScale(speedScale = 1.0) {
    this.mapSpeedScale = THREE.MathUtils.clamp(Number(speedScale) || 1.0, 0.35, 1.35);
  }

  setCarChaseConfig({ halfW = 0.85, halfL = 1.6, halfH = 0.65, topSpeedScale = 1.0, mapSpeedScale = null } = {}) {
    // Scale chase framing cleanly for each car's body size, car top-speed tier, and map speed multiplier
    const sizeDelta = THREE.MathUtils.clamp((halfL - 1.55) * 0.82 + (halfW - 0.82) * 0.50, -0.20, 0.72);
    const speedDelta = THREE.MathUtils.clamp((topSpeedScale - 1.0) * 1.05, -0.14, 0.38);
    this.carDistBias = sizeDelta + speedDelta;
    this.carHeightBias = THREE.MathUtils.clamp((halfH - 0.62) * 0.72, -0.12, 0.42);
    this.carFovBias = THREE.MathUtils.clamp((topSpeedScale - 1.0) * 3.2, -1.5, 1.6);
    this.carTopSpeedScale = THREE.MathUtils.clamp(Number(topSpeedScale) || 1.0, 0.65, 1.45);
    if (mapSpeedScale !== null) {
      this.setMapSpeedScale(mapSpeedScale);
    }
  }

  cycleMode() {
    this.modeIdx = (this.modeIdx + 1) % MODES.length;
    if (this.modeIdx === 3) {
      this.airCamBlend = 0;
      this.shake = 0;
      this.resetMouseOffsets();
    }
    return MODES[this.modeIdx].name;
  }

  snap(carPos, yaw) {
    const mode = MODES[this.modeIdx];
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const lx = fz;
    const lz = -fx;
    this.smoothCarX = carPos.x;
    this.smoothCarY = carPos.y;
    this.smoothCarZ = carPos.z;
    this._prevFocusX = carPos.x;
    this._prevFocusZ = carPos.z;
    this.smoothDist = mode.dist;
    this.smoothHeight = mode.height;
    this.smoothLookAhead = mode.lookAhead;
    this.smoothLookHeight = mode.lookHeight;
    this.wallZoomFrac = 1;
    this.targetWallZoomFrac = 1;
    if (this.modeIdx === 3) {
      const c = this.cockpit;
      this.smoothLookY = carPos.y + c.lookHeight;
      this.smoothPos.set(carPos.x + fx * c.z + lx * c.x, carPos.y + c.y, carPos.z + fz * c.z + lz * c.x);
      this.smoothLook.set(carPos.x + fx * (c.z + mode.lookAhead) + lx * c.x, carPos.y + c.lookHeight, carPos.z + fz * (c.z + mode.lookAhead) + lz * c.x);
    } else {
      this.smoothLookY = carPos.y + mode.lookHeight;
      this.smoothPos.set(carPos.x - fx * mode.dist, carPos.y + mode.height, carPos.z - fz * mode.dist);
      this.smoothLook.set(carPos.x + fx * mode.lookAhead, carPos.y + mode.lookHeight, carPos.z + fz * mode.lookAhead);
    }
    this.camera.position.copy(this.smoothPos);
    this.camera.lookAt(this.smoothLook);
    this.camYaw = yaw;
    this.lookYaw = yaw;
    this.airCamBlend = 0;
    this.resetMouseOffsets();
    this.initialized = true;
  }

  update({ dt, carPos, airHeight = 0, yaw, velX = 0, velZ = 0, speedMs, curbRumble, wallImpact, resolveCameraPos = null, humanCam = null }) {
    if (!this.initialized) {
      this.snap(carPos, yaw);
      return;
    }
    const mode = MODES[this.modeIdx];
    const carFx = Math.sin(yaw);
    const carFz = Math.cos(yaw);

    // Keep FPP/Cockpit strictly locked inside the car (never pop to chase view on drifts/curbs/jumps unless ejected)
    const isEjected = Boolean(humanCam?.isEjectedHuman);
    const airTrigger = this.airCamBlend > 0.25 ? 0.22 : 0.44;
    const airTarget = this.modeIdx === 3
      ? (isEjected ? 1 : 0)
      : ((airHeight > airTrigger || isEjected) ? 1 : 0);
    const airRate = airTarget > this.airCamBlend ? 6.0 : 4.0;
    this.airCamBlend = THREE.MathUtils.lerp(this.airCamBlend, airTarget, 1 - Math.exp(-airRate * dt));
    this._ejectBlend = THREE.MathUtils.lerp(this._ejectBlend, isEjected ? 1 : 0, 1 - Math.exp(-6.5 * dt));
    const useThirdPerson = this.modeIdx < 3 || this.airCamBlend > 0.02;

    if (this.manualLookTimer > 0) {
      this.manualLookTimer = Math.max(0, this.manualLookTimer - dt);
    } else {
      // Wrap both target & smoothed offset by exact 2*PI multiples so auto-recenter takes shortest path
      const twoPi = Math.PI * 2;
      while (this.targetUserYaw > Math.PI) {
        this.targetUserYaw -= twoPi;
        this.userYawOffset -= twoPi;
      }
      while (this.targetUserYaw < -Math.PI) {
        this.targetUserYaw += twoPi;
        this.userYawOffset += twoPi;
      }
      const isOnFootPhase = isEjected && humanCam?.ejectPhase === 'onfoot';
      const recenterRate = isOnFootPhase ? 1.8 : isEjected ? 3.2 : (speedMs > 2.5 ? 2.4 : 0.6);
      this.targetUserYaw = THREE.MathUtils.lerp(this.targetUserYaw, 0, 1 - Math.exp(-recenterRate * dt));
      if (!isOnFootPhase) {
        this.targetUserPitch = THREE.MathUtils.lerp(this.targetUserPitch, 0, 1 - Math.exp(-recenterRate * dt));
      }
    }

    // Real-life silky gimbal inertia smoothing on yaw & pitch
    const gimbalRate = isEjected ? 5.5 : 6.8;
    this.userYawOffset = THREE.MathUtils.lerp(this.userYawOffset, this.targetUserYaw, 1 - Math.exp(-gimbalRate * dt));
    this.userPitchOffset = THREE.MathUtils.lerp(this.userPitchOffset, this.targetUserPitch, 1 - Math.exp(-gimbalRate * dt));

    // Follow travel trajectory steadily; on foot, follow forward/diagonal running smoothly & hold steady when running toward camera!
    const velDotFwd = velX * carFx + velZ * carFz;
    const isFootFollow = Boolean(
      isEjected &&
      (humanCam?.ejectPhase === 'onfoot' || humanCam?.ejectPhase === 'walljump' || humanCam?.ejectPhase === 'getup')
    );
    if (!isFootFollow) {
      this.footAnchorYaw = null;
    } else if (this.footAnchorYaw === null) {
      this.footAnchorYaw = this.camYaw;
    }

    let targetYaw = this.camYaw;
    let footFollowRate = 1.15;
    if (isEjected && humanCam?.humanWorldPos) {
      const toCarX = carPos.x - humanCam.humanWorldPos.x;
      const toCarZ = carPos.z - humanCam.humanWorldPos.z;
      const isClimbing = humanCam.ejectPhase === 'climb' || humanCam.ejectPhase === 'waitupright';
      if (isClimbing) {
        targetYaw = yaw;
      } else if (isFootFollow) {
        const inFwd = humanCam.humanInputFwd || 0;
        const inSide = humanCam.humanInputSide || 0;
        const moveSpd = humanCam.humanMoveSpeed || 0;
        const moveYaw = typeof humanCam.humanMoveYaw === 'number' ? humanCam.humanMoveYaw : (humanCam.humanYaw || this.camYaw);
        if (this.manualLookTimer > 0.05 || inFwd < 0 || moveSpd < 0.25) {
          // Pressing Back (S), dragging camera, or standing still: hold camera yaw calm (never whip 360 deg!)
          targetYaw = this.camYaw;
        } else if (inSide !== 0 && inFwd > 0) {
          // Running diagonally forward-left/right: gently sweep behind direction around corners
          targetYaw = moveYaw;
          footFollowRate = 1.15;
        } else if (inSide !== 0 && inFwd === 0) {
          // Pure A/D strafe: subtly turn camera so player can strafe OR curve smoothly without dizzying spin
          let dSide = moveYaw - this.camYaw;
          while (dSide > Math.PI) dSide -= Math.PI * 2;
          while (dSide < -Math.PI) dSide += Math.PI * 2;
          targetYaw = this.camYaw + dSide * 0.42;
          footFollowRate = 0.68;
        } else if (inFwd > 0) {
          // Pure W forward: align gently toward running direction
          targetYaw = moveYaw;
          footFollowRate = 0.95;
        }
      } else {
        targetYaw = Math.atan2(toCarX, toCarZ);
      }
    } else if (useThirdPerson) {
      if (velDotFwd > 2.8) {
        const velYaw = Math.atan2(velX, velZ);
        let velDelta = velYaw - yaw;
        while (velDelta > Math.PI) velDelta -= Math.PI * 2;
        while (velDelta < -Math.PI) velDelta += Math.PI * 2;
        // Blend mildly toward trajectory on drifts so corners frame ahead without lagging behind turn-in
        targetYaw = yaw + THREE.MathUtils.clamp(velDelta * 0.24, -0.20, 0.20);
      } else {
        targetYaw = yaw;
      }
    } else {
      targetYaw = yaw;
    }

    let yawDiff = targetYaw - this.camYaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    // Silky, weighted chase-cam yaw follow across all maps & speeds (smoothly frames corners without snapping)
    const turnMag = Math.min(1, Math.max(0, (Math.abs(yawDiff) - 0.02) / 0.38));
    const yawFollowRate = isFootFollow
      ? footFollowRate
      : (isEjected ? 2.8 : (speedMs < 2.2 ? 3.2 : THREE.MathUtils.lerp(4.0, 6.4, turnMag)));
    this.camYaw += yawDiff * (1 - Math.exp(-yawFollowRate * dt));

    // Keep horizon view smoothly anchored with gentle apex lead and silky damping
    let bodyOffset = yaw - this.camYaw;
    while (bodyOffset > Math.PI) bodyOffset -= Math.PI * 2;
    while (bodyOffset < -Math.PI) bodyOffset += Math.PI * 2;
    const desiredLookYaw = isEjected ? this.camYaw : this.camYaw + THREE.MathUtils.clamp(bodyOffset, -0.24, 0.24) * 0.22;
    let lookYawDiff = desiredLookYaw - this.lookYaw;
    while (lookYawDiff > Math.PI) lookYawDiff -= Math.PI * 2;
    while (lookYawDiff < -Math.PI) lookYawDiff += Math.PI * 2;
    this.lookYaw += lookYawDiff * (1 - Math.exp(-(isFootFollow ? 5.2 : 6.2) * dt));

    const effCamYaw = this.camYaw + this.userYawOffset;
    const effLookYaw = this.lookYaw + this.userYawOffset;
    const fx = this.modeIdx === 3 && this.airCamBlend < 0.02 ? Math.sin(yaw + this.userYawOffset) : Math.sin(effCamYaw);
    const fz = this.modeIdx === 3 && this.airCamBlend < 0.02 ? Math.cos(yaw + this.userYawOffset) : Math.cos(effCamYaw);
    const lfx = this.modeIdx === 3 && this.airCamBlend < 0.02 ? Math.sin(yaw + this.userYawOffset) : Math.sin(effLookYaw);
    const lfz = this.modeIdx === 3 && this.airCamBlend < 0.02 ? Math.cos(yaw + this.userYawOffset) : Math.cos(effLookYaw);

    const refTopSpeed = Math.max(15.0, 42.0 * this.carTopSpeedScale * this.mapSpeedScale);
    const speedRatio = THREE.MathUtils.clamp(speedMs / refTopSpeed, 0, 1);
    const baseDist = this.modeIdx < 3 ? mode.dist + this.carDistBias + speedRatio * 0.48 : mode.dist;
    const baseHeight = this.modeIdx < 3 ? mode.height + this.carHeightBias + speedRatio * 0.08 : mode.height;
    const ejectW = this._ejectBlend;
    const jumpDist = THREE.MathUtils.lerp(Math.max(baseDist + 1.45, 6.0), 3.45, ejectW);
    const jumpHeight = THREE.MathUtils.lerp(Math.max(baseHeight + 0.95, 2.65), 1.62, ejectW);
    const dynamicDist = THREE.MathUtils.lerp(baseDist, jumpDist, this.airCamBlend);
    const dynamicHeight = THREE.MathUtils.lerp(baseHeight, jumpHeight, this.airCamBlend);
    const lookAhead = THREE.MathUtils.lerp(mode.lookAhead, THREE.MathUtils.lerp(13.0, 1.35, ejectW), this.airCamBlend);
    const lookHeight = THREE.MathUtils.lerp(mode.lookHeight, THREE.MathUtils.lerp(0.28, 0.96, ejectW), this.airCamBlend);

    this.smoothDist = THREE.MathUtils.lerp(this.smoothDist, dynamicDist, 1 - Math.exp(-3.8 * dt));
    this.smoothHeight = THREE.MathUtils.lerp(this.smoothHeight, dynamicHeight, 1 - Math.exp(-3.8 * dt));
    this.smoothLookAhead = THREE.MathUtils.lerp(this.smoothLookAhead, lookAhead, 1 - Math.exp(-3.8 * dt));
    this.smoothLookHeight = THREE.MathUtils.lerp(this.smoothLookHeight, lookHeight, 1 - Math.exp(-5.2 * dt));

    this._shoulderBlend = 0;
    const lat = this.airCamBlend > 0.02 ? mode.lateral * (1 - this.airCamBlend) : (mode.lateral || 0);
    const lx = fz;
    const lz = -fx;

    this._airCarPos.set(carPos.x, carPos.y + airHeight, carPos.z);

    if (this.modeIdx === 3 && this.airCamBlend <= 0.01) {
      const c = this.cockpit;
      const clx = carFz;
      const clz = -carFx;
      this.smoothCarX = carPos.x;
      this.smoothCarY = this._airCarPos.y;
      this.smoothCarZ = carPos.z;
      this.smoothLookY = this._airCarPos.y + c.lookHeight;

      // Always anchor FPP to the calibrated cabin/hood cockpit offset so dashboard/steering wheel never blocks view
      const eyeYaw = yaw + this.userYawOffset;
      const eyePitch = THREE.MathUtils.clamp(-this.userPitchOffset * 0.55, -0.38, 0.38);
      const ex = this._airCarPos.x + carFx * c.z + clx * c.x;
      const ey = this._airCarPos.y + c.y;
      const ez = this._airCarPos.z + carFz * c.z + clz * c.x;
      this.smoothPos.set(ex, ey, ez);

      const lookDist = mode.lookAhead;
      const cosP = Math.cos(eyePitch);
      const lookPitchDrop = c.lookHeight - c.y;
      this.smoothLook.set(
        ex + Math.sin(eyeYaw) * cosP * lookDist,
        ey + lookPitchDrop + Math.sin(eyePitch) * lookDist,
        ez + Math.cos(eyeYaw) * cosP * lookDist
      );
    } else {
      // Focus camera directly onto the fallen/getting-up player while ejected, otherwise lock X/Z to carPos for zero jitter
      const ejectFocusW = this._ejectBlend;
      const focusX = ejectFocusW > 0.001 && humanCam?.humanWorldPos
        ? THREE.MathUtils.lerp(carPos.x, humanCam.humanWorldPos.x, ejectFocusW)
        : carPos.x;
      const focusY = ejectFocusW > 0.001 && humanCam?.humanWorldPos
        ? THREE.MathUtils.lerp(this._airCarPos.y, humanCam.humanWorldPos.y, ejectFocusW)
        : this._airCarPos.y;
      const focusZ = ejectFocusW > 0.001 && humanCam?.humanWorldPos
        ? THREE.MathUtils.lerp(carPos.z, humanCam.humanWorldPos.z, ejectFocusW)
        : carPos.z;

      // Direct X/Z lock onto carPos eliminates frame-dt velocity mismatch jitter at all refresh rates,
      // smoothly absorbing only large abrupt collision snaps (>0.45m) or on-foot ejection transitions
      if (wallImpact > 0.28) this._carBumpBlend = Math.max(this._carBumpBlend, 0.14);
      if (this._carBumpBlend > 0) this._carBumpBlend = Math.max(0, this._carBumpBlend - dt);

      const jumpStep = Math.hypot(focusX - this.smoothCarX, focusZ - this.smoothCarZ);
      if (!isEjected && this._carBumpBlend <= 0 && jumpStep < 0.95) {
        this.smoothCarX = focusX;
        this.smoothCarZ = focusZ;
      } else if (jumpStep > 6.0) {
        this.smoothCarX = focusX;
        this.smoothCarZ = focusZ;
      } else {
        const xzAlpha = 1 - Math.exp(-(isEjected ? 20.0 : 22.0) * dt);
        this.smoothCarX = THREE.MathUtils.lerp(this.smoothCarX, focusX, xzAlpha);
        this.smoothCarZ = THREE.MathUtils.lerp(this.smoothCarZ, focusZ, xzAlpha);
      }
      const yRate = isEjected ? 7.0 : (airHeight > 0.28 ? 7.4 : 9.4);
      const yAlpha = 1 - Math.exp(-yRate * dt);
      this.smoothCarY = THREE.MathUtils.lerp(this.smoothCarY, focusY, yAlpha);
      this.smoothLookY = THREE.MathUtils.lerp(this.smoothLookY, focusY + this.smoothLookHeight, 1 - Math.exp(-10.2 * dt));

      // True spherical third-person orbit rig when ejected on foot (comfortable distance & clear track horizon framing)
      const tpPitch = THREE.MathUtils.clamp(0.18 + this.userPitchOffset, -0.78, 1.15);
      const tpDist = Math.max(2.35, 3.35 + this.userZoomOffset);
      const tpHoriz = tpDist * Math.cos(tpPitch);
      const pivotY = this.smoothCarY + 1.42;
      const tpPosX = this.smoothCarX + lx * lat - fx * tpHoriz;
      const tpPosY = Math.max(focusY + 0.24, pivotY + tpDist * Math.sin(tpPitch));
      const tpPosZ = this.smoothCarZ + lz * lat - fz * tpHoriz;
      const tpLookX = this.smoothCarX + lx * lat + lfx * Math.cos(tpPitch) * 16.0;
      const tpLookY = pivotY - Math.sin(tpPitch * 0.55) * 14.0;
      const tpLookZ = this.smoothCarZ + lz * lat + lfz * Math.cos(tpPitch) * 16.0;

      const orbDist = Math.max(2.1, (this.smoothDist + this.userZoomOffset) * Math.cos(this.userPitchOffset * 0.5));
      const orbHeight = Math.max(0.45, this.smoothHeight + Math.sin(this.userPitchOffset) * (this.smoothDist + 0.9));
      const carPosX = this.smoothCarX - fx * orbDist + lx * lat;
      const carPosY = this.smoothCarY + orbHeight;
      const carPosZ = this.smoothCarZ - fz * orbDist + lz * lat;
      const carLookX = this.smoothCarX + lfx * this.smoothLookAhead + lx * lat;
      const carLookY = this.smoothLookY - Math.sin(this.userPitchOffset) * 7.5;
      const carLookZ = this.smoothCarZ + lfz * this.smoothLookAhead + lz * lat;

      this._desiredPos.set(
        THREE.MathUtils.lerp(carPosX, tpPosX, ejectFocusW),
        THREE.MathUtils.lerp(carPosY, tpPosY, ejectFocusW),
        THREE.MathUtils.lerp(carPosZ, tpPosZ, ejectFocusW)
      );
      this._desiredLook.set(
        THREE.MathUtils.lerp(carLookX, tpLookX, ejectFocusW),
        THREE.MathUtils.lerp(carLookY, tpLookY, ejectFocusW),
        THREE.MathUtils.lerp(carLookZ, tpLookZ, ejectFocusW)
      );

      this._focusPos.set(this.smoothCarX + lx * lat, this.smoothCarY + 1.05, this.smoothCarZ + lz * lat);
      if (resolveCameraPos) {
        let nextZoom = 1;
        this._clampedPos.copy(this._desiredPos);
        resolveCameraPos(this._focusPos, this._clampedPos);
        const fullDx = this._desiredPos.x - this._focusPos.x;
        const fullDz = this._desiredPos.z - this._focusPos.z;
        const fullHoriz = Math.hypot(fullDx, fullDz);
        if (fullHoriz > 0.5) {
          const clampHoriz = Math.hypot(this._clampedPos.x - this._focusPos.x, this._clampedPos.z - this._focusPos.z);
          const rawZoom = THREE.MathUtils.clamp(clampHoriz / fullHoriz, 0.70, 1);
          nextZoom = rawZoom < 0.91 ? rawZoom : 1;
        }
        this.targetWallZoomFrac = nextZoom;
      } else {
        this.targetWallZoomFrac = 1;
      }
      const zoomRate = this.targetWallZoomFrac < this.wallZoomFrac ? 4.8 : 2.6;
      this.wallZoomFrac = THREE.MathUtils.lerp(this.wallZoomFrac, this.targetWallZoomFrac, 1 - Math.exp(-zoomRate * dt));

      this.smoothPos.set(
        this._focusPos.x + (this._desiredPos.x - this._focusPos.x) * this.wallZoomFrac,
        this.smoothCarY + (this._desiredPos.y - this.smoothCarY) * Math.max(0.70, this.wallZoomFrac),
        this._focusPos.z + (this._desiredPos.z - this._focusPos.z) * this.wallZoomFrac
      );
      if (!isEjected && this._carBumpBlend <= 0) {
        this.smoothLook.copy(this._desiredLook);
      } else if (this.smoothLook.distanceToSquared(this._desiredLook) > 36) {
        this.smoothLook.copy(this._desiredLook);
      } else {
        this.smoothLook.lerp(this._desiredLook, 1 - Math.exp(-24.0 * dt));
      }
    }

    if (wallImpact > 0.14) this.shake = Math.max(this.shake, wallImpact * 0.085);
    if (curbRumble > 0.48) this.shake = Math.max(this.shake, (curbRumble - 0.48) * 0.012);
    this.shake = Math.min(0.14, this.shake) * Math.exp(-9.5 * dt);
    if (this.shake < 0.001) this.shake = 0;

    this.camera.position.copy(this.smoothPos);
    if (this.shake > 0.002) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake;
      this.camera.position.y += (Math.random() - 0.5) * this.shake * 0.7;
    }
    if (this.modeIdx === 3 && this.airCamBlend <= 0.01 && humanCam?.rollTilt) {
      this._sideAxis.set(carFz, 0, -carFx);
      this._upVec.set(0, 1, 0).addScaledVector(this._sideAxis, humanCam.rollTilt).normalize();
      this.camera.up.copy(this._upVec);
    } else {
      this.camera.up.set(0, 1, 0);
    }
    this.camera.lookAt(this.smoothLook);

    // Smooth, natural FOV expansion tailored to each car's speed tier (zero distorted warp)
    const baseTargetFov = mode.baseFov + this.carFovBias + Math.pow(speedRatio, 1.15) * 4.8 + this.airCamBlend * 3.5;
    const aspectScale = this.camera.aspect < 1.25
      ? Math.min(1.26, 1.28 / Math.max(0.76, this.camera.aspect))
      : 1.0;
    const targetFov = THREE.MathUtils.clamp(baseTargetFov * aspectScale, 54, 84);
    if (Math.abs(this.camera.fov - targetFov) > 0.015) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, 1 - Math.exp(-2.8 * dt));
      this.camera.updateProjectionMatrix();
    }
  }

  /**
   * Smooth cinematic 360-degree winner showcase orbit around the parked car after finish.
   */
  updateVictoryOrbit(dt, carPos, yaw, elapsedSec) {
    const orbitAngle = yaw + Math.PI + 0.35 + elapsedSec * 0.30;
    const dist = 5.4;
    const height = 2.0 + Math.sin(elapsedSec * 0.65) * 0.22;

    this._desiredPos.set(
      carPos.x + Math.sin(orbitAngle) * dist,
      carPos.y + height,
      carPos.z + Math.cos(orbitAngle) * dist
    );
    this._desiredLook.set(carPos.x, carPos.y + 0.95, carPos.z);

    const alpha = 1 - Math.exp(-2.6 * dt);
    this.smoothPos.lerp(this._desiredPos, alpha);
    this.smoothLook.lerp(this._desiredLook, alpha);

    this.camera.position.copy(this.smoothPos);
    this.camera.lookAt(this.smoothLook);

    if (Math.abs(this.camera.fov - 56) > 0.1) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 56, 1 - Math.exp(-3.0 * dt));
      this.camera.updateProjectionMatrix();
    }
  }
}
