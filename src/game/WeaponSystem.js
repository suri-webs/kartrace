import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { decimateGeometry, mergeIndexedGeometries } from './GeometryOptimizer.js';
import { WORLD_KIND } from './TrackLoader.js';
import { parseGlbFromCache } from './AssetCache.js';

export const WEAPON_DEFS = [
  {
    id: 'rocket',
    name: 'ROCKET LAUNCHER',
    iconImg: '',
    file: '/ultrakill_rocket_launcher_remake_fixed_fan_art.glb',
    targetLength: 0.86,
    rotY: 0,
    evalPoseTime: 0,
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
    targetLength: 0.86,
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
    targetLength: 0.68,
    rotY: Math.PI,
    evalPoseTime: 6.35,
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

const _bakePos = new THREE.Vector3();
const _bakeNorm = new THREE.Vector3();
const _bakeNormTip = new THREE.Vector3();
const _bakeNormMat = new THREE.Matrix3();

function unpackCleanFloat32Geometry(srcGeo, relMat = null, skinnedMesh = null) {
  const posAttr = srcGeo?.attributes?.position;
  if (!posAttr) return null;
  const count = posAttr.count;
  const normAttr = srcGeo.attributes?.normal || null;
  const uvAttr = srcGeo.attributes?.uv || null;

  const outPos = new Float32Array(count * 3);
  const outNorm = normAttr ? new Float32Array(count * 3) : null;
  const outUv = uvAttr ? new Float32Array(count * 2) : null;
  const hasSkin = Boolean(skinnedMesh?.isSkinnedMesh && skinnedMesh.skeleton);

  if (!hasSkin && relMat) {
    _bakeNormMat.getNormalMatrix(relMat);
  }

  for (let i = 0; i < count; i++) {
    const p3 = i * 3;
    _bakePos.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
    if (outNorm && normAttr) {
      _bakeNorm.set(normAttr.getX(i), normAttr.getY(i), normAttr.getZ(i));
    }

    if (hasSkin) {
      if (outNorm && normAttr) {
        _bakeNormTip.copy(_bakePos).addScaledVector(_bakeNorm, 0.02);
        skinnedMesh.applyBoneTransform(i, _bakeNormTip);
        if (relMat) _bakeNormTip.applyMatrix4(relMat);
      }
      skinnedMesh.applyBoneTransform(i, _bakePos);
      if (relMat) _bakePos.applyMatrix4(relMat);
      if (outNorm && normAttr) {
        _bakeNorm.subVectors(_bakeNormTip, _bakePos);
        const lsq = _bakeNorm.lengthSq();
        if (lsq > 1e-14) _bakeNorm.multiplyScalar(1 / Math.sqrt(lsq));
        else _bakeNorm.set(0, 1, 0);
      }
    } else if (relMat) {
      _bakePos.applyMatrix4(relMat);
      if (outNorm && normAttr) _bakeNorm.applyMatrix3(_bakeNormMat).normalize();
    } else if (outNorm && normAttr) {
      _bakeNorm.normalize();
    }

    outPos[p3] = _bakePos.x;
    outPos[p3 + 1] = _bakePos.y;
    outPos[p3 + 2] = _bakePos.z;
    if (outNorm) {
      outNorm[p3] = _bakeNorm.x;
      outNorm[p3 + 1] = _bakeNorm.y;
      outNorm[p3 + 2] = _bakeNorm.z;
    }
    if (outUv && uvAttr) {
      const u2 = i * 2;
      outUv[u2] = uvAttr.getX(i);
      outUv[u2 + 1] = uvAttr.getY(i);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(outPos, 3, false));
  if (outNorm) out.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3, false));
  else out.computeVertexNormals();
  if (outUv) out.setAttribute('uv', new THREE.BufferAttribute(outUv, 2, false));

  if (srcGeo.index) {
    const idxAttr = srcGeo.index;
    const IndexArray = count < 65535 ? Uint16Array : Uint32Array;
    const idxArr = new IndexArray(idxAttr.count);
    for (let k = 0; k < idxAttr.count; k++) idxArr[k] = idxAttr.getX(k);
    out.setIndex(new THREE.BufferAttribute(idxArr, 1, false));
  }
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

function mergeStaticSubtreesByMaterial(root, animations = null, skipPrefix = null, evalPoseTime = null) {
  if (!root) return;

  // Evaluate any keyframed combat pose or skeleton bind pose ONCE at load time so zero Mixer/SkinnedMesh runs in-race
  if (Array.isArray(animations) && animations.length > 0 && evalPoseTime !== null) {
    const tmpMixer = new THREE.AnimationMixer(root);
    const act = tmpMixer.clipAction(animations[0]);
    act.play();
    tmpMixer.setTime(evalPoseTime);
    root.updateMatrixWorld(true);
    tmpMixer.stopAllAction();
  } else {
    root.updateMatrixWorld(true);
  }

  root.traverse((o) => {
    if (o.isSkinnedMesh && o.skeleton) {
      o.skeleton.update();
    }
  });

  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const relMat = new THREE.Matrix4();
  const byMat = new Map();
  const sourceMeshes = [];

  root.traverse((ch) => {
    if (!ch.isMesh || !ch.geometry?.attributes?.position) return;
    if (skipPrefix && ch.name && ch.name.startsWith(skipPrefix)) {
      sourceMeshes.push({ mesh: ch, skip: true });
      return;
    }
    const mat = Array.isArray(ch.material) ? null : ch.material;
    if (!mat) return;
    let list = byMat.get(mat);
    if (!list) {
      list = [];
      byMat.set(mat, list);
    }
    list.push(ch);
    sourceMeshes.push({ mesh: ch, skip: false });
  });

  const bakedChildren = [];
  for (const [mat, meshes] of byMat) {
    const bakedParts = [];
    for (const m of meshes) {
      relMat.multiplyMatrices(rootInv, m.matrixWorld);
      const cleanGeo = unpackCleanFloat32Geometry(m.geometry, relMat, m.isSkinnedMesh ? m : null);
      if (cleanGeo) bakedParts.push(cleanGeo);
    }
    if (!bakedParts.length) continue;
    const finalGeo = bakedParts.length === 1 ? bakedParts[0] : mergeIndexedGeometries(bakedParts);
    if (bakedParts.length > 1) {
      for (const p of bakedParts) {
        if (p !== finalGeo) p.dispose?.();
      }
    }
    if (finalGeo) {
      const staticMesh = new THREE.Mesh(finalGeo, mat);
      staticMesh.name = meshes[0].name || 'baked_weapon_part';
      staticMesh.castShadow = false;
      staticMesh.receiveShadow = false;
      staticMesh.frustumCulled = false;
      bakedChildren.push(staticMesh);
    }
  }

  for (const entry of sourceMeshes) {
    if (entry.skip) {
      // Unpack skipped node (hidden beam) too so no Int16 InterleavedBufferAttribute remains anywhere
      relMat.multiplyMatrices(rootInv, entry.mesh.matrixWorld);
      const cleanSkip = unpackCleanFloat32Geometry(entry.mesh.geometry, relMat, null);
      if (cleanSkip) {
        const sm = new THREE.Mesh(cleanSkip, entry.mesh.material);
        sm.name = entry.mesh.name;
        sm.visible = false;
        sm.frustumCulled = false;
        bakedChildren.push(sm);
      }
    }
  }

  // Replace entire skeleton/wrapper hierarchy with flat baked static Float32 meshes
  while (root.children.length > 0) {
    root.remove(root.children[0]);
  }
  for (const child of bakedChildren) {
    root.add(child);
  }
}

export function normalizeSceneToGroup(sceneObj, targetLength, rotY = 0, decimateTargetCell = 0.028, opts = {}) {
  const wrapper = new THREE.Group();
  const root = opts.animations?.length ? SkeletonUtils.clone(sceneObj) : sceneObj.clone(true);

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

  mergeStaticSubtreesByMaterial(root, opts.animations, opts.hideBeamPrefix || opts.skipBoundsPrefix, opts.evalPoseTime ?? null);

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
  // Baked static Float32 weapon group needs zero per-frame SkeletonUtils or AnimationMixer updates
  return { group: wrapper, muzzleOffset, animations: [] };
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
    const cleanProjGeo = unpackCleanFloat32Geometry(srcNode.geometry);
    const r = new THREE.Mesh(cleanProjGeo || srcNode.geometry, srcNode.material);
    r.name = srcNode.name;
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
    const cleanRingGeo = unpackCleanFloat32Geometry(srcNode.geometry);
    const ring = new THREE.Mesh(cleanRingGeo || srcNode.geometry, srcNode.material);
    ring.name = srcNode.name;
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
  const boxMat = new THREE.MeshLambertMaterial({ color: 0xfacc15, emissive: 0xffd564, emissiveIntensity: 0.35 });
  boxMat.userData.isLootboxGlowMat = true;
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(1.15, 1.15, 1.15),
    boxMat
  );
  box.position.y = 0.58;
  const trimMat = new THREE.MeshLambertMaterial({ color: 0xf97316, emissive: 0xff8a24, emissiveIntensity: 0.25 });
  trimMat.userData.isLootboxGlowMat = true;
  const trim = new THREE.Mesh(
    new THREE.BoxGeometry(1.22, 0.22, 1.22),
    trimMat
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

let sharedBoxAuraTex = null;
function getBoxAuraTexture() {
  if (sharedBoxAuraTex) return sharedBoxAuraTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 31);
  grad.addColorStop(0, 'rgba(255, 246, 178, 0.72)');
  grad.addColorStop(0.32, 'rgba(255, 214, 78, 0.42)');
  grad.addColorStop(0.68, 'rgba(251, 146, 20, 0.14)');
  grad.addColorStop(1, 'rgba(250, 204, 21, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  sharedBoxAuraTex = new THREE.CanvasTexture(c);
  sharedBoxAuraTex.colorSpace = THREE.SRGBColorSpace;
  return sharedBoxAuraTex;
}

export class WeaponSystem {
  constructor({ scene, particles, audio }) {
    this.scene = scene;
    this.particles = particles;
    this.audio = audio;

    this.lootboxTemplate = null;
    this._lootboxGlowMats = [];
    this.isNightMode = false;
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
    this._tmpFlashPos = new THREE.Vector3();
    this._tmpVentPos = new THREE.Vector3();
    this._tmpSpawnPos = new THREE.Vector3();
    this._tmpRemoteVel = new THREE.Vector3();
    this._hitNormal = new THREE.Vector3();
    this._waterHitPos = new THREE.Vector3();
    this._upVec = new THREE.Vector3(0, 1, 0);
    this._downVec = new THREE.Vector3(0, -1, 0);
    this._gravLookPt = new THREE.Vector3();
    this._track = null;
    this._trackProgress = null;
    this._rocketSmokeOpts = {
      scaleStart: 0.24,
      scaleEnd: 0.92,
      upMin: 0.25,
      upMax: 0.95,
      maxLife: 0.52,
      yOffset: 0,
      posJitter: 0.06,
      opacity: 0.72
    };
    this._rocketFlameOpts = {
      scaleStart: 0.20,
      scaleEnd: 0.42,
      upMin: 0.05,
      upMax: 0.25,
      maxLife: 0.16,
      yOffset: 0,
      posJitter: 0.03,
      opacity: 0.92
    };
    this._snowTrailOpts = {
      scaleStart: 0.18,
      scaleEnd: 0.58,
      upMin: 0.15,
      upMax: 0.55,
      maxLife: 0.36,
      yOffset: 0,
      posJitter: 0.06,
      opacity: 0.76
    };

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

    // Preallocated 3D hold-to-aim sight beam + target ground lock ring (hidden until F is held)
    this._aimBeamMat = new THREE.MeshBasicMaterial({
      color: 0xa6ff24,
      transparent: true,
      opacity: 0.05,
      blending: THREE.NormalBlending,
      depthWrite: false,
      side: THREE.FrontSide,
      toneMapped: false
    });
    this._aimBeamMesh = new THREE.Mesh(this._beamCoreGeo, this._aimBeamMat);
    this._aimBeamMesh.visible = false;
    this._aimBeamMesh.frustumCulled = false;
    this.scene.add(this._aimBeamMesh);

    const aimRingGeo = new THREE.RingGeometry(1.32, 1.66, 28);
    aimRingGeo.rotateX(-Math.PI / 2);
    this._aimRingMat = new THREE.MeshBasicMaterial({
      color: 0xa6ff24,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false
    });
    this._aimRingMesh = new THREE.Mesh(aimRingGeo, this._aimRingMat);
    this._aimRingMesh.visible = false;
    this._aimRingMesh.frustumCulled = false;
    this.scene.add(this._aimRingMesh);

    this._aimWorldPt = new THREE.Vector3();
    this._aimScreenPt = new THREE.Vector3();
    this._aimRayDir = new THREE.Vector3();
    this._aimHomingDir = new THREE.Vector3();

    // Reusable VFX & projectile object pools (eliminates runtime shader compilation & GC spikes on hits/explosions)
    this._projMeshPools = { rocket: [], snowball: [], energy: [] };
    this._beamPool = [];
    this._explPool = [];
    this._swPool = [];
    this._iceSpikePool = [];
    this._plasmaArcPool = [];
    this._plasmaRingPool = [];
    this._initVfxPools();
    this.aimState = {
      active: false,
      age: 0,
      lockedTargetId: null,
      hasAimDir: false,
      aimDir: new THREE.Vector3(0, 0, 1),
      screenX: 0.5,
      screenY: 0.44,
      lockX: 0.5,
      lockY: 0.5,
      lockName: '',
      lockSlot: 0,
      lockDist: 0,
      weaponColor: '#a6ff24',
      candidates: Array.from({ length: 8 }, () => ({
        active: false,
        id: '',
        name: '',
        slot: 0,
        dist: 0,
        sx: 0,
        sy: 0,
        locked: false
      })),
      candidateCount: 0
    };
    this._primaryOwnerId = 'player';
    this.localWeapons = new Map();
    this.localKills = new Map();
    this._localWarnedTimers = new Map();
    this._localIdSet = new Set();
    this._activeLocals = [];
    this._defaultLocalSlot = {
      id: 'player',
      name: 'PLAYER',
      car: null,
      physics: null,
      finished: false,
      onBanner: null,
      onHit: null
    };
    this._onExplosion = null;
    this._mp = {
      enabled: false,
      localPlayerId: 'player',
      onLootboxClaim: null,
      onWeaponFire: null,
      onWeaponHit: null
    };
  }

  _resolveOwnerId(ownerId = null) {
    if (ownerId) return ownerId;
    return this._mp.enabled ? this._mp.localPlayerId : this._primaryOwnerId || 'player';
  }

  _isPrimaryId(id) {
    return (
      id === this._primaryOwnerId ||
      (this._mp.enabled && id === this._mp.localPlayerId) ||
      id === 'player' ||
      id === 'local_0'
    );
  }

  getLocalWeapon(ownerId = null) {
    const id = this._resolveOwnerId(ownerId);
    if (this.localWeapons.has(id)) return this.localWeapons.get(id);
    if (this._isPrimaryId(id)) return this.equipped;
    return null;
  }

  _setLocalWeapon(ownerId, stateObj) {
    const id = this._resolveOwnerId(ownerId);
    if (stateObj) {
      this.localWeapons.set(id, stateObj);
    } else {
      this.localWeapons.delete(id);
    }
    if (this._isPrimaryId(id)) {
      this.equipped = stateObj || null;
    }
  }

  getLocalKills(ownerId = null) {
    const id = this._resolveOwnerId(ownerId);
    return this.localKills.get(id) || (this._isPrimaryId(id) ? this.kills : 0);
  }

  _addKill(ownerId) {
    const id = this._resolveOwnerId(ownerId);
    const next = (this.localKills.get(id) || 0) + 1;
    this.localKills.set(id, next);
    if (this._isPrimaryId(id)) {
      this.kills = next;
    }
  }

  clearLocalWeapons() {
    this.equipped = null;
    this.localWeapons.clear();
  }

  setMultiplayerCallbacks(opts = null) {
    if (!opts || !opts.enabled) {
      this._mp.enabled = false;
      this._mp.localPlayerId = 'player';
      this._mp.onLootboxClaim = null;
      this._mp.onWeaponFire = null;
      this._mp.onWeaponHit = null;
      this._primaryOwnerId = 'player';
      return;
    }
    this._mp.enabled = true;
    this._mp.localPlayerId = opts.localPlayerId || 'player';
    this._primaryOwnerId = this._mp.localPlayerId;
    this._mp.onLootboxClaim = opts.onLootboxClaim || null;
    this._mp.onWeaponFire = opts.onWeaponFire || null;
    this._mp.onWeaponHit = opts.onWeaponHit || null;
    if (this.localWeapons.has(this._primaryOwnerId)) {
      this.equipped = this.localWeapons.get(this._primaryOwnerId);
    }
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

  _initVfxPools() {
    for (let i = 0; i < 8; i++) {
      const outerMat = new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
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
      group.visible = false;
      group.frustumCulled = false;
      this.scene.add(group);
      this._beamPool.push({ mesh: group, outerMat, coreMat });
    }

    for (let i = 0; i < 12; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      });
      const mesh = new THREE.Mesh(this._explosionGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      this._explPool.push(mesh);
    }

    for (let i = 0; i < 12; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffb347,
        transparent: true,
        opacity: 0.8,
        side: THREE.DoubleSide,
        depthWrite: false,
        toneMapped: false
      });
      const mesh = new THREE.Mesh(this._shockwaveGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      this._swPool.push(mesh);
    }

    for (let i = 0; i < 28; i++) {
      const mat = new THREE.MeshPhongMaterial({
        color: 0xe0f2fe,
        emissive: 0x0284c7,
        emissiveIntensity: 0.55,
        transparent: true,
        opacity: 0.9,
        shininess: 110,
        flatShading: true
      });
      const mesh = new THREE.Mesh(this._iceSpikeGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      this._iceSpikePool.push(mesh);
    }

    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x67e8f9,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      });
      const mesh = new THREE.Mesh(this._plasmaTorusGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      this._plasmaRingPool.push(mesh);
    }

    for (let i = 0; i < 16; i++) {
      const pts = [];
      const segs = 5;
      for (let s = 0; s <= segs; s++) {
        const f = s / segs;
        const jit = s === 0 ? 0 : 0.12 + f * 0.12;
        pts.push(new THREE.Vector3((Math.random() - 0.5) * jit, (Math.random() - 0.5) * jit, f));
      }
      const arcGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const arcMat = new THREE.LineBasicMaterial({
        color: i % 3 === 0 ? 0xffffff : i % 2 === 0 ? 0x22d3ee : 0xa5b4fc,
        transparent: true,
        opacity: 0.98,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      });
      const arcLine = new THREE.Line(arcGeo, arcMat);
      arcLine.visible = false;
      arcLine.frustumCulled = false;
      this.scene.add(arcLine);
      this._plasmaArcPool.push(arcLine);
    }
  }

  _acquireProjMesh(weaponId) {
    const key = weaponId === 'rocket' ? 'rocket' : weaponId === 'snowball' ? 'snowball' : 'energy';
    const pool = this._projMeshPools[key];
    while (pool.length > 0) {
      const candidate = pool.pop();
      if (key === 'rocket' && this.rocketProjTemplate && !candidate.userData.isRealRocket) {
        this.scene.remove(candidate);
        continue;
      }
      if (key === 'energy') candidate.scale.set(0.75, 0.75, 2.6);
      else candidate.scale.setScalar(1);
      candidate.visible = true;
      return candidate;
    }
    let mesh;
    if (key === 'rocket') {
      const hasReal = Boolean(this.rocketProjTemplate);
      mesh = (this.rocketProjTemplate || buildRocketProjectileTemplate(null)).clone(true);
      mesh.userData.isRealRocket = hasReal;
      mesh.userData.flameObj = mesh.getObjectByName?.('rocketFlame') || null;
    } else {
      const mat = this._projMats[key] || this._projMats.energy;
      mesh = new THREE.Mesh(this._projGeos[key] || this._projGeos.snowball, mat);
      if (key === 'energy') mesh.scale.set(0.75, 0.75, 2.6);
    }
    this.scene.add(mesh);
    return mesh;
  }

  _releaseProjMesh(p) {
    if (!p?.mesh) return;
    p.mesh.visible = false;
    const key = p.def?.id === 'rocket' ? 'rocket' : p.def?.id === 'snowball' ? 'snowball' : 'energy';
    this._projMeshPools[key]?.push(p.mesh);
  }

  _releaseBeam(b) {
    if (!b?.mesh) return;
    b.mesh.visible = false;
    if (b.fromPool) this._beamPool.push(b.poolEntry);
    else {
      this.scene.remove(b.mesh);
      b.outerMat?.dispose?.();
      b.coreMat?.dispose?.();
    }
  }

  _releaseExplosion(ex) {
    if (!ex?.mesh) return;
    ex.mesh.visible = false;
    if (ex.fromPool) this._explPool.push(ex.mesh);
    else {
      this.scene.remove(ex.mesh);
      ex.mesh.material?.dispose?.();
    }
  }

  _releaseShockwave(sw) {
    if (!sw?.mesh) return;
    sw.mesh.visible = false;
    if (sw.fromPool) this._swPool.push(sw.mesh);
    else {
      this.scene.remove(sw.mesh);
      sw.mesh.material?.dispose?.();
    }
  }

  _releaseBlastFx(fx) {
    if (!fx?.mesh) return;
    fx.mesh.visible = false;
    if (fx.fromPool) {
      if (fx.kind === 'iceSpike') this._iceSpikePool.push(fx.mesh);
      else if (fx.kind === 'plasmaArc') this._plasmaArcPool.push(fx.mesh);
      else if (fx.kind === 'plasmaRing') this._plasmaRingPool.push(fx.mesh);
    } else {
      this.scene.remove(fx.mesh);
      if (fx.disposeGeo) fx.mesh.geometry?.dispose?.();
      fx.mesh.material?.dispose?.();
    }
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
    const velVec = ownerVel ? this._tmpRemoteVel.set(ownerVel[0], ownerVel[1], ownerVel[2]) : null;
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

  warmUpShaders(renderer, camera, { deferred = false, asyncCompile = false } = {}) {
    if (!renderer || !camera || !this.scene) return null;
    const toggled = [];
    const dummyGroup = new THREE.Group();
    dummyGroup.position.set(0, -5000, 0);
    let addedAnything = false;

    const cleanup = () => {
      try {
        if (dummyGroup.parent) this.scene.remove(dummyGroup);
        for (const m of toggled) m.visible = false;
      } catch {
        // Ignore in non-WebGL test environments
      }
    };
    try {
      if (!this._poolsWarmed) {
        this._poolsWarmed = true;
        addedAnything = true;
        const showTemp = (m) => {
          if (m && !m.visible) {
            m.visible = true;
            toggled.push(m);
          }
        };
        showTemp(this._beamPool[0]?.mesh);
        showTemp(this._explPool[0]);
        showTemp(this._swPool[0]);
        showTemp(this._iceSpikePool[0]);
        showTemp(this._plasmaRingPool[0]);
        showTemp(this._plasmaArcPool[0]);

        const mSnow = new THREE.Mesh(this._projGeos.snowball, this._projMats.snowball);
        const mEner = new THREE.Mesh(this._projGeos.energy, this._projMats.energy);
        mSnow.frustumCulled = false;
        mEner.frustumCulled = false;
        dummyGroup.add(mSnow, mEner);
      }

      if (this.lootboxTemplate && !this._lootboxCompiled) {
        this._lootboxCompiled = true;
        addedAnything = true;
        dummyGroup.add(this.lootboxTemplate.clone(true));
      }
      for (const def of WEAPON_DEFS) {
        if (def._shaderCompiled) continue;
        const norm = this.weaponTemplates.get(def.id);
        if (norm?.group) {
          def._shaderCompiled = true;
          addedAnything = true;
          dummyGroup.add(norm.group.clone(true));
        }
      }

      if (!addedAnything) return null;
      this.scene.add(dummyGroup);
      if (deferred) return cleanup;
      if (asyncCompile && typeof renderer.compileAsync === 'function') {
        renderer.compileAsync(this.scene, camera).catch(() => { }).finally(cleanup);
        return null;
      }
      renderer.compile(this.scene, camera);
      cleanup();
    } catch {
      cleanup();
    }
    return null;
  }

  preloadAssets(renderer = null, camera = null) {
    if (this._preloadPromise) return this._preloadPromise;
    this._preloadStarted = true;
    if (!this._sharedLoader) {
      this._sharedLoader = new GLTFLoader();
      this._sharedLoader.setMeshoptDecoder(MeshoptDecoder);
    }
    const loader = this._sharedLoader;

    const loadGltf = (url) => parseGlbFromCache(loader, url);

    this._preloadPromise = (async () => {
      const boxTask = (async () => {
        try {
          const boxGltf = await loadGltf(LOOTBOX_FILE);
          const { group } = normalizeSceneToGroup(boxGltf.scene, 1.25, 0, 0, {
            maxTexSize: 256,
            simplifyMaterials: true
          });
          this._prepareLootboxMaterials(group);
          this.lootboxTemplate = group;
          this._refreshActiveLootboxModels();
        } catch { }
      })();

      let thumbStagger = 0;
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
            evalPoseTime: def.evalPoseTime ?? null,
            animations: gltf.animations || [],
            maxTexSize: def.id === 'energy' ? 256 : 384,
            simplifyMaterials: def.id === 'energy'
          });
          this.weaponTemplates.set(def.id, norm);
          this._upgradeFallbackWeapon(def);

          // Instant cached icon hit; otherwise stagger thumbnail capture to avoid simultaneous GPU readbacks
          let cachedIcon = null;
          try {
            cachedIcon = globalThis?.localStorage?.getItem?.(`kartrace_wthumb_v3_${def.id}`) || null;
          } catch { }
          if (cachedIcon) {
            def.iconImg = cachedIcon;
          } else if (renderer && typeof document !== 'undefined') {
            const delayMs = 140 + thumbStagger * 180;
            thumbStagger++;
            setTimeout(() => { this._renderWeaponThumbnail(def, norm, renderer); }, delayMs);
          }
        } catch { }
      });

      await Promise.all([boxTask, ...weaponTasks]);
    })();
    return this._preloadPromise;
  }

  _renderWeaponThumbnail(def, norm, renderer) {
    if (!renderer || typeof document === 'undefined' || !norm?.group) return;
    const size = 128;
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
      try {
        if (def.iconImg.length < 90000) {
          globalThis?.localStorage?.setItem?.(`kartrace_wthumb_v3_${def.id}`, def.iconImg);
        }
      } catch { }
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

  _prepareLootboxMaterials(group) {
    if (!group) return;
    group.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        // GLTF pbrMetallicRoughness without metallicFactor defaults to 1.0 metal, which crushes diffuse albedo once metalnessMap is simplified
        if (m.metalness !== undefined) m.metalness = 0.10;
        if (m.roughness !== undefined) m.roughness = 0.34;
        if (m.map && !m.emissiveMap) m.emissiveMap = m.map;
        if (m.emissive) m.emissive.setHex(0xffd564);
        m.userData.isLootboxGlowMat = true;
        if (!this._lootboxGlowMats.includes(m)) this._lootboxGlowMats.push(m);
        m.needsUpdate = true;
      }
    });
    this._syncLootboxNightGlow();
  }

  _syncLootboxNightGlow() {
    const isNight = Boolean(this.isNightMode);
    const emInt = isNight ? 1.05 : 0.24;
    for (const m of this._lootboxGlowMats) {
      if (m) m.emissiveIntensity = emInt;
    }
    for (const lb of this.lootboxes) {
      if (lb.meshGroup && !lb.hasRealModel) {
        lb.meshGroup.traverse((obj) => {
          if (obj.isMesh && obj.material?.userData?.isLootboxGlowMat) {
            obj.material.emissiveIntensity = isNight ? 1.15 : 0.32;
          }
        });
      }
      if (lb.halo) {
        lb.halo.scale.setScalar(isNight ? 1.18 : 1.0);
        if (lb.halo.material) lb.halo.material.opacity = isNight ? 0.96 : 0.78;
      }
      if (lb.auraSprite) {
        lb.auraSprite.visible = true;
        lb.auraSprite.scale.setScalar(isNight ? 2.55 : 1.65);
        if (lb.auraSprite.material) lb.auraSprite.material.opacity = isNight ? 0.62 : 0.18;
      }
    }
  }

  setNightMode(isNight) {
    this.isNightMode = Boolean(isNight);
    this._syncLootboxNightGlow();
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
    this._syncLootboxNightGlow();
  }

  _pickRandomLootSpot(track, trackProgress, zoneMin, zoneMax) {
    const isValidFn = track?.meta?.isValidSpawnPoint;
    let best = null;
    for (let attempt = 0; attempt < 8; attempt++) {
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
      best = { pos: new THREE.Vector3(x, y, z), zoneMin, zoneMax };
      if (!isValidFn || isValidFn(x, z)) return best;
    }
    return best;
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
      opacity: this.isNightMode ? 0.96 : 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const auraTex = getBoxAuraTexture();

    for (let i = 0; i < zones.length; i++) {
      const [zMin, zMax] = zones[i];
      const spot = this._pickRandomLootSpot(track, trackProgress, zMin, zMax);

      const container = new THREE.Group();
      container.position.copy(spot.pos);

      const halo = new THREE.Mesh(haloGeo, haloMat);
      halo.position.y = 0.08;
      halo.scale.setScalar(this.isNightMode ? 1.18 : 1.0);
      container.add(halo);

      const auraSprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: auraTex,
          color: 0xffe484,
          transparent: true,
          opacity: this.isNightMode ? 0.62 : 0.18,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        })
      );
      auraSprite.position.y = 1.15;
      auraSprite.scale.setScalar(this.isNightMode ? 2.55 : 1.65);
      container.add(auraSprite);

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
        halo,
        auraSprite,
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
    this._syncLootboxNightGlow();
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
    for (const p of this.projectiles) this._releaseProjMesh(p);
    this.projectiles = [];
    for (const b of this.beams) this._releaseBeam(b);
    this.beams = [];
    for (const ex of this.explosions) this._releaseExplosion(ex);
    this.explosions = [];
    for (const sw of this.shockwaves) this._releaseShockwave(sw);
    this.shockwaves = [];
    for (const fx of this.blastFx) this._releaseBlastFx(fx);
    this.blastFx = [];
  }

  _instantiateWeaponVisual(def, tmpl) {
    if (!tmpl) {
      const fb = createFallbackWeaponVisual(def);
      return { group: fb.group, muzzleOffset: fb.muzzleOffset, mixer: null, animAction: null, beamNodes: [] };
    }
    const group = tmpl.animations?.length ? SkeletonUtils.clone(tmpl.group) : tmpl.group.clone(true);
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

  clearAim(playerCar = null, keepMeshes = false) {
    if (!keepMeshes) {
      if (this._aimBeamMesh) this._aimBeamMesh.visible = false;
      if (this._aimRingMesh) this._aimRingMesh.visible = false;
    }
    this.aimState.active = false;
    this.aimState.age = 0;
    this.aimState.lockedTargetId = null;
    this.aimState.hasAimDir = false;
    this.aimState.candidateCount = 0;
    playerCar?.setWeaponAim?.(null);
  }

  updateAim({
    active = false,
    dt = 0.016,
    ownerId = null,
    playerCar,
    playerPhysics,
    aiCars = [],
    camera,
    track = null,
    aimNdcX = 0,
    aimNdcY = 0.06,
    pointerMoved = false,
    cycleOffset = 0
  } = {}) {
    if (track) this._track = track;
    const eq = this.getLocalWeapon(ownerId);
    if (!active || !camera || !playerPhysics || !eq || eq.ammo <= 0 || this._isRacerDowned(playerPhysics)) {
      this.clearAim(playerCar);
      return null;
    }

    const st = this.aimState;
    st.active = true;
    st.age += dt;
    const def = eq.def;
    st.weaponColor = def.id === 'rocket' ? '#ff6b2b' : def.id === 'snowball' ? '#38bdf8' : '#22d3ee';

    camera.updateMatrixWorld();
    const fx = Math.sin(playerPhysics.yaw);
    const fz = Math.cos(playerPhysics.yaw);
    const aspect = camera.aspect || 1.6;
    const curNdcX = pointerMoved ? aimNdcX : 0;
    const curNdcY = pointerMoved ? aimNdcY : 0.06;
    st.screenX = (curNdcX + 1) * 0.5;
    st.screenY = (1 - curNdcY) * 0.5;

    let bestAi = null;
    let bestScore = Infinity;
    let cCount = 0;
    const maxRange = 140;

    for (let i = 0; i < aiCars.length; i++) {
      const ai = aiCars[i];
      if (!ai || ai.destroyed || ai.finished) continue;
      this._toTarget.set(
        ai.position.x - playerPhysics.position.x,
        (ai.position.y + 0.85) - (playerPhysics.position.y + 0.85),
        ai.position.z - playerPhysics.position.z
      );
      const dist = this._toTarget.length();
      if (dist < 2.2 || dist > maxRange) continue;

      this._aimScreenPt.set(ai.position.x, ai.position.y + 0.92, ai.position.z).project(camera);
      const inFrontCam = this._aimScreenPt.z > -1 && this._aimScreenPt.z < 1.0;
      const onScreen = inFrontCam && Math.abs(this._aimScreenPt.x) <= 1.02 && Math.abs(this._aimScreenPt.y) <= 1.02;
      if (!onScreen) continue;

      const horizLen = Math.hypot(this._toTarget.x, this._toTarget.z) || 1;
      const align = (this._toTarget.x * fx + this._toTarget.z * fz) / horizLen;
      const cursorDist = Math.hypot((this._aimScreenPt.x - curNdcX) * aspect, this._aimScreenPt.y - curNdcY);

      if (cCount < st.candidates.length) {
        const slotObj = st.candidates[cCount++];
        slotObj.active = true;
        slotObj.id = ai.id;
        slotObj.name = ai.name || `RACER ${i + 1}`;
        slotObj.slot = Number(ai.gridSlot ?? i) || 0;
        slotObj.dist = Math.round(dist);
        slotObj.sx = (this._aimScreenPt.x + 1) * 0.5;
        slotObj.sy = (1 - this._aimScreenPt.y) * 0.5;
        slotObj.ndcX = this._aimScreenPt.x;
        slotObj.locked = false;
        slotObj._ai = ai;
      }

      if (pointerMoved) {
        // Screen-space cursor targeting with generous magnetic lock radius
        if (cursorDist <= 0.42) {
          const score = cursorDist + dist * 0.0008;
          if (score < bestScore) {
            bestScore = score;
            bestAi = ai;
          }
        }
      } else if (align > 0.45 || Math.abs(this._aimScreenPt.x) < 0.72) {
        const score = cursorDist * 0.75 + (1 - Math.max(-0.5, align)) * 0.55 + dist * 0.0022;
        if (score < bestScore) {
          bestScore = score;
          bestAi = ai;
        }
      }
    }
    st.candidateCount = cCount;

    // Keyboard [Tab] cycle overrides auto-pick across all currently visible rival targets
    if (!pointerMoved && cycleOffset > 0 && cCount > 0) {
      const pickedCand = st.candidates[cycleOffset % cCount];
      if (pickedCand?._ai) bestAi = pickedCand._ai;
    }

    st.lockedTargetId = bestAi ? bestAi.id : null;
    st.lockName = '';
    st.lockDist = 0;
    for (let i = 0; i < cCount; i++) {
      const cand = st.candidates[i];
      if (bestAi && cand.id === bestAi.id) {
        cand.locked = true;
        st.lockX = cand.sx;
        st.lockY = cand.sy;
        st.lockName = cand.name;
        st.lockSlot = cand.slot;
        st.lockDist = cand.dist;
      }
    }

    if (playerCar?.getWeaponMuzzleWorldPos) {
      playerCar.getWeaponMuzzleWorldPos(this._tmpOrigin);
    } else {
      this._tmpOrigin.copy(playerPhysics.position).setY(playerPhysics.position.y + 1.45);
    }

    if (bestAi) {
      if (!pointerMoved) {
        st.screenX = st.lockX;
        st.screenY = st.lockY;
      }
      this._aimWorldPt.set(bestAi.position.x, bestAi.position.y + 0.68, bestAi.position.z);
      this._tmpDir.subVectors(this._aimWorldPt, this._tmpOrigin).normalize();
      const beamDist = Math.min(maxRange, this._tmpOrigin.distanceTo(this._aimWorldPt));

      this._aimBeamMat.color.setHex(0xa6ff24);
      this._aimBeamMat.opacity = 0.07;
      this._aimBeamMesh.visible = true;
      this._aimBeamMesh.position.copy(this._tmpOrigin);
      this._aimBeamMesh.lookAt(this._aimWorldPt);
      this._aimBeamMesh.scale.set(0.60, 0.60, beamDist);

      this._aimRingMat.color.setHex(0xa6ff24);
      this._aimRingMat.opacity = 0.22 + Math.sin(st.age * 10) * 0.06;
      this._aimRingMesh.visible = true;
      this._aimRingMesh.position.set(bestAi.position.x, bestAi.position.y + 0.16, bestAi.position.z);
      const pulse = 1.0 + Math.sin(st.age * 8) * 0.12;
      this._aimRingMesh.scale.setScalar(pulse);
    } else {
      this._aimRayDir.set(curNdcX, curNdcY, 0.5).unproject(camera).sub(camera.position).normalize();
      const activeTrack = track || this._track;
      const minAimDist = Math.max(0.8, camera.position.distanceTo(this._tmpOrigin) - 0.35);
      const worldAimHit = activeTrack?.probeWorld
        ? activeTrack.probeWorld(camera.position, this._aimRayDir, 125, minAimDist)
        : null;
      if (worldAimHit) {
        this._aimWorldPt.copy(worldAimHit.point);
        this._aimRingMat.color.setHex(def.colorHex || 0xa6ff24);
        this._aimRingMat.opacity = 0.32 + Math.sin(st.age * 10) * 0.08;
        this._aimRingMesh.visible = true;
        this._aimRingMesh.position.copy(worldAimHit.point).addScaledVector(this._upVec, 0.14);
        this._aimRingMesh.scale.setScalar(0.55);
      } else {
        this._aimRingMesh.visible = false;
        const targetPlaneY = playerPhysics.position.y + 0.72;
        if (this._aimRayDir.y < -0.025) {
          const hitT = THREE.MathUtils.clamp((targetPlaneY - camera.position.y) / this._aimRayDir.y, 12, 85);
          this._aimWorldPt.copy(camera.position).addScaledVector(this._aimRayDir, hitT);
        } else {
          this._aimWorldPt.copy(camera.position).addScaledVector(this._aimRayDir, 58);
        }
      }
      this._tmpDir.subVectors(this._aimWorldPt, this._tmpOrigin).normalize();
      this._tmpDir.y = THREE.MathUtils.clamp(this._tmpDir.y, -0.42, 0.14);
      this._tmpDir.normalize();

      const aimDist = worldAimHit ? Math.min(85, this._tmpOrigin.distanceTo(this._aimWorldPt)) : 44;
      this._aimBeamMat.color.setHex(def.colorHex || 0xa6ff24);
      this._aimBeamMat.opacity = 0.04;
      this._aimBeamMesh.visible = true;
      this._aimBeamMesh.position.copy(this._tmpOrigin);
      this._beamEnd.copy(this._tmpOrigin).addScaledVector(this._tmpDir, aimDist);
      this._aimBeamMesh.lookAt(this._beamEnd);
      this._aimBeamMesh.scale.set(0.45, 0.45, aimDist);
    }

    st.aimDir.copy(this._tmpDir);
    st.hasAimDir = true;
    playerCar?.setWeaponAim?.(this._tmpDir, dt);
    return st;
  }

  resetSession(playerCar, track, trackProgress, aiCars = [], extraLocalCars = []) {
    this._track = track || null;
    this._trackProgress = trackProgress || null;
    this._ownerCar = playerCar || null;
    this._primaryOwnerId = 'player';
    this.clearAim(playerCar);
    this.clearProjectiles();
    this.equipped = null;
    this.localWeapons.clear();
    this.localKills.clear();
    this._localWarnedTimers.clear();
    this.kills = 0;
    this.pickupCount = 0;
    this._warnedFullTimer = 0;
    this.aiWeapons.clear();
    if (playerCar?.clearWeapon) playerCar.clearWeapon();
    for (const c of extraLocalCars) {
      if (c?.clearWeapon) c.clearWeapon();
    }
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

  _equipRandomWeapon(playerCar, ownerId = null) {
    const def = WEAPON_DEFS[this.pickupCount % WEAPON_DEFS.length];
    this.pickupCount++;
    const st = this._buildWeaponState(def, playerCar, this.pickupCount);
    st.cooldown = 0;
    this._setLocalWeapon(ownerId, st);
    return def;
  }

  _launchShot({ stateObj, ownerId, ownerName, ownerCar, origin, dir, forwardSpeed, ownerVel = null, bestTargetDist, isRemoteProj = false, targetRef = null }) {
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

    const ws = THREE.MathUtils.clamp(ownerCar?.weaponScale ?? 1, 0.68, 1.15);
    if (ownerCar?.triggerWeaponRecoil) {
      const kick = def.id === 'rocket' ? 0.28 : def.id === 'energy' ? 0.22 : 0.20;
      const climb = def.id === 'rocket' ? 0.20 : def.id === 'energy' ? 0.14 : 0.12;
      ownerCar.triggerWeaponRecoil(kick * (0.65 + 0.35 * ws), climb * (0.75 + 0.25 * ws));
    }
    if (this.audio?.playWeaponFire) this.audio.playWeaponFire(def.id);

    const vxBase = ownerVel ? ownerVel.x : dir.x * Math.max(0, forwardSpeed);
    const vzBase = ownerVel ? ownerVel.z : dir.z * Math.max(0, forwardSpeed);
    const flashOrigin = this._tmpFlashPos.copy(origin).addScaledVector(dir, 0.30 * ws);

    // Incandescent muzzle flash flame + forward sparks + propellant plume scaled to car weapon
    if (this.particles?.emitFlames && def.id !== 'snowball') {
      this.particles.emitFlames(flashOrigin, 4, 1.4, {
        colorHex: def.id === 'energy' ? 0x38bdf8 : 0xffb347,
        scaleStart: 0.38 * ws,
        scaleEnd: (def.id === 'rocket' ? 1.55 : 1.15) * ws,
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
      this.particles.emitSparks(flashOrigin, 6, 6.5, {
        colors: mSparks,
        upMin: 0.6,
        upMax: 3.4,
        posJitter: 0.14 * ws,
        baseVelX: vxBase * 0.96 + dir.x * 16.0,
        baseVelZ: vzBase * 0.96 + dir.z * 16.0
      });
    }
    this.particles?.emit(flashOrigin, def.id === 'rocket' ? 0xffe4b5 : def.colorHex, 8, 3.4, {
      scaleStart: 0.36 * ws,
      scaleEnd: 1.25 * ws,
      maxLife: 0.22,
      yOffset: 0,
      posJitter: 0.08 * ws,
      opacity: 0.96,
      baseVelX: vxBase * 0.95 + dir.x * 5.0,
      baseVelZ: vzBase * 0.95 + dir.z * 5.0
    });
    if (def.id === 'rocket') {
      const ventPos = this._tmpVentPos.copy(origin).addScaledVector(dir, -0.45 * ws);
      this.particles?.emit(ventPos, 0xcbd5e1, 6, 2.6, {
        scaleStart: 0.38 * ws,
        scaleEnd: 1.75 * ws,
        upMin: 0.5,
        upMax: 2.1,
        maxLife: 0.62,
        yOffset: 0,
        posJitter: 0.14 * ws,
        opacity: 0.72,
        baseVelX: vxBase * 0.76 - dir.x * 4.0,
        baseVelZ: vzBase * 0.76 - dir.z * 4.0
      });
    } else if (def.id === 'snowball') {
      this.particles?.emit(flashOrigin, 0xe0f2fe, 6, 2.8, {
        scaleStart: 0.28 * ws,
        scaleEnd: 1.15 * ws,
        upMin: 0.4,
        upMax: 1.8,
        maxLife: 0.40,
        yOffset: 0,
        posJitter: 0.12 * ws,
        opacity: 0.80,
        baseVelX: vxBase * 0.88 + dir.x * 4.5,
        baseVelZ: vzBase * 0.88 + dir.z * 4.5
      });
    }

    let instantWorldHit = null;
    if (def.id === 'energy') {
      const checkRange = bestTargetDist ? Math.min(140, bestTargetDist + 1.5) : 135;
      const wHit = this._track?.probeWorld ? this._track.probeWorld(origin, dir, checkRange, 0.4) : null;
      const blockedBeforeTarget = wHit && (!bestTargetDist || wHit.distance + 0.6 < bestTargetDist);
      const beamLen = blockedBeforeTarget ? wHit.distance : (bestTargetDist ? Math.min(140, bestTargetDist + 1.5) : 54);
      this._spawnLaserBeam(flashOrigin, dir, beamLen, 0x22d3ee, ownerCar);
      if (blockedBeforeTarget) {
        instantWorldHit = {
          point: wHit.point.clone(),
          normal: wHit.face?.normal ? wHit.face.normal.clone() : null,
          kind: wHit.kind
        };
      }
    }

    if (instantWorldHit) {
      this._spawnWorldImpact(instantWorldHit.point, instantWorldHit.normal, instantWorldHit.kind, def, dir);
    } else {
      const projMesh = this._acquireProjMesh(def.id);
      if (def.id === 'energy') {
        projMesh.scale.set(0.75 * ws, 0.75 * ws, 2.6 * ws);
      } else {
        projMesh.scale.setScalar(ws);
      }
      // Offset rocket slightly forward along barrel so its tail exhaust flame clears the roof mount
      const spawnLead = (def.id === 'rocket' ? 0.58 : 0.26) * ws;
      const spawnPos = this._tmpSpawnPos.copy(origin).addScaledVector(dir, spawnLead);
      projMesh.position.copy(spawnPos);
      projMesh.lookAt(spawnPos.x + dir.x * 5, spawnPos.y + dir.y * 5, spawnPos.z + dir.z * 5);

      const totalSpeed = def.projSpeed + Math.max(0, forwardSpeed) * 0.92;
      this.projectiles.push({
        def,
        ownerId,
        ownerName,
        isRemoteProj,
        targetRef,
        mesh: projMesh,
        flameObj: projMesh.userData?.flameObj || null,
        pos: spawnPos.clone(),
        vel: dir.clone().multiplyScalar(totalSpeed),
        age: 0,
        maxLife: 2.2,
        traveled: 0,
        _trailAccum: 0,
        _hintIdx: -1
      });
    }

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
          if (t >= 1) {
            st.fireAnimPlaying = false;
            st.group.rotation.x = 0;
          }
        } else {
          st.group.rotation.x = 0;
          st.group.position.y = 0;
          st.group.position.z = 0;
        }
      }
    } else if (st.group) {
      if (st.fireAnimPlaying) {
        const t = Math.min(1, st.animAge / 0.38);
        const kick = Math.sin(t * Math.PI) * (1 - t * 0.3);
        st.group.rotation.x = -kick * 0.28;
        st.group.position.z = -kick * 0.18;
        st.group.position.y = 0;
        if (t >= 1) {
          st.fireAnimPlaying = false;
          st.group.rotation.x = 0;
          st.group.position.z = 0;
        }
      } else {
        st.group.rotation.x = 0;
        st.group.position.y = 0;
        st.group.position.z = 0;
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
    let poolEntry = this._beamPool.pop() || null;
    let group, outerMat, coreMat;
    if (poolEntry) {
      group = poolEntry.mesh;
      outerMat = poolEntry.outerMat;
      coreMat = poolEntry.coreMat;
      outerMat.color.setHex(colorHex);
      outerMat.opacity = 0.85;
      coreMat.opacity = 0.98;
      group.visible = true;
    } else {
      outerMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false
      });
      coreMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.98,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false
      });
      group = new THREE.Group();
      group.add(new THREE.Mesh(this._beamGeo, outerMat), new THREE.Mesh(this._beamCoreGeo, coreMat));
      this.scene.add(group);
    }
    const beamWidthScale = THREE.MathUtils.clamp(ownerCar?.weaponScale ?? 1, 0.68, 1.15);
    group.position.copy(origin);
    this._beamEnd.copy(origin).addScaledVector(dir, length);
    group.lookAt(this._beamEnd);
    group.scale.set(1.25 * beamWidthScale, 1.25 * beamWidthScale, 2.0);
    this.beams.push({
      mesh: group,
      outerMat,
      coreMat,
      poolEntry,
      fromPool: Boolean(poolEntry),
      ownerCar,
      beamWidthScale,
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
      (racer.ejectedTimer || 0) > 0 ||
      (racer.frozenTimer || 0) > 0 ||
      Math.abs(racer.flipRoll || 0) > 0.85 ||
      Math.abs(racer.flipPitch || 0) > 0.85
    );
  }

  firePlayerWeapon({ ownerId = null, ownerName = 'PLAYER', playerCar, playerPhysics, aiCars, lockedTargetId = null, aimDir = null, onHitBanner = null }) {
    const resolvedId = this._resolveOwnerId(ownerId);
    const eq = this.getLocalWeapon(resolvedId);
    if (!eq || eq.ammo <= 0 || eq.cooldown > 0) return false;
    if (this._isRacerDowned(playerPhysics)) {
      if (onHitBanner) onHitBanner('CANNOT FIRE WHILE WRECKED / FLIPPED!', 1.2);
      return false;
    }
    const def = eq.def;

    if (playerCar?.getWeaponMuzzleWorldPos) {
      playerCar.getWeaponMuzzleWorldPos(this._tmpOrigin);
    } else {
      this._tmpOrigin.copy(playerPhysics.position).setY(playerPhysics.position.y + 1.45);
    }

    const fx = Math.sin(playerPhysics.yaw);
    const fz = Math.cos(playerPhysics.yaw);
    if (aimDir) {
      this._tmpDir.copy(aimDir).normalize();
    } else {
      const slopeY = THREE.MathUtils.clamp(-Math.sin(playerPhysics.pitch || 0), -0.35, 0.35);
      this._tmpDir.set(fx, slopeY, fz).normalize();
    }

    let bestAi = null;
    let bestScore = 140;
    if (lockedTargetId) {
      for (const ai of aiCars) {
        if (ai && ai.id === lockedTargetId && !ai.destroyed && !ai.finished) {
          const dist = playerPhysics.position.distanceTo(ai.position);
          if (dist < 150) {
            bestAi = ai;
            bestScore = dist;
          }
          break;
        }
      }
    }
    if (!bestAi) {
      const aimX = this._tmpDir.x;
      const aimZ = this._tmpDir.z;
      const aimHLen = Math.hypot(aimX, aimZ) || 1;
      const ax = aimX / aimHLen;
      const az = aimZ / aimHLen;
      for (const ai of aiCars) {
        if (ai.destroyed || ai.finished) continue;
        this._toTarget.set(
          ai.position.x - this._tmpOrigin.x,
          (ai.position.y + 0.7) - this._tmpOrigin.y,
          ai.position.z - this._tmpOrigin.z
        );
        const dist = this._toTarget.length();
        if (dist > 2.0 && dist < 95) {
          const horizLen = Math.hypot(this._toTarget.x, this._toTarget.z) || 1;
          const align = (this._toTarget.x * ax + this._toTarget.z * az) / horizLen;
          if (align > 0.93 && dist < bestScore) {
            bestScore = dist;
            bestAi = ai;
          }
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
    const localOwnerId = this._resolveOwnerId(ownerId);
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
      stateObj: eq,
      ownerId: localOwnerId,
      ownerName: ownerName || 'PLAYER',
      ownerCar: playerCar,
      origin: this._tmpOrigin,
      dir: this._tmpDir,
      forwardSpeed: carFwdSpeed,
      ownerVel: playerPhysics.velocity,
      bestTargetDist: bestAi ? bestScore : 0,
      isRemoteProj: false,
      targetRef: bestAi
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

  _spawnWorldImpact(pos, faceNormal, kind, def, shotDir = null) {
    const isCryo = def.id === 'snowball';
    const isEnergy = def.id === 'energy';
    const isSakura = this._track?.id === 'njxz';

    if (faceNormal && Number.isFinite(faceNormal.x)) {
      this._hitNormal.copy(faceNormal).normalize();
      if (shotDir && this._hitNormal.dot(shotDir) > 0) {
        this._hitNormal.negate();
      }
    } else {
      this._hitNormal.set(0, 1, 0);
    }
    const nx = this._hitNormal.x;
    const ny = Math.max(0.15, this._hitNormal.y);
    const nz = this._hitNormal.z;

    if (kind === WORLD_KIND.WATER) {
      this.particles?.emit(pos, 0xe8fbff, 14, 5.2, {
        scaleStart: 0.45,
        scaleEnd: 3.4,
        upMin: 4.5,
        upMax: 11.5,
        gravity: 9.0,
        maxLife: 0.95,
        yOffset: 0.08,
        posJitter: 0.45,
        opacity: 0.86,
        endColorHex: 0xbae6fd
      });
      this.particles?.spawnDebris(pos, 16, 8.5, isCryo ? [0xffffff, 0xe0f2fe, 0x7dd3fc] : [0xffffff, 0xe0f2fe, 0x38bdf8], {
        upMin: 5.5,
        upMax: 12.5,
        scaleMin: 0.28,
        scaleMax: 0.72,
        groundY: pos.y
      });
      this._spawnExplosion(pos, def, false, { skipDebris: true });
      return;
    }

    // Stamp realistic cracked crater / burn / frost decal flush on the hit surface
    const markColor = isCryo ? 0xbae6fd : (isEnergy ? 0x0e7490 : (kind === WORLD_KIND.WALL ? 0x1c1917 : 0x111827));
    const markRadius = isCryo ? 2.15 : (isEnergy ? 1.85 : 2.35);
    this.particles?.spawnBlastMark?.(pos, this._hitNormal, {
      radius: markRadius,
      colorHex: markColor,
      maxLife: 16.0
    });

    // Material-accurate breakage debris blasted outward along surface normal so walls & trees shatter realistically
    let palette;
    let count = 16;
    let spread = 13.5;
    let scaleMin = 0.75;
    let scaleMax = 1.65;

    if (kind === WORLD_KIND.TREE) {
      // Wood trunk splinters + torn foliage leaves (pink petals on Sakura GP)
      palette = isSakura
        ? [0x5c3a21, 0x78350f, 0xf472b6, 0xf9a8d4, 0xfbcfe8]
        : [0x5c3a21, 0x78350f, 0x15803d, 0x22c55e, 0x4ade80];
      count = 20;
      spread = 11.5;
      scaleMin = 0.65;
      scaleMax = 1.55;
      this.particles?.emit(pos, isSakura ? 0xf9a8d4 : 0x22c55e, 6, 4.5, {
        scaleStart: 0.38,
        scaleEnd: 2.1,
        upMin: 2.2,
        upMax: 6.2,
        gravity: 4.5,
        maxLife: 0.9,
        posJitter: 0.6,
        opacity: 0.75,
        baseVelX: nx * 3.0,
        baseVelZ: nz * 3.0
      });
    } else if (kind === WORLD_KIND.WALL) {
      palette = isCryo
        ? [0xe0f2fe, 0x7dd3fc, 0x94a3b8, 0xcbd5e1]
        : [0x94a3b8, 0xcbd5e1, 0x475569, 0x64748b, 0x334155];
      count = 16;
      spread = 12.5;
      scaleMin = 0.80;
      scaleMax = 1.75;
    } else if (kind === WORLD_KIND.ROAD) {
      palette = isCryo
        ? [0xffffff, 0xe0f2fe, 0x7dd3fc, 0x334155]
        : [0x0f172a, 0x1e293b, 0x334155, 0x475569, 0xf97316];
      count = 16;
      spread = 13.5;
      scaleMin = 0.80;
      scaleMax = 1.80;
    } else if (kind === WORLD_KIND.DIRT) {
      palette = isCryo
        ? [0xffffff, 0xe0f2fe, 0x5c4028, 0x3f6212]
        : [0x5c4028, 0x78350f, 0x3f6212, 0x65a30d, 0x292524];
      count = 16;
      spread = 12.5;
    } else {
      // Extra props (buildings, poles, signs, glass/steel structures)
      palette = isCryo
        ? [0xffffff, 0xe0f2fe, 0x93c5fd, 0x334155]
        : [0xe2e8f0, 0x93c5fd, 0x334155, 0xf97316, 0xfacc15];
      count = 18;
      spread = 14.0;
      scaleMin = 0.70;
      scaleMax = 1.70;
    }

    this.particles?.spawnDebris(pos, count, spread, palette, {
      upMin: 3.5 + ny * 2.5,
      upMax: 11.5 + ny * 3.0,
      scaleMin,
      scaleMax,
      yOffset: 0.12,
      posJitter: 0.55,
      baseVelX: nx * 5.2,
      baseVelZ: nz * 5.2,
      groundY: kind === WORLD_KIND.ROAD || kind === WORLD_KIND.DIRT ? pos.y + 0.02 : null
    });

    this._spawnExplosion(pos, def, false, { skipDebris: true });
  }

  _spawnExplosion(pos, def, isCarHit = true, { skipDebris = false } = {}) {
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

    const spawnExplSphere = (x, y, z, colorHex, opacity, initScale, maxLife, maxRadius) => {
      let mesh = this._explPool.pop();
      let fromPool = true;
      if (!mesh) {
        fromPool = false;
        mesh = new THREE.Mesh(
          this._explosionGeo,
          new THREE.MeshBasicMaterial({
            color: colorHex,
            transparent: true,
            opacity,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            toneMapped: false
          })
        );
        this.scene.add(mesh);
      } else {
        mesh.material.color.setHex(colorHex);
        mesh.material.opacity = opacity;
        mesh.visible = true;
      }
      mesh.position.set(x, y, z);
      mesh.scale.setScalar(initScale);
      this.explosions.push({ mesh, fromPool, age: 0, maxLife, maxRadius });
    };

    const spawnShockRing = (x, y, z, colorHex, opacity, initScale, maxLife, maxScale) => {
      let mesh = this._swPool.pop();
      let fromPool = true;
      if (!mesh) {
        fromPool = false;
        mesh = new THREE.Mesh(
          this._shockwaveGeo,
          new THREE.MeshBasicMaterial({
            color: colorHex,
            transparent: true,
            opacity,
            side: THREE.DoubleSide,
            depthWrite: false,
            toneMapped: false
          })
        );
        this.scene.add(mesh);
      } else {
        mesh.material.color.setHex(colorHex);
        mesh.material.opacity = opacity;
        mesh.visible = true;
      }
      mesh.position.set(x, y, z);
      mesh.scale.setScalar(initScale);
      this.shockwaves.push({ mesh, fromPool, age: 0, maxLife, maxScale, baseOpacity: opacity });
    };

    if (isCryo) {
      // === REALISTIC ICE / CRYO SHATTER BLAST ===
      this.particles?.emit(pos, 0xe0f2fe, Math.round(22 * power), 8.2 * power, {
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
      this.particles?.emit(pos, 0xffffff, Math.round(12 * power), 6.2 * power, {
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
      const spikeCount = isCarHit ? 14 : 8;
      for (let i = 0; i < spikeCount; i++) {
        const ang = (i / spikeCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
        const tilt = 0.25 + Math.random() * 0.78;
        let spike = this._iceSpikePool.pop();
        let fromPool = true;
        if (!spike) {
          fromPool = false;
          const spikeMat = new THREE.MeshPhongMaterial({
            color: i % 2 === 0 ? 0xe0f2fe : 0x7dd3fc,
            emissive: 0x0284c7,
            emissiveIntensity: 0.55,
            transparent: true,
            opacity: 0.90,
            shininess: 110,
            flatShading: true
          });
          spike = new THREE.Mesh(this._iceSpikeGeo, spikeMat);
          this.scene.add(spike);
        } else {
          spike.material.color.setHex(i % 2 === 0 ? 0xe0f2fe : 0x7dd3fc);
          spike.material.opacity = 0.90;
          spike.visible = true;
        }
        spike.position.set(
          pos.x + Math.cos(ang) * (0.35 + Math.random() * 0.55),
          pos.y + 0.05,
          pos.z + Math.sin(ang) * (0.35 + Math.random() * 0.55)
        );
        spike.rotation.set(Math.sin(ang) * tilt, ang, -Math.cos(ang) * tilt);
        const targetH = (0.95 + Math.random() * 1.15) * (0.65 + 0.35 * power);
        const targetW = 0.65 + Math.random() * 0.65;
        spike.scale.set(targetW, 0.15, targetW);
        this.blastFx.push({
          kind: 'iceSpike',
          mesh: spike,
          fromPool,
          age: 0,
          maxLife: 0.62 + Math.random() * 0.28,
          velX: Math.cos(ang) * (2.6 + Math.random() * 2.2) * power,
          velZ: Math.sin(ang) * (2.6 + Math.random() * 2.2) * power,
          targetW,
          targetH,
          baseOpacity: 0.90
        });
      }
      spawnExplSphere(pos.x, pos.y + 0.45, pos.z, 0xe0f9ff, 0.90, 0.6, 0.18, 3.4 * power);
    } else if (isEnergy) {
      if (this.particles?.emitFlames) {
        this.particles.emitFlames(pos, Math.round(12 * power), 5.2 * power, {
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
      this.particles?.emit(pos, 0x22d3ee, Math.round(16 * power), 8.5 * power, {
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
      const arcCount = isCarHit ? 10 : 6;
      for (let i = 0; i < arcCount; i++) {
        const ang = (i / arcCount) * Math.PI * 2 + Math.random() * 0.4;
        const elev = (Math.random() - 0.1) * 1.15;
        const maxLen = (3.4 + Math.random() * 2.6) * (0.65 + 0.35 * power);
        let arcLine = this._plasmaArcPool.pop();
        let fromPool = true;
        let disposeGeo = false;
        if (!arcLine) {
          fromPool = false;
          disposeGeo = true;
          const pts = [];
          for (let s = 0; s <= 5; s++) {
            const f = s / 5;
            const jit = s === 0 ? 0 : 0.12 + f * 0.12;
            pts.push(new THREE.Vector3((Math.random() - 0.5) * jit, (Math.random() - 0.5) * jit, f));
          }
          arcLine = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineBasicMaterial({
              color: i % 3 === 0 ? 0xffffff : i % 2 === 0 ? 0x22d3ee : 0xa5b4fc,
              transparent: true,
              opacity: 0.98,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
              toneMapped: false
            })
          );
          this.scene.add(arcLine);
        } else {
          arcLine.material.color.setHex(i % 3 === 0 ? 0xffffff : i % 2 === 0 ? 0x22d3ee : 0xa5b4fc);
          arcLine.material.opacity = 0.98;
          arcLine.visible = true;
        }
        arcLine.position.set(pos.x, pos.y + 0.55, pos.z);
        arcLine.rotation.set(elev * 0.65, ang, 0);
        arcLine.scale.set(maxLen, maxLen, maxLen);
        this.blastFx.push({
          kind: 'plasmaArc',
          mesh: arcLine,
          fromPool,
          disposeGeo,
          baseArcLen: maxLen,
          age: 0,
          maxLife: 0.42 + Math.random() * 0.16,
          baseOpacity: 0.98
        });
      }
      for (let r = 0; r < 2; r++) {
        let torus = this._plasmaRingPool.pop();
        let fromPool = true;
        if (!torus) {
          fromPool = false;
          torus = new THREE.Mesh(
            this._plasmaTorusGeo,
            new THREE.MeshBasicMaterial({
              color: r === 0 ? 0x67e8f9 : 0x818cf8,
              transparent: true,
              opacity: 0.92,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
              toneMapped: false
            })
          );
          this.scene.add(torus);
        } else {
          torus.material.color.setHex(r === 0 ? 0x67e8f9 : 0x818cf8);
          torus.material.opacity = 0.92;
          torus.visible = true;
        }
        torus.position.set(pos.x, pos.y + 0.65, pos.z);
        torus.rotation.set(r === 0 ? 0.55 : -0.65, r * 1.1, r === 0 ? 0.35 : -0.45);
        torus.scale.setScalar(0.6);
        this.blastFx.push({
          kind: 'plasmaRing',
          mesh: torus,
          fromPool,
          age: 0,
          maxLife: 0.50 + r * 0.10,
          maxScale: (8.8 - r * 1.6) * (0.65 + 0.35 * power),
          spinRate: r === 0 ? 6.5 : -7.5,
          baseOpacity: 0.92
        });
      }
      spawnExplSphere(pos.x, pos.y + 0.55, pos.z, 0xe0ffff, 0.98, 0.6, 0.22, 4.0 * (0.65 + 0.35 * power));
    } else {
      // === REALISTIC FUEL-AIR FIRE DETONATION ===
      if (this.particles?.emitFlames) {
        this.particles.emitFlames(pos, Math.round(14 * power), 5.4 * power, {
          colorHex: 0xffc145,
          scaleStart: 0.78,
          scaleEnd: 4.1 * (0.65 + 0.35 * power),
          upMin: 2.4,
          upMax: 7.8,
          maxLife: 0.52
        });
        this.particles.emitFlames(pos, Math.round(10 * power), 6.2 * power, {
          colorHex: 0xff4500,
          scaleStart: 0.92,
          scaleEnd: 4.8 * (0.65 + 0.35 * power),
          upMin: 3.0,
          upMax: 9.2,
          maxLife: 0.60
        });
      }
      this.particles?.emit(pos, 0xff6b1a, Math.round(22 * power), 9.6 * power, {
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
      this.particles?.emit(pos, 0x18181b, Math.round(18 * power), 5.6 * power, {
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
      spawnExplSphere(pos.x, pos.y + 0.50, pos.z, 0xfff8dc, 0.98, 0.75, 0.16, 4.4 * (0.65 + 0.35 * power));
      spawnExplSphere(pos.x, pos.y + 0.55, pos.z, 0xff6200, 0.78, 0.90, 0.26, 6.4 * (0.65 + 0.35 * power));
    }

    // 3. Tumbling 3D shrapnel / ice crystal / ionized shards with ground bounce
    if (!skipDebris) {
      const debrisPalette = isCryo
        ? [0xffffff, 0xe0f2fe, 0x7dd3fc, 0x38bdf8]
        : isEnergy
          ? [0x0f172a, 0x1e293b, 0x22d3ee, 0xa5f3fc]
          : [0x18181b, 0x334155, 0x78350f, 0xff7714, 0xfacc15];
      this.particles?.spawnDebris(pos, Math.round(22 * power), 16.0 * (0.65 + 0.35 * power), debrisPalette, {
        upMin: 5.8,
        upMax: 15.8 * (0.65 + 0.35 * power),
        scaleMin: 0.85,
        scaleMax: 1.90
      });
    }

    // 4. Dual expanding supersonic shockwave + ground pressure/frost/EMP rings
    const ringColor = isCryo ? 0xbae6fd : (isEnergy ? 0x22d3ee : 0xffb347);
    spawnShockRing(pos.x, pos.y + 0.12, pos.z, ringColor, isCarHit ? 0.82 : 0.54, 1.0, isCarHit ? 0.62 : 0.42, isCarHit ? 13.5 : 7.0);
    spawnShockRing(pos.x, pos.y + 0.09, pos.z, isCryo ? 0xe0f2fe : (isEnergy ? 0x818cf8 : 0x78716c), isCarHit ? 0.58 : 0.38, 1.2, isCarHit ? 0.88 : 0.55, isCarHit ? 16.0 : 8.2);

    if (this._onExplosion) this._onExplosion(pos, isCarHit ? 1.4 : 0.68);
    if (this.audio?.playExplosion) this.audio.playExplosion(def.id);
  }

  update({ dt, playerCar, playerPhysics, localRacers = null, aiCars, track, trackProgress, playerFinished = false, onPickupBanner = null, onHitBanner = null, onExplosion = null, onWeaponImpact = null }) {
    this._onExplosion = onExplosion;
    if (track) this._track = track;
    if (trackProgress) this._trackProgress = trackProgress;
    if (this._warnedFullTimer > 0) this._warnedFullTimer = Math.max(0, this._warnedFullTimer - dt);
    this._localWarnedTimers.forEach((v, k) => {
      if (v > 0) this._localWarnedTimers.set(k, Math.max(0, v - dt));
    });

    const activeLocals = this._activeLocals;
    activeLocals.length = 0;
    this._localIdSet.clear();
    if (Array.isArray(localRacers) && localRacers.length > 0) {
      for (let i = 0; i < localRacers.length; i++) {
        const lr = localRacers[i];
        if (!lr || !lr.physics) continue;
        activeLocals.push(lr);
        this._localIdSet.add(lr.id);
      }
    } else if (playerPhysics) {
      const defId = this._mp.enabled ? this._mp.localPlayerId : 'player';
      const ds = this._defaultLocalSlot;
      ds.id = defId;
      ds.name = 'PLAYER';
      ds.car = playerCar;
      ds.physics = playerPhysics;
      ds.finished = playerFinished;
      ds.onBanner = onPickupBanner;
      ds.onHit = onHitBanner;
      activeLocals.push(ds);
      this._localIdSet.add(defId);
    }

    // Step equipped weapon animations & post-fire cleanup for all local players
    for (let i = 0; i < activeLocals.length; i++) {
      const lr = activeLocals[i];
      const eq = this.getLocalWeapon(lr.id);
      if (!eq) continue;
      this._stepWeaponAnimation(eq, dt, lr.car, () => {
        this._setLocalWeapon(lr.id, null);
        const hitCb = lr.onHit || onHitBanner;
        if (hitCb) hitCb('AMMO EMPTY — GRAB ANOTHER ? BOX', 1.6);
      });
    }

    // Step bot weapons & AI firing logic (skip remote human players — they fire over socket)
    for (const ai of aiCars) {
      if (this._localIdSet.has(ai.id)) continue;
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

        // Check every non-finished local racer as valid bot target
        for (let lIdx = 0; lIdx < activeLocals.length; lIdx++) {
          const lr = activeLocals[lIdx];
          if (lr.finished || (lr.physics.frozenTimer > 0) || (lr.physics.ejectedTimer > 0)) continue;
          this._toTarget.set(
            lr.physics.position.x - ai.position.x,
            lr.physics.position.y - ai.position.y,
            lr.physics.position.z - ai.position.z
          );
          const pDist = this._toTarget.length();
          if (pDist > 7 && pDist < bestDist) {
            const pHoriz = Math.hypot(this._toTarget.x, this._toTarget.z) || 1;
            const align = (this._toTarget.x * afx + this._toTarget.z * afz) / pHoriz;
            if (align > 0.965) {
              bestDist = pDist;
              bestPos = lr.physics.position;
              bestTargetId = lr.id;
            }
          }
        }

        // Also check other active rival cars ahead
        for (const other of aiCars) {
          if (other === ai || this._localIdSet.has(other.id) || other.destroyed || other.frozen || other.finished) continue;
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
    let firstActivePhase = null;
    for (const lb of this.lootboxes) {
      if (lb.active) {
        lb.phase += dt * 3.1;
        lb.meshGroup.rotation.y += dt * 2.1;
        lb.meshGroup.position.y = 0.52 + Math.sin(lb.phase) * 0.20;
        if (firstActivePhase === null) firstActivePhase = lb.phase;
        if (lb.auraSprite) {
          lb.auraSprite.position.y = lb.meshGroup.position.y + 0.62;
          const pulse = 0.5 + 0.5 * Math.sin(lb.phase * 1.35);
          if (this.isNightMode) {
            lb.auraSprite.scale.setScalar(2.42 + pulse * 0.34);
            lb.auraSprite.material.opacity = 0.54 + pulse * 0.18;
          } else {
            lb.auraSprite.scale.setScalar(1.58 + pulse * 0.16);
            lb.auraSprite.material.opacity = 0.14 + pulse * 0.08;
          }
        }

        // Local player pickup check across all local split-screen cars
        for (let lIdx = 0; lIdx < activeLocals.length && lb.active; lIdx++) {
          const lr = activeLocals[lIdx];
          if (lr.finished || (lr.physics.ejectedTimer > 0)) continue;
          const lPos = lr.physics.position;
          const d2 = (lPos.x - lb.pos.x) ** 2 + (lPos.z - lb.pos.z) ** 2;
          if (d2 < 2.65 * 2.65 && Math.abs(lPos.y - lb.pos.y) < 3.2) {
            if (this.getLocalWeapon(lr.id)) {
              const wt = this._localWarnedTimers.get(lr.id) || 0;
              const pickCb = lr.onBanner || onPickupBanner;
              if (wt <= 0 && pickCb) {
                this._localWarnedTimers.set(lr.id, 2.0);
                pickCb('ALREADY ARMED! FIRE CURRENT WEAPON FIRST', 1.4);
              }
            } else {
              lb.active = false;
              lb.container.visible = false;

              const picked = this._equipRandomWeapon(lr.car, lr.id);
              if (this._mp.enabled && this._mp.onLootboxClaim) {
                this._mp.onLootboxClaim(lb.zoneIdx, lr.id, picked.id);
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
              const pickCb = lr.onBanner || onPickupBanner;
              if (pickCb) {
                pickCb(`${picked.name} EQUIPPED! HOLD [F / RB] TO AIM`, 2.4);
              }
            }
          }
        }
      }

      // AI bots (locally simulated only, never remote or local split-screen players) also grab weapons
      for (const ai of aiCars) {
        if (this._localIdSet.has(ai.id) || ai.isRemote || ai.destroyed || ai.frozen || ai.finished) continue;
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

    if (this.isNightMode && firstActivePhase !== null && this._lootboxGlowMats.length) {
      const nightPulse = 0.96 + 0.22 * (0.5 + 0.5 * Math.sin(firstActivePhase * 1.35));
      for (const m of this._lootboxGlowMats) {
        if (m) m.emissiveIntensity = nightPulse;
      }
    }

    // 2. Step projectiles & detect AI car hits / world / water / arena boundary impacts
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.age += dt;

      if (!p.isRemoteProj && p.targetRef && !p.targetRef.destroyed && !p.targetRef.finished) {
        const curSpd = p.vel.length();
        this._aimHomingDir.set(
          p.targetRef.position.x - p.pos.x,
          (p.targetRef.position.y + 0.65) - p.pos.y,
          p.targetRef.position.z - p.pos.z
        );
        const remDist = this._aimHomingDir.length();
        if (remDist > 0.4 && remDist < 145) {
          this._aimHomingDir.multiplyScalar(1 / remDist);
          const turnRate = p.def.id === 'rocket' ? 5.2 : 4.0;
          const steerAmt = 1 - Math.exp(-turnRate * dt);
          this._tmpDir.copy(p.vel).multiplyScalar(1 / Math.max(0.01, curSpd)).lerp(this._aimHomingDir, steerAmt).normalize();
          p.vel.copy(this._tmpDir).multiplyScalar(curSpd);
          p.mesh.lookAt(p.pos.x + this._tmpDir.x * 5, p.pos.y + this._tmpDir.y * 5, p.pos.z + this._tmpDir.z * 5);
        }
      } else {
        // Realistic ballistic arc keeps shots inside arena instead of sailing indefinitely into sky
        if (p.def.id === 'snowball') {
          p.vel.y -= 7.2 * dt;
        } else if (p.def.id === 'rocket' && p.age > 0.08) {
          p.vel.y -= 2.2 * dt;
        } else if (p.def.id === 'energy') {
          p.vel.y -= 0.45 * dt;
        }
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
        this._gravLookPt.copy(p.pos).add(p.vel);
        p.mesh.lookAt(this._gravLookPt);
        p.mesh.rotation.z += dt * 12;
        if (p.flameObj) {
          const fl = 0.85 + Math.sin(p.age * 55) * 0.28;
          p.flameObj.scale.set(1, fl, 1);
        }
      }

      // Throttled rocket/snowball wake ribbon (~35Hz) for silky frame pacing
      p._trailAccum = (p._trailAccum || 0) + dt;
      if (p._trailAccum >= 0.028) {
        p._trailAccum = 0;
        if (p.def.id === 'rocket') {
          this._tmpMidPos.copy(this._tmpPrevPos).lerp(p.pos, 0.5);
          this.particles?.emit(this._tmpMidPos, Math.random() < 0.5 ? 0xcbd5e1 : 0x64748b, 1, 1.3, this._rocketSmokeOpts);
          this.particles?.emit(p.pos, 0xff7a1a, 1, 0.9, this._rocketFlameOpts);
        } else if (p.def.id === 'snowball') {
          this._tmpMidPos.copy(this._tmpPrevPos).lerp(p.pos, 0.5);
          this.particles?.emit(this._tmpMidPos, 0xe0f2fe, 1, 1.4, this._snowTrailOpts);
        }
      }

      // Check Local Racer hits (bots OR rival local split-screen players)
      const hr2 = p.def.hitRadius * p.def.hitRadius;
      let hitLocal = null;
      if (!p.isRemoteProj) {
        for (let lIdx = 0; lIdx < activeLocals.length; lIdx++) {
          const lr = activeLocals[lIdx];
          if (lr.finished || lr.id === p.ownerId) continue;
          const lPos = lr.physics.position;
          const pdx = p.pos.x - lPos.x;
          const pdy = p.pos.y - (lPos.y + 0.75);
          const pdz = p.pos.z - lPos.z;
          if (pdx * pdx + pdy * pdy + pdz * pdz <= hr2) {
            hitLocal = lr;
            break;
          }
        }
      }

      if (hitLocal) {
        if (onWeaponImpact) {
          onWeaponImpact({
            shooterId: p.ownerId,
            targetId: hitLocal.id,
            weaponId: p.def.id,
            isLocalVictim: true
          });
        }
        const hitCb = hitLocal.onHit || onHitBanner;
        if (hitLocal.physics.applyWeaponHit) {
          hitLocal.physics.applyWeaponHit(p.vel.x, p.vel.z, p.def.id);
        }
        if (p.def.id === 'snowball' && hitLocal.car?.setFrozen) {
          hitLocal.car.setFrozen(true);
          if (hitCb) hitCb(`FROZEN BY ${p.ownerName.toUpperCase()}!`, 2.0);
        } else {
          if (hitLocal.car?.setWrecked) {
            hitLocal.car.setWrecked(true, this.particles, p.vel, hitLocal.physics.position.y);
          }
          if (hitCb) hitCb(`HIT BY ${p.ownerName.toUpperCase()}!`, 2.0);
        }
        if (this._localIdSet.has(p.ownerId)) {
          this._addKill(p.ownerId);
        }
        this._spawnExplosion(hitLocal.physics.position, p.def, true);
        this._releaseProjMesh(p);
        this.projectiles.splice(i, 1);
        continue;
      }

      // Check rival AI / remote cars (excluding shooter & local split-screen players already tested above)
      let hitCar = null;
      for (const ai of aiCars) {
        if (ai.id === p.ownerId || this._localIdSet.has(ai.id) || ai.destroyed || ai.finished) continue;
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
              if (onWeaponImpact && this._localIdSet.has(p.ownerId)) {
                onWeaponImpact({ shooterId: p.ownerId, targetId: hitCar.id, weaponId: p.def.id, flipped: false });
              }
              if (this._localIdSet.has(p.ownerId)) this._addKill(p.ownerId);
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
            // Point-blank blast wave also blasts nearby local cars if they detonate right next to target
            for (let lIdx = 0; lIdx < activeLocals.length; lIdx++) {
              const lr = activeLocals[lIdx];
              if (lr.finished) continue;
              const lp = lr.physics;
              const dPlayer = hitCar.position.distanceTo(lp.position);
              if (dPlayer < 4.5 && lp.applyWeaponHit) {
                lp.applyWeaponHit(lp.position.x - hitCar.position.x, lp.position.z - hitCar.position.z, p.def.id);
                if (lr.car?.setWrecked) {
                  lr.car.setWrecked(true, this.particles, lp.velocity, lp.position.y);
                }
                if (onWeaponImpact) {
                  onWeaponImpact({ shooterId: p.ownerId, targetId: lr.id, weaponId: p.def.id, isLocalVictim: true });
                }
              }
            }
            if (hitOk) {
              if (onWeaponImpact && this._localIdSet.has(p.ownerId)) {
                onWeaponImpact({ shooterId: p.ownerId, targetId: hitCar.id, weaponId: p.def.id, flipped: true });
              }
              if (this._localIdSet.has(p.ownerId)) this._addKill(p.ownerId);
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
        this._releaseProjMesh(p);
        this.projectiles.splice(i, 1);
        continue;
      }

      // Continuous swept world impact (road, curb, offtrack, walls, guardrails, trees, props, water)
      let hitHandled = false;
      if (track?.hasWater && track.sampleWater) {
        const wy = track.sampleWater(p.pos.x, Math.max(p.pos.y, this._tmpPrevPos.y) + 2.5, p.pos.z);
        if (wy !== null && p.pos.y <= wy + 0.25 && this._tmpPrevPos.y >= wy - 1.8) {
          this._waterHitPos.set(p.pos.x, wy + 0.05, p.pos.z);
          this._spawnWorldImpact(this._waterHitPos, this._upVec, WORLD_KIND.WATER, p.def);
          hitHandled = true;
        }
      }

      if (!hitHandled && (p.traveled > 0.35 || stepDist > 0.45) && track?.probeWorld && stepDist > 0.001) {
        this._tmpDir.copy(this._tmpStep).divideScalar(stepDist);
        const wHit = track.probeWorld(this._tmpPrevPos, this._tmpDir, stepDist + 0.35);
        if (wHit) {
          this._spawnWorldImpact(wHit.point, wHit.face?.normal, wHit.kind, p.def, this._tmpDir);
          if (!p.isRemoteProj && p.def.id !== 'snowball') {
            for (let lIdx = 0; lIdx < activeLocals.length; lIdx++) {
              const lr = activeLocals[lIdx];
              if (lr.finished || (lr.id === p.ownerId && p.traveled < 8.5)) continue;
              const lp = lr.physics;
              if (wHit.point.distanceTo(lp.position) < 4.5 && lp.applyWeaponHit) {
                lp.applyWeaponHit(lp.position.x - wHit.point.x, lp.position.z - wHit.point.z, p.def.id);
                if (lr.car?.setWrecked) {
                  lr.car.setWrecked(true, this.particles, lp.velocity, lp.position.y);
                }
                if (onWeaponImpact && lr.id !== p.ownerId) {
                  onWeaponImpact({ shooterId: p.ownerId, targetId: lr.id, weaponId: p.def.id, isLocalVictim: true });
                }
              }
            }
          }
          hitHandled = true;
        }
      }

      // Arena perimeter & ground-return containment: never fly past field or disappear silently in air
      if (!hitHandled) {
        const proj = trackProgress ? trackProgress.project(p.pos, p._hintIdx ?? -1) : null;
        if (proj) {
          p._hintIdx = proj.index;
          const mapCfg = trackProgress.mapConfig;
          const maxCorridor = typeof mapCfg?.getMaxCorridorWidth === 'function'
            ? mapCfg.getMaxCorridorWidth(proj.index, proj)
            : (mapCfg?.maxCorridorWidth ?? 22);

          if (p.pos.y > proj.roadRefY + 12.5) {
            p.vel.y = Math.min(p.vel.y, -5.5);
          }

          if (p.traveled > 2.5 && proj.distanceFromCenter > maxCorridor + 14.0) {
            this._hitNormal.set(proj.point.x - p.pos.x, 0, proj.point.z - p.pos.z);
            const nLen = Math.hypot(this._hitNormal.x, this._hitNormal.z) || 1;
            this._hitNormal.multiplyScalar(1 / nLen);
            this._spawnWorldImpact(p.pos, this._hitNormal, WORLD_KIND.WALL, p.def);
            hitHandled = true;
          } else if (p.pos.y < proj.roadRefY - 3.5 || p.age >= p.maxLife) {
            const gHit = track?.probeWorld
              ? track.probeWorld(this._tmpMidPos.set(p.pos.x, Math.max(p.pos.y + 4, proj.roadRefY + 6), p.pos.z), this._downVec, 18)
              : null;
            if (gHit) {
              this._spawnWorldImpact(gHit.point, gHit.face?.normal, gHit.kind, p.def);
            } else {
              this._spawnWorldImpact(p.pos, this._upVec, WORLD_KIND.ROAD, p.def);
            }
            hitHandled = true;
          }
        } else if (p.age >= p.maxLife) {
          this._spawnWorldImpact(p.pos, this._upVec, WORLD_KIND.ROAD, p.def);
          hitHandled = true;
        }
      }

      if (hitHandled) {
        this._releaseProjMesh(p);
        this.projectiles.splice(i, 1);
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
        this._releaseBeam(b);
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
      const pulse = (1.25 - frac * 0.7 + Math.sin(b.age * 62) * 0.14) * (b.beamWidthScale ?? 1);
      b.mesh.scale.x = Math.max(0.2, pulse);
      b.mesh.scale.y = Math.max(0.2, pulse);
    }

    // 4. Animate expanding explosion flash spheres
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.age += dt;
      const frac = ex.age / ex.maxLife;
      if (frac >= 1) {
        this._releaseExplosion(ex);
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
        this._releaseShockwave(sw);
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
        this._releaseBlastFx(fx);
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
        const jitterS = (fx.baseArcLen || 4.0) * (0.6 + Math.min(0.6, frac * 1.8)) * (0.88 + Math.random() * 0.28);
        fx.mesh.scale.setScalar(jitterS);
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
