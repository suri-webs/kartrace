import * as THREE from 'three';
import { getCarMeta } from '../data/carCatalog.js';
import { createCarInstance, isCarModelLoaded, preloadCarModel } from './CarModel.js';
import { createRacerGirlInstance, isRacerGirlLoaded, preloadRacerGirl } from './RacerGirl.js';
import { createCarNameTag } from './NameTagSprite.js';

function lerpAngle(a, b, t) {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export class RemoteRacer {
  constructor({
    id,
    name,
    carId = 'cartoon_sports',
    characterId = 'racer_girl',
    liveryColor = 0x2563eb,
    gridSlot = 0,
    paceFactor = 1.0,
    laneOffset = 0,
    scene,
    track,
    trackProgress,
    onBump = null
  }) {
    this.id = id;
    this.name = name || 'Racer';
    this.isRemote = true;
    this.carId = carId;
    this.characterId = characterId;
    this.liveryColor = liveryColor;
    this.gridSlot = gridSlot;
    this.paceFactor = paceFactor;
    this.laneOffset = laneOffset;
    this.scene = scene;
    this.track = track;
    this.trackProgress = trackProgress;
    this.onBump = onBump;

    this.physics = {
      carProfile: getCarMeta(carId).physics
    };

    const initCarId = isCarModelLoaded(carId) ? carId : 'cartoon_sports';
    const initCharId = isRacerGirlLoaded(characterId) ? characterId : 'racer_girl';
    this.car = createCarInstance({
      carId: initCarId,
      liveryColor,
      isPlayer: false
    });
    this.scene.add(this.car.root);

    this.girl = createRacerGirlInstance({
      carModel: this.car,
      characterId: initCharId,
      liveryColor,
      isPlayer: false,
      phaseOffset: 0.6 + (Number(gridSlot) || 0) * 1.15
    });
    this._destroyed = false;
    if (initCarId !== carId || initCharId !== characterId) {
      Promise.all([
        initCarId !== carId ? preloadCarModel(carId).catch(() => null) : null,
        initCharId !== characterId ? preloadRacerGirl(characterId).catch(() => null) : null
      ]).then(() => {
        if (!this._destroyed && this.carId === carId && this.characterId === characterId) {
          this.syncLobbyAppearance({ carId, characterId, forceRebuild: true });
        }
      });
    }

    this._tag = createCarNameTag({
      name: this.name,
      slotIndex: Number(gridSlot) || 0,
      health: 1,
      carModel: this.car,
      carId: this.carId
    });
    this.car.root.add(this._tag.sprite);
    this.isMicOn = false;
    this._nightLights = false;
    this.isSpeaking = false;

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.serverPos = new THREE.Vector3();
    this.serverVel = new THREE.Vector3();
    this._predPos = new THREE.Vector3();
    this._bumpOffset = new THREE.Vector3();
    this._blastVel = new THREE.Vector3();

    this.yaw = 0;
    this.targetYaw = 0;
    this.steerAngle = 0;
    this.targetSteer = 0;
    this.speed = 0;
    this.pitch = 0;
    this.roll = 0;
    this.flipPitch = 0;
    this.flipRoll = 0;
    this.airHeight = 0;
    this.braking = false;
    this.boosting = false;
    this.damage = 0;
    this.destroyed = false;
    this.frozen = false;
    this.finished = false;
    this.finishTimeMs = 0;
    this.lap = 1;
    this.progress = 0;
    this.totalProgress = -1;
    this.onFootState = null;

    this.longAccel = 0;
    this.lateralG = 0;
    this.lastSnapshotAge = 0;
    this.hasSnapshot = false;
    this._prevDmg = 0;
    this._serverDmg = 0;
    this._impactDmgBoost = 0;
    this._snapInterval = 0.05;
    this._prevFrozen = false;
    this._prevDestroyed = false;
    this._prevYaw = 0;
    this._prevSpeed = 0;
    this._lastHitDirX = 0;
    this._lastHitDirZ = 1;
    this._lastParticles = null;
    this._lastBumpEmitMs = 0;
    this._localDmgCooldown = 0;
    this._localAirY = 0;
    this._localAirVelY = 0;
    this._localRoll = 0;
    this._localRollVel = 0;
    this._localPitch = 0;
    this._localPitchVel = 0;
    this._ejectedThisWreck = false;
    this._wreckRecoveredAge = 0;
    this._hoodWorldPos = new THREE.Vector3();
    this._rearContacts = [new THREE.Vector3(), new THREE.Vector3()];
    this._tireFxAccum = 0;

    this.resetToGrid();
  }

  resetToGrid() {
    const pose = this.trackProgress.getGridPose(this.gridSlot);
    let groundY = pose.pos.y;
    const g = this.track?.sampleGround?.(pose.pos.x, pose.pos.y + 3, pose.pos.z);
    if (g && g.y >= pose.pos.y - 3) groundY = g.y;

    this.position.set(pose.pos.x, groundY, pose.pos.z);
    this.serverPos.copy(this.position);
    this.serverVel.set(0, 0, 0);
    this._bumpOffset.set(0, 0, 0);
    this.velocity.set(0, 0, 0);
    this.yaw = pose.yaw;
    this.targetYaw = pose.yaw;
    this._prevYaw = pose.yaw;
    this.steerAngle = 0;
    this.targetSteer = 0;
    this.speed = 0;
    this.pitch = 0;
    this.roll = 0;
    this.flipPitch = 0;
    this.flipRoll = 0;
    this.airHeight = 0;
    this.damage = 0;
    this.destroyed = false;
    this.frozen = false;
    this.finished = false;
    this.finishTimeMs = 0;
    this.lap = 1;
    this.progress = 0;
    this.totalProgress = -1;
    this.hasSnapshot = false;
    this.onFootState = null;
    this._prevDmg = 0;
    this._serverDmg = 0;
    this._impactDmgBoost = 0;
    this._snapInterval = 0.05;
    this._prevFrozen = false;
    this._prevDestroyed = false;
    this._localDmgCooldown = 0;
    this._localAirY = 0;
    this._localAirVelY = 0;
    this._localRoll = 0;
    this._localRollVel = 0;
    this._localPitch = 0;
    this._localPitchVel = 0;
    this._ejectedThisWreck = false;
    this._wreckRecoveredAge = 0;

    this.girl?.resetEjection?.();
    this.car.setDamage?.(0);
    this.car.setWrecked?.(false);
    this.car.setFrozen?.(false);
    this.car.root.position.copy(this.position);
    this.car.root.rotation.set(0, this.yaw, 0);
  }

  setVoiceState({ isMicOn = false, isSpeaking = false } = {}) {
    this.isMicOn = Boolean(isMicOn);
    this.isSpeaking = Boolean(isSpeaking);
    this._tag?.update({
      name: this.name,
      slotIndex: Number(this.gridSlot) || 0,
      health: this.destroyed ? 0 : Math.max(0, 1 - (this.damage || 0)),
      isMicOn: this.isMicOn,
      isSpeaking: this.isSpeaking
    });
  }

  syncLobbyAppearance({ carId, characterId, name, gridSlot, liveryColor, forceRebuild = false }) {
    if (this._destroyed) return;
    if (gridSlot !== undefined) this.gridSlot = gridSlot;
    if (liveryColor !== undefined) this.liveryColor = liveryColor;
    if (name) this.name = name;
    this._tag?.update({
      name: this.name,
      slotIndex: Number(this.gridSlot) || 0,
      health: this.destroyed ? 0 : Math.max(0, 1 - (this.damage || 0)),
      isMicOn: this.isMicOn,
      isSpeaking: this.isSpeaking
    });

    const targetCarId = carId || this.carId;
    const targetCharId = characterId || this.characterId;
    if (targetCarId && !isCarModelLoaded(targetCarId)) {
      this.carId = targetCarId;
      preloadCarModel(targetCarId).then(() => {
        if (!this._destroyed && this.carId === targetCarId) {
          this.syncLobbyAppearance({ carId: targetCarId, characterId: this.characterId, forceRebuild: true });
        }
      }).catch(() => { });
      return;
    }
    if (targetCharId && !isRacerGirlLoaded(targetCharId)) {
      this.characterId = targetCharId;
      preloadRacerGirl(targetCharId).then(() => {
        if (!this._destroyed && this.characterId === targetCharId) {
          this.syncLobbyAppearance({ carId: this.carId, characterId: targetCharId, forceRebuild: true });
        }
      }).catch(() => { });
      return;
    }

    const needNewCar = Boolean(forceRebuild) || (carId && carId !== this.carId);
    const needNewGirl = Boolean(forceRebuild) || (characterId && characterId !== this.characterId);
    if (needNewCar) {
      this.carId = targetCarId;
      this.physics.carProfile = getCarMeta(targetCarId).physics;
      this.girl?.destroy?.();
      this.car.root.remove(this._tag.sprite);
      this.scene.remove(this.car.root);
      this.car = createCarInstance({
        carId: this.carId,
        liveryColor: this.liveryColor,
        isPlayer: false
      });
      this.scene.add(this.car.root);
      this.car.root.add(this._tag.sprite);
      this._tag.setCarModel?.(this.car, this.carId);
      if (this._nightLights) this.car.setNightLights?.(true);
      this.characterId = targetCharId;
      this.girl = createRacerGirlInstance({
        carModel: this.car,
        characterId: this.characterId,
        liveryColor: this.liveryColor,
        isPlayer: false,
        phaseOffset: 0.6 + (Number(this.gridSlot) || 0) * 1.15
      });
    } else if (needNewGirl) {
      this.characterId = targetCharId;
      this.girl?.destroy?.();
      this.girl = createRacerGirlInstance({
        carModel: this.car,
        characterId: this.characterId,
        liveryColor: this.liveryColor,
        isPlayer: false,
        phaseOffset: 0.6 + (Number(this.gridSlot) || 0) * 1.15
      });
    }
  }

  applySnapshot(pkt) {
    if (!pkt) return;
    if (Array.isArray(pkt.pos)) {
      this.serverPos.set(pkt.pos[0], pkt.pos[1], pkt.pos[2]);
      if (!this.hasSnapshot) {
        this.position.copy(this.serverPos);
      }
    }
    if (Array.isArray(pkt.vel)) {
      this.serverVel.set(pkt.vel[0], pkt.vel[1], pkt.vel[2]);
      this.velocity.copy(this.serverVel);
    }
    if (typeof pkt.yaw === 'number') {
      this.targetYaw = pkt.yaw;
      if (!this.hasSnapshot) {
        this.yaw = pkt.yaw;
        this._prevYaw = pkt.yaw;
      }
    }
    if (typeof pkt.steer === 'number') this.targetSteer = pkt.steer;
    if (typeof pkt.spd === 'number') this.speed = pkt.spd;
    if (typeof pkt.pitch === 'number') this.pitch = pkt.pitch;
    if (typeof pkt.roll === 'number') this.roll = pkt.roll;
    if (typeof pkt.fPitch === 'number') this.flipPitch = pkt.fPitch;
    if (typeof pkt.fRoll === 'number') this.flipRoll = pkt.fRoll;
    if (typeof pkt.air === 'number') this.airHeight = pkt.air;
    if (pkt.brk !== undefined) this.braking = Boolean(pkt.brk);
    if (pkt.bst !== undefined) this.boosting = Boolean(pkt.bst);
    if (typeof pkt.dmg === 'number') {
      this._serverDmg = pkt.dmg;
      this.damage = Math.max(this._serverDmg, this._impactDmgBoost);
    }
    if (pkt.frz !== undefined) this.frozen = Boolean(pkt.frz);
    if (pkt.des !== undefined) this.destroyed = Boolean(pkt.des);
    if (typeof pkt.lap === 'number') this.lap = pkt.lap;
    if (typeof pkt.prog === 'number') this.progress = pkt.prog;
    if (typeof pkt.tProg === 'number') this.totalProgress = pkt.tProg;
    if (pkt.fin !== undefined) this.finished = Boolean(pkt.fin);
    if (this.finished) {
      this._serverDmg = 0;
      this._impactDmgBoost = 0;
      this.damage = 0;
      this.frozen = false;
      this.destroyed = false;
    }
    if (typeof pkt.finMs === 'number') this.finishTimeMs = pkt.finMs;
    this.onFootState = pkt.foot || null;

    if (this.hasSnapshot && this.lastSnapshotAge > 0.008 && this.lastSnapshotAge < 0.25) {
      this._snapInterval = THREE.MathUtils.lerp(this._snapInterval, this.lastSnapshotAge, 0.35);
    }
    this.lastSnapshotAge = 0;
    this.hasSnapshot = true;
  }

  _triggerLocalWreckAndEjection(particles = null) {
    const pSys = particles || this._lastParticles;
    const spd = Math.hypot(this.velocity.x, this.velocity.z);
    if (spd < 4.5) {
      this._blastVel.set(
        (this._lastHitDirX || 0) * 6.5 + Math.sin(this.yaw) * 3.5,
        5.0,
        (this._lastHitDirZ || 1) * 6.5 + Math.cos(this.yaw) * 3.5
      );
    } else {
      this._blastVel.copy(this.velocity);
      this._blastVel.y = Math.max(4.0, this._blastVel.y);
    }

    this.damage = 1.0;
    this._prevDmg = 1.0;
    this.car.setWrecked?.(true, pSys, this._blastVel, this.position.y);
    if (pSys?.spawnDebris) {
      pSys.spawnDebris(this.position, 10, 8.0, [0xe0f2fe, 0x93c5fd, 0xffffff, 0x1e293b], {
        scaleMin: 0.25,
        scaleMax: 0.55,
        upMin: 2.4,
        upMax: 6.0,
        groundY: this.position.y
      });
    }
    if (!this._ejectedThisWreck && !this.onFootState && this.car.root.parent && this.girl?.triggerEjection) {
      this._ejectedThisWreck = true;
      this.girl.triggerEjection({
        worldScene: this.car.root.parent,
        track: this.track,
        trackProgress: this.trackProgress,
        dirX: this._lastHitDirX,
        dirZ: this._lastHitDirZ,
        carVel: this.velocity,
        duration: 3.1
      });
    }
  }

  applyImpact(dirX, dirZ, strength, hitSpeed = 10, particles = null) {
    if (this.finished) return;
    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len;
    const nz = dirZ / len;
    this._lastHitDirX = nx;
    this._lastHitDirZ = nz;

    const pSys = particles || this._lastParticles;
    // Strong immediate tactile push + impulse so colliding with a remote player matches solid car impact
    const kickDist = Math.min(0.95, 0.24 + strength * 0.045);
    this._bumpOffset.x = THREE.MathUtils.clamp(this._bumpOffset.x + nx * kickDist, -3.2, 3.2);
    this._bumpOffset.z = THREE.MathUtils.clamp(this._bumpOffset.z + nz * kickDist, -3.2, 3.2);
    this.velocity.x += nx * strength * 0.72;
    this.velocity.z += nz * strength * 0.72;

    if (hitSpeed >= 6.5 && this._localDmgCooldown <= 0) {
      const nextDmg = Math.min(1.0, this.damage + Math.min(0.32, hitSpeed / 48));
      if (this.damage < 0.45 && nextDmg >= 0.45 && pSys?.spawnDebris) {
        pSys.spawnDebris(this.position, 8, 7.0, [0xe0f2fe, 0x93c5fd, 0xffffff], {
          scaleMin: 0.22,
          scaleMax: 0.48,
          upMin: 2.0,
          upMax: 5.0
        });
      }
      this.damage = nextDmg;
      this._impactDmgBoost = nextDmg;
      this._localDmgCooldown = 0.34;
      this.car.setDamage?.(this.damage, pSys, this.velocity, this.position.y);
      this._prevDmg = this.damage;
      if (this.damage >= 0.88 && !this.destroyed) {
        this.destroyed = true;
        this._prevDestroyed = true;
        this._triggerLocalWreckAndEjection(pSys);
      }
    }

    if (hitSpeed >= 6.5 && this.airHeight + this._localAirY < 0.25) {
      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      const rx = fz;
      const rz = -fx;
      const fwdDot = nx * fx + nz * fz;
      const sideSign = (nx * rx + nz * rz) >= 0 ? 1 : -1;
      const sev = THREE.MathUtils.clamp((hitSpeed - 6.5) / 32, 0.2, 1.0);
      this._localAirVelY = Math.max(this._localAirVelY, 1.4 + sev * 2.6);
      if (Math.abs(fwdDot) > 0.65) {
        this._localPitchVel += (fwdDot > 0 ? 1 : -1) * (2.2 + sev * 2.8);
        this._localRollVel += sideSign * (1.2 + sev * 1.8);
      } else {
        this._localRollVel += sideSign * (2.6 + sev * 3.4);
      }
    }

    const nowMs = performance.now();
    if (nowMs - this._lastBumpEmitMs >= 85) {
      this._lastBumpEmitMs = nowMs;
      this.onBump?.(this.id, nx, nz, strength, hitSpeed);
    }
  }

  freeze(duration = 3.0) {
    if (this.finished || this.destroyed) return false;
    this.frozen = true;
    this._prevFrozen = true;
    this.car.setFrozen?.(true);
    return true;
  }

  destroy(dirX = 0, dirZ = 1, _weaponId = 'rocket', particles = null) {
    if (this.finished || this.destroyed) return false;
    const len = Math.hypot(dirX, dirZ) || 1;
    this._lastHitDirX = dirX / len;
    this._lastHitDirZ = dirZ / len;
    this.frozen = false;
    this._prevFrozen = false;
    this.destroyed = true;
    this._prevDestroyed = true;
    this.car.setFrozen?.(false);
    this._triggerLocalWreckAndEjection(particles);
    return true;
  }

  step(dt, raceStarted, _totalLaps = 3, _raceTimeMs = 0, _allBots = null, particles = null) {
    this._lastParticles = particles;
    this.lastSnapshotAge += dt;
    if (this._localDmgCooldown > 0) this._localDmgCooldown = Math.max(0, this._localDmgCooldown - dt);

    if (this._impactDmgBoost > 0) {
      this._impactDmgBoost = Math.max(0, this._impactDmgBoost - dt * 0.35);
      this.damage = Math.max(this._serverDmg, this._impactDmgBoost);
    }

    // Smooth decay of tactile collision bump/hop offset
    const bumpDecay = Math.exp(-3.0 * dt);
    this._bumpOffset.multiplyScalar(bumpDecay);
    if (this._localAirY > 0 || this._localAirVelY > 0) {
      this._localAirVelY -= 20.0 * dt;
      this._localAirY = Math.max(0, this._localAirY + this._localAirVelY * dt);
      if (this._localAirY === 0 && this._localAirVelY < 0) this._localAirVelY = 0;
    }
    this._localRoll = THREE.MathUtils.lerp(this._localRoll + this._localRollVel * dt, 0, 1 - Math.exp(-5.5 * dt));
    this._localRollVel *= Math.exp(-4.5 * dt);
    this._localPitch = THREE.MathUtils.lerp(this._localPitch + this._localPitchVel * dt, 0, 1 - Math.exp(-5.5 * dt));
    this._localPitchVel *= Math.exp(-4.5 * dt);

    if (this.hasSnapshot && raceStarted) {
      // Continuous velocity dead-reckoning + smooth error pull avoids rubberband snaps on jittery ping
      const activeAge = Math.min(0.24, this.lastSnapshotAge);
      const velFade = this.lastSnapshotAge > 0.24 ? Math.exp(-(this.lastSnapshotAge - 0.24) * 4.5) : 1.0;
      const lead = Math.min(0.22, activeAge * velFade + Math.min(0.032, this._snapInterval * 0.40));

      this.position.x += this.serverVel.x * velFade * dt;
      this.position.y += this.serverVel.y * velFade * dt;
      this.position.z += this.serverVel.z * velFade * dt;

      this._predPos.set(
        this.serverPos.x + this.serverVel.x * lead + this._bumpOffset.x,
        this.serverPos.y,
        this.serverPos.z + this.serverVel.z * lead + this._bumpOffset.z
      );

      const distSq = this.position.distanceToSquared(this._predPos);
      if (distSq > 225) {
        this.position.copy(this._predPos);
        this.yaw = this.targetYaw;
      } else {
        const posBlend = 1 - Math.exp(-8.5 * dt);
        const rotBlend = 1 - Math.exp(-12.5 * dt);
        this.position.lerp(this._predPos, posBlend);
        this.yaw = lerpAngle(this.yaw, this.targetYaw, rotBlend);
      }
      this.steerAngle = THREE.MathUtils.lerp(this.steerAngle, this.targetSteer, 1 - Math.exp(-14 * dt));
    }

    // Apply replicated frozen / wrecked / damage visual states + part breakoff + driver ejection
    if (this.frozen !== this._prevFrozen) {
      this._prevFrozen = this.frozen;
      this.car.setFrozen?.(this.frozen);
    }
    if (this.destroyed !== this._prevDestroyed) {
      this._prevDestroyed = this.destroyed;
      if (this.destroyed) {
        this._wreckRecoveredAge = 0;
        this._triggerLocalWreckAndEjection(particles);
      } else {
        this._ejectedThisWreck = false;
        this.damage = 0;
        this._prevDmg = 0;
        this.car.setWrecked?.(false);
        this.car.setDamage?.(0);
      }
    }
    if (!this.destroyed && this.girl?.isEjected?.() && !this.onFootState) {
      this._wreckRecoveredAge += dt;
      if (this._wreckRecoveredAge > 3.5) {
        this.girl.resetEjection?.();
        this._wreckRecoveredAge = 0;
      }
    }
    if (Math.abs(this.damage - this._prevDmg) >= 0.03 || (this.damage === 0 && this._prevDmg !== 0)) {
      if (this._prevDmg < 0.45 && this.damage >= 0.45 && particles?.spawnDebris) {
        particles.spawnDebris(this.position, 8, 7.0, [0xe0f2fe, 0x93c5fd, 0xffffff], {
          scaleMin: 0.25,
          scaleMax: 0.50,
          upMin: 2.0,
          upMax: 5.0
        });
      }
      this._prevDmg = this.damage;
      this.car.setDamage?.(this.damage, particles, this.velocity, this.position.y);
    }

    this.longAccel = THREE.MathUtils.clamp((this.speed - this._prevSpeed) / Math.max(0.006, dt), -20, 20);
    this._prevSpeed = this.speed;
    let dYaw = this.yaw - this._prevYaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    this._prevYaw = this.yaw;
    const angVelEst = dYaw / Math.max(0.006, dt);
    this.lateralG = THREE.MathUtils.clamp(angVelEst * Math.abs(this.speed), -20, 20);

    this.car.root.position.copy(this.position);
    this.car.root.rotation.set(0, this.yaw, 0);
    this.car.updateVisuals({
      dt,
      speed: this.speed,
      steerAngle: this.steerAngle,
      pitch: this.pitch,
      roll: this.roll,
      flipPitch: this.flipPitch + this._localPitch,
      flipRoll: this.flipRoll + this._localRoll,
      airHeight: Math.max(this.airHeight, this._localAirY),
      braking: this.braking,
      continuousFlame: this.boosting ? 0.92 : 0,
      track: this.track
    });
    this._tag?.update({
      name: this.name,
      slotIndex: Number(this.gridSlot) || 0,
      health: this.destroyed ? 0 : Math.max(0, 1 - (this.damage || 0)),
      isMicOn: this.isMicOn,
      isSpeaking: this.isSpeaking
    });

    if (particles) {
      if (this.damage >= 0.35 && Math.random() < (this.damage >= 0.80 ? 0.45 : 0.22)) {
        const hoodPos = this.car.getHoodWorldPos ? this.car.getHoodWorldPos(this._hoodWorldPos) : this.position;
        const smokeCol = this.damage >= 0.60 ? 0x222831 : 0xdce4ee;
        particles.emit(hoodPos, smokeCol, 1, 1.3, {
          scaleStart: 0.24,
          scaleEnd: this.damage >= 0.80 ? 1.55 : 1.15,
          upMin: 0.9,
          upMax: 2.3,
          maxLife: 0.72,
          yOffset: 0.04,
          posJitter: 0.2,
          opacity: this.damage >= 0.60 ? 0.72 : 0.48,
          baseVelX: -this.velocity.x * 0.22,
          baseVelZ: -this.velocity.z * 0.22
        });
        if (this.damage >= 0.80 && Math.random() < 0.38 && !this.car?.noExhaustFlame) {
          particles.emitFlames?.(hoodPos, 1, 1.1, {
            colorHex: Math.random() < 0.5 ? 0xff5a1f : 0xffa62b,
            scaleStart: 0.22,
            scaleEnd: 0.76,
            upMin: 1.4,
            upMax: 3.0,
            maxLife: 0.25,
            baseVelX: -this.velocity.x * 0.45,
            baseVelZ: -this.velocity.z * 0.45
          });
        }
      }
      if (this.airHeight < 0.15 && Math.abs(this.speed) > 8 && (this.boosting || Math.abs(this.steerAngle) > 0.28)) {
        this._tireFxAccum += dt;
        if (this._tireFxAccum >= 0.065) {
          this._tireFxAccum = 0;
          this.car.getTireContactPositions?.(this._rearContacts, true);
          for (let i = 0; i < this._rearContacts.length; i++) {
            particles.emit(this._rearContacts[i], 0xe2e8f0, 1, 0.9, {
              scaleStart: 0.22,
              scaleEnd: 1.25,
              upMin: 0.5,
              upMax: 1.5,
              maxLife: 0.45,
              yOffset: 0.06,
              opacity: 0.34
            });
          }
        }
      }
    }
  }

  updateGirl({ dt = 0.016, mode = 'outside', walkProgress = 0 } = {}) {
    if (!this.girl) return;
    if (this.onFootState && this.girl.applyRemoteFootState) {
      this.girl.applyRemoteFootState(dt, this.onFootState, this.car.root.parent);
      return;
    }
    this.girl.setState({
      dt,
      mode,
      walkProgress,
      steerAngle: this.steerAngle,
      accelLong: this.longAccel,
      lateralG: this.lateralG,
      curbRumble: 0,
      bumpShock: Math.min(1, Math.abs(this._localRoll) * 4),
      flipRoll: this.flipRoll + this._localRoll,
      flipPitch: this.flipPitch + this._localPitch,
      airHeight: Math.max(this.airHeight, this._localAirY)
    });
  }

  setNightLights(enabled) {
    this._nightLights = Boolean(enabled);
    this.car?.setNightLights?.(this._nightLights);
  }

  destroyInstance() {
    this._destroyed = true;
    this.girl?.destroy?.();
    this._tag?.dispose?.();
    this.scene.remove(this.car.root);
  }
}
