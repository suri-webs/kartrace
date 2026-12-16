import * as THREE from 'three';
import { SURFACE } from './TrackLoader.js';

// Realistic 6-speed gearbox ceilings calibrated to track scale & AI pack
const GEAR_MAX_SPEEDS = [0, 12, 21, 30, 39, 47, 54];
// Car length is 3.2m; display scale maps controllable track speed to sporty km/h readout
export const SPEED_DISPLAY_SCALE = 1.85;

export class CarPhysics {
  constructor({ track, trackProgress, gearbox = 'auto', paceScale = 1.0, carProfile = null }) {
    this.track = track;
    this.trackProgress = trackProgress;
    this.gearbox = gearbox;
    this.paceScale = paceScale;
    this.carProfile = carProfile || {};

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.angularVel = 0;

    this.gear = 1;
    this.rpm = 1100;
    this.shiftCooldown = 0;
    this.steerAngle = 0;
    this.surface = SURFACE.ROAD;
    this.pitch = 0;
    this.roll = 0;
    this.braking = false;
    this.slipAmount = 0;
    this.curbRumble = 0;
    this.lastWallImpact = 0;
    this.justFellHazard = null;
    this.damage = 0;
    this.damageCooldown = 0;
    this.damageRecoveryDelay = 0;
    this.hintIndex = -1;

    // Crash rollover / barrel-roll state
    this.airHeight = 0;
    this.airVelY = 0;
    this.flipRoll = 0;
    this.flipRollVel = 0;
    this.frozenTimer = 0;
    this.flipPitch = 0;
    this.flipPitchVel = 0;
    this.upsideDownTimer = 0;
    this.prevGroundY = null;
    this.groundVertVel = 0;
    this.landingPitchKick = 0;
    this.throttleLevel = 0;

    this.groundNormal = new THREE.Vector3(0, 1, 0);
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._probeOrigin = new THREE.Vector3();
    this._probeDir = new THREE.Vector3();
  }

  setTrack(track, trackProgress) {
    this.track = track;
    this.trackProgress = trackProgress;
    this.hintIndex = -1;
  }

  setCarProfile(carProfile) {
    this.carProfile = carProfile || {};
  }

  resetToPose(pos, yaw) {
    this.position.copy(pos);
    const proj = this.trackProgress.project(this.position, -1);
    this.hintIndex = proj.index;
    const ground = this.track.sampleGround(pos.x, Math.max(pos.y + 4, proj.roadRefY + 3), pos.z);
    if (ground && ground.y >= proj.roadRefY - 3.0) {
      this.position.y = ground.y;
      this.groundNormal.copy(ground.normal);
    } else {
      this.position.y = proj.roadRefY;
    }
    this.yaw = yaw;
    this.velocity.set(0, 0, 0);
    this.angularVel = 0;
    this.gear = 1;
    this.rpm = 1100;
    this.shiftCooldown = 0;
    this.steerAngle = 0;
    this.airHeight = 0;
    this.airVelY = 0;
    this.flipRoll = 0;
    this.flipRollVel = 0;
    this.frozenTimer = 0;
    this.flipPitch = 0;
    this.flipPitchVel = 0;
    this.upsideDownTimer = 0;
    this.prevGroundY = this.position.y;
    this.groundVertVel = 0;
    this.landingPitchKick = 0;
    this.throttleLevel = 0;
    this.damage = 0;
    this.damageCooldown = 0;
    this.damageRecoveryDelay = 0;
  }

  shiftUp() {
    if (this.gearbox === 'manual' && this.gear < 6) this.gear++;
  }

  shiftDown() {
    if (this.gearbox === 'manual' && this.gear > -1) {
      if (this.gear === 1) this.gear = 0;
      else if (this.gear === 0) this.gear = -1;
      else this.gear--;
    }
  }

