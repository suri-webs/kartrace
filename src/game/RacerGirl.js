import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { fetchGlbArrayBuffer } from './AssetCache.js';
import { getCharacterSpec, resolveVisibleCharacterId } from '../data/characterCatalog.js';
import {
  buildSyntheticHinataKimonoRig,
  buildSyntheticAutoHumanRig,
  enhanceHinataGlutes,
  SoftBodySpringBank,
  HumanPhysicsDriver,
  applyProceduralBodyPose,
  applyWallJumpLimbs,
  updateChainToRoot
} from './CharacterRig.js';

const TARGET_STAND_HEIGHT = 1.66;
const TARGET_SEAT_HEIGHT = 1.60;
const STAND_POS_X = -1.24;
const STAND_POS_Z = 0.22;
const STAND_YAW = Math.PI * 0.78;

const characterCache = new Map();
const pendingCharacterLoads = new Map();
const girlMaterialCache = new Map();
let sharedGirlLoader = null;
function getSharedGirlLoader() {
  if (!sharedGirlLoader) {
    sharedGirlLoader = new GLTFLoader();
    sharedGirlLoader.setMeshoptDecoder(MeshoptDecoder);
  }
  return sharedGirlLoader;
}

function shrinkImageToCanvas(img, maxDim) {
  const w = img?.width || 512;
  const h = img?.height || 512;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const nw = Math.max(16, Math.round(w * scale));
  const nh = Math.max(16, Math.round(h * scale));
  const c = document.createElement('canvas');
  c.width = nw;
  c.height = nh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, nw, nh);
  }
  return c;
}

function hasCanvasTextureContent(ctx, w, h) {
  if (!ctx || w < 4 || h < 4) return false;
  try {
    let firstR = -1, firstG = -1, firstB = -1, firstA = -1;
    let nonZero = 0;
    let varies = false;
    const stepX = Math.max(1, Math.floor(w / 14));
    const stepY = Math.max(1, Math.floor(h / 14));
    for (let y = Math.floor(stepY * 0.5); y < h; y += stepY) {
      const row = ctx.getImageData(0, y, w, 1).data;
      for (let x = Math.floor(stepX * 0.5); x < w; x += stepX) {
        const i = x * 4;
        const r = row[i], g = row[i + 1], b = row[i + 2], a = row[i + 3];
        if (a > 8 && (r + g + b) > 8) nonZero++;
        if (firstR === -1) { firstR = r; firstG = g; firstB = b; firstA = a; }
        else if (Math.abs(r - firstR) > 3 || Math.abs(g - firstG) > 3 || Math.abs(b - firstB) > 3 || Math.abs(a - firstA) > 3) {
          varies = true;
        }
      }
    }
    return nonZero > 0 && varies;
  } catch {
    return false;
  }
}

function shrinkTex(tex, maxDim) {
  if (!tex?.image || typeof document === 'undefined') return tex;
  const w = tex.image.width || 0;
  const h = tex.image.height || 0;
  if (w < 16 || h < 16) return tex;
  if (w <= maxDim && h <= maxDim) return tex;
  try {
    const c = shrinkImageToCanvas(tex.image, maxDim);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!hasCanvasTextureContent(ctx, c.width, c.height)) return tex;
    const out = new THREE.CanvasTexture(c);
    out.colorSpace = tex.colorSpace || THREE.SRGBColorSpace;
    out.wrapS = tex.wrapS;
    out.wrapT = tex.wrapT;
    out.flipY = tex.flipY;
    out.needsUpdate = true;
    tex.dispose?.();
    return out;
  } catch {
    return tex;
  }
}

/**
 * Fallback decoder: extracts embedded baseColor texture directly from GLB BIN chunk via HTMLImageElement
 * whenever GLTFLoader's ImageBitmapLoader returns null under concurrent asset boot pressure.
 */
async function recoverEmbeddedGlbBaseTexture(glbBuf) {
  if (!glbBuf || glbBuf.byteLength < 28 || typeof document === 'undefined') return null;
  try {
    const view = new DataView(glbBuf);
    if (view.getUint32(0, true) !== 0x46546c67) return null;
    const jsonLen = view.getUint32(12, true);
    if (view.getUint32(16, true) !== 0x4e4f534a) return null;
    const jsonBytes = new Uint8Array(glbBuf, 20, jsonLen);
    const gltf = JSON.parse(new TextDecoder('utf-8').decode(jsonBytes));
    const binHeaderOff = 20 + jsonLen;
    if (binHeaderOff + 8 > glbBuf.byteLength) return null;
    const binOff = binHeaderOff + 8;

    const texIdx = gltf.materials?.[0]?.pbrMetallicRoughness?.baseColorTexture?.index ?? 0;
    const texDef = gltf.textures?.[texIdx];
    const srcIdx = texDef?.source ?? 0;
    const imgDef = gltf.images?.[srcIdx];
    if (!imgDef || imgDef.bufferView === undefined) return null;
    const bv = gltf.bufferViews?.[imgDef.bufferView];
    if (!bv) return null;

    const byteOffset = binOff + (bv.byteOffset || 0);
    const imgSlice = new Uint8Array(glbBuf, byteOffset, bv.byteLength);
    const blob = new Blob([imgSlice], { type: imgDef.mimeType || 'image/png' });
    const objUrl = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.decoding = 'async';
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = objUrl;
      });
      if (typeof img.decode === 'function') {
        await img.decode().catch(() => { });
      }
      if ((img.naturalWidth || img.width || 0) < 16) return null;
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.flipY = false;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = true;
      tex.needsUpdate = true;
      return tex;
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  } catch {
    return null;
  }
}

/**
 * Dilates valid UV-island border pixels outward into uncovered background gutters
 * so mipmapping and bilinear/anisotropic taps never bleed white/grey seam dots onto cloth folds.
 */
function dilateTextureUvSeams(tex, meshes, radius = 4) {
  if (!tex?.image || !meshes?.length || typeof document === 'undefined') return tex;
  const img = tex.image;
  const w = img.width || 0;
  const h = img.height || 0;
  if (w < 16 || h < 16) return tex;

  try {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return tex;
    ctx.drawImage(img, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    const px = imgData.data;

    // Fast grid sample directly on px buffer instead of 14 extra getImageData calls
    let nonZero = 0, varies = false, firstR = -1, firstG = -1, firstB = -1, firstA = -1;
    const stepX = Math.max(1, Math.floor(w / 14));
    const stepY = Math.max(1, Math.floor(h / 14));
    for (let sy = Math.floor(stepY * 0.5); sy < h; sy += stepY) {
      for (let sx = Math.floor(stepX * 0.5); sx < w; sx += stepX) {
        const i = (sy * w + sx) * 4;
        const r = px[i], g = px[i + 1], b = px[i + 2], a = px[i + 3];
        if (a > 8 && (r + g + b) > 8) nonZero++;
        if (firstR === -1) { firstR = r; firstG = g; firstB = b; firstA = a; }
        else if (Math.abs(r - firstR) > 3 || Math.abs(g - firstG) > 3 || Math.abs(b - firstB) > 3 || Math.abs(a - firstA) > 3) {
          varies = true;
        }
      }
    }
    if (nonZero === 0 || !varies) return tex;

    const mask = new Uint8Array(w * h);
    const flipY = Boolean(tex.flipY);

    for (let mi = 0; mi < meshes.length; mi++) {
      const geom = meshes[mi]?.geometry;
      const uv = geom?.attributes?.uv;
      if (!uv) continue;
      const idx = geom.index;
      const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(uv.count / 3);
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        const x0 = uv.getX(i0) * w - 0.5;
        const y0 = (flipY ? 1 - uv.getY(i0) : uv.getY(i0)) * h - 0.5;
        const x1 = uv.getX(i1) * w - 0.5;
        const y1 = (flipY ? 1 - uv.getY(i1) : uv.getY(i1)) * h - 0.5;
        const x2 = uv.getX(i2) * w - 0.5;
        const y2 = (flipY ? 1 - uv.getY(i2) : uv.getY(i2)) * h - 0.5;

        const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
        const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1, x2)));
        const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
        const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1, y2)));

        // Ultra-fast sub-pixel / 1-pixel triangle path (avoids edge checks for ~70% of micro-tris)
        if (maxX - minX <= 1 && maxY - minY <= 1) {
          for (let py = minY; py <= maxY; py++) {
            const rowOff = py * w;
            for (let pxCol = minX; pxCol <= maxX; pxCol++) mask[rowOff + pxCol] = 1;
          }
          continue;
        }

        const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
        if (Math.abs(area) < 1e-6) continue;
        const sign = area > 0 ? 1 : -1;

        const dx01 = (x1 - x0) * sign;
        const dy01 = (y1 - y0) * sign;
        const dx12 = (x2 - x1) * sign;
        const dy12 = (y2 - y1) * sign;
        const dx20 = (x0 - x2) * sign;
        const dy20 = (y0 - y2) * sign;

        let filledAny = false;
        for (let py = minY; py <= maxY; py++) {
          const rowOff = py * w;
          for (let pxCol = minX; pxCol <= maxX; pxCol++) {
            if (dx01 * (py - y0) - dy01 * (pxCol - x0) < -1e-4) continue;
            if (dx12 * (py - y1) - dy12 * (pxCol - x1) < -1e-4) continue;
            if (dx20 * (py - y2) - dy20 * (pxCol - x2) < -1e-4) continue;
            mask[rowOff + pxCol] = 1;
            filledAny = true;
          }
        }
        if (!filledAny) {
          const cx0 = THREE.MathUtils.clamp(Math.round(x0), 0, w - 1);
          const cy0 = THREE.MathUtils.clamp(Math.round(y0), 0, h - 1);
          const cx1 = THREE.MathUtils.clamp(Math.round(x1), 0, w - 1);
          const cy1 = THREE.MathUtils.clamp(Math.round(y1), 0, h - 1);
          const cx2 = THREE.MathUtils.clamp(Math.round(x2), 0, w - 1);
          const cy2 = THREE.MathUtils.clamp(Math.round(y2), 0, h - 1);
          mask[cy0 * w + cx0] = 1;
          mask[cy1 * w + cx1] = 1;
          mask[cy2 * w + cx2] = 1;
        }
      }
    }

    let frontier = [];
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const p = row + x;
        if (mask[p] !== 1) continue;
        if (
          (x > 0 && mask[p - 1] === 0) ||
          (x + 1 < w && mask[p + 1] === 0) ||
          (y > 0 && mask[p - w] === 0) ||
          (y + 1 < h && mask[p + w] === 0)
        ) {
          frontier.push(p);
        }
      }
    }

    for (let pass = 0; pass < radius && frontier.length > 0; pass++) {
      const next = [];
      for (let fi = 0; fi < frontier.length; fi++) {
        const p = frontier[fi];
        const x = p % w;
        const y = (p - x) / w;
        const base = p * 4;
        const r = px[base];
        const g = px[base + 1];
        const b = px[base + 2];
        const a = px[base + 3];
        if (x > 0 && mask[p - 1] === 0) {
          const np = p - 1;
          mask[np] = 2;
          px[np * 4] = r; px[np * 4 + 1] = g; px[np * 4 + 2] = b; px[np * 4 + 3] = a;
          next.push(np);
        }
        if (x + 1 < w && mask[p + 1] === 0) {
          const np = p + 1;
          mask[np] = 2;
          px[np * 4] = r; px[np * 4 + 1] = g; px[np * 4 + 2] = b; px[np * 4 + 3] = a;
          next.push(np);
        }
        if (y > 0 && mask[p - w] === 0) {
          const np = p - w;
          mask[np] = 2;
          px[np * 4] = r; px[np * 4 + 1] = g; px[np * 4 + 2] = b; px[np * 4 + 3] = a;
          next.push(np);
        }
        if (y + 1 < h && mask[p + w] === 0) {
          const np = p + w;
          mask[np] = 2;
          px[np * 4] = r; px[np * 4 + 1] = g; px[np * 4 + 2] = b; px[np * 4 + 3] = a;
          next.push(np);
        }
      }
      frontier = next;
    }

    ctx.putImageData(imgData, 0, 0);
    const out = new THREE.CanvasTexture(c);
    out.colorSpace = THREE.SRGBColorSpace;
    out.wrapS = tex.wrapS;
    out.wrapT = tex.wrapT;
    out.flipY = tex.flipY;
    out.minFilter = THREE.LinearMipmapLinearFilter;
    out.magFilter = THREE.LinearFilter;
    out.anisotropy = 16;
    out.needsUpdate = true;
    tex.dispose?.();
    return out;
  } catch (err) {
    console.warn('UV seam dilation fallback to original texture:', err);
    return tex;
  }
}

function getRecoloredGirlMaterial(carColorHex) {
  const racerData = characterCache.get('racer_girl');
  if (!racerData) return null;
  const col = new THREE.Color(carColorHex ?? 0xdc2626);
  const tr = Math.max(36, Math.round(col.r * 255));
  const tg = Math.max(36, Math.round(col.g * 255));
  const tb = Math.max(36, Math.round(col.b * 255));
  const key = (tr << 16) | (tg << 8) | tb;
  if (girlMaterialCache.has(key)) return girlMaterialCache.get(key);

  const src = racerData.baseSuitImageData;
  let newMap = racerData.baseMap;
  if (src && typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const ctx = c.getContext('2d');
    const dstImg = ctx.createImageData(src.width, src.height);
    const sData = src.data;
    const dData = dstImg.data;

    for (let i = 0; i < sData.length; i += 4) {
      const r = sData[i];
      const g = sData[i + 1];
      const b = sData[i + 2];
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const redRatio = r / Math.max(g, b, 1);

      // Isolate red racing jumpsuit & red helmet shell while preserving skin, dark gloves/shoes, visor & zippers
      if (r > 38 && redRatio > 1.48 && sat > 0.42) {
        const wSat = THREE.MathUtils.clamp((sat - 0.42) / 0.24, 0, 1);
        const wRed = THREE.MathUtils.clamp((redRatio - 1.48) / 0.45, 0, 1);
        const weight = wSat * wRed;
        const shade = THREE.MathUtils.clamp(r / 195, 0.14, 1.18);
        const rr = Math.min(255, Math.round(tr * shade));
        const gg = Math.min(255, Math.round(tg * shade));
        const bb = Math.min(255, Math.round(tb * shade));
        dData[i] = Math.round(r + (rr - r) * weight);
        dData[i + 1] = Math.round(g + (gg - g) * weight);
        dData[i + 2] = Math.round(b + (bb - b) * weight);
      } else {
        dData[i] = r;
        dData[i + 1] = g;
        dData[i + 2] = b;
      }
      dData[i + 3] = sData[i + 3];
    }

    ctx.putImageData(dstImg, 0, 0);
    newMap = new THREE.CanvasTexture(c);
    newMap.colorSpace = THREE.SRGBColorSpace;
    newMap.flipY = racerData.flipY;
    newMap.wrapS = racerData.wrapS;
    newMap.wrapT = racerData.wrapT;
    newMap.needsUpdate = true;
  }

  const mat = new THREE.MeshStandardMaterial({
    map: newMap,
    normalMap: racerData.normalMap,
    roughness: 0.48,
    metalness: 0.12,
    envMapIntensity: 0.72
  });
  girlMaterialCache.set(key, mat);
  return mat;
}

