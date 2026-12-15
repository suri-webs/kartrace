import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { decimateGeometry } from './GeometryOptimizer.js';
import { getCarMeta } from '../data/carCatalog.js';

const cachedCars = new Map();
let sharedShadowTex = null;
let sharedGlassMat = null;
let sharedFlameTex = null;
let sharedCoreTex = null;
let sharedNozzleGlowTex = null;
let sharedBrakeGlowTex = null;

function getSharedBrakeGlowTexture() {
  if (sharedBrakeGlowTex) return sharedBrakeGlowTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 3, 32, 32, 32);
  g.addColorStop(0, 'rgba(255, 65, 65, 0.95)');
  g.addColorStop(0.45, 'rgba(255, 18, 18, 0.55)');
  g.addColorStop(1, 'rgba(220, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  sharedBrakeGlowTex = new THREE.CanvasTexture(c);
  sharedBrakeGlowTex.colorSpace = THREE.SRGBColorSpace;
  return sharedBrakeGlowTex;
}

function getSharedFlameTexture() {
  if (sharedFlameTex) return sharedFlameTex;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 128, 256);

  // Soft outer turbulent orange-amber plume (base at top y=12, tip fades smoothly to y=248)
  const drawLobe = (cx, cy, rx, ry, innerCol, outerCol) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx / 64, ry / 128);
    const g = ctx.createRadialGradient(0, 0, 2, 0, 0, 128);
    g.addColorStop(0, innerCol);
    g.addColorStop(0.45, outerCol);
    g.addColorStop(1, 'rgba(255,40,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 128, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  drawLobe(64, 108, 42, 118, 'rgba(255, 195, 70, 0.92)', 'rgba(255, 75, 0, 0.55)');
  drawLobe(56, 138, 30, 96, 'rgba(255, 150, 35, 0.78)', 'rgba(255, 50, 0, 0.42)');
  drawLobe(73, 146, 26, 92, 'rgba(255, 130, 25, 0.72)', 'rgba(235, 40, 0, 0.35)');
  drawLobe(64, 62, 34, 52, 'rgba(255, 245, 190, 0.95)', 'rgba(255, 130, 20, 0.65)');
  // Feathered blue-violet combustion collar right at tailpipe exit
  drawLobe(64, 24, 32, 22, 'rgba(210, 245, 255, 0.92)', 'rgba(85, 175, 255, 0.48)');

  sharedFlameTex = new THREE.CanvasTexture(c);
  sharedFlameTex.colorSpace = THREE.SRGBColorSpace;
  return sharedFlameTex;
}

function getSharedCoreTexture() {
  if (sharedCoreTex) return sharedCoreTex;
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 192;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 96, 192);
  ctx.save();
  ctx.translate(48, 72);
  ctx.scale(0.62, 1.35);
  const g = ctx.createRadialGradient(0, 0, 2, 0, 0, 62);
  g.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
  g.addColorStop(0.32, 'rgba(215, 245, 255, 0.92)');
  g.addColorStop(0.68, 'rgba(110, 195, 255, 0.55)');
  g.addColorStop(1, 'rgba(70, 130, 255, 0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, 62, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  sharedCoreTex = new THREE.CanvasTexture(c);
  sharedCoreTex.colorSpace = THREE.SRGBColorSpace;
  return sharedCoreTex;
}