  _resolveWallCollision(dirX, dirZ, distLimit) {
    this._probeDir.set(dirX, 0, dirZ).normalize();
    const baseY = this.position.y + this.airHeight;
    this._probeOrigin.set(this.position.x, baseY + 0.72, this.position.z);
    const highHit = this.track.probeWall(this._probeOrigin, this._probeDir, distLimit);
    this._probeOrigin.set(this.position.x, baseY + 0.30, this.position.z);
    const lowHit = this.track.probeWall(this._probeOrigin, this._probeDir, distLimit);

    let hit = highHit;
    if (lowHit && lowHit.face) {
      const lnx = lowHit.face.normal.x;
      const lnz = lowHit.face.normal.z;
      const lny = Math.abs(lowHit.face.normal.y);
      // Accept low bumper-height hit on genuine vertical/angled side walls (even concrete rails 0.35-0.65m tall)
      if (Math.hypot(lnx, lnz) > 0.25 && lny < 0.78) {
        if (!hit || lowHit.distance < hit.distance) {
          hit = lowHit;
        }
      }
    }

    if (hit && hit.face) {
      const pushOut = distLimit - hit.distance;
      let nx = hit.face.normal.x;
      let nz = hit.face.normal.z;
      const nl = Math.hypot(nx, nz);
      if (nl > 0.05) {
        nx /= nl;
        nz /= nl;
        if (nx * this._probeDir.x + nz * this._probeDir.z > 0) {
          nx = -nx;
          nz = -nz;
        }
        this.position.x += nx * (pushOut + 0.06);
        this.position.z += nz * (pushOut + 0.06);

        const vn = this.velocity.x * nx + this.velocity.z * nz;
        if (vn < 0) {
          const impactSpd = Math.abs(vn);
          if (impactSpd > 2.2) {
            if (impactSpd > 5.0) {
              this.lastWallImpact = Math.max(this.lastWallImpact, Math.min(1, impactSpd / 22));
            }
            if (impactSpd > 7.5 && this.damageCooldown <= 0) {
              this.damage = Math.min(1, this.damage + Math.min(0.28, (impactSpd - 6.5) / 55));
              this.damageCooldown = 0.38;
              this.damageRecoveryDelay = 5.5;
            }
            this.velocity.x -= 1.04 * vn * nx;
            this.velocity.z -= 1.04 * vn * nz;
            this.velocity.multiplyScalar(Math.max(0.95, 1 - impactSpd * 0.008));
          } else {
            // Pure tangential wall slide at low normal speed so car never wedges or stalls at 0-2 km/h
            this.velocity.x -= vn * nx;
            this.velocity.z -= vn * nz;
          }

          // Realistic directional crash flip: head-on pitches nose/tail; side/corner hit rolls car onto side/roof
          if (impactSpd > 14.5 && this.airHeight < 0.25) {
            const fwdDot = Math.abs(nx * this._forward.x + nz * this._forward.z);
            const sideDot = nx * this._right.x + nz * this._right.z;
            const sideSign = sideDot >= 0 ? -1 : 1;
            const severity = THREE.MathUtils.clamp((impactSpd - 14.5) / 40, 0.2, 1.0);

            this.airVelY = Math.max(this.airVelY, 2.0 + severity * 3.4);
            if (fwdDot > 0.65) {
              // Head-on / rear impact lifts rear/front into a realistic pitch flip + slight twist
              const hitDirSign = (nx * this._forward.x + nz * this._forward.z) < 0 ? 1 : -1;
              this.flipPitchVel += hitDirSign * (3.2 + severity * 3.6);
              this.flipRollVel += sideSign * (1.8 + severity * 2.4);
            } else {
              // Side or glancing barrier impact trips the suspension into a realistic rollover (90-180 deg)
              this.flipRollVel += sideSign * (3.4 + severity * 4.0);
              this.flipPitchVel += (Math.random() - 0.5) * 1.4;
            }
          }
        }
        return true;
      }
    }
    return false;
  }

  applyWeaponHit(dirX = 0, dirZ = 1, weaponId = 'rocket') {
    if (weaponId === 'snowball') {
      this.frozenTimer = 2.4;
      this.velocity.multiplyScalar(0.25);
      return;
    }
    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len;
    const nz = dirZ / len;
    const impulse = weaponId === 'rocket' ? 12.5 : 10.0;
    this.velocity.x += nx * impulse;
    this.velocity.z += nz * impulse;
    this.airVelY = Math.max(this.airVelY, weaponId === 'rocket' ? 5.6 : 4.2);
    this.flipRollVel += (Math.random() > 0.5 ? 1 : -1) * 4.8;
    this.flipPitchVel += (Math.random() - 0.5) * 3.0;
    this.damage = Math.min(1, this.damage + (weaponId === 'rocket' ? 0.48 : 0.38));
    this.damageRecoveryDelay = 6.5;
    this.lastWallImpact = Math.max(this.lastWallImpact, 0.85);
  }

