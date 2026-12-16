import * as THREE from 'three';

export class AIRacer {
  constructor({ id, name, carModel, track, trackProgress, gridSlot, paceFactor, laneOffset }) {
    this.id = id;
    this.name = name;
    this.car = carModel;
    this.track = track;
    this.trackProgress = trackProgress;
    this.gridSlot = gridSlot;
    this.paceFactor = paceFactor;
    this.laneOffset = laneOffset;

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.knockVel = new THREE.Vector3();
    this.yaw = 0;
    this.yawWobble = 0;
    this.speed = 0;
    this.steerAngle = 0;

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
    this.frameCount = gridSlot;
    this.targetGroundY = 0;
    this.prevGroundY = 0;
    this.groundVertVel = 0;
    this.slopePitch = 0;
    this.landingPitchKick = 0;
    this._right = new THREE.Vector3();

    // Crash flip state for AI cars
    this.airHeight = 0;
    this.airVelY = 0;
    this.flipRoll = 0;
    this.flipRollVel = 0;
    this.flipPitch = 0;
    this.flipPitchVel = 0;
    this.upsideDownTimer = 0;

    // Weapon destruction / wreck / freeze / crash damage state
    this.damage = 0;
    this.damageTimer = 0;
    this.destroyed = false;
    this.destroyTimer = 0;
    this.frozen = false;
    this.freezeTimer = 0;

    this.resetToGrid();
  }

  resetToGrid() {
    const pose = this.trackProgress.getGridPose(this.gridSlot);
    this.position.copy(pose.pos);
    const ground = this.track.sampleGround(pose.pos.x, pose.pos.y + 4, pose.pos.z);
    if (ground) {
      this.position.y = ground.y;
      this.targetGroundY = ground.y;
      this.prevGroundY = ground.y;
    } else {
      this.prevGroundY = this.position.y;
    }
    this.groundVertVel = 0;
    this.slopePitch = 0;
    this.landingPitchKick = 0;
    this.yaw = pose.yaw;
    this.yawWobble = 0;
    this.speed = 0;
    this.velocity.set(0, 0, 0);
    this.knockVel.set(0, 0, 0);
    this.lap = 1;
    this.crossedStartLine = false;
    this.passedHalfLap = false;
    this.finished = false;
    this.parked = false;
    this.finishTimeMs = 0;
    this.airHeight = 0;
    this.airVelY = 0;
    this.flipRoll = 0;
    this.flipRollVel = 0;
    this.flipPitch = 0;
    this.flipPitchVel = 0;
    this.upsideDownTimer = 0;
    this.damage = 0;
    this.damageTimer = 0;
    this.destroyed = false;
    this.destroyTimer = 0;
    this.frozen = false;
    this.freezeTimer = 0;
    if (this.car.setDamage) this.car.setDamage(0);
    else if (this.car.setWrecked) this.car.setWrecked(false);
    if (this.car.setFrozen) this.car.setFrozen(false);
    const proj = this.trackProgress.project(this.position, -1);
    this.hintIndex = proj.index;
    this.progress = proj.progress;
    this.lastProgress = proj.progress;
    this.totalProgress = proj.progress - 1;
    this.syncVisual(0.016);
  }

  applyImpact(dirX, dirZ, strength, hitSpeed = 10) {
    if (this.finished) return;
    this.knockVel.x += dirX * strength;
    this.knockVel.z += dirZ * strength;
    this.speed *= Math.max(0.35, 1 - strength * 0.03);
    this.yawWobble += (Math.random() > 0.5 ? 1 : -1) * Math.min(0.65, strength * 0.045);

    if (hitSpeed >= 8.0) {
      this.damage = Math.min(0.82, this.damage + Math.min(0.38, hitSpeed / 48));
      this.damageTimer = 5.0;
      if (this.car.setDamage) this.car.setDamage(this.damage);
    }

    if (hitSpeed >= 10.0 && this.airHeight < 0.25) {
      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      const rx = fz;
      const rz = -fx;
      const fwdDot = dirX * fx + dirZ * fz;
      const sideSign = (dirX * rx + dirZ * rz) >= 0 ? 1 : -1;
      const sev = THREE.MathUtils.clamp((hitSpeed - 10) / 35, 0.2, 1.0);

      this.airVelY = Math.max(this.airVelY, 2.2 + sev * 3.2);
      if (Math.abs(fwdDot) > 0.65) {
        this.flipPitchVel += (fwdDot > 0 ? 1 : -1) * (3.2 + sev * 3.5);
        this.flipRollVel += sideSign * (1.8 + sev * 2.2);
      } else {
        this.flipRollVel += sideSign * (3.6 + sev * 4.2);
        this.flipPitchVel += (Math.random() - 0.5) * 1.4;
      }
    }
  }