function getSharedNozzleGlowTexture() {
  if (sharedNozzleGlowTex) return sharedNozzleGlowTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  g.addColorStop(0, 'rgba(255, 248, 220, 0.98)');
  g.addColorStop(0.35, 'rgba(255, 155, 45, 0.72)');
  g.addColorStop(0.7, 'rgba(255, 70, 0, 0.25)');
  g.addColorStop(1, 'rgba(255, 40, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  sharedNozzleGlowTex = new THREE.CanvasTexture(c);
  sharedNozzleGlowTex.colorSpace = THREE.SRGBColorSpace;
  return sharedNozzleGlowTex;
}

function getSharedShadowTexture() {
  if (sharedShadowTex) return sharedShadowTex;
  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = 64;
  shadowCanvas.height = 64;
  const sctx = shadowCanvas.getContext('2d');
  const grad = sctx.createRadialGradient(32, 32, 8, 32, 32, 32);
  grad.addColorStop(0, 'rgba(0,0,0,0.72)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  sctx.fillStyle = grad;
  sctx.fillRect(0, 0, 64, 64);
  sharedShadowTex = new THREE.CanvasTexture(shadowCanvas);
  return sharedShadowTex;
}

function getSharedGlassMaterial() {
  if (sharedGlassMat) return sharedGlassMat;
  sharedGlassMat = new THREE.MeshLambertMaterial({
    color: 0x162436,
    transparent: true,
    opacity: 0.28,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  return sharedGlassMat;
}

export async function preloadCarModel(carIdOrMeta = 'cartoon_coupe', onProgress = null) {
  const meta = typeof carIdOrMeta === 'string' ? getCarMeta(carIdOrMeta) : carIdOrMeta;
  if (cachedCars.has(meta.id)) {
    if (onProgress) onProgress(1);
    return cachedCars.get(meta.id);
  }

  const loader = new GLTFLoader();
  const gltf = await new Promise((resolve, reject) => {
    loader.load(
      meta.file,
      resolve,
      (xhr) => {
        if (xhr.lengthComputable && onProgress) {
          onProgress(xhr.loaded / xhr.total);
        }
      },
      reject
    );
  });

  // Restore KHR_materials_pbrSpecularGlossiness colors dropped by Three.js GLTFLoader (e.g. Cartoon GT)
  const jsonMats = gltf.parser?.json?.materials;
  if (Array.isArray(jsonMats)) {
    const specGlossByName = new Map();
    for (const jm of jsonMats) {
      const sg = jm?.extensions?.KHR_materials_pbrSpecularGlossiness;
      if (sg && jm.name) specGlossByName.set(jm.name, sg);
    }
    if (specGlossByName.size > 0) {
      gltf.scene.traverse((obj) => {
        if (!obj.isMesh || !obj.material) return;
        const m = obj.material;
        const sg = specGlossByName.get(m.name);
        if (!sg) return;
        if (Array.isArray(sg.diffuseFactor)) {
          const [r, g, b, a] = sg.diffuseFactor;
          m.color.setRGB(r, g, b);
          if (a !== undefined && a < 0.99) {
            m.transparent = true;
            m.opacity = a;
            m.depthWrite = false;
          }
        }
        if (typeof sg.glossinessFactor === 'number') {
          m.roughness = THREE.MathUtils.clamp(1 - sg.glossinessFactor, 0.12, 0.95);
          m.metalness = sg.glossinessFactor > 0.5 ? 0.18 : 0.05;
        }
        m.needsUpdate = true;
      });
    }
  }

  // Compute raw scale so we can decimate ultra-dense meshes cleanly ONCE at load time
  gltf.scene.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(gltf.scene);
  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);
  const normScale = meta.targetLength / (rawSize.z || 1);

  if (meta.decimateCell > 0) {
    const rawCell = meta.decimateCell / normScale;
    gltf.scene.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry) return;
      const triCount = obj.geometry.index
        ? obj.geometry.index.count / 3
        : obj.geometry.attributes.position.count / 3;
      if (triCount > 5000) {
        obj.geometry = decimateGeometry(obj.geometry, rawCell);
      }
    });
  }

  cachedCars.set(meta.id, gltf);
  return gltf;
}

