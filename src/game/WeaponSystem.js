import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { decimateGeometry } from './GeometryOptimizer.js';

export const WEAPON_DEFS = [
  {
    id: 'rocket',
    name: 'ROCKET LAUNCHER',
    iconImg: '',
    file: '/ultrakill_rocket_launcher_remake_fixed_fan_art.glb',
    targetLength: 1.25,
    rotY: 0,
    stripNodes: ['Circle.012', 'Circle.013', 'Circle.002', 'Circle012', 'Circle013', 'Circle002'],
    alignFrontBarrel: true,
    ammo: 1,
    cooldown: 0.45,
    clearDelay: 1.38,
    projSpeed: 54,
    hitRadius: 4.8,
    colorHex: 0xff5a1f,
    trailColor: 0xff9a3c
  },
  {
    id: 'snowball',
    name: 'SNOWBALL CANNON',
    iconImg: '',
    file: '/snow_conversor_snowball_launcher.glb',
    targetLength: 1.05,
    rotY: -Math.PI / 2,
    stripLocalZBelow: 0.0,
    stripLocalYBelow: -0.105,
    alignFrontBarrel: true,
    ammo: 1,
    cooldown: 0.35,
    clearDelay: 0.55,
    projSpeed: 84,
    hitRadius: 4.3,
    colorHex: 0x38bdf8,
    trailColor: 0xe0f2fe
  },
  {
    id: 'energy',
    name: 'ENERGY BLASTER',
    iconImg: '',
    file: '/energy_gun.glb',
    targetLength: 1.05,
    rotY: Math.PI,
    skipBoundsPrefix: 'Plane',
    hideBeamPrefix: 'Plane',
    alignFrontBarrel: false,
    ammo: 1,
    cooldown: 0.30,
    clearDelay: 1.05,
    projSpeed: 165,
    hitRadius: 4.0,
    colorHex: 0x22d3ee,
    trailColor: 0xa5f3fc
  }
];

const LOOTBOX_FILE = '/super_mario_box.glb';

function computeFilteredBox(root, skipPrefix = null) {
  const box = new THREE.Box3();
  const objBox = new THREE.Box3();
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    if (skipPrefix && obj.name && obj.name.startsWith(skipPrefix)) return;
    objBox.setFromObject(obj);
    if (!objBox.isEmpty()) box.union(objBox);
  });
  if (box.isEmpty()) box.setFromObject(root);
  return box;
}

function stripTrianglesOutsideLocalBounds(geometry, zCut, yCut) {
  const pos = geometry.attributes?.position;
  if (!pos) return geometry;
  const srcIdx = geometry.index;
  const triCount = srcIdx ? srcIdx.count / 3 : pos.count / 3;
  const kept = [];
  for (let t = 0; t < triCount; t++) {
    const i0 = srcIdx ? srcIdx.getX(t * 3) : t * 3;
    const i1 = srcIdx ? srcIdx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = srcIdx ? srcIdx.getX(t * 3 + 2) : t * 3 + 2;
    if (zCut !== undefined && (pos.getZ(i0) < zCut || pos.getZ(i1) < zCut || pos.getZ(i2) < zCut)) continue;
    if (yCut !== undefined && (pos.getY(i0) < yCut || pos.getY(i1) < yCut || pos.getY(i2) < yCut)) continue;
    kept.push(i0, i1, i2);
  }
  if (kept.length === 0 || kept.length === triCount * 3) return geometry;

  // Compact vertex buffers so unreferenced vertices are dropped from Box3 & GPU
  const remap = new Map();
  const oldIndices = [];
  const newIndices = [];
  for (let k = 0; k < kept.length; k++) {
    const ov = kept[k];
    let nv = remap.get(ov);
    if (nv === undefined) {
      nv = oldIndices.length;
      remap.set(ov, nv);
      oldIndices.push(ov);
    }
    newIndices.push(nv);
  }

  const out = new THREE.BufferGeometry();
  const vCount = oldIndices.length;
  for (const attrName of Object.keys(geometry.attributes)) {
    const srcAttr = geometry.attributes[attrName];
    const itemSize = srcAttr.itemSize;
    // Use getX/Y/Z/W so Meshopt InterleavedBufferAttribute (stride > itemSize) and quantized attrs unpack cleanly
    const dstArr = new Float32Array(vCount * itemSize);
    for (let i = 0; i < vCount; i++) {
      const ov = oldIndices[i];
      const base = i * itemSize;
      dstArr[base] = srcAttr.getX(ov);
      if (itemSize >= 2) dstArr[base + 1] = srcAttr.getY(ov);
      if (itemSize >= 3) dstArr[base + 2] = srcAttr.getZ(ov);
      if (itemSize >= 4) dstArr[base + 3] = srcAttr.getW(ov);
    }
    out.setAttribute(attrName, new THREE.BufferAttribute(dstArr, itemSize, false));
  }
  out.setIndex(newIndices);
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

function optimizeObjectForRuntime(root, { maxTexSize = 512, simplifyMaterials = false, decimateWorldCell = 0.022 } = {}) {
  const resizedTexCache = new Map();
  const hasDomCanvas = typeof document !== 'undefined' && typeof document.createElement === 'function';
  const tmpWorldScale = new THREE.Vector3();

  const shrinkTexture = (tex) => {
    if (!tex || !tex.image || !hasDomCanvas) return tex;
    const img = tex.image;
    const w = img.width || 0;
    const h = img.height || 0;
    if (w <= maxTexSize && h <= maxTexSize) return tex;
    if (resizedTexCache.has(tex)) return resizedTexCache.get(tex);
    try {
      const scale = maxTexSize / Math.max(w, h);
      const nw = Math.max(16, Math.round(w * scale));
      const nh = Math.max(16, Math.round(h * scale));
      const c = document.createElement('canvas');
      c.width = nw;
      c.height = nh;
      const ctx = c.getContext('2d');
      if (!ctx) return tex;
      ctx.drawImage(img, 0, 0, nw, nh);
      const out = new THREE.CanvasTexture(c);
      out.colorSpace = tex.colorSpace;
      out.wrapS = tex.wrapS;
      out.wrapT = tex.wrapT;
      out.flipY = tex.flipY;
      out.needsUpdate = true;
      resizedTexCache.set(tex, out);
      tex.dispose();
      return out;
    } catch {
      return tex;
    }
  };

  root.traverse((obj) => {
    obj.frustumCulled = false;
    if (!obj.isMesh || !obj.geometry) return;
    obj.castShadow = false;
    obj.receiveShadow = false;
    // Never decimate SkinnedMesh geometry (decimation strips skinIndex/skinWeight attributes!)
    if (!obj.isSkinnedMesh && decimateWorldCell > 0) {
      const tris = obj.geometry.index
        ? obj.geometry.index.count / 3
        : obj.geometry.attributes.position.count / 3;
      if (tris > 450) {
        obj.getWorldScale(tmpWorldScale);
        const maxWs = Math.max(Math.abs(tmpWorldScale.x), Math.abs(tmpWorldScale.y), Math.abs(tmpWorldScale.z), 0.001);
        obj.geometry = decimateGeometry(obj.geometry, decimateWorldCell / maxWs);
      }
    }
    if (obj.material) {
      const m = obj.material;
      if (m.map) m.map = shrinkTexture(m.map);
      if (m.emissiveMap) m.emissiveMap = shrinkTexture(m.emissiveMap);
      if (simplifyMaterials) {
        for (const extra of ['normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) {
          if (m[extra]) {
            m[extra].dispose?.();
            m[extra] = null;
          }
        }
      } else {
        if (m.normalMap) m.normalMap = shrinkTexture(m.normalMap);
        if (m.roughnessMap) m.roughnessMap = shrinkTexture(m.roughnessMap);
        if (m.metalnessMap) m.metalnessMap = shrinkTexture(m.metalnessMap);
      }
      if (m.emissiveIntensity !== undefined && m.emissive && m.emissive.getHex() > 0) {
        m.emissiveIntensity = Math.min(1.8, m.emissiveIntensity);
      }
      m.needsUpdate = true;
    }
  });
}

export function normalizeSceneToGroup(sceneObj, targetLength, rotY = 0, decimateTargetCell = 0.028, opts = {}) {
  const wrapper = new THREE.Group();
  const root = SkeletonUtils.clone(sceneObj);

  if (opts.stripNodes?.length) {
    const toRemove = [];
    root.traverse((obj) => {
      if (!obj.name) return;
      if (opts.stripNodes.some((p) => obj.name === p || obj.name.startsWith(p))) {
        toRemove.push(obj);
      }
    });
    for (const node of toRemove) {
      node.parent?.remove(node);
    }
  }

  if (opts.stripLocalZBelow !== undefined || opts.stripLocalYBelow !== undefined) {
    root.traverse((obj) => {
      if (obj.isMesh && obj.geometry && !obj.isSkinnedMesh) {
        obj.geometry = stripTrianglesOutsideLocalBounds(obj.geometry, opts.stripLocalZBelow, opts.stripLocalYBelow);
      }
    });
  }

  root.rotation.set(0, rotY, 0);
  root.updateMatrixWorld(true);

  const box = computeFilteredBox(root, opts.skipBoundsPrefix);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxHoriz = Math.max(size.x, size.z, 0.001);
  const scale = targetLength / maxHoriz;
  root.scale.setScalar(scale);
  root.position.set(
    -center.x * scale,
    -box.min.y * scale,
    -center.z * scale
  );

  root.traverse((obj) => {
    if (!obj.isMesh) return;
    if (opts.hideBeamPrefix && obj.name && obj.name.startsWith(opts.hideBeamPrefix)) {
      obj.visible = false;
    }
  });

  wrapper.add(root);
  wrapper.updateMatrixWorld(true);

  optimizeObjectForRuntime(root, {
    maxTexSize: opts.maxTexSize ?? 512,
    simplifyMaterials: Boolean(opts.simplifyMaterials),
    decimateWorldCell: decimateTargetCell
  });

  const finalBox = computeFilteredBox(wrapper, opts.skipBoundsPrefix);
  const finalSize = new THREE.Vector3();
  finalBox.getSize(finalSize);

  // Align barrel bore to X=0 and measure muzzle Y/Z from frontmost barrel geometry
  let muzzleY = finalSize.y * 0.56;
  const frontZCut = finalBox.min.z + finalSize.z * 0.70;
  let fMinX = Infinity, fMaxX = -Infinity;
  let fMinY = Infinity, fMaxY = -Infinity;
  const v = new THREE.Vector3();

  if (opts.alignFrontBarrel) {
    wrapper.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry?.attributes?.position) return;
      if (opts.skipBoundsPrefix && obj.name && obj.name.startsWith(opts.skipBoundsPrefix)) return;
      const pos = obj.geometry.attributes.position;
      const mat = obj.matrixWorld;
      const step = Math.max(1, Math.floor(pos.count / 600));
      for (let i = 0; i < pos.count; i += step) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mat);
        if (v.z >= frontZCut) {
          if (v.x < fMinX) fMinX = v.x;
          if (v.x > fMaxX) fMaxX = v.x;
          if (v.y < fMinY) fMinY = v.y;
          if (v.y > fMaxY) fMaxY = v.y;
        }
      }
    });
    if (fMinX < fMaxX) {
      const frontCenterX = (fMinX + fMaxX) * 0.5;
      if (Math.abs(frontCenterX) < finalSize.x * 0.45) {
        root.position.x -= frontCenterX;
        wrapper.updateMatrixWorld(true);
      }
      muzzleY = (fMinY + fMaxY) * 0.5;
    }
  }

  const alignedBox = computeFilteredBox(wrapper, opts.skipBoundsPrefix);
  const muzzleOffset = new THREE.Vector3(0, muzzleY, alignedBox.max.z + 0.10);
  return { group: wrapper, muzzleOffset, animations: opts.animations || [] };
}

