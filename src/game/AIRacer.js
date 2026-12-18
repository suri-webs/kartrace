import * as THREE from 'three';
import { CarPhysics } from './CarPhysics.js';
import { getCarMeta } from '../data/carCatalog.js';
import { createRacerGirlInstance } from './RacerGirl.js';
import { createCarNameTag } from './NameTagSprite.js';

export class AIRacer {
  constructor({ id, name, carId = 'cartoon_sports', characterId = 'racer_girl', carModel, liveryColor = null, track, trackProgress, gridSlot, paceFactor, laneOffset }) {
    this.id = id;
    this.name = name;
    this.carId = carId;
    this.characterId = characterId;
    this.car = carModel;
    this.liveryColor = liveryColor;
    this.track = track;
    this.trackProgress = trackProgress;
    this.gridSlot = gridSlot;
    this.paceFactor = paceFactor;
    this.laneOffset = laneOffset;

    this.girl = createRacerGirlInstance({
      carModel: this.car,
      characterId: this.characterId,
      liveryColor,
      isPlayer: false,
      phaseOffset: 0.7 + (Number(gridSlot) || 0) * 1.15
    });

    this._tag = createCarNameTag({
      name: this.name,
      slotIndex: Number(gridSlot) || 0,
      health: 1,
      heightOffset: 1.84
    });
    this.car.root.add(this._tag.sprite);

    this.physics = new CarPhysics({
      track,
      trackProgress,
      gearbox: 'auto',
      paceScale: paceFactor,
      carProfile: getCarMeta(carId).physics
    });
    this.physics.setCarDimensions(this.car.halfW, this.car.halfL);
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
    this.smoothAiSteer = 0;
    this.prevSignedSpeed = 0;
    this.prevGear = 1;
    this.prevDamage = 0;
    this.prevFrozen = false;
    this.longAccel = 0;
    this.lateralG = 0;
    this.lastCurbRumble = 0;
    this.lastBumpShock = 0;
    this._hoodWorldPos = new THREE.Vector3();
    this._rearContacts = [new THREE.Vector3(), new THREE.Vector3()];
    this._tireFxAccum = 0;
    this._lastStepParticles = null;
    this._lastStepWeapons = null;

    // Weapon destruction / wreck / freeze state
    this.destroyed = false;
    this.destroyTimer = 0;
    this.frozen = false;
    this.girl?.resetEjection?.();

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
    this.smoothAiSteer = 0;
    this.prevSignedSpeed = 0;
    this.prevGear = 1;
    this.prevDamage = 0;
    this.prevFrozen = false;
    this.longAccel = 0;
    this.lateralG = 0;
    this.lastCurbRumble = 0;
    this.lastBumpShock = 0;
    this.destroyed = false;
    this.destroyTimer = 0;
    this.frozen = false;
    this.girl?.resetEjection?.();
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
      this.physics.damage = Math.min(1.0, this.physics.damage + Math.min(0.40, hitSpeed / 46));
      this.physics.damageCooldown = 0.38;
      this.physics.damageRecoveryDelay = 5.0;
      if (this.car.setDamage) {
        this.car.setDamage(this.physics.damage, this._lastStepParticles, this.physics.velocity, this.physics.position.y);
      }
      this.prevDamage = this.physics.damage;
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
    this.destroyTimer = 6.2;
    this.car.setWrecked?.(true, this._lastStepParticles, this.physics.velocity, this.physics.position.y);
    this.prevDamage = 1.0;

    this.physics.applyWeaponHit(dirX, dirZ, weaponId);
    this.physics.damage = 1.0;
    this.physics.damageRecoveryDelay = 999;
    this.physics.ejectedTimer = 3.8;
    this.physics.airVelY = Math.max(this.physics.airVelY, weaponId === 'rocket' ? 7.5 : 5.8);
    this.physics.flipRollVel += (Math.random() > 0.5 ? 1 : -1) * (2.5 + Math.random() * 2.5);
    this.girl?.triggerEjection?.({
      worldScene: this.car.root.parent,
      track: this.track,
      trackProgress: this.trackProgress,
      dirX,
      dirZ,
      carVel: this.physics.velocity,
      duration: 3.1
    });
    return true;
  }

