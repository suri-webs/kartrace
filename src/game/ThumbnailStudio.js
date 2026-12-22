import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { TRACK_CATALOG } from '../data/trackCatalog.js';
import { CAR_CATALOG } from '../data/carCatalog.js';
import { CHARACTER_IDS } from '../data/characterCatalog.js';
import { getCachedTrackEntry } from './TrackLoader.js';
import { createCarInstance, isCarModelLoaded } from './CarModel.js';
import { getCachedCharacterData } from './RacerGirl.js';
import { applyProceduralBodyPose } from './CharacterRig.js';

const _charRight = new THREE.Vector3(1, 0, 0);
const _qRoot = new THREE.Quaternion();
const _qParent = new THREE.Quaternion();
const _wAxis = new THREE.Vector3();
const _lAxis = new THREE.Vector3();
const _deltaQ = new THREE.Quaternion();

function poseBoneCharSpace(root, bone, axis, rad) {
  if (!bone || !bone.parent || Math.abs(rad) < 0.0005) return;
  root.updateMatrixWorld(true);
  root.getWorldQuaternion(_qRoot);
  bone.parent.getWorldQuaternion(_qParent);
  _wAxis.copy(axis).applyQuaternion(_qRoot).normalize();
  _lAxis.copy(_wAxis).applyQuaternion(_qParent.invert()).normalize();
  _deltaQ.setFromAxisAngle(_lAxis, rad);
  bone.quaternion.premultiply(_deltaQ);
}

function makeSkyGradientTexture(topHex, midHex, botHex) {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 128);
  g.addColorStop(0, topHex);
  g.addColorStop(0.55, midHex);
  g.addColorStop(1, botHex);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function renderToDataUrl(renderer, scene, camera, width, height, transparentBg = false) {
  const rt = new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    depthBuffer: true
  });
  const prevTarget = renderer.getRenderTarget();
  const prevClearAlpha = renderer.getClearAlpha();
  const prevClearCol = renderer.getClearColor(new THREE.Color());

  try {
    renderer.setRenderTarget(rt);
    if (transparentBg) {
      renderer.setClearColor(0x000000, 0);
    } else {
      renderer.setClearColor(0x0f3b8f, 1);
    }
    renderer.clear(true, true, true);
    renderer.render(scene, camera);

    const buf = new Uint8Array(width * height * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, width, height, buf);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(width, height);
    const dst = imgData.data;
    for (let y = 0; y < height; y++) {
      const srcRow = (height - 1 - y) * width * 4;
      const dstRow = y * width * 4;
      dst.set(buf.subarray(srcRow, srcRow + width * 4), dstRow);
    }
    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  } finally {
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClearCol, prevClearAlpha);
    rt.dispose();
  }
}

function setupStudioLights(scene) {
  const hemi = new THREE.HemisphereLight(0xffffff, 0x94a3b8, 2.05);
  const key = new THREE.DirectionalLight(0xfffcf5, 2.55);
  key.position.set(5, 8, 6);
  const fill = new THREE.DirectionalLight(0xeef6ff, 1.55);
  fill.position.set(0, 1.8, 5.5);
  const rim = new THREE.DirectionalLight(0x7cc4ff, 1.35);
  rim.position.set(-5, 3, -4);
  scene.add(hemi, key, fill, rim);
}

function renderTrackThumb(renderer, envTex, meta) {
  const entry = getCachedTrackEntry(meta.id);
  if (!entry?.root || !entry?.progress) return null;

  const prevParent = entry.root.parent;
  const thumbScene = new THREE.Scene();
  thumbScene.environment = envTex || null;
  const skyMap = makeSkyGradientTexture(
    meta.skyTop || '#2575e8',
    meta.skyMid || '#6bb6f7',
    meta.skyHorizon || '#d9eeff'
  );
  thumbScene.background = skyMap;
  setupStudioLights(thumbScene);

  // Temporarily attach cached track root into thumbnail scene
  thumbScene.add(entry.root);

  const sampleP = meta.isPointToPoint ? 0.14 : 0.04;
  const lookP = meta.isPointToPoint ? 0.21 : 0.11;
  const s = entry.progress.sampleAtProgress(sampleP);
  const l = entry.progress.sampleAtProgress(lookP);

  const cam = new THREE.PerspectiveCamera(52, 240 / 120, 0.3, 450);
  const right = new THREE.Vector3(-s.tangent.z, 0, s.tangent.x);
  cam.position
    .copy(s.pos)
    .addScaledVector(right, 3.2)
    .add(new THREE.Vector3(0, 5.2, 0));
  cam.lookAt(l.pos.x, l.pos.y + 1.4, l.pos.z);

  const url = renderToDataUrl(renderer, thumbScene, cam, 240, 120, false);

  thumbScene.remove(entry.root);
  if (prevParent) prevParent.add(entry.root);
  skyMap.dispose();
  return url;
}

