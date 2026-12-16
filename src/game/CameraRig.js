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
    this.wallZoomFrac = 1;
    this.wallCheckFrame = 0;
    this.targetWallZoomFrac = 1;
    this.airCamBlend = 0;
    this.cockpit = { x: 0, y: 0.96, z: -0.24, lookHeight: 0.89 };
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

  cycleMode() {
    this.modeIdx = (this.modeIdx + 1) % MODES.length;
    return MODES[this.modeIdx].name;
  }

  snap(carPos, yaw) {
    const mode = MODES[this.modeIdx];
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    this.smoothCarX = carPos.x;
    this.smoothCarY = carPos.y;
    this.smoothCarZ = carPos.z;
    this.smoothLookY = carPos.y + mode.lookHeight;
    this.smoothDist = mode.dist;
    this.smoothHeight = mode.height;
    this.smoothLookAhead = mode.lookAhead;
    this.wallZoomFrac = 1;
    this.targetWallZoomFrac = 1;
    this.smoothPos.set(carPos.x - fx * mode.dist, carPos.y + mode.height, carPos.z - fz * mode.dist);
    this.smoothLook.set(carPos.x + fx * mode.lookAhead, carPos.y + mode.lookHeight, carPos.z + fz * mode.lookAhead);
    this.camera.position.copy(this.smoothPos);
    this.camera.lookAt(this.smoothLook);
    this.camYaw = yaw;
    this.lookYaw = yaw;
    this.airCamBlend = 0;
    this.initialized = true;
  }

  update({ dt, carPos, airHeight = 0, yaw, velX = 0, velZ = 0, speedMs, curbRumble, wallImpact, resolveCameraPos = null }) {
    if (!this.initialized) {
      this.snap(carPos, yaw);
      return;
    }
    const mode = MODES[this.modeIdx];
    const carFx = Math.sin(yaw);
    const carFz = Math.cos(yaw);

    // Smoothly blend into an elevated 3rd-person stunt-jump angle whenever airborne
    const airTarget = airHeight > 0.28 ? 1 : 0;
    const airRate = airTarget > this.airCamBlend ? 6.0 : 4.0;
    this.airCamBlend = THREE.MathUtils.lerp(this.airCamBlend, airTarget, 1 - Math.exp(-airRate * dt));
    const useThirdPerson = this.modeIdx < 3 || this.airCamBlend > 0.02;

    // Follow travel trajectory steadily; ignore small steering wiggles so camera never swings with every tap
    const velDotFwd = velX * carFx + velZ * carFz;
    let targetYaw = this.camYaw;
    if (useThirdPerson) {
      if (velDotFwd > 3.5) {
        const velYaw = Math.atan2(velX, velZ);
        let velDelta = velYaw - yaw;
        while (velDelta > Math.PI) velDelta -= Math.PI * 2;
        while (velDelta < -Math.PI) velDelta += Math.PI * 2;
        targetYaw = yaw + velDelta * 0.86;
      } else if (velDotFwd >= -0.5 && speedMs > 1.5) {
        targetYaw = yaw;
      }
    } else {
      targetYaw = yaw;
    }

    let yawDiff = targetYaw - this.camYaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    // Calm deadzone (~4.5 deg) so minor steering corrections stay rock-steady; ramps smoothly on real corners
    const turnMag = Math.min(1, Math.max(0, (Math.abs(yawDiff) - 0.08) / 0.50));
    const yawFollowRate = THREE.MathUtils.lerp(0.85, 2.8, turnMag);
    this.camYaw += yawDiff * (1 - Math.exp(-yawFollowRate * dt));

    // Keep horizon view calmly anchored to camYaw without swinging with car nose twitch
    let bodyOffset = yaw - this.camYaw;
    while (bodyOffset > Math.PI) bodyOffset -= Math.PI * 2;
    while (bodyOffset < -Math.PI) bodyOffset += Math.PI * 2;
    const desiredLookYaw = this.camYaw + THREE.MathUtils.clamp(bodyOffset, -0.35, 0.35) * 0.10;
    let lookYawDiff = desiredLookYaw - this.lookYaw;
    while (lookYawDiff > Math.PI) lookYawDiff -= Math.PI * 2;
    while (lookYawDiff < -Math.PI) lookYawDiff += Math.PI * 2;
    this.lookYaw += lookYawDiff * (1 - Math.exp(-4.2 * dt));

    const fx = this.modeIdx === 3 && this.airCamBlend < 0.02 ? carFx : Math.sin(this.camYaw);
    const fz = this.modeIdx === 3 && this.airCamBlend < 0.02 ? carFz : Math.cos(this.camYaw);
    const lfx = this.modeIdx === 3 && this.airCamBlend < 0.02 ? carFx : Math.sin(this.lookYaw);
    const lfz = this.modeIdx === 3 && this.airCamBlend < 0.02 ? carFz : Math.cos(this.lookYaw);

    const speedRatio = THREE.MathUtils.clamp(speedMs / 70, 0, 1);
    const baseDist = this.modeIdx < 3 ? mode.dist - speedRatio * 0.28 : mode.dist;
    const baseHeight = this.modeIdx < 3 ? mode.height - speedRatio * 0.14 : mode.height;
    const jumpDist = Math.max(baseDist + 1.8, 6.2);
    const jumpHeight = Math.max(baseHeight + 1.15, 2.75);
    const dynamicDist = THREE.MathUtils.lerp(baseDist, jumpDist, this.airCamBlend);
    const dynamicHeight = THREE.MathUtils.lerp(baseHeight, jumpHeight, this.airCamBlend);
    const lookAhead = THREE.MathUtils.lerp(mode.lookAhead, 13.5, this.airCamBlend);
    const lookHeight = THREE.MathUtils.lerp(mode.lookHeight, 0.25, this.airCamBlend);

    this.smoothDist = THREE.MathUtils.lerp(this.smoothDist, dynamicDist, 1 - Math.exp(-4.5 * dt));
    this.smoothHeight = THREE.MathUtils.lerp(this.smoothHeight, dynamicHeight, 1 - Math.exp(-4.5 * dt));
    this.smoothLookAhead = THREE.MathUtils.lerp(this.smoothLookAhead, lookAhead, 1 - Math.exp(-4.5 * dt));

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
      this.smoothPos.set(
        this._airCarPos.x + carFx * c.z + clx * c.x,
        this._airCarPos.y + c.y,
        this._airCarPos.z + carFz * c.z + clz * c.x
      );
      this.smoothLook.set(
        this._airCarPos.x + carFx * (c.z + mode.lookAhead) + clx * c.x,
        this._airCarPos.y + c.lookHeight,
        this._airCarPos.z + carFz * (c.z + mode.lookAhead) + clz * c.x
      );
    } else {
      // Lock X/Z strictly to carPos so high-speed frame delta variance never causes chase-cam micro-judder;
      // damp vertical Y & lookHeight cleanly for smooth suspension feel over bumps/ramps.
      this.smoothCarX = carPos.x;
      this.smoothCarZ = carPos.z;
      const yRate = airHeight > 0.25 ? 9.5 : 10.5;
      this.smoothCarY = THREE.MathUtils.lerp(this.smoothCarY, this._airCarPos.y, 1 - Math.exp(-yRate * dt));
      this.smoothLookY = THREE.MathUtils.lerp(this.smoothLookY, this._airCarPos.y + lookHeight, 1 - Math.exp(-9.0 * dt));

      this._desiredPos.set(
        this.smoothCarX - fx * this.smoothDist + lx * lat,
        this.smoothCarY + this.smoothHeight,
        this.smoothCarZ - fz * this.smoothDist + lz * lat
      );
      this._desiredLook.set(
        this.smoothCarX + lfx * this.smoothLookAhead + lx * lat,
        this.smoothLookY,
        this.smoothCarZ + lfz * this.smoothLookAhead + lz * lat
      );

      this.wallCheckFrame = (this.wallCheckFrame + 1) & 1;
      if (resolveCameraPos && this.wallCheckFrame === 0) {
        let nextZoom = 1;
        this._clampedPos.copy(this._desiredPos);
        resolveCameraPos(this._airCarPos, this._clampedPos);
        const fullDx = this._desiredPos.x - this._airCarPos.x;
        const fullDz = this._desiredPos.z - this._airCarPos.z;
        const fullHoriz = Math.hypot(fullDx, fullDz);
        if (fullHoriz > 0.5) {
          const clampHoriz = Math.hypot(this._clampedPos.x - this._airCarPos.x, this._clampedPos.z - this._airCarPos.z);
          nextZoom = THREE.MathUtils.clamp(clampHoriz / fullHoriz, 0.25, 1);
        }
        this.targetWallZoomFrac = nextZoom;
      } else if (!resolveCameraPos) {
        this.targetWallZoomFrac = 1;
      }
      const zoomRate = this.targetWallZoomFrac < this.wallZoomFrac ? 12.0 : 4.5;
      this.wallZoomFrac = THREE.MathUtils.lerp(this.wallZoomFrac, this.targetWallZoomFrac, 1 - Math.exp(-zoomRate * dt));

      this.smoothPos.set(
        this.smoothCarX + (this._desiredPos.x - this.smoothCarX) * this.wallZoomFrac,
        this.smoothCarY + (this._desiredPos.y - this.smoothCarY) * Math.max(0.55, this.wallZoomFrac),
        this.smoothCarZ + (this._desiredPos.z - this.smoothCarZ) * this.wallZoomFrac
      );
      this.smoothLook.copy(this._desiredLook);
    }

    if (wallImpact > 0.1) this.shake = Math.max(this.shake, wallImpact * 0.2);
    if (curbRumble > 0.15) this.shake = Math.max(this.shake, curbRumble * 0.025);
    this.shake = Math.max(0, this.shake - dt * 1.1);

    this.camera.position.copy(this.smoothPos);
    if (this.shake > 0.002) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake;
      this.camera.position.y += (Math.random() - 0.5) * this.shake;
    }
    this.camera.lookAt(this.smoothLook);

    // Smooth dynamic FOV expansion (plus +4.5 deg jump punch when airborne)
    const targetFov = mode.baseFov + Math.pow(speedRatio, 1.1) * 9 + this.airCamBlend * 4.5;
    if (Math.abs(this.camera.fov - targetFov) > 0.1) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, 1 - Math.exp(-3.5 * dt));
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
