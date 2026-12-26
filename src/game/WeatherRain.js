import * as THREE from 'three';

// Shared weather uniform read by WeatherRain GPU particles, skyMat raymarched clouds, and WaterMaterial ripples.
export const WEATHER_RAIN = { value: 0 };

/**
 * 100% GPU-driven occasional rain shower system:
 * - Zero per-frame CPU loop: 1,800 slanted rain streaks wrap infinitely around the camera in the vertex shader.
 * - Pre-baked GPU ground splash rings appear on tarmac/terrain during active rain.
 * - Natural occasional storm cycle (clear start -> smooth drizzle/rain shower -> clearing sky).
 */
export class WeatherRain {
  constructor(scene) {
    this.scene = scene;
    this.enabled = true;
    this.time = 0;
    this.rainIntensity = 0;
    this._targetRain = 0;
    this._phase = 'clear';
    this._phaseTimer = 18.0 + Math.random() * 10.0;
    this._camPos = new THREE.Vector3();

    this.uniforms = {
      uTime: { value: 0 },
      uRain: WEATHER_RAIN,
      uCamPos: { value: new THREE.Vector3() },
      uGroundY: { value: 0 },
      uBoxSize: { value: new THREE.Vector3(44, 22, 44) },
      uWind: { value: new THREE.Vector3(-2.6, -24.5, -1.4) },
      uNight: { value: 0 },
      uWaterMap: { value: null },
      uHasWaterMap: { value: 0 },
      uWaterBounds: { value: new THREE.Vector4(-200, -200, 0.0025, 0.0025) },
      uWaterYRange: { value: new THREE.Vector2(-50, 100) },
      uUnderwater: { value: 0 },
      uUnderRoof: { value: 0 },
      uCamRoofY: { value: 9999.0 },
      uCarMatrix: { value: new THREE.Matrix4() },
      uCarSpeed: { value: 0 },
      uHasCar: { value: 0 }
    };

    this._carDropCount = 72;
    this._activeCarPtsRef = null;
    this._activeCarNrmRef = null;
    this._roofCheckAccum = 0.1;
    this._lastRoofCamX = NaN;
    this._lastRoofCamZ = NaN;
    this._cachedUnderwater = false;
    this._cachedUnderRoof = false;
    this._cachedRoofY = 9999.0;

    // 1. Slanted Velocity-Stretched GPU Rain Streaks (1 draw call, zero CPU particle updates)
    const dropCount = 900;
    const pos = new Float32Array(dropCount * 4 * 3);
    const anchors = new Float32Array(dropCount * 4 * 3);
    const corners = new Float32Array(dropCount * 4 * 2);
    const seeds = new Float32Array(dropCount * 4 * 2);
    const indices = new Uint16Array(dropCount * 6);

    const bx = 44;
    const by = 22;
    const bz = 44;
    for (let i = 0; i < dropCount; i++) {
      const ax = (Math.random() - 0.5) * bx;
      const ay = Math.random() * by;
      const az = (Math.random() - 0.5) * bz;
      const spdMul = 0.85 + Math.random() * 0.35;
      const lenMul = 0.72 + Math.random() * 0.65;

      const vBase = i * 4;
      const cArr = [-1, 0, 1, 0, -1, 1, 1, 1];
      for (let c = 0; c < 4; c++) {
        const vi = vBase + c;
        pos[vi * 3] = 0;
        pos[vi * 3 + 1] = 0;
        pos[vi * 3 + 2] = 0;

        anchors[vi * 3] = ax;
        anchors[vi * 3 + 1] = ay;
        anchors[vi * 3 + 2] = az;

        corners[vi * 2] = cArr[c * 2];
        corners[vi * 2 + 1] = cArr[c * 2 + 1];

        seeds[vi * 2] = spdMul;
        seeds[vi * 2 + 1] = lenMul;
      }

      const iBase = i * 6;
      indices[iBase] = vBase;
      indices[iBase + 1] = vBase + 1;
      indices[iBase + 2] = vBase + 2;
      indices[iBase + 3] = vBase + 1;
      indices[iBase + 4] = vBase + 3;
      indices[iBase + 5] = vBase + 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aAnchor', new THREE.BufferAttribute(anchors, 3));
    geo.setAttribute('aCorner', new THREE.BufferAttribute(corners, 2));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 2));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute vec3 aAnchor;
        attribute vec2 aCorner;
        attribute vec2 aSeed;
        uniform float uTime;
        uniform float uRain;
        uniform vec3 uCamPos;
        uniform vec3 uBoxSize;
        uniform vec3 uWind;
        uniform sampler2D uWaterMap;
        uniform float uHasWaterMap;
        uniform vec4 uWaterBounds;
        uniform vec2 uWaterYRange;
        uniform float uUnderwater;
        uniform float uUnderRoof;
        uniform float uCamRoofY;
        varying vec2 vUv;
        varying float vAlpha;
        varying float vWorldY;
        varying float vFloorY;

