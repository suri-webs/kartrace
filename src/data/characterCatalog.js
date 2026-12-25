import uiDriverProUrl from '../../assets/images/drivers/ui-driver-pro.png';
import uiDriverHinataUrl from '../../assets/images/drivers/ui-driver-hinata.png';
import uiDriverAsukaUrl from '../../assets/images/drivers/ui-driver-asuka.png';
import uiDriverKimonoUrl from '../../assets/images/drivers/ui-driver-kimono.png';
import uiDriverIngridUrl from '../../assets/images/drivers/ui-driver-ingrid.png';
import uiDriverMotoUrl from '../../assets/images/drivers/ui-driver-moto.png';

export const CHARACTER_CATALOG = {
  racer_girl: {
    id: 'racer_girl',
    name: 'Pro Suit',
    file: '/racer_girl.glb',
    tintWithLivery: true,
    softBody: false,
    facingYaw: 0,
    poseType: 'animated',
    seatButtBelowTop: 0.785,
    seatRearZ: -0.153,
  },
  hinata_bikini: {
    id: 'hinata_bikini',
    name: 'Hinata',
    file: '/hinata_bikini.glb',
    tintWithLivery: false,
    softBody: true,
    facingYaw: 0,
    poseType: 'procedural_tpose',
    seatButtBelowTop: 0.822,
    seatRearZ: -0.132,
  },
  asuka: {
    id: 'asuka',
    name: 'Asuka',
    file: '/asuka_langley_evangelion_t-pose_3d_model.glb',
    tintWithLivery: false,
    softBody: true,
    facingYaw: 0,
    poseType: 'procedural_natural_sym',
    seatScaleMul: 0.95,
    seatButtBelowTop: 0.822,
    seatRearZ: -0.150,
  },
  hinata_kimono: {
    id: 'hinata_kimono',
    name: 'Hinata Kimono',
    file: '/hinata.glb',
    tintWithLivery: false,
    softBody: true,
    facingYaw: 0,
    poseType: 'procedural_natural',
    seatScaleMul: 0.94,
    seatButtBelowTop: 0.830,
    seatRearZ: -0.156,
    lockedByDefault: true,
    unlockPassword: 'Hinata@2004',
  },
  hooters_ingrid: {
    id: 'hooters_ingrid',
    name: 'Ingrid',
    file: '/hooters_ingrid.glb',
    tintWithLivery: false,
    softBody: true,
    facingYaw: 0,
    poseType: 'procedural_natural_sym',
    seatScaleMul: 0.95,
    seatButtBelowTop: 0.825,
    seatRearZ: -0.145,
    lockedByDefault: true,
    unlockPassword: 'Hinata@2004',
  },
  race_driver: {
    id: 'race_driver',
    name: 'Moto Driver',
    file: '/race_driver.glb',
    tintWithLivery: false,
    softBody: false,
    facingYaw: 0,
    poseType: 'procedural_apose',
    seatButtBelowTop: 0.803,
    seatRearZ: -0.043,
  },
};

export const CHARACTER_IDS = Object.keys(CHARACTER_CATALOG);

export const CHARACTER_AVATARS = {
  racer_girl: uiDriverProUrl,
  hinata_bikini: uiDriverHinataUrl,
  asuka: uiDriverAsukaUrl,
  hinata_kimono: uiDriverKimonoUrl,
  hooters_ingrid: uiDriverIngridUrl,
  race_driver: uiDriverMotoUrl
};

export function getCharacterAvatar(characterId) {
  return CHARACTER_AVATARS[characterId] || CHARACTER_AVATARS.racer_girl;
}

const UNLOCK_STORAGE_KEY = 'kartrace_unlocked_chars_v1';
const unlockedCharIds = new Set();
try {
  const saved = globalThis?.localStorage?.getItem?.(UNLOCK_STORAGE_KEY);
  if (saved) {
    const parsed = JSON.parse(saved);
    if (Array.isArray(parsed)) {
      for (const id of parsed) {
        if (typeof id === 'string') unlockedCharIds.add(id);
      }
    }
  }
} catch {}

export function getCharacterSpec(charId) {
  return CHARACTER_CATALOG[charId] || CHARACTER_CATALOG.racer_girl;
}

export function isCharacterUnlocked(charId) {
  const spec = CHARACTER_CATALOG[charId];
  if (!spec) return true;
  if (!spec.lockedByDefault) return true;
  return unlockedCharIds.has(spec.id);
}

export function unlockCharacterWithPassword(charId, enteredPassword) {
  const spec = CHARACTER_CATALOG[charId];
  if (!spec) return false;
  if (!spec.lockedByDefault) return true;
  if (String(enteredPassword ?? '') !== spec.unlockPassword) return false;
  unlockedCharIds.add(spec.id);
  try {
    globalThis?.localStorage?.setItem?.(UNLOCK_STORAGE_KEY, JSON.stringify([...unlockedCharIds]));
  } catch {}
  return true;
}

export function resolveVisibleCharacterId(charId) {
  if (charId && CHARACTER_CATALOG[charId] && isCharacterUnlocked(charId)) {
    return charId;
  }
  return 'racer_girl';
}

export function getVisibleCharacterIds() {
  return CHARACTER_IDS.filter((id) => isCharacterUnlocked(id));
}