function buildWheelParts(meshes, toChassisFn, filterBucketFn, chassisPivot, isFront, wheelAlignments, isPlayer) {
  const bounds = {};
  const fallbackBounds = {};
  const parts = {};
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const normMat = new THREE.Matrix3();

  for (const m of meshes) {
    const toChassis = toChassisFn(m);
    normMat.getNormalMatrix(toChassis);
    const geom = m.geometry;
    const pos = geom.attributes.position;
    const norm = geom.attributes.normal;
    const uv = geom.attributes.uv;
    const idx = geom.index;

    const bucket = {};
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      v.fromBufferAttribute(pos, i0).applyMatrix4(toChassis);
      const key = filterBucketFn(v);
      if (!bucket[key]) bucket[key] = [];
      bucket[key].push(i0, i1, i2);
    }

    const matName = (m.material?.name || '').toLowerCase();
    const isOuterTire = matName.includes('wheel_outer') || matName.includes('wheel_tire') || matName === 'wheel';

    for (const [key, indices] of Object.entries(bucket)) {
      if (!indices.length) continue;
      if (!bounds[key]) bounds[key] = new THREE.Box3();
      if (!fallbackBounds[key]) fallbackBounds[key] = new THREE.Box3();
      if (!parts[key]) parts[key] = [];

      const posArr = new Float32Array(indices.length * 3);
      const normArr = norm ? new Float32Array(indices.length * 3) : null;
      const uvArr = uv ? new Float32Array(indices.length * 2) : null;

      for (let i = 0; i < indices.length; i++) {
        const vi = indices[i];
        v.fromBufferAttribute(pos, vi).applyMatrix4(toChassis);
        posArr[i * 3] = v.x;
        posArr[i * 3 + 1] = v.y;
        posArr[i * 3 + 2] = v.z;
        fallbackBounds[key].expandByPoint(v);
        if (isOuterTire) bounds[key].expandByPoint(v);
        if (normArr && norm) {
          n.fromBufferAttribute(norm, vi).applyMatrix3(normMat).normalize();
          normArr[i * 3] = n.x;
          normArr[i * 3 + 1] = n.y;
          normArr[i * 3 + 2] = n.z;
        }
        if (uvArr && uv) {
          uvArr[i * 2] = uv.getX(vi);
          uvArr[i * 2 + 1] = uv.getY(vi);
        }
      }
      parts[key].push({ posArr, normArr, uvArr, material: m.material });
    }
    m.visible = false;
  }

  const created = [];
  for (const key of Object.keys(parts)) {
    const center = new THREE.Vector3();
    const box = !bounds[key].isEmpty() ? bounds[key] : fallbackBounds[key];
    box.getCenter(center);

    const steerPivot = new THREE.Group();
    steerPivot.position.copy(center);
    chassisPivot.add(steerPivot);

    const spinPivot = new THREE.Group();
    steerPivot.add(spinPivot);

    const frontFlag = typeof isFront === 'function' ? isFront(key) : isFront;
    const align = typeof wheelAlignments === 'number'
      ? (frontFlag ? { yaw: wheelAlignments, camber: 0 } : null)
      : wheelAlignments?.[key];
    const alignMat = align && (align.yaw || align.camber)
      ? new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0, align.yaw || 0, align.camber || 0, 'YXZ'))
      : null;

    for (const part of parts[key]) {
      for (let i = 0; i < part.posArr.length; i += 3) {
        part.posArr[i] -= center.x;
        part.posArr[i + 1] -= center.y;
        part.posArr[i + 2] -= center.z;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(part.posArr, 3));
      if (part.normArr) g.setAttribute('normal', new THREE.BufferAttribute(part.normArr, 3));
      else g.computeVertexNormals();
      if (part.uvArr) g.setAttribute('uv', new THREE.BufferAttribute(part.uvArr, 2));

      if (alignMat) {
        g.applyMatrix4(alignMat);
      }
      const mesh = new THREE.Mesh(g, part.material);
      mesh.castShadow = isPlayer;
      mesh.receiveShadow = isPlayer;
      spinPivot.add(mesh);
    }

    const radius = Math.max(0.18, center.y - box.min.y);
    created.push({ steerPivot, spinPivot, isFront: frontFlag, radius });
  }
  return created;
}

