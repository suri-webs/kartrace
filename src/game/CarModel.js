import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { decimateGeometry, mergeIndexedGeometries } from './GeometryOptimizer.js';
import { getCarMeta } from '../data/carCatalog.js';
import { parseGlbFromCache } from './AssetCache.js';
import { upgradeToClearcoatFlakeMaterial } from './ClearcoatFlakeShader.js';

const cachedCars = new Map();
const pendingCarLoads = new Map();
const aiDecimatedGeoCache = new Map();
const cachedCarRainPts = new Map();
let carTextureAnisotropy = 4;
let sharedShadowTex = null;
let sharedCarLoader = null;

function getSharedCarLoader() {
  if (!sharedCarLoader) {
    sharedCarLoader = new GLTFLoader();
    sharedCarLoader.setMeshoptDecoder(MeshoptDecoder);
  }
  return sharedCarLoader;
}

export function setCarTextureAnisotropy(val) {
  carTextureAnisotropy = Math.max(1, Math.min(4, Number(val) || 4));
}
let sharedGlassMat = null;
let sharedCockpitGlassMat = null;
let sharedCrackedGlassMat = null;
let sharedFlameTex = null;
let sharedCoreTex = null;
let sharedNozzleGlowTex = null;
let sharedBrakeGlowTex = null;
let sharedHeadlightGlowTex = null;
let sharedHeadlightBeamTex = null;
let sharedTaillightPoolTex = null;

function getSharedHeadlightGlowTexture() {
  if (sharedHeadlightGlowTex) return sharedHeadlightGlowTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0.0, 'rgba(255, 248, 224, 1.0)');
  g.addColorStop(0.28, 'rgba(255, 214, 132, 0.78)');
  g.addColorStop(0.62, 'rgba(255, 168, 64, 0.24)');
  g.addColorStop(1.0, 'rgba(220, 120, 28, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  sharedHeadlightGlowTex = new THREE.CanvasTexture(c);
  sharedHeadlightGlowTex.colorSpace = THREE.SRGBColorSpace;
  return sharedHeadlightGlowTex;
}

