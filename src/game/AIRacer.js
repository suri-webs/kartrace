import * as THREE from 'three';
import { CarPhysics } from './CarPhysics.js';
import { getCarMeta } from '../data/carCatalog.js';

export class AIRacer {
  constructor({ id, name, carId = 'cartoon_sports', carModel, track, trackProgress, gridSlot, paceFactor, laneOffset }) {
    this.id = id;
    this.name = name;
    this.carId = carId;
    this.car = carModel;
    this.track = track;
    this.trackProgress = trackProgress;
    this.gridSlot = gridSlot;
    this.paceFactor = paceFactor;
    this.laneOffset = laneOffset;

    this.physics = new CarPhysics({
      track,
      trackProgress,
      gearbox: 'auto',
      paceScale: paceFactor,
      carProfile: getCarMeta(carId).physics
    });
    this._right = new THREE.Vector3();
    this._peerList = [];

    this.lap = 1;
    this.crossedStartLine = false;
    this.passedHalfLap = false;
    this.progress = 0;
    this.lastProgress = 0;
    this.hintIndex = 0;
    this.totalProgress = 0;
    this.finished = false;
    this.parked = false;
    this.finishTimeMs = 0;
    this.stuckTimer = 0;

    // Weapon destruction / wreck / freeze state
    this.destroyed = false;
    this.destroyTimer = 0;
    this.frozen = false;

    this.resetToGrid();
  }

  get position() {
    return this.physics.position;
  }

  get velocity() {
    return this.physics.velocity;
  }

  get yaw() {
    return this.physics.yaw;
  }
  set yaw(v) {
    this.physics.yaw = v;
  }

  get steerAngle() {
    return this.physics.steerAngle;
  }

  get speed() {
    const fx = Math.sin(this.physics.yaw);
    const fz = Math.cos(this.physics.yaw);
    return this.physics.velocity.x * fx + this.physics.velocity.z * fz;
  }

  get airHeight() {
    return this.physics.airHeight;
  }
  set airHeight(v) {
    this.physics.airHeight = v;
  }

  get airVelY() {
    return this.physics.airVelY;
  }
  set airVelY(v) {
    this.physics.airVelY = v;
  }

  get flipRoll() {
    return this.physics.flipRoll;
  }
  set flipRoll(v) {
    this.physics.flipRoll = v;
  }

  get flipRollVel() {
    return this.physics.flipRollVel;
  }
  set flipRollVel(v) {
    this.physics.flipRollVel = v;
  }

  get flipPitch() {
    return this.physics.flipPitch;
  }
  set flipPitch(v) {
    this.physics.flipPitch = v;
  }

  get flipPitchVel() {
    return this.physics.flipPitchVel;
  }
  set flipPitchVel(v) {
    this.physics.flipPitchVel = v;
  }

  get damage() {
    return this.physics.damage;
  }
  set damage(v) {
    this.physics.damage = v;
  }

  resetToGrid() {
    const pose = this.trackProgress.getGridPose(this.gridSlot);
    this.physics.resetToPose(pose.pos, pose.yaw);
    this.lap = 1;
    this.crossedStartLine = false;
    this.passedHalfLap = false;
    this.finished = false;
    this.parked = false;
    this.finishTimeMs = 0;
    this.stuckTimer = 0;
    this.destroyed = false;
    this.destroyTimer = 0;
    this.frozen = false;
    if (this.car.setDamage) this.car.setDamage(0);
    else if (this.car.setWrecked) this.car.setWrecked(false);
    if (this.car.setFrozen) this.car.setFrozen(false);
    const proj = this.trackProgress.project(this.position, -1);
    this.hintIndex = proj.index;
    this.progress = proj.progress;
    this.lastProgress = proj.progress;
    this.totalProgress = proj.progress - 1;
    this.syncVisual(0.016, false);
  }

