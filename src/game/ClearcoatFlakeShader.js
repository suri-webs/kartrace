import * as THREE from 'three';
import { WEATHER_RAIN } from './WeatherRain.js';
import { WATER_NIGHT } from './WaterMaterial.js';

const DEFAULT_FLAKE_CONFIG = Object.freeze({
  space: 'object',
  flakeScale: 74.0,
  flakeIntensity: 0.56,
  flakeSparkle: 0.92,
  flopStrength: 0.16,
  orangePeel: 0.01,
  isRoadWetCoat: false
});

function normalizeFlakeConfig(config = {}) {
  const space = config.space === 'world' ? 'world' : 'object';
  return {
    space,
    flakeScale: Number.isFinite(config.flakeScale) ? config.flakeScale : DEFAULT_FLAKE_CONFIG.flakeScale,
    flakeIntensity: Number.isFinite(config.flakeIntensity) ? config.flakeIntensity : DEFAULT_FLAKE_CONFIG.flakeIntensity,
    flakeSparkle: Number.isFinite(config.flakeSparkle) ? config.flakeSparkle : DEFAULT_FLAKE_CONFIG.flakeSparkle,
    flopStrength: Number.isFinite(config.flopStrength) ? config.flopStrength : DEFAULT_FLAKE_CONFIG.flopStrength,
    orangePeel: Number.isFinite(config.orangePeel) ? config.orangePeel : DEFAULT_FLAKE_CONFIG.orangePeel,
    isRoadWetCoat: Boolean(config.isRoadWetCoat)
  };
}

function getFlakeProgramKey(cfg) {
  const space = cfg?.space === 'world' ? 'world' : 'obj';
  const kind = cfg?.isRoadWetCoat ? 'road' : 'paint';
  return `clearcoat_flake_v2_${space}_${kind}`;
}

const GLSL_VERTEX_PARS = /* glsl */ `
varying vec3 vCfFlakePos;
varying vec3 vCfAxisX;
varying vec4 vCfAxisY;
`;

const GLSL_FRAGMENT_PARS = /* glsl */ `
uniform float uCfFlakeScale;
uniform float uCfFlakeIntensity;
uniform float uCfSparkle;
uniform float uCfFlopStrength;
uniform float uCfOrangePeel;
uniform float uCfRainMix;
uniform float uCfNightMix;
varying vec3 vCfFlakePos;
varying vec3 vCfAxisX;
varying vec4 vCfAxisY;

vec3 cfHash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}

float cfHash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float cfValueNoise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = cfHash21(i);
  float b = cfHash21(i + vec2(1.0, 0.0));
  float c = cfHash21(i + vec2(0.0, 1.0));
  float d = cfHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float cfPuddleFbm(vec2 p) {
  float v = 0.62 * cfValueNoise2D(p);
  v += 0.38 * cfValueNoise2D(p * 2.13 + vec2(13.4, 27.9));
  return v;
}

// Dual staggered BCC 3D lattice evaluates smooth circular flakes with 2 hashes/octave
void cfEvalFlakeLayer(vec3 p, float scale, float pxMeters, float seedOffset, out float outMask, out vec3 outTilt, out float outRandSeed) {
  vec3 q = p * scale;
  float pxCells = pxMeters * scale;
  float aa = 1.0 - smoothstep(0.28, 0.88, pxCells);
  outMask = 0.0;
  outTilt = vec3(0.0);
  outRandSeed = 0.0;
  if (aa <= 0.002) return;

  float edgeSoft = max(0.045, min(0.22, pxCells * 0.42));

  vec3 idA = floor(q);
  vec3 fA = fract(q);
  vec3 hA = cfHash33(idA + vec3(seedOffset));
  vec3 cA = 0.27 + 0.46 * hA;
  float dA = length(fA - cA);

  vec3 qB = q + vec3(0.5);
  vec3 idB = floor(qB);
  vec3 fB = fract(qB);
  vec3 hB = cfHash33(idB + vec3(seedOffset + 19.37, seedOffset + 7.13, seedOffset + 41.91));
  vec3 cB = 0.27 + 0.46 * hB;
  float dB = length(fB - cB);

  bool useA = dA <= dB;
  float dMin = useA ? dA : dB;
  vec3 hSel = useA ? hA : hB;
  vec3 idSel = useA ? idA : idB;

  float rad = 0.145 + 0.075 * fract(hSel.x * 17.3 + hSel.y * 9.1);
  float mask = 1.0 - smoothstep(rad - edgeSoft, rad + edgeSoft, dMin);
  outMask = mask * aa;

  vec3 dirSeed = cfHash33(idSel + (useA ? vec3(3.1, 11.7, 29.3) : vec3(47.9, 5.3, 61.1)));
  vec3 tilt = dirSeed * 2.0 - 1.0;
  float lenSq = dot(tilt, tilt);
  outTilt = lenSq > 0.0001 ? tilt * inversesqrt(lenSq) : vec3(0.0, 1.0, 0.0);
  outRandSeed = fract(dirSeed.x * 23.17 + dirSeed.y * 11.43 + dirSeed.z * 7.89);
}
`;

