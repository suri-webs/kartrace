import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import { createStandardMapConfig } from './mapBase.js';

const ROAD_NODES = [
  'Object_480', 'Object_488', 'Object_490', 'Object_492', 'Object_494',
  'Object_496', 'Object_498', 'Object_500', 'Object_502', 'Object_504',
  'Object_506', 'Object_510', 'Object_512', 'Object_514', 'Object_516',
  'Object_518', 'Object_526'
];

const OFFTRACK_NODES = ['Object_432', 'Object_444'];

// Stunt Circuit relies strictly on tangent-filtered side guardrails from BOUNDARY_NODES
// (omitting Object_424..484 decorative fences that cross intersections & jump paths)
const WALL_NODES = [];

const BOUNDARY_NODES = [
  'Object_480', 'Object_488', 'Object_490', 'Object_492', 'Object_494',
  'Object_496', 'Object_498', 'Object_500', 'Object_502', 'Object_510',
  'Object_512', 'Object_514', 'Object_526'
];

export const STUNT_CIRCUIT_MAP = createStandardMapConfig({
  id: 'lowpoly',
  name: 'Stunt Circuit',
  tag: 'STUNT CIRCUIT',
  file: '/low_poly_race_track.glb',
  scale: 4.0,
  laneSpread: 2.0,
  gridFirstBack: 10.2,
  gridRowStep: 7.4,
  speedScale: 0.46,
  accelScale: 0.58,
  maxCorridorWidth: 8.2,
  offtrackWallDist: 6.6,
  points: EXTRACTED_TRACK_PATHS.low_poly.pts,
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceNodes: BOUNDARY_NODES,
  boundaryMinTangentDot: 0.72,
  boundaryMinCenterDist: 5.6,
  hideNodeCleanPrefixes: ['car1', 'car2', 'car3', 'car4', 'car5', 'car6', 'wheelcar6', 'wheelcar001', 'wheelcar002', 'wheelcar003', 'wheelcar004', 'wheelcar005'],
  roadNodeExact: ROAD_NODES,
  offtrackNodeExact: OFFTRACK_NODES,
  wallNodeExact: WALL_NODES,
  skipBoundaryEdge(mx, my, mz) {
    // Keep the mid-air stunt jump ramp opening unblocked
    return mx > -29 && mx < 12 && mz > 18 && mz < 33 && my > 3.5;
  },
  classifyObject(objName) {
    if (WALL_NODES.includes(objName)) return 'wall';
    if (ROAD_NODES.includes(objName)) return 'road';
    if (OFFTRACK_NODES.includes(objName)) return 'offtrack';
    return 'visual';
  },
  environment: {
    skyColor: 0x8bc7f5,
    fogNear: 190,
    fogFar: 580,
    sunIntensity: 1.5
  }
});