  step(dt, input, aiCars = []) {
    this.justFellHazard = null;
    if (this.damageCooldown > 0) this.damageCooldown = Math.max(0, this.damageCooldown - dt);
    if (this.damage > 0) {
      if (this.damageRecoveryDelay > 0) this.damageRecoveryDelay = Math.max(0, this.damageRecoveryDelay - dt);
      else this.damage = Math.max(0, this.damage - dt * 0.055);
    }
    if (this.frozenTimer > 0) {
      this.frozenTimer = Math.max(0, this.frozenTimer - dt);
    }
    const isFrozen = this.frozenTimer > 0;
    const throttle = isFrozen
      ? 0
      : (typeof input.throttleAmount === 'number' ? THREE.MathUtils.clamp(input.throttleAmount, 0, 1) : (input.throttle ? 1 : 0));
    const brakeInput = isFrozen
      ? 1
      : (typeof input.brakeAmount === 'number' ? THREE.MathUtils.clamp(input.brakeAmount, 0, 1) : (input.brake ? 1 : 0));
    const handbrake = !isFrozen && input.handbrake ? 1 : 0;
    const steerInput = isFrozen
      ? 0
      : (typeof input.steer === 'number' ? THREE.MathUtils.clamp(input.steer, -1, 1) : (input.left ? 1 : 0) - (input.right ? 1 : 0));

    this._forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    const forwardSpeed = this.velocity.x * this._forward.x + this.velocity.z * this._forward.z;
    const lateralSpeed = this.velocity.x * this._right.x + this.velocity.z * this._right.z;
    const speedMag = Math.hypot(forwardSpeed, lateralSpeed);

    // Reference true road deck height from centerline so raycast NEVER starts underneath road
    const curProj = this.trackProgress.project(this.position, this.hintIndex);
    this.hintIndex = curProj.index;
    const roadRefY = curProj.roadRefY;
    const rayStartY = Math.max(this.position.y + 2.0, roadRefY + 3.0);

    // 4-wheel ground sampling from safely above road deck
    const wheelOffsets = [
      [0.82, 1.5],
      [-0.82, 1.5],
      [0.82, -1.2],
      [-0.82, -1.2]
    ];
    let avgY = 0;
    let hits = 0;
    let roadHits = 0;
    let roadSumY = 0;
    let curbHits = 0;
    let offHits = 0;
    const wheelY = [roadRefY, roadRefY, roadRefY, roadRefY];

    for (let i = 0; i < 4; i++) {
      const [wxLocal, wzLocal] = wheelOffsets[i];
      const wx = this.position.x + this._right.x * wxLocal + this._forward.x * wzLocal;
      const wz = this.position.z + this._right.z * wxLocal + this._forward.z * wzLocal;
      const g = this.track.sampleGround(wx, rayStartY, wz);
      if (g && g.y >= roadRefY - 5.2) {
        wheelY[i] = g.y;
        avgY += g.y;
        hits++;
        if (g.surface === SURFACE.ROAD) {
          roadHits++;
          roadSumY += g.y;
        } else if (g.surface === SURFACE.CURB) {
          curbHits++;
          roadSumY += g.y;
        } else {
          offHits++;
        }
      }
    }

    const mapCfg = this.trackProgress?.mapConfig;

    if (hits > 0) {
      // Prefer road/curb height if any wheel is on tarmac/curb so micro-seams never drop car
      const validSurfaceHits = roadHits + curbHits;
      avgY = validSurfaceHits > 0 ? roadSumY / validSurfaceHits : avgY / hits;
      // Also sample center chassis ground height so convex curbs/banked crowns never swallow tires
      const centerG = this.track.sampleGround(this.position.x, rayStartY, this.position.z);
      if (centerG && centerG.y >= roadRefY - 5.2 && (centerG.surface === SURFACE.ROAD || centerG.surface === SURFACE.CURB)) {
        avgY = Math.max(avgY, centerG.y);
      }
      // Only rescue from genuine under-world gaps, never override valid banked road/curb raycasts
      if (validSurfaceHits === 0 && curProj.distanceFromCenter < 24 && avgY < roadRefY - 4.8) {
        avgY = roadRefY;
      }

      const prevUpVel = this.groundVertVel || 0;
      if (this.prevGroundY === null) this.prevGroundY = avgY;
      const clampedDt = Math.max(0.001, dt);
      const rawGroundVel = (avgY - this.prevGroundY) / clampedDt;
      if (Math.abs(rawGroundVel) < 28) {
        this.groundVertVel = THREE.MathUtils.lerp(this.groundVertVel || 0, rawGroundVel, 1 - Math.exp(-16 * clampedDt));
      }
      this.prevGroundY = avgY;

      const worldYBefore = this.position.y + this.airHeight;
      const diff = avgY - this.position.y;
      const launchUpVel = Math.max(prevUpVel, -(this.slopePitch || 0) * forwardSpeed);
      const projectedWorldY = worldYBefore + Math.max(0, launchUpVel) * clampedDt - 10.0 * clampedDt * clampedDt;
      const isLedgeDrop = diff < -0.55 && forwardSpeed > 1.5;
      const isCrestPop = forwardSpeed > 13 && projectedWorldY - avgY > 0.36 && launchUpVel > 4.5;
      const crestLaunch =
        this.airHeight <= 0.02 &&
        Math.abs(this.flipRoll) < 0.5 &&
        (isCrestPop || isLedgeDrop);

      if (crestLaunch) {
        // Ballistic ramp/crest/cliff launch preserving upward & forward ramp momentum at all speeds
        this.airHeight = Math.max(0.08, worldYBefore - avgY);
        const minRampPop = diff < -2.0 && forwardSpeed > 7.5
          ? THREE.MathUtils.clamp(forwardSpeed * 0.22, 1.8, 5.2)
          : (isCrestPop ? 2.2 : 0.0);
        this.airVelY = THREE.MathUtils.clamp(Math.max(launchUpVel, minRampPop), -1.5, 8.5);
        this.position.y = avgY;
      } else if (Math.abs(diff) < 1.8) {
        this.position.y = THREE.MathUtils.lerp(this.position.y, avgY, 1 - Math.exp(-32 * dt));
        if (this.airHeight > 0.01) {
          this.airHeight = Math.max(0, worldYBefore - this.position.y);
        }
      } else {
        this.position.y = avgY;
        if (this.airHeight > 0.01) {
          this.airHeight = Math.max(0, worldYBefore - this.position.y);
        }
      }
      this.velocity.y = 0;

      const frontY = (wheelY[0] + wheelY[1]) * 0.5;
      const rearY = (wheelY[2] + wheelY[3]) * 0.5;
      const leftY = (wheelY[0] + wheelY[2]) * 0.5;
      const rightY = (wheelY[1] + wheelY[3]) * 0.5;

      const targetSlopePitch =
        this.airHeight > 0.22
          ? THREE.MathUtils.clamp(Math.atan2(-this.airVelY, Math.max(8, Math.abs(forwardSpeed))), -0.32, 0.22)
          : THREE.MathUtils.clamp(Math.atan2(rearY - frontY, 2.7), -0.30, 0.30);
      const targetSlopeRoll =
        this.airHeight > 0.22
          ? 0
          : THREE.MathUtils.clamp(Math.atan2(leftY - rightY, 1.64), -0.32, 0.32);
      const attitudeRate = this.airHeight > 0.22 ? 5.5 : 14.0;
      this.slopePitch = THREE.MathUtils.lerp(this.slopePitch || 0, targetSlopePitch, 1 - Math.exp(-attitudeRate * dt));
      this.slopeRoll = THREE.MathUtils.lerp(this.slopeRoll || 0, targetSlopeRoll, 1 - Math.exp(-attitudeRate * dt));
    } else {
      if (mapCfg?.hazardWaterY != null) {
        // Open water / abyss off bridge: let gravity pull the car down into the pond before respawning
        const fallFloor = mapCfg.hazardWaterY - 0.65;
        const worldYBefore = this.position.y + this.airHeight;
        this.position.y = fallFloor;
        this.airHeight = Math.max(0.02, worldYBefore - fallFloor);
        this.prevGroundY = fallFloor;
      } else {
        // Fallback: keep cleanly on roadRefY if off mesh
        this.position.y = THREE.MathUtils.lerp(this.position.y, roadRefY, 1 - Math.exp(-24 * dt));
        if (curProj.distanceFromCenter < 24 && this.position.y < roadRefY - 1.5) {
          this.position.y = roadRefY;
        }
        this.prevGroundY = this.position.y;
      }
      offHits = 4;
    }

    const isAirborne = this.airHeight > 0.22;

    if (offHits >= 2) this.surface = SURFACE.OFFTRACK;
    else if (curbHits >= 1) this.surface = SURFACE.CURB;
    else this.surface = SURFACE.ROAD;

    const carPhys = this.carProfile || {};
    const surfaceGrip =
      this.surface === SURFACE.ROAD
        ? 1.0
        : this.surface === SURFACE.CURB
          ? 0.96
          : Math.min(1.0, 0.92 * (carPhys.offroadGripScale ?? 1.0));
    const rollingDrag =
      this.surface === SURFACE.ROAD ? 0.004 : this.surface === SURFACE.CURB ? 0.005 : 0.006;
    this.curbRumble = this.surface === SURFACE.CURB && speedMag > 6 ? Math.min(1, speedMag / 40) : 0;

    const speedScale = (mapCfg?.speedScale ?? 1.0) * (this.paceScale ?? 1.0) * (carPhys.topSpeedScale ?? 1.0);
    const accelScale = (mapCfg?.accelScale ?? 1.0) * (this.paceScale ?? 1.0) * (carPhys.accelScale ?? 1.0);

    // 6-speed gearbox scaled smoothly per map
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    if (this.gearbox === 'auto') {
      if (!isFrozen && brakeInput && forwardSpeed < 1.0) {
        this.gear = -1;
      } else if (throttle && forwardSpeed > -0.5 && this.gear < 1) {
        this.gear = 1;
      } else if (this.gear >= 1 && this.shiftCooldown <= 0) {
        const upshiftSpeed = GEAR_MAX_SPEEDS[this.gear] * speedScale * 0.88;
        const downshiftSpeed = this.gear > 1 ? GEAR_MAX_SPEEDS[this.gear - 1] * speedScale * 0.68 : -1;
        if (this.gear < 6 && forwardSpeed >= upshiftSpeed) {
          this.gear++;
          this.shiftCooldown = 0.14;
        } else if (this.gear > 1 && forwardSpeed < downshiftSpeed) {
          this.gear--;
          this.shiftCooldown = 0.14;
        }
      }
    }

    // Power & aero drag calibrated to each map's speedScale with progressive pedal ramp
    let driveForce = 0;
    this.braking = false;
    const isFlipped = Math.abs(this.flipRoll) > 1.15 || Math.abs(this.flipPitch) > 1.15;
    const wantDrive = (throttle || (input.boost && !brakeInput)) && !isFlipped && !isAirborne && this.gear >= 1;
    const throttleRate = wantDrive ? 5.2 : 13.0;
    this.throttleLevel = THREE.MathUtils.lerp(
      this.throttleLevel || 0,
      wantDrive ? 1 : 0,
      1 - Math.exp(-throttleRate * dt)
    );

    if (isFrozen) {
      this.braking = true;
      if (!isAirborne) {
        if (Math.abs(forwardSpeed) > 0.35) {
          driveForce = -Math.sign(forwardSpeed) * 26.0 * surfaceGrip;
        } else {
          this.velocity.x *= Math.exp(-14 * dt);
          this.velocity.z *= Math.exp(-14 * dt);
        }
      }
    } else if (!isFlipped && !isAirborne && this.gear === -1) {
      const reverseLimit = -10.5 * speedScale;
      if (brakeInput) {
        if (forwardSpeed > reverseLimit) {
          driveForce = -9.5 * accelScale;
        }
      } else if (throttle && forwardSpeed < -0.4) {
        driveForce = 20.0 * accelScale;
        this.braking = true;
      }
    } else if (!isFlipped && !isAirborne && this.gear >= 1) {
      const boostMul = input.boost && forwardSpeed > 2 ? (carPhys.boostMul ?? 1.28) : 1.0;
      if (throttle || (input.boost && !brakeInput)) {
        const maxGearSpd = GEAR_MAX_SPEEDS[this.gear] * speedScale;
        const topLimit = (input.boost ? 61.0 : 53.6) * speedScale;
        const speedRatio = THREE.MathUtils.clamp(forwardSpeed / Math.max(10, 53.6 * speedScale), 0, 1);
        const pedalMul = input.boost ? 1.0 : this.throttleLevel * throttle;
        const accelPower = THREE.MathUtils.lerp(13.5, 5.6, Math.pow(speedRatio, 0.75)) * accelScale * boostMul * pedalMul;
        if (forwardSpeed < topLimit && (this.gearbox === 'auto' || forwardSpeed < maxGearSpd * 1.02 || input.boost)) {
          driveForce = accelPower * (this.surface === SURFACE.OFFTRACK ? 0.94 : 1.0);
        }
      }
      if (brakeInput > 0) {
        this.braking = true;
        if (forwardSpeed > 0.5) {
          driveForce -= 32.0 * (carPhys.brakeScale ?? 1.0) * surfaceGrip * brakeInput;
        } else if (this.gearbox === 'auto') {
          this.gear = -1;
        }
      }
    }

    if (handbrake && !isAirborne && speedMag > 0.5) {
      this.braking = true;
      driveForce -= Math.sign(forwardSpeed) * 13.0 * surfaceGrip;
    }

    // Calibrated aerodynamic drag: cap top speed cleanly, but keep coasting smooth so car never slows down abruptly on its own
    const invS2 = 1 / Math.max(0.10, speedScale * speedScale);
    const coastFactor = isAirborne ? 0.08 : !throttle && !brakeInput && !handbrake ? 0.14 : 1.0;
    const aeroDrag = 0.00095 * invS2 * forwardSpeed * Math.abs(forwardSpeed) * coastFactor;
    const rollResist = isAirborne ? 0 : rollingDrag * forwardSpeed * 4.2 * coastFactor;
    const netForwardAccel = driveForce - aeroDrag - rollResist;

    let newForward = forwardSpeed + netForwardAccel * dt;
    if (!isAirborne && !throttle && !brakeInput && Math.abs(newForward) < 0.25) {
      newForward = 0;
    }

    // Sub-stepped Real-Car Dynamic Bicycle Model (frame-rate independent, natural understeer/oversteer, zero twitch)
    const speedDenom = Math.max(18, 54 * speedScale);
    const tireSubSteps = Math.max(1, Math.min(8, Math.ceil(dt * 120)));
    const subDt = dt / tireSubSteps;
    const Lf = 1.32;
    const Lr = 1.40;
    const wheelbase = Lf + Lr;
    const Iz = carPhys.inertiaZ ?? 1.18;
    const brakeBias = brakeInput && forwardSpeed > 1 ? 0.12 : throttle && !brakeInput ? -0.05 : 0;

    for (let stepIdx = 0; stepIdx < tireSubSteps; stepIdx++) {
      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      const lx = Math.cos(this.yaw);
      const lz = -Math.sin(this.yaw);
      const vFwd = this.velocity.x * fx + this.velocity.z * fz;
      const vLat = this.velocity.x * lx + this.velocity.z * lz;
      const spd = Math.hypot(vFwd, vLat);

      const speedNorm = THREE.MathUtils.clamp(spd / speedDenom, 0, 1);
      const maxSteer = THREE.MathUtils.lerp(carPhys.maxSteerLow ?? 0.56, carPhys.maxSteerHigh ?? 0.21, Math.pow(speedNorm, 0.68));
      const targetSteer = steerInput * maxSteer;
      const steerSmooth = steerInput !== 0 ? (carPhys.steerSmooth ?? 7.2) : 13.0;
      this.steerAngle = THREE.MathUtils.lerp(this.steerAngle, targetSteer, 1 - Math.exp(-steerSmooth * subDt));

      this.velocity.x += fx * (netForwardAccel * subDt);
      this.velocity.z += fz * (netForwardAccel * subDt);

      if (isAirborne) {
        this.angularVel *= Math.exp(-1.5 * subDt);
        this.yaw += this.angularVel * subDt;
      } else if (spd < 1.5) {
        const kinOmega = (vFwd / wheelbase) * Math.tan(this.steerAngle);
        this.angularVel = THREE.MathUtils.lerp(this.angularVel, kinOmega, 1 - Math.exp(-14 * subDt));
        this.yaw += this.angularVel * subDt;
        const nFx = Math.sin(this.yaw);
        const nFz = Math.cos(this.yaw);
        const nLx = Math.cos(this.yaw);
        const nLz = -Math.sin(this.yaw);
        const curFwd = this.velocity.x * nFx + this.velocity.z * nFz;
        const dampedLat = (this.velocity.x * nLx + this.velocity.z * nLz) * Math.exp(-12 * subDt);
        this.velocity.x = nFx * curFwd + nLx * dampedLat;
        this.velocity.z = nFz * curFwd + nLz * dampedLat;
      } else {
        const absFwd = Math.max(2.0, Math.abs(vFwd));
        const vLatF = vLat + this.angularVel * Lf;
        const vLatR = vLat - this.angularVel * Lr;
        const effSteer = vFwd >= 0 ? this.steerAngle : -this.steerAngle;
        const alphaF = effSteer - Math.atan2(vLatF, absFwd);
        const alphaR = -Math.atan2(vLatR, absFwd);

        const baseGripF = carPhys.gripF ?? 17.5;
        const baseGripR = carPhys.gripR ?? 18.2;
        const maxGripF = baseGripF * surfaceGrip * (1 + brakeBias);
        const maxGripR = (handbrake ? Math.min(12.0, baseGripR * 0.66) : baseGripR) * surfaceGrip * (1 - brakeBias);
        const stiffF = carPhys.stiffF ?? 6.4;
        const baseStiffR = carPhys.stiffR ?? 7.0;
        const stiffR = handbrake ? baseStiffR * 0.60 : baseStiffR;

        const fyF = maxGripF * Math.tanh(stiffF * alphaF);
        const fyR = maxGripR * Math.tanh(stiffR * alphaR);

        const yawAccel = (fyF * Lf - fyR * Lr) / Iz;
        this.angularVel += yawAccel * subDt;
        this.angularVel *= Math.exp(-0.8 * subDt);

        const midYaw = this.yaw + this.angularVel * subDt * 0.5;
        this.yaw += this.angularVel * subDt;
        const mLx = Math.cos(midYaw);
        const mLz = -Math.sin(midYaw);
        const totalLatAccel = fyF + fyR;
        this.velocity.x += mLx * (totalLatAccel * subDt);
        this.velocity.z += mLz * (totalLatAccel * subDt);
      }
    }

    this._forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    const postFwd = this.velocity.x * this._forward.x + this.velocity.z * this._forward.z;
    const postLat = this.velocity.x * this._right.x + this.velocity.z * this._right.z;
    newForward = postFwd;
    if (!isAirborne && (isFrozen || (!throttle && !brakeInput)) && Math.hypot(postFwd, postLat) < 0.3) {
      newForward = 0;
      this.velocity.set(0, 0, 0);
      this.angularVel *= 0.5;
    }

    const postSpd = Math.hypot(postFwd, postLat);
    const slipRatio = Math.abs(postLat) / Math.max(5.5, postSpd);
    this.slipAmount = THREE.MathUtils.clamp(
      slipRatio * 2.1 + (handbrake && postSpd > 5 ? 0.42 : 0),
      0,
      1
    );

    // Swept sub-stepped movement + multi-angle barrier collision (fast & anti-tunneling)
    this.lastWallImpact = 0;
    const moveStepX = this.velocity.x * dt;
    const moveStepZ = this.velocity.z * dt;
    const stepLen = Math.hypot(moveStepX, moveStepZ);
    const substeps = stepLen > 1.2 ? 2 : 1;

    for (let s = 0; s < substeps; s++) {
      const sx = moveStepX / substeps;
      const sz = moveStepZ / substeps;
      const sLen = Math.hypot(sx, sz);

      if (sLen > 0.005) {
        this._resolveWallCollision(sx, sz, sLen + 1.68);
      }

      this.position.x += this.velocity.x * (dt / substeps);
      this.position.z += this.velocity.z * (dt / substeps);

      this._resolveWallCollision(this._forward.x, this._forward.z, 1.72);
      this._resolveWallCollision(this._right.x, this._right.z, 0.90);
      this._resolveWallCollision(-this._right.x, -this._right.z, 0.90);
      if (newForward < -0.5) {
        this._resolveWallCollision(-this._forward.x, -this._forward.z, 1.70);
      }
    }

    // Track corridor safety barrier using exact perpendicular centerline distance (smooth wall slide, zero snap)
    const proj = this.trackProgress.project(this.position, this.hintIndex);
    this.hintIndex = proj.index;
    const maxCorridor =
      typeof mapCfg?.getMaxCorridorWidth === 'function'
        ? mapCfg.getMaxCorridorWidth(proj.index, proj)
        : (mapCfg?.maxCorridorWidth ?? 24);

    if (proj.distanceFromCenter > maxCorridor) {
      let cx = proj.point.x - this.position.x;
      let cz = proj.point.z - this.position.z;
      const cl = Math.hypot(cx, cz) || 1;
      cx /= cl;
      cz /= cl;
      const push = proj.distanceFromCenter - maxCorridor;
      this.position.x += cx * push;
      this.position.z += cz * push;
      const vn = this.velocity.x * cx + this.velocity.z * cz;
      if (vn < 0) {
        const imp = Math.abs(vn);
        this.lastWallImpact = Math.max(this.lastWallImpact, Math.min(1, imp / 22));
        this.velocity.x -= 1.03 * vn * cx;
        this.velocity.z -= 1.03 * vn * cz;
        this.velocity.multiplyScalar(Math.max(0.94, 1 - imp * 0.008));
      }
    }

    // Realistic Car-to-Car momentum transfer & AI knockback
    for (const ai of aiCars) {
      const dx = this.position.x - ai.position.x;
      const dz = this.position.z - ai.position.z;
      const dist = Math.hypot(dx, dz);
      const minSep = 2.55;
      if (dist > 0.01 && dist < minSep) {
        const nx = dx / dist;
        const nz = dz / dist;
        const overlap = minSep - dist;
        // Split separation 50/50 so hitting an AI car visibly shoves it aside
        this.position.x += nx * overlap * 0.5;
        this.position.z += nz * overlap * 0.5;
        ai.position.x -= nx * overlap * 0.5;
        ai.position.z -= nz * overlap * 0.5;

        const relVn = (this.velocity.x - ai.velocity.x) * nx + (this.velocity.z - ai.velocity.z) * nz;
        if (relVn < 0) {
          const hitSpd = Math.abs(relVn);
          const impulse = hitSpd * 0.95;
          const selfMass = carPhys.massScale ?? 1.0;
          const aiMass = ai.physics?.carProfile?.massScale ?? 1.0;
          const selfKnock = THREE.MathUtils.clamp(aiMass / Math.max(0.5, selfMass), 0.72, 1.35);
          const aiKnock = THREE.MathUtils.clamp(selfMass / Math.max(0.5, aiMass), 0.72, 1.35);
          // Player reacts proportionally to vehicle mass
          this.velocity.x += nx * impulse * 0.65 * selfKnock;
          this.velocity.z += nz * impulse * 0.65 * selfKnock;
          this.velocity.multiplyScalar(0.92);
          // AI visibly gets knocked sideways AND flips/barrel-rolls on hard ramming!
          ai.applyImpact(-nx, -nz, Math.max(4.5, impulse * 1.25 * aiKnock), hitSpd);
          // Hard high-speed T-bone/corner collision flips/tilts player car realistically
          if (hitSpd > 18 && this.airHeight < 0.2) {
            const sideSign = (nx * this._right.x + nz * this._right.z) >= 0 ? -1 : 1;
            const sev = THREE.MathUtils.clamp((hitSpd - 18) / 35, 0.2, 1.0);
            this.airVelY = Math.max(this.airVelY, 1.8 + sev * 2.8);
            this.flipRollVel += sideSign * (2.8 + sev * 3.2);
          }
          if (hitSpd > 8.5 && this.damageCooldown <= 0) {
            this.damage = Math.min(1, this.damage + Math.min(0.24, (hitSpd - 7.5) / 60));
            this.damageCooldown = 0.38;
            this.damageRecoveryDelay = 5.5;
          }
          this.lastWallImpact = Math.max(this.lastWallImpact, Math.min(1, hitSpd / 18));
        }
      }
    }

    // Smooth RPM curve (scaled cleanly per map ceiling)
    const gCeilBase = (this.gear >= 1 ? GEAR_MAX_SPEEDS[this.gear] * speedScale * 0.9 : 16 * speedScale);
    const gearFloor = this.gear >= 1 ? GEAR_MAX_SPEEDS[this.gear - 1] * speedScale * 0.52 : 0;
    const gearCeil = Math.max(gearFloor + 4, gCeilBase);
    const gearFrac = THREE.MathUtils.clamp(
      (Math.abs(newForward) - gearFloor) / Math.max(4, gearCeil - gearFloor),
      0,
      1.05
    );
    const targetRpm = 1150 + gearFrac * 6000 + (throttle && speedMag < 2 ? 1800 : 0);
    this.rpm = THREE.MathUtils.lerp(this.rpm, THREE.MathUtils.clamp(targetRpm, 950, 7400), 1 - Math.exp(-14 * dt));

    this.landingPitchKick = THREE.MathUtils.lerp(this.landingPitchKick || 0, 0, 1 - Math.exp(-10 * dt));
    const dynamicPitch = -netForwardAccel * 0.0026 + this.landingPitchKick;
    const dynamicRoll = isAirborne ? 0 : (this.angularVel * speedMag) * 0.0032 * (carPhys.rollFactor ?? 1.0);
    this.pitch = (this.slopePitch || 0) + THREE.MathUtils.clamp(dynamicPitch, -0.065, 0.085);
    this.roll = (this.slopeRoll || 0) + THREE.MathUtils.clamp(dynamicRoll, -0.075, 0.075);

    // Step realistic gravity, ground bounce & roof-scrape rollover physics
    if (this.airHeight > 0 || this.airVelY > 0) {
      this.airVelY -= 20.0 * dt;
      this.airHeight += this.airVelY * dt;
      if (this.airHeight <= 0) {
        const preLandVelY = this.airVelY;
        this.airHeight = 0;
        this.landingPitchKick = THREE.MathUtils.clamp(-preLandVelY * 0.011, 0.015, 0.09);
        if (preLandVelY < -4.2) {
          this.airVelY = -preLandVelY * 0.22; // Heavy realistic chassis bounce
          if (preLandVelY < -10.5) {
            this.lastWallImpact = Math.max(this.lastWallImpact, Math.min(0.65, -preLandVelY / 20));
          }
          // Scrub angular spin on tarmac hit
          this.flipRollVel *= 0.65;
          this.flipPitchVel *= 0.55;
        } else {
          this.airVelY = 0;
        }
      }
      this.flipRoll += this.flipRollVel * dt;
      this.flipPitch += this.flipPitchVel * dt;
    } else {
      this.flipRoll += this.flipRollVel * dt;
      this.flipPitch += this.flipPitchVel * dt;
      this.flipRollVel *= Math.exp(-5.8 * dt);
      this.flipPitchVel *= Math.exp(-7.5 * dt);

      while (this.flipRoll > Math.PI) this.flipRoll -= Math.PI * 2;
      while (this.flipRoll < -Math.PI) this.flipRoll += Math.PI * 2;
      while (this.flipPitch > Math.PI) this.flipPitch -= Math.PI * 2;
      while (this.flipPitch < -Math.PI) this.flipPitch += Math.PI * 2;

      if (Math.abs(this.flipRoll) > 1.15 || Math.abs(this.flipPitch) > 1.15) {
        // Scraping on roof/side slows car realistically and settles flat at ~PI (roof)
        this.velocity.multiplyScalar(Math.exp(-2.8 * dt));
        if (Math.abs(this.flipRoll) > 1.8) {
          const roofTarget = this.flipRoll >= 0 ? Math.PI : -Math.PI;
          this.flipRoll = THREE.MathUtils.lerp(this.flipRoll, roofTarget, 1 - Math.exp(-6 * dt));
        }
        this.flipPitch = THREE.MathUtils.lerp(this.flipPitch, 0, 1 - Math.exp(-6 * dt));

        this.upsideDownTimer += dt;
        if (this.upsideDownTimer >= 3.0) {
          // Auto-right cleanly after 3 seconds upside-down
          this.flipRoll = THREE.MathUtils.lerp(this.flipRoll, 0, 1 - Math.exp(-8 * dt));
          this.flipPitch = THREE.MathUtils.lerp(this.flipPitch, 0, 1 - Math.exp(-8 * dt));
          if (Math.abs(this.flipRoll) < 0.06 && Math.abs(this.flipPitch) < 0.06) {
            this.flipRoll = 0;
            this.flipPitch = 0;
            this.upsideDownTimer = 0;
          }
        }
      } else {
        this.upsideDownTimer = 0;
        this.flipRoll = THREE.MathUtils.lerp(this.flipRoll, 0, 1 - Math.exp(-11 * dt));
        this.flipPitch = THREE.MathUtils.lerp(this.flipPitch, 0, 1 - Math.exp(-11 * dt));
      }
    }

    if (mapCfg?.hazardWaterY != null && hits === 0 && (this.position.y + this.airHeight) <= mapCfg.hazardWaterY + 0.12) {
      const splashPos = this.position.clone().setY(mapCfg.hazardWaterY + 0.12);
      const count = this.trackProgress.count;
      const backSteps = mapCfg.hazardRespawnBack ?? 10;
      const safeIdx = this.trackProgress.isPointToPoint
        ? Math.max(0, this.hintIndex - backSteps)
        : (this.hintIndex - backSteps + count) % count;
      const safePt = this.trackProgress.points[safeIdx];
      const safeTan = this.trackProgress.tangents[safeIdx];
      const safeYaw = Math.atan2(safeTan.x, safeTan.z);
      const preservedDmg = this.damage;
      this.resetToPose(safePt, safeYaw);
      this.damage = preservedDmg;
      this.velocity.set(Math.sin(safeYaw) * 6, 0, Math.cos(safeYaw) * 6);
      this.justFellHazard = { pos: splashPos };
    }

    return {
      speedKmh: Math.round(speedMag * 3.6 * SPEED_DISPLAY_SCALE),
      signedSpeedMs: newForward,
      speedMs: speedMag,
      gear: this.gear,
      rpm: this.rpm,
      surface: this.surface,
      slip: this.slipAmount,
      curbRumble: this.curbRumble,
      wallImpact: this.lastWallImpact,
      flipPitch: this.flipPitch,
      flipRoll: this.flipRoll,
      airHeight: this.airHeight,
      damage: this.damage,
      justFellHazard: this.justFellHazard
    };
  }
}
