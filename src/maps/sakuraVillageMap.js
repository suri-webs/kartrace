import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import {
  createStandardMapConfig,
  matchesAny,
  buildTangentFilteredBoundaryWalls,
  buildCombinedBarrierWalls
} from './mapBase.js';

export const SAKURA_GP_MAP = createStandardMapConfig({
  id: 'njxz',
  name: 'Sakura GP',
  tag: 'SAKURA GP',
  file: '/map_njxz.glb',
  scale: 65,
  laneSpread: 2.3,
  gridFirstBack: 7.5,
  gridRowStep: 6.2,
  bucketCellSize: 180,
  isPointToPoint: false,
  speedScale: 0.42,
  accelScale: 0.50,
  maxCorridorWidth: 8.2,
  offtrackWallDist: 8.0,
  points: EXTRACTED_TRACK_PATHS.map_njxz.pts,
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceMats: ['road_njxz_001__0', 'road_njxz_04', 'njxz_08', 'njxz_05'],
  boundaryMinTangentDot: 0.62,
  boundaryMinCenterDist: 7.4,
  buildBoundaryWalls(boundaryEntries, trackProgress) {
    const ribbonEntries = boundaryEntries.filter((e) => !e.matName || e.matName.includes('njxz_001'));
    const barrierEntries = boundaryEntries.filter((e) => e.matName && !e.matName.includes('njxz_001'));
    const ribbonGeo = buildTangentFilteredBoundaryWalls(ribbonEntries, trackProgress, {
      minTangentDot: this.boundaryMinTangentDot ?? 0.62,
      minCenterDist: this.boundaryMinCenterDist ?? 7.4,
      maxYDelta: 7.5
    });
    return buildCombinedBarrierWalls(barrierEntries, trackProgress, {
      ribbonGeo,
      minCenterDist: 6.8,
      maxYDiff: 4.5
    });
  },
  hideNodeCleanPrefixes: ['minimaproad'],
  hideMatPatterns: ['minimap', 'sky_njxz'],
  collisionOnlyMats: ['road_njxz_001__0'],
  roadPatterns: ['road_njxz_001__0', 'road_njxz_04', 'njxz_05', 'njxz_11'],
  curbPatterns: [],
  offtrackPatterns: ['njxz_01', 'njxz_02', 'njxz_06'],
  wallPatterns: [],
  classifyObject(objName, matName) {
    const o = (objName || '').toLowerCase();
    const m = (matName || '').toLowerCase();
    // Keep grass terrain patches (njxz_03_cao*) offtrack while keeping all road_njxz_* segments tarmac
    if (o.includes('cao')) return 'offtrack';
    if (o.startsWith('road_') || m.includes('road_njxz_03')) return 'road';
    if (o === 'njxz_06_06_njxz_06_0') return 'visual';
    if (matchesAny(m, this.wallPatterns)) return 'wall';
    if (matchesAny(m, this.curbPatterns)) return 'curb';
    if (matchesAny(m, this.roadPatterns)) return 'road';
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
    { pos: [167.70, 20.31, 5.72], groundY: 3.43, isStreetLamp: true, isLantern: true },
    { pos: [167.08, 20.31, 1.00], groundY: 3.43, isStreetLamp: true, isLantern: true },
    { pos: [6.01, 23.01, -61.50], groundY: 6.45, isStreetLamp: true, isLantern: true },
    { pos: [7.68, 23.01, -65.94], groundY: 6.45, isStreetLamp: true, isLantern: true },
    { pos: [-178.47, 40.31, -102.88], groundY: 23.42, isStreetLamp: true, isLantern: true },
    { pos: [-176.67, 40.31, -107.28], groundY: 23.42, isStreetLamp: true, isLantern: true },
    { pos: [54.34, 12.60, 110.75], groundY: 2.31, isStreetLamp: true },
    { pos: [49.83, 12.60, 136.14], groundY: 2.31, isStreetLamp: true },
    { pos: [125.03, 2.1, 38.78], isHousePool: true, scale: 1.05 },
    { pos: [84.22, 2.9, -11.89], isHousePool: true, scale: 1.05 },
    { pos: [-79.48, 9.9, -80.19], isHousePool: true, scale: 1.05 },
    { pos: [-135.74, 8.4, -55.29], isHousePool: true, scale: 1.05 },
    { pos: [-35.41, 3.9, 71.18], isHousePool: true, scale: 1.05 }
  ]
});
