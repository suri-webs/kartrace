import * as THREE from 'three';
import './style.css';
import uiFlagIconUrl from '../assets/images/ui/ui-flag-icon.png';
import { loadRaceTrack, getCachedTrackEntry, buildOutdoorEnvironment, getMapEnvironmentTexture, SURFACE } from './game/TrackLoader.js';
import { setWaterNightMode, WATER_NIGHT, getSharedNoiseTexture } from './game/WaterMaterial.js';
import { WeatherRain, WEATHER_RAIN } from './game/WeatherRain.js';
import { preloadCarModel, createCarInstance, setCarTextureAnisotropy, isCarModelLoaded } from './game/CarModel.js';
import { preloadRacerGirl, createRacerGirlInstance, isRacerGirlLoaded } from './game/RacerGirl.js';
import { TRACK_CATALOG, getTrackMeta } from './data/trackCatalog.js';
import { CAR_CATALOG, getCarMeta } from './data/carCatalog.js';
import { prefetchGlbAsset } from './game/AssetCache.js';
import {
  CHARACTER_CATALOG,
  getCharacterSpec,
  isCharacterUnlocked,
  unlockCharacterWithPassword,
  resolveVisibleCharacterId,
  getVisibleCharacterIds
} from './data/characterCatalog.js';
import { TrackProgress } from './game/TrackProgress.js';
import { CarPhysics } from './game/CarPhysics.js';
import { AIRacer } from './game/AIRacer.js';
import { ParticleFX } from './game/Particles.js';
import { AudioEngine } from './game/AudioEngine.js';
import { CameraRig } from './game/CameraRig.js';
import { WeaponSystem } from './game/WeaponSystem.js';
import { populateMenuThumbnails } from './game/ThumbnailStudio.js';
import { HUD, formatTime } from './ui/HUD.js';
import { SplitHUD } from './ui/SplitHUD.js';
import { GamepadManager } from './input/GamepadManager.js';
import { SocketClient, DEFAULT_LIVE_WS_URL } from './net/SocketClient.js';
import { RemoteRacer } from './game/RemoteRacer.js';
import { VoiceChat } from './net/VoiceChat.js';
import { createCarNameTag } from './game/NameTagSprite.js';

const canvas = document.getElementById('game-canvas');
let _viewW = window.innerWidth || 1280;
let _viewH = window.innerHeight || 720;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.0));
renderer.setSize(_viewW, _viewH);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.shadowMap.enabled = false;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.type = THREE.PCFShadowMap;
setCarTextureAnisotropy(renderer.capabilities.getMaxAnisotropy());

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8bb6e2);
scene.fog = new THREE.FogExp2(0xa7c4e3, 0.00042);
scene.environment = getMapEnvironmentTexture(renderer, 'gp', false) || buildOutdoorEnvironment(renderer);

const camera = new THREE.PerspectiveCamera(64, window.innerWidth / window.innerHeight, 0.14, 700);

// Pre-baked HD sky dome textures (single texture lookup per frame -> photorealistic & zero FPS drop!)
function createSkyTexture() {
  const W = 2048;
  const H = 1024;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0.0, '#144da3');
  grad.addColorStop(0.24, '#2f76c7');
  grad.addColorStop(0.42, '#6ca9e0');
  grad.addColorStop(0.50, '#c2def4');
  grad.addColorStop(0.55, '#b6d3ec');
  grad.addColorStop(1.0, '#78a3d1');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle sun atmospheric glow
  const sunX = W * 0.68;
  const sunY = H * 0.30;
  const sunHalo = ctx.createRadialGradient(sunX, sunY, 10, sunX, sunY, 240);
  sunHalo.addColorStop(0.0, 'rgba(255, 252, 236, 0.72)');
  sunHalo.addColorStop(0.28, 'rgba(255, 238, 198, 0.24)');
  sunHalo.addColorStop(1.0, 'rgba(255, 230, 180, 0)');
  ctx.fillStyle = sunHalo;
  ctx.fillRect(0, 0, W, H);

  // Clouds are rendered dynamically via real-time 3D volumetric raymarching in skyMat
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  return tex;
}

function createNightSkyTexture() {
  const W = 2048;
  const H = 1024;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');

  // Seeded PRNG for truly random stars & clouds (zero wave/curve patterns!)
  let seed = 133742;
  const rand = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Deep clean dark night sky gradient
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0.0, '#010207');
  grad.addColorStop(0.30, '#020611');
  grad.addColorStop(0.49, '#071228');
  grad.addColorStop(0.56, '#0c1a34');
  grad.addColorStop(1.0, '#02050c');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Fewer, much smaller, truly random pinpoint stars
  for (let i = 0; i < 165; i++) {
    const sx = rand() * W;
    const sy = rand() * H * 0.44;
    const r = rand() > 0.92 ? 0.95 : (rand() > 0.55 ? 0.65 : 0.45);
    const alpha = 0.30 + rand() * 0.55;
    const cool = rand() > 0.72;
    ctx.fillStyle = cool
      ? `rgba(195, 222, 255, ${alpha})`
      : `rgba(255, 252, 245, ${alpha})`;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Night clouds are raymarched dynamically in 3D inside skyMat
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  return tex;
}

function createMoonDiscTexture() {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');
  const cx = S * 0.5;
  const cy = S * 0.5;
  const r = S * 0.44;

  // Crisp luminous icy-white full moon disc
  const disc = ctx.createRadialGradient(cx - 48, cy - 48, 24, cx, cy, r);
  disc.addColorStop(0.0, '#ffffff');
  disc.addColorStop(0.68, '#f0f5fc');
  disc.addColorStop(0.94, '#d3e1f5');
  disc.addColorStop(1.0, 'rgba(185, 212, 248, 0)');
  ctx.fillStyle = disc;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();

  // Clip craters cleanly inside lunar disc
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r - 2, 0, Math.PI * 2);
  ctx.clip();

  // Realistic soft blue-grey lunar maria (large seas)
  const maria = [
    [-68, -58, 72, 0.24],
    [76, -34, 54, 0.20],
    [54, 48, 64, 0.22],
    [-42, 72, 52, 0.19],
    [-112, 18, 46, 0.17],
    [6, -98, 42, 0.18],
    [118, 8, 38, 0.16]
  ];
  for (const [dx, dy, mr, a] of maria) {
    const mg = ctx.createRadialGradient(cx + dx, cy + dy, mr * 0.15, cx + dx, cy + dy, mr);
    mg.addColorStop(0.0, `rgba(138, 162, 200, ${a})`);
    mg.addColorStop(0.7, `rgba(155, 178, 212, ${a * 0.6})`);
    mg.addColorStop(1.0, 'rgba(170, 192, 224, 0)');
    ctx.fillStyle = mg;
    ctx.beginPath();
    ctx.arc(cx + dx, cy + dy, mr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Crisp smaller impact craters with subtle bright rim highlights
  const craters = [
    [-92, -16, 16], [-32, -88, 14], [38, -76, 18], [88, -8, 12],
    [22, 18, 20], [-56, 32, 15], [78, 92, 14], [-14, 112, 16],
    [112, -52, 11], [-118, -78, 12], [6, -24, 13], [-82, 86, 12]
  ];
  for (const [dx, dy, cr] of craters) {
    ctx.fillStyle = 'rgba(132, 154, 190, 0.28)';
    ctx.beginPath();
    ctx.arc(cx + dx, cy + dy, cr, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx + dx - 1.5, cy + dy - 1.5, cr * 0.92, Math.PI * 0.9, Math.PI * 1.9);
    ctx.stroke();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  return tex;
}

function createMoonHaloTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(128, 128, 20, 128, 128, 128);
  g.addColorStop(0.0, 'rgba(235, 246, 255, 0.95)');
  g.addColorStop(0.22, 'rgba(175, 214, 255, 0.48)');
  g.addColorStop(0.52, 'rgba(92, 148, 232, 0.16)');
  g.addColorStop(0.82, 'rgba(42, 92, 180, 0.04)');
  g.addColorStop(1.0, 'rgba(10, 28, 68, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const daySkyTex = createSkyTexture();
let nightSkyTex = null;
function getNightSkyTexture() {
  if (!nightSkyTex) nightSkyTex = createNightSkyTexture();
  return nightSkyTex;
}

// Keep skyDome safely inside camera.far; render LAST in opaque pass (renderOrder=50, z=0.999995*w) so hardware Early-Z skips occluded pixels!
const skyGeo = new THREE.SphereGeometry(340, 24, 14);
const skyMat = new THREE.ShaderMaterial({
  uniforms: {
    uDaySky: { value: daySkyTex },
    uNightSky: { value: getNightSkyTexture() },
    uNoiseTex: { value: getSharedNoiseTexture() },
    uNight: WATER_NIGHT,
    uRain: WEATHER_RAIN,
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(55, 85, 40).normalize() },
    uMoonDir: { value: new THREE.Vector3(72, 82, -255).normalize() }
  },
  vertexShader: /* glsl */`
    varying vec3 vWorldDir;
    varying vec2 vSkyUv;
    void main() {
      vWorldDir = position;
      vSkyUv = uv;
      vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      clipPos.z = clipPos.w * 0.999995;
      gl_Position = clipPos;
    }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D uDaySky;
    uniform sampler2D uNightSky;
    uniform sampler2D uNoiseTex;
    uniform float uNight;
    uniform float uRain;
    uniform float uTime;
    uniform vec3 uSunDir;
    uniform vec3 uMoonDir;

    varying vec3 vWorldDir;
    varying vec2 vSkyUv;

    // Single-fetch hardware bilinear 3D value noise (16x faster than 8-tap scalar hash!)
    float noise3(vec3 x) {
      vec3 i = floor(x);
      vec3 f = fract(x);
      f = f * f * (3.0 - 2.0 * f);
      vec2 uv = (i.xy + vec2(37.0, 239.0) * i.z) + f.xy;
      vec2 rg = texture2D(uNoiseTex, (uv + 0.5) / 256.0).rg;
      return mix(rg.r, rg.g, f.z);
    }

    // Fast 2-octave volumetric cumulus density (4x lighter per step!)
    float sampleCloudFast(vec3 pos, float heightNorm, float coverage, vec3 wind) {
      float profile = smoothstep(0.0, 0.18, heightNorm) * smoothstep(1.0, 0.34, heightNorm);
      if (profile < 0.006) return 0.0;

      vec3 q = (pos + wind) * vec3(0.0044, 0.0074, 0.0044);
      float base = 0.65 * noise3(q) + 0.35 * noise3(q * 2.17 + vec3(13.1, 7.7, 5.3));
      float shape = base * profile;

      float covThreshold = 1.0 - coverage;
      float d = smoothstep(covThreshold, covThreshold + 0.34, shape);
      return d * mix(0.95, 1.42, uRain);
    }

    float hgPhase(float cosTheta, float g) {
      float g2 = g * g;
      float d = max(0.001, 1.0 + g2 - 2.0 * g * cosTheta);
      return (1.0 - g2) / (12.5663706 * d * sqrt(d));
    }

    void main() {
      vec3 rd = normalize(vWorldDir);
      vec3 dayCol = texture2D(uDaySky, vSkyUv).rgb;
      vec3 nightCol = texture2D(uNightSky, vSkyUv).rgb;
      vec3 skyCol = mix(dayCol, nightCol, uNight);

      vec3 stormSky = mix(vec3(0.11, 0.145, 0.205), vec3(0.010, 0.018, 0.042), uNight);
      skyCol = mix(skyCol, stormSky, uRain * 0.56 * smoothstep(-0.08, 0.42, rd.y));

      if (rd.y > 0.024) {
        const float R_E = 7200.0;
        const float H_BOT = 170.0;
        const float H_TOP = 390.0;
        float b = R_E * rd.y;
        float t0 = sqrt(b * b + (2.0 * R_E * H_BOT + H_BOT * H_BOT)) - b;
        float t1 = sqrt(b * b + (2.0 * R_E * H_TOP + H_TOP * H_TOP)) - b;
        t1 = min(t1, t0 + 1300.0);

        const int STEPS = 3;
        float dtStep = (t1 - t0) / float(STEPS);
        float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

        vec3 wind = vec3(uTime * 9.0, 0.0, uTime * 3.5);
        vec3 lightDir = normalize(mix(uSunDir, uMoonDir, uNight));
        float cosTheta = dot(rd, lightDir);
        float phase = mix(hgPhase(cosTheta, 0.62), hgPhase(cosTheta, -0.22), 0.36);

        float coverage = mix(0.51, 0.74, uRain);
        float extinctionScale = mix(0.0125, 0.0180, uRain);

        vec3 lightColor = mix(
          mix(vec3(1.12, 1.02, 0.90), vec3(0.32, 0.36, 0.44), uRain * 0.78),
          mix(vec3(0.20, 0.30, 0.55), vec3(0.055, 0.08, 0.14), uRain * 0.70),
          uNight
        );
        vec3 ambTop = mix(
          mix(vec3(0.68, 0.80, 0.96), vec3(0.22, 0.26, 0.33), uRain * 0.82),
          mix(vec3(0.036, 0.060, 0.125), vec3(0.014, 0.022, 0.045), uRain * 0.72),
          uNight
        );
        vec3 ambBot = mix(
          mix(vec3(0.32, 0.40, 0.52), vec3(0.085, 0.105, 0.145), uRain * 0.85),
          mix(vec3(0.012, 0.022, 0.052), vec3(0.005, 0.009, 0.020), uRain * 0.72),
          uNight
        );

        vec3 accumLight = vec3(0.0);
        float transmittance = 1.0;

        for (int i = 0; i < STEPS; i++) {
          if (transmittance < 0.05) break;
          float t = t0 + (float(i) + ign) * dtStep;
          vec3 p = rd * t;
          float alt = length(vec3(0.0, R_E, 0.0) + p) - R_E;
          float hNorm = clamp((alt - H_BOT) / (H_TOP - H_BOT), 0.0, 1.0);

          float dens = sampleCloudFast(p, hNorm, coverage, wind);
          if (dens > 0.006) {
            // Single 1-octave shadow sample for fast sunlit silver linings
            vec3 pL = p + lightDir * 46.0;
            float hL = clamp((length(vec3(0.0, R_E, 0.0) + pL) - R_E - H_BOT) / (H_TOP - H_BOT), 0.0, 1.0);
            float dL = noise3((pL + wind) * vec3(0.0044, 0.0074, 0.0044)) * smoothstep(0.0, 0.2, hL) * smoothstep(1.0, 0.35, hL);
            float shadowDens = smoothstep(1.0 - coverage, 1.0 - coverage + 0.34, dL);

            float beer = exp(-shadowDens * 82.0 * extinctionScale);
            float powder = 1.0 - 0.65 * exp(-dens * 3.8);
            float lightEnergy = beer * powder * (0.45 + phase * 1.45);

            vec3 amb = mix(ambBot, ambTop, hNorm);
            vec3 sampleCol = amb + lightColor * lightEnergy;

            float stepExt = dens * dtStep * extinctionScale;
            float stepTrans = exp(-stepExt);
            accumLight += transmittance * sampleCol * (1.0 - stepTrans);
            transmittance *= stepTrans;
          }
        }

        float horizonFade = smoothstep(0.015, 0.145, rd.y);
        vec3 cloudMix = skyCol * transmittance + accumLight;
        skyCol = mix(skyCol, cloudMix, horizonFade);
      }

      gl_FragColor = vec4(skyCol, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `,
  side: THREE.BackSide,
  depthWrite: false,
  depthFunc: THREE.LessEqualDepth,
  fog: false
});
const skyDome = new THREE.Mesh(skyGeo, skyMat);
skyDome.renderOrder = 50;
scene.add(skyDome);

// Realistic full moon attached to skyDome (clean natural size, crisp & round)
const nightMoonGroup = new THREE.Group();
nightMoonGroup.position.set(72, 82, -255);
nightMoonGroup.visible = false;
const moonHaloSprite = new THREE.Sprite(new THREE.SpriteMaterial({
  map: createMoonHaloTexture(),
  transparent: true,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
  fog: false,
  toneMapped: false
}));
moonHaloSprite.scale.set(96, 96, 1);
const moonDiscSprite = new THREE.Sprite(new THREE.SpriteMaterial({
  map: createMoonDiscTexture(),
  transparent: true,
  depthWrite: false,
  fog: false,
  toneMapped: false
}));
moonDiscSprite.scale.set(26, 26, 1);
nightMoonGroup.add(moonHaloSprite, moonDiscSprite);
skyDome.add(nightMoonGroup);

// Lighting (rich contrast + bright ambient bounce so grandstands/walls never look dark)
const hemiLight = new THREE.HemisphereLight(0xdcebff, 0x5c6455, 1.15);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight(0xffe9cc, 2.5);
sunLight.castShadow = false;
sunLight.shadow.mapSize.set(1024, 1024);
sunLight.shadow.camera.near = 10;
sunLight.shadow.camera.far = 160;
const d = 38;
sunLight.shadow.camera.left = -d;
sunLight.shadow.camera.right = d;
sunLight.shadow.camera.top = d;
sunLight.shadow.camera.bottom = -d;
sunLight.shadow.bias = -0.0005;
sunLight.shadow.normalBias = 0.035;
scene.add(sunLight);
scene.add(sunLight.target);

// Game State
const initialTrackMeta = getTrackMeta('gp');
let trackProgress = new TrackProgress(initialTrackMeta.points, {
  laneSpread: initialTrackMeta.laneSpread,
  isPointToPoint: Boolean(initialTrackMeta.isPointToPoint),
  mapConfig: initialTrackMeta
});

// Fast zero-recompile warm halogen SpotLight aimed forward from front bumper (ultra-soft penumbra = 1.0)
const playerHeadlight = new THREE.SpotLight(0xffcf78, 0, 62, 0.78, 1.0, 1.50);
playerHeadlight.position.set(0, 0.92, 1.35);
playerHeadlight.target.position.set(0, -0.25, 22.0);
playerHeadlight.visible = true;

function attachPlayerHeadlight(carRoot) {
  if (playerHeadlight.parent) playerHeadlight.parent.remove(playerHeadlight);
  if (playerHeadlight.target.parent) playerHeadlight.target.parent.remove(playerHeadlight.target);
  if (carRoot) {
    carRoot.add(playerHeadlight);
    carRoot.add(playerHeadlight.target);
  }
  playerHeadlight.intensity = config.timeOfDay === 'night' ? 34.0 : 0;
}

function syncAllCarNightLights() {
  const isNight = config.timeOfDay === 'night';
  playerCar?.setNightLights?.(isNight);
  if (Array.isArray(aiRacers)) {
    for (const ai of aiRacers) {
      if (ai?.setNightLights) ai.setNightLights(isNight);
      else ai?.car?.setNightLights?.(isNight);
    }
  }
  if (Array.isArray(splitSlots)) {
    for (const s of splitSlots) s?.car?.setNightLights?.(isNight);
  }
}

const _envBaseFogColor = new THREE.Color(0x8bb6e2);
const _envRainFogColor = new THREE.Color(0x637389);
let _envBaseFogDensity = 0.00042;
let _envBaseSunIntensity = 2.5;
let _envBaseHemiIntensity = 1.15;
let _envBaseNight = false;
let _lastAppliedRainMood = -1;

function updateRainAtmosphereMood(force = false) {
  const rainMix = WEATHER_RAIN.value;
  if (!force && rainMix <= 0.001 && _lastAppliedRainMood <= 0.001) return;
  _lastAppliedRainMood = rainMix;
  if (scene.fog) {
    scene.fog.color.copy(_envBaseFogColor).lerp(_envRainFogColor, rainMix * 0.65);
    scene.fog.density = _envBaseFogDensity + rainMix * (_envBaseNight ? 0.00028 : 0.00042);
  }
  scene.background.copy(_envBaseFogColor).lerp(_envRainFogColor, rainMix * 0.65);
  sunLight.intensity = _envBaseSunIntensity * (1 - rainMix * (_envBaseNight ? 0.25 : 0.42));
  hemiLight.intensity = _envBaseHemiIntensity * (1 - rainMix * 0.16);
}

function applyMapEnvironment(meta) {
  cameraRig?.setMapSpeedScale?.(meta?.speedScale ?? 1.0);
  const isNight = config.timeOfDay === 'night';
  nightMoonGroup.visible = isNight;
  setWaterNightMode(isNight);
  track?.setNightMode?.(isNight);
  weapons?.setNightMode?.(isNight);
  const mapEnv = getMapEnvironmentTexture(renderer, meta, isNight);
  if (mapEnv && scene.environment !== mapEnv) {
    scene.environment = mapEnv;
  }
  if (isNight) {
    _envBaseNight = true;
    _envBaseFogColor.setHex(0x050d20);
    _envRainFogColor.setHex(0x030815);
    _envBaseFogDensity = 0.00048;
    _envBaseSunIntensity = 1.15;
    _envBaseHemiIntensity = 0.98;
    scene.background.setHex(0x030816);
    hemiLight.color.setHex(0x7ca2e8);
    hemiLight.groundColor.setHex(0x213250);
    sunLight.color.setHex(0xc8ddff);
    renderer.toneMappingExposure = 1.12;
    playerHeadlight.intensity = 34.0;
    syncAllCarNightLights();
    updateRainAtmosphereMood(true);
    return;
  }

  const skyColor = meta?.environment?.skyColor || 0x8bb6e2;
  _envBaseNight = false;
  _envBaseFogColor.setHex(skyColor);
  _envRainFogColor.setHex(0x637389);
  _envBaseFogDensity = 0.00042;
  _envBaseSunIntensity = 2.5;
  _envBaseHemiIntensity = 1.15;
  scene.background.setHex(skyColor);
  hemiLight.color.setHex(0xdcebff);
  hemiLight.groundColor.setHex(0x5c6455);
  sunLight.color.setHex(0xffe9cc);
  renderer.toneMappingExposure = 1.12;
  playerHeadlight.intensity = 0;
  syncAllCarNightLights();
  updateRainAtmosphereMood(true);
}
const hud = new HUD(trackProgress);
const splitHud = new SplitHUD();
const audio = new AudioEngine();
const cameraRig = new CameraRig(camera);
const particles = new ParticleFX(scene);
const weatherRain = new WeatherRain(scene);
const weapons = new WeaponSystem({ scene, particles, audio });

const SPLIT_PLAYER_META = [
  { id: 'local_0', name: 'PLAYER 1', color: 0xa6ff24, colorHex: '#a6ff24' },
  { id: 'local_1', name: 'PLAYER 2', color: 0x38bdf8, colorHex: '#38bdf8' },
  { id: 'local_2', name: 'PLAYER 3', color: 0xfb923c, colorHex: '#fb923c' }
];
const splitConfig = {
  playerCount: 2,
  layout2P: 'single', // 'single' (1 shared window default) | 'split' (side-by-side)
  aiFill: true,
  slots: [
    { carId: 'cartoon_sports', characterId: 'racer_girl' },
    { carId: 'awesome_jdm', characterId: 'hinata_bikini' },
    { carId: 'fennec', characterId: 'race_driver' }
  ]
};
let isSplitRace = false;
let splitExtras = [];
let splitSlots = [];
let splitFinishLeadTimer = -1;
const _sharedCamState = {
  initialized: false,
  yaw: 0,
  pos: new THREE.Vector3(),
  look: new THREE.Vector3(),
  desiredPos: new THREE.Vector3(),
  desiredLook: new THREE.Vector3(),
  spread: 0
};

let _lastKnownPadCount = 0;
const gamepadManager = new GamepadManager({
  onDevicesChange: () => {
    const pads = gamepadManager.getConnectedPadsInfo();
    if (pads.length > _lastKnownPadCount) {
      const rawName = String(pads[0]?.name || 'CONTROLLER').replace(/\s*\(.*?\)/g, '').trim();
      const shortName = (rawName || 'CONTROLLER').slice(0, 22).toUpperCase();
      if (state === 'racing' || state === 'countdown') {
        hud?.showBanner?.(`CONTROLLER READY: ${shortName}`, 2.2);
      }
    }
    _lastKnownPadCount = pads.length;
    refreshSplitLobbyUI?.();
  }
});

let track = null;
let playerCar = null;
let playerGirl = null;
let playerPhysics = null;
let playerNameTag = null;
let playerSlotIndex = 0;
let aiRacers = [];
const preloadedCarIds = new Set();

const config = {
  trackId: 'gp',
  carId: 'cartoon_sports',
  characterId: 'racer_girl',
  mode: 'race',
  totalLaps: 3,
  gearbox: 'auto',
  quality: 'balanced',
  timeOfDay: 'day'
};

let state = 'loading'; // 'loading' | 'menu' | 'countdown' | 'racing' | 'paused' | 'finished'
let countdownTimer = 0;
let lastBeepStage = 0;

// Multiplayer state & networking
const socketClient = new SocketClient();
let netMode = 'solo'; // 'solo' | 'split' | 'multi'
let isMultiplayerRace = false;
let mpCountdownStartAt = 0;
let mpRaceBots = [];
let mpStateSendAccum = 0;
let mpBotSendAccum = 0;
let mpFinishSendAccum = 0;
const remoteRacers = new Map();
let pendingMpAction = null;
let lastTelem = null;

// Timing & Lap tracking
let lap = 1;
let lapStartTime = 0;
let raceStartTime = 0;
let bestLapMs = 0;
let lastLapMs = 0;
let totalRaceTimeMs = 0;
let sectorMask = 0;
let lastProgress = 0;
let hintIndex = 0;
let crossedStartLine = false;
let finishModalShown = false;
let playerFinishParkPos = null;
let finishElapsed = 0;
let finishBurstTimer = 0;
let wasPlayerEjected = false;

// Input state
const input = {
  throttle: false,
  brake: false,
  left: false,
  right: false,
  handbrake: false,
  boost: false
};

const _footInput = { forward: false, back: false, left: false, right: false, sprint: false, jump: false };
const _idleCarInput = { throttle: false, brake: false, left: false, right: false, handbrake: false, boost: false };
const _mergedCarInput = { throttle: false, throttleAmount: 0, brake: false, brakeAmount: 0, left: false, right: false, steer: 0, handbrake: false, boost: false };
const _driverWorldPos = new THREE.Vector3();

const PLAYER_REPAIR_DURATION = 5.5;
let playerRepairTimer = 0;

function tryEnterCarFromFoot() {
  if (state !== 'racing' || !playerGirl?.isOnFoot?.()) return false;
  if (playerRepairTimer > 0) {
    const pct = Math.round((1 - playerRepairTimer / PLAYER_REPAIR_DURATION) * 100);
    hud.showBanner(`🔧 CAR REPAIRING (${pct}%) — WAIT UNTIL 100%!`, 1.4);
    return false;
  }
  if (!playerGirl.isNearCarDoor?.()) {
    hud.showBanner('WALK CLOSER TO YOUR CAR & PRESS [E] TO DRIVE!', 1.3);
    return false;
  }
  if (playerGirl.enterCarFromFoot()) {
    playerPhysics?.recoverInPlace?.();
    prevPlayerDamage = 0;
    playerCar?.setWrecked?.(false);
    playerCar?.setDamage?.(0);
    audio.playEnterCarSfx?.();
    if (document.pointerLockElement === canvas) document.exitPointerLock?.();
    hud.setOnFootState?.({ isOnFoot: false, nearCarDoor: false, repairPct: 100, canDrive: true });
    return true;
  }
  return false;
}

function clearInputs() {
  input.throttle = false;
  input.brake = false;
  input.left = false;
  input.right = false;
  input.handbrake = false;
  input.boost = false;
  if (typeof resetWeaponAim === 'function') resetWeaponAim();
}

// UI elements
const elBootScreen = document.getElementById('boot-screen');
const elBootBar = document.getElementById('boot-bar');
const elBootPct = document.getElementById('boot-pct');
const elBootLabel = document.getElementById('boot-label');
const elBootDetail = document.getElementById('boot-detail');
const elBootRetry = document.getElementById('boot-retry');
const elMenuOverlay = document.getElementById('menu-overlay');
const elLoadingBox = document.getElementById('loading-box');
const elSetupPanel = document.getElementById('setup-panel');
const elLoadingBar = document.getElementById('loading-bar');
const elLoadingPct = document.getElementById('loading-pct');
const elLoadingDetail = document.getElementById('loading-detail');
const elModalOverlay = document.getElementById('modal-overlay');
const elModalCard = document.getElementById('modal-card');
const elModalVictoryBadge = document.getElementById('modal-victory-badge');
const elModalConfetti = document.getElementById('modal-confetti');
const elModalTitle = document.getElementById('modal-title');
const elModalBody = document.getElementById('modal-body');
const elModalQualityWrap = document.getElementById('modal-quality-wrap');
const elModalQualityBadge = document.getElementById('modal-quality-badge');
const elBtnResume = document.getElementById('btn-resume');
const elBtnRestart = document.getElementById('btn-restart');
const elBtnStart = document.getElementById('btn-start');
const elBtnStartLabel = elBtnStart?.querySelector?.('.start-text') || elBtnStart;

// Multiplayer Lobby DOM
const elNetModeSwitch = document.getElementById('net-mode-switch');
const elSplitLobbyCard = document.getElementById('split-lobby-card');
const elSplitPadDot = document.getElementById('split-pad-dot');
const elSplitPadBadge = document.getElementById('split-pad-badge');
const elSplitLayoutRow = document.getElementById('split-layout-row');
const elSplitAiFillChk = document.getElementById('split-aifill-chk');
const elMpLobbyCard = document.getElementById('mp-lobby-card');
const elMpStatusDot = document.getElementById('mp-status-dot');
const elMpStatusText = document.getElementById('mp-status-text');
const elMpServerUrl = document.getElementById('mp-server-url');
const elMpConnectBtn = document.getElementById('mp-connect-btn');
const elMpPlayerName = document.getElementById('mp-player-name');
const elMpPreRoom = document.getElementById('mp-pre-room');
const elMpCreateBtn = document.getElementById('mp-create-btn');
const elMpJoinCode = document.getElementById('mp-join-code');
const elMpJoinBtn = document.getElementById('mp-join-btn');
const elMpRefreshBtn = document.getElementById('mp-refresh-btn');
const elMpRoomsList = document.getElementById('mp-rooms-list');
const elMpInRoom = document.getElementById('mp-in-room');
const elMpRoomCode = document.getElementById('mp-room-code');
const elMpCopyBtn = document.getElementById('mp-copy-btn');
const elMpLeaveBtn = document.getElementById('mp-leave-btn');
const elMpPlayerCount = document.getElementById('mp-player-count');
const elMpAiFillWrap = document.getElementById('mp-aifill-wrap');
const elMpAiFillChk = document.getElementById('mp-aifill-chk');
const elMpRosterList = document.getElementById('mp-roster-list');
const elMpReadyBtn = document.getElementById('mp-ready-btn');
const elMpMicBtn = document.getElementById('mp-mic-btn');
const elMpErrorMsg = document.getElementById('mp-error-msg');
const elBtnMic = document.getElementById('btn-mic');
const elBtnMicLabel = document.getElementById('btn-mic-label');
const elBtnSpk = document.getElementById('btn-spk');
const elBtnSpkLabel = document.getElementById('btn-spk-label');

const _rosterScratch = [];
const _rosterPool = Array.from({ length: 12 }, () => ({
  slot: 0,
  name: '',
  hp: 1,
  micOn: false,
  speaking: false,
  isSelf: false,
  isBot: false
}));
let _rosterAccum = 0;
const voiceChat = new VoiceChat({
  sendSignal: (targetId, payload) => {
    if (socketClient.isConnected && socketClient.room) {
      socketClient.send('voice_signal', { targetId, ...payload });
    }
  },
  sendVoiceState: ({ micEnabled, speaking }) => {
    if (socketClient.isConnected && socketClient.room) {
      socketClient.send('voice_state', { micEnabled, speaking });
    }
  },
  onStateChange: () => {
    updateVoiceUI();
  }
});

function getDisplayPlayerName() {
  if (netMode === 'multi' || isMultiplayerRace) return getLocalPlayerName();
  if (netMode === 'split' || isSplitRace) return 'PLAYER 1';
  return 'YOU';
}

function attachOrRefreshPlayerNameTag() {
  if (!playerCar?.root) return;
  if (!playerNameTag) {
    playerNameTag = createCarNameTag({
      name: getDisplayPlayerName(),
      slotIndex: playerSlotIndex,
      health: 1,
      isMicOn: voiceChat.micEnabled,
      isSpeaking: voiceChat.localSpeaking,
      carModel: playerCar,
      carId: config.carId
    });
  } else {
    playerNameTag.setCarModel?.(playerCar, config.carId);
  }
  if (playerNameTag.sprite.parent !== playerCar.root) {
    playerCar.root.add(playerNameTag.sprite);
  }
  updatePlayerNameTagVisual();
}

function updatePlayerNameTagVisual() {
  if (!playerNameTag) return;
  const isCockpit = cameraRig.modeIdx === 3 && state !== 'menu';
  playerNameTag.setVisible(!isCockpit);
  const hp = playerPhysics?.ejectedTimer > 0
    ? 0
    : Math.max(0, 1 - (playerPhysics?.damage || 0));
  playerNameTag.update({
    name: getDisplayPlayerName(),
    slotIndex: playerSlotIndex,
    health: hp,
    isMicOn: netMode === 'multi' && voiceChat.micEnabled,
    isSpeaking: netMode === 'multi' && voiceChat.localSpeaking
  });
}

function updateVoiceUI() {
  const showVoice = netMode === 'multi' || isMultiplayerRace;
  if (elBtnMic) {
    elBtnMic.classList.toggle('hidden', !showVoice);
    elBtnMic.classList.toggle('is-muted', !voiceChat.micEnabled);
    elBtnMic.classList.toggle('mic-on', voiceChat.micEnabled);
    elBtnMic.classList.toggle('mic-speaking', voiceChat.localSpeaking);
  }
  if (elBtnMicLabel) {
    elBtnMicLabel.textContent = voiceChat.micEnabled ? 'MIC ON [V]' : 'MIC [V]';
  }
  if (elBtnSpk) {
    elBtnSpk.classList.toggle('hidden', !showVoice);
    elBtnSpk.classList.toggle('vc-muted', voiceChat.speakerMuted);
    const spkAllBadge = elBtnSpk.querySelector('.ico-all');
    if (spkAllBadge) spkAllBadge.textContent = voiceChat.speakerMuted ? 'Off' : 'All';
  }
  if (elBtnSpkLabel) {
    elBtnSpkLabel.textContent = voiceChat.speakerMuted ? 'VC MUTED' : 'VC ON';
  }
  const elMuteBtn = document.getElementById('btn-mute');
  if (elMuteBtn) {
    elMuteBtn.classList.toggle('is-muted', Boolean(audio.muted));
  }
  if (elMpMicBtn) {
    elMpMicBtn.classList.toggle('is-on', voiceChat.micEnabled);
    elMpMicBtn.classList.toggle('is-speaking', voiceChat.localSpeaking);
    elMpMicBtn.textContent = voiceChat.micEnabled ? 'MIC ON' : 'MIC OFF';
  }
  updatePlayerNameTagVisual();
  for (const [id, r] of remoteRacers) {
    if (String(id).startsWith('bot_')) continue;
    r.setVoiceState?.({
      isMicOn: voiceChat.isPeerMicOn(id),
      isSpeaking: voiceChat.isPeerSpeaking(id)
    });
  }
  if (state === 'menu' && socketClient.room) {
    renderRoomLobby(socketClient.room);
  }
}

async function handleMicToggle() {
  if (netMode !== 'multi' && !isMultiplayerRace) {
    hud.showBanner('SWITCH TO MULTIPLAYER TO USE VOICE MIC', 2.0);
    return;
  }
  const res = await voiceChat.toggleMic();
  if (!res.ok) {
    showMpError(res.error);
    hud.showBanner(String(res.error || 'MIC UNAVAILABLE').toUpperCase(), 2.4);
  } else {
    showMpError('');
    if (state === 'racing' || state === 'countdown') {
      hud.showBanner(res.micEnabled ? 'VOICE MIC: ON' : 'VOICE MIC: MUTED', 1.4);
    }
  }
}

function buildRosterSnapshot() {
  if (config.mode !== 'race' && !isMultiplayerRace) return null;
  _rosterScratch.length = 0;

  const allocEntry = (idx) => {
    if (!_rosterPool[idx]) {
      _rosterPool[idx] = {
        slot: 0,
        rank: 1,
        name: '',
        characterId: 'racer_girl',
        gapMeters: 0,
        totalProg: -1,
        finished: false,
        hp: 1,
        micOn: false,
        speaking: false,
        isSelf: false,
        isBot: false
      };
    }
    return _rosterPool[idx];
  };

  const trackLen = trackProgress?.totalLength || 600;
  const selfProj = playerPhysics ? trackProgress.project(playerPhysics.position, hintIndex) : null;
  const selfProg = state === 'finished'
    ? config.totalLaps + 1.5
    : (crossedStartLine ? lap - 1 : -1) + (selfProj ? selfProj.progress : 0);

  const selfHp = playerPhysics?.ejectedTimer > 0
    ? 0
    : Math.max(0, 1 - (playerPhysics?.damage || 0));
  const selfEntry = allocEntry(0);
  selfEntry.slot = playerSlotIndex;
  selfEntry.name = getDisplayPlayerName();
  selfEntry.characterId = config.characterId || 'racer_girl';
  selfEntry.totalProg = selfProg;
  selfEntry.finished = state === 'finished';
  selfEntry.gapMeters = 0;
  selfEntry.hp = selfHp;
  selfEntry.micOn = isMultiplayerRace && voiceChat.micEnabled;
  selfEntry.speaking = isMultiplayerRace && voiceChat.localSpeaking;
  selfEntry.isSelf = true;
  selfEntry.isBot = false;
  _rosterScratch.push(selfEntry);

  for (let i = 0; i < aiRacers.length; i++) {
    const ai = aiRacers[i];
    if (!ai) continue;
    const isBot = !ai.isRemote || String(ai.id).startsWith('bot_');
    const hp = ai.destroyed ? 0 : Math.max(0, 1 - (ai.damage || ai.physics?.damage || 0));
    const aiProg = ai.finished
      ? config.totalLaps + 1 + Math.max(0, 1 - (ai.finishTimeMs || 999999) * 1e-6)
      : (ai.totalProgress ?? -1);
    const entry = allocEntry(_rosterScratch.length);
    entry.slot = Number(ai.gridSlot ?? i) || 0;
    entry.name = ai.name || `RACER ${i + 1}`;
    entry.characterId = ai.characterId || 'racer_girl';
    entry.totalProg = aiProg;
    entry.finished = Boolean(ai.finished);
    entry.gapMeters = Math.round(Math.abs(aiProg - selfProg) * trackLen);
    entry.hp = hp;
    entry.micOn = !isBot && voiceChat.isPeerMicOn(ai.id);
    entry.speaking = !isBot && voiceChat.isPeerSpeaking(ai.id);
    entry.isSelf = false;
    entry.isBot = isBot;
    _rosterScratch.push(entry);
  }

  _rosterScratch.sort((a, b) => {
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    return b.totalProg - a.totalProg;
  });
  for (let i = 0; i < _rosterScratch.length; i++) {
    _rosterScratch[i].rank = i + 1;
  }
  return _rosterScratch;
}

function getLocalPlayerName() {
  const raw = String(elMpPlayerName?.value || '').trim().slice(0, 18);
  if (raw) return raw;
  try {
    const saved = window.localStorage.getItem('gp_player_name');
    if (saved) return saved.slice(0, 18);
  } catch {
    // ignore storage limits
  }
  const gen = `RACER-${Math.floor(100 + Math.random() * 899)}`;
  try {
    window.localStorage.setItem('gp_player_name', gen);
  } catch {
    // ignore
  }
  return gen;
}

function showMpError(msg = '') {
  if (!elMpErrorMsg) return;
  if (!msg) {
    elMpErrorMsg.textContent = '';
    elMpErrorMsg.classList.add('hidden');
  } else {
    elMpErrorMsg.textContent = msg;
    elMpErrorMsg.classList.remove('hidden');
  }
}

function updateStartButtonState() {
  if (!elBtnStart || !elBtnStartLabel) return;
  if (elBtnRestart) {
    elBtnRestart.textContent = isMultiplayerRace
      ? socketClient.isHost
        ? 'RESTART MATCH'
        : 'BACK TO LOBBY'
      : 'RESTART RACE';
  }
  if (isSwitchingAsset) {
    elBtnStart.disabled = true;
    return;
  }
  if (netMode !== 'multi') {
    elBtnStart.disabled = false;
    elBtnStartLabel.textContent = netMode === 'split'
      ? `START ${splitConfig.playerCount}P MATCH`
      : 'START SESSION';
    return;
  }
  if (!socketClient.isConnected || !socketClient.room) {
    elBtnStart.disabled = true;
    elBtnStartLabel.textContent = 'CREATE OR JOIN ROOM';
    return;
  }
  if (socketClient.isHost) {
    elBtnStart.disabled = false;
    elBtnStartLabel.textContent = 'START MULTIPLAYER';
  } else {
    elBtnStart.disabled = false;
    elBtnStartLabel.textContent = 'WAITING FOR HOST';
  }
}

function syncSegmentedSelection(wrapId, targetVal) {
  const wrap = document.getElementById(wrapId);
  if (!wrap) return;
  const targetStr = String(targetVal);
  wrap.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', String(b.dataset.val) === targetStr);
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderMpStatus(status, extra = null) {
  if (!elMpStatusDot || !elMpStatusText) return;
  elMpStatusDot.classList.remove('connected', 'connecting', 'error');
  if (status === 'connected') {
    elMpStatusDot.classList.add('connected');
    elMpStatusText.textContent = socketClient.rttMs > 0 ? `ONLINE ${socketClient.rttMs}MS` : 'ONLINE';
  } else if (status === 'connecting') {
    elMpStatusDot.classList.add('connecting');
    elMpStatusText.textContent = extra?.waking ? 'WAKING SERVER...' : 'CONNECTING...';
  } else if (status === 'error') {
    elMpStatusDot.classList.add('error');
    elMpStatusText.textContent = 'SERVER UNREACHABLE';
  } else {
    elMpStatusText.textContent = 'OFFLINE';
  }
  updateStartButtonState();
}

function renderRoomList(rooms = []) {
  if (!elMpRoomsList) return;
  if (!socketClient.isConnected) {
    elMpRoomsList.innerHTML = '<div class="mp-empty">Connect to view active rooms...</div>';
    return;
  }
  if (!rooms.length) {
    elMpRoomsList.innerHTML = '<div class="mp-empty">No open rooms yet. Create one above.</div>';
    return;
  }
  elMpRoomsList.innerHTML = rooms
    .map((r) => {
      const meta = getTrackMeta(r.trackId);
      const trackLabel = meta?.name || r.trackId;
      return `
      <button type="button" class="mp-room-row" data-room-code="${escapeHtml(r.code)}">
        <div>
          <div class="mp-room-title">${escapeHtml(r.hostName)} — <span>${escapeHtml(r.code)}</span></div>
          <div class="mp-room-meta">${escapeHtml(trackLabel)} | ${r.totalLaps} Laps</div>
        </div>
        <span class="mp-room-slots">${r.playerCount}/${r.maxPlayers} JOIN</span>
      </button>
    `;
    })
    .join('');
}

function renderRoomLobby(room) {
  if (!elMpPreRoom || !elMpInRoom) return;
  if (!room) {
    elMpPreRoom.classList.remove('hidden');
    elMpInRoom.classList.add('hidden');
    updateStartButtonState();
    return;
  }
  elMpPreRoom.classList.add('hidden');
  elMpInRoom.classList.remove('hidden');
  if (elMpRoomCode) elMpRoomCode.textContent = room.code;
  if (elMpPlayerCount) elMpPlayerCount.textContent = String(room.players?.length || 1);

  const isHost = socketClient.isHost;
  if (elMpAiFillWrap) {
    elMpAiFillWrap.classList.toggle('is-disabled', !isHost);
  }
  if (elMpAiFillChk) {
    elMpAiFillChk.checked = Boolean(room.aiFill);
    elMpAiFillChk.disabled = !isHost;
  }

  const me = room.players?.find((p) => p.id === socketClient.playerId);
  if (elMpReadyBtn) {
    elMpReadyBtn.classList.toggle('hidden', isHost);
    elMpReadyBtn.classList.toggle('is-ready', Boolean(me?.ready));
    elMpReadyBtn.textContent = me?.ready ? 'READY CHECKED' : 'READY TO RACE';
  }

  if (elMpRosterList && Array.isArray(room.players)) {
    elMpRosterList.innerHTML = room.players
      .map((p) => {
        const colHex = '#' + new THREE.Color(p.color ?? 0x38bdf8).getHexString();
        const isMe = p.id === socketClient.playerId;
        const isRoomHost = p.id === room.hostId;
        const carLabel = getCarMeta(p.carId)?.name || p.carId;
        const micActive = isMe ? voiceChat.micEnabled : voiceChat.isPeerMicOn(p.id);
        const micTag = micActive ? '<span class="mp-badge mp-badge-ready">MIC</span> ' : '';
        const statusTag = isRoomHost
          ? '<span class="mp-badge mp-badge-host">HOST</span>'
          : p.ready
            ? '<span class="mp-badge mp-badge-ready">READY</span>'
            : '<span class="mp-badge">WAIT</span>';
        return `
        <div class="mp-roster-row${isMe ? ' is-me' : ''}">
          <span class="mp-color-dot" style="background:${colHex}"></span>
          <div class="mp-roster-info">
            <div class="mp-roster-name">${escapeHtml(p.name)}${isMe ? ' (YOU)' : ''}</div>
            <div class="mp-roster-car">${escapeHtml(carLabel)}</div>
          </div>
          ${micTag}${statusTag}
        </div>
      `;
      })
      .join('');
  }
  updateStartButtonState();
}

function sendLocalPlayerAppearance() {
  if (netMode !== 'multi' || !socketClient.isConnected || !socketClient.room) return;
  socketClient.send('update_player', {
    name: getLocalPlayerName(),
    carId: config.carId,
    characterId: config.characterId
  });
}

function refreshSplitLobbyUI(onlyPads = false) {
  if (!elSplitLobbyCard) return;
  const pads = gamepadManager.getConnectedPadsInfo();
  const count = pads.length;
  if (elSplitPadDot) {
    elSplitPadDot.classList.remove('connected', 'connecting', 'error');
    if (count > 0) elSplitPadDot.classList.add('connected');
    else elSplitPadDot.classList.add('connecting');
  }
  if (elSplitPadBadge) {
    elSplitPadBadge.textContent = count === 1 ? '1 PAD READY' : `${count} PADS READY`;
  }
  for (let i = 0; i < 3; i++) {
    const chip = document.getElementById(`pad-chip-${i}`);
    if (!chip) continue;
    const info = pads[i];
    chip.classList.toggle('connected', Boolean(info));
    chip.title = info ? info.name : `Connect Controller ${i + 1}`;
  }

  const bindings = gamepadManager.resolveSlotBindings(splitConfig.playerCount, false);
  elSplitLobbyCard.querySelectorAll('.split-player-row').forEach((row) => {
    const slotIdx = Number(row.dataset.slot);
    row.classList.toggle('hidden', slotIdx >= splitConfig.playerCount);
    const srcBtn = row.querySelector('.split-src-btn');
    if (srcBtn && bindings[slotIdx]) {
      const ov = gamepadManager.slotSources[slotIdx];
      srcBtn.textContent = ov && ov !== 'auto' ? `${bindings[slotIdx].label} *` : bindings[slotIdx].label;
    }
    if (!onlyPads) {
      const cfg = splitConfig.slots[slotIdx];
      const carVal = row.querySelector('.sp-car-val');
      const drvVal = row.querySelector('.sp-drv-val');
      if (carVal && cfg) carVal.textContent = getCarMeta(cfg.carId)?.name || cfg.carId;
      if (drvVal && cfg) drvVal.textContent = getCharacterSpec(cfg.characterId)?.name || cfg.characterId;
    }
  });

  if (!onlyPads) {
    syncSegmentedSelection('split-count-switch', splitConfig.playerCount);
    syncSegmentedSelection('split-layout-switch', splitConfig.layout2P);
    if (elSplitLayoutRow) {
      elSplitLayoutRow.classList.remove('hidden');
    }
    if (elSplitAiFillChk) {
      elSplitAiFillChk.checked = Boolean(splitConfig.aiFill);
    }
  }
  updateStartButtonState();
}

function bindSplitLobbyControls() {
  if (!elSplitLobbyCard) return;
  document.getElementById('split-count-switch')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    splitConfig.playerCount = Number(btn.dataset.val) === 3 ? 3 : 2;
    refreshSplitLobbyUI();
    if (state === 'menu' && playerPhysics) setupGridAndCars();
  });
  document.getElementById('split-layout-switch')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    splitConfig.layout2P = btn.dataset.val === 'split' ? 'split' : 'single';
    refreshSplitLobbyUI();
  });
  elSplitAiFillChk?.addEventListener('change', () => {
    splitConfig.aiFill = Boolean(elSplitAiFillChk.checked);
    if (state === 'menu' && playerPhysics) setupGridAndCars();
  });

  const carIds = CAR_CATALOG.map((c) => c.id);
  elSplitLobbyCard.addEventListener('click', (e) => {
    const srcBtn = e.target.closest('.split-src-btn');
    if (srcBtn) {
      const slotIdx = Number(srcBtn.dataset.slot);
      gamepadManager.cycleSlotSource(slotIdx);
      refreshSplitLobbyUI(true);
      return;
    }
    const carPrev = e.target.closest('.sp-car-prev');
    const carNext = e.target.closest('.sp-car-next');
    const drvPrev = e.target.closest('.sp-drv-prev');
    const drvNext = e.target.closest('.sp-drv-next');
    const btn = carPrev || carNext || drvPrev || drvNext;
    if (!btn || isSwitchingAsset) return;
    const slotIdx = Number(btn.dataset.slot);
    const cfg = splitConfig.slots[slotIdx];
    if (!cfg) return;

    if (carPrev || carNext) {
      const step = carNext ? 1 : -1;
      const curIdx = Math.max(0, carIds.indexOf(cfg.carId));
      cfg.carId = carIds[(curIdx + step + carIds.length) % carIds.length];
      if (slotIdx === 0) {
        config.carId = cfg.carId;
        syncSegmentedSelection('car-select', config.carId);
        switchCar(config.carId);
      } else {
        if (state === 'menu' && playerPhysics) setupGridAndCars();
        ensureSplitAssetsLoaded().then(() => {
          if (state === 'menu' && netMode === 'split' && playerPhysics) setupGridAndCars();
        }).catch(() => { });
      }
    } else if (drvPrev || drvNext) {
      const visibleChars = getVisibleCharacterIds();
      const charPool = visibleChars.length ? visibleChars : ['racer_girl'];
      const step = drvNext ? 1 : -1;
      const curIdx = Math.max(0, charPool.indexOf(cfg.characterId));
      cfg.characterId = charPool[(curIdx + step + charPool.length) % charPool.length];
      if (slotIdx === 0) {
        config.characterId = cfg.characterId;
        syncDriverSelectionUI(config.characterId);
        switchCharacter(config.characterId);
      } else {
        if (state === 'menu' && playerPhysics) setupGridAndCars();
        ensureSplitAssetsLoaded().then(() => {
          if (state === 'menu' && netMode === 'split' && playerPhysics) setupGridAndCars();
        }).catch(() => { });
      }
    }
    refreshSplitLobbyUI();
  });
}
bindSplitLobbyControls();

