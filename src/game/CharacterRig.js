import * as THREE from 'three';

const _invRoot = new THREE.Matrix4();
const _vtx = new THREE.Vector3();
const _restQuat = new THREE.Quaternion();
const _invShiftScale = new THREE.Vector3();
const _shiftQParent = new THREE.Quaternion();
const _shiftQRoot = new THREE.Quaternion();
const _shiftWDir = new THREE.Vector3();

const _chainStack = [];

/**
 * Updates matrixWorld ONLY along root -> ... -> target ancestor path (avoids full 200-node tree updates per bone bend).
 */
export function updateChainToRoot(root, target) {
  if (!target) return;
  let cur = target;
  let len = 0;
  while (cur) {
    _chainStack[len++] = cur;
    if (cur === root) break;
    cur = cur.parent;
  }
  for (let i = len - 1; i >= 0; i--) {
    const node = _chainStack[i];
    if (node.matrixAutoUpdate) node.updateMatrix();
    if (node.parent) {
      node.matrixWorld.multiplyMatrices(node.parent.matrixWorld, node.matrix);
    } else {
      node.matrixWorld.copy(node.matrix);
    }
  }
}

/**
 * Translates a bone by meters in character space (scaled cleanly into parent bone local coordinates).
 */
function shiftBoneInCharSpace(root, bone, charDir, charHeightMeters, deltaMeters) {
  if (!bone || !bone.parent || Math.abs(deltaMeters) < 1e-5) return;
  updateChainToRoot(root, bone.parent);
  root.getWorldQuaternion(_shiftQRoot);
  bone.parent.getWorldQuaternion(_shiftQParent);
  bone.parent.getWorldScale(_invShiftScale);
  const scaleY = Math.max(1e-4, _invShiftScale.y);
  _shiftWDir.copy(charDir).applyQuaternion(_shiftQRoot).normalize();
  _shiftWDir.applyQuaternion(_shiftQParent.invert()).normalize();
  bone.position.addScaledVector(_shiftWDir, deltaMeters / scaleY);
}
const _charRight = new THREE.Vector3(1, 0, 0);
const _charUp = new THREE.Vector3(0, 1, 0);
const _charFwd = new THREE.Vector3(0, 0, 1);

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Builds a complete Three.js Skeleton + SkinnedMesh for an unrigged static GLB
 * normalized to height=1.0, feet at y=0, centered at x=0, facing +Z.
 */