function recolorHinataAtlas(tex) {
  if (!tex?.image || typeof document === 'undefined') return tex;
  const img = tex.image;
  const w = img.width || 512;
  const h = img.height || 512;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return tex;

  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  const skinSrcR = 242;
  const skinSrcG = 220;
  const skinSrcB = 209;
  const skinTgtR = 246;
  const skinTgtG = 202;
  const skinTgtB = 178;

  for (let y = 0; y < h; y++) {
    const inBikiniY = y >= Math.floor(h * 0.72) && y <= Math.floor(h * 0.82);
    const inMouthY = y >= Math.floor(h * 0.72) && y <= Math.floor(h * 0.82);
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];

      // 1) Bikini fabric swatch region (Object_0 top + Object_1 bottom -> U: 0.60..1.0, V: 0.72..0.82) -> Rich Red
      if (inBikiniY && x >= Math.floor(w * 0.60) && b > g && (r + g + b) > 150) {
        const lum = THREE.MathUtils.clamp((r * 0.30 + g * 0.45 + b * 0.25) / 168, 0.35, 1.15);
        d[i] = Math.min(255, Math.round(218 * lum));
        d[i + 1] = Math.min(255, Math.round(22 * lum));
        d[i + 2] = Math.min(255, Math.round(34 * lum));
        continue;
      }

      // Preserve crisp teeth/lip/tongue palette swatches cleanly
      if (inMouthY && x >= Math.floor(w * 0.49) && x <= Math.floor(w * 0.59)) {
        continue;
      }

      // 2) Chalky pale skin pixels (#f2dcd1 & anti-aliased skin edges) -> Warm living anime peach skin
      if (r > 120 && r >= g + 5 && g >= b + 2) {
        const warmth = (r - b) / Math.max(1, r);
        const wBlend = THREE.MathUtils.clamp((warmth - 0.03) / 0.08, 0, 1);
        const tr = (r / skinSrcR) * skinTgtR;
        const tg = (g / skinSrcG) * skinTgtG;
        const tb = (b / skinSrcB) * skinTgtB;
        d[i] = Math.min(255, Math.round(r + (tr - r) * wBlend));
        d[i + 1] = Math.min(255, Math.round(g + (tg - g) * wBlend));
        d[i + 2] = Math.min(255, Math.round(b + (tb - b) * wBlend));
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  const out = new THREE.CanvasTexture(c);
  out.colorSpace = THREE.SRGBColorSpace;
  out.flipY = tex.flipY;
  out.wrapS = tex.wrapS;
  out.wrapT = tex.wrapT;
  out.needsUpdate = true;
  tex.dispose?.();
  return out;
}

function optimizeCharacterGlbBuffer(arrayBuffer, stripUnusedPbr = false) {
  if (!arrayBuffer || arrayBuffer.byteLength < 28) return arrayBuffer;
  const view = new DataView(arrayBuffer);
  if (view.getUint32(0, true) !== 0x46546c67) return arrayBuffer; // not 'glTF'
  const origJsonLen = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a) return arrayBuffer; // not 'JSON'

  const jsonBytes = new Uint8Array(arrayBuffer, 20, origJsonLen);
  const rawJson = new TextDecoder('utf-8').decode(jsonBytes);
  const needsSpecGloss = rawJson.includes('KHR_materials_pbrSpecularGlossiness');
  const needsStrip =
    stripUnusedPbr &&
    (rawJson.includes('"TANGENT"') ||
      rawJson.includes('"TEXCOORD_1"') ||
      rawJson.includes('"TEXCOORD_2"') ||
      rawJson.includes('metallicRoughnessTexture') ||
      rawJson.includes('occlusionTexture') ||
      rawJson.includes('KHR_materials_clearcoat'));
  if (!needsSpecGloss && !needsStrip) return arrayBuffer;

  const gltf = JSON.parse(rawJson);
  if (Array.isArray(gltf.materials)) {
    for (const mat of gltf.materials) {
      if (stripUnusedPbr) {
        if (mat.pbrMetallicRoughness?.metallicRoughnessTexture) {
          delete mat.pbrMetallicRoughness.metallicRoughnessTexture;
        }
        if (mat.occlusionTexture) delete mat.occlusionTexture;
        if (mat.extensions?.KHR_materials_clearcoat) {
          delete mat.extensions.KHR_materials_clearcoat;
          if (Object.keys(mat.extensions).length === 0) delete mat.extensions;
        }
      }
      const sg = mat.extensions?.KHR_materials_pbrSpecularGlossiness;
      if (!sg) continue;
      if (!mat.pbrMetallicRoughness) {
        const gloss = typeof sg.glossinessFactor === 'number' ? sg.glossinessFactor : 0.35;
        mat.pbrMetallicRoughness = {
          baseColorFactor: sg.diffuseFactor || [1, 1, 1, 1],
          baseColorTexture: sg.diffuseTexture,
          metallicFactor: 0.08,
          roughnessFactor: Math.max(0.32, Math.min(0.92, 1 - gloss * 0.65))
        };
      }
      delete mat.extensions.KHR_materials_pbrSpecularGlossiness;
      if (Object.keys(mat.extensions).length === 0) delete mat.extensions;
    }
  }
  if (stripUnusedPbr) {
    if (Array.isArray(gltf.extensionsUsed)) {
      gltf.extensionsUsed = gltf.extensionsUsed.filter((e) => e !== 'KHR_materials_clearcoat');
    }
    if (Array.isArray(gltf.meshes)) {
      for (const m of gltf.meshes) {
        for (const p of m.primitives || []) {
          if (!p.attributes) continue;
          delete p.attributes.TANGENT;
          delete p.attributes.TEXCOORD_1;
          delete p.attributes.TEXCOORD_2;
          delete p.attributes.TEXCOORD_3;
        }
      }
    }
  }
  if (Array.isArray(gltf.extensionsUsed)) {
    gltf.extensionsUsed = gltf.extensionsUsed.filter((e) => e !== 'KHR_materials_pbrSpecularGlossiness');
  }
  if (Array.isArray(gltf.extensionsRequired)) {
    gltf.extensionsRequired = gltf.extensionsRequired.filter((e) => e !== 'KHR_materials_pbrSpecularGlossiness');
  }

  const encoded = new TextEncoder().encode(JSON.stringify(gltf));
  const paddedLen = (encoded.length + 3) & ~3;
  const restLen = arrayBuffer.byteLength - (20 + origJsonLen);
  const out = new Uint8Array(20 + paddedLen + restLen);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, 0x46546c67, true);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, out.byteLength, true);
  outView.setUint32(12, paddedLen, true);
  outView.setUint32(16, 0x4e4f534a, true);
  out.set(encoded, 20);
  for (let i = 20 + encoded.length; i < 20 + paddedLen; i++) out[i] = 0x20;
  if (restLen > 0) out.set(new Uint8Array(arrayBuffer, 20 + origJsonLen), 20 + paddedLen);
  return out.buffer;
}

export async function preloadRacerGirl(characterId = 'racer_girl') {
  const spec = getCharacterSpec(characterId);
  const id = spec.id;
  if (characterCache.has(id)) return characterCache.get(id);
  if (pendingCharacterLoads.has(id)) return pendingCharacterLoads.get(id);

  const promise = (async () => {
    const loader = getSharedGirlLoader();
    const rawBuf = await fetchGlbArrayBuffer(spec.file);
    const glbBuf = optimizeCharacterGlbBuffer(rawBuf, Boolean(spec.tintWithLivery) || id === 'asuka');
    const gltf = await new Promise((resolve, reject) => {
      loader.parse(glbBuf, '', resolve, reject);
    });

    // Recover any missing embedded baseColorTexture if ImageBitmapLoader failed on a large PNG during parallel boot
    if (!spec.tintWithLivery) {
      let needsRecover = false;
      gltf.scene.traverse((obj) => {
        if (!obj.isMesh || !obj.material) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && (!m.map || !m.map.image || ((m.map.image.width || m.map.image.naturalWidth || 0) < 16))) {
            needsRecover = true;
          }
        }
      });
      if (needsRecover) {
        const recoveredTex = await recoverEmbeddedGlbBaseTexture(glbBuf);
        if (recoveredTex) {
          gltf.scene.traverse((obj) => {
            if (!obj.isMesh || !obj.material) return;
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of mats) {
              if (m && (!m.map || !m.map.image || ((m.map.image.width || m.map.image.naturalWidth || 0) < 16))) {
                m.map = recoveredTex;
                m.needsUpdate = true;
              }
            }
          });
        }
      }
    }

    let baseMap = null;
    let normalMap = null;
    let flipY = false;
    let wrapS = THREE.RepeatWrapping;
    let wrapT = THREE.RepeatWrapping;
    let baseSuitImageData = null;

    const processedMats = new Set();
    gltf.scene.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      obj.frustumCulled = false;
      obj.castShadow = false;
      obj.receiveShadow = false;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m || processedMats.has(m)) continue;
        processedMats.add(m);
        if (spec.tintWithLivery) {
          if (m.map && !baseMap) {
            flipY = m.map.flipY;
            wrapS = m.map.wrapS;
            wrapT = m.map.wrapT;
            if (m.map.image && typeof document !== 'undefined') {
              const canvas512 = shrinkImageToCanvas(m.map.image, 512);
              const ctx = canvas512.getContext('2d');
              baseSuitImageData = ctx ? ctx.getImageData(0, 0, canvas512.width, canvas512.height) : null;
              baseMap = new THREE.CanvasTexture(canvas512);
              baseMap.colorSpace = THREE.SRGBColorSpace;
              baseMap.flipY = flipY;
              baseMap.wrapS = wrapS;
              baseMap.wrapT = wrapT;
              baseMap.needsUpdate = true;
              m.map.dispose?.();
            } else {
              baseMap = m.map;
            }
          }
          if (m.normalMap && !normalMap) normalMap = shrinkTex(m.normalMap, 256);
          if (m.roughnessMap) m.roughnessMap.dispose?.();
          if (m.aoMap) m.aoMap.dispose?.();
          if (m.clearcoatRoughnessMap) m.clearcoatRoughnessMap.dispose?.();
        } else {
          // Fast resize before rig building (heavy UV seam dilation deferred to post-decimation 5x-smaller mesh!)
          const isSyntheticHigh =
            id === 'hinata_bikini' ||
            id === 'hinata_kimono' ||
            id === 'hooters_ingrid' ||
            id === 'asuka';
          const texLimit = isSyntheticHigh ? 1280 : 1024;
          if (m.map) {
            m.map = shrinkTex(m.map, texLimit);
            m.map.colorSpace = THREE.SRGBColorSpace;
            m.map.anisotropy = id === 'hooters_ingrid' ? 8 : 4;
            m.map.minFilter = THREE.LinearMipmapLinearFilter;
            m.map.magFilter = THREE.LinearFilter;
            m.map.needsUpdate = true;
          }
          if (m.normalMap) {
            m.normalMap = shrinkTex(m.normalMap, id === 'hinata_bikini' ? 1024 : 512);
            m.normalMap.anisotropy = 4;
            m.normalMap.needsUpdate = true;
          }
          if (id === 'asuka') {
            if (m.roughnessMap) {
              m.roughnessMap.dispose?.();
              m.roughnessMap = null;
            }
            if (m.metalnessMap) {
              m.metalnessMap.dispose?.();
              m.metalnessMap = null;
            }
          } else {
            for (const pbrKey of ['roughnessMap', 'metalnessMap']) {
              if (m[pbrKey]) {
                m[pbrKey] = shrinkTex(m[pbrKey], 512);
                m[pbrKey].needsUpdate = true;
              }
            }
          }
          if (id === 'hinata_kimono') {
            m.roughness = 0.78;
            m.metalness = 0.0;
            if (m.envMapIntensity !== undefined) m.envMapIntensity = 0.24;
            m.color?.setHex(0xffffff);
            m.side = THREE.FrontSide;
            m.needsUpdate = true;
            continue;
          } else if (id === 'hooters_ingrid') {
            m.roughness = 0.64;
            m.metalness = 0.0;
            if (m.envMapIntensity !== undefined) m.envMapIntensity = 0.22;
            m.color?.setHex(0xffffff);
            m.side = THREE.DoubleSide;
            m.needsUpdate = true;
            continue;
          } else if (id === 'asuka') {
            m.roughness = 0.50;
            m.metalness = 0.0;
            if (m.envMapIntensity !== undefined) m.envMapIntensity = 0.28;
            m.color?.setHex(0xffffff);
            m.side = THREE.DoubleSide;
            m.needsUpdate = true;
            continue;
          } else if (id === 'hinata_bikini') {
            const matName = (m.name || '').toLowerCase();
            if (matName.includes('panty') && m.map) {
              m.map = recolorHinataAtlas(m.map);
              m.map.anisotropy = 8;
              m.map.minFilter = THREE.LinearMipmapLinearFilter;
              m.map.magFilter = THREE.LinearFilter;
              m.map.needsUpdate = true;
              // Satin skin/cloth response without blue-sky reflection washing out skin tone
              m.roughness = 0.64;
              m.metalness = 0.0;
              if (m.envMapIntensity !== undefined) m.envMapIntensity = 0.18;
              m.color?.setHex(0xffffff);
            } else if (matName.includes('hair')) {
              m.roughness = 0.28;
              m.metalness = 0.14;
              if (m.envMapIntensity !== undefined) m.envMapIntensity = 1.05;
              m.color?.setHex(0xeef2ff);
            } else if (matName === 'material') {
              m.roughness = 0.60;
              m.metalness = 0.0;
              if (m.envMapIntensity !== undefined) m.envMapIntensity = 0.18;
              m.color?.setRGB(0.96, 0.85, 0.78);
            } else {
              m.roughness = 0.46;
              m.metalness = 0.02;
              if (m.envMapIntensity !== undefined) m.envMapIntensity = 0.45;
              m.color?.setHex(0xffffff);
            }
          }
          m.side = THREE.DoubleSide;
          m.needsUpdate = true;
        }
      }
    });

    let rootScene = gltf.scene;
    if (id === 'hinata_kimono') {
      const rigRes = buildSyntheticHinataKimonoRig(gltf.scene);
      if (rigRes?.root) rootScene = rigRes.root;
    } else if (id === 'hooters_ingrid') {
      const rigRes = buildSyntheticAutoHumanRig(gltf.scene, {
        modelRotY: 0,
        decimateCell: 0.0054,
        tpose: false,
        softBody: true,
        hairGuardZ: -0.042,
        armSeedX: 0.145,
        armMinX: 0.105,
        torsoSeedMaxX: 0.090,
        armCutMaxY: 0.65,
        legCutMaxY: 0.37,
        namePrefix: 'HootersIngrid'
      });
      if (rigRes?.root) rootScene = rigRes.root;
    } else if (id === 'asuka') {
      const rigRes = buildSyntheticAutoHumanRig(gltf.scene, {
        modelRotY: -Math.PI / 2,
        decimateCell: 0.0075,
        tpose: true,
        centerTorsoZ: true,
        softBody: true,
        armSeedX: 0.145,
        armMinX: 0.088,
        torsoSeedMaxX: 0.075,
        restBake: {
          clavDrop: 0.05,
          armDrop: 1.40,
          elbowBend: -0.10,
          legInward: 0.095,
          ankleCounterRoll: 0.085,
          kneeFlex: 0.025
        },
        namePrefix: 'Asuka'
      });
      if (rigRes?.root) rootScene = rigRes.root;
    } else if (id === 'hinata_bikini') {
      let hipsNode = null;
      rootScene.traverse((o) => {
        if (!hipsNode && o.name && o.name.startsWith('hips_03')) hipsNode = o;
      });
      if (hipsNode) enhanceHinataGlutes(rootScene, hipsNode);
    }

    // Dilate UV seams ONLY on final decimated synthetic mesh (radius 4 on 5x fewer tris -> ~15x faster!)
    if (id === 'hinata_kimono' || id === 'hooters_ingrid' || id === 'asuka') {
      const dilatedCache = new Map();
      rootScene.traverse((obj) => {
        if (!obj.isMesh || !obj.material) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!m?.map) continue;
          if (!dilatedCache.has(m.map)) {
            const origTex = m.map;
            const dTex = dilateTextureUvSeams(origTex, [obj], 4);
            dTex.anisotropy = id === 'hooters_ingrid' ? 8 : 4;
            dilatedCache.set(origTex, dTex);
            dilatedCache.set(dTex, dTex);
          }
          m.map = dilatedCache.get(m.map);
          m.needsUpdate = true;
        }
      });
    }

    const clips = {};
    for (const clip of gltf.animations || []) {
      const k = (clip.name || '').toLowerCase();
      if (k.includes('idle')) clips.idle = clip;
      else if (k.includes('walk')) clips.walk = clip;
    }
    if (!clips.idle && gltf.animations?.[0]) clips.idle = gltf.animations[0];
    if (!clips.walk && gltf.animations?.[1]) clips.walk = gltf.animations[1];

    if (clips.idle) {
      const tmpMixer = new THREE.AnimationMixer(rootScene);
      tmpMixer.clipAction(clips.idle).play();
      tmpMixer.setTime(0);
    }
    rootScene.updateMatrixWorld(true);
    const measBox = new THREE.Box3().setFromObject(rootScene);
    const measSize = new THREE.Vector3();
    const measCenter = new THREE.Vector3();
    measBox.getSize(measSize);
    measBox.getCenter(measCenter);
    const rawHeight = measSize.y > 0.01 ? measSize.y : 1.8;

    const data = {
      id,
      spec,
      scene: rootScene,
      clips,
      rawHeight,
      boxMinY: measBox.min.y,
      boxMaxY: measBox.max.y,
      centerX: measCenter.x,
      centerZ: measCenter.z,
      baseMap,
      normalMap,
      flipY,
      wrapS,
      wrapT,
      baseSuitImageData
    };
    characterCache.set(id, data);
    return data;
  })();

  pendingCharacterLoads.set(id, promise);
  try {
    return await promise;
  } finally {
    pendingCharacterLoads.delete(id);
  }
}