async function ensureSplitAssetsLoaded() {
  const count = Math.min(3, Math.max(2, splitConfig.playerCount || 2));
  const tasks = [];
  for (let i = 0; i < count; i++) {
    const slotCfg = splitConfig.slots[i];
    if (!slotCfg) continue;
    if (slotCfg.carId && !isCarModelLoaded(slotCfg.carId)) {
      tasks.push(preloadCarModel(slotCfg.carId).then(() => preloadedCarIds.add(slotCfg.carId)));
    }
    if (slotCfg.characterId && !isRacerGirlLoaded(slotCfg.characterId)) {
      tasks.push(preloadRacerGirl(slotCfg.characterId));
    }
  }
  if (tasks.length) {
    await Promise.all(tasks);
    populateMenuThumbnails(renderer, scene.environment);
  }
}

function setNetMode(nextMode) {
  netMode = nextMode === 'multi' ? 'multi' : (nextMode === 'split' ? 'split' : 'solo');
  if (elNetModeSwitch) {
    elNetModeSwitch.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.val === netMode);
    });
  }
  if (netMode === 'multi') {
    config.mode = 'race';
    syncSegmentedSelection('mode-select', 'race');
    document.getElementById('laps-group').style.display = 'block';
    elSplitLobbyCard?.classList.add('hidden');
    elMpLobbyCard?.classList.remove('hidden');
    if (elMpServerUrl && !elMpServerUrl.value.trim()) {
      elMpServerUrl.value = socketClient.url;
    }
    if (socketClient.status === 'disconnected' || socketClient.status === 'error') {
      const typed = elMpServerUrl?.value?.trim();
      socketClient.connect(typed && typed !== socketClient.url ? typed : null);
    } else if (socketClient.isConnected) {
      socketClient.send('list_rooms');
    }
  } else if (netMode === 'split') {
    isMultiplayerRace = false;
    pendingMpAction = null;
    config.mode = 'race';
    syncSegmentedSelection('mode-select', 'race');
    document.getElementById('laps-group').style.display = 'block';
    splitConfig.slots[0].carId = config.carId;
    splitConfig.slots[0].characterId = config.characterId;
    elMpLobbyCard?.classList.add('hidden');
    elSplitLobbyCard?.classList.remove('hidden');
    showMpError('');
    voiceChat.disposeAll();
    if (socketClient.room) {
      socketClient.send('leave_room');
    }
    refreshSplitLobbyUI();
    ensureSplitAssetsLoaded().then(() => {
      if (state === 'menu' && netMode === 'split' && playerPhysics) setupGridAndCars();
    }).catch(() => { });
  } else {
    isMultiplayerRace = false;
    pendingMpAction = null;
    elMpLobbyCard?.classList.add('hidden');
    elSplitLobbyCard?.classList.add('hidden');
    showMpError('');
    voiceChat.disposeAll();
    if (socketClient.room) {
      socketClient.send('leave_room');
    }
  }
  renderRoomLobby(socketClient.room);
  updateVoiceUI();
  updateStartButtonState();
  if (state === 'menu' && playerPhysics) {
    setupGridAndCars();
  }
}
const elDrivePrompt = document.getElementById('drive-prompt');
if (elDrivePrompt) {
  elDrivePrompt.addEventListener('click', (e) => {
    e.stopPropagation();
    tryEnterCarFromFoot();
  });
}
let isSwitchingAsset = false;

const compiledAssetKeys = new Set();

async function switchTrack(trackId) {
  if (isSwitchingAsset) return;
  isSwitchingAsset = true;
  const meta = getTrackMeta(trackId);
  const alreadyCached = Boolean(getCachedTrackEntry(meta.id));
  if (!alreadyCached) {
    elBtnStart.disabled = true;
    elBtnStartLabel.textContent = 'LOADING MAP…';
  }
  try {
    if (track && track.root) scene.remove(track.root);
    const nextTrack = await loadRaceTrack(scene, renderer, meta, null, true);
    track = nextTrack;
    trackProgress = nextTrack.progress || new TrackProgress(meta.points, {
      laneSpread: meta.laneSpread,
      isPointToPoint: Boolean(meta.isPointToPoint),
      mapConfig: meta
    });
    applyMapEnvironment(meta);
    weatherRain?.reset?.();
    hud.setTrackProgress(trackProgress, meta.tag);
    splitHud.setTrackProgress(trackProgress, meta.name);
    const badgeEl = document.querySelector('#menu-overlay .badge.accent');
    if (badgeEl) badgeEl.innerHTML = `<img class="badge-flag-img" src="${uiFlagIconUrl}" alt="" /> ${meta.tag}`;
    if (playerPhysics) playerPhysics.setTrack(track, trackProgress);
    setupGridAndCars();
    populateMenuThumbnails(renderer, scene.environment);
    const key = `track:${meta.id}`;
    if (!compiledAssetKeys.has(key) && track?.root) {
      compiledAssetKeys.add(key);
      renderer.compileAsync?.(track.root, camera, scene)?.catch?.(() => { });
    }
  } catch (err) {
    console.error('Map switch failed:', err);
  } finally {
    isSwitchingAsset = false;
    updateStartButtonState();
  }
}

async function switchCar(carId) {
  if (isSwitchingAsset) return;
  isSwitchingAsset = true;
  if (!isCarModelLoaded(carId)) {
    elBtnStart.disabled = true;
    elBtnStartLabel.textContent = 'LOADING CAR…';
  }
  try {
    await preloadCarModel(carId);
    preloadedCarIds.add(carId);
    if (playerGirl) playerGirl.destroy();
    if (playerCar && playerCar.root) scene.remove(playerCar.root);
    playerCar = createCarInstance({ carId, isPlayer: true });
    scene.add(playerCar.root);
    attachPlayerHeadlight(playerCar.root);
    playerCar.setNightLights?.(config.timeOfDay === 'night');
    playerGirl = createRacerGirlInstance({ carModel: playerCar, characterId: config.characterId, isPlayer: true });
    playerGirl?.setCockpitHidden?.(cameraRig.modeIdx === 3 && state !== 'menu');
    audio.setCarProfile(carId);
    cameraRig.setCockpitConfig(getCarMeta(carId).cockpit);
    cameraRig.setCarChaseConfig({
      halfW: playerCar.halfW,
      halfL: playerCar.halfL,
      halfH: playerCar.halfH,
      topSpeedScale: getCarMeta(carId).physics?.topSpeedScale ?? 1.0,
      mapSpeedScale: track?.meta?.speedScale ?? getTrackMeta(config.trackId).speedScale ?? 1.0
    });
    playerCar.setCockpitView?.(cameraRig.modeIdx === 3 && state !== 'menu');
    if (playerPhysics) {
      playerPhysics.setCarProfile(getCarMeta(carId).physics);
      playerPhysics.setCarDimensions(playerCar.halfW, playerCar.halfL, playerCar.wheelFootprint);
      playerCar.root.position.copy(playerPhysics.position);
      playerCar.root.rotation.set(0, playerPhysics.yaw, 0);
    }
    attachOrRefreshPlayerNameTag();
    if (state === 'menu' && playerPhysics) {
      setupGridAndCars();
    }
    if (netMode === 'multi' && socketClient.room) {
      sendLocalPlayerAppearance();
    } else if (netMode === 'split') {
      splitConfig.slots[0].carId = carId;
      refreshSplitLobbyUI();
    }
    populateMenuThumbnails(renderer, scene.environment);
    const key = `car:${carId}`;
    if (!compiledAssetKeys.has(key) && playerCar?.root) {
      compiledAssetKeys.add(key);
      renderer.compileAsync?.(playerCar.root, camera, scene)?.catch?.(() => { });
    }
  } catch (err) {
    console.error('Car switch failed:', err);
  } finally {
    isSwitchingAsset = false;
    updateStartButtonState();
  }
}

async function switchCharacter(characterId) {
  if (isSwitchingAsset) return;
  isSwitchingAsset = true;
  if (!isRacerGirlLoaded(characterId)) {
    elBtnStart.disabled = true;
    elBtnStartLabel.textContent = 'LOADING DRIVER…';
  }
  try {
    await preloadRacerGirl(characterId);
    if (playerGirl) playerGirl.destroy();
    playerGirl = createRacerGirlInstance({ carModel: playerCar, characterId, isPlayer: true });
    playerGirl?.setCockpitHidden?.(cameraRig.modeIdx === 3 && state !== 'menu');
    playerGirl?.setState({ dt: 0.016, mode: 'outside', walkProgress: 0, steerAngle: 0 });
    if (state === 'menu' && playerPhysics) {
      setupGridAndCars();
    }
    if (netMode === 'multi' && socketClient.room) {
      sendLocalPlayerAppearance();
    } else if (netMode === 'split') {
      splitConfig.slots[0].characterId = characterId;
      refreshSplitLobbyUI();
    }
    populateMenuThumbnails(renderer, scene.environment);
    const key = `char:${characterId}`;
    if (!compiledAssetKeys.has(key) && playerCar?.root) {
      compiledAssetKeys.add(key);
      renderer.compileAsync?.(playerCar.root, camera, scene)?.catch?.(() => { });
    }
  } catch (err) {
    console.error('Character switch failed:', err);
  } finally {
    isSwitchingAsset = false;
    updateStartButtonState();
  }
}

const UI_CONFETTI_COLORS = ['#facc15', '#22d3ee', '#f97316', '#4ade80', '#f43f5e', '#a855f7'];

function spawnModalConfetti(count = 44) {
  elModalConfetti.innerHTML = '';
  for (let i = 0; i < count; i++) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    piece.style.left = `${(Math.random() * 100).toFixed(1)}%`;
    piece.style.background = UI_CONFETTI_COLORS[i % UI_CONFETTI_COLORS.length];
    piece.style.setProperty('--dur', `${(2.6 + Math.random() * 1.9).toFixed(2)}s`);
    piece.style.setProperty('--delay', `${(Math.random() * 1.4).toFixed(2)}s`);
    piece.style.setProperty('--drift', `${((Math.random() - 0.5) * 140).toFixed(0)}px`);
    elModalConfetti.appendChild(piece);
  }
  elModalConfetti.classList.remove('hidden');
}

function clearCelebrationUI() {
  elModalConfetti.classList.add('hidden');
  elModalConfetti.innerHTML = '';
  elModalVictoryBadge.classList.add('hidden');
  elModalVictoryBadge.className = 'victory-badge hidden';
  elModalCard.classList.remove('win-pop', 'tier-gold');
  particles.clearCelebration();
  particles.clearDebris?.();
}

const elCharUnlockModal = document.getElementById('char-unlock-modal');
const elCharUnlockInput = document.getElementById('char-unlock-input');
const elCharUnlockError = document.getElementById('char-unlock-error');
let pendingUnlockCharId = null;

function syncDriverSelectionUI(targetId) {
  syncSegmentedSelection('character-select', targetId);
  syncSegmentedSelection('settings-driver-select', targetId);
}

function syncDriverLockUI() {
  for (const wrapId of ['character-select', 'settings-driver-select']) {
    const wrap = document.getElementById(wrapId);
    if (!wrap) continue;
    wrap.querySelectorAll('button[data-val]').forEach((btn) => {
      const cid = btn.dataset.val;
      const unlocked = isCharacterUnlocked(cid);
      btn.classList.toggle('is-locked', !unlocked);
      const nameEl = btn.querySelector('.driver-name');
      const thumbEl = btn.querySelector('.driver-thumb');
      if (nameEl) nameEl.textContent = unlocked ? getCharacterSpec(cid).name : 'Locked';
      if (thumbEl) thumbEl.alt = unlocked ? getCharacterSpec(cid).name : 'Locked Driver';
    });
  }
  if (!isCharacterUnlocked(config.characterId)) {
    config.characterId = 'racer_girl';
  }
  syncDriverSelectionUI(config.characterId);
}

function closeCharUnlockModal() {
  pendingUnlockCharId = null;
  elCharUnlockModal?.classList.add('hidden');
  if (elCharUnlockInput) elCharUnlockInput.value = '';
  elCharUnlockError?.classList.add('hidden');
}

function openCharUnlockModal(charId) {
  pendingUnlockCharId = charId;
  elCharUnlockError?.classList.add('hidden');
  if (elCharUnlockInput) elCharUnlockInput.value = '';
  elCharUnlockModal?.classList.remove('hidden');
  setTimeout(() => elCharUnlockInput?.focus(), 20);
}

async function submitCharUnlock() {
  if (!pendingUnlockCharId) return;
  const targetId = pendingUnlockCharId;
  const pwd = elCharUnlockInput?.value ?? '';
  if (!unlockCharacterWithPassword(targetId, pwd)) {
    elCharUnlockError?.classList.remove('hidden');
    elCharUnlockInput?.select();
    return;
  }
  closeCharUnlockModal();
  config.characterId = targetId;
  syncDriverLockUI();
  await switchCharacter(targetId);
  if (state === 'menu' && playerPhysics) setupGridAndCars();
  refreshSplitLobbyUI?.();
}

document.getElementById('char-unlock-submit')?.addEventListener('click', submitCharUnlock);
document.getElementById('char-unlock-cancel')?.addEventListener('click', closeCharUnlockModal);
document.getElementById('char-unlock-close')?.addEventListener('click', closeCharUnlockModal);
elCharUnlockInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitCharUnlock();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeCharUnlockModal();
  } else {
    elCharUnlockError?.classList.add('hidden');
  }
});

function bindSegmented(id, key, parseVal = (v) => v) {
  const wrap = document.getElementById(id);
  wrap.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || isSwitchingAsset) return;
    const nextVal = parseVal(btn.dataset.val);

    if (key === 'characterId' && !isCharacterUnlocked(nextVal)) {
      openCharUnlockModal(nextVal);
      return;
    }

    if (netMode === 'multi' && socketClient.room && (key === 'trackId' || key === 'totalLaps') && !socketClient.isHost) {
      showMpError('Only the room host can change map or race distance.');
      return;
    }
    if (netMode === 'multi' && key === 'mode' && nextVal !== 'race') {
      showMpError('Online multiplayer runs in GP Race mode.');
      return;
    }

    if (key === 'characterId') {
      syncDriverSelectionUI(nextVal);
    } else {
      wrap.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    }
    config[key] = nextVal;
    if (key === 'mode') {
      document.getElementById('laps-group').style.display = config.mode === 'race' ? 'block' : 'none';
      if (state === 'menu' && playerPhysics) setupGridAndCars();
    } else if (key === 'quality') {
      setQuality(nextVal);
    } else if (key === 'trackId') {
      if (netMode === 'multi' && socketClient.room && socketClient.isHost) {
        socketClient.send('update_room', { trackId: config.trackId });
      }
      switchTrack(config.trackId);
    } else if (key === 'carId') {
      switchCar(config.carId);
    } else if (key === 'characterId') {
      switchCharacter(config.characterId);
    } else if (key === 'totalLaps') {
      if (netMode === 'multi' && socketClient.room && socketClient.isHost) {
        socketClient.send('update_room', { totalLaps: config.totalLaps });
      }
    }
  });
}

const QUALITY_BADGE_LABELS = {
  high: 'SHADOWS ON',
  balanced: 'BALANCED',
  fast: 'MAX FPS'
};

