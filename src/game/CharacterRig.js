import * as THREE from 'three';
import { decimateGeometry, mergeIndexedGeometries } from './GeometryOptimizer.js';

const _invRoot = new THREE.Matrix4();
const _vtx = new THREE.Vector3();
const _restQuat = new THREE.Quaternion();
const _invShiftScale = new THREE.Vector3();
const _shiftQParent = new THREE.Quaternion();
const _shiftQRoot = new THREE.Quaternion();
const _shiftWDir = new THREE.Vector3();

const _chainStack = [];

/**
 * Updates matrixWorld ONLY along root -> ... -> target ancestor path (avoids full 200-node tree updates per bone bend).
 */
export function updateChainToRoot(root, target) {
  if (!target) return;
  let cur = target;
  let len = 0;
  while (cur) {
    _chainStack[len++] = cur;
    if (cur === root) break;
    cur = cur.parent;
  }
  for (let i = len - 1; i >= 0; i--) {
    const node = _chainStack[i];
    if (node.matrixAutoUpdate) node.updateMatrix();
    if (node.parent) {
      node.matrixWorld.multiplyMatrices(node.parent.matrixWorld, node.matrix);
    } else {
      node.matrixWorld.copy(node.matrix);
    }
  }
}

/**
 * Translates a bone by meters in character space (scaled cleanly into parent bone local coordinates).
 */
function shiftBoneInCharSpace(root, bone, charDir, charHeightMeters, deltaMeters) {
  if (!bone || !bone.parent || Math.abs(deltaMeters) < 1e-5) return;
  updateChainToRoot(root, bone.parent);
  root.getWorldQuaternion(_shiftQRoot);
  bone.parent.getWorldQuaternion(_shiftQParent);
  bone.parent.getWorldScale(_invShiftScale);
  const scaleY = Math.max(1e-4, _invShiftScale.y);
  _shiftWDir.copy(charDir).applyQuaternion(_shiftQRoot).normalize();
  _shiftWDir.applyQuaternion(_shiftQParent.invert()).normalize();
  bone.position.addScaledVector(_shiftWDir, deltaMeters / scaleY);
}
const _charRight = new THREE.Vector3(1, 0, 0);
const _charUp = new THREE.Vector3(0, 1, 0);
const _charFwd = new THREE.Vector3(0, 0, 1);

function smoothstep(edge0, edge1, x) {
  const span = edge1 - edge0;
  const safeSpan = Math.abs(span) < 1e-6 ? (span < 0 ? -1e-6 : 1e-6) : span;
  const t = Math.max(0, Math.min(1, (x - edge0) / safeSpan));
  return t * t * (3 - 2 * t);
}

/**
 * Builds a complete Three.js Skeleton + SkinnedMesh for an unrigged static GLB
 * normalized to height=1.0, feet at y=0, centered at x=0, facing +Z.
 */
export function buildSyntheticBikiniGirlRig(sourceRoot) {
  sourceRoot.updateMatrixWorld(true);
  const srcRootInv = new THREE.Matrix4().copy(sourceRoot.matrixWorld).invert();

  let srcMesh = null;
  sourceRoot.traverse((c) => {
    if (!srcMesh && c.isMesh && c.geometry) srcMesh = c;
  });
  if (!srcMesh) return null;

  const bakedGeom = srcMesh.geometry.clone();
  const relMat = new THREE.Matrix4().multiplyMatrices(srcRootInv, srcMesh.matrixWorld);
  bakedGeom.applyMatrix4(relMat);
  bakedGeom.computeBoundingBox();

  const box = bakedGeom.boundingBox;
  const h = Math.max(1e-4, box.max.y - box.min.y);
  // Shift slightly in X so torso/hips midline (observed around -0.011 in raw bounds) centers near 0
  const posAttr = bakedGeom.attributes.position;
  let torsoSumX = 0;
  let torsoCnt = 0;
  for (let i = 0; i < posAttr.count; i++) {
    const ny = (posAttr.getY(i) - box.min.y) / h;
    if (ny > 0.35 && ny < 0.72) {
      const vx = posAttr.getX(i) / h;
      if (Math.abs(vx) < 0.085) {
        torsoSumX += vx;
        torsoCnt++;
      }
    }
  }
  const centerX = torsoCnt > 0 ? torsoSumX / torsoCnt : (box.min.x + box.max.x) * 0.5 / h;
  const centerZ = (box.min.z + box.max.z) * 0.5 / h;

  const normMat = new THREE.Matrix4()
    .makeTranslation(-centerX, -box.min.y / h, -centerZ * 0.35)
    .multiply(new THREE.Matrix4().makeScale(1 / h, 1 / h, 1 / h));
  bakedGeom.applyMatrix4(normMat);
  bakedGeom.computeVertexNormals();

  // Create normalized anatomical skeleton matching RacerGirl bone keys
  const hips = new THREE.Bone(); hips.name = 'syn_hips'; hips.position.set(0, 0.48, 0);
  const spine = new THREE.Bone(); spine.name = 'syn_spine'; spine.position.set(0, 0.09, 0);
  const spine2 = new THREE.Bone(); spine2.name = 'syn_spine2'; spine2.position.set(0, 0.14, 0);
  const neck = new THREE.Bone(); neck.name = 'syn_neck'; neck.position.set(0, 0.11, 0);
  const head = new THREE.Bone(); head.name = 'syn_head'; head.position.set(0, 0.05, 0);

  hips.add(spine);
  spine.add(spine2);
  spine2.add(neck);
  neck.add(head);

  // Soft-body chest bones under spine2 (world y ~ 0.725, z ~ +0.062)
  const lChest = new THREE.Bone(); lChest.name = 'syn_lChest'; lChest.position.set(0.036, 0.015, 0.062);
  const rChest = new THREE.Bone(); rChest.name = 'syn_rChest'; rChest.position.set(-0.036, 0.015, 0.062);
  spine2.add(lChest, rChest);

  // Soft-body glute bones under hips (world y ~ 0.47, z ~ -0.042)
  const lGlute = new THREE.Bone(); lGlute.name = 'syn_lGlute'; lGlute.position.set(0.040, -0.010, -0.042);
  const rGlute = new THREE.Bone(); rGlute.name = 'syn_rGlute'; rGlute.position.set(-0.040, -0.010, -0.042);
  hips.add(lGlute, rGlute);

  // Arms under spine2 (hanging down in rest bind pose)
  const lUpperArm = new THREE.Bone(); lUpperArm.name = 'syn_lUpperArm'; lUpperArm.position.set(0.086, 0.10, 0);
  const lForearm = new THREE.Bone(); lForearm.name = 'syn_lForearm'; lForearm.position.set(0.008, -0.15, 0);
  lUpperArm.add(lForearm);

  const rUpperArm = new THREE.Bone(); rUpperArm.name = 'syn_rUpperArm'; rUpperArm.position.set(-0.086, 0.10, 0);
  const rForearm = new THREE.Bone(); rForearm.name = 'syn_rForearm'; rForearm.position.set(-0.008, -0.15, 0);
  rUpperArm.add(rForearm);
  spine2.add(lUpperArm, rUpperArm);

  // Legs under hips
  const lThigh = new THREE.Bone(); lThigh.name = 'syn_lThigh'; lThigh.position.set(0.038, -0.01, 0);
  const lCalf = new THREE.Bone(); lCalf.name = 'syn_lCalf'; lCalf.position.set(0, -0.21, 0);
  lThigh.add(lCalf);

  const rThigh = new THREE.Bone(); rThigh.name = 'syn_rThigh'; rThigh.position.set(-0.038, -0.01, 0);
  const rCalf = new THREE.Bone(); rCalf.name = 'syn_rCalf'; rCalf.position.set(0, -0.21, 0);
  rThigh.add(rCalf);
  hips.add(lThigh, rThigh);

  const boneList = [
    hips,       // 0
    spine,      // 1
    spine2,     // 2
    head,       // 3
    lUpperArm,  // 4
    lForearm,   // 5
    rUpperArm,  // 6
    rForearm,   // 7
    lThigh,     // 8
    lCalf,      // 9
    rThigh,     // 10
    rCalf,      // 11
    lChest,     // 12
    rChest,     // 13
    lGlute,     // 14
    rGlute,     // 15
    neck        // 16
  ];

  // Assign smooth vertex skinning weights
  const vCount = posAttr.count;
  const skinIndices = new Uint16Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);

  for (let i = 0; i < vCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);

    const wMap = {};
    const addW = (bIdx, val) => {
      if (val > 0.001) wMap[bIdx] = (wMap[bIdx] || 0) + val;
    };

    // Determine if vertex belongs to hanging arm zone (lateral exterior, mid-torso to shoulder height)
    const armMaskY = smoothstep(0.45, 0.50, y) * (1 - smoothstep(0.82, 0.87, y));
    const armMaskX = smoothstep(0.060, 0.084, Math.abs(x));
    const isArm = armMaskY * armMaskX;
    const bodyWeight = 1 - isArm;

    if (isArm > 0.001) {
      const upperSide = x >= 0 ? 4 : 6;
      const foreSide = x >= 0 ? 5 : 7;
      const elbowMix = 1 - smoothstep(0.62, 0.70, y); // 1 below elbow, 0 above elbow
      addW(upperSide, isArm * (1 - elbowMix));
      addW(foreSide, isArm * elbowMix);
    }

    if (bodyWeight > 0.001) {
      if (y < 0.48) {
        // Legs & Glutes
        const sideL = smoothstep(-0.012, 0.012, x);
        const sideR = 1 - sideL;
        const hipBlend = smoothstep(0.42, 0.49, y);
        const legWeight = bodyWeight * (1 - hipBlend * 0.55);
        const calfMix = 1 - smoothstep(0.24, 0.30, y);

        addW(8, legWeight * sideL * (1 - calfMix));
        addW(9, legWeight * sideL * calfMix);
        addW(10, legWeight * sideR * (1 - calfMix));
        addW(11, legWeight * sideR * calfMix);
        addW(0, bodyWeight * hipBlend * 0.55);
      } else {
        // Pelvis -> Waist -> Chest/Shoulders -> Head
        const wHips = 1 - smoothstep(0.52, 0.60, y);
        const wSpine = smoothstep(0.50, 0.57, y) * (1 - smoothstep(0.66, 0.73, y));
        const wSpine2 = smoothstep(0.64, 0.71, y) * (1 - smoothstep(0.82, 0.87, y));
        const wNeck = smoothstep(0.80, 0.84, y) * (1 - smoothstep(0.86, 0.90, y));
        const wHead = smoothstep(0.84, 0.88, y);

        addW(0, bodyWeight * wHips);
        addW(1, bodyWeight * wSpine);
        addW(2, bodyWeight * wSpine2);
        addW(16, bodyWeight * wNeck);
        addW(3, bodyWeight * wHead);
      }

      // Soft-body Chest overlay (left & right front upper torso)
      if (y > 0.63 && y < 0.80 && z > 0.015) {
        const dxL = x - 0.036;
        const dxR = x + 0.036;
        const dy = y - 0.72;
        const dz = Math.max(0, z - 0.018);
        const fallL = Math.exp(-(dxL * dxL / 0.0018 + dy * dy / 0.0022)) * smoothstep(0.015, 0.055, z);
        const fallR = Math.exp(-(dxR * dxR / 0.0018 + dy * dy / 0.0022)) * smoothstep(0.015, 0.055, z);
        const cW = Math.min(0.82, (fallL + fallR) * 0.85 * Math.min(1, dz * 25));
        if (cW > 0.01) {
          // Scale down existing weights to blend smoothly with breast soft-body bone
          const keep = 1 - cW;
          for (const k of Object.keys(wMap)) wMap[k] *= keep;
          addW(12, fallL >= fallR ? cW : cW * (fallL / Math.max(1e-5, fallL + fallR)));
          addW(13, fallR > fallL ? cW : cW * (fallR / Math.max(1e-5, fallL + fallR)));
        }
      }

      // Soft-body Glute overlay (left & right rear hips)
      if (y > 0.39 && y < 0.56 && z < 0.005) {
        const dxL = x - 0.040;
        const dxR = x + 0.040;
        const dy = y - 0.47;
        const fallL = Math.exp(-(dxL * dxL / 0.0024 + dy * dy / 0.0028)) * smoothstep(0.005, -0.038, z);
        const fallR = Math.exp(-(dxR * dxR / 0.0024 + dy * dy / 0.0028)) * smoothstep(0.005, -0.038, z);
        const gW = Math.min(0.76, (fallL + fallR) * 0.82);
        if (gW > 0.01) {
          const keep = 1 - gW;
          for (const k of Object.keys(wMap)) wMap[k] *= keep;
          addW(14, fallL >= fallR ? gW : gW * (fallL / Math.max(1e-5, fallL + fallR)));
          addW(15, fallR > fallL ? gW : gW * (fallR / Math.max(1e-5, fallL + fallR)));
        }
      }
    }

    // Sort top 4 influences and normalize
    const entries = Object.entries(wMap)
      .map(([k, w]) => [Number(k), w])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);
    let totalW = entries.reduce((acc, e) => acc + e[1], 0);
    if (totalW <= 1e-6) {
      entries.length = 0;
      entries.push([0, 1]);
      totalW = 1;
    }
    for (let j = 0; j < 4; j++) {
      if (j < entries.length) {
        skinIndices[i * 4 + j] = entries[j][0];
        skinWeights[i * 4 + j] = entries[j][1] / totalW;
      } else {
        skinIndices[i * 4 + j] = 0;
        skinWeights[i * 4 + j] = 0;
      }
    }
  }

  bakedGeom.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  bakedGeom.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  const mat = srcMesh.material;
  const skinned = new THREE.SkinnedMesh(bakedGeom, mat);
  skinned.name = 'BikiniGirlSkinned';
  skinned.add(hips);
  const skeleton = new THREE.Skeleton(boneList);
  skinned.bind(skeleton);

  const rootGroup = new THREE.Group();
  rootGroup.add(skinned);
  rootGroup.updateMatrixWorld(true);

  return {
    root: rootGroup,
    bones: {
      hips, spine, spine2, head,
      lUpperArm, lForearm,
      rUpperArm, rForearm,
      lThigh, lCalf,
      rThigh, rCalf,
      lChest, rChest,
      lGlute, rGlute
    }
  };
}

function packSpatialKey(x, y, z, scale = 30000) {
  const gx = Math.round(x * scale) + 65536;
  const gy = Math.round(y * scale) + 65536;
  const gz = Math.round(z * scale) + 65536;
  if (gx >= 0 && gx < 131072 && gy >= 0 && gy < 131072 && gz >= 0 && gz < 131072) {
    return (gx * 131072 + gy) * 131072 + gz;
  }
  return `${gx}_${gy}_${gz}`;
}

function buildFastCSR(spCount, spVertsX, spVertsY, spVertsZ, indexArray, vertToSp, edgeAllowed = null) {
  const triCnt = indexArray ? Math.floor(indexArray.length / 3) : 0;
  const maxEdges = Math.max(16, triCnt * 6);
  const head = new Int32Array(spCount).fill(-1);
  const edgeTo = new Int32Array(maxEdges);
  const edgeNext = new Int32Array(maxEdges);
  const deg = new Int32Array(spCount);
  let ePtr = 0;

  const addDir = (u, v) => {
    for (let e = head[u]; e !== -1; e = edgeNext[e]) {
      if (edgeTo[e] === v) return;
    }
    edgeTo[ePtr] = v;
    edgeNext[ePtr] = head[u];
    head[u] = ePtr++;
    deg[u]++;
  };

  if (indexArray) {
    for (let t = 0; t < triCnt * 3; t += 3) {
      const a = vertToSp[indexArray[t]];
      const b = vertToSp[indexArray[t + 1]];
      const c = vertToSp[indexArray[t + 2]];
      if (a !== b && (!edgeAllowed || edgeAllowed(a, b))) { addDir(a, b); addDir(b, a); }
      if (b !== c && (!edgeAllowed || edgeAllowed(b, c))) { addDir(b, c); addDir(c, b); }
      if (a !== c && (!edgeAllowed || edgeAllowed(a, c))) { addDir(a, c); addDir(c, a); }
    }
  }

  const off = new Int32Array(spCount + 1);
  for (let s = 0; s < spCount; s++) off[s + 1] = off[s] + deg[s];
  const list = new Int32Array(off[spCount]);
  const dist = new Float32Array(off[spCount]);
  for (let s = 0; s < spCount; s++) {
    const ux = spVertsX[s], uy = spVertsY[s], uz = spVertsZ[s];
    let ptr = off[s];
    for (let e = head[s]; e !== -1; e = edgeNext[e]) {
      const nb = edgeTo[e];
      list[ptr] = nb;
      dist[ptr] = Math.max(1e-4, Math.hypot(spVertsX[nb] - ux, spVertsY[nb] - uy, spVertsZ[nb] - uz));
      ptr++;
    }
  }
  return { adjOff: off, adjList: list, adjDist: dist };
}

function fastGeodesic(spCount, spVertsY, seedList, gAdjOff, gAdjList, gAdjDist, yMinLimit, yMaxLimit, scratch = null) {
  const dist = scratch?.dist || new Float32Array(spCount);
  dist.fill(1e9);
  if (!seedList.length) return new Float32Array(dist);
  const visited = scratch?.visited || new Uint8Array(spCount);
  visited.fill(0);
  const heap = scratch?.heap || new Int32Array(spCount);
  const hPos = scratch?.hPos || new Int32Array(spCount);
  hPos.fill(-1);
  let heapSize = 0;
  const siftUp = (i) => {
    const v = heap[i], dv = dist[v];
    while (i > 0) {
      const p = (i - 1) >> 1, pv = heap[p];
      if (dist[pv] <= dv) break;
      heap[i] = pv; hPos[pv] = i; i = p;
    }
    heap[i] = v; hPos[v] = i;
  };
  const siftDown = (i) => {
    const v = heap[i], dv = dist[v], half = heapSize >> 1;
    while (i < half) {
      let c = (i << 1) + 1, cv = heap[c], cd = dist[cv];
      const r = c + 1;
      if (r < heapSize && dist[heap[r]] < cd) { c = r; cv = heap[r]; cd = dist[cv]; }
      if (cd >= dv) break;
      heap[i] = cv; hPos[cv] = i; i = c;
    }
    heap[i] = v; hPos[v] = i;
  };
  for (let i = 0; i < seedList.length; i++) {
    const s = seedList[i];
    if (s < 0 || s >= spCount || spVertsY[s] < yMinLimit || spVertsY[s] > yMaxLimit || dist[s] === 0) continue;
    dist[s] = 0;
    const idx = heapSize++;
    heap[idx] = s;
    hPos[s] = idx;
  }
  while (heapSize > 0) {
    const u = heap[0];
    visited[u] = 1;
    hPos[u] = -1;
    heapSize--;
    if (heapSize > 0) {
      const last = heap[heapSize];
      heap[0] = last;
      hPos[last] = 0;
      siftDown(0);
    }
    const d = dist[u];
    for (let e = gAdjOff[u], end = gAdjOff[u + 1]; e < end; e++) {
      const v = gAdjList[e];
      if (visited[v] || spVertsY[v] < yMinLimit || spVertsY[v] > yMaxLimit) continue;
      const nd = d + gAdjDist[e];
      if (nd < dist[v]) {
        dist[v] = nd;
        if (hPos[v] === -1) {
          const idx = heapSize++;
          heap[idx] = v;
          hPos[v] = idx;
        }
        siftUp(hPos[v]);
      }
    }
  }
  return new Float32Array(dist);
}

function smoothSkinWeights({
  spW, spWTmp, adjOff, adjList, adjDist, spVertsY, nodeCount, numBones,
  minFloorY, minAlphaY, alphaLow, alphaHigh, passes = 5
}) {
  const edgeCnt = adjDist.length;
  const invDist = new Float32Array(edgeCnt);
  for (let e = 0; e < edgeCnt; e++) invDist[e] = 1 / adjDist[e];

  let src = spW;
  let dst = spWTmp;
  for (let pass = 0; pass < passes; pass++) {
    for (let s = 0; s < nodeCount; s++) {
      const start = adjOff[s];
      const end = adjOff[s + 1];
      const base = s * numBones;
      if (start >= end || spVertsY[s] < minFloorY) {
        for (let b = 0; b < numBones; b++) dst[base + b] = src[base + b];
        continue;
      }
      let wSum = 0;
      for (let e = start; e < end; e++) {
        if (adjList[e] < nodeCount) wSum += invDist[e];
      }
      if (wSum <= 1e-6) {
        for (let b = 0; b < numBones; b++) dst[base + b] = src[base + b];
        continue;
      }
      const alpha = spVertsY[s] < minAlphaY ? alphaLow : alphaHigh;
      const keep = 1 - alpha;
      const scaleInv = alpha / wSum;
      for (let b = 0; b < numBones; b++) dst[base + b] = src[base + b] * keep;
      for (let e = start; e < end; e++) {
        const nb = adjList[e];
        if (nb >= nodeCount) continue;
        const nbBase = nb * numBones;
        const wNb = scaleInv * invDist[e];
        for (let b = 0; b < numBones; b++) {
          const wv = src[nbBase + b];
          if (wv > 0) dst[base + b] += wv * wNb;
        }
      }
    }
    const sw = src; src = dst; dst = sw;
  }
  return src;
}

/**
 * Merges multi-chunk unrigged Hinata Kimono GLB meshes, applies fast voxel decimation for 120 FPS,
 * separates wide curvy hips from hanging kimono sleeves, splits hakama pant legs cleanly,
 * and binds a full Mixamo-style skeleton with volumetric breast & hip soft-body weights.
 */
