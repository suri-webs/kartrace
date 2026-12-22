import * as THREE from 'three';

/**
 * Merges multiple baked BufferGeometries (all transformed into the same coordinate space)
 * into one indexed BufferGeometry using fast TypedArray block copies.
 */
export function mergeIndexedGeometries(geoms) {
  if (!Array.isArray(geoms) || geoms.length === 0) return null;
  if (geoms.length === 1) return geoms[0];

  let totalVerts = 0;
  let totalIdx = 0;
  let hasNorms = true;
  let hasUvs = true;

  for (const g of geoms) {
    const pos = g?.attributes?.position;
    if (!pos) continue;
    if (!g.attributes.normal) hasNorms = false;
    if (!g.attributes.uv) hasUvs = false;
    totalVerts += pos.count;
    totalIdx += g.index ? g.index.count : pos.count;
  }
  if (!totalVerts || !totalIdx) return null;

  const posMerged = new Float32Array(totalVerts * 3);
  const normMerged = hasNorms ? new Float32Array(totalVerts * 3) : null;
  const uvMerged = hasUvs ? new Float32Array(totalVerts * 2) : null;
  const idxMerged = new Uint32Array(totalIdx);

  const copyAttr = (dst, dstOffset, attr, itemSize) => {
    if (!attr.isInterleavedBufferAttribute && !attr.normalized && attr.array instanceof Float32Array) {
      dst.set(attr.array.subarray(0, attr.count * itemSize), dstOffset);
      return;
    }
    for (let i = 0; i < attr.count; i++) {
      const base = dstOffset + i * itemSize;
      dst[base] = attr.getX(i);
      if (itemSize >= 2) dst[base + 1] = attr.getY(i);
      if (itemSize >= 3) dst[base + 2] = attr.getZ(i);
    }
  };

  let vCursor = 0;
  let iCursor = 0;
  for (const g of geoms) {
    const pA = g?.attributes?.position;
    if (!pA) continue;
    const nA = g.attributes.normal;
    const uA = g.attributes.uv;
    copyAttr(posMerged, vCursor * 3, pA, 3);
    if (normMerged && nA) copyAttr(normMerged, vCursor * 3, nA, 3);
    if (uvMerged && uA) copyAttr(uvMerged, vCursor * 2, uA, 2);
    if (g.index) {
      const idxArr = g.index.array;
      for (let k = 0; k < g.index.count; k++) idxMerged[iCursor + k] = idxArr[k] + vCursor;
      iCursor += g.index.count;
    } else {
      for (let k = 0; k < pA.count; k++) idxMerged[iCursor + k] = vCursor + k;
      iCursor += pA.count;
    }
    vCursor += pA.count;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posMerged, 3));
  if (normMerged) merged.setAttribute('normal', new THREE.BufferAttribute(normMerged, 3));
  if (uvMerged) merged.setAttribute('uv', new THREE.BufferAttribute(uvMerged, 2));
  const IndexArray = totalVerts < 65535 ? Uint16Array : Uint32Array;
  merged.setIndex(new THREE.BufferAttribute(new IndexArray(idxMerged), 1));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Fast O(N) 3D watertight voxel vertex-clustering mesh decimator.
 * Separates spatial position clustering (gx, gy, gz) from shading/UV attribute clustering
 * so adjacent triangles along curved creases and UV seams share identical 3D positions (zero cracks/holes).
 */