function renderCarThumb(renderer, envTex, carMeta, { transparentBg = false, liveryHex = null, width = 180, height = 104 } = {}) {
  try {
    const car = createCarInstance({
      carId: carMeta.id,
      liveryColor: liveryHex,
      isPlayer: true
    });
    if (!car?.root) return null;

    const thumbScene = new THREE.Scene();
    thumbScene.environment = envTex || null;
    let bgTex = null;
    if (!transparentBg) {
      bgTex = makeSkyGradientTexture('#2378eb', '#1854bd', '#0c2f7a');
      thumbScene.background = bgTex;
    }
    setupStudioLights(thumbScene);

    // Subtle reflective ground disc
    const floorMat = new THREE.MeshBasicMaterial({
      color: 0x0a2564,
      transparent: true,
      opacity: transparentBg ? 0.0 : 0.45
    });
    const floor = new THREE.Mesh(new THREE.CircleGeometry(2.8, 28), floorMat);
    floor.rotation.x = -Math.PI * 0.5;
    floor.position.y = 0.01;
    if (!transparentBg) thumbScene.add(floor);

    car.root.position.set(0, 0, 0);
    car.root.rotation.set(0, Math.PI * 0.24, 0);
    thumbScene.add(car.root);

    const extraH = Math.max(0, (car.halfH || 0.56) - 0.58);
    const cam = new THREE.PerspectiveCamera(32, width / height, 0.1, 40);
    cam.position.set(0.05, 1.05 + extraH * 0.75, 3.65 + extraH * 1.5);
    cam.lookAt(0, 0.42 + extraH * 0.55, 0);

    const url = renderToDataUrl(renderer, thumbScene, cam, width, height, transparentBg);

    thumbScene.remove(car.root);
    floor.geometry.dispose();
    floorMat.dispose();
    bgTex?.dispose();
    return url;
  } catch {
    return null;
  }
}

function renderDriverThumb(renderer, envTex, charId) {
  const charData = getCachedCharacterData(charId);
  if (!charData?.scene) return null;

  const clone = SkeletonUtils.clone(charData.scene);
  const bones = {};
  const bindQuats = {};
  const bindPos = {};
  const register = (k, o) => {
    if (!o || bones[k]) return;
    bones[k] = o;
    bindQuats[k] = o.quaternion.clone();
    bindPos[k] = o.position.clone();
  };

  clone.traverse((o) => {
    if (/_\d_\d+$/.test(o.name || '')) return;
    const n = o.name || '';
    if (n.startsWith('syn_')) {
      register(n.slice(4), o);
    } else if (charId === 'hinata_bikini') {
      if (n.startsWith('hips_03')) register('hips', o);
      else if (n.startsWith('lower_04')) register('lowerSpine', o);
      else if (n.startsWith('middle_05')) register('spine', o);
      else if (n.startsWith('upper_06')) register('spine2', o);
      else if (n.startsWith('neck1_0132')) register('neck', o);
      else if (n.startsWith('upper_2_056')) register('head', o);
      else if (n.startsWith('1_2_034')) register('lClavicle', o);
      else if (n.startsWith('2_2_035')) register('lUpperArm', o);
      else if (n.startsWith('elbow_2_037')) register('lForearm', o);
      else if (n.startsWith('1_013')) register('rClavicle', o);
      else if (n.startsWith('2_014')) register('rUpperArm', o);
      else if (n.startsWith('elbow_016')) register('rForearm', o);
    } else if (charId === 'race_driver') {
      if (n.startsWith('Hips_')) register('hips', o);
      else if (n.startsWith('Spine2_')) register('spine2', o);
      else if (n.startsWith('Head_')) register('head', o);
      else if (n.startsWith('LeftShoulder_')) register('lClavicle', o);
      else if (n.startsWith('LeftArm_')) register('lUpperArm', o);
      else if (n.startsWith('LeftForeArm_')) register('lForearm', o);
      else if (n.startsWith('RightShoulder_')) register('rClavicle', o);
      else if (n.startsWith('RightArm_')) register('rUpperArm', o);
      else if (n.startsWith('RightForeArm_')) register('rForearm', o);
    }
  });

  if (charData.clips?.idle) {
    const mixer = new THREE.AnimationMixer(clone);
    mixer.clipAction(charData.clips.idle).play();
    mixer.setTime(0.2);
  } else if (charData.spec?.poseType && charData.spec.poseType !== 'animated') {
    applyProceduralBodyPose({
      root: clone,
      bones,
      bindQuats,
      bindPos,
      poseType: charData.spec.poseType,
      animState: 'idle',
      phase: 0.4,
      bendBoneFn: poseBoneCharSpace
    });
  }

  const sc = 1.66 / (charData.rawHeight || 1.8);
  clone.scale.setScalar(sc);
  clone.position.set(
    -(charData.centerX || 0) * sc,
    -(charData.boxMinY || 0) * sc,
    -(charData.centerZ || 0) * sc
  );
  clone.rotation.set(0, 0.22, 0);

  const thumbScene = new THREE.Scene();
  thumbScene.environment = envTex || null;
  setupStudioLights(thumbScene);
  thumbScene.add(clone);

  const cam = new THREE.PerspectiveCamera(28, 1, 0.1, 20);
  cam.position.set(0, 1.32, 1.34);
  cam.lookAt(0, 1.24, 0);

  const url = renderToDataUrl(renderer, thumbScene, cam, 192, 192, true);
  thumbScene.remove(clone);
  return url;
}

