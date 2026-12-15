import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import { createStandardMapConfig, rotateLoopPoints } from './mapBase.js';

// Rotate loop start directly onto the Talking Tom beach archway (orig idx 83, z~11.7)
// so all 4 grid cars spawn on the wide flat straight looking right at the traffic-light arch!
const COASTAL_HD_POINTS = rotateLoopPoints(EXTRACTED_TRACK_PATHS.map_hd.pts, 83);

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
  speedScale: 0.45,
  accelScale: 0.56,
  maxCorridorWidth: 8.8,
  offtrackWallDist: 6.8,
  points: COASTAL_HD_POINTS,
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceNodes: ['road_hd_001__6'],
  boundaryMinTangentDot: 0.62,
  boundaryMinCenterDist: 4.5,
  hideNodeCleanPrefixes: ['minimaproad'],
  hideMatPatterns: ['minimap', 'sky_hd'],
  collisionOnlyMats: ['road_hd_001__6', 'hd_04_1'],
  // Guardrails are generated strictly from tangent-filtered road_hd_001__6 edges
  // so scenic arches, huts, rocks and banners never block the tarmac
  roadPatterns: ['road_hd_001__6', 'road_hd_01', 'road_hd_05', 'hd_15'],
  curbPatterns: [],
  offtrackPatterns: ['hd_02', 'hd_11'],
  wallPatterns: [],
  environment: {
    skyColor: 0x7bc2f5,
    fogNear: 230,
    fogFar: 700,
    sunIntensity: 1.65
  }
});
