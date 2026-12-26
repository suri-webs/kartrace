import { TRACK_CENTERLINE } from '../data/trackPath.js';
import { createStandardMapConfig, matchesAny } from './mapBase.js';

export const GRAND_PRIX_MAP = createStandardMapConfig({
  id: 'gp',
  name: 'Grand Prix',
  tag: 'GRAND PRIX',
  file: '/race_track.glb',
  scale: 2.5,
  laneSpread: 2.4,
  gridFirstBack: 10.0,
  gridRowStep: 7.5,
  bucketCellSize: 260,
  speedScale: 0.42,
  accelScale: 0.50,
  maxCorridorWidth: 20,
  points: TRACK_CENTERLINE,
  hasGantryLights: true,
  autoBoundaryWalls: false,
  hideNodeCleanPrefixes: ['Cube024', 'Cube025', 'Cube028', 'Cube029', 'Cube032', 'Cube033'],
  hideMatPatterns: [],
  collisionOnlyMats: [],
  roadPatterns: ['asfalto', 'linee', 'nero_pit', 'rosso_pit'],
  curbPatterns: ['cordoli'],
  offtrackPatterns: ['material.005', 'material.006'],
  wallPatterns: ['muro', 'travetti', 'sbarre', 'cemento', 'pilastri', 'material.013', 'material.001', 'material.002', 'material.003', 'material.007'],
  classifyObject(objName, matName) {
    const o = (objName || '').toLowerCase();
    const m = (matName || '').toLowerCase();
    // Pit apron and flat concrete runoff pads share the 'Cemento' material with barrier walls; keep them drivable.
    if (o.startsWith('road_cemento')) return 'road';
    if ((o.startsWith('plane') && o.includes('cemento')) || o.startsWith('cube196_cemento')) {
      return 'offtrack';
    }
    if (matchesAny(m, this.wallPatterns)) return 'wall';
    if (matchesAny(m, this.curbPatterns)) return 'curb';
    if (matchesAny(m, this.roadPatterns)) return 'road';
    if (matchesAny(m, this.offtrackPatterns)) return 'offtrack';
    return 'visual';
  },
  environment: {
    skyColor: 0x87b8eb,
    fogNear: 200,
    fogFar: 620,
    sunIntensity: 1.55
  },
  roadLights: [
    { pos: [14.0, 0.0, -40.0], isHousePool: true, scale: 1.15 },
    { pos: [14.0, 0.0, -10.0], isHousePool: true, scale: 1.15 },
    { pos: [14.0, 0.0, 20.0], isHousePool: true, scale: 1.15 },
    { pos: [0.63, -0.4, -63.24], isStreetLamp: true },
    { pos: [104.42, -1.4, -221.72], isHousePool: true, scale: 1.15 },
    { pos: [178.56, -1.4, -171.54], isHousePool: true, scale: 1.15 },
    { pos: [63.13, -1.4, 6.88], isHousePool: true, scale: 1.15 }
  ]
});