        void main() {
          vUv = aCorner;
          if (uRain <= 0.01) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            vWorldY = -9999.0;
            vFloorY = 0.0;
            return;
          }

          vec3 vel = uWind * aSeed.x;
          vec3 worldAnchor = aAnchor + vel * uTime;
          vec2 wrappedXZ = mod(worldAnchor.xz - uCamPos.xz + uBoxSize.xz * 0.5, uBoxSize.xz) - uBoxSize.xz * 0.5 + uCamPos.xz;
          float xzDist = length(wrappedXZ - uCamPos.xz);

          // Keep rain strictly above ocean/water surface & above overhead tunnel roofs
          float floorY = -9999.0;
          float wrapCenterY = uCamPos.y;
          if (uHasWaterMap > 0.5) {
            vec2 wUv = (wrappedXZ - uWaterBounds.xy) * uWaterBounds.zw;
            if (wUv.x >= 0.0 && wUv.x <= 1.0 && wUv.y >= 0.0 && wUv.y <= 1.0) {
              vec4 wInfo = texture2D(uWaterMap, wUv);
              if (wInfo.a > 0.55) {
                float waterY = uWaterYRange.x + wInfo.g * uWaterYRange.y;
                floorY = waterY + 0.08;
                wrapCenterY = max(uCamPos.y, waterY + uBoxSize.y * 0.46);
              }
            }
          }

          if (uUnderwater > 0.5 && xzDist < 16.0) {
            floorY = max(floorY, uCamRoofY + 0.08);
            wrapCenterY = max(wrapCenterY, uCamRoofY + uBoxSize.y * 0.46);
          } else if (uUnderRoof > 0.5 && xzDist < 9.0) {
            floorY = max(floorY, uCamRoofY + 0.10);
          }

          float wrappedY = mod(worldAnchor.y - wrapCenterY + uBoxSize.y * 0.5, uBoxSize.y) - uBoxSize.y * 0.5 + wrapCenterY;
          vec3 wrapped = vec3(wrappedXZ.x, wrappedY, wrappedXZ.y);

          // Billboard horizontally perpendicular to both rain fall vector and camera view ray
          vec3 toCam = normalize(uCamPos - wrapped);
          vec3 dir = normalize(vel);
          vec3 side = normalize(cross(toCam, dir));

          float streakLen = (0.50 + 0.36 * uRain) * aSeed.y;
          float width = 0.017;
          vec3 worldPos = wrapped + side * (aCorner.x * width) - dir * (aCorner.y * streakLen);

          float dist = length(wrapped - uCamPos);
          float nearFade = smoothstep(0.75, 2.2, dist);
          float relY = abs(wrapped.y - wrapCenterY);
          float farFade = 1.0 - smoothstep(15.0, 24.0, max(xzDist, relY * 0.85));
          vAlpha = uRain * nearFade * farFade * 0.56;
          vWorldY = worldPos.y;
          vFloorY = floorY;

          gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uNight;
        varying vec2 vUv;
        varying float vAlpha;
        varying float vWorldY;
        varying float vFloorY;

        void main() {
          if (vAlpha <= 0.004 || vWorldY <= vFloorY) discard;
          float xMask = 1.0 - abs(vUv.x);
          xMask = xMask * xMask;
          // Tapered bright leading drop head fading into motion-blurred tail
          float yMask = sin(clamp(vUv.y, 0.0, 1.0) * 3.14159265);
          yMask *= mix(1.25, 0.45, vUv.y);
          float a = vAlpha * xMask * yMask;
          if (a <= 0.004) discard;
          vec3 col = mix(vec3(0.84, 0.92, 1.0), vec3(0.62, 0.78, 0.98), uNight);
          gl_FragColor = vec4(col, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false
    });

