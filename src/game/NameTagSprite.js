import * as THREE from 'three';

// Matches squad slot palette: 1=Yellow, 2=Orange, 3=Cyan/Blue, 4=Green
export const SQUAD_SLOT_CSS = ['#eab308', '#f97316', '#38bdf8', '#22c55e'];
export const SQUAD_SLOT_HEX = [0xeab308, 0xf97316, 0x38bdf8, 0x22c55e];

export function getCarTagHeight(carModel = null, carId = null, hasWeapon = false) {
  const isTallOpen = carId === 'steam_car' || (carModel?.seat?.y ?? 1.08) > 1.50;
  const baseH = isTallOpen
    ? 2.02
    : Math.max(1.52, ((carModel?.halfH ?? 0.62) * 2) + 0.24);
  return baseH + (hasWeapon ? 0.22 : 0);
}

export function createCarNameTag({
  name = 'RACER',
  slotIndex = 0,
  health = 1,
  isSpeaking = false,
  isMicOn = false,
  heightOffset = null,
  carModel = null,
  carId = null
} = {}) {
  const resolvedBaseY = Number.isFinite(heightOffset)
    ? heightOffset
    : getCarTagHeight(carModel, carId, Boolean(carModel?.roofMountPivot?.visible));
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;

  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: true,
    depthWrite: false
  });
  const sprite = new THREE.Sprite(mat);
  // Compact car-width nameplate (~1.48m wide x 0.34m tall) floating just above the roof
  sprite.scale.set(1.48, 0.34, 1);
  sprite.position.set(0, resolvedBaseY, 0);
  sprite.renderOrder = 10;

  let boundCarModel = carModel;
  let boundCarId = carId;
  const syncHeight = (hasWeaponOpt) => {
    if (!boundCarModel && hasWeaponOpt === undefined) return;
    const weaponVis = hasWeaponOpt !== undefined ? Boolean(hasWeaponOpt) : Boolean(boundCarModel?.roofMountPivot?.visible);
    sprite.position.y = getCarTagHeight(boundCarModel, boundCarId, weaponVis);
  };

  let lastKey = '';

  function redraw({
    name: curName = 'RACER',
    slotIndex: curSlot = 0,
    health: curHp = 1,
    isSpeaking: spk = false,
    isMicOn: mic = false
  } = {}) {
    const cleanName = String(curName || 'RACER').trim().slice(0, 15) || 'RACER';
    const slot = Math.max(0, Number(curSlot) || 0) % 4;
    const hp = THREE.MathUtils.clamp(Number.isFinite(curHp) ? curHp : 1, 0, 1);
    const hpQuant = Math.round(hp * 25);
    const key = `${cleanName}|${slot}|${hpQuant}|${spk ? 1 : 0}|${mic ? 1 : 0}`;
    if (key === lastKey) return;
    lastKey = key;

    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    ctx.font = '800 24px Inter, Arial, sans-serif';
    const nameW = Math.min(188, ctx.measureText(cleanName).width);
    const badgeW = 32;
    const micPad = mic || spk ? 30 : 8;
    const pillW = Math.max(126, badgeW + 14 + nameW + micPad + 12);
    const px = Math.round((W - pillW) * 0.5);
    const py = 10;
    const ph = 46;

    // Dark translucent squad card background
    ctx.fillStyle = 'rgba(13, 21, 36, 0.86)';
    ctx.beginPath();
    ctx.roundRect(px, py, pillW, ph, 9);
    ctx.fill();

    ctx.lineWidth = spk ? 2.5 : 1.75;
    ctx.strokeStyle = spk ? '#4ade80' : 'rgba(255, 255, 255, 0.24)';
    ctx.stroke();

    // Colored numbered slot square [1]..[4]
    const slotCss = SQUAD_SLOT_CSS[slot];
    ctx.fillStyle = slotCss;
    ctx.beginPath();
    ctx.roundRect(px + 5, py + 5, badgeW, ph - 14, 6);
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.font = '900 22px Orbitron, Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(slot + 1), px + 5 + badgeW * 0.5, py + 5 + (ph - 14) * 0.5 + 1);

    // Player Name
    ctx.fillStyle = spk ? '#86efac' : '#f8fafc';
    ctx.font = '700 22px Inter, Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(cleanName, px + 5 + badgeW + 10, py + 21, 190);

    // Optional mic waveform indicator when voice is enabled / active
    if (mic || spk) {
      const mx = px + pillW - 19;
      const my = py + 21;
      ctx.fillStyle = spk ? '#4ade80' : '#38bdf8';
      ctx.beginPath();
      ctx.roundRect(mx - 3.5, my - 7.5, 7, 10, 3.5);
      ctx.fill();
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(mx, my - 1, 6, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(mx, my + 5);
      ctx.lineTo(mx, my + 8.5);
      ctx.stroke();
    }

    // Crisp bottom car integrity / HP bar (white -> amber/red)
    const barX = px + 5;
    const barY = py + ph - 6.5;
    const barW = pillW - 10;
    const barH = 4;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillRect(barX, barY, barW, barH);
    ctx.fillStyle = hp > 0.65 ? '#ffffff' : hp > 0.35 ? '#f59e0b' : '#ef4444';
    ctx.fillRect(barX, barY, Math.max(0, barW * hp), barH);

    tex.needsUpdate = true;
  }

  redraw({ name, slotIndex, health, isSpeaking, isMicOn });

  return {
    sprite,
    setCarModel(nextCar, nextCarId = null) {
      boundCarModel = nextCar || null;
      boundCarId = nextCarId;
      syncHeight();
    },
    update(opts = {}) {
      if (opts.carModel !== undefined) {
        boundCarModel = opts.carModel;
        if (opts.carId !== undefined) boundCarId = opts.carId;
      }
      syncHeight(opts.hasWeapon);
      redraw(opts);
    },
    setVisible(v) {
      sprite.visible = Boolean(v);
    },
    dispose() {
      sprite.removeFromParent();
      tex.dispose();
      mat.dispose();
    }
  };
}
