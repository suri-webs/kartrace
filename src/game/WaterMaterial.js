import * as THREE from 'three';

// Shared clock uniform: every water material in every loaded map reads the same time.
export const WATER_TIME = { value: 0 };

const _sunDir = new THREE.Vector3(0.45, 0.8, 0.35).normalize();

/**
 * Animated cartoon-realistic water: two counter-scrolling ripple layers drive a
 * perturbed normal (sun glints + fresnel sky reflection), scrolling caustic-style
 * texture detail, and soft sparkles. Works with scene fog.
 */
export function createWaterMaterial(srcMat, { opacity = 0.8, shallow = 0x5fd8dc, deep = 0x1f8fb8, rippleScale = 0.34 } = {}) {
  const map = srcMat?.map || null;
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uTime: WATER_TIME,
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
  uniforms.uSunDir.value = _sunDir;

  const mat = new THREE.ShaderMaterial({
    uniforms,
    fog: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec2 vUv;
      #include <fog_pars_vertex>
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform sampler2D uMap;
      uniform float uHasMap;
      uniform vec3 uShallow;
      uniform vec3 uDeep;
      uniform vec3 uSunDir;
      uniform float uOpacity;
      uniform float uScale;
      varying vec3 vWorld;
      varying vec2 vUv;
      #include <fog_pars_fragment>

      float waveH(vec2 p, float t) {
        float h = sin(p.x * 1.7 + t * 1.25) * cos(p.y * 1.4 - t * 1.05);
        h += 0.55 * sin((p.x + p.y) * 2.9 - t * 1.9);
        h += 0.30 * sin(p.x * 5.3 - p.y * 4.1 + t * 2.7);
        return h;
      }

      void main() {
        float t = uTime;
        vec2 p = vWorld.xz * uScale;

        // Perturbed normal from two counter-flowing ripple layers
        vec2 pa = p + vec2(t * 0.06, t * 0.035);
        vec2 pb = p * 1.7 - vec2(t * 0.05, -t * 0.07);
        float e = 0.06;
        float h0 = waveH(pa, t) + 0.6 * waveH(pb, t * 1.3);
        float hx = waveH(pa + vec2(e, 0.0), t) + 0.6 * waveH(pb + vec2(e, 0.0), t * 1.3);
        float hz = waveH(pa + vec2(0.0, e), t) + 0.6 * waveH(pb + vec2(0.0, e), t * 1.3);
        vec3 n = normalize(vec3(-(hx - h0) * 0.55, 1.0, -(hz - h0) * 0.55));

        vec3 V = normalize(cameraPosition - vWorld);
        float fres = pow(1.0 - max(dot(n, V), 0.0), 3.0);

        // Large-scale patches fake varying depth: turquoise shallows -> deep sea blue
        float depthNoise = 0.5 + 0.5 * sin(vWorld.x * 0.012 + 1.3 * sin(vWorld.z * 0.009)) * cos(vWorld.z * 0.011 - vWorld.x * 0.004);
        float depthMix = clamp(depthNoise * 0.8 + 0.1 * h0, 0.0, 1.0);
        vec3 col = mix(uShallow, uDeep, depthMix);
        float clarity = clamp(dot(n, V), 0.0, 1.0);

        vec2 cp = vWorld.xz * 0.55;
        float c1 = sin(cp.x * 2.1 + t * 0.9 + sin(cp.y * 1.7 + t * 0.6));
        float c2 = sin(cp.y * 2.3 - t * 0.8 + sin(cp.x * 1.9 - t * 0.5));
        float caustic = pow(1.0 - abs(c1 * c2), 5.0);
        col += vec3(0.55, 0.95, 0.9) * caustic * 0.22 * (1.0 - depthMix * 0.7);

        if (uHasMap > 0.5) {
          vec2 uvA = vUv * 6.0 + vec2(t * 0.020, t * 0.012);
          vec3 tex = texture2D(uMap, uvA).rgb;
          col = mix(col, col * (0.7 + tex * 0.6), 0.25);
        }

        vec3 sky = vec3(0.55, 0.78, 0.97);
        col = mix(col, sky, fres * 0.45);

        vec3 R = reflect(-V, n);
        float spec = pow(max(dot(R, normalize(uSunDir)), 0.0), 120.0);
        col += vec3(1.0, 0.97, 0.88) * spec * 1.3;
        float spark = smoothstep(0.95, 1.0, 0.5 + 0.5 * waveH(p * 3.3 + t * 0.4, t * 2.2));
        col += vec3(0.9, 1.0, 1.0) * spark * 0.25;
        float crest = smoothstep(1.7, 2.2, h0);
        col = mix(col, vec3(0.95, 1.0, 1.0), crest * 0.18);

        // Shallow = see-through (sand shows), deep and grazing views = more opaque
        float a = mix(0.38, 0.88, depthMix) * mix(1.0, 0.75, clarity) + fres * 0.25 + spec * 0.3;
        a = clamp(a * uOpacity / 0.8, 0.0, 0.95);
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