export function isRacerGirlLoaded(characterId = 'racer_girl') {
  return characterCache.has(getCharacterSpec(characterId).id);
}

export function getCachedCharacterData(characterId = 'racer_girl') {
  return characterCache.get(getCharacterSpec(characterId).id) || null;
}

const _charRight = new THREE.Vector3(1, 0, 0);
const _charUp = new THREE.Vector3(0, 1, 0);
const _charFwd = new THREE.Vector3(0, 0, 1);
const _qRoot = new THREE.Quaternion();
const _qParent = new THREE.Quaternion();
const _wAxis = new THREE.Vector3();
const _lAxis = new THREE.Vector3();
const _deltaQ = new THREE.Quaternion();
let _lastBendRoot = null;
let _lastBendParent = null;

function bendBoneInCharSpace(girlRoot, bone, charAxis, angleRad, updateChain = true) {
  if (!bone || !bone.parent || Math.abs(angleRad) < 0.0005) return;
  if (updateChain || _lastBendRoot !== girlRoot || _lastBendParent !== bone.parent) {
    updateChainToRoot(girlRoot, bone.parent);
    girlRoot.getWorldQuaternion(_qRoot);
    bone.parent.getWorldQuaternion(_qParent);
    _qParent.invert();
    _lastBendRoot = girlRoot;
    _lastBendParent = bone.parent;
  }
  _wAxis.copy(charAxis).applyQuaternion(_qRoot).normalize();
  _lAxis.copy(_wAxis).applyQuaternion(_qParent).normalize();
  _deltaQ.setFromAxisAngle(_lAxis, angleRad);
  bone.quaternion.premultiply(_deltaQ);
}