export function decimateGeometry(geometry, cellSize, { smoothSculpt = false } = {}) {
  if (!geometry || cellSize <= 0) return geometry;
  const posAttr = geometry.attributes.position;
  if (!posAttr || posAttr.count < 300) return geometry;

  const normAttr = geometry.attributes.normal || null;
  const uvAttr = geometry.attributes.uv || null;
  const idx = geometry.index;
  const vertCount = posAttr.count;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(vertCount / 3);
  if (triCount < 150) return geometry;

  const invCell = 1 / cellSize;

  // Pass 1: Assign shared watertight spatial position cluster per voxel (gx, gy, gz)
  const vertToPosCid = new Int32Array(vertCount);
  const posMap = new Map();
  const sumPos = new Float32Array(vertCount * 3);
  const posCounts = new Int32Array(vertCount);
  let posClusterCount = 0;

  // Pass 2: Assign attribute-preserving render cluster (posCid + normal/UV bucket)
  const vertToCluster = new Int32Array(vertCount);
  const renderMap = new Map();
  const clusterToPosCid = new Int32Array(vertCount);
  const sumNorm = normAttr ? new Float32Array(vertCount * 3) : null;
  const sumUv = uvAttr ? new Float32Array(vertCount * 2) : null;
  const attrCounts = new Int32Array(vertCount);
  let clusterCount = 0;

  for (let i = 0; i < vertCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);

    const gx = Math.round(x * invCell) + 65536;
    const gy = Math.round(y * invCell) + 65536;
    const gz = Math.round(z * invCell) + 65536;

    const pKey = (gx >= 0 && gx < 131072 && gy >= 0 && gy < 131072 && gz >= 0 && gz < 131072)
      ? (gx * 131072 + gy) * 131072 + gz
      : `${gx}_${gy}_${gz}`;
    let pcid = posMap.get(pKey);
    if (pcid === undefined) {
      pcid = posClusterCount++;
      posMap.set(pKey, pcid);
    }
    vertToPosCid[i] = pcid;
    const p3 = pcid * 3;
    sumPos[p3] += x;
    sumPos[p3 + 1] += y;
    sumPos[p3 + 2] += z;
    posCounts[pcid]++;

    let rKey = pcid;
    if (!smoothSculpt) {
      let nKey = 0;
      if (normAttr) {
        const nx = Math.round(normAttr.getX(i) * 2) + 2;
        const ny = Math.round(normAttr.getY(i) * 2) + 2;
        const nz = Math.round(normAttr.getZ(i) * 2) + 2;
        nKey = nx * 25 + ny * 5 + nz;
      }
      let uKey = 0;
      if (uvAttr) {
        const u = Math.round(uvAttr.getX(i) * 10) & 255;
        const v = Math.round(uvAttr.getY(i) * 10) & 255;
        uKey = (u << 8) | v;
      }
      rKey = pcid * 67108864 + (nKey << 16) + uKey;
    } else if (uvAttr) {
      // Keep fine UV bucket precision (1/16) and strictly identical 3D positions so atlas textures never smear
      const u = Math.round(uvAttr.getX(i) * 16) & 255;
      const v = Math.round(uvAttr.getY(i) * 16) & 255;
      rKey = pcid * 65536 + ((u << 8) | v);
    }

    let cid = renderMap.get(rKey);
    if (cid === undefined) {
      cid = clusterCount++;
      renderMap.set(rKey, cid);
      clusterToPosCid[cid] = pcid;
    }
    vertToCluster[i] = cid;
    attrCounts[cid]++;

    if (sumNorm && normAttr) {
      const n3 = cid * 3;
      sumNorm[n3] += normAttr.getX(i);
      sumNorm[n3 + 1] += normAttr.getY(i);
      sumNorm[n3 + 2] += normAttr.getZ(i);
    }
    if (sumUv && uvAttr) {
      const u2 = cid * 2;
      sumUv[u2] += uvAttr.getX(i);
      sumUv[u2 + 1] += uvAttr.getY(i);
    }
  }

  const rawIndices = new Uint32Array(triCount * 3);
  let outTriIdx = 0;
  for (let t = 0; t < triCount; t++) {
    const a = idx ? idx.getX(t * 3) : t * 3;
    const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

    // Discard triangles collapsed at the shared spatial position level (prevents zero-area slivers at UV/normal splits)
    const pa = vertToPosCid[a];
    const pb = vertToPosCid[b];
    const pc = vertToPosCid[c];
    if (pa === pb || pb === pc || pc === pa) continue;

    rawIndices[outTriIdx++] = vertToCluster[a];
    rawIndices[outTriIdx++] = vertToCluster[b];
    rawIndices[outTriIdx++] = vertToCluster[c];
  }

  if (outTriIdx < 12) return geometry;

  // Smooth spatial normals across UV cuts when smoothSculpt is active so seams shade seamlessly
  let posNormSum = null;
  if (smoothSculpt && sumNorm) {
    posNormSum = new Float32Array(posClusterCount * 3);
    for (let c = 0; c < clusterCount; c++) {
      const pcid = clusterToPosCid[c];
      const p3 = pcid * 3;
      const c3 = c * 3;
      posNormSum[p3] += sumNorm[c3];
      posNormSum[p3 + 1] += sumNorm[c3 + 1];
      posNormSum[p3 + 2] += sumNorm[c3 + 2];
    }
  }

  const outPos = new Float32Array(clusterCount * 3);
  const outNorm = sumNorm ? new Float32Array(clusterCount * 3) : null;
  const outUv = sumUv ? new Float32Array(clusterCount * 2) : null;

  for (let c = 0; c < clusterCount; c++) {
    const pcid = clusterToPosCid[c];
    const pCnt = posCounts[pcid] || 1;
    const invPCnt = 1 / pCnt;
    const p3 = pcid * 3;
    const c3 = c * 3;

    outPos[c3] = sumPos[p3] * invPCnt;
    outPos[c3 + 1] = sumPos[p3 + 1] * invPCnt;
    outPos[c3 + 2] = sumPos[p3 + 2] * invPCnt;

    if (outNorm) {
      const nx = posNormSum ? posNormSum[p3] : sumNorm[c3];
      const ny = posNormSum ? posNormSum[p3 + 1] : sumNorm[c3 + 1];
      const nz = posNormSum ? posNormSum[p3 + 2] : sumNorm[c3 + 2];
      const nLen = Math.hypot(nx, ny, nz) || 1;
      outNorm[c3] = nx / nLen;
      outNorm[c3 + 1] = ny / nLen;
      outNorm[c3 + 2] = nz / nLen;
    }
    if (outUv) {
      const invACnt = 1 / (attrCounts[c] || 1);
      const u2 = c * 2;
      outUv[u2] = sumUv[u2] * invACnt;
      outUv[u2 + 1] = sumUv[u2 + 1] * invACnt;
    }
  }

  const decimated = new THREE.BufferGeometry();
  decimated.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  if (outNorm) decimated.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  else decimated.computeVertexNormals();
  if (outUv) decimated.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));

  const trimmed = outTriIdx === rawIndices.length ? rawIndices : rawIndices.subarray(0, outTriIdx);
  const IndexArray = clusterCount < 65535 ? Uint16Array : Uint32Array;
  decimated.setIndex(new THREE.BufferAttribute(new IndexArray(trimmed), 1));
  decimated.computeBoundingBox();
  decimated.computeBoundingSphere();

  return decimated;
}