function optimizeCarMaterial(obj, meta, liveryColor, isPlayer) {
  const mat = obj.material;
  if (!mat) return null;
  const matName = (mat.name || '').toLowerCase();

  if (
    meta.hideAlwaysMats.includes(matName) ||
    (!isPlayer && meta.hideAiMats.includes(matName))
  ) {
    obj.visible = false;
    return null;
  }

  if ((mat.transmission && mat.transmission > 0) || meta.glassMats.includes(matName)) {
    obj.material = getSharedGlassMaterial();
    obj.material.name = mat.name;
    return null;
  }

  if (matName === meta.paintMat) {
    const paintMat = isPlayer
      ? mat.clone()
      : new THREE.MeshPhongMaterial({
          map: mat.map || null,
          color: liveryColor ?? (mat.color ? mat.color.getHex() : 0xffffff),
          shininess: 55
        });
    if (isPlayer && liveryColor) paintMat.color.set(liveryColor);
    if (isPlayer && paintMat.envMapIntensity !== undefined) paintMat.envMapIntensity = 0.85;
    paintMat.name = mat.name;
    obj.material = paintMat;
    return null;
  }

  if (meta.rearLightMat && matName === meta.rearLightMat) {
    const rMat = mat.clone();
    rMat.name = mat.name;
    obj.material = rMat;
    return rMat;
  }

  // Keep player's original materials & textures intact so all factory colors/details match 100%;
  // simplify AI non-paint parts to fast Lambert (while preserving original color & texture map!)
  if (!isPlayer) {
    const lambert = new THREE.MeshLambertMaterial({
      map: mat.map || null,
      color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
      transparent: Boolean(mat.transparent),
      opacity: mat.opacity ?? 1
    });
    lambert.name = mat.name;
    obj.material = lambert;
  } else if (mat.envMapIntensity !== undefined) {
    mat.envMapIntensity = 0.75;
  }
  return null;
}

