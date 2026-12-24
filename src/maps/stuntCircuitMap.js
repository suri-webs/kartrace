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
  maxCorridorWidth: 16.5,
  getMaxCorridorWidth(index) {
    // Prevent cutting across the unfenced grass hairpin divider around idx 159..169
    if (index >= 159 && index <= 169) return 11.5;
    return 16.5;
  },
  offtrackWallDist: 16.0,
  points: rotateLoopPoints(EXTRACTED_TRACK_PATHS.map_xs02.pts, 171),
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceMats: ['road_xs_001__0'],
  boundaryMinTangentDot: 0.62,
  boundaryMinCenterDist: 7.4,
  buildBoundaryWalls(boundaryEntries, trackProgress) {
    // Only extrude invisible cliff guardrails on high elevated bridge sections (y >= 3.5),
    // leaving flat ground free to hit the actual visual walls/fences and keeping the jump open.
    return buildTangentFilteredBoundaryWalls(boundaryEntries, trackProgress, {
      minTangentDot: this.boundaryMinTangentDot ?? 0.62,
      minCenterDist: this.boundaryMinCenterDist ?? 7.4,
      maxYDelta: 5.5,
      skipEdge(mx, my, mz) {
        // Keep the bridge jump takeoff/landing zone completely open
        if (mx < -24 && mz > -136 && mz < -108) return true;
        // Keep cliff guardrails on elevated sections only; flat grass must remain drivable back onto road
        if (my >= 3.5) return false;
        return true;
      }
    });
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
  }
});