export function buildSyntheticBikiniGirlRig(sourceRoot) {
  sourceRoot.updateMatrixWorld(true);
  const srcRootInv = new THREE.Matrix4().copy(sourceRoot.matrixWorld).invert();

  let srcMesh = null;
  sourceRoot.traverse((c) => {
    if (!srcMesh && c.isMesh && c.geometry) srcMesh = c;
  });
  if (!srcMesh) return null;

  const bakedGeom = srcMesh.geometry.clone();
  const relMat = new THREE.Matrix4().multiplyMatrices(srcRootInv, srcMesh.matrixWorld);
  bakedGeom.applyMatrix4(relMat);
  bakedGeom.computeBoundingBox();

  const box = bakedGeom.boundingBox;
  const h = Math.max(1e-4, box.max.y - box.min.y);
  // Shift slightly in X so torso/hips midline (observed around -0.011 in raw bounds) centers near 0
  const posAttr = bakedGeom.attributes.position;
  let torsoSumX = 0;
  let torsoCnt = 0;
  for (let i = 0; i < posAttr.count; i++) {
    const ny = (posAttr.getY(i) - box.min.y) / h;
    if (ny > 0.35 && ny < 0.72) {
      const vx = posAttr.getX(i) / h;
      if (Math.abs(vx) < 0.085) {
        torsoSumX += vx;
        torsoCnt++;
      }
    }
  }
  const centerX = torsoCnt > 0 ? torsoSumX / torsoCnt : (box.min.x + box.max.x) * 0.5 / h;
  const centerZ = (box.min.z + box.max.z) * 0.5 / h;

  const normMat = new THREE.Matrix4()
    .makeTranslation(-centerX, -box.min.y / h, -centerZ * 0.35)
    .multiply(new THREE.Matrix4().makeScale(1 / h, 1 / h, 1 / h));
  bakedGeom.applyMatrix4(normMat);
  bakedGeom.computeVertexNormals();

  // Create normalized anatomical skeleton matching RacerGirl bone keys
  const hips = new THREE.Bone(); hips.name = 'syn_hips'; hips.position.set(0, 0.48, 0);
  const spine = new THREE.Bone(); spine.name = 'syn_spine'; spine.position.set(0, 0.09, 0);
  const spine2 = new THREE.Bone(); spine2.name = 'syn_spine2'; spine2.position.set(0, 0.14, 0);
  const neck = new THREE.Bone(); neck.name = 'syn_neck'; neck.position.set(0, 0.11, 0);
  const head = new THREE.Bone(); head.name = 'syn_head'; head.position.set(0, 0.05, 0);

  hips.add(spine);
  spine.add(spine2);
  spine2.add(neck);
  neck.add(head);

  // Soft-body chest bones under spine2 (world y ~ 0.725, z ~ +0.062)
  const lChest = new THREE.Bone(); lChest.name = 'syn_lChest'; lChest.position.set(0.036, 0.015, 0.062);
  const rChest = new THREE.Bone(); rChest.name = 'syn_rChest'; rChest.position.set(-0.036, 0.015, 0.062);
  spine2.add(lChest, rChest);

  // Soft-body glute bones under hips (world y ~ 0.47, z ~ -0.042)
  const lGlute = new THREE.Bone(); lGlute.name = 'syn_lGlute'; lGlute.position.set(0.040, -0.010, -0.042);
  const rGlute = new THREE.Bone(); rGlute.name = 'syn_rGlute'; rGlute.position.set(-0.040, -0.010, -0.042);
  hips.add(lGlute, rGlute);

  // Arms under spine2 (hanging down in rest bind pose)
  const lUpperArm = new THREE.Bone(); lUpperArm.name = 'syn_lUpperArm'; lUpperArm.position.set(0.086, 0.10, 0);
  const lForearm = new THREE.Bone(); lForearm.name = 'syn_lForearm'; lForearm.position.set(0.008, -0.15, 0);
  lUpperArm.add(lForearm);

  const rUpperArm = new THREE.Bone(); rUpperArm.name = 'syn_rUpperArm'; rUpperArm.position.set(-0.086, 0.10, 0);
  const rForearm = new THREE.Bone(); rForearm.name = 'syn_rForearm'; rForearm.position.set(-0.008, -0.15, 0);
  rUpperArm.add(rForearm);
  spine2.add(lUpperArm, rUpperArm);

  // Legs under hips
  const lThigh = new THREE.Bone(); lThigh.name = 'syn_lThigh'; lThigh.position.set(0.038, -0.01, 0);
  const lCalf = new THREE.Bone(); lCalf.name = 'syn_lCalf'; lCalf.position.set(0, -0.21, 0);
  lThigh.add(lCalf);

  const rThigh = new THREE.Bone(); rThigh.name = 'syn_rThigh'; rThigh.position.set(-0.038, -0.01, 0);
  const rCalf = new THREE.Bone(); rCalf.name = 'syn_rCalf'; rCalf.position.set(0, -0.21, 0);
  rThigh.add(rCalf);
  hips.add(lThigh, rThigh);

  const boneList = [
    hips,       // 0
    spine,      // 1
    spine2,     // 2
    head,       // 3
    lUpperArm,  // 4
    lForearm,   // 5
    rUpperArm,  // 6
    rForearm,   // 7
    lThigh,     // 8
    lCalf,      // 9
    rThigh,     // 10
    rCalf,      // 11
    lChest,     // 12
    rChest,     // 13
    lGlute,     // 14
    rGlute,     // 15
    neck        // 16
  ];

  // Assign smooth vertex skinning weights
  const vCount = posAttr.count;
  const skinIndices = new Uint16Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);

  for (let i = 0; i < vCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);

    const wMap = {};
    const addW = (bIdx, val) => {
      if (val > 0.001) wMap[bIdx] = (wMap[bIdx] || 0) + val;
    };

    // Determine if vertex belongs to hanging arm zone (lateral exterior, mid-torso to shoulder height)
    const armMaskY = smoothstep(0.45, 0.50, y) * (1 - smoothstep(0.82, 0.87, y));
    const armMaskX = smoothstep(0.060, 0.084, Math.abs(x));
    const isArm = armMaskY * armMaskX;
    const bodyWeight = 1 - isArm;

    if (isArm > 0.001) {
      const upperSide = x >= 0 ? 4 : 6;
      const foreSide = x >= 0 ? 5 : 7;
      const elbowMix = 1 - smoothstep(0.62, 0.70, y); // 1 below elbow, 0 above elbow
      addW(upperSide, isArm * (1 - elbowMix));
      addW(foreSide, isArm * elbowMix);
    }

    if (bodyWeight > 0.001) {
      if (y < 0.48) {
        // Legs & Glutes
        const sideL = smoothstep(-0.012, 0.012, x);
        const sideR = 1 - sideL;
        const hipBlend = smoothstep(0.42, 0.49, y);
        const legWeight = bodyWeight * (1 - hipBlend * 0.55);
        const calfMix = 1 - smoothstep(0.24, 0.30, y);

        addW(8, legWeight * sideL * (1 - calfMix));
        addW(9, legWeight * sideL * calfMix);
        addW(10, legWeight * sideR * (1 - calfMix));
        addW(11, legWeight * sideR * calfMix);
        addW(0, bodyWeight * hipBlend * 0.55);
      } else {
        // Pelvis -> Waist -> Chest/Shoulders -> Head
        const wHips = 1 - smoothstep(0.52, 0.60, y);
        const wSpine = smoothstep(0.50, 0.57, y) * (1 - smoothstep(0.66, 0.73, y));
        const wSpine2 = smoothstep(0.64, 0.71, y) * (1 - smoothstep(0.82, 0.87, y));
        const wNeck = smoothstep(0.80, 0.84, y) * (1 - smoothstep(0.86, 0.90, y));
        const wHead = smoothstep(0.84, 0.88, y);

        addW(0, bodyWeight * wHips);
        addW(1, bodyWeight * wSpine);
        addW(2, bodyWeight * wSpine2);
        addW(16, bodyWeight * wNeck);
        addW(3, bodyWeight * wHead);
      }

      // Soft-body Chest overlay (left & right front upper torso)
      if (y > 0.63 && y < 0.80 && z > 0.015) {
        const dxL = x - 0.036;
        const dxR = x + 0.036;
        const dy = y - 0.72;
        const dz = Math.max(0, z - 0.018);
        const fallL = Math.exp(-(dxL * dxL / 0.0018 + dy * dy / 0.0022)) * smoothstep(0.015, 0.055, z);
        const fallR = Math.exp(-(dxR * dxR / 0.0018 + dy * dy / 0.0022)) * smoothstep(0.015, 0.055, z);
        const cW = Math.min(0.82, (fallL + fallR) * 0.85 * Math.min(1, dz * 25));
        if (cW > 0.01) {
          // Scale down existing weights to blend smoothly with breast soft-body bone
          const keep = 1 - cW;
          for (const k of Object.keys(wMap)) wMap[k] *= keep;
          addW(12, fallL >= fallR ? cW : cW * (fallL / Math.max(1e-5, fallL + fallR)));
          addW(13, fallR > fallL ? cW : cW * (fallR / Math.max(1e-5, fallL + fallR)));
        }
      }

      // Soft-body Glute overlay (left & right rear hips)
      if (y > 0.39 && y < 0.56 && z < 0.005) {
        const dxL = x - 0.040;
        const dxR = x + 0.040;
        const dy = y - 0.47;
        const fallL = Math.exp(-(dxL * dxL / 0.0024 + dy * dy / 0.0028)) * smoothstep(0.005, -0.038, z);
        const fallR = Math.exp(-(dxR * dxR / 0.0024 + dy * dy / 0.0028)) * smoothstep(0.005, -0.038, z);
        const gW = Math.min(0.76, (fallL + fallR) * 0.82);
        if (gW > 0.01) {
          const keep = 1 - gW;
          for (const k of Object.keys(wMap)) wMap[k] *= keep;
          addW(14, fallL >= fallR ? gW : gW * (fallL / Math.max(1e-5, fallL + fallR)));
          addW(15, fallR > fallL ? gW : gW * (fallR / Math.max(1e-5, fallL + fallR)));
        }
      }
    }

    // Sort top 4 influences and normalize
    const entries = Object.entries(wMap)
      .map(([k, w]) => [Number(k), w])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);
    let totalW = entries.reduce((acc, e) => acc + e[1], 0);
    if (totalW <= 1e-6) {
      entries.length = 0;
      entries.push([0, 1]);
      totalW = 1;
    }
    for (let j = 0; j < 4; j++) {
      if (j < entries.length) {
        skinIndices[i * 4 + j] = entries[j][0];
        skinWeights[i * 4 + j] = entries[j][1] / totalW;
      } else {
        skinIndices[i * 4 + j] = 0;
        skinWeights[i * 4 + j] = 0;
      }
    }
  }

  bakedGeom.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  bakedGeom.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  const mat = srcMesh.material;
  const skinned = new THREE.SkinnedMesh(bakedGeom, mat);
  skinned.name = 'BikiniGirlSkinned';
  skinned.add(hips);
  const skeleton = new THREE.Skeleton(boneList);
  skinned.bind(skeleton);

  const rootGroup = new THREE.Group();
  rootGroup.add(skinned);
  rootGroup.updateMatrixWorld(true);

  return {
    root: rootGroup,
    bones: {
      hips, spine, spine2, head,
      lUpperArm, lForearm,
      rUpperArm, rForearm,
      lThigh, lCalf,
      rThigh, rCalf,
      lChest, rChest,
      lGlute, rGlute
    }
  };
}

/**
 * Adds dedicated lGlute / rGlute child bones onto an existing SkinnedMesh hierarchy
 * (used on Hinata so both rear cheeks + bikini panty deform smoothly & bounce realistically).
 */