  applyImpact(dirX, dirZ, strength, hitSpeed = 10) {
    if (this.finished) return;
    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len;
    const nz = dirZ / len;
    this.physics.velocity.x += nx * strength;
    this.physics.velocity.z += nz * strength;

    if (hitSpeed >= 8.0 && this.physics.damageCooldown <= 0) {
      this.physics.damage = Math.min(0.82, this.physics.damage + Math.min(0.38, hitSpeed / 48));
      this.physics.damageCooldown = 0.38;
      this.physics.damageRecoveryDelay = 5.0;
      if (this.car.setDamage) this.car.setDamage(this.physics.damage);
    }

    if (hitSpeed >= 10.0 && this.physics.airHeight < 0.25) {
      const fx = Math.sin(this.physics.yaw);
      const fz = Math.cos(this.physics.yaw);
      const rx = fz;
      const rz = -fx;
      const fwdDot = nx * fx + nz * fz;
      const sideSign = (nx * rx + nz * rz) >= 0 ? 1 : -1;
      const sev = THREE.MathUtils.clamp((hitSpeed - 10) / 35, 0.2, 1.0);

      this.physics.airVelY = Math.max(this.physics.airVelY, 2.2 + sev * 3.2);
      if (Math.abs(fwdDot) > 0.65) {
        this.physics.flipPitchVel += (fwdDot > 0 ? 1 : -1) * (3.2 + sev * 3.5);
        this.physics.flipRollVel += sideSign * (1.8 + sev * 2.2);
      } else {
        this.physics.flipRollVel += sideSign * (3.6 + sev * 4.2);
        this.physics.flipPitchVel += (Math.random() - 0.5) * 1.4;
      }
    }
  }

  destroy(dirX = 0, dirZ = 1, weaponId = 'rocket') {
    if (this.finished || this.destroyed) return false;
    this.frozen = false;
    this.physics.frozenTimer = 0;
    if (this.car.setFrozen) this.car.setFrozen(false);

    this.destroyed = true;
    this.destroyTimer = 4.5;
    if (this.car.setWrecked) this.car.setWrecked(true);

    this.physics.applyWeaponHit(dirX, dirZ, weaponId);
    this.physics.damage = 1.0;
    this.physics.airVelY = Math.max(this.physics.airVelY, weaponId === 'rocket' ? 7.5 : 5.8);
    this.physics.flipRollVel += (Math.random() > 0.5 ? 1 : -1) * (2.5 + Math.random() * 2.5);
    return true;
  }

  freeze(duration = 4.5) {
    if (this.finished || this.destroyed) return false;
    this.frozen = true;
    this.physics.frozenTimer = duration;
    this.physics.velocity.multiplyScalar(0.15);
    if (this.car.setFrozen) this.car.setFrozen(true);
    return true;
  }

  _collectPeerCars(allBots) {
    this._peerList.length = 0;
    if (!allBots) return this._peerList;
    for (let i = 0; i < allBots.length; i++) {
      const other = allBots[i];
      if (other && other.id > this.id) {
        this._peerList.push(other);
      }
    }
    return this._peerList;
  }