function buildVertexPositionInject(space) {
  if (space === 'world') {
    return /* glsl */ `
vec4 cfWorldPos = modelMatrix * vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  cfWorldPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
#endif
vCfFlakePos = cfWorldPos.xyz;
vCfAxisX = normalize(viewMatrix[0].xyz);
vec3 cfWorldAy = normalize(viewMatrix[1].xyz);
vec3 cfWorldAz = normalize(viewMatrix[2].xyz);
float cfWorldParity = dot(cross(vCfAxisX, cfWorldAy), cfWorldAz) < 0.0 ? -1.0 : 1.0;
vCfAxisY = vec4(cfWorldAy, cfWorldParity);
#include <project_vertex>
`;
  }
  return /* glsl */ `
vec3 cfScale = vec3(
  length(modelMatrix[0].xyz),
  length(modelMatrix[1].xyz),
  length(modelMatrix[2].xyz)
);
vCfFlakePos = transformed * max(cfScale, vec3(0.001));
vec3 cfObjAx = (modelViewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz;
vec3 cfObjAy = (modelViewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
vec3 cfObjAz = (modelViewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz;
vCfAxisX = normalize(cfObjAx + vec3(1e-6, 0.0, 0.0));
vec3 cfNormAy = normalize(cfObjAy + vec3(0.0, 1e-6, 0.0));
vec3 cfNormAz = normalize(cfObjAz + vec3(0.0, 0.0, 1e-6));
float cfObjParity = dot(cross(vCfAxisX, cfNormAy), cfNormAz) < 0.0 ? -1.0 : 1.0;
vCfAxisY = vec4(cfNormAy, cfObjParity);
#include <project_vertex>
`;
}

