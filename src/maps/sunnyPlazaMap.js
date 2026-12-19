import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import {
  createStandardMapConfig,
  matchesAny
} from './mapBase.js';

export const SUNNY_PLAZA_MAP = createStandardMapConfig({
  id: 'xszy',
  name: 'Sunny Plaza',
  tag: 'SUNNY PLAZA',
  file: '/map_xszy_03_900th_model.glb',
  scale: 68,
  laneSpread: 2.2,
  gridFirstBack: 7.5,
  gridRowStep: 6.2,
  bucketCellSize: 180,
  isPointToPoint: false,
  speedScale: 0.42,
  accelScale: 0.50,
  maxCorridorWidth: 46.0,
  getMaxCorridorWidth(index, proj) {
    // Give the wide circular fountain & Summer-sign plaza extra lateral freedom (left & right around fountain)
    const p = proj?.progress ?? 0;
    if (p >= 0.72 || p <= 0.08) return 54.0;
    return 44.0;
  },
  offtrackWallDist: 0,
  points: EXTRACTED_TRACK_PATHS.map_xszy_03.pts,
  hasGantryLights: false,
  // Sunny Plaza already has complete physical walls, fences, buildings & fountain meshes; avoid auto-extruding invisible barrier walls across open plaza tiles
  autoBoundaryWalls: false,
  hideNodeCleanPrefixes: ['minimaproad', 'daoju02', 'barrieritem'],
  hideMatPatterns: ['minimap', 'sky_sxzy3', 'map_daoju'],
  collisionOnlyMats: ['road_xszy_001__0'],
  roadPatterns: ['road_xszy_001__0', 'road_xszy3_01', 'road_xszy3_06', 'road_xszy3_06_1', 'road_xszy3_08', 'xszy3_09', 'xszy3_05'],
  curbPatterns: ['xszy3_07'],
  offtrackPatterns: ['xszy3_03', 'xszy3_4'],
  wallPatterns: ['xszy3_10', 'xszy3_12', 'xszy3_13', 'xszy3_14'],
  classifyObject(objName, matName) {
    const o = (objName || '').toLowerCase();
    const m = (matName || '').toLowerCase();
    if (o.startsWith('daoju_')) return 'visual';
    // Solid walls, fences, buildings, flower planters & center fountain pedestal (so cars slide cleanly around left/right instead of climbing the steep fountain cone)
    if (
      o.includes('_hulan') ||
      o.includes('_weiqiang') ||
      o.includes('xszy3_02_shuichi') ||
      o.includes('road_xszy3_01_shuichi') ||
      o.includes('_huapu') ||
      o.includes('_fangzi') ||
      o.includes('_shop_') ||
      o.includes('_qiang') ||
      o.includes('_station')
    ) {
      return 'wall';
    }
    if (o.startsWith('road_xszy3_qsd') || o.startsWith('road_xszy_001') || o.startsWith('road_xszy3_0') || o.startsWith('xszy3_05')) return 'road';
    if (matchesAny(m, this.roadPatterns)) return 'road';
    if (matchesAny(m, this.curbPatterns)) return 'curb';
    if (matchesAny(m, this.offtrackPatterns)) return 'offtrack';
    if (matchesAny(m, this.wallPatterns)) return 'wall';
    return 'visual';
  },
  environment: {
    skyColor: 0x99d6ff,
    fogNear: 240,
    fogFar: 720,
    sunIntensity: 1.65
  }
});
