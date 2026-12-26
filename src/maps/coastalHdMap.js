import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import { createStandardMapConfig, rotateLoopPoints } from './mapBase.js';

// Rotate loop start directly onto the Talking Tom beach archway (orig idx 83, z~11.7)
// so all 4 grid cars spawn on the wide flat straight looking right at the traffic-light arch!
const COASTAL_HD_POINTS = rotateLoopPoints(EXTRACTED_TRACK_PATHS.map_hd.pts, 83).map((pt) => [...pt]);

// Smoothly align waypoints onto the clean open road channels observed in map_hd.glb:
// - pt44..49: 12:30 underwater/underground entrance ramp (clears inner hd_08_02 boulder)
// - pt79..83: 9:00 waterfall arch gateway (centered between left cliff and center pillar)
// - pt85..94: West sand lane cleanly clearing the Blue Whale (hd_09_05) chest & tail fluke
const COASTAL_HD_WAYPOINT_OVERRIDES = {
  44: [-36.5, 16.78, -104.5],
  45: [-37.5, 15.41, -109.6],
  46: [-37.5, 14.06, -115.6],
  47: [-38.5, 13.31, -120.0],
  48: [-42.5, 12.03, -123.5],
  49: [-51.0, 9.14, -125.0],
  79: [-193.5, 21.38, -58.8],
  80: [-195.4, 21.03, -52.4],
  81: [-195.4, 20.91, -46.0],
  82: [-194.6, 21.03, -40.0],
  83: [-190.0, 21.36, -34.0],
  85: [-188.5, 21.47, -21.5],
  86: [-193.5, 21.46, -15.5],
  87: [-195.5, 21.55, -9.5],
  88: [-196.0, 21.61, -3.5],
  89: [-195.5, 21.60, 2.5],
  90: [-194.5, 21.56, 8.5],
  91: [-193.0, 21.53, 14.5],
  92: [-193.0, 21.53, 21.5],
  93: [-185.0, 21.27, 28.0],
  94: [-172.0, 20.87, 34.0]
};
for (const [idxStr, coords] of Object.entries(COASTAL_HD_WAYPOINT_OVERRIDES)) {
  COASTAL_HD_POINTS[Number(idxStr)] = coords;
}