export function buildSyntheticHinataKimonoRig(sourceRoot) {
  sourceRoot.updateMatrixWorld(true);
  const srcRootInv = new THREE.Matrix4().copy(sourceRoot.matrixWorld).invert();

  const bakedParts = [];
  let primaryMat = null;

  sourceRoot.traverse((c) => {
    if (!c.isMesh || !c.geometry?.attributes?.position) return;
    if (!primaryMat) primaryMat = c.material;
    const g = c.geometry.clone();
    const relMat = new THREE.Matrix4().multiplyMatrices(srcRootInv, c.matrixWorld);
    g.applyMatrix4(relMat);
    if (!g.attributes.normal) g.computeVertexNormals();
    bakedParts.push(g);
  });
  if (!bakedParts.length) return null;

  let mergedGeom = mergeIndexedGeometries(bakedParts);
  for (const part of bakedParts) {
    if (part !== mergedGeom) part.dispose?.();
  }
  if (!mergedGeom) return null;
  mergedGeom.computeBoundingBox();

  const rawBox = mergedGeom.boundingBox;
  const h = Math.max(1e-4, rawBox.max.y - rawBox.min.y);
  const rawPos = mergedGeom.attributes.position;
  let torsoSumX = 0;
  let torsoCnt = 0;
  for (let i = 0; i < rawPos.count; i++) {
    const ny = (rawPos.getY(i) - rawBox.min.y) / h;
    if (ny > 0.54 && ny < 0.82) {
      const vx = rawPos.getX(i) / h;
      if (Math.abs(vx) < 0.08) {
        torsoSumX += vx;
        torsoCnt++;
      }
    }
  }
  const centerX = torsoCnt > 0 ? torsoSumX / torsoCnt : (rawBox.min.x + rawBox.max.x) * 0.5 / h;
  const normMat = new THREE.Matrix4()
    .makeTranslation(-centerX, -rawBox.min.y / h, 0)
    .multiply(new THREE.Matrix4().makeScale(1 / h, 1 / h, 1 / h));
  mergedGeom.applyMatrix4(normMat);

  // Fast sub-5mm watertight voxel decimation keeps crisp face/kimono detail while cutting load CPU by ~7x
  const bakedGeom = decimateGeometry(mergedGeom, 0.0046, { smoothSculpt: true });
  if (bakedGeom !== mergedGeom) mergedGeom.dispose?.();
  if (!bakedGeom.attributes.normal) bakedGeom.computeVertexNormals();

  // Weld spatial vertex graph cleanly for seamless Blender-style topological heat-weight smoothing
  const posAttr = bakedGeom.attributes.position;
  const vCount = posAttr.count;
  const spMap = new Map();
  const vertToSp = new Int32Array(vCount);
  const spVertsX = [];
  const spVertsY = [];
  const spVertsZ = [];
  for (let i = 0; i < vCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const sk = packSpatialKey(x, y, z, 50000);
    let sid = spMap.get(sk);
    if (sid === undefined) {
      sid = spVertsX.length;
      spMap.set(sk, sid);
      spVertsX.push(x);
      spVertsY.push(y);
      spVertsZ.push(z);
    }
    vertToSp[i] = sid;
  }
  let spCount = spVertsX.length;

  const buildUniqueCSR = (indexArray, edgeAllowed = null) =>
    buildFastCSR(spCount, spVertsX, spVertsY, spVertsZ, indexArray, vertToSp, edgeAllowed);

  const geoScratch = {
    dist: new Float32Array(spCount),
    visited: new Uint8Array(spCount),
    heap: new Int32Array(spCount),
    hPos: new Int32Array(spCount)
  };
  const geodesicFromSeeds = (seedList, gAdjOff, gAdjList, gAdjDist, yMinLimit, yMaxLimit) =>
    fastGeodesic(spCount, spVertsY, seedList, gAdjOff, gAdjList, gAdjDist, yMinLimit, yMaxLimit, geoScratch);

  const { adjOff: rawAdjOff, adjList: rawAdjList, adjDist: rawAdjDist } = buildUniqueCSR(bakedGeom.index?.array);

  // Fence touching sandals below y=0.056 across diagonal L-toes (+X) vs R-heel (-X) boundary
  const footCutZ = (x) => -0.014 + smoothstep(0.007, 0.016, x) * 0.028;
  const { adjOff: preLegOff, adjList: preLegList, adjDist: preLegDist } = buildUniqueCSR(
    bakedGeom.index?.array,
    (u, v) => {
      if (spVertsY[u] < 0.056 && spVertsY[v] < 0.056) {
        return (spVertsZ[u] < footCutZ(spVertsX[u])) === (spVertsZ[v] < footCutZ(spVertsX[v]));
      }
      return true;
    }
  );

  // Seed Left (rear) vs Right (front) leg tubes inside y=[0.055, 0.130] where ankles and trouser cuffs are disjoint tubes
  const seedVis = new Uint8Array(spCount);
  const seedL = [];
  const seedR = [];
  for (let s = 0; s < spCount; s++) {
    if (seedVis[s] || spVertsY[s] < 0.055 || spVertsY[s] > 0.130) continue;
    const q = [s];
    seedVis[s] = 1;
    let sumZ = 0;
    for (let qi = 0; qi < q.length; qi++) {
      const u = q[qi];
      sumZ += spVertsZ[u];
      for (let e = preLegOff[u]; e < preLegOff[u + 1]; e++) {
        const v = preLegList[e];
        if (!seedVis[v] && spVertsY[v] >= 0.055 && spVertsY[v] <= 0.130) {
          seedVis[v] = 1;
          q.push(v);
        }
      }
    }
    if (q.length > 12) {
      if (sumZ / q.length < -0.015) for (const u of q) seedL.push(u);
      else for (const u of q) seedR.push(u);
    }
  }
  const preDL = geodesicFromSeeds(seedL, preLegOff, preLegList, preLegDist, -1, 0.42);
  const preDR = geodesicFromSeeds(seedR, preLegOff, preLegList, preLegDist, -1, 0.42);
  const spLegSide = new Uint8Array(spCount); // 1=L, 2=R
  for (let s = 0; s < spCount; s++) {
    spLegSide[s] = spVertsY[s] < 0.056 ? (spVertsZ[s] < footCutZ(spVertsX[s]) ? 1 : 2) : (preDL[s] <= preDR[s] ? 1 : 2);
  }

  // Isolate Left/Right arm+sleeve+hand+cuff vs torso/hips across [0.415, 0.648]:
  // inside Y=[0.624, 0.648], torso core (crosses x=0) and left/right sleeves are already separate manifold shells!
  const armVis = new Uint8Array(spCount);
  const preArmSeedL = [];
  const preArmSeedR = [];
  const preTorsoSeed = [];
  for (let s = 0; s < spCount; s++) {
    if (armVis[s] || spVertsY[s] < 0.624 || spVertsY[s] > 0.648) continue;
    const q = [s];
    armVis[s] = 1;
    let mnX = 1e9, mxX = -1e9;
    for (let qi = 0; qi < q.length; qi++) {
      const u = q[qi];
      mnX = Math.min(mnX, spVertsX[u]);
      mxX = Math.max(mxX, spVertsX[u]);
      for (let e = rawAdjOff[u]; e < rawAdjOff[u + 1]; e++) {
        const v = rawAdjList[e];
        if (!armVis[v] && spVertsY[v] >= 0.624 && spVertsY[v] <= 0.648) {
          armVis[v] = 1;
          q.push(v);
        }
      }
    }
    if (q.length > 15) {
      if (mnX > 0.060) for (const u of q) preArmSeedL.push(u);
      else if (mxX < -0.060) for (const u of q) preArmSeedR.push(u);
      else if (mnX < -0.045 && mxX > 0.045) for (const u of q) preTorsoSeed.push(u);
    }
  }
  for (let s = 0; s < spCount; s++) {
    const xAbs = Math.abs(spVertsX[s]);
    const yV = spVertsY[s];
    if (yV >= 0.435 && yV <= 0.560 && xAbs > 0.162) {
      if (spVertsX[s] > 0) preArmSeedL.push(s);
      else preArmSeedR.push(s);
    }
    if (
      (yV >= 0.34 && yV <= 0.624 && xAbs < 0.060) ||
      (yV >= 0.418 && yV <= 0.550 && xAbs < 0.128) ||
      (yV >= 0.550 && yV <= 0.624 && xAbs < 0.088 && spVertsZ[s] > -0.055)
    ) {
      preTorsoSeed.push(s);
    }
  }
  const preArmL = geodesicFromSeeds(preArmSeedL, rawAdjOff, rawAdjList, rawAdjDist, 0.415, 0.648);
  const preArmR = geodesicFromSeeds(preArmSeedR, rawAdjOff, rawAdjList, rawAdjDist, 0.415, 0.648);
  const preTor = geodesicFromSeeds(preTorsoSeed, rawAdjOff, rawAdjList, rawAdjDist, 0.34, 0.648);
  const spArmSide = new Uint8Array(spCount); // 0=torso/hip, 1=L arm, 2=R arm
  for (let s = 0; s < spCount; s++) {
    const x = spVertsX[s];
    const y = spVertsY[s];
    if (y < 0.415 || y > 0.648) continue;
    if (x > 0.072 && preArmL[s] < preTor[s]) spArmSide[s] = 1;
    else if (x < -0.072 && preArmR[s] < preTor[s]) spArmSide[s] = 2;
  }

  // Cut fused sculpting contact bridges (touching sandals/calves/knees <0.308 and hand/cuff/sleeve-to-hip <=0.646)
  // AND close every resulting boundary loop watertight without centroid wing spikes or UV atlas smearing!
  const capWeightSpecs = [];
  const origSpCount = spCount;
  let activeVertToSp = vertToSp;
  let capIndexStart = -1;
  if (bakedGeom.index) {
    const idxArr = bakedGeom.index.array;
    const survived = [];
    const survMap = new Map();
    const delSet = new Set();
    for (let t = 0; t < idxArr.length; t += 3) {
      const ia = idxArr[t];
      const ib = idxArr[t + 1];
      const ic = idxArr[t + 2];
      const sa = vertToSp[ia];
      const sb = vertToSp[ib];
      const sc = vertToSp[ic];
      const maxY = Math.max(spVertsY[sa], spVertsY[sb], spVertsY[sc]);
      let cutReason = 0;
      if (maxY < 0.308) {
        const la = spLegSide[sa];
        const lb = spLegSide[sb];
        const lc = spLegSide[sc];
        if (la !== lb || lb !== lc) cutReason = 1;
      }
      if (!cutReason && maxY <= 0.646) {
        const aa = spArmSide[sa];
        const ab = spArmSide[sb];
        const ac = spArmSide[sc];
        if (aa !== ab || ab !== ac) cutReason = 2;
      }
      const vs = [ia, ib, ic];
      const sps = [sa, sb, sc];
      if (!cutReason) {
        survived.push(ia, ib, ic);
        for (let e = 0; e < 3; e++) {
          const u = sps[e];
          const v = sps[(e + 1) % 3];
          if (u !== v) survMap.set(u * origSpCount + v, [vs[e], vs[(e + 1) % 3]]);
        }
      } else {
        for (let e = 0; e < 3; e++) {
          const u = sps[e];
          const v = sps[(e + 1) % 3];
          if (u !== v) delSet.add(u * origSpCount + v);
        }
      }
    }

    // Extract surviving open half-edges in deleted-neighbor orientation so caps match outer mesh winding
    const openEdges = [];
    const bndEdgeSet = new Set();
    for (const [, [va, vb]] of survMap) {
      const u = vertToSp[va];
      const v = vertToSp[vb];
      if (delSet.has(v * origSpCount + u)) {
        openEdges.push({ a: vb, b: va, sa: v, sb: u });
        bndEdgeSet.add(`${Math.min(v, u)}_${Math.max(v, u)}`);
      }
    }

    const outBySp = new Map();
    const inDegSp = new Map();
    for (let i = 0; i < openEdges.length; i++) {
      const ed = openEdges[i];
      if (!outBySp.has(ed.sa)) outBySp.set(ed.sa, []);
      outBySp.get(ed.sa).push(i);
      inDegSp.set(ed.sb, (inDegSp.get(ed.sb) || 0) + 1);
    }

    const usedE = new Uint8Array(openEdges.length);
    const loops = [];
    const traceFrom = (startIdx) => {
      const cyc = [];
      let cur = startIdx;
      let safe = 0;
      while (!usedE[cur] && safe++ < 2500) {
        usedE[cur] = 1;
        cyc.push(openEdges[cur]);
        const nxt = (outBySp.get(openEdges[cur].sb) || []).filter((ni) => !usedE[ni]);
        if (!nxt.length) break;
        let best = nxt[0];
        for (const ni of nxt) {
          if (openEdges[ni].a === openEdges[cur].b) {
            best = ni;
            break;
          }
        }
        cur = best;
      }
      if (cyc.length >= 3) loops.push(cyc);
    };
    for (let i = 0; i < openEdges.length; i++) {
      if (!usedE[i] && outBySp.get(openEdges[i].sa).length > (inDegSp.get(openEdges[i].sa) || 0)) traceFrom(i);
    }
    for (let i = 0; i < openEdges.length; i++) {
      if (!usedE[i]) traceFrom(i);
    }

    const oldVCount = posAttr.count;
    const uvAttrCap = bakedGeom.attributes.uv;
    const normAttrCap = bakedGeom.attributes.normal;
    const px = [];
    const py = [];
    const pz = [];
    const pu = [];
    const pv = [];
    const nx = [];
    const ny = [];
    const nz = [];
    const vSp = [];
    const vLegs = [];
    for (let i = 0; i < oldVCount; i++) {
      px.push(posAttr.getX(i));
      py.push(posAttr.getY(i));
      pz.push(posAttr.getZ(i));
      pu.push(uvAttrCap ? uvAttrCap.getX(i) : 0);
      pv.push(uvAttrCap ? uvAttrCap.getY(i) : 0);
      if (normAttrCap) {
        const nl = Math.hypot(normAttrCap.getX(i), normAttrCap.getY(i), normAttrCap.getZ(i)) || 1;
        nx.push(normAttrCap.getX(i) / nl);
        ny.push(normAttrCap.getY(i) / nl);
        nz.push(normAttrCap.getZ(i) / nl);
      } else {
        nx.push(0); ny.push(1); nz.push(0);
      }
      vSp.push(vertToSp[i]);
      vLegs.push(spLegSide[vertToSp[i]]);
    }

    const capVertSpecs = [];
    const addLerpVert = (va, vb, t) => {
      const vi = oldVCount + capVertSpecs.length;
      px.push(px[va] + (px[vb] - px[va]) * t);
      py.push(py[va] + (py[vb] - py[va]) * t);
      pz.push(pz[va] + (pz[vb] - pz[va]) * t);
      pu.push(pu[va] + (pu[vb] - pu[va]) * t);
      pv.push(pv[va] + (pv[vb] - pv[va]) * t);
      const nlx = nx[va] + (nx[vb] - nx[va]) * t;
      const nly = ny[va] + (ny[vb] - ny[va]) * t;
      const nlz = nz[va] + (nz[vb] - nz[va]) * t;
      const nll = Math.hypot(nlx, nly, nlz) || 1;
      nx.push(nlx / nll); ny.push(nly / nll); nz.push(nlz / nll);
      vSp.push(vi);
      vLegs.push(vLegs[va]);
      capVertSpecs.push({ kind: 'lerp', va, vb, t, px: px[vi], py: py[vi], pz: pz[vi], u: pu[vi], v: pv[vi] });
      return vi;
    };

    // Recursively bridge each cut loop across its narrowest throat before ear clipping (avoids boundary coarsening into >2cm wings)
    let rawCapTris = [];
    for (const cyc of loops) {
      const verts = cyc.map((e) => e.a);
      const isClosed = cyc[cyc.length - 1].sb === cyc[0].sa;
      if (!isClosed && cyc[cyc.length - 1].b !== cyc[0].a) {
        const tail = cyc[cyc.length - 1].b;
        const head = verts[0];
        if (Math.hypot(px[tail] - px[head], py[tail] - py[head], pz[tail] - pz[head]) < 0.015) verts.push(tail);
      }
      const hasMixedLegs = new Set(verts.map((v) => (py[v] < 0.31 ? vLegs[v] : 0))).size > 1 && py[verts[0]] < 0.35;
      const stack = [verts];
      while (stack.length) {
        const loop = stack.pop();
        const m = loop.length;
        if (m < 3) continue;
        if (m === 3) {
          rawCapTris.push(loop);
          continue;
        }
        const pref = new Float64Array(m + 1);
        for (let k = 0; k < m; k++) {
          const a = loop[k];
          const b = loop[(k + 1) % m];
          pref[k + 1] = pref[k] + Math.hypot(px[a] - px[b], py[a] - py[b], pz[a] - pz[b]);
        }
        const totalArc = pref[m];
        let bestI = -1, bestJ = -1, bestScore = 1e9;
        for (let i = 0; i < m; i++) {
          const va = loop[i], ax = px[va], ay = py[va], az = pz[va], li = vLegs[va];
          for (let dIdx = 2; dIdx <= Math.floor(m / 2); dIdx++) {
            const j = (i + dIdx) % m;
            if (dIdx * 2 === m && j < i) continue;
            const vb = loop[j], bx = px[vb], by = py[vb], bz = pz[vb], lj = vLegs[vb];
            if (hasMixedLegs && li !== lj && Math.max(ay, by) < 0.302) continue;
            const dist = Math.hypot(ax - bx, ay - by, az - bz);
            const aF = j > i ? pref[j] - pref[i] : totalArc - pref[i] + pref[j];
            const aS = Math.min(aF, totalArc - aF);
            if (dIdx >= 3 && dist / Math.max(aS, 1e-5) > 0.72) continue;
            if (dIdx === 2) {
              const vc = loop[(i + 1) % m];
              const ex1 = px[vc] - ax, ey1 = py[vc] - ay, ez1 = pz[vc] - az;
              const ex2 = bx - ax, ey2 = by - ay, ez2 = bz - az;
              const cx1 = ey1 * ez2 - ez1 * ey2, cy1 = ez1 * ex2 - ex1 * ez2, cz1 = ex1 * ey2 - ey1 * ex2;
              if (cx1 * (nx[va] + nx[vc] + nx[vb]) + cy1 * (ny[va] + ny[vc] + ny[vb]) + cz1 * (nz[va] + nz[vc] + nz[vb]) <= 0) continue;
            }
            const pen = dIdx === 2 ? 0.100 : dIdx === 3 ? 0.050 : 0;
            const sc = dist + pen;
            if (sc < bestScore) { bestScore = sc; bestI = i; bestJ = j; }
          }
        }
        if (bestI === -1) {
          for (let i = 0; i < m; i++) {
            const va = loop[i], ax = px[va], ay = py[va], az = pz[va], li = vLegs[va];
            for (let dIdx = 2; dIdx <= Math.floor(m / 2); dIdx++) {
              const j = (i + dIdx) % m;
              const vb = loop[j];
              if (hasMixedLegs && li !== vLegs[vb] && Math.max(ay, py[vb]) < 0.302) continue;
              const d = Math.hypot(ax - px[vb], ay - py[vb], az - pz[vb]);
              if (d < bestScore) { bestScore = d; bestI = i; bestJ = j; }
            }
          }
        }
        if (bestI === -1) {
          for (let i = 0; i < m; i++) {
            for (let dIdx = 2; dIdx <= Math.floor(m / 2); dIdx++) {
              const j = (i + dIdx) % m;
              const d = Math.hypot(px[loop[i]] - px[loop[j]], py[loop[i]] - py[loop[j]], pz[loop[i]] - pz[loop[j]]);
              if (d < bestScore) { bestScore = d; bestI = i; bestJ = j; }
            }
          }
        }
        const a = Math.min(bestI, bestJ), b = Math.max(bestI, bestJ);
        const va = loop[a], vb = loop[b];
        const dAB = Math.hypot(px[va] - px[vb], py[va] - py[vb], pz[va] - pz[vb]);
        const maxK = Math.min(b - a - 2, m - (b - a) - 2);
        const kSeg = maxK >= 1 && dAB > 0.016 ? Math.min(maxK, Math.floor(dAB / 0.012)) : 0;
        if (kSeg >= 1) {
          const mids = [];
          for (let s = 1; s <= kSeg; s++) mids.push(addLerpVert(va, vb, s / (kSeg + 1)));
          stack.push([...loop.slice(a, b + 1), ...[...mids].reverse()]);
          stack.push([...loop.slice(b), ...loop.slice(0, a + 1), ...mids]);
        } else {
          stack.push(loop.slice(a, b + 1));
          stack.push([...loop.slice(b), ...loop.slice(0, a + 1)]);
        }
      }
    }

    // Conformal longest-interior-edge bisection keeps every cap edge <= 1.8cm with zero T-junctions
    const midCache = new Map();
    const eKey = (a, b) => `${Math.min(vSp[a], vSp[b])}_${Math.max(vSp[a], vSp[b])}`;
    const getBisectMid = (a, b) => {
      const k = eKey(a, b);
      if (midCache.has(k)) return midCache.get(k);
      const vi = addLerpVert(a, b, 0.5);
      midCache.set(k, vi);
      return vi;
    };
    for (let pass = 0; pass < 4; pass++) {
      let anySplit = false;
      for (const [a, b, c] of rawCapTris) {
        if (Math.hypot(px[a] - px[b], py[a] - py[b], pz[a] - pz[b]) > 0.018 && !bndEdgeSet.has(eKey(a, b))) { getBisectMid(a, b); anySplit = true; }
        if (Math.hypot(px[b] - px[c], py[b] - py[c], pz[b] - pz[c]) > 0.018 && !bndEdgeSet.has(eKey(b, c))) { getBisectMid(b, c); anySplit = true; }
        if (Math.hypot(px[c] - px[a], py[c] - py[a], pz[c] - pz[a]) > 0.018 && !bndEdgeSet.has(eKey(c, a))) { getBisectMid(c, a); anySplit = true; }
      }
      if (!anySplit) break;
      const nextTris = [];
      for (const [a, b, c] of rawCapTris) {
        const m0 = midCache.get(eKey(a, b)), m1 = midCache.get(eKey(b, c)), m2 = midCache.get(eKey(c, a));
        const cnt = (m0 !== undefined) + (m1 !== undefined) + (m2 !== undefined);
        if (cnt === 0) nextTris.push([a, b, c]);
        else if (cnt === 3) nextTris.push([a, m0, m2], [m0, b, m1], [m2, m1, c], [m0, m1, m2]);
        else if (cnt === 2) {
          if (m0 === undefined) nextTris.push([a, b, m1], [a, m1, m2], [m2, m1, c]);
          else if (m1 === undefined) nextTris.push([b, c, m2], [b, m2, m0], [m0, m2, a]);
          else nextTris.push([c, a, m0], [c, m0, m1], [m1, m0, b]);
        } else {
          if (m0 !== undefined) nextTris.push([a, m0, c], [m0, b, c]);
          else if (m1 !== undefined) nextTris.push([a, b, m1], [a, m1, c]);
          else nextTris.push([a, b, m2], [b, c, m2]);
        }
      }
      rawCapTris = nextTris;
      midCache.clear();
    }

    // Enforce consistent outward normal alignment and isolate UV charts to prevent atlas color streaks
    const addUvClone = (src, targetU, targetV) => {
      const vi = oldVCount + capVertSpecs.length;
      px.push(px[src]); py.push(py[src]); pz.push(pz[src]);
      pu.push(targetU); pv.push(targetV);
      nx.push(nx[src]); ny.push(ny[src]); nz.push(nz[src]);
      vSp.push(vSp[src]);
      vLegs.push(vLegs[src]);
      capVertSpecs.push({ kind: 'uvclone', src, u: targetU, v: targetV });
      return vi;
    };
    const capEmitTris = [];
    for (let [a, b, c] of rawCapTris) {
      const ex1 = px[b] - px[a], ey1 = py[b] - py[a], ez1 = pz[b] - pz[a];
      const ex2 = px[c] - px[a], ey2 = py[c] - py[a], ez2 = pz[c] - pz[a];
      const cx1 = ey1 * ez2 - ez1 * ey2, cy1 = ez1 * ex2 - ex1 * ez2, cz1 = ex1 * ey2 - ey1 * ex2;
      if (cx1 * (nx[a] + nx[b] + nx[c]) + cy1 * (ny[a] + ny[b] + ny[c]) + cz1 * (nz[a] + nz[b] + nz[c]) < 0) {
        const tmp = b; b = c; c = tmp;
      }
      if (uvAttrCap) {
        const sameUv = (x, y) => Math.abs(pu[x] - pu[y]) <= 0.10 && Math.abs(pv[x] - pv[y]) <= 0.10;
        if (!sameUv(a, b) || !sameUv(b, c) || !sameUv(a, c)) {
          if (sameUv(a, b)) c = addUvClone(c, (pu[a] + pu[b]) * 0.5, (pv[a] + pv[b]) * 0.5);
          else if (sameUv(b, c)) a = addUvClone(a, (pu[b] + pu[c]) * 0.5, (pv[b] + pv[c]) * 0.5);
          else if (sameUv(a, c)) b = addUvClone(b, (pu[a] + pu[c]) * 0.5, (pv[a] + pv[c]) * 0.5);
          else {
            b = addUvClone(b, pu[a], pv[a]);
            c = addUvClone(c, pu[a], pv[a]);
          }
        }
      }
      capEmitTris.push([a, b, c]);
    }

    const numCaps = capVertSpecs.length;
    if (numCaps > 0) {
      for (const [attrName, attr] of Object.entries(bakedGeom.attributes)) {
        const itemSize = attr.itemSize;
        const Ctor = attr.array.constructor;
        const nextArr = new Ctor((oldVCount + numCaps) * itemSize);
        nextArr.set(attr.array);
        for (let ci = 0; ci < numCaps; ci++) {
          const spec = capVertSpecs[ci];
          const dstOff = (oldVCount + ci) * itemSize;
          if (spec.kind === 'uvclone') {
            if (attrName === 'uv' && itemSize === 2) {
              nextArr[dstOff] = spec.u;
              nextArr[dstOff + 1] = spec.v;
            } else {
              const sOff = spec.src * itemSize;
              for (let k = 0; k < itemSize; k++) nextArr[dstOff + k] = nextArr[sOff + k];
            }
            continue;
          }
          if (attrName === 'position' && itemSize === 3) {
            nextArr[dstOff] = spec.px;
            nextArr[dstOff + 1] = spec.py;
            nextArr[dstOff + 2] = spec.pz;
          } else if (attrName === 'uv' && itemSize === 2) {
            nextArr[dstOff] = spec.u;
            nextArr[dstOff + 1] = spec.v;
          } else {
            const aOff = spec.va * itemSize;
            const bOff = spec.vb * itemSize;
            const t = spec.t;
            for (let k = 0; k < itemSize; k++) nextArr[dstOff + k] = nextArr[aOff + k] + (nextArr[bOff + k] - nextArr[aOff + k]) * t;
            if (attrName === 'normal' && itemSize === 3) {
              const nxx = nextArr[dstOff], nyy = nextArr[dstOff + 1], nzz = nextArr[dstOff + 2];
              const nl = Math.hypot(nxx, nyy, nzz) || 1;
              nextArr[dstOff] = nxx / nl; nextArr[dstOff + 1] = nyy / nl; nextArr[dstOff + 2] = nzz / nl;
            }
          }
        }
        bakedGeom.setAttribute(attrName, new THREE.BufferAttribute(nextArr, itemSize, attr.normalized));
      }

      const nextVertToSp = new Int32Array(oldVCount + numCaps);
      nextVertToSp.set(vertToSp);
      const newPosAttr = bakedGeom.attributes.position;
      for (let ci = 0; ci < numCaps; ci++) {
        const capVert = oldVCount + ci;
        const spec = capVertSpecs[ci];
        if (spec.kind === 'uvclone') {
          nextVertToSp[capVert] = nextVertToSp[spec.src];
          continue;
        }
        const capSp = spVertsX.length;
        spVertsX.push(newPosAttr.getX(capVert));
        spVertsY.push(newPosAttr.getY(capVert));
        spVertsZ.push(newPosAttr.getZ(capVert));
        nextVertToSp[capVert] = capSp;
        capWeightSpecs.push({ capSp, aSp: nextVertToSp[spec.va], bSp: nextVertToSp[spec.vb], t: spec.t });
      }
      capIndexStart = survived.length;
      for (const tri of capEmitTris) survived.push(tri[0], tri[1], tri[2]);
      activeVertToSp = nextVertToSp;
      spCount = spVertsX.length;
    }

    const totalVertsAfterCaps = oldVCount + numCaps;
    const IndexArray = totalVertsAfterCaps < 65535 ? Uint16Array : Uint32Array;
    bakedGeom.setIndex(new THREE.BufferAttribute(new IndexArray(survived), 1));
  }
  bakedGeom.computeBoundingBox();

  // Rebuild unique CSR adjacency over clean separated manifold (geodesics cannot cross any cut seam!)
  const { adjOff, adjList, adjDist } = buildFastCSR(spCount, spVertsX, spVertsY, spVertsZ, bakedGeom.index?.array, activeVertToSp);

  const postLegSeedL = [];
  const postLegSeedR = [];
  const armSeedL = [];
  const armSeedR = [];
  const torsoSeed = [];
  const postArmVis = new Uint8Array(origSpCount);
  for (let s = 0; s < origSpCount; s++) {
    if (postArmVis[s] || spVertsY[s] < 0.624 || spVertsY[s] > 0.648) continue;
    const q = [s];
    postArmVis[s] = 1;
    let mnX = 1e9, mxX = -1e9;
    for (let qi = 0; qi < q.length; qi++) {
      const u = q[qi];
      mnX = Math.min(mnX, spVertsX[u]);
      mxX = Math.max(mxX, spVertsX[u]);
      for (let e = adjOff[u]; e < adjOff[u + 1]; e++) {
        const v = adjList[e];
        if (v < origSpCount && !postArmVis[v] && spVertsY[v] >= 0.624 && spVertsY[v] <= 0.648) {
          postArmVis[v] = 1;
          q.push(v);
        }
      }
    }
    if (q.length > 15) {
      if (mnX > 0.060) for (const u of q) armSeedL.push(u);
      else if (mxX < -0.060) for (const u of q) armSeedR.push(u);
      else if (mnX < -0.045 && mxX > 0.045) for (const u of q) torsoSeed.push(u);
    }
  }
  for (let s = 0; s < origSpCount; s++) {
    const x = spVertsX[s];
    const y = spVertsY[s];
    const ax = Math.abs(x);
    if (y >= 0.055 && y <= 0.130) {
      if (spLegSide[s] === 1) postLegSeedL.push(s);
      else postLegSeedR.push(s);
    }
    if (y >= 0.435 && y <= 0.618) {
      if (spArmSide[s] === 1) armSeedL.push(s);
      else if (spArmSide[s] === 2) armSeedR.push(s);
    }
    if (
      (y >= 0.34 && y <= 0.415) ||
      (y >= 0.415 && y <= 0.620 && spArmSide[s] === 0 && (y <= 0.55 ? ax < 0.128 : (ax < 0.088 && spVertsZ[s] > -0.055))) ||
      (y > 0.648 && y <= 0.74 && ax < 0.060)
    ) {
      torsoSeed.push(s);
    }
  }
  const dL = geodesicFromSeeds(postLegSeedL, adjOff, adjList, adjDist, -1, 0.46);
  const dR = geodesicFromSeeds(postLegSeedR, adjOff, adjList, adjDist, -1, 0.46);
  const dArmL = geodesicFromSeeds(armSeedL, adjOff, adjList, adjDist, 0.418, 0.85);
  const dArmR = geodesicFromSeeds(armSeedR, adjOff, adjList, adjDist, 0.418, 0.85);
  const dTorso = geodesicFromSeeds(torsoSeed, adjOff, adjList, adjDist, 0.32, 0.85);

  // Anatomical skeleton placed directly from measured hinata.glb 3D joints (hips, knees, ankles, toes, shoulders, elbows, wrists)
  const hips = new THREE.Bone(); hips.name = 'syn_hips'; hips.position.set(0, 0.460, -0.015);
  const lowerSpine = new THREE.Bone(); lowerSpine.name = 'syn_lowerSpine'; lowerSpine.position.set(0, 0.078, 0.002);
  const spine = new THREE.Bone(); spine.name = 'syn_spine'; spine.position.set(0, 0.084, -0.003);
  const spine2 = new THREE.Bone(); spine2.name = 'syn_spine2'; spine2.position.set(0, 0.098, -0.002);
  const neck = new THREE.Bone(); neck.name = 'syn_neck'; neck.position.set(0, 0.095, -0.004);
  const head = new THREE.Bone(); head.name = 'syn_head'; head.position.set(0, 0.055, -0.004);

  hips.add(lowerSpine);
  lowerSpine.add(spine);
  spine.add(spine2);
  spine2.add(neck);
  neck.add(head);

  // Chest pivots placed at measured upper chest-wall anchor behind Left (+0.058, 0.716, +0.062) & Right (-0.062, 0.714, +0.062) breasts
  const lChest = new THREE.Bone(); lChest.name = 'syn_lChest'; lChest.position.set(0.058, -0.006, 0.080);
  const rChest = new THREE.Bone(); rChest.name = 'syn_rChest'; rChest.position.set(-0.062, -0.008, 0.080);
  const lChestTip = new THREE.Bone(); lChestTip.name = 'syn_lChestTip'; lChestTip.position.set(-0.002, -0.014, 0.052);
  const rChestTip = new THREE.Bone(); rChestTip.name = 'syn_rChestTip'; rChestTip.position.set(0.002, -0.014, 0.052);
  lChest.add(lChestTip);
  rChest.add(rChestTip);
  spine2.add(lChest, rChest);

  // Soft-body Hip & Glute pivots centered inside measured L (+0.072, 0.470, -0.067) & R (-0.066, 0.470, -0.067) glutes
  const lGlute = new THREE.Bone(); lGlute.name = 'syn_lGlute'; lGlute.position.set(0.072, 0.002, -0.052);
  const rGlute = new THREE.Bone(); rGlute.name = 'syn_rGlute'; rGlute.position.set(-0.066, 0.002, -0.052);
  hips.add(lGlute, rGlute);

  // Shoulders ("kadhe"), elbows (y=0.601, z=-0.058/-0.045) & wrists (y=0.490, z=-0.039/-0.009) from measured arm cross-sections
  const lClavicle = new THREE.Bone(); lClavicle.name = 'syn_lClavicle'; lClavicle.position.set(0.032, 0.044, -0.010);
  const lUpperArm = new THREE.Bone(); lUpperArm.name = 'syn_lUpperArm'; lUpperArm.position.set(0.095, -0.007, -0.020);
  const lForearm = new THREE.Bone(); lForearm.name = 'syn_lForearm'; lForearm.position.set(0.018, -0.156, -0.010);
  const lHand = new THREE.Bone(); lHand.name = 'syn_lHand'; lHand.position.set(0.012, -0.110, 0.019);
  lClavicle.add(lUpperArm);
  lUpperArm.add(lForearm);
  lForearm.add(lHand);

  const rClavicle = new THREE.Bone(); rClavicle.name = 'syn_rClavicle'; rClavicle.position.set(-0.032, 0.044, -0.010);
  const rUpperArm = new THREE.Bone(); rUpperArm.name = 'syn_rUpperArm'; rUpperArm.position.set(-0.096, -0.007, -0.021);
  const rForearm = new THREE.Bone(); rForearm.name = 'syn_rForearm'; rForearm.position.set(-0.016, -0.157, 0.004);
  const rHand = new THREE.Bone(); rHand.name = 'syn_rHand'; rHand.position.set(-0.013, -0.111, 0.036);
  rClavicle.add(rUpperArm);
  rUpperArm.add(rForearm);
  rForearm.add(rHand);
  spine2.add(lClavicle, rClavicle);

  // Anatomical asymmetrical leg chains anchored cleanly at L rear knee (0.028, 0.269, -0.084) / R front knee (-0.028, 0.270, +0.074)
  const lThigh = new THREE.Bone(); lThigh.name = 'syn_lThigh'; lThigh.position.set(0.046, -0.010, 0.000);
  const lCalf = new THREE.Bone(); lCalf.name = 'syn_lCalf'; lCalf.position.set(-0.018, -0.181, -0.069);
  const lAnkle = new THREE.Bone(); lAnkle.name = 'syn_lAnkle'; lAnkle.position.set(-0.024, -0.193, -0.001);
  const lToes = new THREE.Bone(); lToes.name = 'syn_lToes'; lToes.position.set(0.000, -0.045, 0.048);
  lThigh.add(lCalf);
  lCalf.add(lAnkle);
  lAnkle.add(lToes);

  const rThigh = new THREE.Bone(); rThigh.name = 'syn_rThigh'; rThigh.position.set(-0.046, -0.010, 0.000);
  const rCalf = new THREE.Bone(); rCalf.name = 'syn_rCalf'; rCalf.position.set(0.018, -0.180, 0.089);
  const rAnkle = new THREE.Bone(); rAnkle.name = 'syn_rAnkle'; rAnkle.position.set(0.022, -0.195, -0.029);
  const rToes = new THREE.Bone(); rToes.name = 'syn_rToes'; rToes.position.set(0.000, -0.045, 0.048);
  rThigh.add(rCalf);
  rCalf.add(rAnkle);
  rAnkle.add(rToes);
  hips.add(lThigh, rThigh);

  const boneList = [
    hips,       // 0
    lowerSpine, // 1
    spine,      // 2
    spine2,     // 3
    neck,       // 4
    head,       // 5
    lClavicle,  // 6
    lUpperArm,  // 7
    lForearm,   // 8
    lHand,      // 9
    rClavicle,  // 10
    rUpperArm,  // 11
    rForearm,   // 12
    rHand,      // 13
    lThigh,     // 14
    lCalf,      // 15
    lAnkle,     // 16
    lToes,      // 17
    rThigh,     // 18
    rCalf,      // 19
    rAnkle,     // 20
    rToes,      // 21
    lChest,     // 22
    rChest,     // 23
    lChestTip,  // 24
    rChestTip,  // 25
    lGlute,     // 26
    rGlute      // 27
  ];

  // Compute initial bone weights cleanly on post-cut spatial vertices, then diffuse along mesh topology
  const numBones = boneList.length;
  let spW = new Float32Array(spCount * numBones);
  let spWNormTmp = new Float32Array(spCount * numBones);

  for (let s = 0; s < origSpCount; s++) {
    const x = spVertsX[s];
    const y = spVertsY[s];
    const z = spVertsZ[s];
    const base = s * numBones;
    const addSpW = (bIdx, val) => {
      if (val > 0.001) spW[base + bIdx] += val;
    };

    // Pure post-cut geodesic Arm-vs-Torso with front breast protection and hard lower-sleeve isolation
    let isArm = 0;
    if (y >= 0.415 && y <= 0.84 && (Math.abs(x) > 0.068 || spArmSide[s] > 0)) {
      const dA = x >= 0 ? dArmL[s] : dArmR[s];
      const dT = dTorso[s];
      const zFrontGuard = 1 - smoothstep(0.58, 0.65, y) * (1 - smoothstep(0.050, 0.015, z));
      if (dA < 1e8 && dT < 1e8) {
        const geoArm = smoothstep(-0.085, 0.085, dT - dA);
        isArm = geoArm * zFrontGuard * (1 - smoothstep(0.80, 0.84, y));
      } else if (dA < 1e8) {
        isArm = zFrontGuard * (1 - smoothstep(0.80, 0.84, y));
      }
      if (y <= 0.646) {
        const belowIsolation = 1 - smoothstep(0.624, 0.646, y);
        if (spArmSide[s] === 1 || spArmSide[s] === 2) {
          isArm = isArm * (1 - belowIsolation) + belowIsolation;
        } else {
          isArm *= (1 - belowIsolation);
        }
      }
    }
    const clavBridge =
      smoothstep(0.056, 0.112, Math.abs(x)) *
      smoothstep(0.718, 0.758, y) *
      (1 - smoothstep(0.812, 0.840, y)) *
      smoothstep(0.032, -0.014, z);
    const armTotal = Math.min(1, Math.max(isArm, clavBridge * 0.72));
    const bodyWeight = 1 - armTotal;

    if (armTotal > 0.001) {
      const isLeft = x >= 0;
      const bClav = isLeft ? 6 : 10;
      const bUp = isLeft ? 7 : 11;
      const bFore = isLeft ? 8 : 12;
      const bHand = isLeft ? 9 : 13;

      const wClavBase = smoothstep(0.725, 0.785, y) * (1 - smoothstep(0.110, 0.138, Math.abs(x)) * 0.35);
      const clavOnly = Math.max(0, clavBridge * 0.72 - isArm);
      const armPart = Math.min(isArm, armTotal);
      const wClav = clavOnly + armPart * wClavBase;
      const wUp = armPart * (1 - wClavBase) * smoothstep(0.515, 0.610, y);
      const wFore = armPart * (1 - smoothstep(0.515, 0.610, y)) * smoothstep(0.470, 0.515, y);
      const wHand = armPart * (1 - smoothstep(0.470, 0.515, y));

      addSpW(bClav, wClav);
      addSpW(bUp, wUp);
      addSpW(bFore, wFore);
      addSpW(bHand, wHand);
    }

    if (bodyWeight > 0.001) {
      if (y < 0.48) {
        const hardL = spLegSide[s] === 1 ? 1 : 0;
        const geoSoft = smoothstep(-0.15, 0.15, dR[s] - dL[s]);
        // Calves/ankles/toes remain strictly isolated by side; thighs finish continuous transition at slit ceiling y=0.308
        const calfSideL = hardL;
        const softRamp = smoothstep(0.140, 0.308, y);
        const thighSideL = hardL * (1 - softRamp) + geoSoft * softRamp;

        const hipBlend = smoothstep(0.245, 0.470, y);
        const legWeight = bodyWeight * (1 - hipBlend);

        const toeZ = calfSideL * (-0.042) + (1 - calfSideL) * 0.070;
        const wToe = (1 - smoothstep(0.025, 0.055, y)) * smoothstep(toeZ - 0.020, toeZ + 0.020, z);
        const wAnkle = (1 - smoothstep(0.052, 0.095, y)) * (1 - wToe);
        const wCalf = smoothstep(0.052, 0.095, y) * (1 - smoothstep(0.205, 0.288, y));
        const wThigh = smoothstep(0.205, 0.288, y);

        addSpW(14, legWeight * thighSideL * wThigh);
        addSpW(15, legWeight * calfSideL * wCalf);
        addSpW(16, legWeight * calfSideL * wAnkle);
        addSpW(17, legWeight * calfSideL * wToe);

        addSpW(18, legWeight * (1 - thighSideL) * wThigh);
        addSpW(19, legWeight * (1 - calfSideL) * wCalf);
        addSpW(20, legWeight * (1 - calfSideL) * wAnkle);
        addSpW(21, legWeight * (1 - calfSideL) * wToe);

        addSpW(0, bodyWeight * hipBlend);
      } else {
        const wHips = 1 - smoothstep(0.51, 0.58, y);
        const wLowSpine = smoothstep(0.49, 0.54, y) * (1 - smoothstep(0.59, 0.64, y));
        const wSpine = smoothstep(0.57, 0.61, y) * (1 - smoothstep(0.65, 0.685, y));
        const wSpine2 = smoothstep(0.635, 0.675, y) * (1 - smoothstep(0.79, 0.84, y));
        const wNeck = smoothstep(0.78, 0.82, y) * (1 - smoothstep(0.84, 0.88, y));
        const wHead = smoothstep(0.83, 0.87, y);

        addSpW(0, bodyWeight * wHips);
        addSpW(1, bodyWeight * wLowSpine);
        addSpW(2, bodyWeight * wSpine);
        addSpW(3, bodyWeight * wSpine2);
        addSpW(4, bodyWeight * wNeck);
        addSpW(5, bodyWeight * wHead);
      }

      // Exact measured breast capture (underbust y=0.622 -> collar y=0.780; strictly <= 4 bones per vertex to eliminate culling steps!)
      if (y > 0.618 && y < 0.785 && z > 0.050 && Math.abs(x) < 0.138) {
        const yBreast = smoothstep(0.618, 0.648, y) * (1 - smoothstep(0.745, 0.782, y));
        const zBreast = smoothstep(0.052, 0.098, z);
        const outerGuard = 1 - smoothstep(0.110, 0.136, Math.abs(x));
        const cleavageAnchor = 0.25 + 0.75 * smoothstep(0.004, 0.032, Math.abs(x));
        const dxL = x - 0.058;
        const dxR = x + 0.062;
        const dyL = y - 0.700;
        const dyR = y - 0.698;
        const fallL = x >= -0.014 ? Math.exp(-(dxL * dxL / 0.0036 + dyL * dyL / 0.0034)) : 0;
        const fallR = x <= 0.014 ? Math.exp(-(dxR * dxR / 0.0036 + dyR * dyR / 0.0034)) : 0;
        const mound = Math.min(1.0, Math.max(fallL, fallR) * 1.15);
        const cW = Math.min(0.92, mound * yBreast * zBreast * outerGuard * cleavageAnchor * bodyWeight);
        if (cW > 0.01) {
          const keep = 1 - cW;
          for (let b = 0; b < numBones; b++) spW[base + b] *= keep;
          const tipMix = smoothstep(0.095, 0.146, z);
          const isLeft = fallL >= fallR;
          const mainBone = isLeft ? 22 : 23;
          const tipBone = isLeft ? 24 : 25;
          addSpW(mainBone, cW * (1 - tipMix * 0.40));
          addSpW(tipBone, cW * (tipMix * 0.40));
        }
      }

      if (y > 0.36 && y < 0.508 && Math.abs(x) < 0.142) {
        const dxL = x - 0.070;
        const dxR = x + 0.066;
        const dy = y - 0.458;
        const backMask = smoothstep(0.010, -0.058, z);
        const sideHipMask = smoothstep(0.072, 0.125, Math.abs(x)) * smoothstep(0.075, 0.015, z);
        const centerFade = smoothstep(0.010, 0.035, Math.abs(x));
        const softMask = Math.min(1, backMask + sideHipMask * 0.72) * centerFade * (1 - smoothstep(0.478, 0.508, y));
        if (softMask > 0.01) {
          const fallL = Math.exp(-(dxL * dxL / 0.0036 + dy * dy / 0.0042)) * softMask;
          const fallR = Math.exp(-(dxR * dxR / 0.0036 + dy * dy / 0.0042)) * softMask;
          const gW = Math.min(0.84, Math.max(fallL, fallR) * 0.86);
          if (gW > 0.01) {
            const keep = 1 - gW;
            for (let b = 0; b < numBones; b++) spW[base + b] *= keep;
            const gDenom = Math.max(1e-5, fallL + fallR);
            addSpW(26, gW * (fallL / gDenom));
            addSpW(27, gW * (fallR / gDenom));
          }
        }
      }
    }
  }

  // 5 fast passes of inverse-distance weighted Laplacian smoothing across post-cut manifold
  spW = smoothSkinWeights({
    spW,
    spWTmp: spWNormTmp,
    adjOff,
    adjList,
    adjDist,
    spVertsY,
    nodeCount: origSpCount,
    numBones,
    minFloorY: 0.056,
    minAlphaY: 0.14,
    alphaLow: 0.46,
    alphaHigh: 0.56,
    passes: 5
  });

  // Linearly interpolate smoothed skin weights from parent edge endpoints in creation order so bisected cap edges deform affinely without shear
  for (const { capSp, aSp, bSp, t } of capWeightSpecs) {
    const cBase = capSp * numBones;
    const aBase = aSp * numBones;
    const bBase = bSp * numBones;
    const omt = 1 - t;
    for (let b = 0; b < numBones; b++) {
      spW[cBase + b] = spW[aBase + b] * omt + spW[bBase + b] * t;
    }
  }

  const spTopIdx = new Uint16Array(spCount * 4);
  const spTopW = new Float32Array(spCount * 4);
  for (let s = 0; s < spCount; s++) {
    const base = s * numBones;
    let i0 = 0, w0 = 0, i1 = 0, w1 = 0, i2 = 0, w2 = 0, i3 = 0, w3 = 0;
    for (let b = 0; b < numBones; b++) {
      const wv = spW[base + b];
      if (wv <= 0.0005) continue;
      if (wv > w0) { i3 = i2; w3 = w2; i2 = i1; w2 = w1; i1 = i0; w1 = w0; i0 = b; w0 = wv; }
      else if (wv > w1) { i3 = i2; w3 = w2; i2 = i1; w2 = w1; i1 = b; w1 = wv; }
      else if (wv > w2) { i3 = i2; w3 = w2; i2 = b; w2 = wv; }
      else if (wv > w3) { i3 = b; w3 = wv; }
    }
    let sum = w0 + w1 + w2 + w3;
    if (sum <= 1e-6) { i0 = 0; w0 = 1; sum = 1; }
    const invS = 1 / sum;
    const o4 = s * 4;
    spTopIdx[o4] = i0; spTopIdx[o4 + 1] = i1; spTopIdx[o4 + 2] = i2; spTopIdx[o4 + 3] = i3;
    spTopW[o4] = w0 * invS; spTopW[o4 + 1] = w1 * invS; spTopW[o4 + 2] = w2 * invS; spTopW[o4 + 3] = w3 * invS;
  }

  const finalVCount = bakedGeom.attributes.position.count;
  const skinIndices = new Uint16Array(finalVCount * 4);
  const skinWeights = new Float32Array(finalVCount * 4);
  for (let i = 0; i < finalVCount; i++) {
    const o4 = activeVertToSp[i] * 4;
    const d4 = i * 4;
    skinIndices[d4] = spTopIdx[o4];
    skinIndices[d4 + 1] = spTopIdx[o4 + 1];
    skinIndices[d4 + 2] = spTopIdx[o4 + 2];
    skinIndices[d4 + 3] = spTopIdx[o4 + 3];
    skinWeights[d4] = spTopW[o4];
    skinWeights[d4 + 1] = spTopW[o4 + 1];
    skinWeights[d4 + 2] = spTopW[o4 + 2];
    skinWeights[d4 + 3] = spTopW[o4 + 3];
  }

  bakedGeom.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  bakedGeom.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  let meshMat = primaryMat;
  const totalIdxCount = bakedGeom.index ? bakedGeom.index.count : 0;
  if (capIndexStart >= 0 && capIndexStart < totalIdxCount && primaryMat && !Array.isArray(primaryMat)) {
    // Original sculpt stays FrontSide to prevent inner-shell Z-fighting while cap faces render DoubleSide across sharp creases
    const capMat = primaryMat.clone();
    capMat.side = THREE.DoubleSide;
    bakedGeom.clearGroups();
    bakedGeom.addGroup(0, capIndexStart, 0);
    bakedGeom.addGroup(capIndexStart, totalIdxCount - capIndexStart, 1);
    meshMat = [primaryMat, capMat];
  }

  const skinned = new THREE.SkinnedMesh(bakedGeom, meshMat);
  skinned.name = 'HinataKimonoSkinned';
  skinned.add(hips);
  const skeleton = new THREE.Skeleton(boneList);
  skinned.bind(skeleton);

  const rootGroup = new THREE.Group();
  rootGroup.add(skinned);
  rootGroup.updateMatrixWorld(true);

  return {
    root: rootGroup,
    bones: {
      hips, lowerSpine, spine, spine2, neck, head,
      lClavicle, lUpperArm, lForearm, lHand,
      rClavicle, rUpperArm, rForearm, rHand,
      lThigh, lCalf, lAnkle, lToes,
      rThigh, rCalf, rAnkle, rToes,
      lChest, rChest, lChestTip, rChestTip,
      lGlute, rGlute
    }
  };
}