/**
 * Synchronize Graphics Quality controls across both Home Settings and Pause Modal.
 * @param {'high'|'balanced'|'fast'} qualityVal
 */
function updateQualityControlUI(qualityVal) {
  syncSegmentedSelection('quality-select', qualityVal);
  syncSegmentedSelection('modal-quality-select', qualityVal);
  if (elModalQualityBadge) {
    elModalQualityBadge.textContent = QUALITY_BADGE_LABELS[qualityVal] || 'BALANCED';
  }
}

/**
 * Apply render quality across Settings & Pause controls and redraw when paused.
 * @param {'high'|'balanced'|'fast'} nextQuality
 */
function setQuality(nextQuality) {
  const valid = QUALITY_BADGE_LABELS[nextQuality] ? nextQuality : 'balanced';
  config.quality = valid;
  updateQualityControlUI(valid);
  applyQuality();
  if (state === 'paused' && playerCar) {
    renderer.render(scene, camera);
  }
}

function applyQuality() {
  const dpr = window.devicePixelRatio || 1;
  const splitActive = isSplitRace && splitConfig.layout2P !== 'single' && (state === 'countdown' || state === 'racing' || state === 'finished');
  if (config.quality === 'high') {
    renderer.setPixelRatio(Math.min(dpr, splitActive ? 0.90 : 1.0));
    renderer.shadowMap.enabled = false;
    sunLight.castShadow = false;
    camera.far = splitActive ? 600 : 720;
  } else if (config.quality === 'balanced') {
    // Crisp native sharpness + full visible draw range + zero supersampling lag
    renderer.setPixelRatio(Math.min(dpr, splitActive ? 0.85 : 0.92));
    renderer.shadowMap.enabled = false;
    sunLight.castShadow = false;
    camera.far = splitActive ? 540 : 640;
  } else {
    renderer.setPixelRatio(Math.min(dpr, 0.78));
    renderer.shadowMap.enabled = false;
    sunLight.castShadow = false;
    camera.far = 500;
  }
  camera.updateProjectionMatrix();
  for (const extra of splitExtras) {
    if (extra.camera) {
      extra.camera.far = camera.far;
      extra.camera.updateProjectionMatrix();
    }
  }
  renderer.setSize(_viewW, _viewH);
}

bindSegmented('track-select', 'trackId');
bindSegmented('car-select', 'carId');
bindSegmented('character-select', 'characterId');
bindSegmented('settings-driver-select', 'characterId');
bindSegmented('mode-select', 'mode');
bindSegmented('laps-select', 'totalLaps', Number);
bindSegmented('gearbox-select', 'gearbox');
bindSegmented('quality-select', 'quality');
bindSegmented('modal-quality-select', 'quality');

const bindCarouselArrows = (wrapId, prevId, nextId, stepPx = 150) => {
  const wrap = document.getElementById(wrapId);
  const pBtn = document.getElementById(prevId);
  const nBtn = document.getElementById(nextId);
  if (wrap && pBtn) pBtn.addEventListener('click', () => wrap.scrollBy({ left: -stepPx, behavior: 'smooth' }));
  if (wrap && nBtn) nBtn.addEventListener('click', () => wrap.scrollBy({ left: stepPx, behavior: 'smooth' }));
};
bindCarouselArrows('track-select', 'track-prev', 'track-next', 155);
bindCarouselArrows('car-select', 'car-prev', 'car-next', 165);
const elMenuNightBtn = document.getElementById('menu-night-btn');
const elMenuGearBtn = document.getElementById('menu-gear-btn');

function syncNightModeUI() {
  const isNight = config.timeOfDay === 'night';
  if (elMenuNightBtn) {
    elMenuNightBtn.textContent = isNight ? '☀ DAY' : '🌙 NIGHT';
    elMenuNightBtn.classList.toggle('is-night', isNight);
  }
}

function toggleNightMode() {
  config.timeOfDay = config.timeOfDay === 'night' ? 'day' : 'night';
  syncNightModeUI();
  applyMapEnvironment(track?.meta || getTrackMeta(config.trackId));
  if (state === 'racing' || state === 'countdown') {
    hud?.showBanner?.(config.timeOfDay === 'night' ? '🌙 NIGHT MODE ON' : '☀ DAY MODE ON', 1.4);
  }
}

if (elMenuNightBtn) {
  elMenuNightBtn.addEventListener('click', toggleNightMode);
  syncNightModeUI();
}
const elSettingsModal = document.getElementById('settings-modal');
const elSettingsCloseBtn = document.getElementById('settings-close-btn');
const elSettingsDoneBtn = document.getElementById('settings-done-btn');
const elSettingsAudioBtn = document.getElementById('settings-audio-btn');

const openSettingsModal = () => {
  elSettingsModal?.classList.remove('hidden');
  warmupSecretDriversInBackground();
};
const closeSettingsModal = () => elSettingsModal?.classList.add('hidden');

if (elMenuGearBtn) {
  elMenuGearBtn.addEventListener('click', openSettingsModal);
}
if (elSettingsCloseBtn) {
  elSettingsCloseBtn.addEventListener('click', closeSettingsModal);
}
if (elSettingsDoneBtn) {
  elSettingsDoneBtn.addEventListener('click', closeSettingsModal);
}
if (elSettingsModal) {
  elSettingsModal.addEventListener('click', (e) => {
    if (e.target === elSettingsModal) closeSettingsModal();
  });
}
if (elSettingsAudioBtn) {
  elSettingsAudioBtn.addEventListener('click', () => {
    audio.init();
    const muted = audio.toggleMute();
    hud.setMuted(muted);
    elSettingsAudioBtn.textContent = muted ? 'Sound Effects: OFF' : 'Sound Effects: ON';
  });
}
setQuality(config.quality);

// Touch detection
if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
  document.getElementById('touch-controls').classList.remove('hidden');
  const bindTouch = (id, key) => {
    const el = document.getElementById(id);
    el.addEventListener('touchstart', (e) => {
      e.preventDefault();
      input[key] = true;
    });
    el.addEventListener('touchend', (e) => {
      e.preventDefault();
      input[key] = false;
    });
  };
  bindTouch('t-left', 'left');
  bindTouch('t-right', 'right');
  bindTouch('t-gas', 'throttle');
  bindTouch('t-brake', 'brake');
  const fireTouchEl = document.getElementById('t-fire');
  if (fireTouchEl) {
    fireTouchEl.addEventListener('touchstart', (e) => {
      e.preventDefault();
      beginWeaponAim();
    });
    fireTouchEl.addEventListener('touchend', (e) => {
      e.preventDefault();
      releaseWeaponAimAndFire();
    });
    fireTouchEl.addEventListener('touchcancel', (e) => {
      e.preventDefault();
      resetWeaponAim();
    });
  }
}

let pendingWeaponFire = false;
let pendingWeaponTargetId = null;
const pendingWeaponAimDir = new THREE.Vector3();
let hasPendingWeaponAimDir = false;
let aimHoldActive = false;
let aimHoldFired = false;
let aimPointerMoved = false;
let aimNdcX = 0;
let aimNdcY = 0.06;
let aimCycleOffset = 0;
let lastNoWeaponBannerAt = 0;

function resetWeaponAim() {
  aimHoldActive = false;
  aimHoldFired = false;
  aimPointerMoved = false;
  aimCycleOffset = 0;
  if (typeof weapons !== 'undefined') weapons?.clearAim?.(playerCar);
  if (typeof hud !== 'undefined') hud?.setAimState?.(null);
}

function beginWeaponAim() {
  if (isSplitRace) return;
  if (aimHoldActive) return;
  if (state !== 'racing' || !playerCar || !playerPhysics) return;
  if (playerGirl?.isOnFoot?.()) return;
  const eq = weapons.getLocalWeapon();
  if (!eq || eq.ammo <= 0) {
    const nowMs = performance.now();
    if (nowMs - lastNoWeaponBannerAt > 1500) {
      lastNoWeaponBannerAt = nowMs;
      hud.showBanner('NO WEAPON — GRAB A ? BOX FIRST', 1.4);
    }
    return;
  }
  if (weapons._isRacerDowned?.(playerPhysics)) {
    const nowMs = performance.now();
    if (nowMs - lastNoWeaponBannerAt > 1500) {
      lastNoWeaponBannerAt = nowMs;
      hud.showBanner('CANNOT AIM WHILE WRECKED!', 1.2);
    }
    return;
  }
  aimHoldActive = true;
  aimHoldFired = false;
  aimPointerMoved = false;
  aimNdcX = 0;
  aimNdcY = 0.06;
  aimCycleOffset = 0;
}

function releaseWeaponAimAndFire() {
  if (!aimHoldActive) return;
  const shouldFire = !aimHoldFired && state === 'racing' && !playerGirl?.isOnFoot?.();
  aimHoldActive = false;
  aimHoldFired = false;
  if (shouldFire) tryFireWeapon(true);
  weapons?.clearAim?.(playerCar);
  hud?.setAimState?.(null);
}

function tryFireWeapon(useAim = false) {
  if (state !== 'racing' || !playerCar || !playerPhysics) return;
  if (playerGirl?.isOnFoot?.()) return;
  if (useAim && weapons.aimState?.active) {
    pendingWeaponTargetId = weapons.aimState.lockedTargetId || null;
    if (weapons.aimState.hasAimDir) {
      pendingWeaponAimDir.copy(weapons.aimState.aimDir);
      hasPendingWeaponAimDir = true;
    } else {
      hasPendingWeaponAimDir = false;
    }
  } else {
    pendingWeaponTargetId = null;
    hasPendingWeaponAimDir = false;
  }
  pendingWeaponFire = true;
}

let footOrbitDragging = false;
let lastFootDragX = 0;
let lastFootDragY = 0;

window.addEventListener('pointermove', (e) => {
  if (footOrbitDragging && state === 'racing' && !isSplitRace && !aimHoldActive && playerGirl?.isOnFoot?.()) {
    const dx = e.clientX - lastFootDragX;
    const dy = e.clientY - lastFootDragY;
    lastFootDragX = e.clientX;
    lastFootDragY = e.clientY;
    cameraRig?.addDragOrbit?.(dx, dy);
    return;
  }
  if (!aimHoldActive || state !== 'racing') return;
  aimPointerMoved = true;
  aimNdcX = THREE.MathUtils.clamp((e.clientX / (window.innerWidth || 1)) * 2 - 1, -0.96, 0.96);
  aimNdcY = THREE.MathUtils.clamp(-(e.clientY / (window.innerHeight || 1)) * 2 + 1, -0.92, 0.92);
});

window.addEventListener('pointerup', (e) => {
  if (e.button === 2) footOrbitDragging = false;
});

window.addEventListener('wheel', (e) => {
  if (!aimHoldActive || state !== 'racing') return;
  if (Math.abs(e.deltaY) > 2) {
    aimPointerMoved = false;
    aimCycleOffset++;
  }
}, { passive: true });

canvas.addEventListener('pointerdown', (e) => {
  if (state !== 'racing') return;
  if (isSplitRace) {
    if (e.button === 0 && splitSlots[0] && !splitSlots[0].finished && !splitSlots[0].girl?.isOnFoot?.()) {
      const p1 = splitSlots[0];
      const peers = splitSlots.slice(1).map((s) => s.asPeer).concat(aiRacers);
      const fired = weapons.firePlayerWeapon({
        ownerId: p1.id,
        ownerName: p1.name,
        playerCar: p1.car,
        playerPhysics: p1.physics,
        aiCars: peers,
        lockedTargetId: p1.pendingWeaponTargetId,
        aimDir: p1.hasPendingWeaponAimDir ? p1.pendingWeaponAimDir : null,
        onHitBanner: (m, d) => splitHud.showBanner(p1.idx, m, d)
      });
      if (fired) p1.cameraRig.shake = Math.max(p1.cameraRig.shake, 0.05);
    }
    return;
  }
  if (e.button === 0) {
    if (aimHoldActive) {
      aimHoldFired = true;
      tryFireWeapon(true);
      aimHoldActive = false;
      weapons?.clearAim?.(playerCar);
      hud?.setAimState?.(null);
    } else {
      tryFireWeapon(false);
    }
  } else if (e.button === 2 && aimHoldActive) {
    aimHoldFired = true;
    resetWeaponAim();
    hud.showBanner('AIM CANCELLED', 1.0);
  } else if (e.button === 2 && !aimHoldActive && playerGirl?.isOnFoot?.()) {
    footOrbitDragging = true;
    lastFootDragX = e.clientX;
    lastFootDragY = e.clientY;
  }
});

canvas.addEventListener('contextmenu', (e) => {
  if (state === 'racing' && (aimHoldActive || playerGirl?.isOnFoot?.())) {
    e.preventDefault();
  }
});

// Keyboard listeners
window.addEventListener('keydown', (e) => {
  const activeTag = document.activeElement?.tagName;
  if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') {
    if (e.code === 'Escape') document.activeElement.blur();
    return;
  }
  if (e.repeat) return;
  switch (e.code) {
    case 'KeyN':
      toggleNightMode();
      break;
    case 'KeyW':
    case 'ArrowUp':
      input.throttle = true;
      break;
    case 'KeyS':
    case 'ArrowDown':
      input.brake = true;
      break;
    case 'KeyA':
    case 'ArrowLeft':
      input.left = true;
      break;
    case 'KeyD':
    case 'ArrowRight':
      input.right = true;
      break;
    case 'Space':
      if (state === 'racing' || state === 'countdown') e.preventDefault();
      input.handbrake = true;
      break;
    case 'ShiftLeft':
    case 'ShiftRight':
      input.boost = true;
      if (playerCar && (state === 'racing' || state === 'countdown') && !playerGirl?.isEjected?.()) {
        playerCar.triggerBackfire(0.28);
      }
      break;
    case 'KeyE':
      if (isSplitRace) break;
      if (state === 'racing' && playerGirl?.isOnFoot?.()) {
        tryEnterCarFromFoot();
      } else if (playerPhysics && state === 'racing' && !playerGirl?.isEjected?.()) {
        playerPhysics.shiftUp();
      }
      break;
    case 'KeyQ':
      if (playerPhysics && state === 'racing' && !playerGirl?.isEjected?.()) playerPhysics.shiftDown();
      break;
    case 'KeyF':
      if (!isSplitRace) beginWeaponAim();
      break;
    case 'Tab':
      if (!isSplitRace && state === 'racing' && aimHoldActive) {
        e.preventDefault();
        aimPointerMoved = false;
        aimCycleOffset++;
      }
      break;
    case 'Enter':
      if (!isSplitRace && state === 'racing' && playerGirl?.isOnFoot?.()) {
        tryEnterCarFromFoot();
      }
      break;
    case 'KeyC':
      if (e.repeat || isSplitRace) break;
      if (state === 'racing' || state === 'countdown') {
        const modeName = cameraRig.cycleMode();
        const isCockpit = cameraRig.modeIdx === 3;
        playerCar?.setCockpitView?.(isCockpit);
        playerGirl?.setCockpitHidden?.(isCockpit);
        hud.showBanner(`CAMERA: ${modeName.toUpperCase()}`, 1.4);
      }
      break;
    case 'KeyM':
      {
        const muted = audio.toggleMute();
        hud.setMuted?.(muted);
        hud.showBanner(muted ? 'AUDIO MUTED' : 'AUDIO UNMUTED', 1.2);
      }
      break;
    case 'KeyV':
      if (netMode === 'multi' || isMultiplayerRace) {
        handleMicToggle();
      }
      break;
    case 'Escape':
      if (state === 'racing' || state === 'countdown') pauseGame();
      else if (state === 'paused') resumeGame();
      break;
  }
});

function clearInputState() {
  input.throttle = false;
  input.brake = false;
  input.left = false;
  input.right = false;
  input.handbrake = false;
  input.boost = false;
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearInputState();
    resetWeaponAim();
    audio.setActive(false);
  } else if (state === 'racing' || state === 'countdown') {
    audio.setActive(true);
  }
});

window.addEventListener('blur', () => {
  clearInputState();
  resetWeaponAim();
  if (state !== 'racing') audio.setActive(false);
});

window.addEventListener('keyup', (e) => {
  switch (e.code) {
    case 'KeyW':
    case 'ArrowUp':
      input.throttle = false;
      break;
    case 'KeyS':
    case 'ArrowDown':
      input.brake = false;
      break;
    case 'KeyA':
    case 'ArrowLeft':
      input.left = false;
      break;
    case 'KeyD':
    case 'ArrowRight':
      input.right = false;
      break;
    case 'Space':
      input.handbrake = false;
      break;
    case 'ShiftLeft':
    case 'ShiftRight':
      input.boost = false;
      break;
    case 'KeyF':
      releaseWeaponAimAndFire();
      break;
  }
});

// HUD buttons (always blur after click so Space drift/handbrake never re-clicks them)
document.getElementById('btn-cam').addEventListener('click', (e) => {
  e.currentTarget?.blur?.();
  if (isSplitRace) {
    if (splitConfig.layout2P === 'single') {
      splitConfig.layout2P = 'split';
      splitHud.showBanner(0, 'SPLIT SCREEN VIEW', 1.2);
    } else {
      splitConfig.layout2P = 'single';
      _sharedCamState.initialized = false;
      splitHud.showBanner(0, 'SINGLE WINDOW VIEW', 1.2);
    }
    const isSingleWin = splitConfig.layout2P === 'single';
    const isTriple = splitConfig.playerCount >= 3;
    hud.elHud?.classList.toggle('single-multi-active', isSingleWin);
    hud.elHud?.classList.toggle('split-active', !isSingleWin);
    hud.elHud?.classList.toggle('split-triple', !isSingleWin && isTriple);
    splitHud.configureLayout(splitConfig.playerCount, splitConfig.layout2P);
    hud.show(isSingleWin);
    hud.elHud?.classList.remove('hidden');
    applyQuality();
    return;
  }
  const modeName = cameraRig.cycleMode();
  const isCockpit = cameraRig.modeIdx === 3 && state !== 'menu';
  playerCar?.setCockpitView?.(isCockpit);
  playerGirl?.setCockpitHidden?.(isCockpit);
  hud.showBanner(`CAMERA: ${modeName.toUpperCase()}`, 1.4);
});
document.getElementById('btn-mute').addEventListener('click', (e) => {
  e.currentTarget?.blur?.();
  const muted = audio.toggleMute();
  hud.setMuted?.(muted);
  hud.showBanner(muted ? 'AUDIO MUTED' : 'AUDIO UNMUTED', 1.2);
});
elBtnMic?.addEventListener('click', (e) => {
  e.currentTarget?.blur?.();
  handleMicToggle();
});
elMpMicBtn?.addEventListener('click', handleMicToggle);
elBtnSpk?.addEventListener('click', (e) => {
  e.currentTarget?.blur?.();
  const muted = voiceChat.toggleSpeakerMute();
  hud.showBanner(muted ? 'VOICE CHAT MUTED' : 'VOICE CHAT UNMUTED', 1.4);
});
document.getElementById('btn-pause').addEventListener('click', (e) => {
  e.currentTarget?.blur?.();
  if (state === 'racing' || state === 'countdown') pauseGame();
});

document.getElementById('btn-start').addEventListener('click', async () => {
  if (isSwitchingAsset) return;
  if (netMode === 'multi') {
    showMpError('');
    if (!socketClient.isConnected || !socketClient.room) {
      showMpError('Create a room or join an existing room first.');
      return;
    }
    if (!socketClient.isHost) {
      const me = socketClient.room.players?.find((p) => p.id === socketClient.playerId);
      socketClient.send('update_player', { ready: !me?.ready });
      return;
    }
    if (!weapons._preloadPromise) {
      weapons.preloadAssets(renderer, camera);
    }
    if (weapons._preloadPromise) {
      if (elBtnStartLabel) elBtnStartLabel.textContent = 'LOADING WEAPONS…';
      try { await weapons._preloadPromise; } catch { }
    }
    if (elBtnStartLabel) elBtnStartLabel.textContent = 'STARTING RACE...';
    socketClient.send('start_race');
    return;
  }
  if (netMode === 'split') {
    isSwitchingAsset = true;
    elBtnStart.disabled = true;
    if (elBtnStartLabel) elBtnStartLabel.textContent = 'LOADING PLAYERS…';
    try {
      await ensureSplitAssetsLoaded();
    } catch (err) {
      console.error('Split asset preload failed:', err);
    } finally {
      isSwitchingAsset = false;
      updateStartButtonState();
    }
  }
  if (weapons._preloadPromise) {
    isSwitchingAsset = true;
    elBtnStart.disabled = true;
    if (elBtnStartLabel) elBtnStartLabel.textContent = 'LOADING WEAPONS…';
    try {
      await weapons._preloadPromise;
    } catch { } finally {
      isSwitchingAsset = false;
      updateStartButtonState();
    }
  }
  isMultiplayerRace = false;
  startSession();
});
elBtnResume.addEventListener('click', resumeGame);
document.getElementById('btn-restart').addEventListener('click', () => {
  if (isMultiplayerRace) {
    if (socketClient.isHost && socketClient.isConnected && socketClient.room) {
      socketClient.send('start_race');
    } else {
      audio.setActive(false);
      clearInputs();
      clearCelebrationUI();
      elModalOverlay.classList.add('hidden');
      hud.setStartLights?.(0, false, false);
      hud.hide();
      splitHud.hide();
      hud.elHud?.classList.remove('split-active', 'split-triple', 'single-multi-active');
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      elMenuOverlay.classList.remove('hidden');
      isMultiplayerRace = false;
      isSplitRace = false;
      state = 'menu';
      gamepadManager.stopAllHaptics();
      playerCar?.setCockpitView?.(false);
      playerGirl?.setCockpitHidden?.(false);
      applyQuality();
      setupGridAndCars();
      updateStartButtonState();
    }
    return;
  }
  elModalOverlay.classList.add('hidden');
  startSession();
});
document.getElementById('btn-mainmenu').addEventListener('click', () => {
  audio.setActive(false);
  clearInputs();
  gamepadManager.stopAllHaptics();
  clearCelebrationUI();
  elModalOverlay.classList.add('hidden');
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  isSplitRace = false;
  hud.elHud?.classList.remove('split-active', 'split-triple', 'single-multi-active');
  splitHud.hide();
  hud.setStartLights?.(0, false, false);
  hud.hide();
  if (isMultiplayerRace) {
    const othersStillRacing = Boolean(
      socketClient.room?.players?.some((p) => p.id !== socketClient.playerId && !p.finished)
    );
    if (socketClient.isHost && state === 'finished' && !othersStillRacing && socketClient.isConnected && socketClient.room) {
      socketClient.send('return_lobby');
    } else if (socketClient.isConnected && socketClient.room) {
      socketClient.send('leave_room');
    }
    isMultiplayerRace = false;
  }
  elMenuOverlay.classList.remove('hidden');
  state = 'menu';
  playerCar?.setCockpitView?.(false);
  playerGirl?.setCockpitHidden?.(false);
  applyQuality();
  setupGridAndCars();
  updateStartButtonState();
});

// Wire Multiplayer Mode & Lobby Card
if (elNetModeSwitch) {
  elNetModeSwitch.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    setNetMode(btn.dataset.val);
  });
}

if (elMpConnectBtn) {
  elMpConnectBtn.addEventListener('click', () => {
    showMpError('');
    const nextUrl = elMpServerUrl?.value?.trim();
    if (!nextUrl) {
      showMpError('Enter a WebSocket server URL (e.g. wss://kartrace-backend.onrender.com/ws).');
      return;
    }
    socketClient.connect(nextUrl);
    if (elMpServerUrl) elMpServerUrl.value = socketClient.url;
  });
}
if (elMpServerUrl) {
  elMpServerUrl.addEventListener('keydown', (e) => {
    if (e.code === 'Enter') elMpConnectBtn?.click();
  });
}

if (elMpPlayerName) {
  const pushNameUpdate = () => {
    const val = elMpPlayerName.value.trim().slice(0, 18);
    if (val) {
      try {
        window.localStorage.setItem('gp_player_name', val);
      } catch {
        // ignore
      }
      if (socketClient.room) socketClient.send('update_player', { name: val });
    }
  };
  elMpPlayerName.addEventListener('change', pushNameUpdate);
  elMpPlayerName.addEventListener('blur', pushNameUpdate);
}

function triggerCreateRoom() {
  showMpError('');
  if (!socketClient.isConnected) {
    pendingMpAction = { type: 'create' };
    const typed = elMpServerUrl?.value?.trim();
    socketClient.connect(typed && typed !== socketClient.url ? typed : null);
    return;
  }
  socketClient.send('create_room', {
    name: getLocalPlayerName(),
    carId: config.carId,
    characterId: config.characterId,
    trackId: config.trackId,
    totalLaps: config.totalLaps,
    aiFill: Boolean(elMpAiFillChk?.checked ?? true),
    mic: voiceChat.micEnabled
  });
}

function triggerJoinRoom(rawCode) {
  showMpError('');
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) {
    showMpError('Enter a 4-letter room code.');
    return;
  }
  if (!socketClient.isConnected) {
    pendingMpAction = { type: 'join', code };
    const typed = elMpServerUrl?.value?.trim();
    socketClient.connect(typed && typed !== socketClient.url ? typed : null);
    return;
  }
  socketClient.send('join_room', {
    roomCode: code,
    name: getLocalPlayerName(),
    carId: config.carId,
    characterId: config.characterId,
    mic: voiceChat.micEnabled
  });
}

elMpCreateBtn?.addEventListener('click', triggerCreateRoom);
elMpJoinBtn?.addEventListener('click', () => triggerJoinRoom(elMpJoinCode?.value));
elMpJoinCode?.addEventListener('keydown', (e) => {
  if (e.code === 'Enter') triggerJoinRoom(elMpJoinCode.value);
});
elMpRefreshBtn?.addEventListener('click', () => {
  showMpError('');
  if (!socketClient.isConnected) {
    const typed = elMpServerUrl?.value?.trim();
    socketClient.connect(typed && typed !== socketClient.url ? typed : null);
  } else {
    socketClient.send('list_rooms');
  }
});
elMpRoomsList?.addEventListener('click', (e) => {
  const row = e.target.closest('.mp-room-row');
  if (!row) return;
  triggerJoinRoom(row.dataset.roomCode);
});
elMpLeaveBtn?.addEventListener('click', () => {
  showMpError('');
  socketClient.send('leave_room');
});
elMpAiFillChk?.addEventListener('change', () => {
  if (socketClient.isHost && socketClient.room) {
    socketClient.send('update_room', { aiFill: Boolean(elMpAiFillChk.checked) });
  }
});
elMpReadyBtn?.addEventListener('click', () => {
  const me = socketClient.room?.players?.find((p) => p.id === socketClient.playerId);
  socketClient.send('update_player', { ready: !me?.ready });
});
elMpCopyBtn?.addEventListener('click', async () => {
  const code = socketClient.room?.code;
  if (!code) return;
  const inviteUrl = new URL(window.location.href);
  inviteUrl.searchParams.set('room', code);
  if (socketClient.url && socketClient.url !== DEFAULT_LIVE_WS_URL) {
    inviteUrl.searchParams.set('ws', socketClient.url);
  }
  try {
    await navigator.clipboard.writeText(inviteUrl.toString());
    const prev = elMpCopyBtn.textContent;
    elMpCopyBtn.textContent = 'COPIED!';
    setTimeout(() => {
      if (elMpCopyBtn) elMpCopyBtn.textContent = prev || 'COPY LINK';
    }, 1600);
  } catch {
    showMpError(`Invite code: ${code}`);
  }
});

// Socket Event Subscriptions
socketClient.on('status', ({ status, waking }) => {
  renderMpStatus(status, { waking });
  if (status !== 'connected') {
    renderRoomList([]);
    renderRoomLobby(null);
  }
});

socketClient.on('welcome', () => {
  renderMpStatus('connected');
  voiceChat.setLocalPlayerId(socketClient.playerId);
  if (pendingMpAction) {
    const act = pendingMpAction;
    pendingMpAction = null;
    if (act.type === 'create') triggerCreateRoom();
    else if (act.type === 'join' && act.code) triggerJoinRoom(act.code);
  }
});

socketClient.on('ping_update', () => {
  if (socketClient.isConnected) renderMpStatus('connected');
});

socketClient.on('room_list', (rooms) => {
  renderRoomList(rooms || []);
});

socketClient.on('error_msg', (msg) => {
  showMpError(msg?.message || 'Multiplayer server error.');
  updateStartButtonState();
});

socketClient.on('room_state', async (room) => {
  showMpError('');
  renderRoomLobby(room);
  if (!room) {
    mpRaceBots = [];
    voiceChat.disposeAll();
    updateVoiceUI();
    if (netMode === 'multi' && state === 'menu' && playerPhysics) {
      setupGridAndCars();
    }
    return;
  }

  voiceChat.setLocalPlayerId(socketClient.playerId);
  voiceChat.syncPeers(room.players || []);
  updateVoiceUI();

  // Migrate bot AI ownership smoothly if the original Host left mid-race
  if (isMultiplayerRace && socketClient.isHost && (state === 'countdown' || state === 'racing' || state === 'finished')) {
    promoteBotsToLocalHost();
  }

  // Sync guest map & lap count to room settings
  if (room.totalLaps && room.totalLaps !== config.totalLaps) {
    config.totalLaps = room.totalLaps;
    syncSegmentedSelection('laps-select', room.totalLaps);
  }
  if (room.trackId && room.trackId !== config.trackId && state === 'menu') {
    config.trackId = room.trackId;
    syncSegmentedSelection('track-select', room.trackId);
    await switchTrack(room.trackId);
    return;
  }

  if (state === 'menu' && playerPhysics) {
    setupGridAndCars();
  }
});

socketClient.on('race_countdown', async (msg) => {
  showMpError('');
  if (netMode !== 'multi') setNetMode('multi');
  const room = msg?.room || socketClient.room;
  mpRaceBots = Array.isArray(msg?.bots) ? msg.bots : [];
  if (room?.totalLaps) {
    config.totalLaps = room.totalLaps;
    syncSegmentedSelection('laps-select', room.totalLaps);
  }
  config.mode = 'race';
  if (room?.trackId && room.trackId !== config.trackId) {
    config.trackId = room.trackId;
    syncSegmentedSelection('track-select', room.trackId);
    await switchTrack(room.trackId);
  }
  if (weapons._preloadPromise) {
    await weapons._preloadPromise.catch?.(() => { });
  }
  isMultiplayerRace = true;
  startSession({
    syncedBots: mpRaceBots,
    syncedStartAt: Number(msg?.countdownStartAt) || socketClient.serverNow()
  });
});

socketClient.on('player_state', (msg) => {
  if (!isMultiplayerRace || !msg?.id) return;
  const r = remoteRacers.get(msg.id);
  if (r) r.applySnapshot(msg);
});

socketClient.on('bot_states', (msg) => {
  if (!isMultiplayerRace || socketClient.isHost || !Array.isArray(msg?.bots)) return;
  for (const b of msg.bots) {
    const r = remoteRacers.get(b.id);
    if (r) r.applySnapshot(b);
  }
});

socketClient.on('weapon_pickup', (msg) => {
  if (!isMultiplayerRace || !weapons) return;
  const owner = remoteRacers.get(msg.ownerId) || aiRacers.find((a) => a.id === msg.ownerId);
  weapons.applyRemoteLootboxClaim(Number(msg.zoneIdx), msg.ownerId, msg.weaponId, owner?.car || null);
});

socketClient.on('weapon_fire', (msg) => {
  if (!isMultiplayerRace || !weapons || msg.ownerId === socketClient.playerId) return;
  const owner = remoteRacers.get(msg.ownerId) || aiRacers.find((a) => a.id === msg.ownerId);
  let targetPos = null;
  if (msg.targetId === socketClient.playerId && playerPhysics) {
    targetPos = playerPhysics.position;
  } else if (msg.targetId) {
    targetPos = remoteRacers.get(msg.targetId)?.position || aiRacers.find((a) => a.id === msg.targetId)?.position || null;
  }
  weapons.spawnRemoteShot({
    ownerId: msg.ownerId,
    ownerName: msg.ownerName || owner?.name || 'RIVAL',
    ownerCar: owner?.car || null,
    weaponId: msg.weaponId,
    origin: msg.origin,
    dir: msg.dir,
    ownerVel: msg.ownerVel,
    targetPos
  });
});

socketClient.on('weapon_hit', (msg) => {
  if (!isMultiplayerRace || !msg) return;
  const def = weapons.getWeaponDefById(msg.weaponId);
  if (msg.targetId === socketClient.playerId && playerPhysics) {
    if (state !== 'racing') return;
    playerPhysics.applyWeaponHit(msg.dirX, msg.dirZ, msg.weaponId);
    weapons._spawnExplosion?.(playerPhysics.position, def, true);
    audio.playPlayerWeaponHitSfx?.({
      targetId: msg.targetId,
      shooterId: msg.shooterId,
      weaponId: msg.weaponId
    });
    if (msg.weaponId === 'snowball') {
      playerCar?.setFrozen?.(true);
      hud.showBanner(`FROZEN BY ${String(msg.shooterName || 'RIVAL').toUpperCase()}!`, 2.0);
    } else {
      playerCar?.setWrecked?.(true, particles, playerPhysics.velocity, playerPhysics.position.y);
      hud.showBanner(`HIT BY ${String(msg.shooterName || 'RIVAL').toUpperCase()}!`, 2.2);
    }
    cameraRig.shake = Math.max(cameraRig.shake, 0.12);
  } else {
    const victim = remoteRacers.get(msg.targetId) || aiRacers.find((a) => a.id === msg.targetId);
    if (victim) {
      weapons._spawnExplosion?.(victim.position, def, true);
      if (msg.weaponId === 'snowball') victim.freeze?.(3.0);
      else victim.destroy?.(msg.dirX, msg.dirZ, msg.weaponId, particles);
    }
  }
});

