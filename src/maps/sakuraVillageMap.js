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
  speedScale: 0.48,
  accelScale: 0.60,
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
  }
});