    this.rainMesh = new THREE.Mesh(geo, mat);
    this.rainMesh.frustumCulled = false;
    this.rainMesh.visible = false;
    this.rainMesh.renderOrder = 6;
    scene.add(this.rainMesh);

    // 2. GPU Road / Water Raindrop Splash Rings (150 wrapping splashes, 1 draw call!)
    const splashCount = 150;
    const sPos = new Float32Array(splashCount * 4 * 3);
    const sAnchors = new Float32Array(splashCount * 4 * 3);
    const sCorners = new Float32Array(splashCount * 4 * 2);
    const sIndices = new Uint16Array(splashCount * 6);
    const sBox = 30;
    for (let i = 0; i < splashCount; i++) {
      const sx = (Math.random() - 0.5) * sBox;
      const sz = (Math.random() - 0.5) * sBox;
      const phase = Math.random();
      const vBase = i * 4;
      const cArr = [-1, -1, 1, -1, -1, 1, 1, 1];
      for (let c = 0; c < 4; c++) {
        const vi = vBase + c;
        sAnchors[vi * 3] = sx;
        sAnchors[vi * 3 + 1] = phase;
        sAnchors[vi * 3 + 2] = sz;
        sCorners[vi * 2] = cArr[c * 2];
        sCorners[vi * 2 + 1] = cArr[c * 2 + 1];
      }
      const iBase = i * 6;
      sIndices[iBase] = vBase;
      sIndices[iBase + 1] = vBase + 1;
      sIndices[iBase + 2] = vBase + 2;
      sIndices[iBase + 3] = vBase + 1;
      sIndices[iBase + 4] = vBase + 3;
      sIndices[iBase + 5] = vBase + 2;
    }
    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
    sGeo.setAttribute('aAnchor', new THREE.BufferAttribute(sAnchors, 3));
    sGeo.setAttribute('aCorner', new THREE.BufferAttribute(sCorners, 2));
    sGeo.setIndex(new THREE.BufferAttribute(sIndices, 1));

    const sMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute vec3 aAnchor;
        attribute vec2 aCorner;
        uniform float uTime;
        uniform float uRain;
        uniform vec3 uCamPos;
        uniform float uGroundY;
        uniform sampler2D uWaterMap;
        uniform float uHasWaterMap;
        uniform vec4 uWaterBounds;
        uniform vec2 uWaterYRange;
        uniform float uUnderwater;
        uniform float uUnderRoof;
        varying vec2 vCorner;
        varying float vLife;
        varying float vAlpha;

        void main() {
          vCorner = aCorner;
          if (uRain <= 0.04 || uUnderwater > 0.5) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            return;
          }
          float box = 30.0;
          float cycle = fract(uTime * 2.8 + aAnchor.y);
          vLife = cycle;
          // Shift anchor cleanly per splash cycle so ripples never repeat on identical spots
          vec2 jitter = vec2(floor(uTime * 2.8 + aAnchor.y) * 7.13);
          vec2 xz = mod(aAnchor.xz + jitter - uCamPos.xz + box * 0.5, box) - box * 0.5 + uCamPos.xz;

          float splashY = uGroundY + 0.04;
          float waterOk = 1.0;
          if (uHasWaterMap > 0.5) {
            vec2 wUv = (xz - uWaterBounds.xy) * uWaterBounds.zw;
            if (wUv.x >= 0.0 && wUv.x <= 1.0 && wUv.y >= 0.0 && wUv.y <= 1.0) {
              vec4 wInfo = texture2D(uWaterMap, wUv);
              if (wInfo.a > 0.55) {
                float waterY = uWaterYRange.x + wInfo.g * uWaterYRange.y;
                if (uCamPos.y < waterY - 0.15) {
                  waterOk = 0.0;
                } else {
                  splashY = max(uGroundY, waterY) + 0.04;
                }
              }
            }
          }