socketClient.on('car_bump', (msg) => {
  if (!isMultiplayerRace || state !== 'racing' || !playerPhysics) return;
  playerPhysics.applyCarBump({
    nx: msg?.nx,
    nz: msg?.nz,
    impulse: msg?.impulse,
    hitSpeed: msg?.hitSpeed
  });
  const hitSpd = Number(msg?.hitSpeed) || Number(msg?.impulse) || 8;
  if (hitSpd >= 4.0) {
    audio.playWallHit?.(Math.min(1, hitSpd / 18));
    particles.emitCarImpactFx?.(playerPhysics.position, Math.min(14, Math.round(5 + hitSpd * 0.4)), 9.5, {
      upMin: 1.8,
      upMax: 5.5,
      yOffset: 0.35,
      posJitter: 0.9,
      groundY: Math.max(0.03, playerPhysics.position.y + 0.03),
      baseVelX: playerPhysics.velocity.x * 0.25,
      baseVelZ: playerPhysics.velocity.z * 0.25
    }, Boolean(playerCar?.isWoodCar));
  }
  cameraRig.shake = Math.max(cameraRig.shake, Math.min(0.12, hitSpd * 0.008));
});

socketClient.on('peer_finish', (msg) => {
  if (!isMultiplayerRace || !msg?.playerId) return;
  const r = remoteRacers.get(msg.playerId);
  if (r) {
    r.finished = true;
    r.finishTimeMs = Number(msg.finishTimeMs) || 0;
  }
});

socketClient.on('player_left', (msg) => {
  const pid = msg?.playerId;
  if (!pid) return;
  const r = remoteRacers.get(pid);
  if (r) {
    r.destroyInstance();
    remoteRacers.delete(pid);
    aiRacers = aiRacers.filter((a) => a.id !== pid);
  }
});

socketClient.on('voice_state', (msg) => {
  if (!msg?.playerId) return;
  voiceChat.applyRemoteVoiceState(msg);
  const r = remoteRacers.get(msg.playerId);
  r?.setVoiceState?.({ isMicOn: msg.micEnabled, isSpeaking: msg.speaking });
});

socketClient.on('voice_signal', (msg) => {
  if (!msg?.fromId) return;
  voiceChat.handleSignal(msg);
});

let resumeTargetState = 'racing';
function pauseGame() {
  resumeTargetState = state === 'countdown' ? 'countdown' : 'racing';
  state = 'paused';
  clearInputs();
  gamepadManager.stopAllHaptics();
  audio.setActive(false);
  clearCelebrationUI();
  elModalTitle.textContent = 'SESSION PAUSED';
  if (isSplitRace && splitSlots.length) {
    elModalBody.innerHTML = splitSlots
      .map((s) => `<div class="modal-stat"><span>${s.name}</span><strong>Lap ${Math.min(s.lap, config.totalLaps)} / ${config.totalLaps}</strong></div>`)
      .join('');
  } else {
    elModalBody.innerHTML = `
    <div class="modal-stat"><span>Current Lap</span><strong>${lap}</strong></div>
    <div class="modal-stat"><span>Best Lap</span><strong>${formatTime(bestLapMs)}</strong></div>
  `;
  }
  updateQualityControlUI(config.quality);
  elModalQualityWrap?.classList.remove('hidden');
  elBtnResume.classList.remove('hidden');
  elModalOverlay.classList.remove('hidden');
}

function resumeGame() {
  elModalOverlay.classList.add('hidden');
  audio.setActive(true);
  prevTime = performance.now();
  state = resumeTargetState;
}

function finishRace() {
  state = 'finished';
  clearInputs();
  gamepadManager.stopAllHaptics();
  weapons.clearProjectiles();
  weapons.clearLocalWeapons?.();
  weapons.clearAim(playerCar);
  hud.setAimState?.(null);
  hud.setOnFootState?.({ isOnFoot: false, nearCarDoor: false });
  if (playerCar?.clearWeapon) playerCar.clearWeapon();

  // Protect finished car from post-race damage, freeze, or leftover ejection
  playerPhysics.damage = 0;
  playerPhysics.damageCooldown = 999;
  playerPhysics.damageRecoveryDelay = 0;
  playerPhysics.frozenTimer = 0;
  playerPhysics.ejectedTimer = 0;
  playerPhysics.pendingEjection = null;
  playerPhysics.justEjected = null;
  playerPhysics.justCrashedBlast = false;
  prevPlayerDamage = 0;
  prevPlayerFrozen = false;
  wasPlayerEjected = false;
  playerRepairTimer = 0;
  playerCar?.setFrozen?.(false);
  playerCar?.setWrecked?.(false);
  playerCar?.setDamage?.(0);
  playerGirl?.resetEjection?.();

  finishModalShown = false;
  finishElapsed = 0;
  finishBurstTimer = 0;

  const isRace = config.mode === 'race';
  const pos = computePlayerStanding();
  const isWinner = !isRace || pos === 1;

  // Fade engine hum & play celebratory finish fanfare
  audio.resetHitTracking?.();
  audio.playFinishFanfare(isWinner);

  // Assign each player/bot a unique staggered parking slot past the finish line so cars never stack
  const slotIdx = Number(playerSlotIndex) || 0;
  const parkProg = trackProgress.isPointToPoint
    ? Math.min(0.996, 0.962 + slotIdx * 0.008)
    : 0.020 + slotIdx * 0.014;
  const { pos: parkPt, tangent } = trackProgress.sampleAtProgress(parkProg);
  const right = new THREE.Vector3(-tangent.z, 0, tangent.x);
  const sideOffset = slotIdx % 2 === 0 ? -3.4 : 3.4;
  playerFinishParkPos = parkPt.clone().addScaledVector(right, sideOffset);

  // Initial celebratory 3D confetti fountain + exhaust flame bursts around the car!
  particles.launchCelebration(playerPhysics.position, 95);
  playerCar.triggerBackfire();

  const bannerMsg = !isRace
    ? 'SESSION COMPLETE!'
    : pos === 1
      ? 'VICTORY! P1 CHAMPION!'
      : pos <= 3
        ? `PODIUM FINISH — P${pos}!`
        : `RACE FINISHED — P${pos}`;
  hud.showBanner(bannerMsg, 2.4);

  if (isMultiplayerRace && socketClient.isConnected) {
    socketClient.send('race_finish', { finishTimeMs: Math.round(totalRaceTimeMs) });
    sendLocalPlayerStateSnapshot();
  }
  updateStartButtonState();

  setTimeout(() => {
    if (state !== 'finished' || finishModalShown) return;
    finishModalShown = true;

    const badgeInfo = !isRace || pos === 1
      ? { text: '1ST PLACE WINNER!', cls: 'tier-gold', cardGold: true }
      : pos === 2
        ? { text: '2ND PLACE PODIUM', cls: 'tier-silver', cardGold: false }
        : pos === 3
          ? { text: '3RD PLACE PODIUM', cls: 'tier-bronze', cardGold: false }
          : { text: `FINISHED P${pos}`, cls: 'tier-cyan', cardGold: false };

    elModalVictoryBadge.textContent = badgeInfo.text;
    elModalVictoryBadge.className = `victory-badge ${badgeInfo.cls}`;
    elModalCard.classList.remove('win-pop', 'tier-gold');
    void elModalCard.offsetWidth;
    elModalCard.classList.add('win-pop');
    if (badgeInfo.cardGold) elModalCard.classList.add('tier-gold');

    spawnModalConfetti(pos === 1 ? 56 : 36);

    elModalTitle.textContent = isRace
      ? pos === 1
        ? 'GRAND PRIX CHAMPION!'
        : `RACE FINISHED — P${pos}`
      : 'SESSION COMPLETE';
    elModalBody.innerHTML = `
    <div class="modal-stat"><span>Position</span><strong>${isRace ? `P${pos} / ${aiRacers.length + 1}` : 'Time Attack'}</strong></div>
    <div class="modal-stat"><span>Total Time</span><strong>${formatTime(totalRaceTimeMs)}</strong></div>
    <div class="modal-stat"><span>Best Lap</span><strong>${formatTime(bestLapMs)}</strong></div>
    <div class="modal-stat"><span>Last Lap</span><strong>${formatTime(lastLapMs)}</strong></div>
  `;
    elModalQualityWrap?.classList.add('hidden');
    elBtnResume.classList.add('hidden');
    elModalOverlay.classList.remove('hidden');
  }, 2200);
}

function clearSplitExtraPlayers() {
  for (const s of splitExtras) {
    try {
      s.girl?.destroy?.();
      if (s.car?.root) scene.remove(s.car.root);
    } catch {
      // ignore teardown errors
    }
  }
  splitExtras = [];
  splitSlots = [];
}

function makeSplitPeerAdapter(slotObj) {
  return {
    get id() { return slotObj.id; },
    get name() { return slotObj.name; },
    get characterId() { return slotObj.characterId; },
    get position() { return slotObj.physics.position; },
    get velocity() { return slotObj.physics.velocity; },
    get yaw() { return slotObj.physics.yaw; },
    get car() { return slotObj.car; },
    get physics() { return slotObj.physics; },
    get destroyed() { return Boolean(slotObj.girl?.isEjected?.() || slotObj.physics.ejectedTimer > 0); },
    get frozen() { return slotObj.physics.frozenTimer > 0; },
    get finished() { return slotObj.finished; },
    get gridSlot() { return slotObj.slotIndex; },
    get totalProgress() { return slotObj.totalProgress; },
    applyImpact(dirX, dirZ, strength, hitSpeed = 10) {
      if (slotObj.finished) return;
      const len = Math.hypot(dirX, dirZ) || 1;
      const nx = dirX / len;
      const nz = dirZ / len;
      slotObj.physics.velocity.x += nx * strength;
      slotObj.physics.velocity.z += nz * strength;
      if (hitSpeed >= 8.0 && slotObj.physics.damageCooldown <= 0) {
        slotObj.physics.damage = Math.min(1.0, slotObj.physics.damage + Math.min(0.28, hitSpeed / 56));
        slotObj.physics.damageCooldown = 0.38;
        slotObj.physics.damageRecoveryDelay = 5.0;
      }
      slotObj.physics.lastWallImpact = Math.max(slotObj.physics.lastWallImpact || 0, Math.min(1, hitSpeed / 18));
    },
    destroy(vx = 0, vz = 0, weaponId = 'rocket') {
      if (slotObj.finished) return false;
      slotObj.physics.applyWeaponHit?.(vx, vz, weaponId);
      slotObj.car?.setWrecked?.(true, particles, slotObj.physics.velocity, slotObj.physics.position.y);
      return true;
    },
    freeze() {
      if (slotObj.finished) return false;
      slotObj.physics.applyWeaponHit?.(0, 0, 'snowball');
      slotObj.car?.setFrozen?.(true);
      return true;
    }
  };
}

function createSplitSlot(slotIdx, gridSlot) {
  const meta = SPLIT_PLAYER_META[slotIdx];
  const cfg = splitConfig.slots[slotIdx] || splitConfig.slots[0];
  const isPrimary = slotIdx === 0;
  const slotCarId = isCarModelLoaded(cfg.carId) ? cfg.carId : config.carId;
  const slotCharId = isRacerGirlLoaded(cfg.characterId)
    ? cfg.characterId
    : (isRacerGirlLoaded(config.characterId) ? config.characterId : 'racer_girl');

  let car = playerCar;
  let girl = playerGirl;
  let phys = playerPhysics;
  let cam = camera;
  let rig = cameraRig;
  let nameTag = playerNameTag;

  if (!isPrimary) {
    car = createCarInstance({ carId: slotCarId, liveryColor: meta.color, isPlayer: false });
    scene.add(car.root);
    girl = createRacerGirlInstance({ carModel: car, characterId: slotCharId, isPlayer: true });
    cam = new THREE.PerspectiveCamera(64, 1.0, 0.14, camera.far);
    rig = new CameraRig(cam);
    rig.setCockpitConfig(getCarMeta(slotCarId).cockpit);
    rig.setCarChaseConfig({
      halfW: car.halfW,
      halfL: car.halfL,
      halfH: car.halfH,
      topSpeedScale: getCarMeta(slotCarId).physics?.topSpeedScale ?? 1.0,
      mapSpeedScale: track?.meta?.speedScale ?? getTrackMeta(config.trackId).speedScale ?? 1.0
    });
    phys = new CarPhysics({
      track,
      trackProgress,
      gearbox: config.gearbox,
      carProfile: getCarMeta(slotCarId).physics
    });
    phys.setCarDimensions(car.halfW, car.halfL, car.wheelFootprint);
    nameTag = createCarNameTag({
      name: meta.name,
      slotIndex: gridSlot,
      health: 1,
      carModel: car,
      carId: slotCarId
    });
    car.root.add(nameTag.sprite);
  }

  const pose = trackProgress.getGridPose(gridSlot);
  phys.gearbox = config.gearbox;
  phys.resetToPose(pose.pos, pose.yaw);
  car.root.position.copy(phys.position);
  car.root.rotation.set(0, phys.yaw, 0);
  car.setFrozen?.(false);
  car.setWrecked?.(false);
  car.setDamage?.(0);
  car.setDoorOpen?.(0);
  car.clearWeapon?.();
  car.updateVisuals?.({ dt: 0.5, speed: 0, steerAngle: 0, pitch: phys.pitch || 0, roll: phys.roll || 0, braking: false, continuousFlame: 0, track });
  girl?.resetEjection?.();
  girl?.setCockpitHidden?.(false);
  girl?.setState({ dt: 0.016, mode: 'outside', walkProgress: 0, steerAngle: 0 });

  const proj = trackProgress.project(phys.position, -1);
  const slotObj = {
    idx: slotIdx,
    id: meta.id,
    name: meta.name,
    colorHex: meta.colorHex,
    slotIndex: gridSlot,
    car,
    girl,
    physics: phys,
    camera: cam,
    cameraRig: rig,
    nameTag,
    lap: 1,
    lapStartTime: 0,
    bestLapMs: 0,
    lastLapMs: 0,
    totalRaceTimeMs: 0,
    sectorMask: 0,
    lastProgress: proj.progress,
    hintIndex: proj.index,
    totalProgress: proj.progress - 1,
    crossedStartLine: Boolean(trackProgress.isPointToPoint),
    finished: false,
    finishParkPos: null,
    repairTimer: 0,
    wasEjected: false,
    prevDamage: 0,
    prevFrozen: false,
    prevGear: 1,
    prevThrottle: false,
    prevSignedSpeed: 0,
    aimHoldActive: false,
    aimHoldFired: false,
    aimCycleOffset: 0,
    pendingWeaponFire: false,
    pendingWeaponTargetId: null,
    pendingWeaponAimDir: new THREE.Vector3(),
    hasPendingWeaponAimDir: false,
    lastNoWeaponBannerAt: 0,
    footInput: { forward: false, back: false, left: false, right: false, sprint: false, jump: false },
    carInput: { throttle: false, throttleAmount: 0, brake: false, brakeAmount: 0, left: false, right: false, steer: 0, handbrake: false, boost: false },
    rearContacts: [new THREE.Vector3(), new THREE.Vector3()],
    tireFxAccum: 0,
    hoodWorldPos: new THREE.Vector3(),
    lastTelem: null,
    asPeer: null
  };
  slotObj.asPeer = makeSplitPeerAdapter(slotObj);
  rig.snap(phys.position, phys.yaw);

  if (!isPrimary) splitExtras.push(slotObj);
  return slotObj;
}

function clearRivalsAndRemotes() {
  clearSplitExtraPlayers();
  for (const ai of aiRacers) {
    if (ai.destroyInstance) {
      ai.destroyInstance();
    } else {
      ai.girl?.destroy?.();
      scene.remove(ai.car.root);
    }
  }
  aiRacers = [];
  remoteRacers.clear();
}

function emitBumpToPeer(targetId, nx, nz, impulse, hitSpeed) {
  if (!isMultiplayerRace || !socketClient.isConnected) return;
  if (!targetId || String(targetId).startsWith('bot_')) return;
  socketClient.send('car_bump', {
    targetId,
    nx: Number(nx.toFixed(4)),
    nz: Number(nz.toFixed(4)),
    impulse: Number(impulse.toFixed(2)),
    hitSpeed: Number(hitSpeed.toFixed(2))
  });
}

const FIXED_RIVAL_CAR_IDS = ['awesome_jdm', 'modern_sports', 'fennec', 'cartoon_sports'];
const FIXED_RIVAL_CHAR_IDS = ['hinata_bikini', 'asuka', 'race_driver', 'racer_girl'];

function getStableRivalCarPool(excludeIds = null) {
  // Keep rival lineup locked to a fixed subset so background garage warmup never mutates grid cars
  const loaded = FIXED_RIVAL_CAR_IDS.filter((id) => preloadedCarIds.has(id) && isCarModelLoaded(id));
  if (!loaded.length) return [config.carId];
  const excluded = excludeIds instanceof Set ? excludeIds : new Set([config.carId]);
  const nonPlayer = loaded.filter((id) => !excluded.has(id));
  return nonPlayer.length ? nonPlayer : loaded;
}

function getStableRivalCharPool(excludeIds = null) {
  const safePlayerChar = isCharacterUnlocked(config.characterId) ? config.characterId : 'racer_girl';
  const loaded = FIXED_RIVAL_CHAR_IDS.filter((id) => isRacerGirlLoaded(id) && isCharacterUnlocked(id));
  if (!loaded.length) return [safePlayerChar];
  const excluded = excludeIds instanceof Set ? excludeIds : new Set([safePlayerChar]);
  const nonPlayer = loaded.filter((id) => !excluded.has(id));
  return nonPlayer.length ? nonPlayer : loaded;
}

function setupGridAndCars({ botsOverride = null, preserveExisting = false } = {}) {
  const useMultiGrid = Boolean(netMode === 'multi' && socketClient.room);
  let playerSlot = netMode === 'split' ? 0 : (config.mode === 'race' ? 3 : 0);

  if (useMultiGrid) {
    const room = socketClient.room;
    const me = room.players?.find((p) => p.id === socketClient.playerId);
    playerSlot = me ? me.slot : 0;
  }
  playerSlotIndex = playerSlot;
  attachOrRefreshPlayerNameTag();

  const pose = trackProgress.getGridPose(playerSlot);
  playerPhysics.gearbox = config.gearbox;
  playerPhysics.resetToPose(pose.pos, pose.yaw);
  playerCar.root.position.copy(playerPhysics.position);
  playerCar.root.rotation.set(0, playerPhysics.yaw, 0);

  const proj = trackProgress.project(playerPhysics.position, -1);
  hintIndex = proj.index;
  lastProgress = proj.progress;
  crossedStartLine = Boolean(trackProgress.isPointToPoint);

  if (preserveExisting) {
    // Reuse the exact cars & drivers already visible on the menu/session grid so starting never swaps vehicles
    for (const ai of aiRacers) {
      ai.resetToGrid();
    }
  } else {
    clearRivalsAndRemotes();

    if (useMultiGrid) {
      const room = socketClient.room;
      const laneScale = (trackProgress.laneSpread || 2.4) / 2.4;
      const humanCarExcludes = new Set([config.carId]);
      const humanCharExcludes = new Set([isCharacterUnlocked(config.characterId) ? config.characterId : 'racer_girl']);
      for (const p of room.players || []) {
        if (p.carId) humanCarExcludes.add(p.carId);
        if (p.characterId) humanCharExcludes.add(p.characterId);
      }
      const allCarIds = getStableRivalCarPool(humanCarExcludes);
      const allCharIds = getStableRivalCharPool(humanCharExcludes);

      // Add remote human peers in room
      for (const p of room.players || []) {
        if (p.id === socketClient.playerId) continue;
        const remote = new RemoteRacer({
          id: p.id,
          name: p.name,
          carId: p.carId || config.carId,
          characterId: resolveVisibleCharacterId(p.characterId || 'racer_girl'),
          liveryColor: p.color ?? 0x2563eb,
          gridSlot: p.slot,
          scene,
          track,
          trackProgress,
          onBump: emitBumpToPeer
        });
        remoteRacers.set(p.id, remote);
        aiRacers.push(remote);
      }

      // Add synchronized AI filler bots (Host simulates them locally; Guests interpolate bot_states)
      let bots = botsOverride;
      if (!bots && room.aiFill) {
        const botNames = ['Horizon #2', 'Scuderia #7', 'Apex #14', 'Veloce #21'];
        const slotColors = [0x2563eb, 0xdc2626, 0x059669, 0xd97706];
        bots = [];
        for (let s = (room.players?.length || 1); s < 4; s++) {
          bots.push({
            id: `bot_${s}`,
            name: botNames[s % botNames.length],
            slot: s,
            color: slotColors[s % slotColors.length],
            pace: Math.max(0.92, 1.04 - s * 0.04)
          });
        }
      }

      if (Array.isArray(bots)) {
        const isHost = socketClient.isHost;
        for (let bIdx = 0; bIdx < bots.length; bIdx++) {
          const b = bots[bIdx];
          const bCarId = b.carId && isCarModelLoaded(b.carId) ? b.carId : allCarIds[bIdx % allCarIds.length];
          const bCharId = b.characterId && isRacerGirlLoaded(b.characterId)
            ? b.characterId
            : allCharIds[bIdx % allCharIds.length];
          if (isHost) {
            const car = createCarInstance({ carId: bCarId, liveryColor: b.color, isPlayer: false });
            scene.add(car.root);
            const ai = new AIRacer({
              id: b.id,
              name: b.name,
              carId: bCarId,
              characterId: bCharId,
              carModel: car,
              liveryColor: b.color,
              track,
              trackProgress,
              gridSlot: b.slot,
              paceFactor: b.pace || 0.98,
              laneOffset: ((b.slot % 2 === 0 ? -1 : 1) * 2.0) * laneScale
            });
            aiRacers.push(ai);
          } else {
            const remoteBot = new RemoteRacer({
              id: b.id,
              name: b.name,
              carId: bCarId,
              characterId: bCharId,
              liveryColor: b.color,
              gridSlot: b.slot,
              paceFactor: b.pace || 0.98,
              laneOffset: ((b.slot % 2 === 0 ? -1 : 1) * 2.0) * laneScale,
              scene,
              track,
              trackProgress
            });
            remoteRacers.set(b.id, remoteBot);
            aiRacers.push(remoteBot);
          }
        }
      }
    } else if (netMode === 'split') {
      const nHumans = Math.min(3, Math.max(2, splitConfig.playerCount));
      splitSlots = [];
      for (let i = 0; i < nHumans; i++) {
        splitSlots.push(createSplitSlot(i, i));
      }
      const laneScale = (trackProgress.laneSpread || 2.4) / 2.4;
      const splitCarExcludes = new Set(splitSlots.map((s) => s.carId));
      const splitCharExcludes = new Set(splitSlots.map((s) => s.characterId));
      const aiPool = getStableRivalCarPool(splitCarExcludes);
      const aiCharPool = getStableRivalCharPool(splitCharExcludes);
      const botMeta = [
        { id: 'bot_sp_1', name: 'Horizon #2', color: 0x2563eb, pace: 1.03 },
        { id: 'bot_sp_2', name: 'Scuderia #7', color: 0xdc2626, pace: 0.98 },
        { id: 'bot_sp_3', name: 'Apex #14', color: 0x059669, pace: 0.94 }
      ];
      if (splitConfig.aiFill) {
        for (let slot = nHumans; slot < 4; slot++) {
          const botIdx = slot - nHumans;
          const cfg = botMeta[botIdx % botMeta.length];
          const aiCarId = aiPool[botIdx % aiPool.length];
          const aiCharId = aiCharPool[botIdx % aiCharPool.length];
          const car = createCarInstance({ carId: aiCarId, liveryColor: cfg.color, isPlayer: false });
          scene.add(car.root);
          const ai = new AIRacer({
            id: cfg.id,
            name: cfg.name,
            carId: aiCarId,
            characterId: aiCharId,
            carModel: car,
            liveryColor: cfg.color,
            track,
            trackProgress,
            gridSlot: slot,
            paceFactor: cfg.pace,
            laneOffset: ((slot % 2 === 0 ? -1 : 1) * 2.0) * laneScale
          });
          aiRacers.push(ai);
        }
      }
    } else if (config.mode === 'race') {
      const laneScale = (trackProgress.laneSpread || 2.4) / 2.4;
      const aiPool = getStableRivalCarPool();
      const aiCharPool = getStableRivalCharPool();
      const aiConfigs = [
        { id: 1, name: 'Horizon #2', color: 0x2563eb, slot: 0, pace: 1.04, lane: -2.2 * laneScale },
        { id: 2, name: 'Scuderia #7', color: 0xdc2626, slot: 1, pace: 0.99, lane: 2.2 * laneScale },
        { id: 3, name: 'Apex #14', color: 0x059669, slot: 2, pace: 0.94, lane: -1.4 * laneScale }
      ];
      for (let i = 0; i < aiConfigs.length; i++) {
        const cfg = aiConfigs[i];
        const aiCarId = aiPool[i % aiPool.length];
        const aiCharId = aiCharPool[i % aiCharPool.length];
        const car = createCarInstance({ carId: aiCarId, liveryColor: cfg.color, isPlayer: false });
        scene.add(car.root);
        const ai = new AIRacer({
          id: cfg.id,
          name: cfg.name,
          carId: aiCarId,
          characterId: aiCharId,
          carModel: car,
          liveryColor: cfg.color,
          track,
          trackProgress,
          gridSlot: cfg.slot,
          paceFactor: cfg.pace,
          laneOffset: cfg.lane
        });
        aiRacers.push(ai);
      }
    }
  }

  cameraRig.snap(playerPhysics.position, playerPhysics.yaw);

  // Restore player car & driver 100% clean/undamaged/intact on menu & grid reset
  prevPlayerDamage = 0;
  prevPlayerFrozen = false;
  wasPlayerEjected = false;
  playerRepairTimer = 0;
  playerCar?.setFrozen?.(false);
  playerCar?.setWrecked?.(false);
  playerCar?.setDamage?.(0);
  playerCar?.setDoorOpen?.(0);
  playerCar?.clearWeapon?.();
  syncAllCarNightLights();
  playerCar?.updateVisuals?.({
    dt: 0.5,
    speed: 0,
    steerAngle: 0,
    pitch: playerPhysics.pitch || 0,
    roll: playerPhysics.roll || 0,
    flipPitch: 0,
    flipRoll: 0,
    airHeight: 0,
    braking: false,
    continuousFlame: 0,
    track
  });
  playerGirl?.resetEjection?.();
  playerGirl?.setCockpitHidden?.(state !== 'menu' && cameraRig.modeIdx === 3);
  playerGirl?.setState({ dt: 0.016, mode: 'outside', walkProgress: 0, steerAngle: 0 });
  for (const ai of aiRacers) ai.updateGirl?.({ dt: 0.016, mode: 'outside', walkProgress: 0 });
  particles.setGroundSampler?.(track);
  particles.clearSkids();
  particles.clearDebris?.();
  particles.clearCelebration?.();
  hud.setOnFootState?.({ isOnFoot: false, nearCarDoor: false, repairPct: 100, canDrive: true });
  if (weapons && track && trackProgress) {
    weapons.clearProjectiles?.();
    weapons.equipped = null;
    const extraLocalCars = splitExtras.map((s) => s.car).filter(Boolean);
    weapons.resetSession(playerCar, track, trackProgress, aiRacers, extraLocalCars);
    if (isMultiplayerRace && socketClient.isConnected) {
      weapons.setMultiplayerCallbacks({
        enabled: true,
        localPlayerId: socketClient.playerId,
        onLootboxClaim: (zoneIdx, ownerId, weaponId) => {
          socketClient.send('weapon_pickup', { zoneIdx, ownerId, weaponId });
        },
        onWeaponFire: (payload) => {
          socketClient.send('weapon_fire', payload);
        },
        onWeaponHit: (payload) => {
          socketClient.send('weapon_hit', payload);
        }
      });
    } else {
      weapons.setMultiplayerCallbacks(null);
    }
  }
  updatePlayerNameTagVisual?.();
}

function promoteBotsToLocalHost() {
  if (!isMultiplayerRace || !socketClient.isHost) return;
  let promotedAny = false;
  const laneScale = (trackProgress.laneSpread || 2.4) / 2.4;

  for (let i = 0; i < aiRacers.length; i++) {
    const r = aiRacers[i];
    if (!r || !r.isRemote || !String(r.id).startsWith('bot_')) continue;

    promotedAny = true;
    const slot = Number(r.gridSlot) || 0;
    const safeCarId = isCarModelLoaded(r.carId) ? r.carId : config.carId;
    const safeCharId = isRacerGirlLoaded(r.characterId)
      ? r.characterId
      : (isRacerGirlLoaded(config.characterId) ? config.characterId : 'racer_girl');
    const car = createCarInstance({
      carId: safeCarId,
      liveryColor: r.liveryColor,
      isPlayer: false
    });
    scene.add(car.root);

    const ai = new AIRacer({
      id: r.id,
      name: r.name,
      carId: safeCarId,
      characterId: safeCharId,
      carModel: car,
      liveryColor: r.liveryColor,
      track,
      trackProgress,
      gridSlot: slot,
      paceFactor: r.paceFactor || Math.max(0.92, 1.04 - slot * 0.04),
      laneOffset: r.laneOffset || ((slot % 2 === 0 ? -1 : 1) * 2.0) * laneScale
    });

    ai.physics.position.copy(r.position);
    ai.physics.velocity.copy(r.velocity);
    ai.physics.yaw = r.yaw || 0;
    ai.physics.steerAngle = r.steerAngle || 0;
    ai.physics.pitch = r.pitch || 0;
    ai.physics.roll = r.roll || 0;
    ai.physics.flipPitch = r.flipPitch || 0;
    ai.physics.flipRoll = r.flipRoll || 0;
    ai.physics.airHeight = r.airHeight || 0;
    ai.physics.damage = r.damage || 0;
    ai.prevDamage = r.damage || 0;
    ai.frozen = Boolean(r.frozen);
    ai.physics.frozenTimer = r.frozen ? 2.5 : 0;
    ai.destroyed = Boolean(r.destroyed);
    ai.destroyTimer = r.destroyed ? 3.5 : 0;
    ai.lap = r.lap || 1;
    ai.progress = r.progress || 0;
    ai.lastProgress = r.progress || 0;
    ai.totalProgress = r.totalProgress ?? -1;
    ai.crossedStartLine = ai.lap > 1 || ai.totalProgress >= 0;
    ai.passedHalfLap = ai.progress > 0.55;
    ai.finished = Boolean(r.finished);
    ai.finishTimeMs = r.finishTimeMs || 0;
    const pProj = trackProgress.project(ai.physics.position, -1);
    ai.hintIndex = pProj.index;

    if (ai.frozen) car.setFrozen?.(true);
    if (ai.destroyed) {
      car.setWrecked?.(true);
      ai.physics.ejectedTimer = 3.0;
    } else if (ai.damage > 0.02) {
      car.setDamage?.(ai.damage);
    }
    ai.syncVisual(0.016, Boolean(r.braking), 0);
    ai.updateGirl({ dt: 0.016, mode: 'seated', walkProgress: 1 });

    weapons?.rebindBotCar?.(r.id, car);

    r.destroyInstance();
    remoteRacers.delete(r.id);
    aiRacers[i] = ai;
  }

  if (promotedAny) {
    mpBotSendAccum = 0.05;
    hud.showBanner('HOST LEFT — YOU ARE NOW RACE HOST', 2.2);
  }
}

const _mpFastRound2 = (v) => Math.round(v * 100) / 100;
const _mpFastRound3 = (v) => Math.round(v * 1000) / 1000;
const _mpFastRound4 = (v) => Math.round(v * 10000) / 10000;
const _mpPlayerPkt = {
  type: 'player_state',
  pos: [0, 0, 0],
  vel: [0, 0, 0],
  yaw: 0,
  steer: 0,
  spd: 0,
  pitch: 0,
  roll: 0,
  fPitch: 0,
  fRoll: 0,
  air: 0,
  brk: false,
  bst: false,
  dmg: 0,
  frz: false,
  des: false,
  lap: 1,
  prog: 0,
  tProg: 0,
  fin: false,
  finMs: 0,
  foot: null
};
const _mpBotPacket = { type: 'bot_states', bots: [] };
const _mpBotPool = [];