export function enhanceHinataGlutes(modelRoot, hipsBone) {
  if (!hipsBone) return { lGlute: null, rGlute: null };

  modelRoot.updateMatrixWorld(true);
  _invRoot.copy(modelRoot.matrixWorld).invert();

  const hipCharPos = new THREE.Vector3();
  hipsBone.getWorldPosition(hipCharPos).applyMatrix4(_invRoot);

  // Determine normalized total height for scale-invariant radii
  const fullBox = new THREE.Box3().setFromObject(modelRoot);
  const height = Math.max(1e-4, fullBox.max.y - fullBox.min.y);

  // Add glute bones in hips local space (placed behind hips center, left & right)
  const lGlute = new THREE.Bone();
  lGlute.name = 'soft_lGlute';
  const rGlute = new THREE.Bone();
  rGlute.name = 'soft_rGlute';

  const invHips = new THREE.Matrix4().copy(hipsBone.matrixWorld).invert();
  const lWorldPos = hipCharPos.clone().add(new THREE.Vector3(height * 0.042, -height * 0.015, -height * 0.042)).applyMatrix4(modelRoot.matrixWorld);
  const rWorldPos = hipCharPos.clone().add(new THREE.Vector3(-height * 0.042, -height * 0.015, -height * 0.042)).applyMatrix4(modelRoot.matrixWorld);
  lGlute.position.copy(lWorldPos.applyMatrix4(invHips));
  rGlute.position.copy(rWorldPos.applyMatrix4(invHips));

  hipsBone.add(lGlute, rGlute);
  modelRoot.updateMatrixWorld(true);

  const processedSkeletons = new Set();
  const lInv = new THREE.Matrix4().copy(lGlute.matrixWorld).invert();
  const rInv = new THREE.Matrix4().copy(rGlute.matrixWorld).invert();

  modelRoot.traverse((child) => {
    if (!child.isSkinnedMesh || !child.geometry || !child.skeleton) return;
    const skel = child.skeleton;
    let lIdx = skel.bones.indexOf(lGlute);
    let rIdx = skel.bones.indexOf(rGlute);
    if (!processedSkeletons.has(skel) && lIdx === -1) {
      skel.bones.push(lGlute, rGlute);
      skel.boneInverses.push(lInv.clone(), rInv.clone());
      lIdx = skel.bones.length - 2;
      rIdx = skel.bones.length - 1;
      processedSkeletons.add(skel);
    }
    if (lIdx < 0 || rIdx < 0) return;

    // Clone geometry so cached GLTF template isn't mutated
    child.geometry = child.geometry.clone();
    const geom = child.geometry;
    const posAttr = geom.attributes.position;
    const idxAttr = geom.attributes.skinIndex;
    const wtAttr = geom.attributes.skinWeight;
    if (!posAttr || !idxAttr || !wtAttr) return;

    // Re-express each vertex in modelRoot character space via bindMatrix * meshWorld
    const meshToChar = new THREE.Matrix4().multiplyMatrices(_invRoot, child.matrixWorld);

    const spreadX = height * 0.060;
    const spreadY = height * 0.075;
    const backStart = hipCharPos.z - height * 0.005;
    const backFull = hipCharPos.z - height * 0.048;

    for (let i = 0; i < posAttr.count; i++) {
      _vtx.fromBufferAttribute(posAttr, i).applyMatrix4(meshToChar);
      const dy = _vtx.y - (hipCharPos.y - height * 0.012);
      if (Math.abs(dy) > spreadY * 1.4 || _vtx.z > backStart) continue;

      const backFactor = smoothstep(backStart, backFull, _vtx.z);
      if (backFactor <= 0.01) continue;

      const dxL = _vtx.x - height * 0.042;
      const dxR = _vtx.x + height * 0.042;
      const fallL = Math.exp(-(dxL * dxL / (spreadX * spreadX) + dy * dy / (spreadY * spreadY))) * backFactor;
      const fallR = Math.exp(-(dxR * dxR / (spreadX * spreadX) + dy * dy / (spreadY * spreadY))) * backFactor;
      const gW = Math.min(0.68, Math.max(fallL, fallR) * 0.72);
      if (gW <= 0.015) continue;

      const targetBone = fallL >= fallR ? lIdx : rIdx;
      const w0 = wtAttr.getX(i), w1 = wtAttr.getY(i), w2 = wtAttr.getZ(i), w3 = wtAttr.getW(i);
      const i0 = idxAttr.getX(i), i1 = idxAttr.getY(i), i2 = idxAttr.getZ(i), i3 = idxAttr.getW(i);

      // Replace smallest influence with the glute spring bone
      const pairs = [
        [i0, w0 * (1 - gW)],
        [i1, w1 * (1 - gW)],
        [i2, w2 * (1 - gW)],
        [i3, w3 * (1 - gW)]
      ].sort((a, b) => b[1] - a[1]);
      pairs[3] = [targetBone, gW];

      const sum = pairs[0][1] + pairs[1][1] + pairs[2][1] + pairs[3][1];
      const invS = sum > 1e-6 ? 1 / sum : 1;
      idxAttr.setXYZW(i, pairs[0][0], pairs[1][0], pairs[2][0], pairs[3][0]);
      wtAttr.setXYZW(i, pairs[0][1] * invS, pairs[1][1] * invS, pairs[2][1] * invS, pairs[3][1] * invS);
    }
    idxAttr.needsUpdate = true;
    wtAttr.needsUpdate = true;
  });

  return { lGlute, rGlute };
}

/**
 * Second-order damped spring bank for chest (L/R) and glutes (L/R).
 * Reacts physically to jump acceleration, landing shocks, running cadence, and vehicle bumps.
 */
export class SoftBodySpringBank {
  constructor() {
    this.lChest = { p: new THREE.Vector3(), v: new THREE.Vector3() };
    this.rChest = { p: new THREE.Vector3(), v: new THREE.Vector3() };
    this.lGlute = { p: new THREE.Vector3(), v: new THREE.Vector3() };
    this.rGlute = { p: new THREE.Vector3(), v: new THREE.Vector3() };
    this.prevVelY = 0;
    this.stridePhase = 0;
  }

  reset() {
    for (const s of [this.lChest, this.rChest, this.lGlute, this.rGlute]) {
      s.p.set(0, 0, 0);
      s.v.set(0, 0, 0);
    }
    this.prevVelY = 0;
  }

  /**
   * Step spring physics with vertical/lateral acceleration impulses.
   * @param {number} dt
   * @param {object} params
   */
  step(dt, {
    velY = 0,
    speed = 0,
    steer = 0,
    isMoving = false,
    isGrounded = true,
    isSeated = false,
    roadBump = 0,
    landingShock = 0
  }) {
    const safeDt = Math.min(0.045, Math.max(0.001, dt));
    const dvY = (velY - this.prevVelY) / safeDt;
    this.prevVelY = velY;

    if (isMoving && !isSeated) {
      this.stridePhase += safeDt * (speed > 4.5 ? 11.2 : 7.6);
    } else if (isSeated) {
      this.stridePhase += safeDt * Math.min(22, 4 + speed * 0.28);
    } else {
      this.stridePhase += safeDt * 2.1;
    }

    // Clamp acceleration force to realistic physical range
    const accelY = THREE.MathUtils.clamp(dvY + landingShock * 18, -32, 32);
    const strideY = isMoving && isGrounded
      ? Math.sin(this.stridePhase * 2) * (speed > 4.5 ? 6.8 : 2.8)
      : 0;
    const strideSway = isMoving && isGrounded
      ? Math.cos(this.stridePhase) * (speed > 4.5 ? 3.2 : 1.4)
      : 0;

    // Subtle seated vibration + cornering roll + bump bounce
    const carJolt = isSeated
      ? roadBump * 9.5 + Math.sin(this.stridePhase) * Math.min(3.4, speed * 0.045)
      : 0;
    const latForce = isSeated
      ? THREE.MathUtils.clamp(-steer * Math.min(1, speed / 18) * 3.8, -4.5, 4.5)
      : strideSway;

    // Inertia pulls soft tissue opposite to upward acceleration (-accelY)
    const targetForceY = -accelY * 0.14 - strideY * 0.22 - carJolt * 0.22;
    const targetForceZ = Math.abs(targetForceY) * 0.12 + (isMoving ? 0.35 : 0);

    // 2 substeps for crisp, stable underdamped bounce at any FPS
    const subDt = safeDt * 0.5;
    for (let s = 0; s < 2; s++) {
      this._integrate(this.lChest, subDt, latForce + 0.18 * strideSway, targetForceY, targetForceZ, 265, 9.2);
      this._integrate(this.rChest, subDt, latForce - 0.18 * strideSway, targetForceY * 0.96, targetForceZ, 255, 8.9);
      this._integrate(this.lGlute, subDt, latForce * 1.1 + strideSway * 0.45, targetForceY * 1.08, -targetForceZ * 0.8, 225, 8.6);
      this._integrate(this.rGlute, subDt, latForce * 1.1 - strideSway * 0.45, targetForceY * 1.04, -targetForceZ * 0.8, 232, 8.8);
    }
  }

