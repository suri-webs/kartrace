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
      carModel: this.car,
      carId: this.carId
    });
    this.car.root.add(this._tag.sprite);

    this.physics = new CarPhysics({
      track,
      trackProgress,
      gearbox: 'auto',
      paceScale: paceFactor,
      carProfile: getCarMeta(carId).physics,
      isAI: true
    });
    this.physics.setCarDimensions(this.car.halfW, this.car.halfL, this.car.wheelFootprint);
    this._right = new THREE.Vector3();
    this._blkRight = new THREE.Vector3();
    this._peerList = [];
    this._whiskerOrigin = new THREE.Vector3();
    this._whiskerDir = new THREE.Vector3();
    this._recPos = new THREE.Vector3();
    this._whiskerTick = Number(gridSlot) || 0;
    this._cachedDistL = Infinity;
    this._cachedDistR = Infinity;
    this._cachedDistWL = Infinity;
    this._cachedDistWR = Infinity;
    this._cachedDistC = Infinity;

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
    this.barrierTrapTimer = 0;
    this.noProgressTimer = 0;
    this._progAnchor = 0;
    this.smoothAiSteer = 0;
    this.smoothWallSteer = 0;
    this.smoothCornerSpeed = null;
    this.avoidLatTarget = null;
    this.avoidSide = 1;
    this.avoidHoldTimer = 0;
    this.reverseAvoidTimer = 0;
    this.reverseAvoidCooldown = 0;
    this.reverseAvoidSide = 1;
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
    this.barrierTrapTimer = 0;
    this.noProgressTimer = 0;
    this._progAnchor = 0;
    this.smoothAiSteer = 0;
    this.smoothWallSteer = 0;
    this.smoothCornerSpeed = null;
    this.avoidLatTarget = null;
    this.avoidSide = 1;
    this.avoidHoldTimer = 0;
    this.reverseAvoidTimer = 0;
    this.reverseAvoidCooldown = 0;
    this.reverseAvoidSide = 1;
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
    this.syncVisual(0.5, false);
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

  step(dt, raceStarted, totalLaps = 3, raceTimeMs = 0, allBots = null, particles = null, weapons = null, playerBlocker = null) {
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
          particles.emitCarImpactFx?.(this.physics.position, sparkCount, 9.0 + telem.wallImpact * 4, {
            upMin: 1.6,
            upMax: 5.5,
            yOffset: 0.35,
            posJitter: 0.9,
            groundY: Math.max(0.03, this.physics.position.y + 0.03),
            baseVelX: this.physics.velocity.x * 0.25,
            baseVelZ: this.physics.velocity.z * 0.25
          }, Boolean(this.car?.isWoodCar));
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
          if (dmg >= 0.80 && Math.random() < 0.42 && !this.car?.noExhaustFlame) {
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

    // Finished all laps: drive using full CarPhysics to dedicated parking spot & stop cleanly (damage-free)
    if (this.finished) {
      this.frozen = false;
      this.destroyed = false;
      this.physics.damage = 0;
      this.physics.damageCooldown = 999;
      this.physics.frozenTimer = 0;
      this.physics.ejectedTimer = 0;
      if (this.prevDamage !== 0) {
        this.prevDamage = 0;
        this.car?.setWrecked?.(false);
        this.car?.setDamage?.(0);
      }
      if (!this.parked) {
        const slotIdx = Number(this.gridSlot) || 0;
        const parkProg = this.trackProgress.isPointToPoint
          ? Math.min(0.996, 0.962 + slotIdx * 0.008)
          : 0.020 + slotIdx * 0.014;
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
          this.physics.separateFromCars?.(peerBots);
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
        this.physics.damage = 0;
        this.physics.frozenTimer = 0;
        this.physics.ejectedTimer = 0;
      } else {
        this.physics.separateFromCars?.(peerBots);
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
    const moveSpd = Math.hypot(this.physics.velocity.x, this.physics.velocity.z);
    const mapCfg = this.trackProgress?.mapConfig;
    const mapSpeedScale = mapCfg?.speedScale ?? 1.0;

    // 1. Physical distance-based corner scan + dynamic lookahead (works cleanly on tight S-curves & hairpins)
    const cMetrics = this.trackProgress.getCornerMetrics(proj.progress);
    const nearTurn = cMetrics.nearTurn;
    const peakTurn = cMetrics.peakTurn;
    const effTurn = Math.max(nearTurn * 1.15, peakTurn * 0.96);

    const lookDist = THREE.MathUtils.clamp(6.8 + Math.max(0, fwdSpd) * 0.40 - peakTurn * 4.6, 4.6, 18.5);
    const aimSample = this.trackProgress.sampleAhead(proj.progress, lookDist);
    const targetX = aimSample.pos.x;
    const targetZ = aimSample.pos.z;
    const tx = aimSample.tangent.x;
    const tz = aimSample.tangent.z;
    const tLen = Math.hypot(tx, tz) || 1;
    this._right.set(-(tz / tLen), 0, tx / tLen);

    const rawCorridor =
      typeof mapCfg?.getMaxCorridorWidth === 'function'
        ? mapCfg.getMaxCorridorWidth(proj.index, proj)
        : (mapCfg?.maxCorridorWidth ?? 16);
    const safeHalf = THREE.MathUtils.clamp(rawCorridor * 0.56, 3.8, 7.2);

    // Subtle inside-apex corner hug on sharp turns while staying strictly clear of walls
    const apexBias = peakTurn > 0.32 ? -cMetrics.turnSign * Math.min(1.55, (peakTurn - 0.28) * 1.30) : 0;
    const baseLanePull = THREE.MathUtils.clamp(
      this.laneOffset * (1 - Math.min(0.75, peakTurn * 1.1)) + apexBias,
      -safeHalf,
      safeHalf
    );

    const cornerDrop = effTurn > 0.14
      ? Math.pow(THREE.MathUtils.clamp((effTurn - 0.14) / 1.30, 0, 1), 0.78) * 36.5
      : 0;
    let cornerSpeed = THREE.MathUtils.clamp(52 - cornerDrop, 12.0, 52) * this.paceFactor * mapSpeedScale;

    // 2. Smart Overtake & Wall-Aware Bypass Brain (works on straightaways AND 180-degree hairpins!)
    if (this.avoidHoldTimer > 0) this.avoidHoldTimer = Math.max(0, this.avoidHoldTimer - dt);
    if (this.reverseAvoidCooldown > 0) this.reverseAvoidCooldown = Math.max(0, this.reverseAvoidCooldown - dt);

    const fx = Math.sin(this.physics.yaw);
    const fz = Math.cos(this.physics.yaw);
    const rx = -fz;
    const rz = fx;
    const prx = -proj.tangent.z;
    const prz = proj.tangent.x;
    const selfCenterLat = (this.position.x - proj.point.x) * prx + (this.position.z - proj.point.z) * prz;
    const selfHalfW = this.car?.halfW ?? 0.96;

    let closestBlkD = Infinity;
    let closestBlkLatRel = 0;
    let closestBlk = null;
    let closestBlkHalfSpan = 1.6;
    let closestBlkSpd = 999;
    const scanBlocker = (other) => {
      if (!other || other === this || !other.position) return;
      if (Math.abs(this.position.y - other.position.y) > 2.4) return;
      const dx = other.position.x - this.position.x;
      const dz = other.position.z - this.position.z;
      const fwdD = dx * fx + dz * fz;
      const trkD = dx * proj.tangent.x + dz * proj.tangent.z;
      const aheadD = Math.max(fwdD, trkD);
      if (aheadD <= 0.15 || aheadD >= 26.0) return;

      // Account for rotated/sideways parked blockers (e.g. cars blocking diagonally across a corner)
      const oYaw = other.yaw ?? other.physics?.yaw ?? 0;
      const oW = other.car?.halfW ?? 0.96;
      const oL = other.car?.halfL ?? 2.15;
      const oFx = Math.sin(oYaw);
      const oFz = Math.cos(oYaw);
      const halfSpanRight = Math.abs(oFx * rx + oFz * rz) * oL + Math.abs(oFz * rx - oFx * rz) * oW;

      const latRel = dx * rx + dz * rz;
      if (Math.abs(latRel) >= halfSpanRight + selfHalfW + 1.35) return;

      const otherSpd = other.velocity
        ? Math.max(0, other.velocity.x * proj.tangent.x + other.velocity.z * proj.tangent.z)
        : 0;
      const isStoppedOrSlow = other.destroyed || other.frozen || otherSpd < cornerSpeed - 1.2 || otherSpd < 5.5 || aheadD < 11.0;
      if (isStoppedOrSlow && aheadD < closestBlkD) {
        closestBlkD = aheadD;
        closestBlkLatRel = latRel;
        closestBlk = other;
        closestBlkHalfSpan = Math.max(1.25, halfSpanRight);
        closestBlkSpd = otherSpd;
      }
    };

    if (playerBlocker) scanBlocker(playerBlocker);
    if (allBots) {
      for (let i = 0; i < allBots.length; i++) scanBlocker(allBots[i]);
    }

    let aimX = targetX + this._right.x * baseLanePull;
    let aimZ = targetZ + this._right.z * baseLanePull;
    let bypassWorldX = aimX;
    let bypassWorldZ = aimZ;
    let hasBypassTarget = false;

    if (closestBlk) {
      // Project blocker onto track centerline AT the blocker's bend so hairpin turns resolve true road edges
      const blkProj = this.trackProgress.project(closestBlk.position, this.hintIndex);
      const brx = -blkProj.tangent.z;
      const brz = blkProj.tangent.x;
      this._blkRight.set(brx, 0, brz);

      const blkLat = (closestBlk.position.x - blkProj.point.x) * brx + (closestBlk.position.z - blkProj.point.z) * brz;
      const bYaw = closestBlk.yaw ?? closestBlk.physics?.yaw ?? 0;
      const bW = closestBlk.car?.halfW ?? 0.96;
      const bL = closestBlk.car?.halfL ?? 2.15;
      const blkSpanTrack = Math.abs(Math.sin(bYaw) * brx + Math.cos(bYaw) * brz) * bL
        + Math.abs(Math.cos(bYaw) * brx - Math.sin(bYaw) * brz) * bW;

      let wallR = safeHalf + 1.4;
      let wallL = safeHalf + 1.4;
      if (this.track?.probeWall) {
        this._whiskerOrigin.set(blkProj.point.x, blkProj.point.y + 0.55, blkProj.point.z);
        this._whiskerDir.set(brx, 0, brz);
        const hR = this.track.probeWall(this._whiskerOrigin, this._whiskerDir, 10.5);
        if (hR) wallR = Math.max(2.2, hR.distance);
        this._whiskerDir.set(-brx, 0, -brz);
        const hL = this.track.probeWall(this._whiskerOrigin, this._whiskerDir, 10.5);
        if (hL) wallL = Math.max(2.2, hL.distance);
      }

      const margin = selfHalfW + 0.95;
      const gapR = (wallR - margin) - (blkLat + blkSpanTrack);
      const gapL = (blkLat - blkSpanTrack) - (-wallL + margin);

      // Keep previous passing side sticky while still clearable so bot commits cleanly around obstacles
      let side = this.avoidHoldTimer > 0 ? this.avoidSide : (gapR >= gapL ? 1 : -1);
      if (side > 0 && gapR < 0.7 && gapL > gapR + 0.5) side = -1;
      else if (side < 0 && gapL < 0.7 && gapR > gapL + 0.5) side = 1;

      const passClear = Math.max(2.9, blkSpanTrack + selfHalfW + 1.05);
      const chosenLat = side > 0
        ? Math.min(wallR - margin, blkLat + passClear)
        : Math.max(-wallL + margin, blkLat - passClear);

      this.avoidSide = side;
      this.avoidLatTarget = chosenLat;
      this.avoidHoldTimer = 1.35;

      // World-space bypass waypoint beside & just past the parked car (prevents hairpin apex-cutting through blocker!)
      const forwardLead = closestBlkD < 5.5 ? 2.4 : 4.0;
      bypassWorldX = blkProj.point.x + brx * chosenLat + blkProj.tangent.x * forwardLead;
      bypassWorldZ = blkProj.point.z + brz * chosenLat + blkProj.tangent.z * forwardLead;
      hasBypassTarget = true;

      const bypassWeight = closestBlkD < 11.5 ? 1.0 : THREE.MathUtils.clamp((23.0 - closestBlkD) / 11.5, 0.35, 1.0);
      aimX = THREE.MathUtils.lerp(aimX, bypassWorldX, bypassWeight);
      aimZ = THREE.MathUtils.lerp(aimZ, bypassWorldZ, bypassWeight);

      // Only trigger 3-point reverse if genuinely pinned right against the blocker at near-zero speed
      const blockedDirectly = closestBlkD < 3.4 && Math.abs(closestBlkLatRel) < closestBlkHalfSpan + selfHalfW + 0.35;
      if (blockedDirectly && fwdSpd < 1.8 && this.reverseAvoidCooldown <= 0) {
        const gapToRightOfCar = (bypassWorldX - this.position.x) * rx + (bypassWorldZ - this.position.z) * rz;
        this.reverseAvoidSide = gapToRightOfCar >= 0 ? 1 : -1;
        this.reverseAvoidTimer = 0.82;
        this.reverseAvoidCooldown = 1.65;
      }
    } else if (this.avoidHoldTimer > 0 && this.avoidLatTarget !== null) {
      const fade = Math.min(1, this.avoidHoldTimer / 0.35);
      const holdLane = THREE.MathUtils.lerp(baseLanePull, this.avoidLatTarget, fade);
      aimX = targetX + this._right.x * holdLane;
      aimZ = targetZ + this._right.z * holdLane;
    } else {
      this.avoidLatTarget = null;
    }

    if (typeof mapCfg?.getAiAimOverride === 'function') {
      const ov = mapCfg.getAiAimOverride({
        selfPos: this.position,
        proj,
        aimX,
        aimZ,
        lookDist,
        gridSlot: this.gridSlot,
        laneOffset: this.laneOffset
      });
      if (ov) {
        aimX = ov.aimX;
        aimZ = ov.aimZ;
        if (ov.maxCornerSpeedMul) cornerSpeed *= ov.maxCornerSpeedMul;
      }
    }
    if (typeof mapCfg?.clampAiTarget === 'function') {
      const clampedAim = mapCfg.clampAiTarget(aimX, aimZ, this.gridSlot);
      if (clampedAim) {
        aimX = clampedAim.x;
        aimZ = clampedAim.z;
      }
    }

    const desiredYaw = Math.atan2(aimX - this.position.x, aimZ - this.position.z);
    let yawDiff = desiredYaw - this.physics.yaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;

    // 3. Staggered 5-ray front wall-whisker shield (max 2 BVH raycasts/frame per bot -> 60% less CPU!)
    let wallAvoidSteer = 0;
    let centerWallClose = false;
    if (this.track?.probeWall && fwdSpd >= -0.5) {
      const probeLen = 5.2 + Math.min(5.4, Math.max(0, fwdSpd) * 0.22);
      const wideLen = 3.6;
      const centerLen = 4.2 + Math.min(3.0, Math.max(0, fwdSpd) * 0.14);
      this._whiskerOrigin.set(this.position.x, this.position.y + 0.52, this.position.z);

      // Update front L/R immediately when near outer walls/corners so avoid steering never lags 3 frames
      const nearWallOrEdge = proj.distanceFromCenter > 3.2 || this._cachedDistC < 5.5;
      this._whiskerTick = (this._whiskerTick + 1) % 3;
      if (nearWallOrEdge || this._whiskerTick === 0) {
        const angL = this.physics.yaw + 0.38;
        this._whiskerDir.set(Math.sin(angL), 0, Math.cos(angL));
        const hitL = this.track.probeWall(this._whiskerOrigin, this._whiskerDir, probeLen);
        this._cachedDistL = hitL ? hitL.distance : Infinity;

        const angR = this.physics.yaw - 0.38;
        this._whiskerDir.set(Math.sin(angR), 0, Math.cos(angR));
        const hitR = this.track.probeWall(this._whiskerOrigin, this._whiskerDir, probeLen);
        this._cachedDistR = hitR ? hitR.distance : Infinity;
      }
      if (this._whiskerTick === 1) {
        const angWL = this.physics.yaw + 0.88;
        this._whiskerDir.set(Math.sin(angWL), 0, Math.cos(angWL));
        const hitWL = this.track.probeWall(this._whiskerOrigin, this._whiskerDir, wideLen);
        this._cachedDistWL = hitWL ? hitWL.distance : Infinity;

        const angWR = this.physics.yaw - 0.88;
        this._whiskerDir.set(Math.sin(angWR), 0, Math.cos(angWR));
        const hitWR = this.track.probeWall(this._whiskerOrigin, this._whiskerDir, wideLen);
        this._cachedDistWR = hitWR ? hitWR.distance : Infinity;
      } else if (nearWallOrEdge || this._whiskerTick === 2) {
        this._whiskerDir.set(fx, 0, fz);
        const hitC = this.track.probeWall(this._whiskerOrigin, this._whiskerDir, centerLen);
        this._cachedDistC = hitC ? hitC.distance : Infinity;
      }

      if (this._cachedDistL < probeLen) wallAvoidSteer -= (1 - this._cachedDistL / probeLen) * 0.82;
      if (this._cachedDistR < probeLen) wallAvoidSteer += (1 - this._cachedDistR / probeLen) * 0.82;
      if (this._cachedDistWL < wideLen) wallAvoidSteer -= (1 - this._cachedDistWL / wideLen) * 0.55;
      if (this._cachedDistWR < wideLen) wallAvoidSteer += (1 - this._cachedDistWR / wideLen) * 0.55;

      if (this._cachedDistC < 3.4) {
        centerWallClose = true;
        const dLeftOpen = Number.isFinite(this._cachedDistL) ? this._cachedDistL : probeLen;
        const dRightOpen = Number.isFinite(this._cachedDistR) ? this._cachedDistR : probeLen;
        const awayDir = dLeftOpen >= dRightOpen ? 1 : -1; // +1 = steer Left, -1 = steer Right
        wallAvoidSteer += awayDir * (1 - this._cachedDistC / 3.4) * 0.95;
        if (this._cachedDistC < 2.35 && fwdSpd < 2.4 && this.reverseAvoidCooldown <= 0 && this.reverseAvoidTimer <= 0) {
          this.reverseAvoidSide = awayDir >= 0 ? -1 : 1; // positive = want nose right, negative = want nose left
          this.reverseAvoidTimer = 0.72;
          this.reverseAvoidCooldown = 1.4;
        }
      }
    }

    this.smoothWallSteer = THREE.MathUtils.lerp(this.smoothWallSteer || 0, wallAvoidSteer, 1 - Math.exp(-12.5 * dt));
    const rawSteer = THREE.MathUtils.clamp((yawDiff - this.physics.angularVel * 0.14) / 0.38 + this.smoothWallSteer, -1, 1);
    const steerRate = Math.abs(yawDiff) > 0.25 || this.avoidHoldTimer > 0 || centerWallClose ? 14.5 : 9.5;
    this.smoothAiSteer = THREE.MathUtils.lerp(this.smoothAiSteer || 0, rawSteer, 1 - Math.exp(-steerRate * dt));
    let steer = this.smoothAiSteer;

    this.smoothCornerSpeed = this.smoothCornerSpeed === null
      ? cornerSpeed
      : THREE.MathUtils.lerp(this.smoothCornerSpeed, cornerSpeed, 1 - Math.exp(-6.5 * dt));
    const inBlockerCone = hasBypassTarget && closestBlkD < 5.0 && Math.abs(closestBlkLatRel) < closestBlkHalfSpan + selfHalfW + 0.35;
    const gapLimit = closestBlk && inBlockerCone && closestBlkD < 6.2 && Math.abs(closestBlkLatRel) < closestBlkHalfSpan + selfHalfW + 0.10
      ? Math.max(0, closestBlkSpd + (closestBlkD - 3.9) * 1.8)
      : Infinity;
    const targetCruiseSpd = Math.min(
      inBlockerCone
        ? Math.min(this.smoothCornerSpeed, Math.max(16.5 * this.paceFactor * mapSpeedScale, this.smoothCornerSpeed * 0.85))
        : this.smoothCornerSpeed,
      gapLimit
    );
    const overspeed = fwdSpd - targetCruiseSpd;
    let throttleAmount = 0;
    let brakeAmount = 0;
    const handbrake = false;

    if (this.reverseAvoidTimer > 0) {
      this.reverseAvoidTimer = Math.max(0, this.reverseAvoidTimer - dt);
      if (this.reverseAvoidTimer > 0.36) {
        // Reverse briefly with real-car steering to swing nose toward open passing lane
        brakeAmount = 1.0;
        throttleAmount = 0;
        steer = this.reverseAvoidSide * 0.96;
      } else {
        // Drive briskly out into the clear lane around the blocker
        throttleAmount = 1.0;
        steer = THREE.MathUtils.clamp(yawDiff / 0.28, -1, 1);
      }
    } else if (Math.abs(yawDiff) > 1.85 && fwdSpd < 4.5) {
      // Back out cleanly while pivoting hood toward target track heading
      const wantNoseRight = yawDiff < 0 ? 1 : -1;
      brakeAmount = 1.0;
      throttleAmount = 0;
      steer = wantNoseRight * 0.92;
    } else if (overspeed > 2.4 && !hasBypassTarget) {
      brakeAmount = THREE.MathUtils.clamp((overspeed - 2.4) / 5.8, 0, 1.0);
    } else if (overspeed > 4.2 && inBlockerCone) {
      // Gentle progressive slow while steering around instead of abrupt full brake slams
      throttleAmount = 0.22;
      brakeAmount = THREE.MathUtils.clamp((overspeed - 4.2) / 5.0, 0, 0.45);
    } else if (fwdSpd < targetCruiseSpd - 0.2) {
      throttleAmount = THREE.MathUtils.clamp((targetCruiseSpd - fwdSpd) / 4.2 + 0.14, 0.12, 1.0);
    } else {
      // Smooth coast deadband prevents brake-on/brake-off pitch chatter
      throttleAmount = hasBypassTarget ? 0.55 : 0;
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

    const recoverOntoTrack = () => {
      this.stuckTimer = 0;
      this.barrierTrapTimer = 0;
      this.noProgressTimer = 0;
      this.reverseAvoidTimer = 0;
      const rProj = this.trackProgress.project(this.position, this.hintIndex);
      const recYaw = Math.atan2(rProj.tangent.x, rProj.tangent.z);
      const rRx = -rProj.tangent.z;
      const rRz = rProj.tangent.x;
      const escapeSide = this.avoidLatTarget !== null
        ? (this.avoidLatTarget >= selfCenterLat ? 1 : -1)
        : (selfCenterLat >= 0 ? -1 : 1);
      const escapeLat = THREE.MathUtils.clamp(escapeSide * 3.0, -safeHalf + 0.8, safeHalf - 0.8);
      const recPos = this._recPos.copy(rProj.point);
      recPos.x += rRx * escapeLat + rProj.tangent.x * 2.5;
      recPos.z += rRz * escapeLat + rProj.tangent.z * 2.5;
      this.physics.resetToPose(recPos, recYaw);
      this.physics.velocity.set(Math.sin(recYaw) * 8, 0, Math.cos(recYaw) * 8);
      this._progAnchor = this.totalProgress;
    };

    // Detect if the bot got bounced/pushed outside a guardrail (wall sits directly between bot & centerline)
    if (proj.distanceFromCenter > 4.2 && (moveSpd < 4.5 || proj.distanceFromCenter > safeHalf + 1.2) && this.track?.probeWall) {
      const toCenterX = proj.point.x - this.position.x;
      const toCenterZ = proj.point.z - this.position.z;
      const toCenterDist = Math.hypot(toCenterX, toCenterZ);
      if (toCenterDist > 2.0) {
        this._whiskerOrigin.set(this.position.x, this.position.y + 0.52, this.position.z);
        this._whiskerDir.set(toCenterX / toCenterDist, 0, toCenterZ / toCenterDist);
        const trapHit = this.track.probeWall(this._whiskerOrigin, this._whiskerDir, toCenterDist - 0.5);
        if (trapHit && trapHit.face && Math.abs(trapHit.face.normal.y) < 0.6) {
          this.barrierTrapTimer += dt;
        } else {
          this.barrierTrapTimer = 0;
        }
      } else {
        this.barrierTrapTimer = 0;
      }
    } else {
      this.barrierTrapTimer = 0;
    }

    // Track meaningful forward progress so sliding endlessly along an outer fence still rescues cleanly
    if (Math.abs(this.totalProgress - this._progAnchor) > 0.008) {
      this._progAnchor = this.totalProgress;
      this.noProgressTimer = 0;
    } else if (Math.abs(this.physics.flipRoll) < 0.8 && this.physics.airHeight < 0.4) {
      this.noProgressTimer += dt;
    }

    // Try reversing briefly if pinned before advancing laterally around roadblock
    if (this.barrierTrapTimer > 0.75 || this.noProgressTimer > 3.6) {
      recoverOntoTrack();
    } else if (moveSpd < 1.5 && Math.abs(this.physics.flipRoll) < 0.8) {
      this.stuckTimer += dt;
      if (this.stuckTimer > 0.95 && this.stuckTimer < 1.25 && this.reverseAvoidTimer <= 0) {
        this.reverseAvoidSide = this.avoidLatTarget !== null
          ? (this.avoidLatTarget >= selfCenterLat ? 1 : -1)
          : (selfCenterLat >= 0 ? -1 : 1);
        this.reverseAvoidTimer = 0.78;
      } else if (this.stuckTimer > 2.55) {
        recoverOntoTrack();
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
      continuousFlame,
      track: this.track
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