/**
 * Generalized watertight 28-bone human auto-rigger for static multi-chunk GLBs
 * (supports horizontal T-pose sculpts like Asuka as well as curvy arms-down characters
 * like Hooters Ingrid with soft-body chest & glute springs).
 */
export function buildSyntheticAutoHumanRig(sourceRoot, opts = {}) {
  const {
    modelRotY = 0,
    decimateCell = 0.0085,
    tpose = false,
    centerTorsoZ = false,
    hairGuardZ = null,
    softBody = false,
    armSeedX = 0.135,
    armMinX = 0.088,
    torsoSeedMaxX = 0.092,
    legCutMaxY = 0.41,
    armCutMaxY = 0.67,
    restBake = null,
    namePrefix = 'AutoHuman'
  } = opts;

  sourceRoot.updateMatrixWorld(true);
  const srcRootInv = new THREE.Matrix4().copy(sourceRoot.matrixWorld).invert();
  const rotMat = modelRotY ? new THREE.Matrix4().makeRotationY(modelRotY) : null;

  const srcParts = [];
  let primaryMat = null;
  sourceRoot.traverse((c) => {
    if (!c.isMesh || !c.geometry?.attributes?.position) return;
    if (!primaryMat) primaryMat = Array.isArray(c.material) ? c.material[0] : c.material;
    const g = c.geometry.clone();
    const relMat = new THREE.Matrix4().multiplyMatrices(srcRootInv, c.matrixWorld);
    if (rotMat) relMat.premultiply(rotMat);
    g.applyMatrix4(relMat);
    srcParts.push(g);
  });
  if (!srcParts.length) return null;

  const mergedRaw = srcParts.length === 1 ? srcParts[0] : mergeIndexedGeometries(srcParts);
  for (const p of srcParts) {
    if (p !== mergedRaw) p.dispose?.();
  }
  mergedRaw.computeBoundingBox();
  const rawBox = mergedRaw.boundingBox;
  const h = Math.max(1e-4, rawBox.max.y - rawBox.min.y);

  // Center X along mid-torso midline so slightly asymmetric poses stand balanced over X=0
  const rawPos = mergedRaw.attributes.position;
  let torsoSumX = 0;
  let torsoCnt = 0;
  for (let i = 0; i < rawPos.count; i++) {
    const ny = (rawPos.getY(i) - rawBox.min.y) / h;
    if (ny > 0.42 && ny < 0.72) {
      const vx = (rawPos.getX(i) - (rawBox.min.x + rawBox.max.x) * 0.5) / h;
      if (Math.abs(vx) < 0.085) {
        torsoSumX += rawPos.getX(i);
        torsoCnt++;
      }
    }
  }
  const centerX = (torsoCnt > 0 ? torsoSumX / torsoCnt : (rawBox.min.x + rawBox.max.x) * 0.5) / h;
  let torsoMidZCnt = 0;
  let torsoMidZSum = 0;
  if (centerTorsoZ) {
    for (let i = 0; i < rawPos.count; i++) {
      const ny = (rawPos.getY(i) - rawBox.min.y) / h;
      const vx = (rawPos.getX(i) - centerX * h) / h;
      if (ny > 0.42 && ny < 0.66 && Math.abs(vx) < 0.075) {
        torsoMidZSum += rawPos.getZ(i);
        torsoMidZCnt++;
      }
    }
  }
  const centerZ = (centerTorsoZ && torsoMidZCnt > 0 ? torsoMidZSum / torsoMidZCnt : (rawBox.min.z + rawBox.max.z) * 0.5) / h;

  const normMat = new THREE.Matrix4()
    .makeTranslation(-centerX, 0, -centerZ)
    .multiply(new THREE.Matrix4().makeScale(1 / h, 1 / h, 1 / h))
    .multiply(new THREE.Matrix4().makeTranslation(0, -rawBox.min.y, 0));
  mergedRaw.applyMatrix4(normMat);

  let bakedGeom = decimateCell > 0
    ? decimateGeometry(mergedRaw, decimateCell, { smoothSculpt: true })
    : mergedRaw;
  if (bakedGeom !== mergedRaw) mergedRaw.dispose?.();
  bakedGeom.computeBoundingBox();
  if (!bakedGeom.index) {
    const cnt = bakedGeom.attributes.position.count;
    const seq = new (cnt < 65535 ? Uint16Array : Uint32Array)(cnt);
    for (let i = 0; i < cnt; i++) seq[i] = i;
    bakedGeom.setIndex(new THREE.BufferAttribute(seq, 1));
  }

  const posAttr = bakedGeom.attributes.position;
  const vCount = posAttr.count;
  const spVertsX = [];
  const spVertsY = [];
  const spVertsZ = [];
  const spMap = new Map();
  const vertToSp = new Int32Array(vCount);
  for (let i = 0; i < vCount; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const vz = posAttr.getZ(i);
    const key = packSpatialKey(vx, vy, vz, 50000);
    let sp = spMap.get(key);
    if (sp === undefined) {
      sp = spVertsX.length;
      spMap.set(key, sp);
      spVertsX.push(vx);
      spVertsY.push(vy);
      spVertsZ.push(vz);
    }
    vertToSp[i] = sp;
  }
  const spCount = spVertsX.length;

  const buildCSR = (edgeAllow = null) =>
    buildFastCSR(spCount, spVertsX, spVertsY, spVertsZ, bakedGeom.index.array, vertToSp, edgeAllow);

  const geoScratch = {
    dist: new Float32Array(spCount),
    visited: new Uint8Array(spCount),
    heap: new Int32Array(spCount),
    hPos: new Int32Array(spCount)
  };
  const geodesic = (seeds, adjOff, adjList, adjDist, yMin = -1, yMax = 2) =>
    fastGeodesic(spCount, spVertsY, seeds, adjOff, adjList, adjDist, yMin, yMax, geoScratch);

  // Partition Left/Right legs using ankle seeds + midline-blocked graph so close stances never stretch
  const { adjOff: legOff, adjList: legList, adjDist: legDist } = buildCSR((a, b) => {
    if (spVertsY[a] < legCutMaxY && spVertsY[b] < legCutMaxY) {
      return (spVertsX[a] >= 0) === (spVertsX[b] >= 0);
    }
    return true;
  });
  const legSeedsL = [];
  const legSeedsR = [];
  for (let s = 0; s < spCount; s++) {
    if (spVertsY[s] >= 0.05 && spVertsY[s] <= 0.16) {
      if (spVertsX[s] >= 0.01) legSeedsL.push(s);
      else if (spVertsX[s] <= -0.01) legSeedsR.push(s);
    }
  }
  const dLegL = geodesic(legSeedsL, legOff, legList, legDist, -1, 0.48);
  const dLegR = geodesic(legSeedsR, legOff, legList, legDist, -1, 0.48);
  const spLegSide = new Uint8Array(spCount);
  for (let s = 0; s < spCount; s++) {
    if (spVertsY[s] < legCutMaxY) {
      spLegSide[s] = spVertsX[s] >= 0 ? 1 : 2;
    } else {
      spLegSide[s] = dLegL[s] <= dLegR[s] ? 1 : 2;
    }
  }

  // Detect actual T-pose horizontal arm plane (Y & Z) so pigtails/long hair behind shoulders stay strictly torso/head
  let tposeArmY = 0.790;
  let tposeArmZ = 0.006;
  let tposeMaxArmX = 0.36;
  if (tpose) {
    let sy = 0, sz = 0, sc = 0, mxArm = 0;
    for (let s = 0; s < spCount; s++) {
      const ax = Math.abs(spVertsX[s]);
      const y = spVertsY[s];
      if (ax > Math.max(armSeedX + 0.02, 0.16) && y >= 0.68 && y <= 0.88) {
        sy += y;
        sz += spVertsZ[s];
        sc++;
        if (ax > mxArm) mxArm = ax;
      }
    }
    if (sc > 20) {
      tposeArmY = sy / sc;
      tposeArmZ = sz / sc;
      tposeMaxArmX = Math.max(0.32, mxArm);
    }
  }
  const tposeHairZGuard = tposeArmZ - 0.026;
  const armGeoYMin = tpose ? Math.max(0.68, tposeArmY - 0.045) : 0.40;
  const armGeoYMax = tpose ? Math.min(0.88, tposeArmY + 0.055) : 0.82;

  // Partition Left Arm / Right Arm / Torso
  const { adjOff: rawOff, adjList: rawList, adjDist: rawDist } = buildCSR(null);
  const armSeedsL = [];
  const armSeedsR = [];
  const torsoSeeds = [];
  for (let s = 0; s < spCount; s++) {
    const x = spVertsX[s], y = spVertsY[s], z = spVertsZ[s], ax = Math.abs(x);
    if (tpose) {
      if (Math.abs(y - tposeArmY) <= 0.046 && y <= armGeoYMax && (ax > armSeedX + 0.015 || z >= tposeHairZGuard)) {
        if (x > armSeedX) armSeedsL.push(s);
        else if (x < -armSeedX) armSeedsR.push(s);
      }
      if ((y >= 0.38 && y <= 0.88 && ax < torsoSeedMaxX) || (y >= 0.56 && y <= 0.88 && z < tposeHairZGuard - 0.004 && ax < 0.138)) {
        torsoSeeds.push(s);
      }
    } else {
      if (y >= 0.44 && y <= 0.75 && (hairGuardZ === null || z >= hairGuardZ)) {
        if (x > armSeedX) armSeedsL.push(s);
        else if (x < -armSeedX) armSeedsR.push(s);
      }
      if (
        (y >= 0.36 && y <= 0.80 && ax < torsoSeedMaxX) ||
        (y >= 0.63 && y <= 0.76 && ax < 0.112 && z > 0.04) ||
        (hairGuardZ !== null && y >= 0.44 && y <= 0.86 && z < hairGuardZ - 0.004 && ax < 0.175)
      ) {
        torsoSeeds.push(s);
      }
    }
  }
  const dArmRawL = geodesic(armSeedsL, rawOff, rawList, rawDist, armGeoYMin, armGeoYMax);
  const dArmRawR = geodesic(armSeedsR, rawOff, rawList, rawDist, armGeoYMin, armGeoYMax);
  const dTorRaw = geodesic(torsoSeeds, rawOff, rawList, rawDist, 0.34, 0.88);
  const spArmSide = new Uint8Array(spCount);
  for (let s = 0; s < spCount; s++) {
    const x = spVertsX[s], y = spVertsY[s], z = spVertsZ[s], ax = Math.abs(x);
    if (y < armGeoYMin || y > armGeoYMax) continue;
    if (tpose) {
      if ((ax > armSeedX + 0.015 || z >= tposeHairZGuard) && x > armMinX && dArmRawL[s] < dTorRaw[s]) spArmSide[s] = 1;
      else if ((ax > armSeedX + 0.015 || z >= tposeHairZGuard) && x < -armMinX && dArmRawR[s] < dTorRaw[s]) spArmSide[s] = 2;
    } else if (y <= armCutMaxY && (hairGuardZ === null || z >= hairGuardZ)) {
      if (x > armMinX && dArmRawL[s] < dTorRaw[s]) spArmSide[s] = 1;
      else if (x < -armMinX && dArmRawR[s] < dTorRaw[s]) spArmSide[s] = 2;
    }
  }

  // Drop only seam-crossing triangles between touching ankles/calves or hands/hips and cap resulting cut loops cleanly
  const iaRaw = bakedGeom.index.array;
  const cleanIdx = [];
  const cutSps = new Uint8Array(spCount);
  for (let t = 0; t < iaRaw.length; t += 3) {
    const v0 = iaRaw[t], v1 = iaRaw[t + 1], v2 = iaRaw[t + 2];
    const s0 = vertToSp[v0], s1 = vertToSp[v1], s2 = vertToSp[v2];
    const maxY = Math.max(spVertsY[s0], spVertsY[s1], spVertsY[s2]);
    let drop = false;
    if (maxY < legCutMaxY - 0.04) {
      const l0 = spLegSide[s0], l1 = spLegSide[s1], l2 = spLegSide[s2];
      if (l0 !== l1 || l1 !== l2) drop = true;
    }
    if (!drop && !tpose && maxY <= armCutMaxY) {
      const a0 = spArmSide[s0], a1 = spArmSide[s1], a2 = spArmSide[s2];
      if ((a0 !== a1 || a1 !== a2) && ((a0 > 0) !== (a1 > 0) || (a1 > 0) !== (a2 > 0))) drop = true;
    }
    if (drop) {
      cutSps[s0] = 1; cutSps[s1] = 1; cutSps[s2] = 1;
      continue;
    }
    cleanIdx.push(v0, v1, v2);
  }

  // Seal cut-boundary loops with original boundary vertices (zero T-junctions, zero gaps during movement)
  {
    const edgeUseCount = new Map();
    const cutNextMap = new Map();
    const addHalfEdge = (va, vb) => {
      const sa = vertToSp[va], sb = vertToSp[vb];
      if (sa === sb) return;
      const uKey = sa < sb ? `${sa}_${sb}` : `${sb}_${sa}`;
      edgeUseCount.set(uKey, (edgeUseCount.get(uKey) || 0) + 1);
      if (cutSps[sa] && cutSps[sb]) {
        cutNextMap.set(`${sa}_${sb}`, [va, vb]);
      }
    };
    for (let t = 0; t < cleanIdx.length; t += 3) {
      const a = cleanIdx[t], b = cleanIdx[t + 1], c = cleanIdx[t + 2];
      addHalfEdge(a, b); addHalfEdge(b, c); addHalfEdge(c, a);
    }
    const nextBySp = new Map();
    for (const [k, pair] of cutNextMap.entries()) {
      const sa = vertToSp[pair[0]], sb = vertToSp[pair[1]];
      const uKey = sa < sb ? `${sa}_${sb}` : `${sb}_${sa}`;
      if (edgeUseCount.get(uKey) === 1) {
        let arr = nextBySp.get(sa);
        if (!arr) { arr = []; nextBySp.set(sa, arr); }
        arr.push(pair);
      }
    }
    const usedEdge = new Set();
    for (const [startSp, pairs] of nextBySp.entries()) {
      for (const firstPair of pairs) {
        const firstKey = `${vertToSp[firstPair[0]]}_${vertToSp[firstPair[1]]}`;
        if (usedEdge.has(firstKey)) continue;
        const loop = [firstPair[0]];
        let curSp = vertToSp[firstPair[1]];
        usedEdge.add(firstKey);
        loop.push(firstPair[1]);
        let guard = 0;
        while (curSp !== startSp && guard++ < 84) {
          const outs = nextBySp.get(curSp);
          if (!outs) break;
          let picked = null;
          for (const candidate of outs) {
            const cKey = `${vertToSp[candidate[0]]}_${vertToSp[candidate[1]]}`;
            if (!usedEdge.has(cKey)) { picked = candidate; usedEdge.add(cKey); break; }
          }
          if (!picked) break;
          curSp = vertToSp[picked[1]];
          if (curSp !== startSp) loop.push(picked[1]);
        }
        if (curSp === startSp && loop.length >= 3 && loop.length <= 84) {
          const uvCapAttr = bakedGeom.attributes.uv;
          const vBase = loop[0];
          const sameUv = (va, vb) => !uvCapAttr || (
            Math.abs(uvCapAttr.getX(va) - uvCapAttr.getX(vb)) <= 0.12 &&
            Math.abs(uvCapAttr.getY(va) - uvCapAttr.getY(vb)) <= 0.12
          );
          for (let i = 1; i + 1 < loop.length; i++) {
            const vb = loop[i + 1];
            const vc = loop[i];
            // Only emit cap triangle when all 3 UVs share same island (prevents atlas stripe across knees)
            if (sameUv(vBase, vb) && sameUv(vb, vc) && sameUv(vBase, vc)) {
              cleanIdx.push(vBase, vb, vc);
            }
          }
        }
      }
    }
  }

  const IndexArrType = vCount < 65535 ? Uint16Array : Uint32Array;
  bakedGeom.setIndex(new THREE.BufferAttribute(new IndexArrType(cleanIdx), 1));
  bakedGeom.computeBoundingBox();

  // Build final post-cut adjacency
  const { adjOff, adjList, adjDist } = buildCSR(null);
  const finalLegL = [];
  const finalLegR = [];
  const finalArmL = [];
  const finalArmR = [];
  const finalTor = [];
  for (let s = 0; s < spCount; s++) {
    const x = spVertsX[s], y = spVertsY[s], ax = Math.abs(x);
    if (y >= 0.05 && y <= 0.16) {
      if (spLegSide[s] === 1) finalLegL.push(s);
      else finalLegR.push(s);
    }
    if (spArmSide[s] === 1) finalArmL.push(s);
    else if (spArmSide[s] === 2) finalArmR.push(s);
    else if (
      (y >= 0.36 && y <= 0.84 && ax < torsoSeedMaxX) ||
      (y >= 0.63 && y <= 0.76 && ax < 0.115) ||
      (tpose && y >= 0.56 && y <= 0.88 && spVertsZ[s] < tposeHairZGuard - 0.003 && ax < 0.145) ||
      (!tpose && hairGuardZ !== null && y >= 0.44 && y <= 0.86 && spVertsZ[s] < hairGuardZ - 0.004 && ax < 0.175)
    ) {
      finalTor.push(s);
    }
  }
  const dL = geodesic(finalLegL, adjOff, adjList, adjDist, -1, 0.48);
  const dR = geodesic(finalLegR, adjOff, adjList, adjDist, -1, 0.48);
  const dArmL = geodesic(finalArmL, adjOff, adjList, adjDist, armGeoYMin, 0.88);
  const dArmR = geodesic(finalArmR, adjOff, adjList, adjDist, armGeoYMin, 0.88);
  const dTor = geodesic(finalTor, adjOff, adjList, adjDist, 0.32, 0.88);

  // Measure actual joint centroids directly from model geometry so bones sit dead-center inside limbs & torso
  const avgPt = (pred, fallback) => {
    let sx = 0, sy = 0, sz = 0, c = 0;
    for (let s = 0; s < spCount; s++) {
      const x = spVertsX[s], y = spVertsY[s], z = spVertsZ[s];
      if (pred(s, x, y, z)) { sx += x; sy += y; sz += z; c++; }
    }
    return c > 0 ? [sx / c, sy / c, sz / c] : fallback;
  };
  const clampZ = (z, lo = -0.025, hi = 0.025) => Math.max(lo, Math.min(hi, z));

  const kneeL = avgPt((s, x, y) => spLegSide[s] === 1 && y >= 0.25 && y <= 0.29, [0.075, 0.270, 0]);
  const kneeR = avgPt((s, x, y) => spLegSide[s] === 2 && y >= 0.25 && y <= 0.29, [-0.075, 0.270, 0]);
  const ankleL = avgPt((s, x, y) => spLegSide[s] === 1 && y >= 0.06 && y <= 0.10, [kneeL[0], 0.078, 0]);
  const ankleR = avgPt((s, x, y) => spLegSide[s] === 2 && y >= 0.06 && y <= 0.10, [kneeR[0], 0.078, 0]);
  const shldY = tpose ? tposeArmY : 0.742;
  const armZMid = tpose
    ? tposeArmZ
    : clampZ(avgPt((s, x, y) => Math.abs(x) < 0.08 && y >= 0.70 && y <= 0.78, [0, 0.74, 0])[2]);

  const lShX = tpose ? 0.092 : Math.max(0.115, avgPt((s, x, y) => spArmSide[s] === 1 && y >= 0.56 && y <= 0.62, [0.150, 0.590, -0.02])[0] - 0.015);
  const tposeElbowX = THREE.MathUtils.lerp(lShX, tposeMaxArmX, 0.42);
  const tposeWristX = THREE.MathUtils.lerp(lShX, tposeMaxArmX, 0.74);

  const elbowL = tpose
    ? [tposeElbowX, shldY, armZMid]
    : avgPt((s, x, y) => spArmSide[s] === 1 && y >= 0.56 && y <= 0.62, [0.150, 0.590, -0.02]);
  const elbowR = tpose
    ? [-tposeElbowX, shldY, armZMid]
    : avgPt((s, x, y) => spArmSide[s] === 2 && y >= 0.56 && y <= 0.62, [-0.150, 0.590, -0.02]);
  const handL = tpose
    ? [tposeWristX, shldY, armZMid]
    : avgPt((s, x, y) => spArmSide[s] === 1 && y >= 0.44 && y <= 0.52, [0.155, 0.475, 0.01]);
  const handR = tpose
    ? [-tposeWristX, shldY, armZMid]
    : avgPt((s, x, y) => spArmSide[s] === 2 && y >= 0.44 && y <= 0.52, [-0.155, 0.475, 0.01]);

  let bustPeakZ = 0.095;
  let bustY = 0.702;
  let bustX = 0.048;
  {
    let mxZ = -9, sumY = 0, sumAbsX = 0, bc = 0;
    for (let s = 0; s < spCount; s++) {
      const x = spVertsX[s], y = spVertsY[s], z = spVertsZ[s];
      if (spArmSide[s] === 0 && y > 0.65 && y < 0.77 && Math.abs(x) < 0.105 && z > 0.025) {
        if (z > mxZ) mxZ = z;
        sumY += y; sumAbsX += Math.abs(x); bc++;
      }
    }
    if (bc > 6) {
      bustPeakZ = Math.max(0.055, mxZ);
      bustY = sumY / bc;
      bustX = THREE.MathUtils.clamp(sumAbsX / bc, 0.036, 0.064);
    }
  }

  const hipY = 0.470;
  const hips = new THREE.Bone(); hips.name = 'syn_hips'; hips.position.set(0, hipY, 0);
  const lowerSpine = new THREE.Bone(); lowerSpine.name = 'syn_lowerSpine'; lowerSpine.position.set(0, 0.075, 0);
  const spine = new THREE.Bone(); spine.name = 'syn_spine'; spine.position.set(0, 0.082, 0);
  const spine2 = new THREE.Bone(); spine2.name = 'syn_spine2'; spine2.position.set(0, 0.095, 0); // y = 0.722
  const neck = new THREE.Bone(); neck.name = 'syn_neck'; neck.position.set(0, 0.098, 0);
  const head = new THREE.Bone(); head.name = 'syn_head'; head.position.set(0, 0.055, 0);
  hips.add(lowerSpine); lowerSpine.add(spine); spine.add(spine2); spine2.add(neck); neck.add(head);

  const spine2Y = 0.722;
  const lChest = new THREE.Bone(); lChest.name = 'syn_lChest'; lChest.position.set(bustX, bustY - spine2Y, Math.max(0.04, bustPeakZ - 0.058));
  const rChest = new THREE.Bone(); rChest.name = 'syn_rChest'; rChest.position.set(-bustX, bustY - spine2Y, Math.max(0.04, bustPeakZ - 0.058));
  const lChestTip = new THREE.Bone(); lChestTip.name = 'syn_lChestTip'; lChestTip.position.set(0, -0.010, 0.044);
  const rChestTip = new THREE.Bone(); rChestTip.name = 'syn_rChestTip'; rChestTip.position.set(0, -0.010, 0.044);
  lChest.add(lChestTip); rChest.add(rChestTip);
  spine2.add(lChest, rChest);

  const lGlute = new THREE.Bone(); lGlute.name = 'syn_lGlute'; lGlute.position.set(0.055, 0, -0.048);
  const rGlute = new THREE.Bone(); rGlute.name = 'syn_rGlute'; rGlute.position.set(-0.055, 0, -0.048);
  hips.add(lGlute, rGlute);

  const lClavicle = new THREE.Bone(); lClavicle.name = 'syn_lClavicle'; lClavicle.position.set(0.032, shldY - spine2Y, armZMid * 0.5);
  const lUpperArm = new THREE.Bone(); lUpperArm.name = 'syn_lUpperArm'; lUpperArm.position.set(lShX - 0.032, 0, armZMid * 0.5);
  const lForearm = new THREE.Bone(); lForearm.name = 'syn_lForearm'; lForearm.position.set(elbowL[0] - lShX, elbowL[1] - shldY, elbowL[2] - armZMid);
  const lHand = new THREE.Bone(); lHand.name = 'syn_lHand'; lHand.position.set(handL[0] - elbowL[0], handL[1] - elbowL[1], handL[2] - elbowL[2]);
  lClavicle.add(lUpperArm); lUpperArm.add(lForearm); lForearm.add(lHand);

  const rClavicle = new THREE.Bone(); rClavicle.name = 'syn_rClavicle'; rClavicle.position.set(-0.032, shldY - spine2Y, armZMid * 0.5);
  const rShX = -lShX;
  const rUpperArm = new THREE.Bone(); rUpperArm.name = 'syn_rUpperArm'; rUpperArm.position.set(rShX + 0.032, 0, armZMid * 0.5);
  const rForearm = new THREE.Bone(); rForearm.name = 'syn_rForearm'; rForearm.position.set(elbowR[0] - rShX, elbowR[1] - shldY, elbowR[2] - armZMid);
  const rHand = new THREE.Bone(); rHand.name = 'syn_rHand'; rHand.position.set(handR[0] - elbowR[0], handR[1] - elbowR[1], handR[2] - elbowR[2]);
  rClavicle.add(rUpperArm); rUpperArm.add(rForearm); rForearm.add(rHand);
  spine2.add(lClavicle, rClavicle);

  const lThigh = new THREE.Bone(); lThigh.name = 'syn_lThigh'; lThigh.position.set(Math.max(0.038, kneeL[0] * 0.72), -0.015, 0);
  const lCalf = new THREE.Bone(); lCalf.name = 'syn_lCalf'; lCalf.position.set(kneeL[0] - lThigh.position.x, kneeL[1] - (hipY - 0.015), kneeL[2]);
  const lAnkle = new THREE.Bone(); lAnkle.name = 'syn_lAnkle'; lAnkle.position.set(ankleL[0] - kneeL[0], ankleL[1] - kneeL[1], ankleL[2] - kneeL[2]);
  const lToes = new THREE.Bone(); lToes.name = 'syn_lToes'; lToes.position.set(0, -0.044, 0.045);
  lThigh.add(lCalf); lCalf.add(lAnkle); lAnkle.add(lToes);

  const rThigh = new THREE.Bone(); rThigh.name = 'syn_rThigh'; rThigh.position.set(Math.min(-0.038, kneeR[0] * 0.72), -0.015, 0);
  const rCalf = new THREE.Bone(); rCalf.name = 'syn_rCalf'; rCalf.position.set(kneeR[0] - rThigh.position.x, kneeR[1] - (hipY - 0.015), kneeR[2]);
  const rAnkle = new THREE.Bone(); rAnkle.name = 'syn_rAnkle'; rAnkle.position.set(ankleR[0] - kneeR[0], ankleR[1] - kneeR[1], ankleR[2] - kneeR[2]);
  const rToes = new THREE.Bone(); rToes.name = 'syn_rToes'; rToes.position.set(0, -0.044, 0.045);
  rThigh.add(rCalf); rCalf.add(rAnkle); rAnkle.add(rToes);
  hips.add(lThigh, rThigh);

  const boneList = [
    hips, lowerSpine, spine, spine2, neck, head,
    lClavicle, lUpperArm, lForearm, lHand,
    rClavicle, rUpperArm, rForearm, rHand,
    lThigh, lCalf, lAnkle, lToes,
    rThigh, rCalf, rAnkle, rToes,
    lChest, rChest, lChestTip, rChestTip,
    lGlute, rGlute
  ];

  const numBones = boneList.length;
  let spW = new Float32Array(spCount * numBones);
  let spWTmp = new Float32Array(spCount * numBones);

  for (let s = 0; s < spCount; s++) {
    const x = spVertsX[s], y = spVertsY[s], z = spVertsZ[s], ax = Math.abs(x);
    const base = s * numBones;
    const addW = (bIdx, val) => { if (val > 0.001) spW[base + bIdx] += val; };

    let isArm = 0;
    if (y >= armGeoYMin && y <= 0.87 && (spArmSide[s] > 0 || ax > armMinX)) {
      const dA = x >= 0 ? dArmL[s] : dArmR[s];
      const dT = dTor[s];
      const isOuterArm = tpose && ax > armSeedX + 0.012 && Math.abs(y - tposeArmY) <= 0.048;
      const hairGuard = tpose
        ? (isOuterArm ? 1 : smoothstep(tposeHairZGuard - 0.012, tposeHairZGuard + 0.010, z))
        : (hairGuardZ !== null ? smoothstep(hairGuardZ - 0.012, hairGuardZ + 0.008, z) : 1);
      const pitGuard = tpose ? smoothstep(tposeArmY - 0.046, tposeArmY - 0.014, y) : 1;
      const centerGuard = tpose ? smoothstep(0.070, 0.098, ax) : 1;
      if (isOuterArm) {
        isArm = 1;
      } else if (dA < 1e8 && dT < 1e8) {
        isArm = smoothstep(-0.075, 0.075, dT - dA) * hairGuard * pitGuard * centerGuard;
      } else if (dA < 1e8) {
        isArm = hairGuard * pitGuard * centerGuard;
      }
      if (!tpose && y <= armCutMaxY - 0.02) {
        isArm = spArmSide[s] > 0 ? hairGuard : 0;
      }
    }
    const bodyW = 1 - isArm;

    if (isArm > 0.001) {
      const isLeft = x >= 0;
      const bClav = isLeft ? 6 : 10, bUp = isLeft ? 7 : 11, bFore = isLeft ? 8 : 12, bHand = isLeft ? 9 : 13;
      if (tpose) {
        const wClav = isArm * (1 - smoothstep(lShX - 0.014, lShX + 0.024, ax));
        const wUp = isArm * smoothstep(lShX - 0.014, lShX + 0.024, ax) * (1 - smoothstep(tposeElbowX - 0.018, tposeElbowX + 0.018, ax));
        const wFore = isArm * smoothstep(tposeElbowX - 0.018, tposeElbowX + 0.018, ax) * (1 - smoothstep(tposeWristX - 0.018, tposeWristX + 0.018, ax));
        const wHand = isArm * smoothstep(tposeWristX - 0.018, tposeWristX + 0.018, ax);
        addW(bClav, wClav); addW(bUp, wUp); addW(bFore, wFore); addW(bHand, wHand);
      } else {
        const elbY = isLeft ? elbowL[1] : elbowR[1];
        const hndY = isLeft ? handL[1] : handR[1];
        const wClav = isArm * smoothstep(0.68, 0.76, y) * (1 - smoothstep(0.11, 0.15, ax));
        const wUp = (isArm - wClav) * smoothstep(elbY - 0.035, elbY + 0.035, y);
        const wFore = (isArm - wClav) * (1 - smoothstep(elbY - 0.035, elbY + 0.035, y)) * smoothstep(hndY - 0.025, hndY + 0.035, y);
        const wHand = (isArm - wClav) * (1 - smoothstep(hndY - 0.025, hndY + 0.035, y));
        addW(bClav, wClav); addW(bUp, wUp); addW(bFore, wFore); addW(bHand, wHand);
      }
    }

    if (bodyW > 0.001) {
      if (y < 0.48) {
        const hardL = spLegSide[s] === 1 ? 1 : 0;
        const geoL = smoothstep(-0.14, 0.14, dR[s] - dL[s]);
        const ramp = smoothstep(0.22, 0.38, y);
        const sideL = hardL * (1 - ramp) + geoL * ramp;
        const hipBlend = smoothstep(0.34, 0.47, y);
        const legW = bodyW * (1 - hipBlend);

        const wToe = (1 - smoothstep(0.025, 0.055, y)) * smoothstep(0.015, 0.050, z);
        const wAnkle = (1 - smoothstep(0.052, 0.095, y)) * (1 - wToe);
        const wCalf = smoothstep(0.052, 0.095, y) * (1 - smoothstep(0.22, 0.29, y));
        const wThigh = smoothstep(0.22, 0.29, y);

        addW(14, legW * sideL * wThigh); addW(15, legW * hardL * wCalf); addW(16, legW * hardL * wAnkle); addW(17, legW * hardL * wToe);
        addW(18, legW * (1 - sideL) * wThigh); addW(19, legW * (1 - hardL) * wCalf); addW(20, legW * (1 - hardL) * wAnkle); addW(21, legW * (1 - hardL) * wToe);
        addW(0, bodyW * hipBlend);
      } else {
        const wHips = 1 - smoothstep(0.51, 0.58, y);
        const wLowSpine = smoothstep(0.49, 0.54, y) * (1 - smoothstep(0.59, 0.64, y));
        const wSpine = smoothstep(0.57, 0.61, y) * (1 - smoothstep(0.65, 0.685, y));
        const wSpine2 = smoothstep(0.635, 0.675, y) * (1 - smoothstep(0.79, 0.84, y));
        const wNeck = smoothstep(0.78, 0.82, y) * (1 - smoothstep(0.84, 0.88, y));
        const wHead = smoothstep(0.83, 0.87, y);
        addW(0, bodyW * wHips); addW(1, bodyW * wLowSpine); addW(2, bodyW * wSpine);
        addW(3, bodyW * wSpine2); addW(4, bodyW * wNeck); addW(5, bodyW * wHead);
      }

      if (softBody && y > 0.62 && y < 0.785 && z > 0.018 && ax < 0.130) {
        const yB = smoothstep(0.62, 0.66, y) * (1 - smoothstep(0.76, 0.79, y));
        const zB = smoothstep(0.018, Math.min(0.095, bustPeakZ * 0.80), z);
        const dxL = x - bustX, dxR = x + bustX, dy = y - bustY;
        const fallL = x >= -0.012 ? Math.exp(-(dxL * dxL / 0.0032 + dy * dy / 0.0032)) : 0;
        const fallR = x <= 0.012 ? Math.exp(-(dxR * dxR / 0.0032 + dy * dy / 0.0032)) : 0;
        const cW = Math.min(0.88, Math.max(fallL, fallR) * 1.10 * yB * zB * bodyW);
        if (cW > 0.01) {
          const keep = 1 - cW;
          for (let b = 0; b < numBones; b++) spW[base + b] *= keep;
          const tipMix = smoothstep(bustPeakZ * 0.68, bustPeakZ, z);
          const isLeft = fallL >= fallR;
          addW(isLeft ? 22 : 23, cW * (1 - tipMix * 0.40));
          addW(isLeft ? 24 : 25, cW * (tipMix * 0.40));
        }
      }

      if (softBody && y > 0.37 && y < 0.52 && z < 0.006 && ax < 0.138) {
        const backMask = smoothstep(0.006, -0.044, z) * smoothstep(0.008, 0.030, ax) * (1 - smoothstep(0.48, 0.52, y));
        const dxL = x - 0.055, dxR = x + 0.055, dy = y - 0.455;
        const fallL = Math.exp(-(dxL * dxL / 0.0034 + dy * dy / 0.0038)) * backMask;
        const fallR = Math.exp(-(dxR * dxR / 0.0034 + dy * dy / 0.0038)) * backMask;
        const gW = Math.min(0.82, Math.max(fallL, fallR) * 0.85 * bodyW);
        if (gW > 0.01) {
          const keep = 1 - gW;
          for (let b = 0; b < numBones; b++) spW[base + b] *= keep;
          const den = Math.max(1e-5, fallL + fallR);
          addW(26, gW * (fallL / den));
          addW(27, gW * (fallR / den));
        }
      }
    }
  }

  spW = smoothSkinWeights({
    spW,
    spWTmp,
    adjOff,
    adjList,
    adjDist,
    spVertsY,
    nodeCount: spCount,
    numBones,
    minFloorY: 0.05,
    minAlphaY: 0.14,
    alphaLow: 0.44,
    alphaHigh: 0.54,
    passes: 5
  });

  const skinIndices = new Uint16Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);
  for (let i = 0; i < vCount; i++) {
    const base = vertToSp[i] * numBones;
    let i0 = 0, w0 = 0, i1 = 0, w1 = 0, i2 = 0, w2 = 0, i3 = 0, w3 = 0;
    for (let b = 0; b < numBones; b++) {
      const wv = spW[base + b];
      if (wv <= 0.0005) continue;
      if (wv > w0) { i3 = i2; w3 = w2; i2 = i1; w2 = w1; i1 = i0; w1 = w0; i0 = b; w0 = wv; }
      else if (wv > w1) { i3 = i2; w3 = w2; i2 = i1; w2 = w1; i1 = b; w1 = wv; }
      else if (wv > w2) { i3 = i2; w3 = w2; i2 = b; w2 = wv; }
      else if (wv > w3) { i3 = b; w3 = wv; }
    }
    let sum = w0 + w1 + w2 + w3;
    if (sum <= 1e-6) { i0 = 0; w0 = 1; sum = 1; }
    const invS = 1 / sum;
    const d4 = i * 4;
    skinIndices[d4] = i0; skinIndices[d4 + 1] = i1; skinIndices[d4 + 2] = i2; skinIndices[d4 + 3] = i3;
    skinWeights[d4] = w0 * invS; skinWeights[d4 + 1] = w1 * invS; skinWeights[d4 + 2] = w2 * invS; skinWeights[d4 + 3] = w3 * invS;
  }

  bakedGeom.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  bakedGeom.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  hips.updateMatrixWorld(true);
  if (restBake) {
    const origInverses = boneList.map((b) => new THREE.Matrix4().copy(b.matrixWorld).invert());
    if (restBake.clavDrop) {
      lClavicle.rotation.z = -restBake.clavDrop;
      rClavicle.rotation.z = restBake.clavDrop;
    }
    if (restBake.armDrop) {
      lUpperArm.rotation.z = -restBake.armDrop;
      rUpperArm.rotation.z = restBake.armDrop;
    }
    if (restBake.elbowBend) {
      hips.updateMatrixWorld(true);
      const qP = new THREE.Quaternion();
      const lAxis = new THREE.Vector3();
      for (const fb of [lForearm, rForearm]) {
        fb.parent.getWorldQuaternion(qP);
        lAxis.copy(_charRight).applyQuaternion(qP.invert()).normalize();
        fb.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(lAxis, restBake.elbowBend));
      }
    }
    if (restBake.legInward) {
      lThigh.rotation.z = -restBake.legInward;
      rThigh.rotation.z = restBake.legInward;
      const aRoll = restBake.ankleCounterRoll ?? (restBake.legInward * 0.85);
      lAnkle.rotation.z = aRoll;
      rAnkle.rotation.z = -aRoll;
    }
    if (restBake.kneeFlex) {
      lCalf.rotation.x = restBake.kneeFlex;
      rCalf.rotation.x = restBake.kneeFlex;
    }
    hips.updateMatrixWorld(true);

    const boneMats = boneList.map((b, idx) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, origInverses[idx]));
    const normAttr = bakedGeom.attributes.normal;
    const pArr = posAttr.array;
    const nArr = normAttr ? normAttr.array : null;
    for (let i = 0; i < vCount; i++) {
      const d4 = i * 4;
      const i0 = skinIndices[d4], i1 = skinIndices[d4 + 1], i2 = skinIndices[d4 + 2], i3 = skinIndices[d4 + 3];
      const w0 = skinWeights[d4], w1 = skinWeights[d4 + 1], w2 = skinWeights[d4 + 2], w3 = skinWeights[d4 + 3];
      const p3 = i * 3;
      const px = pArr[p3], py = pArr[p3 + 1], pz = pArr[p3 + 2];
      let ox = 0, oy = 0, oz = 0;
      const accumPos = (bi, wi) => {
        if (wi <= 0) return;
        const e = boneMats[bi].elements;
        ox += (e[0] * px + e[4] * py + e[8] * pz + e[12]) * wi;
        oy += (e[1] * px + e[5] * py + e[9] * pz + e[13]) * wi;
        oz += (e[2] * px + e[6] * py + e[10] * pz + e[14]) * wi;
      };
      accumPos(i0, w0); accumPos(i1, w1); accumPos(i2, w2); accumPos(i3, w3);
      pArr[p3] = ox; pArr[p3 + 1] = oy; pArr[p3 + 2] = oz;

      if (nArr) {
        const nx = nArr[p3], ny = nArr[p3 + 1], nz = nArr[p3 + 2];
        let onx = 0, ony = 0, onz = 0;
        const accumNorm = (bi, wi) => {
          if (wi <= 0) return;
          const e = boneMats[bi].elements;
          onx += (e[0] * nx + e[4] * ny + e[8] * nz) * wi;
          ony += (e[1] * nx + e[5] * ny + e[9] * nz) * wi;
          onz += (e[2] * nx + e[6] * ny + e[10] * nz) * wi;
        };
        accumNorm(i0, w0); accumNorm(i1, w1); accumNorm(i2, w2); accumNorm(i3, w3);
        const nLen = Math.hypot(onx, ony, onz) || 1;
        nArr[p3] = onx / nLen; nArr[p3 + 1] = ony / nLen; nArr[p3 + 2] = onz / nLen;
      }
    }
    bakedGeom.computeBoundingBox();
    const dyFloor = -bakedGeom.boundingBox.min.y;
    if (Math.abs(dyFloor) > 1e-6) {
      for (let i = 0; i < vCount; i++) pArr[i * 3 + 1] += dyFloor;
    }
    posAttr.needsUpdate = true;
    if (normAttr) normAttr.needsUpdate = true;
    bakedGeom.computeBoundingBox();
    bakedGeom.computeBoundingSphere();

    // Align every bone in the new resting bind pose cleanly to character axes (identity quaternion)
    const newWorldPts = boneList.map((b) => {
      const wp = new THREE.Vector3().setFromMatrixPosition(b.matrixWorld);
      wp.y += dyFloor;
      return wp;
    });
    const boneIdxMap = new Map(boneList.map((b, idx) => [b, idx]));
    for (let bi = 0; bi < boneList.length; bi++) {
      const b = boneList[bi];
      b.quaternion.identity();
      b.rotation.set(0, 0, 0);
      b.scale.set(1, 1, 1);
      const pIdx = boneIdxMap.get(b.parent);
      if (pIdx === undefined) {
        b.position.copy(newWorldPts[bi]);
      } else {
        b.position.subVectors(newWorldPts[bi], newWorldPts[pIdx]);
      }
    }
    hips.updateMatrixWorld(true);
  }

  const skinned = new THREE.SkinnedMesh(bakedGeom, primaryMat);
  skinned.name = `${namePrefix}Skinned`;
  skinned.add(hips);
  skinned.bind(new THREE.Skeleton(boneList));

  const rootGroup = new THREE.Group();
  rootGroup.add(skinned);
  rootGroup.updateMatrixWorld(true);

  return {
    root: rootGroup,
    bones: {
      hips, lowerSpine, spine, spine2, neck, head,
      lClavicle, lUpperArm, lForearm, lHand,
      rClavicle, rUpperArm, rForearm, rHand,
      lThigh, lCalf, lAnkle, lToes,
      rThigh, rCalf, rAnkle, rToes,
      lChest, rChest, lChestTip, rChestTip,
      lGlute, rGlute
    }
  };
}

