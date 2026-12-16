export const CHARACTER_CATALOG = {
  racer_girl: {
    id: 'racer_girl',
    name: 'Pro Suit',
    file: '/racer_girl.glb',
    tintWithLivery: true,
    softBody: false,
    facingYaw: 0,
    poseType: 'animated',
  },
  hinata_bikini: {
    id: 'hinata_bikini',
    name: 'Hinata',
    file: '/hinata_bikini.glb',
    tintWithLivery: false,
    softBody: true,
    facingYaw: 0,
    poseType: 'procedural_tpose',
  },
  race_driver: {
    id: 'race_driver',
    name: 'Moto Driver',
    file: '/race_driver.glb',
    tintWithLivery: false,
    softBody: false,
    facingYaw: 0,
    poseType: 'procedural_apose',
  },
};

export const CHARACTER_IDS = Object.keys(CHARACTER_CATALOG);

export function getCharacterSpec(charId) {
  return CHARACTER_CATALOG[charId] || CHARACTER_CATALOG.racer_girl;
}
