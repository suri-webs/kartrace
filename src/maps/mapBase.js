import * as THREE from 'three';

export const MAP_SURFACE = {
  ROAD: 0,
  CURB: 1,
  OFFTRACK: 2
};

export function matchesAny(str, patterns) {
  if (!patterns || !patterns.length) return false;
  for (let i = 0; i < patterns.length; i++) {
    if (str.includes(patterns[i])) return true;
  }
  return false;
}

export function rotateLoopPoints(points, startIndex) {
  if (!points || !points.length) return [];
  const k = ((startIndex % points.length) + points.length) % points.length;
  if (k === 0) return points;
  return [...points.slice(k), ...points.slice(0, k)];
}

export function computeStandardGridPose(trackProgress, slotIndex, opts = {}) {
  const laneSpread = opts.laneSpread ?? trackProgress.laneSpread ?? 2.3;
  const lateralOffset = opts.lateralOffset ?? 0;
  const rowStep = opts.rowStep ?? 7.5;
  const firstBack = opts.firstBack ?? 10.0;
  const firstAhead = opts.firstAhead ?? 28.0;

  let s;
  if (trackProgress.isPointToPoint) {
    const stepAhead = opts.p2pRowStep ?? 6.5;
    s = (firstAhead - slotIndex * stepAhead) / trackProgress.totalLength;
  } else {
    s = 1 - (firstBack + slotIndex * rowStep) / trackProgress.totalLength;
  }

  const { pos, tangent } = trackProgress.sampleAtProgress(s);
  const right = new THREE.Vector3(-tangent.z, 0, tangent.x);
  const lateral = (slotIndex % 2 === 0 ? -laneSpread : laneSpread) + lateralOffset;
  pos.addScaledVector(right, lateral);
  const yaw = Math.atan2(tangent.x, tangent.z);
  return { pos, yaw, tangent };
}

/**
 * Builds clean side-rail collision geometry from open boundary edges of road ribbons.
 * Uses track tangent projection so transverse tile joints & mesh seams NEVER create cross-road walls.
 */
export function buildTangentFilteredBoundaryWalls(entries, trackProgress, opts = {}) {
  if (!entries || !entries.length) return null;

  const minTangentDot = opts.minTangentDot ?? 0.62;
  const minCenterDist = opts.minCenterDist ?? 3.8;
  const maxYDelta = opts.maxYDelta ?? 7.5;
  const skipEdgeFn = opts.skipEdge ?? null;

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
      id = verts.length / 3;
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
  const mid = new THREE.Vector3();

  for (const [ek, cnt] of edgeCount) {
    if (cnt !== 1) continue;
    const sep = ek.indexOf('_');
    const a = Number(ek.slice(0, sep));
    const b = Number(ek.slice(sep + 1));

    const ax = verts[a * 3], ay = verts[a * 3 + 1], az = verts[a * 3 + 2];
    const bx = verts[b * 3], by = verts[b * 3 + 1], bz = verts[b * 3 + 2];

    const dx = bx - ax;
    const dz = bz - az;
    const horizLen = Math.hypot(dx, dz);
    if (horizLen < 0.25) continue;

    // Subdivide long boundary edges into <=4m pieces so intersections/crossings can open cleanly
    // without removing valid guardrails further along the same straight edge.
    const subCount = Math.max(1, Math.ceil(horizLen / 4.0));
    const pts = trackProgress?.points;
    const tans = trackProgress?.tangents;
    const segCount = trackProgress ? (trackProgress.isPointToPoint ? pts.length - 1 : pts.length) : 0;
    const minD2 = minCenterDist * minCenterDist;

    for (let s = 0; s < subCount; s++) {
      const t0 = s / subCount;
      const t1 = (s + 1) / subCount;
      const sax = ax + dx * t0, say = ay + (by - ay) * t0, saz = az + dz * t0;
      const sbx = ax + dx * t1, sby = ay + (by - ay) * t1, sbz = az + dz * t1;
      const mx = (sax + sbx) * 0.5;
      const my = (say + sby) * 0.5;
      const mz = (saz + sbz) * 0.5;

      if (trackProgress) {
        let insideDrivableLane = false;
        let bestSegTan = null;
        let bestD2 = Infinity;
        let bestSegY = my;

        for (let i = 0; i < segCount; i++) {
          const aPt = pts[i];
          const bPt = pts[(i + 1) % pts.length];
          const sx = bPt.x - aPt.x;
          const sz = bPt.z - aPt.z;
          const len2 = sx * sx + sz * sz || 1;
          let t = ((mx - aPt.x) * sx + (mz - aPt.z) * sz) / len2;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const px = aPt.x + sx * t;
          const pz = aPt.z + sz * t;
          const py = aPt.y + (bPt.y - aPt.y) * t;
          const d2 = (mx - px) * (mx - px) + (mz - pz) * (mz - pz);
          if (d2 < minD2 && Math.abs(my - py) < 5.0) {
            insideDrivableLane = true;
            break;
          }
          const totalD2 = d2 + (my - py) * (my - py) * 2.0;
          if (totalD2 < bestD2) {
            bestD2 = totalD2;
            bestSegTan = tans[i];
            bestSegY = py;
          }
        }
        if (insideDrivableLane) continue;

        if (bestSegTan) {
          const edgeDirX = dx / horizLen;
          const edgeDirZ = dz / horizLen;
          const tanAlign = Math.abs(edgeDirX * bestSegTan.x + edgeDirZ * bestSegTan.z);
          if (tanAlign < minTangentDot) continue;
          if (Math.abs(my - bestSegY) > maxYDelta) continue;
        }
      }

      if (skipEdgeFn && skipEdgeFn(mx, my, mz)) continue;

      const botA = say - 0.8, topA = say + 3.8;
      const botB = sby - 0.8, topB = sby + 3.8;
      wallVerts.push(
        sax, botA, saz, sbx, botB, sbz, sbx, topB, sbz,
        sax, botA, saz, sbx, topB, sbz, sax, topA, saz
      );
    }
  }

  if (!wallVerts.length) return null;
  const wallGeo = new THREE.BufferGeometry();
  wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallVerts, 3));
  return wallGeo;
}