  _integrate(spring, dt, fx, fy, fz, stiffness, damping) {
    const ax = -stiffness * spring.p.x - damping * spring.v.x + fx;
    const ay = -stiffness * spring.p.y - damping * spring.v.y + fy;
    const az = -stiffness * spring.p.z - damping * spring.v.z + fz;
    spring.v.x += ax * dt;
    spring.v.y += ay * dt;
    spring.v.z += az * dt;
    spring.p.x = THREE.MathUtils.clamp(spring.p.x + spring.v.x * dt, -0.028, 0.028);
    spring.p.y = THREE.MathUtils.clamp(spring.p.y + spring.v.y * dt, -0.036, 0.036);
    spring.p.z = THREE.MathUtils.clamp(spring.p.z + spring.v.z * dt, -0.028, 0.028);
  }
}

/**
 * Resets tracked bones (single bones and array chains like hairBack) to bind-pose quaternions.
 */
export function resetBonesToBindPose(bones, bindQuats) {
  for (const [key, entry] of Object.entries(bones)) {
    if (!entry || !bindQuats[key]) continue;
    if (Array.isArray(entry)) {
      const qArr = bindQuats[key];
      for (let i = 0; i < entry.length; i++) {
        if (Array.isArray(entry[i])) {
          for (let j = 0; j < entry[i].length; j++) {
            if (entry[i][j] && qArr[i]?.[j]) entry[i][j].quaternion.copy(qArr[i][j]);
          }
        } else if (entry[i] && qArr[i]) {
          entry[i].quaternion.copy(qArr[i]);
        }
      }
    } else {
      entry.quaternion.copy(bindQuats[key]);
    }
  }
}

/**
 * Second-order postural inertia, turn banking, landing crouch-absorb, and flowing hair dynamics
 * so procedural human characters move with realistic weight, anticipation, and follow-through.
 */
export class HumanPhysicsDriver {
  constructor(phaseOffset = 0) {
    this.time = phaseOffset;
    this.gaitPhase = 0;
    this.moveBlend = 0;
    this.runBlend = 0;
    this.airBlend = 0;
    this.turnRoll = 0;
    this.turnYawVel = 0;
    this.prevYaw = null;

    // 2nd-order COM vertical shock absorption & rebound spring
    this.squatP = 0;
    this.squatV = 0;
    this.prevVelY = 0;
    this.prevSpeed = 0;

    // 2nd-order upper-body inertia springs (torso lag, head bob/nod, shoulder bounce, wrist trail)
    this.spinePitch = 0;
    this.spinePitchV = 0;
    this.headPitch = 0;
    this.headPitchV = 0;
    this.clavBounce = 0;
    this.clavBounceV = 0;
    this.wristLag = 0;
    this.wristLagV = 0;
    this.blinkTimer = 1.2 + (phaseOffset % 2.4);
    this.blinkAmt = 0;

    // 2nd-order hair cascade springs (pitch = front/back whip, roll = left/right sway)
    this.hairPitch = 0;
    this.hairPitchV = 0;
    this.hairRoll = 0;
    this.hairRollV = 0;
  }

  step(dt, {
    speed = 0,
    maxWalkSpeed = 4.2,
    velY = 0,
    yaw = 0,
    inAir = false,
    isSeated = false,
    landingShock = 0
  } = {}) {
    const safeDt = Math.min(0.045, Math.max(0.001, dt));
    this.time += safeDt;

    if (this.prevYaw === null) this.prevYaw = yaw;
    let dy = yaw - this.prevYaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.prevYaw = yaw;
    const rawYawRate = dy / safeDt;
    this.turnYawVel = THREE.MathUtils.lerp(this.turnYawVel, THREE.MathUtils.clamp(rawYawRate, -6, 6), 1 - Math.exp(-10 * safeDt));

    const accelFwd = THREE.MathUtils.clamp((speed - this.prevSpeed) / safeDt, -18, 18);
    this.prevSpeed = speed;

    const targetMove = !isSeated && !inAir && speed > 0.15 ? THREE.MathUtils.clamp(speed / maxWalkSpeed, 0, 1) : 0;
    const targetRun = !isSeated && !inAir && speed > maxWalkSpeed * 1.15
      ? THREE.MathUtils.clamp((speed - maxWalkSpeed * 1.15) / 3.5, 0, 1)
      : 0;
    this.moveBlend = THREE.MathUtils.lerp(this.moveBlend, targetMove, 1 - Math.exp(-12 * safeDt));
    this.runBlend = THREE.MathUtils.lerp(this.runBlend, targetRun, 1 - Math.exp(-9 * safeDt));
    this.airBlend = THREE.MathUtils.lerp(this.airBlend, inAir ? 1 : 0, 1 - Math.exp(-14 * safeDt));

    const gaitRate = THREE.MathUtils.lerp(6.2, 9.4, this.runBlend) * (0.45 + 0.55 * Math.max(this.moveBlend, this.runBlend));
    if (this.moveBlend > 0.02 && !isSeated) {
      this.gaitPhase += safeDt * gaitRate;
    }

    const wantLean = THREE.MathUtils.clamp(-this.turnYawVel * 0.055 * (0.25 + 0.75 * this.moveBlend), -0.22, 0.22);
    this.turnRoll = THREE.MathUtils.lerp(this.turnRoll, wantLean, 1 - Math.exp(-9 * safeDt));

    // Real landing compression spring
    if (landingShock > 0.05) {
      this.squatV += landingShock * 1.85;
      this.clavBounceV += landingShock * 0.95;
      this.headPitchV += landingShock * 1.25;
      this.spinePitchV += landingShock * 0.90;
    }
    const sqAcc = -140 * this.squatP - 15.5 * this.squatV;
    this.squatV += sqAcc * safeDt;
    this.squatP = THREE.MathUtils.clamp(this.squatP + this.squatV * safeDt, -0.18, 0.48);

    // Torso, head, clavicle & wrist inertial reaction springs
    const dvY = THREE.MathUtils.clamp((velY - this.prevVelY) / safeDt, -28, 28);
    this.prevVelY = velY;

    const spTarget = THREE.MathUtils.clamp(-accelFwd * 0.008, -0.10, 0.10);
    this.spinePitchV += (95 * (spTarget - this.spinePitch) - 11.5 * this.spinePitchV) * safeDt;
    this.spinePitch = THREE.MathUtils.clamp(this.spinePitch + this.spinePitchV * safeDt, -0.18, 0.22);

    const hdTarget = THREE.MathUtils.clamp(dvY * 0.004 - accelFwd * 0.006, -0.14, 0.14);
    this.headPitchV += (115 * (hdTarget - this.headPitch) - 12.2 * this.headPitchV) * safeDt;
    this.headPitch = THREE.MathUtils.clamp(this.headPitch + this.headPitchV * safeDt, -0.22, 0.22);

    const clTarget = inAir ? -0.05 : Math.sin(this.gaitPhase * 2) * (0.015 * this.moveBlend + 0.025 * this.runBlend);
    this.clavBounceV += (130 * (clTarget - this.clavBounce) - 11.0 * this.clavBounceV - dvY * 0.012) * safeDt;
    this.clavBounce = THREE.MathUtils.clamp(this.clavBounce + this.clavBounceV * safeDt, -0.16, 0.18);

    const armDrive = Math.cos(this.gaitPhase) * (0.08 * this.moveBlend + 0.16 * this.runBlend);
    this.wristLagV += (120 * (armDrive - this.wristLag) - 10.5 * this.wristLagV) * safeDt;
    this.wristLag = THREE.MathUtils.clamp(this.wristLag + this.wristLagV * safeDt, -0.26, 0.26);

    // Natural human blinking cycle (~3.4s - 4.4s interval, ~140ms blink duration)
    this.blinkTimer -= safeDt;
    if (this.blinkTimer <= 0) this.blinkTimer = 3.2 + ((Math.sin(this.time * 7.3) + 1) * 0.7);
    this.blinkAmt = this.blinkTimer < 0.14 ? Math.sin((this.blinkTimer / 0.14) * Math.PI) : 0;

    // Secondary hair pendulum dynamics (gravity + wind drag + jump inertia + turn sway)
    const windPitch = isSeated ? 0.05 : -Math.min(0.45, speed * 0.045) + (inAir ? THREE.MathUtils.clamp(-velY * 0.045, -0.35, 0.45) : 0);
    const windRoll = -this.turnYawVel * 0.045 + Math.sin(this.gaitPhase) * (0.04 * this.moveBlend + 0.05 * this.runBlend);
    const hpAcc = 78 * (windPitch - this.hairPitch) - 7.8 * this.hairPitchV - dvY * 0.025;
    const hrAcc = 72 * (windRoll - this.hairRoll) - 7.4 * this.hairRollV;
    this.hairPitchV += hpAcc * safeDt;
    this.hairRollV += hrAcc * safeDt;
    this.hairPitch = THREE.MathUtils.clamp(this.hairPitch + this.hairPitchV * safeDt, -0.65, 0.55);
    this.hairRoll = THREE.MathUtils.clamp(this.hairRoll + this.hairRollV * safeDt, -0.45, 0.45);
  }
}