const GLSL_FRAGMENT_NORMAL_INJECT = /* glsl */ `
#include <clearcoat_normal_fragment_maps>
vec3 cfDx = dFdx(vCfFlakePos);
vec3 cfDy = dFdy(vCfFlakePos);
float cfPxMeters = max(max(length(cfDx), length(cfDy)), 0.0005);
float cfViewDist = length(vViewPosition);
#ifdef CF_ROAD_COAT
  float cfNearFade = 1.0 - smoothstep(10.0, 22.0, cfViewDist);
#else
  float cfNearFade = 1.0 - smoothstep(14.0, 34.0, cfViewDist);
#endif

float cfMaskMed = 0.0;
vec3 cfTiltMed = vec3(0.0);
float cfSeedMed = 0.0;
float cfMaskFine = 0.0;
vec3 cfTiltFine = vec3(0.0);
float cfSeedFine = 0.0;

float cfHasFlakes = step(0.001, uCfFlakeIntensity) * cfNearFade;
if (cfHasFlakes > 0.001) {
  cfEvalFlakeLayer(vCfFlakePos, uCfFlakeScale, cfPxMeters, 0.0, cfMaskMed, cfTiltMed, cfSeedMed);
  #ifndef CF_ROAD_COAT
    cfEvalFlakeLayer(vCfFlakePos + vec3(0.17, 0.43, 0.71), uCfFlakeScale * 1.92, cfPxMeters, 73.1, cfMaskFine, cfTiltFine, cfSeedFine);
  #endif
}

vec3 cfAx = normalize(vCfAxisX);
vec3 cfAy = normalize(vCfAxisY.xyz - cfAx * dot(vCfAxisY.xyz, cfAx));
vec3 cfAz = normalize(cross(cfAx, cfAy)) * vCfAxisY.w;

vec3 cfTiltSpace = cfTiltMed * cfMaskMed + cfTiltFine * (cfMaskFine * 0.65);
vec3 cfTiltView = cfAx * cfTiltSpace.x + cfAy * cfTiltSpace.y + cfAz * cfTiltSpace.z;

float cfColorMax = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
float cfPaintMask = smoothstep(0.015, 0.085, cfColorMax);
#ifdef CF_ROAD_COAT
  cfPaintMask = mix(0.68, 1.0, cfPaintMask);
#endif
float cfMatteMask = 1.0 - smoothstep(0.68, 0.92, roughnessFactor) * (1.0 - metalnessFactor);
float cfCombinedMask = clamp(cfMaskMed + cfMaskFine * 0.72, 0.0, 1.0) * cfPaintMask * cfMatteMask * cfNearFade;

// Keep clearcoatNormal mirror-smooth while tilting only the basecoat metallic layer!
if (uCfFlakeIntensity > 0.001 && cfCombinedMask > 0.001) {
  float cfTiltGain = 0.22;
  #ifdef CF_ROAD_COAT
    cfTiltGain = 0.08;
  #endif
  normal = normalize(normal + cfTiltView * (uCfFlakeIntensity * cfTiltGain * cfCombinedMask));
  roughnessFactor = clamp(roughnessFactor - cfCombinedMask * 0.045 * uCfFlakeIntensity, 0.055, 0.98);
  #ifndef CF_ROAD_COAT
    metalnessFactor = clamp(metalnessFactor + cfCombinedMask * 0.24 * uCfFlakeIntensity, 0.0, 0.96);
  #endif
}

// Micro metallic/candy Fresnel flop (deeper saturated sheen at grazing angles)
vec3 cfViewDirNorm = normalize(vViewPosition);
float cfNdotV = saturate(dot(normalize(normal), cfViewDirNorm));
if (uCfFlopStrength > 0.001) {
  float cfOneMinus = 1.0 - cfNdotV;
  float cfFlop = cfOneMinus * cfOneMinus * uCfFlopStrength;
  diffuseColor.rgb *= mix(1.0, 0.80, cfFlop);
}

#ifdef USE_CLEARCOAT
  #ifndef CF_ROAD_COAT
    if (uCfOrangePeel > 0.0005 && cfViewDist < 6.5) {
      float cfPeelFade = (1.0 - smoothstep(2.2, 6.5, cfViewDist)) * uCfOrangePeel;
      float cfNx = cfValueNoise2D(vCfFlakePos.xy * 18.0 + vCfFlakePos.z * 9.0) - 0.5;
      float cfNy = cfValueNoise2D(vCfFlakePos.yz * 18.0 + vCfFlakePos.x * 9.0 + 31.7) - 0.5;
      vec3 cfPeelVec = (cfAx * cfNx + cfAy * cfNy) * cfPeelFade;
      clearcoatNormal = normalize(clearcoatNormal + cfPeelVec);
    }
  #endif
#endif
`;

