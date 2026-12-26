import * as THREE from 'three';
import { EXTRACTED_TRACK_PATHS } from '../data/extractedTrackPaths.js';
import {
  createStandardMapConfig,
  matchesAny,
  buildTangentFilteredBoundaryWalls,
  buildCombinedBarrierWalls
} from './mapBase.js';
import { WATER_TIME } from '../game/WaterMaterial.js';

const FOUNTAIN_X = -15.88;
const FOUNTAIN_Z = -218.06;
const FOUNTAIN_CURB_R = 14.95;

// Build plaza approach/exit basis from the clean straight segments before (pt 103) & after (pt 111) the fountain
const RAW_PTS = EXTRACTED_TRACK_PATHS.map_xszy_03.pts;
const P_ENTRY = RAW_PTS[103];
const P_EXIT = RAW_PTS[111];
const PLAZA_DX = P_EXIT[0] - P_ENTRY[0];
const PLAZA_DZ = P_EXIT[2] - P_ENTRY[2];
const PLAZA_LEN = Math.hypot(PLAZA_DX, PLAZA_DZ) || 1;
const PLAZA_FWD_X = PLAZA_DX / PLAZA_LEN;
const PLAZA_FWD_Z = PLAZA_DZ / PLAZA_LEN;
const PLAZA_RIGHT_X = -PLAZA_FWD_Z;
const PLAZA_RIGHT_Z = PLAZA_FWD_X;

function buildFountainArcPoints(side = 1, includeEndpointCaps = false) {
  const arc = [];
  if (includeEndpointCaps) arc.push(P_ENTRY);
  const aStart = Math.atan2(P_ENTRY[0] - FOUNTAIN_X, P_ENTRY[2] - FOUNTAIN_Z);
  const aEnd = Math.atan2(P_EXIT[0] - FOUNTAIN_X, P_EXIT[2] - FOUNTAIN_Z);
  let dAng = aEnd - aStart;
  if (side > 0 && dAng < 0) dAng += Math.PI * 2;
  if (side < 0 && dAng > 0) dAng -= Math.PI * 2;

  const rStart = Math.hypot(P_ENTRY[0] - FOUNTAIN_X, P_ENTRY[2] - FOUNTAIN_Z);
  const rEnd = Math.hypot(P_EXIT[0] - FOUNTAIN_X, P_EXIT[2] - FOUNTAIN_Z);
  const yStart = P_ENTRY[1];
  const yEnd = P_EXIT[1];

  const steps = 12;
  for (let k = 1; k < steps; k++) {
    const u = k / steps;
    const bell = Math.sin(u * Math.PI);
    const r = THREE.MathUtils.lerp(rStart, rEnd, u) * (1 - bell * 0.92) + 21.8 * (bell * 0.92);
    const ang = aStart + dAng * u;
    const y = THREE.MathUtils.lerp(yStart, yEnd, u);
    arc.push([
      Number((FOUNTAIN_X + Math.sin(ang) * r).toFixed(3)),
      Number(y.toFixed(3)),
      Number((FOUNTAIN_Z + Math.cos(ang) * r).toFixed(3))
    ]);
  }
  if (includeEndpointCaps) arc.push(P_EXIT);
  return arc;
}

function buildFountainBypassPoints() {
  const out = [];
  for (let i = 0; i <= 103; i++) out.push(RAW_PTS[i]);
  out.push(...buildFountainArcPoints(1, false));
  for (let i = 111; i < RAW_PTS.length; i++) out.push(RAW_PTS[i]);
  return out;
}

const CLEAN_PLAZA_POINTS = buildFountainBypassPoints();
const LEFT_PLAZA_MINIMAP_BRANCH = buildFountainArcPoints(-1, true);

function clampOutsideFountain(x, z, sideHint = 1, minRadius = 18.2) {
  const rx = x - FOUNTAIN_X;
  const rz = z - FOUNTAIN_Z;
  const d = Math.hypot(rx, rz);
  if (d >= minRadius) return { x, z };
  if (d < 0.05) {
    return {
      x: FOUNTAIN_X + PLAZA_RIGHT_X * sideHint * minRadius,
      z: FOUNTAIN_Z + PLAZA_RIGHT_Z * sideHint * minRadius
    };
  }
  const scale = minRadius / d;
  return {
    x: FOUNTAIN_X + rx * scale,
    z: FOUNTAIN_Z + rz * scale
  };
}

