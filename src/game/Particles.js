import * as THREE from 'three';

let sharedSmokeTex = null;
function getSmokeTexture() {
  if (sharedSmokeTex) return sharedSmokeTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  // Multi-lobe organic cloud puff so smoke/steam billows naturally
  const lobes = [
    [32, 32, 26, 0.85],
    [23, 27, 17, 0.55],
    [41, 29, 16, 0.55],
    [27, 40, 16, 0.50],
    [39, 39, 15, 0.50]
  ];
  for (const [cx, cy, r, a] of lobes) {
    const g = ctx.createRadialGradient(cx, cy, 1, cx, cy, r);
    g.addColorStop(0, `rgba(255,255,255,${a})`);
    g.addColorStop(0.45, `rgba(246,249,255,${(a * 0.52).toFixed(2)})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  sharedSmokeTex = new THREE.CanvasTexture(c);
  return sharedSmokeTex;
}

let sharedFlameTex = null;
function getDamageFlameTexture() {
  if (sharedFlameTex) return sharedFlameTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 38, 2, 32, 32, 28);
  g.addColorStop(0, 'rgba(255,252,225,1)');
  g.addColorStop(0.28, 'rgba(255,175,55,0.92)');
  g.addColorStop(0.62, 'rgba(255,72,15,0.45)');
  g.addColorStop(1, 'rgba(255,30,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  sharedFlameTex = new THREE.CanvasTexture(c);
  return sharedFlameTex;
}

let sharedSkidTex = null;
function getSkidTexture() {
  if (sharedSkidTex) return sharedSkidTex;
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d');
  // Dual-rib tire tread band with soft feathered outer edges
  const grad = ctx.createLinearGradient(0, 0, 32, 0);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.88)');
  grad.addColorStop(0.42, 'rgba(255,255,255,0.68)');
  grad.addColorStop(0.58, 'rgba(255,255,255,0.68)');
  grad.addColorStop(0.82, 'rgba(255,255,255,0.88)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 32, 32);
  sharedSkidTex = new THREE.CanvasTexture(c);
  return sharedSkidTex;
}

let sharedBlastMarkTex = null;
function getBlastMarkTexture() {
  if (sharedBlastMarkTex) return sharedBlastMarkTex;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  // Radial burnt blast core + outer ring
  const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 60);
  grad.addColorStop(0.0, 'rgba(255,255,255,0.96)');
  grad.addColorStop(0.28, 'rgba(255,255,255,0.72)');
  grad.addColorStop(0.58, 'rgba(255,255,255,0.28)');
  grad.addColorStop(0.84, 'rgba(255,255,255,0.08)');
  grad.addColorStop(1.0, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  // Jagged fracture shatter cracks radiating out from center
  ctx.strokeStyle = 'rgba(255,255,255,0.95)';
  ctx.lineCap = 'round';
  const crackAngles = [0.15, 0.72, 1.38, 2.05, 2.68, 3.35, 4.02, 4.74, 5.42, 5.95];
  for (let i = 0; i < crackAngles.length; i++) {
    const baseA = crackAngles[i];
    ctx.lineWidth = i % 2 === 0 ? 2.8 : 1.7;
    ctx.beginPath();
    ctx.moveTo(64, 64);
    let r = 8;
    let curA = baseA;
    for (let s = 0; s < 4; s++) {
      r += 11 + ((i * 7 + s * 5) % 5);
      curA += (s % 2 === 0 ? 0.16 : -0.18);
      ctx.lineTo(64 + Math.cos(curA) * r, 64 + Math.sin(curA) * r);
    }
    ctx.stroke();
  }
  sharedBlastMarkTex = new THREE.CanvasTexture(c);
  return sharedBlastMarkTex;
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

function createBillboardParticleSystem(count, tex, { additive = false, fog = null } = {}) {
  const baseGeo = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.BufferGeometry();
  geo.index = baseGeo.index;
  geo.attributes.position = baseGeo.attributes.position;
  geo.attributes.uv = baseGeo.attributes.uv;

  const metaArr = new Float32Array(count * 4);
  const colArr = new Float32Array(count * 3);
  const metaAttr = new THREE.InstancedBufferAttribute(metaArr, 4);
  metaAttr.setUsage(THREE.DynamicDrawUsage);
  const colAttr = new THREE.InstancedBufferAttribute(colArr, 3);
  colAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aInstMeta', metaAttr);
  geo.setAttribute('aInstColor', colAttr);

  const uniforms = {
    uMap: { value: tex },
    uFogColor: { value: fog?.color ? fog.color.clone() : new THREE.Color(0xa7c4e3) },
    uFogDensity: { value: fog?.density ?? 0.00042 },
    uFogEnabled: { value: !additive && fog ? 1.0 : 0.0 }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      attribute vec4 aInstMeta;
      attribute vec3 aInstColor;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vFogDepth;
      void main() {
        vUv = uv;
        vColor = aInstColor;
        vAlpha = aInstMeta.x;
        vec3 worldPos = instanceMatrix[3].xyz;
        float sc = instanceMatrix[0].x;
        float c = cos(aInstMeta.y);
        float s = sin(aInstMeta.y);
        vec2 rotPos = vec2(position.x * c - position.y * s, position.x * s + position.y * c) * sc;
        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 finalWorld = worldPos + camRight * rotPos.x + camUp * rotPos.y;
        vec4 mvPos = viewMatrix * vec4(finalWorld, 1.0);
        vFogDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uFogEnabled;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vFogDepth;
      void main() {
        if (vAlpha <= 0.002) discard;
        vec4 texel = texture2D(uMap, vUv);
        float a = texel.a * vAlpha;
        if (a <= 0.002) discard;
        vec3 col = texel.rgb * vColor;
        if (uFogEnabled > 0.5) {
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));
        }
        gl_FragColor = vec4(col, a);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    toneMapped: !additive
  });

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = additive ? 4 : 3;

  const matArr = mesh.instanceMatrix.array;
  for (let i = 0; i < count; i++) {
    const off = i * 16;
    matArr[off] = 0;
    matArr[off + 5] = 0;
    matArr[off + 10] = 0;
    matArr[off + 15] = 1;
  }
  mesh.instanceMatrix.needsUpdate = true;

  return { mesh, matArr, metaArr, colArr, metaAttr, colAttr, uniforms };
}

export class ParticleFX {
  constructor(scene) {
    this.scene = scene;
    this.poolSize = 180;
    this.detachedParts = [];
    this.particles = [];
    this._activeSprites = 0;
    this._tmpColor = new THREE.Color();
    this._burstPosScratch = new THREE.Vector3();
    this._skidFadeAccum = 0;
    const tex = getSmokeTexture();

    this._smokeSys = createBillboardParticleSystem(this.poolSize, tex, {
      additive: false,
      fog: scene?.fog || null
    });
    this.smokeMesh = this._smokeSys.mesh;
    scene.add(this.smokeMesh);

    for (let i = 0; i < this.poolSize; i++) {
      this.particles.push({
        active: false,
        cleared: true,
        x: 0,
        y: 0,
        z: 0,
        rot: 0,
        vel: new THREE.Vector3(),
        rotVel: 0,
        startColor: new THREE.Color(),
        endColor: new THREE.Color(),
        hasColorShift: false,
        life: 0,
        maxLife: 1,
        scaleStart: 0.25,
        scaleEnd: 1.0,
        baseOpacity: 0.55,
        gravity: 0,
        floorY: null
      });
    }
    this.cursor = 0;
    this._groundSampler = null;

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

    // 3D Ground Tire Drift / Skid Marks Pool (single InstancedMesh draw call)
    this.skidCount = 600;
    const skidGeo = new THREE.PlaneGeometry(1, 1);
    skidGeo.rotateX(-Math.PI / 2);
    const skidMat = new THREE.MeshBasicMaterial({
      map: getSkidTexture(),
      color: 0xffffff,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4
    });
    this.skidMesh = new THREE.InstancedMesh(skidGeo, skidMat, this.skidCount);
    this.skidMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.skidMesh.frustumCulled = false;
    this.skidMesh.renderOrder = 2;
    this.skidMesh.visible = false;
    scene.add(this.skidMesh);

    this.skids = [];
    const defaultSkidCol = new THREE.Color(0x353942);
    for (let i = 0; i < this.skidCount; i++) {
      this.skidMesh.setMatrixAt(i, this._zeroScaleMatrix);
      this.skidMesh.setColorAt(i, defaultSkidCol);
      this.skids.push({
        active: false,
        pos: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        width: 0.28,
        len: 0.4,
        life: 0,
        maxLife: 14.0
      });
    }
    this.skidMesh.instanceMatrix.needsUpdate = true;
    if (this.skidMesh.instanceColor) this.skidMesh.instanceColor.needsUpdate = true;
    this.skidCursor = 0;
    this._prevSkidPts = [new THREE.Vector3(), new THREE.Vector3()];
    this._hasPrevSkid = [false, false];
    this._skidCurPt = new THREE.Vector3();
    this._skidDir = new THREE.Vector3();
    this._skidUp = new THREE.Vector3(0, 1, 0);
    this._skidRight = new THREE.Vector3();
    this._skidBasisUp = new THREE.Vector3();
    this._skidMat4 = new THREE.Matrix4();
    this._skidColor = new THREE.Color();

    // 3D Tumbling Crash / Explosion Debris Shard Pool (single InstancedMesh draw call)
    this.debrisCount = 96;
    const debrisGeo = new THREE.BoxGeometry(0.14, 0.06, 0.18);
    const debrisMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.debrisMesh = new THREE.InstancedMesh(debrisGeo, debrisMat, this.debrisCount);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    this.debrisMesh.visible = false;
    scene.add(this.debrisMesh);

    this.debris = [];
    const defaultDebrisCol = new THREE.Color(0x334155);
    for (let i = 0; i < this.debrisCount; i++) {
      this.debrisMesh.setMatrixAt(i, this._zeroScaleMatrix);
      this.debrisMesh.setColorAt(i, defaultDebrisCol);
      this.debris.push({
        active: false,
        cleared: true,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rotVel: new THREE.Vector3(),
        scale: 1,
        groundY: 0,
        bounces: 0,
        settled: false,
        life: 0,
        maxLife: 1.6
      });
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
    this.debrisCursor = 0;
    this._debrisColor = new THREE.Color();

    // Hot Velocity-Stretched Metal Crash Spark Streaks (single InstancedMesh draw call)
    this.sparkCount = 96;
    const sparkGeo = new THREE.BoxGeometry(0.032, 0.032, 0.34);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false
    });
    this.sparkMesh = new THREE.InstancedMesh(sparkGeo, sparkMat, this.sparkCount);
    this.sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.visible = false;
    scene.add(this.sparkMesh);

    this.sparks = [];
    const defaultSparkCol = new THREE.Color(0xffb732);
    for (let i = 0; i < this.sparkCount; i++) {
      this.sparkMesh.setMatrixAt(i, this._zeroScaleMatrix);
      this.sparkMesh.setColorAt(i, defaultSparkCol);
      this.sparks.push({
        active: false,
        cleared: true,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        groundY: 0,
        bounces: 0,
        settled: false,
        life: 0,
        maxLife: 0.45
      });
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    this.sparkCursor = 0;
    this._sparkLook = new THREE.Vector3();

    // Surface-aligned Impact Crater & Fracture Crack Mark Pool (1 draw call, zero lag!)
    this.craterCount = 48;
    const craterGeo = new THREE.PlaneGeometry(1, 1);
    craterGeo.rotateX(-Math.PI / 2);
    const craterMat = new THREE.MeshBasicMaterial({
      map: getBlastMarkTexture(),
      color: 0xffffff,
      transparent: true,
      opacity: 0.90,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5
    });
    this.craterMesh = new THREE.InstancedMesh(craterGeo, craterMat, this.craterCount);
    this.craterMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.craterMesh.frustumCulled = false;
    this.craterMesh.renderOrder = 2;
    this.craterMesh.visible = false;
    scene.add(this.craterMesh);

    this.craters = [];
    const defaultCraterCol = new THREE.Color(0x18181b);
    for (let i = 0; i < this.craterCount; i++) {
      this.craterMesh.setMatrixAt(i, this._zeroScaleMatrix);
      this.craterMesh.setColorAt(i, defaultCraterCol);
      this.craters.push({
        active: false,
        pos: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        radius: 1.8,
        life: 0,
        maxLife: 16.0
      });
    }
    this.craterMesh.instanceMatrix.needsUpdate = true;
    if (this.craterMesh.instanceColor) this.craterMesh.instanceColor.needsUpdate = true;
    this.craterCursor = 0;
    this._craterFadeAccum = 0;
    this._craterUp = new THREE.Vector3(0, 1, 0);
    this._craterN = new THREE.Vector3();
    this._craterQuat = new THREE.Quaternion();
    this._craterSpin = new THREE.Quaternion();
    this._craterColor = new THREE.Color();

    // Additive Flickering Damage Fire / Ember Billboard Pool (single InstancedMesh draw call)
    this.flamePoolSize = 32;
    this.flames = [];
    this._activeFlames = 0;
    this.flameCursor = 0;
    const fTex = getDamageFlameTexture();
    this._flameSys = createBillboardParticleSystem(this.flamePoolSize, fTex, { additive: true });
    this.flameMesh = this._flameSys.mesh;
    scene.add(this.flameMesh);
    for (let i = 0; i < this.flamePoolSize; i++) {
      this.flames.push({
        active: false,
        cleared: true,
        x: 0,
        y: 0,
        z: 0,
        rot: 0,
        vel: new THREE.Vector3(),
        rotVel: 0,
        startColor: new THREE.Color(0xfff3c4),
        endColor: new THREE.Color(0xff4500),
        life: 0,
        maxLife: 0.35,
        scaleStart: 0.25,
        scaleEnd: 0.85,
        baseOpacity: 0.92
      });
    }
  }

  setGroundSampler(track) {
    this._groundSampler = track?.sampleGround ? track : null;
  }

  _sampleFloorY(x, refY, z, fallbackY) {
    if (!this._groundSampler) return fallbackY;
    const g = this._groundSampler.sampleGround(x, refY + 2.0, z);
    return g && g.y >= refY - 4.0 ? g.y : fallbackY;
  }

  spawnDebris(originPos, count = 12, speedSpread = 9.0, palette = null, { upMin = 4.0, upMax = 10.5, scaleMin = 0.65, scaleMax = 1.45, groundY = null, yOffset = 0.3, yJitter = 0.5, posJitter = 0.6, baseVelX = 0, baseVelZ = 0, radialSpread = true } = {}) {
    const colors = palette && palette.length ? palette : [0x1e293b, 0x475569, 0x94a3b8, 0xf97316, 0xfacc15];
    const floorY = groundY ?? Math.max(0.02, originPos.y - 0.15);
    const sampledCenterGroundY = this._sampleFloorY(originPos.x, originPos.y + yOffset, originPos.z, floorY);
    this.debrisMesh.visible = true;
    for (let i = 0; i < count; i++) {
      const idx = this.debrisCursor;
      this.debrisCursor = (this.debrisCursor + 1) % this.debrisCount;
      const d = this.debris[idx];
      d.active = true;
      d.cleared = false;
      d.life = 0;
      d.maxLife = 1.1 + Math.random() * 0.85;
      d.scale = scaleMin + Math.random() * (scaleMax - scaleMin);
      d.bounces = 0;
      d.settled = false;
      d.pos.set(
        originPos.x + (Math.random() - 0.5) * posJitter,
        originPos.y + yOffset + Math.random() * yJitter,
        originPos.z + (Math.random() - 0.5) * posJitter
      );
      d.groundY = sampledCenterGroundY + 0.03 * d.scale;
      let vx;
      let vz;
      if (radialSpread) {
        const ang = Math.random() * Math.PI * 2;
        const spd = (0.35 + Math.random() * 0.75) * speedSpread;
        vx = baseVelX + Math.cos(ang) * spd;
        vz = baseVelZ + Math.sin(ang) * spd;
      } else {
        vx = baseVelX + (Math.random() - 0.5) * speedSpread;
        vz = baseVelZ + (Math.random() - 0.5) * speedSpread;
      }
      d.vel.set(vx, upMin + Math.random() * (upMax - upMin), vz);
      d.rot.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      d.rotVel.set((Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18);
      this._debrisColor.setHex(colors[i % colors.length]);
      this.debrisMesh.setColorAt(idx, this._debrisColor);
    }
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
  }

  clearDebris() {
    for (let i = 0; i < this.debrisCount; i++) {
      this.debris[i].active = false;
      this.debrisMesh.setMatrixAt(i, this._zeroScaleMatrix);
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    this.debrisMesh.visible = false;

    for (let i = 0; i < this.sparkCount; i++) {
      this.sparks[i].active = false;
      this.sparkMesh.setMatrixAt(i, this._zeroScaleMatrix);
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    this.sparkMesh.visible = false;

    if (this.craterMesh) {
      for (let i = 0; i < this.craterCount; i++) {
        this.craters[i].active = false;
        this.craterMesh.setMatrixAt(i, this._zeroScaleMatrix);
      }
      this.craterMesh.instanceMatrix.needsUpdate = true;
      this.craterMesh.visible = false;
    }

    const flameSys = this._flameSys;
    for (let i = 0; i < this.flamePoolSize; i++) {
      this.flames[i].active = false;
      this.flames[i].cleared = true;
      flameSys.matArr[i * 16] = 0;
      flameSys.matArr[i * 16 + 5] = 0;
      flameSys.matArr[i * 16 + 10] = 0;
      flameSys.metaArr[i * 4] = 0;
    }
    this.flameMesh.instanceMatrix.needsUpdate = true;
    flameSys.metaAttr.needsUpdate = true;
    this.flameMesh.visible = false;
    this._activeFlames = 0;

    const smokeSys = this._smokeSys;
    for (let i = 0; i < this.poolSize; i++) {
      this.particles[i].active = false;
      this.particles[i].cleared = true;
      smokeSys.matArr[i * 16] = 0;
      smokeSys.matArr[i * 16 + 5] = 0;
      smokeSys.matArr[i * 16 + 10] = 0;
      smokeSys.metaArr[i * 4] = 0;
    }
    this.smokeMesh.instanceMatrix.needsUpdate = true;
    smokeSys.metaAttr.needsUpdate = true;
    this.smokeMesh.visible = false;
    this._activeSprites = 0;

    for (const part of this.detachedParts) {
      this.scene.remove(part.group);
    }
    this.detachedParts.length = 0;
  }

  /**
   * Launches an actual 3D car part (bumper, spoiler, hood, wheel, mirror) flying & tumbling onto the track.
   */
  spawnDetachedPart(sourceObj, launchVel = null, groundY = 0.08) {
    if (!sourceObj || !this.scene) return;
    if (this.detachedParts.length >= 28) {
      const oldest = this.detachedParts.shift();
      this.scene.remove(oldest.group);
    }

    sourceObj.updateMatrixWorld(true);
    const wBox = new THREE.Box3().setFromObject(sourceObj);
    if (wBox.isEmpty()) return;
    const wCenter = new THREE.Vector3();
    const wSize = new THREE.Vector3();
    wBox.getCenter(wCenter);
    wBox.getSize(wSize);

    const wPos = new THREE.Vector3();
    const wQuat = new THREE.Quaternion();
    const wScale = new THREE.Vector3();
    sourceObj.matrixWorld.decompose(wPos, wQuat, wScale);

    const clone = sourceObj.clone(true);
    clone.visible = true;
    clone.traverse((c) => {
      if (c.isMesh) {
        c.visible = true;
        c.castShadow = false;
      }
    });
    // Shift cloned mesh so the pivot wrapper sits right at the part's true world center of mass
    const group = new THREE.Group();
    clone.position.copy(wPos).sub(wCenter);
    clone.quaternion.copy(wQuat);
    clone.scale.copy(wScale);
    group.add(clone);
    group.position.copy(wCenter);
    this.scene.add(group);

    const halfExtentY = Math.max(0.08, Math.min(0.45, Math.min(wSize.x, wSize.y, wSize.z) * 0.55));
    const sampledGround = this._sampleFloorY(wCenter.x, wCenter.y, wCenter.z, groundY);
    const vx = (launchVel?.x ?? 0) * 0.55 + (Math.random() - 0.5) * 9.5;
    const vy = Math.max(2.6, (launchVel?.y ?? 0) * 0.4 + 3.2 + Math.random() * 4.5);
    const vz = (launchVel?.z ?? 0) * 0.55 + (Math.random() - 0.5) * 9.5;

    this.detachedParts.push({
      group,
      vel: new THREE.Vector3(vx, vy, vz),
      rotVel: new THREE.Vector3(
        (Math.random() - 0.5) * 14,
        (Math.random() - 0.5) * 12,
        (Math.random() - 0.5) * 14
      ),
      halfExtentY,
      floorY: sampledGround + halfExtentY,
      bouncedOnce: false,
      bounces: 0,
      settled: false,
      life: 0,
      maxLife: 7.5
    });
  }

  emitSparks(pos, count = 10, speedSpread = 11.0, options = null) {
    const colors = options?.colors || [0xfff4c2, 0xffc145, 0xff7b1a, 0xff5500];
    const upMin = options?.upMin ?? 2.2;
    const upMax = options?.upMax ?? 7.8;
    const baseVelX = options?.baseVelX ?? 0;
    const baseVelZ = options?.baseVelZ ?? 0;
    const yOffset = options?.yOffset ?? 0.28;
    const posJitter = options?.posJitter ?? 0.45;
    const floorY = options?.groundY ?? Math.max(0.03, pos.y - 0.1);
    const maxLifeBase = options?.maxLife ?? 0.36;

    this.sparkMesh.visible = true;
    for (let i = 0; i < count; i++) {
      const idx = this.sparkCursor;
      this.sparkCursor = (this.sparkCursor + 1) % this.sparkCount;
      const s = this.sparks[idx];
      s.active = true;
      s.cleared = false;
      s.life = 0;
      s.maxLife = maxLifeBase + Math.random() * 0.22;
      s.groundY = floorY;
      s.bounces = 0;
      s.settled = false;
      s.pos.set(
        pos.x + (Math.random() - 0.5) * posJitter,
        pos.y + yOffset + Math.random() * 0.2,
        pos.z + (Math.random() - 0.5) * posJitter
      );
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.35 + Math.random() * 0.75) * speedSpread;
      s.vel.set(
        baseVelX + Math.cos(ang) * spd,
        upMin + Math.random() * (upMax - upMin),
        baseVelZ + Math.sin(ang) * spd
      );
      this._debrisColor.setHex(colors[i % colors.length]);
      this.sparkMesh.setColorAt(idx, this._debrisColor);
    }
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
  }

  emitCarImpactFx(pos, count = 10, speedSpread = 10.0, options = null, isWoodCar = false) {
    if (!isWoodCar) {
      this.emitSparks(pos, count, speedSpread, options);
      return;
    }
    const chipCount = Math.max(1, Math.min(10, count));
    this.spawnDebris(pos, chipCount, speedSpread * 0.72, [0x5c3a21, 0x7c4a2d, 0x9a6338, 0x3b2214], {
      upMin: options?.upMin ?? 1.5,
      upMax: options?.upMax ?? 4.8,
      scaleMin: 0.20,
      scaleMax: 0.44,
      yOffset: options?.yOffset ?? 0.30,
      yJitter: 0.24,
      posJitter: options?.posJitter ?? 0.85,
      groundY: options?.groundY ?? Math.max(0.03, pos.y + 0.03),
      baseVelX: options?.baseVelX ?? 0,
      baseVelZ: options?.baseVelZ ?? 0
    });
  }

  emitFlames(pos, count = 2, speedSpread = 1.4, options = null) {
    const colorHex = options?.colorHex ?? 0xff8a24;
    const scaleStart = options?.scaleStart ?? 0.28;
    const scaleEnd = options?.scaleEnd ?? 0.85;
    const upMin = options?.upMin ?? 1.5;
    const upMax = options?.upMax ?? 3.4;
    const maxLifeBase = options?.maxLife ?? 0.28;
    const yOffset = options?.yOffset ?? 0.05;
    const posJitter = options?.posJitter ?? 0.22;
    const baseVelX = options?.baseVelX ?? 0;
    const baseVelZ = options?.baseVelZ ?? 0;

    const sys = this._flameSys;
    const matArr = sys.matArr;
    const metaArr = sys.metaArr;
    const colArr = sys.colArr;

    this.flameMesh.visible = true;
    for (let i = 0; i < count; i++) {
      const idx = this.flameCursor;
      this.flameCursor = (this.flameCursor + 1) % this.flamePoolSize;
      const f = this.flames[idx];
      f.life = 0;
      f.maxLife = maxLifeBase + Math.random() * 0.14;
      f.scaleStart = scaleStart;
      f.scaleEnd = scaleEnd;
      f.baseOpacity = options?.opacity ?? 0.92;
      f.rotVel = (Math.random() - 0.5) * 6.5;
      f.startColor.setHex(options?.startColorHex ?? 0xfff3c4);
      f.endColor.setHex(colorHex);
      f.rot = Math.random() * Math.PI * 2;
      f.x = pos.x + (Math.random() - 0.5) * posJitter;
      f.y = pos.y + yOffset;
      f.z = pos.z + (Math.random() - 0.5) * posJitter;
      f.vel.set(
        baseVelX + (Math.random() - 0.5) * speedSpread,
        upMin + Math.random() * (upMax - upMin),
        baseVelZ + (Math.random() - 0.5) * speedSpread
      );
      if (!f.active) this._activeFlames++;
      f.active = true;
      f.cleared = false;

      const mOff = idx * 16;
      matArr[mOff] = scaleStart;
      matArr[mOff + 5] = scaleStart;
      matArr[mOff + 10] = scaleStart;
      matArr[mOff + 12] = f.x;
      matArr[mOff + 13] = f.y;
      matArr[mOff + 14] = f.z;

      const tOff = idx * 4;
      metaArr[tOff] = f.baseOpacity;
      metaArr[tOff + 1] = f.rot;

      const cOff = idx * 3;
      colArr[cOff] = f.startColor.r;
      colArr[cOff + 1] = f.startColor.g;
      colArr[cOff + 2] = f.startColor.b;
    }
    this.flameMesh.instanceMatrix.needsUpdate = true;
    sys.metaAttr.needsUpdate = true;
    sys.colAttr.needsUpdate = true;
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
    const endColorHex = options?.endColorHex ?? null;
    const floorY = options?.floorY ?? null;

    const sys = this._smokeSys;
    const matArr = sys.matArr;
    const metaArr = sys.metaArr;
    const colArr = sys.colArr;

    this.smokeMesh.visible = true;
    for (let i = 0; i < count; i++) {
      const idx = this.cursor;
      this.cursor = (this.cursor + 1) % this.poolSize;
      const p = this.particles[idx];

      p.life = 0;
      p.maxLife = maxLifeBase + Math.random() * 0.25;
      p.scaleStart = scaleStart;
      p.scaleEnd = scaleEnd;
      p.baseOpacity = opacity;
      p.gravity = gravity;
      p.floorY = floorY;
      p.rotVel = (Math.random() - 0.5) * 2.8;
      p.hasColorShift = endColorHex !== null;
      p.startColor.setHex(colorHex);
      if (p.hasColorShift) p.endColor.setHex(endColorHex);
      p.rot = Math.random() * Math.PI * 2;
      p.x = pos.x + (Math.random() - 0.5) * posJitter;
      p.y = pos.y + yOffset;
      p.z = pos.z + (Math.random() - 0.5) * posJitter;
      p.vel.set(
        baseVelX + (Math.random() - 0.5) * speedSpread,
        upMin + Math.random() * (upMax - upMin),
        baseVelZ + (Math.random() - 0.5) * speedSpread
      );
      if (!p.active) this._activeSprites++;
      p.active = true;
      p.cleared = false;

      const mOff = idx * 16;
      matArr[mOff] = scaleStart;
      matArr[mOff + 5] = scaleStart;
      matArr[mOff + 10] = scaleStart;
      matArr[mOff + 12] = p.x;
      matArr[mOff + 13] = p.y;
      matArr[mOff + 14] = p.z;

      const tOff = idx * 4;
      metaArr[tOff] = opacity * 0.25;
      metaArr[tOff + 1] = p.rot;

      const cOff = idx * 3;
      colArr[cOff] = p.startColor.r;
      colArr[cOff + 1] = p.startColor.g;
      colArr[cOff + 2] = p.startColor.b;
    }
    this.smokeMesh.instanceMatrix.needsUpdate = true;
    sys.metaAttr.needsUpdate = true;
    sys.colAttr.needsUpdate = true;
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
    this._burstPosScratch.set(
      originPos.x + (Math.random() - 0.5) * 6,
      originPos.y + 4.5 + Math.random() * 3.5,
      originPos.z + (Math.random() - 0.5) * 6
    );
    const sparkColor = CONFETTI_PALETTE[Math.floor(Math.random() * (CONFETTI_PALETTE.length - 1))];
    this.emit(this._burstPosScratch, sparkColor, 10, 8.5, {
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

  breakSkidStroke() {
    this._hasPrevSkid[0] = false;
    this._hasPrevSkid[1] = false;
  }

  clearSkids() {
    this.breakSkidStroke();
    for (let i = 0; i < this.skidCount; i++) {
      this.skids[i].active = false;
      this.skidMesh.setMatrixAt(i, this._zeroScaleMatrix);
    }
    this.skidMesh.instanceMatrix.needsUpdate = true;
    this.skidMesh.visible = false;
  }

  updateSkidMarks(tireContacts, isDrifting, track, colorHex = 0x353942) {
    if (!isDrifting || !tireContacts || !tireContacts.length) {
      this.breakSkidStroke();
      return;
    }

    let added = false;
    const count = Math.min(2, tireContacts.length);
    for (let i = 0; i < count; i++) {
      const c = tireContacts[i];
      const g = track?.sampleGround ? track.sampleGround(c.x, c.y + 1.5, c.z) : null;
      const groundY = (g ? g.y : c.y) + 0.032;
      this._skidCurPt.set(c.x, groundY, c.z);

      if (!this._hasPrevSkid[i]) {
        this._prevSkidPts[i].copy(this._skidCurPt);
        this._hasPrevSkid[i] = true;
        continue;
      }

      const prev = this._prevSkidPts[i];
      this._skidDir.subVectors(this._skidCurPt, prev);
      const dist = this._skidDir.length();
      if (dist < 0.24) continue;
      if (dist > 4.0) {
        prev.copy(this._skidCurPt);
        continue;
      }

      this._skidDir.divideScalar(dist);
      this._skidRight.crossVectors(this._skidUp, this._skidDir);
      if (this._skidRight.lengthSq() < 1e-4) {
        this._skidRight.set(1, 0, 0);
      } else {
        this._skidRight.normalize();
      }
      this._skidBasisUp.crossVectors(this._skidDir, this._skidRight).normalize();
      this._skidMat4.makeBasis(this._skidRight, this._skidBasisUp, this._skidDir);

      const idx = this.skidCursor;
      this.skidCursor = (this.skidCursor + 1) % this.skidCount;
      const slot = this.skids[idx];
      slot.active = true;
      slot.life = 0;
      slot.maxLife = 14.0;
      slot.width = 0.28;
      slot.len = dist + 0.06;
      slot.pos.copy(prev).lerp(this._skidCurPt, 0.5);
      slot.quat.setFromRotationMatrix(this._skidMat4);

      this._dummy.position.copy(slot.pos);
      this._dummy.quaternion.copy(slot.quat);
      this._dummy.scale.set(slot.width, 1, slot.len);
      this._dummy.updateMatrix();
      this.skidMesh.setMatrixAt(idx, this._dummy.matrix);
      this._skidColor.setHex(colorHex);
      this.skidMesh.setColorAt(idx, this._skidColor);

      prev.copy(this._skidCurPt);
      added = true;
    }

    if (added) {
      this.skidMesh.visible = true;
      this.skidMesh.instanceMatrix.needsUpdate = true;
      if (this.skidMesh.instanceColor) this.skidMesh.instanceColor.needsUpdate = true;
    }
  }

  /**
   * Stamps a pooled surface-aligned fracture/blast crater mark on any hit surface (road, wall, tree, rock).
   */
  spawnBlastMark(pos, normal = null, { radius = 1.8, colorHex = 0x18181b, maxLife = 16.0 } = {}) {
    if (!this.craterMesh || !pos) return;
    if (normal && Number.isFinite(normal.x)) {
      this._craterN.copy(normal).normalize();
    } else {
      this._craterN.set(0, 1, 0);
    }
    if (this._craterN.y < -0.999) {
      this._craterQuat.set(1, 0, 0, 0);
    } else {
      this._craterQuat.setFromUnitVectors(this._craterUp, this._craterN);
    }
    this._craterSpin.setFromAxisAngle(this._craterN, Math.random() * Math.PI * 2);
    this._craterQuat.premultiply(this._craterSpin);

    const idx = this.craterCursor;
    this.craterCursor = (this.craterCursor + 1) % this.craterCount;
    const slot = this.craters[idx];
    slot.active = true;
    slot.life = 0;
    slot.maxLife = maxLife;
    slot.radius = radius;
    slot.pos.copy(pos).addScaledVector(this._craterN, 0.035);
    slot.quat.copy(this._craterQuat);

    this._dummy.position.copy(slot.pos);
    this._dummy.quaternion.copy(slot.quat);
    this._dummy.scale.setScalar(radius);
    this._dummy.updateMatrix();
    this.craterMesh.setMatrixAt(idx, this._dummy.matrix);
    this._craterColor.setHex(colorHex);
    this.craterMesh.setColorAt(idx, this._craterColor);
    this.craterMesh.visible = true;
    this.craterMesh.instanceMatrix.needsUpdate = true;
    if (this.craterMesh.instanceColor) this.craterMesh.instanceColor.needsUpdate = true;
  }

  update(dt) {
    if (this.craterMesh?.visible) {
      this._craterFadeAccum += dt;
      if (this._craterFadeAccum >= 0.08) {
        const cStep = this._craterFadeAccum;
        this._craterFadeAccum = 0;
        let anyCrater = false;
        let craterDirty = false;
        for (let i = 0; i < this.craterCount; i++) {
          const c = this.craters[i];
          if (!c.active) continue;
          c.life += cStep;
          if (c.life >= c.maxLife) {
            c.active = false;
            this.craterMesh.setMatrixAt(i, this._zeroScaleMatrix);
            craterDirty = true;
            continue;
          }
          anyCrater = true;
          if (c.life > c.maxLife * 0.72) {
            const fade = Math.max(0, 1 - (c.life - c.maxLife * 0.72) / (c.maxLife * 0.28));
            this._dummy.position.copy(c.pos);
            this._dummy.quaternion.copy(c.quat);
            this._dummy.scale.setScalar(c.radius * fade);
            this._dummy.updateMatrix();
            this.craterMesh.setMatrixAt(i, this._dummy.matrix);
            craterDirty = true;
          }
        }
        if (craterDirty) this.craterMesh.instanceMatrix.needsUpdate = true;
        if (!anyCrater) this.craterMesh.visible = false;
      }
    }
    if (this.skidMesh.visible) {
      this._skidFadeAccum += dt;
      if (this._skidFadeAccum >= 0.066) {
        const skidStep = this._skidFadeAccum;
        this._skidFadeAccum = 0;
        let anySkid = false;
        let skidDirty = false;
        for (let i = 0; i < this.skidCount; i++) {
          const s = this.skids[i];
          if (!s.active) continue;
          s.life += skidStep;
          if (s.life >= s.maxLife) {
            s.active = false;
            this.skidMesh.setMatrixAt(i, this._zeroScaleMatrix);
            skidDirty = true;
            continue;
          }
          anySkid = true;
          if (s.life > s.maxLife * 0.75) {
            const fade = Math.max(0, 1 - (s.life - s.maxLife * 0.75) / (s.maxLife * 0.25));
            this._dummy.position.copy(s.pos);
            this._dummy.quaternion.copy(s.quat);
            this._dummy.scale.set(s.width * fade, 1, s.len);
            this._dummy.updateMatrix();
            this.skidMesh.setMatrixAt(i, this._dummy.matrix);
            skidDirty = true;
          }
        }
        if (skidDirty) this.skidMesh.instanceMatrix.needsUpdate = true;
        if (!anySkid) this.skidMesh.visible = false;
      }
    }
    if (this.smokeMesh.visible) {
      const sys = this._smokeSys;
      if (this.scene?.fog) {
        sys.uniforms.uFogColor.value.copy(this.scene.fog.color);
        sys.uniforms.uFogDensity.value = this.scene.fog.density ?? 0.00042;
      }
      const dragFactor = Math.exp(-3.0 * dt);
      const matArr = sys.matArr;
      const metaArr = sys.metaArr;
      const colArr = sys.colArr;
      let activeNow = 0;
      let colorDirty = false;
      for (let i = 0; i < this.poolSize; i++) {
        const p = this.particles[i];
        if (!p.active) {
          if (!p.cleared) {
            p.cleared = true;
            const mOff = i * 16;
            matArr[mOff] = 0;
            matArr[mOff + 5] = 0;
            matArr[mOff + 10] = 0;
            metaArr[i * 4] = 0;
          }
          continue;
        }
        p.life += dt;
        if (p.life >= p.maxLife) {
          p.active = false;
          p.cleared = true;
          const mOff = i * 16;
          matArr[mOff] = 0;
          matArr[mOff + 5] = 0;
          matArr[mOff + 10] = 0;
          metaArr[i * 4] = 0;
          continue;
        }
        activeNow++;
        const t = p.life / p.maxLife;
        if (p.gravity) p.vel.y -= p.gravity * dt;
        // Organic curl turbulence & gentle thermal rise so smoke/dust billows naturally
        const isLightPlume = p.gravity <= 0.6;
        if (isLightPlume) {
          const curlPhase = p.rot * 2.1 + i * 1.37;
          p.vel.x += Math.sin(curlPhase) * 0.65 * dt;
          p.vel.z += Math.cos(curlPhase) * 0.65 * dt;
          p.vel.y += 0.35 * dt;
        }
        p.x += p.vel.x * dt;
        p.y += p.vel.y * dt;
        p.z += p.vel.z * dt;
        if (p.floorY !== null && p.y < p.floorY) {
          p.y = p.floorY;
          if (p.vel.y < 0) p.vel.y = 0;
        }
        p.vel.multiplyScalar(dragFactor);
        p.rot += p.rotVel * dt;

        const sc = p.scaleStart + (p.scaleEnd - p.scaleStart) * Math.pow(t, 0.66);
        const fadeIn = Math.min(1, t / 0.14);
        const fadeOut = (1 - t) * (1 - t * 0.35);
        const alpha = p.baseOpacity * fadeIn * fadeOut;

        const mOff = i * 16;
        matArr[mOff] = sc;
        matArr[mOff + 5] = sc;
        matArr[mOff + 10] = sc;
        matArr[mOff + 12] = p.x;
        matArr[mOff + 13] = p.y;
        matArr[mOff + 14] = p.z;

        const tOff = i * 4;
        metaArr[tOff] = alpha;
        metaArr[tOff + 1] = p.rot;

        if (p.hasColorShift) {
          this._tmpColor.copy(p.startColor).lerp(p.endColor, t);
          const cOff = i * 3;
          colArr[cOff] = this._tmpColor.r;
          colArr[cOff + 1] = this._tmpColor.g;
          colArr[cOff + 2] = this._tmpColor.b;
          colorDirty = true;
        }
      }
      this._activeSprites = activeNow;
      this.smokeMesh.instanceMatrix.needsUpdate = true;
      sys.metaAttr.needsUpdate = true;
      if (colorDirty) sys.colAttr.needsUpdate = true;
      if (activeNow === 0) this.smokeMesh.visible = false;
    }

    if (this.flameMesh.visible) {
      const sys = this._flameSys;
      const matArr = sys.matArr;
      const metaArr = sys.metaArr;
      const colArr = sys.colArr;
      const fDrag = Math.exp(-3.5 * dt);
      let flamesNow = 0;
      for (let i = 0; i < this.flamePoolSize; i++) {
        const f = this.flames[i];
        if (!f.active) {
          if (!f.cleared) {
            f.cleared = true;
            const mOff = i * 16;
            matArr[mOff] = 0;
            matArr[mOff + 5] = 0;
            matArr[mOff + 10] = 0;
            metaArr[i * 4] = 0;
          }
          continue;
        }
        f.life += dt;
        if (f.life >= f.maxLife) {
          f.active = false;
          f.cleared = true;
          const mOff = i * 16;
          matArr[mOff] = 0;
          matArr[mOff + 5] = 0;
          matArr[mOff + 10] = 0;
          metaArr[i * 4] = 0;
          continue;
        }
        flamesNow++;
        const t = f.life / f.maxLife;
        f.vel.y += 2.6 * dt;
        f.x += f.vel.x * dt;
        f.y += f.vel.y * dt;
        f.z += f.vel.z * dt;
        f.vel.x *= fDrag;
        f.vel.z *= fDrag;
        f.rot += f.rotVel * dt;

        const flicker = 0.92 + Math.sin(f.life * 45 + i * 1.9) * 0.08;
        const sc = (f.scaleStart + (f.scaleEnd - f.scaleStart) * Math.pow(t, 0.78)) * flicker;
        const alpha = f.baseOpacity * Math.min(1, t / 0.08) * (1 - t * t);

        const mOff = i * 16;
        matArr[mOff] = sc;
        matArr[mOff + 5] = sc;
        matArr[mOff + 10] = sc;
        matArr[mOff + 12] = f.x;
        matArr[mOff + 13] = f.y;
        matArr[mOff + 14] = f.z;

        const tOff = i * 4;
        metaArr[tOff] = alpha;
        metaArr[tOff + 1] = f.rot;

        this._tmpColor.copy(f.startColor).lerp(f.endColor, Math.min(1, t * 1.35));
        const cOff = i * 3;
        colArr[cOff] = this._tmpColor.r;
        colArr[cOff + 1] = this._tmpColor.g;
        colArr[cOff + 2] = this._tmpColor.b;
      }
      this._activeFlames = flamesNow;
      this.flameMesh.instanceMatrix.needsUpdate = true;
      sys.metaAttr.needsUpdate = true;
      sys.colAttr.needsUpdate = true;
      if (flamesNow === 0) this.flameMesh.visible = false;
    }

    if (this.sparkMesh.visible) {
      let anySpark = false;
      for (let i = 0; i < this.sparkCount; i++) {
        const s = this.sparks[i];
        if (!s.active) {
          if (!s.cleared) {
            s.cleared = true;
            this.sparkMesh.setMatrixAt(i, this._zeroScaleMatrix);
          }
          continue;
        }
        s.life += dt;
        if (s.life >= s.maxLife) {
          s.active = false;
          s.cleared = true;
          this.sparkMesh.setMatrixAt(i, this._zeroScaleMatrix);
          continue;
        }
        anySpark = true;
        if (!s.settled) {
          s.vel.y -= 22.0 * dt;
          s.pos.addScaledVector(s.vel, dt);
          if (s.vel.y <= 0 && s.pos.y <= s.groundY) {
            s.pos.y = s.groundY;
            if (s.bounces < 2 && s.vel.y < -1.5) {
              s.bounces++;
              s.vel.y = -s.vel.y * 0.36;
              s.vel.x *= 0.78;
              s.vel.z *= 0.78;
            } else {
              s.settled = true;
              s.vel.y = 0;
            }
          }
        } else {
          s.pos.x += s.vel.x * dt;
          s.pos.z += s.vel.z * dt;
          s.vel.x *= Math.exp(-8.0 * dt);
          s.vel.z *= Math.exp(-8.0 * dt);
        }
        const spd = s.vel.length();
        const fade = 1 - s.life / s.maxLife;
        this._dummy.position.copy(s.pos);
        if (spd > 0.2) {
          this._sparkLook.copy(s.pos).add(s.vel);
          this._dummy.lookAt(this._sparkLook);
        }
        this._dummy.scale.set(fade, fade, Math.max(0.4, Math.min(2.6, spd * 0.12)) * fade);
        this._dummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, this._dummy.matrix);
      }
      this.sparkMesh.instanceMatrix.needsUpdate = true;
      if (!anySpark) this.sparkMesh.visible = false;
    }

    if (this.debrisMesh.visible) {
      let anyDebris = false;
      for (let i = 0; i < this.debrisCount; i++) {
        const d = this.debris[i];
        if (!d.active) {
          if (!d.cleared) {
            d.cleared = true;
            this.debrisMesh.setMatrixAt(i, this._zeroScaleMatrix);
          }
          continue;
        }
        d.life += dt;
        if (d.life >= d.maxLife) {
          d.active = false;
          d.cleared = true;
          this.debrisMesh.setMatrixAt(i, this._zeroScaleMatrix);
          continue;
        }
        anyDebris = true;
        if (!d.settled) {
          d.vel.y -= 21.0 * dt;
          d.pos.addScaledVector(d.vel, dt);
          if (d.vel.y <= 0 && d.pos.y <= d.groundY) {
            d.pos.y = d.groundY;
            if (d.bounces < 2 && d.vel.y < -2.0) {
              d.bounces++;
              d.vel.y = -d.vel.y * 0.30;
              d.vel.x *= 0.65;
              d.vel.z *= 0.65;
              d.rotVel.multiplyScalar(0.55);
            } else {
              d.settled = true;
              d.vel.set(0, 0, 0);
              d.rotVel.set(0, 0, 0);
            }
          }
          d.rot.x += d.rotVel.x * dt;
          d.rot.y += d.rotVel.y * dt;
          d.rot.z += d.rotVel.z * dt;
        }
        const fade = d.life > d.maxLife * 0.7 ? Math.max(0, 1 - (d.life - d.maxLife * 0.7) / (d.maxLife * 0.3)) : 1;
        this._dummy.position.copy(d.pos);
        this._dummy.rotation.copy(d.rot);
        this._dummy.scale.setScalar(d.scale * fade);
        this._dummy.updateMatrix();
        this.debrisMesh.setMatrixAt(i, this._dummy.matrix);
      }
      this.debrisMesh.instanceMatrix.needsUpdate = true;
      if (!anyDebris) this.debrisMesh.visible = false;
    }

    if (this.detachedParts.length > 0) {
      for (let i = this.detachedParts.length - 1; i >= 0; i--) {
        const dp = this.detachedParts[i];
        dp.life += dt;
        if (dp.life >= dp.maxLife) {
          this.scene.remove(dp.group);
          this.detachedParts.splice(i, 1);
          continue;
        }
        if (!dp.settled) {
          dp.vel.y -= 21.0 * dt;
          dp.group.position.addScaledVector(dp.vel, dt);
          dp.group.rotation.x += dp.rotVel.x * dt;
          dp.group.rotation.y += dp.rotVel.y * dt;
          dp.group.rotation.z += dp.rotVel.z * dt;

          if (dp.vel.y <= 0 && dp.group.position.y <= dp.floorY + 0.8) {
            const sampledGround = this._sampleFloorY(
              dp.group.position.x,
              dp.group.position.y,
              dp.group.position.z,
              dp.floorY - dp.halfExtentY
            );
            dp.floorY = sampledGround + dp.halfExtentY;
          }
          if (dp.vel.y <= 0 && dp.group.position.y <= dp.floorY) {
            dp.group.position.y = dp.floorY;
            if (!dp.bouncedOnce) {
              dp.bouncedOnce = true;
              this.emitSparks(dp.group.position, 5, 6.5, {
                yOffset: 0.04,
                upMin: 1.5,
                upMax: 4.0,
                groundY: dp.floorY - dp.halfExtentY
              });
            }
            if (dp.bounces < 2 && dp.vel.y < -2.2) {
              dp.bounces++;
              dp.vel.y = -dp.vel.y * 0.30;
              dp.vel.x *= 0.60;
              dp.vel.z *= 0.60;
              dp.rotVel.multiplyScalar(0.50);
            } else {
              dp.settled = true;
              dp.vel.y = 0;
              dp.rotVel.set(0, 0, 0);
            }
          }
        } else {
          // Resting on ground: slide smoothly to rest with zero vertical bounce
          const slideSpd = Math.hypot(dp.vel.x, dp.vel.z);
          if (slideSpd > 0.05) {
            dp.group.position.x += dp.vel.x * dt;
            dp.group.position.z += dp.vel.z * dt;
            dp.vel.x *= Math.exp(-7.0 * dt);
            dp.vel.z *= Math.exp(-7.0 * dt);
            dp.group.position.y = this._sampleFloorY(
              dp.group.position.x,
              dp.group.position.y,
              dp.group.position.z,
              dp.floorY - dp.halfExtentY
            ) + dp.halfExtentY;
          } else {
            dp.vel.set(0, 0, 0);
          }
        }
        if (dp.life > dp.maxLife - 0.8) {
          const shrink = Math.max(0.01, (dp.maxLife - dp.life) / 0.8);
          dp.group.scale.setScalar(shrink);
        }
      }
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