const GLSL_FRAGMENT_ROAD_WET_INJECT = /* glsl */ `
#include <lights_physical_fragment>
#ifdef CF_ROAD_COAT
  float cfDryGlint = cfCombinedMask * 0.08 * uCfFlakeIntensity;
  float cfWetAmt = clamp(uCfRainMix, 0.0, 1.0);
  float cfPuddleRaw = 0.0;
  float cfPuddleMask = 0.0;
  if (cfWetAmt > 0.01) {
    cfPuddleRaw = cfPuddleFbm(vCfFlakePos.xz * 0.082);
    cfPuddleMask = smoothstep(0.42 - cfWetAmt * 0.14, 0.68 - cfWetAmt * 0.06, cfPuddleRaw) * cfWetAmt;
    float cfDamp = cfWetAmt * 0.48 + cfPuddleMask * 0.52;
    material.diffuseColor *= mix(1.0, mix(0.76, 0.62, cfPuddleMask), cfWetAmt * 0.72);
    material.roughness = mix(material.roughness, mix(0.42, 0.14, cfPuddleMask), cfWetAmt * 0.85);
    #ifdef USE_CLEARCOAT
      float cfUpAlign = clamp(dot(normalize(normal), normalize(viewMatrix[1].xyz)), 0.0, 1.0);
      float cfTopFactor = smoothstep(0.35, 0.85, cfUpAlign);
      float cfCoatTarget = mix(material.clearcoat, mix(0.24, 0.86, cfPuddleMask), cfWetAmt * mix(0.35, 1.0, cfTopFactor));
      material.clearcoat = clamp(cfCoatTarget + cfDryGlint, 0.04, 0.94);
      material.clearcoatRoughness = clamp(mix(material.clearcoatRoughness, mix(0.22, 0.055, cfPuddleMask), cfWetAmt), 0.045, 0.55);
    #endif
  } else {
    #ifdef USE_CLEARCOAT
      material.clearcoat = clamp(material.clearcoat + cfDryGlint, 0.04, 0.42);
    #endif
  }
#endif
`;

const GLSL_FRAGMENT_SPARKLE_INJECT = /* glsl */ `
#ifndef CF_ROAD_COAT
if (uCfSparkle > 0.001 && uCfFlakeIntensity > 0.001 && cfCombinedMask > 0.001) {
  vec3 cfFlakeNorm = normalize(normal + cfTiltView * 0.42);
  vec3 cfRefl = reflect(-geometryViewDir, cfFlakeNorm);
  float cfGlintDot = 0.45 + 0.55 * saturate(dot(cfFlakeNorm, geometryViewDir));
  float cfGlintAlign = cfGlintDot * sqrt(cfGlintDot);
  float cfSubDot = 0.5 + 0.5 * dot(cfRefl, cfAx * (cfSeedMed * 2.0 - 1.0) + cfAy * (cfSeedFine * 2.0 - 1.0));
  float cfSubSq = cfSubDot * cfSubDot;
  float cfSubAlign = cfSubSq * cfSubSq;
  float cfBurst = smoothstep(0.32, 0.92, cfSeedMed * 0.65 + cfSeedFine * 0.35);
  float cfDirectLum = dot(reflectedLight.directSpecular + totalDiffuse, vec3(0.299, 0.587, 0.114));
  float cfIblLum = dot(reflectedLight.indirectSpecular, vec3(0.299, 0.587, 0.114));
  float cfLightEnergy = cfDirectLum * 0.95 + cfIblLum * 0.70;
  float cfGlintVal = cfCombinedMask * cfGlintAlign * (0.35 + 1.35 * cfBurst * cfSubAlign) * uCfSparkle * cfLightEnergy;
  vec3 cfFlakeTint = mix(vec3(1.0), clamp(diffuseColor.rgb * 1.65 + 0.12, 0.12, 1.0), 0.82);
  outgoingLight += cfFlakeTint * min(cfGlintVal, 0.16);
}
#endif
#include <opaque_fragment>
`;

/**
 * Installs our GPU Clearcoat Metallic Flake shader on a MeshPhysicalMaterial.
 * Stores config purely in JSON-safe userData so Three.js material.clone() stays valid.
 */
