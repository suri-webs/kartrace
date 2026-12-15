import * as THREE from 'three';

const MODES = [
  { name: 'Sport Chase', dist: 4.5, height: 1.62, lookAhead: 12.0, lookHeight: 1.05, baseFov: 62, lateral: 0 },
  { name: 'Wide Chase', dist: 6.2, height: 2.15, lookAhead: 10.5, lookHeight: 1.1, baseFov: 60, lateral: 0 },
  { name: 'Low Bumper', dist: 3.6, height: 1.15, lookAhead: 13.5, lookHeight: 0.95, baseFov: 66, lateral: 0 },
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
    this.initialized = false;
    this.shake = 0;
    this.camYaw = 0;
  }

  cycleMode() {
    this.modeIdx = (this.modeIdx + 1) % MODES.length;
    return MODES[this.modeIdx].name;
  }

  snap(carPos, yaw) {
    const mode = MODES[this.modeIdx];
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    this.smoothPos.set(carPos.x - fx * mode.dist, carPos.y + mode.height, carPos.z - fz * mode.dist);
    this.smoothLook.set(carPos.x + fx * mode.lookAhead, carPos.y + mode.lookHeight, carPos.z + fz * mode.lookAhead);
    this.camera.position.copy(this.smoothPos);
    this.camera.lookAt(this.smoothLook);
    this.camYaw = yaw;
    this.initialized = true;
  }

  update({ dt, carPos, yaw, velX = 0, velZ = 0, speedMs, curbRumble, wallImpact, resolveCameraPos = null }) {
    if (!this.initialized) {
      this.snap(carPos, yaw);
      return;
    }
    const mode = MODES[this.modeIdx];
    const carFx = Math.sin(yaw);
    const carFz = Math.cos(yaw);

    // Calm chase-cam angular follow so turning the car rotates the map smoothly instead of whipping fast
    let targetYaw = yaw;
    if (this.modeIdx < 3 && speedMs > 5) {
      const velYaw = Math.atan2(velX, velZ);
      let velDelta = velYaw - yaw;
      while (velDelta > Math.PI) velDelta -= Math.PI * 2;
      while (velDelta < -Math.PI) velDelta += Math.PI * 2;
      targetYaw = yaw + velDelta * 0.28;
    }

    let yawDiff = targetYaw - this.camYaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    const yawAlpha = 1 - Math.exp(-3.8 * dt);
    this.camYaw += yawDiff * yawAlpha;

    const fx = this.modeIdx === 3 ? carFx : Math.sin(this.camYaw);
    const fz = this.modeIdx === 3 ? carFz : Math.cos(this.camYaw);

    const speedRatio = THREE.MathUtils.clamp(speedMs / 70, 0, 1);
    const dynamicDist = this.modeIdx < 3 ? mode.dist - speedRatio * 0.45 : mode.dist;
    const dynamicHeight = this.modeIdx < 3 ? mode.height - speedRatio * 0.22 : mode.height;
    const lat = mode.lateral || 0;
    // Left vector (+X when yaw=0) so driver cockpit cam sits right behind steering wheel
    const lx = fz;
    const lz = -fx;

    this._desiredPos.set(
      carPos.x - fx * dynamicDist + lx * lat,
      carPos.y + dynamicHeight,
      carPos.z - fz * dynamicDist + lz * lat
    );
    this._desiredLook.set(
      carPos.x + fx * mode.lookAhead + lx * lat,
      carPos.y + mode.lookHeight,
      carPos.z + fz * mode.lookAhead + lz * lat
    );

    if (this.modeIdx === 3) {
      this.smoothPos.copy(this._desiredPos);
      this.smoothLook.copy(this._desiredLook);
    } else {
      if (resolveCameraPos) {
        resolveCameraPos(carPos, this._desiredPos);
      }
      const posAlpha = 1 - Math.exp(-10.5 * dt);
      const lookAlpha = 1 - Math.exp(-7.5 * dt);
      this.smoothPos.lerp(this._desiredPos, posAlpha);
      this.smoothLook.lerp(this._desiredLook, lookAlpha);
      if (resolveCameraPos) {
        resolveCameraPos(carPos, this.smoothPos);
      }
    }

    if (wallImpact > 0.1) this.shake = Math.max(this.shake, wallImpact * 0.25);
    if (curbRumble > 0.15) this.shake = Math.max(this.shake, curbRumble * 0.04);
    this.shake = Math.max(0, this.shake - dt * 0.9);

    this.camera.position.copy(this.smoothPos);
    if (this.shake > 0.002) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake;
      this.camera.position.y += (Math.random() - 0.5) * this.shake;
    }
    this.camera.lookAt(this.smoothLook);

    // Balanced dynamic FOV expansion (up to +10 deg at top speed so visual speed matches HUD cleanly)
    const targetFov = mode.baseFov + Math.pow(speedRatio, 1.1) * 10;
    if (Math.abs(this.camera.fov - targetFov) > 0.15) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, 1 - Math.exp(-6 * dt));
      this.camera.updateProjectionMatrix();
    }
  }

  /**
   * Smooth cinematic 360-degree winner showcase orbit around the parked car after finish.
   */
  updateVictoryOrbit(dt, carPos, yaw, elapsedSec) {
    const orbitAngle = yaw + Math.PI + 0.35 + elapsedSec * 0.42;
    const dist = 5.4;
    const height = 2.0 + Math.sin(elapsedSec * 0.85) * 0.25;

    this._desiredPos.set(
      carPos.x + Math.sin(orbitAngle) * dist,
      carPos.y + height,
      carPos.z + Math.cos(orbitAngle) * dist
    );
    this._desiredLook.set(carPos.x, carPos.y + 0.95, carPos.z);

    const alpha = 1 - Math.exp(-3.8 * dt);
    this.smoothPos.lerp(this._desiredPos, alpha);
    this.smoothLook.lerp(this._desiredLook, alpha);

    this.camera.position.copy(this.smoothPos);
    this.camera.lookAt(this.smoothLook);

    if (Math.abs(this.camera.fov - 56) > 0.15) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 56, 1 - Math.exp(-4 * dt));
      this.camera.updateProjectionMatrix();
    }
  }
}
