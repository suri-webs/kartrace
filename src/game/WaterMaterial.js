import * as THREE from 'three';
import { WEATHER_RAIN } from './WeatherRain.js';

// Shared clock & night uniforms: every water material in every loaded map reads these directly.
export const WATER_TIME = { value: 0 };
export const WATER_NIGHT = { value: 0 };

export function setWaterNightMode(isNight) {
  WATER_NIGHT.value = isNight ? 1.0 : 0.0;
}

let _sharedNoiseTex = null;
export function getSharedNoiseTexture() {
  if (_sharedNoiseTex) return _sharedNoiseTex;
  const W = 256;
  const raw = new Uint8Array(W * W);
  let seed = 424242;
  for (let i = 0; i < raw.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    raw[i] = (seed >>> 24) & 255;
  }
  const rgba = new Uint8Array(W * W * 4);
  for (let y = 0; y < W; y++) {
    const y2 = (y + 239) & 255;
    for (let x = 0; x < W; x++) {
      const x2 = (x + 37) & 255;
      const idx = (y * W + x) * 4;
      rgba[idx] = raw[y * W + x];
      rgba[idx + 1] = raw[y2 * W + x2];
      rgba[idx + 2] = raw[((y + 113) & 255) * W + ((x + 179) & 255)];
      rgba[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(rgba, W, W, THREE.RGBAFormat);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  _sharedNoiseTex = tex;
  return tex;
}

const _sunDir = new THREE.Vector3(0.45, 0.8, 0.35).normalize();

/**
 * Physically Based Sea Water Material featuring:
 * - Multi-directional Gerstner swells with exact 2x2 horizontal Jacobian determinant wave-crest foam
 * - Load-time 2D seabed depth map sampling for real Beer-Lambert optical absorption & shoreline surf foam
 * - Cook-Torrance GGX microfacet specular + Schlick Fresnel sky reflections + raindrop ripple dimples
 * - Authentic underwater Snell's Window sky transmittance & refracted caustics
 * - Vertical rushing waterfall curtain shader for cliffs/cascades
 */
export function createWaterMaterial(
  srcMat,
  { opacity = 0.8, shallow = 0x5fd8dc, deep = 0x1f8fb8, rippleScale = 0.34, depthMap = null, depthBounds = null } = {}
) {
  const map = srcMat?.map || null;
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uTime: WATER_TIME,
      uNight: WATER_NIGHT,
      uRain: WEATHER_RAIN,
      uNoiseTex: { value: getSharedNoiseTexture() },
      uMap: { value: map },
      uHasMap: { value: map ? 1.0 : 0.0 },
      uDepthMap: { value: depthMap },
      uHasDepthMap: { value: depthMap ? 1.0 : 0.0 },
      uDepthBounds: { value: depthBounds || new THREE.Vector4(-200, -200, 0.0025, 0.0025) },
      uShallow: { value: new THREE.Color(shallow) },
      uDeep: { value: new THREE.Color(deep) },
      uSunDir: { value: _sunDir },
      uOpacity: { value: opacity },
      uScale: { value: rippleScale }
    }
  ]);
  // THREE.UniformsUtils.merge clones uniform objects; re-point shared live references
  uniforms.uTime = WATER_TIME;
  uniforms.uNight = WATER_NIGHT;
  uniforms.uRain = WEATHER_RAIN;
  uniforms.uSunDir.value = _sunDir;

  const mat = new THREE.ShaderMaterial({
    uniforms,
    fog: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uRain;
      uniform float uScale;
      uniform sampler2D uDepthMap;
      uniform float uHasDepthMap;
      uniform vec4 uDepthBounds;
      varying vec3 vWorld;
      varying vec3 vWorldNormal;
      varying vec2 vUv;
      #include <fog_pars_vertex>
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vec3 wn = normalize(mat3(modelMatrix) * normal);

        // Real 3D Gerstner vertical swell bounce (4 wave trains matching fragment Jacobian cleanly)
        if (abs(wn.y) > 0.55) {
          vec2 p = wp.xz * max(0.16, uScale * 1.15);
          float wb = 1.0 + uRain * 0.45;
          float shoreDamp = 1.0;
          if (uHasDepthMap > 0.5) {
            vec2 dUv = (wp.xz - uDepthBounds.xy) * uDepthBounds.zw;
            if (dUv.x >= 0.0 && dUv.x <= 1.0 && dUv.y >= 0.0 && dUv.y <= 1.0) {
              vec4 ds = texture2D(uDepthMap, dUv);
              float minEdge = min(ds.r * 16.0, ds.b * 18.0);
              shoreDamp = smoothstep(0.02, 0.45, minEdge);
            }
          }
          float ph0 = dot(vec2(0.848, 0.530), p) * 0.52 - 1.55 * uTime;
          float ph1 = dot(vec2(-0.588, 0.809), p) * 0.88 - 2.10 * uTime;
          float ph2 = dot(vec2(0.326, -0.945), p) * 1.56 - 2.85 * uTime;
          float ph3 = dot(vec2(-0.927, -0.375), p) * 2.65 - 3.75 * uTime;
          wp.y += (0.21 * sin(ph0) + 0.14 * sin(ph1) + 0.075 * sin(ph2) + 0.042 * sin(ph3)) * wb * shoreDamp;
        }

        vWorld = wp.xyz;
        vWorldNormal = wn;
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNight;
      uniform float uRain;
      uniform sampler2D uNoiseTex;
      uniform sampler2D uMap;
      uniform float uHasMap;
      uniform sampler2D uDepthMap;
      uniform float uHasDepthMap;
      uniform vec4 uDepthBounds;
      uniform vec3 uShallow;
      uniform vec3 uDeep;
      uniform vec3 uSunDir;
      uniform float uOpacity;
      uniform float uScale;
      varying vec3 vWorld;
      varying vec3 vWorldNormal;
      varying vec2 vUv;
      #include <fog_pars_fragment>

      const float PI = 3.14159265359;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return texture2D(uNoiseTex, (i + u + 0.5) / 256.0).r;
      }

      // Multi-directional Gerstner swell solver: returns vec4(gradX, gradZ, heightNorm, jacobianDet)
      vec4 evalGerstnerJacobian(vec2 xz, float t, bool farLod, float windBoost) {
        float dHx = 0.0;
        float dHz = 0.0;
        float hSum = 0.0;
        float jXX = 1.0;
        float jZZ = 1.0;
        float jXZ = 0.0;

        // 4 non-collinear ocean wave trains matching vertex 3D bounce
        vec2 dirs[4];
        dirs[0] = vec2(0.848, 0.530);
        dirs[1] = vec2(-0.588, 0.809);
        dirs[2] = vec2(0.326, -0.945);
        dirs[3] = vec2(-0.927, -0.375);

        float freqs[4];
        freqs[0] = 0.52;
        freqs[1] = 0.88;
        freqs[2] = 1.56;
        freqs[3] = 2.65;

        float amps[4];
        amps[0] = 0.21 * windBoost;
        amps[1] = 0.14 * windBoost;
        amps[2] = 0.075 * windBoost;
        amps[3] = 0.042 * windBoost;

        float speeds[4];
        speeds[0] = 1.55;
        speeds[1] = 2.10;
        speeds[2] = 2.85;
        speeds[3] = 3.75;

        float steep[4];
        steep[0] = 0.64;
        steep[1] = 0.58;
        steep[2] = 0.50;
        steep[3] = 0.40;

        int waveCount = farLod ? 2 : 4;
        for (int i = 0; i < 4; i++) {
          if (i >= waveCount) break;
          vec2 D = dirs[i];
          float k = freqs[i];
          float A = amps[i];
          float ph = dot(D, xz) * k - speeds[i] * t;
          float c = cos(ph);
          float s = sin(ph);
          float QkA = steep[i];

          dHx += D.x * (k * A * c);
          dHz += D.y * (k * A * c);
          hSum += A * s;

          jXX -= QkA * D.x * D.x * s;
          jZZ -= QkA * D.y * D.y * s;
          jXZ -= QkA * D.x * D.y * s;
        }

        float detJ = jXX * jZZ - jXZ * jXZ;
        return vec4(dHx, dHz, hSum, detJ);
      }

      const mat2 ROT1 = mat2(0.80, -0.60, 0.60, 0.80);

      float causticPattern(vec2 p, float t) {
        vec2 a = p + vec2(t * 0.16, -t * 0.11);
        vec2 b = ROT1 * (p * 1.32) + vec2(-t * 0.14, t * 0.18);
        float n1 = abs(vnoise(a) - 0.5);
        float n2 = abs(vnoise(b) - 0.5);
        float web = 1.0 - smoothstep(0.0, 0.22, n1 + n2);
        return web * web;
      }

      // Cook-Torrance GGX PBR Microfacet Specular Terms
      float DistributionGGX(float NdotH, float roughness) {
        float a = roughness * roughness;
        float a2 = a * a;
        float denom = (NdotH * NdotH) * (a2 - 1.0) + 1.0;
        return a2 / max(PI * denom * denom, 0.0001);
      }

      float GeometrySchlickGGX(float NdotV, float roughness) {
        float r = roughness + 1.0;
        float k = (r * r) * 0.125;
        return NdotV / max(NdotV * (1.0 - k) + k, 0.0001);
      }

      void main() {
        float t = uTime;
        vec3 sun = normalize(uSunDir);
        vec3 geomN = normalize(vWorldNormal);
        float isVertical = 1.0 - smoothstep(0.32, 0.68, abs(geomN.y));

        // 1. Silky multi-layer rushing waterfall shader (vertical faces)
        if (isVertical > 0.60) {
          float fallU = (vWorld.x * 0.72 + vWorld.z * 0.72);
          float fallY = vWorld.y;

          float c1 = vnoise(vec2(fallU * 1.9, fallY * 0.14 + t * 1.65));
          float c2 = vnoise(vec2(fallU * 4.2 + 7.3, fallY * 0.24 + t * 2.55));
          float c3 = vnoise(vec2(fallU * 9.5 - 4.1, fallY * 0.42 + t * 3.85));

          float silk = c1 * 0.42 + c2 * 0.36 + c3 * 0.22;
          float threadFoam = smoothstep(0.50, 0.80, silk);
          float fineSpray = smoothstep(0.68, 0.90, c3 * 0.6 + c2 * 0.4);

          float baseMist = 1.0 - smoothstep(20.9, 27.5, fallY);
          float mistNoise = vnoise(vec2(fallU * 0.9 + t * 0.22, fallY * 0.35 + t * 0.85));
          float plungeFoam = baseMist * (0.55 + 0.45 * mistNoise);

          vec3 coreWater = mix(uDeep * 0.85, uShallow * 0.95, 0.35 + 0.45 * silk);
          vec3 nightCore = mix(vec3(0.02, 0.14, 0.28), vec3(0.14, 0.56, 0.78), 0.35 + 0.45 * silk);
          coreWater = mix(coreWater, nightCore, uNight);
          vec3 aeratedWhite = mix(vec3(0.92, 0.98, 1.0), vec3(0.76, 0.95, 1.0), uNight);
          vec3 wfCol = mix(coreWater, aeratedWhite, clamp(threadFoam * 0.72 + fineSpray * 0.35 + plungeFoam * 0.75, 0.0, 1.0));

          float wfAlpha = clamp(mix(0.46, 0.92, threadFoam * 0.68 + plungeFoam * 0.55) * uOpacity / 0.8, 0.32, 0.94);
          gl_FragColor = vec4(wfCol, wfAlpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
          return;
        }

        // 2. Horizontal Sea / Ocean / Lagoon PBR Water
        vec3 toCam = cameraPosition - vWorld;
        float viewDist = length(toCam);
        vec3 V = toCam / max(viewDist, 0.001);
        bool underwater = cameraPosition.y < vWorld.y - 0.04;
        bool farLod = viewDist > 46.0;

        vec2 p = vWorld.xz * max(0.16, uScale * 1.15);
        float windBoost = 1.0 + uRain * 0.45;
        vec4 gerstner = evalGerstnerJacobian(p, t, farLod, windBoost);

        float gradX = gerstner.x;
        float gradZ = gerstner.y;
        float waveHeight = gerstner.z;
        float detJ = gerstner.w;

        // Fast analytical capillary micro-ripples (ZERO per-pixel hash overhead!)
        if (!farLod) {
          float cPh1 = dot(vec2(0.74, 0.67), p) * 6.6 - t * 3.1;
          float cPh2 = dot(vec2(-0.62, 0.78), p) * 11.2 - t * 4.3;
          float c1 = cos(cPh1) * (0.20 + uRain * 0.11);
          float c2 = cos(cPh2) * (0.16 + uRain * 0.10);
          gradX += 0.74 * c1 - 0.62 * c2;
          gradZ += 0.67 * c1 + 0.78 * c2;

          // Concentric expanding raindrop surface rings when raining
          if (uRain > 0.02 && viewDist < 32.0) {
            vec2 rCell = floor(vWorld.xz * 1.35);
            vec2 rFrac = fract(vWorld.xz * 1.35);
            float rSeed = hash21(rCell);
            float rAge = fract(t * 2.1 + rSeed * 7.1);
            vec2 center = vec2(0.25 + 0.5 * hash21(rCell + 3.1), 0.25 + 0.5 * hash21(rCell + 9.7));
            vec2 dVec = rFrac - center;
            float rDist = length(dVec);
            float ringRad = rAge * 0.45;
            float ringBand = exp(-pow((rDist - ringRad) * 18.0, 2.0)) * (1.0 - rAge);
            float ringWave = sin((rDist - ringRad) * 42.0) * ringBand * uRain * (1.0 - smoothstep(18.0, 42.0, viewDist));
            vec2 rDir = dVec / max(rDist, 0.01);
            gradX += rDir.x * ringWave * 0.35;
            gradZ += rDir.y * ringWave * 0.35;
          }
        }

        vec3 n = normalize(vec3(-gradX * mix(1.0, 1.35, uNight), 1.0, -gradZ * mix(1.0, 1.35, uNight)));

        // Sample true 2D water depth (R) + exact Chamfer shoreline/corner distance (B)
        float waterDepth = 8.0;
        float cornerDist = 8.0;
        if (uHasDepthMap > 0.5) {
          vec2 dUv = (vWorld.xz - uDepthBounds.xy) * uDepthBounds.zw;
          if (dUv.x >= 0.0 && dUv.x <= 1.0 && dUv.y >= 0.0 && dUv.y <= 1.0) {
            vec4 dSample = texture2D(uDepthMap, dUv);
            waterDepth = dSample.r * 16.0;
            cornerDist = dSample.b * 18.0;
            // Fuse bathymetry depth with corner distance so steep cliffs/curbs still create luminous depth transition
            waterDepth = min(waterDepth, cornerDist * 1.15 + 0.04);
          }
        } else {
          float macroD = vnoise(vWorld.xz * 0.015 + vec2(1.7, -2.3));
          waterDepth = mix(0.8, 12.0, macroD);
          cornerDist = waterDepth * 0.9;
        }

        // Dynamic wave-oscillating depth so lapping waves reveal/cover glowing shallow edges
        float dynamicDepth = max(0.02, waterDepth - waveHeight * 0.55);
        float dynamicCorner = max(0.0, cornerDist - waveHeight * 0.70);

        // Beer-Lambert exponential optical absorption: red attenuates fast, turquoise-cyan persists through mid-depths, deep turns abyssal blue
        vec3 sigma = mix(vec3(0.56, 0.145, 0.048), vec3(0.66, 0.21, 0.095), uNight * 0.55 + uRain * 0.45);
        vec3 transmittance = exp(-sigma * dynamicDepth);

        // Refracted shallow seabed + rich shallow-to-deep volumetric depth absorption (clear in both Day & Night!)
        vec3 seabedCol = mix(vec3(0.86, 0.78, 0.58), vec3(0.16, 0.26, 0.34), uNight);
        vec3 scatterShallow = mix(uShallow * 1.04, vec3(0.036, 0.175, 0.275), uNight);
        vec3 deepWater = mix(uDeep * 0.56, vec3(0.005, 0.022, 0.070), uNight);
        float deepWeight = 1.0 - exp(-dynamicDepth * 0.32);
        vec3 volumeColor = mix(scatterShallow, deepWater, deepWeight);
        vec3 waterBody = mix(volumeColor, seabedCol * transmittance + scatterShallow * (1.0 - transmittance.g) * 0.65, exp(-dynamicDepth * 0.62));

        // Subsurface wave-crest forward scattering (luminous bouncy teal/cyan through thin wave tops)
        float crestHeight = clamp(waveHeight * 2.4 + 0.40, 0.0, 1.0);
        float sss = pow(max(0.0, dot(V, -sun + n * 0.55)), 2.6) * crestHeight * mix(1.0, 0.42, uNight) * (1.0 - uRain * 0.55);
        waterBody += mix(vec3(0.08, 0.62, 0.66), vec3(0.05, 0.34, 0.48), uNight) * sss * 0.52;

        // Animated caustics visible only in near shallow/mid water & underwater (skips distant ocean!)
        float caust = (!farLod && viewDist < 38.0 && (underwater || dynamicDepth < 3.8))
          ? causticPattern(vWorld.xz * 0.28, t)
          : 0.0;
        float caustDepthMask = clamp(exp(-dynamicDepth * 0.24), 0.14, 1.0);
        vec3 caustCol = mix(vec3(0.32, 0.92, 0.98), vec3(0.12, 0.42, 0.62), uNight);
        waterBody += caustCol * caust * (underwater ? 0.40 : mix(0.32, 0.24, uNight) * caustDepthMask * (1.0 - uRain * 0.50));

        if (uHasMap > 0.5) {
          vec2 uvFlow = vUv * 3.0 + vec2(t * 0.014, t * 0.009);
          vec3 tex = texture2D(uMap, uvFlow).rgb;
          waterBody = mix(waterBody, waterBody * (0.76 + tex * 0.40), 0.12);
        }

        if (underwater) {
          // Organic liquid underside refraction & smooth Snell's Window gradient (zero checkerboard/polka-dot grids!)
          float distFade = 1.0 - smoothstep(18.0, 56.0, viewDist);
          float uwN1 = vnoise(vWorld.xz * 0.32 + vec2(t * 0.16, -t * 0.11));
          float uwN2 = vnoise(vWorld.xz * 0.88 - vec2(t * 0.24, t * 0.18));
          float uwFlow = mix(0.5, uwN1 * 0.62 + uwN2 * 0.38, 0.35 + 0.65 * distFade);

          vec3 nDown = normalize(vec3(-n.x * 0.18 * distFade, -abs(n.y), -n.z * 0.18 * distFade));
          float ndotv = clamp(dot(nDown, V) + (uwFlow - 0.5) * 0.15, 0.0, 1.0);
          float snellWindow = smoothstep(0.06, 0.84, ndotv);

          vec3 daySkyWin = mix(vec3(0.32, 0.74, 0.88), vec3(0.72, 0.92, 0.98), pow(snellWindow, 1.35));
          daySkyWin = mix(daySkyWin, vec3(0.24, 0.42, 0.52), uRain * 0.55);
          vec3 nightSkyWin = mix(vec3(0.03, 0.11, 0.21), vec3(0.11, 0.26, 0.42), pow(snellWindow, 1.35));
          vec3 skyOverhead = mix(daySkyWin, nightSkyWin, uNight);

          vec3 dayTir = mix(uDeep * 0.72, uShallow * 0.86, 0.24 + 0.40 * uwFlow + 0.18 * crestHeight);
          vec3 nightTir = mix(vec3(0.008, 0.042, 0.105), vec3(0.025, 0.135, 0.230), 0.25 + 0.45 * uwFlow + 0.15 * crestHeight);
          vec3 tirTeal = mix(dayTir, nightTir, uNight);

          vec3 col = mix(tirTeal, skyOverhead, snellWindow * 0.82);

          // Soft organic surface ripple shimmer & caustics along overhead swells
          float rippleGlint = smoothstep(0.58, 0.94, uwFlow) * (0.14 + 0.12 * snellWindow) * distFade;
          col += mix(vec3(0.45, 0.92, 0.98), vec3(0.16, 0.42, 0.64), uNight) * rippleGlint;
          col += mix(vec3(0.42, 0.90, 0.96), vec3(0.14, 0.42, 0.62), uNight) * caust * (0.14 + 0.22 * snellWindow);

          vec3 lightOverhead = normalize(mix(sun, vec3(0.28, 0.34, -0.88), uNight));
          float sunAlign = max(dot(normalize(-V + nDown * 0.22), normalize(vec3(lightOverhead.x, -abs(lightOverhead.y), lightOverhead.z))), 0.0);
          col += mix(vec3(0.95, 0.98, 0.90), vec3(0.58, 0.78, 1.0), uNight) * pow(sunAlign, 12.0) * 0.32 * (1.0 - uRain * 0.72);

          float a = clamp(mix(0.68, 0.34, snellWindow) * uOpacity / 0.8, 0.26, 0.74);
          gl_FragColor = vec4(col, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
          return;
        }

        // Jacobian Wave-Crest Whitecap Foam + Rich Corner / Shoreline Surf Foam
        float jacobianFold = smoothstep(0.72, 0.12, detJ);
        float foamNoise1 = vnoise(vWorld.xz * 0.92 + vec2(t * 0.18, -t * 0.14));
        float foamNoise2 = farLod ? 0.5 : vnoise(vWorld.xz * 3.1 - vec2(t * 0.28, t * 0.20));
        float cellularFoam = clamp(foamNoise1 * 0.58 + foamNoise2 * 0.52, 0.0, 1.0);
        float crestFoam = smoothstep(0.42, 0.84, jacobianFold * 0.88 + cellularFoam * 0.44) * jacobianFold;

        // Innermost lacy foam hugging every road border, rock, cliff, pier, and island corner (0..1.25m)
        float innerRim = 1.0 - smoothstep(0.0, 1.25, dynamicCorner + (foamNoise1 - 0.5) * 0.42);
        float cornerLace = smoothstep(0.28, 0.72, innerRim * 0.85 + cellularFoam * 0.46) * innerRim;
        // Broken lacy surf wisps feathering into shallow water (eliminates solid 2nd white stripe look!)
        float surfBand = 1.0 - smoothstep(0.18, 2.35, dynamicCorner);
        float surfPulse = 0.5 + 0.5 * sin(dynamicCorner * 5.2 - t * 3.4 + foamNoise1 * 4.4);
        float surfRings = surfBand * smoothstep(0.56, 0.90, surfPulse * 0.56 + cellularFoam * 0.56);
        float cornerFoam = clamp(cornerLace * 1.05 + surfRings * 0.72, 0.0, 0.96);

        float distFoamFade = 1.0 - smoothstep(140.0, 420.0, viewDist);
        float totalFoam = clamp((crestFoam * 0.92 + cornerFoam) * distFoamFade, 0.0, 1.0);

        // Physically Based Rendering (Cook-Torrance GGX Specular + Schlick Fresnel F0=0.0204)
        vec3 activeLightDir = normalize(mix(sun, vec3(0.28, 0.34, -0.88), uNight));
        vec3 H = normalize(V + activeLightDir);
        float NdotV = max(dot(n, V), 0.001);
        float NdotL = max(dot(n, activeLightDir), 0.0);
        float NdotH = max(dot(n, H), 0.0);
        float VdotH = max(dot(V, H), 0.0);

        float baseRoughness = mix(0.045, 0.15, uRain) + clamp(1.0 - detJ, 0.0, 0.25) * 0.16;
        float roughness = mix(baseRoughness, 0.58, totalFoam);

        float F0 = 0.0204;
        float fresnel = F0 + (1.0 - F0) * pow(1.0 - NdotV, 5.0);
        // Attenuate grazing reflection right at shallow corners so depth absorption shows cleanly
        float cornerVis = smoothstep(0.2, 2.2, dynamicCorner);
        float fresnelView = mix(fresnel, 0.04 + 0.62 * pow(1.0 - NdotV, 4.2), 0.34) * mix(0.55, 1.0, cornerVis);

        float D = DistributionGGX(NdotH, roughness);
        float G = GeometrySchlickGGX(NdotV, roughness) * GeometrySchlickGGX(NdotL + 0.15, roughness);
        float F_spec = F0 + (1.0 - F0) * pow(1.0 - VdotH, 5.0);
        float specularBRDF = (D * G * F_spec) / max(4.0 * NdotV * (NdotL + 0.15), 0.001);

        vec3 R = reflect(-V, n);
        float skyUp = clamp(R.y, 0.0, 1.0);
        vec3 dayHorizon = mix(vec3(0.42, 0.68, 0.88), vec3(0.32, 0.38, 0.45), uRain * 0.72);
        vec3 dayZenith = mix(vec3(0.11, 0.35, 0.74), vec3(0.16, 0.22, 0.30), uRain * 0.72);
        vec3 nightHorizon = vec3(0.04, 0.11, 0.24);
        vec3 nightZenith = vec3(0.008, 0.028, 0.095);
        vec3 skyRefl = mix(
          mix(dayHorizon, dayZenith, pow(skyUp, 0.72)),
          mix(nightHorizon, nightZenith, pow(skyUp, 0.72)),
          uNight
        );

        vec3 lightCol = mix(vec3(1.0, 0.96, 0.88) * mix(2.2, 0.55, uRain), vec3(0.68, 0.82, 1.0) * 1.45, uNight);
        vec3 foamAlbedo = mix(vec3(0.94, 0.98, 1.0) * mix(1.0, 0.76, uRain), vec3(0.60, 0.78, 0.92), uNight);

        vec3 pbrWater = mix(waterBody, skyRefl, fresnelView * (1.0 - totalFoam * 0.75));
        pbrWater += lightCol * specularBRDF * NdotL * (1.0 - totalFoam * 0.65);

        // Subtle night sky wave facet sheen so deep ocean waves catch moonlight across horizon
        if (uNight > 0.01) {
          float slopeAmt = clamp(length(n.xz) * 1.9, 0.0, 1.0);
          float skySheen = pow(max(dot(R, normalize(vec3(0.0, 0.78, 0.25))), 0.0), 10.0) * slopeAmt;
          pbrWater += vec3(0.24, 0.44, 0.70) * skySheen * 0.34 * uNight;
        }

        // Composite frothy Jacobian crest & corner surf foam on top
        vec3 col = mix(pbrWater, foamAlbedo, totalFoam * 0.92);

        // Feather shallow edge smoothly directly from seabed depth so no hard step or 2-layer band appears
        float edgeFeather = smoothstep(0.01, 0.34, waterDepth + cornerLace * 0.16);
        float depthAlpha = mix(0.10, 0.94, 1.0 - exp(-dynamicDepth * 0.52));
        float a = (depthAlpha + fresnelView * 0.22 + totalFoam * 0.52) * edgeFeather;
        a = clamp(a * uOpacity / 0.8, 0.0, 0.97);

        gl_FragColor = vec4(col, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }
    `
  });
  mat._isWater = true;
  return mat;
}

export function updateWaterClock(seconds) {
  WATER_TIME.value = seconds;
}

/**
 * Lightweight 1-draw-call GPU 3D sea spray droplets & waterfall mist particle system
 * anchored along shoreline corners, rock clusters, and waterfall plunges.
 */
export function createWaterSpraySystem(seeds = []) {
  if (!Array.isArray(seeds) || !seeds.length) return null;
  const count = seeds.length;
  const pos = new Float32Array(count * 3);
  const meta = new Float32Array(count * 4); // [speed, phase, worldSize, isMist]
  for (let i = 0; i < count; i++) {
    const s = seeds[i];
    pos[i * 3] = s.x;
    pos[i * 3 + 1] = s.y;
    pos[i * 3 + 2] = s.z;
    meta[i * 4] = s.isMist ? (0.35 + Math.random() * 0.30) : (0.55 + Math.random() * 0.45);
    meta[i * 4 + 1] = Math.random();
    meta[i * 4 + 2] = s.size || (s.isMist ? 3.2 : 0.72);
    meta[i * 4 + 3] = s.isMist ? 1.0 : 0.0;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aMeta', new THREE.BufferAttribute(meta, 4));
  geo.computeBoundingSphere();

  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uTime: WATER_TIME,
      uNight: WATER_NIGHT,
      uRain: WEATHER_RAIN
    }
  ]);
  uniforms.uTime = WATER_TIME;
  uniforms.uNight = WATER_NIGHT;
  uniforms.uRain = WEATHER_RAIN;

  const mat = new THREE.ShaderMaterial({
    uniforms,
    fog: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    vertexShader: /* glsl */ `
      attribute vec4 aMeta;
      uniform float uTime;
      varying float vLife;
      varying float vIsMist;
      varying float vPhase;
      #include <fog_pars_vertex>
      void main() {
        float life = fract(uTime * aMeta.x + aMeta.y);
        vLife = life;
        vIsMist = aMeta.w;
        vPhase = aMeta.y;

        vec3 p = position;
        float lift = aMeta.w > 0.5 ? (life * 2.4) : (sin(life * 3.14159265) * 0.32);
        float drift = (fract(aMeta.y * 19.7) - 0.5) * 0.65 * life;
        p.x += drift;
        p.y += lift;
        p.z += (fract(aMeta.y * 37.3) - 0.5) * 0.65 * life;

        vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
        float distFade = 1.0 - smoothstep(140.0, 280.0, -mvPosition.z);
        float sz = aMeta.z * (aMeta.w > 0.5 ? (0.65 + life * 0.85) : (0.7 + 0.5 * sin(life * 3.14159265)));
        gl_PointSize = clamp(sz * (340.0 / max(1.0, -mvPosition.z)) * distFade, 1.0, 44.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uNight;
      uniform float uRain;
      varying float vLife;
      varying float vIsMist;
      varying float vPhase;
      #include <fog_pars_fragment>
      void main() {
        vec2 uv = gl_PointCoord - 0.5;
        float d = length(uv);
        if (d > 0.5) discard;

        float fade = sin(vLife * 3.14159265);
        float a;
        if (vIsMist > 0.5) {
          // Billowing soft white waterfall & whale plunge spray cloud
          float puff = smoothstep(0.5, 0.08, d);
          a = puff * puff * fade * mix(0.32, 0.16, uNight);
        } else {
          // Clustered 3D sparkling shoreline water spray droplets
          vec2 c1 = uv - vec2(0.14 * cos(vPhase * 12.0), 0.14 * sin(vPhase * 12.0));
          vec2 c2 = uv + vec2(0.15 * sin(vPhase * 23.0), -0.13 * cos(vPhase * 23.0));
          float d1 = smoothstep(0.16, 0.03, length(c1));
          float d2 = smoothstep(0.15, 0.03, length(c2));
          float d0 = smoothstep(0.22, 0.04, d);
          a = clamp(d0 * 0.45 + d1 * 0.65 + d2 * 0.65, 0.0, 1.0) * fade * mix(0.62, 0.34, uNight) * (1.0 - uRain * 0.35);
        }
        if (a <= 0.01) discard;
        vec3 col = mix(vec3(0.92, 0.98, 1.0), vec3(0.45, 0.68, 0.88), uNight);
        gl_FragColor = vec4(col, a);
        #include <fog_fragment>
      }
    `
  });

  const pts = new THREE.Points(geo, mat);
  pts.renderOrder = 3;
  pts.frustumCulled = false;
  return pts;
}