function sendLocalPlayerStateSnapshot() {
  if (!isMultiplayerRace || !socketClient.isConnected || !playerPhysics) return;
  const p = playerPhysics.position;
  const v = playerPhysics.velocity;
  const foot = playerGirl?.isEjected?.() ? playerGirl.getRemoteFootState?.() : null;
  _mpPlayerPkt.pos[0] = _mpFastRound2(p.x);
  _mpPlayerPkt.pos[1] = _mpFastRound2(p.y);
  _mpPlayerPkt.pos[2] = _mpFastRound2(p.z);
  _mpPlayerPkt.vel[0] = _mpFastRound2(v.x);
  _mpPlayerPkt.vel[1] = _mpFastRound2(v.y);
  _mpPlayerPkt.vel[2] = _mpFastRound2(v.z);
  _mpPlayerPkt.yaw = _mpFastRound3(playerPhysics.yaw);
  _mpPlayerPkt.steer = _mpFastRound3(playerPhysics.steerAngle);
  _mpPlayerPkt.spd = _mpFastRound2(lastTelem?.signedSpeedMs || 0);
  _mpPlayerPkt.pitch = _mpFastRound3(playerPhysics.pitch);
  _mpPlayerPkt.roll = _mpFastRound3(playerPhysics.roll);
  _mpPlayerPkt.fPitch = _mpFastRound3(playerPhysics.flipPitch);
  _mpPlayerPkt.fRoll = _mpFastRound3(playerPhysics.flipRoll);
  _mpPlayerPkt.air = _mpFastRound2(playerPhysics.airHeight);
  _mpPlayerPkt.brk = Boolean(!foot && (playerPhysics.braking || _mergedCarInput.brake || _mergedCarInput.handbrake));
  _mpPlayerPkt.bst = Boolean(!foot && _mergedCarInput.boost);
  _mpPlayerPkt.dmg = _mpFastRound2(playerPhysics.damage || 0);
  _mpPlayerPkt.frz = playerPhysics.frozenTimer > 0;
  _mpPlayerPkt.des = playerPhysics.ejectedTimer > 0 || Boolean(playerGirl?.isEjected?.());
  _mpPlayerPkt.lap = lap;
  _mpPlayerPkt.prog = _mpFastRound4(lastProgress);
  _mpPlayerPkt.tProg = _mpFastRound4((crossedStartLine ? lap - 1 : -1) + lastProgress);
  _mpPlayerPkt.fin = state === 'finished';
  _mpPlayerPkt.finMs = state === 'finished' ? Math.round(totalRaceTimeMs) : 0;
  _mpPlayerPkt.foot = foot;
  socketClient.sendPacket(_mpPlayerPkt);
}

function sendHostBotStatesSnapshot() {
  if (!isMultiplayerRace || !socketClient.isConnected || !socketClient.isHost) return;
  const outBots = _mpBotPacket.bots;
  outBots.length = 0;
  for (let i = 0; i < aiRacers.length; i++) {
    const ai = aiRacers[i];
    if (!ai || ai.isRemote) continue;
    const slotIdx = outBots.length;
    let b = _mpBotPool[slotIdx];
    if (!b) {
      b = {
        id: '',
        pos: [0, 0, 0],
        vel: [0, 0, 0],
        yaw: 0,
        steer: 0,
        spd: 0,
        pitch: 0,
        roll: 0,
        fPitch: 0,
        fRoll: 0,
        air: 0,
        brk: false,
        bst: false,
        dmg: 0,
        frz: false,
        des: false,
        lap: 1,
        prog: 0,
        tProg: -1,
        fin: false,
        finMs: 0
      };
      _mpBotPool[slotIdx] = b;
    }
    b.id = ai.id;
    b.pos[0] = _mpFastRound2(ai.position.x);
    b.pos[1] = _mpFastRound2(ai.position.y);
    b.pos[2] = _mpFastRound2(ai.position.z);
    b.vel[0] = _mpFastRound2(ai.velocity.x);
    b.vel[1] = _mpFastRound2(ai.velocity.y);
    b.vel[2] = _mpFastRound2(ai.velocity.z);
    b.yaw = _mpFastRound3(ai.yaw);
    b.steer = _mpFastRound3(ai.steerAngle);
    b.spd = _mpFastRound2(ai.speed || 0);
    b.pitch = _mpFastRound3(ai.physics?.pitch || 0);
    b.roll = _mpFastRound3(ai.physics?.roll || 0);
    b.fPitch = _mpFastRound3(ai.flipPitch || 0);
    b.fRoll = _mpFastRound3(ai.flipRoll || 0);
    b.air = _mpFastRound2(ai.airHeight || 0);
    b.brk = Boolean(ai.physics?.braking);
    b.bst = Boolean(ai.boostTimer > 0);
    b.dmg = _mpFastRound2(ai.damage || 0);
    b.frz = Boolean(ai.frozen);
    b.des = Boolean(ai.destroyed);
    b.lap = ai.lap || 1;
    b.prog = _mpFastRound4(ai.progress || 0);
    b.tProg = _mpFastRound4(ai.totalProgress || -1);
    b.fin = Boolean(ai.finished);
    b.finMs = Math.round(ai.finishTimeMs || 0);
    outBots.push(b);
  }
  if (!outBots.length) return;
  socketClient.sendPacket(_mpBotPacket);
}

function startSession({ syncedBots = null, syncedStartAt = 0 } = {}) {
  clearCelebrationUI();
  audio.init();
  audio.stopCustomSfx?.();
  audio.resetHitTracking?.();
  audio.setCarProfile(config.carId);
  audio.setActive(true);
  elMenuOverlay.classList.add('hidden');
  elModalOverlay.classList.add('hidden');

  mpCountdownStartAt = syncedStartAt || 0;
  mpStateSendAccum = 0;
  mpBotSendAccum = 0;
  mpFinishSendAccum = 0;
  _rosterAccum = 1;
  lastTelem = null;

  const wantAiCount = config.mode === 'race' ? 3 : 0;
  const wantSlot = config.mode === 'race' ? 3 : 0;
  const seenBotChars = new Set([isCharacterUnlocked(config.characterId) ? config.characterId : 'racer_girl']);
  const seenBotCars = new Set([config.carId]);
  const gridHasDistinctRivals = aiRacers.every((ai) => {
    const ch = ai?.characterId || 'racer_girl';
    const ca = ai?.carId || config.carId;
    const dupChar = seenBotChars.has(ch) && getStableRivalCharPool().some((id) => !seenBotChars.has(id));
    const dupCar = seenBotCars.has(ca) && getStableRivalCarPool().some((id) => !seenBotCars.has(id));
    seenBotChars.add(ch);
    seenBotCars.add(ca);
    return !dupChar && !dupCar;
  });
  const canReuseSoloGrid =
    !isMultiplayerRace &&
    netMode === 'solo' &&
    !syncedBots &&
    playerCar &&
    playerPhysics &&
    playerSlotIndex === wantSlot &&
    aiRacers.length === wantAiCount &&
    gridHasDistinctRivals &&
    aiRacers.every((ai) => ai && !ai.isRemote && ai.car && ai.car.root && ai.physics && ai.track === track);

  setupGridAndCars({ botsOverride: syncedBots, preserveExisting: canReuseSoloGrid });
  resetWeaponAim();
  pendingWeaponFire = false;

  lap = 1;
  bestLapMs = 0;
  lastLapMs = 0;
  totalRaceTimeMs = 0;
  lapStartTime = 0;
  raceStartTime = 0;
  sectorMask = 0;
  countdownTimer = 0;
  lastBeepStage = 0;
  finishModalShown = false;
  finishElapsed = 0;
  finishBurstTimer = 0;
  playerFinishParkPos = null;
  splitFinishLeadTimer = -1;

  isSplitRace = !isMultiplayerRace && netMode === 'split' && splitSlots.length >= 2;
  _sharedCamState.initialized = false;
  if (isSplitRace) {
    const isSingleWin = splitConfig.layout2P === 'single';
    const isTriple = splitConfig.playerCount >= 3;
    hud.elHud?.classList.toggle('single-multi-active', isSingleWin);
    hud.elHud?.classList.toggle('split-active', !isSingleWin);
    hud.elHud?.classList.toggle('split-triple', !isSingleWin && isTriple);
    splitHud.setTrackProgress(trackProgress, getTrackMeta(config.trackId).name);
    splitHud.configureLayout(splitConfig.playerCount, splitConfig.layout2P);
    splitHud.clearBanners();
    if (isSingleWin) {
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, _viewW, _viewH);
      camera.aspect = _viewW / _viewH;
      camera.updateProjectionMatrix();
      hud.show(true);
    } else {
      hud.show(false);
      hud.elHud?.classList.remove('hidden');
    }
  } else {
    hud.elHud?.classList.remove('split-active', 'split-triple', 'single-multi-active');
    splitHud.hide();
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, _viewW, _viewH);
    camera.aspect = _viewW / _viewH;
    camera.updateProjectionMatrix();
    hud.show(config.mode === 'race');
  }
  applyQuality();
  let needsShaderCompile = !compiledAssetKeys.has(`track:${config.trackId}`)
    || !compiledAssetKeys.has(`car:${config.carId}`)
    || !compiledAssetKeys.has(`char:${config.characterId}`);
  if (!needsShaderCompile) {
    for (const ai of aiRacers) {
      const cid = ai.carId || ai.car?.carId;
      const chId = ai.characterId;
      if ((cid && !compiledAssetKeys.has(`car:${cid}`)) || (chId && !compiledAssetKeys.has(`char:${chId}`))) {
        needsShaderCompile = true;
        break;
      }
    }
  }
  if (!needsShaderCompile && isSplitRace) {
    for (let i = 1; i < splitSlots.length; i++) {
      const sc = splitConfig.slots[i];
      if ((sc?.carId && !compiledAssetKeys.has(`car:${sc.carId}`)) || (sc?.characterId && !compiledAssetKeys.has(`char:${sc.characterId}`))) {
        needsShaderCompile = true;
        break;
      }
    }
  }
  if (needsShaderCompile) {
    renderer.compile(scene, camera);
    compiledAssetKeys.add(`track:${config.trackId}`);
    compiledAssetKeys.add(`car:${config.carId}`);
    compiledAssetKeys.add(`char:${config.characterId}`);
    for (const ai of aiRacers) {
      const cid = ai.carId || ai.car?.carId;
      if (cid) compiledAssetKeys.add(`car:${cid}`);
      if (ai.characterId) compiledAssetKeys.add(`char:${ai.characterId}`);
    }
    for (let i = 1; i < splitSlots.length; i++) {
      const sc = splitConfig.slots[i];
      if (sc?.carId) compiledAssetKeys.add(`car:${sc.carId}`);
      if (sc?.characterId) compiledAssetKeys.add(`char:${sc.characterId}`);
    }
  }
  if (track && track.setGantryLights) track.setGantryLights(1, false);
  hud.setStartLights(1, false, true);
  playerCar?.setCockpitView?.(!isSplitRace && cameraRig.modeIdx === 3);
  playerGirl?.setCockpitHidden?.(!isSplitRace && cameraRig.modeIdx === 3);
  updateVoiceUI();
  prevTime = performance.now();
  state = 'countdown';
}

function computePlayerStanding() {
  const playerProj = trackProgress.project(playerPhysics.position, hintIndex);
  const playerTotal = (crossedStartLine ? lap - 1 : -1) + playerProj.progress;
  let rank = 1;
  for (const ai of aiRacers) {
    if (state === 'finished') {
      if (ai.finished) rank++;
    } else if (ai.finished || ai.totalProgress > playerTotal) {
      rank++;
    }
  }
  return rank;
}

let _bgWarmupStarted = false;
let _initRunning = false;

async function waitMenuIdle(gapMs = 280) {
  await new Promise((r) => setTimeout(r, gapMs));
  while (state !== 'menu' || isSwitchingAsset) {
    await new Promise((r) => setTimeout(r, 900));
  }
  if (typeof requestIdleCallback === 'function') {
    await new Promise((r) => requestIdleCallback(r, { timeout: 600 }));
  }
}

async function startBackgroundWarmup() {
  if (_bgWarmupStarted) return;
  _bgWarmupStarted = true;

  // 1. Preload lootboxes & 3 weapon models immediately once menu opens (~3.3 MB, Start button waits cleanly if needed)
  try {
    await weapons.preloadAssets(renderer, camera);
    if (state === 'menu') {
      weapons.warmUpShaders?.(renderer, camera, { asyncCompile: true });
    }
  } catch {
    // ignore background weapons error
  }

  // 2. Warm remaining lightweight starter AI cars & drivers silently in background (never mutate live menu grid)
  const lightStarterCars = ['awesome_jdm', 'modern_sports', 'fennec'];
  for (const carId of lightStarterCars) {
    await waitMenuIdle(120);
    if (!preloadedCarIds.has(carId) && !isCarModelLoaded(carId)) {
      try {
        await preloadCarModel(carId);
        preloadedCarIds.add(carId);
      } catch { }
    }
  }
  const lightStarterDrivers = ['hinata_bikini', 'asuka', 'race_driver'];
  for (const charId of lightStarterDrivers) {
    await waitMenuIdle(120);
    if (!isRacerGirlLoaded(charId)) {
      try {
        await preloadRacerGirl(charId);
      } catch { }
    }
  }

  // 3. Warm remaining compact cars & drivers in idle menu so garage switching is near-instant
  for (const carMeta of CAR_CATALOG) {
    await waitMenuIdle(140);
    if (!preloadedCarIds.has(carMeta.id) && !isCarModelLoaded(carMeta.id)) {
      try {
        await preloadCarModel(carMeta);
        preloadedCarIds.add(carMeta.id);
      } catch { }
    }
  }

  for (const charSpec of Object.values(CHARACTER_CATALOG)) {
    await waitMenuIdle(140);
    if (isCharacterUnlocked(charSpec.id)) {
      if (!isRacerGirlLoaded(charSpec.id)) {
        try {
          await preloadRacerGirl(charSpec.id);
        } catch { }
      }
    } else {
      // Secret locked drivers: warm raw GLB bytes in Cache API only (zero CPU/VRAM until unlocked)
      try {
        await prefetchGlbAsset(charSpec.file);
      } catch { }
    }
  }

  // 4. Warm remaining maps as raw GLB bytes in Cache API ONLY (skip eager heavy BVH builds that stall active frames!)
  for (const tMeta of TRACK_CATALOG) {
    if (getCachedTrackEntry(tMeta.id)) continue;
    await waitMenuIdle(260);
    try {
      await prefetchGlbAsset(tMeta.file);
    } catch { }
  }
}

async function loadWithRetry(taskFn, attempts = 3, delayMs = 240) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return await taskFn();
    } catch (err) {
      lastErr = err;
      if (i + 1 < attempts) {
        await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
      }
    }
  }
  throw lastErr;
}

if (elBootRetry) {
  elBootRetry.addEventListener('click', () => {
    if (_initRunning) return;
    elBootRetry.classList.add('hidden');
    if (elBootLabel) elBootLabel.textContent = 'RETRYING…';
    if (elBootDetail) elBootDetail.textContent = 'Retrying 3D asset preload…';
    init();
  });
}

// Asset Preloading (essential-first fast boot + lightweight idle warmup)
async function init() {
  if (_initRunning) return;
  _initRunning = true;
  let trackProg = 0;
  let carProg = 0;
  let stageOffset = 0;
  const updateProgressUI = (msg, label = null, pctOverride = null) => {
    const rawPct = pctOverride !== null
      ? pctOverride
      : Math.max(8, Math.round((trackProg * 0.62 + carProg * 0.16) * 100 + stageOffset));
    const pct = Math.min(100, rawPct);
    elLoadingBar.style.width = `${pct}%`;
    elLoadingPct.textContent = `${pct}%`;
    if (msg) elLoadingDetail.textContent = msg;
    if (elBootBar) elBootBar.style.width = `${pct}%`;
    if (elBootPct) elBootPct.textContent = `${pct}%`;
    if (msg && elBootDetail) elBootDetail.textContent = msg;
    if (label && elBootLabel) elBootLabel.textContent = label;
  };

  try {
    const activeTrackMeta = getTrackMeta(config.trackId);
    const activeCharId = isCharacterUnlocked(config.characterId) ? config.characterId : 'racer_girl';
    config.characterId = activeCharId;

    // Boot ONLY the 3 essential selected assets (active map + active car + active driver) for ultra-fast menu entry.
    // Weapons and extra lightweight AI grid models warm right after menu appears.
    const totalTasks = 3;
    let completedTasks = 0;
    const markDone = (labelMsg) => {
      completedTasks++;
      const pct = Math.min(94, Math.max(12, Math.round((completedTasks / totalTasks) * 82) + 12));
      updateProgressUI(labelMsg || 'Loading selected track, car & driver…', 'LOADING…', pct);
    };

    updateProgressUI('Loading selected track, cars & drivers…', 'LOADING…', 12);

    const rivalStarterCars = FIXED_RIVAL_CAR_IDS.filter((id) => id !== config.carId);
    const rivalStarterChars = FIXED_RIVAL_CHAR_IDS.filter((id) => id !== config.characterId && isCharacterUnlocked(id));

    const trackPromise = loadWithRetry(() => loadRaceTrack(scene, renderer, activeTrackMeta, null, true), 3, 250)
      .then((res) => { markDone(`Map ready: ${activeTrackMeta.tag}`); return res; });
    const carPromise = loadWithRetry(() => preloadCarModel(config.carId), 2, 220)
      .then(() => { preloadedCarIds.add(config.carId); markDone(`Vehicle ready: ${getCarMeta(config.carId).name}`); });
    const charPromise = loadWithRetry(() => preloadRacerGirl(config.characterId), 2, 220)
      .then(() => { markDone(`Driver ready: ${getCharacterSpec(config.characterId).name}`); });
    const rivalCarPromises = rivalStarterCars.map((id) =>
      loadWithRetry(() => preloadCarModel(id), 2, 220)
        .then(() => { preloadedCarIds.add(id); })
        .catch(() => null)
    );
    const rivalCharPromises = rivalStarterChars.map((id) =>
      loadWithRetry(() => preloadRacerGirl(id), 2, 220)
        .catch(() => null)
    );

    const [loadedTrack] = await Promise.all([
      trackPromise,
      carPromise,
      charPromise,
      ...rivalCarPromises,
      ...rivalCharPromises
    ]);

    if (track?.root && track.root !== loadedTrack.root) {
      scene.remove(track.root);
    }
    track = loadedTrack;
    trackProgress = loadedTrack.progress || trackProgress;
    applyMapEnvironment(loadedTrack.meta);

    compiledAssetKeys.add(`track:${config.trackId}`);
    compiledAssetKeys.add(`car:${config.carId}`);
    compiledAssetKeys.add(`char:${config.characterId}`);

    if (playerGirl) {
      playerGirl.destroy?.();
      playerGirl = null;
    }
    if (playerCar?.root) {
      scene.remove(playerCar.root);
    }
    playerCar = createCarInstance({ carId: config.carId, isPlayer: true });
    scene.add(playerCar.root);
    attachPlayerHeadlight(playerCar.root);
    playerCar.setNightLights?.(config.timeOfDay === 'night');
    playerGirl = createRacerGirlInstance({ carModel: playerCar, characterId: config.characterId, isPlayer: true });
    cameraRig.setCockpitConfig(getCarMeta(config.carId).cockpit);
    cameraRig.setCarChaseConfig({
      halfW: playerCar.halfW,
      halfL: playerCar.halfL,
      halfH: playerCar.halfH,
      topSpeedScale: getCarMeta(config.carId).physics?.topSpeedScale ?? 1.0,
      mapSpeedScale: loadedTrack.meta?.speedScale ?? getTrackMeta(config.trackId).speedScale ?? 1.0
    });

    playerPhysics = new CarPhysics({
      track,
      trackProgress,
      gearbox: config.gearbox,
      carProfile: getCarMeta(config.carId).physics
    });
    playerPhysics.setCarDimensions(playerCar.halfW, playerCar.halfL, playerCar.wheelFootprint);
    setupGridAndCars();
    updateProgressUI('Compiling WebGL shaders…', 'LOADING…', 96);

    // Populate cached/starter 3D thumbnails immediately
    populateMenuThumbnails(renderer, scene.environment);
    syncDriverLockUI();
    applyQuality();

    // Single unified WebGL shader compile (track + player/AI cars + all weapons + rain + water)
    const finishWeaponWarm = weapons.warmUpShaders?.(renderer, camera, { deferred: true });
    renderer.compile(scene, camera);
    if (typeof finishWeaponWarm === 'function') finishWeaponWarm();
    for (const ai of aiRacers) {
      if (ai.carId) compiledAssetKeys.add(`car:${ai.carId}`);
      if (ai.characterId) compiledAssetKeys.add(`char:${ai.characterId}`);
    }

    updateProgressUI('Ready to Race!', 'READY!', 100);

    elLoadingBox.classList.add('hidden');
    elSetupPanel.classList.remove('hidden');
    if (elMenuNightBtn) elMenuNightBtn.classList.remove('hidden');
    if (elMenuGearBtn) elMenuGearBtn.classList.remove('hidden');
    if (elBtnStart) elBtnStart.classList.remove('hidden');
    elMenuOverlay.classList.remove('hidden');
    state = 'menu';

    setTimeout(() => { startBackgroundWarmup(); }, 1400);

    if (elMpServerUrl) elMpServerUrl.value = socketClient.url;
    if (elMpPlayerName) elMpPlayerName.value = getLocalPlayerName();
    updateStartButtonState();

    // Auto-open & join room if user opened a shared ?room=CODE invite URL
    const urlParams = new URLSearchParams(window.location.search);
    const inviteRoom = urlParams.get('room');
    if (inviteRoom) {
      pendingMpAction = { type: 'join', code: inviteRoom.trim().toUpperCase() };
      setNetMode('multi');
    }

    if (elBootScreen) {
      elBootScreen.classList.add('boot-done');
      setTimeout(() => elBootScreen.classList.add('hidden'), 260);
    }
  } catch (err) {
    console.error('Asset load failed:', err);
    elLoadingDetail.textContent = `Error loading 3D assets: ${err.message}`;
    if (elBootLabel) elBootLabel.textContent = 'Asset Load Error';
    if (elBootDetail) elBootDetail.textContent = `Error loading 3D assets: ${err.message}`;
    if (elBootRetry) elBootRetry.classList.remove('hidden');
  } finally {
    _initRunning = false;
  }
}

window.addEventListener('resize', () => {
  _viewW = window.innerWidth || 1280;
  _viewH = window.innerHeight || 720;
  hud.setViewportSize?.(_viewW, _viewH);
  camera.aspect = _viewW / _viewH;
  camera.updateProjectionMatrix();
  for (const extra of splitExtras) {
    if (extra.camera) {
      extra.camera.aspect = camera.aspect;
      extra.camera.updateProjectionMatrix();
    }
  }
  renderer.setSize(_viewW, _viewH);
});

// Main Animation Loop
let prevTime = performance.now();
let prevGear = 1;
let prevThrottle = false;
let prevPlayerFrozen = false;
let prevPlayerDamage = -1;
let prevSignedSpeed = 0;
const _playerHoodPos = new THREE.Vector3();
let menuOrbitAngle = 0.7;
let fpsAccum = 0;
let fpsFrames = 0;
let currentFps = 60;

const _rearTireContacts = [];
const _smokeOptions = {
  scaleStart: 0.28,
  scaleEnd: 1.75,
  upMin: 0.4,
  upMax: 1.05,
  maxLife: 0.85,
  yOffset: 0.06,
  posJitter: 0.16,
  opacity: 0.62,
  endColorHex: 0x94a3b8,
  baseVelX: 0,
  baseVelZ: 0
};
const _dustOptions = {
  scaleStart: 0.34,
  scaleEnd: 2.25,
  upMin: 0.45,
  upMax: 1.55,
  gravity: 1.45,
  maxLife: 0.88,
  yOffset: 0.14,
  posJitter: 0.26,
  opacity: 0.56,
  endColorHex: 0x9b8259,
  floorY: 0.14,
  baseVelX: 0,
  baseVelZ: 0
};
const _dustHazeOptions = {
  scaleStart: 0.56,
  scaleEnd: 3.1,
  upMin: 0.75,
  upMax: 1.85,
  gravity: 0.38,
  maxLife: 1.15,
  yOffset: 0.22,
  posJitter: 0.42,
  opacity: 0.30,
  endColorHex: 0xc2ab7e,
  floorY: 0.24,
  baseVelX: 0,
  baseVelZ: 0
};
const _gravelColors = [0x7a6544, 0x917a55, 0x5c4c33];
const _gravelOptions = {
  scaleMin: 0.09,
  scaleMax: 0.17,
  upMin: 1.4,
  upMax: 3.1,
  yOffset: 0.03,
  yJitter: 0.05,
  posJitter: 0.16,
  groundY: 0.02,
  baseVelX: 0,
  baseVelZ: 0,
  radialSpread: false
};
const _playerAiBlocker = {
  id: 'player',
  position: null,
  velocity: null,
  yaw: 0,
  car: null,
  destroyed: false,
  frozen: false
};
const _splitPeerLists = [[], [], []];
const _splitWeaponLocals = [];
const _splitAllWeaponTargets = [];
const _splitStandings = [];
const _splitMapPeers = [];
let _splitMapFrame = 0;
const _splitBotBlocker = { id: 'player', position: null, velocity: null, yaw: 0, car: null, destroyed: false, frozen: false };
let _splitMenuPollAccum = 0;
let _tireFxAccum = 0;
// --- Water splash / wake spray (cars driving through map water) ---
const _splashContacts = [];
const _splashPos = new THREE.Vector3();
const _splashSprayOpts = { scaleStart: 0.22, scaleEnd: 0.72, upMin: 2.6, upMax: 6.2, gravity: 11.5, maxLife: 0.62, yOffset: 0.0, posJitter: 0.55, opacity: 0.90, baseVelX: 0, baseVelZ: 0, floorY: null };
const _splashMistOpts = { scaleStart: 0.55, scaleEnd: 2.35, upMin: 0.4, upMax: 1.4, gravity: 0, maxLife: 0.80, yOffset: 0.0, posJitter: 0.85, opacity: 0.42, baseVelX: 0, baseVelZ: 0, floorY: null };
const _plungeWallOpts = { scaleStart: 0.40, scaleEnd: 1.55, upMin: 4.2, upMax: 9.2, gravity: 13.5, maxLife: 0.78, yOffset: 0.05, posJitter: 0.75, opacity: 0.92, baseVelX: 0, baseVelZ: 0, floorY: null };
const _plungeMistOpts = { scaleStart: 0.85, scaleEnd: 3.6, upMin: 1.0, upMax: 2.8, gravity: 1.5, maxLife: 1.05, yOffset: 0.12, posJitter: 1.25, opacity: 0.50, baseVelX: 0, baseVelZ: 0, floorY: null };
const _splashAccum = new WeakMap();
const _wasInWater = new WeakMap();
const _prevCarAir = new WeakMap();
function emitWaterSplash(carModel, physics, dt, minInterval = 0.045) {
  if (!track?.hasWater || !carModel || !physics) return;
  const speed = Math.hypot(physics.velocity.x, physics.velocity.z);
  const airH = physics.airHeight || 0;
  const prevAir = _prevCarAir.get(physics) || 0;
  _prevCarAir.set(physics, airH);

  const acc = (_splashAccum.get(physics) || 0) + dt;
  const landedNow = prevAir > 0.22 && airH <= 0.14;
  if (!landedNow && acc < minInterval) {
    _splashAccum.set(physics, acc);
    return;
  }
  _splashAccum.set(physics, 0);

  // Fast center early-out: skips 4 per-wheel water BVH raycasts on dry elevated sections
  const centerWy = track.sampleWater(physics.position.x, physics.position.y + 2.5, physics.position.z);
  const inWaterNow = centerWy !== null && centerWy >= physics.position.y + 0.02 && centerWy <= physics.position.y + 1.8 && airH <= 0.20;
  const prevIn = Boolean(_wasInWater.get(physics));
  _wasInWater.set(physics, inWaterNow);

  if (!inWaterNow) return;

  const spdFrac = THREE.MathUtils.clamp(speed / 28, 0.25, 1.0);
  const vx = physics.velocity.x;
  const vz = physics.velocity.z;
  const inv = speed > 0.5 ? 1 / speed : 0;
  const dx = speed > 0.5 ? vx * inv : Math.sin(physics.yaw || 0);
  const dz = speed > 0.5 ? vz * inv : Math.cos(physics.yaw || 0);
  const rx = -dz;
  const rz = dx;

  // Big realistic upward water-wall plunge burst on entering water or landing from a jump!
  if ((!prevIn && speed > 1.8) || landedNow) {
    const impactMul = landedNow ? Math.max(0.85, Math.min(1.45, prevAir * 0.55 + spdFrac * 0.7)) : (0.65 + spdFrac * 0.6);
    _plungeWallOpts.floorY = centerWy;
    _plungeMistOpts.floorY = centerWy;
    _plungeWallOpts.upMin = 4.2 * impactMul;
    _plungeWallOpts.upMax = 9.0 * impactMul;
    for (const side of [-1, 1]) {
      _splashPos.set(physics.position.x + rx * side * 1.15, centerWy + 0.06, physics.position.z + rz * side * 1.15);
      _plungeWallOpts.baseVelX = rx * side * (2.6 + spdFrac * 3.8) + dx * speed * 0.08;
      _plungeWallOpts.baseVelZ = rz * side * (2.6 + spdFrac * 3.8) + dz * speed * 0.08;
      particles.emit(_splashPos, 0xffffff, Math.round(9 * impactMul), 2.8 * impactMul, _plungeWallOpts);
      particles.emit(_splashPos, 0xbef2ff, Math.round(7 * impactMul), 3.4 * impactMul, _plungeWallOpts);
    }
    _splashPos.set(physics.position.x, centerWy + 0.10, physics.position.z);
    _plungeMistOpts.baseVelX = dx * speed * 0.08;
    _plungeMistOpts.baseVelZ = dz * speed * 0.08;
    particles.emit(_splashPos, 0xe8fbff, 8, 2.4 * impactMul, _plungeMistOpts);
  }

  if (speed < 2.2) return;
  carModel.getTireContactPositions(_splashContacts, false);
  for (let i = 0; i < _splashContacts.length; i++) {
    const c = _splashContacts[i];
    const wy = track.sampleWater(c.x, c.y + 2.5, c.z);
    // Wheel must actually be submerged in water (never fire spray over dry sand slightly above sea level)
    if (wy === null || wy < c.y + 0.02 || wy > c.y + 1.4) continue;
    _splashPos.set(c.x, wy + 0.04, c.z);
    const side = (i % 2 === 0 ? 1 : -1);
    _splashSprayOpts.baseVelX = -dx * speed * 0.22 - dz * side * (1.4 + spdFrac * 2.8);
    _splashSprayOpts.baseVelZ = -dz * speed * 0.22 + dx * side * (1.4 + spdFrac * 2.8);
    _splashSprayOpts.upMax = 3.2 + spdFrac * 5.0;
    _splashSprayOpts.floorY = wy;
    particles.emit(_splashPos, 0xe8faff, 3, 2.2 + spdFrac * 1.9, _splashSprayOpts);
    _splashMistOpts.baseVelX = -dx * speed * 0.10;
    _splashMistOpts.baseVelZ = -dz * speed * 0.10;
    _splashMistOpts.floorY = wy;
    if (Math.random() < 0.65) particles.emit(_splashPos, 0xcff4ff, 1, 1.2, _splashMistOpts);
  }
}
let _aiGirlFrame = 0;
let _aiGirlAccumDt = 0;

let _p0KbSmoothSteer = 0;

function mergeGamepadIntoInput(kbIn, ctrl, out, dt = 1 / 60) {
  out.throttle = Boolean(kbIn.throttle || ctrl.throttle);
  out.throttleAmount = kbIn.throttle ? 1 : (ctrl.throttleAmount || 0);
  out.brake = Boolean(kbIn.brake || ctrl.brake);
  out.brakeAmount = kbIn.brake ? 1 : (ctrl.brakeAmount || 0);
  const kbSteer = (kbIn.left ? 1 : 0) - (kbIn.right ? 1 : 0);
  const safeDt = Math.min(0.05, Math.max(0.001, dt || 1 / 60));
  const reversing = kbSteer !== 0 && _p0KbSmoothSteer * kbSteer < -0.02;
  const kbRate = kbSteer === 0 ? 9.5 : (reversing ? 10.8 : 6.8);
  _p0KbSmoothSteer = THREE.MathUtils.lerp(_p0KbSmoothSteer, kbSteer, 1 - Math.exp(-kbRate * safeDt));
  if (kbSteer === 0 && Math.abs(_p0KbSmoothSteer) < 0.004) _p0KbSmoothSteer = 0;
  const ctrlSteer = ctrl.steer || 0;
  out.steer = kbSteer !== 0
    ? _p0KbSmoothSteer
    : (Math.abs(ctrlSteer) > 0.04 ? ctrlSteer : _p0KbSmoothSteer);
  out.left = Boolean(kbIn.left || ctrl.left);
  out.right = Boolean(kbIn.right || ctrl.right);
  out.handbrake = Boolean(kbIn.handbrake || ctrl.handbrake);
  out.boost = Boolean(kbIn.boost || ctrl.boost);
  return out;
}

function triggerWeaponImpactHaptic(shooterId = null) {
  const slotIdx = isSplitRace
    ? splitSlots.find((slot) => slot.id === shooterId)?.idx
    : 0;
  if (slotIdx === undefined) return;
  gamepadManager.addSlotRumblePulse(slotIdx, 0.62, 0.5, 0.2);
}

const _carAirborneHapticState = [false, false, false];

