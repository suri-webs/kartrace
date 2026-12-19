import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';

THREE.Mesh.prototype.raycast = acceleratedRaycast;
import { decimateGeometry } from './GeometryOptimizer.js';
import { getTrackMeta } from '../data/trackCatalog.js';
import { TrackProgress } from './TrackProgress.js';
import { matchesAny, buildTangentFilteredBoundaryWalls } from '../maps/mapBase.js';

export const SURFACE = {
  ROAD: 0,
  CURB: 1,
  OFFTRACK: 2
};

const loadedTracksCache = new Map();
const pendingTracksCache = new Map();
let sharedTrackLoader = null;
function getSharedTrackLoader() {
  if (!sharedTrackLoader) {
    sharedTrackLoader = new GLTFLoader();
    sharedTrackLoader.setMeshoptDecoder(MeshoptDecoder);
  }
  return sharedTrackLoader;
}

function classifyTrackObject(objName, matName, meta) {
  if (typeof meta.classifyObject === 'function') {
    return meta.classifyObject(objName, matName);
  }
  if (meta.wallNodeExact && meta.wallNodeExact.includes(objName)) return 'wall';
  if (meta.roadNodeExact && meta.roadNodeExact.includes(objName)) return 'road';
  if (meta.offtrackNodeExact && meta.offtrackNodeExact.includes(objName)) return 'offtrack';

  const n = (matName || '').toLowerCase();
  if (matchesAny(n, meta.wallPatterns)) return 'wall';
  if (matchesAny(n, meta.curbPatterns)) return 'curb';
  if (matchesAny(n, meta.roadPatterns)) return 'road';
  if (matchesAny(n, meta.offtrackPatterns)) return 'offtrack';
  return 'visual';
}

function shouldHideNodeTree(obj, cleanPrefixes) {
  if (!cleanPrefixes || !cleanPrefixes.length) return false;
  let cur = obj;
  while (cur) {
    if (cur.name) {
      const clean = cur.name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      for (let i = 0; i < cleanPrefixes.length; i++) {
        if (clean.startsWith(cleanPrefixes[i].toLowerCase())) return true;
      }
    }
    cur = cur.parent;
  }
  return false;
}

/**
 * Extrudes an invisible 4m-tall collision guardrail along the boundary edges
 * of the drivable road ribbon so cars cannot clip off elevated bridges/tracks.
 */
function buildBoundaryWallGeometry(entries, skipEdgeFn = null) {
  if (!entries.length) return null;
  const vMap = new Map();
  const verts = [];
  const edgeCount = new Map();
  const v = new THREE.Vector3();

  const weldVert = (pt) => {
    const key =
      Math.round(pt.x * 50) * 1099511627776 +
      (Math.round(pt.y * 50) + 524288) * 1048576 +
      (Math.round(pt.z * 50) + 524288);
    let id = vMap.get(key);
    if (id === undefined) {
      id = verts.length;
      vMap.set(key, id);
      verts.push(pt.x, pt.y, pt.z);
    }
    return id;
  };

  for (const e of entries) {
    const g = e.geometry;
    const posAttr = g.attributes.position;
    const idx = g.index;
    const mw = e.matrixWorld;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(posAttr.count / 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      v.fromBufferAttribute(posAttr, i0).applyMatrix4(mw);
      const a = weldVert(v);
      v.fromBufferAttribute(posAttr, i1).applyMatrix4(mw);
      const b = weldVert(v);
      v.fromBufferAttribute(posAttr, i2).applyMatrix4(mw);
      const c = weldVert(v);

      for (const [p, q] of [
        [a, b],
        [b, c],
        [c, a]
      ]) {
        if (p === q) continue;
        const ek = p < q ? `${p}_${q}` : `${q}_${p}`;
        edgeCount.set(ek, (edgeCount.get(ek) || 0) + 1);
      }
    }
  }

  const wallVerts = [];
  for (const [ek, cnt] of edgeCount) {
    if (cnt !== 1) continue;
    const sep = ek.indexOf('_');
    const a = Number(ek.slice(0, sep));
    const b = Number(ek.slice(sep + 1));
    const ax = verts[a * 3], ay = verts[a * 3 + 1], az = verts[a * 3 + 2];
    const bx = verts[b * 3], by = verts[b * 3 + 1], bz = verts[b * 3 + 2];

    if (Math.hypot(bx - ax, bz - az) < 0.25) continue;
    if (skipEdgeFn && skipEdgeFn((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5)) continue;

    // Two triangles forming vertical guardrail from (y - 0.6) to (y + 3.6)
    const botA = ay - 0.6, topA = ay + 3.6;
    const botB = by - 0.6, topB = by + 3.6;
    wallVerts.push(
      ax, botA, az, bx, botB, bz, bx, topB, bz,
      ax, botA, az, bx, topB, bz, ax, topA, az
    );
  }

  if (!wallVerts.length) return null;
  const wallGeo = new THREE.BufferGeometry();
  wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallVerts, 3));
  return wallGeo;
}

