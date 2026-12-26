import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';

THREE.Mesh.prototype.raycast = acceleratedRaycast;
import { decimateGeometry } from './GeometryOptimizer.js';
import { getTrackMeta } from '../data/trackCatalog.js';
import { TrackProgress } from './TrackProgress.js';
import { createWaterMaterial, updateWaterClock } from './WaterMaterial.js';
import { matchesAny, buildTangentFilteredBoundaryWalls } from '../maps/mapBase.js';
import { parseGlbFromCache } from './AssetCache.js';
import { upgradeToClearcoatFlakeMaterial, getMapEnvironmentTexture } from './ClearcoatFlakeShader.js';

export { getMapEnvironmentTexture };

export const SURFACE = {
  ROAD: 0,
  CURB: 1,
  OFFTRACK: 2
};

export const WORLD_KIND = {
  ROAD: 0,
  DIRT: 1,
  WALL: 2,
  TREE: 3,
  PROP: 4,
  WATER: 5
};

const loadedTracksCache = new Map();
const pendingTracksCache = new Map();
let sharedTrackLoader = null;
function getSharedTrackLoader() {
  if (!sharedTrackLoader) {
    sharedTrackLoader = new GLTFLoader();
    sharedTrackLoader.setMeshoptDecoder(MeshoptDecoder);
  }
  return sharedTrackLoader;
}

function classifyTrackObject(objName, matName, meta) {
  if (typeof meta.classifyObject === 'function') {
    return meta.classifyObject(objName, matName);
  }
  if (meta.wallNodeExact && meta.wallNodeExact.includes(objName)) return 'wall';
  if (meta.roadNodeExact && meta.roadNodeExact.includes(objName)) return 'road';
  if (meta.offtrackNodeExact && meta.offtrackNodeExact.includes(objName)) return 'offtrack';

  const n = (matName || '').toLowerCase();
  if (matchesAny(n, meta.wallPatterns)) return 'wall';
  if (matchesAny(n, meta.curbPatterns)) return 'curb';
  if (matchesAny(n, meta.roadPatterns)) return 'road';
  if (matchesAny(n, meta.offtrackPatterns)) return 'offtrack';
  return 'visual';
}

function shouldHideNodeTree(obj, cleanPrefixes) {
  if (!cleanPrefixes || !cleanPrefixes.length) return false;
  let cur = obj;
  while (cur) {
    if (cur.name) {
      const clean = cur.name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      for (let i = 0; i < cleanPrefixes.length; i++) {
        if (clean.startsWith(cleanPrefixes[i].toLowerCase())) return true;
      }
    }
    cur = cur.parent;
  }
  return false;
}

/**
 * Extrudes an invisible 4m-tall collision guardrail along the boundary edges
 * of the drivable road ribbon so cars cannot clip off elevated bridges/tracks.
 */
function buildBoundaryWallGeometry(entries, skipEdgeFn = null) {
  if (!entries.length) return null;
  const vMap = new Map();
  const verts = [];
  const edgeCount = new Map();
  const v = new THREE.Vector3();

  const weldVert = (pt) => {
    const key =
      Math.round(pt.x * 50) * 1099511627776 +
      (Math.round(pt.y * 50) + 524288) * 1048576 +
      (Math.round(pt.z * 50) + 524288);
    let id = vMap.get(key);
    if (id === undefined) {
      id = verts.length;
      vMap.set(key, id);
      verts.push(pt.x, pt.y, pt.z);
    }
    return id;
  };

  for (const e of entries) {
    const g = e.geometry;
    const posAttr = g.attributes.position;
    const idx = g.index;
    const mw = e.matrixWorld;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(posAttr.count / 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      v.fromBufferAttribute(posAttr, i0).applyMatrix4(mw);
      const a = weldVert(v);
      v.fromBufferAttribute(posAttr, i1).applyMatrix4(mw);
      const b = weldVert(v);
      v.fromBufferAttribute(posAttr, i2).applyMatrix4(mw);
      const c = weldVert(v);

      for (const [p, q] of [
        [a, b],
        [b, c],
        [c, a]
      ]) {
        if (p === q) continue;
        const ek = p < q ? `${p}_${q}` : `${q}_${p}`;
        edgeCount.set(ek, (edgeCount.get(ek) || 0) + 1);
      }
    }
  }

  const wallVerts = [];
  for (const [ek, cnt] of edgeCount) {
    if (cnt !== 1) continue;
    const sep = ek.indexOf('_');
    const a = Number(ek.slice(0, sep));
    const b = Number(ek.slice(sep + 1));
    const ax = verts[a * 3], ay = verts[a * 3 + 1], az = verts[a * 3 + 2];
    const bx = verts[b * 3], by = verts[b * 3 + 1], bz = verts[b * 3 + 2];

    if (Math.hypot(bx - ax, bz - az) < 0.25) continue;
    if (skipEdgeFn && skipEdgeFn((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5)) continue;

    // Two triangles forming vertical guardrail from (y - 0.6) to (y + 3.6)
    const botA = ay - 0.6, topA = ay + 3.6;
    const botB = by - 0.6, topB = by + 3.6;
    wallVerts.push(
      ax, botA, az, bx, botB, bz, bx, topB, bz,
      ax, botA, az, bx, topB, bz, ax, topA, az
    );
  }

  if (!wallVerts.length) return null;
  const wallGeo = new THREE.BufferGeometry();
  wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallVerts, 3));
  return wallGeo;
}

function mergeGeometriesForBVH(entries, extraPreTransformedGeos = [], extraTag = 0) {
  let totalVerts = 0;
  for (const e of entries) {
    const g = e.geometry;
    totalVerts += g.index ? g.index.count : g.attributes.position.count;
  }
  for (const eg of extraPreTransformedGeos) {
    if (eg) totalVerts += eg.attributes.position.count;
  }

  if (totalVerts === 0) {
    const emptyGeo = new THREE.BufferGeometry();
    emptyGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    emptyGeo.boundsTree = new MeshBVH(emptyGeo, { maxLeafTris: 14 });
    return {
      mesh: new THREE.Mesh(emptyGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })),
      surfaceTags: new Uint8Array(3)
    };
  }

  const positions = new Float32Array(totalVerts * 3);
  const surfaceTags = new Uint8Array(Math.ceil(totalVerts / 3));
  const v = new THREE.Vector3();

  let writeOffset = 0;
  let triOffset = 0;

  for (const e of entries) {
    const g = e.geometry;
    const posAttr = g.attributes.position;
    const mat = e.matrixWorld;
    const tag = e.surfaceTag ?? 0;

    if (g.index) {
      const idx = g.index;
      for (let i = 0; i < idx.count; i++) {
        const vi = idx.getX(i);
        v.fromBufferAttribute(posAttr, vi).applyMatrix4(mat);
        positions[writeOffset++] = v.x;
        positions[writeOffset++] = v.y;
        positions[writeOffset++] = v.z;
        if (i % 3 === 2) surfaceTags[triOffset++] = tag;
      }
    } else {
      for (let i = 0; i < posAttr.count; i++) {
        v.fromBufferAttribute(posAttr, i).applyMatrix4(mat);
        positions[writeOffset++] = v.x;
        positions[writeOffset++] = v.y;
        positions[writeOffset++] = v.z;
        if (i % 3 === 2) surfaceTags[triOffset++] = tag;
      }
    }
  }

  for (const eg of extraPreTransformedGeos) {
    if (!eg) continue;
    const posAttr = eg.attributes.position;
    for (let i = 0; i < posAttr.count; i++) {
      positions[writeOffset++] = posAttr.getX(i);
      positions[writeOffset++] = posAttr.getY(i);
      positions[writeOffset++] = posAttr.getZ(i);
      if (i % 3 === 2) surfaceTags[triOffset++] = extraTag;
    }
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  const bvh = new MeshBVH(merged, { maxLeafTris: 16, indirect: true });
  merged.boundsTree = bvh;
  const mesh = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  return { mesh, surfaceTags };
}