/**
 * Adds dedicated lGlute / rGlute child bones onto an existing SkinnedMesh hierarchy
 * (used on Hinata so both rear cheeks + bikini panty deform smoothly & bounce realistically).
 */
export function enhanceHinataGlutes(modelRoot, hipsBone) {
  if (!hipsBone) return { lGlute: null, rGlute: null };

  modelRoot.updateMatrixWorld(true);
  _invRoot.copy(modelRoot.matrixWorld).invert();

  const hipCharPos = new THREE.Vector3();
  hipsBone.getWorldPosition(hipCharPos).applyMatrix4(_invRoot);

  // Determine normalized total height for scale-invariant radii
  const fullBox = new THREE.Box3().setFromObject(modelRoot);
  const height = Math.max(1e-4, fullBox.max.y - fullBox.min.y);

  // Add glute bones in hips local space (placed behind hips center, left & right)
  const lGlute = new THREE.Bone();
  lGlute.name = 'soft_lGlute';
  const rGlute = new THREE.Bone();
  rGlute.name = 'soft_rGlute';

  const invHips = new THREE.Matrix4().copy(hipsBone.matrixWorld).invert();
  const lWorldPos = hipCharPos.clone().add(new THREE.Vector3(height * 0.042, -height * 0.015, -height * 0.042)).applyMatrix4(modelRoot.matrixWorld);
  const rWorldPos = hipCharPos.clone().add(new THREE.Vector3(-height * 0.042, -height * 0.015, -height * 0.042)).applyMatrix4(modelRoot.matrixWorld);
  lGlute.position.copy(lWorldPos.applyMatrix4(invHips));
  rGlute.position.copy(rWorldPos.applyMatrix4(invHips));

  hipsBone.add(lGlute, rGlute);
  modelRoot.updateMatrixWorld(true);

  const processedSkeletons = new Set();
  const lInv = new THREE.Matrix4().copy(lGlute.matrixWorld).invert();
  const rInv = new THREE.Matrix4().copy(rGlute.matrixWorld).invert();

  modelRoot.traverse((child) => {
    if (!child.isSkinnedMesh || !child.geometry || !child.skeleton) return;
    const skel = child.skeleton;
    let lIdx = skel.bones.indexOf(lGlute);
    let rIdx = skel.bones.indexOf(rGlute);
    if (!processedSkeletons.has(skel) && lIdx === -1) {
      skel.bones.push(lGlute, rGlute);
      skel.boneInverses.push(lInv.clone(), rInv.clone());
      lIdx = skel.bones.length - 2;
      rIdx = skel.bones.length - 1;
      processedSkeletons.add(skel);
    }
    if (lIdx < 0 || rIdx < 0) return;

    // Clone geometry so cached GLTF template isn't mutated
    child.geometry = child.geometry.clone();
    const geom = child.geometry;
    const posAttr = geom.attributes.position;
    const idxAttr = geom.attributes.skinIndex;
    const wtAttr = geom.attributes.skinWeight;
    if (!posAttr || !idxAttr || !wtAttr) return;

    // Re-express each vertex in modelRoot character space via bindMatrix * meshWorld
    const meshToChar = new THREE.Matrix4().multiplyMatrices(_invRoot, child.matrixWorld);

    const spreadX = height * 0.060;
    const spreadY = height * 0.075;
    const backStart = hipCharPos.z - height * 0.005;
    const backFull = hipCharPos.z - height * 0.048;

    for (let i = 0; i < posAttr.count; i++) {
      _vtx.fromBufferAttribute(posAttr, i).applyMatrix4(meshToChar);
      const dy = _vtx.y - (hipCharPos.y - height * 0.012);
      if (Math.abs(dy) > spreadY * 1.4 || _vtx.z > backStart) continue;

      const backFactor = smoothstep(backStart, backFull, _vtx.z);
      if (backFactor <= 0.01) continue;

      const dxL = _vtx.x - height * 0.042;
      const dxR = _vtx.x + height * 0.042;
      const fallL = Math.exp(-(dxL * dxL / (spreadX * spreadX) + dy * dy / (spreadY * spreadY))) * backFactor;
      const fallR = Math.exp(-(dxR * dxR / (spreadX * spreadX) + dy * dy / (spreadY * spreadY))) * backFactor;
      const gW = Math.min(0.68, Math.max(fallL, fallR) * 0.72);
      if (gW <= 0.015) continue;

      const targetBone = fallL >= fallR ? lIdx : rIdx;
      const w0 = wtAttr.getX(i), w1 = wtAttr.getY(i), w2 = wtAttr.getZ(i), w3 = wtAttr.getW(i);
      const i0 = idxAttr.getX(i), i1 = idxAttr.getY(i), i2 = idxAttr.getZ(i), i3 = idxAttr.getW(i);

      // Replace smallest influence with the glute spring bone
      const pairs = [
        [i0, w0 * (1 - gW)],
        [i1, w1 * (1 - gW)],
        [i2, w2 * (1 - gW)],
        [i3, w3 * (1 - gW)]
      ].sort((a, b) => b[1] - a[1]);
      pairs[3] = [targetBone, gW];

      const sum = pairs[0][1] + pairs[1][1] + pairs[2][1] + pairs[3][1];
      const invS = sum > 1e-6 ? 1 / sum : 1;
      idxAttr.setXYZW(i, pairs[0][0], pairs[1][0], pairs[2][0], pairs[3][0]);
      wtAttr.setXYZW(i, pairs[0][1] * invS, pairs[1][1] * invS, pairs[2][1] * invS, pairs[3][1] * invS);
    }
    idxAttr.needsUpdate = true;
    wtAttr.needsUpdate = true;
  });

  return { lGlute, rGlute };
}

