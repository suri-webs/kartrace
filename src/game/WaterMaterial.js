import * as THREE from 'three';

// Shared clock & night uniforms: every water material in every loaded map reads these directly.
export const WATER_TIME = { value: 0 };
export const WATER_NIGHT = { value: 0 };

export function setWaterNightMode(isNight) {
  WATER_NIGHT.value = isNight ? 1.0 : 0.0;
}

const _sunDir = new THREE.Vector3(0.45, 0.8, 0.35).normalize();

/**
 * Realistic, fast animated water shader supporting:
 * - Multi-directional rotated ocean swells & fine ripples (zero polka-dot/grid artifacts)
 * - Above-water: Schlick Fresnel sky gradient reflection, sun glints, organic caustics, gentle foam
 * - Underwater (camera below surface): authentic Snell's Window sky transmittance + TIR teal sheen + refracted sun glow
 * - Vertical surfaces (waterfalls like Coastal HD hd_pb01): flowing downward foamy streaks
 */
export function createWaterMaterial(srcMat, { opacity = 0.8, shallow = 0x5fd8dc, deep = 0x1f8fb8, rippleScale = 0.34 } = {}) {
  const map = srcMat?.map || null;
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uTime: WATER_TIME,
      uNight: WATER_NIGHT,
      uMap: { value: map },
      uHasMap: { value: map ? 1.0 : 0.0 },
      uShallow: { value: new THREE.Color(shallow) },
      uDeep: { value: new THREE.Color(deep) },
      uSunDir: { value: _sunDir },
      uOpacity: { value: opacity },
      uScale: { value: rippleScale }
    }
  ]);
  // THREE.UniformsUtils.merge clones values; re-point shared ones
  uniforms.uTime = WATER_TIME;
  uniforms.uNight = WATER_NIGHT;
  uniforms.uSunDir.value = _sunDir;

  const mat = new THREE.ShaderMaterial({
    uniforms,
    fog: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vWorldNormal;
      varying vec2 vUv;
      #include <fog_pars_vertex>
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNight;
      uniform sampler2D uMap;
      uniform float uHasMap;
      uniform vec3 uShallow;
      uniform vec3 uDeep;
      uniform vec3 uSunDir;
      uniform float uOpacity;
      uniform float uScale;
      varying vec3 vWorld;
      varying vec3 vWorldNormal;
      varying vec2 vUv;
      #include <fog_pars_fragment>

      // Fast 2D hash & smooth value noise (no checkerboard/egg-carton grid)
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      // 4 rotated non-collinear wave octaves produce organic wind-swept ocean swells
      const mat2 ROT1 = mat2(0.80, -0.60, 0.60, 0.80);
      const mat2 ROT2 = mat2(-0.48, -0.88, 0.88, -0.48);

      float waterHeight(vec2 p, float t, bool farLod) {
        float h = 0.0;
        vec2 p1 = p * 0.42 + vec2(t * 0.14, t * 0.09);
        h += 0.52 * vnoise(p1);
        vec2 p2 = ROT1 * (p * 0.86) + vec2(-t * 0.18, t * 0.13);
        h += 0.28 * vnoise(p2);
        vec2 p3 = ROT2 * (p * 1.78) + vec2(t * 0.26, -t * 0.17);
        h += 0.14 * vnoise(p3);
        if (!farLod) {
          vec2 p4 = ROT1 * (p * 3.45) + vec2(-t * 0.31, -t * 0.22);
          h += 0.06 * vnoise(p4);
        }
        return h;
      }

      float causticPattern(vec2 p, float t) {
        vec2 a = p + vec2(t * 0.16, -t * 0.11);
        vec2 b = ROT1 * (p * 1.32) + vec2(-t * 0.14, t * 0.18);
        float n1 = abs(vnoise(a) - 0.5);
        float n2 = abs(vnoise(b) - 0.5);
        float web = 1.0 - smoothstep(0.0, 0.22, n1 + n2);
        return web * web;
      }

      void main() {
        float t = uTime;
        vec3 sun = normalize(uSunDir);
        vec3 geomN = normalize(vWorldNormal);
        float isVertical = 1.0 - smoothstep(0.32, 0.68, abs(geomN.y));

        // 1. Silky multi-layer rushing waterfall shader (for vertical sheets like Coastal HD hd_pb01 / hd_pb_1)
        if (isVertical > 0.60) {
          float fallU = (vWorld.x * 0.72 + vWorld.z * 0.72);
          float fallY = vWorld.y;

          // Two parallax downward-falling vertical water curtain layers (high X frequency = crisp streaks, NOT blobs!)
          float c1 = vnoise(vec2(fallU * 1.9, fallY * 0.14 + t * 1.65));
          float c2 = vnoise(vec2(fallU * 4.2 + 7.3, fallY * 0.24 + t * 2.55));
          float c3 = vnoise(vec2(fallU * 9.5 - 4.1, fallY * 0.42 + t * 3.85));

          // Fine sparkling vertical spray threads
          float silk = c1 * 0.42 + c2 * 0.36 + c3 * 0.22;
          float threadFoam = smoothstep(0.50, 0.80, silk);
          float fineSpray = smoothstep(0.68, 0.90, c3 * 0.6 + c2 * 0.4);

          // Bright turbulent aerated plunge-pool mist band near the bottom (y ~ 20.9..26.0)
          float baseMist = 1.0 - smoothstep(20.9, 27.5, fallY);
          float mistNoise = vnoise(vec2(fallU * 0.9 + t * 0.22, fallY * 0.35 + t * 0.85));
          float plungeFoam = baseMist * (0.55 + 0.45 * mistNoise);

          vec3 coreWater = mix(uDeep * 0.85, uShallow * 0.95, 0.35 + 0.45 * silk);
          vec3 nightCore = mix(vec3(0.02, 0.14, 0.28), vec3(0.14, 0.56, 0.78), 0.35 + 0.45 * silk);
          coreWater = mix(coreWater, nightCore, uNight);
          vec3 aeratedWhite = mix(vec3(0.92, 0.98, 1.0), vec3(0.76, 0.95, 1.0), uNight);
          vec3 wfCol = mix(coreWater, aeratedWhite, clamp(threadFoam * 0.72 + fineSpray * 0.35 + plungeFoam * 0.75, 0.0, 1.0));

          // Slight translucent outer flow so lighting feels volumetric and alive
          float wfAlpha = clamp(mix(0.46, 0.92, threadFoam * 0.68 + plungeFoam * 0.55) * uOpacity / 0.8, 0.32, 0.94);
          gl_FragColor = vec4(wfCol, wfAlpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
          return;
        }

        // 2. Horizontal ocean / lagoon / fountain water
        vec3 toCam = cameraPosition - vWorld;
        float viewDist = length(toCam);
        vec3 V = toCam / max(viewDist, 0.001);
        bool underwater = cameraPosition.y < vWorld.y - 0.04;
        bool farLod = !underwater && viewDist > 120.0;

        vec2 p = vWorld.xz * max(0.10, uScale * 0.92);
        float e = 0.065;
        float h0 = waterHeight(p, t, farLod);
        float hx = waterHeight(p + vec2(e, 0.0), t, farLod);
        float hz = waterHeight(p + vec2(0.0, e), t, farLod);

        float normalStrength = mix(2.85, 4.45, uNight);
        vec3 n = normalize(vec3(-(hx - h0) * normalStrength, 1.0, -(hz - h0) * normalStrength));

        // Deep rich turquoise-to-sapphire water color with realistic wave-trough absorption (never milky!)
        float depthMacro = vnoise(vWorld.xz * 0.011 + vec2(1.7, -2.3));
        float trough = smoothstep(0.20, 0.78, h0);
        float depthMix = clamp(depthMacro * 0.65 + (1.0 - trough) * 0.35, 0.0, 1.0);
        vec3 waterBody = mix(uShallow * 0.92, uDeep * 0.68, depthMix);
        vec3 nightShallow = vec3(0.014, 0.088, 0.175);
        vec3 nightDeep = vec3(0.004, 0.022, 0.068);
        waterBody = mix(waterBody, mix(nightShallow, nightDeep, depthMix), uNight);
        // Stronger trough-to-crest contrast at night for crisp 3D liquid volume (never looks like a flat plane!)
        float volShade = mix(mix(0.76, 1.12, trough), mix(0.42, 1.52, trough), uNight);
        waterBody *= volShade;

        // Organic dual-layer refracted caustics (skipped far from camera where invisible)
        float caust = (farLod || viewDist > 95.0) ? 0.0 : causticPattern(vWorld.xz * 0.28, t);
        vec3 caustCol = mix(vec3(0.28, 0.88, 0.96), vec3(0.09, 0.34, 0.52), uNight);
        waterBody += caustCol * caust * (underwater ? 0.36 : mix(0.26, 0.18, uNight) * (1.0 - depthMix * 0.62));

        if (uHasMap > 0.5) {
          vec2 uvFlow = vUv * 3.0 + vec2(t * 0.014, t * 0.009);
          vec3 tex = texture2D(uMap, uvFlow).rgb;
          waterBody = mix(waterBody, waterBody * (0.72 + tex * 0.45), 0.16);
        }

        if (underwater) {
          // Flip normal downward so underwater camera sees realistic Snell's window instead of solid ceiling!
          vec3 nDown = vec3(-n.x * 0.72, -abs(n.y), -n.z * 0.72);
          nDown = normalize(nDown);
          float ndotv = clamp(dot(nDown, V), 0.0, 1.0);

          // Snell's critical angle window overhead: bright sky cyan inside cone, deep teal TIR outside
          float snellWindow = smoothstep(0.26, 0.68, ndotv);
          vec3 skyOverhead = mix(vec3(0.48, 0.82, 0.96), vec3(0.86, 0.96, 1.0), pow(snellWindow, 1.6));
          vec3 tirTeal = mix(uDeep * 0.78, uShallow * 0.90, 0.32 + 0.35 * h0);
          vec3 col = mix(tirTeal, skyOverhead, snellWindow * 0.86);

          // Refracted sun glow shimmering through the animated surface waves
          float sunAlign = max(dot(normalize(-V + nDown * 0.28), normalize(vec3(sun.x, -abs(sun.y), sun.z))), 0.0);
          col += vec3(0.95, 0.98, 0.90) * pow(sunAlign, 18.0) * 0.42;

          // Bright dancing caustic highlights on the overhead ripple troughs
          col += vec3(0.58, 0.95, 0.98) * caust * (0.16 + 0.26 * snellWindow);

          // Clean, translucent underwater canopy (no polka-dot crests!)
          float a = mix(0.68, 0.38, snellWindow);
          a = clamp(a * uOpacity / 0.8, 0.28, 0.78);
          gl_FragColor = vec4(col, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
          return;
        }

        // Above-water physically inspired shading (controlled Fresnel keeps rich blue-teal depth even at low chase-cam angles!)
        float ndotv = clamp(dot(n, V), 0.0, 1.0);
        float fres = 0.04 + 0.54 * pow(1.0 - ndotv, 3.6);

        vec3 R = reflect(-V, n);
        float skyUp = clamp(R.y, 0.0, 1.0);
        vec3 horizonSky = mix(vec3(0.36, 0.64, 0.84), vec3(0.04, 0.11, 0.24), uNight);
        vec3 zenithSky = mix(vec3(0.10, 0.34, 0.72), vec3(0.008, 0.028, 0.095), uNight);
        vec3 skyRefl = mix(horizonSky, zenithSky, pow(skyUp, 0.72));

        vec3 col = mix(waterBody, skyRefl, fres);

        // Crisp sun/moon specular sparkle + omnidirectional wave-facet glint at night so water NEVER looks flat!
        vec3 activeLightDir = normalize(mix(sun, vec3(0.28, 0.34, -0.88), uNight));
        float sunDot = max(dot(R, activeLightDir), 0.0);
        float specBroad = pow(sunDot, mix(36.0, 26.0, uNight)) * mix(0.28, 0.32, uNight);
        float specSharp = pow(sunDot, mix(260.0, 150.0, uNight)) * mix(1.85, 2.05, uNight);
        // Subtle tilted-ripple glint facing sky/camera at night (reuses h0 — zero extra noise cost!)
        float slopeAmt = clamp(length(n.xz) * 2.1, 0.0, 1.0);
        float skySheen = pow(max(dot(R, normalize(vec3(0.0, 0.78, 0.25))), 0.0), 10.0) * slopeAmt;
        float microGlint = smoothstep(0.68, 0.90, h0) * slopeAmt * (1.0 - smoothstep(65.0, 200.0, viewDist));
        vec3 specCol = mix(vec3(1.0, 0.97, 0.88), vec3(0.78, 0.90, 1.0), uNight);
        col += specCol * (specBroad + specSharp);
        col += vec3(0.26, 0.46, 0.72) * skySheen * 0.36 * uNight;
        col += vec3(0.72, 0.88, 1.0) * microGlint * 0.28 * uNight;

        // Delicate organic foam on highest ripple crests (subtle cool silver-cyan on dark sea)
        float waveFoam = smoothstep(mix(0.74, 0.70, uNight), 0.92, h0) * (1.0 - smoothstep(120.0, 380.0, viewDist));
        vec3 foamCol = mix(vec3(0.86, 0.95, 1.0), vec3(0.46, 0.72, 0.88), uNight);
        col = mix(col, foamCol, waveFoam * mix(0.26, 0.34, uNight));

        // Crystal-clear shallows -> rich translucent deep water
        float a = mix(0.52, 0.84, depthMix) + fres * 0.22 + specSharp * 0.25;
        a = clamp(a * uOpacity / 0.8, 0.42, 0.92);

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
