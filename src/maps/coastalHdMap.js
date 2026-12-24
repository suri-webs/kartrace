import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import {
  createStandardMapConfig,
  rotateLoopPoints,
  buildTangentFilteredBoundaryWalls,
  buildCombinedBarrierWalls
} from './mapBase.js';

// Rotate loop start directly onto the Talking Tom beach archway (orig idx 83, z~11.7)
// so all 4 grid cars spawn on the wide flat straight looking right at the traffic-light arch!
const COASTAL_HD_POINTS = rotateLoopPoints(EXTRACTED_TRACK_PATHS.map_hd.pts, 83).map((pt) => [...pt]);

// Route centerline around the wide open West sand road beside the Blue Whale (hd_09_05)
// so the solid Blue Whale blocks the center path while BOTH West & East roads remain open.
const WHALE_BYPASS_WEST = {
  85: [-188.5, 21.47, -21.5],
  86: [-193.5, 21.46, -15.5],
  87: [-195.5, 21.55, -9.5],
  88: [-196.0, 21.61, -3.5],
  89: [-195.5, 21.60, 2.5],
  90: [-194.5, 21.56, 8.5],
  91: [-193.0, 21.53, 14.5],
  92: [-191.0, 20.90, 21.5],
  93: [-182.0, 20.79, 27.5]
};
for (const [idxStr, coords] of Object.entries(WHALE_BYPASS_WEST)) {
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
  maxCorridorWidth: 11.2,
  getMaxCorridorWidth(idx) {
    // Allow driving on BOTH the West sand road and East Pirate-Ship road around the Blue Whale split
    if (idx >= 82 && idx <= 95) return 56.0;
    // Keep cars cleanly off overhanging underwater canyon rocks (pt40..pt74)
    if (idx >= 40 && idx <= 74) return 6.4;
    return 11.2;
  },
  offtrackWallDist: 11.2,
  points: COASTAL_HD_POINTS,
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceNodes: ['road_hd_001__6'],
  // Exclude hd_04 (water/waterfall), hd_07 (alpha-cutout grass/seaweed/coral), and hd_11 (flat sand ground)
  // so cars drive cleanly through foliage and only collide with real road edges, rocks, cliffs, barriers & the Blue Whale.
  boundarySourceMats: ['hd_03', 'hd_06', 'hd_08', 'hd_09', 'hd_10', 'ht_08_1'],
  boundaryMinTangentDot: 0.58,
  boundaryMinCenterDist: 6.8,
  buildBoundaryWalls(boundaryEntries, trackProgress) {
    const ribbonEntries = boundaryEntries.filter((e) => e.matName && e.matName.includes('road_hd_001'));
    // Blue Whale (hd_09_05) is 100% solid (minCenterDist: 0) so the center path through it is closed,
    // while waterfall rock pillar & side cliffs (hd_09_02/03 & hd_06_01) keep both left & right split paths open.
    const whaleEntries = boundaryEntries.filter((e) => e.objName && e.objName.includes('hd_09_05'));
    const rockEntries = boundaryEntries.filter(
      (e) =>
        e.objName &&
        !e.objName.includes('hd_09_05') &&
        (e.objName.includes('hd_09_') ||
          e.objName.includes('hd_08_') ||
          e.objName.includes('hd_06_'))
    );
    const envEntries = boundaryEntries.filter(
      (e) =>
        e.matName &&
        !e.matName.includes('road_hd_001') &&
        !e.matName.includes('hd_04_1') &&
        !e.matName.includes('cw_noise10') &&
        !(e.objName && e.objName.includes('hd_pb')) &&
        !whaleEntries.includes(e) &&
        !rockEntries.includes(e)
    );

    const ribbonGeo = buildTangentFilteredBoundaryWalls(ribbonEntries, trackProgress, {
      minTangentDot: this.boundaryMinTangentDot ?? 0.58,
      minCenterDist: this.boundaryMinCenterDist ?? 6.8,
      maxYDelta: 7.5,
      // Keep the Blue Whale approach sand ramp (pt77..pt82) completely free of angled ribbon edges
      skipEdge: (mx, _my, mz) => mx >= -186 && mx <= -173 && mz >= -58 && mz <= -28
    });
    // Only skip downstream-facing faces on overhead road arches/banners near centerline;
    // ALL side cliffs, huts, rocks and the Blue Whale stay 100% solid from every angle!
    const skipDownstreamBackface = ({ nr, len, pr }) => {
      if (!pr || pr.distanceFromCenter >= 7.2) return false;
      const fdot = (nr.x * pr.tangent.x + nr.z * pr.tangent.z) / len;
      return fdot > 0.25;
    };

    const envGeo = buildCombinedBarrierWalls(envEntries, trackProgress, {
      ribbonGeo,
      minDy: 0.35,
      maxNormalY: 0.56,
      minCenterDist: 5.4,
      maxYDiff: 3.4,
      skipTriangle: skipDownstreamBackface
    });
    const rockGeo = buildCombinedBarrierWalls(rockEntries, trackProgress, {
      ribbonGeo: envGeo,
      minDy: 0.30,
      maxNormalY: 0.72,
      minCenterDist: 5.8,
      maxYDiff: 4.5
    });
    const whaleGeo = buildCombinedBarrierWalls(whaleEntries, trackProgress, {
      ribbonGeo: rockGeo,
      minDy: 0.32,
      maxNormalY: 0.62,
      minCenterDist: 0,
      maxYDiff: 3.2
    });
    if (!whaleGeo) return null;

    // Ground low-chin Blue Whale body faces (<= 1.85m above road) down onto sand so cars cannot duck underneath its nose
    const pos = whaleGeo.attributes.position;
    const extraVerts = [];
    const mid = { x: 0, y: 0, z: 0 };
    const rCount = rockGeo ? rockGeo.attributes.position.count : 0;
    for (let i = rCount; i + 2 < pos.count; i += 3) {
      const ay = pos.getY(i), by = pos.getY(i + 1), cy = pos.getY(i + 2);
      const minY = Math.min(ay, by, cy);
      if (minY > 22.8) continue;
      const ax = pos.getX(i), az = pos.getZ(i);
      const bx = pos.getX(i + 1), bz = pos.getZ(i + 1);
      const cx = pos.getX(i + 2), cz = pos.getZ(i + 2);
      mid.x = (ax + bx + cx) / 3;
      mid.y = (ay + by + cy) / 3;
      mid.z = (az + bz + cz) / 3;
      const pr = trackProgress.project(mid, -1);
      if (minY < pr.roadRefY + 1.85 && minY > pr.roadRefY - 2.5) {
        const floorY = pr.roadRefY - 2.6;
        extraVerts.push(
          ax, floorY, az, bx, floorY, bz, bx, by, bz,
          ax, floorY, az, bx, by, bz, ax, ay, az,
          bx, floorY, bz, cx, floorY, cz, cx, cy, cz,
          bx, floorY, bz, cx, cy, cz, bx, by, bz,
          cx, floorY, cz, ax, floorY, az, ax, ay, az,
          cx, floorY, cz, ax, ay, az, cx, cy, cz
        );
      }
    }
    if (!extraVerts.length) return whaleGeo;
    const out = new Float32Array(pos.array.length + extraVerts.length);
    out.set(pos.array, 0);
    out.set(extraVerts, pos.array.length);
    whaleGeo.setAttribute('position', new whaleGeo.attributes.position.constructor(out, 3));
    return whaleGeo;
  },
  hideNodeCleanPrefixes: ['minimaproad'],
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
  }
});