/**
 * Second-order damped spring bank for chest (L/R) and glutes (L/R).
 * Reacts physically to jump acceleration, landing shocks, running cadence, and vehicle bumps.
 */
export class SoftBodySpringBank {
  constructor() {
    this.lChest = { p: new THREE.Vector3(), v: new THREE.Vector3() };
    this.rChest = { p: new THREE.Vector3(), v: new THREE.Vector3() };
    this.lGlute = { p: new THREE.Vector3(), v: new THREE.Vector3() };
    this.rGlute = { p: new THREE.Vector3(), v: new THREE.Vector3() };
    this.prevVelY = 0;
    this.stridePhase = 0;
  }

  reset() {
    for (const s of [this.lChest, this.rChest, this.lGlute, this.rGlute]) {
      s.p.set(0, 0, 0);
      s.v.set(0, 0, 0);
    }
    this.prevVelY = 0;
  }

  /**
   * Step spring physics with vertical/lateral acceleration impulses.
   * @param {number} dt
   * @param {object} params
   */
  step(dt, {
    velY = 0,
    speed = 0,
    steer = 0,
    accelLong = 0,
    isMoving = false,
    isGrounded = true,
    isSeated = false,
    roadBump = 0,
    landingShock = 0,
    jumpTakeoffShock = 0,
    gaitPhase = null,
    turnYawVel = 0
  }) {
    const safeDt = Math.min(0.045, Math.max(0.001, dt));
    const dvY = (velY - this.prevVelY) / safeDt;
    this.prevVelY = velY;

    if (typeof gaitPhase === 'number' && isMoving && !isSeated) {
      this.stridePhase = gaitPhase;
    } else if (isMoving && !isSeated) {
      this.stridePhase += safeDt * (speed > 4.2 ? 11.4 : 7.8);
    } else if (isSeated) {
      this.stridePhase += safeDt * Math.min(22, 4.5 + speed * 0.30);
    } else {
      this.stridePhase += safeDt * 1.9;
    }

    // Step-synced footfall impact + jump takeoff/apex/landing boob bounce + calm breathing rise in idle
    const airRelPhase = !isGrounded && !isSeated
      ? THREE.MathUtils.clamp((6.1 - velY) * 0.44, 0, Math.PI * 1.45)
      : 0;
    const airHangLift = !isGrounded && !isSeated
      ? Math.sin(airRelPhase) * 8.2 + THREE.MathUtils.clamp(velY * 0.72, -4.5, 5.2)
      : 0;
    const accelY = THREE.MathUtils.clamp(dvY + landingShock * 28 + jumpTakeoffShock * 24, -44, 44);
    const walkAmp = isMoving && isGrounded ? (speed > 4.2 ? 7.4 : 3.8) : 0;
    const strideYLeft = Math.sin(this.stridePhase * 2 - 0.35) * walkAmp + Math.sin(this.stridePhase - 0.40) * walkAmp * 0.18;
    const strideYRight = Math.sin(this.stridePhase * 2 - 0.35) * walkAmp - Math.sin(this.stridePhase - 0.40) * walkAmp * 0.18;
    const airSway = !isGrounded && !isSeated ? Math.cos(airRelPhase) * 1.8 : 0;
    const strideSway = isMoving && isGrounded
      ? Math.cos(this.stridePhase - 0.30) * (speed > 4.2 ? 3.8 : 2.1)
      : Math.sin(this.stridePhase * 0.5) * 0.32 + airSway;
    const idleBreathY = !isMoving && isGrounded ? Math.sin(this.stridePhase * 1.05) * 0.55 : 0;

    // In-car bounce: engine rumble + curb bumps + suspension jolt + forward/back G surge
    const carJolt = isSeated
      ? roadBump * 11.5 + Math.sin(this.stridePhase) * Math.min(4.2, 0.8 + speed * 0.055)
      : 0;
    const turnSway = !isSeated ? THREE.MathUtils.clamp(-turnYawVel * 0.25, -1.0, 1.0) : 0;
    const latForce = isSeated
      ? THREE.MathUtils.clamp(-steer * Math.min(1, speed / 15) * 5.4, -6.2, 6.2)
      : strideSway + turnSway;

    const chestBaseY = -accelY * 0.17 + airHangLift * 0.34 - carJolt * 0.24 + idleBreathY;
    const chestZ = isSeated
      ? -accelLong * 0.22
      : isMoving || !isGrounded
        ? Math.abs(strideYLeft) * 0.15 + (!isGrounded ? 0.85 : 0.55)
        : Math.sin(this.stridePhase * 1.05) * 0.28;
    const hipBaseY = -accelY * 0.15 + airHangLift * 0.24 - carJolt * 0.22;
    const hipZ = isSeated ? accelLong * 0.12 : -Math.abs(strideYLeft) * 0.12 - (isMoving ? 0.40 : 0);

    // 2 substeps for lively underdamped soft-tissue bounce without over-stretching (~4.5-6cm walk, ~8-10cm run/jump)
    const dampChest = !isGrounded && !isSeated ? 4.1 : 5.8;
    const subDt = safeDt * 0.5;
    for (let s = 0; s < 2; s++) {
      this._integrate(this.lChest, subDt, latForce + strideSway * 0.38, chestBaseY - strideYLeft * 0.30 + airSway * 0.45, chestZ, 152, dampChest);
      this._integrate(this.rChest, subDt, latForce - strideSway * 0.38, chestBaseY * 0.97 - strideYRight * 0.30 - airSway * 0.45, chestZ * 0.95, 148, dampChest - 0.15);
      this._integrate(this.lGlute, subDt, latForce * 1.22 + strideSway * 0.60, hipBaseY - strideYLeft * 0.28, hipZ, 146, 5.7);
      this._integrate(this.rGlute, subDt, latForce * 1.22 - strideSway * 0.60, hipBaseY * 0.97 - strideYRight * 0.28, hipZ, 150, 5.8);
    }
  }