function mergeGeometriesForBVH(entries, extraPreTransformedGeos = []) {
  let totalVerts = 0;
  for (const e of entries) {
    const g = e.geometry;
    totalVerts += g.index ? g.index.count : g.attributes.position.count;
  }
  for (const eg of extraPreTransformedGeos) {
    if (eg) totalVerts += eg.attributes.position.count;
  }

  if (totalVerts === 0) {
    const emptyGeo = new THREE.BufferGeometry();
    emptyGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    emptyGeo.boundsTree = new MeshBVH(emptyGeo, { maxLeafTris: 14 });
    return {
      mesh: new THREE.Mesh(emptyGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })),
      surfaceTags: new Uint8Array(3)
    };
  }

  const positions = new Float32Array(totalVerts * 3);
  const surfaceTags = new Uint8Array(Math.ceil(totalVerts / 3));
  const v = new THREE.Vector3();

  let writeOffset = 0;
  let triOffset = 0;

  for (const e of entries) {
    const g = e.geometry;
    const posAttr = g.attributes.position;
    const mat = e.matrixWorld;
    const tag = e.surfaceTag ?? 0;

    if (g.index) {
      const idx = g.index;
      for (let i = 0; i < idx.count; i++) {
        const vi = idx.getX(i);
        v.fromBufferAttribute(posAttr, vi).applyMatrix4(mat);
        positions[writeOffset++] = v.x;
        positions[writeOffset++] = v.y;
        positions[writeOffset++] = v.z;
        if (i % 3 === 2) surfaceTags[triOffset++] = tag;
      }
    } else {
      for (let i = 0; i < posAttr.count; i++) {
        v.fromBufferAttribute(posAttr, i).applyMatrix4(mat);
        positions[writeOffset++] = v.x;
        positions[writeOffset++] = v.y;
        positions[writeOffset++] = v.z;
        if (i % 3 === 2) surfaceTags[triOffset++] = tag;
      }
    }
  }

  for (const eg of extraPreTransformedGeos) {
    if (!eg) continue;
    const posAttr = eg.attributes.position;
    for (let i = 0; i < posAttr.count; i++) {
      positions[writeOffset++] = posAttr.getX(i);
      positions[writeOffset++] = posAttr.getY(i);
      positions[writeOffset++] = posAttr.getZ(i);
      if (i % 3 === 2) surfaceTags[triOffset++] = 0;
    }
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  const bvh = new MeshBVH(merged, { maxLeafTris: 24, indirect: true });
  merged.boundsTree = bvh;
  const mesh = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  return { mesh, surfaceTags };
}

function buildMergedVisualGroup(renderBuckets) {
  const group = new THREE.Group();
  const v = new THREE.Vector3();
  const nVec = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();

  for (const bucket of renderBuckets.values()) {
    const { material, receiveShadow, decimateCellWorld, entries } = bucket;
    let totalVerts = 0;
    let hasNormals = true;
    let hasUvs = true;
    for (const e of entries) {
      const g = e.geometry;
      totalVerts += g.index ? g.index.count : g.attributes.position.count;
      if (!g.attributes.normal) hasNormals = false;
      if (!g.attributes.uv) hasUvs = false;
    }
    if (totalVerts === 0) continue;

    const posOut = new Float32Array(totalVerts * 3);
    const normOut = hasNormals ? new Float32Array(totalVerts * 3) : null;
    const uvOut = hasUvs ? new Float32Array(totalVerts * 2) : null;

    let pOff = 0;
    let nOff = 0;
    let uOff = 0;

    for (const e of entries) {
      const g = e.geometry;
      const posAttr = g.attributes.position;
      const normAttr = g.attributes.normal;
      const uvAttr = g.attributes.uv;
      const mw = e.matrixWorld;
      normalMat.getNormalMatrix(mw);

      const appendVert = (vi) => {
        v.fromBufferAttribute(posAttr, vi).applyMatrix4(mw);
        posOut[pOff++] = v.x;
        posOut[pOff++] = v.y;
        posOut[pOff++] = v.z;
        if (normOut && normAttr) {
          nVec.fromBufferAttribute(normAttr, vi).applyMatrix3(normalMat).normalize();
          normOut[nOff++] = nVec.x;
          normOut[nOff++] = nVec.y;
          normOut[nOff++] = nVec.z;
        }
        if (uvOut && uvAttr) {
          uvOut[uOff++] = uvAttr.getX(vi);
          uvOut[uOff++] = uvAttr.getY(vi);
        }
      };

      if (g.index) {
        const idx = g.index;
        for (let i = 0; i < idx.count; i++) appendVert(idx.getX(i));
      } else {
        for (let i = 0; i < posAttr.count; i++) appendVert(i);
      }
    }

    let cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
    if (normOut) cg.setAttribute('normal', new THREE.BufferAttribute(normOut, 3));
    else cg.computeVertexNormals();
    if (uvOut) cg.setAttribute('uv', new THREE.BufferAttribute(uvOut, 2));

    // Decimate overly dense fence/tree/barrier meshes so GPU vertex budget stays ultra-light
    if (decimateCellWorld > 0 && totalVerts > 12000) {
      cg = decimateGeometry(cg, decimateCellWorld);
    }

    cg.computeBoundingBox();
    cg.computeBoundingSphere();

    const mesh = new THREE.Mesh(cg, material);
    mesh.receiveShadow = receiveShadow;
    mesh.castShadow = false;
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  }

  return group;
}

