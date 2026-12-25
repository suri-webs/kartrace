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

export function buildOutdoorEnvironment(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();

  const skyGeo = new THREE.SphereGeometry(50, 20, 12);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vDir;
      void main() {
        float h = clamp(vDir.y, -0.2, 1.0);
        vec3 zenith = vec3(0.14, 0.40, 0.82);
        vec3 midSky = vec3(0.42, 0.66, 0.92);
        vec3 horizon = vec3(0.88, 0.93, 0.98);
        vec3 ground = vec3(0.22, 0.28, 0.18);
        vec3 col = h >= 0.0
          ? mix(horizon, mix(midSky, zenith, pow(h, 0.7)), pow(h, 0.42))
          : mix(horizon * 0.75, ground, pow(-h, 0.45));
        vec3 sunDir = normalize(vec3(0.48, 0.62, 0.36));
        float sunAmt = pow(max(dot(vDir, sunDir), 0.0), 64.0);
        float sunHalo = pow(max(dot(vDir, sunDir), 0.0), 6.0);
        col += vec3(1.0, 0.90, 0.72) * sunHalo * 0.24;
        col += vec3(1.0, 0.95, 0.82) * sunAmt * 2.8;
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  envScene.add(new THREE.Mesh(skyGeo, skyMat));
  const rt = pmrem.fromScene(envScene, 0.04);
  skyGeo.dispose();
  skyMat.dispose();
  pmrem.dispose();
  return rt.texture;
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
    const gantryLights = { red: null, yellow: null, green: null };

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

      if (matchesAny(lowerName, meta.hideMatPatterns)) {
        obj.visible = false;
        return;
      }

      const kind = classifyTrackObject(obj.name || '', matName, meta);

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

      if (isWaterMat) {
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
      } else if (lowerName.includes('light') || lowerName.includes('emissive')) {
        mat.emissiveIntensity = 1.4;
        if (mat.envMapIntensity !== undefined) mat.envMapIntensity = 0.1;
      } else if (lowerName === 'sbarre' && !mat.map) {
        if (!mat._wallStyledMat) {
          const wallTex = getSharedWallTexture('sbarre', maxAniso);
          mat._wallStyledMat = new THREE.MeshStandardMaterial({
            map: wallTex,
            color: 0xe6ecf2,
            roughness: 0.36,
            metalness: 0.40,
            envMapIntensity: 0.85,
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
          mat._asphaltStyledMat = new THREE.MeshLambertMaterial({
            map: asphaltTex,
            color: 0xa4acb8,
            side: mat.side
          });
          mat._asphaltStyledMat._worldUvKind = 'asfalto';
        }
        renderMat = mat._asphaltStyledMat;
      } else {
        // Fast MeshLambertMaterial across static track geometry avoids slow per-pixel PBR/IBL cubemaps!
        if (!mat._lambertCached) {
          const isGlassOrWater = lowerName.includes('glass') || lowerName.includes('water') || lowerName.includes('hd_04');
          const useAlphaCutout = mat.transparent && Boolean(mat.map) && !isGlassOrWater && (mat.opacity ?? 1) >= 0.92;

          const col = mat.color ? mat.color.clone() : new THREE.Color(0xffffff);
          if (lowerName.includes('asfalto')) col.setHex(0x2b2f36);
          else if (lowerName === 'travetti') col.setHex(0x4b5563);

          const isSignOverlay = lowerName === 'material.053';
          mat._lambertCached = new THREE.MeshLambertMaterial({
            map: mat.map || null,
            color: col,
            transparent: useAlphaCutout ? false : Boolean(mat.transparent && mat.opacity < 0.99),
            alphaTest: useAlphaCutout ? 0.35 : 0,
            opacity: mat.opacity > 0.02 ? mat.opacity : 1,
            side: useAlphaCutout ? THREE.DoubleSide : mat.side,
            polygonOffset: lowerName.includes('linee') || lowerName.includes('decal') || isSignOverlay,
            polygonOffsetFactor: isSignOverlay ? -3 : -1,
            polygonOffsetUnits: isSignOverlay ? -3 : -1
          });
        }
        renderMat = mat._lambertCached;
      }

      // Spatial bucket by (material + map bucketCellSize); keep water unified per material so wave bounce has zero cell seams!
      const cellSize = meta.bucketCellSize ?? 115;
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
          (lowerName.includes('cerchione') ||
            lowerName.includes('tree'));
        bucket = {
          material: renderMat,
          receiveShadow: kind === 'road' || kind === 'curb' || kind === 'offtrack' || isWallRail || isConcreteWall,
          // Preserve watertight continuous geometry on ALL roads, hills, cliffs, buildings, walls & water (no 20cm seam cracks!)
          decimateCellWorld: isDenseProp ? 0.14 : 0,
          entries: []
        };
        renderBuckets.set(bucketKey, bucket);
      }
      bucket.entries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld });
    });

    const optimizedTrack = buildMergedVisualGroup(renderBuckets, meta.scale);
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

    const surfaceData = mergeGeometriesForBVH(surfaceEntries);
    const wallData = mergeGeometriesForBVH(wallEntries, extraWallGeo ? [extraWallGeo] : []);
    const worldData = mergeGeometriesForBVH(worldEntries, extraWallGeo ? [extraWallGeo] : [], WORLD_KIND.WALL);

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

      const DRES = 192;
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

            dOrigin.set(wx, wy + 0.55, wz);
            dRay.set(dOrigin, dDir);
            dRay.far = 12.0;
            dHits.length = 0;
            dRay.intersectObject(worldData.mesh, false, dHits);
            if (dHits.length) seabedY = Math.max(seabedY, dHits[0].point.y);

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

    function resolveCameraPos(carPos, desiredPos) {
      _camOrigin.set(carPos.x, carPos.y + 0.92, carPos.z);
      _camVec.subVectors(desiredPos, _camOrigin);
      const fullDist = _camVec.length();
      if (fullDist < 1.2) return desiredPos;
      _camVec.divideScalar(fullDist);

      camRaycaster.set(_camOrigin, _camVec);
      camRaycaster.near = 0.6;
      camRaycaster.far = fullDist;
      _camHits.length = 0;
      camRaycaster.intersectObjects(_camMeshes, false, _camHits);
      if (_camHits.length && _camHits[0].distance < fullDist - 0.15) {
        const safeDist = Math.max(1.15, _camHits[0].distance - 0.38);
        desiredPos.copy(_camOrigin).addScaledVector(_camVec, safeDist);
      }
      return desiredPos;
    }

    function setGantryLights(stage, go = false) {
      if (!meta.hasGantryLights) return;
      const offColor = 0x1c1e24;
      if (gantryLights.red) gantryLights.red.color.setHex(!go && stage >= 1 && stage <= 2 ? 0xff1e1e : offColor);
      if (gantryLights.yellow) gantryLights.yellow.color.setHex(!go && stage >= 3 ? 0xffc400 : offColor);
      if (gantryLights.green) gantryLights.green.color.setHex(go ? 0x18f048 : offColor);
    }

    setGantryLights(0, true);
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