  destroy(dirX = 0, dirZ = 1, weaponId = 'rocket') {
    if (this.finished || this.destroyed) return false;
    this.frozen = false;
    this.freezeTimer = 0;
    if (this.car.setFrozen) this.car.setFrozen(false);
    this.damage = 1.0;
    this.destroyed = true;
    this.destroyTimer = 4.5;
    if (this.car.setWrecked) this.car.setWrecked(true);

    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len;
    const nz = dirZ / len;
    const impulse = weaponId === 'rocket' ? 14 : weaponId === 'energy' ? 12 : 9;
    this.knockVel.set(nx * impulse, 0, nz * impulse);
    this.speed *= 0.25;
    this.airVelY = Math.max(this.airVelY, weaponId === 'rocket' ? 7.5 : 5.8);
    this.flipRollVel += (Math.random() > 0.5 ? 1 : -1) * (6.2 + Math.random() * 2.5);
    this.flipPitchVel += (Math.random() - 0.5) * 4.5;
    this.yawWobble += (Math.random() - 0.5) * 0.9;
    return true;
  }

  freeze(duration = 4.5) {
    if (this.finished || this.destroyed) return false;
    this.frozen = true;
    this.freezeTimer = duration;
    this.speed *= 0.15;
    this.knockVel.multiplyScalar(0.15);
    if (this.car.setFrozen) this.car.setFrozen(true);
    return true;
  }

  step(dt, raceStarted, totalLaps = 3, raceTimeMs = 0) {
    if (!raceStarted) {
      this.syncVisual(dt);
      return;
    }

    if (this.frozen) {
      this.freezeTimer -= dt;
      this.speed *= Math.exp(-5.5 * dt);
      this.knockVel.multiplyScalar(Math.exp(-5.5 * dt));
      this.steerAngle = 0;
      this.position.x += (Math.sin(this.yaw) * this.speed + this.knockVel.x) * dt;
      this.position.z += (Math.cos(this.yaw) * this.speed + this.knockVel.z) * dt;

      const fProj = this.trackProgress.project(this.position, this.hintIndex);
      this.hintIndex = fProj.index;
      const ground = this.track.sampleGround(this.position.x, Math.max(this.position.y + 2, fProj.roadRefY + 3), this.position.z);
      if (ground && ground.y >= fProj.roadRefY - 3.0) {
        this.position.y = THREE.MathUtils.lerp(this.position.y, ground.y, 1 - Math.exp(-16 * dt));
      }
      if (this.freezeTimer <= 0) {
        this.frozen = false;
        this.freezeTimer = 0;
        if (this.car.setFrozen) this.car.setFrozen(false);
      }
      this.syncVisual(dt, false);
      return;
    }

    if (this.destroyed) {
      this.destroyTimer -= dt;
      this.speed *= Math.exp(-3.4 * dt);
      this.knockVel.multiplyScalar(Math.exp(-2.8 * dt));
      this.position.x += (Math.sin(this.yaw) * this.speed + this.knockVel.x) * dt;
      this.position.z += (Math.cos(this.yaw) * this.speed + this.knockVel.z) * dt;

      const dProj = this.trackProgress.project(this.position, this.hintIndex);
      this.hintIndex = dProj.index;
      if (dProj.distanceFromCenter > 9.5) {
        const pull = (dProj.distanceFromCenter - 9.5) * 0.5;
        const dx = dProj.point.x - this.position.x;
        const dz = dProj.point.z - this.position.z;
        const dl = Math.hypot(dx, dz) || 1;
        this.position.x += (dx / dl) * pull;
        this.position.z += (dz / dl) * pull;
      }

      if (this.airHeight > 0 || this.airVelY > 0) {
        this.airVelY -= 22.0 * dt;
        this.airHeight += this.airVelY * dt;
        if (this.airHeight <= 0) {
          this.airHeight = 0;
          this.airVelY = this.airVelY < -4.0 ? -this.airVelY * 0.25 : 0;
          this.flipRollVel *= 0.6;
          this.flipPitchVel *= 0.5;
        }
      } else {
        this.flipRollVel *= Math.exp(-4.0 * dt);
        this.flipPitchVel *= Math.exp(-5.0 * dt);
      }
      this.flipRoll += this.flipRollVel * dt;
      this.flipPitch += this.flipPitchVel * dt;

      if (this.destroyTimer <= 0) {
        this.destroyed = false;
        this.destroyTimer = 0;
        this.damage = 0.25;
        this.damageTimer = 3.0;
        this.airHeight = 0;
        this.airVelY = 0;
        this.flipRoll = 0;
        this.flipRollVel = 0;
        this.flipPitch = 0;
        this.flipPitchVel = 0;
        this.yawWobble = 0;
        this.speed = 6;
        this.yaw = Math.atan2(dProj.tangent.x, dProj.tangent.z);
        this.position.copy(dProj.point);
        if (this.car.setWrecked) this.car.setWrecked(false);
        if (this.car.setDamage) this.car.setDamage(this.damage);
      }
      this.syncVisual(dt, true);
      return;
    }

    if (this.damage > 0) {
      if (this.damageTimer > 0) this.damageTimer = Math.max(0, this.damageTimer - dt);
      else {
        this.damage = Math.max(0, this.damage - dt * 0.08);
        if (this.car.setDamage) this.car.setDamage(this.damage);
      }
    }

    // If finished all laps, drive smoothly to dedicated parking spot past the finish line & stop!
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
          this.speed = 0;
          this.velocity.set(0, 0, 0);
          this.steerAngle = 0;
          this.parked = true;
        } else {
          const desiredYaw = Math.atan2(dx, dz);
          let yawDiff = desiredYaw - this.yaw;
          while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
          while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
          this.steerAngle = THREE.MathUtils.clamp(yawDiff * 1.2, -0.45, 0.45);
          this.yaw += THREE.MathUtils.clamp(yawDiff * 5.0 * dt, -3.0 * dt, 3.0 * dt);

          const targetSpd = Math.min(22, dist * 1.6);
          const accel = this.speed < targetSpd ? 10 : -24;
          this.speed = Math.max(0, this.speed + accel * dt);
          this.position.x += Math.sin(this.yaw) * this.speed * dt;
          this.position.z += Math.cos(this.yaw) * this.speed * dt;
          this.velocity.set(Math.sin(this.yaw) * this.speed, 0, Math.cos(this.yaw) * this.speed);
        }