export function buildOutdoorEnvironment(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();

  const skyGeo = new THREE.SphereGeometry(50, 20, 12);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vDir;
      void main() {
        float h = clamp(vDir.y, -0.2, 1.0);
        vec3 zenith = vec3(0.14, 0.40, 0.82);
        vec3 midSky = vec3(0.42, 0.66, 0.92);
        vec3 horizon = vec3(0.88, 0.93, 0.98);
        vec3 ground = vec3(0.22, 0.28, 0.18);
        vec3 col = h >= 0.0
          ? mix(horizon, mix(midSky, zenith, pow(h, 0.7)), pow(h, 0.42))
          : mix(horizon * 0.75, ground, pow(-h, 0.45));
        vec3 sunDir = normalize(vec3(0.48, 0.62, 0.36));
        float sunAmt = pow(max(dot(vDir, sunDir), 0.0), 64.0);
        float sunHalo = pow(max(dot(vDir, sunDir), 0.0), 6.0);
        col += vec3(1.0, 0.90, 0.72) * sunHalo * 0.24;
        col += vec3(1.0, 0.95, 0.82) * sunAmt * 2.8;
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  envScene.add(new THREE.Mesh(skyGeo, skyMat));
  const rt = pmrem.fromScene(envScene, 0.04);
  skyGeo.dispose();
  skyMat.dispose();
  pmrem.dispose();
  return rt.texture;
}

export function getCachedTrackEntry(trackId) {
  return loadedTracksCache.get(trackId) || null;
}

export async function loadRaceTrack(scene, renderer, trackIdOrMeta = 'gp', onProgress = null, attachToScene = true) {
  const meta = typeof trackIdOrMeta === 'string' ? getTrackMeta(trackIdOrMeta) : trackIdOrMeta;

  if (loadedTracksCache.has(meta.id)) {
    const cached = loadedTracksCache.get(meta.id);
    if (attachToScene && !cached.root.parent) scene.add(cached.root);
    if (onProgress) onProgress(1);
    return cached;
  }

  if (pendingTracksCache.has(meta.id)) {
    const res = await pendingTracksCache.get(meta.id);
    if (attachToScene && !res.root.parent) scene.add(res.root);
    if (onProgress) onProgress(1);
    return res;
  }

  const buildPromise = (async () => {
    const loader = getSharedTrackLoader();
    const gltf = await new Promise((resolve, reject) => {
      loader.load(
        meta.file,
        resolve,
        (xhr) => {
          if (xhr.lengthComputable && onProgress) {
            onProgress(xhr.loaded / xhr.total);
          }
        },
        reject
      );
    });

    const root = gltf.scene;
    root.scale.setScalar(meta.scale);
    root.updateMatrixWorld(true);

    const maxAniso = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const surfaceEntries = [];
    const wallEntries = [];
    const boundaryEntries = [];
    const renderBuckets = new Map();
    const gantryLights = { red: null, yellow: null, green: null };

    root.traverse((obj) => {
      if (shouldHideNodeTree(obj, meta.hideNodeCleanPrefixes)) {
        obj.visible = false;
        return;
      }
      if (!obj.isMesh || !obj.visible) return;

      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const mat = mats[0];
      if (!mat) return;

      const matName = mat.name || '';
      const lowerName = matName.toLowerCase();

      if (matchesAny(lowerName, meta.hideMatPatterns)) {
        obj.visible = false;
        return;
      }

      const kind = classifyTrackObject(obj.name || '', matName, meta);

      if (kind === 'road') {
        surfaceEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: SURFACE.ROAD });
      } else if (kind === 'curb') {
        surfaceEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: SURFACE.CURB });
      } else if (kind === 'offtrack') {
        surfaceEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: SURFACE.OFFTRACK });
      } else if (kind === 'wall') {
        wallEntries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld, surfaceTag: 0 });
      }

      // Check if this mesh participates in auto-extruded track boundary guardrails
      if (meta.autoBoundaryWalls) {
        const matchMat = meta.boundarySourceMats && matchesAny(lowerName, meta.boundarySourceMats);
        const matchNode = meta.boundarySourceNodes && meta.boundarySourceNodes.includes(obj.name);
        if (matchMat || matchNode) {
          boundaryEntries.push({
            geometry: obj.geometry,
            matrixWorld: obj.matrixWorld,
            matName: lowerName,
            objName: (obj.name || '').toLowerCase()
          });
        }
      }

      // Collision-only meshes (e.g. invisible road ribbons) do NOT get rendered visually
      if (matchesAny(lowerName, meta.collisionOnlyMats)) {
        return;
      }
      if (mat.transparent && mat.opacity <= 0.01 && !mat.map) {
        return;
      }

      let renderMat = mat;
      if (mat.map) {
        mat.map.anisotropy = (kind === 'road' || kind === 'curb') ? maxAniso : 1;
        mat.map.colorSpace = THREE.SRGBColorSpace;
      }

      if (meta.hasGantryLights && (lowerName === 'red_light' || lowerName === 'yellow_light' || lowerName === 'green_light')) {
        if (!mat._gantryLightMat) {
          mat._gantryLightMat = new THREE.MeshBasicMaterial({ color: 0x1e2024, toneMapped: false });
        }
        renderMat = mat._gantryLightMat;
        if (lowerName === 'red_light') gantryLights.red = renderMat;
        if (lowerName === 'yellow_light') gantryLights.yellow = renderMat;
        if (lowerName === 'green_light') gantryLights.green = renderMat;
      } else if (lowerName.includes('light') || lowerName.includes('emissive')) {
        mat.emissiveIntensity = 1.4;
        if (mat.envMapIntensity !== undefined) mat.envMapIntensity = 0.1;
      } else {
        // Fast MeshLambertMaterial across static track geometry avoids slow per-pixel PBR/IBL cubemaps!
        if (!mat._lambertCached) {
          const isGlassOrWater = lowerName.includes('glass') || lowerName.includes('water') || lowerName.includes('hd_04');
          const useAlphaCutout = mat.transparent && Boolean(mat.map) && !isGlassOrWater && (mat.opacity ?? 1) >= 0.92;

          const col = mat.color ? mat.color.clone() : new THREE.Color(0xffffff);
          if (lowerName.includes('asfalto')) col.setHex(0x2b2f36);

          mat._lambertCached = new THREE.MeshLambertMaterial({
            map: mat.map || null,
            color: col,
            transparent: useAlphaCutout ? false : Boolean(mat.transparent && mat.opacity < 0.99),
            alphaTest: useAlphaCutout ? 0.35 : 0,
            opacity: mat.opacity > 0.02 ? mat.opacity : 1,
            side: useAlphaCutout ? THREE.DoubleSide : mat.side,
            polygonOffset: lowerName.includes('linee') || lowerName.includes('decal'),
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1
          });
        }
        renderMat = mat._lambertCached;
      }

      // Spatial bucket by (material + map bucketCellSize) for low draw calls + crisp frustum culling
      const cellSize = meta.bucketCellSize ?? 85;
      obj.geometry.computeBoundingSphere?.();
      const center = obj.geometry.boundingSphere ? obj.geometry.boundingSphere.center.clone() : new THREE.Vector3();
      center.applyMatrix4(obj.matrixWorld);
      const cellX = Math.floor(center.x / cellSize);
      const cellZ = Math.floor(center.z / cellSize);
      const bucketKey = `${renderMat.uuid}_${cellX}_${cellZ}`;
      let bucket = renderBuckets.get(bucketKey);
      if (!bucket) {
        const isDenseProp =
          lowerName.includes('sbarre') ||
          lowerName.includes('travetti') ||
          lowerName.includes('cerchione') ||
          lowerName.includes('tree');
        bucket = {
          material: renderMat,
          receiveShadow: kind === 'road' || kind === 'curb' || kind === 'offtrack',
          decimateCellWorld: isDenseProp ? 0.25 : 0,
          entries: []
        };
        renderBuckets.set(bucketKey, bucket);
      }
      bucket.entries.push({ geometry: obj.geometry, matrixWorld: obj.matrixWorld });
    });

    const optimizedTrack = buildMergedVisualGroup(renderBuckets, meta.scale);
    if (attachToScene) scene.add(optimizedTrack);

    const trackProgress = new TrackProgress(meta.points, {
      laneSpread: meta.laneSpread,
      isPointToPoint: Boolean(meta.isPointToPoint),
      mapConfig: meta
    });

    // Build tangent-filtered invisible boundary guardrails via each map's own config/builder
    let extraWallGeo = null;
    if (typeof meta.buildBoundaryWalls === 'function') {
      extraWallGeo = meta.buildBoundaryWalls(boundaryEntries, trackProgress);
    } else if (meta.autoBoundaryWalls && boundaryEntries.length) {
      extraWallGeo = buildTangentFilteredBoundaryWalls(boundaryEntries, trackProgress, {
        skipEdge: meta.skipBoundaryEdge || null
      });
    }

    const surfaceData = mergeGeometriesForBVH(surfaceEntries);
    const wallData = mergeGeometriesForBVH(wallEntries, extraWallGeo ? [extraWallGeo] : []);

    const raycaster = new THREE.Raycaster();
    raycaster.firstHitOnly = true;
    const downVec = new THREE.Vector3(0, -1, 0);
    const rayOrigin = new THREE.Vector3();

    function sampleGround(x, yAbove, z) {
      rayOrigin.set(x, yAbove, z);
      raycaster.set(rayOrigin, downVec);
      raycaster.near = 0;
      raycaster.far = 30;
      const hits = raycaster.intersectObject(surfaceData.mesh, false);
      if (!hits.length) return null;
      const h = hits[0];
      const tag = surfaceData.surfaceTags[h.faceIndex] ?? SURFACE.ROAD;
      return { y: h.point.y, normal: h.face.normal, surface: tag };
    }

    function probeWall(origin, dir, maxDist) {
      raycaster.set(origin, dir);
      raycaster.near = 0;
      raycaster.far = maxDist;
      const hits = raycaster.intersectObject(wallData.mesh, false);
      if (!hits.length) return null;
      return hits[0];
    }

    const camRaycaster = new THREE.Raycaster();
    camRaycaster.firstHitOnly = true;
    const _camOrigin = new THREE.Vector3();
    const _camVec = new THREE.Vector3();
    const _camMeshes = [wallData.mesh, surfaceData.mesh];

    function resolveCameraPos(carPos, desiredPos) {
      _camOrigin.set(carPos.x, carPos.y + 0.92, carPos.z);
      _camVec.subVectors(desiredPos, _camOrigin);
      const fullDist = _camVec.length();
      if (fullDist < 1.2) return desiredPos;
      _camVec.divideScalar(fullDist);

      camRaycaster.set(_camOrigin, _camVec);
      camRaycaster.near = 0.6;
      camRaycaster.far = fullDist;
      const hits = camRaycaster.intersectObjects(_camMeshes, false);
      if (hits.length && hits[0].distance < fullDist - 0.15) {
        const safeDist = Math.max(1.15, hits[0].distance - 0.38);
        desiredPos.copy(_camOrigin).addScaledVector(_camVec, safeDist);
      }
      return desiredPos;
    }

    function setGantryLights(stage, go = false) {
      if (!meta.hasGantryLights) return;
      const offColor = 0x1c1e24;
      if (gantryLights.red) gantryLights.red.color.setHex(!go && stage >= 1 && stage <= 2 ? 0xff1e1e : offColor);
      if (gantryLights.yellow) gantryLights.yellow.color.setHex(!go && stage >= 3 ? 0xffc400 : offColor);
      if (gantryLights.green) gantryLights.green.color.setHex(go ? 0x18f048 : offColor);
    }

    setGantryLights(0, true);

    const trackObj = {
      id: meta.id,
      meta,
      progress: trackProgress,
      root: optimizedTrack,
      sampleGround,
      probeWall,
      resolveCameraPos,
      setGantryLights
    };
    loadedTracksCache.set(meta.id, trackObj);
    return trackObj;
  })();

  pendingTracksCache.set(meta.id, buildPromise);
  try {
    const trackObj = await buildPromise;
    if (attachToScene && !trackObj.root.parent) scene.add(trackObj.root);
    return trackObj;
  } finally {
    pendingTracksCache.delete(meta.id);
  }
}