export function buildRocketProjectileTemplate(gltfScene) {
  let srcNode = null;
  if (gltfScene) {
    gltfScene.traverse((o) => {
      if (!srcNode && o.isMesh && o.name === 'Circle013_rocket_0') {
        srcNode = o;
      }
    });
  }
  const g = new THREE.Group();
  let projLen = 1.45;

  if (srcNode) {
    const r = srcNode.clone(true);
    r.position.set(0, 0, 0);
    r.rotation.set(0, 0, 0);
    r.scale.set(1, 1, 1);
    r.updateMatrixWorld(true);

    const b = new THREE.Box3().setFromObject(r);
    const sz = new THREE.Vector3();
    b.getSize(sz);

    // Orient rocket warhead nose forward along +Z (in Circle013 raw coords, -Y is nose & +Y has tail fins)
    if (sz.x >= sz.y && sz.x >= sz.z) {
      r.rotation.y = Math.PI / 2;
    } else if (sz.y >= sz.x && sz.y >= sz.z) {
      r.rotation.x = -Math.PI / 2;
    }
    r.updateMatrixWorld(true);

    // Keep original orange/red Ultrakill rocket texture bright without dark PBR shadow crush
    if (r.material) {
      r.material = r.material.clone();
      if (r.material.map) {
        r.material.emissiveMap = r.material.map;
        r.material.emissive = new THREE.Color(0xffffff);
        r.material.emissiveIntensity = 0.45;
      }
    }

    const b2 = new THREE.Box3().setFromObject(r);
    const sz2 = new THREE.Vector3();
    const ctr2 = new THREE.Vector3();
    b2.getSize(sz2);
    b2.getCenter(ctr2);
    const s = projLen / Math.max(sz2.z, 0.001);
    r.scale.setScalar(s);
    r.position.set(-ctr2.x * s, -ctr2.y * s, -ctr2.z * s);
    g.add(r);
  } else {
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.17, 0.95, 10),
      new THREE.MeshLambertMaterial({ color: 0xf59e0b, emissive: 0xb45309, emissiveIntensity: 0.45 })
    );
    body.rotation.x = Math.PI / 2;
    const tip = new THREE.Mesh(
      new THREE.ConeGeometry(0.15, 0.36, 10),
      new THREE.MeshLambertMaterial({ color: 0xef4444 })
    );
    tip.rotation.x = Math.PI / 2;
    tip.position.z = 0.62;
    g.add(body, tip);
  }

  // Roaring orange/white exhaust flame plume at tail (-Z)
  const flameOuter = new THREE.Mesh(
    new THREE.ConeGeometry(0.22, 0.95, 10),
    new THREE.MeshBasicMaterial({
      color: 0xff6b1a,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false
    })
  );
  flameOuter.rotation.x = -Math.PI / 2;
  flameOuter.position.z = -projLen * 0.5 - 0.40;
  flameOuter.name = 'rocketFlame';

  const flameCore = new THREE.Mesh(
    new THREE.ConeGeometry(0.11, 0.56, 8),
    new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      toneMapped: false
    })
  );
  flameCore.rotation.x = -Math.PI / 2;
  flameCore.position.z = -projLen * 0.5 - 0.24;

  g.add(flameOuter, flameCore);
  return g;
}

export function buildHoloRingTemplate(gltfScene) {
  let srcNode = null;
  if (gltfScene) {
    gltfScene.traverse((o) => {
      if (!srcNode && o.isMesh && (o.name === 'Circle012_holo_freeze_0' || o.name.startsWith('Circle012'))) {
        srcNode = o;
      }
    });
  }
  const g = new THREE.Group();
  if (srcNode) {
    const ring = srcNode.clone(true);
    ring.position.set(0, 0, 0);
    ring.rotation.set(0, 0, 0);
    ring.scale.set(1, 1, 1);
    ring.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(ring);
    const sz = new THREE.Vector3();
    const ctr = new THREE.Vector3();
    b.getSize(sz);
    b.getCenter(ctr);
    const maxDim = Math.max(sz.x, sz.y, sz.z, 0.001);
    const s = 1.0 / maxDim;
    ring.scale.setScalar(s);
    ring.position.set(-ctr.x * s, -ctr.y * s, -ctr.z * s);
    if (ring.material) {
      ring.material = ring.material.clone();
      ring.material.transparent = true;
      ring.material.opacity = 0.92;
      ring.material.side = THREE.DoubleSide;
      ring.material.depthWrite = false;
      ring.material.blending = THREE.AdditiveBlending;
    }
    g.add(ring);
  } else {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.34, 0.50, 28),
      new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      })
    );
    g.add(ring);
  }
  return g;
}

function createFallbackLootboxVisual() {
  const g = new THREE.Group();
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(1.15, 1.15, 1.15),
    new THREE.MeshLambertMaterial({ color: 0xfacc15, emissive: 0x78350f, emissiveIntensity: 0.45 })
  );
  box.position.y = 0.58;
  const trim = new THREE.Mesh(
    new THREE.BoxGeometry(1.22, 0.22, 1.22),
    new THREE.MeshLambertMaterial({ color: 0xf97316 })
  );
  trim.position.y = 0.58;
  g.add(box, trim);
  return g;
}

function createFallbackWeaponVisual(def) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.26, 1.1),
    new THREE.MeshLambertMaterial({ color: 0x334155 })
  );
  body.position.y = 0.18;
  const barrel = new THREE.Mesh(
    new THREE.CylinderGeometry(0.11, 0.13, 0.8, 10),
    new THREE.MeshLambertMaterial({ color: def.colorHex, emissive: def.colorHex, emissiveIntensity: 0.4 })
  );
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.22, 0.45);
  g.add(body, barrel);
  return {
    group: g,
    muzzleOffset: new THREE.Vector3(0, 0.22, 0.88)
  };
}