const THUMB_CACHE_PREFIX = 'kartrace_thumb_v3_';

function readCachedThumb(kind, id) {
  try {
    return globalThis?.localStorage?.getItem?.(`${THUMB_CACHE_PREFIX}${kind}_${id}`) || null;
  } catch {
    return null;
  }
}

function writeCachedThumb(kind, id, dataUrl) {
  if (!dataUrl || dataUrl.length > 110000) return;
  try {
    globalThis?.localStorage?.setItem?.(`${THUMB_CACHE_PREFIX}${kind}_${id}`, dataUrl);
  } catch { }
}

/**
 * Generates crisp real-3D thumbnails from loaded game maps, cars & characters and injects them into the menu cards.
 */
export function populateMenuThumbnails(renderer, envTex) {
  if (typeof document === 'undefined') return;

  // 1. Vehicle preview thumbnails (instant localStorage cache hit -> GPU render only once model is loaded)
  for (const meta of CAR_CATALOG) {
    const imgEl = document.querySelector(`#car-select button[data-val="${meta.id}"] img`);
    if (!imgEl || imgEl.dataset.rendered) continue;
    if (!imgEl.getAttribute('src') || imgEl.dataset.autoThumb === '1') {
      const cached = readCachedThumb('car', meta.id);
      if (cached) {
        imgEl.src = cached;
        imgEl.dataset.rendered = '1';
        continue;
      }
      if (!renderer || !isCarModelLoaded(meta.id)) continue;
      const url = renderCarThumb(renderer, envTex, meta, { transparentBg: true, width: 220, height: 124 });
      if (url) {
        imgEl.src = url;
        imgEl.dataset.rendered = '1';
        writeCachedThumb('car', meta.id, url);
      }
    }
  }

  // 2. Driver avatar portraits for 3D drivers marked autoThumb (main row & Settings secret drivers)
  for (const charId of CHARACTER_IDS) {
    const imgEls = document.querySelectorAll(`#character-select button[data-val="${charId}"] img, #settings-driver-select button[data-val="${charId}"] img`);
    if (!imgEls.length) continue;
    let url = null;
    for (const imgEl of imgEls) {
      if (imgEl.dataset.rendered) continue;
      if (!imgEl.getAttribute('src') || imgEl.dataset.autoThumb === '1') {
        if (!url) url = readCachedThumb('char', charId);
        if (!url && renderer && getCachedCharacterData(charId)?.scene) {
          url = renderDriverThumb(renderer, envTex, charId);
          if (url) writeCachedThumb('char', charId, url);
        }
        if (url) {
          imgEl.src = url;
          imgEl.dataset.rendered = '1';
        }
      }
    }
  }
}