export function installClearcoatFlakeShader(mat, config = {}) {
  if (!mat) return mat;
  const normalized = normalizeFlakeConfig(config);
  mat.userData = mat.userData || {};
  mat.userData.flakeConfig = normalized;

  // Always keep clearcoat >= 0.02 so Three.js keeps USE_CLEARCOAT compiled with 0 runtime recompiles
  if ('clearcoat' in mat) {
    mat.clearcoat = Math.max(0.02, Number.isFinite(mat.clearcoat) ? mat.clearcoat : 0.78);
  }
  if ('clearcoatRoughness' in mat) {
    mat.clearcoatRoughness = Number.isFinite(mat.clearcoatRoughness) ? mat.clearcoatRoughness : 0.10;
  }

  mat.customProgramCacheKey = () => getFlakeProgramKey(mat.userData?.flakeConfig || normalized);
  mat.onBeforeCompile = (shader) => {
    const cfg = normalizeFlakeConfig(mat.userData?.flakeConfig || normalized);
    shader.uniforms.uCfFlakeScale = { value: cfg.flakeScale };
    shader.uniforms.uCfFlakeIntensity = { value: cfg.flakeIntensity };
    shader.uniforms.uCfSparkle = { value: cfg.flakeSparkle };
    shader.uniforms.uCfFlopStrength = { value: cfg.flopStrength };
    shader.uniforms.uCfOrangePeel = { value: cfg.orangePeel };
    shader.uniforms.uCfRainMix = WEATHER_RAIN;
    shader.uniforms.uCfNightMix = WATER_NIGHT;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GLSL_VERTEX_PARS}`)
      .replace('#include <project_vertex>', buildVertexPositionInject(cfg.space));

    const roadDefine = cfg.isRoadWetCoat ? '#define CF_ROAD_COAT\n' : '';
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${roadDefine}${GLSL_FRAGMENT_PARS}`)
      .replace('#include <clearcoat_normal_fragment_maps>', GLSL_FRAGMENT_NORMAL_INJECT)
      .replace('#include <lights_physical_fragment>', GLSL_FRAGMENT_ROAD_WET_INJECT)
      .replace('#include <opaque_fragment>', GLSL_FRAGMENT_SPARKLE_INJECT);
  };
  mat.needsUpdate = true;
  return mat;
}

const PHYSICAL_COPY_PROPS = [
  'name', 'color', 'map', 'alphaMap', 'alphaTest', 'aoMap', 'aoMapIntensity',
  'bumpMap', 'bumpScale', 'displacementMap', 'displacementScale', 'displacementBias',
  'emissive', 'emissiveMap', 'emissiveIntensity',
  'envMap', 'envMapIntensity', 'flatShading', 'fog',
  'lightMap', 'lightMapIntensity',
  'metalness', 'metalnessMap',
  'normalMap', 'normalMapType', 'normalScale',
  'opacity', 'transparent', 'depthWrite', 'depthTest', 'side',
  'roughness', 'roughnessMap',
  'vertexColors', 'wireframe',
  'ior', 'reflectivity', 'specularIntensity', 'specularColor',
  'clearcoat', 'clearcoatRoughness', 'clearcoatMap', 'clearcoatRoughnessMap',
  'clearcoatNormalMap', 'clearcoatNormalScale',
  'sheen', 'sheenRoughness', 'sheenColor',
  'iridescence', 'iridescenceIOR', 'iridescenceThicknessRange'
];

/**
 * Upgrades any MeshStandardMaterial / MeshLambertMaterial / MeshPhysicalMaterial
 * to a MeshPhysicalMaterial configured with Clearcoat + Metallic Flake GLSL.
 */
export function upgradeToClearcoatFlakeMaterial(srcMat, options = {}) {
  if (!srcMat) return null;
  let phys = srcMat;
  if (!srcMat.isMeshPhysicalMaterial) {
    phys = new THREE.MeshPhysicalMaterial();
    for (const key of PHYSICAL_COPY_PROPS) {
      const val = srcMat[key];
      if (val === undefined) continue;
      if (val && typeof val.copy === 'function' && phys[key] && typeof phys[key].copy === 'function') {
        phys[key].copy(val);
      } else {
        phys[key] = val;
      }
    }
    if (srcMat.isMeshLambertMaterial) {
      // Lambert has no PBR roughness/metalness props; choose clean calibrated defaults unless overridden
      phys.roughness = 0.72;
      phys.metalness = 0.04;
    }
    phys.userData = srcMat.userData ? JSON.parse(JSON.stringify(srcMat.userData)) : {};
  } else if (options.clone) {
    phys = srcMat.clone();
  }

  if (options.color !== undefined) phys.color.set(options.color);
  if (options.roughness !== undefined) phys.roughness = options.roughness;
  if (options.metalness !== undefined) phys.metalness = options.metalness;
  if (options.envMapIntensity !== undefined) phys.envMapIntensity = options.envMapIntensity;
  if (options.clearcoat !== undefined) phys.clearcoat = options.clearcoat;
  if (options.clearcoatRoughness !== undefined) phys.clearcoatRoughness = options.clearcoatRoughness;
  if (options.ior !== undefined) phys.ior = options.ior;
  if (options.specularIntensity !== undefined) phys.specularIntensity = options.specularIntensity;
  if (options.specularColor !== undefined) phys.specularColor.set(options.specularColor);

  return installClearcoatFlakeShader(phys, options.flakeConfig || options);
}

