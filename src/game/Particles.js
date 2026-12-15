import * as THREE from 'three';

let sharedSmokeTex = null;
function getSmokeTexture() {
  if (sharedSmokeTex) return sharedSmokeTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 29);
  g.addColorStop(0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.32, 'rgba(255,255,255,0.68)');
  g.addColorStop(0.68, 'rgba(242,246,252,0.22)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  sharedSmokeTex = new THREE.CanvasTexture(c);
  return sharedSmokeTex;
}

const CONFETTI_PALETTE = [
  0xfacc15, // gold
  0x22d3ee, // cyan
  0xf97316, // orange
  0x4ade80, // green
  0xf43f5e, // pink-red
  0xa855f7, // purple
  0xffffff  // silver-white
];

export class ParticleFX {
  constructor(scene) {
    this.poolSize = 180;
    this.particles = [];
    const tex = getSmokeTexture();

    for (let i = 0; i < this.poolSize; i++) {
      const mat = new THREE.SpriteMaterial({
        map: tex,
        color: 0xe6ebf2,
        transparent: true,
        opacity: 0,
        depthWrite: false
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      scene.add(sprite);
      this.particles.push({
        sprite,
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 1,
        scaleStart: 0.25,
        scaleEnd: 1.0,
        baseOpacity: 0.55,
        gravity: 0
      });
    }
    this.cursor = 0;

    // 3D Instanced Confetti Pool for Winning / Finish Celebration
    this.confettiCount = 180;
    const confettiGeo = new THREE.PlaneGeometry(0.22, 0.12);
    const confettiMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide
    });
    this.confettiMesh = new THREE.InstancedMesh(confettiGeo, confettiMat, this.confettiCount);
    this.confettiMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.confettiMesh.frustumCulled = false;
    this.confettiMesh.visible = false;
    scene.add(this.confettiMesh);

    this.confetti = [];
    const col = new THREE.Color();
    for (let i = 0; i < this.confettiCount; i++) {
      col.setHex(CONFETTI_PALETTE[i % CONFETTI_PALETTE.length]);
      this.confettiMesh.setColorAt(i, col);
      this.confetti.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rotVel: new THREE.Vector3(),
        life: 0,
        maxLife: 3.5,
        phase: Math.random() * Math.PI * 2,
        scale: 0.8 + Math.random() * 0.7
      });
    }
    if (this.confettiMesh.instanceColor) {
      this.confettiMesh.instanceColor.needsUpdate = true;
    }
    this.confettiCursor = 0;
    this._dummy = new THREE.Object3D();
    this._zeroScaleMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  }

  emit(pos, colorHex, count = 2, speedSpread = 1.6, options = null) {
    const scaleStart = options?.scaleStart ?? 0.35;
    const scaleEnd = options?.scaleEnd ?? 1.4;
    const upMin = options?.upMin ?? 0.45;
    const upMax = options?.upMax ?? 1.15;
    const gravity = options?.gravity ?? 0;
    const maxLifeBase = options?.maxLife ?? 0.45;
    const yOffset = options?.yOffset ?? 0.06;
    const posJitter = options?.posJitter ?? 0.45;
    const opacity = options?.opacity ?? 0.52;
    const baseVelX = options?.baseVelX ?? 0;
    const baseVelZ = options?.baseVelZ ?? 0;

    for (let i = 0; i < count; i++) {
      const p = this.particles[this.cursor];
      this.cursor = (this.cursor + 1) % this.poolSize;

      p.life = 0;
      p.maxLife = maxLifeBase + Math.random() * 0.25;
      p.scaleStart = scaleStart;
      p.scaleEnd = scaleEnd;
      p.baseOpacity = opacity;
      p.gravity = gravity;
      p.sprite.position.set(
        pos.x + (Math.random() - 0.5) * posJitter,
        pos.y + yOffset,
        pos.z + (Math.random() - 0.5) * posJitter
      );
      p.vel.set(
        baseVelX + (Math.random() - 0.5) * speedSpread,
        upMin + Math.random() * (upMax - upMin),
        baseVelZ + (Math.random() - 0.5) * speedSpread
      );
      p.sprite.material.color.setHex(colorHex);
      p.sprite.material.opacity = opacity;
      p.sprite.scale.setScalar(scaleStart);
      p.sprite.visible = true;
    }
  }

  /**
   * Launches a celebratory 3D confetti fountain + golden firework glow around originPos.
   */
  launchCelebration(originPos, count = 65) {
    this.confettiMesh.visible = true;
    for (let i = 0; i < count; i++) {
      const c = this.confetti[this.confettiCursor];
      this.confettiCursor = (this.confettiCursor + 1) % this.confettiCount;

      const angle = Math.random() * Math.PI * 2;
      const radialSpeed = 1.8 + Math.random() * 6.5;
      c.active = true;
      c.life = 0;
      c.maxLife = 2.8 + Math.random() * 1.4;
      c.pos.set(
        originPos.x + (Math.random() - 0.5) * 2.4,
        originPos.y + 1.0 + Math.random() * 1.5,
        originPos.z + (Math.random() - 0.5) * 2.4
      );
      c.vel.set(
        Math.cos(angle) * radialSpeed,
        6.5 + Math.random() * 6.5,
        Math.sin(angle) * radialSpeed
      );
      c.rot.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      c.rotVel.set(
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10
      );
    }

    // Add colorful sky firework puffs right above the celebration spot
    const burstPos = new THREE.Vector3(
      originPos.x + (Math.random() - 0.5) * 6,
      originPos.y + 4.5 + Math.random() * 3.5,
      originPos.z + (Math.random() - 0.5) * 6
    );
    const sparkColor = CONFETTI_PALETTE[Math.floor(Math.random() * (CONFETTI_PALETTE.length - 1))];
    this.emit(burstPos, sparkColor, 10, 8.5, {
      scaleStart: 0.45,
      scaleEnd: 1.9,
      upMin: 1.5,
      upMax: 5.5,
      gravity: 6.0,
      maxLife: 0.75,
      yOffset: 0,
      opacity: 0.85
    });
  }

  clearCelebration() {
    for (let i = 0; i < this.confettiCount; i++) {
      this.confetti[i].active = false;
      this.confettiMesh.setMatrixAt(i, this._zeroScaleMatrix);
    }
    this.confettiMesh.instanceMatrix.needsUpdate = true;
    this.confettiMesh.visible = false;
  }

  update(dt) {
    for (let i = 0; i < this.poolSize; i++) {
      const p = this.particles[i];
      if (!p.sprite.visible) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.sprite.visible = false;
        continue;
      }
      const t = p.life / p.maxLife;
      if (p.gravity) p.vel.y -= p.gravity * dt;
      p.sprite.position.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(0.95);
      p.sprite.scale.setScalar(THREE.MathUtils.lerp(p.scaleStart, p.scaleEnd, t));
      p.sprite.material.opacity = p.baseOpacity * (1 - t);
    }

    if (!this.confettiMesh.visible) return;
    let anyActive = false;
    for (let i = 0; i < this.confettiCount; i++) {
      const c = this.confetti[i];
      if (!c.active) {
        this.confettiMesh.setMatrixAt(i, this._zeroScaleMatrix);
        continue;
      }
      c.life += dt;
      if (c.life >= c.maxLife) {
        c.active = false;
        this.confettiMesh.setMatrixAt(i, this._zeroScaleMatrix);
        continue;
      }
      anyActive = true;
      // Air resistance + gentle flutter
      c.vel.y -= 5.4 * dt;
      c.vel.x *= 1 - 1.2 * dt;
      c.vel.z *= 1 - 1.2 * dt;
      c.pos.x += (c.vel.x + Math.sin(c.life * 6 + c.phase) * 0.9) * dt;
      c.pos.y += c.vel.y * dt;
      c.pos.z += (c.vel.z + Math.cos(c.life * 5 + c.phase) * 0.9) * dt;

      c.rot.x += c.rotVel.x * dt;
      c.rot.y += c.rotVel.y * dt;
      c.rot.z += c.rotVel.z * dt;

      const fade = c.life > c.maxLife * 0.72
        ? Math.max(0, 1 - (c.life - c.maxLife * 0.72) / (c.maxLife * 0.28))
        : 1;
      this._dummy.position.copy(c.pos);
      this._dummy.rotation.copy(c.rot);
      this._dummy.scale.setScalar(c.scale * fade);
      this._dummy.updateMatrix();
      this.confettiMesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.confettiMesh.instanceMatrix.needsUpdate = true;
    if (!anyActive) {
      this.confettiMesh.visible = false;
    }
  }
}