/**
 * Applies cascading 2nd-order secondary spring motion across ALL hair chains, lower tips, and forehead bangs.
 */
function applyHairPhysics(root, bones, driver, bendBoneFn, isSeated) {
  const waveT = driver.time * 4.2;
  const applyChain = (chain, sideBias, pitchScale, rollScale) => {
    if (!Array.isArray(chain) || chain.length === 0) return;
    for (let i = 0; i < chain.length; i++) {
      const b = chain[i];
      if (!b) continue;
      const tipFrac = (i + 1) / chain.length;
      const flutter = Math.sin(waveT - i * 0.65 + sideBias) * (0.018 + driver.runBlend * 0.045 + driver.airBlend * 0.035);
      const seatLift = isSeated ? -0.06 * tipFrac : 0;
      const pAng = (driver.hairPitch * pitchScale * tipFrac) + flutter + seatLift;
      const rAng = (driver.hairRoll * rollScale * tipFrac) + Math.cos(waveT * 0.8 - i * 0.5 + sideBias) * 0.016 * driver.moveBlend;
      bendBoneFn(root, b, _charRight, pAng);
      bendBoneFn(root, b, _charFwd, rAng, false);
    }
  };
  applyChain(bones.hairBack, 0, 0.62, 0.52);
  applyChain(bones.hairL, 1.1, 0.45, 0.48);
  applyChain(bones.hairR, 2.4, 0.45, 0.48);
  if (Array.isArray(bones.hairTips)) {
    for (let i = 0; i < bones.hairTips.length; i++) {
      applyChain(bones.hairTips[i], 0.4 * i, 0.55, 0.42);
    }
  }
  if (Array.isArray(bones.hairBangs)) {
    for (let i = 0; i < bones.hairBangs.length; i++) {
      applyChain(bones.hairBangs[i], 0.7 * i, 0.22, 0.16);
    }
  }
}

function applyFingersAndEyelids(root, bones, curlAmount, driver, bendBoneFn) {
  const applyHandCurl = (fingerChain, signSide) => {
    if (!Array.isArray(fingerChain)) return;
    for (let i = 0; i < fingerChain.length; i++) {
      const b = fingerChain[i];
      if (!b) continue;
      // Gentle anatomical finger curl around local Z/X finger flexion axis
      bendBoneFn(root, b, _charFwd, signSide * curlAmount);
      bendBoneFn(root, b, _charRight, curlAmount * 0.35, false);
    }
  };
  applyHandCurl(bones.lFingers, 1);
  applyHandCurl(bones.rFingers, -1);

  if (driver && driver.blinkAmt > 0.02) {
    const blinkAng = driver.blinkAmt * 0.42;
    if (bones.lEyelid) bendBoneFn(root, bones.lEyelid, _charRight, blinkAng);
    if (bones.rEyelid) bendBoneFn(root, bones.rEyelid, _charRight, blinkAng);
  }
}

/**
 * Procedural 3-phase parkour barrier vault / wall-jump limbs (hand plant -> hurdle vault -> landing absorb).
 */
export function applyWallJumpLimbs({
  root,
  bones,
  poseType = 'procedural_tpose',
  u = 0,
  driver = null,
  bendBoneFn
}) {
  if (!root || !bones || !bendBoneFn) return;
  const t = THREE.MathUtils.clamp(u, 0, 1);
  const isProc = poseType !== 'animated';
  const armRestZ = poseType === 'procedural_tpose' ? 1.13 : poseType === 'procedural_apose' ? 0.44 : 0;

  // Stage weights:
  // plant (0..0.38): reach hands up/forward to barrier crest while driving lead knee up to wall
  // vault (0.22..0.78): lean chest over crest, press arms past hips, tuck knees high to clear rail
  // land  (0.66..1.00): open legs cleanly for landing & absorb impact
  const plant = Math.sin(THREE.MathUtils.clamp(t / 0.38, 0, 1) * Math.PI);
  const vault = Math.sin(THREE.MathUtils.clamp((t - 0.22) / 0.56, 0, 1) * Math.PI);
  const landPrep = THREE.MathUtils.clamp((t - 0.66) / 0.34, 0, 1);
  const absorb = Math.sin(THREE.MathUtils.clamp((t - 0.80) / 0.20, 0, 1) * Math.PI);

  if (isProc) {
    const clavDrop = 0.04;
    const clavLift = plant * 0.16 - vault * 0.08;
    if (bones.lClavicle) bendBoneFn(root, bones.lClavicle, _charFwd, -clavDrop + clavLift);
    if (bones.rClavicle) bendBoneFn(root, bones.rClavicle, _charFwd, clavDrop - clavLift);
  }

  const torsoLean = plant * 0.22 + vault * 0.46 + absorb * 0.22 - landPrep * 0.10;
  if (isProc && bones.lowerSpine) {
    bendBoneFn(root, bones.lowerSpine, _charRight, torsoLean * 0.35);
    if (bones.spine) bendBoneFn(root, bones.spine, _charRight, torsoLean * 0.35);
    if (bones.spine2) bendBoneFn(root, bones.spine2, _charRight, torsoLean * 0.30);
  } else if (bones.spine2) {
    bendBoneFn(root, bones.spine2, _charRight, torsoLean * 0.78);
  }
  if (bones.spine2) {
    bendBoneFn(root, bones.spine2, _charUp, vault * 0.16 - absorb * 0.04);
  }

  if (isProc && bones.neck) bendBoneFn(root, bones.neck, _charRight, -torsoLean * 0.32);
  if (bones.head) {
    bendBoneFn(root, bones.head, _charRight, -torsoLean * (isProc ? 0.48 : 0.62) - plant * 0.10);
    bendBoneFn(root, bones.head, _charUp, -vault * 0.12);
  }

  const lArmPitch = -1.62 * plant + 0.32 * vault - 0.56 * Math.sin(landPrep * Math.PI * 0.75);
  const rArmPitch = -1.48 * plant + 0.24 * vault - 0.50 * Math.sin(landPrep * Math.PI * 0.75);
  const armSplay = 0.08 + vault * 0.18 + landPrep * 0.22;
  if (bones.lUpperArm) {
    bendBoneFn(root, bones.lUpperArm, _charFwd, armRestZ > 0 ? -armRestZ + armSplay : armSplay);
    bendBoneFn(root, bones.lUpperArm, _charRight, lArmPitch);
  }
  if (bones.rUpperArm) {
    bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ > 0 ? armRestZ - armSplay : -armSplay);
    bendBoneFn(root, bones.rUpperArm, _charRight, rArmPitch);
  }
  const lElbow = -0.42 * plant - 0.96 * vault - 0.46 * (landPrep + absorb * 0.4);
  const rElbow = -0.52 * plant - 0.92 * vault - 0.46 * (landPrep + absorb * 0.4);
  if (bones.lForearm) bendBoneFn(root, bones.lForearm, _charRight, lElbow);
  if (bones.rForearm) bendBoneFn(root, bones.rForearm, _charRight, rElbow);

  const lHip = -0.95 * plant - 1.24 * vault - 0.38 * absorb;
  const rHip = 0.22 * plant - 1.05 * vault - 0.32 * absorb;
  const lKnee = 1.28 * plant + 1.62 * vault + 0.76 * absorb;
  const rKnee = 0.55 * plant + 1.48 * vault + 0.72 * absorb;
  if (bones.lThigh) {
    bendBoneFn(root, bones.lThigh, _charRight, lHip);
    bendBoneFn(root, bones.lThigh, _charFwd, -0.05 - vault * 0.08);
  }
  if (bones.rThigh) {
    bendBoneFn(root, bones.rThigh, _charRight, rHip);
    bendBoneFn(root, bones.rThigh, _charFwd, 0.05 + vault * 0.08);
  }
  if (bones.lCalf) bendBoneFn(root, bones.lCalf, _charRight, lKnee);
  if (bones.rCalf) bendBoneFn(root, bones.rCalf, _charRight, rKnee);

  if (isProc) {
    if (bones.lAnkle) bendBoneFn(root, bones.lAnkle, _charRight, 0.26 * (plant + vault) - 0.28 * absorb);
    if (bones.rAnkle) bendBoneFn(root, bones.rAnkle, _charRight, 0.22 * (plant + vault) - 0.28 * absorb);
    applyFingersAndEyelids(root, bones, 0.52 * plant + 0.25 * vault, driver, bendBoneFn);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
  }
}