// =========================================================================
// PER-MAP DAY & NIGHT PMREM CUBEMAP ENVIRONMENT GENERATOR (CACHED)
// =========================================================================
const ENV_PRESETS = {
  gp: {
    day: { zenith: 0x3b86e0, horizon: 0xcfe8ff, ground: 0x3d4856, sunCol: 0xfff3d6, sunPos: [20, 26, 16], fillCol: 0xaad4ff },
    night: { zenith: 0x050a18, horizon: 0x162b52, ground: 0x0a0f18, sunCol: 0xbcd8ff, sunPos: [-16, 24, -14], fillCol: 0x3a64a8 }
  },
  city: {
    day: { zenith: 0x3376c8, horizon: 0xd8ecff, ground: 0x454b58, sunCol: 0xfff2dc, sunPos: [18, 28, 12], fillCol: 0x99ccff },
    night: { zenith: 0x040814, horizon: 0x1b2e5a, ground: 0x0c1020, sunCol: 0xcce2ff, sunPos: [14, 24, -18], fillCol: 0x38bdf8, accent: 0xf472b6 }
  },
  lowpoly: {
    day: { zenith: 0x4a78c4, horizon: 0xffd19c, ground: 0x6b5642, sunCol: 0xffdc9a, sunPos: [24, 15, 18], fillCol: 0xffb878 },
    night: { zenith: 0x070a1c, horizon: 0x241d46, ground: 0x100d1a, sunCol: 0xd4dcff, sunPos: [-18, 22, 14], fillCol: 0x6366f1 }
  },
  hd: {
    day: { zenith: 0x2b86e6, horizon: 0xc8f4ff, ground: 0x1f6b7a, sunCol: 0xfff7e2, sunPos: [16, 29, 20], fillCol: 0x7dd3fc },
    night: { zenith: 0x040b18, horizon: 0x0e3456, ground: 0x061a2a, sunCol: 0xc6e8ff, sunPos: [-12, 26, -18], fillCol: 0x22d3ee }
  },
  njxz: {
    day: { zenith: 0x4c8fe2, horizon: 0xffe4ec, ground: 0x4e6452, sunCol: 0xfff0e6, sunPos: [20, 24, 16], fillCol: 0xfbcfe8 },
    night: { zenith: 0x060a1b, horizon: 0x211e4a, ground: 0x0c131d, sunCol: 0xdbeafe, sunPos: [15, 25, -15], fillCol: 0xa78bfa }
  },
  xszy: {
    day: { zenith: 0x2e82de, horizon: 0xdcf4ff, ground: 0x9b8662, sunCol: 0xfff5d8, sunPos: [19, 28, 17], fillCol: 0xbae6fd },
    night: { zenith: 0x050919, horizon: 0x172b52, ground: 0x141720, sunCol: 0xcce4ff, sunPos: [-14, 26, -16], fillCol: 0x60a5fa }
  }
};

const _rendererEnvCaches = new WeakMap();
const _rendererPmremPool = new WeakMap();