          float dist = length(xz - uCamPos.xz);
          float roofMask = (uUnderRoof > 0.5) ? smoothstep(5.0, 11.0, dist) : 1.0;
          float r = (0.035 + cycle * 0.115);
          vec3 worldPos = vec3(xz.x + aCorner.x * r, splashY, xz.y + aCorner.y * r);
          vAlpha = uRain * waterOk * roofMask * (1.0 - cycle) * (1.0 - smoothstep(10.0, 16.0, dist)) * 0.24;
          gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vCorner;
        varying float vLife;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.004) discard;
          float d = length(vCorner);
          float ring = smoothstep(0.50, 0.76, d) * (1.0 - smoothstep(0.82, 1.0, d)) * 0.65;
          float core = (1.0 - smoothstep(0.0, 0.42, d)) * (1.0 - vLife);
          float a = vAlpha * max(ring, core);
          if (a <= 0.004) discard;
          gl_FragColor = vec4(0.82, 0.92, 1.0, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false
    });

    this.splashMesh = new THREE.Mesh(sGeo, sMat);
    this.splashMesh.frustumCulled = false;
    this.splashMesh.visible = false;
    this.splashMesh.renderOrder = 5;
    scene.add(this.splashMesh);

    // 3. GPU Raindrop Beads & Micro-Splashes Hugging Car Roof / Hood / Windshield / Trunk Normals
    const carDrops = this._carDropCount;
    const cPos = new Float32Array(carDrops * 4 * 3);
    const cLocal = new Float32Array(carDrops * 4 * 3);
    const cNorm = new Float32Array(carDrops * 4 * 3);
    const cCorners = new Float32Array(carDrops * 4 * 2);
    const cPhase = new Float32Array(carDrops * 4);
    const cIndices = new Uint16Array(carDrops * 6);
    const cQuad = [-1, -1, 1, -1, -1, 1, 1, 1];
    for (let i = 0; i < carDrops; i++) {
      const ph = Math.random();
      const vBase = i * 4;
      for (let c = 0; c < 4; c++) {
        const vi = vBase + c;
        cNorm[vi * 3 + 1] = 1;
        cCorners[vi * 2] = cQuad[c * 2];
        cCorners[vi * 2 + 1] = cQuad[c * 2 + 1];
        cPhase[vi] = ph;
      }
      const iBase = i * 6;
      cIndices[iBase] = vBase;
      cIndices[iBase + 1] = vBase + 1;
      cIndices[iBase + 2] = vBase + 2;
      cIndices[iBase + 3] = vBase + 1;
      cIndices[iBase + 4] = vBase + 3;
      cIndices[iBase + 5] = vBase + 2;
    }
    const cGeo = new THREE.BufferGeometry();
    cGeo.setAttribute('position', new THREE.BufferAttribute(cPos, 3));
    cGeo.setAttribute('aLocalPos', new THREE.BufferAttribute(cLocal, 3));
    cGeo.setAttribute('aLocalNorm', new THREE.BufferAttribute(cNorm, 3));
    cGeo.setAttribute('aCorner', new THREE.BufferAttribute(cCorners, 2));
    cGeo.setAttribute('aPhase', new THREE.BufferAttribute(cPhase, 1));
    cGeo.setIndex(new THREE.BufferAttribute(cIndices, 1));

    const cMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute vec3 aLocalPos;
        attribute vec3 aLocalNorm;
        attribute vec2 aCorner;
        attribute float aPhase;
        uniform float uTime;
        uniform float uRain;
        uniform mat4 uCarMatrix;
        uniform float uCarSpeed;
        uniform float uHasCar;
        uniform float uUnderwater;
        uniform float uUnderRoof;
        varying vec2 vCorner;
        varying float vLife;
        varying float vAlpha;

        void main() {
          vCorner = aCorner;
          if (uRain <= 0.04 || uHasCar < 0.5 || uUnderwater > 0.5 || uUnderRoof > 0.5) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            vLife = 0.0;
            return;
          }
          float cycle = fract(uTime * 4.4 + aPhase);
          vLife = cycle;

          vec3 n = normalize(length(aLocalNorm) > 0.1 ? aLocalNorm : vec3(0.0, 1.0, 0.0));
          // Align bead tangent strictly onto the local glass/roof surface so quads never hover flat over sloped windows
          vec3 refFwd = abs(n.z) < 0.92 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
          vec3 tangU = normalize(cross(n, refFwd));
          vec3 tangV = normalize(cross(tangU, n));

          float r = 0.008 + cycle * 0.016;
          float speedStreak = clamp(uCarSpeed * 0.0038, 0.0, 0.065) * cycle;
          vec3 localCenter = aLocalPos + n * 0.006 - tangV * (speedStreak * 0.45);
          vec3 localPt = localCenter + tangU * (aCorner.x * r) + tangV * (aCorner.y * (r + speedStreak * 0.55));

          vec4 worldPos = uCarMatrix * vec4(localPt, 1.0);
          vAlpha = uRain * sin(cycle * 3.14159265) * (1.0 - cycle * 0.45) * 0.34;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vCorner;
        varying float vLife;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.004) discard;
          float d = length(vCorner);
          float bead = exp(-d * d * 8.5);
          float sheen = smoothstep(0.45, 0.72, d) * (1.0 - smoothstep(0.76, 1.0, d)) * 0.22;
          float a = vAlpha * max(bead, sheen);
          if (a <= 0.004) discard;
          gl_FragColor = vec4(0.84, 0.94, 1.0, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false
    });

    this.carDropMesh = new THREE.Mesh(cGeo, cMat);
    this.carDropMesh.frustumCulled = false;
    this.carDropMesh.visible = false;
    this.carDropMesh.renderOrder = 7;
    scene.add(this.carDropMesh);
  }

  setCarSurface(points, normals = null) {
    if (!points || points.length < 3) return;
    if (this._activeCarPtsRef === points && this._activeCarNrmRef === normals) return;
    this._activeCarPtsRef = points;
    this._activeCarNrmRef = normals;
    const attr = this.carDropMesh.geometry.attributes.aLocalPos;
    const nAttr = this.carDropMesh.geometry.attributes.aLocalNorm;
    const arr = attr.array;
    const nArr = nAttr.array;
    const count = this._carDropCount;
    const srcCount = Math.floor(points.length / 3);
    const hasNorms = Boolean(normals && normals.length >= points.length);
    for (let i = 0; i < count; i++) {
      const si = (i % srcCount) * 3;
      const px = points[si];
      const py = points[si + 1];
      const pz = points[si + 2];
      const nx = hasNorms ? normals[si] : 0;
      const ny = hasNorms ? normals[si + 1] : 1;
      const nz = hasNorms ? normals[si + 2] : 0;
      const vBase = i * 4;
      for (let c = 0; c < 4; c++) {
        const vi = (vBase + c) * 3;
        arr[vi] = px;
        arr[vi + 1] = py;
        arr[vi + 2] = pz;
        nArr[vi] = nx;
        nArr[vi + 1] = ny;
        nArr[vi + 2] = nz;
      }
    }
    attr.needsUpdate = true;
    nAttr.needsUpdate = true;
  }

  reset() {
    this._phase = 'clear';
    this._phaseTimer = 18.0 + Math.random() * 12.0;
    this._targetRain = 0;
    this.rainIntensity = 0;
    WEATHER_RAIN.value = 0;
    this.rainMesh.visible = false;
    this.splashMesh.visible = false;
    if (this.carDropMesh) this.carDropMesh.visible = false;
  }

  update(dt, {
    camera,
    groundY = 0,
    groundX = null,
    groundZ = null,
    carRollPivot = null,
    carSpeed = 0,
    carRainPoints = null,
    carRainNormals = null,
    isRacing = false,
    isNight = false,
    track = null
  } = {}) {
    if (!camera) return 0;
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this.uniforms.uNight.value = isNight ? 1.0 : 0.0;
    this.uniforms.uCamPos.value.copy(camera.position);
    this.uniforms.uGroundY.value = groundY;

    if (carRainPoints) this.setCarSurface(carRainPoints, carRainNormals);
    if (carRollPivot && this._activeCarPtsRef && this.rainIntensity > 0.015) {
      carRollPivot.updateMatrixWorld();
      this.uniforms.uCarMatrix.value.copy(carRollPivot.matrixWorld);
      this.uniforms.uCarSpeed.value = carSpeed;
      this.uniforms.uHasCar.value = 1.0;
    } else {
      this.uniforms.uHasCar.value = 0.0;
    }

    if (track?.waterInfoTex && track.waterInfoBounds && track.waterInfoYRange) {
      this.uniforms.uWaterMap.value = track.waterInfoTex;
      this.uniforms.uHasWaterMap.value = 1.0;
      this.uniforms.uWaterBounds.value.copy(track.waterInfoBounds);
      this.uniforms.uWaterYRange.value.copy(track.waterInfoYRange);
    } else {
      this.uniforms.uWaterMap.value = null;
      this.uniforms.uHasWaterMap.value = 0.0;
    }

    let underwater = false;
    let underRoof = false;
    let roofY = 9999.0;
    const needRoofCheck = Boolean(track?.sampleRoof) && (track?.hasWater || this.rainIntensity > 0.015);
    if (needRoofCheck) {
      this._roofCheckAccum += dt;
      const camMovedSq =
        Number.isFinite(this._lastRoofCamX)
          ? (camera.position.x - this._lastRoofCamX) ** 2 + (camera.position.z - this._lastRoofCamZ) ** 2
          : 99;
      if (this._roofCheckAccum >= 0.075 || camMovedSq >= 1.44) {
        this._roofCheckAccum = 0;
        this._lastRoofCamX = camera.position.x;
        this._lastRoofCamZ = camera.position.z;
        const camRoof = track.sampleRoof(camera.position.x, camera.position.y + 0.2, camera.position.z);
        if (camRoof) {
          if (camRoof.isWater) {
            underwater = true;
            roofY = camRoof.y;
          } else {
            underRoof = true;
            roofY = camRoof.y;
          }
        }
        if (!underwater && groundX !== null && groundZ !== null) {
          const carRoof = track.sampleRoof(groundX, groundY + 0.45, groundZ);
          if (carRoof?.isWater) {
            underwater = true;
            roofY = carRoof.y;
          } else if (!underRoof && carRoof) {
            underRoof = true;
            roofY = carRoof.y;
          }
        }
        this._cachedUnderwater = underwater;
        this._cachedUnderRoof = underRoof;
        this._cachedRoofY = roofY;
      } else {
        underwater = this._cachedUnderwater;
        underRoof = this._cachedUnderRoof;
        roofY = this._cachedRoofY;
      }
    } else {
      this._cachedUnderwater = false;
      this._cachedUnderRoof = false;
      this._cachedRoofY = 9999.0;
    }
    this.uniforms.uUnderwater.value = underwater ? 1.0 : 0.0;
    this.uniforms.uUnderRoof.value = underRoof ? 1.0 : 0.0;
    this.uniforms.uCamRoofY.value = roofY;

    if (!isRacing) {
      this._targetRain = 0;
      this.rainIntensity = THREE.MathUtils.lerp(this.rainIntensity, 0, 1 - Math.exp(-3.0 * dt));
    } else {
      this._phaseTimer -= dt;
      if (this._phaseTimer <= 0) {
        if (this._phase === 'clear') {
          this._phase = 'rain';
          this._targetRain = 0.65 + Math.random() * 0.35;
          this._phaseTimer = 16.0 + Math.random() * 10.0;
        } else {
          this._phase = 'clear';
          this._targetRain = 0;
          this._phaseTimer = 28.0 + Math.random() * 18.0;
        }
      }
      const fadeRate = this._targetRain > this.rainIntensity ? 0.35 : 0.45;
      this.rainIntensity = THREE.MathUtils.lerp(this.rainIntensity, this._targetRain, 1 - Math.exp(-fadeRate * dt));
    }

    if (this.rainIntensity < 0.005) this.rainIntensity = 0;
    WEATHER_RAIN.value = this.rainIntensity;
    const vis = this.rainIntensity > 0.015;
    this.rainMesh.visible = vis;
    this.splashMesh.visible = vis && !underwater;
    if (this.carDropMesh) {
      this.carDropMesh.visible = vis && !underwater && !underRoof && Boolean(carRollPivot && this._activeCarPtsRef);
    }
    return this.rainIntensity;
  }
}
