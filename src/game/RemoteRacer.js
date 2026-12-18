import * as THREE from 'three';
import { getCarMeta } from '../data/carCatalog.js';
import { createCarInstance } from './CarModel.js';
import { createRacerGirlInstance } from './RacerGirl.js';

function lerpAngle(a, b, t) {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function createNameTagSprite(name, colorHex = 0x38bdf8) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 64);

  const label = String(name || 'RACER').slice(0, 16);
  ctx.font = 'bold 26px Fredoka, Inter, sans-serif';
  const textW = Math.min(220, ctx.measureText(label).width);
  const pillW = Math.max(88, textW + 28);
  const px = (256 - pillW) * 0.5;

  ctx.fillStyle = 'rgba(10, 28, 72, 0.82)';
  ctx.beginPath();
  ctx.roundRect(px, 10, pillW, 42, 21);
  ctx.fill();

  const cssCol = '#' + new THREE.Color(colorHex).getHexString();
  ctx.lineWidth = 3;
  ctx.strokeStyle = cssCol;
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 128, 32);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: true,
    depthWrite: false
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(2.4, 0.6, 1);
  sprite.position.set(0, 2.25, 0);
  return { sprite, tex, mat };
}

export class RemoteRacer {
  constructor({
    id,
    name,
    carId = 'cartoon_sports',
    characterId = 'racer_girl',
    liveryColor = 0x2563eb,
    gridSlot = 0,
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
    this.scene = scene;
    this.track = track;
    this.trackProgress = trackProgress;
    this.onBump = onBump;

    this.physics = {
      carProfile: getCarMeta(carId).physics
    };

    this.car = createCarInstance({
      carId,
      liveryColor,
      isPlayer: false
    });
    this.scene.add(this.car.root);

    this.girl = createRacerGirlInstance({
      carModel: this.car,
      characterId,
      liveryColor,
      isPlayer: false,
      phaseOffset: 0.6 + gridSlot * 1.15
    });

    this._tag = createNameTagSprite(this.name, liveryColor);
    this.car.root.add(this._tag.sprite);

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.targetPos = new THREE.Vector3();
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
    this._prevFrozen = false;
    this._prevDestroyed = false;
    this._prevSpeed = 0;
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
    this.targetPos.copy(this.position);
    this.velocity.set(0, 0, 0);
    this.yaw = pose.yaw;
    this.targetYaw = pose.yaw;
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
    this._prevFrozen = false;
    this._prevDestroyed = false;

    this.girl?.resetEjection?.();
    this.car.setDamage?.(0);
    this.car.setWrecked?.(false);
    this.car.setFrozen?.(false);
    this.car.root.position.copy(this.position);
    this.car.root.rotation.set(0, this.yaw, 0);
  }

  syncLobbyAppearance({ carId, characterId, name, gridSlot, liveryColor }) {
    if (gridSlot !== undefined) this.gridSlot = gridSlot;
    if (liveryColor !== undefined) this.liveryColor = liveryColor;
    if (name && name !== this.name) {
      this.name = name;
      this.car.root.remove(this._tag.sprite);
      this._tag.tex.dispose();
      this._tag.mat.dispose();
      this._tag = createNameTagSprite(this.name, this.liveryColor);
      this.car.root.add(this._tag.sprite);
    }

    const needNewCar = carId && carId !== this.carId;
    const needNewGirl = characterId && characterId !== this.characterId;
    if (needNewCar) {
      this.carId = carId;
      this.physics.carProfile = getCarMeta(carId).physics;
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
      this.characterId = characterId || this.characterId;
      this.girl = createRacerGirlInstance({
        carModel: this.car,
        characterId: this.characterId,
        liveryColor: this.liveryColor,
        isPlayer: false,
        phaseOffset: 0.6 + this.gridSlot * 1.15
      });
    } else if (needNewGirl) {
      this.characterId = characterId;
      this.girl?.destroy?.();
      this.girl = createRacerGirlInstance({
        carModel: this.car,
        characterId: this.characterId,
        liveryColor: this.liveryColor,
        isPlayer: false,
        phaseOffset: 0.6 + this.gridSlot * 1.15
      });
    }
  }

  applySnapshot(pkt) {
    if (!pkt) return;
    if (Array.isArray(pkt.pos)) {
      this.targetPos.set(pkt.pos[0], pkt.pos[1], pkt.pos[2]);
      if (!this.hasSnapshot) {
        this.position.copy(this.targetPos);
      }
    }
    if (Array.isArray(pkt.vel)) {
      this.velocity.set(pkt.vel[0], pkt.vel[1], pkt.vel[2]);
    }
    if (typeof pkt.yaw === 'number') {
      this.targetYaw = pkt.yaw;
      if (!this.hasSnapshot) this.yaw = pkt.yaw;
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
    if (typeof pkt.dmg === 'number') this.damage = pkt.dmg;
    if (pkt.frz !== undefined) this.frozen = Boolean(pkt.frz);
    if (pkt.des !== undefined) this.destroyed = Boolean(pkt.des);
    if (typeof pkt.lap === 'number') this.lap = pkt.lap;
    if (typeof pkt.prog === 'number') this.progress = pkt.prog;
    if (typeof pkt.tProg === 'number') this.totalProgress = pkt.tProg;
    if (pkt.fin !== undefined) this.finished = Boolean(pkt.fin);
    if (typeof pkt.finMs === 'number') this.finishTimeMs = pkt.finMs;
    this.onFootState = pkt.foot || null;

    this.lastSnapshotAge = 0;
    this.hasSnapshot = true;
  }

  applyImpact(dirX, dirZ, strength, hitSpeed = 10) {
    if (this.finished) return;
    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len;
    const nz = dirZ / len;
    this.velocity.x += nx * strength * 0.45;
    this.velocity.z += nz * strength * 0.45;
    this.onBump?.(this.id, nx, nz, strength, hitSpeed);
  }

  freeze(duration = 4.5) {
    if (this.finished || this.destroyed) return false;
    this.frozen = true;
    this.car.setFrozen?.(true);
    return true;
  }

  destroy() {
    if (this.finished || this.destroyed) return false;
    this.frozen = false;
    this.destroyed = true;
    this.car.setFrozen?.(false);
    this.car.setWrecked?.(true);
    return true;
  }

  step(dt, raceStarted, _totalLaps = 3, _raceTimeMs = 0, _allBots = null, particles = null) {
    this.lastSnapshotAge += dt;

    if (this.hasSnapshot && raceStarted) {
      // Gentle dead reckoning between 25Hz packets (clamped to avoid overshoot)
      const extrap = Math.min(dt, Math.max(0, 0.14 - this.lastSnapshotAge));
      if (extrap > 0) {
        this.targetPos.x += this.velocity.x * extrap;
        this.targetPos.z += this.velocity.z * extrap;
      }

      const distSq = this.position.distanceToSquared(this.targetPos);
      if (distSq > 64) {
        this.position.copy(this.targetPos);
        this.yaw = this.targetYaw;
      } else {
        const posBlend = 1 - Math.exp(-15 * dt);
        const rotBlend = 1 - Math.exp(-16 * dt);
        this.position.lerp(this.targetPos, posBlend);
        this.yaw = lerpAngle(this.yaw, this.targetYaw, rotBlend);
      }
      this.steerAngle = THREE.MathUtils.lerp(this.steerAngle, this.targetSteer, 1 - Math.exp(-14 * dt));
    }

    // Apply replicated frozen / wrecked / damage visual states
    if (this.frozen !== this._prevFrozen) {
      this._prevFrozen = this.frozen;
      this.car.setFrozen?.(this.frozen);
    }
    if (this.destroyed !== this._prevDestroyed) {
      this._prevDestroyed = this.destroyed;
      this.car.setWrecked?.(this.destroyed, particles, this.velocity, this.position.y);
    }
    if (Math.abs(this.damage - this._prevDmg) >= 0.03 || (this.damage === 0 && this._prevDmg !== 0)) {
      this._prevDmg = this.damage;
      this.car.setDamage?.(this.damage, particles, this.velocity, this.position.y);
    }

    this.longAccel = THREE.MathUtils.clamp((this.speed - this._prevSpeed) / Math.max(0.006, dt), -20, 20);
    this._prevSpeed = this.speed;

    this.car.root.position.copy(this.position);
    this.car.root.rotation.set(0, this.yaw, 0);
    this.car.updateVisuals({
      dt,
      speed: this.speed,
      steerAngle: this.steerAngle,
      pitch: this.pitch,
      roll: this.roll,
      flipPitch: this.flipPitch,
      flipRoll: this.flipRoll,
      airHeight: this.airHeight,
      braking: this.braking,
      continuousFlame: this.boosting ? 0.92 : 0
    });

    if (particles && this.airHeight < 0.15 && Math.abs(this.speed) > 8 && (this.boosting || Math.abs(this.steerAngle) > 0.28)) {
      this._tireFxAccum += dt;
      if (this._tireFxAccum >= 0.055) {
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

  updateGirl({ dt = 0.016, mode = 'outside', walkProgress = 0 } = {}) {
    if (!this.girl) return;
    this.girl.setState({
      dt,
      mode,
      walkProgress,
      steerAngle: this.steerAngle,
      accelLong: this.longAccel,
      lateralG: 0,
      curbRumble: 0,
      bumpShock: 0,
      flipRoll: this.flipRoll,
      flipPitch: this.flipPitch,
      airHeight: this.airHeight
    });
  }

  destroyInstance() {
    this.girl?.destroy?.();
    if (this._tag) {
      this.car.root.remove(this._tag.sprite);
      this._tag.tex.dispose();
      this._tag.mat.dispose();
    }
    this.scene.remove(this.car.root);
  }
}
