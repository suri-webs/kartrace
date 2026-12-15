import * as THREE from 'three';

/**
 * Fast O(N) 3D voxel vertex-clustering mesh decimator.
 * Preserves sharp normal creases and UV texture islands so decimated cars/props
 * keep smooth silhouettes and crisp textures with zero pinching or tearing.
 */
export function decimateGeometry(geometry, cellSize) {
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
  const vertToCluster = new Int32Array(vertCount);
  const cellMap = new Map();

  const sumPos = new Float32Array(vertCount * 3);
  const sumNorm = normAttr ? new Float32Array(vertCount * 3) : null;
  const sumUv = uvAttr ? new Float32Array(vertCount * 2) : null;
  const counts = new Int32Array(vertCount);

  let clusterCount = 0;

  for (let i = 0; i < vertCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);

    const gx = Math.round(x * invCell) + 65536;
    const gy = Math.round(y * invCell) + 65536;
    const gz = Math.round(z * invCell) + 65536;

    // Quantize normal bucket (prevents collapsing sharp trunk/bumper creases)
    let nKey = 0;
    if (normAttr) {
      const nx = Math.round(normAttr.getX(i) * 2) + 2;
      const ny = Math.round(normAttr.getY(i) * 2) + 2;
      const nz = Math.round(normAttr.getZ(i) * 2) + 2;
      nKey = nx * 25 + ny * 5 + nz;
    }

    // Quantize UV island bucket (prevents stretching textures across UV seams)
    let uKey = 0;
    if (uvAttr) {
      const u = Math.round(uvAttr.getX(i) * 10) & 255;
      const v = Math.round(uvAttr.getY(i) * 10) & 255;
      uKey = (u << 8) | v;
    }

    const key = `${gx}_${gy}_${gz}_${nKey}_${uKey}`;

    let cid = cellMap.get(key);
    if (cid === undefined) {
      cid = clusterCount++;
      cellMap.set(key, cid);
    }
    vertToCluster[i] = cid;

    const p3 = cid * 3;
    sumPos[p3] += x;
    sumPos[p3 + 1] += y;
    sumPos[p3 + 2] += z;
    counts[cid]++;

    if (sumNorm && normAttr) {
      sumNorm[p3] += normAttr.getX(i);
      sumNorm[p3 + 1] += normAttr.getY(i);
      sumNorm[p3 + 2] += normAttr.getZ(i);
    }
    if (sumUv && uvAttr) {
      const p2 = cid * 2;
      sumUv[p2] += uvAttr.getX(i);
      sumUv[p2 + 1] += uvAttr.getY(i);
    }
  }

  const rawIndices = new Uint32Array(triCount * 3);
  let outTriIdx = 0;
  for (let t = 0; t < triCount; t++) {
    const a = idx ? idx.getX(t * 3) : t * 3;
    const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

    const ca = vertToCluster[a];
    const cb = vertToCluster[b];
    const cc = vertToCluster[c];
    if (ca === cb || cb === cc || cc === ca) continue;

    rawIndices[outTriIdx++] = ca;
    rawIndices[outTriIdx++] = cb;
    rawIndices[outTriIdx++] = cc;
  }

  if (outTriIdx < 12) return geometry;

  const outPos = new Float32Array(clusterCount * 3);
  const outNorm = sumNorm ? new Float32Array(clusterCount * 3) : null;
  const outUv = sumUv ? new Float32Array(clusterCount * 2) : null;

  for (let c = 0; c < clusterCount; c++) {
    const cnt = counts[c] || 1;
    const invCnt = 1 / cnt;
    const p3 = c * 3;
    outPos[p3] = sumPos[p3] * invCnt;
    outPos[p3 + 1] = sumPos[p3 + 1] * invCnt;
    outPos[p3 + 2] = sumPos[p3 + 2] * invCnt;

    if (outNorm) {
      const nx = sumNorm[p3];
      const ny = sumNorm[p3 + 1];
      const nz = sumNorm[p3 + 2];
      const nLen = Math.hypot(nx, ny, nz) || 1;
      outNorm[p3] = nx / nLen;
      outNorm[p3 + 1] = ny / nLen;
      outNorm[p3 + 2] = nz / nLen;
    }
    if (outUv) {
      const p2 = c * 2;
      outUv[p2] = sumUv[p2] * invCnt;
      outUv[p2 + 1] = sumUv[p2 + 1] * invCnt;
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