  step(dt, raceStarted, totalLaps = 3, raceTimeMs = 0, allBots = null) {
    if (!raceStarted) {
      this.syncVisual(dt, false);
      return;
    }

    const peerBots = this._collectPeerCars(allBots);

    if (this.frozen) {
      this.physics.step(dt, { throttle: false, brake: false, handbrake: true, steer: 0 }, peerBots);
      if (this.physics.frozenTimer <= 0) {
        this.frozen = false;
        if (this.car.setFrozen) this.car.setFrozen(false);
      }
      this.syncVisual(dt, this.physics.braking);
      return;
    }

    if (this.destroyed) {
      this.destroyTimer -= dt;
      this.physics.step(dt, { throttle: false, brake: false, handbrake: true, steer: 0 }, peerBots);
      const dProj = this.trackProgress.project(this.position, this.hintIndex);
      this.hintIndex = dProj.index;

      if (this.destroyTimer <= 0) {
        this.destroyed = false;
        this.destroyTimer = 0;
        this.stuckTimer = 0;
        const recYaw = Math.atan2(dProj.tangent.x, dProj.tangent.z);
        this.physics.resetToPose(dProj.point, recYaw);
        this.physics.damage = 0.25;
        this.physics.damageRecoveryDelay = 3.0;
        this.physics.velocity.set(Math.sin(recYaw) * 6, 0, Math.cos(recYaw) * 6);
        if (this.car.setWrecked) this.car.setWrecked(false);
        if (this.car.setDamage) this.car.setDamage(this.physics.damage);
      }
      this.syncVisual(dt, true);
      return;
    }

    if (this.car.setDamage && this.physics.damage > 0) {
      this.car.setDamage(this.physics.damage);
    }

    // Finished all laps: drive using full CarPhysics to dedicated parking spot & stop cleanly
    if (this.finished) {
      if (!this.parked) {
        const parkProg = this.trackProgress.isPointToPoint
          ? Math.min(0.995, 0.97 + this.id * 0.006)
          : 0.025 + this.id * 0.011;
        const { pos: parkPt, tangent } = this.trackProgress.sampleAtProgress(parkProg);
        this._right.set(-tangent.z, 0, tangent.x);
        const sideOffset = this.id % 2 === 0 ? -3.4 : 3.4;
        const aimX = parkPt.x + this._right.x * sideOffset;
        const aimZ = parkPt.z + this._right.z * sideOffset;

        const dx = aimX - this.position.x;
        const dz = aimZ - this.position.z;
        const dist = Math.hypot(dx, dz);

        if (dist < 1.2) {
          this.physics.velocity.set(0, 0, 0);
          this.physics.angularVel = 0;
          this.physics.steerAngle = 0;
          this.parked = true;
          this.syncVisual(dt, true);
          return;
        }

        const desiredYaw = Math.atan2(dx, dz);
        let yawDiff = desiredYaw - this.physics.yaw;
        while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
        while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
        const steer = THREE.MathUtils.clamp((yawDiff - this.physics.angularVel * 0.10) / 0.40, -1, 1);
        const targetSpd = Math.min(20, dist * 1.5);
        const fwdSpd = this.speed;
        const input = {
          steer,
          throttleAmount: fwdSpd < targetSpd ? 0.65 : 0,
          brakeAmount: fwdSpd > targetSpd + 1.5 ? 0.8 : 0
        };
        this.physics.step(dt, input, peerBots);
      }
      this.syncVisual(dt, !this.parked || this.physics.braking);
      return;
    }

    const proj = this.trackProgress.project(this.position, this.hintIndex);
    this.hintIndex = proj.index;

    if (this.trackProgress.isPointToPoint) {
      this.crossedStartLine = true;
      if (proj.progress >= 0.955) {
        this.finished = true;
        this.finishTimeMs = raceTimeMs;
        this.totalProgress = totalLaps + 1;
        this.syncVisual(dt, true);
        return;
      }
      this.lastProgress = proj.progress;
      this.progress = proj.progress;
      this.totalProgress = this.progress;
    } else {
      if (this.crossedStartLine && proj.progress > 0.55) {
        this.passedHalfLap = true;
      }

      const deltaP = proj.progress - this.lastProgress;
      if (deltaP < -0.5) {
        if (!this.crossedStartLine) {
          this.crossedStartLine = true;
          this.passedHalfLap = false;
        } else if (this.passedHalfLap) {
          this.lap++;
          this.passedHalfLap = false;
          if (this.lap > totalLaps) {
            this.finished = true;
            this.finishTimeMs = raceTimeMs;
            this.totalProgress = totalLaps + 1;
            this.syncVisual(dt, true);
            return;
          }
        }
      }
      this.lastProgress = proj.progress;
      this.progress = proj.progress;
      this.totalProgress = (this.crossedStartLine ? this.lap - 1 : -1) + this.progress;
    }

    const fwdSpd = this.speed;
    const mapCfg = this.trackProgress?.mapConfig;
    const mapSpeedScale = mapCfg?.speedScale ?? 1.0;
    const curv = this.trackProgress.getLookaheadCurvature(proj.index, 10);

    const lookSteps = Math.max(2, Math.round(Math.max(0, fwdSpd) * 0.14));
    const targetIdx = this.trackProgress.isPointToPoint
      ? Math.min(this.trackProgress.count - 1, proj.index + lookSteps)
      : (proj.index + lookSteps) % this.trackProgress.count;
    const targetPt = this.trackProgress.points[targetIdx];
    const tangent = this.trackProgress.tangents[targetIdx];
    this._right.set(-tangent.z, 0, tangent.x);

    const lanePull = this.laneOffset * (1 - Math.min(0.65, curv * 1.1));
    const aimX = targetPt.x + this._right.x * lanePull;
    const aimZ = targetPt.z + this._right.z * lanePull;

    const desiredYaw = Math.atan2(aimX - this.position.x, aimZ - this.position.z);
    let yawDiff = desiredYaw - this.physics.yaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;

    // Proportional steering + yaw-rate damping so bicycle tire physics tracks smoothly without snaking
    const steer = THREE.MathUtils.clamp((yawDiff - this.physics.angularVel * 0.12) / 0.42, -1, 1);

    // Calibrated corner speed matching player CarPhysics top speed (53.6 * speedScale * paceScale)
    const cornerSpeed = THREE.MathUtils.clamp(51 - curv * 24, 18, 52) * this.paceFactor * mapSpeedScale;
    const overspeed = fwdSpd - cornerSpeed;

    let throttleAmount = 0;
    let brakeAmount = 0;
    let handbrake = false;

    if (Math.abs(yawDiff) > 2.15 && fwdSpd < 4.0) {
      // Back out gently if spun around against a barrier
      brakeAmount = 1.0;
      throttleAmount = 0;
    } else if (overspeed > 2.2) {
      brakeAmount = THREE.MathUtils.clamp((overspeed - 2.2) / 7.5, 0.25, 1.0);
      if (overspeed > 10 && curv > 0.72) handbrake = true;
    } else if (fwdSpd < cornerSpeed) {
      throttleAmount = THREE.MathUtils.clamp((cornerSpeed - fwdSpd) / 4.0 + 0.55, 0.4, 1.0);
    } else {
      throttleAmount = 0.25;
    }

    const telem = this.physics.step(
      dt,
      {
        steer,
        throttleAmount,
        brakeAmount,
        handbrake,
        boost: false
      },
      peerBots
    );

    // Recovery rescue only if pinned motionless against a barrier for > 2.0s
    const moveSpd = Math.hypot(this.physics.velocity.x, this.physics.velocity.z);
    if (moveSpd < 1.6 && Math.abs(this.physics.flipRoll) < 0.8) {
      this.stuckTimer += dt;
      if (this.stuckTimer > 2.0) {
        this.stuckTimer = 0;
        const rProj = this.trackProgress.project(this.position, this.hintIndex);
        const recYaw = Math.atan2(rProj.tangent.x, rProj.tangent.z);
        this.physics.resetToPose(rProj.point, recYaw);
        this.physics.velocity.set(Math.sin(recYaw) * 8, 0, Math.cos(recYaw) * 8);
      }
    } else {
      this.stuckTimer = 0;
    }

    this.syncVisual(dt, telem.braking);
  }

  syncVisual(dt, braking = false) {
    this.car.root.position.copy(this.physics.position);
    this.car.root.rotation.set(0, this.physics.yaw, 0);
    this.car.updateVisuals({
      dt,
      speed: this.speed,
      steerAngle: this.physics.steerAngle,
      pitch: this.physics.pitch,
      roll: this.physics.roll,
      flipPitch: this.physics.flipPitch,
      flipRoll: this.physics.flipRoll,
      airHeight: this.physics.airHeight,
      braking
    });
  }
}