function stepCarTelemetryHaptics(slotIdx, dt, telem, dmgDelta, landingKick, driverInCar, ctrlInput, phys) {
  if (!telem) return;
  const isCarAirborne = Boolean(driverInCar && telem.airHeight > 0.22);
  if (isCarAirborne && !_carAirborneHapticState[slotIdx]) {
    gamepadManager.addSlotRumblePulse(slotIdx, 0.55, 0.42, 0.18);
  }
  _carAirborneHapticState[slotIdx] = isCarAirborne;
}

function respawnPhysicsOnTrack(phys, hintIdx, rig) {
  if (!phys || !trackProgress) return;
  const curProj = trackProgress.project(phys.position, hintIdx);
  const yaw = Math.atan2(curProj.tangent.x, curProj.tangent.z);
  phys.resetToPose(curProj.pos, yaw);
  rig?.snap?.(phys.position, phys.yaw);
}

function getSplitViewportRect(slotIdx, playerCount, layout2P, W, H) {
  const w2 = Math.floor(W * 0.5);
  const h2 = Math.floor(H * 0.5);
  if (playerCount >= 3) {
    if (slotIdx === 0) return [0, H - h2, w2, h2];
    if (slotIdx === 1) return [w2, H - h2, W - w2, h2];
    return [0, 0, w2, h2];
  }
  if (layout2P === 'top') {
    if (slotIdx === 0) return [0, H - h2, W, h2];
    return [0, 0, W, H - h2];
  }
  if (slotIdx === 0) return [0, 0, w2, H];
  return [w2, 0, W - w2, H];
}

const _singleHudRoster = [];
function fillSingleHudRoster(standings) {
  _singleHudRoster.length = 0;
  const trackLen = trackProgress?.totalLength || 600;
  const p0Prog = splitSlots[0]?.totalProgress ?? -1;
  for (let i = 0; i < standings.length; i++) {
    const r = standings[i];
    if (!_rosterPool[i]) {
      _rosterPool[i] = { slot: 0, rank: 1, name: '', characterId: 'racer_girl', gapMeters: 0, hp: 1, micOn: false, speaking: false, isSelf: false, isBot: false };
    }
    const e = _rosterPool[i];
    e.slot = i;
    e.rank = i + 1;
    e.name = r.name;
    e.characterId = r.characterId || 'racer_girl';
    e.gapMeters = Math.round(Math.abs((r.totalProgress ?? -1) - p0Prog) * trackLen);
    e.hp = r.hp;
    e.micOn = false;
    e.speaking = false;
    e.isSelf = r.isHuman;
    e.isBot = !r.isHuman;
    _singleHudRoster.push(e);
  }
  return _singleHudRoster;
}

function updateSharedSingleCamera(dt, applyCatchup = false) {
  if (!splitSlots.length) return;
  let leader = splitSlots[0];
  for (let i = 1; i < splitSlots.length; i++) {
    const s = splitSlots[i];
    if (!s.finished && (leader.finished || s.totalProgress > leader.totalProgress)) {
      leader = s;
    }
  }
  const leadProj = trackProgress.project(leader.physics.position, leader.hintIndex);
  const leaderSpd = Math.hypot(leader.physics.velocity.x, leader.physics.velocity.z);

  // Automatic catch-up warp if a teammate falls >38m behind leader so everyone stays in ONE screen!
  if (applyCatchup) {
    for (let i = 0; i < splitSlots.length; i++) {
      const lp = splitSlots[i];
      if (lp === leader || lp.finished) {
        lp._lagWarpTimer = 0;
        continue;
      }
      const dLead = lp.physics.position.distanceTo(leader.physics.position);
      if (dLead > 38.0) {
        lp._lagWarpTimer = (lp._lagWarpTimer || 0) + dt;
        if (lp._lagWarpTimer >= 0.85) {
          lp._lagWarpTimer = 0;
          const warpProg = trackProgress.isPointToPoint
            ? Math.max(0.004, leadProj.progress - 0.015)
            : (leadProj.progress - 0.015 + 1) % 1;
          const wSample = trackProgress.sampleAtProgress(warpProg);
          const wYaw = Math.atan2(wSample.tangent.x, wSample.tangent.z);
          const wrx = -wSample.tangent.z;
          const wrz = wSample.tangent.x;
          const sideOff = lp.idx % 2 === 0 ? -1.8 : 1.8;
          const wPos = wSample.pos.clone();
          wPos.x += wrx * sideOff;
          wPos.z += wrz * sideOff;
          lp.girl?.resetEjection?.();
          lp.repairTimer = 0;
          lp.physics.frozenTimer = 0;
          lp.physics.resetToPose(wPos, wYaw);
          const matchSpd = Math.max(10, leaderSpd * 0.82);
          lp.physics.velocity.set(Math.sin(wYaw) * matchSpd, 0, Math.cos(wYaw) * matchSpd);
          lp.car?.setFrozen?.(false);
          lp.car?.setWrecked?.(false);
          splitHud.showBanner(lp.idx, 'WARP CATCH-UP!', 1.5);
        }
      } else {
        lp._lagWarpTimer = Math.max(0, (lp._lagWarpTimer || 0) - dt * 2.5);
      }
    }
  }

  // Group centroid weighted toward the pack leader so upcoming corners stay clearly visible
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  let cnt = 0;
  for (let i = 0; i < splitSlots.length; i++) {
    const p = splitSlots[i].physics.position;
    if (p.distanceTo(leader.physics.position) > 42.0) continue;
    sumX += p.x;
    sumY += p.y;
    sumZ += p.z;
    cnt++;
  }
  const avgX = cnt > 0 ? sumX / cnt : leader.physics.position.x;
  const avgY = cnt > 0 ? sumY / cnt : leader.physics.position.y;
  const avgZ = cnt > 0 ? sumZ / cnt : leader.physics.position.z;
  const fxFocusX = avgX * 0.56 + leader.physics.position.x * 0.44;
  const fxFocusZ = avgZ * 0.56 + leader.physics.position.z * 0.44;

  let maxPairDist = 0;
  for (let i = 0; i < splitSlots.length; i++) {
    const pi = splitSlots[i].physics.position;
    for (let j = i + 1; j < splitSlots.length; j++) {
      const pj = splitSlots[j].physics.position;
      const d = pi.distanceTo(pj);
      if (d <= 44.0 && d > maxPairDist) maxPairDist = d;
    }
  }
  _sharedCamState.spread = THREE.MathUtils.lerp(_sharedCamState.spread || 0, maxPairDist, 1 - Math.exp(-4.5 * dt));

  const targetYaw = Math.atan2(leadProj.tangent.x, leadProj.tangent.z);
  if (!_sharedCamState.initialized) {
    _sharedCamState.yaw = targetYaw;
    const fx0 = Math.sin(targetYaw);
    const fz0 = Math.cos(targetYaw);
    _sharedCamState.pos.set(fxFocusX - fx0 * 9.5, avgY + 4.4, fxFocusZ - fz0 * 9.5);
    _sharedCamState.look.set(fxFocusX + fx0 * 7.5, avgY + 0.7, fxFocusZ + fz0 * 7.5);
    _sharedCamState.initialized = true;
  }

  let yawDiff = targetYaw - _sharedCamState.yaw;
  while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
  while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
  _sharedCamState.yaw += yawDiff * (1 - Math.exp(-3.4 * dt));

  const camFx = Math.sin(_sharedCamState.yaw);
  const camFz = Math.cos(_sharedCamState.yaw);
  const spreadT = THREE.MathUtils.clamp((_sharedCamState.spread - 4.0) / 30.0, 0, 1);
  const dist = THREE.MathUtils.lerp(8.8, 22.0, spreadT);
  const height = THREE.MathUtils.lerp(4.2, 14.5, spreadT);
  const lookAhead = THREE.MathUtils.lerp(8.0, 3.0, spreadT);

  _sharedCamState.desiredPos.set(fxFocusX - camFx * dist, avgY + height, fxFocusZ - camFz * dist);
  _sharedCamState.desiredLook.set(fxFocusX + camFx * lookAhead, avgY + 0.75, fxFocusZ + camFz * lookAhead);

  const posAlpha = 1 - Math.exp(-6.5 * dt);
  _sharedCamState.pos.lerp(_sharedCamState.desiredPos, posAlpha);
  _sharedCamState.look.lerp(_sharedCamState.desiredLook, posAlpha);

  const W = window.innerWidth;
  const H = window.innerHeight;
  const aspect = W / Math.max(1, H);
  if (Math.abs(camera.aspect - aspect) > 0.005) camera.aspect = aspect;
  const targetFov = THREE.MathUtils.lerp(64, 72, spreadT);
  if (Math.abs(camera.fov - targetFov) > 0.1) {
    camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, 1 - Math.exp(-3.5 * dt));
    camera.updateProjectionMatrix();
  }
  camera.position.copy(_sharedCamState.pos);
  camera.up.set(0, 1, 0);
  camera.lookAt(_sharedCamState.look);
}

function renderSplitViewports() {
  const W = _viewW;
  const H = _viewH;
  if (splitConfig.layout2P === 'single') {
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, W, H);
    if (sunLight.castShadow && splitSlots[0]) {
      const p = splitSlots[0].physics.position;
      sunLight.position.set(p.x + 55, p.y + 85, p.z + 40);
      sunLight.target.position.copy(p);
      sunLight.target.updateMatrixWorld();
    }
    skyDome.position.copy(camera.position);
    renderer.render(scene, camera);
    return;
  }
  const n = splitSlots.length;
  renderer.setScissorTest(true);
  for (let i = 0; i < n; i++) {
    const lp = splitSlots[i];
    const [vx, vy, vw, vh] = getSplitViewportRect(i, n, splitConfig.layout2P, W, H);
    const aspect = vw / Math.max(1, vh);
    if (Math.abs(lp.camera.aspect - aspect) > 0.005) {
      lp.camera.aspect = aspect;
      lp.camera.updateProjectionMatrix();
    }
    const isCockpit = lp.cameraRig.modeIdx === 3 && state !== 'menu' && !lp.girl?.isEjected?.();
    if (isCockpit) {
      lp.car.setCockpitView?.(true);
      lp.girl.setCockpitHidden?.(true);
      lp.nameTag?.setVisible?.(false);
    } else if (lp.nameTag) {
      lp.nameTag.setVisible(true);
    }
    if (sunLight.castShadow && i === 0) {
      const p = lp.physics.position;
      sunLight.position.set(p.x + 55, p.y + 85, p.z + 40);
      sunLight.target.position.copy(p);
      sunLight.target.updateMatrixWorld();
    }
    skyDome.position.copy(lp.camera.position);
    renderer.setViewport(vx, vy, vw, vh);
    renderer.setScissor(vx, vy, vw, vh);
    renderer.render(scene, lp.camera);
    if (isCockpit) {
      lp.car.setCockpitView?.(false);
      lp.girl.setCockpitHidden?.(false);
      lp.nameTag?.setVisible?.(true);
    }
  }
  renderer.setScissorTest(false);
}

function computeSplitSortedStandings() {
  _splitStandings.length = 0;
  for (let i = 0; i < splitSlots.length; i++) {
    const s = splitSlots[i];
    const hp = s.physics.ejectedTimer > 0 ? 0 : Math.max(0, 1 - (s.physics.damage || 0));
    _splitStandings.push({
      id: s.id,
      name: s.name,
      characterId: s.characterId || 'racer_girl',
      isHuman: true,
      slotIdx: i,
      colorHex: s.colorHex,
      lap: Math.min(s.lap, config.totalLaps),
      hp,
      kills: weapons.getLocalKills(s.id),
      pos: s.physics.position,
      finished: s.finished,
      totalProgress: s.totalProgress,
      finishTimeMs: s.totalRaceTimeMs,
      bestLapMs: s.bestLapMs
    });
  }
  for (let i = 0; i < aiRacers.length; i++) {
    const ai = aiRacers[i];
    const hp = ai.destroyed ? 0 : Math.max(0, 1 - (ai.damage || ai.physics?.damage || 0));
    _splitStandings.push({
      id: ai.id,
      name: ai.name,
      characterId: ai.characterId || 'racer_girl',
      isHuman: false,
      slotIdx: -1,
      colorHex: '#' + new THREE.Color(ai.liveryColor ?? 0x94a3b8).getHexString(),
      lap: Math.min(ai.lap || 1, config.totalLaps),
      hp,
      kills: 0,
      pos: ai.position,
      finished: Boolean(ai.finished),
      totalProgress: ai.totalProgress || -1,
      finishTimeMs: ai.finishTimeMs || 0,
      bestLapMs: 0
    });
  }
  _splitStandings.sort((a, b) => {
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    if (a.finished && b.finished && a.finishTimeMs > 0 && b.finishTimeMs > 0) {
      return a.finishTimeMs - b.finishTimeMs;
    }
    return b.totalProgress - a.totalProgress;
  });
  return _splitStandings;
}

function finishSplitMatch() {
  state = 'finished';
  clearInputs();
  weapons.clearProjectiles();
  for (const lp of splitSlots) {
    lp.finished = true;
    lp.car?.clearWeapon?.();
    lp.physics.damage = 0;
    lp.physics.damageCooldown = 999;
    lp.physics.frozenTimer = 0;
    lp.physics.ejectedTimer = 0;
    lp.girl?.resetEjection?.();
    lp.car?.setFrozen?.(false);
    lp.car?.setWrecked?.(false);
    lp.car?.setDamage?.(0);
    if (!lp.finishParkPos) {
      const parkProg = trackProgress.isPointToPoint
        ? Math.min(0.996, 0.962 + lp.slotIndex * 0.008)
        : 0.020 + lp.slotIndex * 0.014;
      const { pos: parkPt, tangent } = trackProgress.sampleAtProgress(parkProg);
      const right = new THREE.Vector3(-tangent.z, 0, tangent.x);
      const sideOffset = lp.slotIndex % 2 === 0 ? -3.4 : 3.4;
      lp.finishParkPos = parkPt.clone().addScaledVector(right, sideOffset);
    }
    particles.launchCelebration(lp.physics.position, 55);
  }
  finishModalShown = false;
  finishElapsed = 0;
  finishBurstTimer = 0;

  const standings = computeSplitSortedStandings();
  const winner = standings[0];
  audio.playFinishFanfare(winner?.isHuman);

  setTimeout(() => {
    if (state !== 'finished' || finishModalShown || !isSplitRace) return;
    finishModalShown = true;
    const rows = computeSplitSortedStandings();
    const topHuman = rows.find((r) => r.isHuman) || rows[0];
    const winRank = rows.indexOf(topHuman) + 1;
    elModalVictoryBadge.textContent = `${topHuman.name} FINISHED P${winRank}!`;
    elModalVictoryBadge.className = `victory-badge ${winRank === 1 ? 'tier-gold' : 'tier-cyan'}`;
    elModalCard.classList.remove('win-pop', 'tier-gold');
    void elModalCard.offsetWidth;
    elModalCard.classList.add('win-pop');
    if (winRank === 1) elModalCard.classList.add('tier-gold');
    spawnModalConfetti(winRank === 1 ? 52 : 30);

    elModalTitle.textContent = `${winner?.name || 'PLAYER 1'} WINS!`;
    elModalBody.innerHTML = rows
      .map((r, idx) => `
      <div class="modal-stat">
        <span>#${idx + 1} ${r.name}${r.isHuman ? ` (${r.kills} KOs)` : ''}</span>
        <strong>${r.finishTimeMs > 0 ? formatTime(r.finishTimeMs) : `Lap ${r.lap}`}</strong>
      </div>
    `)
      .join('');
    elModalQualityWrap?.classList.add('hidden');
    elBtnResume.classList.add('hidden');
    elModalOverlay.classList.remove('hidden');
  }, 2100);
}

function copyCtrlToSplitCarInput(ctrl, out, dt = 1 / 60) {
  out.throttle = ctrl.throttle;
  out.throttleAmount = ctrl.throttleAmount;
  out.brake = ctrl.brake;
  out.brakeAmount = ctrl.brakeAmount;
  out.left = ctrl.left;
  out.right = ctrl.right;
  const rawSteer = ctrl.steer || 0;
  const safeDt = Math.min(0.05, Math.max(0.001, dt || 1 / 60));
  const reversing = rawSteer !== 0 && (out.steer || 0) * rawSteer < -0.02;
  const rate = rawSteer === 0 ? 11.0 : (reversing ? 12.5 : 8.8);
  out.steer = THREE.MathUtils.lerp(out.steer || 0, rawSteer, 1 - Math.exp(-rate * safeDt));
  if (rawSteer === 0 && Math.abs(out.steer) < 0.004) out.steer = 0;
  out.handbrake = ctrl.handbrake;
  out.boost = ctrl.boost;
  return out;
}

function stepSplitCountdown(dt, now) {
  countdownTimer += dt;
  const stage = countdownTimer < 1.5 ? 1 : 3;
  if (countdownTimer < 3.0) {
    if (stage !== lastBeepStage) {
      lastBeepStage = stage;
      audio.playBeep(stage === 1 ? 440 : 580, 0.16);
    }
    track?.setGantryLights?.(stage, false);
    hud.setStartLights(stage, false, true);
  } else {
    audio.playBeep(880, 0.35);
    track?.setGantryLights?.(0, true);
    hud.setStartLights(4, true, true);
    state = 'racing';
    audio.playRaceStartSfx?.();
    const startTs = performance.now();
    lapStartTime = startTs;
    raceStartTime = startTs;
    for (const lp of splitSlots) lp.lapStartTime = startTs;
    setTimeout(() => hud.setStartLights(0, false, false), 1000);
  }

  const walkProgress = THREE.MathUtils.clamp(countdownTimer / 2.25, 0, 1);
  for (let i = 0; i < splitSlots.length; i++) {
    const lp = splitSlots[i];
    const ctrl = gamepadManager.getSlotInput(lp.idx);
    if (ctrl.camJustPressed) {
      const mName = lp.cameraRig.cycleMode();
      const isCockpit = lp.cameraRig.modeIdx === 3 && state !== 'menu' && !lp.girl?.isEjected?.();
      lp.car?.setCockpitView?.(isCockpit);
      lp.girl?.setCockpitHidden?.(isCockpit);
      splitHud.showBanner(lp.idx, `CAM: ${mName.toUpperCase()}`, 1.1);
    }
    const revRpm = ctrl.throttle || ctrl.boost ? 6200 + Math.sin(now * 0.03 + i) * 450 : 1150;
    const gridSteer = (ctrl.steer || 0) * 0.50;
    lp.physics.steerAngle = THREE.MathUtils.lerp(lp.physics.steerAngle, gridSteer, 1 - Math.exp(-6.5 * dt));
    lp.car.updateVisuals({
      dt,
      speed: 0,
      steerAngle: lp.physics.steerAngle,
      pitch: 0,
      roll: 0,
      braking: ctrl.brake || ctrl.handbrake,
      continuousFlame: ctrl.boost ? 0.9 : ctrl.throttle ? 0.45 : 0,
      track
    });
    lp.girl?.setState({ dt, mode: 'boarding', walkProgress, steerAngle: lp.physics.steerAngle });
    if (splitConfig.layout2P !== 'single') {
      lp.cameraRig.update({ dt, carPos: lp.physics.position, yaw: lp.physics.yaw, speedMs: 0, curbRumble: 0, wallImpact: 0 });
    }
    if (i === 0) {
      audio.update({ rpm: revRpm, throttle: ctrl.throttle || ctrl.boost, boost: ctrl.boost, slip: 0, curbRumble: 0, wallImpact: 0, speedMs: 0, airborne: false });
    }
    splitHud.updatePane(lp.idx, {
      dt,
      speedKmh: 0,
      gear: 1,
      throttle: ctrl.throttleAmount,
      brake: ctrl.brakeAmount,
      position: lp.slotIndex + 1,
      totalCars: splitSlots.length + aiRacers.length,
      lap: 1,
      totalLaps: config.totalLaps,
      isRaceMode: true,
      damage: 0,
      deviceLabel: ctrl.sourceLabel
    });
  }
  for (const ai of aiRacers) {
    ai.step(dt, false);
    ai.updateGirl?.({ dt, mode: 'boarding', walkProgress });
  }
  const standings = computeSplitSortedStandings();
  if (splitConfig.layout2P === 'single') {
    updateSharedSingleCamera(dt, false);
    const mapPeers = splitSlots.slice(1).map((s) => s.asPeer).concat(aiRacers);
    const p0 = splitSlots[0];
    hud.update({
      dt,
      speedKmh: 0,
      gear: 1,
      rpm: 1150,
      throttle: 0,
      brake: 0,
      surface: SURFACE.ROAD,
      lap: 1,
      totalLaps: config.totalLaps,
      isRaceMode: true,
      position: 1,
      totalCars: standings.length,
      currentLapMs: 0,
      bestLapMs: 0,
      sectorMask: 0,
      wrongWay: false,
      playerPos: p0.physics.position,
      aiCars: mapPeers,
      fps: currentFps,
      roster: fillSingleHudRoster(standings),
      playerCharacterId: p0.characterId,
      weapon: null,
      kills: 0,
      lootboxes: weapons.lootboxes
    });
  } else {
    splitHud.updateQuadBoard(standings, weapons.lootboxes);
    if (splitConfig.playerCount === 2) {
      const mapPeers = splitSlots.slice(1).map((s) => s.asPeer).concat(aiRacers);
      hud.drawMinimap(splitSlots[0].physics.position, mapPeers, weapons.lootboxes, splitSlots[0].characterId);
    }
  }
  renderSplitViewports();
}