export function getMapEnvironmentTexture(renderer, mapMeta = null, isNight = false) {
  // Gracefully return null in headless Node verification scripts using mock renderer
  if (!renderer || typeof renderer.render !== 'function' || typeof THREE.PMREMGenerator !== 'function') {
    return null;
  }
  const mapId = typeof mapMeta === 'string' ? mapMeta : (mapMeta?.id || 'gp');
  const modeKey = isNight ? 'night' : 'day';
  const cacheKey = `${mapId}_${modeKey}`;

  let cache = _rendererEnvCaches.get(renderer);
  if (!cache) {
    cache = new Map();
    _rendererEnvCaches.set(renderer, cache);
  }
  const existing = cache.get(cacheKey);
  if (existing) return existing.texture;

  const palette = (ENV_PRESETS[mapId] || ENV_PRESETS.gp)[modeKey];
  let pmrem = _rendererPmremPool.get(renderer);
  if (!pmrem) {
    pmrem = new THREE.PMREMGenerator(renderer);
    _rendererPmremPool.set(renderer, pmrem);
  }
  const envScene = new THREE.Scene();

  // Gradient dome built with vertex colors so sky-to-horizon-to-ground transitions reflect crisply
  const domeGeo = new THREE.SphereGeometry(48, 32, 20);
  const posAttr = domeGeo.attributes.position;
  const colArr = new Float32Array(posAttr.count * 3);
  const cZenith = new THREE.Color(palette.zenith);
  const cHorizon = new THREE.Color(palette.horizon);
  const cGround = new THREE.Color(palette.ground);
  const cTmp = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const yNorm = THREE.MathUtils.clamp(posAttr.getY(i) / 48, -1, 1);
    if (yNorm >= 0) {
      const t = Math.pow(yNorm, 0.58);
      cTmp.copy(cHorizon).lerp(cZenith, t);
    } else {
      const t = Math.pow(-yNorm, 0.55);
      cTmp.copy(cHorizon).lerp(cGround, t);
    }
    colArr[i * 3] = cTmp.r;
    colArr[i * 3 + 1] = cTmp.g;
    colArr[i * 3 + 2] = cTmp.b;
  }
  domeGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
  const domeMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false });
  const domeMesh = new THREE.Mesh(domeGeo, domeMat);
  envScene.add(domeMesh);

  // High-contrast studio/sky reflection arcs & bright key sun/moon disc for razor-sharp clearcoat highlights
  const stripGeo = new THREE.SphereGeometry(4.2, 16, 12);
  const keyColor = new THREE.Color(palette.sunCol).multiplyScalar(isNight ? 2.4 : 3.2);
  const keyMat = new THREE.MeshBasicMaterial({ color: keyColor, fog: false });
  const keyDisc = new THREE.Mesh(stripGeo, keyMat);
  keyDisc.position.set(palette.sunPos[0], palette.sunPos[1], palette.sunPos[2]);
  envScene.add(keyDisc);

  // Overhead cloud / specular ribbon strips so rounded car roofs & fenders show sleek automotive highlight bands
  const arcGeo = new THREE.BoxGeometry(26, 2.2, 6);
  const fillColor = new THREE.Color(palette.fillCol).multiplyScalar(isNight ? 1.15 : 1.75);
  const fillMat = new THREE.MeshBasicMaterial({ color: fillColor, fog: false });
  const arcA = new THREE.Mesh(arcGeo, fillMat);
  arcA.position.set(-14, 22, -16);
  arcA.lookAt(0, 0, 0);
  envScene.add(arcA);

  const arcB = new THREE.Mesh(arcGeo, fillMat);
  arcB.position.set(18, 16, -20);
  arcB.scale.set(0.8, 0.85, 0.8);
  arcB.lookAt(0, 0, 0);
  envScene.add(arcB);

  let accentMat = null;
  if (palette.accent) {
    accentMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(palette.accent).multiplyScalar(1.35),
      fog: false
    });
    const arcC = new THREE.Mesh(arcGeo, accentMat);
    arcC.position.set(-20, 10, 18);
    arcC.scale.set(0.7, 0.6, 0.7);
    arcC.lookAt(0, 0, 0);
    envScene.add(arcC);
  }

  // Horizon shimmer ring gives unmistakable clearcoat horizon line across car doors & side panels
  const ringGeo = new THREE.CylinderGeometry(44, 44, 3.2, 48, 1, true);
  const ringCol = new THREE.Color(palette.horizon).multiplyScalar(isNight ? 1.15 : 1.45);
  const ringMat = new THREE.MeshBasicMaterial({ color: ringCol, side: THREE.BackSide, fog: false });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.position.y = 1.8;
  envScene.add(ringMesh);

  const rt = pmrem.fromScene(envScene, 0.025);

  domeGeo.dispose();
  domeMat.dispose();
  stripGeo.dispose();
  keyMat.dispose();
  arcGeo.dispose();
  fillMat.dispose();
  if (accentMat) accentMat.dispose();
  ringGeo.dispose();
  ringMat.dispose();

  cache.set(cacheKey, rt);
  return rt.texture;
}
