import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import { createStandardMapConfig } from './mapBase.js';

export const TROPICAL_GP_MAP = createStandardMapConfig({
  id: 'xsbn',
  name: 'Tropical GP',
  tag: 'TROPICAL GP',
  file: '/map_xsbn_2cs.glb',
  scale: 65,
  laneSpread: 1.55,
  gridLateralOffset: -2.6,
  bucketCellSize: 180,
  isPointToPoint: true,
  gridFirstAhead: 19.0,
  gridP2pRowStep: 4.5,
  speedScale: 0.40,
  accelScale: 0.50,
  maxCorridorWidth: 8.5,
  offtrackWallDist: 6.8,
  points: EXTRACTED_TRACK_PATHS.map_xsbn.pts,
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceMats: ['road_xsbn_001__0', 'road_xsbn_14'],
  boundaryMinTangentDot: 0.65,
  boundaryMinCenterDist: 4.6,
  hideNodeCleanPrefixes: ['minimapxsbn'],
  hideMatPatterns: ['minimap'],
  collisionOnlyMats: ['road_xsbn_001__0'],
  // Exclude xsbn_03 / xsbn_06 (hut/foliage props overlapping the steep ramp at idx 120) and xsbn_07 terrain mound
  roadPatterns: ['road_xsbn'],
  curbPatterns: ['xsbn_04'],
  offtrackPatterns: ['xsbn_01'],
  wallPatterns: ['xsbn_08', 'xsbn_09'],
  environment: {
    skyColor: 0x80c5f0,
    fogNear: 210,
    fogFar: 660,
    sunIntensity: 1.6
  }
});
