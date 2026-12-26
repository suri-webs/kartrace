import * as THREE from 'three';
import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import {
  createStandardMapConfig,
  rotateLoopPoints,
  matchesAny,
  buildCombinedBarrierWalls
} from './mapBase.js';

function buildSolidFenceWalls(entries, trackProgress) {
  if (!entries || !entries.length) return null;
  const wallVerts = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const nr = new THREE.Vector3();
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

      e1.subVectors(b, a);
      e2.subVectors(c, a);
      nr.crossVectors(e1, e2);
      const len = nr.length();
      if (len < 1e-5 || Math.abs(nr.y / len) >= 0.62) continue;

      mid.set((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3);
      const pr = trackProgress.project(mid, -1);
      if (pr.distanceFromCenter < 3.0 || pr.distanceFromCenter > 22.5) continue;
      if (mid.y < pr.roadRefY - 0.6 || mid.y > pr.roadRefY + 2.8) continue;

      // Pick the widest horizontal edge of this fence triangle to span rail gaps solidly
      const dab = Math.hypot(b.x - a.x, b.z - a.z);
      const dbc = Math.hypot(c.x - b.x, c.z - b.z);
      const dca = Math.hypot(a.x - c.x, a.z - c.z);
      let p0 = a;
      let p1 = b;
      let best = dab;
      if (dbc > best) {
        best = dbc;
        p0 = b;
        p1 = c;
      }
      if (dca > best) {
        best = dca;
        p0 = c;
        p1 = a;
      }
      if (best < 0.08) continue;

      const botY = Math.min(a.y, b.y, c.y, pr.roadRefY) - 0.8;
      const topY = Math.max(a.y, b.y, c.y, pr.roadRefY + 2.6) + 1.2;
      wallVerts.push(
        p0.x, botY, p0.z,
        p1.x, botY, p1.z,
        p1.x, topY, p1.z,
        p0.x, botY, p0.z,
        p1.x, topY, p1.z,
        p0.x, topY, p0.z
      );
    }
  }

  if (!wallVerts.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(wallVerts, 3));
  return geo;
}

export const CITY_SPEEDWAY_MAP = createStandardMapConfig({
  id: 'city',
  name: 'Lotus Valley',
  tag: 'LOTUS VALLEY',
  file: '/map_slsg.glb',
  scale: 72,
  laneSpread: 2.3,
  gridFirstBack: 7.5,
  gridRowStep: 6.2,
  bucketCellSize: 180,
  isPointToPoint: false,
  speedScale: 0.42,
  accelScale: 0.50,
  maxCorridorWidth: 21.5,
  offtrackWallDist: 0,
  hazardWaterY: 1.68,
  hazardRespawnBack: 10,
  points: rotateLoopPoints(EXTRACTED_TRACK_PATHS.map_slsg.pts, 12),
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceMats: ['slsg_06', 'slsg_04', 'slsg_toutie', 'slsg_02'],
  buildBoundaryWalls(boundaryEntries, trackProgress) {
    const fenceEntries = boundaryEntries.filter(
      (e) => e.matName && (e.matName.includes('slsg_06') || e.matName.includes('slsg_04') || e.matName.includes('slsg_toutie'))
    );
    const terrainEntries = boundaryEntries.filter(
      (e) => e.matName && !e.matName.includes('slsg_06') && !e.matName.includes('slsg_04') && !e.matName.includes('slsg_toutie')
    );
    const fenceGeo = buildSolidFenceWalls(fenceEntries, trackProgress);
    return buildCombinedBarrierWalls(terrainEntries, trackProgress, {
      ribbonGeo: fenceGeo,
      minDy: 0.65,
      maxNormalY: 0.35,
      minCenterDist: 6.5,
      maxYDiff: 4.0
    });
  },
  hideNodeCleanPrefixes: ['mini_map_road', 'slsg0502'],
  hideMatPatterns: ['minimap', 'sky_slsg'],
  collisionOnlyMats: ['road_slsg_001__0'],
  roadPatterns: ['road_slsg_001__0', 'road_slsg_01', 'road_slsg_02', 'road_slsg_03'],
  curbPatterns: [],
  offtrackPatterns: ['slsg_01', 'slsg_03', 'slsg_07'],
  waterMats: ['slsg_05', 'slsg_05_a'],
  waterStyle: { opacity: 0.78, shallow: 0x3eb89a, deep: 0x155d6e, rippleScale: 0.42 },
  wallPatterns: [],
  classifyObject(objName, matName) {
    const o = (objName || '').toLowerCase();
    const m = (matName || '').toLowerCase();
    // Lotus leaves/pond collision decor must not act as drivable road
    if (o.includes('heye')) return 'visual';
    if (o.startsWith('road_') || matchesAny(m, this.roadPatterns)) return 'road';
    if (matchesAny(m, this.wallPatterns)) return 'wall';
    if (matchesAny(m, this.curbPatterns)) return 'curb';
    if (matchesAny(m, this.offtrackPatterns)) return 'offtrack';
    return 'visual';
  },
  environment: {
    skyColor: 0x99d6ff,
    fogNear: 240,
    fogFar: 720,
    sunIntensity: 1.65
  },
  roadLights: [
    { pos: [-88.07, 4.0, 3.27], isStreetLamp: true },
    { pos: [-93.5, 4.8, -22.0], isStreetLamp: true },
    { pos: [-109.34, 9.9, -85.83], isHousePool: true, scale: 1.05 },
    { pos: [-4.44, 8.5, -79.44], isHousePool: true, scale: 1.05 },
    { pos: [103.58, 8.7, -78.11], isHousePool: true, scale: 1.05 },
    { pos: [63.68, 2.9, 1.28], isStreetLamp: true },
    { pos: [73.77, 6.6, 52.26], isHousePool: true, scale: 1.05 },
    { pos: [-2.76, 3.8, 79.26], isStreetLamp: true },
    { pos: [-76.22, 7.1, 102.98], isHousePool: true, scale: 1.05 }
  ]
});