function createArmcoBarrierTexture() {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (!ctx) return null;

  // Corrugated galvanized W-beam steel Armco profile along vertical axis (V = 0..1)
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.00, '#8d96a2');
  grad.addColorStop(0.07, '#dde4ec');
  grad.addColorStop(0.16, '#cfd7e0');
  grad.addColorStop(0.25, '#828b98');
  grad.addColorStop(0.35, '#e8eef5');
  grad.addColorStop(0.47, '#c2cbd6');
  grad.addColorStop(0.56, '#767f8c');
  grad.addColorStop(0.67, '#e2e9f0');
  grad.addColorStop(0.78, '#bcc5d0');
  grad.addColorStop(0.88, '#7b8491');
  grad.addColorStop(0.95, '#d5dde6');
  grad.addColorStop(1.00, '#969faa');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Fine brushed galvanized horizontal metal grain
  for (let y = 0; y < 256; y += 2) {
    ctx.fillStyle = (y & 2) ? 'rgba(255,255,255,0.035)' : 'rgba(20,28,38,0.04)';
    ctx.fillRect(0, y, 256, 1);
  }

  // Subtle vertical Armco section lap splice seam + galvanized hex bolts
  ctx.fillStyle = 'rgba(30, 38, 48, 0.24)';
  ctx.fillRect(126, 0, 3, 256);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.fillRect(129, 0, 2, 256);
  for (const by of [34, 96, 160, 222]) {
    ctx.fillStyle = '#475260';
    ctx.beginPath();
    ctx.arc(122, by, 3.2, 0, Math.PI * 2);
    ctx.arc(134, by, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#eef4fa';
    ctx.beginPath();
    ctx.arc(121.2, by - 0.8, 1.3, 0, Math.PI * 2);
    ctx.arc(133.2, by - 0.8, 1.3, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createConcreteWallTexture() {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, '#d8dde3');
  grad.addColorStop(0.12, '#cfd5dc');
  grad.addColorStop(0.86, '#bcc3cc');
  grad.addColorStop(1.0, '#9ea6b0');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Subtle concrete micro-grain
  for (let i = 0; i < 1600; i++) {
    const x = (Math.sin(i * 12.9898) * 0.5 + 0.5) * 256;
    const y = (Math.cos(i * 78.233) * 0.5 + 0.5) * 256;
    ctx.fillStyle = (i & 1) ? 'rgba(255,255,255,0.06)' : 'rgba(40,48,58,0.06)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Crisp precast concrete panel vertical expansion joint
  ctx.fillStyle = 'rgba(45, 52, 62, 0.22)';
  ctx.fillRect(126, 0, 3, 256);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.fillRect(129, 0, 2, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createAsphaltTexture() {
  if (typeof document === 'undefined') return null;
  const W = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = W;
  const ctx = c.getContext('2d');
  if (!ctx) return null;

  const imgData = ctx.createImageData(W, W);
  const d = imgData.data;

  // Periodic integer lattice hash (100% seamless tile boundary at x/y mod W)
  const hash = (ix, iy, salt) => {
    const x = ix & 511;
    const y = iy & 511;
    let h = Math.imul(x * 374761393 + y * 668265263 + salt * 1442695041, 1274126177);
    h ^= h >>> 16;
    h = Math.imul(h, 2246822519);
    return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
  };

  // Smooth periodic value noise for natural tarmac variation (zero circular blotches)
  const tileNoise = (x, y, freq, salt) => {
    const mask = freq - 1;
    const fx = (x / W) * freq;
    const fy = (y / W) * freq;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const ux = tx * tx * (3 - 2 * tx);
    const uy = ty * ty * (3 - 2 * ty);
    const x0w = x0 & mask;
    const y0w = y0 & mask;
    const x1w = (x0 + 1) & mask;
    const y1w = (y0 + 1) & mask;
    const a = hash(x0w, y0w, salt);
    const b = hash(x1w, y0w, salt);
    const c0 = hash(x0w, y1w, salt);
    const d0 = hash(x1w, y1w, salt);
    return (a * (1 - ux) + b * ux) * (1 - uy) + (c0 * (1 - ux) + d0 * ux) * uy;
  };

  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      // Soft seamless multi-scale bitumen variation (no circles/polka dots)
      const macro = tileNoise(x, y, 8, 11) * 0.6 + tileNoise(x, y, 16, 23) * 0.4;
      const micro = tileNoise(x, y, 64, 37);

      // Crisp 1px/2px mineral stone & asphalt aggregate grain
      const grit1 = hash(x, y, 53);
      const grit2 = hash(x >> 1, y >> 1, 79);

      let lum = 68 + (macro - 0.5) * 14 + (micro - 0.5) * 10;
      if (grit1 > 0.87) lum += 18;
      else if (grit1 < 0.14) lum -= 15;
      else if (grit2 > 0.82) lum += 7;
      else if (grit2 < 0.18) lum -= 7;

      const v = Math.max(24, Math.min(130, lum | 0));
      const idx = (y * W + x) * 4;
      // Subtle cool charcoal slate balance (warm highlights, cool pores)
      d[idx] = Math.max(0, v - 1);
      d[idx + 1] = v;
      d[idx + 2] = Math.min(255, v + 3);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

let sharedSbarreTex = null;
let sharedMuroTex = null;
let sharedAsphaltTex = null;

function getSharedWallTexture(kind, anisotropy = 4) {
  if (kind === 'asfalto') {
    if (!sharedAsphaltTex) sharedAsphaltTex = createAsphaltTexture();
    if (sharedAsphaltTex) sharedAsphaltTex.anisotropy = Math.max(sharedAsphaltTex.anisotropy || 1, anisotropy);
    return sharedAsphaltTex;
  }
  if (kind === 'sbarre') {
    if (!sharedSbarreTex) sharedSbarreTex = createArmcoBarrierTexture();
    if (sharedSbarreTex) sharedSbarreTex.anisotropy = Math.max(sharedSbarreTex.anisotropy || 1, anisotropy);
    return sharedSbarreTex;
  }
  if (kind === 'muro') {
    if (!sharedMuroTex) sharedMuroTex = createConcreteWallTexture();
    if (sharedMuroTex) sharedMuroTex.anisotropy = Math.max(sharedMuroTex.anisotropy || 1, anisotropy);
    return sharedMuroTex;
  }
  return null;
}

function buildMergedVisualGroup(renderBuckets) {
  const group = new THREE.Group();
  const v = new THREE.Vector3();
  const nVec = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();

  for (const bucket of renderBuckets.values()) {
    const { material, receiveShadow, decimateCellWorld, entries } = bucket;
    const worldUvKind = material?._worldUvKind || null;
    let totalVerts = 0;
    let hasNormals = true;
    let hasUvs = true;
    for (const e of entries) {
      const g = e.geometry;
      totalVerts += g.index ? g.index.count : g.attributes.position.count;
      if (!g.attributes.normal) hasNormals = false;
      if (!g.attributes.uv && !worldUvKind) hasUvs = false;
    }
    if (totalVerts === 0) continue;

    const posOut = new Float32Array(totalVerts * 3);
    const normOut = hasNormals ? new Float32Array(totalVerts * 3) : null;
    const uvOut = (hasUvs || worldUvKind) ? new Float32Array(totalVerts * 2) : null;

    let pOff = 0;
    let nOff = 0;
    let uOff = 0;

    for (const e of entries) {
      const g = e.geometry;
      const posAttr = g.attributes.position;
      const normAttr = g.attributes.normal;
      const uvAttr = g.attributes.uv;
      const mw = e.matrixWorld;
      normalMat.getNormalMatrix(mw);

      const appendVert = (vi) => {
        v.fromBufferAttribute(posAttr, vi).applyMatrix4(mw);
        posOut[pOff++] = v.x;
        posOut[pOff++] = v.y;
        posOut[pOff++] = v.z;
        if (normOut && normAttr) {
          nVec.fromBufferAttribute(normAttr, vi).applyMatrix3(normalMat).normalize();
          normOut[nOff++] = nVec.x;
          normOut[nOff++] = nVec.y;
          normOut[nOff++] = nVec.z;
        }
        if (uvOut) {
          if (worldUvKind === 'sbarre') {
            const uCoord = -v.x * nVec.z + v.z * nVec.x;
            uvOut[uOff++] = uCoord * 0.24;
            uvOut[uOff++] = v.y * 0.92;
          } else if (worldUvKind === 'muro') {
            const uCoord = -v.x * nVec.z + v.z * nVec.x;
            uvOut[uOff++] = uCoord * 0.16;
            uvOut[uOff++] = v.y * 0.45;
          } else if (worldUvKind === 'asfalto') {
            uvOut[uOff++] = v.x * 0.38;
            uvOut[uOff++] = v.z * 0.38;
          } else if (uvAttr) {
            uvOut[uOff++] = uvAttr.getX(vi);
            uvOut[uOff++] = uvAttr.getY(vi);
          } else {
            uvOut[uOff++] = 0;
            uvOut[uOff++] = 0;
          }
        }
      };

      if (g.index) {
        const idx = g.index;
        for (let i = 0; i < idx.count; i++) appendVert(idx.getX(i));
      } else {
        for (let i = 0; i < posAttr.count; i++) appendVert(i);
      }
    }

    let cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
    if (normOut) cg.setAttribute('normal', new THREE.BufferAttribute(normOut, 3));
    else cg.computeVertexNormals();
    if (uvOut) cg.setAttribute('uv', new THREE.BufferAttribute(uvOut, 2));

    // Conformal edge-split subdivision for horizontal water slabs (mathematically zero T-junctions/cracks!)
    if (material?._isWater) {
      cg = subdivideWaterGeometry(cg, 4.4, 14000);
    }

    // Decimate only dense organic props/trees (never decimate terrain, cliffs, buildings, roads, walls, or water!)
    if (!material?._isWater && decimateCellWorld > 0 && totalVerts > 12000) {
      cg = decimateGeometry(cg, decimateCellWorld);
    }

    cg.computeBoundingBox();
    cg.computeBoundingSphere();

    const mesh = new THREE.Mesh(cg, material);
    mesh.receiveShadow = receiveShadow;
    mesh.castShadow = false;
    if (material?._isWater) mesh.renderOrder = 1;
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  }

  return group;
}

function subdivideWaterGeometry(geo, maxEdgeLen = 4.4, maxTris = 14000) {
  const posAttr = geo.attributes.position;
  const normAttr = geo.attributes.normal;
  const uvAttr = geo.attributes.uv;
  if (!posAttr) return geo;

  const minEdgeSq = maxEdgeLen * maxEdgeLen;
  let curPos = posAttr.array;
  let curNorm = normAttr ? normAttr.array : null;
  let curUv = uvAttr ? uvAttr.array : null;

  for (let pass = 0; pass < 4; pass++) {
    const triCount = Math.floor(curPos.length / 9);
    // Only start a whole pass when budget allows completing EVERY triangle conformally (never abort mid-mesh!)
    if (triCount === 0 || triCount > maxTris * 0.48) break;

    let anySplit = false;
    const outPos = [];
    const outNorm = curNorm ? [] : null;
    const outUv = curUv ? [] : null;

    const pushV = (i) => {
      outPos.push(curPos[i * 3], curPos[i * 3 + 1], curPos[i * 3 + 2]);
      if (outNorm) outNorm.push(curNorm[i * 3], curNorm[i * 3 + 1], curNorm[i * 3 + 2]);
      if (outUv) outUv.push(curUv[i * 2], curUv[i * 2 + 1]);
    };
    const pushMid = (a, b) => {
      outPos.push(
        (curPos[a * 3] + curPos[b * 3]) * 0.5,
        (curPos[a * 3 + 1] + curPos[b * 3 + 1]) * 0.5,
        (curPos[a * 3 + 2] + curPos[b * 3 + 2]) * 0.5
      );
      if (outNorm) {
        let nx = (curNorm[a * 3] + curNorm[b * 3]) * 0.5;
        let ny = (curNorm[a * 3 + 1] + curNorm[b * 3 + 1]) * 0.5;
        let nz = (curNorm[a * 3 + 2] + curNorm[b * 3 + 2]) * 0.5;
        const l = Math.hypot(nx, ny, nz) || 1;
        outNorm.push(nx / l, ny / l, nz / l);
      }
      if (outUv) {
        outUv.push((curUv[a * 2] + curUv[b * 2]) * 0.5, (curUv[a * 2 + 1] + curUv[b * 2 + 1]) * 0.5);
      }
    };
    const emitTri = (v0, v1, v2) => {
      const emitItem = (item) => {
        if (Array.isArray(item)) pushMid(item[0], item[1]);
        else pushV(item);
      };
      emitItem(v0);
      emitItem(v1);
      emitItem(v2);
    };

    for (let t = 0; t < triCount; t++) {
      const i0 = t * 3;
      const i1 = i0 + 1;
      const i2 = i0 + 2;

      const x0 = curPos[i0 * 3], y0 = curPos[i0 * 3 + 1], z0 = curPos[i0 * 3 + 2];
      const x1 = curPos[i1 * 3], y1 = curPos[i1 * 3 + 1], z1 = curPos[i1 * 3 + 2];
      const x2 = curPos[i2 * 3], y2 = curPos[i2 * 3 + 1], z2 = curPos[i2 * 3 + 2];

      const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
      const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
      const cx = uy * vz - uz * vy;
      const cy = uz * vx - ux * vz;
      const cz = ux * vy - uy * vx;
      const cLen = Math.hypot(cx, cy, cz) || 1;
      const isHoriz = Math.abs(cy / cLen) > 0.55;

      if (!isHoriz) {
        emitTri(i0, i1, i2);
        continue;
      }

      const d01 = ux * ux + uy * uy + uz * uz;
      const d12 = (x2 - x1) ** 2 + (y2 - y1) ** 2 + (z2 - z1) ** 2;
      const d20 = vx * vx + vy * vy + vz * vz;
      const s01 = d01 > minEdgeSq;
      const s12 = d12 > minEdgeSq;
      const s20 = d20 > minEdgeSq;
      const splitCnt = (s01 ? 1 : 0) + (s12 ? 1 : 0) + (s20 ? 1 : 0);

      if (splitCnt === 0) {
        emitTri(i0, i1, i2);
      } else if (splitCnt === 3) {
        anySplit = true;
        emitTri(i0, [i0, i1], [i2, i0]);
        emitTri([i0, i1], i1, [i1, i2]);
        emitTri([i2, i0], [i1, i2], i2);
        emitTri([i0, i1], [i1, i2], [i2, i0]);
      } else if (splitCnt === 2) {
        anySplit = true;
        // Rotate so the UNSPLIT edge is (b, c), meaning (a, b) and (c, a) both split at apex `a`
        let a = i0, b = i1, c = i2;
        if (!s01) { a = i2; b = i0; c = i1; }
        else if (!s20) { a = i1; b = i2; c = i0; }
        emitTri(a, [a, b], [c, a]);
        emitTri([a, b], b, c);
        emitTri([a, b], c, [c, a]);
      } else {
        anySplit = true;
        // Single edge split: rotate so split edge is (a, b)
        let a = i0, b = i1, c = i2;
        if (s12) { a = i1; b = i2; c = i0; }
        else if (s20) { a = i2; b = i0; c = i1; }
        emitTri(a, [a, b], c);
        emitTri([a, b], b, c);
      }
    }

    if (!anySplit) break;
    curPos = new Float32Array(outPos);
    if (outNorm) curNorm = new Float32Array(outNorm);
    if (outUv) curUv = new Float32Array(outUv);
  }

  const res = new THREE.BufferGeometry();
  res.setAttribute('position', new THREE.BufferAttribute(curPos, 3));
  if (curNorm) res.setAttribute('normal', new THREE.BufferAttribute(curNorm, 3));
  else res.computeVertexNormals();
  if (curUv) res.setAttribute('uv', new THREE.BufferAttribute(curUv, 2));
  geo.dispose();
  return res;
}

let sharedLampHaloTex = null;
let sharedLampPoolTex = null;
let sharedLampBeamTex = null;

function getSharedLampHaloTexture() {
  if (sharedLampHaloTex) return sharedLampHaloTex;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx && typeof ctx.createRadialGradient === 'function') {
    const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
    g.addColorStop(0.0, 'rgba(255, 248, 214, 1.0)');
    g.addColorStop(0.18, 'rgba(255, 214, 120, 0.88)');
    g.addColorStop(0.50, 'rgba(255, 174, 58, 0.38)');
    g.addColorStop(1.0, 'rgba(255, 140, 28, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  sharedLampHaloTex = tex;
  return tex;
}

function getSharedLampPoolTexture() {
  if (sharedLampPoolTex) return sharedLampPoolTex;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx && typeof ctx.createRadialGradient === 'function') {
    const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
    g.addColorStop(0.0, 'rgba(255, 224, 145, 0.96)');
    g.addColorStop(0.38, 'rgba(255, 188, 86, 0.50)');
    g.addColorStop(0.72, 'rgba(255, 152, 46, 0.16)');
    g.addColorStop(1.0, 'rgba(255, 130, 28, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  sharedLampPoolTex = tex;
  return tex;
}

function getSharedLampBeamTexture() {
  if (sharedLampBeamTex) return sharedLampBeamTex;
  if (typeof document === 'undefined') return null;
  const w = 128;
  const h = 128;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx && typeof ctx.createImageData === 'function') {
    const img = ctx.createImageData(w, h);
    const data = img.data;
    for (let y = 0; y < h; y++) {
      const ny = y / (h - 1);
      const halfW = 0.11 + ny * 0.42;
      const topRamp = Math.min(1, ny / 0.12);
      const vFade = Math.pow(Math.max(0, 1 - ny), 1.85);
      for (let x = 0; x < w; x++) {
        const nx = (x - (w - 1) * 0.5) / ((w - 1) * 0.5);
        const u = Math.min(1, Math.abs(nx) / halfW);
        const hEdge = 1 - u * u;
        const hFade = hEdge * hEdge * hEdge;
        const a = Math.max(0, Math.min(1, topRamp * vFade * hFade));
        const idx = (y * w + x) * 4;
        data[idx] = 255;
        data[idx + 1] = 196;
        data[idx + 2] = 94;
        data[idx + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  sharedLampBeamTex = tex;
  return tex;
}

function splitLampFixtureGeometry(geometry, matrixWorld, mapId, roadLights) {
  if (!geometry?.attributes?.position || !Array.isArray(roadLights) || !roadLights.length) return null;
  const posAttr = geometry.attributes.position;
  const normAttr = geometry.attributes.normal || null;
  const uvAttr = geometry.attributes.uv || null;
  const idx = geometry.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(posAttr.count / 3);
  if (!triCount) return null;

  const isXszy = mapId === 'xszy';
  const matchedTris = [];
  const restTris = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(posAttr, i0).applyMatrix4(matrixWorld);
    b.fromBufferAttribute(posAttr, i1).applyMatrix4(matrixWorld);
    c.fromBufferAttribute(posAttr, i2).applyMatrix4(matrixWorld);
    const minY = Math.min(a.y, b.y, c.y);
    const maxY = Math.max(a.y, b.y, c.y);
    let isLamp = false;

    for (let f = 0; f < roadLights.length; f++) {
      const fx = roadLights[f];
      const [bx, by, bz] = fx.pos;
      const maxR = Math.max(
        Math.hypot(a.x - bx, a.z - bz),
        Math.hypot(b.x - bx, b.z - bz),
        Math.hypot(c.x - bx, c.z - bz)
      );
      if (isXszy) {
        if (maxR <= 0.54 && minY >= by - 0.36 && maxY <= by + 0.38) {
          isLamp = true;
          break;
        }
      } else if (fx.isLantern) {
        if (maxR <= 0.75 && minY >= by - 1.60 && maxY <= by - 0.30) {
          isLamp = true;
          break;
        }
      } else {
        if (maxR <= 0.98 && minY >= by - 0.35 && maxY <= by + 2.00) {
          isLamp = true;
          break;
        }
      }
    }
    if (isLamp) matchedTris.push(i0, i1, i2);
    else restTris.push(i0, i1, i2);
  }

  if (!matchedTris.length) return null;

  const buildSubGeo = (indices) => {
    const out = new THREE.BufferGeometry();
    const pArr = new Float32Array(indices.length * 3);
    const nArr = normAttr ? new Float32Array(indices.length * 3) : null;
    const uArr = uvAttr ? new Float32Array(indices.length * 2) : null;
    for (let k = 0; k < indices.length; k++) {
      const vi = indices[k];
      pArr[k * 3] = posAttr.getX(vi);
      pArr[k * 3 + 1] = posAttr.getY(vi);
      pArr[k * 3 + 2] = posAttr.getZ(vi);
      if (nArr) {
        nArr[k * 3] = normAttr.getX(vi);
        nArr[k * 3 + 1] = normAttr.getY(vi);
        nArr[k * 3 + 2] = normAttr.getZ(vi);
      }
      if (uArr) {
        uArr[k * 2] = uvAttr.getX(vi);
        uArr[k * 2 + 1] = uvAttr.getY(vi);
      }
    }
    out.setAttribute('position', new THREE.BufferAttribute(pArr, 3));
    if (nArr) out.setAttribute('normal', new THREE.BufferAttribute(nArr, 3));
    if (uArr) out.setAttribute('uv', new THREE.BufferAttribute(uArr, 2));
    return out;
  };

  return {
    lampGeo: buildSubGeo(matchedTris),
    restGeo: restTris.length ? buildSubGeo(restTris) : null
  };
}

function getNodeChainLower(obj) {
  let out = '';
  let cur = obj;
  for (let i = 0; i < 4 && cur; i++) {
    if (cur.name) out += ' ' + cur.name.toLowerCase();
    cur = cur.parent;
  }
  return out;
}

function getAnimatedPropKind(mapId, chainLower, objLower) {
  if (mapId === 'hd' && (objLower.includes('ht_fc') || chainLower.includes('barrier_item_ht_fc'))) return 'windmill';
  if (mapId === 'city') {
    if (chainLower.includes('sjfy_06_niao')) return 'bird';
    if (chainLower.includes('xrht_yu')) return 'fish';
  }
  if (mapId === 'xszy') {
    if (chainLower.includes('xszy3_xiaoniao')) return 'bird';
    if (chainLower.includes('xszy3_yazi')) return 'duck';
    if (chainLower.includes('xszy3_huoche')) return 'train';
  }
  return null;
}

function extractAnimatedPropMesh(obj, renderMat, animKind, seedIdx) {
  const srcGeo = obj.geometry;
  const posAttr = srcGeo?.attributes?.position;
  if (!posAttr) return null;
  const normAttr = srcGeo.attributes.normal || null;
  const uvAttr = srcGeo.attributes.uv || null;
  const idx = srcGeo.index;
  const vertCount = idx ? idx.count : posAttr.count;
  const posOut = new Float32Array(vertCount * 3);
  const normOut = normAttr ? new Float32Array(vertCount * 3) : null;
  const uvOut = uvAttr ? new Float32Array(vertCount * 2) : null;
  const normalMat = normAttr ? new THREE.Matrix3().getNormalMatrix(obj.matrixWorld) : null;
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const hasSkinned = Boolean(obj.isSkinnedMesh && typeof obj.getVertexPosition === 'function');
  if (hasSkinned) obj.skeleton?.update?.();

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let k = 0; k < vertCount; k++) {
    const vi = idx ? idx.getX(k) : k;
    if (hasSkinned) obj.getVertexPosition(vi, v);
    else v.fromBufferAttribute(posAttr, vi);
    v.applyMatrix4(obj.matrixWorld);
    posOut[k * 3] = v.x;
    posOut[k * 3 + 1] = v.y;
    posOut[k * 3 + 2] = v.z;
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
    if (v.z > maxZ) maxZ = v.z;
    if (normOut && normalMat) {
      n.fromBufferAttribute(normAttr, vi).applyMatrix3(normalMat).normalize();
      normOut[k * 3] = n.x;
      normOut[k * 3 + 1] = n.y;
      normOut[k * 3 + 2] = n.z;
    }
    if (uvOut && uvAttr) {
      uvOut[k * 2] = uvAttr.getX(vi);
      uvOut[k * 2 + 1] = uvAttr.getY(vi);
    }
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  for (let k = 0; k < vertCount; k++) {
    posOut[k * 3] -= cx;
    posOut[k * 3 + 1] -= cy;
    posOut[k * 3 + 2] -= cz;
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
  if (normOut) g.setAttribute('normal', new THREE.BufferAttribute(normOut, 3));
  else g.computeVertexNormals();
  if (uvOut) g.setAttribute('uv', new THREE.BufferAttribute(uvOut, 2));

  const mesh = new THREE.Mesh(g, renderMat);
  mesh.position.set(cx, cy, cz);
  mesh.frustumCulled = true;
  return {
    mesh,
    kind: animKind,
    basePos: new THREE.Vector3(cx, cy, cz),
    phase: seedIdx * 1.9 + (cx * 0.05 + cz * 0.03),
    spanX: maxX - minX,
    spanZ: maxZ - minZ
  };
}

// Verified [u0, v0, u1, v1] atlas UV masks per map & material for warm indoor house windows, lanterns, neon signs & track chevrons
const NIGHT_ATLAS_SPECS = {
  xszy: {
    xszy3_10: {
      warmWindows: [
        [0.20, 0.74, 0.34, 0.83],
        [0.50, 0.84, 0.64, 0.94],
        [0.52, 0.11, 0.65, 0.17],
        [0.43, 0.03, 0.74, 0.15],
        [0.52, 0.25, 0.63, 0.32],
        [0.75, 0.25, 0.86, 0.31],
        [0.39, 0.61, 0.50, 0.74]
      ],
      neonSigns: [
        [0.21, 0.15, 0.36, 0.35],
        [0.33, 0.53, 0.50, 0.59],
        [0.50, 0.54, 0.89, 0.66],
        [0.26, 0.61, 0.35, 0.74]
      ]
    },
    xszy3_11: {
      warmWindows: [
        [0.03, 0.26, 0.38, 0.55],
        [0.49, 0.50, 0.72, 0.85],
        [0.03, 0.57, 0.25, 0.77]
      ],
      lanterns: [[0.57, 0.29, 0.62, 0.45]],
      neonSigns: [
        [0.72, 0.02, 0.81, 0.48],
        [0.83, 0.49, 0.93, 0.59]
      ]
    },
    xszy3_12: {
      warmWindows: [
        [0.00, 0.04, 0.48, 0.27],
        [0.00, 0.30, 0.31, 0.54]
      ],
      lanterns: [[0.65, 0.32, 0.94, 0.64]],
      neonSigns: [
        [0.54, 0.33, 0.66, 0.62],
        [0.85, 0.00, 1.00, 0.69],
        [0.01, 0.58, 0.31, 0.77],
        [0.48, 0.03, 0.57, 0.26],
        [0.38, 0.25, 0.49, 0.35]
      ]
    },
    xszy3_13: {
      warmWindows: [
        [0.39, 0.105, 0.65, 0.23],
        [0.62, 0.44, 0.99, 0.61],
        [0.56, 0.63, 0.64, 0.74]
      ],
      neonSigns: [[0.42, 0.02, 0.85, 0.095]],
      trafficSignal: true
    },
    xszy3_14: {
      neonSigns: [
        [0.00, 0.15, 0.36, 0.36],
        [0.36, 0.25, 0.49, 0.36],
        [0.71, 0.28, 0.84, 0.40],
        [0.53, 0.36, 0.70, 0.54],
        [0.84, 0.39, 0.96, 0.60],
        [0.42, 0.64, 0.78, 0.87],
        [0.84, 0.60, 1.00, 0.87]
      ],
      chevrons: [[0.00, 0.89, 1.00, 0.96]]
    }
  },
  njxz: {
    njxz_07: {
      warmWindows: [
        [0.55, 0.24, 0.69, 0.48],
        [0.71, 0.24, 0.97, 0.37],
        [0.50, 0.74, 0.89, 0.99]
      ],
      lanterns: [
        [0.05, 0.35, 0.16, 0.46],
        [0.35, 0.84, 0.50, 0.99],
        [0.50, 0.48, 0.74, 0.73]
      ],
      neonSigns: [
        [0.25, 0.00, 0.50, 0.25],
        [0.62, 0.00, 0.99, 0.16],
        [0.15, 0.25, 0.50, 0.48],
        [0.00, 0.49, 0.25, 0.68],
        [0.10, 0.78, 0.44, 0.90]
      ]
    },
    njxz_08: {
      warmWindows: [
        [0.31, 0.68, 0.41, 0.75],
        [0.74, 0.55, 0.85, 0.65],
        [0.86, 0.06, 0.93, 0.17]
      ],
      neonSigns: [[0.00, 0.09, 0.44, 0.50]]
    },
    njxz_09: {
      warmWindows: [
        [0.50, 0.14, 0.64, 0.23],
        [0.82, 0.21, 0.93, 0.32],
        [0.50, 0.49, 0.62, 0.70],
        [0.67, 0.66, 0.77, 0.75],
        [0.82, 0.53, 0.96, 0.63]
      ],
      neonSigns: [
        [0.17, 0.66, 0.32, 0.81],
        [0.78, 0.36, 1.00, 0.49],
        [0.00, 0.76, 0.39, 0.99]
      ]
    }
  },
  lowpoly: {
    xs02_02: {
      warmWindows: [
        [0.20, 0.23, 0.28, 0.29],
        [0.49, 0.19, 0.57, 0.30],
        [0.74, 0.94, 0.79, 0.99]
      ],
      neonSigns: [
        [0.61, 0.32, 0.70, 0.40],
        [0.74, 0.42, 0.79, 0.49]
      ]
    },
    xs02_03: {
      warmWindows: [
        [0.41, 0.56, 0.46, 0.63],
        [0.50, 0.63, 0.58, 0.72],
        [0.61, 0.66, 0.68, 0.74]
      ],
      chevrons: [[0.30, 0.12, 0.81, 0.21]]
    },
    xs02_04: {
      warmWindows: [
        [0.24, 0.00, 0.35, 0.11],
        [0.13, 0.22, 0.22, 0.29],
        [0.52, 0.34, 0.65, 0.43],
        [0.34, 0.48, 0.40, 0.54],
        [0.37, 0.86, 0.47, 0.99]
      ],
      neonSigns: [[0.64, 0.34, 1.00, 0.45]]
    },
    xs02_05: {
      warmWindows: [
        [0.54, 0.93, 0.69, 0.99],
        [0.79, 0.93, 0.94, 0.99]
      ],
      neonSigns: [
        [0.43, 0.25, 1.00, 0.43],
        [0.00, 0.04, 0.13, 0.17],
        [0.76, 0.00, 0.92, 0.12]
      ],
      chevrons: [[0.49, 0.66, 1.00, 0.82]]
    }
  },
  hd: {
    hd_09: {
      warmWindows: [[0.00, 0.74, 0.41, 0.95]]
    },
    hd_10: {
      warmWindows: [[0.00, 0.04, 0.19, 0.16]],
      lanterns: [
        [0.73, 0.45, 0.85, 0.56],
        [0.40, 0.53, 0.46, 0.61]
      ],
      neonSigns: [
        [0.00, 0.42, 0.44, 0.66],
        [0.51, 0.00, 0.72, 0.34]
      ]
    },
    hd_15: {
      neonSigns: [
        [0.39, 0.01, 0.84, 0.21],
        [0.18, 0.82, 0.62, 0.99]
      ],
      chevrons: [
        [0.17, 0.55, 0.32, 0.79],
        [0.00, 0.76, 0.13, 0.89]
      ]
    }
  },
  city: {
    slsg_02: {
      neonSigns: [[0.25, 0.04, 0.51, 0.24]]
    },
    slsg_03: {
      neonSigns: [
        [0.02, 0.02, 0.44, 0.28],
        [0.51, 0.02, 0.98, 0.26]
      ]
    },
    slsg_04: {
      chevrons: [[0.00, 0.00, 1.00, 1.00]]
    },
    slsg_06: {
      warmWindows: [[0.73, 0.59, 0.80, 0.74]],
      lanterns: [
        [0.14, 0.28, 0.30, 0.47],
        [0.53, 0.59, 0.73, 0.79]
      ],
      neonSigns: [
        [0.00, 0.15, 0.49, 0.29],
        [0.51, 0.15, 1.00, 0.29]
      ]
    }
  }
};

function buildBoxGlslExpr(rects) {
  if (!rects || !rects.length) return '0.0';
  return rects
    .map(([u0, v0, u1, v1]) => `atlasBoxMask(auv, vec4(${u0.toFixed(3)}, ${v0.toFixed(3)}, ${u1.toFixed(3)}, ${v1.toFixed(3)}))`)
    .join(' + ');
}

function applyNightAtlasGlowShader(mat, spec, atlasUniforms, cacheTag = 'atlas') {
  if (!mat || !spec || mat._hasNightAtlasGlow) return mat;
  mat._hasNightAtlasGlow = true;
  const winExpr = buildBoxGlslExpr(spec.warmWindows);
  const lanExpr = buildBoxGlslExpr(spec.lanterns);
  const signExpr = buildBoxGlslExpr(spec.neonSigns);
  const chevExpr = buildBoxGlslExpr(spec.chevrons);
  const hasTraffic = Boolean(spec.trafficSignal);

  mat.customProgramCacheKey = () => `night_atlas_v1_${cacheTag}_${hasTraffic ? 1 : 0}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNightMix = atlasUniforms.uNightMix;
    shader.uniforms.uMapTime = atlasUniforms.uMapTime;
    shader.uniforms.uGantryState = atlasUniforms.uGantryState;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      `#include <common>
      uniform float uNightMix;
      uniform float uMapTime;
      uniform float uGantryState;
      float atlasBoxMask(vec2 p, vec4 r) {
        vec2 lo = smoothstep(r.xy - 0.006, r.xy + 0.006, p);
        vec2 hi = 1.0 - smoothstep(r.zw - 0.006, r.zw + 0.006, p);
        return lo.x * lo.y * hi.x * hi.y;
      }`
    );

    const trafficChunk = hasTraffic
      ? `
        float gOrg = atlasBoxMask(auv, vec4(0.588, 0.742, 0.648, 0.802));
        float gRed = atlasBoxMask(auv, vec4(0.620, 0.800, 0.688, 0.868));
        float gGrn = atlasBoxMask(auv, vec4(0.678, 0.800, 0.746, 0.868));
        float sR = abs(uGantryState - 1.0) < 0.25 ? 1.0 : 0.14;
        float sY = abs(uGantryState - 2.0) < 0.25 ? 1.0 : 0.14;
        float sG = abs(uGantryState - 3.0) < 0.25 ? 1.0 : 0.14;
        totalEmissiveRadiance += vec3(1.0, 0.14, 0.08) * gRed * sR * (0.85 + uNightMix * 0.45);
        totalEmissiveRadiance += vec3(1.0, 0.72, 0.06) * gOrg * sY * (0.85 + uNightMix * 0.45);
        totalEmissiveRadiance += vec3(0.12, 1.0, 0.34) * gGrn * sG * (0.85 + uNightMix * 0.45);
      `
      : '';

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      #ifdef USE_MAP
      {
        vec2 auv = fract(vMapUv);
        float nightA = clamp(uNightMix, 0.0, 1.0);
        if (nightA > 0.01) {
          float mWin = clamp(${winExpr}, 0.0, 1.0);
          float mLan = clamp(${lanExpr}, 0.0, 1.0);
          float mSign = clamp(${signExpr}, 0.0, 1.0);
          float mChev = clamp(${chevExpr}, 0.0, 1.0);
          float texLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          // Keep window panes rich warm tungsten amber-gold (avoid ACES white blowout!) while frames stay crisp
          float paneBoost = mix(1.0, 0.62, smoothstep(0.55, 0.92, texLuma));
          vec3 indoorWarm = vec3(1.0, 0.58, 0.14) * (0.56 + 0.34 * paneBoost);
          float lanPulse = 0.92 + 0.08 * sin(uMapTime * 2.4);
          vec3 lanGlow = (vec3(1.0, 0.48, 0.10) * 0.52 + diffuseColor.rgb * 0.55) * lanPulse;
          vec3 signGlow = diffuseColor.rgb * 0.46;
          float chevWave = 0.62 + 0.30 * sin(uMapTime * 4.5 - auv.x * 16.0);
          vec3 chevGlow = diffuseColor.rgb * chevWave;
          totalEmissiveRadiance += (indoorWarm * mWin + lanGlow * mLan + signGlow * mSign + chevGlow * mChev) * nightA;
        }
        ${trafficChunk}
      }
      #endif`
    );
  };
  return mat;
}

function mergeLightPoolInstances(specs = [], baseSize = 11.5) {
  const count = specs.length;
  if (!count) return null;
  const half = baseSize * 0.5;
  const pos = new Float32Array(count * 12);
  const uv = new Float32Array(count * 8);
  const idx = count * 4 < 65535 ? new Uint16Array(count * 6) : new Uint32Array(count * 6);
  for (let i = 0; i < count; i++) {
    const s = specs[i];
    const h = half * (s.scale ?? 1);
    const pOff = i * 12;
    pos[pOff] = s.x - h; pos[pOff + 1] = s.y; pos[pOff + 2] = s.z - h;
    pos[pOff + 3] = s.x + h; pos[pOff + 4] = s.y; pos[pOff + 5] = s.z - h;
    pos[pOff + 6] = s.x + h; pos[pOff + 7] = s.y; pos[pOff + 8] = s.z + h;
    pos[pOff + 9] = s.x - h; pos[pOff + 10] = s.y; pos[pOff + 11] = s.z + h;

    const uOff = i * 8;
    uv[uOff] = 0; uv[uOff + 1] = 1;
    uv[uOff + 2] = 1; uv[uOff + 3] = 1;
    uv[uOff + 4] = 1; uv[uOff + 5] = 0;
    uv[uOff + 6] = 0; uv[uOff + 7] = 0;

    const vBase = i * 4;
    const iOff = i * 6;
    idx[iOff] = vBase;
    idx[iOff + 1] = vBase + 3;
    idx[iOff + 2] = vBase + 2;
    idx[iOff + 3] = vBase;
    idx[iOff + 4] = vBase + 2;
    idx[iOff + 5] = vBase + 1;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function buildNightRoadLightGroup(fixtures = [], sampleGround = null) {
  const group = new THREE.Group();
  group.name = 'track_night_road_lights';
  group.visible = false;
  group.renderOrder = 1;
  group.matrixAutoUpdate = false;
  group.updateMatrix();
  if (!fixtures.length) return group;

  const poolTex = getSharedLampPoolTexture();
  const poolMat = poolTex
    ? new THREE.MeshBasicMaterial({
        map: poolTex,
        color: 0xffcc68,
        transparent: true,
        opacity: 0.48,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      })
    : null;
  const washPoolMat = poolTex
    ? new THREE.MeshBasicMaterial({
        map: poolTex,
        color: 0xff9f32,
        transparent: true,
        opacity: 0.24,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
    : null;
  const housePoolMat = poolTex
    ? new THREE.MeshBasicMaterial({
        map: poolTex,
        color: 0xffb246,
        transparent: true,
        opacity: 0.24,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
    : null;
  const towerPoolMat = poolTex
    ? new THREE.MeshBasicMaterial({
        map: poolTex,
        color: 0xfff0c8,
        transparent: true,
        opacity: 0.18,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      })
    : null;

  // Collapse dozens of individual lamp pool meshes into 1 draw call per material
  const poolSpecs = [];
  const washSpecs = [];
  const houseSpecs = [];
  const towerSpecs = [];

  for (const fx of fixtures) {
    const [bx, by, bz] = fx.pos || [fx.x, fx.y, fx.z];
    const sampledG = typeof sampleGround === 'function' ? sampleGround(bx, by + 4.0, bz) : null;
    const groundY = Number.isFinite(fx.groundY) ? fx.groundY : (sampledG ? sampledG.y : (by - 7.18));
    if (fx.isHousePool && housePoolMat) {
      houseSpecs.push({ x: bx, y: groundY + 0.04, z: bz, scale: fx.scale ?? 0.85 });
    } else if (fx.isStreetLamp) {
      const [ox, oz] = Array.isArray(fx.poolOffset) ? fx.poolOffset : [0, 0];
      if (Number.isFinite(fx.curbY) && poolMat) {
        poolSpecs.push({ x: bx, y: fx.curbY + 0.04, z: bz, scale: 1.0 });
      }
      if (poolMat) {
        poolSpecs.push({ x: bx + ox, y: groundY + 0.05, z: bz + oz, scale: 1.0 });
      }
      if (washPoolMat) {
        washSpecs.push({ x: bx + ox * 1.15, y: groundY + 0.04, z: bz + oz * 1.15, scale: 1.0 });
      }
    } else if (towerPoolMat) {
      towerSpecs.push({ x: bx, y: groundY + 0.08, z: bz, scale: 1.65 });
    }
  }

  const addMergedPools = (specs, baseSize, mat) => {
    if (!specs.length || !mat) return;
    const geo = mergeLightPoolInstances(specs, baseSize);
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 1;
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  };
  addMergedPools(poolSpecs, 11.5, poolMat);
  addMergedPools(washSpecs, 20.0, washPoolMat);
  addMergedPools(houseSpecs, 20.0, housePoolMat);
  addMergedPools(towerSpecs, 11.5, towerPoolMat);
  return group;
}

export function buildOutdoorEnvironment(renderer) {
  return getMapEnvironmentTexture(renderer, 'gp', false);
}

export function getCachedTrackEntry(trackId) {
  return loadedTracksCache.get(trackId) || null;
}

export async function loadRaceTrack(scene, renderer, trackIdOrMeta = 'gp', onProgress = null, attachToScene = true) {
  const meta = typeof trackIdOrMeta === 'string' ? getTrackMeta(trackIdOrMeta) : trackIdOrMeta;

  if (loadedTracksCache.has(meta.id)) {
    const cached = loadedTracksCache.get(meta.id);
    if (attachToScene && !cached.root.parent) scene.add(cached.root);
    if (onProgress) onProgress(1);
    return cached;
  }

  if (pendingTracksCache.has(meta.id)) {
    const res = await pendingTracksCache.get(meta.id);
    if (attachToScene && !res.root.parent) scene.add(res.root);
    if (onProgress) onProgress(1);
    return res;
  }

  const buildPromise = (async () => {
    const loader = getSharedTrackLoader();
    const gltf = await parseGlbFromCache(loader, meta.file, onProgress);
    const yieldIfBg = () => (!attachToScene ? new Promise((r) => setTimeout(r, 0)) : Promise.resolve());

    const root = gltf.scene;
    root.scale.setScalar(meta.scale);
    root.updateMatrixWorld(true);

    const maxAniso = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const surfaceEntries = [];
    const wallEntries = [];
    const worldEntries = [];
    const boundaryEntries = [];
    const waterEntries = [];
    const renderBuckets = new Map();
    let sharedSeaWaterMat = null;
    const gantryLights = { red: null, yellow: null, green: null };
    const nightFixtureMats = new Map();
    const flashingFixtureMats = [];
    const animatedProps = [];
    const atlasUniforms = {
      uNightMix: { value: 0 },
      uMapTime: { value: 0 },
      uGantryState: { value: 3 }
    };
    const atlasSpecs = NIGHT_ATLAS_SPECS[meta.id] || null;
    const nightLightFixtures = Array.isArray(meta.roadLights) ? [...meta.roadLights] : [];

    root.traverse((obj) => {
      if (shouldHideNodeTree(obj, meta.hideNodeCleanPrefixes)) {
        obj.visible = false;
        return;
      }
      if (!obj.isMesh || !obj.visible) return;

      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const mat = mats[0];
      if (!mat) return;

      const matName = mat.name || '';
      const lowerName = matName.toLowerCase();
      const objLower = (obj.name || '').toLowerCase();
      const chainLower = getNodeChainLower(obj);
      const animKind = getAnimatedPropKind(meta.id, chainLower, objLower);

      if (matchesAny(lowerName, meta.hideMatPatterns)) {
        obj.visible = false;
        return;
      }

      const kind = animKind ? 'visual' : classifyTrackObject(obj.name || '', matName, meta);

      if (kind === 'road') {
        surfaceEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: SURFACE.ROAD });
        worldEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: WORLD_KIND.ROAD });
      } else if (kind === 'curb') {
        surfaceEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: SURFACE.CURB });
        worldEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: WORLD_KIND.ROAD });
      } else if (kind === 'offtrack') {
        surfaceEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: SURFACE.OFFTRACK });
        worldEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: WORLD_KIND.DIRT });
      } else if (kind === 'wall') {
        wallEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: 0 });
        worldEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: WORLD_KIND.WALL });
      }

      // Check if this mesh participates in auto-extruded track boundary guardrails
      if (meta.autoBoundaryWalls) {
        const matchMat = meta.boundarySourceMats && matchesAny(lowerName, meta.boundarySourceMats);
        const matchNode = meta.boundarySourceNodes && meta.boundarySourceNodes.includes(obj.name);
        if (matchMat || matchNode) {
          boundaryEntries.push({
            geometry: obj.geometry,
            matrixWorld: obj.matrixWorld,
            matName: lowerName,
            objName: (obj.name || '').toLowerCase()
          });
        }
      }

      // Collision-only meshes (e.g. invisible road ribbons) do NOT get rendered visually
      if (matchesAny(lowerName, meta.collisionOnlyMats)) {
        return;
      }
      if (mat.transparent && mat.opacity <= 0.01 && !mat.map) {
        return;
      }

      const isWaterMat = Boolean(meta.waterMats && meta.waterMats.includes(lowerName));
      const isWaterfallNode = objLower.includes('hd_pb');
      if (isWaterMat && !isWaterfallNode) {
        waterEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: 0 });
      } else if (kind === 'visual' && !lowerName.includes('sky') && !objLower.includes('sky') && !lowerName.includes('minimap')) {
        const isTreeProp = /tree|wood|green|cao|hua|shu|leaf|bush|plant|flower|palm|pine|xs02_05|hd_07|hd_08|njxz_07|njxz_08|slsg_04|xszy3_07|xszy3_15|cjscc_07/.test(lowerName)
          || /tree|cao|hua|shu|leaf|bush|palm|pine/.test(objLower);
        worldEntries.push({
          geometry: obj.geometry,
          matrixWorld: obj.matrixWorld,
          surfaceTag: isTreeProp ? WORLD_KIND.TREE : WORLD_KIND.PROP
        });
      }

      let renderMat = mat;
      if (mat.map) {
        // Apply anisotropic filtering across all map textures (roads, walls, signs, buildings, trees) for crisp grazing-angle sharpness
        mat.map.anisotropy = maxAniso;
        mat.map.colorSpace = THREE.SRGBColorSpace;
      }

      if (isWaterMat && !isWaterfallNode) {
        if (!sharedSeaWaterMat) sharedSeaWaterMat = createWaterMaterial(mat, meta.waterStyle || {});
        renderMat = sharedSeaWaterMat;
      } else if (isWaterMat) {
        if (!mat._waterMat) mat._waterMat = createWaterMaterial(mat, meta.waterStyle || {});
        renderMat = mat._waterMat;
      } else if (meta.hasGantryLights && (lowerName === 'red_light' || lowerName === 'yellow_light' || lowerName === 'green_light')) {
        if (!mat._gantryLightMat) {
          mat._gantryLightMat = new THREE.MeshBasicMaterial({ color: 0x1e2024, toneMapped: false });
        }
        renderMat = mat._gantryLightMat;
        if (lowerName === 'red_light') gantryLights.red = renderMat;
        if (lowerName === 'yellow_light') gantryLights.yellow = renderMat;
        if (lowerName === 'green_light') gantryLights.green = renderMat;
      } else if (
        lowerName.includes('light') ||
        lowerName.includes('emissive') ||
        lowerName === 'turn_signal' ||
        lowerName === 'material.011' ||
        (meta.id === 'gp' && (lowerName === 'material.001' || lowerName === 'windows'))
      ) {
        if (!mat._nightLightMat) {
          const isFlashRed = lowerName.includes('flashing_light_red');
          const isFlashOrange = lowerName.includes('flashing_light_orange') || lowerName === 'turn_signal';
          const isVipGlass = meta.id === 'gp' && lowerName === 'material.001';
          const isVehicleGlass = meta.id === 'gp' && lowerName === 'windows';
          mat._nightLightMat = new THREE.MeshLambertMaterial({
            map: mat.map || null,
            color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
            emissive: new THREE.Color(0x000000),
            emissiveIntensity: 1.0,
            side: mat.side
          });
          const flag = {
            isWhite: lowerName.includes('white') || lowerName === 'headlights',
            isRed: lowerName.includes('red') || lowerName === 'material.011',
            isOrange: lowerName.includes('orange') || lowerName.includes('yellow') || lowerName === 'turn_signal',
            isVipGlass,
            isVehicleGlass,
            isFlashRed,
            isFlashOrange
          };
          nightFixtureMats.set(mat._nightLightMat, flag);
          if (isFlashRed || isFlashOrange) {
            flashingFixtureMats.push({ mat: mat._nightLightMat, isRed: isFlashRed, isOrange: isFlashOrange });
          }
        }
        renderMat = mat._nightLightMat;
        if (lowerName.includes('white_light')) {
          obj.geometry.computeBoundingSphere?.();
          const c = obj.geometry.boundingSphere ? obj.geometry.boundingSphere.center.clone() : new THREE.Vector3();
          c.applyMatrix4(obj.matrixWorld);
          nightLightFixtures.push({
            pos: [c.x, c.y, c.z],
            groundY: Math.max(0, c.y - 14.5),
            isStreetLamp: false
          });
        }
      } else if (lowerName === 'sbarre' && !mat.map) {
        if (!mat._wallStyledMat) {
          const wallTex = getSharedWallTexture('sbarre', maxAniso);
          mat._wallStyledMat = new THREE.MeshStandardMaterial({
            map: wallTex,
            color: 0xe6ecf2,
            roughness: 0.34,
            metalness: 0.52,
            envMapIntensity: 0.88,
            side: mat.side
          });
          mat._wallStyledMat._worldUvKind = 'sbarre';
        }
        renderMat = mat._wallStyledMat;
      } else if (lowerName === 'muro' && !mat.map) {
        if (!mat._wallStyledMat) {
          const muroTex = getSharedWallTexture('muro', maxAniso);
          mat._wallStyledMat = new THREE.MeshLambertMaterial({
            map: muroTex,
            color: 0xdce1e7,
            side: mat.side
          });
          mat._wallStyledMat._worldUvKind = 'muro';
        }
        renderMat = mat._wallStyledMat;
      } else if (lowerName.includes('asfalto') && !mat.map) {
        if (!mat._asphaltStyledMat) {
          const asphaltTex = getSharedWallTexture('asfalto', maxAniso);
          mat._asphaltStyledMat = upgradeToClearcoatFlakeMaterial(
            new THREE.MeshStandardMaterial({
              map: asphaltTex,
              color: 0xa4acb8,
              roughness: 0.78,
              metalness: 0.05,
              envMapIntensity: 0.85,
              side: mat.side
            }),
            {
              clearcoat: 0.06,
              clearcoatRoughness: 0.34,
              flakeConfig: {
                space: 'world',
                flakeScale: 130.0,
                flakeIntensity: 0.08,
                flakeSparkle: 0.0,
                flopStrength: 0.04,
                orangePeel: 0.002,
                isRoadWetCoat: true
              }
            }
          );
          mat._asphaltStyledMat._worldUvKind = 'asfalto';
        }
        renderMat = mat._asphaltStyledMat;
      } else {
        const isGlassOrWater = lowerName.includes('glass') || lowerName.includes('water') || lowerName.includes('hd_04');
        const useAlphaCutout = mat.transparent && Boolean(mat.map) && !isGlassOrWater && (mat.opacity ?? 1) >= 0.92;
        const isSignOverlay = lowerName === 'material.053';
        const isRoadDecal = lowerName.includes('linee') || lowerName.includes('decal');
        const useRoadClearcoat = (kind === 'road' || kind === 'curb') && !isGlassOrWater && !isSignOverlay && !useAlphaCutout && !isRoadDecal;

        const col = mat.color ? mat.color.clone() : new THREE.Color(0xffffff);
        if (lowerName.includes('asfalto')) col.setHex(0x2b2f36);
        else if (lowerName === 'travetti') col.setHex(0x4b5563);

        if (useRoadClearcoat) {
          if (!mat._roadCoatCached) {
            mat._roadCoatCached = upgradeToClearcoatFlakeMaterial(
              new THREE.MeshStandardMaterial({
                map: mat.map || null,
                color: col,
                roughness: kind === 'curb' ? 0.64 : 0.76,
                metalness: 0.06,
                envMapIntensity: 0.86,
                transparent: Boolean(mat.transparent && mat.opacity < 0.99),
                opacity: mat.opacity > 0.02 ? mat.opacity : 1,
                side: mat.side
              }),
              {
                clearcoat: kind === 'curb' ? 0.14 : 0.07,
                clearcoatRoughness: kind === 'curb' ? 0.28 : 0.34,
                flakeConfig: {
                  space: 'world',
                  flakeScale: kind === 'curb' ? 115.0 : 130.0,
                  flakeIntensity: kind === 'curb' ? 0.06 : 0.08,
                  flakeSparkle: 0.0,
                  flopStrength: 0.04,
                  orangePeel: 0.002,
                  isRoadWetCoat: true
                }
              }
            );
          }
          renderMat = mat._roadCoatCached;
        } else {
          // Fast MeshLambertMaterial across static offtrack geometry avoids slow per-pixel PBR/IBL cubemaps!
          if (!mat._lambertCached) {
            mat._lambertCached = new THREE.MeshLambertMaterial({
              map: mat.map || null,
              color: col,
              transparent: useAlphaCutout ? false : Boolean(mat.transparent && mat.opacity < 0.99),
              alphaTest: useAlphaCutout ? 0.35 : 0,
              opacity: mat.opacity > 0.02 ? mat.opacity : 1,
                side: useAlphaCutout ? THREE.DoubleSide : mat.side,
                polygonOffset: isRoadDecal || isSignOverlay,
                polygonOffsetFactor: isSignOverlay ? -3 : -1,
                polygonOffsetUnits: isSignOverlay ? -3 : -1
              });
          }
          renderMat = mat._lambertCached;
        }
        const atlasSpec = atlasSpecs?.[lowerName];
        if (atlasSpec && renderMat && !renderMat._hasNightAtlasGlow) {
          applyNightAtlasGlowShader(renderMat, atlasSpec, atlasUniforms, `${meta.id}_${lowerName}`);
        }
      }

      if (animKind) {
        const animRec = extractAnimatedPropMesh(obj, renderMat, animKind, animatedProps.length);
        if (animRec) {
          animatedProps.push(animRec);
          return;
        }
      }

      // Spatial bucket by (material + map bucketCellSize); keep water unified per material so wave bounce has zero cell seams!
      const cellSize = meta.bucketCellSize ?? 220;
      obj.geometry.computeBoundingSphere?.();
      const center = obj.geometry.boundingSphere ? obj.geometry.boundingSphere.center.clone() : new THREE.Vector3();
      center.applyMatrix4(obj.matrixWorld);
      const cellX = isWaterMat ? 0 : Math.floor(center.x / cellSize);
      const cellZ = isWaterMat ? 0 : Math.floor(center.z / cellSize);
      const bucketKey = `${renderMat.uuid}_${cellX}_${cellZ}`;
      let bucket = renderBuckets.get(bucketKey);
      if (!bucket) {
        const isWallRail = lowerName === 'sbarre';
        const isConcreteWall = lowerName === 'muro';
        const isDenseProp =
          !isWaterMat &&
          kind !== 'road' &&
          kind !== 'curb' &&
          (lowerName.includes('cerchione') ||
            lowerName.includes('tree') ||
            lowerName.includes('tires') ||
            lowerName.includes('foglie') ||
            lowerName.includes('alber'));
        const isDenseBarrier =
          !isWaterMat &&
          kind !== 'road' &&
          kind !== 'curb' &&
          (lowerName === 'travetti' || lowerName === 'sbarre');
        bucket = {
          material: renderMat,
          receiveShadow: kind === 'road' || kind === 'curb' || kind === 'offtrack' || isWallRail || isConcreteWall,
          // Decimate repeating props/rails visually while preserving watertight roads, terrain, buildings & all physics colliders!
          decimateCellWorld: isDenseProp ? 0.15 : isDenseBarrier ? 0.10 : 0,
          entries: []
        };
        renderBuckets.set(bucketKey, bucket);
      }
      const isRoadLampCarrier =
        Array.isArray(meta.roadLights) &&
        meta.roadLights.length > 0 &&
        ((meta.id === 'xszy' && objLower.startsWith('xszy3_13_fangzi')) ||
          (meta.id === 'njxz' && objLower.startsWith('njxz_07')));

      const splitLamp = isRoadLampCarrier
        ? splitLampFixtureGeometry(obj.geometry, obj.matrixWorld, meta.id, meta.roadLights)
        : null;

      if (splitLamp?.lampGeo) {
        if (!renderMat._lampGlowMat) {
          renderMat._lampGlowMat = new THREE.MeshLambertMaterial({
            map: renderMat.map || null,
            color: renderMat.color ? renderMat.color.clone() : new THREE.Color(0xffffff),
            emissive: new THREE.Color(0x000000),
            emissiveIntensity: 1.0,
            side: renderMat.side
          });
          nightFixtureMats.set(renderMat._lampGlowMat, { isWarmLamp: true });
        }
        const lampBucketKey = `${renderMat._lampGlowMat.uuid}_lamp_${cellX}_${cellZ}`;
        let lampBucket = renderBuckets.get(lampBucketKey);
        if (!lampBucket) {
          lampBucket = {
            material: renderMat._lampGlowMat,
            receiveShadow: false,
            decimateCellWorld: 0,
            entries: []
          };
          renderBuckets.set(lampBucketKey, lampBucket);
        }
        lampBucket.entries.push({ geometry: splitLamp.lampGeo, matrixWorld: obj.matrixWorld });
      }

      if (!splitLamp || splitLamp.restGeo) {
        bucket.entries.push({ geometry: splitLamp ? splitLamp.restGeo : obj.geometry, matrixWorld: obj.matrixWorld });
      }
    });

    await yieldIfBg();
    const optimizedTrack = buildMergedVisualGroup(renderBuckets, meta.scale);
    for (const ap of animatedProps) optimizedTrack.add(ap.mesh);
    if (attachToScene) scene.add(optimizedTrack);

    const trackProgress = new TrackProgress(meta.points, {
      laneSpread: meta.laneSpread,
      isPointToPoint: Boolean(meta.isPointToPoint),
      mapConfig: meta
    });

    // Build tangent-filtered invisible boundary guardrails via each map's own config/builder
    let extraWallGeo = null;
    if (typeof meta.buildBoundaryWalls === 'function') {
      extraWallGeo = meta.buildBoundaryWalls(boundaryEntries, trackProgress);
    } else if (meta.autoBoundaryWalls && boundaryEntries.length) {
      extraWallGeo = buildTangentFilteredBoundaryWalls(boundaryEntries, trackProgress, {
        skipEdge: meta.skipBoundaryEdge || null
      });
    }

    await yieldIfBg();
    const surfaceData = mergeGeometriesForBVH(surfaceEntries);
    const wallData = mergeGeometriesForBVH(wallEntries, extraWallGeo ? [extraWallGeo] : []);
    await yieldIfBg();
    const worldData = mergeGeometriesForBVH(worldEntries, extraWallGeo ? [extraWallGeo] : [], WORLD_KIND.WALL);

    await yieldIfBg();
    const waterData = waterEntries.length ? mergeGeometriesForBVH(waterEntries) : null;
    const waterRaycaster = new THREE.Raycaster();
    waterRaycaster.firstHitOnly = true;
    const _waterOrigin = new THREE.Vector3();
    const _waterDown = new THREE.Vector3(0, -1, 0);
    const _waterHits = [];
    // Water surface Y directly below (x, yAbove, z), or null when not over water
    function sampleWater(x, yAbove, z) {
      if (!waterData) return null;
      _waterOrigin.set(x, yAbove, z);
      waterRaycaster.set(_waterOrigin, _waterDown);
      waterRaycaster.near = 0;
      waterRaycaster.far = 12;
      _waterHits.length = 0;
      waterRaycaster.intersectObject(waterData.mesh, false, _waterHits);
      return _waterHits.length ? _waterHits[0].point.y : null;
    }

    const roofRaycaster = new THREE.Raycaster();
    roofRaycaster.firstHitOnly = true;
    const _roofUp = new THREE.Vector3(0, 1, 0);
    const _roofHits = [];
    // Nearest water ceiling or elevated road/bridge roof directly ABOVE (x, yPos, z)
    function sampleRoof(x, yPos, z) {
      let bestY = Infinity;
      let isWater = false;
      _waterOrigin.set(x, yPos, z);
      if (waterData) {
        roofRaycaster.set(_waterOrigin, _roofUp);
        roofRaycaster.near = 0.15;
        roofRaycaster.far = 80;
        _roofHits.length = 0;
        roofRaycaster.intersectObject(waterData.mesh, false, _roofHits);
        if (_roofHits.length && _roofHits[0].point.y < bestY) {
          bestY = _roofHits[0].point.y;
          isWater = true;
        }
      }
      if (surfaceData) {
        roofRaycaster.set(_waterOrigin, _roofUp);
        roofRaycaster.near = 0.55;
        roofRaycaster.far = 36;
        _roofHits.length = 0;
        roofRaycaster.intersectObject(surfaceData.mesh, false, _roofHits);
        if (_roofHits.length && _roofHits[0].point.y < bestY) {
          bestY = _roofHits[0].point.y;
          isWater = false;
        }
      }
      return bestY < Infinity ? { y: bestY, isWater } : null;
    }

    // Bake 288x288 2D Water Depth + Surface Height + Shoreline Corner Distance Map ONCE at map load time:
    // R = depth/16m (Beer-Lambert absorption), G = dilated waterY (Rain), B = cornerDist/18m (Corner Surf Foam), A = hasWater
    let waterInfoTex = null;
    let waterInfoBounds = null;
    let waterInfoYRange = null;
    if (waterData) {
      waterData.mesh.geometry.computeBoundingBox();
      const wb = waterData.mesh.geometry.boundingBox;
      const minX = wb.min.x - 4;
      const minZ = wb.min.z - 4;
      const spanX = Math.max(20, (wb.max.x + 4) - minX);
      const spanZ = Math.max(20, (wb.max.z + 4) - minZ);
      const maxWaterY = wb.max.y;
      const minWaterY = wb.min.y - 1.0;
      const waterYSpan = Math.max(2.0, (wb.max.y + 1.0) - minWaterY);
      const maxRaySpan = Math.max(20, (wb.max.y - wb.min.y) + 18);

      const DRES = 144;
      const cellCount = DRES * DRES;
      const depthBytes = new Uint8Array(cellCount * 4);
      const hasWaterFlag = new Uint8Array(cellCount);
      const cornerDistGrid = new Float32Array(cellCount);
      const dRay = new THREE.Raycaster();
      dRay.firstHitOnly = true;
      const dOrigin = new THREE.Vector3();
      const dDir = new THREE.Vector3(0, -1, 0);
      const dHits = [];

      for (let iz = 0; iz < DRES; iz++) {
        const wz = minZ + ((iz + 0.5) / DRES) * spanZ;
        for (let ix = 0; ix < DRES; ix++) {
          const wx = minX + ((ix + 0.5) / DRES) * spanX;
          const cIdx = iz * DRES + ix;
          let depthVal = 0.0;
          let qWaterY = 0;
          let alphaByte = 0;

          dOrigin.set(wx, maxWaterY + 2.0, wz);
          dRay.set(dOrigin, dDir);
          dRay.near = 0;
          dRay.far = maxRaySpan;
          dHits.length = 0;
          dRay.intersectObject(waterData.mesh, false, dHits);

          if (dHits.length) {
            alphaByte = 255;
            hasWaterFlag[cIdx] = 1;
            const wy = dHits[0].point.y;
            qWaterY = Math.round(THREE.MathUtils.clamp((wy - minWaterY) / waterYSpan, 0, 1) * 255);
            let seabedY = wy - 12.0;

            dOrigin.set(wx, wy + 0.55, wz);
            dRay.set(dOrigin, dDir);
            dRay.far = 19.0;
            dHits.length = 0;
            dRay.intersectObject(surfaceData.mesh, false, dHits);
            if (dHits.length) seabedY = Math.max(seabedY, dHits[0].point.y);

            if (wy - seabedY > 0.28) {
              dOrigin.set(wx, wy + 0.55, wz);
              dRay.set(dOrigin, dDir);
              dRay.far = 12.0;
              dHits.length = 0;
              dRay.intersectObject(worldData.mesh, false, dHits);
              if (dHits.length) seabedY = Math.max(seabedY, dHits[0].point.y);
            }

            depthVal = THREE.MathUtils.clamp(wy - seabedY, 0.0, 16.0);
          }

          // Mark dry cells or ultra-shallow edge shelves (depth < 0.28m) as shoreline/corner seeds (dist = 0)
          const isShoreSeed = alphaByte === 0 || depthVal < 0.28;
          cornerDistGrid[cIdx] = isShoreSeed ? 0 : 9999.0;

          const pIdx = cIdx * 4;
          const qDepth = Math.round((depthVal / 16.0) * 255);
          depthBytes[pIdx] = qDepth;
          depthBytes[pIdx + 1] = qWaterY;
          depthBytes[pIdx + 2] = 0;
          depthBytes[pIdx + 3] = alphaByte;
        }
      }

      // 2-pass Chamfer Euclidean Distance Transform (exact smooth meter distance to EVERY beach, curb, rock & corner!)
      const cellSizeX = spanX / DRES;
      const cellSizeZ = spanZ / DRES;
      const dOrthoX = cellSizeX;
      const dOrthoZ = cellSizeZ;
      const dDiag = Math.hypot(cellSizeX, cellSizeZ);
      for (let iz = 0; iz < DRES; iz++) {
        for (let ix = 0; ix < DRES; ix++) {
          const i = iz * DRES + ix;
          let d = cornerDistGrid[i];
          if (d === 0) continue;
          if (ix > 0) d = Math.min(d, cornerDistGrid[i - 1] + dOrthoX);
          if (iz > 0) {
            d = Math.min(d, cornerDistGrid[i - DRES] + dOrthoZ);
            if (ix > 0) d = Math.min(d, cornerDistGrid[i - DRES - 1] + dDiag);
            if (ix + 1 < DRES) d = Math.min(d, cornerDistGrid[i - DRES + 1] + dDiag);
          }
          cornerDistGrid[i] = d;
        }
      }
      for (let iz = DRES - 1; iz >= 0; iz--) {
        for (let ix = DRES - 1; ix >= 0; ix--) {
          const i = iz * DRES + ix;
          let d = cornerDistGrid[i];
          if (d === 0) continue;
          if (ix + 1 < DRES) d = Math.min(d, cornerDistGrid[i + 1] + dOrthoX);
          if (iz + 1 < DRES) {
            d = Math.min(d, cornerDistGrid[i + DRES] + dOrthoZ);
            if (ix + 1 < DRES) d = Math.min(d, cornerDistGrid[i + DRES + 1] + dDiag);
            if (ix > 0) d = Math.min(d, cornerDistGrid[i + DRES - 1] + dDiag);
          }
          cornerDistGrid[i] = d;
        }
      }
      for (let i = 0; i < cellCount; i++) {
        depthBytes[i * 4 + 2] = Math.round(THREE.MathUtils.clamp(cornerDistGrid[i] / 18.0, 0, 1) * 255);
      }

      // Dilate G (water surface Y) into neighboring dry cells so LinearFilter never interpolates G toward 0 at shore edges
      let curMask = hasWaterFlag;
      for (let pass = 0; pass < 3; pass++) {
        const nextMask = new Uint8Array(curMask);
        for (let iz = 0; iz < DRES; iz++) {
          for (let ix = 0; ix < DRES; ix++) {
            const cIdx = iz * DRES + ix;
            if (curMask[cIdx]) continue;
            let srcG = -1;
            if (ix > 0 && curMask[cIdx - 1]) srcG = depthBytes[(cIdx - 1) * 4 + 1];
            else if (ix + 1 < DRES && curMask[cIdx + 1]) srcG = depthBytes[(cIdx + 1) * 4 + 1];
            else if (iz > 0 && curMask[cIdx - DRES]) srcG = depthBytes[(cIdx - DRES) * 4 + 1];
            else if (iz + 1 < DRES && curMask[cIdx + DRES]) srcG = depthBytes[(cIdx + DRES) * 4 + 1];
            if (srcG >= 0) {
              depthBytes[cIdx * 4 + 1] = srcG;
              nextMask[cIdx] = 1;
            }
          }
        }
        curMask = nextMask;
      }

      const depthTex = new THREE.DataTexture(depthBytes, DRES, DRES, THREE.RGBAFormat);
      depthTex.minFilter = THREE.LinearFilter;
      depthTex.magFilter = THREE.LinearFilter;
      depthTex.wrapS = THREE.ClampToEdgeWrapping;
      depthTex.wrapT = THREE.ClampToEdgeWrapping;
      depthTex.needsUpdate = true;

      const boundsVec = new THREE.Vector4(minX, minZ, 1 / spanX, 1 / spanZ);
      waterInfoTex = depthTex;
      waterInfoBounds = boundsVec;
      waterInfoYRange = new THREE.Vector2(minWaterY, waterYSpan);
      for (const bucket of renderBuckets.values()) {
        if (bucket.material?._isWater && bucket.material.uniforms?.uDepthMap) {
          bucket.material.uniforms.uDepthMap.value = depthTex;
          bucket.material.uniforms.uHasDepthMap.value = 1.0;
          bucket.material.uniforms.uDepthBounds.value.copy(boundsVec);
        }
      }
    }

    const raycaster = new THREE.Raycaster();
    raycaster.firstHitOnly = true;
    const downVec = new THREE.Vector3(0, -1, 0);
    const rayOrigin = new THREE.Vector3();
    const _groundHits = [];
    const _wallHits = [];
    const _worldHits = [];

    function sampleGround(x, yAbove, z) {
      rayOrigin.set(x, yAbove, z);
      raycaster.set(rayOrigin, downVec);
      raycaster.near = 0;
      raycaster.far = 30;
      _groundHits.length = 0;
      raycaster.intersectObject(surfaceData.mesh, false, _groundHits);
      if (!_groundHits.length) return null;
      const h = _groundHits[0];
      const tag = surfaceData.surfaceTags[h.faceIndex] ?? SURFACE.ROAD;
      return { y: h.point.y, normal: h.face.normal, surface: tag };
    }

    function probeWall(origin, dir, maxDist) {
      raycaster.set(origin, dir);
      raycaster.near = 0;
      raycaster.far = maxDist;
      _wallHits.length = 0;
      raycaster.intersectObject(wallData.mesh, false, _wallHits);
      if (!_wallHits.length) return null;
      return _wallHits[0];
    }

    function probeWorld(origin, dir, maxDist, nearDist = 0) {
      raycaster.set(origin, dir);
      raycaster.near = nearDist;
      raycaster.far = maxDist;
      _worldHits.length = 0;
      raycaster.intersectObject(worldData.mesh, false, _worldHits);
      if (!_worldHits.length) return null;
      const h = _worldHits[0];
      return {
        distance: h.distance,
        point: h.point,
        face: h.face,
        kind: worldData.surfaceTags[h.faceIndex] ?? WORLD_KIND.WALL
      };
    }

    const camRaycaster = new THREE.Raycaster();
    camRaycaster.firstHitOnly = true;
    const _camOrigin = new THREE.Vector3();
    const _camVec = new THREE.Vector3();
    const _camMeshes = [wallData.mesh];
    const _camHits = [];

    function resolveCameraPos(focusPos, desiredPos) {
      // CameraRig passes focusPos already raised to roof/head height (~car.y + 1.05m)
      _camOrigin.copy(focusPos);
      _camVec.subVectors(desiredPos, _camOrigin);
      const fullDist = _camVec.length();
      if (fullDist < 1.2) return desiredPos;
      _camVec.divideScalar(fullDist);

      camRaycaster.set(_camOrigin, _camVec);
      camRaycaster.near = 0.85;
      camRaycaster.far = fullDist;
      _camHits.length = 0;
      camRaycaster.intersectObjects(_camMeshes, false, _camHits);
      if (_camHits.length && _camHits[0].distance < fullDist - 0.30) {
        const safeDist = Math.max(1.85, _camHits[0].distance - 0.45);
        desiredPos.copy(_camOrigin).addScaledVector(_camVec, safeDist);
      }
      return desiredPos;
    }

    function setGantryLights(stage, go = false) {
      atlasUniforms.uGantryState.value = go ? 3 : (stage >= 3 ? 2 : stage >= 1 ? 1 : 0);
      if (!meta.hasGantryLights) return;
      const offColor = 0x1c1e24;
      if (gantryLights.red) gantryLights.red.color.setHex(!go && stage >= 1 && stage <= 2 ? 0xff1e1e : offColor);
      if (gantryLights.yellow) gantryLights.yellow.color.setHex(!go && stage >= 3 ? 0xffc400 : offColor);
      if (gantryLights.green) gantryLights.green.color.setHex(go ? 0x18f048 : offColor);
    }

    setGantryLights(0, true);
    const nightLightsGroup = buildNightRoadLightGroup(nightLightFixtures, sampleGround);
    optimizedTrack.add(nightLightsGroup);

    let lastNightMode = null;
    function setNightMode(enabled = false) {
      const isNight = Boolean(enabled);
      if (lastNightMode === isNight) return;
      lastNightMode = isNight;
      nightLightsGroup.visible = isNight;
      atlasUniforms.uNightMix.value = isNight ? 1.0 : 0.0;
      for (const [lMat, kind] of nightFixtureMats.entries()) {
        if (!isNight) {
          lMat.emissive.setHex(0x000000);
          lMat.emissiveIntensity = 1.0;
        } else if (kind.isVipGlass) {
          lMat.emissive.setHex(0xffd482);
          lMat.emissiveIntensity = 0.72;
        } else if (kind.isVehicleGlass) {
          lMat.emissive.setHex(0x16243a);
          lMat.emissiveIntensity = 0.52;
        } else if (kind.isRed) {
          lMat.emissive.setHex(0xff2424);
          lMat.emissiveIntensity = 2.0;
        } else if (kind.isOrange) {
          lMat.emissive.setHex(0xff9a1a);
          lMat.emissiveIntensity = 2.0;
        } else if (kind.isWarmLamp) {
          lMat.emissive.setHex(0xffcf6a);
          lMat.emissiveIntensity = 3.2;
        } else {
          lMat.emissive.setHex(0xfff4d4);
          lMat.emissiveIntensity = 2.8;
        }
      }
    }

    function updateEffects(timeSec = 0) {
      atlasUniforms.uMapTime.value = timeSec;
      if (flashingFixtureMats.length) {
        const isNight = atlasUniforms.uNightMix.value > 0.5;
        const p1 = (Math.sin(timeSec * 8.5) > 0.0) ? 1.0 : 0.08;
        const p2 = (Math.sin(timeSec * 8.5 + Math.PI) > 0.0) ? 1.0 : 0.08;
        const scale = isNight ? 2.4 : 1.15;
        for (const f of flashingFixtureMats) {
          if (f.isRed) {
            f.mat.emissive.setHex(0xff1e1e);
            f.mat.emissiveIntensity = p1 * scale;
          } else {
            f.mat.emissive.setHex(0xff9414);
            f.mat.emissiveIntensity = p2 * scale;
          }
        }
      }
      for (let i = 0; i < animatedProps.length; i++) {
        const ap = animatedProps[i];
        const m = ap.mesh;
        const bp = ap.basePos;
        const ph = ap.phase;
        if (ap.kind === 'windmill') {
          m.rotation.z = timeSec * 0.85;
        } else if (ap.kind === 'bird') {
          const ang = timeSec * 0.55 + ph;
          m.position.set(
            bp.x + Math.cos(ang) * 5.2,
            bp.y + Math.sin(timeSec * 1.6 + ph) * 0.9,
            bp.z + Math.sin(ang) * 5.2
          );
          m.rotation.y = -ang;
          m.rotation.z = Math.sin(timeSec * 3.8 + ph) * 0.14;
        } else if (ap.kind === 'fish' || ap.kind === 'duck') {
          const ang = timeSec * 0.36 + ph;
          const r = ap.kind === 'duck' ? 4.2 : 3.5;
          m.position.set(
            bp.x + Math.cos(ang) * r,
            bp.y + Math.sin(timeSec * 1.9 + ph) * 0.22,
            bp.z + Math.sin(ang * 2.0) * (r * 0.55)
          );
          m.rotation.y = Math.atan2(-Math.sin(ang) * r, Math.cos(ang * 2.0) * r * 1.1);
        } else if (ap.kind === 'train') {
          const dirLen = ap.spanX > ap.spanZ ? [1, 0] : [0, 1];
          const offset = Math.sin(timeSec * 0.35 + ph) * 8.5;
          m.position.set(bp.x + dirLen[0] * offset, bp.y + Math.abs(Math.sin(timeSec * 4.0 + ph)) * 0.08, bp.z + dirLen[1] * offset);
        }
      }
    }

    if (typeof meta.decorateTrack === 'function') {
      meta.decorateTrack(optimizedTrack);
    }

    const trackObj = {
      id: meta.id,
      meta,
      progress: trackProgress,
      root: optimizedTrack,
      sampleGround,
      probeWall,
      probeWorld,
      resolveCameraPos,
      setGantryLights,
      setNightMode,
      updateEffects,
      hasWater: Boolean(waterData),
      sampleWater,
      sampleRoof,
      waterInfoTex,
      waterInfoBounds,
      waterInfoYRange,
      updateWater: updateWaterClock
    };
    loadedTracksCache.set(meta.id, trackObj);
    return trackObj;
  })();

  pendingTracksCache.set(meta.id, buildPromise);
  try {
    const trackObj = await buildPromise;
    if (attachToScene && !trackObj.root.parent) scene.add(trackObj.root);
    return trackObj;
  } finally {
    pendingTracksCache.delete(meta.id);
  }
}