function buildFountainCurbWall() {
  const segs = 36;
  const yBot = 21.8;
  const yTop = 26.8;
  const verts = [];
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const x0 = FOUNTAIN_X + Math.sin(a0) * FOUNTAIN_CURB_R;
    const z0 = FOUNTAIN_Z + Math.cos(a0) * FOUNTAIN_CURB_R;
    const x1 = FOUNTAIN_X + Math.sin(a1) * FOUNTAIN_CURB_R;
    const z1 = FOUNTAIN_Z + Math.cos(a1) * FOUNTAIN_CURB_R;
    verts.push(
      x0, yBot, z0, x1, yBot, z1, x1, yTop, z1,
      x0, yBot, z0, x1, yTop, z1, x0, yTop, z0
    );
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  return geo;
}

function mergeRawWallGeos(geos) {
  const valid = geos.filter((g) => g?.attributes?.position?.count > 0);
  if (!valid.length) return null;
  let total = 0;
  for (const g of valid) total += g.attributes.position.count;
  const out = new Float32Array(total * 3);
  let off = 0;
  for (const g of valid) {
    const pa = g.attributes.position;
    if (pa.array instanceof Float32Array) {
      out.set(pa.array.subarray(0, pa.count * 3), off);
      off += pa.count * 3;
    } else {
      for (let i = 0; i < pa.count; i++) {
        out[off++] = pa.getX(i);
        out[off++] = pa.getY(i);
        out[off++] = pa.getZ(i);
      }
    }
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  return merged;
}

function buildFountainWaterDecor() {
  const group = new THREE.Group();
  group.name = 'sunny_plaza_fountain_water';

  // 1. Silky 360° cascading water curtain tucked neatly under the scalloped bowl lip (zero polka-dot blobs!)
  const curtainGeo = new THREE.CylinderGeometry(4.38, 5.20, 4.95, 40, 1, true);
  const curtainMat = new THREE.ShaderMaterial({
    uniforms: { uTime: WATER_TIME },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vnoise(vec2 p) {
        vec2 i = floor(p); vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      void main() {
        float t = uTime;
        // High X frequency / low Y frequency produces crisp silky vertical falling streaks (never dots!)
        float s1 = vnoise(vec2(vUv.x * 62.0, vUv.y * 1.9 + t * 1.65));
        float s2 = vnoise(vec2(vUv.x * 112.0 + 4.3, vUv.y * 3.1 + t * 2.55));
        float s3 = vnoise(vec2(vUv.x * 24.0 - 1.7, vUv.y * 1.2 + t * 1.15));
        float threads = s1 * 0.46 + s2 * 0.34 + s3 * 0.20;
        float fineStreak = smoothstep(0.46, 0.80, threads);
        float glint = smoothstep(0.66, 0.90, s2 * 0.65 + s1 * 0.35);

        // Bright aerated plunge-pool mist band right at basin contact + clean top roll-over fade
        float bottomMist = (1.0 - smoothstep(0.0, 0.26, vUv.y)) * (0.60 + 0.40 * s1);
        float topFade = smoothstep(1.0, 0.86, vUv.y);
        float topLipFoam = smoothstep(0.76, 0.92, vUv.y) * topFade * 0.65;

        // Subtle scalloped horizontal density variation matching the bowl flutes
        float flute = 0.78 + 0.22 * sin(vUv.x * 6.28318 * 12.0);
        vec3 deepWater = vec3(0.06, 0.56, 0.78);
        vec3 brightFoam = vec3(0.94, 0.99, 1.0);
        vec3 col = mix(deepWater, brightFoam, clamp(fineStreak * 0.68 + glint * 0.42 + bottomMist * 0.82 + topLipFoam, 0.0, 1.0));
        float alpha = clamp((0.36 + fineStreak * 0.36 + bottomMist * 0.34) * flute * topFade, 0.0, 0.88);
        gl_FragColor = vec4(col, alpha);
      }
    `
  });
  const curtain = new THREE.Mesh(curtainGeo, curtainMat);
  curtain.position.set(FOUNTAIN_X, 26.46, FOUNTAIN_Z);
  curtain.renderOrder = 2;
  group.add(curtain);

  // 2. Graceful frothy central fountain plume arcing cleanly from the top crown
  const jetGeo = new THREE.CylinderGeometry(0.42, 0.62, 3.8, 22, 1, true);
  const jetMat = new THREE.ShaderMaterial({
    uniforms: { uTime: WATER_TIME },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 pos = position;
        // Subtle natural fountain flare near the top crest
        float flare = sin(vUv.y * 3.14159);
        pos.x *= mix(0.72, 1.25, flare * 0.55 + vUv.y * 0.35);
        pos.z *= mix(0.72, 1.25, flare * 0.55 + vUv.y * 0.35);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vnoise(vec2 p) {
        vec2 i = floor(p); vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      void main() {
        float t = uTime;
        float s = vnoise(vec2(vUv.x * 36.0, vUv.y * 2.4 - t * 3.8));
        float sFine = vnoise(vec2(vUv.x * 68.0 + 2.1, vUv.y * 4.2 - t * 5.2));
        float spray = s * 0.55 + sFine * 0.45;
        float tipFade = 1.0 - smoothstep(0.55, 1.0, vUv.y);
        float baseFade = smoothstep(0.0, 0.16, vUv.y);
        vec3 col = mix(vec3(0.42, 0.86, 0.98), vec3(0.97, 0.99, 1.0), smoothstep(0.32, 0.78, spray + vUv.y * 0.32));
        float alpha = clamp((0.40 + 0.52 * spray) * tipFade * baseFade, 0.0, 0.88);
        gl_FragColor = vec4(col, alpha);
      }
    `
  });
  const jet = new THREE.Mesh(jetGeo, jetMat);
  jet.position.set(FOUNTAIN_X, 31.85, FOUNTAIN_Z);
  jet.renderOrder = 2;
  group.add(jet);

  // 3. Expanding foamy splash ring on the lower basin pool surface (y=24.08)
  const ringGeo = new THREE.RingGeometry(4.6, 6.8, 36);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.ShaderMaterial({
    uniforms: { uTime: WATER_TIME },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vec2 c = vUv - vec2(0.5);
        float r = length(c) * 2.0;
        float wave = 0.5 + 0.5 * sin(r * 22.0 - uTime * 5.2);
        float mask = smoothstep(0.62, 0.78, r) * (1.0 - smoothstep(0.86, 1.0, r));
        vec3 col = mix(vec3(0.55, 0.90, 0.98), vec3(0.98, 1.0, 1.0), wave);
        float alpha = mask * (0.45 + 0.38 * wave);
        gl_FragColor = vec4(col, alpha);
      }
    `
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.set(FOUNTAIN_X, 24.08, FOUNTAIN_Z);
  ring.renderOrder = 2;
  group.add(ring);

  return group;
}

export const SUNNY_PLAZA_MAP = createStandardMapConfig({
  id: 'xszy',
  name: 'Sunny Plaza',
  tag: 'SUNNY PLAZA',
  file: '/map_xszy_03_900th_model.glb',
  scale: 68,
  laneSpread: 2.2,
  gridFirstBack: 7.5,
  gridRowStep: 6.2,
  bucketCellSize: 180,
  isPointToPoint: false,
  speedScale: 0.42,
  accelScale: 0.50,
  maxCorridorWidth: 46.0,
  getMaxCorridorWidth(index, proj) {
    // Allow generous corridor across both left and right roundabout lanes of the Fountain Plaza
    const p = proj?.progress ?? 0;
    if (p >= 0.72 || p <= 0.08) return 58.0;
    return 44.0;
  },
  offtrackWallDist: 0,
  points: CLEAN_PLAZA_POINTS,
  minimapBranches: [LEFT_PLAZA_MINIMAP_BRANCH],
  hasGantryLights: false,
  autoBoundaryWalls: true,
  boundarySourceMats: ['road_xszy_001__0', 'xszy3_07'],
  buildBoundaryWalls(boundaryEntries = [], trackProgress = null) {
    const ribbonEntries = [];
    const curbEntries = [];
    for (const e of boundaryEntries) {
      if (e.objName?.startsWith('daoju')) continue;
      if (e.matName === 'road_xszy_001__0') ribbonEntries.push(e);
      else if (e.matName?.includes('xszy3_07')) curbEntries.push(e);
    }
    const ribbonGeo = ribbonEntries.length && trackProgress
      ? buildTangentFilteredBoundaryWalls(ribbonEntries, trackProgress, {
          minTangentDot: 0.62,
          minCenterDist: 4.5,
          maxYDelta: 6.5,
          skipEdge: (mx, _my, mz) => Math.hypot(mx - FOUNTAIN_X, mz - FOUNTAIN_Z) < 42.0
        })
      : null;
    const curbAndRibbonGeo = curbEntries.length
      ? buildCombinedBarrierWalls(curbEntries, trackProgress, {
          minDy: 0.45,
          maxNormalY: 0.42,
          minCenterDist: 5.5,
          maxYDiff: 4.0,
          ribbonGeo
        })
      : ribbonGeo;
    return mergeRawWallGeos([buildFountainCurbWall(), curbAndRibbonGeo]);
  },
  isValidSpawnPoint(x, z) {
    return Math.hypot(x - FOUNTAIN_X, z - FOUNTAIN_Z) >= FOUNTAIN_CURB_R + 2.2;
  },
  getAiAimOverride({ selfPos, proj, aimX, aimZ, lookDist = 10, gridSlot = 0 }) {
    if (!selfPos || !proj) return null;
    if (proj.progress < 0.78 || proj.progress > 0.96) return null;

    const relX = selfPos.x - FOUNTAIN_X;
    const relZ = selfPos.z - FOUNTAIN_Z;
    const dC = Math.hypot(relX, relZ);
    const along = relX * PLAZA_FWD_X + relZ * PLAZA_FWD_Z;
    if (dC > 46 || along < -46 || along > 24) return null;

    // Split AI bots cleanly between LEFT (-1) and RIGHT (+1) plaza roads around the central fountain
    const side = (Number(gridSlot) || 0) % 2 === 0 ? -1 : 1;
    const laneTier = Math.floor((Number(gridSlot) || 0) / 2);
    const rOrbit = 21.8 + laneTier * 2.8;

    let outX;
    let outZ;
    if (along < -17.5 || dC > rOrbit + 9.0) {
      // Smooth entry tangent onto Left or Right side of fountain without turning sharply into curb
      const entryForward = Math.max(-21.0, along + 10.5);
      const entryOut = Math.min(rOrbit * 0.92, Math.max(rOrbit * 0.58, (along + 42) * 0.78));
      outX = FOUNTAIN_X + PLAZA_FWD_X * entryForward + PLAZA_RIGHT_X * side * entryOut;
      outZ = FOUNTAIN_Z + PLAZA_FWD_Z * entryForward + PLAZA_RIGHT_Z * side * entryOut;
    } else {
      // Circular pure-pursuit orbit strictly around the chosen side of the fountain
      const ux = relX / (dC || 1);
      const uz = relZ / (dC || 1);
      const tanX = side * uz;
      const tanZ = -side * ux;
      const stepAng = THREE.MathUtils.clamp(lookDist / rOrbit, 0.24, 0.58);
      const cosA = Math.cos(stepAng);
      const sinA = Math.sin(stepAng);
      const pUx = ux * cosA + tanX * sinA;
      const pUz = uz * cosA + tanZ * sinA;
      outX = FOUNTAIN_X + pUx * rOrbit;
      outZ = FOUNTAIN_Z + pUz * rOrbit;

      if (along > 5.5) {
        const exitBlend = THREE.MathUtils.clamp((along - 5.5) / 14.0, 0, 1);
        outX = THREE.MathUtils.lerp(outX, aimX, exitBlend);
        outZ = THREE.MathUtils.lerp(outZ, aimZ, exitBlend);
      }
    }

    const clamped = clampOutsideFountain(outX, outZ, side, 18.4);
    return {
      aimX: clamped.x,
      aimZ: clamped.z,
      maxCornerSpeedMul: along > -28 && along < 16 ? 0.86 : 1.0
    };
  },
  clampAiTarget(x, z, gridSlot = 0) {
    const side = (Number(gridSlot) || 0) % 2 === 0 ? -1 : 1;
    return clampOutsideFountain(x, z, side, 18.4);
  },
  hideNodeCleanPrefixes: ['minimaproad', 'daoju02', 'xszy304shui2', 'xszy041shuibo'],
  hideMatPatterns: ['minimap', 'sky_sxzy3', 'map_daoju'],
  collisionOnlyMats: ['road_xszy_001__0'],
  roadPatterns: ['road_xszy_001__0', 'road_xszy3_01', 'road_xszy3_06', 'road_xszy3_06_1', 'road_xszy3_08', 'xszy3_09', 'xszy3_05'],
  curbPatterns: ['xszy3_07'],
  offtrackPatterns: ['xszy3_03'],
  waterMats: ['xszy3_4', 'xszy3_4_1'],
  waterStyle: { opacity: 0.78, shallow: 0x0d9ca8, deep: 0x064178, rippleScale: 0.36 },
  wallPatterns: ['xszy3_10', 'xszy3_12', 'xszy3_13', 'xszy3_14'],
  classifyObject(objName, matName) {
    const o = (objName || '').toLowerCase();
    const m = (matName || '').toLowerCase();
    if (o.startsWith('daoju_')) return 'visual';
    // Water surface meshes are visual-only so cars splash INTO the water and hit the real submerged ramp/lakebed below
    if (m.includes('xszy3_4') || o.includes('xszy3_04_shui') || o.includes('shuibo')) return 'visual';
    // Solid walls, fences, buildings, flower planters & center fountain pedestal (so cars slide cleanly around left/right instead of climbing the steep fountain cone)
    if (
      o.includes('_hulan') ||
      o.includes('_weiqiang') ||
      o.includes('xszy3_02_shuichi') ||
      o.includes('road_xszy3_01_shuichi') ||
      o.includes('_huapu') ||
      o.includes('_fangzi') ||
      o.includes('_shop_') ||
      o.includes('_qiang') ||
      o.includes('_station') ||
      o.includes('_gongmen') ||
      o.includes('_lupai') ||
      o.includes('_shugan') ||
      o.includes('_zhangpeng')
    ) {
      return 'wall';
    }
    if (o.startsWith('road_xszy3_qsd') || o.startsWith('road_xszy_001') || o.startsWith('road_xszy3_0') || o.startsWith('xszy3_05')) return 'road';
    if (matchesAny(m, this.roadPatterns)) return 'road';
    if (matchesAny(m, this.curbPatterns)) return 'curb';
    if (matchesAny(m, this.offtrackPatterns)) return 'offtrack';
    if (matchesAny(m, this.wallPatterns)) return 'wall';
    return 'visual';
  },
  environment: {
    skyColor: 0x99d6ff,
    fogNear: 240,
    fogFar: 720,
    sunIntensity: 1.65
  },
  roadLights: [
    { pos: [66.31, 29.86, -127.66], groundY: 22.68, curbY: 23.03, poolOffset: [1.9, -1.7], isStreetLamp: true },
    { pos: [80.74, 29.86, -141.24], groundY: 22.68, curbY: 23.03, poolOffset: [-1.9, 1.7], isStreetLamp: true },
    { pos: [118.90, 29.86, -95.98], groundY: 22.68, curbY: 23.03, poolOffset: [-1.9, 1.7], isStreetLamp: true },
    { pos: [104.55, 29.86, -83.48], groundY: 22.68, curbY: 23.03, poolOffset: [1.9, -1.7], isStreetLamp: true },
    { pos: [31.34, 29.86, -167.06], groundY: 22.68, curbY: 23.03, poolOffset: [1.9, -1.7], isStreetLamp: true },
    { pos: [46.28, 29.86, -181.07], groundY: 22.68, curbY: 23.03, poolOffset: [-1.9, 1.7], isStreetLamp: true },
    { pos: [124.28, 22.7, -32.72], groundY: 22.68, isHousePool: true, scale: 1.05 },
    { pos: [95.44, 22.7, 47.30], groundY: 22.68, isHousePool: true, scale: 1.05 },
    { pos: [-21.00, 22.7, 81.36], groundY: 22.68, isHousePool: true, scale: 1.05 },
    { pos: [-86.97, 22.7, -48.91], groundY: 22.70, isHousePool: true, scale: 1.05 },
    { pos: [-178.40, 22.7, -127.36], groundY: 22.72, isHousePool: true, scale: 1.05 }
  ],
  decorateTrack(root) {
    root.add(buildFountainWaterDecor());
  }
});