/**
 * Extracts solid vertical barrier/rock/cliff triangles outside the clear road lane
 * and merges them with optional tangent-filtered road-edge ribbon walls.
 */
export function buildCombinedBarrierWalls(entries, trackProgress, opts = {}) {
  const minDy = opts.minDy ?? 0.35;
  const maxNormalY = opts.maxNormalY ?? 0.45;
  const minCenterDist = opts.minCenterDist ?? 4.8;
  const maxYDiff = opts.maxYDiff ?? 4.2;
  const ribbonGeo = opts.ribbonGeo ?? null;
  const skipTriangle = opts.skipTriangle ?? null;

  const wallVerts = [];
  if (ribbonGeo) {
    const rPos = ribbonGeo.attributes.position;
    for (let i = 0; i < rPos.count; i++) {
      wallVerts.push(rPos.getX(i), rPos.getY(i), rPos.getZ(i));
    }
  }

  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), nr = new THREE.Vector3();
  const mid = new THREE.Vector3();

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
      a.fromBufferAttribute(posAttr, i0).applyMatrix4(mw);
      b.fromBufferAttribute(posAttr, i1).applyMatrix4(mw);
      c.fromBufferAttribute(posAttr, i2).applyMatrix4(mw);

      const dy = Math.max(a.y, b.y, c.y) - Math.min(a.y, b.y, c.y);
      if (dy < minDy) continue;

      e1.subVectors(b, a);
      e2.subVectors(c, a);
      nr.crossVectors(e1, e2);
      const len = nr.length();
      if (len < 1e-5 || Math.abs(nr.y / len) >= maxNormalY) continue;

      let pr = null;
      if (trackProgress) {
        mid.set((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3);
        pr = trackProgress.project(mid, -1);
        if (pr.distanceFromCenter < minCenterDist && Math.abs(mid.y - pr.roadRefY) < maxYDiff) continue;
      }
      if (skipTriangle && skipTriangle({ a, b, c, nr, len, mid, pr })) continue;

      wallVerts.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    }
  }

  if (!wallVerts.length) return null;
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(wallVerts, 3));
  return merged;
}

export function createStandardMapConfig(def) {
  return {
    isPointToPoint: false,
    hasGantryLights: false,
    autoBoundaryWalls: false,
    speedScale: 0.48,
    accelScale: 0.60,
    maxCorridorWidth: 24,
    offtrackWallDist: 0,
    gridLateralOffset: 0,
    bucketCellSize: 85,
    hideNodeCleanPrefixes: [],
    hideMatPatterns: [],
    collisionOnlyMats: [],
    roadPatterns: [],
    curbPatterns: [],
    offtrackPatterns: [],
    wallPatterns: [],
    environment: {
      skyColor: 0x87b8eb,
      fogNear: 200,
      fogFar: 620,
      sunIntensity: 1.55
    },
    classifyObject(objName, matName) {
      const n = (matName || '').toLowerCase();
      if (matchesAny(n, this.wallPatterns)) return 'wall';
      if (matchesAny(n, this.curbPatterns)) return 'curb';
      if (matchesAny(n, this.roadPatterns)) return 'road';
      if (matchesAny(n, this.offtrackPatterns)) return 'offtrack';
      return 'visual';
    },
    getGridPose(slotIndex, trackProgress) {
      return computeStandardGridPose(trackProgress, slotIndex, {
        laneSpread: this.laneSpread,
        lateralOffset: this.gridLateralOffset ?? 0,
        firstBack: this.gridFirstBack ?? 10.0,
        rowStep: this.gridRowStep ?? 7.5,
        firstAhead: this.gridFirstAhead ?? 28.0,
        p2pRowStep: this.gridP2pRowStep ?? 6.5
      });
    },
    buildBoundaryWalls(boundaryEntries, trackProgress) {
      if (!this.autoBoundaryWalls || !boundaryEntries.length) return null;
      return buildTangentFilteredBoundaryWalls(boundaryEntries, trackProgress, {
        minTangentDot: this.boundaryMinTangentDot ?? 0.62,
        minCenterDist: this.boundaryMinCenterDist ?? 3.8,
        maxYDelta: this.boundaryMaxYDelta ?? 7.5,
        skipEdge: this.skipBoundaryEdge ?? null
      });
    },
    ...def
  };
}