export function createCarInstance({ carId = 'cartoon_coupe', liveryColor = null, isPlayer = false } = {}) {
  const meta = getCarMeta(carId);
  const gltf = cachedCars.get(meta.id);
  if (!gltf) throw new Error(`Car GLB "${meta.id}" must be preloaded first`);

  const carRoot = new THREE.Group();
  const chassisPivot = new THREE.Group();
  carRoot.add(chassisPivot);

  const model = gltf.scene.clone(true);
  model.updateMatrixWorld(true);

  const rawBox = new THREE.Box3().setFromObject(model);
  const rawSize = new THREE.Vector3();
  const rawCenter = new THREE.Vector3();
  rawBox.getSize(rawSize);
  rawBox.getCenter(rawCenter);

  const normScale = meta.targetLength / (rawSize.z || 1);
  model.scale.setScalar(normScale);
  model.position.set(
    -rawCenter.x * normScale,
    -rawBox.min.y * normScale,
    -rawCenter.z * normScale
  );

  model.updateMatrixWorld(true);
  const preScaledBox = new THREE.Box3().setFromObject(model);
  const halfW = (preScaledBox.max.x - preScaledBox.min.x) * 0.5;
  const halfH = (preScaledBox.max.y - preScaledBox.min.y) * 0.5;
  const halfL = (preScaledBox.max.z - preScaledBox.min.z) * 0.5;

  const rollPivot = new THREE.Group();
  rollPivot.position.y = halfH;
  chassisPivot.add(rollPivot);

  model.position.y -= halfH;
  rollPivot.add(model);

  let rearLightMat = null;
  let frontAxleNode = null;
  let rearAxleNode = null;
  let flNode = null;
  let frNode = null;
  const wheelMeshesQuad = [];

  model.traverse((obj) => {
    const cleanName = (obj.name || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    if (meta.wheelStrategy === 'axles') {
      if (cleanName.startsWith('cylinder001')) frontAxleNode = obj;
      if (cleanName.startsWith('cylinder003')) rearAxleNode = obj;
    } else if (meta.wheelStrategy === 'named_jdm') {
      if (cleanName === 'frontleftwheel14') flNode = obj;
      if (cleanName === 'frontrightwheel16') frNode = obj;
      if (cleanName === 'rearwheels58') rearAxleNode = obj;
    }

    if (!obj.isMesh) return;
    const origMatName = (obj.material?.name || '').toLowerCase();
    obj.castShadow = isPlayer && origMatName === meta.paintMat;
    obj.receiveShadow = false;

    if (meta.wheelStrategy === 'quadrants' && origMatName.includes('wheel')) {
      wheelMeshesQuad.push(obj);
    }

    const rMat = optimizeCarMaterial(obj, meta, liveryColor, isPlayer);
    if (rMat) rearLightMat = rMat;
  });

  carRoot.updateMatrixWorld(true);
  rollPivot.updateMatrixWorld(true);
  const invRoll = new THREE.Matrix4().copy(rollPivot.matrixWorld).invert();
  const getRelMat = (m) => new THREE.Matrix4().multiplyMatrices(invRoll, m.matrixWorld);

  let wheels = [];
  const wheelAlign = meta.wheelAlignments || meta.frontWheelYawFix || 0;
  if (meta.wheelStrategy === 'axles') {
    const collectMeshes = (node) => {
      const list = [];
      if (node) node.traverse((c) => { if (c.isMesh) list.push(c); });
      return list;
    };
    wheels = [
      ...buildWheelParts(collectMeshes(frontAxleNode), getRelMat, (v) => (v.x >= 0 ? 'FL' : 'FR'), rollPivot, true, wheelAlign, isPlayer),
      ...buildWheelParts(collectMeshes(rearAxleNode), getRelMat, (v) => (v.x >= 0 ? 'RL' : 'RR'), rollPivot, false, wheelAlign, isPlayer)
    ];
  } else if (meta.wheelStrategy === 'named_jdm') {
    const collectMeshes = (node) => {
      const list = [];
      if (node) node.traverse((c) => { if (c.isMesh) list.push(c); });
      return list;
    };
    wheels = [
      ...buildWheelParts(collectMeshes(flNode), getRelMat, () => 'FL', rollPivot, true, wheelAlign, isPlayer),
      ...buildWheelParts(collectMeshes(frNode), getRelMat, () => 'FR', rollPivot, true, wheelAlign, isPlayer),
      ...buildWheelParts(collectMeshes(rearAxleNode), getRelMat, (v) => (v.x >= 0 ? 'RL' : 'RR'), rollPivot, false, wheelAlign, isPlayer)
    ];
  } else if (meta.wheelStrategy === 'quadrants' && wheelMeshesQuad.length) {
    wheels = buildWheelParts(
      wheelMeshesQuad,
      getRelMat,
      (v) => (v.z >= 0 ? (v.x >= 0 ? 'FL' : 'FR') : (v.x >= 0 ? 'RL' : 'RR')),
      rollPivot,
      (k) => k === 'FL' || k === 'FR',
      wheelAlign,
      isPlayer
    );
  }

  const shadowGeo = new THREE.PlaneGeometry(halfW * 2.15, meta.targetLength * 1.1);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowPlane = new THREE.Mesh(
    shadowGeo,
    new THREE.MeshBasicMaterial({ map: getSharedShadowTexture(), transparent: true, depthWrite: false })
  );
  shadowPlane.position.y = 0.03;
  carRoot.add(shadowPlane);

  // Realistic volumetric multi-fin exhaust afterburner flames positioned at exact silencer tip(s)
  const tipCoords =
    Array.isArray(meta.exhaustTips) && meta.exhaustTips.length
      ? meta.exhaustTips
      : [[halfW * (meta.exhaustRatioX ?? 0.34), (meta.exhaustY ?? 0.24) - halfH, -halfL - 0.02]];

  const outerFlameMat = new THREE.MeshBasicMaterial({
    map: getSharedFlameTexture(),
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false
  });
  const innerFlameMat = new THREE.MeshBasicMaterial({
    map: getSharedCoreTexture(),
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false
  });
  const nozzleGlowMat = new THREE.SpriteMaterial({
    map: getSharedNozzleGlowTexture(),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false
  });

  // Plane lies along -Z (from z=0 at pipe exit to z=-0.82 backward) and rotates cleanly into 4 intersecting fins
  const buildStarFlameGeo = (width, length) => {
    const finGeos = [];
    for (let i = 0; i < 4; i++) {
      const p = new THREE.PlaneGeometry(width, length);
      // Map top of canvas texture (uv.y=1, hot nozzle base) to z~0 at pipe exit and bottom (uv.y=0, faded tip) to z=-length
      p.rotateX(Math.PI / 2);
      p.translate(0, 0, -length * 0.48);
      p.rotateZ((i * Math.PI) / 4);
      finGeos.push(p);
    }
    const merged = new THREE.BufferGeometry();
    const pos = [];
    const uv = [];
    for (const fg of finGeos) {
      const pa = fg.attributes.position;
      const ua = fg.attributes.uv;
      const idx = fg.index;
      for (let k = 0; k < idx.count; k++) {
        const vi = idx.getX(k);
        pos.push(pa.getX(vi), pa.getY(vi), pa.getZ(vi));
        uv.push(ua.getX(vi), ua.getY(vi));
      }
      fg.dispose();
    }
    merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    merged.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return merged;
  };

  const outerGeo = buildStarFlameGeo(0.24, 0.78);
  const innerGeo = buildStarFlameGeo(0.14, 0.46);

  const makePipeFlame = (tip) => {
    const g = new THREE.Group();
    g.position.set(tip[0], tip[1], tip[2]);
    if (meta.exhaustTipYaw) g.rotation.y = meta.exhaustTipYaw;
    const outer = new THREE.Mesh(outerGeo, outerFlameMat);
    const inner = new THREE.Mesh(innerGeo, innerFlameMat);
    const glow = new THREE.Sprite(nozzleGlowMat);
    glow.position.set(0, 0, -0.02);
    glow.scale.set(0.24, 0.24, 1);
    g.add(outer, inner, glow);
    g.userData = { outer, inner, glow };
    rollPivot.add(g);
    return g;
  };

  const pipeFlames = tipCoords.map(makePipeFlame);

  // Bright red glowing brake light lenses & halos for every car model
  let brakeLensMat = null;
  let brakeHaloMat = null;
  const brakeLightObjs = [];
  if (Array.isArray(meta.brakeLightLenses) && meta.brakeLightLenses.length) {
    brakeLensMat = new THREE.MeshBasicMaterial({
      color: 0xff2424,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false
    });
    brakeHaloMat = new THREE.SpriteMaterial({
      map: getSharedBrakeGlowTexture(),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false
    });
    for (const lens of meta.brakeLightLenses) {
      const strip = new THREE.Mesh(new THREE.PlaneGeometry(lens.w, lens.h), brakeLensMat);
      strip.rotation.y = Math.PI;
      strip.position.set(lens.x, lens.y, lens.z);
      const halo = new THREE.Sprite(brakeHaloMat);
      halo.position.set(lens.x, lens.y, lens.z - 0.04);
      halo.scale.set(lens.w * 1.45, lens.h * 3.0, 1);
      rollPivot.add(strip, halo);
      brakeLightObjs.push(strip, halo);
    }
  }

  let wheelSpinAccum = 0;
  let flameTimer = 0;
  let flameMaxDur = 0.25;
  const _tireScratch = new THREE.Vector3();

  return {
    root: carRoot,
    chassisPivot,
    getTireContactPositions(outPositions, rearOnly = true) {
      carRoot.updateMatrixWorld(true);
      let idx = 0;
      for (const w of wheels) {
        if (rearOnly && w.isFront) continue;
        if (!outPositions[idx]) outPositions[idx] = new THREE.Vector3();
        _tireScratch.set(0, -w.radius + 0.04, -0.14);
        w.steerPivot.localToWorld(_tireScratch);
        outPositions[idx].copy(_tireScratch);
        idx++;
      }
      outPositions.length = idx;
      return outPositions;
    },
    triggerBackfire(duration = 0.24) {
      flameMaxDur = duration;
      flameTimer = Math.max(flameTimer, duration);
    },
    updateVisuals({
      dt,
      speed,
      steerAngle = 0,
      pitch,
      roll,
      flipPitch = 0,
      flipRoll = 0,
      airHeight = 0,
      braking,
      continuousFlame = 0
    }) {
      const dAngle = (speed / 0.26) * dt;
      wheelSpinAccum += dAngle;
      for (const w of wheels) {
        w.spinPivot.rotation.x = wheelSpinAccum;
        if (w.isFront) w.steerPivot.rotation.y = steerAngle;
      }

      if (Math.abs(flipRoll) > 0.04 || Math.abs(flipPitch) > 0.04 || airHeight > 0.01) {
        rollPivot.rotation.x = pitch + flipPitch;
        rollPivot.rotation.z = roll + flipRoll;
        rollPivot.updateMatrix();
        const e = rollPivot.matrix.elements;
        const supportH = Math.abs(e[1]) * halfW + Math.abs(e[5]) * halfH + Math.abs(e[9]) * halfL;
        rollPivot.position.y = airHeight + supportH;
      } else {
        rollPivot.rotation.x = THREE.MathUtils.lerp(rollPivot.rotation.x, pitch, 1 - Math.exp(-10 * dt));
        rollPivot.rotation.z = THREE.MathUtils.lerp(rollPivot.rotation.z, roll, 1 - Math.exp(-10 * dt));
        const tiltLift =
          Math.abs(Math.sin(rollPivot.rotation.z)) * halfW * 0.18 +
          Math.abs(Math.sin(rollPivot.rotation.x)) * halfL * 0.12 +
          0.025;
        rollPivot.position.y = THREE.MathUtils.lerp(rollPivot.position.y, halfH + tiltLift, 1 - Math.exp(-16 * dt));
      }

      if (rearLightMat) {
        if (rearLightMat.emissive) rearLightMat.emissive.setHex(0xff1414);
        if (rearLightMat.emissiveIntensity !== undefined) {
          rearLightMat.emissiveIntensity = braking ? 4.2 : 0.65;
        }
      }
      if (brakeLensMat && brakeHaloMat) {
        brakeLensMat.opacity = braking ? 0.92 : 0;
        brakeHaloMat.opacity = braking ? 0.85 : 0;
        for (const obj of brakeLightObjs) obj.visible = Boolean(braking);
      }

      if (flameTimer > 0) flameTimer = Math.max(0, flameTimer - dt);
      const pulseAlpha = flameTimer > 0 ? flameTimer / (flameMaxDur || 0.24) : 0;
      const fireStrength = Math.max(pulseAlpha, continuousFlame);

      if (fireStrength > 0.02) {
        const flicker = 0.72 + Math.random() * 0.58;
        const pulseW = 0.85 + Math.random() * 0.25;
        outerFlameMat.opacity = Math.min(0.95, fireStrength * (0.82 + Math.random() * 0.22));
        innerFlameMat.opacity = Math.min(1.0, fireStrength * (0.9 + Math.random() * 0.25));
        nozzleGlowMat.opacity = Math.min(0.9, fireStrength * 0.85);
        const xy = (0.72 + fireStrength * 0.42) * pulseW;
        const zLen = (0.55 + fireStrength * 0.92) * flicker;
        for (const pf of pipeFlames) {
          pf.visible = true;
          pf.scale.set(xy, xy, zLen);
          pf.userData.outer.rotation.z += dt * 19.0;
          pf.userData.inner.rotation.z -= dt * 24.0;
        }
      } else {
        outerFlameMat.opacity = 0;
        innerFlameMat.opacity = 0;
        nozzleGlowMat.opacity = 0;
        for (const pf of pipeFlames) pf.visible = false;
      }
    }
  };
}
