import { TRACK_CENTERLINE } from '../data/trackPath.js';
import { createStandardMapConfig } from './mapBase.js';

export const GRAND_PRIX_MAP = createStandardMapConfig({
  id: 'gp',
  name: 'Grand Prix',
  tag: 'GRAND PRIX',
  file: '/race_track.glb',
  scale: 2.5,
  laneSpread: 2.4,
  gridFirstBack: 10.0,
  gridRowStep: 7.5,
  speedScale: 0.72,
  accelScale: 0.78,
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
  environment: {
    skyColor: 0x87b8eb,
    fogNear: 200,
    fogFar: 620,
    sunIntensity: 1.55
  }
});