export const COASTAL_HD_MAP = createStandardMapConfig({
  id: 'hd',
  name: 'Coastal HD',
  tag: 'COASTAL HD',
  file: '/map_hd.glb',
  scale: 55,
  laneSpread: 2.4,
  gridFirstBack: 6.5,
  gridRowStep: 6.2,
  bucketCellSize: 180,
  speedScale: 0.44,
  accelScale: 0.52,
  maxCorridorWidth: 15.5,
  getMaxCorridorWidth(idx) {
    // Allow driving BOTH the West sand road & East Pirate-Ship cove road around the Blue Whale split
    if (idx >= 82 && idx <= 96) return 52.0;
    // Open the full 35-55m wide Underground/Underwater Canyon floor (boost pads sit up to 23m wide!)
    if (idx >= 47 && idx <= 72) return 34.0;
    // Smooth transitions at cave mouths, waterfall arch split, and south bridge
    if (idx >= 42 && idx <= 46) return 17.0;
    if ((idx >= 73 && idx <= 81) || (idx >= 97 && idx <= 104)) return 21.0;
    return 15.5;
  },
  offtrackWallDist: 15.5,
  points: COASTAL_HD_POINTS,
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceNodes: ['road_hd_001__6'],
  // Exclude hd_04 (water/waterfall) and hd_07 (alpha-cutout foliage/palms/coral),
  // while keeping steep vertical walls from hd_11 (orange chevron barriers & horizontal wooden fence rails).
  boundarySourceMats: ['hd_03', 'hd_06', 'hd_08', 'hd_09', 'hd_10', 'hd_11', 'ht_08_1'],
  buildBoundaryWalls(boundaryEntries, trackProgress) {
    const ribbonEntries = boundaryEntries.filter((e) => e.objName === 'road_hd_001__6');
    const obstacleEntries = boundaryEntries.filter(
      (e) =>
        e.matName &&
        !e.matName.includes('road_hd_001') &&
        !e.matName.includes('hd_04') &&
        !e.matName.includes('cw_noise10') &&
        !(e.objName && e.objName.includes('hd_pb'))
    );

    if (!ribbonEntries.length) return null;

    // 1. Build a temporary world-space BVH of the artist's drivable collision ribbon (`road_hd_001__6`)
    //    so boundary extraction & overhead cave clearance use exact 3D local floor heights.
    let ribbonVertTotal = 0;
    for (const e of ribbonEntries) {
      const g = e.geometry;
      ribbonVertTotal += g.index ? g.index.count : g.attributes.position.count;
    }
    const ribbonPosArr = new Float32Array(ribbonVertTotal * 3);
    const v = new THREE.Vector3();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), nr = new THREE.Vector3();

    const vMap = new Map();
    const weldVerts = [];
    const edgeCount = new Map();
    const edgeSample = new Map();
    const weld = (pt) => {
      const key =
        Math.round(pt.x * 12) * 1099511627776 +
        (Math.round(pt.y * 12) + 524288) * 1048576 +
        (Math.round(pt.z * 12) + 524288);
      let id = vMap.get(key);
      if (id === undefined) {
        id = weldVerts.length / 3;
        vMap.set(key, id);
        weldVerts.push(pt.x, pt.y, pt.z);
      }
      return id;
    };

    let rwOff = 0;
    for (const e of ribbonEntries) {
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
        ribbonPosArr[rwOff++] = a.x; ribbonPosArr[rwOff++] = a.y; ribbonPosArr[rwOff++] = a.z;
        ribbonPosArr[rwOff++] = b.x; ribbonPosArr[rwOff++] = b.y; ribbonPosArr[rwOff++] = b.z;
        ribbonPosArr[rwOff++] = c.x; ribbonPosArr[rwOff++] = c.y; ribbonPosArr[rwOff++] = c.z;

        const ia = weld(a);
        const ib = weld(b);
        const ic = weld(c);
        for (const [p, q] of [[ia, ib], [ib, ic], [ic, ia]]) {
          if (p === q) continue;
          const ek = p < q ? `${p}_${q}` : `${q}_${p}`;
          edgeCount.set(ek, (edgeCount.get(ek) || 0) + 1);
          if (!edgeSample.has(ek)) edgeSample.set(ek, [p, q]);
        }
      }
    }

    const ribbonTmpGeo = new THREE.BufferGeometry();
    ribbonTmpGeo.setAttribute('position', new THREE.BufferAttribute(ribbonPosArr, 3));
    const ribbonBvh = new MeshBVH(ribbonTmpGeo, { maxLeafTris: 16 });
    ribbonTmpGeo.boundsTree = ribbonBvh;
    const ribbonMesh = new THREE.Mesh(ribbonTmpGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));

    const rc = new THREE.Raycaster();
    rc.firstHitOnly = false;
    const downDir = new THREE.Vector3(0, -1, 0);
    const rayOrig = new THREE.Vector3();
    const hits = [];

    const hasRibbonAt = (x, yRef, z, yTol = 2.8) => {
      rayOrig.set(x, yRef + 4.5, z);
      rc.set(rayOrig, downDir);
      rc.near = 0;
      rc.far = 9.0;
      hits.length = 0;
      rc.intersectObject(ribbonMesh, false, hits);
      for (let i = 0; i < hits.length; i++) {
        if (Math.abs(hits[i].point.y - yRef) < yTol) return true;
      }
      return false;
    };

    const getVerticalStackAt = (x, z) => {
      rayOrig.set(x, 65.0, z);
      rc.set(rayOrig, downDir);
      rc.near = 0;
      rc.far = 85.0;
      hits.length = 0;
      rc.intersectObject(ribbonMesh, false, hits);
      return hits;
    };

    const getFloorYAt = (x, yHint, z) => {
      rayOrig.set(x, Math.max(yHint + 6.0, 42.0), z);
      rc.set(rayOrig, downDir);
      rc.near = 0;
      rc.far = 45.0;
      hits.length = 0;
      rc.intersectObject(ribbonMesh, false, hits);
      if (!hits.length) return null;
      let best = hits[0].point.y;
      let bestD = Math.abs(best - yHint);
      for (let i = 1; i < hits.length; i++) {
        const d = Math.abs(hits[i].point.y - yHint);
        if (d < bestD) {
          bestD = d;
          best = hits[i].point.y;
        }
      }
      return best;
    };

    // Precompute centerline segments so submerged seam edges inside the central 8m corridor never protrude into a lane
    const clPts = COASTAL_HD_POINTS;
    const isNearCenterlineSameLayer = (x, y, z, minClearSq = 14.44) => {
      for (let i = 0; i < clPts.length; i++) {
        const p0 = clPts[i];
        const p1 = clPts[(i + 1) % clPts.length];
        const syAvg = (p0[1] + p1[1]) * 0.5;
        if (Math.abs(syAvg - y) > 4.5) continue;
        const sx = p1[0] - p0[0];
        const sz = p1[2] - p0[2];
        const l2 = sx * sx + sz * sz;
        let t = l2 > 1e-4 ? ((x - p0[0]) * sx + (z - p0[2]) * sz) / l2 : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const segY = p0[1] + (p1[1] - p0[1]) * t;
        if (Math.abs(segY - y) > 4.2) continue;
        const dx = x - (p0[0] + sx * t);
        const dz = z - (p0[2] + sz * t);
        if (dx * dx + dz * dz < minClearSq) return true;
      }
      return false;
    };

    const wallVerts = [];
    const mid = { x: 0, y: 0, z: 0 };

    try {
      // 2. Seal ONLY genuine outer track/cliff/canyon perimeters (one-sided test deletes 100% of tile seams!)
      for (const [ek, cnt] of edgeCount) {
        if (cnt !== 1) continue;
        const [ia, ib] = edgeSample.get(ek);
        const ax = weldVerts[ia * 3], ay = weldVerts[ia * 3 + 1], az = weldVerts[ia * 3 + 2];
        const bx = weldVerts[ib * 3], by = weldVerts[ib * 3 + 1], bz = weldVerts[ib * 3 + 2];
        const dx = bx - ax;
        const dz = bz - az;
        const hLen = Math.hypot(dx, dz);
        if (hLen < 0.2) continue;

        const subCount = Math.max(1, Math.ceil(hLen / 3.2));
        const nx = -dz / hLen;
        const nz = dx / hLen;

        for (let s = 0; s < subCount; s++) {
          const t0 = s / subCount;
          const t1 = (s + 1) / subCount;
          const sax = ax + dx * t0, say = ay + (by - ay) * t0, saz = az + dz * t0;
          const sbx = ax + dx * t1, sby = ay + (by - ay) * t1, sbz = az + dz * t1;
          const mx = (sax + sbx) * 0.5;
          const my = (say + sby) * 0.5;
          const mz = (saz + sbz) * 0.5;

          // Unreachable elevated cliff shelf above the Pirate Cove isn't part of the drivable track
          if (my > 26.5 && mx < -85) continue;

          // Skip submerged apron seams buried directly underneath an upper drivable road sheet
          const stack = getVerticalStackAt(mx, mz);
          let buriedUnderUpper = false;
          let upperY = null;
          let lowerY = null;
          for (let i = 0; i < stack.length; i++) {
            const sy = stack[i].point.y;
            if (sy > my + 0.35 && sy < my + 5.2) {
              buriedUnderUpper = true;
              break;
            }
            if (sy >= my + 5.2 && (upperY === null || sy < upperY)) upperY = sy;
            if (sy <= my - 3.8 && (lowerY === null || sy > lowerY)) lowerY = sy;
          }
          if (buriedUnderUpper) continue;

          // Never let an internal ribbon seam slice through the main +-3.8m driving lanes
          if (isNearCenterlineSameLayer(mx, my, mz)) continue;

          // Test close (0.45m) first so tight South-Island hairpins don't bridge across a 2m corner gap;
          // fall back to 1.15m only when both 0.45m sides are off-mesh
          const a045 = hasRibbonAt(mx + nx * 0.45, my, mz + nz * 0.45, 3.0);
          const b045 = hasRibbonAt(mx - nx * 0.45, my, mz - nz * 0.45, 3.0);
          if (a045 === b045) {
            if (a045) continue; // Interior seam or overlapping ramp step
            const a115 = hasRibbonAt(mx + nx * 1.15, my, mz + nz * 1.15, 3.0);
            const b115 = hasRibbonAt(mx - nx * 1.15, my, mz - nz * 1.15, 3.0);
            if (a115 === b115) continue;
          }

          // Extrude high enough above down-sloped sea aprons (+6.8m) & low enough below up-sloped curbs (-3.6m),
          // while clamping cleanly below/above any stacked road deck
          const topCap = upperY !== null ? Math.min(6.8, upperY - my - 0.6) : 6.8;
          const botCap = lowerY !== null ? Math.max(-3.6, lowerY - my + 2.8) : -3.6;
          if (topCap - botCap < 1.2) continue;

          const botA = say + botCap, topA = say + topCap;
          const botB = sby + botCap, topB = sby + topCap;
          wallVerts.push(
            sax, botA, saz, sbx, botB, sbz, sbx, topB, sbz,
            sax, botA, saz, sbx, topB, sbz, sax, topA, saz
          );
        }
      }

      // Helper to detect drivable ramp/bridge top decks near a bevel skirt triangle
      const hasRibbonDeckNearTop = (x, z, triMaxY) => {
        rayOrig.set(x, triMaxY + 0.45, z);
        rc.set(rayOrig, downDir);
        rc.near = 0;
        rc.far = 0.78; // deck within [triMaxY - 0.33 .. triMaxY + 0.45]
        hits.length = 0;
        rc.intersectObject(ribbonMesh, false, hits);
        if (hits.length > 0) return true;
        const offs = [[1.25, 0], [-1.25, 0], [0, 1.25], [0, -1.25]];
        for (let k = 0; k < offs.length; k++) {
          rayOrig.set(x + offs[k][0], triMaxY + 0.45, z + offs[k][1]);
          rc.set(rayOrig, downDir);
          rc.near = 0;
          rc.far = 0.78;
          hits.length = 0;
          rc.intersectObject(ribbonMesh, false, hits);
          if (hits.length > 0) return true;
        }
        return false;
      };

      // 3. Add steep car-height obstacle faces (rocks, cliffs, huts & Blue Whale) strictly inside [floorY+0.42 .. floorY+2.28]
      //    so overhead caves, tunnel entrances, waterfall arches, and whale flukes remain 100% open underneath.
      for (const e of obstacleEntries) {
        const g = e.geometry;
        const posAttr = g.attributes.position;
        const idx = g.index;
        const mw = e.matrixWorld;
        const isWhale = Boolean(e.objName && e.objName.includes('hd_09_05'));
        const isBarrierRail = e.matName === 'hd_11' || (e.matName && e.matName.includes('hd_11'));
        const maxNormY = isWhale ? 0.65 : (isBarrierRail ? 0.62 : 0.60);
        const minSpanY = isBarrierRail ? 0.14 : 0.30;
        const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(posAttr.count / 3);

        for (let t = 0; t < triCount; t++) {
          const i0 = idx ? idx.getX(t * 3) : t * 3;
          const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
          const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
          a.fromBufferAttribute(posAttr, i0).applyMatrix4(mw);
          b.fromBufferAttribute(posAttr, i1).applyMatrix4(mw);
          c.fromBufferAttribute(posAttr, i2).applyMatrix4(mw);

          const triMinY = Math.min(a.y, b.y, c.y);
          const triMaxY = Math.max(a.y, b.y, c.y);
          if (triMaxY - triMinY < minSpanY) continue;

          e1.subVectors(b, a);
          e2.subVectors(c, a);
          nr.crossVectors(e1, e2);
          const len = nr.length();
          if (len < 1e-5 || Math.abs(nr.y / len) >= maxNormY) continue;

          mid.x = (a.x + b.x + c.x) / 3;
          mid.y = (a.y + b.y + c.y) / 3;
          mid.z = (a.z + b.z + c.z) / 3;
          if (mid.x < -245 || mid.x > 115 || mid.z < -168 || mid.z > 155) continue;

          const pr = isBarrierRail ? trackProgress.project(mid, -1) : null;
          let floorY = getFloorYAt(mid.x, mid.y, mid.z);
          if (floorY === null) {
            const pfb = pr || trackProgress.project(mid, -1);
            if (pfb.distanceFromCenter > 42) continue;
            floorY = pfb.roadRefY;
          }

          if (triMinY >= floorY + 2.28 || triMaxY <= floorY + 0.42) continue;

          // Skip downhill ramp/bridge lip skirts whose top edge sits flush with an adjacent drivable deck
          if (!isWhale && !isBarrierRail && triMinY < floorY - 0.15 && hasRibbonDeckNearTop(mid.x, mid.z, triMaxY)) continue;

          wallVerts.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);

          // Ground horizontal wooden fence rails & chevron barriers onto road & bank floor so cars never slip under/climb banks
          if (isBarrierRail && triMinY < floorY + 1.65) {
            let skirtY = floorY - 0.55;
            if (pr && pr.distanceFromCenter < 18 && Math.abs(floorY - pr.roadRefY) < 2.2) {
              skirtY = Math.min(skirtY, pr.roadRefY - 0.65);
            }
            const stack = getVerticalStackAt(mid.x, mid.z);
            for (let k = 0; k < stack.length; k++) {
              const sy = stack[k].point.y;
              if (sy < floorY - 3.2 && skirtY < sy + 2.4) skirtY = sy + 2.4;
            }
            if (triMinY > skirtY + 0.08) {
              wallVerts.push(
                a.x, skirtY, a.z, b.x, skirtY, b.z, b.x, b.y, b.z,
                a.x, skirtY, a.z, b.x, b.y, b.z, a.x, a.y, a.z,
                b.x, skirtY, b.z, c.x, skirtY, c.z, c.x, c.y, c.z,
                b.x, skirtY, b.z, c.x, c.y, c.z, b.x, b.y, b.z,
                c.x, skirtY, c.z, a.x, skirtY, a.z, a.x, a.y, a.z,
                c.x, skirtY, c.z, a.x, a.y, a.z, c.x, c.y, c.z
              );
            }
          }

          // Ground low-chin Blue Whale body faces onto sand so cars cannot duck under its nose
          if (isWhale && triMinY < floorY + 1.85 && triMinY > floorY - 2.5) {
            const skirtY = floorY - 2.6;
            wallVerts.push(
              a.x, skirtY, a.z, b.x, skirtY, b.z, b.x, b.y, b.z,
              a.x, skirtY, a.z, b.x, b.y, b.z, a.x, a.y, a.z,
              b.x, skirtY, b.z, c.x, skirtY, c.z, c.x, c.y, c.z,
              b.x, skirtY, b.z, c.x, c.y, c.z, b.x, b.y, b.z,
              c.x, skirtY, c.z, a.x, skirtY, a.z, a.x, a.y, a.z,
              c.x, skirtY, c.z, a.x, a.y, a.z, c.x, c.y, c.z
            );
          }
        }
      }
    } finally {
      ribbonTmpGeo.dispose();
    }

    if (!wallVerts.length) return null;
    const outGeo = new THREE.BufferGeometry();
    outGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallVerts, 3));
    return outGeo;
  },
  hideNodeCleanPrefixes: ['minimaproad', 'hd0405', 'hdpb1'],
  hideMatPatterns: ['minimap', 'sky_hd'],
  collisionOnlyMats: ['road_hd_001__6', 'hd_04_1'],
  // Guardrails are generated strictly from tangent-filtered road_hd_001__6 edges
  // so scenic arches, huts, rocks and banners never block the tarmac
  roadPatterns: ['road_hd_001__6', 'road_hd_01', 'road_hd_05', 'hd_15'],
  curbPatterns: [],
  offtrackPatterns: ['hd_02', 'hd_11'],
  waterMats: ['hd_04', 'hd_04_2', 'cw_noise10_zj2'],
  waterStyle: { opacity: 0.8, shallow: 0x0ea4b5, deep: 0x064178, rippleScale: 0.34 },
  wallPatterns: [],
  environment: {
    skyColor: 0x7bc2f5,
    fogNear: 230,
    fogFar: 700,
    sunIntensity: 1.65
  },
  roadLights: [
    { pos: [70.17, 22.1, 11.73], isStreetLamp: true },
    { pos: [54.0, 21.9, -4.5], isHousePool: true, scale: 1.1 },
    { pos: [-0.31, 21.7, -44.43], isHousePool: true, scale: 1.05 },
    { pos: [-12.96, 21.3, -96.14], isStreetLamp: true },
    { pos: [-118.56, 4.7, -121.16], isHousePool: true, scale: 1.1 },
    { pos: [-195.40, 21.1, -52.40], isStreetLamp: true },
    { pos: [-153.33, 21.7, 67.78], isHousePool: true, scale: 1.05 },
    { pos: [-37.63, 23.7, 86.97], isStreetLamp: true },
    { pos: [25.67, 28.6, 70.27], isHousePool: true, scale: 1.05 }
  ]
});