        const pProj = this.trackProgress.project(this.position, this.hintIndex);
        this.hintIndex = pProj.index;
        const ground = this.track.sampleGround(this.position.x, Math.max(this.position.y + 2, pProj.roadRefY + 3), this.position.z);
        if (ground && ground.y >= pProj.roadRefY - 3.0) {
          this.position.y = THREE.MathUtils.lerp(this.position.y, ground.y, 1 - Math.exp(-16 * dt));
        }
      }
      this.syncVisual(dt, !this.parked);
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

    const lookSteps = Math.max(2, Math.round(this.speed * 0.13));
    const targetIdx = this.trackProgress.isPointToPoint
      ? Math.min(this.trackProgress.count - 1, proj.index + lookSteps)
      : (proj.index + lookSteps) % this.trackProgress.count;
    const targetPt = this.trackProgress.points[targetIdx];
    const targetTangent = this.trackProgress.tangents[targetIdx];
    this._right.set(-targetTangent.z, 0, targetTangent.x);

    const aimX = targetPt.x + this._right.x * this.laneOffset;
    const aimZ = targetPt.z + this._right.z * this.laneOffset;

    const desiredYaw = Math.atan2(aimX - this.position.x, aimZ - this.position.z);
    let yawDiff = desiredYaw - this.yaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;

    const isAirborne = this.airHeight > 0.22;
    this.steerAngle = isAirborne ? this.steerAngle * Math.exp(-6 * dt) : THREE.MathUtils.clamp(yawDiff * 1.4, -0.5, 0.5);
    const maxTurn = (isAirborne ? 0.35 : 3.2) * dt;
    this.yaw += THREE.MathUtils.clamp(yawDiff * (isAirborne ? 0.8 : 5.5) * dt, -maxTurn, maxTurn);
    this.yawWobble *= Math.exp(-5.0 * dt);

    const mapCfg = this.trackProgress?.mapConfig;
    const mapSpeedScale = mapCfg?.speedScale ?? 1.0;
    const curv = this.trackProgress.getLookaheadCurvature(proj.index, 8);
    const cornerSpeed = THREE.MathUtils.clamp(43 - curv * 17, 22, 43) * this.paceFactor * mapSpeedScale;

    const accel = isAirborne
      ? -this.speed * 0.04
      : (this.speed < cornerSpeed ? 15.0 * this.paceFactor * (mapCfg?.accelScale ?? 1.0) : -24.0);
    this.speed = THREE.MathUtils.clamp(this.speed + accel * dt, 0, 43 * this.paceFactor * mapSpeedScale);

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    this.velocity.set(fx * this.speed + this.knockVel.x, 0, fz * this.speed + this.knockVel.z);
    this.knockVel.multiplyScalar(Math.exp(-4.5 * dt));

    this.position.x += this.velocity.x * dt;
    this.position.z += this.velocity.z * dt;

    const afterProj = this.trackProgress.project(this.position, this.hintIndex);
    const aiCorridor = Math.min(10, mapCfg?.maxCorridorWidth ?? 10);
    if (afterProj.distanceFromCenter > aiCorridor) {
      const pull = (afterProj.distanceFromCenter - aiCorridor) * 0.45;
      const dx = afterProj.point.x - this.position.x;
      const dz = afterProj.point.z - this.position.z;
      const dl = Math.hypot(dx, dz) || 1;
      this.position.x += (dx / dl) * pull;
      this.position.z += (dz / dl) * pull;
    }

    const clampedDt = Math.max(0.004, Math.min(0.04, dt));
    const rayY = Math.max(this.position.y + 2.5, afterProj.roadRefY + 3.0);
    const frontGround = this.track.sampleGround(this.position.x + fx * 1.25, rayY, this.position.z + fz * 1.25);
    const rearGround = this.track.sampleGround(this.position.x - fx * 1.25, rayY, this.position.z - fz * 1.25);
    const validFront = frontGround && frontGround.y >= afterProj.roadRefY - 3.5 ? frontGround.y : null;
    const validRear = rearGround && rearGround.y >= afterProj.roadRefY - 3.5 ? rearGround.y : null;

    let avgY = afterProj.roadRefY;
    if (validFront !== null && validRear !== null) {
      avgY = (validFront + validRear) * 0.5;
    } else if (validFront !== null) {
      avgY = validFront;
    } else if (validRear !== null) {
      avgY = validRear;
    } else {
      const centerGround = this.track.sampleGround(this.position.x, rayY, this.position.z);
      if (centerGround && centerGround.y >= afterProj.roadRefY - 3.5) {
        avgY = centerGround.y;
      }
    }
    this.targetGroundY = avgY;

    const prevUpVel = this.groundVertVel || 0;
    const rawGroundVel = (avgY - this.prevGroundY) / clampedDt;
    if (Math.abs(rawGroundVel) < 28) {
      this.groundVertVel = THREE.MathUtils.lerp(prevUpVel, rawGroundVel, 1 - Math.exp(-16 * clampedDt));
    }
    this.prevGroundY = avgY;

    const worldYBefore = this.position.y + this.airHeight;
    const diff = avgY - this.position.y;
    const launchUpVel = Math.max(prevUpVel, -(this.slopePitch || 0) * this.speed);
    const projectedWorldY = worldYBefore + Math.max(0, launchUpVel) * clampedDt - 10.0 * clampedDt * clampedDt;
    const isLedgeDrop = diff < -0.55 && this.speed > 1.5;
    const isCrestPop = this.speed > 11 && projectedWorldY - avgY > 0.32 && launchUpVel > 3.8;
    const crestLaunch =
      this.airHeight <= 0.02 &&
      Math.abs(this.flipRoll) < 0.5 &&
      (isLedgeDrop || isCrestPop);

    if (crestLaunch) {
      this.airHeight = Math.max(0.08, worldYBefore - avgY);
      const minRampPop = diff < -2.0 && this.speed > 7.5
        ? THREE.MathUtils.clamp(this.speed * 0.22, 1.8, 5.2)
        : (isCrestPop ? 2.2 : 0.0);
      this.airVelY = THREE.MathUtils.clamp(Math.max(launchUpVel, minRampPop), -1.5, 8.5);
      this.position.y = avgY;
      this.groundVertVel = 0;
    } else if (this.airHeight > 0.01) {
      this.position.y = avgY;
      this.airHeight = Math.max(0, worldYBefore - this.position.y);
    } else if (Math.abs(diff) < 1.8) {
      this.position.y = THREE.MathUtils.lerp(this.position.y, avgY, 1 - Math.exp(-28 * dt));
    } else {
      this.position.y = avgY;
    }

    const frontSampleY = validFront ?? avgY;
    const rearSampleY = validRear ?? avgY;
    const targetSlopePitch =
      this.airHeight > 0.22
        ? THREE.MathUtils.clamp(Math.atan2(-this.airVelY, Math.max(8, Math.abs(this.speed))), -0.32, 0.22)
        : THREE.MathUtils.clamp(Math.atan2(rearSampleY - frontSampleY, 2.5), -0.30, 0.30);
    const attitudeRate = this.airHeight > 0.22 ? 5.5 : 14.0;
    this.slopePitch = THREE.MathUtils.lerp(this.slopePitch || 0, targetSlopePitch, 1 - Math.exp(-attitudeRate * dt));
    this.landingPitchKick = THREE.MathUtils.lerp(this.landingPitchKick || 0, 0, 1 - Math.exp(-10 * dt));

    // Step AI jump gravity, landing bounce & crash flip dynamics
    if (this.airHeight > 0 || this.airVelY > 0) {
      this.airVelY -= 20.0 * dt;
      this.airHeight += this.airVelY * dt;
      if (this.airHeight <= 0) {
        const preLandVelY = this.airVelY;
        this.airHeight = 0;
        this.landingPitchKick = THREE.MathUtils.clamp(-preLandVelY * 0.011, 0.015, 0.09);
        if (preLandVelY < -4.2) {
          this.airVelY = -preLandVelY * 0.22;
          this.flipRollVel *= 0.65;
          this.flipPitchVel *= 0.55;
        } else {
          this.airVelY = 0;
        }
      }
      this.flipRoll += this.flipRollVel * dt;
      this.flipPitch += this.flipPitchVel * dt;
    } else {
      this.flipRoll += this.flipRollVel * dt;
      this.flipPitch += this.flipPitchVel * dt;
      this.flipRollVel *= Math.exp(-4.5 * dt);
      this.flipPitchVel *= Math.exp(-5.5 * dt);

      while (this.flipRoll > Math.PI) this.flipRoll -= Math.PI * 2;
      while (this.flipRoll < -Math.PI) this.flipRoll += Math.PI * 2;

      if (Math.abs(this.flipRoll) > 1.2) {
        this.speed *= Math.exp(-3.0 * dt);
        this.upsideDownTimer += dt;
        if (this.upsideDownTimer >= 3.0) {
          this.flipRoll = THREE.MathUtils.lerp(this.flipRoll, 0, 1 - Math.exp(-7 * dt));
          this.flipPitch = THREE.MathUtils.lerp(this.flipPitch, 0, 1 - Math.exp(-7 * dt));
          if (Math.abs(this.flipRoll) < 0.05) {
            this.flipRoll = 0;
            this.flipPitch = 0;
            this.upsideDownTimer = 0;
          }
        }
      } else {
        this.upsideDownTimer = 0;
        this.flipRoll = THREE.MathUtils.lerp(this.flipRoll, 0, 1 - Math.exp(-10 * dt));
        this.flipPitch = THREE.MathUtils.lerp(this.flipPitch, 0, 1 - Math.exp(-10 * dt));
      }
    }

    this.syncVisual(dt, !isAirborne && accel < -4);
  }

  syncVisual(dt, braking = false) {
    this.car.root.position.copy(this.position);
    this.car.root.rotation.set(0, this.yaw + this.yawWobble, 0);
    this.car.updateVisuals({
      dt,
      speed: this.speed,
      steerAngle: this.steerAngle,
      pitch: (this.slopePitch || 0) + THREE.MathUtils.clamp(this.landingPitchKick || 0, -0.065, 0.085),
      roll: this.airHeight > 0.22 ? 0 : -this.steerAngle * Math.min(1, this.speed / 35) * 0.04,
      flipPitch: this.flipPitch,
      flipRoll: this.flipRoll,
      airHeight: this.airHeight,
      braking
    });
  }
}