  _integrate(spring, dt, fx, fy, fz, stiffness, damping) {
    const ax = -stiffness * spring.p.x - damping * spring.v.x + fx;
    const ay = -stiffness * spring.p.y - damping * spring.v.y + fy;
    const az = -stiffness * spring.p.z - damping * spring.v.z + fz;
    spring.v.x += ax * dt;
    spring.v.y += ay * dt;
    spring.v.z += az * dt;
    spring.p.x = THREE.MathUtils.clamp(spring.p.x + spring.v.x * dt, -0.026, 0.026);
    spring.p.y = THREE.MathUtils.clamp(spring.p.y + spring.v.y * dt, -0.032, 0.032);
    spring.p.z = THREE.MathUtils.clamp(spring.p.z + spring.v.z * dt, -0.026, 0.026);
  }
}

/**
 * Resets tracked bones (single bones and array chains like hairBack) to bind-pose quaternions.
 */
export function resetBonesToBindPose(bones, bindQuats) {
  for (const [key, entry] of Object.entries(bones)) {
    if (!entry || !bindQuats[key]) continue;
    if (Array.isArray(entry)) {
      const qArr = bindQuats[key];
      for (let i = 0; i < entry.length; i++) {
        if (Array.isArray(entry[i])) {
          for (let j = 0; j < entry[i].length; j++) {
            if (entry[i][j] && qArr[i]?.[j]) entry[i][j].quaternion.copy(qArr[i][j]);
          }
        } else if (entry[i] && qArr[i]) {
          entry[i].quaternion.copy(qArr[i]);
        }
      }
    } else {
      entry.quaternion.copy(bindQuats[key]);
    }
  }
}

/**
 * Second-order postural inertia, turn banking, landing crouch-absorb, and flowing hair dynamics
 * so procedural human characters move with realistic weight, anticipation, and follow-through.
 */
export class HumanPhysicsDriver {
  constructor(phaseOffset = 0) {
    this.time = phaseOffset;
    this.gaitPhase = 0;
    this.moveBlend = 0;
    this.runBlend = 0;
    this.airBlend = 0;
    this.turnRoll = 0;
    this.turnYawVel = 0;
    this.prevYaw = null;

    // 2nd-order COM vertical shock absorption & rebound spring
    this.squatP = 0;
    this.squatV = 0;
    this.prevVelY = 0;
    this.prevSpeed = 0;

    // 2nd-order upper-body inertia springs (torso lag, head bob/nod, shoulder bounce, wrist trail)
    this.spinePitch = 0;
    this.spinePitchV = 0;
    this.headPitch = 0;
    this.headPitchV = 0;
    this.clavBounce = 0;
    this.clavBounceV = 0;
    this.wristLag = 0;
    this.wristLagV = 0;
    this.blinkTimer = 1.2 + (phaseOffset % 2.4);
    this.blinkAmt = 0;

    // 2nd-order hair cascade springs (pitch = front/back whip, roll = left/right sway)
    this.hairPitch = 0;
    this.hairPitchV = 0;
    this.hairRoll = 0;
    this.hairRollV = 0;
  }