function stepSplitRacing(dt, now) {
  const elapsedRaceMs = now - raceStartTime;

  // Step AI bots passing nearest active local human blocker so bots race & overtake all players fairly
  _aiGirlFrame = (_aiGirlFrame + 1) % 3;
  for (let bi = 0; bi < aiRacers.length; bi++) {
    const ai = aiRacers[bi];
    let bestBlocker = null;
    let bestD2 = Infinity;
    for (let s = 0; s < splitSlots.length; s++) {
      const lp = splitSlots[s];
      if (lp.finished) continue;
      const dx = lp.physics.position.x - ai.position.x;
      const dz = lp.physics.position.z - ai.position.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestBlocker = lp;
      }
    }
    if (bestBlocker) {
      _splitBotBlocker.id = bestBlocker.id;
      _splitBotBlocker.position = bestBlocker.physics.position;
      _splitBotBlocker.velocity = bestBlocker.physics.velocity;
      _splitBotBlocker.yaw = bestBlocker.physics.yaw;
      _splitBotBlocker.car = bestBlocker.car;
      _splitBotBlocker.destroyed = Boolean(bestBlocker.physics.ejectedTimer > 0 || (bestBlocker.physics.damage || 0) >= 0.88);
      _splitBotBlocker.frozen = (bestBlocker.physics.frozenTimer || 0) > 0;
    }
    ai.step(dt, true, config.totalLaps, elapsedRaceMs, aiRacers, particles, weapons, bestBlocker ? _splitBotBlocker : null);
    if (ai.updateGirl) {
      ai._girlAccumDt = (ai._girlAccumDt || 0) + dt;
      if (ai.destroyed || ai.girl?.isEjected?.() || ai.onFootState || (bi % 3) === _aiGirlFrame) {
        const stepDt = Math.min(0.08, ai._girlAccumDt);
        ai._girlAccumDt = 0;
        ai.updateGirl({ dt: stepDt, mode: 'seated', walkProgress: 1 });
      }
    }
  }

  _splitWeaponLocals.length = 0;
  _splitAllWeaponTargets.length = 0;
  for (let s = 0; s < splitSlots.length; s++) {
    const sp = splitSlots[s];
    _splitWeaponLocals.push({
      id: sp.id,
      name: sp.name,
      car: sp.car,
      physics: sp.physics,
      finished: sp.finished,
      onBanner: (m, d) => {
        splitHud.showBanner(sp.idx, m, d);
      },
      onHit: (m, d) => {
        splitHud.showBanner(sp.idx, m, d);
        sp.cameraRig.shake = Math.max(sp.cameraRig.shake, 0.09);
      }
    });
    _splitAllWeaponTargets.push(sp.asPeer);
  }
  for (let i = 0; i < aiRacers.length; i++) _splitAllWeaponTargets.push(aiRacers[i]);

  // Step each local split-screen player uniformly
  let anyHumanFinished = false;
  let allHumansFinished = true;
  for (let s = 0; s < splitSlots.length; s++) {
    const lp = splitSlots[s];
    const ctrl = gamepadManager.getSlotInput(lp.idx);
    const peerCars = _splitPeerLists[s];
    peerCars.length = 0;
    for (let j = 0; j < splitSlots.length; j++) {
      if (j !== s) peerCars.push(splitSlots[j].asPeer);
    }
    for (let i = 0; i < aiRacers.length; i++) peerCars.push(aiRacers[i]);

    if (ctrl.camJustPressed) {
      const modeName = lp.cameraRig.cycleMode();
      const isCockpit = lp.cameraRig.modeIdx === 3 && state !== 'menu' && !lp.girl?.isEjected?.();
      lp.car?.setCockpitView?.(isCockpit);
      lp.girl?.setCockpitHidden?.(isCockpit);
      splitHud.showBanner(lp.idx, `CAM: ${modeName.toUpperCase()}`, 1.2);
    }
    lp.cameraRig.addControllerLook(ctrl.lookX, ctrl.lookY, dt);

    if (!lp.finished) {
      allHumansFinished = false;
      if (ctrl.respawnJustPressed && !lp.girl?.isEjected?.()) {
        respawnPhysicsOnTrack(lp.physics, lp.hintIndex, lp.cameraRig);
        splitHud.showBanner(lp.idx, 'RESET TO TRACK', 1.2);
      }
      if (ctrl.interactJustPressed && lp.girl?.isOnFoot?.()) {
        if (lp.girl.isNearCarDoor?.()) {
          if (lp.repairTimer > 0) {
            const pct = Math.round((1 - lp.repairTimer / PLAYER_REPAIR_DURATION) * 100);
            splitHud.showBanner(lp.idx, `REPAIRING CAR (${pct}%) — WAIT!`, 1.3);
          } else if (lp.girl.enterCarFromFoot()) {
            lp.physics?.recoverInPlace?.();
            lp.car?.setWrecked?.(false);
            lp.car?.setDamage?.(0);
            audio.playEnterCarSfx?.();
          }
        }
      }

      const driverInCar = !lp.girl?.isEjected?.();
      copyCtrlToSplitCarInput(ctrl, lp.carInput, dt);
      if (driverInCar && ctrl.boost) lp.car.triggerBackfire?.(0.18);
      const carDriveInput = driverInCar ? lp.carInput : _idleCarInput;
      const telem = lp.physics.step(dt, carDriveInput, peerCars);
      lp.lastTelem = telem;
      for (let bi = 0; bi < aiRacers.length; bi++) {
        const ai = aiRacers[bi];
        if (ai && !ai.isRemote && ai.car?.root && ai.position && ai.car.root.position.distanceToSquared(ai.position) > 1e-6) {
          ai.car.root.position.copy(ai.position);
        }
      }

      if (telem.justCrashedBlast) {
        weapons._spawnExplosion?.(lp.physics.position, { id: 'rocket', colorHex: 0xff5a1f }, true);
        lp.car.setWrecked?.(true, particles, lp.physics.velocity, lp.physics.position.y);
        audio.playCarExplodeSfx?.();
      }
      if (telem.justEjected) {
        audio.playCarExplodeSfx?.();
        lp.girl?.triggerEjection?.({
          worldScene: scene,
          track,
          trackProgress,
          dirX: telem.justEjected.dirX,
          dirZ: telem.justEjected.dirZ,
          carVel: lp.physics.velocity,
          duration: 3.1
        });
        lp.repairTimer = PLAYER_REPAIR_DURATION;
        lp.physics.damage = 1.0;
        lp.physics.damageRecoveryDelay = 999;
        splitHud.showBanner(lp.idx, 'CAR BLASTED! RETURN AFTER REPAIR!', 2.4);
      }
      if (telem.justFellHazard) {
        audio.playExplosion?.('snowball');
        splitHud.showBanner(lp.idx, 'BACK ON TRACK', 1.6);
        lp.cameraRig.snap(lp.physics.position, lp.physics.yaw);
      }

      const frozen = lp.physics.frozenTimer > 0;
      if (frozen !== lp.prevFrozen) {
        lp.prevFrozen = frozen;
        lp.car.setFrozen?.(frozen);
      }
      const pDmg = telem.damage || 0;
      const splitDmgDelta = Math.max(0, pDmg - lp.prevDamage);
      if (Math.abs(pDmg - lp.prevDamage) >= 0.03 || (pDmg === 0 && lp.prevDamage !== 0)) {
        lp.prevDamage = pDmg;
        lp.car.setDamage?.(pDmg, particles, lp.physics.velocity, lp.physics.position.y);
      }

      if (driverInCar) {
        if (telem.gear > lp.prevGear && lp.prevGear >= 1) {
          lp.car.triggerBackfire(0.26);
        } else if (telem.gear < lp.prevGear && telem.rpm > 4500) {
          lp.car.triggerBackfire(0.20);
        }
      }
      stepCarTelemetryHaptics(lp.idx, dt, telem, splitDmgDelta, lp.physics.landingPitchKick || 0, driverInCar, lp.carInput, lp.physics);
      lp.prevGear = telem.gear;
      lp.prevThrottle = driverInCar && ctrl.throttle;

      const redlineFlame = driverInCar && ctrl.throttle && telem.rpm > 6100 ? THREE.MathUtils.clamp((telem.rpm - 6000) / 1400, 0.25, 0.65) : 0;
      const continuousFlame = driverInCar && ctrl.boost ? 0.98 : redlineFlame;
      lp.car.root.position.copy(lp.physics.position);
      lp.car.root.rotation.set(0, lp.physics.yaw, 0);
      lp.car.updateVisuals({
        dt,
        speed: telem.signedSpeedMs,
        steerAngle: lp.physics.steerAngle,
        pitch: lp.physics.pitch,
        roll: lp.physics.roll,
        flipPitch: telem.flipPitch,
        flipRoll: telem.flipRoll,
        airHeight: telem.airHeight,
        braking: driverInCar && (lp.physics.braking || ctrl.brake || ctrl.handbrake),
        continuousFlame,
        track
      });

      const longAccel = THREE.MathUtils.clamp((telem.signedSpeedMs - lp.prevSignedSpeed) / Math.max(0.005, dt), -22, 22);
      lp.prevSignedSpeed = telem.signedSpeedMs;
      const lateralG = THREE.MathUtils.clamp(lp.physics.angularVel * telem.speedMs, -22, 22);
      const isFoot = Boolean(lp.girl?.isOnFoot?.());
      lp.footInput.forward = isFoot && ctrl.footForward;
      lp.footInput.back = isFoot && ctrl.footBack;
      lp.footInput.left = isFoot && ctrl.footLeft;
      lp.footInput.right = isFoot && ctrl.footRight;
      lp.footInput.sprint = isFoot && ctrl.footSprint;
      lp.footInput.jump = isFoot && ctrl.footJump;

      lp.girl?.setState({
        dt,
        mode: 'seated',
        walkProgress: 1,
        steerAngle: lp.physics.steerAngle,
        accelLong: longAccel,
        lateralG,
        curbRumble: telem.curbRumble,
        bumpShock: Math.max(telem.wallImpact || 0, Math.abs(lp.physics.landingPitchKick || 0) * 8),
        flipRoll: lp.physics.flipRoll,
        flipPitch: lp.physics.flipPitch,
        airHeight: lp.physics.airHeight,
        footInput: lp.footInput,
        camYaw: splitConfig.layout2P === 'single' ? _sharedCamState.yaw : lp.cameraRig.getControlYaw(),
        collideCars: peerCars
      });

      if (lp.repairTimer > 0) {
        lp.repairTimer = Math.max(0, lp.repairTimer - dt);
        lp.physics.damage = 1.0;
        lp.physics.damageRecoveryDelay = 999;
        if (lp.repairTimer <= 0) {
          lp.physics.damage = 0;
          lp.physics.damageRecoveryDelay = 0;
          lp.prevDamage = 0;
          lp.car.setWrecked?.(false);
          lp.car.setDamage?.(0);
          audio.playPickup?.();
          splitHud.showBanner(lp.idx, 'CAR 100% REPAIRED! PRESS [Y/E] AT DOOR!', 2.2);
        }
      }
      const nowEjected = Boolean(lp.girl?.isEjected?.());
      if (nowEjected) {
        lp.physics.ejectedTimer = Math.max(lp.physics.ejectedTimer, 0.25);
        lp.wasEjected = true;
      } else if (lp.wasEjected) {
        lp.wasEjected = false;
        lp.repairTimer = 0;
        lp.physics.recoverInPlace();
        lp.prevDamage = 0;
        lp.car.setWrecked?.(false);
        lp.car.setDamage?.(0);
        splitHud.showBanner(lp.idx, 'BACK IN CAR!', 1.2);
      }

      // Per-player Tire Smoke & Offroad Dust FX
      if (telem.airHeight < 0.15 && ((telem.surface === SURFACE.OFFTRACK && telem.speedMs > 3.5) || ((telem.slip > 0.16 || ctrl.handbrake) && telem.speedMs > 5.0))) {
        lp.tireFxAccum += dt;
        if (lp.tireFxAccum >= 0.036) {
          lp.tireFxAccum = 0;
          lp.car.getTireContactPositions?.(lp.rearContacts, true);
          const col = telem.surface === SURFACE.OFFTRACK ? 0xd4ba84 : 0xf4f7fb;
          for (let ti = 0; ti < lp.rearContacts.length; ti++) {
            particles.emit(lp.rearContacts[ti], col, 1, 1.0, {
              scaleStart: 0.24,
              scaleEnd: 1.4,
              upMin: 0.5,
              upMax: 1.6,
              maxLife: 0.55,
              opacity: 0.55
            });
          }
        }
      }

      // Weapon Aim & Fire via Controller (RB / X / F / RShift)
      const myWeapon = weapons.getLocalWeapon(lp.id);
      if (ctrl.weaponJustPressed) {
        if (!isFoot && myWeapon && myWeapon.ammo > 0 && !weapons._isRacerDowned?.(lp.physics)) {
          lp.aimHoldActive = true;
          lp.aimHoldFired = false;
          lp.aimCycleOffset = 0;
        } else if (!isFoot && now - lp.lastNoWeaponBannerAt > 1400) {
          lp.lastNoWeaponBannerAt = now;
          splitHud.showBanner(lp.idx, 'NO WEAPON — GRAB A ? BOX', 1.2);
        }
      }
      if (ctrl.aimCycleJustPressed && lp.aimHoldActive) lp.aimCycleOffset++;

      let aimLockName = '';
      let aimLockDist = 0;
      if (lp.aimHoldActive) {
        if (isFoot || !myWeapon || myWeapon.ammo <= 0 || weapons._isRacerDowned?.(lp.physics)) {
          lp.aimHoldActive = false;
          const anyOtherAiming = splitSlots.some((o) => o !== lp && o.aimHoldActive);
          weapons.clearAim(lp.car, anyOtherAiming);
        } else {
          const aimRes = weapons.updateAim({
            active: true,
            dt,
            ownerId: lp.id,
            playerCar: lp.car,
            playerPhysics: lp.physics,
            aiCars: peerCars,
            camera: splitConfig.layout2P === 'single' ? camera : lp.camera,
            track,
            aimNdcX: THREE.MathUtils.clamp((ctrl.lookX || 0) * 0.65, -0.85, 0.85),
            aimNdcY: 0.06,
            pointerMoved: Math.abs(ctrl.lookX || 0) > 0.08,
            cycleOffset: lp.aimCycleOffset
          });
          if (aimRes) {
            lp.pendingWeaponTargetId = aimRes.lockedTargetId || null;
            aimLockName = aimRes.lockName || '';
            aimLockDist = aimRes.lockDist || 0;
            if (aimRes.hasAimDir) {
              lp.pendingWeaponAimDir.copy(aimRes.aimDir);
              lp.hasPendingWeaponAimDir = true;
            }
          }
        }
      }
      if (ctrl.weaponJustReleased && lp.aimHoldActive) {
        lp.aimHoldActive = false;
        const anyOtherAiming = splitSlots.some((o) => o !== lp && o.aimHoldActive);
        weapons.clearAim(lp.car, anyOtherAiming);
        if (!isFoot) {
          const fired = weapons.firePlayerWeapon({
            ownerId: lp.id,
            ownerName: lp.name,
            playerCar: lp.car,
            playerPhysics: lp.physics,
            aiCars: peerCars,
            lockedTargetId: lp.pendingWeaponTargetId,
            aimDir: lp.hasPendingWeaponAimDir ? lp.pendingWeaponAimDir : null,
            onHitBanner: (m, d) => splitHud.showBanner(lp.idx, m, d)
          });
          if (fired) {
            lp.cameraRig.shake = Math.max(lp.cameraRig.shake, 0.05);
          }
        }
        lp.pendingWeaponTargetId = null;
        lp.hasPendingWeaponAimDir = false;
      }

      // Track Progress & Lap Crossing
      const proj = trackProgress.project(lp.physics.position, lp.hintIndex);
      lp.hintIndex = proj.index;
      if (trackProgress.isPointToPoint) {
        if (proj.progress >= 0.955 && lp.lastProgress < 0.955) {
          lp.lastLapMs = now - lp.lapStartTime;
          lp.totalRaceTimeMs += lp.lastLapMs;
          if (lp.bestLapMs === 0 || lp.lastLapMs < lp.bestLapMs) lp.bestLapMs = lp.lastLapMs;
          lp.lap = config.totalLaps + 1;
          lp.finished = true;
        }
      } else {
        const deltaP = proj.progress - lp.lastProgress;
        if (deltaP < -0.5) {
          if (!lp.crossedStartLine) {
            lp.crossedStartLine = true;
            lp.lapStartTime = now;
            lp.sectorMask = 0;
          } else if (lp.sectorMask === 7) {
            lp.lastLapMs = now - lp.lapStartTime;
            lp.totalRaceTimeMs += lp.lastLapMs;
            if (lp.bestLapMs === 0 || lp.lastLapMs < lp.bestLapMs) lp.bestLapMs = lp.lastLapMs;
            lp.lap++;
            lp.lapStartTime = now;
            lp.sectorMask = 0;
            if (lp.lap > config.totalLaps) {
              lp.finished = true;
            } else {
              splitHud.showBanner(lp.idx, `LAP ${lp.lap} / ${config.totalLaps}`, 2.0);
              weapons.refreshLootboxesForLap(track, trackProgress);
            }
          }
        }
      }
      lp.lastProgress = proj.progress;
      if (lp.crossedStartLine) {
        if (proj.progress > 0.1 && proj.progress < 0.4) lp.sectorMask |= 1;
        if (proj.progress >= 0.4 && proj.progress < 0.72) lp.sectorMask |= 2;
        if (proj.progress >= 0.72) lp.sectorMask |= 4;
      }
      lp.totalProgress = (lp.crossedStartLine ? lp.lap - 1 : -1) + proj.progress;

      if (lp.finished) {
        anyHumanFinished = true;
        lp.physics.damage = 0;
        lp.physics.damageCooldown = 999;
        lp.physics.frozenTimer = 0;
        lp.car.setFrozen?.(false);
        lp.car.setWrecked?.(false);
        lp.car.setDamage?.(0);
        const parkProg = trackProgress.isPointToPoint
          ? Math.min(0.996, 0.962 + lp.slotIndex * 0.008)
          : 0.020 + lp.slotIndex * 0.014;
        const { pos: parkPt, tangent } = trackProgress.sampleAtProgress(parkProg);
        const right = new THREE.Vector3(-tangent.z, 0, tangent.x);
        const sideOffset = lp.slotIndex % 2 === 0 ? -3.4 : 3.4;
        lp.finishParkPos = parkPt.clone().addScaledVector(right, sideOffset);
        particles.launchCelebration(lp.physics.position, 65);
        splitHud.showBanner(lp.idx, 'FINISHED!', 3.0);
      }

      const fx = Math.sin(lp.physics.yaw);
      const fz = Math.cos(lp.physics.yaw);
      const wrongWay = telem.speedMs > 5 && (fx * proj.tangent.x + fz * proj.tangent.z) < -0.35;

      const audioTarget = splitSlots.find((x) => !x.finished) || splitSlots[0];
      if (lp === audioTarget) {
        audio.update({
          rpm: telem.rpm,
          throttle: driverInCar && ctrl.throttle,
          boost: driverInCar && ctrl.boost,
          slip: telem.slip,
          curbRumble: telem.curbRumble,
          wallImpact: telem.wallImpact,
          speedMs: telem.speedMs,
          airborne: lp.physics.airHeight > 0.14
        });
      }

      if (splitConfig.layout2P !== 'single') {
        const needHumanCam = lp.cameraRig.modeIdx === 3 || Boolean(lp.girl?.isEjected?.());
        lp.cameraRig.update({
          dt,
          carPos: lp.physics.position,
          airHeight: Math.max(lp.physics.airHeight, lp.physics.ejectedTimer > 0 ? 0.45 : 0),
          yaw: lp.physics.yaw,
          velX: lp.physics.velocity.x,
          velZ: lp.physics.velocity.z,
          speedMs: telem.speedMs,
          curbRumble: telem.curbRumble,
          wallImpact: telem.wallImpact,
          resolveCameraPos: track?.resolveCameraPos,
          humanCam: needHumanCam ? lp.girl?.getHumanCameraRig?.() : null
        });
      }

      const repairPct = lp.repairTimer > 0
        ? Math.min(99, Math.max(0, Math.round((1 - lp.repairTimer / PLAYER_REPAIR_DURATION) * 100)))
        : 100;
      lp._curWrongWay = wrongWay;
      lp._curAimLockName = aimLockName;
      lp._curAimLockDist = aimLockDist;
      lp._curRepairPct = repairPct;
      lp._curDevLabel = ctrl.sourceLabel;
    } else {
      anyHumanFinished = true;
      // Smoothly park already-finished split player while others finish
      if (lp.finishParkPos) {
        const dx = lp.finishParkPos.x - lp.physics.position.x;
        const dz = lp.finishParkPos.z - lp.physics.position.z;
        const dist = Math.hypot(dx, dz);
        const speedMs = Math.hypot(lp.physics.velocity.x, lp.physics.velocity.z);
        let curSpd = 0;
        if (dist > 1.2) {
          const desiredYaw = Math.atan2(dx, dz);
          let yawDiff = desiredYaw - lp.physics.yaw;
          while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
          while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
          lp.physics.yaw += THREE.MathUtils.clamp(yawDiff * 4.5 * dt, -2.5 * dt, 2.5 * dt);
          lp.physics.steerAngle = THREE.MathUtils.clamp(yawDiff, -0.4, 0.4);
          curSpd = THREE.MathUtils.lerp(speedMs, Math.min(18, dist * 1.4), 1 - Math.exp(-5 * dt));
          lp.physics.position.x += Math.sin(lp.physics.yaw) * curSpd * dt;
          lp.physics.position.z += Math.cos(lp.physics.yaw) * curSpd * dt;
          lp.physics.velocity.set(Math.sin(lp.physics.yaw) * curSpd, 0, Math.cos(lp.physics.yaw) * curSpd);
        } else {
          lp.physics.velocity.set(0, 0, 0);
        }
        lp.physics.separateFromCars?.(peerCars);
        lp.car.root.position.copy(lp.physics.position);
        lp.car.root.rotation.set(0, lp.physics.yaw, 0);
        lp.car.updateVisuals({ dt, speed: curSpd, steerAngle: lp.physics.steerAngle, pitch: lp.physics.pitch || 0, roll: lp.physics.roll || 0, braking: true });
      }
      lp.girl?.setState({ dt, mode: 'seated', walkProgress: 1, steerAngle: lp.physics.steerAngle });
      if (splitConfig.layout2P !== 'single') {
        lp.cameraRig.updateVictoryOrbit(dt, lp.physics.position, lp.physics.yaw, 1.5);
      }
      lp._curWrongWay = false;
      lp._curAimLockName = '';
      lp._curAimLockDist = 0;
      lp._curRepairPct = 100;
      lp._curDevLabel = ctrl.sourceLabel;
    }

    lp.nameTag?.update?.({
      name: lp.name,
      slotIndex: lp.slotIndex,
      health: lp.physics.ejectedTimer > 0 ? 0 : Math.max(0, 1 - (lp.physics.damage || 0))
    });
  }

  // Shared weapons & particle simulation for all local players + AI
  weapons.update({
    dt,
    localRacers: _splitWeaponLocals,
    aiCars: _splitAllWeaponTargets,
    track,
    trackProgress,
    onExplosion: (pos, strength = 1.0) => {
      for (let s = 0; s < splitSlots.length; s++) {
        const dist = pos.distanceTo(splitSlots[s].physics.position);
        if (dist < 28) {
          const prox = 1 - dist / 28;
          splitSlots[s].cameraRig.shake = Math.max(splitSlots[s].cameraRig.shake, prox * 0.14 * strength);
        }
      }
    },
    onWeaponImpact: (info) => {
      triggerWeaponImpactHaptic(info?.shooterId);
      if (info?.isLocalVictim) {
        audio.playPlayerWeaponHitSfx?.({
          targetId: info.targetId,
          shooterId: info.shooterId,
          weaponId: info.weaponId
        });
      } else {
        audio.playAttackHitSfx?.();
      }
    }
  });
  particles.update(dt);
  gamepadManager.flushHaptics(dt);

  const standings = computeSplitSortedStandings();
  for (let s = 0; s < splitSlots.length; s++) {
    const lp = splitSlots[s];
    const rank = standings.findIndex((r) => r.id === lp.id) + 1;
    splitHud.updatePane(lp.idx, {
      dt,
      speedKmh: lp.lastTelem ? lp.lastTelem.speedKmh : 0,
      gear: lp.lastTelem ? lp.lastTelem.gear : 1,
      throttle: lp.carInput.throttleAmount,
      brake: lp.carInput.brakeAmount,
      position: rank > 0 ? rank : 1,
      totalCars: standings.length,
      lap: lp.lap,
      totalLaps: config.totalLaps,
      isRaceMode: true,
      damage: lp.physics.damage || 0,
      frozen: lp.physics.frozenTimer > 0,
      wrongWay: lp._curWrongWay,
      isOnFoot: Boolean(lp.girl?.isOnFoot?.()),
      nearCarDoor: Boolean(lp.girl?.isNearCarDoor?.()),
      repairPct: lp._curRepairPct,
      canDrive: lp.repairTimer <= 0,
      weapon: weapons.getLocalWeapon(lp.id),
      aimLockName: lp._curAimLockName,
      aimLockDist: lp._curAimLockDist,
      deviceLabel: lp._curDevLabel,
      finished: lp.finished
    });
  }

  if (splitConfig.layout2P === 'single') {
    updateSharedSingleCamera(dt, true);
    const p0 = splitSlots[0];
    const p0Rank = standings.findIndex((r) => r.id === p0.id) + 1;
    _splitMapPeers.length = 0;
    for (let i = 1; i < splitSlots.length; i++) _splitMapPeers.push(splitSlots[i].asPeer);
    for (let i = 0; i < aiRacers.length; i++) _splitMapPeers.push(aiRacers[i]);
    hud.update({
      dt,
      speedKmh: p0.lastTelem ? p0.lastTelem.speedKmh : 0,
      gear: p0.lastTelem ? p0.lastTelem.gear : 1,
      rpm: p0.lastTelem ? p0.lastTelem.rpm : 1150,
      throttle: p0.carInput.throttleAmount,
      brake: p0.carInput.brakeAmount,
      surface: p0.lastTelem ? p0.lastTelem.surface : SURFACE.ROAD,
      lap: p0.lap,
      totalLaps: config.totalLaps,
      isRaceMode: true,
      position: p0Rank > 0 ? p0Rank : 1,
      totalCars: standings.length,
      currentLapMs: p0.crossedStartLine ? now - p0.lapStartTime : 0,
      bestLapMs: p0.bestLapMs,
      sectorMask: p0.sectorMask,
      wrongWay: false,
      playerPos: p0.physics.position,
      aiCars: _splitMapPeers,
      fps: currentFps,
      roster: fillSingleHudRoster(standings),
      playerCharacterId: p0.characterId,
      weapon: null,
      kills: weapons.getLocalKills(p0.id),
      lootboxes: weapons.lootboxes
    });
  } else {
    splitHud.updateQuadBoard(standings, weapons.lootboxes);
    if (splitConfig.playerCount === 2) {
      _splitMapFrame = (_splitMapFrame + 1) & 3;
      if (_splitMapFrame === 0) {
        _splitMapPeers.length = 0;
        for (let i = 1; i < splitSlots.length; i++) _splitMapPeers.push(splitSlots[i].asPeer);
        for (let i = 0; i < aiRacers.length; i++) _splitMapPeers.push(aiRacers[i]);
        hud.drawMinimap(splitSlots[0].physics.position, _splitMapPeers, weapons.lootboxes, splitSlots[0].characterId);
      }
    }
  }

  if (anyHumanFinished) {
    if (allHumansFinished) {
      finishSplitMatch();
      return;
    }
    if (splitFinishLeadTimer < 0) {
      splitFinishLeadTimer = 12.0;
      for (const lp of splitSlots) {
        if (!lp.finished) splitHud.showBanner(lp.idx, 'LEADER FINISHED — 12S TO FINISH!', 3.0);
      }
    } else {
      splitFinishLeadTimer -= dt;
      if (splitFinishLeadTimer <= 0) {
        finishSplitMatch();
        return;
      }
    }
  }

  renderSplitViewports();
}

function stepSplitFinished(dt, now) {
  finishElapsed += dt;
  finishBurstTimer += dt;
  const elapsedRaceMs = now - raceStartTime;
  for (const ai of aiRacers) {
    ai.step(dt, true, config.totalLaps, elapsedRaceMs, aiRacers);
    ai.updateGirl?.({ dt, mode: 'seated', walkProgress: 1 });
  }
  particles.update(dt);
  for (let s = 0; s < splitSlots.length; s++) {
    const lp = splitSlots[s];
    if (finishElapsed < 14 && finishBurstTimer >= 0.65 && s === 0) {
      particles.launchCelebration(lp.physics.position, 26);
    }
    if (lp.finishParkPos) {
      const dx = lp.finishParkPos.x - lp.physics.position.x;
      const dz = lp.finishParkPos.z - lp.physics.position.z;
      const dist = Math.hypot(dx, dz);
      let curSpd = 0;
      if (dist > 1.2) {
        const desiredYaw = Math.atan2(dx, dz);
        let yawDiff = desiredYaw - lp.physics.yaw;
        while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
        while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
        lp.physics.yaw += THREE.MathUtils.clamp(yawDiff * 4.5 * dt, -2.5 * dt, 2.5 * dt);
        curSpd = Math.min(14, dist * 1.2);
        lp.physics.position.x += Math.sin(lp.physics.yaw) * curSpd * dt;
        lp.physics.position.z += Math.cos(lp.physics.yaw) * curSpd * dt;
        lp.physics.velocity.set(Math.sin(lp.physics.yaw) * curSpd, 0, Math.cos(lp.physics.yaw) * curSpd);
      } else {
        lp.physics.velocity.set(0, 0, 0);
      }
      lp.car.root.position.copy(lp.physics.position);
      lp.car.root.rotation.set(0, lp.physics.yaw, 0);
      lp.car.updateVisuals({ dt, speed: curSpd, steerAngle: 0, pitch: lp.physics.pitch || 0, roll: lp.physics.roll || 0, braking: true });
    }
    lp.girl?.setState({ dt, mode: 'seated', walkProgress: 1, steerAngle: 0 });
    if (splitConfig.layout2P !== 'single') {
      lp.cameraRig.updateVictoryOrbit(dt, lp.physics.position, lp.physics.yaw, finishElapsed);
    }
  }
  if (splitConfig.layout2P === 'single' && splitSlots[0]) {
    cameraRig.updateVictoryOrbit(dt, splitSlots[0].physics.position, splitSlots[0].physics.yaw, finishElapsed);
  }
  if (finishBurstTimer >= 0.65) finishBurstTimer = 0;
  renderSplitViewports();
}