/**
 * Procedural biomechanical animation for clip-less skeletons (Hinata T-pose, Moto Driver A-pose).
 */
export function applyProceduralBodyPose({
  root,
  bones,
  bindQuats,
  bindPos,
  poseType,
  animState, // 'idle' | 'walk' | 'run' | 'air' | 'cute' | 'thrown' | 'getup' | 'seated'
  phase,
  cutePhase = 0,
  cuteJumpAmp = 0,
  velY = 0,
  driver = null,
  bendBoneFn
}) {
  if (!root || !bones || poseType === 'animated') return;

  resetBonesToBindPose(bones, bindQuats);
  if (bones.hips && bindPos?.hips) bones.hips.position.copy(bindPos.hips);

  const isTpose = poseType === 'procedural_tpose';
  const clavDrop = isTpose ? 0.04 : 0.04;
  const armRestZ = isTpose ? 1.13 : poseType === 'procedural_apose' ? 0.44 : 0.05;

  const setShouldersRest = (lRollExtra = 0, rRollExtra = 0, lYaw = 0, rYaw = 0) => {
    if (bones.lClavicle) {
      bendBoneFn(root, bones.lClavicle, _charFwd, -clavDrop + lRollExtra);
      if (Math.abs(lYaw) > 0.001) bendBoneFn(root, bones.lClavicle, _charUp, lYaw);
    }
    if (bones.rClavicle) {
      bendBoneFn(root, bones.rClavicle, _charFwd, clavDrop + rRollExtra);
      if (Math.abs(rYaw) > 0.001) bendBoneFn(root, bones.rClavicle, _charUp, rYaw);
    }
  };

  if (animState === 'seated') {
    if (isTpose && bones.lClavicle && bones.rClavicle) {
      setShouldersRest(0.03, -0.03);
    }
    applyFingersAndEyelids(root, bones, 0.48, driver, bendBoneFn);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, true);
    return;
  }

  if (animState === 'thrown') {
    const flail = Math.sin(phase * 12.5);
    setShouldersRest(0.18, -0.18);
    bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + 0.72 + flail * 0.35);
    bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - 0.72 + flail * 0.35);
    bendBoneFn(root, bones.lForearm, _charRight, -0.65);
    bendBoneFn(root, bones.rForearm, _charRight, -0.65);
    bendBoneFn(root, bones.lThigh, _charRight, -0.45 + flail * 0.30);
    bendBoneFn(root, bones.rThigh, _charRight, -0.45 - flail * 0.30);
    bendBoneFn(root, bones.lCalf, _charRight, 0.72);
    bendBoneFn(root, bones.rCalf, _charRight, 0.72);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
    return;
  }

  if (animState === 'getup') {
    setShouldersRest();
    bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + 0.25);
    bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - 0.25);
    bendBoneFn(root, bones.lUpperArm, _charRight, -0.55);
    bendBoneFn(root, bones.rUpperArm, _charRight, -0.55);
    bendBoneFn(root, bones.spine2, _charRight, 0.28);
    bendBoneFn(root, bones.lThigh, _charRight, -0.55);
    bendBoneFn(root, bones.rThigh, _charRight, -0.25);
    bendBoneFn(root, bones.lCalf, _charRight, 0.65);
    bendBoneFn(root, bones.rCalf, _charRight, 0.35);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
    return;
  }

  if (animState === 'cute') {
    const t = driver ? driver.time : phase;
    const breath = Math.sin(t * 2.1);
    const weightShift = Math.sin(t * 0.95);
    const crouchWeight = cutePhase > Math.PI * 1.56 && cutePhase < Math.PI * 1.96
      ? Math.sin(((cutePhase - Math.PI * 1.56) / (Math.PI * 0.40)) * Math.PI)
      : 0;
    const airFactor = Math.min(1, cuteJumpAmp * 3.4);
    const squatAbsorb = (driver ? driver.squatP * 0.55 : 0) + crouchWeight * 0.46;

    // Realistic pelvis & multi-segment spine anticipation + airborne arc
    if (bones.hips) {
      bendBoneFn(root, bones.hips, _charFwd, weightShift * 0.032 * (1 - airFactor));
      bendBoneFn(root, bones.hips, _charUp, weightShift * 0.045 * (1 - airFactor));
    }
    bendBoneFn(root, bones.lowerSpine || bones.spine, _charRight, squatAbsorb * 0.24 - airFactor * 0.08);
    bendBoneFn(root, bones.spine2, _charRight, squatAbsorb * 0.22 - airFactor * 0.08 + 0.025 * breath);
    bendBoneFn(root, bones.spine2, _charFwd, -weightShift * 0.025 * (1 - airFactor));

    // Subtle human neck stabilization & lively glance
    bendBoneFn(root, bones.neck, _charRight, -0.06 * squatAbsorb + 0.04 * airFactor);
    bendBoneFn(root, bones.head, _charFwd, 0.11 * airFactor - weightShift * 0.022);
    bendBoneFn(root, bones.head, _charRight, 0.12 * crouchWeight - 0.07 * airFactor);
    bendBoneFn(root, bones.head, _charUp, Math.sin(t * 0.65) * 0.06 * (1 - airFactor));

    // Knees, hips & plantarflexed toes during hop
    const kneeBend = airFactor * 0.68 + squatAbsorb * 1.05 + 0.06;
    const hipBend = -(airFactor * 0.36 + squatAbsorb * 0.58 + 0.03);
    bendBoneFn(root, bones.lThigh, _charRight, hipBend + weightShift * 0.03 * (1 - airFactor));
    bendBoneFn(root, bones.rThigh, _charRight, hipBend - weightShift * 0.03 * (1 - airFactor));
    bendBoneFn(root, bones.lCalf, _charRight, kneeBend);
    bendBoneFn(root, bones.rCalf, _charRight, kneeBend * (airFactor > 0.1 ? 0.88 : 1));
    bendBoneFn(root, bones.lAnkle, _charRight, 0.34 * airFactor - 0.24 * squatAbsorb);
    bendBoneFn(root, bones.rAnkle, _charRight, 0.34 * airFactor - 0.24 * squatAbsorb);

    // Scapula & natural hanging/lifting arms with forearm follow-through
    setShouldersRest(airFactor * 0.14 - 0.04 * crouchWeight, -airFactor * 0.14 + 0.04 * crouchWeight);
    const armLift = airFactor * 0.68 + 0.035 * breath;
    bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + armLift);
    bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - armLift);
    bendBoneFn(root, bones.lUpperArm, _charRight, 0.22 * crouchWeight - 0.28 * airFactor);
    bendBoneFn(root, bones.rUpperArm, _charRight, 0.22 * crouchWeight - 0.28 * airFactor);
    bendBoneFn(root, bones.lForearm, _charRight, -0.24 - 0.55 * airFactor - 0.22 * crouchWeight);
    bendBoneFn(root, bones.rForearm, _charRight, -0.24 - 0.55 * airFactor - 0.22 * crouchWeight);
    bendBoneFn(root, bones.lHand, _charUp, -0.18);
    bendBoneFn(root, bones.rHand, _charUp, 0.18);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
    return;
  }

  if (animState === 'walljump') {
    const u = THREE.MathUtils.clamp(phase, 0, 1);
    const hipTuck = Math.sin(THREE.MathUtils.clamp((u - 0.16) / 0.62, 0, 1) * Math.PI) * 0.07;
    if (bones.hips) {
      shiftBoneInCharSpace(root, bones.hips, _charUp, 1.66, hipTuck);
    }
    applyWallJumpLimbs({
      root,
      bones,
      poseType,
      u,
      driver,
      bendBoneFn
    });
    return;
  }

  if (animState === 'air') {
    const jumpArc = THREE.MathUtils.clamp(-velY * 0.08, -0.35, 0.38);
    bendBoneFn(root, bones.hips, _charRight, -0.08 + jumpArc * 0.18);
    bendBoneFn(root, bones.spine2, _charRight, 0.12 - jumpArc * 0.12);
    bendBoneFn(root, bones.spine2, _charFwd, driver ? driver.turnRoll * 0.5 : 0);

    setShouldersRest(0.04, -0.04);
    bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + 0.10);
    bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - 0.10);
    bendBoneFn(root, bones.lUpperArm, _charRight, -0.45 + jumpArc * 0.35);
    bendBoneFn(root, bones.rUpperArm, _charRight, -0.25 - jumpArc * 0.35);
    bendBoneFn(root, bones.lForearm, _charRight, -0.78);
    bendBoneFn(root, bones.rForearm, _charRight, -0.78);

    bendBoneFn(root, bones.lThigh, _charRight, -0.62 + jumpArc * 0.4);
    bendBoneFn(root, bones.rThigh, _charRight, -0.18 - jumpArc * 0.4);
    bendBoneFn(root, bones.lCalf, _charRight, 0.92);
    bendBoneFn(root, bones.rCalf, _charRight, 0.46);
    bendBoneFn(root, bones.lAnkle, _charRight, 0.28);
    bendBoneFn(root, bones.rAnkle, _charRight, 0.22);
    bendBoneFn(root, bones.lToes, _charRight, -0.18);
    bendBoneFn(root, bones.rToes, _charRight, -0.14);
    applyFingersAndEyelids(root, bones, 0.25, driver, bendBoneFn);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
    return;
  }

  if (animState === 'walk' || animState === 'run') {
    const p = driver ? driver.gaitPhase : phase;
    const isRun = animState === 'run';
    const runF = driver ? driver.runBlend : (isRun ? 1 : 0);
    const mF = driver ? driver.moveBlend : 1;
    // Tight athletic/catwalk stride spread (no overly wide leg gap)
    const catwalkF = mF * (1 - runF);
    const stride = (0.35 + 0.24 * runF) * mF;
    const kneeFlex = (0.62 + 0.56 * runF) * mF;
    const armSwing = (0.28 + 0.42 * runF) * mF;
    const turnRoll = driver ? driver.turnRoll : 0;
    const squat = driver ? driver.squatP * 0.45 : 0;

    const s = Math.sin(p);
    const armLag = Math.sin(p - 0.52);

    // Graceful catwalk hip sway + twist (stronger feminine hip figure-8 during walk, taut athletic drive when sprinting)
    if (bones.hips) {
      bendBoneFn(root, bones.hips, _charUp, s * (0.14 - 0.02 * runF) * mF);
      bendBoneFn(root, bones.hips, _charFwd, -s * (0.082 - 0.032 * runF) * mF + turnRoll * 0.55, false);
      bendBoneFn(root, bones.hips, _charRight, -0.02 * catwalkF + 0.06 * runF - squat * 0.2, false);
      const strideDropY = -Math.abs(s) * (0.035 + 0.032 * runF) * mF - squat * 0.16;
      const latWeightShiftX = s * (0.030 - 0.008 * runF) * mF;
      shiftBoneInCharSpace(root, bones.hips, _charUp, 1.66, strideDropY);
      shiftBoneInCharSpace(root, bones.hips, _charRight, 1.66, latWeightShiftX);
    }

    // Multi-segment counter-twist & poise: proud upright catwalk spine when walking, forward sprint lean + inertial pitch lag
    const twistTotal = -s * (0.17 - 0.02 * runF) * mF;
    const spineInertial = driver ? driver.spinePitch : 0;
    const headInertial = driver ? driver.headPitch : 0;
    const clavBounce = driver ? driver.clavBounce : 0;
    const wristLag = driver ? driver.wristLag : 0;
    const leanFwd = (0.015 * catwalkF + 0.17 * runF) + squat * 0.35 + spineInertial;
    const torsoCounterRoll = s * 0.045 * catwalkF + turnRoll * 0.65;
    bendBoneFn(root, bones.lowerSpine, _charUp, twistTotal * 0.25);
    bendBoneFn(root, bones.lowerSpine, _charRight, leanFwd * 0.35, false);
    bendBoneFn(root, bones.spine, _charUp, twistTotal * 0.35);
    bendBoneFn(root, bones.spine, _charRight, leanFwd * 0.35, false);
    bendBoneFn(root, bones.spine2, _charUp, twistTotal * 0.40);
    bendBoneFn(root, bones.spine2, _charRight, leanFwd * 0.30, false);
    bendBoneFn(root, bones.spine2, _charFwd, torsoCounterRoll, false);

    // Vestibulo-ocular neck & head poise stabilization with inertial nod
    bendBoneFn(root, bones.neck, _charUp, -twistTotal * 0.45);
    bendBoneFn(root, bones.head, _charUp, -twistTotal * 0.35 + (driver ? THREE.MathUtils.clamp(driver.turnYawVel * 0.04, -0.18, 0.18) : 0));
    bendBoneFn(root, bones.head, _charRight, -leanFwd * 0.55 + headInertial, false);
    bendBoneFn(root, bones.head, _charFwd, -torsoCounterRoll * 0.7, false);

    // Balanced natural leg spacing (~20% wider than tight centerline so shoes/ankles clear cleanly while keeping graceful stride)
    // Note: around +Z (_charFwd), -angle brings L leg (+X) inward (-X), +angle brings R leg (-X) inward (+X)
    const thighAdduct = (0.055 * catwalkF + 0.045 * runF) * mF;
    bendBoneFn(root, bones.lThigh, _charRight, -s * stride - squat * 0.45);
    bendBoneFn(root, bones.lThigh, _charFwd, -thighAdduct, false);
    bendBoneFn(root, bones.rThigh, _charRight, s * stride - squat * 0.45);
    bendBoneFn(root, bones.rThigh, _charFwd, thighAdduct, false);

    const lSwingClear = Math.max(0, -Math.cos(p - 0.55)) * kneeFlex;
    const rSwingClear = Math.max(0, Math.cos(p - 0.55)) * kneeFlex;
    const lStanceFlex = Math.max(0, Math.sin(p - 0.2)) * (0.14 + 0.10 * runF) * mF;
    const rStanceFlex = Math.max(0, -Math.sin(p - 0.2)) * (0.14 + 0.10 * runF) * mF;
    bendBoneFn(root, bones.lCalf, _charRight, 0.05 + lSwingClear + lStanceFlex + squat * 0.85);
    bendBoneFn(root, bones.lCalf, _charFwd, thighAdduct * 0.25, false);
    bendBoneFn(root, bones.rCalf, _charRight, 0.05 + rSwingClear + rStanceFlex + squat * 0.85);
    bendBoneFn(root, bones.rCalf, _charFwd, -thighAdduct * 0.25, false);

    // Plantarflex on toe push-off & dorsiflex before heel strike + forefoot toe roll
    bendBoneFn(root, bones.lAnkle, _charRight, Math.sin(p - 0.4) * 0.28 * mF);
    bendBoneFn(root, bones.rAnkle, _charRight, -Math.sin(p - 0.4) * 0.28 * mF);
    bendBoneFn(root, bones.lToes, _charRight, -Math.max(0, Math.sin(p - 0.35)) * 0.38 * mF);
    bendBoneFn(root, bones.rToes, _charRight, -Math.max(0, -Math.sin(p - 0.35)) * 0.38 * mF);

    // Scapula swing + bounce + natural outward shoulder clearance + delayed forearm & wrist follow-through
    setShouldersRest(clavBounce, -clavBounce, -s * 0.07 * mF, -s * 0.07 * mF);
    const swingOutClear = 0.06 * mF + 0.04 * runF;
    bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + swingOutClear);
    bendBoneFn(root, bones.lUpperArm, _charRight, s * armSwing, false);
    bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - swingOutClear);
    bendBoneFn(root, bones.rUpperArm, _charRight, -s * armSwing, false);

    const baseElbow = 0.12 * catwalkF + 0.62 * runF;
    const lElbow = -(baseElbow + Math.max(0, -armLag) * (0.20 + 0.32 * runF)) * mF - 0.10;
    const rElbow = -(baseElbow + Math.max(0, armLag) * (0.20 + 0.32 * runF)) * mF - 0.10;
    bendBoneFn(root, bones.lForearm, _charRight, lElbow);
    bendBoneFn(root, bones.rForearm, _charRight, rElbow);
    bendBoneFn(root, bones.lHand, _charFwd, 0.06);
    bendBoneFn(root, bones.lHand, _charRight, wristLag, false);
    bendBoneFn(root, bones.rHand, _charFwd, -0.06);
    bendBoneFn(root, bones.rHand, _charRight, -wristLag, false);

    applyFingersAndEyelids(root, bones, 0.16 * catwalkF + 0.42 * runF, driver, bendBoneFn);
    if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
    return;
  }

  // Real Human Contrapposto Idle: slow weight shift between feet, soft knee relax, gentle breathing, blink & finger poise
  const t = driver ? driver.time : phase;
  const breath = Math.sin(t * 1.75);
  const hipShift = Math.sin(t * 0.62);
  const headLook = Math.sin(t * 0.41) * 0.08 + Math.sin(t * 0.92) * 0.03;
  const squat = driver ? driver.squatP * 0.55 : 0;
  const clavBounce = driver ? driver.clavBounce : 0;
  const headInertial = driver ? driver.headPitch : 0;

  if (bones.hips) {
    bendBoneFn(root, bones.hips, _charFwd, hipShift * 0.035);
    bendBoneFn(root, bones.hips, _charUp, hipShift * 0.038, false);
    bendBoneFn(root, bones.hips, _charRight, squat * 0.25, false);
    shiftBoneInCharSpace(root, bones.hips, _charRight, 1.66, hipShift * 0.020);
    shiftBoneInCharSpace(root, bones.hips, _charUp, 1.66, -Math.abs(hipShift) * 0.010 - squat * 0.14);
  }

  bendBoneFn(root, bones.lowerSpine, _charFwd, -hipShift * 0.018);
  bendBoneFn(root, bones.spine, _charRight, 0.018 * breath + squat * 0.25);
  bendBoneFn(root, bones.spine2, _charRight, 0.028 * breath + squat * 0.22);
  bendBoneFn(root, bones.spine2, _charFwd, -hipShift * 0.020, false);
  bendBoneFn(root, bones.spine2, _charUp, -hipShift * 0.032, false);

  bendBoneFn(root, bones.neck, _charUp, headLook * 0.35);
  bendBoneFn(root, bones.head, _charUp, headLook * 0.65);
  bendBoneFn(root, bones.head, _charRight, -0.02 * breath + headInertial, false);
  bendBoneFn(root, bones.head, _charFwd, -hipShift * 0.018, false);

  // One knee softly relaxes as weight shifts onto the other leg (feet naturally close together)
  const lRelax = Math.max(0, -hipShift) * 0.07 + 0.03 + squat * 0.85;
  const rRelax = Math.max(0, hipShift) * 0.07 + 0.03 + squat * 0.85;
  bendBoneFn(root, bones.lThigh, _charRight, -lRelax * 0.55);
  bendBoneFn(root, bones.rThigh, _charRight, -rRelax * 0.55);
  bendBoneFn(root, bones.lThigh, _charFwd, -0.012, false);
  bendBoneFn(root, bones.rThigh, _charFwd, 0.012, false);
  bendBoneFn(root, bones.lCalf, _charRight, lRelax);
  bendBoneFn(root, bones.rCalf, _charRight, rRelax);
  bendBoneFn(root, bones.lToes, _charRight, -0.04 * squat);
  bendBoneFn(root, bones.rToes, _charRight, -0.04 * squat);

  // Clavicles relax gently & arms drape cleanly OUTSIDE hips with natural ~10cm clearance
  setShouldersRest(0.014 * breath + clavBounce, -0.014 * breath - clavBounce);
  bendBoneFn(root, bones.lUpperArm, _charFwd, -armRestZ + 0.02 * breath);
  bendBoneFn(root, bones.rUpperArm, _charFwd, armRestZ - 0.02 * breath);
  bendBoneFn(root, bones.lUpperArm, _charRight, 0.04 + 0.02 * hipShift, false);
  bendBoneFn(root, bones.rUpperArm, _charRight, 0.04 - 0.02 * hipShift, false);
  bendBoneFn(root, bones.lForearm, _charRight, -0.22 - 0.025 * breath);
  bendBoneFn(root, bones.rForearm, _charRight, -0.22 - 0.025 * breath);
  bendBoneFn(root, bones.lHand, _charFwd, 0.05);
  bendBoneFn(root, bones.rHand, _charFwd, -0.05);

  applyFingersAndEyelids(root, bones, 0.14 + 0.03 * breath, driver, bendBoneFn);
  if (driver) applyHairPhysics(root, bones, driver, bendBoneFn, false);
}