export function createRacerGirlInstance({ carModel, characterId = 'racer_girl', liveryColor = null, isPlayer = true, phaseOffset = 0 } = {}) {
  const safeCharId = resolveVisibleCharacterId(characterId);
  const spec = getCharacterSpec(safeCharId);
  const charData = characterCache.get(spec.id) || characterCache.get('racer_girl');
  if (!charData || !carModel) return null;

  const activeSpec = charData.spec || spec;
  const carColorHex = liveryColor ?? carModel.getPrimaryColorHex?.() ?? 0xdc2626;
  const girlMat = activeSpec.tintWithLivery ? getRecoloredGirlMaterial(carColorHex) : null;
  const girlRoot = SkeletonUtils.clone(charData.scene);

  const bones = {};
  const bindQuats = {};
  const bindPos = {};
  const registerBone = (slot, obj) => {
    if (!obj || bones[slot]) return;
    bones[slot] = obj;
    bindQuats[slot] = obj.quaternion.clone();
    bindPos[slot] = obj.position.clone();
    obj.userData.baseQuat = obj.quaternion.clone();
    obj.userData.basePos = obj.position.clone();
  };
  const registerChainBone = (chainSlot, orderArr, prefix, obj) => {
    const idx = orderArr.findIndex((p) => prefix.startsWith(p));
    if (idx < 0) return false;
    if (!bones[chainSlot]) {
      bones[chainSlot] = new Array(orderArr.length).fill(null);
      bindQuats[chainSlot] = new Array(orderArr.length).fill(null);
    }
    if (!bones[chainSlot][idx]) {
      bones[chainSlot][idx] = obj;
      bindQuats[chainSlot][idx] = obj.quaternion.clone();
    }
    return true;
  };
  const hinataBackHairOrder = ['a_2_00', 'b_2_01', 'c_093', 'd_094', 'e_095', 'f_096'];
  const hinataLHairOrder = ['a_4_0127', 'b_4_0128', 'c_3_0129', 'd_3_0130', 'e_3_0131'];
  const hinataRHairOrder = ['a_3_0122', 'b_3_0123', 'c_2_0124', 'd_2_0104', 'e_2_0126'];
  const hinataTipChains = [
    ['3a_3_097', '3b_3_098', '3c_3_099', '3d_0100'],
    ['2a_5_0101', '2b_5_0102', '2c_3_0103', '2d_0105'],
    ['1a_5_0106', '1b_5_0107', '1c_3_0108', '1d_0109'],
    ['1a_6_0110', '1b_6_0111', '1c_4_0112', '1d_2_0113'],
    ['2a_6_0114', '2b_6_0115', '2c_4_0116', '2d_2_0117'],
    ['3a_4_0118', '3b_4_0119', '3c_4_0120', '3d_2_0121']
  ];
  const hinataBangChains = [
    ['2a_3_083', '2b_3_084'],
    ['1a_3_085', '1b_3_086'],
    ['a_087', 'b_088'],
    ['1a_4_089', '1b_4_090'],
    ['2a_4_091', '2b_4_092']
  ];
  const registerNestedChain = (groupKey, chainsList, name, obj) => {
    for (let ci = 0; ci < chainsList.length; ci++) {
      const idx = chainsList[ci].findIndex((p) => name.startsWith(p));
      if (idx >= 0) {
        if (!bones[groupKey]) {
          bones[groupKey] = chainsList.map((ch) => new Array(ch.length).fill(null));
          bindQuats[groupKey] = chainsList.map((ch) => new Array(ch.length).fill(null));
        }
        if (!bones[groupKey][ci][idx]) {
          bones[groupKey][ci][idx] = obj;
          bindQuats[groupKey][ci][idx] = obj.quaternion.clone();
        }
        return true;
      }
    }
    return false;
  };
  const hinataLFingerPrefixes = ['5a_2_040', '5b_2_041', '4a_2_043', '4b_2_044', '3a_2_046', '3b_2_047', '2a_2_049', '2b_2_050'];
  const hinataRFingerPrefixes = ['5a_019', '5b_020', '4a_022', '4b_023', '3a_025', '3b_026', '2a_028', '2b_029'];
  const registerFinger = (key, prefixes, name, obj) => {
    if (!prefixes.some((p) => name.startsWith(p))) return false;
    if (!bones[key]) { bones[key] = []; bindQuats[key] = []; }
    bones[key].push(obj);
    bindQuats[key].push(obj.quaternion.clone());
    return true;
  };

  girlRoot.traverse((obj) => {
    obj.frustumCulled = false;
    if (obj.isMesh) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      if (girlMat) obj.material = girlMat;
    }
    const rawName = obj.name || '';
    const isRealBone = obj.isBone || rawName.startsWith('Bip001') || rawName.startsWith('syn_') || rawName.startsWith('soft_');
    if (!isRealBone && activeSpec.id !== 'hinata_bikini' && activeSpec.id !== 'race_driver') return;

    if (rawName.startsWith('syn_')) {
      const slot = rawName.slice(4);
      registerBone(slot, obj);
    } else if (activeSpec.id === 'racer_girl') {
      const k = rawName.replace(/[\s_]+/g, '').toLowerCase();
      if (k.includes('spine2')) registerBone('spine2', obj);
      else if (k.includes('head')) registerBone('head', obj);
      else if (k.includes('lclavicle')) registerBone('lClavicle', obj);
      else if (k.includes('lupperarm')) registerBone('lUpperArm', obj);
      else if (k.includes('lforearm')) registerBone('lForearm', obj);
      else if (k.includes('lhand')) registerBone('lHand', obj);
      else if (k.includes('rclavicle')) registerBone('rClavicle', obj);
      else if (k.includes('rupperarm')) registerBone('rUpperArm', obj);
      else if (k.includes('rforearm')) registerBone('rForearm', obj);
      else if (k.includes('rhand')) registerBone('rHand', obj);
      else if (k.includes('lthigh')) registerBone('lThigh', obj);
      else if (k.includes('lcalf')) registerBone('lCalf', obj);
      else if (k.includes('rthigh')) registerBone('rThigh', obj);
      else if (k.includes('rcalf')) registerBone('rCalf', obj);
    } else if (activeSpec.id === 'race_driver') {
      if (rawName.startsWith('Hips_')) registerBone('hips', obj);
      else if (rawName.startsWith('Spine_')) registerBone('lowerSpine', obj);
      else if (rawName.startsWith('Spine1_')) registerBone('spine', obj);
      else if (rawName.startsWith('Spine2_')) registerBone('spine2', obj);
      else if (rawName.startsWith('Neck_')) registerBone('neck', obj);
      else if (rawName.startsWith('Head_')) registerBone('head', obj);
      else if (rawName.startsWith('LeftShoulder_')) registerBone('lClavicle', obj);
      else if (rawName.startsWith('LeftArm_')) registerBone('lUpperArm', obj);
      else if (rawName.startsWith('LeftForeArm_')) registerBone('lForearm', obj);
      else if (rawName.startsWith('LeftHand_0')) registerBone('lHand', obj);
      else if (rawName.startsWith('RightShoulder_')) registerBone('rClavicle', obj);
      else if (rawName.startsWith('RightArm_')) registerBone('rUpperArm', obj);
      else if (rawName.startsWith('RightForeArm_')) registerBone('rForearm', obj);
      else if (rawName.startsWith('RightHand_0')) registerBone('rHand', obj);
      else if (rawName.startsWith('LeftUpLeg_')) registerBone('lThigh', obj);
      else if (rawName.startsWith('LeftLeg_')) registerBone('lCalf', obj);
      else if (rawName.startsWith('LeftFoot_')) registerBone('lAnkle', obj);
      else if (rawName.startsWith('RightUpLeg_')) registerBone('rThigh', obj);
      else if (rawName.startsWith('RightLeg_')) registerBone('rCalf', obj);
      else if (rawName.startsWith('RightFoot_')) registerBone('rAnkle', obj);
    } else if (activeSpec.id === 'hinata_bikini') {
      // Skip leaf helper duplicates ending with _0_<id> / _1_<id>
      if (/_\d_\d+$/.test(rawName)) return;
      if (rawName.startsWith('hips_03')) registerBone('hips', obj);
      else if (rawName.startsWith('lower_04')) registerBone('lowerSpine', obj);
      else if (rawName.startsWith('middle_05')) registerBone('spine', obj);
      else if (rawName.startsWith('upper_06')) registerBone('spine2', obj);
      else if (rawName.startsWith('neck1_0132')) registerBone('neck', obj);
      else if (rawName.startsWith('upper_2_056')) registerBone('head', obj);
      else if (rawName.startsWith('1_2_034')) registerBone('lClavicle', obj);
      else if (rawName.startsWith('2_2_035')) registerBone('lUpperArm', obj);
      else if (rawName.startsWith('elbow_2_037')) registerBone('lForearm', obj);
      else if (rawName.startsWith('wrist_2_039')) registerBone('lHand', obj);
      else if (rawName.startsWith('1_013')) registerBone('rClavicle', obj);
      else if (rawName.startsWith('2_014')) registerBone('rUpperArm', obj);
      else if (rawName.startsWith('elbow_016')) registerBone('rForearm', obj);
      else if (rawName.startsWith('wrist_018')) registerBone('rHand', obj);
      else if (rawName.startsWith('thigh_0136')) registerBone('lThigh', obj);
      else if (rawName.startsWith('knee_0137')) registerBone('lCalf', obj);
      else if (rawName.startsWith('ankle_0138')) registerBone('lAnkle', obj);
      else if (rawName.startsWith('ctrl_0139')) registerBone('lToes', obj);
      else if (rawName.startsWith('thigh_2_0141')) registerBone('rThigh', obj);
      else if (rawName.startsWith('knee_2_0142')) registerBone('rCalf', obj);
      else if (rawName.startsWith('ankle_2_0143')) registerBone('rAnkle', obj);
      else if (rawName.startsWith('ctrl_2_0144')) registerBone('rToes', obj);
      else if (rawName.startsWith('upper_3_057')) registerBone('lEyelid', obj);
      else if (rawName.startsWith('upper_4_059')) registerBone('rEyelid', obj);
      else if (rawName.startsWith('left_010')) registerBone('lChest', obj);
      else if (rawName.startsWith('op2_2_011')) registerBone('lChestTip', obj);
      else if (rawName.startsWith('right_07')) registerBone('rChest', obj);
      else if (rawName.startsWith('op2_08')) registerBone('rChestTip', obj);
      else if (rawName === 'soft_lGlute') registerBone('lGlute', obj);
      else if (rawName === 'soft_rGlute') registerBone('rGlute', obj);
      else {
        registerChainBone('hairBack', hinataBackHairOrder, rawName, obj) ||
          registerChainBone('hairL', hinataLHairOrder, rawName, obj) ||
          registerChainBone('hairR', hinataRHairOrder, rawName, obj) ||
          registerNestedChain('hairTips', hinataTipChains, rawName, obj) ||
          registerNestedChain('hairBangs', hinataBangChains, rawName, obj) ||
          registerFinger('lFingers', hinataLFingerPrefixes, rawName, obj) ||
          registerFinger('rFingers', hinataRFingerPrefixes, rawName, obj);
      }
    }
  });

  const standParent = carModel.root;
  const seatParent = carModel.seatParent || carModel.chassisPivot || carModel.root;
  const seat = carModel.seat || carModel.cockpit || { x: -0.22, y: 1.08, z: -0.12 };
  const halfH = carModel.halfH ?? 0.56;
  const doorSide = (seat.x ?? -0.22) > 0.05 ? 1 : -1;
  // Face every racer cleanly toward the menu/grid camera (just like the left-side hero pose)
  // while keeping shortest-angle turn into the car door during boarding
  const standOutsideYaw = doorSide > 0 ? -Math.PI * 0.84 : Math.PI * 1.12;
  const seatOffsetY = (activeSpec.seatButtBelowTop ?? 0.800) - 0.800;
  const seatOffsetZ = -0.150 - (activeSpec.seatRearZ ?? -0.150);
  const standX = doorSide * 1.32;
  const seatZ = (seat.z ?? -0.12) + seatOffsetZ;
  const standZ = seatZ - 0.28;
  const doorAdjX = doorSide * 0.88;
  const standScale = TARGET_STAND_HEIGHT / (charData.rawHeight || 1.8);
  const seatScale = (TARGET_SEAT_HEIGHT * (activeSpec.seatScaleMul ?? 1.0)) / (charData.rawHeight || 1.8);
  const isProceduralChar = activeSpec.poseType !== 'animated';
  const standGroundY = -(charData.boxMinY || 0) * standScale + (isProceduralChar ? 0.003 : 0);
  const cx = charData.centerX || 0;
  const cz = charData.centerZ || 0;
  const applyScale = (sc) => {
    girlRoot.scale.setScalar(sc);
    girlRoot.position.set(-cx * sc, 0, -cz * sc);
  };

  // Driver seat placed squarely on seat cushion regardless of character rig origin
  const seatX = seat.x ?? -0.22;
  const seatY = ((seat.y ?? 1.08) + seatOffsetY - halfH) - (charData.boxMaxY || 1.8) * seatScale;

  const anchor = new THREE.Group();
  anchor.add(girlRoot);
  standParent.add(anchor);

  const mixer = new THREE.AnimationMixer(girlRoot);
  const idleAction = charData.clips?.idle ? mixer.clipAction(charData.clips.idle) : null;
  const walkAction = charData.clips?.walk ? mixer.clipAction(charData.clips.walk) : null;
  const softBank = activeSpec.softBody ? new SoftBodySpringBank() : null;
  const humanDriver = isProceduralChar ? new HumanPhysicsDriver(phaseOffset) : null;
  const _tmpBoneScale = new THREE.Vector3(1, 1, 1);

  const applySoftBodyOverlay = () => {
    if (!softBank) return;
    const applySoftPart = (slot, spring, isGlute = false, tipSlot = null) => {
      const bone = bones[slot];
      if (!bone) return;
      if (bindQuats[slot]) bone.quaternion.copy(bindQuats[slot]);
      if (bindPos[slot]) bone.position.copy(bindPos[slot]);
      bone.scale.set(1, 1, 1);

      // Natural 3D soft-tissue pitch bounce, lateral sway & subtle roll/twist without mesh over-stretching
      const pitchAngle = THREE.MathUtils.clamp((isGlute ? 1 : -1) * spring.p.y * 5.0, -0.22, 0.22);
      const swayAngle = THREE.MathUtils.clamp(spring.p.x * 4.2, -0.15, 0.15);
      const yawAngle = THREE.MathUtils.clamp(spring.p.x * 2.4, -0.09, 0.09);
      bendBoneInCharSpace(girlRoot, bone, _charRight, pitchAngle);
      bendBoneInCharSpace(girlRoot, bone, _charFwd, swayAngle, false);
      bendBoneInCharSpace(girlRoot, bone, _charUp, yawAngle, false);

      // Volume-preserving vertical stretch on downward drop / squash on upward rebound
      const stretchY = THREE.MathUtils.clamp(-spring.p.y * 0.90, -0.04, 0.045);
      const radialXY = 1 - stretchY * 0.45;
      bone.scale.set(radialXY, 1 + stretchY, radialXY);

      if (bone.parent) {
        bone.parent.getWorldScale(_tmpBoneScale);
        const invY = 1 / Math.max(1e-4, _tmpBoneScale.y);
        bone.position.y += spring.p.y * 0.22 * invY;
        bone.position.z += spring.p.z * 0.16 * invY;
        bone.position.x += spring.p.x * 0.15 * invY;
      }

      if (tipSlot && bones[tipSlot]) {
        const tip = bones[tipSlot];
        if (bindQuats[tipSlot]) tip.quaternion.copy(bindQuats[tipSlot]);
        if (bindPos[tipSlot]) tip.position.copy(bindPos[tipSlot]);
        tip.scale.set(1, 1, 1);
        const tipLag = THREE.MathUtils.clamp(-spring.v.y * 0.16, -0.15, 0.15);
        const tipSway = THREE.MathUtils.clamp(spring.v.x * 0.12, -0.10, 0.10);
        bendBoneInCharSpace(girlRoot, tip, _charRight, tipLag);
        bendBoneInCharSpace(girlRoot, tip, _charFwd, tipSway, false);
      }
    };

    applySoftPart('lChest', softBank.lChest, false, 'lChestTip');
    applySoftPart('rChest', softBank.rChest, false, 'rChestTip');
    applySoftPart('lGlute', softBank.lGlute, true, null);
    applySoftPart('rGlute', softBank.rGlute, true, null);
  };
  if (idleAction) {
    idleAction.setLoop(THREE.LoopRepeat, Infinity);
    idleAction.play();
  }
  if (walkAction) {
    walkAction.setLoop(THREE.LoopRepeat, Infinity);
    walkAction.timeScale = 1.15;
  }

  let activeClip = 'idle';
  let seatedFactor = 0;
  let smoothSteer = 0;
  let outsideOffsetY = 0;
  let attachedToSeat = false;
  let attachedToWorld = false;
  let hideInCockpit = false;

  // Blast ejection -> fall on road -> get up -> walk back inside car state
  let ejectState = null;
  const _tmpWPos = new THREE.Vector3();
  const _tmpDoorPos = new THREE.Vector3();
  const _wallProbeOrigin = new THREE.Vector3();
  const _wallProbeDir = new THREE.Vector3();
  const _wallDirs = [
    [1, 0], [-1, 0], [0, 1], [0, -1]
  ];
  const _vaultProjTmp = new THREE.Vector3();

  /**
   * Finds a jumpable barrier / outer-collider crossing in front of the on-foot driver
   * and returns a clean parkour vault trajectory to open ground on the far side.
   */
  const tryCreateWallVault = (ej, moveX, moveZ, mLen, camYaw, groundY, collideCars) => {
    if (!ej?.track?.probeWall) return null;
    const curProj = ej.trackProgress ? ej.trackProgress.project(ej.pos, -1) : null;
    const mapCfg = ej.trackProgress?.mapConfig;
    const maxCorr = curProj
      ? (typeof mapCfg?.getMaxCorridorWidth === 'function'
        ? mapCfg.getMaxCorridorWidth(curProj.index, curProj) - 0.85
        : ((mapCfg?.maxCorridorWidth ?? 24) - 0.85))
      : 24;

    const dirs = [];
    const addDir = (x, z) => {
      const len = Math.hypot(x, z);
      if (len < 0.01) return;
      const nx = x / len;
      const nz = z / len;
      for (let i = 0; i < dirs.length; i++) {
        if (dirs[i][0] * nx + dirs[i][1] * nz > 0.94) return;
      }
      dirs.push([nx, nz]);
    };

    if (mLen > 0.05) addDir(moveX, moveZ);
    addDir(Math.sin(ej.yaw), Math.cos(ej.yaw));
    addDir(Math.sin(camYaw), Math.cos(camYaw));
    if (curProj && curProj.distanceFromCenter > 4.2) {
      addDir(curProj.point.x - ej.pos.x, curProj.point.z - ej.pos.z);
    }

    const probeHeights = [0.40, 0.85, 1.25];
    const clearStepOffsets = [1.15, 1.65, 2.25, 2.85, 3.45];

    for (let di = 0; di < dirs.length; di++) {
      const dx = dirs[di][0];
      const dz = dirs[di][1];
      _wallProbeDir.set(dx, 0, dz);

      let nearestHit = null;
      for (let hi = 0; hi < probeHeights.length; hi++) {
        _wallProbeOrigin.set(ej.pos.x, ej.pos.y + probeHeights[hi], ej.pos.z);
        const h = ej.track.probeWall(_wallProbeOrigin, _wallProbeDir, 1.50);
        if (h && h.face && Math.abs(h.face.normal.y) < 0.85) {
          if (!nearestHit || h.distance < nearestHit.distance) nearestHit = h;
        }
      }
      if (!nearestHit) continue;

      const hitDist = nearestHit.distance;
      // Measure wall crest height & differentiate jumpable guardrails/boundaries from tall cliffs/buildings
      let wallTopRel = 1.15;
      const crestHeights = [1.25, 1.65, 2.05, 2.40];
      let blockedAbove24 = false;
      for (let ci = 0; ci < crestHeights.length; ci++) {
        const ch = crestHeights[ci];
        _wallProbeOrigin.set(ej.pos.x, ej.pos.y + ch, ej.pos.z);
        const uh = ej.track.probeWall(_wallProbeOrigin, _wallProbeDir, hitDist + 0.65);
        if (uh && uh.face && Math.abs(uh.face.normal.y) < 0.85) {
          if (ch >= 2.35) blockedAbove24 = true;
          else wallTopRel = ch;
        }
      }

      for (let si = 0; si < clearStepOffsets.length; si++) {
        const dist = hitDist + clearStepOffsets[si];
        let lx = ej.pos.x + dx * dist;
        let lz = ej.pos.z + dz * dist;

        let lProj = null;
        if (ej.trackProgress) {
          _vaultProjTmp.set(lx, ej.pos.y, lz);
          lProj = ej.trackProgress.project(_vaultProjTmp, -1);
          const movingInward = curProj && lProj.distanceFromCenter < curProj.distanceFromCenter;
          if (lProj.distanceFromCenter > maxCorr + 0.45 && !movingInward) continue;
        }

        const refLY = lProj ? lProj.roadRefY : groundY;
        let g = ej.track.sampleGround?.(lx, Math.max(ej.pos.y + 4.8, refLY + 5.5), lz);
        if (!g && lProj && curProj && lProj.distanceFromCenter < curProj.distanceFromCenter && lProj.distanceFromCenter < maxCorr + 2.0) {
          g = { y: refLY, surface: 0 };
        }
        if (!g) continue;
        if (g.y < refLY - 4.2 || g.y > ej.pos.y + 2.35 || g.y < ej.pos.y - 4.2) continue;

        // Only vault past tall quads (>2.4m) when returning onto road/curb or back inside the corridor
        const isTrackOrReturn = g.surface === 0 || g.surface === 1 || Boolean(lProj && curProj && lProj.distanceFromCenter < curProj.distanceFromCenter);
        if (blockedAbove24 && !isTrackOrReturn) continue;

        // Confirm landing coordinate is clear open space rather than jammed inside solid geometry
        let jammed = false;
        for (let wi = 0; wi < _wallDirs.length; wi++) {
          _wallProbeDir.set(_wallDirs[wi][0], 0, _wallDirs[wi][1]);
          _wallProbeOrigin.set(lx, g.y + 0.85, lz);
          const wh = ej.track.probeWall(_wallProbeOrigin, _wallProbeDir, 0.34);
          if (wh && wh.face && Math.abs(wh.face.normal.y) < 0.82) {
            jammed = true;
            break;
          }
        }
        if (jammed) continue;

        // Nudge landing spot clear of cars if parked immediately behind the wall
        const nudgeClearOfCar = (cPos, cYaw, cHalfW, cHalfL) => {
          const cdx = lx - cPos.x;
          const cdz = lz - cPos.z;
          const fx = Math.sin(cYaw);
          const fz = Math.cos(cYaw);
          const rx = Math.cos(cYaw);
          const rz = -Math.sin(cYaw);
          const clx = cdx * rx + cdz * rz;
          const clz = cdx * fx + cdz * fz;
          const padW = (cHalfW || 0.92) + 0.34;
          const padL = (cHalfL || 1.60) + 0.34;
          if (Math.abs(clx) < padW && Math.abs(clz) < padL) {
            const px = padW - Math.abs(clx);
            const pz = padL - Math.abs(clz);
            if (px < pz) {
              const s = clx >= 0 ? 1 : -1;
              lx += rx * s * px;
              lz += rz * s * px;
            } else {
              const s = clz >= 0 ? 1 : -1;
              lx += fx * s * pz;
              lz += fz * s * pz;
            }
          }
        };
        nudgeClearOfCar(standParent.position, standParent.rotation.y, carModel.halfW, carModel.halfL);
        if (collideCars) {
          for (let ci = 0; ci < collideCars.length; ci++) {
            const ai = collideCars[ci];
            if (ai?.position) nudgeClearOfCar(ai.position, ai.yaw || 0, ai.car?.halfW, ai.car?.halfL);
          }
        }

        const endY = g.y + standGroundY;
        const apexOffset = THREE.MathUtils.clamp(blockedAbove24 ? 1.52 : wallTopRel + 0.38, 1.40, 2.05);
        const apexY = Math.max(ej.pos.y, endY) + apexOffset;
        return {
          active: true,
          age: 0,
          dur: 0.56,
          startPos: ej.pos.clone(),
          endPos: new THREE.Vector3(lx, endY, lz),
          apexY,
          yaw: Math.atan2(dx, dz)
        };
      }
    }
    return null;
  };
  const resolveHumanWalls = (ej, radius = 0.46, reflectVel = false) => {
    if (!ej) return;
    if (ej.track?.probeWall) {
      for (let i = 0; i < _wallDirs.length; i++) {
        const dx = _wallDirs[i][0];
        const dz = _wallDirs[i][1];
        _wallProbeDir.set(dx, 0, dz);
        _wallProbeOrigin.set(ej.pos.x, ej.pos.y + 0.72, ej.pos.z);
        const hi = ej.track.probeWall(_wallProbeOrigin, _wallProbeDir, radius);
        _wallProbeOrigin.set(ej.pos.x, ej.pos.y + 0.30, ej.pos.z);
        const lo = ej.track.probeWall(_wallProbeOrigin, _wallProbeDir, radius);
        let hit = hi;
        if (lo && lo.face && Math.abs(lo.face.normal.y) < 0.78) {
          if (!hit || lo.distance < hit.distance) hit = lo;
        }
        if (hit && hit.face && Math.abs(hit.face.normal.y) < 0.82) {
          let nx = hit.face.normal.x;
          let nz = hit.face.normal.z;
          const nl = Math.hypot(nx, nz);
          if (nl > 0.05) {
            nx /= nl;
            nz /= nl;
            if (nx * dx + nz * dz > 0) {
              nx = -nx;
              nz = -nz;
            }
            const push = radius - hit.distance + 0.02;
            if (push > 0) {
              ej.pos.x += nx * push;
              ej.pos.z += nz * push;
              if (reflectVel) {
                const vn = ej.vel.x * nx + ej.vel.z * nz;
                if (vn < 0) {
                  ej.vel.x -= 1.35 * vn * nx;
                  ej.vel.z -= 1.35 * vn * nz;
                }
              }
            }
          }
        }
      }
    }
    if (ej.trackProgress) {
      const pProj = ej.trackProgress.project(ej.pos, -1);
      const mapCfg = ej.trackProgress.mapConfig;
      const maxCorr =
        typeof mapCfg?.getMaxCorridorWidth === 'function'
          ? mapCfg.getMaxCorridorWidth(pProj.index, pProj) - 0.85
          : ((mapCfg?.maxCorridorWidth ?? 24) - 0.85);
      if (pProj.distanceFromCenter > maxCorr) {
        const cx = pProj.point.x - ej.pos.x;
        const cz = pProj.point.z - ej.pos.z;
        const cl = Math.hypot(cx, cz) || 1;
        const pull = pProj.distanceFromCenter - maxCorr;
        ej.pos.x += (cx / cl) * pull;
        ej.pos.z += (cz / cl) * pull;
        if (reflectVel) {
          const rnx = cx / cl;
          const rnz = cz / cl;
          const vn = ej.vel.x * rnx + ej.vel.z * rnz;
          if (vn < 0) {
            ej.vel.x -= 1.35 * vn * rnx;
            ej.vel.z -= 1.35 * vn * rnz;
          }
        }
      }
    }
  };

  const setParentTo = (targetMode) => {
    if (targetMode === 'world' && ejectState?.worldScene) {
      if (attachedToWorld) return;
      attachedToWorld = true;
      attachedToSeat = false;
      anchor.removeFromParent();
      ejectState.worldScene.add(anchor);
      return;
    }
    const toSeat = targetMode === 'seat';
    if (!attachedToWorld && toSeat === attachedToSeat) return;
    attachedToWorld = false;
    attachedToSeat = toSeat;
    anchor.removeFromParent();
    (toSeat ? seatParent : standParent).add(anchor);
  };

  const setAnimClip = (wantClip, speed = 1.15) => {
    const act = wantClip === 'walk' ? walkAction : idleAction;
    if (act && wantClip === 'walk') act.timeScale = speed;
    if (wantClip !== activeClip) {
      const fromAct = activeClip === 'walk' ? walkAction : idleAction;
      if (act) {
        act.reset().play();
        if (fromAct && fromAct !== act) {
          fromAct.crossFadeTo(act, 0.18, true);
        }
      }
      activeClip = wantClip;
    }
  };

  let lastOutVelY = 0;
  let prevWasInAir = false;
  let remoteFootActive = false;
  let remoteFootAge = 0;
  const _remoteFootPos = new THREE.Vector3();
  const _remoteTargetPos = new THREE.Vector3();

  const stepAnimClipOrProcedural = (dt, animName, animPhase, { clipSpeed = 1.15, velY = 0, cutePhase = 0, cuteJumpAmp = 0 } = {}) => {
    if (!isProceduralChar) {
      const clipName = animName === 'walk' || animName === 'run' ? 'walk' : 'idle';
      setAnimClip(clipName, clipSpeed);
      mixer.update(animName === 'thrown' ? dt * 0.25 : dt);
      resetUntrackedBones();
      return;
    }
    applyProceduralBodyPose({
      root: girlRoot,
      bones,
      bindQuats,
      bindPos,
      poseType: activeSpec.poseType,
      animState: animName,
      phase: animPhase,
      cutePhase,
      cuteJumpAmp,
      velY,
      driver: humanDriver,
      bendBoneFn: bendBoneInCharSpace
    });
  };

  const applyDoorReachPose = (reachAmt, pullSweep = 0, isClosing = false) => {
    if (reachAmt <= 0.01) return;
    // Latch arm faces the car door handle: right arm on left-side door (doorSide < 0), left arm on right-side door
    const latchSide = doorSide < 0 ? 1 : -1; // +1 => Right arm, -1 => Left arm
    const upper = latchSide > 0 ? bones.rUpperArm : bones.lUpperArm;
    const fore = latchSide > 0 ? bones.rForearm : bones.lForearm;
    const clav = latchSide > 0 ? bones.rClavicle : bones.lClavicle;
    const hand = latchSide > 0 ? bones.rHand : bones.lHand;
    if (clav) bendBoneInCharSpace(girlRoot, clav, _charUp, latchSide * 0.14 * reachAmt);
    bendBoneInCharSpace(girlRoot, bones.spine2, _charUp, -latchSide * 0.16 * reachAmt);
    bendBoneInCharSpace(girlRoot, bones.spine2, _charRight, (isClosing ? 0.06 : 0.10) * reachAmt);

    // Reach hand cleanly forward/outward to latch handle (standing) or laterally from seat to pull door shut (closing)
    if (upper) {
      if (isClosing) {
        bendBoneInCharSpace(girlRoot, upper, _charRight, 0.12 * reachAmt);
        bendBoneInCharSpace(girlRoot, upper, _charUp, latchSide * (-0.52 + pullSweep * 0.48) * reachAmt);
        bendBoneInCharSpace(girlRoot, upper, _charFwd, latchSide * (-0.28 + pullSweep * 0.22) * reachAmt);
      } else {
        bendBoneInCharSpace(girlRoot, upper, _charRight, (-1.18 + pullSweep * 0.25) * reachAmt);
        bendBoneInCharSpace(girlRoot, upper, _charUp, latchSide * (-0.16 + pullSweep * 0.52) * reachAmt);
        bendBoneInCharSpace(girlRoot, upper, _charFwd, latchSide * (-0.14 - pullSweep * 0.22) * reachAmt);
      }
    }
    if (fore) {
      bendBoneInCharSpace(girlRoot, fore, _charRight, (isClosing ? (0.35 - pullSweep * 0.35) : (-0.38 - pullSweep * 0.42)) * reachAmt);
    }
    if (hand) {
      bendBoneInCharSpace(girlRoot, hand, _charRight, 0.18 * reachAmt);
    }
  };

  const applyCuteOutsideIdle = (age, dt = 0.016) => {
    outsideOffsetY = 0;
    lastOutVelY = 0;

    // Grounded natural standing beside car (zero jump/hop) with gentle breathing sway
    anchor.position.set(standX, standGroundY, standZ);
    const swayYaw = Math.sin((age + phaseOffset) * 1.45) * 0.025;
    anchor.rotation.set(0, standOutsideYaw + swayYaw, 0);
    applyScale(standScale);

    if (isProceduralChar) {
      humanDriver?.step(dt, {
        speed: 0,
        velY: 0,
        yaw: standOutsideYaw,
        inAir: false,
        landingShock: 0
      });
      stepAnimClipOrProcedural(dt, 'idle', age);
    }

    if (softBank) {
      softBank.step(dt, {
        velY: 0,
        isMoving: false,
        isGrounded: true,
        landingShock: 0
      });
      applySoftBodyOverlay();
    }

    if (!isPlayer || isProceduralChar) return;

    const breath = Math.sin((age + phaseOffset) * 1.9);
    bendBoneInCharSpace(girlRoot, bones.spine2, _charRight, breath * 0.022);
    bendBoneInCharSpace(girlRoot, bones.head, _charFwd, Math.sin((age + phaseOffset) * 0.95) * 0.03);
  };

  // Start standing neatly beside the car rear-quarter (clear of door swing path)
  anchor.position.set(standX, standGroundY, standZ);
  anchor.rotation.set(0, standOutsideYaw, 0);
  applyScale(standScale);
  carModel.setDoorOpen?.(0);

  let idleBreathAge = 0;
  // Real-life second-order human torso & neck spring physics (G-force pitch/roll + bump suspension + calm gaze)
  let gPitch = 0;
  let gPitchVel = 0;
  let gRoll = 0;
  let gRollVel = 0;
  let headBobY = 0;
  let headBobVel = 0;
  let smoothHeadYaw = 0;

  const trackedIdleNames = new Set(
    (charData.clips?.idle?.tracks || []).map((t) => String(t.name || '').split('.')[0])
  );
  const trackedWalkNames = new Set(
    (charData.clips?.walk?.tracks || []).map((t) => String(t.name || '').split('.')[0])
  );
  const poseBones = [
    bones.spine2, bones.head,
    bones.lUpperArm, bones.lForearm,
    bones.rUpperArm, bones.rForearm,
    bones.lThigh, bones.lCalf,
    bones.rThigh, bones.rCalf
  ];

  const resetUntrackedBones = () => {
    const curTracked = activeClip === 'walk' ? trackedWalkNames : trackedIdleNames;
    for (const b of poseBones) {
      if (b && b.userData?.baseQuat && !curTracked.has(b.name)) {
        b.quaternion.copy(b.userData.baseQuat);
      }
    }
  };

  const stepHumanPhysics = (dt, { accelLong = 0, lateralG = 0, curbRumble = 0, bumpShock = 0 } = {}) => {
    const cDt = Math.min(0.04, dt);
    // Acceleration pushes driver back into seat (-pitch); braking surges chest forward (+pitch)
    const targetPitch = THREE.MathUtils.clamp(-accelLong * 0.011, -0.18, 0.24);
    // Centrifugal lateral G leans torso naturally outward while neck counter-levels toward apex
    const targetRoll = THREE.MathUtils.clamp(-lateralG * 0.018, -0.26, 0.26);

    const kSpring = 46.0;
    const damp = 8.4;
    gPitchVel += ((targetPitch - gPitch) * kSpring - gPitchVel * damp) * cDt;
    gPitch += gPitchVel * cDt;

    gRollVel += ((targetRoll - gRoll) * kSpring - gRollVel * damp) * cDt;
    gRoll += gRollVel * cDt;

    // Suspension head bob from curbs & landing impacts
    const targetBob = -Math.min(0.045, bumpShock * 0.04) + (curbRumble > 0.1 ? Math.sin(idleBreathAge * 38) * curbRumble * 0.014 : 0);
    headBobVel += ((targetBob - headBobY) * 85.0 - headBobVel * 11.0) * cDt;
    headBobY += headBobVel * cDt;

    // Natural apex look-in toward cornering direction without jerky handle snapping
    const gentleApexGaze = THREE.MathUtils.clamp(lateralG * 0.013, -0.14, 0.14);
    smoothHeadYaw = THREE.MathUtils.lerp(smoothHeadYaw, gentleApexGaze, 1 - Math.exp(-3.8 * cDt));
  };

  const applySeatedLimbs = (f, steerRot) => {
    if (f <= 0.02) return;
    // Restore base quaternions of driving limbs before setting absolute driving posture (prevents accumulation!)
    for (const b of poseBones) {
      if (b?.userData?.baseQuat) b.quaternion.copy(b.userData.baseQuat);
    }

    const hasSculptSeatBias = activeSpec.poseType === 'procedural_natural';
    const isNaturalSeat = hasSculptSeatBias || activeSpec.poseType === 'procedural_natural_sym';
    const isRelaxedSeat = activeSpec.poseType === 'procedural_relaxed';
    const thighPitch = hasSculptSeatBias ? -1.76 : isNaturalSeat ? -1.66 : isRelaxedSeat ? -1.46 : -1.86;
    const calfPitch = hasSculptSeatBias ? 0.08 : isNaturalSeat ? 0.24 : isRelaxedSeat ? 0.88 : 0.58;
    const upperArmPitch = hasSculptSeatBias ? -0.26 : (isNaturalSeat || isRelaxedSeat) ? -0.70 : -0.86;
    const upperArmYaw = activeSpec.poseType === 'procedural_tpose' ? 0.16 : -0.05;
    const forearmPitch = hasSculptSeatBias ? -0.68 : (isNaturalSeat || isRelaxedSeat) ? -0.76 : -0.78;

    // Subtle alive torso breathing + real-life G-force torso/neck spring reaction inside cabin
    const breathPitch = Math.sin(idleBreathAge * (2.3 + Math.min(1.6, Math.abs(gPitch) * 6))) * 0.022;

    // Fold thighs forward-up and extend calves forward into footwell (never hanging down under car underbody!)
    const legF = Math.min(1, f * 1.55);
    const lThighTarget = (hasSculptSeatBias ? -0.14 : 0) + thighPitch;
    const rThighTarget = thighPitch;
    bendBoneInCharSpace(girlRoot, bones.lThigh, _charRight, lThighTarget * legF, true);
    if (isNaturalSeat) bendBoneInCharSpace(girlRoot, bones.lThigh, _charFwd, 0.092 * legF, false);
    bendBoneInCharSpace(girlRoot, bones.rThigh, _charRight, rThighTarget * legF, isNaturalSeat);
    if (isNaturalSeat) bendBoneInCharSpace(girlRoot, bones.rThigh, _charFwd, -0.092 * legF, false);
    bendBoneInCharSpace(girlRoot, bones.lCalf, _charRight, ((hasSculptSeatBias ? 0.08 : 0) + calfPitch) * legF, true);
    bendBoneInCharSpace(girlRoot, bones.rCalf, _charRight, ((hasSculptSeatBias ? -0.08 : 0) + calfPitch) * legF, true);

    // Real-life human spine G-force lean & calm stabilized neck (no awkward steer-handle snapping!)
    bendBoneInCharSpace(girlRoot, bones.spine2, _charRight, ((isNaturalSeat ? 0.01 : 0.04) + breathPitch + gPitch) * f, true);
    bendBoneInCharSpace(girlRoot, bones.spine2, _charFwd, gRoll * 0.85 * f, false);
    bendBoneInCharSpace(girlRoot, bones.head, _charUp, smoothHeadYaw * f, true);
    bendBoneInCharSpace(girlRoot, bones.head, _charRight, gPitch * 0.35 * f, false);
    bendBoneInCharSpace(girlRoot, bones.head, _charFwd, -gRoll * 0.45 * f, false);

    // Reach both hands comfortably forward onto the outer 9-and-3 grips of the steering wheel ("handle pai")
    const restDropZ = activeSpec.poseType === 'procedural_tpose' ? 1.14 : activeSpec.poseType === 'procedural_apose' ? 0.44 : 0;
    const seatDropZ = activeSpec.poseType === 'procedural_tpose' ? 1.28 : activeSpec.poseType === 'procedural_apose' ? 0.44 : 0;
    const armDropZ = THREE.MathUtils.lerp(restDropZ, seatDropZ, f);
    let lArmUpdated = false;
    let rArmUpdated = false;
    if (armDropZ > 0) {
      bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charFwd, -armDropZ, true);
      bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charFwd, armDropZ, true);
      lArmUpdated = true;
      rArmUpdated = true;
    } else if (isNaturalSeat || isRelaxedSeat) {
      const outArm = isRelaxedSeat ? 0.085 : 0.068;
      bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charFwd, outArm * f, true);
      bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charFwd, -outArm * f, true);
      lArmUpdated = true;
      rArmUpdated = true;
    }
    bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charRight, (upperArmPitch + steerRot * 0.24) * f, !lArmUpdated);
    bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charRight, (upperArmPitch - steerRot * 0.24) * f, !rArmUpdated);
    bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charUp, upperArmYaw * f, false);
    bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charUp, -upperArmYaw * f, false);
    bendBoneInCharSpace(girlRoot, bones.lForearm, _charRight, forearmPitch * f, true);
    bendBoneInCharSpace(girlRoot, bones.rForearm, _charRight, forearmPitch * f, true);
    bendBoneInCharSpace(girlRoot, bones.lForearm, _charUp, -0.14 * f, false);
    bendBoneInCharSpace(girlRoot, bones.rForearm, _charUp, 0.14 * f, false);
  };

  const applyRagdollPose = (phase, t, age, inAir) => {
    for (const b of poseBones) {
      if (b?.userData?.baseQuat) b.quaternion.copy(b.userData.baseQuat);
    }
    const armDrop = activeSpec.poseType === 'procedural_tpose' ? 1.18 : activeSpec.poseType === 'procedural_apose' ? 0.42 : 0;
    if (armDrop > 0) {
      bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charFwd, -armDrop);
      bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charFwd, armDrop);
    }
    if (phase === 'thrown') {
      if (inAir) {
        // Real-life airborne flailing arms & kicking legs while thrown through the air
        const flail = Math.sin(age * 11.5);
        bendBoneInCharSpace(girlRoot, bones.spine2, _charRight, 0.25 + flail * 0.15);
        bendBoneInCharSpace(girlRoot, bones.lThigh, _charRight, -0.55 + flail * 0.45);
        bendBoneInCharSpace(girlRoot, bones.rThigh, _charRight, -0.55 - flail * 0.45);
        bendBoneInCharSpace(girlRoot, bones.lCalf, _charRight, 0.95 - flail * 0.35);
        bendBoneInCharSpace(girlRoot, bones.rCalf, _charRight, 0.95 + flail * 0.35);
        bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charRight, -1.85 + flail * 0.55);
        bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charRight, -1.85 - flail * 0.55);
        bendBoneInCharSpace(girlRoot, bones.lForearm, _charRight, -0.75);
        bendBoneInCharSpace(girlRoot, bones.rForearm, _charRight, -0.75);
      } else {
        // Sprawled naturally on the asphalt after impact
        bendBoneInCharSpace(girlRoot, bones.lThigh, _charRight, -0.35);
        bendBoneInCharSpace(girlRoot, bones.rThigh, _charRight, -0.18);
        bendBoneInCharSpace(girlRoot, bones.lCalf, _charRight, 0.52);
        bendBoneInCharSpace(girlRoot, bones.rCalf, _charRight, 0.28);
        bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charRight, -0.85);
        bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charRight, -0.45);
        bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charUp, -0.55);
        bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charUp, 0.48);
        bendBoneInCharSpace(girlRoot, bones.lForearm, _charRight, -0.45);
        bendBoneInCharSpace(girlRoot, bones.rForearm, _charRight, -0.35);
      }
    } else if (phase === 'getup') {
      // Push up smoothly using arms & knees off the ground back to standing
      const rise = 1 - t;
      const bracePeak = Math.sin(t * Math.PI);
      bendBoneInCharSpace(girlRoot, bones.spine2, _charRight, bracePeak * 0.48);
      bendBoneInCharSpace(girlRoot, bones.lThigh, _charRight, -0.35 * rise - bracePeak * 0.55);
      bendBoneInCharSpace(girlRoot, bones.rThigh, _charRight, -0.18 * rise - bracePeak * 0.35);
      bendBoneInCharSpace(girlRoot, bones.lCalf, _charRight, 0.52 * rise + bracePeak * 0.65);
      bendBoneInCharSpace(girlRoot, bones.rCalf, _charRight, 0.28 * rise + bracePeak * 0.45);
      bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charRight, -0.85 * rise - bracePeak * 0.85);
      bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charRight, -0.45 * rise - bracePeak * 0.85);
      bendBoneInCharSpace(girlRoot, bones.lForearm, _charRight, -0.45 * rise - bracePeak * 0.55);
      bendBoneInCharSpace(girlRoot, bones.rForearm, _charRight, -0.35 * rise - bracePeak * 0.55);
    }
  };
  const _eyeWPos = new THREE.Vector3();
  const _headFwd = new THREE.Vector3();
  const _headUp = new THREE.Vector3();
  const _camResult = {
    hasRig: false,
    isEjectedHuman: false,
    ejectPhase: '',
    humanWorldPos: new THREE.Vector3(),
    humanYaw: 0,
    humanMoveSpeed: 0,
    humanMoveYaw: 0,
    humanInputFwd: 0,
    humanInputSide: 0,
    eyePos: new THREE.Vector3(),
    lookTarget: new THREE.Vector3(),
    rollTilt: 0
  };

  return {
    isEjected() {
      return Boolean(ejectState || remoteFootActive);
    },

    isOnFoot() {
      return Boolean(ejectState && ejectState.phase === 'onfoot');
    },

    isNearCarDoor() {
      return Boolean(ejectState && ejectState.phase === 'onfoot' && ejectState.nearCarDoor);
    },

    enterCarFromFoot() {
      if (!ejectState || ejectState.phase !== 'onfoot' || !ejectState.nearCarDoor) return false;
      standParent.updateWorldMatrix(true, false);
      const rx = Math.cos(standParent.rotation.y);
      const rz = -Math.sin(standParent.rotation.y);
      const sideDot = (ejectState.pos.x - standParent.position.x) * rx + (ejectState.pos.z - standParent.position.z) * rz;
      ejectState.entrySide = Math.abs(sideDot) > 0.25 ? (sideDot >= 0 ? 1 : -1) : doorSide;
      ejectState.phase = 'waitupright';
      ejectState.phaseAge = 0;
      ejectState.nearCarDoor = false;
      return true;
    },

    getRemoteFootState() {
      if (!ejectState || !ejectState.pos) return null;
      const wj = ejectState.wallJump;
      return {
        ph: wj ? 'walljump' : (ejectState.phase || 'onfoot'),
        wj: wj ? Number(THREE.MathUtils.clamp(wj.age / Math.max(0.01, wj.dur), 0, 1).toFixed(2)) : 0,
        p: [
          Number(ejectState.pos.x.toFixed(2)),
          Number(ejectState.pos.y.toFixed(2)),
          Number(ejectState.pos.z.toFixed(2))
        ],
        y: Number((ejectState.yaw || 0).toFixed(2)),
        tx: Number((ejectState.tiltX || 0).toFixed(2)),
        tz: Number((ejectState.tiltZ || 0).toFixed(2)),
        sp: Number((ejectState.curSpd || 0).toFixed(2)),
        air: Boolean(ejectState.curInAir)
      };
    },

    applyRemoteFootState(dt, foot, worldScene) {
      if (!foot || !Array.isArray(foot.p) || !worldScene) {
        if (remoteFootActive) {
          remoteFootActive = false;
          remoteFootAge = 0;
          attachedToWorld = false;
          setParentTo('seat');
          carModel.setDoorOpen?.(0);
        }
        return false;
      }
      ejectState = null;
      remoteFootAge += dt;
      idleBreathAge += dt;
      _remoteTargetPos.set(foot.p[0], foot.p[1], foot.p[2]);
      if (!remoteFootActive) {
        remoteFootActive = true;
        anchor.getWorldPosition(_remoteFootPos);
        if (_remoteFootPos.distanceToSquared(_remoteTargetPos) > 36) {
          _remoteFootPos.copy(_remoteTargetPos);
        }
      }
      if (anchor.parent !== worldScene) {
        attachedToWorld = true;
        attachedToSeat = false;
        anchor.removeFromParent();
        worldScene.add(anchor);
      }
      anchor.visible = true;
      applyScale(standScale);
      if (_remoteFootPos.distanceToSquared(_remoteTargetPos) > 36) {
        _remoteFootPos.copy(_remoteTargetPos);
      } else {
        _remoteFootPos.lerp(_remoteTargetPos, 1 - Math.exp(-16 * dt));
      }
      anchor.position.copy(_remoteFootPos);
      const tYaw = foot.y || 0;
      let yd = tYaw - anchor.rotation.y;
      while (yd > Math.PI) yd -= Math.PI * 2;
      while (yd < -Math.PI) yd += Math.PI * 2;
      anchor.rotation.set(foot.tx || 0, anchor.rotation.y + yd * (1 - Math.exp(-16 * dt)), foot.tz || 0, 'YXZ');

      const ph = foot.ph || 'onfoot';
      const spd = Number(foot.sp) || 0;
      const inAir = Boolean(foot.air);
      if (ph === 'thrown' || ph === 'getup') {
        stepAnimClipOrProcedural(dt, ph === 'thrown' ? 'thrown' : 'idle', remoteFootAge);
        applyRagdollPose(ph, ph === 'getup' ? Math.min(1, remoteFootAge * 1.1) : 0, remoteFootAge, inAir);
        carModel.setDoorOpen?.(0);
      } else if (ph === 'walljump') {
        const wjU = THREE.MathUtils.clamp(Number(foot.wj) || 0, 0, 1);
        carModel.setDoorOpen?.(0);
        if (humanDriver) {
          humanDriver.step(dt, { speed: 4.5, maxWalkSpeed: 4.5, yaw: anchor.rotation.y, inAir: true });
        }
        stepAnimClipOrProcedural(dt, 'walljump', wjU, { clipSpeed: 1.0, velY: 2.0 });
        if (!isProceduralChar) {
          for (const b of poseBones) {
            if (b?.userData?.baseQuat) b.quaternion.copy(b.userData.baseQuat);
          }
          applyWallJumpLimbs({
            root: girlRoot,
            bones,
            poseType: activeSpec.poseType,
            u: wjU,
            driver: null,
            bendBoneFn: bendBoneInCharSpace
          });
        }
      } else if (ph === 'waitupright' || ph === 'climb') {
        carModel.setDoorOpen?.(ph === 'climb' ? 0.65 : 0.9);
        stepAnimClipOrProcedural(dt, ph === 'climb' ? 'seated' : 'idle', remoteFootAge);
        applySeatedLimbs(ph === 'climb' ? 0.65 : 0, 0);
      } else {
        carModel.setDoorOpen?.(0);
        const animName = inAir ? 'air' : spd > 1.80 ? 'run' : spd > 0.12 ? 'walk' : 'idle';
        const phaseScale = animName === 'run' ? 9.5 : 6.4;
        if (humanDriver) {
          humanDriver.step(dt, { speed: spd, maxWalkSpeed: 1.45, yaw: anchor.rotation.y, inAir });
        }
        stepAnimClipOrProcedural(dt, animName, remoteFootAge * phaseScale, {
          clipSpeed: spd > 1.80 ? 1.32 : 1.0,
          velY: inAir ? 2.5 : 0
        });
      }
      if (softBank) {
        softBank.step(dt, {
          speed: spd,
          isMoving: spd > 0.12,
          isGrounded: !inAir,
          gaitPhase: humanDriver ? humanDriver.gaitPhase : null,
          turnYawVel: humanDriver ? humanDriver.turnYawVel : 0
        });
        applySoftBodyOverlay();
      }
      return true;
    },

    isHitVulnerable() {
      return Boolean(
        ejectState &&
        (ejectState.phase === 'getup' ||
          ejectState.phase === 'walkback' ||
          ejectState.phase === 'onfoot' ||
          ejectState.phase === 'waitupright') &&
        (ejectState.invulnTimer || 0) <= 0
      );
    },

    getWorldPos(outVec) {
      if (remoteFootActive) {
        outVec.copy(_remoteFootPos);
        return outVec;
      }
      if (ejectState) {
        outVec.copy(ejectState.pos);
        return outVec;
      }
      anchor.getWorldPosition(outVec);
      return outVec;
    },

    triggerKnockdown({ dirX = 0, dirZ = 1, speed = 14, freezeDuration = 0, fallDuration = 2.0 } = {}) {
      if (!ejectState) return false;
      if (freezeDuration > 0) {
        ejectState.frozenTimer = Math.max(ejectState.frozenTimer || 0, freezeDuration);
        return true;
      }
      const len = Math.hypot(dirX, dirZ) || 1;
      const nx = dirX / len;
      const nz = dirZ / len;
      const spd = Math.max(4, speed || 12);
      ejectState.phase = 'thrown';
      ejectState.phaseAge = 0;
      ejectState.fallDuration = fallDuration;
      ejectState.bounces = 0;
      ejectState.nearCarDoor = false;
      ejectState.jumpVelY = 0;
      ejectState.invulnTimer = fallDuration + 0.45;
      ejectState.vel.set(
        nx * (3.2 + Math.min(5.0, spd * 0.18)),
        3.6 + Math.min(2.4, spd * 0.10),
        nz * (3.2 + Math.min(5.0, spd * 0.18))
      );
      ejectState.rotSpeedX = (Math.random() > 0.5 ? 1 : -1) * 5.2;
      ejectState.rotSpeedZ = (Math.random() > 0.5 ? 1 : -1) * 4.2;
      return true;
    },

    getHumanCameraRig() {
      if (ejectState) {
        _camResult.hasRig = true;
        _camResult.isEjectedHuman = true;
        _camResult.ejectPhase = ejectState.wallJump ? 'walljump' : (ejectState.phase || 'thrown');
        _camResult.humanWorldPos.copy(ejectState.pos);
        _camResult.humanYaw = ejectState.yaw || 0;
        _camResult.humanMoveSpeed = ejectState.curSpd || 0;
        _camResult.humanMoveYaw = ejectState.wishYaw ?? (ejectState.yaw || 0);
        _camResult.humanInputFwd = ejectState.inputFwd || 0;
        _camResult.humanInputSide = ejectState.inputSide || 0;
        _camResult.rollTilt = 0;
        return _camResult;
      }
      if (!attachedToSeat || !bones.head) {
        _camResult.hasRig = false;
        _camResult.isEjectedHuman = false;
        return _camResult;
      }
      seatParent.updateWorldMatrix(true, false);
      bones.head.updateWorldMatrix(true, false);
      bones.head.getWorldPosition(_eyeWPos);
      // Guard against un-rigged or offset bone transforms pulling FPP outside the cabin
      _tmpWPos.setFromMatrixPosition(seatParent.matrixWorld);
      if (_eyeWPos.distanceToSquared(_tmpWPos) > 4.0) {
        _camResult.hasRig = false;
        _camResult.isEjectedHuman = false;
        return _camResult;
      }
      _headFwd.set(0, 0, 1).transformDirection(seatParent.matrixWorld);
      _headUp.set(0, 1, 0).transformDirection(seatParent.matrixWorld);

      // Anchor helmet/human POV cleanly inside the cabin driven by real human G-force & suspension springs
      _camResult.hasRig = true;
      _camResult.isEjectedHuman = false;
      _camResult.eyePos
        .copy(_eyeWPos)
        .addScaledVector(_headFwd, 0.22 - gPitch * 0.12)
        .addScaledVector(_headUp, 0.08 + headBobY);

      const lookDownPitch = -0.045 - gPitch * 0.32;
      _camResult.lookTarget
        .copy(_camResult.eyePos)
        .addScaledVector(_headFwd, 14.0)
        .addScaledVector(_headUp, lookDownPitch * 14.0);
      // Horizontal sideways sway with human G-roll & gentle apex glance
      _tmpDoorPos.set(1, 0, 0).transformDirection(seatParent.matrixWorld);
      _camResult.lookTarget.addScaledVector(_tmpDoorPos, (smoothHeadYaw * 3.5) + gRoll * 0.45);
      _camResult.rollTilt = gRoll * 0.35;
      return _camResult;
    },

    resetEjection() {
      ejectState = null;
      remoteFootActive = false;
      remoteFootAge = 0;
      attachedToWorld = false;
      setParentTo('stand');
      anchor.rotation.set(0, standOutsideYaw, 0);
      carModel.setDoorOpen?.(0);
    },

    triggerEjection({ worldScene, track = null, trackProgress = null, dirX = 0, dirZ = 1, carVel = null, duration = 3.1 } = {}) {
      if (!worldScene || ejectState) return;
      anchor.getWorldPosition(_tmpWPos);
      // Throw outward away from driver door
      standParent.updateWorldMatrix(true, false);
      _tmpDoorPos.set(doorSide, 0, 0).transformDirection(standParent.matrixWorld);
      const len = Math.hypot(dirX, dirZ) || 1;
      const vx = _tmpDoorPos.x * 6.5 + (dirX / len) * 2.8 + (carVel?.x || 0) * 0.30;
      const vz = _tmpDoorPos.z * 6.5 + (dirZ / len) * 2.8 + (carVel?.z || 0) * 0.30;

      carModel.setDoorOpen?.(1);
      ejectState = {
        worldScene,
        track,
        trackProgress,
        phase: 'thrown', // 'thrown' -> 'getup' -> 'walkback' -> 'climb'
        age: 0,
        phaseAge: 0,
        totalDuration: duration,
        pos: new THREE.Vector3(_tmpWPos.x, Math.max(_tmpWPos.y + 0.35, standParent.position.y + 0.95), _tmpWPos.z),
        vel: new THREE.Vector3(vx, 7.2, vz),
        yaw: standParent.rotation.y + 0.6,
        tiltX: 0,
        tiltZ: 0,
        rotSpeedX: (Math.random() > 0.5 ? 1 : -1) * 5.8,
        rotSpeedZ: (Math.random() > 0.5 ? 1 : -1) * 4.8,
        bounces: 0,
        fallDuration: 1.25,
        invulnTimer: 0.4,
        frozenTimer: 0,
        jumpVelY: 0,
        jumpAirAge: 0,
        jumpCooldown: 0,
        wallJump: null,
        wallJumpCooldown: 0,
        nearCarDoor: false,
        landedY: standParent.position.y,
        walkStartPos: new THREE.Vector3()
      };
      setParentTo('world');
      anchor.visible = true;
      anchor.position.copy(ejectState.pos);
    },

    setCockpitHidden(hidden) {
      hideInCockpit = Boolean(hidden);
      anchor.visible = ejectState ? true : !(attachedToSeat && hideInCockpit);
    },

    setState({ dt, mode = 'outside', walkProgress = 0, steerAngle = 0, accelLong = 0, lateralG = 0, curbRumble = 0, bumpShock = 0, flipRoll = 0, flipPitch = 0, airHeight = 0, footInput = null, camYaw = 0, collideCars = null }) {
      idleBreathAge += dt;
      smoothSteer = THREE.MathUtils.lerp(smoothSteer, steerAngle || 0, 1 - Math.exp(-6.5 * dt));
      stepHumanPhysics(dt, { accelLong, lateralG, curbRumble, bumpShock });
      const carUpright = Math.abs(flipRoll) < 0.28 && Math.abs(flipPitch) < 0.28 && airHeight < 0.22;

      if (mode === 'outside') {
        if (ejectState) {
          ejectState = null;
          attachedToWorld = false;
        }
        if (!isProceduralChar) {
          setAnimClip('idle');
          mixer.update(dt);
          resetUntrackedBones();
        }
        setParentTo('stand');
        carModel.setDoorOpen?.(0);
        anchor.visible = true;
        seatedFactor = 0;
        applyCuteOutsideIdle(idleBreathAge, dt);
        return;
      }

      if (ejectState) {
        const ej = ejectState;
        ej.age += dt;
        ej.phaseAge += dt;
        if (ej.invulnTimer > 0) ej.invulnTimer = Math.max(0, ej.invulnTimer - dt);
        if (ej.frozenTimer > 0) ej.frozenTimer = Math.max(0, ej.frozenTimer - dt);
        anchor.visible = true;

        let groundY = standParent.position.y;
        if (ej.track?.sampleGround) {
          const refY = ej.trackProgress ? ej.trackProgress.project(ej.pos, -1).roadRefY : standParent.position.y;
          const rayY = Math.max(ej.pos.y + 3.0, refY + 4.0);
          const g = ej.track.sampleGround(ej.pos.x, rayY, ej.pos.z);
          if (g && g.y >= refY - 3.5) {
            groundY = g.y;
            if (ej.phase === 'onfoot') {
              // Sample 4 small foot-radius perimeter points so sandals never clip into sloped curbs/edges
              const fOff = 0.13;
              for (const [ox, oz] of [[fOff, 0], [-fOff, 0], [0, fOff], [0, -fOff]]) {
                const fg = ej.track.sampleGround(ej.pos.x + ox, rayY, ej.pos.z + oz);
                if (fg && fg.y > groundY && fg.y <= groundY + 0.22) groundY = fg.y;
              }
            }
          } else {
            groundY = Math.max(standParent.position.y, refY);
          }
        }

        const cosT = Math.cos(ej.tiltX) * Math.cos(ej.tiltZ);
        const sinMag = Math.min(1, Math.hypot(Math.sin(ej.tiltX), Math.sin(ej.tiltZ)));
        const lowestRelY = Math.min(0, TARGET_STAND_HEIGHT * cosT) - 0.16 * sinMag;
        const floorY = groundY + standGroundY - lowestRelY;

        if (ej.phase === 'thrown') {
          carModel.setDoorOpen?.(carUpright ? 1 : 0);
          stepAnimClipOrProcedural(dt, 'thrown', ej.age);
          setParentTo('world');
          applyScale(standScale);
          const preBounce = ej.bounces;
          ej.vel.y -= 22.0 * dt;
          ej.pos.addScaledVector(ej.vel, dt);
          resolveHumanWalls(ej, 0.48, true);

          // Wrap tilt angles cleanly so ragdoll never winds past +/-PI into upside-down underground sink
          while (ej.tiltX > Math.PI) ej.tiltX -= Math.PI * 2;
          while (ej.tiltX < -Math.PI) ej.tiltX += Math.PI * 2;
          while (ej.tiltZ > Math.PI) ej.tiltZ -= Math.PI * 2;
          while (ej.tiltZ < -Math.PI) ej.tiltZ += Math.PI * 2;

          const cosCur = Math.cos(ej.tiltX) * Math.cos(ej.tiltZ);
          const sinCur = Math.min(1, Math.hypot(Math.sin(ej.tiltX), Math.sin(ej.tiltZ)));
          const curFloorY = groundY + standGroundY - (Math.min(0, TARGET_STAND_HEIGHT * cosCur) - 0.16 * sinCur);

          const inAir = ej.pos.y > curFloorY + 0.02;
          if (inAir) {
            ej.tiltX += ej.rotSpeedX * dt;
            ej.tiltZ += ej.rotSpeedZ * dt;
          } else {
            ej.pos.y = curFloorY;
            if (ej.bounces === 0 && ej.vel.y < -3.0) {
              ej.vel.y = -ej.vel.y * 0.28;
              ej.vel.x *= 0.45;
              ej.vel.z *= 0.45;
              ej.bounces = 1;
            } else {
              ej.vel.set(ej.vel.x * Math.exp(-8 * dt), 0, ej.vel.z * Math.exp(-8 * dt));
              const landSignX = ej.tiltX >= 0 ? 1 : -1;
              ej.tiltX = THREE.MathUtils.lerp(ej.tiltX, landSignX * 1.44, 1 - Math.exp(-16 * dt));
              ej.tiltZ = THREE.MathUtils.lerp(ej.tiltZ, 0.22, 1 - Math.exp(-16 * dt));
            }
          }
          // Strictly clamp body above tarmac surface at all times
          const cosPost = Math.cos(ej.tiltX) * Math.cos(ej.tiltZ);
          const sinPost = Math.min(1, Math.hypot(Math.sin(ej.tiltX), Math.sin(ej.tiltZ)));
          const postFloorY = groundY + standGroundY - (Math.min(0, TARGET_STAND_HEIGHT * cosPost) - 0.16 * sinPost);
          if (ej.pos.y < postFloorY) ej.pos.y = postFloorY;

          anchor.position.copy(ej.pos);
          anchor.rotation.set(ej.tiltX, ej.yaw, ej.tiltZ, 'YXZ');
          applyRagdollPose('thrown', 0, ej.age, inAir);
          if (softBank) {
            const hitGroundShock = ej.bounces > preBounce ? 1.8 : 0;
            softBank.step(dt, { velY: ej.vel.y, isGrounded: !inAir, landingShock: hitGroundShock });
            applySoftBodyOverlay();
          }
          if (ej.phaseAge >= (ej.fallDuration || 1.25) && ej.pos.y <= postFloorY + 0.06) {
            ej.phase = 'getup';
            ej.phaseAge = 0;
            ej.fallDuration = 1.25;
            ej.landedY = ej.pos.y;
          }
          return;
        }

        if (ej.phase === 'getup') {
          carModel.setDoorOpen?.(carUpright ? 1 : 0);
          stepAnimClipOrProcedural(dt, 'idle', ej.age);
          setParentTo('world');
          applyScale(standScale);
          const t = THREE.MathUtils.clamp(ej.phaseAge / 0.72, 0, 1);
          const st = t * t * (3 - 2 * t);
          const curTiltX = ej.tiltX * (1 - st);
          const curTiltZ = ej.tiltZ * (1 - st);
          const cosUp = Math.cos(curTiltX) * Math.cos(curTiltZ);
          const sinUp = Math.min(1, Math.hypot(Math.sin(curTiltX), Math.sin(curTiltZ)));
          const upFloorY = groundY + standGroundY - (Math.min(0, TARGET_STAND_HEIGHT * cosUp) - 0.16 * sinUp);
          ej.pos.y = Math.max(upFloorY, THREE.MathUtils.lerp(ej.landedY || floorY, groundY + standGroundY, st));
          standParent.updateMatrixWorld(true);
          _tmpDoorPos.set(doorSide * 1.15, 0, seatZ).applyMatrix4(standParent.matrixWorld);
          const aimYaw = Math.atan2(_tmpDoorPos.x - ej.pos.x, _tmpDoorPos.z - ej.pos.z);
          let yDiff = aimYaw - ej.yaw;
          while (yDiff > Math.PI) yDiff -= Math.PI * 2;
          while (yDiff < -Math.PI) yDiff += Math.PI * 2;
          ej.yaw += yDiff * (1 - Math.exp(-3.6 * dt));
          anchor.position.copy(ej.pos);
          anchor.rotation.set(curTiltX, ej.yaw, curTiltZ, 'YXZ');
          applyRagdollPose('getup', st, ej.age, false);
          if (softBank) {
            softBank.step(dt, { velY: (1 - st) * 1.4, isMoving: true, isGrounded: true });
            applySoftBodyOverlay();
          }
          if (t >= 1) {
            ej.phase = isPlayer ? 'onfoot' : 'walkback';
            ej.phaseAge = 0;
            ej.invulnTimer = 0.45;
            ej.jumpVelY = 0;
            ej.walkStartPos.copy(ej.pos);
          }
          return;
        }

        if (ej.phase === 'onfoot') {
          setParentTo('world');
          applyScale(standScale);
          standParent.updateWorldMatrix(true, false);
          _tmpDoorPos.set(doorSide * 1.18, 0, seatZ).applyMatrix4(standParent.matrixWorld);
          if (ej.jumpCooldown > 0) ej.jumpCooldown = Math.max(0, ej.jumpCooldown - dt);
          if (ej.wallJumpCooldown > 0) ej.wallJumpCooldown = Math.max(0, ej.wallJumpCooldown - dt);

          const mFwd = (footInput?.forward ? 1 : 0) - (footInput?.back ? 1 : 0);
          const mSide = (footInput?.right ? 1 : 0) - (footInput?.left ? 1 : 0);
          ej.inputFwd = mFwd;
          ej.inputSide = mSide;

          // Camera-relative third-person control (W=away from camera, S=toward camera, A/D=strafe left/right, W+A/D=diagonal arc)
          const basisYaw = Number.isFinite(camYaw) ? camYaw : ej.yaw;
          const cFx = Math.sin(basisYaw);
          const cFz = Math.cos(basisYaw);
          const cRx = -cFz;
          const cRz = cFx;
          let wishX = cFx * mFwd + cRx * mSide;
          let wishZ = cFz * mFwd + cRz * mSide;
          const wishMag = Math.hypot(wishX, wishZ);
          const hasMoveInput = wishMag > 0.001;
          if (hasMoveInput) {
            wishX /= wishMag;
            wishZ /= wishMag;
            ej.wishYaw = Math.atan2(wishX, wishZ);
          } else {
            ej.wishYaw = ej.yaw;
          }

          let turnDiff = ej.wishYaw - ej.yaw;
          while (turnDiff > Math.PI) turnDiff -= Math.PI * 2;
          while (turnDiff < -Math.PI) turnDiff += Math.PI * 2;
          if (!ej.wallJump && hasMoveInput) {
            const turnRate = footInput?.sprint ? 11.0 : 12.5;
            const stepYaw = Math.sign(turnDiff) * Math.min(Math.abs(turnDiff), turnRate * dt);
            ej.yaw += stepYaw;
            while (ej.yaw > Math.PI) ej.yaw -= Math.PI * 2;
            while (ej.yaw < -Math.PI) ej.yaw += Math.PI * 2;
          }
          ej.turnVel = hasMoveInput ? THREE.MathUtils.clamp(turnDiff * 8.0, -8.0, 8.0) : 0;

          const moveX = hasMoveInput ? wishX : Math.sin(ej.yaw);
          const moveZ = hasMoveInput ? wishZ : Math.cos(ej.yaw);
          const mLen = hasMoveInput ? 1 : 0;

          const floorStandY = groundY + standGroundY;
          if (!ej.wasOnGround) {
            ej.jumpAirAge = (ej.jumpAirAge || 0) + dt;
          } else {
            ej.jumpAirAge = 0;
          }

          // Strict 3-second cooldown between any jump (normal jump or parkour barrier vault)
          const canCheckVault =
            !ej.wallJump &&
            ej.jumpCooldown <= 0 &&
            ej.wallJumpCooldown <= 0 &&
            footInput?.jump &&
            (ej.wasOnGround || ej.pos.y <= floorStandY + 0.16 || ej.jumpAirAge < 0.45);
          let jumpTakeoffShock = 0;
          if (canCheckVault) {
            const vault = tryCreateWallVault(ej, moveX, moveZ, mLen, camYaw, groundY, collideCars);
            if (vault) {
              ej.wallJump = vault;
              ej.jumpVelY = 0;
              ej.jumpCooldown = 1.5;
              ej.wallJumpCooldown = 1.5;
              ej.wasOnGround = false;
              ej.jumpAirAge = 0;
              jumpTakeoffShock = 1.65;
            }
          }

          let inAirHop = false;
          let walkSpd = 0;
          let clipSpeed = footInput?.sprint ? 1.55 : 1.05;
          let animModeFoot = 'idle';
          let footPhase = ej.phaseAge * 8.8;
          let prevAirVelY = ej.jumpVelY;
          let supportFloorY = floorStandY;
          let wallJumpLandingShock = 0;

          if (ej.wallJump) {
            const wj = ej.wallJump;
            wj.age += dt;
            const t = THREE.MathUtils.clamp(wj.age / wj.dur, 0, 1);
            // Brief hand-plant onset (0..0.22) then smooth horizontal glide over the barrier
            const horizU = t < 0.22
              ? (t / 0.22) * 0.10
              : 0.10 + 0.90 * ((t - 0.22) / 0.78) * ((t - 0.22) / 0.78) * (3 - 2 * ((t - 0.22) / 0.78));
            const prevY = ej.pos.y;
            ej.pos.x = THREE.MathUtils.lerp(wj.startPos.x, wj.endPos.x, horizU);
            ej.pos.z = THREE.MathUtils.lerp(wj.startPos.z, wj.endPos.z, horizU);
            const baseY = THREE.MathUtils.lerp(wj.startPos.y, wj.endPos.y, horizU);
            const lift = Math.max(0.90, wj.apexY - Math.max(wj.startPos.y, wj.endPos.y));
            const arc = Math.sin(Math.pow(t, 0.85) * Math.PI);
            ej.pos.y = baseY + arc * lift;
            ej.jumpVelY = (ej.pos.y - prevY) / Math.max(0.005, dt);

            let yd = wj.yaw - ej.yaw;
            while (yd > Math.PI) yd -= Math.PI * 2;
            while (yd < -Math.PI) yd += Math.PI * 2;
            ej.yaw += yd * (1 - Math.exp(-9.0 * dt));

            inAirHop = t < 0.96;
            walkSpd = 4.6;
            animModeFoot = 'walljump';
            footPhase = t;
            ej.curSpd = walkSpd;
            ej.curInAir = inAirHop;
            ej.tiltX = 0;
            ej.tiltZ = 0;

            if (t >= 1) {
              ej.pos.copy(wj.endPos);
              ej.jumpVelY = 0;
              ej.wasOnGround = true;
              ej.wallJump = null;
              ej.wallJumpCooldown = Math.max(ej.wallJumpCooldown || 0, 1.5);
              wallJumpLandingShock = 1.85;
            }
          } else {
            if (footInput?.jump && ej.jumpCooldown <= 0 && (ej.wasOnGround || ej.pos.y <= floorStandY + 0.06) && ej.jumpVelY <= 0) {
              ej.jumpVelY = isProceduralChar ? 6.1 : 6.4;
              ej.jumpCooldown = 1.5;
              ej.wallJumpCooldown = Math.max(ej.wallJumpCooldown || 0, 1.5);
              ej.wasOnGround = false;
              jumpTakeoffShock = 1.75;
            }

            const absTurn = Math.abs(turnDiff);
            const pivotTurnMul = absTurn > 1.85 ? 0.58 : absTurn > 0.90 ? 0.85 : 1.0;
            const targetSpd = hasMoveInput
              ? (footInput?.sprint ? 4.40 : 1.55) * pivotTurnMul
              : 0;
            const accelRate = hasMoveInput ? 12.0 : 15.0;
            ej.moveSpeed = THREE.MathUtils.lerp(ej.moveSpeed || 0, targetSpd, 1 - Math.exp(-accelRate * dt));
            if (!hasMoveInput && ej.moveSpeed < 0.04) ej.moveSpeed = 0;
            walkSpd = ej.moveSpeed;
            clipSpeed = walkSpd > 1.85
              ? THREE.MathUtils.clamp(walkSpd / 2.05, 1.15, 2.20)
              : THREE.MathUtils.clamp(walkSpd / 1.45, 0.72, 1.08);
            ej.pos.x += moveX * walkSpd * dt;
            ej.pos.z += moveZ * walkSpd * dt;
            resolveHumanWalls(ej, 0.48, false);

            ej.jumpVelY -= 21.5 * dt;
            ej.pos.y += ej.jumpVelY * dt;

            // Exact solid OBB car-hull collision (player car + all AI cars) so player never clips through bumpers/doors/spoilers
            const resolveCarOBB = (cPos, cYaw, cHalfW, cHalfL, cHeight) => {
              const dx = ej.pos.x - cPos.x;
              const dz = ej.pos.z - cPos.z;
              const fx = Math.sin(cYaw);
              const fz = Math.cos(cYaw);
              const rx = Math.cos(cYaw);
              const rz = -Math.sin(cYaw);
              const lx = dx * rx + dz * rz;
              const lz = dx * fx + dz * fz;
              const colW = (cHalfW || 0.92) + 0.28;
              const colL = (cHalfL || 1.60) + 0.28;
              if (Math.abs(lx) < colW && Math.abs(lz) < colL) {
                const roofY = cPos.y + (cHeight || 1.15);
                if (ej.pos.y >= roofY - 0.16 && Math.abs(lx) < colW - 0.10 && Math.abs(lz) < colL - 0.14) {
                  supportFloorY = Math.max(supportFloorY, roofY + standGroundY);
                  return;
                }
                const penX = colW - Math.abs(lx);
                const penZ = colL - Math.abs(lz);
                if (penX < penZ) {
                  const s = lx >= 0 ? 1 : -1;
                  ej.pos.x += rx * s * penX;
                  ej.pos.z += rz * s * penX;
                } else {
                  const s = lz >= 0 ? 1 : -1;
                  ej.pos.x += fx * s * penZ;
                  ej.pos.z += fz * s * penZ;
                }
              }
            };

            resolveCarOBB(
              standParent.position,
              standParent.rotation.y,
              carModel.halfW,
              carModel.halfL,
              (carModel.halfH ?? 0.56) * 2
            );
            if (collideCars) {
              for (let i = 0; i < collideCars.length; i++) {
                const ai = collideCars[i];
                if (!ai || !ai.position) continue;
                resolveCarOBB(
                  ai.position,
                  ai.yaw || 0,
                  ai.car?.halfW,
                  ai.car?.halfL,
                  ((ai.car?.halfH ?? 0.56) * 2)
                );
              }
            }
            resolveHumanWalls(ej, 0.48, false);

            prevAirVelY = ej.jumpVelY;
            if (ej.pos.y <= supportFloorY) {
              ej.pos.y = supportFloorY;
              ej.jumpVelY = 0;
              ej.wasOnGround = true;
            } else {
              ej.wasOnGround = false;
            }

            inAirHop = ej.pos.y > supportFloorY + 0.06;
            ej.curSpd = walkSpd;
            ej.curInAir = inAirHop;
            ej.tiltX = 0;
            ej.tiltZ = 0;
            const isFastFwd = walkSpd > 2.15 || (hasMoveInput && footInput?.sprint && walkSpd > 1.75);
            animModeFoot = inAirHop ? 'air' : walkSpd > 0.14 ? (isFastFwd ? 'run' : 'walk') : 'idle';
            ej.footPhase = (ej.footPhase || 0) + dt * (walkSpd > 0.08 ? (3.5 + (walkSpd / 4.4) * 9.5) : 1.0);
            footPhase = ej.footPhase;
          }

          const carDist = Math.hypot(ej.pos.x - standParent.position.x, ej.pos.z - standParent.position.z);

          if (humanDriver) {
            const footLandShock = wallJumpLandingShock || (prevWasInAir && !inAirHop ? Math.min(2.2, Math.abs(prevAirVelY) * 0.25) : 0);
            humanDriver.step(dt, {
              speed: walkSpd,
              maxWalkSpeed: 1.45,
              velY: ej.jumpVelY,
              yaw: ej.yaw,
              inAir: inAirHop,
              landingShock: footLandShock
            });
          }

          stepAnimClipOrProcedural(dt, animModeFoot, footPhase, {
            clipSpeed,
            velY: ej.jumpVelY
          });

          anchor.position.copy(ej.pos);
          anchor.rotation.set(0, ej.yaw, 0);

          if (!isProceduralChar) {
            if (animModeFoot === 'walljump') {
              for (const b of poseBones) {
                if (b?.userData?.baseQuat) b.quaternion.copy(b.userData.baseQuat);
              }
              applyWallJumpLimbs({
                root: girlRoot,
                bones,
                poseType: activeSpec.poseType,
                u: footPhase,
                driver: null,
                bendBoneFn: bendBoneInCharSpace
              });
            } else if (inAirHop) {
              // Athletic running-jump stride pose in mid-air (forward knee tuck, trailing push leg, raised balance arms)
              const riseBias = THREE.MathUtils.clamp(ej.jumpVelY / 8.4, -0.5, 1.0);
              bendBoneInCharSpace(girlRoot, bones.spine2, _charRight, 0.14);
              bendBoneInCharSpace(girlRoot, bones.lThigh, _charRight, -0.82 - riseBias * 0.18);
              bendBoneInCharSpace(girlRoot, bones.rThigh, _charRight, 0.24 - (1 - riseBias) * 0.35);
              bendBoneInCharSpace(girlRoot, bones.lCalf, _charRight, 1.38);
              bendBoneInCharSpace(girlRoot, bones.rCalf, _charRight, 0.58 + (1 - riseBias) * 0.45);
              bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charRight, -0.95);
              bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charRight, -0.75);
              bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charFwd, 0.28);
              bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charFwd, -0.28);
              bendBoneInCharSpace(girlRoot, bones.lForearm, _charRight, -0.85);
              bendBoneInCharSpace(girlRoot, bones.rForearm, _charRight, -0.85);
            } else if (walkSpd > 1.85) {
              // Clean sprint forward lean & natural elbow tuck only while Shift-sprinting
              const sprintBias = THREE.MathUtils.clamp((walkSpd - 1.85) / 2.35, 0, 1.0);
              const swing = Math.sin(footPhase);
              bendBoneInCharSpace(girlRoot, bones.spine2, _charRight, 0.24 * sprintBias);
              bendBoneInCharSpace(girlRoot, bones.head, _charRight, -0.15 * sprintBias);
              bendBoneInCharSpace(girlRoot, bones.lUpperArm, _charRight, (-0.18 + swing * 0.34) * sprintBias);
              bendBoneInCharSpace(girlRoot, bones.rUpperArm, _charRight, (-0.18 - swing * 0.34) * sprintBias);
              bendBoneInCharSpace(girlRoot, bones.lForearm, _charRight, -0.45 * sprintBias);
              bendBoneInCharSpace(girlRoot, bones.rForearm, _charRight, -0.45 * sprintBias);
            }
          }

          if (softBank) {
            const landImpulse = wallJumpLandingShock || (prevWasInAir && !inAirHop ? THREE.MathUtils.clamp(Math.abs(prevAirVelY) * 0.34, 1.35, 2.6) : 0);
            softBank.step(dt, {
              velY: ej.jumpVelY,
              speed: walkSpd,
              isMoving: walkSpd > 0.1,
              isGrounded: !inAirHop,
              landingShock: landImpulse,
              jumpTakeoffShock,
              gaitPhase: humanDriver ? humanDriver.gaitPhase : footPhase,
              turnYawVel: humanDriver ? humanDriver.turnYawVel : 0
            });
            applySoftBodyOverlay();
          }
          prevWasInAir = inAirHop;

          const distDoor = Math.hypot(ej.pos.x - _tmpDoorPos.x, ej.pos.z - _tmpDoorPos.z);
          const yDelta = Math.abs(ej.pos.y - standParent.position.y);
          ej.nearCarDoor = (distDoor < 3.0 || carDist < 3.55) && yDelta < 3.2 && !ej.wallJump;
          carModel.setDoorOpen?.(ej.nearCarDoor && carUpright ? 0.38 : 0);
          return;
        }

        if (ej.phase === 'walkback') {
          if (ej.frozenTimer > 0) {
            stepAnimClipOrProcedural(dt * 0.1, 'idle', ej.age);
            anchor.position.copy(ej.pos);
            anchor.rotation.set(0, ej.yaw, 0);
            applySoftBodyOverlay();
            return;
          }
          // Walk at calm realistic human speed (~2.3 m/s) up beside the car door, never super-speeding
          humanDriver?.step(dt, { speed: 2.3, maxWalkSpeed: 4.5, yaw: ej.yaw });
          stepAnimClipOrProcedural(dt, 'walk', ej.phaseAge * 8.2, { clipSpeed: 1.0 });
          setParentTo('world');
          applyScale(standScale);
          standParent.updateWorldMatrix(true, false);
          _tmpDoorPos.set(doorSide * 1.12, 0, seatZ).applyMatrix4(standParent.matrixWorld);
          if (!ej.walkDur) {
            const distToCar = Math.hypot(_tmpDoorPos.x - ej.walkStartPos.x, _tmpDoorPos.z - ej.walkStartPos.z);
            ej.walkDur = THREE.MathUtils.clamp(distToCar / 2.3, 1.4, 3.0);
          }
          const t = THREE.MathUtils.clamp(ej.phaseAge / ej.walkDur, 0, 1);
          const st = t * t * (3 - 2 * t);
          ej.pos.lerpVectors(ej.walkStartPos, _tmpDoorPos, st);
          ej.pos.y = groundY + standGroundY;
          const dirX = _tmpDoorPos.x - ej.walkStartPos.x;
          const dirZ = _tmpDoorPos.z - ej.walkStartPos.z;
          if (Math.hypot(dirX, dirZ) > 0.05) {
            ej.yaw = Math.atan2(dirX, dirZ);
          }
          anchor.position.copy(ej.pos);
          anchor.rotation.set(0, ej.yaw, 0);

          if (softBank) {
            softBank.step(dt, { speed: 2.3, isMoving: true, isGrounded: true });
            applySoftBodyOverlay();
          }

          // Open door once she approaches & car is upright on 4 wheels
          carModel.setDoorOpen?.(carUpright && t > 0.65 ? (t - 0.65) / 0.35 : 0);
          if (t >= 1) {
            ej.phase = 'waitupright';
            ej.phaseAge = 0;
          }
          return;
        }

        if (ej.phase === 'waitupright') {
          // Stand calmly beside entry door side and climb cleanly inside (never stall when car was wedged/tilted)
          const sideSign = ej.entrySide ?? doorSide;
          stepAnimClipOrProcedural(dt, 'idle', ej.age);
          setParentTo('world');
          applyScale(standScale);
          standParent.updateWorldMatrix(true, false);
          _tmpDoorPos.set(sideSign * 1.12, 0, seatZ).applyMatrix4(standParent.matrixWorld);
          ej.pos.set(_tmpDoorPos.x, groundY + standGroundY, _tmpDoorPos.z);
          ej.yaw = standParent.rotation.y + (-sideSign * Math.PI * 0.5);
          anchor.position.copy(ej.pos);
          anchor.rotation.set(0, ej.yaw, 0);
          if (softBank) {
            softBank.step(dt, { isGrounded: true });
            applySoftBodyOverlay();
          }
          if (carUpright || isPlayer) {
            const openFrac = THREE.MathUtils.clamp(ej.phaseAge / 0.38, 0, 1);
            // Smooth hand reach forward to pull car door open
            const reachGrab = Math.sin(openFrac * Math.PI);
            carModel.setDoorOpen?.(sideSign === doorSide ? THREE.MathUtils.clamp((openFrac - 0.15) / 0.70, 0, 1) : 0.85);
            if (sideSign === doorSide) applyDoorReachPose(reachGrab, openFrac, false);
            if (openFrac >= 0.92) {
              ej.phase = 'climb';
              ej.phaseAge = 0;
            }
          } else {
            carModel.setDoorOpen?.(0);
            ej.phaseAge = 0;
          }
          return;
        }

        // Phase 'climb': step calmly into upright car & pull gate shut with outer hand
        const sideSign = ej.entrySide ?? doorSide;
        stepAnimClipOrProcedural(dt, 'seated', ej.age);
        setParentTo('seat');
        const cT = THREE.MathUtils.clamp(ej.phaseAge / 0.62, 0, 1);
        const climbFrac = THREE.MathUtils.clamp(cT / 0.72, 0, 1);
        const st = climbFrac * climbFrac * (3 - 2 * climbFrac);
        const doorClose = cT > 0.62 ? 1 - (cT - 0.62) / 0.38 : 1;
        carModel.setDoorOpen?.(doorClose);
        anchor.visible = !hideInCockpit || cT < 0.85;
        anchor.position.set(
          THREE.MathUtils.lerp(sideSign * 0.92, seatX, st),
          THREE.MathUtils.lerp(-halfH + 0.05, seatY, st),
          seatZ
        );
        anchor.rotation.set(0, THREE.MathUtils.lerp(-sideSign * Math.PI * 0.42, 0, st), 0);
        applyScale(THREE.MathUtils.lerp(standScale, seatScale, st));
        applySeatedLimbs(st, smoothSteer * 0.55);
        if (sideSign === doorSide && cT > 0.58 && cT < 0.98) {
          const closeReach = Math.sin(((cT - 0.58) / 0.40) * Math.PI);
          applyDoorReachPose(closeReach * 0.65, 1 - doorClose, true);
        }
        if (softBank) {
          softBank.step(dt, { isSeated: true, speed: 4, roadBump: 0.2 });
          applySoftBodyOverlay();
        }
        anchor.updateWorldMatrix(true, false);
        anchor.getWorldPosition(ej.pos);
        if (cT >= 1) {
          carModel.setDoorOpen?.(0);
          ejectState = null;
        }
        return;
      }

      // When hidden inside Cockpit/FPP view, skip skeletal animation & soft-body physics on invisible mesh
      if (mode === 'seated' && hideInCockpit) {
        carModel.setDoorOpen?.(0);
        setParentTo('seat');
        anchor.visible = false;
        seatedFactor = 1;
        anchor.position.set(seatX, seatY + headBobY * 0.45, seatZ - gPitch * 0.06);
        anchor.rotation.set(0, 0, 0);
        applyScale(seatScale);
        return;
      }

      const wantWalkClip = mode === 'boarding' && walkProgress >= 0.26 && walkProgress < 0.65 && (walkAction || isProceduralChar);
      if (humanDriver) {
        humanDriver.step(dt, {
          speed: wantWalkClip ? 2.2 : mode === 'seated' ? Math.min(20, Math.abs(accelLong) + 8) : 0,
          maxWalkSpeed: 6.2,
          yaw: 0,
          isSeated: mode === 'seated' || seatedFactor > 0.35
        });
      }
      stepAnimClipOrProcedural(dt, wantWalkClip ? 'walk' : mode === 'seated' ? 'seated' : 'idle', idleBreathAge * 7.2, { clipSpeed: 1.0 });

      let boardingDoorReach = 0;
      let boardingDoorSweep = 0;
      let boardingDoorCloseReach = 0;
      let boardingDoorCloseSweep = 0;

      if (mode === 'boarding') {
        const p = THREE.MathUtils.clamp(walkProgress, 0, 1);
        // Hand unlatches & pulls door open smoothly (p: 0.08..0.34) before walking inside (0.28..0.64) and shutting door (0.84..1.0)
        const doorOpenAmt = p < 0.10 ? 0 : p < 0.34 ? (p - 0.10) / 0.24 : p > 0.84 ? Math.max(0, 1 - (p - 0.84) / 0.14) : 1;
        carModel.setDoorOpen?.(doorOpenAmt);
        if (p >= 0.02 && p < 0.36) {
          const u = (p - 0.02) / 0.34;
          boardingDoorReach = Math.sin(u * Math.PI);
          boardingDoorSweep = THREE.MathUtils.clamp((p - 0.10) / 0.24, 0, 1);
        } else if (p > 0.80 && p < 0.99) {
          const u = (p - 0.80) / 0.19;
          boardingDoorCloseReach = Math.sin(u * Math.PI) * 0.65;
          boardingDoorCloseSweep = 1 - doorOpenAmt;
        }

        if (p < 0.28) {
          // Wait/turn smoothly beside car rear-quarter while reaching out with hand to pull door open
          const t = p / 0.28;
          outsideOffsetY *= Math.exp(-16 * dt);
          setParentTo('stand');
          anchor.visible = true;
          seatedFactor = 0;
          anchor.position.set(standX, standGroundY + outsideOffsetY, standZ);
          anchor.rotation.set(0, THREE.MathUtils.lerp(standOutsideYaw, -doorSide * Math.PI * 0.42, t), 0);
          applyScale(standScale);
        } else if (p < 0.64) {
          // Walk cleanly inward into the open doorway behind the swung-open door
          const t = (p - 0.28) / 0.36;
          const st = t * t * (3 - 2 * t);
          setParentTo('stand');
          anchor.visible = true;
          seatedFactor = 0;
          anchor.position.set(
            THREE.MathUtils.lerp(standX, doorAdjX, st),
            standGroundY,
            THREE.MathUtils.lerp(standZ, seatZ - 0.04, st)
          );
          anchor.rotation.set(0, THREE.MathUtils.lerp(-doorSide * Math.PI * 0.42, -doorSide * Math.PI * 0.5, st), 0);
          applyScale(standScale);
        } else {
          // Step sideways/forward inside the open cabin & settle cleanly onto driver seat before door shuts
          const t = THREE.MathUtils.clamp((p - 0.64) / 0.24, 0, 1);
          const st = t * t * (3 - 2 * t);
          setParentTo('seat');
          anchor.visible = !hideInCockpit;
          seatedFactor = st;
          anchor.position.set(
            THREE.MathUtils.lerp(doorAdjX, seatX, st),
            THREE.MathUtils.lerp(-halfH + 0.05, seatY, st),
            THREE.MathUtils.lerp(seatZ - 0.04, seatZ, st)
          );
          anchor.rotation.set(0, THREE.MathUtils.lerp(-doorSide * Math.PI * 0.48, 0, st), 0);
          applyScale(THREE.MathUtils.lerp(standScale, seatScale, st));
        }
      } else {
        // Seated inside the car during racing (door shut, hands locked on steering handle)
        carModel.setDoorOpen?.(0);
        setParentTo('seat');
        anchor.visible = !hideInCockpit;
        seatedFactor = 1;
        anchor.position.set(seatX, seatY + headBobY * 0.45, seatZ - gPitch * 0.06);
        anchor.rotation.set(0, 0, 0);
        applyScale(seatScale);
      }

      applySeatedLimbs(seatedFactor, smoothSteer * 0.55);
      if (boardingDoorReach > 0.01) applyDoorReachPose(boardingDoorReach, boardingDoorSweep, false);
      if (boardingDoorCloseReach > 0.01) applyDoorReachPose(boardingDoorCloseReach, boardingDoorCloseSweep, true);
      if (softBank && (isPlayer || mode !== 'seated')) {
        softBank.step(dt, {
          speed: mode === 'seated' ? 14 + Math.abs(accelLong) * 1.6 : 2.0,
          steer: steerAngle,
          accelLong,
          isMoving: mode === 'boarding' && walkProgress < 0.65,
          isSeated: mode === 'seated' || seatedFactor > 0.35,
          roadBump: bumpShock + curbRumble * 0.55 + Math.abs(accelLong) * 0.045,
          landingShock: bumpShock
        });
        applySoftBodyOverlay();
      }
    },

    destroy() {
      ejectState = null;
      carModel.setDoorOpen?.(0);
      mixer.stopAllAction();
      anchor.removeFromParent();
    }
  };
}