function animate(now) {
  requestAnimationFrame(animate);
  const rawDt = Math.min(0.033, Math.max(0.001, (now - prevTime) / 1000));
  prevTime = now;
  const dt = rawDt;
  track?.updateWater?.(now * 0.001);
  track?.updateEffects?.(now * 0.001);
  if (skyMat?.uniforms?.uTime) skyMat.uniforms.uTime.value = now * 0.001;

  gamepadManager.pollFrame(isSplitRace ? splitConfig.playerCount : 1, !isSplitRace);
  const menuPad = gamepadManager.getMenuActions();

  fpsAccum += rawDt;
  fpsFrames++;
  if (fpsAccum >= 0.4) {
    currentFps = Math.round(fpsFrames / fpsAccum);
    fpsAccum = 0;
    fpsFrames = 0;
  }

  if (state === 'menu' && playerCar) {
    if (audio.active) audio.setActive(false);
    if (netMode === 'split') {
      _splitMenuPollAccum += dt;
      if (_splitMenuPollAccum >= 0.25) {
        _splitMenuPollAccum = 0;
        refreshSplitLobbyUI(true);
      }
    }
    if (
      (menuPad.pause || menuPad.confirm) &&
      elLoadingBox?.classList.contains('hidden') &&
      !elBtnStart?.disabled &&
      (!elSettingsModal || elSettingsModal.classList.contains('hidden')) &&
      (!elModalOverlay || elModalOverlay.classList.contains('hidden'))
    ) {
      elBtnStart?.click();
    }
    menuOrbitAngle += dt * 0.22;
    const p = playerPhysics.position;
    // Gently sway inside the open road corridor so cliffs/walls never block the car,
    // and shift lookAt slightly left so the hero car frames cleanly on the right of the menu!
    const angle = playerPhysics.yaw + Math.PI + 0.38 + Math.sin(menuOrbitAngle) * 0.22;
    const camX = p.x + Math.sin(angle) * 6.5;
    const camZ = p.z + Math.cos(angle) * 6.5;
    camera.position.set(camX, p.y + 1.92, camZ);

    const viewFwdX = p.x - camX;
    const viewFwdZ = p.z - camZ;
    const vLen = Math.hypot(viewFwdX, viewFwdZ) || 1;
    // Vector pointing to the screen's left = (viewFwdZ, -viewFwdX) normalized
    const camLeftX = viewFwdZ / vLen;
    const camLeftZ = -viewFwdX / vLen;
    camera.lookAt(p.x + camLeftX * 1.28, p.y + 0.62, p.z + camLeftZ * 1.28);

    playerGirl?.setState({ dt, mode: 'outside', walkProgress: 0, steerAngle: 0 });
    for (const es of splitExtras) es.girl?.setState({ dt, mode: 'outside', walkProgress: 0, steerAngle: 0 });
    for (const ai of aiRacers) ai.updateGirl?.({ dt, mode: 'outside', walkProgress: 0 });

    sunLight.position.set(p.x + 45, p.y + 70, p.z + 35);
    sunLight.target.position.copy(p);
    weatherRain.update(dt, {
      camera,
      groundY: p.y,
      groundX: p.x,
      groundZ: p.z,
      carRollPivot: playerCar?.seatParent ?? null,
      carSpeed: 0,
      carRainPoints: playerCar?.rainSurfacePoints,
      carRainNormals: playerCar?.rainSurfaceNormals,
      isRacing: false,
      isNight: config.timeOfDay === 'night',
      track
    });
    updateRainAtmosphereMood();
    skyDome.position.copy(camera.position);
    renderer.setScissorTest(false);
    renderer.render(scene, camera);
    return;
  }

  if (menuPad.pause) {
    if (state === 'racing' || state === 'countdown') {
      pauseGame();
    } else if (state === 'paused') {
      resumeGame();
    }
  } else if (state === 'paused' && menuPad.confirm) {
    resumeGame();
  }

  if (isSplitRace) {
    const splitCam = (splitConfig.layout2P !== 'single' && splitSlots[0]) ? splitSlots[0].camera : camera;
    const splitPos = splitSlots[0]?.physics?.position;
    const splitVel = splitSlots[0]?.physics?.velocity;
    weatherRain.update(state === 'paused' ? 0 : dt, {
      camera: splitCam,
      groundY: splitPos?.y ?? 0,
      groundX: splitPos?.x ?? null,
      groundZ: splitPos?.z ?? null,
      carRollPivot: splitSlots[0]?.car?.seatParent ?? null,
      carSpeed: splitVel ? Math.hypot(splitVel.x, splitVel.z) : 0,
      carRainPoints: splitSlots[0]?.car?.rainSurfacePoints ?? null,
      carRainNormals: splitSlots[0]?.car?.rainSurfaceNormals ?? null,
      isRacing: state === 'racing',
      isNight: config.timeOfDay === 'night',
      track
    });
    updateRainAtmosphereMood();
    if (state === 'countdown') {
      stepSplitCountdown(dt, now);
      return;
    }
    if (state === 'racing') {
      stepSplitRacing(dt, now);
      return;
    }
    if (state === 'finished') {
      stepSplitFinished(dt, now);
      return;
    }
    renderSplitViewports();
    return;
  }

  const p0Ctrl = gamepadManager.getSlotInput(0);
  mergeGamepadIntoInput(input, p0Ctrl, _mergedCarInput, dt);
  if (p0Ctrl.camJustPressed && (state === 'racing' || state === 'countdown')) {
    const modeName = cameraRig.cycleMode();
    const isCockpit = cameraRig.modeIdx === 3;
    playerCar?.setCockpitView?.(isCockpit);
    playerGirl?.setCockpitHidden?.(isCockpit);
    hud.showBanner(`CAMERA: ${modeName.toUpperCase()}`, 1.4);
  }
  if (state === 'racing') {
    if (p0Ctrl.interactJustPressed && playerGirl?.isOnFoot?.()) tryEnterCarFromFoot();
    if (p0Ctrl.weaponJustPressed) beginWeaponAim();
    if (p0Ctrl.weaponJustReleased) releaseWeaponAimAndFire();
    if (p0Ctrl.aimCycleJustPressed && aimHoldActive) {
      aimPointerMoved = false;
      aimCycleOffset++;
    }
    if (p0Ctrl.respawnJustPressed && !playerGirl?.isEjected?.()) {
      respawnPhysicsOnTrack(playerPhysics, hintIndex, cameraRig);
      hud.showBanner('RESET TO TRACK', 1.2);
    }
    cameraRig.addControllerLook(p0Ctrl.lookX, p0Ctrl.lookY, dt);
  }

  if (state === 'countdown') {
    if (isMultiplayerRace && mpCountdownStartAt > 0) {
      countdownTimer = Math.max(0, (socketClient.serverNow() - mpCountdownStartAt) / 1000);
    } else {
      countdownTimer += dt;
    }
    // Clear 3-step traffic light sequence: Red (0..1.5s) -> Yellow (1.5..3.0s) -> Green (3.0s+)
    const stage = countdownTimer < 1.5 ? 1 : 3;
    if (countdownTimer < 3.0) {
      if (stage !== lastBeepStage) {
        lastBeepStage = stage;
        audio.playBeep(stage === 1 ? 440 : 580, 0.16);
      }
      if (track && track.setGantryLights) track.setGantryLights(stage, false);
      hud.setStartLights(stage, false, true);
    } else {
      audio.playBeep(880, 0.35);
      if (track && track.setGantryLights) track.setGantryLights(0, true);
      hud.setStartLights(4, true, true);
      state = 'racing';
      audio.playRaceStartSfx?.();
      mpStateSendAccum = 0.04;
      mpBotSendAccum = 0.05;
      lapStartTime = performance.now();
      raceStartTime = lapStartTime;
      setTimeout(() => hud.setStartLights(0, false, false), 1000);
    }

    // Rev engine & steer front wheels on the grid before lights out
    const revRpm = _mergedCarInput.throttle || _mergedCarInput.boost ? 6200 + Math.sin(now * 0.03) * 450 : 1150;
    const gridSteer = (_mergedCarInput.steer || 0) * 0.50;
    playerPhysics.steerAngle = THREE.MathUtils.lerp(playerPhysics.steerAngle, gridSteer, 1 - Math.exp(-6.5 * dt));
    playerCar.updateVisuals({
      dt,
      speed: 0,
      steerAngle: playerPhysics.steerAngle,
      pitch: playerPhysics.pitch || 0,
      roll: playerPhysics.roll || 0,
      braking: _mergedCarInput.brake || _mergedCarInput.handbrake,
      continuousFlame: _mergedCarInput.boost ? 0.9 : _mergedCarInput.throttle ? 0.45 : 0,
      track
    });
    audio.update({ rpm: revRpm, throttle: _mergedCarInput.throttle || _mergedCarInput.boost, boost: _mergedCarInput.boost, slip: 0, curbRumble: 0, wallImpact: 0, speedMs: 0, airborne: false });
    const walkProgress = THREE.MathUtils.clamp(countdownTimer / 2.25, 0, 1);
    playerGirl?.setState({ dt, mode: 'boarding', walkProgress, steerAngle: playerPhysics.steerAngle });
    for (const ai of aiRacers) {
      ai.step(dt, false);
      ai.updateGirl?.({ dt, mode: 'boarding', walkProgress });
    }

    _rosterAccum += dt;
    let cdRoster = _rosterScratch;
    if (_rosterAccum >= 0.10 || _rosterScratch.length === 0) {
      _rosterAccum = 0;
      cdRoster = buildRosterSnapshot();
      updatePlayerNameTagVisual();
    }

    hud.update({
      dt,
      speedKmh: 0,
      gear: 1,
      rpm: revRpm,
      throttle: _mergedCarInput.throttleAmount || _mergedCarInput.throttle,
      brake: _mergedCarInput.brakeAmount || _mergedCarInput.brake,
      surface: SURFACE.ROAD,
      lap: 1,
      totalLaps: config.totalLaps,
      isRaceMode: config.mode === 'race',
      position: config.mode === 'race' ? aiRacers.length + 1 : 1,
      totalCars: aiRacers.length + 1,
      currentLapMs: 0,
      bestLapMs,
      sectorMask: 0,
      wrongWay: false,
      playerPos: playerPhysics.position,
      aiCars: aiRacers,
      fps: currentFps,
      pingMs: isMultiplayerRace ? socketClient.rttMs : null,
      roster: config.mode === 'race' || isMultiplayerRace ? cdRoster : null,
      playerCharacterId: config.characterId,
      weapon: weapons.getLocalWeapon(),
      kills: weapons.getLocalKills(),
      lootboxes: weapons.lootboxes
    });
    cameraRig.update({ dt, carPos: playerPhysics.position, yaw: playerPhysics.yaw, speedMs: 0, curbRumble: 0, wallImpact: 0 });
  } else if (state === 'racing') {
    // Step AI / Remote Racers (pass player car state so bots actively steer around & overtake blocked player!)
    const elapsedRaceMs = now - raceStartTime;
    _playerAiBlocker.position = playerPhysics.position;
    _playerAiBlocker.velocity = playerPhysics.velocity;
    _playerAiBlocker.yaw = playerPhysics.yaw;
    _playerAiBlocker.car = playerCar;
    _playerAiBlocker.destroyed = Boolean(playerPhysics.ejectedTimer > 0 || (playerPhysics.damage || 0) >= 0.88);
    _playerAiBlocker.frozen = (playerPhysics.frozenTimer || 0) > 0;
    for (const ai of aiRacers) {
      ai.step(dt, true, config.totalLaps, elapsedRaceMs, aiRacers, particles, weapons, _playerAiBlocker);
      const isFlippedNow = Math.abs(ai.flipRoll || 0) > 1.25 || Math.abs(ai.flipPitch || 0) > 1.25;
      const isUprightNow = Math.abs(ai.flipRoll || 0) < 0.35 && Math.abs(ai.flipPitch || 0) < 0.35;
      if (isFlippedNow && !ai._sfxFlipPlayed) {
        ai._sfxFlipPlayed = true;
        // Only play evil-cat-laugh on physical car-to-car ram flips (not weapon destroy flips)
        if (!ai.destroyed && ai.position && ai.position.distanceTo(playerPhysics.position) < 12.0) {
          audio.playFlipRivalSfx?.();
        }
      } else if (isUprightNow && ai._sfxFlipPlayed) {
        ai._sfxFlipPlayed = false;
      }
    }

    // Step Player (isolate car controls from on-foot sprinting/jumping/walking)
    const driverInCar = !playerGirl?.isEjected?.();
    const carDriveInput = driverInCar ? _mergedCarInput : _idleCarInput;
    const telem = playerPhysics.step(dt, carDriveInput, aiRacers);
    lastTelem = telem;
    for (let bi = 0; bi < aiRacers.length; bi++) {
      const ai = aiRacers[bi];
      if (ai && !ai.isRemote && ai.car?.root && ai.position && ai.car.root.position.distanceToSquared(ai.position) > 1e-6) {
        ai.car.root.position.copy(ai.position);
      }
    }
    if (telem.justCrashedBlast) {
      weapons._spawnExplosion?.(playerPhysics.position, { id: 'rocket', colorHex: 0xff5a1f }, true);
      playerCar.setWrecked?.(true, particles, playerPhysics.velocity, playerPhysics.position.y);
      audio.playCarExplodeSfx?.();
    }
    if (telem.justEjected) {
      audio.playCarExplodeSfx?.();
      playerGirl?.triggerEjection?.({
        worldScene: scene,
        track,
        trackProgress,
        dirX: telem.justEjected.dirX,
        dirZ: telem.justEjected.dirZ,
        carVel: playerPhysics.velocity,
        duration: 3.1
      });
      playerRepairTimer = PLAYER_REPAIR_DURATION;
      playerPhysics.damage = 1.0;
      playerPhysics.damageRecoveryDelay = 999;
      hud.showBanner('💥 CAR BLASTED! WAIT FOR REPAIR & RETURN TO CAR!', 2.8);
    }
    if (telem.justFellHazard) {
      const spPos = telem.justFellHazard.pos;
      particles.emit(spPos, 0xe0f2fe, 10, 4.5, {
        scaleStart: 0.45,
        scaleEnd: 2.4,
        upMin: 2.5,
        upMax: 6.2,
        gravity: 5.5,
        maxLife: 0.85,
        yOffset: 0.2,
        opacity: 0.72
      });
      particles.spawnDebris?.(spPos, 14, 7.5, [0xe0f2fe, 0xbae6fd, 0xffffff], {
        scaleMin: 0.16,
        scaleMax: 0.34,
        upMin: 3.5,
        upMax: 8.5,
        groundY: spPos.y
      });
      audio.playExplosion?.('snowball');
      hud.showBanner('SPLASH! BACK ON TRACK', 1.8);
      cameraRig.snap(playerPhysics.position, playerPhysics.yaw);
    }
    const isPlayerFrozen = playerPhysics.frozenTimer > 0;
    if (isPlayerFrozen !== prevPlayerFrozen) {
      prevPlayerFrozen = isPlayerFrozen;
      if (playerCar.setFrozen) playerCar.setFrozen(isPlayerFrozen);
    }
    const pDmg = telem.damage || 0;
    const soloDmgDelta = Math.max(0, pDmg - prevPlayerDamage);
    if (Math.abs(pDmg - prevPlayerDamage) >= 0.03 || (pDmg === 0 && prevPlayerDamage !== 0)) {
      // Shattered glass glints when crossing windshield break threshold (0.45)
      if (prevPlayerDamage < 0.45 && pDmg >= 0.45) {
        particles.spawnDebris?.(playerPhysics.position, 10, 7.5, [0xe0f2fe, 0x93c5fd, 0xffffff], {
          scaleMin: 0.25,
          scaleMax: 0.55,
          upMin: 2.2,
          upMax: 5.5
        });
      }
      prevPlayerDamage = pDmg;
      if (playerCar.setDamage) {
        playerCar.setDamage(pDmg, particles, playerPhysics.velocity, playerPhysics.position.y);
      }
    }
    if (telem.wallImpact > 0.14) {
      audio.playWallHit?.(Math.min(1, telem.wallImpact));
      const sparkCount = Math.min(18, Math.round(6 + telem.wallImpact * 12));
      const isWood = Boolean(playerCar?.isWoodCar);
      particles.emitCarImpactFx?.(playerPhysics.position, sparkCount, 9.5 + telem.wallImpact * 5, {
        upMin: 1.8,
        upMax: 6.5,
        yOffset: 0.35,
        posJitter: 1.0,
        groundY: Math.max(0.03, playerPhysics.position.y + 0.03),
        baseVelX: playerPhysics.velocity.x * 0.25,
        baseVelZ: playerPhysics.velocity.z * 0.25
      }, isWood);
      particles.emit(playerPhysics.position, isWood ? 0xd6b892 : 0xcbd5e1, 3, 3.0, {
        scaleStart: 0.28,
        scaleEnd: 1.25,
        upMin: 0.6,
        upMax: 2.0,
        maxLife: 0.45,
        yOffset: 0.35,
        posJitter: 0.9,
        opacity: 0.45
      });
      if (telem.wallImpact > 0.38) {
        const debrisPalette = isWood
          ? [0x5c3a21, 0x7c4a2d, 0x9a6338, 0x3b2214]
          : [0x1e293b, 0x475569, 0x94a3b8, 0xf97316];
        particles.spawnDebris?.(playerPhysics.position, 8, 9.5, debrisPalette);
      }
    }
    if (pDmg >= 0.30 && Math.random() < (pDmg >= 0.80 ? 0.72 : 0.42)) {
      const hoodPos = playerCar.getHoodWorldPos ? playerCar.getHoodWorldPos(_playerHoodPos) : playerPhysics.position;
      const windX = -playerPhysics.velocity.x * 0.24;
      const windZ = -playerPhysics.velocity.z * 0.24;
      const smokeCol = pDmg >= 0.60 ? (playerCar?.isWoodCar ? 0xd6dce5 : 0x222831) : 0xdce4ee;
      particles.emit(hoodPos, smokeCol, 1, 1.4, {
        scaleStart: 0.26,
        scaleEnd: pDmg >= 0.80 ? 1.75 : 1.25,
        upMin: 1.0,
        upMax: 2.6,
        maxLife: pDmg >= 0.80 ? 0.92 : 0.68,
        yOffset: 0.04,
        posJitter: 0.22,
        opacity: pDmg >= 0.60 ? 0.80 : 0.56,
        baseVelX: windX,
        baseVelZ: windZ
      });
      if (pDmg >= 0.80 && Math.random() < 0.55 && !playerCar?.noExhaustFlame) {
        particles.emitFlames?.(hoodPos, 1, 1.2, {
          colorHex: Math.random() < 0.5 ? 0xff5a1f : 0xffa62b,
          scaleStart: 0.26,
          scaleEnd: 0.86,
          upMin: 1.6,
          upMax: 3.4,
          maxLife: 0.28,
          baseVelX: windX * 0.5,
          baseVelZ: windZ * 0.5
        });
      }
      // Damaged suspension / underbody dragging splinters (wood car) or sparks on high damage while rolling fast
      if (pDmg >= 0.70 && telem.speedMs > 12 && Math.random() < 0.22) {
        particles.emitCarImpactFx?.(playerPhysics.position, 2, 5.5, {
          upMin: 1.2,
          upMax: 3.8,
          yOffset: 0.14,
          posJitter: 0.7,
          groundY: Math.max(0.03, playerPhysics.position.y + 0.03),
          baseVelX: windX * 1.4,
          baseVelZ: windZ * 1.4
        }, Boolean(playerCar?.isWoodCar));
      }
    }
    if (isPlayerFrozen && Math.random() < 0.55) {
      particles.emit(playerPhysics.position, 0xbae6fd, 1, 1.3, {
        scaleStart: 0.25,
        scaleEnd: 1.1,
        upMin: 0.6,
        upMax: 1.8,
        maxLife: 0.6,
        yOffset: 0.55,
        posJitter: 0.5,
        opacity: 0.78
      });
    }
    if (driverInCar) {
      if (telem.gear > prevGear && prevGear >= 1) {
        playerCar.triggerBackfire(0.28);
      } else if (telem.gear < prevGear && telem.rpm > 4500) {
        playerCar.triggerBackfire(0.22);
        if (!playerCar.noExhaustFlame) audio.playExhaustPop(0.8);
      } else if (prevThrottle && !_mergedCarInput.throttle && telem.rpm > 5200) {
        playerCar.triggerBackfire(0.24);
        if (!playerCar.noExhaustFlame) {
          audio.playExhaustPop(0.75);
          audio.playTurboBlowOff();
        }
      }
    }
    stepCarTelemetryHaptics(0, dt, telem, soloDmgDelta, playerPhysics.landingPitchKick || 0, driverInCar, _mergedCarInput, playerPhysics);
    prevGear = telem.gear;
    prevThrottle = driverInCar && _mergedCarInput.throttle;

    const redlineFlame = driverInCar && _mergedCarInput.throttle && telem.rpm > 6100 ? THREE.MathUtils.clamp((telem.rpm - 6000) / 1400, 0.25, 0.65) : 0;
    const continuousFlame = driverInCar && _mergedCarInput.boost ? 0.98 : redlineFlame;

    playerCar.root.position.copy(playerPhysics.position);
    playerCar.root.rotation.set(0, playerPhysics.yaw, 0);
    playerCar.updateVisuals({
      dt,
      speed: telem.signedSpeedMs,
      steerAngle: playerPhysics.steerAngle,
      pitch: playerPhysics.pitch,
      roll: playerPhysics.roll,
      flipPitch: telem.flipPitch,
      flipRoll: telem.flipRoll,
      airHeight: telem.airHeight,
      braking: driverInCar && (playerPhysics.braking || _mergedCarInput.brake || _mergedCarInput.handbrake),
      continuousFlame,
      track
    });
    const longAccel = THREE.MathUtils.clamp((telem.signedSpeedMs - prevSignedSpeed) / Math.max(0.005, dt), -22, 22);
    prevSignedSpeed = telem.signedSpeedMs;
    const lateralG = THREE.MathUtils.clamp(playerPhysics.angularVel * telem.speedMs, -22, 22);

    const isFoot = Boolean(playerGirl?.isOnFoot?.());
    _footInput.forward = isFoot && (input.throttle || p0Ctrl.footForward);
    _footInput.back = isFoot && (input.brake || p0Ctrl.footBack);
    _footInput.left = isFoot && (input.left || p0Ctrl.footLeft);
    _footInput.right = isFoot && (input.right || p0Ctrl.footRight);
    _footInput.sprint = isFoot && (input.boost || p0Ctrl.footSprint);
    _footInput.jump = isFoot && (input.handbrake || p0Ctrl.footJump);

    playerGirl?.setState({
      dt,
      mode: 'seated',
      walkProgress: 1,
      steerAngle: playerPhysics.steerAngle,
      accelLong: longAccel,
      lateralG,
      curbRumble: telem.curbRumble,
      bumpShock: Math.max(telem.wallImpact || 0, Math.abs(playerPhysics.landingPitchKick || 0) * 8),
      flipRoll: playerPhysics.flipRoll,
      flipPitch: playerPhysics.flipPitch,
      airHeight: playerPhysics.airHeight,
      footInput: _footInput,
      camYaw: cameraRig.getControlYaw(),
      collideCars: aiRacers
    });
    if (playerRepairTimer > 0) {
      playerRepairTimer = Math.max(0, playerRepairTimer - dt);
      playerPhysics.damage = 1.0;
      playerPhysics.damageRecoveryDelay = 999;
      if (Math.random() < 0.25) {
        particles.emitSparks?.(playerPhysics.position, 2, 4.5, {
          colors: [0xfde047, 0x38bdf8, 0xffffff],
          upMin: 1.5,
          upMax: 4.0,
          yOffset: 0.45,
          posJitter: 0.65
        });
      }
      if (playerRepairTimer <= 0) {
        playerPhysics.damage = 0;
        playerPhysics.damageRecoveryDelay = 0;
        prevPlayerDamage = 0;
        playerCar.setWrecked?.(false);
        playerCar.setDamage?.(0);
        particles.emitSparks?.(playerPhysics.position, 18, 8.5, {
          colors: [0x22c55e, 0x86efac, 0xffffff],
          upMin: 2.0,
          upMax: 5.5,
          yOffset: 0.5
        });
        audio.playPickup?.();
        hud.showBanner('✅ CAR 100% REPAIRED! PRESS [E] AT DOOR TO DRIVE!', 2.4);
      }
    }
    const repairPct = playerRepairTimer > 0
      ? Math.min(99, Math.max(0, Math.round((1 - playerRepairTimer / PLAYER_REPAIR_DURATION) * 100)))
      : 100;
    const nowEjected = Boolean(playerGirl?.isEjected?.());
    hud.setOnFootState?.({
      isOnFoot: Boolean(playerGirl?.isOnFoot?.()),
      nearCarDoor: Boolean(playerGirl?.isNearCarDoor?.()),
      repairPct,
      canDrive: playerRepairTimer <= 0
    });
    if (nowEjected) {
      playerPhysics.ejectedTimer = Math.max(playerPhysics.ejectedTimer, 0.25);
      wasPlayerEjected = true;
    } else if (wasPlayerEjected) {
      wasPlayerEjected = false;
      playerRepairTimer = 0;
      playerPhysics.recoverInPlace();
      prevPlayerDamage = 0;
      playerCar.setWrecked?.(false);
      playerCar.setDamage?.(0);
      hud.showBanner('BACK IN CAR! DRIVE ON!', 1.4);
    }
    // Stagger seated AI driver rig updates across frames + throttle distant bots aggressively
    _aiGirlFrame = (_aiGirlFrame + 1) % 3;
    for (let i = 0; i < aiRacers.length; i++) {
      const ai = aiRacers[i];
      if (!ai.updateGirl) continue;
      ai._girlAccumDt = (ai._girlAccumDt || 0) + dt;
      const distSq = ai.position ? ai.position.distanceToSquared(playerPhysics.position) : 0;
      const isUrgent = ai.destroyed || ai.girl?.isEjected?.() || ai.onFootState;
      const minStep = distSq > 2025 ? 0.22 : distSq > 1225 ? 0.12 : 0;
      if (isUrgent || ((i % 3) === _aiGirlFrame && ai._girlAccumDt >= minStep)) {
        const stepDt = Math.min(0.14, ai._girlAccumDt);
        ai._girlAccumDt = 0;
        ai.updateGirl({ dt: stepDt, mode: 'seated', walkProgress: 1 });
      }
    }

    // Particle FX emitted cleanly from the rear left & rear right tires (or roof scrape splinters/sparks on flip)
    if (Math.abs(telem.flipRoll) > 1.1 && telem.airHeight < 0.15 && telem.speedMs > 4) {
      particles.emitCarImpactFx?.(playerPhysics.position, 4, 6.5, {
        upMin: 1.5,
        upMax: 4.5,
        yOffset: 0.20,
        posJitter: 0.85,
        groundY: Math.max(0.03, playerPhysics.position.y + 0.03),
        baseVelX: -playerPhysics.velocity.x * 0.28,
        baseVelZ: -playerPhysics.velocity.z * 0.28
      }, Boolean(playerCar?.isWoodCar));
    } else if (telem.airHeight < 0.15) {
      const rainAmt = WEATHER_RAIN.value;
      const isRainingNow = rainAmt > 0.14 && !(weatherRain.uniforms?.uUnderwater?.value > 0.5);
      const wantDust = telem.surface === SURFACE.OFFTRACK && telem.speedMs > 3.5;
      const wantDriftSmoke = (telem.slip > (isRainingNow ? 0.10 : 0.16) || _mergedCarInput.handbrake) && telem.speedMs > 5.0;
      const wantWetSpray = isRainingNow && !wantDust && telem.speedMs > 10.5;
      if (wantDust || wantDriftSmoke || wantWetSpray) {
        playerCar.getTireContactPositions(_rearTireContacts, true);
        _tireFxAccum += dt;
        const fx = Math.sin(playerPhysics.yaw);
        const fz = Math.cos(playerPhysics.yaw);
        const rx = fz;
        const rz = -fx;
        if (_tireFxAccum >= 0.022) {
          _tireFxAccum = Math.min(_tireFxAccum - 0.022, 0.022);
          if (wantDust) {
            const spdFrac = THREE.MathUtils.clamp((telem.speedMs - 3.5) / 28.0, 0.15, 1.0);
            const slipBoost = THREE.MathUtils.clamp(telem.slip * 1.4, 0, 0.45);
            const kickBack = -(2.4 + spdFrac * 5.2);
            _dustOptions.scaleEnd = 1.9 + spdFrac * 1.25 + slipBoost * 0.7;
            _dustOptions.upMax = 1.0 + spdFrac * 1.65;
            _dustOptions.opacity = 0.40 + spdFrac * 0.26 + slipBoost * 0.10;
            _dustOptions.maxLife = 0.72 + spdFrac * 0.42;

            _dustHazeOptions.scaleEnd = 2.6 + spdFrac * 1.65;
            _dustHazeOptions.opacity = 0.20 + spdFrac * 0.16;

            for (let i = 0; i < _rearTireContacts.length; i++) {
              const contact = _rearTireContacts[i];
              // Spray outward away from centerline using actual lateral offset of this wheel contact
              const latOffset = (contact.x - playerPhysics.position.x) * rx + (contact.z - playerPhysics.position.z) * rz;
              const sideSign = latOffset >= 0 ? 1 : -1;
              const sideSpray = sideSign * (0.45 + spdFrac * 1.35 + slipBoost * 1.2);
              _dustOptions.floorY = contact.y + 0.16;
              _dustOptions.baseVelX = fx * kickBack + rx * sideSpray;
              _dustOptions.baseVelZ = fz * kickBack + rz * sideSpray;
              const dustCoreHex = Math.random() < 0.5 ? 0xd4ba84 : 0xc6a870;
              particles.emit(contact, dustCoreHex, 1, 1.35 + spdFrac * 1.4, _dustOptions);

              if (spdFrac > 0.32 && (i === 0 || Math.random() < 0.65)) {
                _dustHazeOptions.floorY = contact.y + 0.26;
                _dustHazeOptions.baseVelX = fx * (kickBack * 0.65) + rx * (sideSpray * 0.75);
                _dustHazeOptions.baseVelZ = fz * (kickBack * 0.65) + rz * (sideSpray * 0.75);
                particles.emit(contact, 0xe2cc9c, 1, 1.85 + spdFrac * 1.5, _dustHazeOptions);
              }

              // Fine pebble grit kicked strictly backward behind the tire (no hovering blocks)
              if (telem.speedMs > 9.0 && Math.random() < 0.22 + spdFrac * 0.24) {
                _gravelOptions.upMax = 3.1 + spdFrac * 1.4;
                _gravelOptions.groundY = contact.y + 0.02;
                _gravelOptions.baseVelX = fx * (kickBack * 1.15) + rx * (sideSpray * 0.35);
                _gravelOptions.baseVelZ = fz * (kickBack * 1.15) + rz * (sideSpray * 0.35);
                particles.spawnDebris?.(contact, 1, 1.45, _gravelColors, _gravelOptions);
              }
            }
          } else {
            const kickBack = -Math.min(isRainingNow ? 5.2 : 4.0, telem.speedMs * (isRainingNow ? 0.22 : 0.18));
            _smokeOptions.baseVelX = fx * kickBack;
            _smokeOptions.baseVelZ = fz * kickBack;
            const sprayColor = isRainingNow ? 0xdbeafe : 0xf4f7fb;
            const sprayScale = isRainingNow && !wantDriftSmoke ? 0.55 : 0.75;
            for (let i = 0; i < _rearTireContacts.length; i++) {
              particles.emit(_rearTireContacts[i], sprayColor, 1, sprayScale, _smokeOptions);
            }
          }
        }
        const skidColor = telem.surface === SURFACE.OFFTRACK ? 0x8f754c : 0x353942;
        particles.updateSkidMarks(
          _rearTireContacts,
          (wantDriftSmoke || (wantDust && telem.slip > 0.07)) && Math.abs(telem.flipRoll) < 0.85,
          track,
          skidColor
        );
      } else {
        particles.breakSkidStroke();
      }
    } else {
      particles.breakSkidStroke();
    }
    if (aimHoldActive) {
      const curWeapon = weapons.getLocalWeapon();
      if (playerGirl?.isOnFoot?.() || !curWeapon || curWeapon.ammo <= 0 || weapons._isRacerDowned?.(playerPhysics)) {
        resetWeaponAim();
      } else {
        const aimResult = weapons.updateAim({
          active: true,
          dt,
          playerCar,
          playerPhysics,
          aiCars: aiRacers,
          camera,
          track,
          aimNdcX,
          aimNdcY,
          pointerMoved: aimPointerMoved,
          cycleOffset: aimCycleOffset
        });
        hud.setAimState?.(aimResult);
      }
    }
    if (pendingWeaponFire) {
      pendingWeaponFire = false;
      const fired = weapons.firePlayerWeapon({
        playerCar,
        playerPhysics,
        aiCars: aiRacers,
        lockedTargetId: pendingWeaponTargetId,
        aimDir: hasPendingWeaponAimDir ? pendingWeaponAimDir : null,
        onHitBanner: (msg, dur) => hud.showBanner(msg, dur)
      });
      pendingWeaponTargetId = null;
      hasPendingWeaponAimDir = false;
      if (fired) {
        cameraRig.shake = Math.max(cameraRig.shake, 0.05);
      }
    }
    weapons.update({
      dt,
      playerCar,
      playerPhysics,
      aiCars: aiRacers,
      track,
      trackProgress,
      playerFinished: false,
      onPickupBanner: (msg, dur) => {
        hud.showBanner(msg, dur);
      },
      onHitBanner: (msg, dur) => {
        hud.showBanner(msg, dur);
        cameraRig.shake = Math.max(cameraRig.shake, 0.09);
      },
      onExplosion: (pos, strength = 1.0) => {
        const dist = pos.distanceTo(playerPhysics.position);
        if (dist < 28) {
          const prox = 1 - dist / 28;
          cameraRig.shake = Math.max(cameraRig.shake, prox * 0.14 * strength);
        }
      },
      onWeaponImpact: (info) => {
        triggerWeaponImpactHaptic();
        if (info?.isLocalVictim) {
          audio.playPlayerWeaponHitSfx?.({
            targetId: info.targetId,
            shooterId: info.shooterId,
            weaponId: info.weaponId
          });
        } else {
          audio.playAttackHitSfx?.();
        }
      }
    });
    emitWaterSplash(playerCar, playerPhysics, dt, 0.045);
    for (let i = 0; i < aiRacers.length; i++) {
      const ai = aiRacers[i];
      if (ai && !ai.destroyed && ai.car && ai.physics) emitWaterSplash(ai.car, ai.physics, dt, 0.085);
    }
    particles.update(dt);
    gamepadManager.flushHaptics(dt);

    // Track progress, sectors & lap crossing
    const proj = trackProgress.project(playerPhysics.position, hintIndex);
    hintIndex = proj.index;

    if (trackProgress.isPointToPoint) {
      if (proj.progress >= 0.955 && lastProgress < 0.955) {
        lastLapMs = now - lapStartTime;
        totalRaceTimeMs += lastLapMs;
        if (bestLapMs === 0 || lastLapMs < bestLapMs) bestLapMs = lastLapMs;
        if (config.mode === 'race') {
          lap = config.totalLaps + 1;
          finishRace();
        } else {
          hud.showBanner(`STAGE TIME: ${formatTime(lastLapMs)}`, 2.6);
          lap++;
          lapStartTime = now;
          sectorMask = 0;
          weapons.refreshLootboxesForLap(track, trackProgress);
          const resetPose = trackProgress.getGridPose(0);
          playerPhysics.resetToPose(resetPose.pos, resetPose.yaw);
        }
      }
    } else {
      const deltaP = proj.progress - lastProgress;
      if (deltaP < -0.5) {
        // Crossed start/finish forward!
        if (!crossedStartLine) {
          crossedStartLine = true;
          lapStartTime = now;
          sectorMask = 0;
        } else if (sectorMask === 7) {
          // Completed a full valid lap
          lastLapMs = now - lapStartTime;
          totalRaceTimeMs += lastLapMs;
          if (bestLapMs === 0 || lastLapMs < bestLapMs) {
            bestLapMs = lastLapMs;
            hud.showBanner(`NEW BEST LAP: ${formatTime(bestLapMs)}`, 3.0);
          } else {
            hud.showBanner(`LAP ${lap}: ${formatTime(lastLapMs)}`, 2.5);
          }
          lap++;
          lapStartTime = now;
          sectorMask = 0;
          if (config.mode === 'race' && lap > config.totalLaps) {
            finishRace();
          } else {
            weapons.refreshLootboxesForLap(track, trackProgress);
          }
        }
      }
    }
    lastProgress = proj.progress;

    if (crossedStartLine) {
      if (proj.progress > 0.1 && proj.progress < 0.4) sectorMask |= 1;
      if (proj.progress >= 0.4 && proj.progress < 0.72) sectorMask |= 2;
      if (proj.progress >= 0.72) sectorMask |= 4;
    }

    // Wrong-way check
    const fx = Math.sin(playerPhysics.yaw);
    const fz = Math.cos(playerPhysics.yaw);
    const dotForward = fx * proj.tangent.x + fz * proj.tangent.z;
    const wrongWay = telem.speedMs > 5 && dotForward < -0.35;

    audio.update({
      rpm: telem.rpm,
      throttle: driverInCar && _mergedCarInput.throttle,
      boost: driverInCar && _mergedCarInput.boost,
      slip: telem.slip,
      curbRumble: telem.curbRumble,
      wallImpact: telem.wallImpact,
      speedMs: telem.speedMs,
      airborne: Math.max(telem.airHeight || 0, playerPhysics.airHeight || 0) > 0.14
    });

    const needHumanCam = cameraRig.modeIdx === 3 || Boolean(playerGirl?.isEjected?.());
    cameraRig.update({
      dt,
      carPos: playerPhysics.position,
      airHeight: Math.max(playerPhysics.airHeight, playerPhysics.ejectedTimer > 0 ? 0.45 : 0),
      yaw: playerPhysics.yaw,
      velX: playerPhysics.velocity.x,
      velZ: playerPhysics.velocity.z,
      speedMs: telem.speedMs,
      curbRumble: telem.curbRumble,
      wallImpact: telem.wallImpact,
      resolveCameraPos: track?.resolveCameraPos,
      humanCam: needHumanCam ? playerGirl?.getHumanCameraRig?.() : null
    });

    _rosterAccum += dt;
    let liveRoster = _rosterScratch;
    if (_rosterAccum >= 0.10 || _rosterScratch.length === 0) {
      _rosterAccum = 0;
      liveRoster = buildRosterSnapshot();
      updatePlayerNameTagVisual();
    }

    hud.update({
      dt,
      speedKmh: telem.speedKmh,
      gear: telem.gear,
      rpm: telem.rpm,
      throttle: driverInCar ? (_mergedCarInput.throttleAmount || _mergedCarInput.throttle) : 0,
      brake: driverInCar ? (_mergedCarInput.brakeAmount || _mergedCarInput.brake) : 0,
      surface: telem.surface,
      lap,
      totalLaps: config.totalLaps,
      isRaceMode: config.mode === 'race',
      position: config.mode === 'race' ? computePlayerStanding() : 1,
      totalCars: aiRacers.length + 1,
      currentLapMs: crossedStartLine ? now - lapStartTime : 0,
      bestLapMs,
      sectorMask,
      wrongWay,
      playerPos: playerPhysics.position,
      aiCars: aiRacers,
      fps: currentFps,
      pingMs: isMultiplayerRace ? socketClient.rttMs : null,
      roster: config.mode === 'race' || isMultiplayerRace ? liveRoster : null,
      playerCharacterId: config.characterId,
      weapon: weapons.getLocalWeapon(),
      kills: weapons.getLocalKills(),
      lootboxes: weapons.lootboxes
    });

    if (isMultiplayerRace && socketClient.isConnected) {
      mpStateSendAccum += dt;
      const isIdle = !isFoot && telem.speedMs < 0.25 && !_mergedCarInput.throttle && !_mergedCarInput.brake && !_mergedCarInput.boost;
      const sendInterval = isIdle ? 0.16 : 0.045;
      if (mpStateSendAccum >= sendInterval) {
        mpStateSendAccum = 0;
        sendLocalPlayerStateSnapshot();
      }
      if (socketClient.isHost) {
        mpBotSendAccum += dt;
        if (mpBotSendAccum >= 0.055) {
          mpBotSendAccum = 0;
          sendHostBotStatesSnapshot();
        }
      }
    }
  } else if (state === 'finished') {
    finishElapsed += dt;
    finishBurstTimer += dt;

    // Periodic celebratory 3D confetti & firework bursts around parked car!
    if (finishElapsed < 14 && finishBurstTimer >= 0.55) {
      finishBurstTimer = 0;
      particles.launchCelebration(playerPhysics.position, 32);
      if (Math.random() < 0.55) playerCar.triggerBackfire();
    }
    pendingWeaponFire = false;
    weapons.update({
      dt,
      playerCar,
      playerPhysics,
      playerGirl,
      aiCars: aiRacers,
      track,
      trackProgress,
      playerFinished: true,
      onPickupBanner: (msg, dur) => hud.showBanner(msg, dur),
      onHitBanner: (msg, dur) => {
        hud.showBanner(msg, dur);
        cameraRig.shake = Math.max(cameraRig.shake, 0.08);
      },
      onExplosion: (pos, strength = 1.0) => {
        const dist = pos.distanceTo(playerPhysics.position);
        if (dist < 28) {
          const prox = 1 - dist / 28;
          cameraRig.shake = Math.max(cameraRig.shake, prox * 0.12 * strength);
        }
      }
    });
    particles.update(dt);

    // Keep finished car completely immune to damage or freeze post-finish
    playerPhysics.damage = 0;
    playerPhysics.damageCooldown = 999;
    playerPhysics.frozenTimer = 0;

    // Continue parking AI & player cleanly past the finish line without stacking or running extra laps
    const elapsedRaceMs = now - raceStartTime;
    for (const ai of aiRacers) {
      ai.step(dt, true, config.totalLaps, elapsedRaceMs, aiRacers);
      ai.updateGirl?.({ dt, mode: 'seated', walkProgress: 1 });
    }
    playerGirl?.setState({ dt, mode: 'seated', walkProgress: 1, steerAngle: playerPhysics.steerAngle });
    if (playerFinishParkPos) {
      const dx = playerFinishParkPos.x - playerPhysics.position.x;
      const dz = playerFinishParkPos.z - playerPhysics.position.z;
      const dist = Math.hypot(dx, dz);
      const speedMs = Math.hypot(playerPhysics.velocity.x, playerPhysics.velocity.z);
      let curSpd = 0;
      if (dist > 1.2) {
        const desiredYaw = Math.atan2(dx, dz);
        let yawDiff = desiredYaw - playerPhysics.yaw;
        while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
        while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
        playerPhysics.yaw += THREE.MathUtils.clamp(yawDiff * 4.5 * dt, -2.5 * dt, 2.5 * dt);
        playerPhysics.steerAngle = THREE.MathUtils.clamp(yawDiff, -0.4, 0.4);
        const parkSpd = Math.min(18, dist * 1.4);
        curSpd = THREE.MathUtils.lerp(speedMs, parkSpd, 1 - Math.exp(-5 * dt));
        playerPhysics.position.x += Math.sin(playerPhysics.yaw) * curSpd * dt;
        playerPhysics.position.z += Math.cos(playerPhysics.yaw) * curSpd * dt;
        playerPhysics.velocity.set(Math.sin(playerPhysics.yaw) * curSpd, 0, Math.cos(playerPhysics.yaw) * curSpd);
        const pProj = trackProgress.project(playerPhysics.position, hintIndex);
        const g = track.sampleGround(playerPhysics.position.x, pProj.roadRefY + 3, playerPhysics.position.z);
        if (g && g.y >= pProj.roadRefY - 3) playerPhysics.position.y = g.y;
      } else {
        playerPhysics.velocity.set(0, 0, 0);
        playerPhysics.steerAngle = 0;
      }
      // Always keep solid OBB car-to-car separation against remote players and AI bots after finish
      playerPhysics.separateFromCars?.(aiRacers);
      playerCar.root.position.copy(playerPhysics.position);
      playerCar.root.rotation.set(0, playerPhysics.yaw, 0);
      playerCar.updateVisuals({ dt, speed: curSpd, steerAngle: playerPhysics.steerAngle, pitch: playerPhysics.pitch || 0, roll: playerPhysics.roll || 0, braking: true, track });

      if (finishElapsed > 0.9) {
        cameraRig.updateVictoryOrbit(dt, playerPhysics.position, playerPhysics.yaw, finishElapsed - 0.9);
      } else {
        cameraRig.update({
          dt,
          carPos: playerPhysics.position,
          airHeight: playerPhysics.airHeight,
          yaw: playerPhysics.yaw,
          velX: playerPhysics.velocity.x,
          velZ: playerPhysics.velocity.z,
          speedMs: Math.hypot(playerPhysics.velocity.x, playerPhysics.velocity.z),
          curbRumble: 0,
          wallImpact: 0,
          resolveCameraPos: track?.resolveCameraPos
        });
      }
      const spdMs = Math.hypot(playerPhysics.velocity.x, playerPhysics.velocity.z);
      _rosterAccum += dt;
      let finRoster = _rosterScratch;
      if (_rosterAccum >= 0.12 || _rosterScratch.length === 0) {
        _rosterAccum = 0;
        finRoster = buildRosterSnapshot();
        updatePlayerNameTagVisual();
      }
      hud.update({
        dt,
        speedKmh: Math.round(spdMs * 3.6),
        gear: spdMs > 1 ? 1 : 0,
        rpm: 1100,
        throttle: false,
        brake: true,
        surface: SURFACE.ROAD,
        lap: config.totalLaps,
        totalLaps: config.totalLaps,
        isRaceMode: config.mode === 'race',
        position: computePlayerStanding(),
        totalCars: aiRacers.length + 1,
        currentLapMs: lastLapMs,
        bestLapMs,
        sectorMask: 7,
        wrongWay: false,
        playerPos: playerPhysics.position,
        aiCars: aiRacers,
        fps: currentFps,
        pingMs: isMultiplayerRace ? socketClient.rttMs : null,
        roster: finRoster,
        playerCharacterId: config.characterId,
        weapon: null,
        kills: weapons.getLocalKills(),
        lootboxes: []
      });
    }

    if (isMultiplayerRace && socketClient.isConnected) {
      mpFinishSendAccum += dt;
      if (mpFinishSendAccum >= 0.08) {
        mpFinishSendAccum = 0;
        sendLocalPlayerStateSnapshot();
        if (socketClient.isHost) sendHostBotStatesSnapshot();
      }
    }
  }

  // Keep directional light & sky dome centered smoothly on player
  if (playerPhysics) {
    const p = playerPhysics.position;
    sunLight.position.set(p.x + 55, p.y + 85, p.z + 40);
    sunLight.target.position.copy(p);
    sunLight.target.updateMatrixWorld();
  }
  const pPos = playerPhysics?.position;
  const pVel = playerPhysics?.velocity;
  weatherRain.update(state === 'paused' ? 0 : dt, {
    camera,
    groundY: pPos?.y ?? 0,
    groundX: pPos?.x ?? null,
    groundZ: pPos?.z ?? null,
    carRollPivot: playerCar?.seatParent ?? null,
    carSpeed: pVel ? Math.hypot(pVel.x, pVel.z) : 0,
    carRainPoints: playerCar?.rainSurfacePoints ?? null,
    carRainNormals: playerCar?.rainSurfaceNormals ?? null,
    isRacing: state === 'racing',
    isNight: config.timeOfDay === 'night',
    track
  });
  updateRainAtmosphereMood();
  skyDome.position.copy(camera.position);

  renderer.render(scene, camera);
}

requestAnimationFrame(animate);
init();