function getSharedHeadlightBeamTexture() {
  if (sharedHeadlightBeamTex) return sharedHeadlightBeamTex;
  const W = 256;
  const H = 256;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(W, H);
  const data = img.data;

  const smoothstep = (e0, e1, x) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  for (let y = 0; y < H; y++) {
    // v = 0 at bumper edge (y = H - 1), v = 1 at far tip of throw (y = 0)
    const v = 1 - y / (H - 1);
    const rampIn = smoothstep(0.0, 0.085, v);
    const longFade = Math.pow(Math.max(0, 1 - v), 1.12);
    const edgeOut = smoothstep(1.0, 0.68, v);

    // Wide spreading fan envelope so outer edges melt invisibly into dark asphalt
    const fanHalf = 0.16 + 0.78 * Math.pow(v, 0.82);

    for (let x = 0; x < W; x++) {
      const nx = (x - (W - 1) * 0.5) / ((W - 1) * 0.5); // [-1, 1]
      const absX = Math.abs(nx);

      // Twin headlight emitters near front bumper corners gently flaring outward forward
      const beamCenter = 0.068 + 0.095 * v;
      const beamSigma = 0.105 + 0.245 * Math.pow(v, 0.88);
      const dxL = (nx + beamCenter) / beamSigma;
      const dxR = (nx - beamCenter) / beamSigma;
      const twinCore = Math.exp(-dxL * dxL * 1.45) + Math.exp(-dxR * dxR * 1.45);

      // Broad warm low-beam side spill across surrounding lanes & curbs
      const spillW = nx / (0.20 + 0.42 * Math.pow(v, 0.78));
      const wideSpill = Math.exp(-spillW * spillW * 1.55) * 0.52;

      // Lateral feather so quad border alpha is strictly 0
      const latMask = 1 - smoothstep(fanHalf * 0.45, Math.min(0.98, fanHalf + 0.04), absX);

      const raw = (twinCore * 0.72 + wideSpill) * rampIn * longFade * edgeOut * latMask;
      const inten = Math.max(0, Math.min(1, raw * 0.92));

      // Warm halogen gold near lenses -> rich amber mid-throw -> warm dusk orange outer falloff
      const hot = smoothstep(0.32, 0.92, inten);
      const mid = smoothstep(0.06, 0.58, inten);
      const r = 215 + 40 * mid;
      const g = 108 + 76 * mid + 46 * hot;
      const b = 26 + 52 * mid + 92 * hot;

      const idx = (y * W + x) * 4;
      data[idx] = Math.round(r);
      data[idx + 1] = Math.round(g);
      data[idx + 2] = Math.round(b);
      data[idx + 3] = Math.round(Math.pow(inten, 0.92) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);

  sharedHeadlightBeamTex = new THREE.CanvasTexture(c);
  sharedHeadlightBeamTex.colorSpace = THREE.SRGBColorSpace;
  sharedHeadlightBeamTex.minFilter = THREE.LinearMipmapLinearFilter;
  sharedHeadlightBeamTex.magFilter = THREE.LinearFilter;
  return sharedHeadlightBeamTex;
}

function getSharedTaillightPoolTexture() {
  if (sharedTaillightPoolTex) return sharedTaillightPoolTex;
  const W = 128;
  const H = 128;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  const drawTail = (cx, cy, rx, ry, alpha) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, 2, 0, 0, rx);
    g.addColorStop(0.0, `rgba(255, 72, 46, ${alpha})`);
    g.addColorStop(0.35, `rgba(235, 34, 22, ${alpha * 0.55})`);
    g.addColorStop(0.72, `rgba(145, 14, 10, ${alpha * 0.16})`);
    g.addColorStop(1.0, 'rgba(80, 6, 4, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  drawTail(W * 0.34, H * 0.66, 36, 44, 0.80);
  drawTail(W * 0.66, H * 0.66, 36, 44, 0.80);
  drawTail(W * 0.50, H * 0.56, 48, 46, 0.44);

  ctx.globalCompositeOperation = 'destination-in';
  const mask = ctx.createRadialGradient(W * 0.5, H * 0.54, 8, W * 0.5, H * 0.52, W * 0.48);
  mask.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  mask.addColorStop(0.65, 'rgba(255, 255, 255, 0.72)');
  mask.addColorStop(1.0, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'source-over';

  sharedTaillightPoolTex = new THREE.CanvasTexture(c);
  sharedTaillightPoolTex.colorSpace = THREE.SRGBColorSpace;
  return sharedTaillightPoolTex;
}
let sharedUnitPanelGeo = null;
const sharedPanelMatCache = new Map();
let sharedIceMat = null;
let sharedIceCoreGeo = null;
let sharedIceShardGeo = null;
let sharedTurretBaseGeo = null;
let sharedTurretBaseMat = null;

function getSharedFreezeAssets() {
  if (!sharedIceMat) {
    sharedIceMat = new THREE.MeshPhongMaterial({
      color: 0xbae6fd,
      emissive: 0x0284c7,
      emissiveIntensity: 0.42,
      transparent: true,
      opacity: 0.56,
      shininess: 95,
      flatShading: true
    });
  }
  if (!sharedIceCoreGeo) sharedIceCoreGeo = new THREE.DodecahedronGeometry(1.15, 0);
  if (!sharedIceShardGeo) sharedIceShardGeo = new THREE.ConeGeometry(0.28, 0.85, 5);
  return { iceMat: sharedIceMat, iceCoreGeo: sharedIceCoreGeo, iceShardGeo: sharedIceShardGeo };
}

function getSharedTurretBaseAssets() {
  if (!sharedTurretBaseGeo) sharedTurretBaseGeo = new THREE.CylinderGeometry(0.095, 0.125, 0.036, 14);
  if (!sharedTurretBaseMat) sharedTurretBaseMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  return { geo: sharedTurretBaseGeo, mat: sharedTurretBaseMat };
}

function getSharedPanelGeometry() {
  if (!sharedUnitPanelGeo) sharedUnitPanelGeo = new THREE.BoxGeometry(1, 1, 1);
  return sharedUnitPanelGeo;
}

function getSharedPanelMaterial(colorHex) {
  const key = Number(colorHex) || 0x334155;
  let mat = sharedPanelMatCache.get(key);
  if (!mat) {
    mat = new THREE.MeshLambertMaterial({ color: key });
    sharedPanelMatCache.set(key, mat);
  }
  return mat;
}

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

  const drawLobe = (cx, cy, rx, ry, innerCol, midCol, outerCol = 'rgba(255,35,0,0)') => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx / 64, ry / 128);
    const g = ctx.createRadialGradient(0, 0, 1, 0, 0, 128);
    g.addColorStop(0, innerCol);
    g.addColorStop(0.42, midCol);
    g.addColorStop(1, outerCol);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 128, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  // Long turbulent outer amber-crimson tail fading cleanly at tip
  drawLobe(64, 134, 38, 122, 'rgba(255, 165, 38, 0.85)', 'rgba(255, 62, 0, 0.46)');
  // Asymmetric wispy outer shear tongues for organic roaring flame shape
  drawLobe(50, 152, 22, 92, 'rgba(255, 125, 20, 0.68)', 'rgba(220, 32, 0, 0.28)');
  drawLobe(78, 148, 21, 96, 'rgba(255, 138, 28, 0.66)', 'rgba(225, 36, 0, 0.28)');
  drawLobe(60, 188, 16, 62, 'rgba(255, 95, 18, 0.52)', 'rgba(185, 22, 0, 0)');
  drawLobe(69, 198, 13, 52, 'rgba(255, 85, 12, 0.42)', 'rgba(165, 18, 0, 0)');
  // Intense hot gold-white combustion throat
  drawLobe(64, 72, 30, 56, 'rgba(255, 248, 195, 0.96)', 'rgba(255, 148, 26, 0.62)');
  // Shock-diamond bright nodes along jet spine
  drawLobe(64, 118, 17, 26, 'rgba(255, 240, 175, 0.88)', 'rgba(255, 132, 20, 0.22)');
  drawLobe(64, 162, 12, 20, 'rgba(255, 210, 120, 0.68)', 'rgba(255, 90, 10, 0.14)');
  // Electric blue-violet oxygen-rich collar right at the silencer lip
  drawLobe(64, 24, 30, 22, 'rgba(225, 248, 255, 0.96)', 'rgba(80, 178, 255, 0.56)', 'rgba(60, 110, 255, 0)');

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

  const drawNode = (cx, cy, rx, ry, inner, mid) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx / 48, ry / 96);
    const g = ctx.createRadialGradient(0, 0, 1, 0, 0, 96);
    g.addColorStop(0, inner);
    g.addColorStop(0.36, mid);
    g.addColorStop(1, 'rgba(70, 145, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 96, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  // Sharp white-cyan supersonic jet spine with crisp Mach shock diamonds
  drawNode(48, 56, 26, 58, 'rgba(255, 255, 255, 1.0)', 'rgba(185, 236, 255, 0.78)');
  drawNode(48, 108, 18, 34, 'rgba(255, 255, 255, 0.92)', 'rgba(130, 210, 255, 0.56)');
  drawNode(48, 146, 12, 24, 'rgba(235, 248, 255, 0.72)', 'rgba(90, 175, 255, 0.28)');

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
  sharedGlassMat = new THREE.MeshStandardMaterial({
    color: 0x0b1728,
    roughness: 0.08,
    metalness: 0.16,
    envMapIntensity: 1.45,
    transparent: true,
    opacity: 0.54,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  return sharedGlassMat;
}

function getSharedCockpitGlassMaterial() {
  if (sharedCockpitGlassMat) return sharedCockpitGlassMat;
  sharedCockpitGlassMat = new THREE.MeshLambertMaterial({
    color: 0x162436,
    transparent: true,
    opacity: 0.14,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  return sharedCockpitGlassMat;
}

function getSharedCrackedGlassMaterial() {
  if (sharedCrackedGlassMat) return sharedCrackedGlassMat;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(18, 28, 42, 0.58)';
  ctx.fillRect(0, 0, 256, 256);

  // Spiderweb shattered windshield fractures from corner impact
  const cx = 165;
  const cy = 115;
  ctx.strokeStyle = 'rgba(226, 240, 255, 0.85)';
  ctx.lineWidth = 1.6;
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * Math.PI * 2 + Math.sin(i * 3.1) * 0.12;
    const len = 45 + ((i * 37) % 85);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * len * 0.5, cy + Math.sin(ang) * len * 0.5);
    ctx.lineTo(cx + Math.cos(ang + 0.08) * len, cy + Math.sin(ang + 0.08) * len);
    ctx.stroke();
  }
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = 'rgba(200, 225, 250, 0.65)';
  for (const r of [16, 34, 56, 82]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  sharedCrackedGlassMat = new THREE.MeshLambertMaterial({
    map: tex,
    color: 0xdce7f5,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  return sharedCrackedGlassMat;
}

function computeVisibleBox(rootObj, hideMats = []) {
  const box = new THREE.Box3();
  const hideSet = new Set(hideMats);
  const meshBox = new THREE.Box3();
  rootObj.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    const matName = (obj.material?.name || '').toLowerCase();
    if (hideSet.has(matName)) return;
    if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
    meshBox.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
    box.union(meshBox);
  });
  return box;
}

export function isCarModelLoaded(carId = 'cartoon_sports') {
  const meta = getCarMeta(carId);
  return cachedCars.has(meta.id);
}

export async function preloadCarModel(carIdOrMeta = 'cartoon_sports', onProgress = null) {
  const meta = typeof carIdOrMeta === 'string' ? getCarMeta(carIdOrMeta) : carIdOrMeta;
  if (cachedCars.has(meta.id)) {
    if (onProgress) onProgress(1);
    return cachedCars.get(meta.id);
  }
  if (pendingCarLoads.has(meta.id)) {
    return pendingCarLoads.get(meta.id);
  }

  const loadPromise = (async () => {
    const loader = getSharedCarLoader();
    const gltf = await parseGlbFromCache(loader, meta.file, onProgress);

    // Restore KHR_materials_pbrSpecularGlossiness colors dropped by Three.js GLTFLoader (e.g. Cartoon GT)
    const jsonMats = gltf.parser?.json?.materials;
    if (Array.isArray(jsonMats)) {
      const specGlossByName = new Map();
      for (const jm of jsonMats) {
        const sg = jm?.extensions?.KHR_materials_pbrSpecularGlossiness;
        if (sg && jm.name) specGlossByName.set(jm.name, sg);
      }
      if (specGlossByName.size > 0) {
        const texTasks = [];
        const texCache = new Map();
        const loadSgTex = (texIdx) => {
          if (!texCache.has(texIdx)) {
            texCache.set(
              texIdx,
              gltf.parser.getDependency('texture', texIdx).then((tex) => {
                if (tex) tex.colorSpace = THREE.SRGBColorSpace;
                return tex;
              })
            );
          }
          return texCache.get(texIdx);
        };
        gltf.scene.traverse((obj) => {
          if (!obj.isMesh || !obj.material) return;
          const m = obj.material;
          const sg = specGlossByName.get(m.name);
          if (!sg) return;
          if (sg.diffuseTexture && typeof sg.diffuseTexture.index === 'number' && !m.map) {
            texTasks.push(
              loadSgTex(sg.diffuseTexture.index).then((tex) => {
                if (tex) {
                  m.map = tex;
                  m.needsUpdate = true;
                }
              })
            );
          }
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
        if (texTasks.length) await Promise.all(texTasks);
      }
    }

    // Downscale oversized 2K/4K textures (eliminates GPU VRAM stutter) & set anisotropy for crisp angles
    const hasDomCanvas = typeof document !== 'undefined' && typeof document.createElement === 'function';
    const resizedTexCache = new Map();
    const shrinkCarTexture = (tex, maxDim) => {
      if (!tex || !tex.image || !hasDomCanvas) return tex;
      const w = tex.image.width || 0;
      const h = tex.image.height || 0;
      if (w <= maxDim && h <= maxDim) {
        tex.anisotropy = carTextureAnisotropy;
        tex.needsUpdate = true;
        return tex;
      }
      const cacheKey = `${tex.uuid}_${maxDim}`;
      if (resizedTexCache.has(cacheKey)) return resizedTexCache.get(cacheKey);
      try {
        const scale = maxDim / Math.max(w, h);
        const nw = Math.max(16, Math.round(w * scale));
        const nh = Math.max(16, Math.round(h * scale));
        const c = document.createElement('canvas');
        c.width = nw;
        c.height = nh;
        const ctx = c.getContext('2d');
        if (!ctx) return tex;
        ctx.drawImage(tex.image, 0, 0, nw, nh);
        const out = new THREE.CanvasTexture(c);
        out.colorSpace = tex.colorSpace;
        out.wrapS = tex.wrapS;
        out.wrapT = tex.wrapT;
        out.flipY = tex.flipY;
        out.anisotropy = carTextureAnisotropy;
        out.needsUpdate = true;
        resizedTexCache.set(cacheKey, out);
        tex.dispose();
        return out;
      } catch {
        return tex;
      }
    };

    gltf.scene.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      const m = obj.material;
      if (m.map) m.map = shrinkCarTexture(m.map, 1024);
      if (m.emissiveMap) m.emissiveMap = shrinkCarTexture(m.emissiveMap, 1024);
      for (const pbrKey of ['roughnessMap', 'metalnessMap', 'normalMap', 'aoMap']) {
        if (m[pbrKey]) m[pbrKey] = shrinkCarTexture(m[pbrKey], 512);
      }
      m.needsUpdate = true;
    });

    // Compute raw scale so we can decimate ultra-dense meshes cleanly ONCE at load time
    const prevSceneRotY = gltf.scene.rotation.y;
    if (meta.modelRotY) gltf.scene.rotation.y = meta.modelRotY;
    gltf.scene.updateMatrixWorld(true);
    const rawBox = computeVisibleBox(gltf.scene, meta.hideAlwaysMats);
    const rawSize = new THREE.Vector3();
    rawBox.getSize(rawSize);
    const rawLength = rawSize.z;
    const normScale = meta.targetLength / (rawLength || 1);
    if (meta.modelRotY) {
      gltf.scene.rotation.y = prevSceneRotY;
      gltf.scene.updateMatrixWorld(true);
    }

    if (meta.decimateCell > 0) {
      const rawCell = meta.decimateCell / normScale;
      const worldScale = new THREE.Vector3();
      if (meta.smoothDecimate) {
        // Merge multi-chunk Sketchfab sculpts (e.g. Moonlace Carriage) before watertight decimation so zero seam cracks appear
        const mergeMeshes = [];
        let hostMesh = null;
        gltf.scene.traverse((obj) => {
          if (!obj.isMesh || !obj.geometry?.attributes?.position) return;
          mergeMeshes.push(obj);
          if (!hostMesh) hostMesh = obj;
        });
        if (hostMesh && mergeMeshes.length > 0) {
          const invHost = new THREE.Matrix4().copy(hostMesh.matrixWorld).invert();
          const baked = mergeMeshes.map((m) => {
            const g = m.geometry.clone();
            if (m !== hostMesh) {
              const rel = new THREE.Matrix4().multiplyMatrices(invHost, m.matrixWorld);
              g.applyMatrix4(rel);
            }
            return g;
          });
          const merged = mergeIndexedGeometries(baked);
          for (const g of baked) {
            if (g !== merged) g.dispose?.();
          }
          if (merged) {
            hostMesh.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), worldScale);
            const nodeScale = Math.max(Math.abs(worldScale.x), Math.abs(worldScale.y), Math.abs(worldScale.z)) || 1;
            hostMesh.geometry.dispose?.();
            hostMesh.geometry = decimateGeometry(merged, rawCell / nodeScale, { smoothSculpt: true });
            for (let i = 1; i < mergeMeshes.length; i++) {
              const extra = mergeMeshes[i];
              extra.geometry?.dispose?.();
              extra.removeFromParent();
            }
          }
        }
      } else {
        const exhaustKey = meta.exhaustNode ? meta.exhaustNode.toLowerCase() : '';
        gltf.scene.traverse((obj) => {
          if (!obj.isMesh || !obj.geometry) return;
          const cleanN = (obj.name || '').toLowerCase();
          const matN = (obj.material?.name || '').toLowerCase();
          if (exhaustKey && (cleanN.includes(exhaustKey) || matN.includes(exhaustKey))) return;
          if (/glass|window|headlight|light|lamp/.test(cleanN) || /glass|window|headlight|light|lamp/.test(matN)) return;
          const triCount = obj.geometry.index
            ? obj.geometry.index.count / 3
            : obj.geometry.attributes.position.count / 3;
          if (triCount > 3200) {
            obj.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), worldScale);
            const nodeScale = Math.max(Math.abs(worldScale.x), Math.abs(worldScale.y), Math.abs(worldScale.z)) || 1;
            obj.geometry = decimateGeometry(obj.geometry, rawCell / nodeScale, { smoothSculpt: false });
          }
        });
      }
    }

    cachedCars.set(meta.id, gltf);
    return gltf;
  })();

  pendingCarLoads.set(meta.id, loadPromise);
  try {
    return await loadPromise;
  } finally {
    pendingCarLoads.delete(meta.id);
  }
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

function getCarFlakeOptions(meta, mat, isClearcoatTrim = false) {
  const style = meta?.coatStyle || 'metallic';
  if (style === 'wood_satin' || (meta?.isWoodCar && style !== 'coachwork')) {
    return {
      roughness: 0.44,
      metalness: 0.03,
      envMapIntensity: 0.72,
      clearcoat: 0.42,
      clearcoatRoughness: 0.24,
      flakeConfig: {
        space: 'object',
        flakeScale: 68.0,
        flakeIntensity: 0.0,
        flakeSparkle: 0.0,
        flopStrength: 0.04,
        orangePeel: 0.003
      }
    };
  }
  if (isClearcoatTrim) {
    return {
      roughness: mat?.roughnessMap ? Math.min(mat.roughness ?? 1.0, 0.85) : 0.28,
      metalness: mat?.metalnessMap ? Math.max(mat.metalness ?? 1.0, 0.85) : 0.20,
      envMapIntensity: 0.92,
      clearcoat: 0.84,
      clearcoatRoughness: 0.09,
      flakeConfig: {
        space: 'object',
        flakeScale: 108.0,
        flakeIntensity: 0.06,
        flakeSparkle: 0.14,
        flopStrength: 0.08,
        orangePeel: 0.008
      }
    };
  }
  if (style === 'coachwork') {
    return {
      roughness: mat?.roughnessMap ? Math.min(mat.roughness ?? 1.0, 0.88) : 0.24,
      metalness: mat?.metalnessMap ? Math.max(mat.metalness ?? 1.0, 0.88) : 0.48,
      envMapIntensity: 0.95,
      clearcoat: 0.78,
      clearcoatRoughness: 0.11,
      flakeConfig: {
        space: 'object',
        flakeScale: 92.0,
        flakeIntensity: 0.24,
        flakeSparkle: 0.42,
        flopStrength: 0.10,
        orangePeel: 0.009
      }
    };
  }
  if (style === 'supercar_candy') {
    return {
      roughness: mat?.roughnessMap ? Math.min(mat.roughness ?? 1.0, 0.82) : 0.17,
      metalness: mat?.metalnessMap ? Math.max(mat.metalness ?? 1.0, 0.90) : 0.74,
      envMapIntensity: 1.08,
      clearcoat: 0.95,
      clearcoatRoughness: 0.055,
      flakeConfig: {
        space: 'object',
        flakeScale: 160.0,
        flakeIntensity: 0.44,
        flakeSparkle: 0.38,
        flopStrength: 0.22,
        orangePeel: 0.007
      }
    };
  }
  if (style === 'metallic_atlas') {
    return {
      roughness: mat?.roughnessMap ? Math.min(mat.roughness ?? 1.0, 0.90) : 0.21,
      metalness: mat?.metalnessMap ? Math.max(mat.metalness ?? 1.0, 0.90) : 0.62,
      envMapIntensity: 1.0,
      clearcoat: 0.88,
      clearcoatRoughness: 0.075,
      flakeConfig: {
        space: 'object',
        flakeScale: 150.0,
        flakeIntensity: 0.36,
        flakeSparkle: 0.30,
        flopStrength: 0.16,
        orangePeel: 0.007
      }
    };
  }
  // 'showcar_metallic' & 'metallic'
  const isShowcar = style === 'showcar_metallic';
  return {
    roughness: mat?.roughnessMap ? Math.min(mat.roughness ?? 1.0, 0.85) : 0.19,
    metalness: mat?.metalnessMap ? Math.max(mat.metalness ?? 1.0, 0.90) : (isShowcar ? 0.70 : 0.64),
    envMapIntensity: isShowcar ? 1.06 : 1.0,
    clearcoat: isShowcar ? 0.92 : 0.88,
    clearcoatRoughness: isShowcar ? 0.065 : 0.075,
    flakeConfig: {
      space: 'object',
      flakeScale: isShowcar ? 155.0 : 148.0,
      flakeIntensity: isShowcar ? 0.42 : 0.38,
      flakeSparkle: isShowcar ? 0.36 : 0.32,
      flopStrength: isShowcar ? 0.18 : 0.15,
      orangePeel: 0.007
    }
  };
}

function optimizeCarMaterial(obj, meta, liveryColor, isPlayer, cleanObjName = '', parentCleanName = '', instMatCache = null) {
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

  const isGlassNode =
    Array.isArray(meta.glassNodes) &&
    (meta.glassNodes.includes(cleanObjName) || meta.glassNodes.includes(parentCleanName));
  if (isGlassNode || (mat.transmission && mat.transmission > 0) || meta.glassMats.includes(matName)) {
    obj.material = getSharedGlassMaterial();
    obj.material.name = mat.name;
    return null;
  }

  if (Array.isArray(meta.forceOpaqueMats) && meta.forceOpaqueMats.includes(matName)) {
    const oKey = `opaque::${mat.uuid || matName}`;
    let opaqueMat = instMatCache?.get(oKey);
    if (!opaqueMat) {
      opaqueMat = mat.clone();
      opaqueMat.transparent = false;
      opaqueMat.depthWrite = true;
      opaqueMat.alphaTest = meta.forceOpaqueAlphaTest ?? 0.2;
      opaqueMat.name = mat.name;
      instMatCache?.set(oKey, opaqueMat);
    }
    obj.material = opaqueMat;
  }

  const isWheelOrSeatNode =
    (Array.isArray(meta.wheelNodes) && meta.wheelNodes.some((w) => cleanObjName.includes(w) || parentCleanName.includes(w))) ||
    cleanObjName.includes('wheel') || cleanObjName.includes('tire') || cleanObjName.includes('rim') || cleanObjName.includes('seat') ||
    parentCleanName.includes('wheel') || parentCleanName.includes('tire') || parentCleanName.includes('rim') || parentCleanName.includes('seat');
  const isPaintList = Array.isArray(meta.paintMats) && meta.paintMats.includes(matName);
  const isPrimaryPaint = Boolean(meta.paintMat) && matName === meta.paintMat;
  const isClearcoatTrim = Array.isArray(meta.clearcoatTrimMats) && meta.clearcoatTrimMats.includes(matName) && !isWheelOrSeatNode;

  if ((isPrimaryPaint || isPaintList || isClearcoatTrim) && !isWheelOrSeatNode) {
    const activeSrc = obj.material;
    const pKey = `${isClearcoatTrim ? 'trim' : 'paint'}::${activeSrc.uuid || matName}::${liveryColor || ''}`;
    let paintMat = instMatCache?.get(pKey);
    if (!paintMat) {
      const flakeOpts = getCarFlakeOptions(meta, activeSrc, isClearcoatTrim);
      paintMat = upgradeToClearcoatFlakeMaterial(activeSrc, {
        clone: true,
        ...flakeOpts
      });
      if (!isClearcoatTrim) {
        if (liveryColor && (isPrimaryPaint || !activeSrc.map)) {
          paintMat.color.set(liveryColor);
        }
        if (paintMat.color) paintMat.color.multiplyScalar(0.90);
      }
      if (paintMat.envMapIntensity !== undefined) {
        paintMat.envMapIntensity = isPlayer ? flakeOpts.envMapIntensity : flakeOpts.envMapIntensity * 0.94;
      }
      paintMat.name = mat.name;
      instMatCache?.set(pKey, paintMat);
    }
    obj.material = paintMat;
    return null;
  }

  const rearLightNodes = Array.isArray(meta.rearLightNodes)
    ? meta.rearLightNodes
    : (meta.rearLightNode ? [meta.rearLightNode] : []);
  const isRearLightNode =
    rearLightNodes.includes(cleanObjName) || rearLightNodes.includes(parentCleanName);
  if ((meta.rearLightMat && matName === meta.rearLightMat) || isRearLightNode) {
    const rMat = obj.material.clone();
    rMat.name = mat.name;
    rMat.userData.origColorHex = rMat.color ? rMat.color.getHex() : 0xffffff;
    rMat.userData.origEmissiveHex = rMat.emissive ? rMat.emissive.getHex() : 0x000000;
    rMat.toneMapped = false;
    obj.material = rMat;
    return rMat;
  }

  // Lightweight high-quality PBR materials for non-paint trim, wheels, and interior
  const activeMat = obj.material;
  const stdKey = `std::${activeMat.uuid || matName}`;
  let cloned = instMatCache?.get(stdKey);
  if (!cloned) {
    cloned = activeMat.clone();
    cloned.name = activeMat.name;
    const isTrimOrWheel = isWheelOrSeatNode || matName.includes('wheel') || matName.includes('rim') || matName.includes('tire') || matName.includes('light');
    if (cloned.color) {
      cloned.color.multiplyScalar(isTrimOrWheel ? 0.94 : 0.88);
    }
    if (cloned.envMapIntensity !== undefined) cloned.envMapIntensity = isPlayer ? 0.72 : 0.56;
    if ('clearcoat' in cloned) cloned.clearcoat = 0;
    if ('sheen' in cloned) cloned.sheen = 0;
    if ('iridescence' in cloned) cloned.iridescence = 0;
    instMatCache?.set(stdKey, cloned);
  }
  obj.material = cloned;
  return null;
}

let richCarShadowTex = null;
const HEADLIGHT_LENS_OFFSETS = {
  cartoon_sports: [[-0.48, -0.02, 1.38], [0.48, -0.02, 1.38]],
  awesome_jdm: [[-0.56, -0.06, 1.40], [0.56, -0.06, 1.40]],
  fennec: [[-0.50, -0.06, 1.45], [0.50, -0.06, 1.45]],
  cyberpunk: [[-0.48, -0.19, 1.46], [0.48, -0.19, 1.46]],
  modern_sports: [[-0.63, 0.08, 1.28], [0.63, 0.08, 1.28]],
  cartoon_racer: [[-0.52, -0.06, 1.38], [0.52, -0.06, 1.38]],
  flintstone: [[-0.46, -0.20, 0.90], [0.46, -0.20, 0.90]],
  steam_car: [[-0.44, -0.22, 1.24], [0.44, -0.22, 1.24]]
};
/**
 * Build a silky-soft feathered chassis + four-wheel ambient occlusion shadow texture.
 * @returns {THREE.CanvasTexture}
 */
function getCarShadowTexture() {
  if (richCarShadowTex) return richCarShadowTex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);

  // Soft wide ambient penumbra
  ctx.save();
  ctx.translate(128, 128);
  ctx.scale(0.92, 1.0);
  const outer = ctx.createRadialGradient(0, 0, 12, 0, 0, 124);
  outer.addColorStop(0.0, 'rgba(0, 0, 0, 0.68)');
  outer.addColorStop(0.28, 'rgba(0, 0, 0, 0.52)');
  outer.addColorStop(0.55, 'rgba(0, 0, 0, 0.25)');
  outer.addColorStop(0.78, 'rgba(0, 0, 0, 0.08)');
  outer.addColorStop(0.92, 'rgba(0, 0, 0, 0.018)');
  outer.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = outer;
  ctx.beginPath();
  ctx.arc(0, 0, 124, 0, Math.PI * 2);
  ctx.fill();

  // Soft elongated underbody contact core
  ctx.scale(0.74, 0.86);
  const core = ctx.createRadialGradient(0, 0, 8, 0, 0, 112);
  core.addColorStop(0.0, 'rgba(0, 0, 0, 0.44)');
  core.addColorStop(0.50, 'rgba(0, 0, 0, 0.20)');
  core.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(0, 0, 112, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Subtle soft wheel grounding pools
  for (const [wx, wz] of [[72, 62], [184, 62], [72, 194], [184, 194]]) {
    const wg = ctx.createRadialGradient(wx, wz, 3, wx, wz, 42);
    wg.addColorStop(0.0, 'rgba(0, 0, 0, 0.24)');
    wg.addColorStop(0.55, 'rgba(0, 0, 0, 0.08)');
    wg.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = wg;
    ctx.beginPath();
    ctx.arc(wx, wz, 42, 0, Math.PI * 2);
    ctx.fill();
  }

  richCarShadowTex = new THREE.CanvasTexture(c);
  return richCarShadowTex;
}

export function createCarInstance({ carId = 'cartoon_sports', liveryColor = null, isPlayer = false } = {}) {
  const meta = getCarMeta(carId);
  const gltf = cachedCars.get(meta.id);
  if (!gltf) throw new Error(`Car GLB "${meta.id}" must be preloaded first`);

  const carRoot = new THREE.Group();
  const chassisPivot = new THREE.Group();
  carRoot.add(chassisPivot);

  const model = gltf.scene.clone(true);
  if (meta.modelRotY) model.rotation.y = meta.modelRotY;
  model.updateMatrixWorld(true);

  const rawBox = computeVisibleBox(model, meta.hideAlwaysMats);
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
  const preScaledBox = computeVisibleBox(model, meta.hideAlwaysMats);
  const halfW = (preScaledBox.max.x - preScaledBox.min.x) * 0.5;
  const halfH = (preScaledBox.max.y - preScaledBox.min.y) * 0.5;
  const halfL = (preScaledBox.max.z - preScaledBox.min.z) * 0.5;

  const rollPivot = new THREE.Group();
  rollPivot.position.y = halfH;
  chassisPivot.add(rollPivot);

  model.position.y -= halfH;
  rollPivot.add(model);

  const rearLightMats = [];
  const paintMaterials = [];
  const damageMaterials = [];
  const glassMeshes = [];
  const detachMatchMap = new Map();
  const detachPrefixes = Array.isArray(meta.detachParts) ? meta.detachParts : [];
  const instMatCache = new Map();
  let rearSplitCandidate = null;
  let frontAxleNode = null;
  let rearAxleNode = null;
  let flNode = null;
  let frNode = null;
  const wheelMeshesQuad = [];
  const wheelNodeSet = meta.wheelStrategy === 'node_quadrants' && Array.isArray(meta.wheelNodes)
    ? new Set(meta.wheelNodes)
    : null;
  const wheelMeshSeen = new Set();

  model.traverse((obj) => {
    const cleanName = (obj.name || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    if (meta.wheelStrategy === 'axles') {
      if (cleanName.startsWith('cylinder001')) frontAxleNode = obj;
      if (cleanName.startsWith('cylinder003')) rearAxleNode = obj;
    } else if (meta.wheelStrategy === 'named_jdm') {
      if (cleanName === 'frontleftwheel14') flNode = obj;
      if (cleanName === 'frontrightwheel16') frNode = obj;
      if (cleanName === 'rearwheels58') rearAxleNode = obj;
    } else if (wheelNodeSet && wheelNodeSet.has(cleanName)) {
      obj.traverse((c) => {
        if (c.isMesh && !wheelMeshSeen.has(c)) {
          wheelMeshSeen.add(c);
          wheelMeshesQuad.push(c);
        }
      });
    }

    if (!obj.isMesh) return;
    const origMatName = (obj.material?.name || '').toLowerCase();
    obj.castShadow = isPlayer;
    obj.receiveShadow = false;

    // Decimate dense AI meshes cleanly (>8500 tris, fine 0.011 cell) so 3 bots never lag GPU
    if (!isPlayer && obj.geometry) {
      const triCount = obj.geometry.index
        ? obj.geometry.index.count / 3
        : obj.geometry.attributes.position.count / 3;
      if (triCount > 8500) {
        let decGeo = aiDecimatedGeoCache.get(obj.geometry.uuid);
        if (!decGeo) {
          const wScale = new THREE.Vector3();
          obj.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), wScale);
          const objWorldScale = Math.max(Math.abs(wScale.x), Math.abs(wScale.y), Math.abs(wScale.z)) || 1;
          decGeo = decimateGeometry(obj.geometry, 0.011 / objWorldScale);
          aiDecimatedGeoCache.set(obj.geometry.uuid, decGeo);
        }
        obj.geometry = decGeo;
      }
    }

    if ((meta.wheelStrategy === 'quadrants' || meta.wheelStrategy === 'rollers') && origMatName.includes('wheel')) {
      wheelMeshesQuad.push(obj);
    }

    if (meta.rearSplitMat && origMatName === meta.rearSplitMat && !rearSplitCandidate) {
      rearSplitCandidate = obj;
    }
    const parentCleanName = (obj.parent?.name || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const rMat = optimizeCarMaterial(obj, meta, liveryColor, isPlayer, cleanName, parentCleanName, instMatCache);
    if (rMat && !rearLightMats.includes(rMat)) rearLightMats.push(rMat);

    const isAnyGlass =
      (Array.isArray(meta.cockpitGlassMats) && meta.cockpitGlassMats.includes(origMatName)) ||
      (Array.isArray(meta.glassMats) && meta.glassMats.includes(origMatName)) ||
      (Array.isArray(meta.glassNodes) && (meta.glassNodes.includes(cleanName) || meta.glassNodes.includes(parentCleanName)));
    if (isAnyGlass && obj.material) {
      const isCockpitGlass = isPlayer;
      glassMeshes.push({ obj, outerMat: obj.material, isCockpitGlass });
    } else if (
      obj.material &&
      obj.visible &&
      !rMat &&
      !origMatName.includes('wheel') &&
      !origMatName.includes('tire') &&
      !origMatName.includes('rim') &&
      !damageMaterials.includes(obj.material)
    ) {
      if (obj.material.color && obj.material.userData.origColorHex === undefined) {
        obj.material.userData.origColorHex = obj.material.color.getHex();
      }
      if (typeof obj.material.roughness === 'number' && obj.material.userData.origRoughness === undefined) {
        obj.material.userData.origRoughness = obj.material.roughness;
      }
      if (typeof obj.material.clearcoat === 'number' && obj.material.userData.origClearcoat === undefined) {
        obj.material.userData.origClearcoat = obj.material.clearcoat;
        obj.material.userData.origClearcoatRoughness = obj.material.clearcoatRoughness ?? 0.1;
      }
      damageMaterials.push(obj.material);
    }

    const isWheelOrSeatObj =
      cleanName.includes('wheel') || cleanName.includes('tire') || cleanName.includes('rim') || cleanName.includes('seat') ||
      parentCleanName.includes('wheel') || parentCleanName.includes('tire') || parentCleanName.includes('rim') || parentCleanName.includes('seat');
    const isInPaintMats = Array.isArray(meta.paintMats) && meta.paintMats.includes(origMatName) && !isWheelOrSeatObj;
    if ((origMatName === meta.paintMat || isInPaintMats) && obj.material && !paintMaterials.includes(obj.material)) {
      obj.material.userData.origColorHex = obj.material.color.getHex();
      paintMaterials.push(obj.material);
    }

    for (const prefix of detachPrefixes) {
      if ((cleanName.startsWith(prefix) || parentCleanName.startsWith(prefix)) && !detachMatchMap.has(prefix)) {
        detachMatchMap.set(prefix, obj);
      }
    }
  });

  carRoot.updateMatrixWorld(true);
  rollPivot.updateMatrixWorld(true);
  const invRoll = new THREE.Matrix4().copy(rollPivot.matrixWorld).invert();
  const getRelMat = (m) => new THREE.Matrix4().multiplyMatrices(invRoll, m.matrixWorld);

  // Split combined front/rear lamp mesh so only rear taillight triangles glow red on braking
  if (rearSplitCandidate && rearSplitCandidate.geometry) {
    const m = rearSplitCandidate;
    const toChassis = getRelMat(m);
    const geom = m.geometry;
    const pos = geom.attributes.position;
    const norm = geom.attributes.normal;
    const uv = geom.attributes.uv;
    const idx = geom.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    const frontIdx = [];
    const rearIdx = [];
    const tv = new THREE.Vector3();
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      tv.fromBufferAttribute(pos, i0).applyMatrix4(toChassis);
      if (tv.z < 0) rearIdx.push(i0, i1, i2);
      else frontIdx.push(i0, i1, i2);
    }
    if (rearIdx.length && frontIdx.length) {
      const buildSubGeo = (indices) => {
        const g = new THREE.BufferGeometry();
        const pArr = new Float32Array(indices.length * 3);
        const nArr = norm ? new Float32Array(indices.length * 3) : null;
        const uArr = uv ? new Float32Array(indices.length * 2) : null;
        for (let i = 0; i < indices.length; i++) {
          const vi = indices[i];
          pArr[i * 3] = pos.getX(vi);
          pArr[i * 3 + 1] = pos.getY(vi);
          pArr[i * 3 + 2] = pos.getZ(vi);
          if (nArr && norm) {
            nArr[i * 3] = norm.getX(vi);
            nArr[i * 3 + 1] = norm.getY(vi);
            nArr[i * 3 + 2] = norm.getZ(vi);
          }
          if (uArr && uv) {
            uArr[i * 2] = uv.getX(vi);
            uArr[i * 2 + 1] = uv.getY(vi);
          }
        }
        g.setAttribute('position', new THREE.BufferAttribute(pArr, 3));
        if (nArr) g.setAttribute('normal', new THREE.BufferAttribute(nArr, 3));
        else g.computeVertexNormals();
        if (uArr) g.setAttribute('uv', new THREE.BufferAttribute(uArr, 2));
        return g;
      };
      m.geometry = buildSubGeo(frontIdx);
      const rMat = m.material.clone();
      rMat.name = `${m.material.name || 'lamp'}_rear`;
      rMat.userData.origColorHex = rMat.color ? rMat.color.getHex() : 0xffffff;
      rMat.userData.origEmissiveHex = rMat.emissive ? rMat.emissive.getHex() : 0x000000;
      rMat.userData.isSplitRear = true;
      rMat.toneMapped = false;
      const rearMesh = new THREE.Mesh(buildSubGeo(rearIdx), rMat);
      rearMesh.position.copy(m.position);
      rearMesh.quaternion.copy(m.quaternion);
      rearMesh.scale.copy(m.scale);
      rearMesh.castShadow = m.castShadow;
      rearMesh.receiveShadow = m.receiveShadow;
      m.parent.add(rearMesh);
      rearLightMats.push(rMat);
    }
  }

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
  } else if (meta.wheelStrategy === 'rollers' && wheelMeshesQuad.length) {
    wheels = buildWheelParts(
      wheelMeshesQuad,
      getRelMat,
      (v) => (v.z >= 0 ? 'F' : 'R'),
      rollPivot,
      false,
      0,
      isPlayer
    );
  } else if ((meta.wheelStrategy === 'quadrants' || meta.wheelStrategy === 'node_quadrants') && wheelMeshesQuad.length) {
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

  // Extract hinged driver-side car door via exact planar polygon clipping (zero jagged/torn triangles on any car mesh!)
  const doorSide = (meta.seat?.x ?? -0.22) > 0.05 ? 1 : -1;
  let frontWheelZ = halfL * 0.54;
  let rearWheelZ = -halfL * 0.58;
  let wheelTrackX = halfW * 0.80;
  let avgWheelRadius = 0.34;
  let groundRestH = halfH;
  if (wheels.length >= 2) {
    let fSum = 0, fCnt = 0, rSum = 0, rCnt = 0, xSum = 0, xCnt = 0, radSum = 0, minTireY = Infinity;
    for (const w of wheels) {
      const wz = w.steerPivot.position.z;
      const wx = Math.abs(w.steerPivot.position.x);
      if (wz >= 0) { fSum += wz; fCnt++; }
      else { rSum += wz; rCnt++; }
      if (wx > 0.15) { xSum += wx; xCnt++; }
      radSum += (w.radius || 0.34);
      const tBot = w.steerPivot.position.y - (w.radius || 0.34);
      if (tBot < minTireY) minTireY = tBot;
    }
    if (fCnt) frontWheelZ = fSum / fCnt;
    if (rCnt) rearWheelZ = rSum / rCnt;
    if (xCnt) wheelTrackX = xSum / xCnt;
    avgWheelRadius = radSum / wheels.length;
    if (Number.isFinite(minTireY)) {
      groundRestH = Math.max(halfH, -minTireY);
    }
  }
  const wheelFootprint = {
    wOffX: wheelTrackX,
    wOffFront: frontWheelZ,
    wOffRear: rearWheelZ
  };
  rollPivot.position.y = groundRestH;
  const seatZRef = meta.seat?.z ?? -0.12;
  const dMinZ = Math.max(rearWheelZ + avgWheelRadius + 0.08, Math.max(-0.42, seatZRef - 0.20));
  const dMaxZ = Math.max(dMinZ + 0.36, Math.min(frontWheelZ - avgWheelRadius - 0.05, Math.min(0.48, dMinZ + 0.62)));
  const dMinX = halfW * 0.74;
  const dMinY = -halfH * 0.30;
  const dMaxY = halfH * 0.52;
  const hingeX = doorSide * halfW * 0.90;
  const hingeY = 0;
  const hingeZ = dMaxZ;

  const doorPivot = new THREE.Group();
  doorPivot.position.set(hingeX, hingeY, hingeZ);
  rollPivot.add(doorPivot);
  const invHingeRoll = new THREE.Matrix4().makeTranslation(-hingeX, -hingeY, -hingeZ);
  const dv0 = new THREE.Vector3();
  const dv1 = new THREE.Vector3();
  const dv2 = new THREE.Vector3();
  const dnrm = new THREE.Vector3();

  const doorPlanes = [
    (p) => p.x * doorSide - dMinX,
    (p) => p.y - dMinY,
    (p) => dMaxY - p.y,
    (p) => p.z - dMinZ,
    (p) => dMaxZ - p.z
  ];

  const lerpDoorVert = (a, b, t) => {
    const nx = a.nx + (b.nx - a.nx) * t;
    const ny = a.ny + (b.ny - a.ny) * t;
    const nz = a.nz + (b.nz - a.nz) * t;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t,
      nx: nx / nLen,
      ny: ny / nLen,
      nz: nz / nLen,
      u: a.u + (b.u - a.u) * t,
      v: a.v + (b.v - a.v) * t
    };
  };

  const pushTriSafe = (outList, a, b, c) => {
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const acx = c.x - a.x, acy = c.y - a.y, acz = c.z - a.z;
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    if (cx * cx + cy * cy + cz * cz > 1e-10) {
      outList.push(a, b, c);
    }
  };

  const splitTriByDoorPlanes = (v0, v1, v2, doorTris, keepTris) => {
    let allInside = true;
    for (let k = 0; k < 5; k++) {
      const fn = doorPlanes[k];
      const d0 = fn(v0);
      const d1 = fn(v1);
      const d2 = fn(v2);
      if (d0 <= 1e-5 && d1 <= 1e-5 && d2 <= 1e-5) {
        pushTriSafe(keepTris, v0, v1, v2);
        return;
      }
      if (d0 < -1e-5 || d1 < -1e-5 || d2 < -1e-5) {
        allInside = false;
      }
    }
    if (allInside) {
      pushTriSafe(doorTris, v0, v1, v2);
      return;
    }

    let poly = [v0, v1, v2];
    for (let k = 0; k < 5; k++) {
      const fn = doorPlanes[k];
      const inPoly = [];
      const outPoly = [];
      const n = poly.length;
      for (let i = 0; i < n; i++) {
        const A = poly[i];
        const B = poly[(i + 1) % n];
        const dA = fn(A);
        const dB = fn(B);
        if (dA >= -1e-5) inPoly.push(A);
        if (dA <= 1e-5) outPoly.push(A);
        if ((dA > 1e-5 && dB < -1e-5) || (dA < -1e-5 && dB > 1e-5)) {
          const t = dA / (dA - dB);
          const I = lerpDoorVert(A, B, t);
          inPoly.push(I);
          outPoly.push(I);
        }
      }
      for (let j = 1; j < outPoly.length - 1; j++) {
        pushTriSafe(keepTris, outPoly[0], outPoly[j], outPoly[j + 1]);
      }
      poly = inPoly;
      if (poly.length < 3) return;
    }
    for (let j = 1; j < poly.length - 1; j++) {
      pushTriSafe(doorTris, poly[0], poly[j], poly[j + 1]);
    }
  };

  const doorMeshesList = [];
  if (!meta.disableDoorClip) {
    model.traverse((obj) => {
      if (!obj.isMesh || !obj.visible || !obj.geometry?.attributes?.position || obj.isSkinnedMesh) return;
      const nm = (obj.name || '').toLowerCase();
      const pnm = (obj.parent?.name || '').toLowerCase();
      const combined = `${nm} ${pnm}`;
      if (
        combined.includes('mirror') ||
        combined.includes('mir1') ||
        combined.includes('mir2') ||
        combined.includes('spoiler') ||
        combined.includes('bwing') ||
        combined.includes('bumper') ||
        combined.includes('hood') ||
        combined.includes('trunk') ||
        combined.includes('blinker') ||
        combined.includes('wheel') ||
        combined.includes('tire') ||
        combined.includes('rim') ||
        combined.includes('plate')
      ) {
        return;
      }
      doorMeshesList.push(obj);
    });
  }

  for (const dm of doorMeshesList) {
    const geom = dm.geometry;
    const pos = geom.attributes.position;
    const norm = geom.attributes.normal;
    const uv = geom.attributes.uv;
    const idx = geom.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (triCount === 0) continue;

    const toChassis = getRelMat(dm);
    const invToChassis = new THREE.Matrix4().copy(toChassis).invert();
    const nMatToChassis = new THREE.Matrix3().getNormalMatrix(toChassis);
    const invNMat = new THREE.Matrix3().getNormalMatrix(invToChassis);

    const doorTris = [];
    const keepTris = [];
    const readChassisVert = (vi) => {
      dv0.fromBufferAttribute(pos, vi).applyMatrix4(toChassis);
      let nx = 0, ny = 1, nz = 0;
      if (norm) {
        dnrm.fromBufferAttribute(norm, vi).applyMatrix3(nMatToChassis).normalize();
        nx = dnrm.x; ny = dnrm.y; nz = dnrm.z;
      }
      return {
        x: dv0.x, y: dv0.y, z: dv0.z,
        nx, ny, nz,
        u: uv ? uv.getX(vi) : 0,
        v: uv ? uv.getY(vi) : 0
      };
    };

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      splitTriByDoorPlanes(readChassisVert(i0), readChassisVert(i1), readChassisVert(i2), doorTris, keepTris);
    }
    if (!doorTris.length) continue;

    const buildVertGeom = (tris, xformMat, normalMat) => {
      const g = new THREE.BufferGeometry();
      const count = tris.length;
      const pArr = new Float32Array(count * 3);
      const nArr = norm ? new Float32Array(count * 3) : null;
      const uArr = uv ? new Float32Array(count * 2) : null;
      for (let i = 0; i < count; i++) {
        const vert = tris[i];
        dv0.set(vert.x, vert.y, vert.z).applyMatrix4(xformMat);
        pArr[i * 3] = dv0.x;
        pArr[i * 3 + 1] = dv0.y;
        pArr[i * 3 + 2] = dv0.z;
        if (nArr && norm) {
          dnrm.set(vert.nx, vert.ny, vert.nz);
          if (normalMat) dnrm.applyMatrix3(normalMat).normalize();
          nArr[i * 3] = dnrm.x;
          nArr[i * 3 + 1] = dnrm.y;
          nArr[i * 3 + 2] = dnrm.z;
        }
        if (uArr && uv) {
          uArr[i * 2] = vert.u;
          uArr[i * 2 + 1] = vert.v;
        }
      }
      g.setAttribute('position', new THREE.BufferAttribute(pArr, 3));
      if (nArr) g.setAttribute('normal', new THREE.BufferAttribute(nArr, 3));
      else g.computeVertexNormals();
      if (uArr) g.setAttribute('uv', new THREE.BufferAttribute(uArr, 2));
      return g;
    };

    const doorMat = dm.material?.clone ? dm.material.clone() : dm.material;
    if (doorMat && 'side' in doorMat) doorMat.side = THREE.DoubleSide;
    const matchedGlass = glassMeshes.find((gm) => gm.obj === dm);
    if (!matchedGlass && doorMat && !damageMaterials.includes(doorMat)) {
      if (doorMat.color && doorMat.userData.origColorHex === undefined) {
        doorMat.userData.origColorHex = doorMat.color.getHex();
      }
      if (typeof doorMat.roughness === 'number' && doorMat.userData.origRoughness === undefined) {
        doorMat.userData.origRoughness = doorMat.roughness;
      }
      if (typeof doorMat.clearcoat === 'number' && doorMat.userData.origClearcoat === undefined) {
        doorMat.userData.origClearcoat = doorMat.clearcoat;
        doorMat.userData.origClearcoatRoughness = doorMat.clearcoatRoughness ?? 0.1;
      }
      damageMaterials.push(doorMat);
    }

    const doorMesh = new THREE.Mesh(buildVertGeom(doorTris, invHingeRoll, null), doorMat);
    doorMesh.castShadow = dm.castShadow;
    doorMesh.receiveShadow = dm.receiveShadow;
    doorPivot.add(doorMesh);

    if (matchedGlass) {
      glassMeshes.push({ obj: doorMesh, outerMat: matchedGlass.outerMat, isCockpitGlass: matchedGlass.isCockpitGlass });
    }

    if (keepTris.length) {
      dm.geometry = buildVertGeom(keepTris, invToChassis, invNMat);
    } else {
      dm.visible = false;
    }
  }

  // Merge repeated static body submeshes by material into Float32 batches to cut GPU draw calls cleanly
  {
    const skipStaticSet = new Set();
    for (const gm of glassMeshes) {
      if (gm?.obj) skipStaticSet.add(gm.obj);
    }
    for (const dNode of detachMatchMap.values()) {
      dNode?.traverse?.((c) => skipStaticSet.add(c));
    }
    for (const wNode of [frontAxleNode, rearAxleNode, flNode, frNode]) {
      wNode?.traverse?.((c) => skipStaticSet.add(c));
    }

    const exhaustKey = meta.exhaustNode ? meta.exhaustNode.toLowerCase() : '';
    const staticByMat = new Map();
    rollPivot.updateMatrixWorld(true);

    model.traverse((obj) => {
      if (!obj.isMesh || !obj.visible || obj.isSkinnedMesh || obj.morphTargetInfluences?.length) return;
      if (skipStaticSet.has(obj) || !obj.geometry?.attributes?.position) return;
      if (Array.isArray(obj.material) || !obj.material || obj.material.vertexColors) return;
      if (exhaustKey) {
        const cleanN = (obj.name || '').toLowerCase();
        const matN = (obj.material?.name || '').toLowerCase();
        if (cleanN.includes(exhaustKey) || matN.includes(exhaustKey)) return;
      }
      let list = staticByMat.get(obj.material);
      if (!list) {
        list = [];
        staticByMat.set(obj.material, list);
      }
      list.push(obj);
    });

    for (const [mat, meshes] of staticByMat) {
      if (meshes.length < 2) continue;
      const bakedParts = [];
      for (const m of meshes) {
        const relMat = getRelMat(m);
        const srcGeo = m.geometry;
        const posAttr = srcGeo.attributes.position;
        const normAttr = srcGeo.attributes.normal || null;
        const uvAttr = srcGeo.attributes.uv || null;
        const count = posAttr.count;
        const g = new THREE.BufferGeometry();

        const pArr = new Float32Array(count * 3);
        const nArr = normAttr ? new Float32Array(count * 3) : null;
        const uArr = uvAttr ? new Float32Array(count * 2) : null;
        for (let i = 0; i < count; i++) {
          const b3 = i * 3;
          pArr[b3] = posAttr.getX(i);
          pArr[b3 + 1] = posAttr.getY(i);
          pArr[b3 + 2] = posAttr.getZ(i);
          if (nArr && normAttr) {
            nArr[b3] = normAttr.getX(i);
            nArr[b3 + 1] = normAttr.getY(i);
            nArr[b3 + 2] = normAttr.getZ(i);
          }
          if (uArr && uvAttr) {
            const b2 = i * 2;
            uArr[b2] = uvAttr.getX(i);
            uArr[b2 + 1] = uvAttr.getY(i);
          }
        }
        g.setAttribute('position', new THREE.BufferAttribute(pArr, 3, false));
        if (nArr) g.setAttribute('normal', new THREE.BufferAttribute(nArr, 3, false));
        if (uArr) g.setAttribute('uv', new THREE.BufferAttribute(uArr, 2, false));
        if (srcGeo.index) {
          const idxA = srcGeo.index;
          const IndexArray = count < 65535 ? Uint16Array : Uint32Array;
          const idxCopy = new IndexArray(idxA.count);
          for (let k = 0; k < idxA.count; k++) idxCopy[k] = idxA.getX(k);
          g.setIndex(new THREE.BufferAttribute(idxCopy, 1, false));
        }
        g.applyMatrix4(relMat);
        if (!g.attributes.normal) g.computeVertexNormals();
        bakedParts.push(g);
        m.parent?.remove(m);
      }
      const merged = mergeIndexedGeometries(bakedParts);
      for (const bp of bakedParts) {
        if (bp !== merged) bp.dispose?.();
      }
      if (merged) {
        const batchMesh = new THREE.Mesh(merged, mat);
        batchMesh.name = `${meshes[0].name || 'body'}_batch`;
        batchMesh.castShadow = isPlayer;
        batchMesh.receiveShadow = false;
        rollPivot.add(batchMesh);
      }
    }
  }

  const shadowW = Math.max(halfW * 2.85, 1.85);
  const shadowL = meta.targetLength * 1.32;
  const halfShadowW = shadowW * 0.5;
  const halfShadowL = shadowL * 0.5;
  const shadowSegX = isPlayer ? 4 : 2;
  const shadowSegZ = isPlayer ? 6 : 4;
  const shadowGeo = new THREE.PlaneGeometry(shadowW, shadowL, shadowSegX, shadowSegZ);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowPosAttr = shadowGeo.attributes.position;
  shadowPosAttr.setUsage(THREE.DynamicDrawUsage);
  const shadowVertCount = shadowPosAttr.count;
  const shadowBaseX = new Float32Array(shadowVertCount);
  const shadowBaseZ = new Float32Array(shadowVertCount);
  for (let i = 0; i < shadowVertCount; i++) {
    shadowBaseX[i] = shadowPosAttr.getX(i);
    shadowBaseZ[i] = shadowPosAttr.getZ(i);
  }
  const shadowSampleDy = new Float32Array(9);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: getCarShadowTexture(),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4
  });
  const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
  shadowPlane.position.y = 0.05;
  shadowPlane.frustumCulled = false;
  shadowPlane.renderOrder = 3;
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

  // Tapered radial jet fins emerging cleanly from inside the silencer bore (-Z)
  // Plane lies along -Z (from z=0 at pipe exit to z=-0.82 backward) and rotates cleanly into 4 intersecting fins
  const buildStarFlameGeo = (width, length) => {
    const finGeos = [];
    for (let i = 0; i < 4; i++) {
      const p = new THREE.PlaneGeometry(width, length);
      // Map top of canvas texture (uv.y=1, hot nozzle base) inside the pipe bore and tail to -Z
      p.rotateX(Math.PI / 2);
      p.translate(0, 0, -length * 0.41);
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

  const outerGeo = buildStarFlameGeo(0.19, 0.60);
  const innerGeo = buildStarFlameGeo(0.115, 0.36);

  const makePipeFlame = (tip) => {
    const g = new THREE.Group();
    g.position.set(tip[0], tip[1], tip[2]);
    if (meta.exhaustTipYaw) g.rotation.y = meta.exhaustTipYaw;
    const outer = new THREE.Mesh(outerGeo, outerFlameMat);
    const inner = new THREE.Mesh(innerGeo, innerFlameMat);
    const glow = new THREE.Sprite(nozzleGlowMat);
    glow.position.set(0, 0, 0.01);
    glow.scale.set(0.19, 0.19, 1);
    g.add(outer, inner, glow);
    g.userData = { outer, inner, glow };
    rollPivot.add(g);
    return g;
  };

  const pipeFlames = meta.noExhaustFlame ? [] : tipCoords.map(makePipeFlame);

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

  // Collect actual car headlight / taillight materials so they glow natively from inside the lamps
  const nightHeadlightMats = [];
  const nightTaillightMats = [];
  const seenNightMats = new Set();
  model?.traverse?.((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const objN = (obj.name || '').toLowerCase();
    const isFrontObj = /headlight|head_light|front_light|frontlight|windows_light|lanternf|lanterrf/.test(objN);
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    mats.forEach((m, mi) => {
      if (!m || !m.emissive) return;
      const matN = (m.name || '').toLowerCase();
      const key = `${objN} ${matN}`;
      const isHeadlight = isFrontObj || /headlight|head_light|front_light|frontlight|^light$|fari|phare|farol|hl_|_hl/.test(matN);
      const isTaillight = !isFrontObj && /taillight|tail_light|rear_light|rearlight|brake|stop_light|stoplight/.test(key);
      // Clone shared lamp materials on explicit front headlight meshes (e.g. Ferrari 488_LAMPS) so front glows white & rear stays red
      let targetMat = m;
      if (isHeadlight && isFrontObj && seenNightMats.has(m)) {
        targetMat = m.clone();
        if (Array.isArray(obj.material)) obj.material[mi] = targetMat;
        else obj.material = targetMat;
      }
      if (seenNightMats.has(targetMat)) return;
      if (isHeadlight || isTaillight) {
        seenNightMats.add(targetMat);
        const rec = {
          mat: targetMat,
          origEmissive: targetMat.emissive.clone(),
          origIntensity: targetMat.emissiveIntensity ?? 1
        };
        if (isHeadlight) nightHeadlightMats.push(rec);
        else nightTaillightMats.push(rec);
      }
    });
  });

  // Flush front headlight lens glow ONLY when car GLB lacks separate headlight materials (avoid floating circles over native lights)
  const nightLightsGroup = new THREE.Group();
  nightLightsGroup.visible = false;
  rollPivot.add(nightLightsGroup);

  if (nightHeadlightMats.length === 0) {
    const lensOffsets = HEADLIGHT_LENS_OFFSETS[meta.id] || [
      [-halfW * 0.58, -0.06, halfL - 0.14],
      [halfW * 0.58, -0.06, halfL - 0.14]
    ];
    const lensGlowMat = new THREE.SpriteMaterial({
      map: getSharedHeadlightGlowTexture(),
      color: 0xfff3d4,
      transparent: true,
      opacity: isPlayer ? 0.54 : 0.64,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false
    });
    for (const [lx, ly, lz] of lensOffsets) {
      const glow = new THREE.Sprite(lensGlowMat);
      glow.position.set(lx, ly, lz);
      glow.scale.set(0.42, 0.34, 1);
      nightLightsGroup.add(glow);
    }
  }

  const nightBeamGroup = new THREE.Group();
  nightBeamGroup.visible = false;
  nightBeamGroup.renderOrder = 2;
  carRoot.add(nightBeamGroup);

  const beamW = Math.max(halfW * 11.4, 10.6);
  const beamL = isPlayer ? 19.5 : 16.5;
  const beamSegX = 2;
  const beamSegZ = isPlayer ? 4 : 3;
  const beamGeo = new THREE.PlaneGeometry(beamW, beamL, beamSegX, beamSegZ);
  beamGeo.rotateX(-Math.PI / 2);
  beamGeo.rotateY(Math.PI);
  beamGeo.translate(0, 0, halfL * 0.92 + beamL * 0.50);
  const beamPosAttr = beamGeo.attributes.position;
  beamPosAttr.setUsage(THREE.DynamicDrawUsage);
  const beamVertCount = beamPosAttr.count;
  const beamBaseX = new Float32Array(beamVertCount);
  const beamBaseZ = new Float32Array(beamVertCount);
  for (let i = 0; i < beamVertCount; i++) {
    beamBaseX[i] = beamPosAttr.getX(i);
    beamBaseZ[i] = beamPosAttr.getZ(i);
  }
  const beamBaseOpacity = isPlayer ? 0.64 : 0.48;
  const beamMat = new THREE.MeshBasicMaterial({
    map: getSharedHeadlightBeamTexture(),
    color: 0xffe4aa,
    transparent: true,
    opacity: beamBaseOpacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    toneMapped: false
  });
  const headlightBeamMesh = new THREE.Mesh(beamGeo, beamMat);
  headlightBeamMesh.position.y = 0.048;
  headlightBeamMesh.frustumCulled = false;
  nightBeamGroup.add(headlightBeamMesh);

  const tailGlowW = Math.max(halfW * 3.5, 2.9);
  const tailGlowL = 2.7;
  const tailGlowGeo = new THREE.PlaneGeometry(tailGlowW, tailGlowL, 1, 1);
  tailGlowGeo.rotateX(-Math.PI / 2);
  tailGlowGeo.translate(0, 0, -(halfL * 0.65 + tailGlowL * 0.42));
  const tailGlowMat = new THREE.MeshBasicMaterial({
    map: getSharedTaillightPoolTexture(),
    color: 0xff3b24,
    transparent: true,
    opacity: 0.28,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    toneMapped: false
  });
  const tailGlowMesh = new THREE.Mesh(tailGlowGeo, tailGlowMat);
  tailGlowMesh.position.y = 0.046;
  tailGlowMesh.frustumCulled = false;
  nightBeamGroup.add(tailGlowMesh);

  let isNightMode = false;
  let lastBeamFarDy = 0;

  // Roof/Hood Weapon Turret Mount & Recoil Pivot (proportional to each car's body dimensions)
  const weaponScale = meta.weaponScale ?? THREE.MathUtils.clamp((meta.targetLength / 3.2) * 0.65 + (halfW / 0.88) * 0.35, 0.68, 1.15);
  const roofX = meta.roofX ?? 0;
  const roofY = meta.roofY ?? Math.max(0.45, halfH - 0.08);
  const roofZ = meta.roofZ ?? -0.10;
  const turretRiser = meta.turretRiser ?? 0;
  const roofMountPivot = new THREE.Group();
  roofMountPivot.position.set(roofX, roofY, roofZ);
  roofMountPivot.scale.setScalar(weaponScale);
  roofMountPivot.visible = false;
  const turretAssets = getSharedTurretBaseAssets();
  const turretBase = new THREE.Mesh(turretAssets.geo, turretAssets.mat);
  turretBase.scale.y = (0.036 + turretRiser) / 0.036;
  turretBase.position.y = turretRiser * 0.5;
  roofMountPivot.add(turretBase);
  const weaponSocket = new THREE.Group();
  weaponSocket.position.y = 0.016 + turretRiser;
  roofMountPivot.add(weaponSocket);
  rollPivot.add(roofMountPivot);

  // Translucent 3D Ice Crystal Freeze Prison (shared geometry/material across all cars)
  const freezeShellGroup = new THREE.Group();
  freezeShellGroup.visible = false;
  const { iceMat, iceCoreGeo, iceShardGeo } = getSharedFreezeAssets();
  const iceCoreBlock = new THREE.Mesh(iceCoreGeo, iceMat);
  iceCoreBlock.scale.set(1.05, 0.72, 1.55);
  iceCoreBlock.position.set(0, 0.12, 0);
  freezeShellGroup.add(iceCoreBlock);
  const shardCoords = [
    [-0.58, 0.35, 0.55, 0.25, -0.35],
    [0.58, 0.32, -0.45, -0.2, 0.38],
    [0.0, 0.58, -0.15, -0.35, 0.0],
    [-0.45, 0.28, -0.78, -0.4, -0.25],
    [0.45, 0.28, 0.85, 0.42, 0.2]
  ];
  for (const [sx, sy, sz, rx, rz] of shardCoords) {
    const shard = new THREE.Mesh(iceShardGeo, iceMat);
    shard.position.set(sx, sy, sz);
    shard.rotation.set(rx, 0, rz);
    freezeShellGroup.add(shard);
  }
  rollPivot.add(freezeShellGroup);

  let equippedWeaponObj = null;
  let weaponMuzzleLocal = new THREE.Vector3(0, 0.22, 0.65);
  let weaponRecoil = 0;
  let weaponRecoilPitch = 0;
  let weaponRecoilVel = 0;
  let turretYaw = 0;
  let turretPitch = 0;
  let turretAimActive = false;
  const _invRollQuat = new THREE.Quaternion();
  const _turretLocalDir = new THREE.Vector3();

  let wheelSpinAccum = 0;
  let flameTimer = 0;
  let flameMaxDur = 0.25;
  let damageLevel = 0;
  let cockpitEnabled = false;
  let frozenState = false;
  let prevBrakingState = null;
  let prevFlameActive = false;
  const _tireScratch = new THREE.Vector3();
  const _dmgOrigCol = new THREE.Color();
  const _dmgScorchCol = new THREE.Color(0x1f232a);
  let lastShadowX = NaN;
  let lastShadowY = NaN;
  let lastShadowZ = NaN;
  let lastShadowYaw = NaN;
  let lastShadowPitch = NaN;
  let lastShadowRoll = NaN;

  wheels.forEach((w, idx) => {
    w.bentCamber = (idx % 2 === 0 ? 1 : -1) * (0.12 + (idx % 3) * 0.04);
    w.bentToe = (idx === 0 || idx === 3 ? 1 : -1) * 0.10;
    w.wobblePhase = idx * 1.7;
  });

  // Queue ordered detachable 3D parts (mirrors, bumpers, spoilers, hood, and one breakaway wheel at 0.90)
  const detachableParts = [];
  const matchedList = detachPrefixes.map((p) => detachMatchMap.get(p)).filter(Boolean);
  matchedList.forEach((node, i) => {
    const threshold = 0.25 + (i / Math.max(1, matchedList.length - 1)) * 0.58;
    detachableParts.push({ node, threshold, broken: false });
  });
  if (wheels.length >= 3) {
    const breakWheel = wheels[2]?.spinPivot || wheels[0]?.spinPivot;
    if (breakWheel) {
      detachableParts.push({ node: breakWheel, threshold: 0.90, broken: false });
    }
  }

  // Fallback painted body panels for merged-mesh cars so bumpers/hood/spoiler/doors visibly tear off
  const syntheticPanels = [];
  if (matchedList.length < 4) {
    const primaryPaintHex = liveryColor ?? paintMaterials[0]?.userData?.origColorHex ?? damageMaterials[0]?.userData?.origColorHex ?? (meta.isWoodCar ? 0x6b2f24 : 0x334155);
    const panelTrimHex = meta.isWoodCar ? 0x5c2c18 : 0x1e242c;
    const panelSpecs = [
      { size: [1.24, 0.22, 0.24], offset: [0, -0.18, halfL * 0.92], color: primaryPaintHex, threshold: 0.34, broken: false },
      { size: [1.02, 0.08, 0.32], offset: [0, 0.42, -halfL * 0.88], color: panelTrimHex, threshold: 0.52, broken: false },
      { size: [0.98, 0.07, 0.74], offset: [0, 0.16, halfL * 0.52], color: primaryPaintHex, threshold: 0.70, broken: false },
      { size: [0.10, 0.34, 0.86], offset: [-halfW * 0.92, -0.02, -0.05], color: primaryPaintHex, threshold: 0.82, broken: false },
      { size: [0.10, 0.34, 0.86], offset: [halfW * 0.92, -0.02, -0.05], color: primaryPaintHex, threshold: 0.90, broken: false }
    ];
    for (let i = 0; i < panelSpecs.length; i++) {
      syntheticPanels.push(panelSpecs[i]);
    }
  }

  let matricesDirty = true;
  const ensureWorldMatrices = () => {
    if (!matricesDirty) return;
    carRoot.updateMatrixWorld(true);
    matricesDirty = false;
  };
  const _blastScatterVel = new THREE.Vector3();

  const processDetachments = (particles, carVel, groundY) => {
    if (damageLevel <= 0.01) {
      for (const p of detachableParts) {
        if (p.broken) {
          p.broken = false;
          p.node.visible = true;
        }
      }
      for (const sp of syntheticPanels) sp.broken = false;
      return;
    }
    if (!particles?.spawnDetachedPart) return;
    ensureWorldMatrices();
    const baseVx = carVel?.x || 0;
    const baseVy = carVel?.y || 0;
    const baseVz = carVel?.z || 0;
    const needBlastKick = Math.hypot(baseVx, baseVz) < 4.5 && damageLevel >= 0.88;

    for (let i = 0; i < detachableParts.length; i++) {
      const p = detachableParts[i];
      if (!p.broken && damageLevel >= p.threshold) {
        p.broken = true;
        p.node.visible = false;
        if (needBlastKick) {
          const ang = (i * 1.9 + 0.5);
          _blastScatterVel.set(Math.cos(ang) * 7.5, Math.max(baseVy, 4.5), Math.sin(ang) * 7.5);
          particles.spawnDetachedPart(p.node, _blastScatterVel, groundY);
        } else {
          particles.spawnDetachedPart(p.node, carVel, groundY);
        }
      }
    }
    for (let i = 0; i < syntheticPanels.length; i++) {
      const sp = syntheticPanels[i];
      if (!sp.broken && damageLevel >= sp.threshold) {
        sp.broken = true;
        const panelMesh = new THREE.Mesh(
          getSharedPanelGeometry(),
          getSharedPanelMaterial(sp.color)
        );
        panelMesh.scale.set(sp.size[0], sp.size[1], sp.size[2]);
        panelMesh.position.set(sp.offset[0], sp.offset[1], sp.offset[2]);
        rollPivot.add(panelMesh);
        if (needBlastKick) {
          const ang = (i * 1.45 + 0.9);
          _blastScatterVel.set(Math.cos(ang) * 8.2, Math.max(baseVy, 5.2), Math.sin(ang) * 8.2);
          particles.spawnDetachedPart(panelMesh, _blastScatterVel, groundY);
        } else {
          particles.spawnDetachedPart(panelMesh, carVel, groundY);
        }
        rollPivot.remove(panelMesh);
      }
    }
  };

  const syncGlassMaterials = () => {
    const cockpitMat = getSharedCockpitGlassMaterial();
    const crackedMat = getSharedCrackedGlassMaterial();
    for (const entry of glassMeshes) {
      if (cockpitEnabled && entry.isCockpitGlass) {
        entry.obj.material = cockpitMat;
      } else if (damageLevel >= 0.45) {
        entry.obj.material = crackedMat;
      } else {
        entry.obj.material = entry.outerMat;
      }
    }
  };

  const applyBodyState = () => {
    const targets = damageMaterials.length ? damageMaterials : paintMaterials;
    for (const dm of targets) {
      const hasFlakeCoat = typeof dm.clearcoat === 'number' && Boolean(dm.userData?.flakeConfig);
      if (frozenState) {
        if (dm.color) dm.color.setHex(0x7dd3fc);
        if (dm.emissive) dm.emissive.setHex(0x0c4a6e);
        if (hasFlakeCoat) {
          const origCc = dm.userData.origClearcoat ?? 0.85;
          dm.clearcoat = Math.max(0.02, Math.min(0.96, origCc + 0.12));
          dm.clearcoatRoughness = 0.08;
        }
      } else {
        if (dm.color) {
          _dmgOrigCol.setHex(dm.userData.origColorHex ?? 0xffffff);
          _dmgOrigCol.lerp(_dmgScorchCol, damageLevel * 0.88);
          dm.color.copy(_dmgOrigCol);
        }
        if (typeof dm.roughness === 'number') {
          const origR = dm.userData.origRoughness ?? 0.35;
          dm.roughness = THREE.MathUtils.lerp(origR, 0.94, damageLevel);
        }
        if (hasFlakeCoat) {
          const origCc = dm.userData.origClearcoat ?? 0.85;
          const origCcr = dm.userData.origClearcoatRoughness ?? 0.10;
          dm.clearcoat = Math.max(0.02, THREE.MathUtils.lerp(origCc, 0.04, damageLevel));
          dm.clearcoatRoughness = THREE.MathUtils.lerp(origCcr, 0.72, damageLevel);
        }
        if (dm.emissive) {
          dm.emissive.setHex(!meta.isWoodCar && damageLevel >= 0.85 ? 0x1e0600 : 0x000000);
        }
      }
    }
    syncGlassMaterials();
  };

  const computePrimaryColorHex = () => {
    if (liveryColor !== null && liveryColor !== undefined) {
      return typeof liveryColor === 'number' ? liveryColor : new THREE.Color(liveryColor).getHex();
    }
    const pm = paintMaterials[0];
    if (pm?.color) {
      const col = pm.color.clone();
      const hsl = { h: 0, s: 0, l: 0 };
      col.getHSL(hsl);
      // If paintMat is pure tinted color (not washed white under a painted texture), return it directly
      if (hsl.s > 0.18 || !pm.map?.image) {
        return col.multiplyScalar(1 / 0.88).getHex();
      }
    }
    // Sample vibrant pigment directly from the main body diffuse texture if present (e.g. Ferrari / Cyberpunk / Abarth)
    const sampleMat = paintMaterials[0] || damageMaterials[0];
    const img = sampleMat?.map?.image;
    if (img && typeof document !== 'undefined') {
      try {
        const c = document.createElement('canvas');
        c.width = 16;
        c.height = 16;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, 16, 16);
          const data = ctx.getImageData(0, 0, 16, 16).data;
          let bestScore = -1;
          let bestR = 220;
          let bestG = 38;
          let bestB = 38;
          for (let i = 0; i < data.length; i += 4) {
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            const sat = maxC - minC;
            if (sat > bestScore && maxC > 45) {
              bestScore = sat;
              bestR = r;
              bestG = g;
              bestB = b;
            }
          }
          if (bestScore > 18) {
            return (bestR << 16) | (bestG << 8) | bestB;
          }
        }
      } catch { }
    }
    return 0xdc2626;
  };
  const resolvedPrimaryColorHex = computePrimaryColorHex();

  // Sample exact local car body points & normals (roof, hood, windshield, trunk) ONCE per car model so raindrops hug slanted glass/roof cleanly
  let cachedRain = cachedCarRainPts.get(meta.id) || null;
  let rainSurfacePoints = cachedRain?.points || null;
  let rainSurfaceNormals = cachedRain?.normals || null;
  if (!cachedRain && isPlayer) {
    carRoot.updateMatrixWorld(true);
    const excludedRainNodes = new Set([
      ...pipeFlames,
      ...brakeLightObjs,
      roofMountPivot,
      freezeShellGroup,
      nightLightsGroup
    ]);
    const rainBodyMeshes = [];
    const collectRainMeshes = (node) => {
      if (!node || !node.visible || excludedRainNodes.has(node)) return;
      if (node.isMesh) rainBodyMeshes.push(node);
      for (const ch of node.children) collectRainMeshes(ch);
    };
    collectRainMeshes(rollPivot);

    const pts = [];
    const nrms = [];
    const rCast = new THREE.Raycaster();
    rCast.firstHitOnly = true;
    const rOrig = new THREE.Vector3();
    const rDown = new THREE.Vector3(0, -1, 0);
    const rHits = [];
    const nMat = new THREE.Matrix3();
    const wNorm = new THREE.Vector3();
    const cols = 8;
    const rows = 12;
    const minY = halfH * 0.86;
    if (rainBodyMeshes.length > 0) {
      for (let rz = 0; rz < rows; rz++) {
        for (let rx = 0; rx < cols; rx++) {
          const lx = (((rx + 0.16 + Math.random() * 0.68) / cols) - 0.5) * (halfW * 1.44);
          const lz = (((rz + 0.16 + Math.random() * 0.68) / rows) - 0.5) * (halfL * 1.76);
          rOrig.set(lx, halfH * 2.2 + 0.8, lz);
          rCast.set(rOrig, rDown);
          rCast.near = 0;
          rCast.far = halfH * 2.2 + 0.9;
          rHits.length = 0;
          rCast.intersectObjects(rainBodyMeshes, false, rHits);
          if (rHits.length && rHits[0].point.y >= minY) {
            const hit = rHits[0];
            wNorm.set(0, 1, 0);
            if (hit.face?.normal && hit.object?.matrixWorld) {
              nMat.getNormalMatrix(hit.object.matrixWorld);
              wNorm.copy(hit.face.normal).applyMatrix3(nMat).normalize();
              if (wNorm.y < 0) wNorm.negate();
            }
            if (wNorm.y >= 0.25) {
              pts.push(lx, hit.point.y - halfH, lz);
              nrms.push(wNorm.x, wNorm.y, wNorm.z);
            }
          }
        }
      }
    }
    const DROP_SLOTS = 72;
    const packedPts = new Float32Array(DROP_SLOTS * 3);
    const packedNrms = new Float32Array(DROP_SLOTS * 3);
    if (pts.length >= 3) {
      const nHits = pts.length / 3;
      for (let i = 0; i < DROP_SLOTS; i++) {
        const si = Math.floor((i * nHits) / DROP_SLOTS) * 3;
        packedPts[i * 3] = pts[si];
        packedPts[i * 3 + 1] = pts[si + 1];
        packedPts[i * 3 + 2] = pts[si + 2];
        packedNrms[i * 3] = nrms[si];
        packedNrms[i * 3 + 1] = nrms[si + 1];
        packedNrms[i * 3 + 2] = nrms[si + 2];
      }
    } else {
      for (let i = 0; i < DROP_SLOTS; i++) {
        packedPts[i * 3] = (Math.random() - 0.5) * halfW * 1.1;
        packedPts[i * 3 + 1] = halfH * 0.65;
        packedPts[i * 3 + 2] = (Math.random() - 0.5) * halfL * 1.2;
        packedNrms[i * 3] = 0;
        packedNrms[i * 3 + 1] = 1;
        packedNrms[i * 3 + 2] = 0;
      }
    }
    cachedRain = { points: packedPts, normals: packedNrms };
    cachedCarRainPts.set(meta.id, cachedRain);
    rainSurfacePoints = packedPts;
    rainSurfaceNormals = packedNrms;
  }

  return {
    root: carRoot,
    chassisPivot,
    seatParent: rollPivot,
    halfW,
    halfH,
    halfL,
    wheelFootprint,
    rainSurfacePoints,
    rainSurfaceNormals,
    weaponScale,
    isWoodCar: Boolean(meta.isWoodCar),
    noExhaustFlame: Boolean(meta.noExhaustFlame),
    cockpit: meta.cockpit,
    seat: meta.seat || meta.cockpit,
    setDoorOpen(amount = 0) {
      const clamped = THREE.MathUtils.clamp(amount, 0, 1);
      doorPivot.rotation.y = -doorSide * clamped * 1.05;
    },
    getPrimaryColorHex() {
      return resolvedPrimaryColorHex;
    },
    setCockpitView(enabled) {
      cockpitEnabled = Boolean(enabled);
      syncGlassMaterials();
    },
    setNightLights(enabled) {
      const on = Boolean(enabled);
      isNightMode = on;
      if (on) lastShadowX = NaN;
      nightLightsGroup.visible = on;
      nightBeamGroup.visible = on;
      for (const rec of nightHeadlightMats) {
        if (on) {
          rec.mat.emissive.setHex(0xfff4d6);
          rec.mat.emissiveIntensity = 3.2;
        } else {
          rec.mat.emissive.copy(rec.origEmissive);
          rec.mat.emissiveIntensity = rec.origIntensity;
        }
      }
      for (const rec of nightTaillightMats) {
        if (on) {
          rec.mat.emissive.setHex(0xff1e1e);
          rec.mat.emissiveIntensity = 2.0;
        } else {
          rec.mat.emissive.copy(rec.origEmissive);
          rec.mat.emissiveIntensity = rec.origIntensity;
        }
      }
    },
    equipWeapon(weaponObj, muzzleOffset = null) {
      while (weaponSocket.children.length) {
        weaponSocket.remove(weaponSocket.children[0]);
      }
      equippedWeaponObj = weaponObj || null;
      if (equippedWeaponObj) {
        weaponSocket.add(equippedWeaponObj);
        roofMountPivot.visible = true;
        if (muzzleOffset) weaponMuzzleLocal.copy(muzzleOffset);
        else weaponMuzzleLocal.set(0, 0.22, 0.68);
        weaponRecoil = 0;
        weaponRecoilPitch = 0;
        weaponRecoilVel = 0;
        turretYaw = 0;
        turretPitch = 0;
        turretAimActive = false;
        roofMountPivot.rotation.y = 0;
        weaponSocket.position.z = 0;
        weaponSocket.rotation.x = 0;
      } else {
        roofMountPivot.visible = false;
      }
    },
    clearWeapon() {
      while (weaponSocket.children.length) {
        weaponSocket.remove(weaponSocket.children[0]);
      }
      equippedWeaponObj = null;
      turretYaw = 0;
      turretPitch = 0;
      turretAimActive = false;
      roofMountPivot.rotation.y = 0;
      roofMountPivot.visible = false;
    },
    setWeaponAim(worldDir = null, dt = 0.016) {
      if (!equippedWeaponObj) return;
      if (!worldDir) {
        turretAimActive = false;
        return;
      }
      turretAimActive = true;
      rollPivot.updateWorldMatrix(true, false);
      rollPivot.getWorldQuaternion(_invRollQuat).invert();
      _turretLocalDir.copy(worldDir).applyQuaternion(_invRollQuat).normalize();
      let tgtYaw = Math.atan2(_turretLocalDir.x, _turretLocalDir.z);
      let yawDiff = tgtYaw - turretYaw;
      while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
      while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
      const blend = 1 - Math.exp(-18 * Math.min(0.05, Math.max(0.002, dt)));
      turretYaw += yawDiff * blend;
      const tgtPitch = -Math.asin(THREE.MathUtils.clamp(_turretLocalDir.y, -0.45, 0.45));
      turretPitch = THREE.MathUtils.lerp(turretPitch, tgtPitch, blend);
      roofMountPivot.rotation.y = turretYaw;
      weaponSocket.rotation.x = turretPitch - weaponRecoilPitch;
      matricesDirty = true;
    },
    triggerWeaponRecoil(kickDist = 0.24, kickPitch = 0.16) {
      weaponRecoil = kickDist;
      weaponRecoilPitch = kickPitch;
      weaponRecoilVel = 0;
    },
    getWeaponMuzzleWorldPos(outVec) {
      weaponSocket.updateWorldMatrix(true, false);
      matricesDirty = false;
      outVec.copy(weaponMuzzleLocal);
      weaponSocket.localToWorld(outVec);
      return outVec;
    },
    getHoodWorldPos(outVec) {
      ensureWorldMatrices();
      outVec.set(0, halfH * 0.42, halfL * 0.56);
      rollPivot.localToWorld(outVec);
      return outVec;
    },
    setDamage(level = 0, particles = null, carVel = null, groundY = 0.06) {
      const clamped = THREE.MathUtils.clamp(level, 0, 1);
      if (Math.abs(clamped - damageLevel) < 0.02 && clamped !== 0 && clamped !== 1 && !particles) return;
      damageLevel = clamped;
      if (damageLevel >= 0.95) freezeShellGroup.visible = false;
      processDetachments(particles, carVel, groundY);
      applyBodyState();
    },
    setWrecked(isWrecked, particles = null, carVel = null, groundY = 0.06) {
      if (isWrecked) {
        frozenState = false;
        freezeShellGroup.visible = false;
      }
      damageLevel = isWrecked ? 1.0 : 0.0;
      processDetachments(particles, carVel, groundY);
      applyBodyState();
    },
    setFrozen(isFrozen) {
      frozenState = Boolean(isFrozen);
      freezeShellGroup.visible = frozenState;
      applyBodyState();
    },
    getTireContactPositions(outPositions, rearOnly = true) {
      ensureWorldMatrices();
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
      if (meta.noExhaustFlame) return;
      flameMaxDur = duration;
      flameTimer = Math.max(flameTimer, duration);
    },
    updateVisuals({
      dt = 0.016,
      speed = 0,
      steerAngle = 0,
      pitch = 0,
      roll = 0,
      flipPitch = 0,
      flipRoll = 0,
      airHeight = 0,
      braking = false,
      continuousFlame = 0,
      track = null
    }) {
      matricesDirty = true;
      // Clamp per-frame angular step below spoke Nyquist limit so wheels never appear frozen at speed
      const rawStep = (speed / 0.32) * dt;
      const maxStep = 0.34;
      const dAngle = Math.abs(rawStep) > maxStep ? Math.sign(rawStep) * maxStep : rawStep;
      wheelSpinAccum = (wheelSpinAccum + dAngle) % (Math.PI * 2);
      const bentFactor = damageLevel > 0.25 ? (damageLevel - 0.25) / 0.75 : 0;
      const severeWheelFactor = damageLevel > 0.72 ? (damageLevel - 0.72) / 0.28 : 0;
      for (const w of wheels) {
        w.spinPivot.rotation.x = wheelSpinAccum;
        w.spinPivot.rotation.z = severeWheelFactor > 0 ? Math.sin(wheelSpinAccum * 2.0 + w.wobblePhase) * 0.08 * severeWheelFactor : 0;
        w.steerPivot.rotation.z = severeWheelFactor > 0 ? w.bentCamber * severeWheelFactor : 0;
        w.steerPivot.rotation.y = (w.isFront ? steerAngle : 0) + (severeWheelFactor > 0 ? w.bentToe * severeWheelFactor : 0);
      }

      if (!turretAimActive && (Math.abs(turretYaw) > 0.001 || Math.abs(turretPitch) > 0.001)) {
        const retBlend = 1 - Math.exp(-12 * dt);
        turretYaw *= 1 - retBlend;
        turretPitch *= 1 - retBlend;
        roofMountPivot.rotation.y = turretYaw;
      } else if (!turretAimActive) {
        turretYaw = 0;
        turretPitch = 0;
        roofMountPivot.rotation.y = 0;
      }
      if (weaponRecoil > 0.001 || weaponRecoilPitch > 0.001) {
        weaponRecoil = Math.max(0, weaponRecoil - dt * 1.05);
        weaponRecoilPitch = Math.max(0, weaponRecoilPitch - dt * 0.78);
        weaponSocket.position.z = -weaponRecoil;
        weaponSocket.rotation.x = turretPitch - weaponRecoilPitch;
      } else if (weaponSocket.position.z !== 0 || weaponSocket.rotation.x !== turretPitch) {
        weaponSocket.position.z = 0;
        weaponSocket.rotation.x = turretPitch;
      }

      const dmgSagRoll = bentFactor * 0.085;
      const dmgSagPitch = bentFactor * 0.042;
      const dmgLift = Math.abs(Math.sin(dmgSagRoll)) * halfW * 0.90 + Math.abs(Math.sin(dmgSagPitch)) * halfL * 0.88;
      if (Math.abs(flipRoll) >= 0.65 || Math.abs(flipPitch) >= 0.65) {
        rollPivot.rotation.x = pitch + dmgSagPitch + flipPitch;
        rollPivot.rotation.z = roll + dmgSagRoll + flipRoll;
        rollPivot.updateMatrix();
        const e = rollPivot.matrix.elements;
        const supportH = Math.abs(e[1]) * halfW + Math.abs(e[5]) * halfH + Math.abs(e[9]) * halfL;
        rollPivot.position.y = airHeight + Math.max(groundRestH, supportH);
      } else if (airHeight > 0.14 || Math.abs(flipRoll) > 0.08 || Math.abs(flipPitch) > 0.08) {
        rollPivot.rotation.x = pitch + dmgSagPitch + flipPitch;
        rollPivot.rotation.z = roll + dmgSagRoll + flipRoll;
        const cosAtt = Math.max(0.5, Math.cos(rollPivot.rotation.x) * Math.cos(rollPivot.rotation.z));
        const tiltMargin = 0.006 + Math.abs(Math.sin(rollPivot.rotation.z)) * halfW * 0.07 + Math.abs(Math.sin(rollPivot.rotation.x)) * halfL * 0.07;
        rollPivot.position.y = airHeight + groundRestH * cosAtt + tiltMargin + dmgLift;
      } else {
        // Keep chassis planted cleanly with weighted suspension cushioning (zero micro-hop or twitch)
        const attFollow = dt >= 0.25 ? 1 : 1 - Math.exp(-32 * dt);
        const rollFollow = dt >= 0.25 ? 1 : 1 - Math.exp(-22 * dt);
        const heaveFollow = dt >= 0.25 ? 1 : 1 - Math.exp(-38 * dt);
        rollPivot.rotation.x = THREE.MathUtils.lerp(rollPivot.rotation.x, pitch + dmgSagPitch + flipPitch, attFollow);
        rollPivot.rotation.z = THREE.MathUtils.lerp(rollPivot.rotation.z, roll + dmgSagRoll + flipRoll, rollFollow);
        const cosAtt = Math.max(0.5, Math.cos(rollPivot.rotation.x) * Math.cos(rollPivot.rotation.z));
        const tiltMargin = 0.006 + Math.abs(Math.sin(rollPivot.rotation.z)) * halfW * 0.07 + Math.abs(Math.sin(rollPivot.rotation.x)) * halfL * 0.07;
        rollPivot.position.y = THREE.MathUtils.lerp(rollPivot.position.y, airHeight + groundRestH * cosAtt + tiltMargin + dmgLift, heaveFollow);
      }

      // Ground-conforming 5-point shadow drape + road-hugging headlight/taillight pools (zero GC!)
      const maxShadowOp = isNightMode ? 0.80 : 0.86;
      shadowMat.opacity = THREE.MathUtils.clamp((1.0 - airHeight * 0.25) * maxShadowOp, 0.12, maxShadowOp);
      if (isNightMode) {
        const airFade = THREE.MathUtils.clamp(1.0 - airHeight * 0.28, 0.18, 1.0);
        beamMat.opacity = beamBaseOpacity * airFade;
        tailGlowMat.opacity = (braking ? 0.48 : 0.28) * airFade;
        tailGlowMesh.rotation.set(pitch * 0.85, 0, roll * 0.85, 'YXZ');
      }
      if (track?.sampleGround) {
        const cx = carRoot.position.x;
        const cy = carRoot.position.y;
        const cz = carRoot.position.z;
        const cyaw = carRoot.rotation.y;
        const posTol = isPlayer ? 0.30 : 1.05;
        const yawTol = isPlayer ? 0.05 : 0.14;
        const moved =
          !Number.isFinite(lastShadowX) ||
          Math.abs(cx - lastShadowX) > posTol ||
          Math.abs(cy - lastShadowY) > 0.07 ||
          Math.abs(cz - lastShadowZ) > posTol ||
          Math.abs(cyaw - lastShadowYaw) > yawTol ||
          Math.abs(pitch - lastShadowPitch) > 0.035 ||
          Math.abs(roll - lastShadowRoll) > 0.035;
        if (moved) {
          lastShadowX = cx;
          lastShadowY = cy;
          lastShadowZ = cz;
          lastShadowYaw = cyaw;
          lastShadowPitch = pitch;
          lastShadowRoll = roll;
          const cosY = Math.cos(cyaw);
          const sinY = Math.sin(cyaw);
          const sinRoll = Math.sin(roll);
          const sinPitch = Math.sin(pitch);
          shadowPlane.position.y = 0;
          shadowPlane.rotation.set(0, 0, 0);
          const safeRayStart = cy + Math.min(airHeight, 2.5) + 0.85;
          const basePlaneBias = -airHeight;
          const centerG = track.sampleGround(cx, safeRayStart, cz);
          const centerDy = centerG ? THREE.MathUtils.clamp(centerG.y - cy, -2.5, 0.55) : basePlaneBias;

          if (isPlayer) {
            const cOffX = [-halfShadowW, halfShadowW, -halfShadowW, halfShadowW];
            const cOffZ = [halfShadowL, halfShadowL, -halfShadowL, -halfShadowL];
            for (let k = 0; k < 4; k++) {
              const lx = cOffX[k];
              const lz = cOffZ[k];
              const expectedDy = (centerG ? centerDy : basePlaneBias) + lx * sinRoll - lz * sinPitch;
              const wx = cx + lx * cosY + lz * sinY;
              const wz = cz - lx * sinY + lz * cosY;
              const g = track.sampleGround(wx, safeRayStart, wz);
              if (!g) {
                shadowSampleDy[k] = expectedDy;
              } else {
                const hitDy = g.y - cy;
                const delta = hitDy - expectedDy;
                shadowSampleDy[k] = Math.abs(delta) > 0.45
                  ? expectedDy + THREE.MathUtils.clamp(delta, -0.18, 0.22)
                  : hitDy;
              }
            }
            const dFL = shadowSampleDy[0];
            const dFR = shadowSampleDy[1];
            const dRL = shadowSampleDy[2];
            const dRR = shadowSampleDy[3];
            const invW = 1 / (halfShadowW || 1);
            const invL = 1 / (halfShadowL || 1);

            for (let i = 0; i < shadowVertCount; i++) {
              const u = THREE.MathUtils.clamp(shadowBaseX[i] * invW, -1, 1);
              const v = THREE.MathUtils.clamp(shadowBaseZ[i] * invL, -1, 1);
              let dy;
              if (Math.abs(v) >= Math.abs(u)) {
                if (v >= 0) {
                  dy = (1 - v) * centerDy + (v - u) * 0.5 * dFL + (v + u) * 0.5 * dFR;
                } else {
                  dy = (1 + v) * centerDy + (-v - u) * 0.5 * dRL + (-v + u) * 0.5 * dRR;
                }
              } else if (u > 0) {
                dy = (1 - u) * centerDy + (u + v) * 0.5 * dFR + (u - v) * 0.5 * dRR;
              } else {
                dy = (1 + u) * centerDy + (-u + v) * 0.5 * dFL + (-u - v) * 0.5 * dRL;
              }
              shadowPosAttr.setY(i, THREE.MathUtils.clamp(dy, -2.4, 0.65) + 0.056);
            }
          } else {
            // Fast 1-raycast planar tilt for AI cars using existing chassis pitch/roll
            const slopeW = halfShadowW * sinRoll;
            const slopeL = halfShadowL * sinPitch;
            shadowSampleDy[0] = centerDy - slopeW + slopeL;
            shadowSampleDy[1] = centerDy + slopeW + slopeL;
            shadowSampleDy[2] = centerDy - slopeW - slopeL;
            shadowSampleDy[3] = centerDy + slopeW - slopeL;

            for (let i = 0; i < shadowVertCount; i++) {
              const ux = THREE.MathUtils.clamp((shadowBaseX[i] / halfShadowW + 1) * 0.5, 0, 1);
              const uz = THREE.MathUtils.clamp((shadowBaseZ[i] / halfShadowL + 1) * 0.5, 0, 1);
              const rA = shadowSampleDy[0] * (1 - ux) + shadowSampleDy[1] * ux;
              const rB = shadowSampleDy[2] * (1 - ux) + shadowSampleDy[3] * ux;
              const dy = rA * (1 - uz) + rB * uz;
              shadowPosAttr.setY(i, THREE.MathUtils.clamp(dy, -2.4, 0.65) + 0.056);
            }
          }
            shadowPosAttr.needsUpdate = true;
          if (isNightMode) {
            const beamStartZ = halfL * 0.92;
            const farZ = beamStartZ + beamL * 0.78;
            let farDy = centerDy - farZ * sinPitch;
            if (isPlayer) {
              const fg = track.sampleGround(cx + farZ * sinY, safeRayStart + 1.8, cz + farZ * cosY);
              if (fg) {
                const hitFarDy = fg.y - cy;
                if (Math.abs(hitFarDy - farDy) < 2.2) farDy = hitFarDy;
              }
            }
            lastBeamFarDy = farDy;
            headlightBeamMesh.position.y = 0;
            headlightBeamMesh.rotation.set(0, 0, 0);
            const frontBumperDy = 0.5 * (shadowSampleDy[0] + shadowSampleDy[1]);
            for (let i = 0; i < beamVertCount; i++) {
              const bx = beamBaseX[i];
              const bz = beamBaseZ[i];
              const t = THREE.MathUtils.clamp((bz - beamStartZ) / beamL, 0, 1);
              const baseDy = THREE.MathUtils.lerp(frontBumperDy, farDy, t / 0.78);
              const dy = baseDy + bx * sinRoll * (1 - t * 0.45);
              beamPosAttr.setY(i, THREE.MathUtils.clamp(dy, -3.2, 2.2) + 0.048);
            }
            beamPosAttr.needsUpdate = true;
          }
        }
      } else {
        if (shadowPlane.position.y === 0) {
          for (let i = 0; i < shadowVertCount; i++) shadowPosAttr.setY(i, 0);
          shadowPosAttr.needsUpdate = true;
        }
        shadowPlane.position.y = 0.05;
        shadowPlane.rotation.set(pitch, 0, roll, 'YXZ');
        if (isNightMode) {
          if (headlightBeamMesh.position.y === 0) {
            for (let i = 0; i < beamVertCount; i++) beamPosAttr.setY(i, 0);
            beamPosAttr.needsUpdate = true;
          }
          headlightBeamMesh.position.y = 0.048;
          headlightBeamMesh.rotation.set(pitch * 0.85, 0, roll * 0.85, 'YXZ');
        }
      }

      const isBraking = Boolean(braking);
      if (isBraking !== prevBrakingState) {
        prevBrakingState = isBraking;
        for (const rMat of rearLightMats) {
          if (rMat.emissiveMap) {
            if (rMat.emissive) rMat.emissive.setHex(isBraking ? 0xff3838 : (rMat.userData.origEmissiveHex ?? 0xffffff));
            if (rMat.emissiveIntensity !== undefined) rMat.emissiveIntensity = isBraking ? 6.5 : 1.25;
          } else {
            if (rMat.color) {
              const idleCol = rMat.userData.isSplitRear ? 0xaa1212 : (rMat.userData.origColorHex ?? 0xffffff);
              rMat.color.setHex(isBraking ? 0xff1e1e : idleCol);
            }
            if (rMat.emissive) rMat.emissive.setHex(isBraking ? 0xff0808 : 0xb80808);
            if (rMat.emissiveIntensity !== undefined) rMat.emissiveIntensity = isBraking ? 3.2 : 0.7;
          }
        }
        if (brakeLensMat && brakeHaloMat) {
          brakeLensMat.opacity = isBraking ? 0.92 : 0;
          brakeHaloMat.opacity = isBraking ? 0.85 : 0;
          for (const obj of brakeLightObjs) obj.visible = isBraking;
        }
      }

      if (meta.noExhaustFlame) {
        flameTimer = 0;
      } else if (flameTimer > 0) {
        flameTimer = Math.max(0, flameTimer - dt);
      }
      const pulseAlpha = flameTimer > 0 ? flameTimer / (flameMaxDur || 0.24) : 0;
      const fireStrength = meta.noExhaustFlame ? 0 : Math.max(pulseAlpha, continuousFlame);

      if (fireStrength > 0.02) {
        prevFlameActive = true;
        const flutter = 0.86 + Math.sin(wheelSpinAccum * 3.7 + fireStrength * 9.0) * 0.14;
        const flicker = (0.72 + Math.random() * 0.56) * flutter;
        const pulseW = 0.86 + Math.random() * 0.22;
        outerFlameMat.opacity = Math.min(0.96, fireStrength * (0.80 + Math.random() * 0.24));
        innerFlameMat.opacity = Math.min(1.0, fireStrength * (0.92 + Math.random() * 0.22));
        nozzleGlowMat.opacity = Math.min(0.92, fireStrength * (0.82 + Math.random() * 0.18));
        // Real exhaust heat-color progression: fiery orange pop -> gold-amber -> electric blue-white boost
        if (fireStrength > 0.76) {
          outerFlameMat.color.setHex(0xcbe8ff);
          innerFlameMat.color.setHex(0x8ed8ff);
          nozzleGlowMat.color.setHex(0xbae6fd);
        } else if (fireStrength > 0.45) {
          outerFlameMat.color.setHex(0xffbe5c);
          innerFlameMat.color.setHex(0xe8f5ff);
          nozzleGlowMat.color.setHex(0xffe0a3);
        } else {
          outerFlameMat.color.setHex(0xff7a24);
          innerFlameMat.color.setHex(0xfff1c2);
          nozzleGlowMat.color.setHex(0xff9b45);
        }
        const baseSX = meta.exhaustScaleX ?? 1;
        const baseSZ = meta.exhaustScaleZ ?? 1;
        const xy = (0.74 + fireStrength * 0.32) * pulseW * baseSX;
        const zLen = (0.50 + fireStrength * 0.76) * flicker * baseSZ;
        const glowSz = (0.16 + fireStrength * 0.12) * pulseW * baseSX;
        for (const pf of pipeFlames) {
          pf.visible = true;
          pf.scale.set(xy, xy, zLen);
          pf.userData.outer.rotation.z += dt * 22.0;
          pf.userData.inner.rotation.z -= dt * 29.0;
          pf.userData.glow.scale.set(glowSz, glowSz, 1);
        }
      } else if (prevFlameActive) {
        prevFlameActive = false;
        outerFlameMat.opacity = 0;
        innerFlameMat.opacity = 0;
        nozzleGlowMat.opacity = 0;
        for (const pf of pipeFlames) pf.visible = false;
      }
    }
  };
}
