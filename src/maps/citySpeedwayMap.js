import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import { createStandardMapConfig, rotateLoopPoints } from './mapBase.js';

// Reverse loop so cars drive straight (+Z) toward the FRONT of BOOM KARTS lights & start line
// (after BOOM KARTS -> under brown overpass -> into city circuit!), matching the track's real direction!
const CITY_SPEEDWAY_POINTS = rotateLoopPoints(
  [...EXTRACTED_TRACK_PATHS.city_speedway.pts].reverse(),
  147
);

export const CITY_SPEEDWAY_MAP = createStandardMapConfig({
  id: 'city',
  name: 'City Speedway',
  tag: 'CITY SPEEDWAY',
  file: '/city_speedway_v2.glb',
  scale: 42,
  laneSpread: 2.0,
  gridLateralOffset: -3.0,
  gridFirstBack: 9.0,
  gridRowStep: 5.5,
  bucketCellSize: 280,
  speedScale: 0.47,
  accelScale: 0.58,
  maxCorridorWidth: 9.2,
  offtrackWallDist: 7.8,
  points: CITY_SPEEDWAY_POINTS,
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceMats: ['roadmaterial'],
  boundaryMinTangentDot: 0.62,
  boundaryMinCenterDist: 4.2,
  hideNodeCleanPrefixes: [],
  hideMatPatterns: [],
  collisionOnlyMats: [],
  roadPatterns: ['roadmaterial', 'startline', 'boostpadmaterial'],
  curbPatterns: ['curb_stone', 'concrete'],
  offtrackPatterns: ['grass', 'grass-sand'],
  wallPatterns: ['safetyrail', 'safetybarrier', 'plywoodwall1', 'trimwall', 'railing_mat', 'fence', 'tires', 'cliff'],
  environment: {
    skyColor: 0x92c2ee,
    fogNear: 210,
    fogFar: 650,
    sunIntensity: 1.62
  }
});