  freeze(duration = 3.0) {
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

  step(dt, raceStarted, totalLaps = 3, raceTimeMs = 0, allBots = null, particles = null, weapons = null) {
    this._lastStepParticles = particles;
    this._lastStepWeapons = weapons;
    if (!raceStarted) {
      this.syncVisual(dt, false);
      return;
    }

    const peerBots = this._collectPeerCars(allBots);

    const handleCommonTelem = (telem) => {
      if (!telem) return;
      this.longAccel = THREE.MathUtils.clamp((telem.signedSpeedMs - this.prevSignedSpeed) / Math.max(0.005, dt), -22, 22);
      this.prevSignedSpeed = telem.signedSpeedMs;
      this.lateralG = THREE.MathUtils.clamp(this.physics.angularVel * telem.speedMs, -22, 22);
      this.lastCurbRumble = telem.curbRumble || 0;
      this.lastBumpShock = Math.max(telem.wallImpact || 0, Math.abs(this.physics.landingPitchKick || 0) * 8);

      // Same gear-shift backfire flames & redline exhaust as Player
      if (telem.gear > this.prevGear && this.prevGear >= 1) {
        this.car.triggerBackfire?.(0.26);
      } else if (telem.gear < this.prevGear && telem.rpm > 4500) {
        this.car.triggerBackfire?.(0.20);
      }
      this.prevGear = telem.gear;

      // Same progressive car-part detachment, glass shatter & crash blast + driver ejection as Player
      if (telem.justCrashedBlast && !this.destroyed) {
        weapons?._spawnExplosion?.(this.physics.position, { id: 'rocket', colorHex: 0xff5a1f }, true);
        this.car.setWrecked?.(true, particles, this.physics.velocity, this.physics.position.y);
        this.destroyed = true;
        this.destroyTimer = 5.5;
      }
      if (telem.justEjected && !this.girl?.isEjected?.()) {
        this.destroyed = true;
        this.destroyTimer = Math.max(this.destroyTimer, 5.5);
        this.girl?.triggerEjection?.({
          worldScene: this.car.root.parent,
          track: this.track,
          trackProgress: this.trackProgress,
          dirX: telem.justEjected.dirX,
          dirZ: telem.justEjected.dirZ,
          carVel: this.physics.velocity,
          duration: 3.1
        });
      }
      if (telem.justFellHazard && particles) {
        const spPos = telem.justFellHazard.pos;
        particles.emit(spPos, 0xe0f2fe, 8, 4.0, {
          scaleStart: 0.42,
          scaleEnd: 2.0,
          upMin: 2.2,
          upMax: 5.5,
          gravity: 5.5,
          maxLife: 0.8,
          yOffset: 0.2,
          opacity: 0.68
        });
      }

      const dmg = telem.damage || 0;
      if (Math.abs(dmg - this.prevDamage) >= 0.03 || (dmg === 0 && this.prevDamage !== 0)) {
        if (this.prevDamage < 0.45 && dmg >= 0.45 && particles) {
          particles.spawnDebris?.(this.physics.position, 8, 7.0, [0xe0f2fe, 0x93c5fd, 0xffffff], {
            scaleMin: 0.25,
            scaleMax: 0.50,
            upMin: 2.0,
            upMax: 5.0
          });
        }
        this.prevDamage = dmg;
        this.car.setDamage?.(dmg, particles, this.physics.velocity, this.physics.position.y);
      }

      if (particles) {
        if (telem.wallImpact > 0.16) {
          const sparkCount = Math.min(12, Math.round(4 + telem.wallImpact * 8));
          particles.emitSparks?.(this.physics.position, sparkCount, 9.0 + telem.wallImpact * 4, {
            upMin: 1.6,
            upMax: 5.5,
            yOffset: 0.35,
            posJitter: 0.9,
            groundY: Math.max(0.03, this.physics.position.y + 0.03),
            baseVelX: this.physics.velocity.x * 0.25,
            baseVelZ: this.physics.velocity.z * 0.25
          });
        }
        if (dmg >= 0.35 && Math.random() < (dmg >= 0.80 ? 0.50 : 0.24)) {
          const hoodPos = this.car.getHoodWorldPos ? this.car.getHoodWorldPos(this._hoodWorldPos) : this.physics.position;
          const smokeCol = dmg >= 0.60 ? 0x222831 : 0xdce4ee;
          particles.emit(hoodPos, smokeCol, 1, 1.3, {
            scaleStart: 0.24,
            scaleEnd: dmg >= 0.80 ? 1.55 : 1.15,
            upMin: 0.9,
            upMax: 2.3,
            maxLife: 0.72,
            yOffset: 0.04,
            posJitter: 0.2,
            opacity: dmg >= 0.60 ? 0.72 : 0.48,
            baseVelX: -this.physics.velocity.x * 0.22,
            baseVelZ: -this.physics.velocity.z * 0.22
          });
          if (dmg >= 0.80 && Math.random() < 0.42) {
            particles.emitFlames?.(hoodPos, 1, 1.1, {
              colorHex: Math.random() < 0.5 ? 0xff5a1f : 0xffa62b,
              scaleStart: 0.22,
              scaleEnd: 0.76,
              upMin: 1.4,
              upMax: 3.0,
              maxLife: 0.25,
              baseVelX: -this.physics.velocity.x * 0.45,
              baseVelZ: -this.physics.velocity.z * 0.45
            });
          }
        }
        if (telem.airHeight < 0.15) {
          const wantDust = telem.surface === 2 && telem.speedMs > 4.0;
          const wantDriftSmoke = telem.slip > 0.20 && telem.speedMs > 6.0;
          if ((wantDust || wantDriftSmoke) && this.car.getTireContactPositions) {
            this._tireFxAccum += dt;
            if (this._tireFxAccum >= 0.042) {
              this._tireFxAccum = 0;
              this.car.getTireContactPositions(this._rearContacts, true);
              const col = wantDust ? 0xc6a870 : 0xdce4ee;
              for (let ti = 0; ti < this._rearContacts.length; ti++) {
                particles.emit(this._rearContacts[ti], col, 1, 1.1, {
                  scaleStart: 0.24,
                  scaleEnd: wantDust ? 1.65 : 1.35,
                  upMin: 0.6,
                  upMax: 1.8,
                  maxLife: 0.55,
                  yOffset: 0.06,
                  opacity: wantDust ? 0.46 : 0.36,
                  baseVelX: -this.physics.velocity.x * 0.18,
                  baseVelZ: -this.physics.velocity.z * 0.18
                });
              }
            }
          }
        }
      }
    };

    if (this.frozen) {
      const fTelem = this.physics.step(dt, { throttle: false, brake: false, handbrake: true, steer: 0 }, peerBots);
      handleCommonTelem(fTelem);
      if (this.physics.frozenTimer <= 0) {
        this.frozen = false;
        if (this.car.setFrozen) this.car.setFrozen(false);
      }
      this.syncVisual(dt, this.physics.braking, 0);
      return;
    }

    if (this.destroyed) {
      this.destroyTimer -= dt;
      this.physics.ejectedTimer = Math.max(this.physics.ejectedTimer, 0.25);
      this.physics.damage = 1.0;
      this.physics.damageRecoveryDelay = 999;
      const dTelem = this.physics.step(dt, { throttle: false, brake: false, handbrake: true, steer: 0 }, peerBots);
      handleCommonTelem(dTelem);
      const dProj = this.trackProgress.project(this.position, this.hintIndex);
      this.hintIndex = dProj.index;

      if (this.destroyTimer <= 0 && !this.girl?.isEjected?.()) {
        this.destroyed = false;
        this.destroyTimer = 0;
        this.stuckTimer = 0;
        this.prevDamage = 0;
        const recYaw = Math.atan2(dProj.tangent.x, dProj.tangent.z);
        let yawDiff = recYaw - this.physics.yaw;
        while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
        while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
        const targetYaw = Math.abs(yawDiff) > Math.PI * 0.55 ? recYaw : this.physics.yaw;
        this.physics.recoverInPlace({ yaw: targetYaw });
        this.physics.velocity.set(Math.sin(targetYaw) * 5, 0, Math.cos(targetYaw) * 5);
        if (this.car.setWrecked) this.car.setWrecked(false);
        if (this.car.setDamage) this.car.setDamage(0);
      }
      this.syncVisual(dt, true, 0);
      return;
    }

    // Finished all laps: drive using full CarPhysics to dedicated parking spot & stop cleanly
    if (this.finished) {
      if (!this.parked) {
        const slotIdx = Number(this.gridSlot) || 0;
        const parkProg = this.trackProgress.isPointToPoint
          ? Math.min(0.995, 0.97 + slotIdx * 0.006)
          : 0.025 + slotIdx * 0.011;
        const { pos: parkPt, tangent } = this.trackProgress.sampleAtProgress(parkProg);
        this._right.set(-tangent.z, 0, tangent.x);
        const sideOffset = slotIdx % 2 === 0 ? -3.4 : 3.4;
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

    const lookFloat = THREE.MathUtils.clamp(2.5 + Math.max(0, fwdSpd) * 0.16, 2.5, 11.5);
    const lookBase = Math.floor(lookFloat);
    const lookFrac = lookFloat - lookBase;
    const count = this.trackProgress.count;
    const idxA = this.trackProgress.isPointToPoint
      ? Math.min(count - 1, proj.index + lookBase)
      : (proj.index + lookBase) % count;
    const idxB = this.trackProgress.isPointToPoint
      ? Math.min(count - 1, idxA + 1)
      : (idxA + 1) % count;
    const ptA = this.trackProgress.points[idxA];
    const ptB = this.trackProgress.points[idxB];
    const tanA = this.trackProgress.tangents[idxA];
    const tanB = this.trackProgress.tangents[idxB];
    const targetX = ptA.x + (ptB.x - ptA.x) * lookFrac;
    const targetZ = ptA.z + (ptB.z - ptA.z) * lookFrac;
    const tx = tanA.x + (tanB.x - tanA.x) * lookFrac;
    const tz = tanA.z + (tanB.z - tanA.z) * lookFrac;
    const tLen = Math.hypot(tx, tz) || 1;
    this._right.set(-(tz / tLen), 0, tx / tLen);

    const lanePull = this.laneOffset * (1 - Math.min(0.65, curv * 1.1));
    const aimX = targetX + this._right.x * lanePull;
    const aimZ = targetZ + this._right.z * lanePull;

    const desiredYaw = Math.atan2(aimX - this.position.x, aimZ - this.position.z);
    let yawDiff = desiredYaw - this.physics.yaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;

    // Continuous smooth proportional steering + yaw damping prevents AI snaking left/right
    const rawSteer = THREE.MathUtils.clamp((yawDiff - this.physics.angularVel * 0.20) / 0.56, -1, 1);
    this.smoothAiSteer = THREE.MathUtils.lerp(this.smoothAiSteer || 0, rawSteer, 1 - Math.exp(-8.5 * dt));
    const steer = this.smoothAiSteer;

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

    handleCommonTelem(telem);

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

    const redlineFlame = throttleAmount > 0.3 && telem.rpm > 6100
      ? THREE.MathUtils.clamp((telem.rpm - 6000) / 1400, 0.25, 0.65)
      : 0;
    this.syncVisual(dt, telem.braking, redlineFlame);
  }

  syncVisual(dt, braking = false, continuousFlame = 0) {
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
      braking,
      continuousFlame
    });
    this._tag?.update({
      name: this.name,
      slotIndex: Number(this.gridSlot) || 0,
      health: this.destroyed ? 0 : Math.max(0, 1 - (this.physics.damage || 0)),
      isMicOn: false,
      isSpeaking: false
    });
  }

  destroyInstance() {
    this.girl?.destroy?.();
    this._tag?.dispose?.();
    this.car.root?.parent?.remove(this.car.root);
  }

  updateGirl({ dt, mode = 'seated', walkProgress = 1 } = {}) {
    if (!this.girl) return;
    this.girl.setState({
      dt,
      mode,
      walkProgress,
      steerAngle: this.physics.steerAngle,
      accelLong: this.longAccel,
      lateralG: this.lateralG,
      curbRumble: this.lastCurbRumble,
      bumpShock: this.lastBumpShock,
      flipRoll: this.physics.flipRoll,
      flipPitch: this.physics.flipPitch,
      airHeight: this.physics.airHeight
    });
  }
}