let sharedHaloTex = null;
function getHaloTexture() {
  if (sharedHaloTex) return sharedHaloTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const grad = ctx.createRadialGradient(32, 32, 8, 32, 32, 31);
  grad.addColorStop(0, 'rgba(254, 240, 138, 0.05)');
  grad.addColorStop(0.55, 'rgba(250, 204, 21, 0.72)');
  grad.addColorStop(0.82, 'rgba(249, 115, 22, 0.45)');
  grad.addColorStop(1, 'rgba(250, 204, 21, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  sharedHaloTex = new THREE.CanvasTexture(c);
  sharedHaloTex.colorSpace = THREE.SRGBColorSpace;
  return sharedHaloTex;
}

export class WeaponSystem {
  constructor({ scene, particles, audio }) {
    this.scene = scene;
    this.particles = particles;
    this.audio = audio;

    this.lootboxTemplate = null;
    this.weaponTemplates = new Map();
    this.rocketProjTemplate = null;
    this.holoRingTemplate = null;
    this._preloadStarted = false;

    this.lootboxes = [];
    this.projectiles = [];
    this.beams = [];
    this.explosions = [];
    this.shockwaves = [];
    this.blastFx = [];

    this.equipped = null; // { def, ammo, maxAmmo, cooldown, pendingClearTimer, group, mixer, animAction, beamNodes }
    this.aiWeapons = new Map(); // ai.id -> { def, ammo, cooldown, pendingClearTimer, group, mixer, animAction, beamNodes, animAge, fireAnimPlaying }
    this.kills = 0;
    this.pickupCount = 0;
    this._warnedFullTimer = 0;

    this._tmpOrigin = new THREE.Vector3();
    this._tmpPrevPos = new THREE.Vector3();
    this._tmpMidPos = new THREE.Vector3();
    this._tmpDir = new THREE.Vector3();
    this._tmpStep = new THREE.Vector3();
    this._toTarget = new THREE.Vector3();
    this._beamEnd = new THREE.Vector3();

    this._projGeos = {
      rocket: new THREE.ConeGeometry(0.16, 0.72, 8),
      snowball: new THREE.IcosahedronGeometry(0.32, 1),
      energy: new THREE.SphereGeometry(0.24, 10, 8)
    };
    this._projGeos.rocket.rotateX(Math.PI / 2);
    this._projMats = {
      snowball: new THREE.MeshStandardMaterial({
        color: 0xe0f2fe,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.45,
        roughness: 0.22,
        flatShading: true
      }),
      energy: new THREE.MeshBasicMaterial({ color: 0xe0f9ff, toneMapped: false })
    };
    this._explosionGeo = new THREE.SphereGeometry(1, 14, 10);
    this._shockwaveGeo = new THREE.RingGeometry(0.45, 0.95, 24);
    this._shockwaveGeo.rotateX(-Math.PI / 2);
    this._iceSpikeGeo = new THREE.ConeGeometry(0.20, 1.55, 5);
    this._iceSpikeGeo.translate(0, 0.775, 0);
    this._plasmaTorusGeo = new THREE.TorusGeometry(1.0, 0.042, 6, 28);
    this._beamGeo = new THREE.CylinderGeometry(0.13, 0.19, 1, 10, 1, true);
    this._beamGeo.rotateX(Math.PI / 2);
    this._beamGeo.translate(0, 0, 0.5);
    this._beamCoreGeo = new THREE.CylinderGeometry(0.045, 0.065, 1, 8, 1, true);
    this._beamCoreGeo.rotateX(Math.PI / 2);
    this._beamCoreGeo.translate(0, 0, 0.5);
    this._onExplosion = null;
    this._mp = {
      enabled: false,
      localPlayerId: 'player',
      onLootboxClaim: null,
      onWeaponFire: null,
      onWeaponHit: null
    };
  }

  setMultiplayerCallbacks(opts = null) {
    if (!opts || !opts.enabled) {
      this._mp.enabled = false;
      this._mp.localPlayerId = 'player';
      this._mp.onLootboxClaim = null;
      this._mp.onWeaponFire = null;
      this._mp.onWeaponHit = null;
      return;
    }
    this._mp.enabled = true;
    this._mp.localPlayerId = opts.localPlayerId || 'player';
    this._mp.onLootboxClaim = opts.onLootboxClaim || null;
    this._mp.onWeaponFire = opts.onWeaponFire || null;
    this._mp.onWeaponHit = opts.onWeaponHit || null;
  }

  getWeaponDefById(id) {
    return WEAPON_DEFS.find((w) => w.id === id) || WEAPON_DEFS[0];
  }

  applyRemoteLootboxClaim(zoneIdx, ownerId, weaponId, ownerCar = null) {
    const lb = this.lootboxes.find((box) => box.zoneIdx === zoneIdx);
    const isBot = typeof ownerId === 'string' && ownerId.startsWith('bot_');
    if (lb) {
      if (isBot) {
        lb.claimedByAi.add(ownerId);
      } else {
        lb.active = false;
        lb.container.visible = false;
      }
    }
    if (ownerId === this._mp.localPlayerId) return;
    if (ownerCar) {
      const def = this.getWeaponDefById(weaponId);
      const bwState = this._buildWeaponState(def, ownerCar, zoneIdx);
      this.aiWeapons.set(ownerId, bwState);
    }
  }

  rebindBotCar(botId, newCar) {
    const bw = this.aiWeapons.get(botId);
    if (!bw || !newCar?.equipWeapon) return;
    const vis = this._instantiateWeaponVisual(bw.def, this.weaponTemplates.get(bw.def.id));
    bw.group = vis.group;
    bw.mixer = vis.mixer;
    bw.animAction = vis.animAction;
    bw.beamNodes = vis.beamNodes;
    bw.hasRealModel = Boolean(this.weaponTemplates.get(bw.def.id));
    newCar.equipWeapon(vis.group, vis.muzzleOffset);
  }

  spawnRemoteShot({ ownerId, ownerName, ownerCar, weaponId, origin, dir, ownerVel = null, targetPos = null }) {
    if (!origin || !dir) return;
    const def = this.getWeaponDefById(weaponId);
    let bw = this.aiWeapons.get(ownerId);
    if (!bw && ownerCar) {
      bw = this._buildWeaponState(def, ownerCar, 0);
      this.aiWeapons.set(ownerId, bw);
    }
    const stateObj = bw || { def, ammo: 1, cooldown: 0, fireAnimPlaying: false, animAge: 0, pendingClearTimer: 0 };
    const origVec = this._tmpOrigin.set(origin[0], origin[1], origin[2]);
    const dirVec = this._tmpDir.set(dir[0], dir[1], dir[2]).normalize();
    const velVec = ownerVel ? new THREE.Vector3(ownerVel[0], ownerVel[1], ownerVel[2]) : null;
    const dist = targetPos ? origVec.distanceTo(targetPos) : 0;
    this._launchShot({
      stateObj,
      ownerId,
      ownerName: ownerName || 'Racer',
      ownerCar,
      origin: origVec,
      dir: dirVec,
      forwardSpeed: velVec ? velVec.length() : 20,
      ownerVel: velVec,
      bestTargetDist: dist,
      isRemoteProj: true
    });
  }

  warmUpShaders(renderer, camera) {
    if (!renderer || !camera || !this.scene || this._shadersWarmed) return;
    this._shadersWarmed = true;
    try {
      const dummyGroup = new THREE.Group();
      dummyGroup.position.set(0, -5000, 0);
      const mats = [];
      const addDummy = (geo, mat) => {
        const m = new THREE.Mesh(geo, mat);
        m.frustumCulled = false;
        dummyGroup.add(m);
        mats.push(mat);
      };
      addDummy(this._projGeos.snowball, this._projMats.snowball);
      addDummy(this._projGeos.energy, this._projMats.energy);
      addDummy(this._explosionGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
      addDummy(this._shockwaveGeo, new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }));
      addDummy(this._shockwaveGeo, new THREE.MeshBasicMaterial({ color: 0x78716c, transparent: true, opacity: 0.4, side: THREE.DoubleSide, depthWrite: false }));
      addDummy(this._iceSpikeGeo, new THREE.MeshPhongMaterial({ color: 0xe0f2fe, emissive: 0x0ea5e9, emissiveIntensity: 0.45, shininess: 110, flatShading: true, transparent: true, opacity: 0.85, depthWrite: false }));
      addDummy(this._beamGeo, new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.7, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
      const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0)]);
      const lineMat = new THREE.LineBasicMaterial({ color: 0xa5f3fc, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
      dummyGroup.add(new THREE.Line(lineGeo, lineMat));

      this.scene.add(dummyGroup);
      renderer.compile(this.scene, camera);
      this.scene.remove(dummyGroup);
      lineGeo.dispose();
      lineMat.dispose();
      for (const mat of mats) {
        if (mat !== this._projMats.snowball && mat !== this._projMats.energy) mat.dispose();
      }
    } catch {
      // Ignore in non-WebGL test environments
    }
  }

  preloadAssets(renderer = null, camera = null) {
    if (this._preloadPromise) return this._preloadPromise;
    this._preloadStarted = true;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    const compileWarmup = (obj) => {
      if (!renderer || !camera || !obj) return;
      try {
        const tmp = new THREE.Scene();
        tmp.add(obj);
        renderer.compileAsync?.(tmp, camera)?.catch?.(() => {});
      } catch {
        // Ignore in headless/test contexts
      }
    };

    const loadGltf = (url) =>
      new Promise((resolve, reject) => {
        loader.load(url, resolve, undefined, reject);
      });

    this._preloadPromise = (async () => {
      const boxTask = (async () => {
        try {
          const boxGltf = await loadGltf(LOOTBOX_FILE);
          const { group } = normalizeSceneToGroup(boxGltf.scene, 1.25, 0, 0, {
            maxTexSize: 256,
            simplifyMaterials: true
          });
          compileWarmup(group);
          this.lootboxTemplate = group;
          this._refreshActiveLootboxModels();
        } catch { }
      })();

      const weaponTasks = WEAPON_DEFS.map(async (def) => {
        try {
          const gltf = await loadGltf(def.file);
          if (def.id === 'rocket') {
            if (!this.rocketProjTemplate) this.rocketProjTemplate = buildRocketProjectileTemplate(gltf.scene);
            if (!this.holoRingTemplate) this.holoRingTemplate = buildHoloRingTemplate(gltf.scene);
          }
          const norm = normalizeSceneToGroup(gltf.scene, def.targetLength, def.rotY, def.id === 'energy' ? 0.024 : 0, {
            stripNodes: def.stripNodes,
            stripLocalZBelow: def.stripLocalZBelow,
            stripLocalYBelow: def.stripLocalYBelow,
            skipBoundsPrefix: def.skipBoundsPrefix,
            hideBeamPrefix: def.hideBeamPrefix,
            alignFrontBarrel: def.alignFrontBarrel,
            animations: gltf.animations || [],
            maxTexSize: def.id === 'energy' ? 256 : 512,
            simplifyMaterials: def.id === 'energy'
          });
          compileWarmup(norm.group);
          this._renderWeaponThumbnail(def, norm, renderer);
          this.weaponTemplates.set(def.id, norm);
          this._upgradeFallbackWeapon(def);
        } catch { }
      });

      await Promise.all([boxTask, ...weaponTasks]);
    })();
    return this._preloadPromise;
  }

  _renderWeaponThumbnail(def, norm, renderer) {
    if (!renderer || typeof document === 'undefined' || !norm?.group) return;
    const size = 224;
    let rt = null;
    try {
      const thumbScene = new THREE.Scene();
      thumbScene.environment = this.scene?.environment || null;
      thumbScene.add(new THREE.HemisphereLight(0xf8fafc, 0x334155, 1.55));
      const key = new THREE.DirectionalLight(0xffffff, 2.3);
      key.position.set(3.2, 4.5, 3.0);
      const rim = new THREE.DirectionalLight(0x93c5fd, 1.5);
      rim.position.set(-3.0, 2.0, -2.5);
      thumbScene.add(key, rim);

      const inst = this._instantiateWeaponVisual(def, norm);
      if (inst.mixer) inst.mixer.update(0);
      inst.group.updateMatrixWorld(true);
      const box = computeFilteredBox(inst.group, def.hideBeamPrefix);
      const center = new THREE.Vector3();
      const boxSize = new THREE.Vector3();
      box.getCenter(center);
      box.getSize(boxSize);

      const pivot = new THREE.Group();
      inst.group.position.sub(center);
      pivot.add(inst.group);
      thumbScene.add(pivot);

      const maxDim = Math.max(boxSize.x, boxSize.y, boxSize.z, 0.5);
      const cam = new THREE.PerspectiveCamera(34, 1, 0.05, 20);
      cam.position.set(maxDim * 1.42, maxDim * 0.48, maxDim * 1.08);
      cam.lookAt(0, 0, 0);

      rt = new THREE.WebGLRenderTarget(size, size, {
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        depthBuffer: true
      });
      const prevTarget = renderer.getRenderTarget();
      const prevClearCol = renderer.getClearColor(new THREE.Color());
      const prevClearAlpha = renderer.getClearAlpha();

      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, true);
      renderer.render(thumbScene, cam);

      const pixels = new Uint8Array(size * size * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, size, size, pixels);

      renderer.setRenderTarget(prevTarget);
      renderer.setClearColor(prevClearCol, prevClearAlpha);

      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      const imgData = ctx.createImageData(size, size);
      const dst = imgData.data;
      const gamma = 1 / 2.2;

      for (let y = 0; y < size; y++) {
        const srcRow = (size - 1 - y) * size * 4;
        const dstRow = y * size * 4;
        for (let x = 0; x < size; x++) {
          const si = srcRow + x * 4;
          const di = dstRow + x * 4;
          const a = pixels[si + 3];
          if (a === 0) continue;
          const invA = a < 255 ? 255 / a : 1;
          dst[di] = Math.min(255, Math.round(Math.pow(Math.min(1, (pixels[si] * invA) / 255), gamma) * 255));
          dst[di + 1] = Math.min(255, Math.round(Math.pow(Math.min(1, (pixels[si + 1] * invA) / 255), gamma) * 255));
          dst[di + 2] = Math.min(255, Math.round(Math.pow(Math.min(1, (pixels[si + 2] * invA) / 255), gamma) * 255));
          dst[di + 3] = a;
        }
      }
      ctx.putImageData(imgData, 0, 0);
      def.iconImg = canvas.toDataURL('image/png');
    } catch {
      // Keep headless/Node contexts clean
    } finally {
      rt?.dispose?.();
    }
  }

  _upgradeFallbackWeapon(def) {
    if (this.equipped && this.equipped.def.id === def.id && !this.equipped.hasRealModel && this._ownerCar) {
      const upgraded = this._buildWeaponState(def, this._ownerCar, 0);
      upgraded.ammo = this.equipped.ammo;
      upgraded.cooldown = this.equipped.cooldown;
      this.equipped = upgraded;
    }
  }

  _refreshActiveLootboxModels() {
    if (!this.lootboxTemplate) return;
    for (const lb of this.lootboxes) {
      if (lb.meshGroup && !lb.hasRealModel) {
        while (lb.meshGroup.children.length) lb.meshGroup.remove(lb.meshGroup.children[0]);
        lb.meshGroup.add(this.lootboxTemplate.clone(true));
        lb.hasRealModel = true;
      }
    }
  }

  _pickRandomLootSpot(track, trackProgress, zoneMin, zoneMax) {
    const progress = zoneMin + Math.random() * (zoneMax - zoneMin);
    const sample = trackProgress.sampleAtProgress(progress);
    const laneSpread = Math.min(3.4, trackProgress.laneSpread || 2.2);
    const lateral = (Math.random() * 2 - 1) * laneSpread * 0.85;
    const rx = -sample.tangent.z;
    const rz = sample.tangent.x;
    const x = sample.pos.x + rx * lateral;
    const z = sample.pos.z + rz * lateral;
    let y = sample.pos.y;
    if (track?.sampleGround) {
      const g = track.sampleGround(x, sample.pos.y + 4.0, z);
      if (g && g.y >= sample.pos.y - 3.5) {
        y = g.y;
      }
    }
    return { pos: new THREE.Vector3(x, y, z), zoneMin, zoneMax };
  }

  spawnLootboxes(track, trackProgress) {
    this.clearLootboxes();
    if (!trackProgress) return;

    // Generate 3 random lootbox spots spread across the track
    const zones = [
      [0.16, 0.34],
      [0.44, 0.62],
      [0.72, 0.88]
    ];

    const haloGeo = new THREE.PlaneGeometry(2.6, 2.6);
    haloGeo.rotateX(-Math.PI / 2);
    const haloMat = new THREE.MeshBasicMaterial({
      map: getHaloTexture(),
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    for (let i = 0; i < zones.length; i++) {
      const [zMin, zMax] = zones[i];
      const spot = this._pickRandomLootSpot(track, trackProgress, zMin, zMax);

      const container = new THREE.Group();
      container.position.copy(spot.pos);

      const halo = new THREE.Mesh(haloGeo, haloMat);
      halo.position.y = 0.08;
      container.add(halo);

      const meshGroup = new THREE.Group();
      meshGroup.position.y = 0.55;
      let hasRealModel = false;
      if (this.lootboxTemplate) {
        meshGroup.add(this.lootboxTemplate.clone(true));
        hasRealModel = true;
      } else {
        meshGroup.add(createFallbackLootboxVisual());
      }
      container.add(meshGroup);

      this.scene.add(container);
      this.lootboxes.push({
        container,
        meshGroup,
        hasRealModel,
        zoneIdx: i,
        zoneMin: zMin,
        zoneMax: zMax,
        pos: spot.pos,
        active: true,
        claimedByAi: new Set(),
        phase: Math.random() * Math.PI * 2
      });
    }
  }

  clearLootboxes() {
    for (const lb of this.lootboxes) {
      this.scene.remove(lb.container);
    }
    this.lootboxes = [];
  }

  refreshLootboxesForLap(track, trackProgress) {
    if (!this.lootboxes.length) {
      this.spawnLootboxes(track, trackProgress);
      return;
    }
    for (const lb of this.lootboxes) {
      if (track && trackProgress) {
        const spot = this._pickRandomLootSpot(track, trackProgress, lb.zoneMin, lb.zoneMax);
        lb.pos.copy(spot.pos);
        lb.container.position.copy(spot.pos);
      }
      lb.active = true;
      lb.container.visible = true;
      lb.claimedByAi.clear();
    }
  }

  clearProjectiles() {
    for (const p of this.projectiles) {
      this.scene.remove(p.mesh);
    }
    this.projectiles = [];
    for (const b of this.beams) {
      this.scene.remove(b.mesh);
      b.mesh.traverse?.((c) => c.material?.dispose?.());
    }
    this.beams = [];
    for (const ex of this.explosions) {
      this.scene.remove(ex.mesh);
      ex.mesh.material.dispose();
    }
    this.explosions = [];
    for (const sw of this.shockwaves) {
      this.scene.remove(sw.mesh);
      sw.mesh.material?.dispose?.();
    }
    this.shockwaves = [];
    for (const fx of this.blastFx) {
      this.scene.remove(fx.mesh);
      if (fx.disposeGeo) fx.mesh.geometry?.dispose?.();
      fx.mesh.material?.dispose?.();
    }
    this.blastFx = [];
  }

  _instantiateWeaponVisual(def, tmpl) {
    if (!tmpl) {
      const fb = createFallbackWeaponVisual(def);
      return { group: fb.group, muzzleOffset: fb.muzzleOffset, mixer: null, animAction: null, beamNodes: [] };
    }
    const group = SkeletonUtils.clone(tmpl.group);
    const beamNodes = [];
    group.traverse((obj) => {
      obj.frustumCulled = false;
      if (def.hideBeamPrefix && obj.name && obj.name.startsWith(def.hideBeamPrefix)) {
        obj.visible = false;
        beamNodes.push(obj);
      }
    });

    let mixer = null;
    let animAction = null;
    if (tmpl.animations?.length) {
      mixer = new THREE.AnimationMixer(group);
      animAction = mixer.clipAction(tmpl.animations[0]);
      if (def.id === 'energy') {
        // Hold steady in forward-aimed deployed combat posture (6.35s) until fired
        animAction.play();
        mixer.setTime(6.35);
        animAction.paused = true;
      } else if (def.id === 'rocket') {
        // Initialize skeleton rest pose cleanly on equip
        animAction.play();
        mixer.setTime(0);
        animAction.paused = true;
      }
    }

    return {
      group,
      muzzleOffset: tmpl.muzzleOffset.clone(),
      mixer,
      animAction,
      beamNodes
    };
  }

  resetSession(playerCar, track, trackProgress, aiCars = []) {
    this._ownerCar = playerCar || null;
    this.clearProjectiles();
    this.equipped = null;
    this.kills = 0;
    this.pickupCount = 0;
    this._warnedFullTimer = 0;
    this.aiWeapons.clear();
    if (playerCar?.clearWeapon) playerCar.clearWeapon();
    for (const ai of aiCars) {
      if (ai?.car?.clearWeapon) ai.car.clearWeapon();
    }
    this.spawnLootboxes(track, trackProgress);
  }

  _buildWeaponState(def, ownerCar, pickupIndex = 0) {
    const tmpl = this.weaponTemplates.get(def.id);
    const vis = this._instantiateWeaponVisual(def, tmpl);
    if (ownerCar?.equipWeapon) {
      ownerCar.equipWeapon(vis.group, vis.muzzleOffset);
    }
    return {
      def,
      ammo: def.ammo,
      maxAmmo: def.ammo,
      cooldown: 0.45 + (pickupIndex % 2) * 0.15, // Brief ready delay so newly equipped turret animates cleanly before firing
      pendingClearTimer: 0,
      hasRealModel: Boolean(tmpl),
      group: vis.group,
      mixer: vis.mixer,
      animAction: vis.animAction,
      beamNodes: vis.beamNodes,
      animAge: 0,
      fireAnimPlaying: false
    };
  }

  _equipRandomWeapon(playerCar) {
    const def = WEAPON_DEFS[this.pickupCount % WEAPON_DEFS.length];
    this.pickupCount++;
    this.equipped = this._buildWeaponState(def, playerCar, this.pickupCount);
    this.equipped.cooldown = 0;
    return def;
  }

  _launchShot({ stateObj, ownerId, ownerName, ownerCar, origin, dir, forwardSpeed, ownerVel = null, bestTargetDist, isRemoteProj = false }) {
    const def = stateObj.def;
    stateObj.ammo -= 1;
    stateObj.cooldown = def.cooldown;
    stateObj.fireAnimPlaying = true;
    stateObj.animAge = 0;

    if (stateObj.animAction && stateObj.mixer) {
      const act = stateObj.animAction;
      if (def.id === 'rocket') {
        act.paused = false;
        act.reset();
        act.setLoop(THREE.LoopOnce, 1);
        act.clampWhenFinished = true;
        act.play();
      } else if (def.id === 'energy') {
        for (const bn of stateObj.beamNodes) bn.visible = false;
        act.paused = false;
        act.reset();
        act.setLoop(THREE.LoopOnce, 1);
        act.clampWhenFinished = true;
        act.play();
        act.time = 7.22;
      }
    }

    if (ownerCar?.triggerWeaponRecoil) {
      const kick = def.id === 'rocket' ? 0.28 : def.id === 'energy' ? 0.22 : 0.20;
      const climb = def.id === 'rocket' ? 0.20 : def.id === 'energy' ? 0.14 : 0.12;
      ownerCar.triggerWeaponRecoil(kick, climb);
    }
    if (this.audio?.playWeaponFire) this.audio.playWeaponFire(def.id);

    const vxBase = ownerVel ? ownerVel.x : dir.x * Math.max(0, forwardSpeed);
    const vzBase = ownerVel ? ownerVel.z : dir.z * Math.max(0, forwardSpeed);
    const flashOrigin = origin.clone().addScaledVector(dir, 0.30);

    // Incandescent muzzle flash flame + forward sparks + propellant plume anchored to moving car speed
    if (this.particles?.emitFlames && def.id !== 'snowball') {
      this.particles.emitFlames(flashOrigin, 5, 1.4, {
        colorHex: def.id === 'energy' ? 0x38bdf8 : 0xffb347,
        scaleStart: 0.38,
        scaleEnd: def.id === 'rocket' ? 1.55 : 1.15,
        upMin: 0.2,
        upMax: 1.2,
        maxLife: 0.16,
        baseVelX: vxBase * 0.96 + dir.x * 6.5,
        baseVelZ: vzBase * 0.96 + dir.z * 6.5
      });
    }
    if (this.particles?.emitSparks) {
      const mSparks = def.id === 'snowball'
        ? [0xffffff, 0xe0f2fe, 0x7dd3fc]
        : def.id === 'energy'
          ? [0xffffff, 0x67e8f9, 0x22d3ee]
          : [0xfff5c0, 0xffbe3b, 0xff7714];
      this.particles.emitSparks(flashOrigin, 8, 6.5, {
        colors: mSparks,
        upMin: 0.6,
        upMax: 3.4,
        posJitter: 0.14,
        baseVelX: vxBase * 0.96 + dir.x * 16.0,
        baseVelZ: vzBase * 0.96 + dir.z * 16.0
      });
    }
    this.particles?.emit(flashOrigin, def.id === 'rocket' ? 0xffe4b5 : def.colorHex, 12, 3.4, {
      scaleStart: 0.36,
      scaleEnd: 1.25,
      maxLife: 0.22,
      yOffset: 0,
      posJitter: 0.08,
      opacity: 0.96,
      baseVelX: vxBase * 0.95 + dir.x * 5.0,
      baseVelZ: vzBase * 0.95 + dir.z * 5.0
    });
    if (def.id === 'rocket') {
      const ventPos = origin.clone().addScaledVector(dir, -0.45);
      this.particles?.emit(ventPos, 0xcbd5e1, 9, 2.6, {
        scaleStart: 0.38,
        scaleEnd: 1.75,
        upMin: 0.5,
        upMax: 2.1,
        maxLife: 0.62,
        yOffset: 0,
        posJitter: 0.14,
        opacity: 0.72,
        baseVelX: vxBase * 0.76 - dir.x * 4.0,
        baseVelZ: vzBase * 0.76 - dir.z * 4.0
      });
    } else if (def.id === 'snowball') {
      this.particles?.emit(flashOrigin, 0xe0f2fe, 8, 2.8, {
        scaleStart: 0.28,
        scaleEnd: 1.15,
        upMin: 0.4,
        upMax: 1.8,
        maxLife: 0.40,
        yOffset: 0,
        posJitter: 0.12,
        opacity: 0.80,
        baseVelX: vxBase * 0.88 + dir.x * 4.5,
        baseVelZ: vzBase * 0.88 + dir.z * 4.5
      });
    }

    if (def.id === 'energy') {
      const beamLen = bestTargetDist ? Math.min(58, bestTargetDist + 1.5) : 54;
      this._spawnLaserBeam(flashOrigin, dir, beamLen, 0x22d3ee, ownerCar);
    }

    let projMesh;
    if (def.id === 'rocket') {
      projMesh = (this.rocketProjTemplate || buildRocketProjectileTemplate(null)).clone(true);
    } else {
      const mat = this._projMats[def.id] || this._projMats.energy;
      projMesh = new THREE.Mesh(this._projGeos[def.id] || this._projGeos.snowball, mat);
      if (def.id === 'energy') projMesh.scale.set(0.75, 0.75, 2.6);
    }
    // Offset rocket slightly forward along barrel so its tail exhaust flame clears the roof mount
    const spawnLead = def.id === 'rocket' ? 0.58 : 0.26;
    const spawnPos = origin.clone().addScaledVector(dir, spawnLead);
    projMesh.position.copy(spawnPos);
    projMesh.lookAt(spawnPos.x + dir.x * 5, spawnPos.y + dir.y * 5, spawnPos.z + dir.z * 5);
    this.scene.add(projMesh);

    const totalSpeed = def.projSpeed + Math.max(0, forwardSpeed) * 0.92;
    this.projectiles.push({
      def,
      ownerId,
      ownerName,
      isRemoteProj,
      mesh: projMesh,
      pos: spawnPos,
      vel: dir.clone().multiplyScalar(totalSpeed),
      age: 0,
      maxLife: 2.2,
      traveled: 0
    });

    if (stateObj.ammo <= 0) {
      stateObj.pendingClearTimer = def.clearDelay || 0.85;
    }
  }

  _stepWeaponAnimation(st, dt, ownerCar, onClear) {
    if (!st) return;
    if (st.cooldown > 0) st.cooldown = Math.max(0, st.cooldown - dt);
    if (!st.hasRealModel) {
      const tmpl = this.weaponTemplates.get(st.def.id);
      if (tmpl && ownerCar?.equipWeapon) {
        const vis = this._instantiateWeaponVisual(st.def, tmpl);
        st.group = vis.group;
        st.mixer = vis.mixer;
        st.animAction = vis.animAction;
        st.beamNodes = vis.beamNodes;
        st.hasRealModel = true;
        ownerCar.equipWeapon(vis.group, vis.muzzleOffset);
      }
    }

    st.animAge += dt;
    if (st.mixer) {
      st.mixer.update(dt);
      if (st.group) {
        if (st.fireAnimPlaying) {
          const t = Math.min(1, st.animAge / 0.42);
          const kick = Math.sin(t * Math.PI) * (1 - t * 0.35);
          st.group.rotation.x = -kick * 0.18;
          if (t >= 1) st.fireAnimPlaying = false;
        } else {
          st.group.rotation.x = Math.sin(st.animAge * 3.5) * 0.025;
        }
      }
    } else if (st.group) {
      if (st.fireAnimPlaying) {
        const t = Math.min(1, st.animAge / 0.38);
        const kick = Math.sin(t * Math.PI) * (1 - t * 0.3);
        st.group.rotation.x = -kick * 0.28;
        st.group.position.z = -kick * 0.18;
        if (t >= 1) st.fireAnimPlaying = false;
      } else {
        st.group.rotation.x = -0.04 + Math.sin(st.animAge * 3.8) * 0.035;
        st.group.position.y = Math.sin(st.animAge * 5.0) * 0.014;
      }
    }

    if (st.pendingClearTimer > 0) {
      st.pendingClearTimer -= dt;
      if (st.pendingClearTimer <= 0) {
        if (ownerCar?.clearWeapon) ownerCar.clearWeapon();
        onClear();
      }
    }
  }

  _spawnLaserBeam(origin, dir, length = 54, colorHex = 0x22d3ee, ownerCar = null) {
    const outerMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false
    });
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false
    });
    const group = new THREE.Group();
    const outer = new THREE.Mesh(this._beamGeo, outerMat);
    const core = new THREE.Mesh(this._beamCoreGeo, coreMat);
    group.add(outer, core);
    group.position.copy(origin);
    this._beamEnd.copy(origin).addScaledVector(dir, length);
    group.lookAt(this._beamEnd);
    group.scale.set(1.25, 1.25, 2.0);
    this.scene.add(group);
    this.beams.push({
      mesh: group,
      outerMat,
      coreMat,
      ownerCar,
      dir: dir.clone(),
      targetLength: length,
      age: 0,
      maxLife: 0.42
    });
  }

  _isRacerDowned(racer) {
    if (!racer) return true;
    return !!(
      racer.destroyed ||
      racer.frozen ||
      racer.finished ||
      (racer.frozenTimer || 0) > 0 ||
      Math.abs(racer.flipRoll || 0) > 0.55 ||
      Math.abs(racer.flipPitch || 0) > 0.55 ||
      (racer.damage || 0) >= 0.85
    );
  }

  firePlayerWeapon({ playerCar, playerPhysics, aiCars, onHitBanner = null }) {
    if (!this.equipped || this.equipped.ammo <= 0 || this.equipped.cooldown > 0) return false;
    if (this._isRacerDowned(playerPhysics)) {
      if (onHitBanner) onHitBanner('CANNOT FIRE WHILE WRECKED / FLIPPED!', 1.2);
      return false;
    }
    const def = this.equipped.def;

    if (playerCar?.getWeaponMuzzleWorldPos) {
      playerCar.getWeaponMuzzleWorldPos(this._tmpOrigin);
    } else {
      this._tmpOrigin.copy(playerPhysics.position).setY(playerPhysics.position.y + 1.45);
    }

    const fx = Math.sin(playerPhysics.yaw);
    const fz = Math.cos(playerPhysics.yaw);
    this._tmpDir.set(fx, 0, fz).normalize();

    let bestAi = null;
    let bestScore = 85;
    for (const ai of aiCars) {
      if (ai.destroyed || ai.finished) continue;
      this._toTarget.set(
        ai.position.x - this._tmpOrigin.x,
        (ai.position.y + 0.7) - this._tmpOrigin.y,
        ai.position.z - this._tmpOrigin.z
      );
      const dist = this._toTarget.length();
      if (dist > 2.0 && dist < 85) {
        const horizLen = Math.hypot(this._toTarget.x, this._toTarget.z) || 1;
        const align = (this._toTarget.x * fx + this._toTarget.z * fz) / horizLen;
        if (align > 0.94 && dist < bestScore) {
          bestScore = dist;
          bestAi = ai;
        }
      }
    }
    if (bestAi) {
      this._tmpDir.set(
        bestAi.position.x - this._tmpOrigin.x,
        (bestAi.position.y + 0.65) - this._tmpOrigin.y,
        bestAi.position.z - this._tmpOrigin.z
      ).normalize();
    }

    const carFwdSpeed = Math.max(0, playerPhysics.velocity.x * fx + playerPhysics.velocity.z * fz);
    const localOwnerId = this._mp.enabled ? this._mp.localPlayerId : 'player';
    if (this._mp.enabled && this._mp.onWeaponFire) {
      this._mp.onWeaponFire({
        ownerId: localOwnerId,
        weaponId: def.id,
        origin: [this._tmpOrigin.x, this._tmpOrigin.y, this._tmpOrigin.z],
        dir: [this._tmpDir.x, this._tmpDir.y, this._tmpDir.z],
        ownerVel: [playerPhysics.velocity.x, playerPhysics.velocity.y, playerPhysics.velocity.z],
        targetId: bestAi ? bestAi.id : null
      });
    }
    this._launchShot({
      stateObj: this.equipped,
      ownerId: localOwnerId,
      ownerName: 'PLAYER',
      ownerCar: playerCar,
      origin: this._tmpOrigin,
      dir: this._tmpDir,
      forwardSpeed: carFwdSpeed,
      ownerVel: playerPhysics.velocity,
      bestTargetDist: bestAi ? bestScore : 0,
      isRemoteProj: false
    });
    return true;
  }

  _fireBotWeapon(ai, bw, targetPos, targetDist, targetId = null) {
    if (ai.car?.getWeaponMuzzleWorldPos) {
      ai.car.getWeaponMuzzleWorldPos(this._tmpOrigin);
    } else {
      this._tmpOrigin.copy(ai.position).setY(ai.position.y + 1.45);
    }
    this._tmpDir.set(
      targetPos.x - this._tmpOrigin.x,
      (targetPos.y + 0.65) - this._tmpOrigin.y,
      targetPos.z - this._tmpOrigin.z
    ).normalize();

    if (this._mp.enabled && this._mp.onWeaponFire) {
      this._mp.onWeaponFire({
        ownerId: ai.id,
        ownerName: ai.name,
        weaponId: bw.def.id,
        origin: [this._tmpOrigin.x, this._tmpOrigin.y, this._tmpOrigin.z],
        dir: [this._tmpDir.x, this._tmpDir.y, this._tmpDir.z],
        ownerVel: ai.velocity ? [ai.velocity.x, ai.velocity.y, ai.velocity.z] : [0, 0, 0],
        targetId
      });
    }

    this._launchShot({
      stateObj: bw,
      ownerId: ai.id,
      ownerName: ai.name,
      ownerCar: ai.car,
      origin: this._tmpOrigin,
      dir: this._tmpDir,
      forwardSpeed: ai.speed || 0,
      ownerVel: ai.velocity || null,
      bestTargetDist: targetDist,
      isRemoteProj: false
    });
  }

  _spawnExplosion(pos, def, isCarHit = true) {
    const isCryo = def.id === 'snowball';
    const isEnergy = def.id === 'energy';
    const power = isCarHit ? 1.0 : 0.56;

    // 1. Velocity-stretched element sparks
    if (this.particles?.emitSparks) {
      const sparkColors = isCryo
        ? [0xffffff, 0xe0f2fe, 0x7dd3fc, 0x38bdf8]
        : isEnergy
          ? [0xffffff, 0xa5f3fc, 0x22d3ee, 0x818cf8]
          : [0xfffbeb, 0xfde047, 0xff8c1a, 0xff3d00];
      this.particles.emitSparks(pos, Math.round(44 * power), 20.5 * (0.65 + 0.35 * power), {
        colors: sparkColors,
        upMin: 3.5,
        upMax: 15.5 * (0.65 + 0.35 * power),
        posJitter: 1.05 * power,
        maxLife: isEnergy ? 0.42 : 0.50
      });
    }

    if (isCryo) {
      // === REALISTIC ICE / CRYO SHATTER BLAST ===
      // Heavy cryogenic nitrogen fog hugging & rolling across the track tarmac
      this.particles?.emit(pos, 0xe0f2fe, Math.round(28 * power), 8.2 * power, {
        scaleStart: 0.75,
        scaleEnd: 4.8 * (0.65 + 0.35 * power),
        upMin: 0.4,
        upMax: 3.2,
        gravity: 5.5,
        maxLife: 1.35 * (0.7 + 0.3 * power),
        yOffset: 0.30,
        posJitter: 1.05,
        opacity: 0.86,
        endColorHex: 0xbae6fd
      });
      // High frosty ice spray mist
      this.particles?.emit(pos, 0xffffff, Math.round(16 * power), 6.2 * power, {
        scaleStart: 0.45,
        scaleEnd: 3.1 * (0.65 + 0.35 * power),
        upMin: 2.5,
        upMax: 8.0,
        gravity: 3.0,
        maxLife: 0.85,
        yOffset: 0.5,
        posJitter: 0.75,
        opacity: 0.90,
        endColorHex: 0x7dd3fc
      });
      // Erupting 3D jagged crystalline ice spikes
      const spikeCount = isCarHit ? 14 : 8;
      for (let i = 0; i < spikeCount; i++) {
        const ang = (i / spikeCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
        const tilt = 0.25 + Math.random() * 0.78;
        const spikeMat = new THREE.MeshPhongMaterial({
          color: i % 2 === 0 ? 0xe0f2fe : 0x7dd3fc,
          emissive: 0x0284c7,
          emissiveIntensity: 0.55,
          transparent: true,
          opacity: 0.90,
          shininess: 110,
          flatShading: true
        });
        const spike = new THREE.Mesh(this._iceSpikeGeo, spikeMat);
        spike.position.set(
          pos.x + Math.cos(ang) * (0.35 + Math.random() * 0.55),
          pos.y + 0.05,
          pos.z + Math.sin(ang) * (0.35 + Math.random() * 0.55)
        );
        spike.rotation.set(Math.sin(ang) * tilt, ang, -Math.cos(ang) * tilt);
        const targetH = (0.95 + Math.random() * 1.15) * (0.65 + 0.35 * power);
        const targetW = 0.65 + Math.random() * 0.65;
        spike.scale.set(targetW, 0.15, targetW);
        this.scene.add(spike);
        this.blastFx.push({
          kind: 'iceSpike',
          mesh: spike,
          age: 0,
          maxLife: 0.62 + Math.random() * 0.28,
          velX: Math.cos(ang) * (2.6 + Math.random() * 2.2) * power,
          velZ: Math.sin(ang) * (2.6 + Math.random() * 2.2) * power,
          targetW,
          targetH,
          baseOpacity: 0.90
        });
      }
      // Crisp brief cryo core flash
      const iceFlashMat = new THREE.MeshBasicMaterial({
        color: 0xe0f9ff,
        transparent: true,
        opacity: 0.90,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      });
      const iceFlash = new THREE.Mesh(this._explosionGeo, iceFlashMat);
      iceFlash.position.copy(pos).setY(pos.y + 0.45);
      iceFlash.scale.setScalar(0.6);
      this.scene.add(iceFlash);
      this.explosions.push({ mesh: iceFlash, age: 0, maxLife: 0.18, maxRadius: 3.4 * power });
    } else if (isEnergy) {
      // === REALISTIC PLASMA / EMP ARC DETONATION ===
      // Twin-tone ionized cyan + electric violet plasma flare billows
      if (this.particles?.emitFlames) {
        this.particles.emitFlames(pos, Math.round(14 * power), 5.2 * power, {
          colorHex: 0x22d3ee,
          scaleStart: 0.72,
          scaleEnd: 4.0 * (0.65 + 0.35 * power),
          upMin: 1.8,
          upMax: 7.2,
          maxLife: 0.45
        });
        this.particles.emitFlames(pos, Math.round(8 * power), 4.2 * power, {
          colorHex: 0x818cf8,
          scaleStart: 0.55,
          scaleEnd: 3.2 * (0.65 + 0.35 * power),
          upMin: 1.5,
          upMax: 6.0,
          maxLife: 0.40
        });
      }
      // Vaporized dark-ozone plasma smoke puff
      this.particles?.emit(pos, 0x22d3ee, Math.round(20 * power), 8.5 * power, {
        scaleStart: 0.85,
        scaleEnd: 4.6 * (0.65 + 0.35 * power),
        upMin: 1.8,
        upMax: 6.5,
        gravity: 1.4,
        maxLife: 0.78,
        yOffset: 0.45,
        posJitter: 0.9,
        opacity: 0.88,
        endColorHex: 0x1e1b4b
      });
      // Crackling 3D jagged electric lightning arcs radiating outward
      const arcCount = isCarHit ? 10 : 6;
      for (let i = 0; i < arcCount; i++) {
        const ang = (i / arcCount) * Math.PI * 2 + Math.random() * 0.4;
        const elev = (Math.random() - 0.1) * 1.15;
        const maxLen = (3.4 + Math.random() * 2.6) * (0.65 + 0.35 * power);
        const pts = [];
        const segs = 5;
        for (let s = 0; s <= segs; s++) {
          const f = s / segs;
          const jit = s === 0 ? 0 : (0.35 + f * 0.35);
          pts.push(new THREE.Vector3(
            Math.cos(ang) * Math.cos(elev) * maxLen * f + (Math.random() - 0.5) * jit,
            0.55 + Math.sin(elev) * maxLen * f * 0.7 + (Math.random() - 0.5) * jit,
            Math.sin(ang) * Math.cos(elev) * maxLen * f + (Math.random() - 0.5) * jit
          ));
        }
        const arcGeo = new THREE.BufferGeometry().setFromPoints(pts);
        const arcMat = new THREE.LineBasicMaterial({
          color: i % 3 === 0 ? 0xffffff : (i % 2 === 0 ? 0x22d3ee : 0xa5b4fc),
          transparent: true,
          opacity: 0.98,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false
        });
        const arcLine = new THREE.Line(arcGeo, arcMat);
        arcLine.position.copy(pos);
        this.scene.add(arcLine);
        this.blastFx.push({
          kind: 'plasmaArc',
          mesh: arcLine,
          disposeGeo: true,
          age: 0,
          maxLife: 0.42 + Math.random() * 0.16,
          baseOpacity: 0.98
        });
      }
      // Tilted electromagnetic containment plasma torus rings
      for (let r = 0; r < 2; r++) {
        const tMat = new THREE.MeshBasicMaterial({
          color: r === 0 ? 0x67e8f9 : 0x818cf8,
          transparent: true,
          opacity: 0.92,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false
        });
        const torus = new THREE.Mesh(this._plasmaTorusGeo, tMat);
        torus.position.copy(pos).setY(pos.y + 0.65);
        torus.rotation.set(r === 0 ? 0.55 : -0.65, r * 1.1, r === 0 ? 0.35 : -0.45);
        torus.scale.setScalar(0.6);
        this.scene.add(torus);
        this.blastFx.push({
          kind: 'plasmaRing',
          mesh: torus,
          age: 0,
          maxLife: 0.50 + r * 0.10,
          maxScale: (8.8 - r * 1.6) * (0.65 + 0.35 * power),
          spinRate: r === 0 ? 6.5 : -7.5,
          baseOpacity: 0.92
        });
      }
      // Fast blinding white-cyan ionized core flash
      const pCoreMat = new THREE.MeshBasicMaterial({
        color: 0xe0ffff,
        transparent: true,
        opacity: 0.98,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      });
      const pCore = new THREE.Mesh(this._explosionGeo, pCoreMat);
      pCore.position.copy(pos).setY(pos.y + 0.55);
      pCore.scale.setScalar(0.6);
      this.scene.add(pCore);
      this.explosions.push({ mesh: pCore, age: 0, maxLife: 0.22, maxRadius: 4.0 * (0.65 + 0.35 * power) });
    } else {
      // === REALISTIC FUEL-AIR FIRE DETONATION ===
      // Layered scorching flame tongues (bright white-gold core + deep orange combustion)
      if (this.particles?.emitFlames) {
        this.particles.emitFlames(pos, Math.round(16 * power), 5.4 * power, {
          colorHex: 0xffc145,
          scaleStart: 0.78,
          scaleEnd: 4.1 * (0.65 + 0.35 * power),
          upMin: 2.4,
          upMax: 7.8,
          maxLife: 0.52
        });
        this.particles.emitFlames(pos, Math.round(12 * power), 6.2 * power, {
          colorHex: 0xff4500,
          scaleStart: 0.92,
          scaleEnd: 4.8 * (0.65 + 0.35 * power),
          upMin: 3.0,
          upMax: 9.2,
          maxLife: 0.60
        });
      }
      // Churning fireball cooling quickly into dense dark soot
      this.particles?.emit(pos, 0xff6b1a, Math.round(28 * power), 9.6 * power, {
        scaleStart: 0.95,
        scaleEnd: 5.5 * (0.65 + 0.35 * power),
        upMin: 2.4,
        upMax: 8.6,
        gravity: 2.6,
        maxLife: 1.05 * (0.7 + 0.3 * power),
        yOffset: 0.45,
        posJitter: 0.95,
        opacity: 0.94,
        endColorHex: 0x18181b
      });
      // Rising heavy black mushroom smoke column
      this.particles?.emit(pos, 0x18181b, Math.round(24 * power), 5.6 * power, {
        scaleStart: 1.25,
        scaleEnd: 7.4 * (0.65 + 0.35 * power),
        upMin: 3.2,
        upMax: 8.4,
        gravity: -1.1,
        maxLife: 2.55 * (0.7 + 0.3 * power),
        yOffset: 0.80,
        posJitter: 1.15,
        opacity: 0.86,
        endColorHex: 0x334155
      });
      // Rapid blinding ignition core flash (short-lived so it flashes instead of looking like a plastic ball)
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xfff8dc,
        transparent: true,
        opacity: 0.98,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      });
      const coreMesh = new THREE.Mesh(this._explosionGeo, coreMat);
      coreMesh.position.copy(pos).setY(pos.y + 0.50);
      coreMesh.scale.setScalar(0.75);
      this.scene.add(coreMesh);
      this.explosions.push({ mesh: coreMesh, age: 0, maxLife: 0.16, maxRadius: 4.4 * (0.65 + 0.35 * power) });

      const flashMat = new THREE.MeshBasicMaterial({
        color: 0xff6200,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      });
      const flash = new THREE.Mesh(this._explosionGeo, flashMat);
      flash.position.copy(pos).setY(pos.y + 0.55);
      flash.scale.setScalar(0.9);
      this.scene.add(flash);
      this.explosions.push({ mesh: flash, age: 0, maxLife: 0.26, maxRadius: 6.4 * (0.65 + 0.35 * power) });
    }

    // 3. Tumbling 3D shrapnel / ice crystal / ionized shards with ground bounce
    const debrisPalette = isCryo
      ? [0xffffff, 0xe0f2fe, 0x7dd3fc, 0x38bdf8]
      : isEnergy
        ? [0x0f172a, 0x1e293b, 0x22d3ee, 0xa5f3fc]
        : [0x18181b, 0x334155, 0x78350f, 0xff7714, 0xfacc15];
    this.particles?.spawnDebris(pos, Math.round(28 * power), 16.0 * (0.65 + 0.35 * power), debrisPalette, {
      upMin: 5.8,
      upMax: 15.8 * (0.65 + 0.35 * power),
      scaleMin: 0.85,
      scaleMax: 1.90
    });

    // 4. Dual expanding supersonic shockwave + ground pressure/frost/EMP rings
    const ringColor = isCryo ? 0xbae6fd : (isEnergy ? 0x22d3ee : 0xffb347);
    const ringMat = new THREE.MeshBasicMaterial({
      color: ringColor,
      transparent: true,
      opacity: isCarHit ? 0.82 : 0.54,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false
    });
    const ring = new THREE.Mesh(this._shockwaveGeo, ringMat);
    ring.position.copy(pos).setY(pos.y + 0.12);
    ring.scale.setScalar(1.0);
    this.scene.add(ring);
    this.shockwaves.push({
      mesh: ring,
      age: 0,
      maxLife: isCarHit ? 0.62 : 0.42,
      maxScale: (isCarHit ? 13.5 : 7.0),
      baseOpacity: ringMat.opacity
    });

    const dustRingMat = new THREE.MeshBasicMaterial({
      color: isCryo ? 0xe0f2fe : (isEnergy ? 0x818cf8 : 0x78716c),
      transparent: true,
      opacity: isCarHit ? 0.58 : 0.38,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const dustRing = new THREE.Mesh(this._shockwaveGeo, dustRingMat);
    dustRing.position.copy(pos).setY(pos.y + 0.09);
    dustRing.scale.setScalar(1.2);
    this.scene.add(dustRing);
    this.shockwaves.push({
      mesh: dustRing,
      age: 0,
      maxLife: isCarHit ? 0.88 : 0.55,
      maxScale: (isCarHit ? 16.0 : 8.2),
      baseOpacity: dustRingMat.opacity
    });

    if (this._onExplosion) this._onExplosion(pos, isCarHit ? 1.4 : 0.68);
    if (this.audio?.playExplosion) this.audio.playExplosion(def.id);
  }

  update({ dt, playerCar, playerPhysics, aiCars, track, trackProgress, onPickupBanner = null, onHitBanner = null, onExplosion = null }) {
    this._onExplosion = onExplosion;
    if (this._warnedFullTimer > 0) this._warnedFullTimer = Math.max(0, this._warnedFullTimer - dt);

    // Step player equipped weapon animations & post-fire cleanup
    this._stepWeaponAnimation(this.equipped, dt, playerCar, () => {
      this.equipped = null;
      if (onHitBanner) onHitBanner('AMMO EMPTY — GRAB ANOTHER ? BOX', 1.6);
    });

    // Step bot weapons & AI firing logic (skip remote human players — they fire over socket)
    for (const ai of aiCars) {
      const bw = this.aiWeapons.get(ai.id);
      if (!bw) continue;
      this._stepWeaponAnimation(bw, dt, ai.car, () => {
        this.aiWeapons.delete(ai.id);
      });
      if (ai.isRemote) continue;
      if (bw.ammo > 0 && bw.cooldown <= 0 && !this._isRacerDowned(ai)) {
        const afx = Math.sin(ai.yaw);
        const afz = Math.cos(ai.yaw);
        let bestPos = null;
        let bestTargetId = null;
        let bestDist = 48;

        // Check player car as valid bot target
        this._toTarget.set(
          playerPhysics.position.x - ai.position.x,
          playerPhysics.position.y - ai.position.y,
          playerPhysics.position.z - ai.position.z
        );
        const pDist = this._toTarget.length();
        if (pDist > 7 && pDist < bestDist && !(playerPhysics.frozenTimer > 0)) {
          const pHoriz = Math.hypot(this._toTarget.x, this._toTarget.z) || 1;
          const align = (this._toTarget.x * afx + this._toTarget.z * afz) / pHoriz;
          if (align > 0.965) {
            bestDist = pDist;
            bestPos = playerPhysics.position;
            bestTargetId = this._mp.enabled ? this._mp.localPlayerId : 'player';
          }
        }

        // Also check other active rival cars ahead
        for (const other of aiCars) {
          if (other === ai || other.destroyed || other.frozen || other.finished) continue;
          this._toTarget.set(
            other.position.x - ai.position.x,
            other.position.y - ai.position.y,
            other.position.z - ai.position.z
          );
          const d = this._toTarget.length();
          if (d > 7 && d < bestDist) {
            const hLen = Math.hypot(this._toTarget.x, this._toTarget.z) || 1;
            const align = (this._toTarget.x * afx + this._toTarget.z * afz) / hLen;
            if (align > 0.965) {
              bestDist = d;
              bestPos = other.position;
              bestTargetId = other.id;
            }
          }
        }

        if (bestPos) {
          this._fireBotWeapon(ai, bw, bestPos, bestDist, bestTargetId);
        }
      }
    }

    // 1. Update & check pickups for the 3 once-per-map ? lootboxes (no respawn!)
    const px = playerPhysics.position.x;
    const py = playerPhysics.position.y;
    const pz = playerPhysics.position.z;
    for (const lb of this.lootboxes) {
      if (lb.active) {
        lb.phase += dt * 3.1;
        lb.meshGroup.rotation.y += dt * 2.1;
        lb.meshGroup.position.y = 0.52 + Math.sin(lb.phase) * 0.20;

        // Player pickup: only 1 weapon allowed at a time! If holding one, leave box on map
        const d2 = (px - lb.pos.x) ** 2 + (pz - lb.pos.z) ** 2;
        if (d2 < 2.65 * 2.65 && Math.abs(py - lb.pos.y) < 3.2) {
          if (this.equipped) {
            if (this._warnedFullTimer <= 0 && onPickupBanner) {
              this._warnedFullTimer = 2.0;
              onPickupBanner('ALREADY ARMED! FIRE CURRENT WEAPON FIRST', 1.4);
            }
          } else {
            // Single-use box: permanently gone for this race once picked up!
            lb.active = false;
            lb.container.visible = false;

            const picked = this._equipRandomWeapon(playerCar);
            if (this._mp.enabled && this._mp.onLootboxClaim) {
              this._mp.onLootboxClaim(lb.zoneIdx, this._mp.localPlayerId, picked.id);
            }
            if (this.audio?.playPickup) this.audio.playPickup();
            this.particles?.emit(lb.pos, 0xfacc15, 16, 4.8, {
              scaleStart: 0.25,
              scaleEnd: 0.95,
              upMin: 1.5,
              upMax: 5.0,
              gravity: 8,
              maxLife: 0.65,
              yOffset: 0.8,
              opacity: 0.95
            });
            if (onPickupBanner) {
              onPickupBanner(`${picked.name} EQUIPPED! [F / CLICK TO FIRE]`, 2.4);
            }
          }
        }
      }

      // AI bots (locally simulated only, never remote players) also grab weapons
      for (const ai of aiCars) {
        if (ai.isRemote || ai.destroyed || ai.frozen || ai.finished) continue;
        if (this.aiWeapons.has(ai.id) || lb.claimedByAi.has(ai.id)) continue;
        const ad2 = (ai.position.x - lb.pos.x) ** 2 + (ai.position.z - lb.pos.z) ** 2;
        if (ad2 < 3.4 * 3.4 && Math.abs(ai.position.y - lb.pos.y) < 3.5) {
          lb.claimedByAi.add(ai.id);
          const seedNum = typeof ai.id === 'number' ? ai.id : parseInt(String(ai.id).replace(/\D/g, ''), 10) || 1;
          const aiDef = WEAPON_DEFS[(seedNum + lb.zoneIdx) % WEAPON_DEFS.length];
          const bwState = this._buildWeaponState(aiDef, ai.car, seedNum + lb.zoneIdx);
          this.aiWeapons.set(ai.id, bwState);
          if (this._mp.enabled && this._mp.onLootboxClaim) {
            this._mp.onLootboxClaim(lb.zoneIdx, ai.id, aiDef.id);
          }
        }
      }
    }

    // 2. Step projectiles & detect AI car hits / wall impacts
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.age += dt;
      if (p.age >= p.maxLife) {
        this.scene.remove(p.mesh);
        this.projectiles.splice(i, 1);
        continue;
      }

      this._tmpPrevPos.copy(p.pos);
      this._tmpStep.copy(p.vel).multiplyScalar(dt);
      const stepDist = this._tmpStep.length();
      p.pos.add(this._tmpStep);
      p.traveled += stepDist;
      p.mesh.position.copy(p.pos);
      if (p.def.id === 'snowball') {
        p.mesh.rotation.x += dt * 14;
        p.mesh.rotation.y += dt * 9;
      } else if (p.def.id === 'rocket') {
        p.mesh.rotation.z += dt * 12;
        const flame = p.mesh.getObjectByName?.('rocketFlame');
        if (flame) {
          const fl = 0.85 + Math.sin(p.age * 55) * 0.28;
          flame.scale.set(1, fl, 1);
        }
      }

      // Continuous multi-point smoke/thruster wake so projectile motion looks real & visceral
      if (p.def.id === 'rocket') {
        this._tmpMidPos.copy(this._tmpPrevPos).lerp(p.pos, 0.5);
        // Thick pale-grey rocket exhaust smoke ribbon
        this.particles?.emit(this._tmpMidPos, Math.random() < 0.5 ? 0xcbd5e1 : 0x64748b, 1, 1.3, {
          scaleStart: 0.24,
          scaleEnd: 0.92,
          upMin: 0.25,
          upMax: 0.95,
          maxLife: 0.52,
          yOffset: 0,
          posJitter: 0.06,
          opacity: 0.72
        });
        // Hot orange thruster flame spark at missile tail
        this.particles?.emit(p.pos, 0xff7a1a, 1, 0.9, {
          scaleStart: 0.20,
          scaleEnd: 0.42,
          upMin: 0.05,
          upMax: 0.25,
          maxLife: 0.16,
          yOffset: 0,
          posJitter: 0.03,
          opacity: 0.92
        });
      } else if (p.def.id === 'snowball') {
        this._tmpMidPos.copy(this._tmpPrevPos).lerp(p.pos, 0.5);
        this.particles?.emit(this._tmpMidPos, 0xe0f2fe, 1, 1.4, {
          scaleStart: 0.18,
          scaleEnd: 0.58,
          upMin: 0.15,
          upMax: 0.55,
          maxLife: 0.36,
          yOffset: 0,
          posJitter: 0.06,
          opacity: 0.76
        });
      }

      // Check Player hit (for locally-simulated AI bot projectiles only; remote player hits are delivered via weapon_hit)
      const hr2 = p.def.hitRadius * p.def.hitRadius;
      const myOwnerId = this._mp.enabled ? this._mp.localPlayerId : 'player';
      if (!p.isRemoteProj && p.ownerId !== myOwnerId) {
        const pdx = p.pos.x - playerPhysics.position.x;
        const pdy = p.pos.y - (playerPhysics.position.y + 0.75);
        const pdz = p.pos.z - playerPhysics.position.z;
        if (pdx * pdx + pdy * pdy + pdz * pdz <= hr2) {
          if (playerPhysics.applyWeaponHit) {
            playerPhysics.applyWeaponHit(p.vel.x, p.vel.z, p.def.id);
          }
          if (p.def.id === 'snowball' && playerCar?.setFrozen) {
            playerCar.setFrozen(true);
            if (onHitBanner) onHitBanner(`FROZEN BY ${p.ownerName.toUpperCase()}!`, 2.0);
          } else {
            if (playerCar?.setWrecked) {
              playerCar.setWrecked(true, this.particles, p.vel, playerPhysics.position.y);
            }
            if (onHitBanner) {
              onHitBanner(`HIT BY ${p.ownerName.toUpperCase()}!`, 2.0);
            }
          }
          this._spawnExplosion(playerPhysics.position, p.def, true);
          this.scene.remove(p.mesh);
          this.projectiles.splice(i, 1);
          continue;
        }
      }

      // Check rival AI / remote cars (excluding the shooter itself)
      let hitCar = null;
      for (const ai of aiCars) {
        if (ai.id === p.ownerId || ai.destroyed || ai.finished) continue;
        const dx = p.pos.x - ai.position.x;
        const dy = p.pos.y - (ai.position.y + 0.75);
        const dz = p.pos.z - ai.position.z;
        if (dx * dx + dy * dy + dz * dz <= hr2) {
          hitCar = ai;
          break;
        }
      }

      if (hitCar) {
        if (!p.isRemoteProj) {
          let hitOk = false;
          if (p.def.id === 'snowball' && hitCar.freeze) {
            hitOk = hitCar.freeze(3.0);
            this._spawnExplosion(hitCar.position, p.def, true);
            if (hitOk) {
              if (p.ownerId === myOwnerId) this.kills++;
              if (this._mp.enabled && hitCar.isRemote && this._mp.onWeaponHit) {
                this._mp.onWeaponHit({
                  shooterId: p.ownerId,
                  targetId: hitCar.id,
                  weaponId: p.def.id,
                  dirX: p.vel.x,
                  dirZ: p.vel.z
                });
              }
              if (onHitBanner) onHitBanner(`${hitCar.name.toUpperCase()} FROZEN!`, 2.0);
            }
          } else {
            hitOk = hitCar.destroy(p.vel.x, p.vel.z, p.def.id, this.particles);
            if (hitOk && hitCar.car?.setWrecked) {
              hitCar.car.setWrecked(true, this.particles, p.vel, hitCar.position.y);
            }
            this._spawnExplosion(hitCar.position, p.def, true);
            // Point-blank blast wave also blasts the player if they detonate right next to their own car
            const dPlayer = hitCar.position.distanceTo(playerPhysics.position);
            if (dPlayer < 4.5 && playerPhysics.applyWeaponHit) {
              playerPhysics.applyWeaponHit(playerPhysics.position.x - hitCar.position.x, playerPhysics.position.z - hitCar.position.z, p.def.id);
              if (playerCar?.setWrecked) {
                playerCar.setWrecked(true, this.particles, playerPhysics.velocity, playerPhysics.position.y);
              }
            }
            if (hitOk) {
              if (p.ownerId === myOwnerId) this.kills++;
              if (this._mp.enabled && hitCar.isRemote && this._mp.onWeaponHit) {
                this._mp.onWeaponHit({
                  shooterId: p.ownerId,
                  targetId: hitCar.id,
                  weaponId: p.def.id,
                  dirX: p.vel.x,
                  dirZ: p.vel.z
                });
              }
              if (onHitBanner) onHitBanner(`${hitCar.name.toUpperCase()} DESTROYED!`, 2.0);
            }
          }
        } else {
          // Remote visual projectile reached a car cleanly: play visual impact only
          this._spawnExplosion(hitCar.position, p.def, true);
        }
        this.scene.remove(p.mesh);
        this.projectiles.splice(i, 1);
        continue;
      }

      // Check wall/ground collision after clearing launcher barrel
      if (p.traveled > 1.8 && track?.probeWall) {
        this._tmpDir.copy(p.vel).normalize();
        const wHit = track.probeWall(p.pos, this._tmpDir, stepDist + 0.45);
        if (wHit) {
          this._spawnExplosion(wHit.point, p.def, false);
          if (p.def.id !== 'snowball' && wHit.point.distanceTo(playerPhysics.position) < 4.8 && playerPhysics.applyWeaponHit) {
            playerPhysics.applyWeaponHit(playerPhysics.position.x - wHit.point.x, playerPhysics.position.z - wHit.point.z, p.def.id);
            if (playerCar?.setWrecked) {
              playerCar.setWrecked(true, this.particles, playerPhysics.velocity, playerPhysics.position.y);
            }
          }
          this.scene.remove(p.mesh);
          this.projectiles.splice(i, 1);
        }
      }
    }

    // 3. Emit engine fire, sparks, & wind-trailing hood smoke from wrecked/damaged AI cars, or frosty mist when frozen
    for (const ai of aiCars) {
      if (ai.car?.setDamage && Math.abs((ai.damage || 0) - (ai._lastVisDmg || 0)) >= 0.03) {
        ai._lastVisDmg = ai.damage || 0;
        ai.car.setDamage(ai.damage || 0, this.particles, ai.velocity, ai.position.y);
      }
      const windX = -Math.sin(ai.yaw) * (ai.speed || 0) * 0.25;
      const windZ = -Math.cos(ai.yaw) * (ai.speed || 0) * 0.25;
      if (ai.destroyed && Math.random() < 0.78) {
        const emitPt = ai.car?.getHoodWorldPos ? ai.car.getHoodWorldPos(this._tmpMidPos) : ai.position;
        this.particles?.emit(emitPt, 0x1e242c, 1, 2.0, {
          scaleStart: 0.42,
          scaleEnd: 1.9,
          upMin: 1.5,
          upMax: 3.8,
          maxLife: 1.0,
          yOffset: 0.08,
          posJitter: 0.32,
          opacity: 0.84,
          baseVelX: windX,
          baseVelZ: windZ
        });
        if (Math.random() < 0.55) {
          this.particles?.emitFlames?.(emitPt, 1, 1.3, {
            colorHex: Math.random() < 0.5 ? 0xff621a : 0xffa62b,
            scaleStart: 0.28,
            scaleEnd: 0.92,
            upMin: 1.8,
            upMax: 3.8,
            maxLife: 0.30,
            baseVelX: windX * 0.5,
            baseVelZ: windZ * 0.5
          });
        }
        if (Math.random() < 0.28) {
          this.particles?.emitSparks?.(emitPt, 2, 6.5, {
            upMin: 2.2,
            upMax: 5.5,
            yOffset: 0.05,
            groundY: Math.max(0.03, ai.position.y + 0.03),
            baseVelX: windX,
            baseVelZ: windZ
          });
        }
      } else if (!ai.destroyed && ai.damage >= 0.32 && Math.random() < 0.38) {
        const emitPt = ai.car?.getHoodWorldPos ? ai.car.getHoodWorldPos(this._tmpMidPos) : ai.position;
        const col = ai.damage >= 0.65 ? 0x2d343e : 0xdbe4ee;
        this.particles?.emit(emitPt, col, 1, 1.4, {
          scaleStart: 0.24,
          scaleEnd: 1.25,
          upMin: 0.9,
          upMax: 2.4,
          maxLife: 0.72,
          yOffset: 0.05,
          posJitter: 0.24,
          opacity: ai.damage >= 0.65 ? 0.74 : 0.58,
          baseVelX: windX,
          baseVelZ: windZ
        });
      } else if (ai.frozen && Math.random() < 0.55) {
        this.particles?.emit(ai.position, Math.random() < 0.4 ? 0xbae6fd : 0xe0f2fe, 1, 1.3, {
          scaleStart: 0.25,
          scaleEnd: 1.15,
          upMin: 0.6,
          upMax: 1.8,
          maxLife: 0.65,
          yOffset: 0.55,
          posJitter: 0.55,
          opacity: 0.78
        });
      }
    }

    // 3b. Shoot-out and fade active dual-layer energy plasma beams (anchored to moving car barrel)
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const b = this.beams[i];
      b.age += dt;
      const frac = b.age / b.maxLife;
      if (frac >= 1) {
        this.scene.remove(b.mesh);
        b.outerMat?.dispose?.();
        b.coreMat?.dispose?.();
        this.beams.splice(i, 1);
        continue;
      }
      if (b.ownerCar?.getWeaponMuzzleWorldPos && b.dir) {
        b.ownerCar.getWeaponMuzzleWorldPos(this._tmpOrigin);
        this._tmpOrigin.addScaledVector(b.dir, 0.28);
        b.mesh.position.copy(this._tmpOrigin);
        this._beamEnd.copy(this._tmpOrigin).addScaledVector(b.dir, b.targetLength || 54);
        b.mesh.lookAt(this._beamEnd);
      }
      const shootFrac = Math.min(1, b.age / 0.07);
      b.mesh.scale.z = THREE.MathUtils.lerp(2.0, b.targetLength || 54, shootFrac);
      const fade = 1 - Math.pow(frac, 1.3);
      if (b.outerMat) b.outerMat.opacity = fade * 0.85;
      if (b.coreMat) b.coreMat.opacity = fade * 0.98;
      const pulse = 1.25 - frac * 0.7 + Math.sin(b.age * 62) * 0.14;
      b.mesh.scale.x = Math.max(0.2, pulse);
      b.mesh.scale.y = Math.max(0.2, pulse);
    }

    // 4. Animate expanding explosion flash spheres
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.age += dt;
      const frac = ex.age / ex.maxLife;
      if (frac >= 1) {
        this.scene.remove(ex.mesh);
        ex.mesh.material.dispose();
        this.explosions.splice(i, 1);
        continue;
      }
      const radius = THREE.MathUtils.lerp(0.6, ex.maxRadius, Math.pow(frac, 0.55));
      ex.mesh.scale.setScalar(radius);
      ex.mesh.material.opacity = (1 - frac) * 0.82;
    }

    // 5. Animate expanding ground concussion blast rings
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.age += dt;
      const frac = sw.age / sw.maxLife;
      if (frac >= 1) {
        this.scene.remove(sw.mesh);
        sw.mesh.material?.dispose?.();
        this.shockwaves.splice(i, 1);
        continue;
      }
      const sc = THREE.MathUtils.lerp(0.8, sw.maxScale, Math.pow(frac, 0.45));
      sw.mesh.scale.setScalar(sc);
      if (sw.mesh.material) {
        sw.mesh.material.opacity = (1 - frac) * (sw.baseOpacity ?? 0.65);
      }
    }

    // 6. Animate elemental 3D Ice Spikes, Lightning Plasma Arcs & EMP Torus Rings
    for (let i = this.blastFx.length - 1; i >= 0; i--) {
      const fx = this.blastFx[i];
      fx.age += dt;
      const frac = fx.age / fx.maxLife;
      if (frac >= 1) {
        this.scene.remove(fx.mesh);
        if (fx.disposeGeo) fx.mesh.geometry?.dispose?.();
        fx.mesh.material?.dispose?.();
        this.blastFx.splice(i, 1);
        continue;
      }
      if (fx.kind === 'iceSpike') {
        const erupt = Math.min(1, frac / 0.16);
        const shrink = frac > 0.58 ? 1 - (frac - 0.58) / 0.42 : 1;
        fx.mesh.position.x += fx.velX * dt * (1 - frac * 0.6);
        fx.mesh.position.z += fx.velZ * dt * (1 - frac * 0.6);
        fx.mesh.scale.set(fx.targetW * (0.4 + 0.6 * erupt) * shrink, fx.targetH * erupt * shrink, fx.targetW * (0.4 + 0.6 * erupt) * shrink);
        fx.mesh.material.opacity = fx.baseOpacity * (1 - Math.pow(frac, 2.0));
      } else if (fx.kind === 'plasmaArc') {
        const jitterS = 0.88 + Math.random() * 0.28;
        fx.mesh.scale.setScalar((0.6 + Math.min(0.6, frac * 1.8)) * jitterS);
        fx.mesh.rotation.y += dt * (i % 2 === 0 ? 4.5 : -4.5);
        fx.mesh.material.opacity = fx.baseOpacity * (1 - frac) * (0.65 + Math.random() * 0.35);
      } else if (fx.kind === 'plasmaRing') {
        const sc = THREE.MathUtils.lerp(0.6, fx.maxScale, Math.pow(frac, 0.48));
        fx.mesh.scale.setScalar(sc);
        fx.mesh.rotation.z += fx.spinRate * dt;
        fx.mesh.material.opacity = fx.baseOpacity * Math.pow(1 - frac, 1.3);
      }
    }
  }
}
