import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { decimateGeometry } from './GeometryOptimizer.js';

export const WEAPON_DEFS = [
  {
    id: 'rocket',
    name: 'ROCKET LAUNCHER',
    icon: '🚀',
    file: '/ultrakill_rocket_launcher_remake_fixed_fan_art.glb',
    targetLength: 1.25,
    rotY: 0,
    stripNodes: ['Circle.012', 'Circle.013', 'Circle.002', 'Circle012', 'Circle013', 'Circle002'],
    alignFrontBarrel: true,
    ammo: 1,
    cooldown: 0.45,
    clearDelay: 1.38,
    projSpeed: 54,
    hitRadius: 4.1,
    colorHex: 0xff5a1f,
    trailColor: 0xff9a3c
  },
  {
    id: 'snowball',
    name: 'SNOWBALL CANNON',
    icon: '❄️',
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
    hitRadius: 3.9,
    colorHex: 0x38bdf8,
    trailColor: 0xe0f2fe
  },
  {
    id: 'energy',
    name: 'ENERGY BLASTER',
    icon: '⚡',
    file: '/energy_gun.glb',
    targetLength: 1.05,
    rotY: Math.PI,
    skipBoundsPrefix: 'Plane',
    hideBeamPrefix: 'Plane',
    alignFrontBarrel: false,
    ammo: 1,
    cooldown: 0.30,
    clearDelay: 1.60,
    projSpeed: 120,
    hitRadius: 3.6,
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
    const dstArr = new srcAttr.array.constructor(vCount * itemSize);
    for (let i = 0; i < vCount; i++) {
      const ov = oldIndices[i];
      for (let c = 0; c < itemSize; c++) {
        dstArr[i * itemSize + c] = srcAttr.array[ov * itemSize + c];
      }
    }
    out.setAttribute(attrName, new THREE.BufferAttribute(dstArr, itemSize, srcAttr.normalized));
  }
  out.setIndex(newIndices);
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

function optimizeObjectForRuntime(root, { maxTexSize = 512, simplifyMaterials = false, decimateCell = 0.028 } = {}) {
  const resizedTexCache = new Map();
  const hasDomCanvas = typeof document !== 'undefined' && typeof document.createElement === 'function';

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
    if (!obj.isSkinnedMesh && decimateCell > 0) {
      const tris = obj.geometry.index
        ? obj.geometry.index.count / 3
        : obj.geometry.attributes.position.count / 3;
      if (tris > 450) {
        obj.geometry = decimateGeometry(obj.geometry, decimateCell);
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

  optimizeObjectForRuntime(root, {
    maxTexSize: opts.maxTexSize ?? 512,
    simplifyMaterials: Boolean(opts.simplifyMaterials),
    decimateCell: decimateTargetCell > 0 ? decimateTargetCell / scale : 0
  });

  wrapper.add(root);
  wrapper.updateMatrixWorld(true);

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
      snowball: new THREE.SphereGeometry(0.28, 12, 10),
      energy: new THREE.SphereGeometry(0.22, 10, 8)
    };
    this._projGeos.rocket.rotateX(Math.PI / 2);
    this._projMats = {
      snowball: new THREE.MeshBasicMaterial({ color: 0xe0f2fe, toneMapped: false }),
      energy: new THREE.MeshBasicMaterial({ color: 0x22d3ee, toneMapped: false })
    };
    this._explosionGeo = new THREE.SphereGeometry(1, 14, 10);
    this._beamGeo = new THREE.CylinderGeometry(0.14, 0.20, 1, 10, 1, true);
    this._beamGeo.rotateX(Math.PI / 2);
    this._beamGeo.translate(0, 0, 0.5);
  }

  preloadAssets(renderer = null, camera = null, canLoadHeavyFn = null) {
    if (this._preloadStarted) return;
    this._preloadStarted = true;
    const loader = new GLTFLoader();

    const compileWarmup = (obj) => {
      if (!renderer || !camera || !obj) return;
      try {
        const tmp = new THREE.Scene();
        tmp.add(obj);
        renderer.compile(tmp, camera);
        tmp.remove(obj);
      } catch {
        // Ignore in headless/test contexts
      }
    };

    const loadGltf = (url) =>
      new Promise((resolve, reject) => {
        loader.load(url, resolve, undefined, reject);
      });

    // Load sequentially (smallest first) & pause heavy 71MB energy_gun during active racing so zero lag!
    (async () => {
      try {
        const boxGltf = await loadGltf(LOOTBOX_FILE);
        const { group } = normalizeSceneToGroup(boxGltf.scene, 1.25, 0, 0.032, {
          maxTexSize: 256,
          simplifyMaterials: true
        });
        compileWarmup(group);
        this.lootboxTemplate = group;
        this._refreshActiveLootboxModels();
      } catch {}

      const orderedDefs = [...WEAPON_DEFS].sort((a, b) => (a.id === 'energy' ? 1 : b.id === 'energy' ? -1 : 0));
      for (const def of orderedDefs) {
        if (def.id === 'energy' && typeof canLoadHeavyFn === 'function') {
          while (!canLoadHeavyFn()) {
            await new Promise((r) => setTimeout(r, 400));
          }
        } else {
          await new Promise((r) => setTimeout(r, 120));
        }
        try {
          const gltf = await loadGltf(def.file);
          if (def.id === 'rocket') {
            if (!this.rocketProjTemplate) this.rocketProjTemplate = buildRocketProjectileTemplate(gltf.scene);
            if (!this.holoRingTemplate) this.holoRingTemplate = buildHoloRingTemplate(gltf.scene);
          }
          const norm = normalizeSceneToGroup(gltf.scene, def.targetLength, def.rotY, 0.032, {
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
          this.weaponTemplates.set(def.id, norm);
        } catch {}
      }
    })();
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

  clearProjectiles() {
    for (const p of this.projectiles) {
      this.scene.remove(p.mesh);
    }
    this.projectiles = [];
    for (const b of this.beams) {
      this.scene.remove(b.mesh);
      b.mesh.material.dispose();
    }
    this.beams = [];
    for (const ex of this.explosions) {
      this.scene.remove(ex.mesh);
      ex.mesh.material.dispose();
    }
    this.explosions = [];
    for (const sw of this.shockwaves) {
      this.scene.remove(sw.mesh);
    }
    this.shockwaves = [];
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

  _launchShot({ stateObj, ownerId, ownerName, ownerCar, origin, dir, forwardSpeed, bestTargetDist }) {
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

    if (ownerCar?.triggerWeaponRecoil) ownerCar.triggerWeaponRecoil();
    if (this.audio?.playWeaponFire) this.audio.playWeaponFire(def.id);

    this.particles?.emit(origin, def.colorHex, 8, 3.6, {
      scaleStart: 0.28,
      scaleEnd: 0.92,
      maxLife: 0.26,
      yOffset: 0,
      posJitter: 0.08,
      opacity: 0.94
    });

    if (def.id === 'energy') {
      const beamLen = bestTargetDist ? Math.min(55, bestTargetDist + 2) : 52;
      this._spawnLaserBeam(origin, dir, beamLen, 0x22d3ee);
    }

    let projMesh;
    if (def.id === 'rocket') {
      projMesh = (this.rocketProjTemplate || buildRocketProjectileTemplate(null)).clone(true);
    } else {
      const mat = this._projMats[def.id] || this._projMats.energy;
      projMesh = new THREE.Mesh(this._projGeos[def.id] || this._projGeos.snowball, mat);
      if (def.id === 'energy') projMesh.visible = false;
    }
    projMesh.position.copy(origin);
    projMesh.lookAt(origin.x + dir.x * 5, origin.y + dir.y * 5, origin.z + dir.z * 5);
    this.scene.add(projMesh);

    const totalSpeed = def.projSpeed + Math.max(0, forwardSpeed) * 0.65;
    this.projectiles.push({
      def,
      ownerId,
      ownerName,
      mesh: projMesh,
      pos: origin.clone(),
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
      if (st.def.id === 'rocket' && !st.fireAnimPlaying && st.group) {
        st.group.rotation.x = Math.sin(st.animAge * 3.5) * 0.025;
      }
    } else if (st.group) {
      if (st.fireAnimPlaying) {
        const kick = Math.sin(Math.min(1, st.animAge * 4.5) * Math.PI);
        st.group.rotation.x = -kick * 0.24;
        st.group.position.z = -kick * 0.14;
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

  _spawnLaserBeam(origin, dir, length = 54, colorHex = 0x22d3ee) {
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false
    });
    const mesh = new THREE.Mesh(this._beamGeo, mat);
    mesh.position.copy(origin);
    this._beamEnd.copy(origin).addScaledVector(dir, length);
    mesh.lookAt(this._beamEnd);
    mesh.scale.set(1.15, 1.15, 2.0);
    this.scene.add(mesh);
    this.beams.push({ mesh, targetLength: length, age: 0, maxLife: 0.62 });
  }

  firePlayerWeapon({ playerCar, playerPhysics, aiCars }) {
    if (!this.equipped || this.equipped.ammo <= 0 || this.equipped.cooldown > 0) return false;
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
    this._launchShot({
      stateObj: this.equipped,
      ownerId: 'player',
      ownerName: 'PLAYER',
      ownerCar: playerCar,
      origin: this._tmpOrigin,
      dir: this._tmpDir,
      forwardSpeed: carFwdSpeed,
      bestTargetDist: bestAi ? bestScore : 0
    });
    return true;
  }

  _fireBotWeapon(ai, bw, targetPos, targetDist) {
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

    this._launchShot({
      stateObj: bw,
      ownerId: ai.id,
      ownerName: ai.name,
      ownerCar: ai.car,
      origin: this._tmpOrigin,
      dir: this._tmpDir,
      forwardSpeed: ai.speed || 0,
      bestTargetDist: targetDist
    });
  }

  _spawnExplosion(pos, def, isCarHit = true) {
    const count = isCarHit ? 22 : 10;
    this.particles?.emit(pos, def.colorHex, count, isCarHit ? 7.5 : 4.2, {
      scaleStart: 0.45,
      scaleEnd: isCarHit ? 2.4 : 1.3,
      upMin: 1.5,
      upMax: isCarHit ? 6.2 : 3.2,
      gravity: 6.5,
      maxLife: isCarHit ? 0.75 : 0.45,
      yOffset: 0.2,
      posJitter: 0.55,
      opacity: 0.92
    });
    if (isCarHit) {
      this.particles?.emit(pos, def.trailColor, 14, 5.5, {
        scaleStart: 0.35,
        scaleEnd: 2.1,
        upMin: 1.0,
        upMax: 4.5,
        maxLife: 0.85,
        yOffset: 0.35,
        posJitter: 0.6,
        opacity: 0.75
      });
    }

    const flashMat = new THREE.MeshBasicMaterial({
      color: def.colorHex,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false
    });
    const flash = new THREE.Mesh(this._explosionGeo, flashMat);
    flash.position.copy(pos);
    flash.scale.setScalar(0.5);
    this.scene.add(flash);
    this.explosions.push({
      mesh: flash,
      age: 0,
      maxLife: isCarHit ? 0.38 : 0.24,
      maxRadius: isCarHit ? 4.4 : 2.1
    });

    // Expanding glowing cyan Holo Shockwave Ring (Circle012_holo_freeze_0) on Rocket impact!
    if (isCarHit && def.id === 'rocket') {
      const holo = (this.holoRingTemplate || buildHoloRingTemplate(null)).clone(true);
      holo.position.copy(pos).setY(pos.y + 0.9);
      holo.rotation.set(Math.PI * 0.36, 0, Math.random() * 0.4 - 0.2);
      holo.scale.setScalar(1.2);
      this.scene.add(holo);
      this.shockwaves.push({ mesh: holo, age: 0, maxLife: 0.65, maxScale: 6.8 });
    }
    if (this.audio?.playExplosion) this.audio.playExplosion(def.id);
  }

  update({ dt, playerCar, playerPhysics, aiCars, track, trackProgress, onPickupBanner = null, onHitBanner = null }) {
    if (this._warnedFullTimer > 0) this._warnedFullTimer = Math.max(0, this._warnedFullTimer - dt);

    // Step player equipped weapon animations & post-fire cleanup
    this._stepWeaponAnimation(this.equipped, dt, playerCar, () => {
      this.equipped = null;
      if (onHitBanner) onHitBanner('AMMO EMPTY — GRAB ANOTHER ? BOX', 1.6);
    });

    // Step bot weapons & AI firing logic
    for (const ai of aiCars) {
      const bw = this.aiWeapons.get(ai.id);
      if (!bw) continue;
      this._stepWeaponAnimation(bw, dt, ai.car, () => {
        this.aiWeapons.delete(ai.id);
      });
      if (bw.ammo > 0 && bw.cooldown <= 0 && !ai.destroyed && !ai.frozen && !ai.finished) {
        const afx = Math.sin(ai.yaw);
        const afz = Math.cos(ai.yaw);
        let bestPos = null;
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
          }
        }

        // Also check other active AI cars ahead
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
            }
          }
        }

        if (bestPos) {
          this._fireBotWeapon(ai, bw, bestPos, bestDist);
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
              onPickupBanner(`${picked.icon} ${picked.name} EQUIPPED! [F / CLICK TO FIRE]`, 2.4);
            }
          }
        }
      }

      // AI bots also grab a weapon when passing a box zone they haven't claimed yet
      for (const ai of aiCars) {
        if (ai.destroyed || ai.frozen || ai.finished) continue;
        if (this.aiWeapons.has(ai.id) || lb.claimedByAi.has(ai.id)) continue;
        const ad2 = (ai.position.x - lb.pos.x) ** 2 + (ai.position.z - lb.pos.z) ** 2;
        if (ad2 < 3.4 * 3.4 && Math.abs(ai.position.y - lb.pos.y) < 3.5) {
          lb.claimedByAi.add(ai.id);
          const aiDef = WEAPON_DEFS[(ai.id + lb.zoneIdx) % WEAPON_DEFS.length];
          const bwState = this._buildWeaponState(aiDef, ai.car, ai.id + lb.zoneIdx);
          this.aiWeapons.set(ai.id, bwState);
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

      // Continuous multi-point smoke/thruster wake so projectile motion is vivid
      if (p.def.id !== 'energy') {
        this._tmpMidPos.copy(this._tmpPrevPos).lerp(p.pos, 0.5);
        const trailScaleStart = p.def.id === 'rocket' ? 0.24 : 0.16;
        const trailScaleEnd = p.def.id === 'rocket' ? 0.72 : 0.44;
        this.particles?.emit(this._tmpMidPos, p.def.trailColor, 1, 1.4, {
          scaleStart: trailScaleStart,
          scaleEnd: trailScaleEnd,
          upMin: 0.15,
          upMax: 0.65,
          maxLife: 0.34,
          yOffset: 0,
          posJitter: 0.05,
          opacity: 0.82
        });
        this.particles?.emit(p.pos, p.def.colorHex, 1, 1.0, {
          scaleStart: trailScaleStart * 0.85,
          scaleEnd: trailScaleEnd * 0.65,
          upMin: 0.05,
          upMax: 0.35,
          maxLife: 0.22,
          yOffset: 0,
          posJitter: 0.04,
          opacity: 0.86
        });
      }

      // Check Player hit (for projectiles fired by AI bots)
      const hr2 = p.def.hitRadius * p.def.hitRadius;
      if (p.ownerId !== 'player') {
        const pdx = p.pos.x - playerPhysics.position.x;
        const pdy = p.pos.y - (playerPhysics.position.y + 0.75);
        const pdz = p.pos.z - playerPhysics.position.z;
        if (pdx * pdx + pdy * pdy + pdz * pdz <= hr2) {
          if (playerPhysics.applyWeaponHit) {
            playerPhysics.applyWeaponHit(p.vel.x, p.vel.z, p.def.id);
          }
          if (p.def.id === 'snowball' && playerCar?.setFrozen) {
            playerCar.setFrozen(true);
            if (onHitBanner) onHitBanner(`❄️ FROZEN BY ${p.ownerName.toUpperCase()}!`, 2.0);
          } else if (onHitBanner) {
            onHitBanner(`💥 HIT BY ${p.ownerName.toUpperCase()}!`, 2.0);
          }
          this._spawnExplosion(playerPhysics.position, p.def, true);
          this.scene.remove(p.mesh);
          this.projectiles.splice(i, 1);
          continue;
        }
      }

      // Check rival AI cars (excluding the shooter itself)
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
        let hitOk = false;
        if (p.def.id === 'snowball' && hitCar.freeze) {
          hitOk = hitCar.freeze(4.5);
          this._spawnExplosion(hitCar.position, p.def, true);
          if (hitOk) {
            if (p.ownerId === 'player') this.kills++;
            if (onHitBanner) onHitBanner(`❄️ ${hitCar.name.toUpperCase()} FROZEN!`, 2.0);
          }
        } else {
          hitOk = hitCar.destroy(p.vel.x, p.vel.z, p.def.id);
          this._spawnExplosion(hitCar.position, p.def, true);
          if (hitOk) {
            if (p.ownerId === 'player') this.kills++;
            if (onHitBanner) onHitBanner(`💥 ${hitCar.name.toUpperCase()} DESTROYED!`, 2.0);
          }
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
          this.scene.remove(p.mesh);
          this.projectiles.splice(i, 1);
        }
      }
    }

    // 3. Emit burning wreck smoke OR frosty ice mist from hit AI cars
    for (const ai of aiCars) {
      if (ai.destroyed && Math.random() < 0.6) {
        this.particles?.emit(ai.position, Math.random() < 0.35 ? 0xff5a1f : 0x1e293b, 1, 1.8, {
          scaleStart: 0.3,
          scaleEnd: 1.45,
          upMin: 1.2,
          upMax: 3.0,
          maxLife: 0.7,
          yOffset: 0.4 + ai.airHeight,
          posJitter: 0.4,
          opacity: 0.78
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

    // 3b. Shoot-out and fade active energy laser beams
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const b = this.beams[i];
      b.age += dt;
      const frac = b.age / b.maxLife;
      if (frac >= 1) {
        this.scene.remove(b.mesh);
        b.mesh.material.dispose();
        this.beams.splice(i, 1);
        continue;
      }
      // Rapid forward laser shoot-out over first 0.09s, then pulse & fade
      const shootFrac = Math.min(1, b.age / 0.09);
      b.mesh.scale.z = THREE.MathUtils.lerp(2.0, b.targetLength || 52, shootFrac);
      b.mesh.material.opacity = (1 - Math.pow(frac, 1.35)) * 0.94;
      const pulse = 1.15 - frac * 0.6 + Math.sin(b.age * 55) * 0.12;
      b.mesh.scale.x = Math.max(0.25, pulse);
      b.mesh.scale.y = Math.max(0.25, pulse);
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
      ex.mesh.material.opacity = (1 - frac) * 0.78;
    }

    // 5. Animate expanding rocket holo shockwave rings
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.age += dt;
      const frac = sw.age / sw.maxLife;
      if (frac >= 1) {
        this.scene.remove(sw.mesh);
        this.shockwaves.splice(i, 1);
        continue;
      }
      const sc = THREE.MathUtils.lerp(1.2, sw.maxScale, Math.pow(frac, 0.45));
      sw.mesh.scale.setScalar(sc);
      sw.mesh.rotation.z += dt * 3.8;
      sw.mesh.traverse((o) => {
        if (o.isMesh && o.material) o.material.opacity = (1 - frac) * 0.92;
      });
    }
  }
}
