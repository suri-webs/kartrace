import * as THREE from 'three';
import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import {
  createStandardMapConfig,
  matchesAny,
  rotateLoopPoints,
  buildTangentFilteredBoundaryWalls
} from './mapBase.js';

export const STUNT_CIRCUIT_MAP = createStandardMapConfig({
  id: 'lowpoly',
  name: 'Oasis Circuit',
  tag: 'OASIS CIRCUIT',
  file: '/map_xs02.glb',
  scale: 54,
  laneSpread: 2.2,
  gridFirstBack: 5.8,
  gridRowStep: 4.8,
  bucketCellSize: 180,
  isPointToPoint: false,
  speedScale: 0.42,
  accelScale: 0.50,
  maxCorridorWidth: 12.0,
  getMaxCorridorWidth(index) {
    // Match the true walled track corridor at every corner so knockbacks never leave cars behind grass barriers
    if (index >= 118 && index <= 126) return 14.2;
    if (index >= 159 && index <= 162) return 11.0;
    if (index >= 163 && index <= 169) return 14.2;
    return 12.0;
  },
  offtrackWallDist: 12.0,
  points: rotateLoopPoints(EXTRACTED_TRACK_PATHS.map_xs02.pts, 171),
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceMats: ['road_xs_001__0', 'road_xs02_06', 'road_xs_03', 'xs02_03', 'xs02_05'],
  boundaryMinTangentDot: 0.36,
  boundaryMinCenterDist: 6.4,
  buildBoundaryWalls(boundaryEntries, trackProgress) {
    const roadEntries = [];
    const barrierRailEntries = [];
    for (let i = 0; i < boundaryEntries.length; i++) {
      const e = boundaryEntries[i];
      const mn = e.matName || '';
      if (mn.includes('xs02_05') || mn.includes('xs02_03')) barrierRailEntries.push(e);
      else roadEntries.push(e);
    }

    const ribbonGeo = buildTangentFilteredBoundaryWalls(roadEntries, trackProgress, {
      minTangentDot: this.boundaryMinTangentDot ?? 0.36,
      minCenterDist: this.boundaryMinCenterDist ?? 6.4,
      maxYDelta: 5.5,
      skipEdge(mx, my, mz) {
        // Keep the bridge jump takeoff/landing zone completely open
        if (mx < -24 && mz > -136 && mz < -108) return true;
        return false;
      }
    });

    // Extrude road-edge ribbon walls down by 1.5m so banked bridge outer edges stay solid from road floor upward,
    // and extrude low/floating visual barrier rails (xs02_05, xs02_03) full-height.
    const wallVerts = [];
    if (ribbonGeo) {
      const rPos = ribbonGeo.attributes.position;
      for (let i = 0; i < rPos.count; i += 3) {
        const ax = rPos.getX(i), ay = rPos.getY(i), az = rPos.getZ(i);
        const bx = rPos.getX(i + 1), by = rPos.getY(i + 1), bz = rPos.getZ(i + 1);
        const cx = rPos.getX(i + 2), cy = rPos.getY(i + 2), cz = rPos.getZ(i + 2);
        const minY = Math.min(ay, by, cy);
        const dropA = Math.abs(ay - minY) < 0.05 ? ay - 1.5 : ay;
        const dropB = Math.abs(by - minY) < 0.05 ? by - 1.5 : by;
        const dropC = Math.abs(cy - minY) < 0.05 ? cy - 1.5 : cy;
        wallVerts.push(ax, dropA, az, bx, dropB, bz, cx, dropC, cz);
      }
    }

    if (barrierRailEntries.length) {
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), nr = new THREE.Vector3();
      const mid = new THREE.Vector3();

      for (const e of barrierRailEntries) {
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

          const minY = Math.min(a.y, b.y, c.y);
          const maxY = Math.max(a.y, b.y, c.y);
          const dy = maxY - minY;
          if (dy < 0.14) continue;

          e1.subVectors(b, a);
          e2.subVectors(c, a);
          nr.crossVectors(e1, e2);
          const len = nr.length();
          if (len < 1e-5 || Math.abs(nr.y / len) >= 0.45) continue;

          mid.set((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3);
          if (mid.x < -24 && mid.z > -136 && mid.z < -108) continue;

          const pr = trackProgress.project(mid, -1);
          if (pr.distanceFromCenter < 6.0 || pr.distanceFromCenter > 15.5) continue;
          const relY = mid.y - pr.roadRefY;
          if (relY < -0.5 || relY > 3.8) continue;

          const floorY = Math.min(pr.roadRefY, minY) - 0.50;
          const ceilY = Math.max(floorY + 2.8, maxY + 2.2);
          const ay = Math.abs(a.y - minY) <= 0.10 ? floorY : Math.abs(a.y - maxY) <= 0.10 ? ceilY : a.y;
          const by = Math.abs(b.y - minY) <= 0.10 ? floorY : Math.abs(b.y - maxY) <= 0.10 ? ceilY : b.y;
          const cy = Math.abs(c.y - minY) <= 0.10 ? floorY : Math.abs(c.y - maxY) <= 0.10 ? ceilY : c.y;
          wallVerts.push(a.x, ay, a.z, b.x, by, b.z, c.x, cy, c.z);
        }
      }
    }

    // Seal tight inside hairpin shoulder seams where adjacent asphalt ribbons merge into grass medians
    const rawPts = this.points || [];
    const sealLeftRanges = [
      { start: 124, end: 126, dist: 8.8 },
      { start: 159, end: 162, dist: 8.8 },
      { start: 166, end: 168, dist: 10.2 }
    ];
    for (const seg of sealLeftRanges) {
      for (let i = seg.start; i <= seg.end && rawPts.length > 1; i++) {
        const p0 = rawPts[i % rawPts.length];
        const p1 = rawPts[(i + 1) % rawPts.length];
        const p2 = rawPts[(i + 2) % rawPts.length];
        const d0x = p1[0] - p0[0], d0z = p1[2] - p0[2];
        const l0 = Math.hypot(d0x, d0z) || 1;
        const t0x = d0x / l0, t0z = d0z / l0;
        const d1x = p2[0] - p1[0], d1z = p2[2] - p1[2];
        const l1 = Math.hypot(d1x, d1z) || 1;
        const t1x = d1x / l1, t1z = d1z / l1;
        // Outward Left = (-right) = (+tz, 0, -tx)
        const ax = p0[0] + t0z * seg.dist;
        const az = p0[2] - t0x * seg.dist;
        const bx = p1[0] + t1z * seg.dist;
        const bz = p1[2] - t1x * seg.dist;
        const bot0 = p0[1] - 1.0, top0 = p0[1] + 3.2;
        const bot1 = p1[1] - 1.0, top1 = p1[1] + 3.2;
        wallVerts.push(
          ax, bot0, az, bx, bot1, bz, bx, top1, bz,
          ax, bot0, az, bx, top1, bz, ax, top0, az
        );
      }
    }

    if (!wallVerts.length) return null;
    const outGeo = new THREE.BufferGeometry();
    outGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallVerts, 3));
    return outGeo;
  },
  hideNodeCleanPrefixes: ['minimaproad', 'daoju02'],
  hideMatPatterns: ['minimap', 'sky_xs02', 'map_daoju'],
  collisionOnlyMats: ['road_xs_001__0'],
  roadPatterns: ['road_xs_001__0', 'road_xs02_06', 'road_xs_03'],
  curbPatterns: ['road_xs02_07'],
  offtrackPatterns: ['xs02_08', 'xs02_11'],
  waterMats: ['xs02_water', 'xs02_water_1'],
  waterStyle: { opacity: 0.82, shallow: 0x0ea4b5, deep: 0x064380, rippleScale: 0.36 },
  wallPatterns: ['xs02_02', 'xs02_03', 'xs02_04', 'xs02_05', 'xs02_09', 'xs02_10'],
  classifyObject(objName, matName) {
    const o = (objName || '').toLowerCase();
    const m = (matName || '').toLowerCase();
    if (o.startsWith('daoju_')) return 'visual';
    if (m.includes('xs02_water')) return 'visual';
    // Only actual road_xs_* meshes / road textures form drivable asphalt
    if (o.startsWith('road_xs_')) return 'road';
    if (m.includes('road_xs_001') || m.includes('road_xs02_06') || m.includes('road_xs_03')) return 'road';
    if (o.startsWith('polysurface103862') || matchesAny(m, this.curbPatterns)) return 'curb';
    if (matchesAny(m, this.offtrackPatterns)) return 'offtrack';
    if (matchesAny(m, this.wallPatterns)) return 'wall';
    return 'visual';
  },
  environment: {
    skyColor: 0xa0dcff,
    fogNear: 240,
    fogFar: 720,
    sunIntensity: 1.65
  },
  roadLights: [
    { pos: [47.49, 0.2, 28.96], isStreetLamp: true },
    { pos: [48.2, 0.2, 2.0], isHousePool: true, scale: 1.1 },
    { pos: [48.84, 0.1, -10.66], isStreetLamp: true },
    { pos: [37.84, 0.6, -53.54], isHousePool: true, scale: 1.0 },
    { pos: [2.58, 7.4, -117.68], isStreetLamp: true },
    { pos: [-31.44, 12.3, -121.38], isHousePool: true, scale: 1.0 },
    { pos: [-70.68, 0.2, -41.21], isStreetLamp: true },
    { pos: [-57.09, 0.2, 53.34], isHousePool: true, scale: 1.05 },
    { pos: [20.23, 0.2, 76.74], isStreetLamp: true }
  ]
});