  step(dt, {
    speed = 0,
    maxWalkSpeed = 4.2,
    velY = 0,
    yaw = 0,
    inAir = false,
    isSeated = false,
    landingShock = 0
  } = {}) {
    const safeDt = Math.min(0.045, Math.max(0.001, dt));
    this.time += safeDt;

    if (this.prevYaw === null) this.prevYaw = yaw;
    let dy = yaw - this.prevYaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.prevYaw = yaw;
    const rawYawRate = dy / safeDt;
    this.turnYawVel = THREE.MathUtils.lerp(this.turnYawVel, THREE.MathUtils.clamp(rawYawRate, -6, 6), 1 - Math.exp(-10 * safeDt));

    const accelFwd = THREE.MathUtils.clamp((speed - this.prevSpeed) / safeDt, -18, 18);
    this.prevSpeed = speed;

    const targetMove = !isSeated && !inAir && speed > 0.12 ? THREE.MathUtils.clamp(speed / maxWalkSpeed, 0, 1) : 0;
    const targetRun = !isSeated && !inAir && speed > maxWalkSpeed * 1.15
      ? THREE.MathUtils.clamp((speed - maxWalkSpeed * 1.15) / Math.max(0.55, maxWalkSpeed * 0.48), 0, 1)
      : 0;
    this.moveBlend = THREE.MathUtils.lerp(this.moveBlend, targetMove, 1 - Math.exp(-12 * safeDt));
    this.runBlend = THREE.MathUtils.lerp(this.runBlend, targetRun, 1 - Math.exp(-9 * safeDt));
    this.airBlend = THREE.MathUtils.lerp(this.airBlend, inAir ? 1 : 0, 1 - Math.exp(-14 * safeDt));

    const gaitRate = THREE.MathUtils.lerp(6.2, 9.4, this.runBlend) * (0.45 + 0.55 * Math.max(this.moveBlend, this.runBlend));
    if (this.moveBlend > 0.02 && !isSeated) {
      this.gaitPhase += safeDt * gaitRate;
    }

    // Keep walking torso vertically upright when steering left/right (never lean sideways like a bike)
    this.turnRoll = 0;

    // Real landing compression spring
    if (landingShock > 0.05) {
      this.squatV += landingShock * 1.85;
      this.clavBounceV += landingShock * 0.95;
      this.headPitchV += landingShock * 1.25;
      this.spinePitchV += landingShock * 0.90;
    }
    const sqAcc = -140 * this.squatP - 15.5 * this.squatV;
    this.squatV += sqAcc * safeDt;
    this.squatP = THREE.MathUtils.clamp(this.squatP + this.squatV * safeDt, -0.18, 0.48);

    // Torso, head, clavicle & wrist inertial reaction springs
    const dvY = THREE.MathUtils.clamp((velY - this.prevVelY) / safeDt, -28, 28);
    this.prevVelY = velY;

    const spTarget = THREE.MathUtils.clamp(-accelFwd * 0.008, -0.10, 0.10);
    this.spinePitchV += (95 * (spTarget - this.spinePitch) - 11.5 * this.spinePitchV) * safeDt;
    this.spinePitch = THREE.MathUtils.clamp(this.spinePitch + this.spinePitchV * safeDt, -0.18, 0.22);

    const hdTarget = THREE.MathUtils.clamp(dvY * 0.004 - accelFwd * 0.006, -0.14, 0.14);
    this.headPitchV += (115 * (hdTarget - this.headPitch) - 12.2 * this.headPitchV) * safeDt;
    this.headPitch = THREE.MathUtils.clamp(this.headPitch + this.headPitchV * safeDt, -0.22, 0.22);

    const clTarget = inAir ? -0.05 : Math.sin(this.gaitPhase * 2) * (0.015 * this.moveBlend + 0.025 * this.runBlend);
    this.clavBounceV += (130 * (clTarget - this.clavBounce) - 11.0 * this.clavBounceV - dvY * 0.012) * safeDt;
    this.clavBounce = THREE.MathUtils.clamp(this.clavBounce + this.clavBounceV * safeDt, -0.16, 0.18);

    const armDrive = Math.cos(this.gaitPhase) * (0.08 * this.moveBlend + 0.16 * this.runBlend);
    this.wristLagV += (120 * (armDrive - this.wristLag) - 10.5 * this.wristLagV) * safeDt;
    this.wristLag = THREE.MathUtils.clamp(this.wristLag + this.wristLagV * safeDt, -0.26, 0.26);

    // Natural human blinking cycle (~3.4s - 4.4s interval, ~140ms blink duration)
    this.blinkTimer -= safeDt;
    if (this.blinkTimer <= 0) this.blinkTimer = 3.2 + ((Math.sin(this.time * 7.3) + 1) * 0.7);
    this.blinkAmt = this.blinkTimer < 0.14 ? Math.sin((this.blinkTimer / 0.14) * Math.PI) : 0;

    // Secondary hair pendulum dynamics (gravity + wind drag + jump inertia + turn sway)
    const windPitch = isSeated ? 0.05 : -Math.min(0.45, speed * 0.045) + (inAir ? THREE.MathUtils.clamp(-velY * 0.045, -0.35, 0.45) : 0);
    const windRoll = -this.turnYawVel * 0.045 + Math.sin(this.gaitPhase) * (0.04 * this.moveBlend + 0.05 * this.runBlend);
    const hpAcc = 78 * (windPitch - this.hairPitch) - 7.8 * this.hairPitchV - dvY * 0.025;
    const hrAcc = 72 * (windRoll - this.hairRoll) - 7.4 * this.hairRollV;
    this.hairPitchV += hpAcc * safeDt;
    this.hairRollV += hrAcc * safeDt;
    this.hairPitch = THREE.MathUtils.clamp(this.hairPitch + this.hairPitchV * safeDt, -0.65, 0.55);
    this.hairRoll = THREE.MathUtils.clamp(this.hairRoll + this.hairRollV * safeDt, -0.45, 0.45);
  }
}

/**
 * Applies cascading 2nd-order secondary spring motion across ALL hair chains, lower tips, and forehead bangs.
 */
function applyHairPhysics(root, bones, driver, bendBoneFn, isSeated) {
  const waveT = driver.time * 4.2;
  const applyChain = (chain, sideBias, pitchScale, rollScale) => {
    if (!Array.isArray(chain) || chain.length === 0) return;
    for (let i = 0; i < chain.length; i++) {
      const b = chain[i];
      if (!b) continue;
      const tipFrac = (i + 1) / chain.length;
      const flutter = Math.sin(waveT - i * 0.65 + sideBias) * (0.018 + driver.runBlend * 0.045 + driver.airBlend * 0.035);
      const seatLift = isSeated ? -0.06 * tipFrac : 0;
      const pAng = (driver.hairPitch * pitchScale * tipFrac) + flutter + seatLift;
      const rAng = (driver.hairRoll * rollScale * tipFrac) + Math.cos(waveT * 0.8 - i * 0.5 + sideBias) * 0.016 * driver.moveBlend;
      bendBoneFn(root, b, _charRight, pAng);
      bendBoneFn(root, b, _charFwd, rAng, false);
    }
  };
  applyChain(bones.hairBack, 0, 0.62, 0.52);
  applyChain(bones.hairL, 1.1, 0.45, 0.48);
  applyChain(bones.hairR, 2.4, 0.45, 0.48);
  if (Array.isArray(bones.hairTips)) {
    for (let i = 0; i < bones.hairTips.length; i++) {
      applyChain(bones.hairTips[i], 0.4 * i, 0.55, 0.42);
    }
  }
  if (Array.isArray(bones.hairBangs)) {
    for (let i = 0; i < bones.hairBangs.length; i++) {
      applyChain(bones.hairBangs[i], 0.7 * i, 0.22, 0.16);
    }
  }
}

function applyFingersAndEyelids(root, bones, curlAmount, driver, bendBoneFn) {
  const applyHandCurl = (fingerChain, signSide) => {
    if (!Array.isArray(fingerChain)) return;
    for (let i = 0; i < fingerChain.length; i++) {
      const b = fingerChain[i];
      if (!b) continue;
      // Gentle anatomical finger curl around local Z/X finger flexion axis
      bendBoneFn(root, b, _charFwd, signSide * curlAmount);
      bendBoneFn(root, b, _charRight, curlAmount * 0.35, false);
    }
  };
  applyHandCurl(bones.lFingers, 1);
  applyHandCurl(bones.rFingers, -1);

  if (driver && driver.blinkAmt > 0.02) {
    const blinkAng = driver.blinkAmt * 0.42;
    if (bones.lEyelid) bendBoneFn(root, bones.lEyelid, _charRight, blinkAng);
    if (bones.rEyelid) bendBoneFn(root, bones.rEyelid, _charRight, blinkAng);
  }
}

/**
 * Procedural 3-phase parkour barrier vault / wall-jump limbs (hand plant -> hurdle vault -> landing absorb).
 */
export function applyWallJumpLimbs({
  root,
  bones,
  poseType = 'procedural_tpose',
  u = 0,
  driver = null,
  bendBoneFn
}) {
  if (!root || !bones || !bendBoneFn) return;
  const t = THREE.MathUtils.clamp(u, 0, 1);
  const isProc = poseType !== 'animated';
  const isNatural = poseType === 'procedural_natural' || poseType === 'procedural_natural_sym';
  const armRestZ = poseType === 'procedural_tpose' ? 1.13 : poseType === 'procedural_apose' ? 0.44 : 0.03;

  // Stage weights:
  // plant (0..0.38): reach hands up/forward to barrier crest while driving lead knee up to wall
  // vault (0.22..0.78): lean chest over crest, press arms past hips, tuck knees high to clear rail
  // land  (0.66..1.00): open legs cleanly for landing & absorb impact
  const plant = Math.sin(THREE.MathUtils.clamp(t / 0.38, 0, 1) * Math.PI);
  const vault = Math.sin(THREE.MathUtils.clamp((t - 0.22) / 0.56, 0, 1) * Math.PI);
  const landPrep = THREE.MathUtils.clamp((t - 0.66) / 0.34, 0, 1);
  const absorb = Math.sin(THREE.MathUtils.clamp((t - 0.80) / 0.20, 0, 1) * Math.PI);

  if (isProc) {
    const clavDrop = isNatural ? 0.02 : 0.04;
    const clavLift = (plant * 0.16 - vault * 0.08) * (isNatural ? 0.65 : 1.0);
    if (bones.lClavicle) bendBoneFn(root, bones.lClavicle, _charFwd, -clavDrop + clavLift);
    if (bones.rClavicle) bendBoneFn(root, bones.rClavicle, _charFwd, clavDrop - clavLift);
  }

  const leanMul = isNatural ? 0.55 : 1.0;
  const torsoLean = (plant * 0.22 + vault * 0.46 + absorb * 0.22 - landPrep * 0.10) * leanMul;
  if (isProc && bones.lowerSpine) {
    bendBoneFn(root, bones.lowerSpine, _charRight, torsoLean * 0.35);
    if (bones.spine) bendBoneFn(root, bones.spine, _charRight, torsoLean * 0.35);
    if (bones.spine2) bendBoneFn(root, bones.spine2, _charRight, torsoLean * 0.30);
  } else if (bones.spine2) {
    bendBoneFn(root, bones.spine2, _charRight, torsoLean * 0.78);
  }
  if (bones.spine2) {
    bendBoneFn(root, bones.spine2, _charUp, vault * (isNatural ? 0.08 : 0.16) - absorb * 0.04);
  }

  if (isProc && bones.neck) bendBoneFn(root, bones.neck, _charRight, -torsoLean * 0.32);
  if (bones.head) {
    bendBoneFn(root, bones.head, _charRight, -torsoLean * (isProc ? 0.48 : 0.62) - plant * 0.08);
    bendBoneFn(root, bones.head, _charUp, -vault * (isNatural ? 0.06 : 0.12));
  }

  const armReachMul = isNatural ? 0.16 : 1.0;
  const lArmPitch = (-1.62 * plant + 0.32 * vault - 0.56 * Math.sin(landPrep * Math.PI * 0.75)) * armReachMul;
  const rArmPitch = (-1.48 * plant + 0.24 * vault - 0.50 * Math.sin(landPrep * Math.PI * 0.75)) * armReachMul;
  const armSplay = isNatural ? (0.045 + vault * 0.025) : (0.08 + vault * 0.16 + landPrep * 0.18);
  if (bones.lUpperArm) {
    bendBoneFn(root, bones.lUpperArm, _charFwd, armRestZ > 0.05 ? -armRestZ + armSplay : armSplay);
    bendBoneFn(root, bones.lUpperArm, _charRight, lArmPitch);
  }
  if (bones.rUpperArm) {
    bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ > 0.05 ? armRestZ - armSplay : -armSplay);
    bendBoneFn(root, bones.rUpperArm, _charRight, rArmPitch);
  }
  const lElbow = (-0.42 * plant - 0.96 * vault - 0.46 * (landPrep + absorb * 0.4)) * (isNatural ? 0.22 : 1.0);
  const rElbow = (-0.52 * plant - 0.92 * vault - 0.46 * (landPrep + absorb * 0.4)) * (isNatural ? 0.22 : 1.0);
  if (bones.lForearm) bendBoneFn(root, bones.lForearm, _charRight, lElbow);
  if (bones.rForearm) bendBoneFn(root, bones.rForearm, _charRight, rElbow);

  const lHip = isNatural ? (-0.34 * plant - 0.44 * vault - 0.18 * absorb) : (-0.95 * plant - 1.24 * vault - 0.38 * absorb);
  const rHip = isNatural ? (0.06 * plant - 0.32 * vault - 0.14 * absorb) : (0.22 * plant - 1.05 * vault - 0.32 * absorb);
  const lKnee = isNatural ? (0.62 * plant + 0.78 * vault + 0.42 * absorb) : (1.28 * plant + 1.62 * vault + 0.76 * absorb);
  const rKnee = isNatural ? (0.28 * plant + 0.66 * vault + 0.38 * absorb) : (0.55 * plant + 1.48 * vault + 0.72 * absorb);
  if (bones.lThigh) {
    bendBoneFn(root, bones.lThigh, _charRight, lHip);
    bendBoneFn(root, bones.lThigh, _charFwd, isNatural ? 0.015 : (-0.05 - vault * 0.08));
  }
  if (bones.rThigh) {
    bendBoneFn(root, bones.rThigh, _charRight, rHip);
    bendBoneFn(root, bones.rThigh, _charFwd, isNatural ? -0.015 : (0.05 + vault * 0.08));
  }
  if (bones.lCalf) bendBoneFn(root, bones.lCalf, _charRight, lKnee);
  if (bones.rCalf) bendBoneFn(root, bones.rCalf, _charRight, rKnee);

  if (isProc) {
    if (bones.lAnkle) bendBoneFn(root, bones.lAnkle, _charRight, 0.22 * (plant + vault) - 0.22 * absorb);
    if (bones.rAnkle) bendBoneFn(root, bones.rAnkle, _charRight, 0.18 * (plant + vault) - 0.22 * absorb);
    applyFingersAndEyelids(root, bones, 0.52 * plant + 0.25 * vault, driver, bendBoneFn);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
  }
}

/**
 * Procedural biomechanical animation for clip-less skeletons (Hinata T-pose, Moto Driver A-pose).
 */
