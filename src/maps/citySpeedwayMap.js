import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import {
  createStandardMapConfig,
  rotateLoopPoints,
  matchesAny,
  buildTangentFilteredBoundaryWalls,
  buildCombinedBarrierWalls
} from './mapBase.js';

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
  maxCorridorWidth: 8.0,
  offtrackWallDist: 7.8,
  points: rotateLoopPoints(EXTRACTED_TRACK_PATHS.map_slsg.pts, 12),
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceMats: ['road_slsg_001__0', 'road_slsg_01', 'road_slsg_03'],
  boundaryMinTangentDot: 0.62,
  boundaryMinCenterDist: 7.2,
  buildBoundaryWalls(boundaryEntries, trackProgress) {
    const ribbonEntries = boundaryEntries.filter((e) => !e.matName || e.matName.includes('slsg_001'));
    const barrierEntries = boundaryEntries.filter((e) => e.matName && !e.matName.includes('slsg_001'));
    const ribbonGeo = buildTangentFilteredBoundaryWalls(ribbonEntries, trackProgress, {
      minTangentDot: this.boundaryMinTangentDot ?? 0.62,
      minCenterDist: this.boundaryMinCenterDist ?? 7.2,
      maxYDelta: 7.5
    });
    return buildCombinedBarrierWalls(barrierEntries, trackProgress, {
      ribbonGeo,
      minCenterDist: 6.8,
      maxYDiff: 4.5
    });
  },
  hideNodeCleanPrefixes: ['mini_map_road'],
  hideMatPatterns: ['minimap', 'sky_slsg'],
  collisionOnlyMats: ['road_slsg_001__0'],
  roadPatterns: ['road_slsg_001__0', 'road_slsg_01', 'road_slsg_02', 'road_slsg_03'],
  curbPatterns: [],
  offtrackPatterns: ['slsg_01', 'slsg_03', 'slsg_04', 'slsg_05', 'slsg_05_a', 'slsg_06', 'slsg_07'],
  wallPatterns: [],
  classifyObject(objName, matName) {
    const o = (objName || '').toLowerCase();
    const m = (matName || '').toLowerCase();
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
  }
});
