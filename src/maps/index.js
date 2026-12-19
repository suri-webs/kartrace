import { GRAND_PRIX_MAP } from './grandPrixMap.js';
import { CITY_SPEEDWAY_MAP } from './citySpeedwayMap.js';
import { STUNT_CIRCUIT_MAP } from './stuntCircuitMap.js';
import { COASTAL_HD_MAP } from './coastalHdMap.js';
import { SAKURA_GP_MAP } from './sakuraVillageMap.js';
import { SUNNY_PLAZA_MAP } from './sunnyPlazaMap.js';

export const MAPS_CATALOG = [
  GRAND_PRIX_MAP,
  CITY_SPEEDWAY_MAP,
  STUNT_CIRCUIT_MAP,
  COASTAL_HD_MAP,
  SAKURA_GP_MAP,
  SUNNY_PLAZA_MAP
];

export function getMapConfig(id) {
  return MAPS_CATALOG.find((m) => m.id === id) || MAPS_CATALOG[0];
}