export function applyProceduralBodyPose({
  root,
  bones,
  bindQuats,
  bindPos,
  poseType,
  animState, // 'idle' | 'walk' | 'run' | 'air' | 'cute' | 'thrown' | 'getup' | 'seated'
  phase,
  cutePhase = 0,
  cuteJumpAmp = 0,
  velY = 0,
  driver = null,
  bendBoneFn
}) {
  if (!root || !bones || poseType === 'animated') return;

  resetBonesToBindPose(bones, bindQuats);
  if (bones.hips && bindPos?.hips) bones.hips.position.copy(bindPos.hips);

  const isTpose = poseType === 'procedural_tpose';
  const hasSculptLegBias = poseType === 'procedural_natural';
  const isNatural = hasSculptLegBias || poseType === 'procedural_natural_sym';
  const clavDrop = isTpose ? 0.04 : isNatural ? 0.02 : 0.04;
  const armRestZ = isTpose ? 1.13 : poseType === 'procedural_apose' ? 0.44 : 0;

  const setShouldersRest = (lRollExtra = 0, rRollExtra = 0, lYaw = 0, rYaw = 0) => {
    if (bones.lClavicle) {
      bendBoneFn(root, bones.lClavicle, _charFwd, -clavDrop + lRollExtra);
      if (Math.abs(lYaw) > 0.001) bendBoneFn(root, bones.lClavicle, _charUp, lYaw);
    }
    if (bones.rClavicle) {
      bendBoneFn(root, bones.rClavicle, _charFwd, clavDrop + rRollExtra);
      if (Math.abs(rYaw) > 0.001) bendBoneFn(root, bones.rClavicle, _charUp, rYaw);
    }
  };

  if (animState === 'seated') {
    if (isTpose && bones.lClavicle && bones.rClavicle) {
      setShouldersRest(0.03, -0.03);
    }
    applyFingersAndEyelids(root, bones, 0.48, driver, bendBoneFn);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, true);
    return;
  }

  if (animState === 'thrown') {
    const flail = Math.sin(phase * 12.5);
    setShouldersRest(0.18, -0.18);
    bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + 0.72 + flail * 0.35);
    bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - 0.72 + flail * 0.35);
    bendBoneFn(root, bones.lForearm, _charRight, -0.65);
    bendBoneFn(root, bones.rForearm, _charRight, -0.65);
    bendBoneFn(root, bones.lThigh, _charRight, -0.45 + flail * 0.30);
    bendBoneFn(root, bones.rThigh, _charRight, -0.45 - flail * 0.30);
    bendBoneFn(root, bones.lCalf, _charRight, 0.72);
    bendBoneFn(root, bones.rCalf, _charRight, 0.72);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
    return;
  }

  if (animState === 'getup') {
    setShouldersRest();
    bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + 0.25);
    bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - 0.25);
    bendBoneFn(root, bones.lUpperArm, _charRight, -0.55);
    bendBoneFn(root, bones.rUpperArm, _charRight, -0.55);
    bendBoneFn(root, bones.spine2, _charRight, 0.28);
    bendBoneFn(root, bones.lThigh, _charRight, -0.55);
    bendBoneFn(root, bones.rThigh, _charRight, -0.25);
    bendBoneFn(root, bones.lCalf, _charRight, 0.65);
    bendBoneFn(root, bones.rCalf, _charRight, 0.35);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
    return;
  }

  if (animState === 'cute') {
    const t = driver ? driver.time : phase;
    const breath = Math.sin(t * 2.1);
    const weightShift = Math.sin(t * 0.95);
    const crouchWeight = cutePhase > Math.PI * 1.56 && cutePhase < Math.PI * 1.96
      ? Math.sin(((cutePhase - Math.PI * 1.56) / (Math.PI * 0.40)) * Math.PI)
      : 0;
    const airFactor = Math.min(1, cuteJumpAmp * 3.4);
    const squatAbsorb = (driver ? driver.squatP * 0.55 : 0) + crouchWeight * 0.46;

    // Realistic pelvis & multi-segment spine anticipation + airborne arc
    if (bones.hips) {
      bendBoneFn(root, bones.hips, _charFwd, weightShift * 0.032 * (1 - airFactor));
      bendBoneFn(root, bones.hips, _charUp, weightShift * 0.045 * (1 - airFactor));
    }
    bendBoneFn(root, bones.lowerSpine || bones.spine, _charRight, squatAbsorb * 0.24 - airFactor * 0.08);
    bendBoneFn(root, bones.spine2, _charRight, squatAbsorb * 0.22 - airFactor * 0.08 + 0.025 * breath);
    bendBoneFn(root, bones.spine2, _charFwd, -weightShift * 0.025 * (1 - airFactor));

    // Subtle human neck stabilization & lively glance
    bendBoneFn(root, bones.neck, _charRight, -0.06 * squatAbsorb + 0.04 * airFactor);
    bendBoneFn(root, bones.head, _charFwd, 0.11 * airFactor - weightShift * 0.022);
    bendBoneFn(root, bones.head, _charRight, 0.12 * crouchWeight - 0.07 * airFactor);
    bendBoneFn(root, bones.head, _charUp, Math.sin(t * 0.65) * 0.06 * (1 - airFactor));

    // Knees, hips & plantarflexed toes during hop
    const kneeBend = airFactor * 0.68 + squatAbsorb * 1.05 + 0.06;
    const hipBend = -(airFactor * 0.36 + squatAbsorb * 0.58 + 0.03);
    const lNatCal = hasSculptLegBias ? -0.22 : 0;
    const rNatCal = hasSculptLegBias ? 0.16 : 0;
    bendBoneFn(root, bones.lThigh, _charRight, lNatCal + hipBend + weightShift * 0.03 * (1 - airFactor));
    bendBoneFn(root, bones.rThigh, _charRight, rNatCal + hipBend - weightShift * 0.03 * (1 - airFactor));
    if (hasSculptLegBias) {
      bendBoneFn(root, bones.lThigh, _charFwd, 0.078, false);
      bendBoneFn(root, bones.rThigh, _charFwd, -0.078, false);
    }
    bendBoneFn(root, bones.lCalf, _charRight, kneeBend + (hasSculptLegBias ? 0.06 : 0));
    bendBoneFn(root, bones.rCalf, _charRight, kneeBend * (airFactor > 0.1 ? 0.88 : 1) - (hasSculptLegBias ? 0.05 : 0));
    bendBoneFn(root, bones.lAnkle, _charRight, 0.34 * airFactor - 0.24 * squatAbsorb);
    bendBoneFn(root, bones.rAnkle, _charRight, 0.34 * airFactor - 0.24 * squatAbsorb);

    // Scapula & natural hanging/lifting arms with forearm follow-through
    setShouldersRest(airFactor * 0.14 - 0.04 * crouchWeight, -airFactor * 0.14 + 0.04 * crouchWeight);
    const armLift = (isNatural ? 0.24 * airFactor + 0.05 : airFactor * 0.68) + 0.035 * breath;
    bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + armLift);
    bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - armLift);
    bendBoneFn(root, bones.lUpperArm, _charRight, 0.22 * crouchWeight - 0.28 * airFactor);
    bendBoneFn(root, bones.rUpperArm, _charRight, 0.22 * crouchWeight - 0.28 * airFactor);
    bendBoneFn(root, bones.lForearm, _charRight, -0.24 - 0.55 * airFactor - 0.22 * crouchWeight);
    bendBoneFn(root, bones.rForearm, _charRight, -0.24 - 0.55 * airFactor - 0.22 * crouchWeight);
    bendBoneFn(root, bones.lHand, _charUp, -0.18);
    bendBoneFn(root, bones.rHand, _charUp, 0.18);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
    return;
  }

  if (animState === 'walljump') {
    const u = THREE.MathUtils.clamp(phase, 0, 1);
    const hipTuck = Math.sin(THREE.MathUtils.clamp((u - 0.16) / 0.62, 0, 1) * Math.PI) * 0.07;
    if (bones.hips) {
      shiftBoneInCharSpace(root, bones.hips, _charUp, 1.66, hipTuck);
    }
    applyWallJumpLimbs({
      root,
      bones,
      poseType,
      u,
      driver,
      bendBoneFn
    });
    return;
  }

  if (animState === 'air') {
    const riseBias = THREE.MathUtils.clamp(velY / 6.1, -1, 1);
    const upBias = Math.max(0, riseBias);
    const downBias = Math.max(0, -riseBias);
    const hangBias = 1 - Math.abs(riseBias);
    if (isNatural) {
      if (bones.hips) {
        shiftBoneInCharSpace(root, bones.hips, _charUp, 1.66, 0.032 + upBias * 0.024);
        bendBoneFn(root, bones.hips, _charRight, -0.06 * upBias + 0.04 * downBias);
      }
      bendBoneFn(root, bones.lowerSpine, _charRight, -0.03 * upBias + 0.06 * downBias);
      bendBoneFn(root, bones.spine, _charRight, -0.03 * upBias + 0.05 * downBias);
      bendBoneFn(root, bones.spine2, _charRight, -0.04 * upBias + 0.07 * downBias + 0.03 * hangBias);
      bendBoneFn(root, bones.neck, _charRight, 0.04 * upBias - 0.04 * downBias);
      bendBoneFn(root, bones.head, _charRight, 0.06 * upBias - 0.06 * downBias);

      setShouldersRest(0.03 * upBias + 0.02, -0.03 * upBias - 0.02);
      const armOut = 0.038 + hangBias * 0.020 + downBias * 0.012;
      const lArmPitch = -0.105 * upBias - 0.065 * hangBias - 0.04 * downBias;
      const rArmPitch = -0.075 * upBias - 0.045 * hangBias - 0.03 * downBias;
      bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + armOut);
      bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - armOut);
      bendBoneFn(root, bones.lUpperArm, _charRight, lArmPitch, false);
      bendBoneFn(root, bones.rUpperArm, _charRight, rArmPitch, false);
      bendBoneFn(root, bones.lForearm, _charRight, -0.12 - 0.08 * upBias - 0.04 * hangBias);
      bendBoneFn(root, bones.rForearm, _charRight, -0.10 - 0.08 * upBias - 0.04 * hangBias);
      bendBoneFn(root, bones.lHand, _charFwd, 0.03);
      bendBoneFn(root, bones.rHand, _charFwd, -0.03);

      // Compact Hinata-style athletic jump tuck with parallel uncrossed feet (zero skirt/crotch tear)
      const lHipAir = (hasSculptLegBias ? -0.28 : -0.10) - 0.24 * upBias - 0.16 * hangBias - 0.04 * downBias;
      const rHipAir = (hasSculptLegBias ? 0.12 : 0.06) - 0.18 * upBias - 0.12 * hangBias - 0.03 * downBias;
      bendBoneFn(root, bones.lThigh, _charRight, lHipAir);
      bendBoneFn(root, bones.lThigh, _charFwd, hasSculptLegBias ? 0.088 : 0.025, false);
      bendBoneFn(root, bones.rThigh, _charRight, rHipAir);
      bendBoneFn(root, bones.rThigh, _charFwd, hasSculptLegBias ? -0.088 : -0.025, false);
      bendBoneFn(root, bones.lCalf, _charRight, (hasSculptLegBias ? 0.08 : 0.04) + 0.46 * upBias + 0.34 * hangBias + 0.12 * downBias);
      bendBoneFn(root, bones.rCalf, _charRight, (hasSculptLegBias ? -0.06 : 0.04) + 0.28 * upBias + 0.22 * hangBias + 0.08 * downBias);
      bendBoneFn(root, bones.lAnkle, _charRight, 0.18 * upBias - 0.12 * downBias);
      bendBoneFn(root, bones.rAnkle, _charRight, 0.16 * upBias - 0.10 * downBias);
      bendBoneFn(root, bones.lToes, _charRight, -0.10 * upBias);
      bendBoneFn(root, bones.rToes, _charRight, -0.08 * upBias);
    } else {
      const jumpArc = THREE.MathUtils.clamp(-velY * 0.08, -0.35, 0.38);
      bendBoneFn(root, bones.hips, _charRight, -0.08 + jumpArc * 0.18);
      bendBoneFn(root, bones.spine2, _charRight, 0.12 - jumpArc * 0.12);
      bendBoneFn(root, bones.spine2, _charFwd, driver ? driver.turnRoll * 0.5 : 0);

      setShouldersRest(0.04, -0.04);
      bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + 0.10);
      bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - 0.10);
      bendBoneFn(root, bones.lUpperArm, _charRight, -0.45 + jumpArc * 0.35);
      bendBoneFn(root, bones.rUpperArm, _charRight, -0.25 - jumpArc * 0.35);
      bendBoneFn(root, bones.lForearm, _charRight, -0.78);
      bendBoneFn(root, bones.rForearm, _charRight, -0.78);

      bendBoneFn(root, bones.lThigh, _charRight, -0.62 + jumpArc * 0.4);
      bendBoneFn(root, bones.rThigh, _charRight, -0.18 - jumpArc * 0.4);
      bendBoneFn(root, bones.lCalf, _charRight, 0.92);
      bendBoneFn(root, bones.rCalf, _charRight, 0.46);
      bendBoneFn(root, bones.lAnkle, _charRight, 0.28);
      bendBoneFn(root, bones.rAnkle, _charRight, 0.22);
      bendBoneFn(root, bones.lToes, _charRight, -0.18);
      bendBoneFn(root, bones.rToes, _charRight, -0.14);
    }
    applyFingersAndEyelids(root, bones, 0.25, driver, bendBoneFn);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
    return;
  }

  if (animState === 'walk' || animState === 'run') {
    const p = driver ? driver.gaitPhase : phase;
    const isRun = animState === 'run';
    const runF = driver ? driver.runBlend : (isRun ? 1 : 0);
    const mF = driver ? driver.moveBlend : 1;
    const catwalkF = mF * (1 - runF);
    const stride = (isNatural ? (0.26 + 0.15 * runF) : (0.38 + 0.26 * runF)) * mF;
    const kneeFlex = (isNatural ? 0.44 : 0.72) + (isNatural ? 0.22 : 0.56) * runF * mF;
    const squat = driver ? driver.squatP * 0.45 : 0;

    // Mixamo-style asymmetric gait drive (snappy forward leg swing + strong grounded push-off)
    const s = Math.sin(p);
    const c = Math.cos(p);
    const gaitWave = s + 0.16 * Math.sin(p * 2 - 0.4);
    const armLag = Math.sin(p - 0.62);
    const dblBounce = Math.cos(p * 2 - 0.35);

    // Mixamo figure-8 female pelvis roll, anatomical yaw lead, stance weight shift & vertical bounce
    const hipRollAmt = isNatural ? -s * 0.030 * mF : -s * (0.105 - 0.04 * runF) * mF;
    const hipYawAmt = isNatural ? -s * 0.060 * mF : -s * (0.125 - 0.02 * runF) * mF;
    if (bones.hips) {
      bendBoneFn(root, bones.hips, _charUp, hipYawAmt);
      bendBoneFn(root, bones.hips, _charFwd, hipRollAmt, false);
      bendBoneFn(
        root,
        bones.hips,
        _charRight,
        isNatural ? (-0.010 * catwalkF + 0.035 * runF - squat * 0.15) : (-0.020 * catwalkF + 0.060 * runF - squat * 0.2),
        false
      );
      const strideDropY = isNatural
        ? THREE.MathUtils.lerp(0.016, 0.023 + dblBounce * 0.010 * (1 + 0.25 * runF), mF) - squat * 0.04
        : (dblBounce * 0.024 - 0.024) * (1 + 0.65 * runF) * mF - squat * 0.16;
      const latWeightShiftX = isNatural ? -c * 0.015 * mF : s * (0.034 - 0.008 * runF) * mF;
      shiftBoneInCharSpace(root, bones.hips, _charUp, 1.66, strideDropY);
      shiftBoneInCharSpace(root, bones.hips, _charRight, 1.66, latWeightShiftX);
    }

    // Fluid Mixamo S-curve spine counter-twist (zero sideways torso lean) & head stabilization
    const twistTotal = isNatural ? s * 0.068 * mF : s * (0.15 - 0.015 * runF) * mF;
    const spineInertial = driver ? driver.spinePitch : 0;
    const headInertial = driver ? driver.headPitch : 0;
    const clavBounce = driver ? driver.clavBounce : 0;
    const wristLag = driver ? driver.wristLag : 0;
    const leanFwd = (isNatural ? 0.025 * catwalkF + 0.095 * runF : 0.020 * catwalkF + 0.16 * runF) + squat * 0.35 + spineInertial;
    const torsoCounterRoll = isNatural ? -hipRollAmt * 0.85 : s * 0.060 * catwalkF;
    bendBoneFn(root, bones.lowerSpine, _charUp, twistTotal * 0.30);
    bendBoneFn(root, bones.lowerSpine, _charRight, leanFwd * 0.35, false);
    bendBoneFn(root, bones.lowerSpine, _charFwd, torsoCounterRoll * 0.35, false);
    bendBoneFn(root, bones.spine, _charUp, twistTotal * 0.35);
    bendBoneFn(root, bones.spine, _charRight, leanFwd * 0.35, false);
    bendBoneFn(root, bones.spine2, _charUp, twistTotal * 0.35);
    bendBoneFn(root, bones.spine2, _charRight, leanFwd * 0.30, false);
    bendBoneFn(root, bones.spine2, _charFwd, torsoCounterRoll * 0.65, false);

    // Vestibulo-ocular neck & head stabilization (stays upright on left/right turns)
    bendBoneFn(root, bones.neck, _charUp, -twistTotal * 0.45);
    bendBoneFn(root, bones.head, _charUp, -twistTotal * 0.35);
    bendBoneFn(root, bones.head, _charRight, -leanFwd * 0.65 + headInertial, false);
    bendBoneFn(root, bones.head, _charFwd, isNatural ? 0 : -torsoCounterRoll * 0.72, false);

    // Calibrated parallel human thighs & symmetric stride (neutralizes Hinata sculpted L-back / R-front rest crossing cleanly)
    if (isNatural) {
      const stanceOut = hasSculptLegBias ? THREE.MathUtils.lerp(0.075, 0.092, mF) : THREE.MathUtils.lerp(0.015, 0.025, mF);
      const lCenter = hasSculptLegBias ? THREE.MathUtils.lerp(-0.22, -0.28, mF) : 0;
      const rCenter = hasSculptLegBias ? THREE.MathUtils.lerp(0.16, 0.12, mF) : 0;
      const strideFwd = (0.26 + 0.16 * runF) * mF;
      const strideBack = (0.20 + 0.12 * runF) * mF;
      const lSwing = s >= 0 ? s * strideFwd : s * strideBack;
      const rSwing = -s >= 0 ? -s * strideFwd : -s * strideBack;
      bendBoneFn(root, bones.lThigh, _charRight, lCenter - lSwing - squat * 0.45);
      bendBoneFn(root, bones.lThigh, _charFwd, stanceOut, false);
      bendBoneFn(root, bones.rThigh, _charRight, rCenter - rSwing - squat * 0.45);
      bendBoneFn(root, bones.rThigh, _charFwd, -stanceOut, false);
    } else {
      const thighAdduct = (0.055 * catwalkF + 0.045 * runF) * mF;
      bendBoneFn(root, bones.lThigh, _charRight, -gaitWave * stride - squat * 0.45);
      bendBoneFn(root, bones.lThigh, _charFwd, -thighAdduct, false);
      bendBoneFn(root, bones.rThigh, _charRight, gaitWave * stride - squat * 0.45);
      bendBoneFn(root, bones.rThigh, _charFwd, thighAdduct, false);
    }

    // Swing knee bends (+cos) during forward leg arc to clear ground while planted stance leg remains supportive
    const lSwingClear = Math.max(0, Math.cos(p - 0.35)) * kneeFlex;
    const rSwingClear = Math.max(0, -Math.cos(p - 0.35)) * kneeFlex;
    const lStanceFlex = Math.max(0, -Math.sin(p - 0.2)) * (isNatural ? (0.04 + 0.06 * runF) : (0.10 + 0.08 * runF)) * mF;
    const rStanceFlex = Math.max(0, Math.sin(p - 0.2)) * (isNatural ? (0.04 + 0.06 * runF) : (0.10 + 0.08 * runF)) * mF;
    const legClearAngle = isNatural ? 0 : (0.055 * catwalkF + 0.045 * runF) * mF * 0.25;
    const lKneeRest = hasSculptLegBias ? 0.08 : 0.05;
    const rKneeRest = hasSculptLegBias ? THREE.MathUtils.lerp(-0.08, -0.06, mF) : 0.05;
    bendBoneFn(root, bones.lCalf, _charRight, lKneeRest + (isNatural ? 0.03 * mF + 0.04 * (1 - mF) : 0) + lSwingClear + lStanceFlex + squat * 0.85);
    if (legClearAngle > 0) bendBoneFn(root, bones.lCalf, _charFwd, legClearAngle, false);
    bendBoneFn(root, bones.rCalf, _charRight, rKneeRest + (isNatural ? 0.03 * mF + 0.04 * (1 - mF) : 0) + rSwingClear + rStanceFlex + squat * 0.85);
    if (legClearAngle > 0) bendBoneFn(root, bones.rCalf, _charFwd, -legClearAngle, false);

    // Plantarflex on toe push-off & dorsiflex before heel strike + forefoot toe roll
    const ankleAmp = (isNatural ? 0.15 : 0.28) * mF;
    const toeAmp = (isNatural ? 0.18 : 0.38) * mF;
    bendBoneFn(root, bones.lAnkle, _charRight, Math.sin(p - 0.45) * ankleAmp);
    bendBoneFn(root, bones.rAnkle, _charRight, -Math.sin(p - 0.45) * ankleAmp);
    bendBoneFn(root, bones.lToes, _charRight, -Math.max(0, Math.sin(p - 0.35)) * toeAmp);
    bendBoneFn(root, bones.rToes, _charRight, -Math.max(0, -Math.sin(p - 0.35)) * toeAmp);

    // Fluid shoulder ("kadhe") shrug-counter-twist + natural opposing arm swing cleared cleanly outside hips
    const shoulderShrug = s * (isNatural ? 0.020 : 0.032) * mF;
    const clavYawAmt = s * (isNatural ? 0.032 : 0.085) * mF;
    setShouldersRest(clavBounce + (isNatural ? shoulderShrug : -shoulderShrug), -clavBounce + (isNatural ? shoulderShrug : -shoulderShrug), clavYawAmt, clavYawAmt);
    const swingOutClear = isNatural ? THREE.MathUtils.lerp(0.045, 0.072 + 0.018 * runF, mF) : (0.06 * mF + 0.04 * runF);
    const armSwingPitch = (isNatural ? (0.21 + 0.18 * runF) : (0.34 + 0.46 * runF)) * mF;
    bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + swingOutClear);
    bendBoneFn(root, bones.lUpperArm, _charRight, (isNatural ? s : gaitWave) * armSwingPitch, false);
    bendBoneFn(root, bones.lUpperArm, _charUp, -Math.max(0, -s) * (isNatural ? 0.020 : 0.10) * mF, false);
    bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - swingOutClear);
    bendBoneFn(root, bones.rUpperArm, _charRight, -(isNatural ? s : gaitWave) * armSwingPitch, false);
    bendBoneFn(root, bones.rUpperArm, _charUp, Math.max(0, s) * (isNatural ? 0.020 : 0.10) * mF, false);

    const baseElbow = isNatural ? (0.04 * catwalkF + 0.14 * runF) : (0.14 * catwalkF + 0.64 * runF);
    const elbowSwing = isNatural ? (0.15 + 0.08 * runF) : (0.22 + 0.34 * runF);
    const lElbow = -(baseElbow + Math.max(0, -armLag) * elbowSwing) * mF - (isNatural ? 0.08 : 0.10);
    const rElbow = -(baseElbow + Math.max(0, armLag) * elbowSwing) * mF - (isNatural ? 0.08 : 0.10);
    bendBoneFn(root, bones.lForearm, _charRight, lElbow);
    bendBoneFn(root, bones.rForearm, _charRight, rElbow);
    const handRollAmt = isNatural ? 0.035 : 0.06;
    const handLagAmt = wristLag * (isNatural ? 0.28 : 1.0);
    bendBoneFn(root, bones.lHand, _charFwd, handRollAmt);
    bendBoneFn(root, bones.lHand, _charRight, handLagAmt, false);
    bendBoneFn(root, bones.rHand, _charFwd, -handRollAmt);
    bendBoneFn(root, bones.rHand, _charRight, -handLagAmt, false);

    applyFingersAndEyelids(root, bones, 0.16 * catwalkF + 0.42 * runF, driver, bendBoneFn);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
    return;
  }

  // Real Human Contrapposto Idle: slow weight shift between feet, soft knee relax, gentle breathing, blink & finger poise
  const t = driver ? driver.time : phase;
  const breath = Math.sin(t * 1.75);
  const hipShift = Math.sin(t * 0.62);
  const headLook = Math.sin(t * 0.41) * 0.08 + Math.sin(t * 0.92) * 0.03;
  const squat = driver ? driver.squatP * 0.55 : 0;
  const clavBounce = driver ? driver.clavBounce : 0;
  const headInertial = driver ? driver.headPitch : 0;

  if (bones.hips) {
    bendBoneFn(root, bones.hips, _charFwd, hipShift * (isNatural ? 0.024 : 0.035));
    bendBoneFn(root, bones.hips, _charUp, hipShift * (isNatural ? 0.030 : 0.038), false);
    bendBoneFn(root, bones.hips, _charRight, squat * 0.20, false);
    shiftBoneInCharSpace(root, bones.hips, _charRight, 1.66, hipShift * (isNatural ? 0.014 : 0.020));
    shiftBoneInCharSpace(root, bones.hips, _charUp, 1.66, (isNatural ? 0.016 : -Math.abs(hipShift) * 0.010) - squat * (isNatural ? 0.04 : 0.14));
  }

  bendBoneFn(root, bones.lowerSpine, _charFwd, -hipShift * 0.018);
  bendBoneFn(root, bones.spine, _charRight, 0.018 * breath + squat * 0.25);
  bendBoneFn(root, bones.spine2, _charRight, 0.028 * breath + squat * 0.22);
  bendBoneFn(root, bones.spine2, _charFwd, -hipShift * 0.020, false);
  bendBoneFn(root, bones.spine2, _charUp, -hipShift * 0.032, false);

  bendBoneFn(root, bones.neck, _charUp, headLook * 0.35);
  bendBoneFn(root, bones.head, _charUp, headLook * 0.65);
  bendBoneFn(root, bones.head, _charRight, -0.02 * breath + headInertial, false);
  bendBoneFn(root, bones.head, _charFwd, -hipShift * 0.018, false);

  // One knee softly relaxes as weight shifts onto the other leg (Hinata rests with calibrated parallel uncrossed feet)
  const lRelax = Math.max(0, -hipShift) * 0.05 + 0.04 + squat * 0.85;
  const rRelax = Math.max(0, hipShift) * 0.05 + 0.04 + squat * 0.85;
  const idleSpread = hasSculptLegBias ? 0.075 : (isNatural ? 0.014 : -0.012);
  bendBoneFn(root, bones.lThigh, _charRight, (hasSculptLegBias ? -0.22 : 0) - lRelax * 0.55);
  bendBoneFn(root, bones.rThigh, _charRight, (hasSculptLegBias ? 0.16 : 0) - rRelax * 0.55);
  bendBoneFn(root, bones.lThigh, _charFwd, idleSpread, false);
  bendBoneFn(root, bones.rThigh, _charFwd, -idleSpread, false);
  bendBoneFn(root, bones.lCalf, _charRight, (hasSculptLegBias ? 0.08 : 0.04) + lRelax);
  bendBoneFn(root, bones.rCalf, _charRight, (hasSculptLegBias ? -0.08 : 0.04) + rRelax);
  bendBoneFn(root, bones.lToes, _charRight, -0.04 * squat);
  bendBoneFn(root, bones.rToes, _charRight, -0.04 * squat);

  // Clavicles relax gently & arms hang cleanly clear of curvy hips
  const idleOutClear = (isNatural || poseType === 'procedural_relaxed') ? 0.055 : 0;
  setShouldersRest(0.012 * breath + clavBounce, -0.012 * breath - clavBounce);
  bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + idleOutClear + 0.012 * breath);
  bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - idleOutClear - 0.012 * breath);
  bendBoneFn(root, bones.lUpperArm, _charRight, (isNatural ? 0.01 : 0.04) + 0.015 * hipShift, false);
  bendBoneFn(root, bones.rUpperArm, _charRight, (isNatural ? 0.01 : 0.04) - 0.015 * hipShift, false);
  bendBoneFn(root, bones.lForearm, _charRight, (isNatural ? -0.08 : -0.22) - 0.015 * breath);
  bendBoneFn(root, bones.rForearm, _charRight, (isNatural ? -0.08 : -0.22) - 0.015 * breath);
  bendBoneFn(root, bones.lHand, _charFwd, 0.05);
  bendBoneFn(root, bones.rHand, _charFwd, -0.05);

  applyFingersAndEyelids(root, bones, 0.14 + 0.03 * breath, driver, bendBoneFn);
  if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
}
