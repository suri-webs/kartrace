import * as THREE from 'three';
import { SURFACE } from './TrackLoader.js';
import { WEATHER_RAIN } from './WeatherRain.js';

// Realistic 6-speed gearbox ratios calibrated for progressive real-car acceleration through every gear
const GEAR_MAX_SPEEDS = [0, 11.5, 20.5, 29.5, 38.5, 46.5, 54.0];
// Car length is 3.2m; display scale maps controllable track speed to sporty km/h readout
export const SPEED_DISPLAY_SCALE = 1.85;

export class CarPhysics {
  constructor({ track, trackProgress, gearbox = 'auto', paceScale = 1.0, carProfile = null, isAI = false }) {
    this.track = track;
    this.trackProgress = trackProgress;
    this.gearbox = gearbox;
    this.paceScale = paceScale;
    this.carProfile = carProfile || {};
    this.isAI = Boolean(isAI);
    this._groundTick = 0;
    this._groundHitsMask = [false, false, false, false];
    this._groundSurfaceMask = [SURFACE.ROAD, SURFACE.ROAD, SURFACE.ROAD, SURFACE.ROAD];
    this._hazardPos = new THREE.Vector3();
    this.halfW = 0.90;
    this.halfL = 1.56;

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.angularVel = 0;

    this.gear = 1;
    this.rpm = 1100;
    this.shiftCooldown = 0;
    this.shiftCutTimer = 0;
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
    this.ejectedTimer = 0;
    this.pendingEjection = null;
    this.pendingCrashedBlast = false;
    this.justEjected = null;
    this.justCrashedBlast = false;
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
    this._wheelY = [0, 0, 0, 0];
    this._telem = {
      speedKmh: 0,
      signedSpeedMs: 0,
      speedMs: 0,
      gear: 1,
      rpm: 1100,
      surface: SURFACE.ROAD,
      slip: 0,
      curbRumble: 0,
      wallImpact: 0,
      flipPitch: 0,
      flipRoll: 0,
      airHeight: 0,
      damage: 0,
      justFellHazard: null,
      justEjected: null,
      justCrashedBlast: false,
      isEjected: false
    };
  }

  setTrack(track, trackProgress) {
    this.track = track;
    this.trackProgress = trackProgress;
    this.hintIndex = -1;
  }

  setCarProfile(carProfile) {
    this.carProfile = carProfile || {};
  }

  setCarDimensions(halfW = 0.90, halfL = 1.56) {
    this.halfW = Math.max(0.65, Number(halfW) || 0.90);
    this.halfL = Math.max(1.10, Number(halfL) || 1.56);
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
    this.shiftCutTimer = 0;
    this.steerAngle = 0;
    this.airHeight = 0;
    this.airVelY = 0;
    this.flipRoll = 0;
    this.flipRollVel = 0;
    this.frozenTimer = 0;
    this.ejectedTimer = 0;
    this.pendingEjection = null;
    this.pendingCrashedBlast = false;
    this.justEjected = null;
    this.justCrashedBlast = false;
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

  recoverInPlace({ yaw = null } = {}) {
    const proj = this.trackProgress.project(this.position, this.hintIndex);
    this.hintIndex = proj.index;
    const ground = this.track.sampleGround(this.position.x, Math.max(this.position.y + 4, proj.roadRefY + 3), this.position.z);
    if (ground && ground.y >= proj.roadRefY - 3.0) {
      this.position.y = ground.y;
      this.groundNormal.copy(ground.normal);
    } else {
      this.position.y = proj.roadRefY;
    }
    if (yaw != null) this.yaw = yaw;
    this.velocity.set(0, 0, 0);
    this.angularVel = 0;
    this.gear = 1;
    this.rpm = 1150;
    this.shiftCooldown = 0;
    this.shiftCutTimer = 0;
    this.steerAngle = 0;
    this.airHeight = 0;
    this.airVelY = 0;
    this.flipRoll = 0;
    this.flipRollVel = 0;
    this.flipPitch = 0;
    this.flipPitchVel = 0;
    this.upsideDownTimer = 0;
    this.ejectedTimer = 0;
    this.frozenTimer = 0;
    this.pendingEjection = null;
    this.pendingCrashedBlast = false;
    this.justEjected = null;
    this.justCrashedBlast = false;
    this.prevGroundY = this.position.y;
    this.groundVertVel = 0;
    this.landingPitchKick = 0;
    this.throttleLevel = 0;
    this.damage = 0;
    this.damageCooldown = 0.5;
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
      // Accept low bumper-height hit only on genuine steep vertical walls/rails (never drivable slopes/mud lips)
      if (Math.hypot(lnx, lnz) > 0.55 && lny < 0.45) {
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
        this.position.x += nx * (pushOut + 0.012);
        this.position.z += nz * (pushOut + 0.012);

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
      this.frozenTimer = 3.0;
      this.velocity.multiplyScalar(0.25);
      return;
    }
    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len;
    const nz = dirZ / len;
    const impulse = weaponId === 'rocket' ? 10.5 : 8.5;
    // Project knockback so blasts toss/roll the car sideways or forward without violently kicking it backward
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = fz;
    const rz = -fx;
    const fwdImp = Math.max(-1.0, (nx * fx + nz * fz) * impulse);
    const sideImp = (nx * rx + nz * rz) * impulse;
    this.velocity.x += fx * fwdImp + rx * sideImp;
    this.velocity.z += fz * fwdImp + rz * sideImp;
    this.airVelY = Math.max(this.airVelY, weaponId === 'rocket' ? 5.6 : 4.2);
    this.flipRollVel += (Math.random() > 0.5 ? 1 : -1) * 4.8;
    this.flipPitchVel += (Math.random() - 0.5) * 3.0;
    this.damage = Math.min(1, this.damage + (weaponId === 'rocket' ? 0.52 : 0.42));
    this.damageRecoveryDelay = 6.5;
    this.lastWallImpact = Math.max(this.lastWallImpact, 0.85);
    if (this.ejectedTimer <= 0) {
      this.ejectedTimer = 3.1;
      this.pendingEjection = { dirX: nx, dirZ: nz, weaponId };
      this.justEjected = this.pendingEjection;
    }
  }

  applyCarBump({ nx = 0, nz = 1, impulse = 6, hitSpeed = 10 } = {}) {
    const len = Math.hypot(nx, nz) || 1;
    const rxN = nx / len;
    const rzN = nz / len;
    const imp = Math.min(26, Math.max(2.5, Number(impulse) || 5));
    const spd = Math.min(48, Math.max(2.5, Number(hitSpeed) || imp));

    this.position.x += rxN * Math.min(0.55, 0.20 + imp * 0.015);
    this.position.z += rzN * Math.min(0.55, 0.20 + imp * 0.015);
    this.velocity.x += rxN * imp * 0.92;
    this.velocity.z += rzN * imp * 0.92;

    // Spin/PIT yaw deflection from side/quarter impacts so multiplayer rams physically shove the target car
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = fz;
    const rz = -fx;
    const sideDot = rxN * rx + rzN * rz;
    this.angularVel += -sideDot * THREE.MathUtils.clamp(spd * 0.14, 0.35, 2.6);
    if (spd >= 11 && this.airHeight < 0.2) {
      const sev = THREE.MathUtils.clamp((spd - 11) / 30, 0.2, 1.0);
      this.airVelY = Math.max(this.airVelY, 1.2 + sev * 2.0);
      this.flipRollVel += -Math.sign(sideDot || 1) * (1.8 + sev * 2.2);
    }

    this.lastWallImpact = Math.max(this.lastWallImpact, Math.min(1, spd / 18));

    const prevDmg = this.damage || 0;
    if (spd >= 8.0 && this.damageCooldown <= 0) {
      this.damage = Math.min(1.0, prevDmg + Math.min(0.28, (spd - 7.0) / 52));
      this.damageCooldown = 0.36;
      this.damageRecoveryDelay = 5.5;
    }

    if (spd >= 10.5 && this.airHeight < 0.25) {
      const fwdDot = rxN * fx + rzN * fz;
      const sideSign = (rxN * rx + rzN * rz) >= 0 ? -1 : 1;
      const sev = THREE.MathUtils.clamp((spd - 10.5) / 34, 0.2, 1.0);
      this.airVelY = Math.max(this.airVelY, 1.8 + sev * 2.8);
      if (Math.abs(fwdDot) > 0.65) {
        this.flipPitchVel += (fwdDot > 0 ? 1 : -1) * (2.6 + sev * 2.8);
        this.flipRollVel += sideSign * (1.6 + sev * 2.0);
      } else {
        this.flipRollVel += sideSign * (3.0 + sev * 3.6);
      }
    }

    if (prevDmg < 0.88 && this.damage >= 0.88) {
      this.pendingCrashedBlast = true;
      this.applyWeaponHit(rxN, rzN, 'rocket');
    }
  }

  step(dt, input, aiCars = []) {
    this.justFellHazard = null;
    this.justEjected = this.pendingEjection || null;
    this.pendingEjection = null;
    this.justCrashedBlast = Boolean(this.pendingCrashedBlast);
    this.pendingCrashedBlast = false;
    const prevDmgForBlast = this.damage || 0;
    if (this.damageCooldown > 0) this.damageCooldown = Math.max(0, this.damageCooldown - dt);
    if (this.damage > 0) {
      if (this.damageRecoveryDelay > 0) this.damageRecoveryDelay = Math.max(0, this.damageRecoveryDelay - dt);
      else this.damage = Math.max(0, this.damage - dt * 0.055);
    }
    if (this.frozenTimer > 0) {
      this.frozenTimer = Math.max(0, this.frozenTimer - dt);
    }
    if (this.ejectedTimer > 0) {
      this.ejectedTimer = Math.max(0, this.ejectedTimer - dt);
    }
    const isFrozen = this.frozenTimer > 0;
    const isEjected = this.ejectedTimer > 0;
    const throttle = isFrozen || isEjected
      ? 0
      : (typeof input.throttleAmount === 'number' ? THREE.MathUtils.clamp(input.throttleAmount, 0, 1) : (input.throttle ? 1 : 0));
    const brakeInput = isFrozen
      ? 1
      : isEjected
        ? 0.55
        : (typeof input.brakeAmount === 'number' ? THREE.MathUtils.clamp(input.brakeAmount, 0, 1) : (input.brake ? 1 : 0));
    const handbrake = !isFrozen && !isEjected && input.handbrake ? 1 : 0;
    const steerInput = isFrozen || isEjected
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

    const wheelY = this._wheelY;
    const useAltAiSample =
      this.isAI &&
      this.prevGroundY !== null &&
      this.airHeight <= 0.05 &&
      Math.abs(this.slopePitch || 0) < 0.09 &&
      Math.abs(this.slopeRoll || 0) < 0.09;

    let avgY = 0;
    let hits = 0;
    let roadHits = 0;
    let roadSumY = 0;
    let curbHits = 0;
    let offHits = 0;

    const wOffX = Math.max(0.62, this.halfW * 0.88);
    const wOffFront = Math.max(0.95, this.halfL * 0.82);
    const wOffRear = -Math.max(0.85, this.halfL * 0.72);
    const wheelSpanX = wOffX * 2;
    const wheelSpanZ = wOffFront - wOffRear;

    if (useAltAiSample) {
      this._groundTick = (this._groundTick + 1) & 1;
      for (let i = 0; i < 4; i++) {
        const doSample = (i === 0 || i === 3) ? this._groundTick === 0 : this._groundTick === 1;
        if (doSample) {
          const wxLocal = (i % 2 === 0 ? wOffX : -wOffX);
          const wzLocal = (i < 2 ? wOffFront : wOffRear);
          const wx = this.position.x + this._right.x * wxLocal + this._forward.x * wzLocal;
          const wz = this.position.z + this._right.z * wxLocal + this._forward.z * wzLocal;
          const g = this.track.sampleGround(wx, rayStartY, wz);
          if (g && g.y >= roadRefY - 5.2) {
            wheelY[i] = g.y;
            this._groundHitsMask[i] = true;
            this._groundSurfaceMask[i] = g.surface;
          } else {
            wheelY[i] = roadRefY;
            this._groundHitsMask[i] = false;
          }
        }
        if (this._groundHitsMask[i]) {
          avgY += wheelY[i];
          hits++;
          const s = this._groundSurfaceMask[i];
          if (s === SURFACE.ROAD) {
            roadHits++;
            roadSumY += wheelY[i];
          } else if (s === SURFACE.CURB) {
            curbHits++;
            roadSumY += wheelY[i];
          } else {
            offHits++;
          }
        }
      }
    } else {
      wheelY[0] = roadRefY;
      wheelY[1] = roadRefY;
      wheelY[2] = roadRefY;
      wheelY[3] = roadRefY;

      for (let i = 0; i < 4; i++) {
        const wxLocal = (i % 2 === 0 ? wOffX : -wOffX);
        const wzLocal = (i < 2 ? wOffFront : wOffRear);
        const wx = this.position.x + this._right.x * wxLocal + this._forward.x * wzLocal;
        const wz = this.position.z + this._right.z * wxLocal + this._forward.z * wzLocal;
        const g = this.track.sampleGround(wx, rayStartY, wz);
        if (g && g.y >= roadRefY - 5.2) {
          wheelY[i] = g.y;
          this._groundHitsMask[i] = true;
          this._groundSurfaceMask[i] = g.surface;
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
        } else {
          this._groundHitsMask[i] = false;
        }
      }
    }

    const mapCfg = this.trackProgress?.mapConfig;
    const hasHazardWater = mapCfg?.hazardWaterY != null;
    // Only raycast hazard water when wheels are actually missing road/curb (zero cost on normal tarmac driving!)
    const validHitsPrecheck = roadHits + curbHits;
    const isOverHazardWater =
      hasHazardWater &&
      (hits === 0 || validHitsPrecheck <= 2) &&
      Boolean(
        this.track.sampleWater &&
        this.track.sampleWater(this.position.x, this.position.y + 2.5, this.position.z) !== null
      );

    if (hits > 0) {
      // Prefer road/curb height if any wheel is on tarmac/curb so micro-seams never drop car
      const validSurfaceHits = roadHits + curbHits;
      avgY = validSurfaceHits > 0 ? roadSumY / validSurfaceHits : avgY / hits;
      const centerG = (validSurfaceHits < 4)
        ? this.track.sampleGround(this.position.x, rayStartY, this.position.z)
        : null;
      const centerOnRoad = Boolean(
        centerG &&
        centerG.y >= roadRefY - 5.2 &&
        (centerG.surface === SURFACE.ROAD || centerG.surface === SURFACE.CURB)
      );

      // Over a bridge/hazard pond: if the car's center is off the road edge over water, drop immediately!
      if (isOverHazardWater && !centerOnRoad && validSurfaceHits <= 2) {
        const fallFloor = mapCfg.hazardWaterY - 0.65;
        const worldYBefore = this.position.y + this.airHeight;
        this.position.y = fallFloor;
        this.airHeight = Math.max(0.08, worldYBefore - fallFloor);
        this.prevGroundY = fallFloor;
        offHits = 4;
      } else {
        // Only sample center chassis height when fewer than 4 wheels hit valid road/curb surface
        if (centerOnRoad) {
          avgY = Math.max(avgY, centerG.y);
        }
        // Only rescue from genuine under-world gaps, never override valid banked road/curb raycasts or hazard water drops
        if (validSurfaceHits === 0 && !isOverHazardWater && curProj.distanceFromCenter < 24 && avgY < roadRefY - 4.8) {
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
      const projectedWorldY = worldYBefore + Math.max(0, launchUpVel) * clampedDt - 8.75 * clampedDt * clampedDt;
      const isLedgeDrop = diff < -0.50 && forwardSpeed > 1.2;
      const isCrestPop = forwardSpeed > 11.5 && projectedWorldY - avgY > 0.30 && launchUpVel > 3.6;
      const crestLaunch =
        this.airHeight <= 0.02 &&
        Math.abs(this.flipRoll) < 0.55 &&
        (isCrestPop || isLedgeDrop);

      if (crestLaunch) {
        // Realistic ballistic ramp/bridge launch preserving upward & forward momentum smoothly
        this.airHeight = Math.max(0.10, worldYBefore - avgY);
        const minRampPop = diff < -1.8 && forwardSpeed > 7.5
          ? THREE.MathUtils.clamp(forwardSpeed * 0.16, 1.2, 3.8)
          : (isCrestPop ? 1.8 : 0.0);
        this.airVelY = THREE.MathUtils.clamp(Math.max(launchUpVel, minRampPop), -2.5, 9.5);
        this.position.y = avgY;
      } else if (Math.abs(diff) < 1.8) {
        this.position.y = THREE.MathUtils.lerp(this.position.y, avgY, 1 - Math.exp(-26 * dt));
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
          ? THREE.MathUtils.clamp(-this.airVelY * 0.032, -0.34, 0.26)
          : THREE.MathUtils.clamp(Math.atan2(rearY - frontY, wheelSpanZ), -0.30, 0.30);
      const targetSlopeRoll =
        this.airHeight > 0.22
          ? 0
          : THREE.MathUtils.clamp(Math.atan2(leftY - rightY, wheelSpanX), -0.32, 0.32);
      const attitudeRate = this.airHeight > 0.22 ? 5.5 : 14.0;
      this.slopePitch = THREE.MathUtils.lerp(this.slopePitch || 0, targetSlopePitch, 1 - Math.exp(-attitudeRate * dt));
      this.slopeRoll = THREE.MathUtils.lerp(this.slopeRoll || 0, targetSlopeRoll, 1 - Math.exp(-attitudeRate * dt));
        this.groundNormal.set(
          -Math.sin(this.slopeRoll) * this._right.x + Math.sin(this.slopePitch) * this._forward.x,
          Math.cos(this.slopeRoll) * Math.cos(this.slopePitch),
          -Math.sin(this.slopeRoll) * this._right.z + Math.sin(this.slopePitch) * this._forward.z
        ).normalize();
      }
    } else {
      if (hasHazardWater && (isOverHazardWater || this.position.y <= mapCfg.hazardWaterY + 2.5 || curProj.distanceFromCenter > 16)) {
        // Open water / abyss off bridge: let gravity pull the car down into the pond before respawning
        const fallFloor = mapCfg.hazardWaterY - 0.65;
        const worldYBefore = this.position.y + this.airHeight;
        this.position.y = fallFloor;
        this.airHeight = Math.max(0.02, worldYBefore - fallFloor);
        this.prevGroundY = fallFloor;
      } else {
        // Fallback: keep cleanly on roadRefY if off mesh or over a minor terrain seam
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

    const rainWet = !isAirborne ? THREE.MathUtils.clamp(WEATHER_RAIN.value, 0, 1) : 0;
    const wetGripMul = 1.0 - rainWet * (this.isAI ? 0.09 : 0.14);
    const carPhys = this.carProfile || {};
    const surfaceGrip =
      (this.surface === SURFACE.ROAD
        ? 1.0
        : this.surface === SURFACE.CURB
          ? 0.96
          : Math.min(1.0, 0.92 * (carPhys.offroadGripScale ?? 1.0))) * wetGripMul;
    const rollingDrag =
      this.surface === SURFACE.ROAD ? 0.004 : this.surface === SURFACE.CURB ? 0.005 : 0.006;
    this.curbRumble = this.surface === SURFACE.CURB && speedMag > 6 ? Math.min(1, speedMag / 40) : 0;

    const speedScale = (mapCfg?.speedScale ?? 1.0) * (this.paceScale ?? 1.0) * (carPhys.topSpeedScale ?? 1.0);
    const accelScale = (mapCfg?.accelScale ?? 1.0) * (this.paceScale ?? 1.0) * (carPhys.accelScale ?? 1.0);

    // Realistic 6-speed gearbox with rev-range shifts & brief clutch power dip on upshifts
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    this.shiftCutTimer = Math.max(0, (this.shiftCutTimer || 0) - dt);
    if (this.gearbox === 'auto') {
      if (!isFrozen && brakeInput && forwardSpeed < 1.0) {
        this.gear = -1;
      } else if (throttle && forwardSpeed > -0.5 && this.gear < 1) {
        this.gear = 1;
      } else if (this.gear >= 1 && this.shiftCooldown <= 0) {
        const upshiftSpeed = GEAR_MAX_SPEEDS[this.gear] * speedScale * 0.92;
        const downshiftSpeed = this.gear > 1 ? GEAR_MAX_SPEEDS[this.gear - 1] * speedScale * 0.70 : -1;
        if (this.gear < 6 && forwardSpeed >= upshiftSpeed) {
          this.gear++;
          this.shiftCooldown = 0.22;
          this.shiftCutTimer = 0.08;
        } else if (this.gear > 1 && forwardSpeed < downshiftSpeed) {
          this.gear--;
          this.shiftCooldown = 0.20;
        }
      }
    }

    // Power & aero drag calibrated like real car torque curves (strong launch, progressive pull in upper gears)
    let driveForce = 0;
    this.braking = false;
    const boostOn = !isFrozen && !isEjected && Boolean(input.boost);
    const isFlipped = Math.abs(this.flipRoll) > 1.15 || Math.abs(this.flipPitch) > 1.15;
    const wantDrive = (throttle || (boostOn && !brakeInput)) && !isFlipped && !isAirborne && this.gear >= 1;
    const throttleRate = wantDrive ? 4.6 : 12.0;
    this.throttleLevel = THREE.MathUtils.lerp(
      this.throttleLevel || 0,
      wantDrive ? 1 : 0,
      1 - Math.exp(-throttleRate * dt)
    );

    if (isFrozen || isEjected) {
      this.braking = true;
      if (this.gear < 1) this.gear = 1;
      if (!isAirborne) {
        const stopStrength = isFrozen ? 26.0 : 18.0;
        if (Math.abs(forwardSpeed) > 0.35) {
          driveForce = -Math.sign(forwardSpeed) * stopStrength * surfaceGrip;
        } else {
          this.velocity.x *= Math.exp(-14 * dt);
          this.velocity.z *= Math.exp(-14 * dt);
        }
      }
    } else if (!isFlipped && !isAirborne && this.gear === -1) {
      const reverseLimit = -10.5 * speedScale;
      if (brakeInput > 0) {
        if (forwardSpeed > reverseLimit) {
          driveForce = -9.5 * accelScale * brakeInput;
        }
      } else if (throttle && forwardSpeed < -0.4) {
        driveForce = 20.0 * accelScale * throttle;
        this.braking = true;
      }
    } else if (!isFlipped && !isAirborne && this.gear >= 1) {
      const boostMul = boostOn && forwardSpeed > 2 ? (carPhys.boostMul ?? 1.28) : 1.0;
      const maxKmhCapMs = carPhys.maxSpeedKmh > 0 ? carPhys.maxSpeedKmh / (3.6 * SPEED_DISPLAY_SCALE) : Infinity;
      if (throttle || (boostOn && !brakeInput)) {
        const maxGearSpd = GEAR_MAX_SPEEDS[this.gear] * speedScale;
        const topLimit = Math.min((boostOn ? 61.0 : 53.6) * speedScale, maxKmhCapMs * 0.996);
        const speedRatio = THREE.MathUtils.clamp(forwardSpeed / Math.max(10, Math.min(53.6 * speedScale, maxKmhCapMs)), 0, 1);
        const pedalMul = boostOn ? 1.0 : this.throttleLevel * throttle;
        const clutchMul = this.shiftCutTimer > 0 ? 0.28 : 1.0;
        const accelPower =
          THREE.MathUtils.lerp(10.8, 3.85, Math.pow(speedRatio, 0.72)) *
          accelScale *
          boostMul *
          pedalMul *
          clutchMul;
        if (forwardSpeed < topLimit && (this.gearbox === 'auto' || forwardSpeed < maxGearSpd * 1.02 || boostOn)) {
          driveForce = accelPower * (this.surface === SURFACE.OFFTRACK ? 0.94 : 1.0);
        }
      }
      if (brakeInput > 0) {
        this.braking = true;
        if (forwardSpeed > 0.5) {
          // Clamp brake deceleration so slow cars come to a clean stop without reversing in a single frame
          const maxBrakeAccel = Math.max(4.0, (forwardSpeed / Math.max(0.008, dt)) + Math.max(0, driveForce));
          driveForce -= Math.min(maxBrakeAccel, 32.0 * (carPhys.brakeScale ?? 1.0) * surfaceGrip * brakeInput);
        } else if (this.gearbox === 'auto') {
          this.gear = -1;
        }
      }
    }

    if (handbrake && !isAirborne && speedMag > 0.5) {
      this.braking = true;
      // Preserve crisp fast drift speed on throttle; scrub firmly only on lift-off / straight e-brake
      const driftSteerActive = Math.abs(steerInput) > 0.15 && speedMag > 8.0;
      const hbDrag = driftSteerActive ? (throttle > 0.2 ? 1.4 : 7.5) : 14.5;
      driveForce -= Math.sign(forwardSpeed) * hbDrag * surfaceGrip;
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

    // Sub-stepped Real-Car Dynamic Bicycle Model (stable fixed substeps avoid 60Hz jitter oscillation)
    const speedDenom = Math.max(18, 54 * speedScale);
    const tireSubSteps = dt > 0.024 ? 3 : 2;
    const subDt = dt / tireSubSteps;
    const Lf = 1.32;
    const Lr = 1.40;
    const wheelbase = Lf + Lr;
    const Iz = Math.max(1.15, (carPhys.inertiaZ ?? 1.18) * 1.16);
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
      // Speed-progressive wheel lock: nimble low-speed hairpins, silky planted high-speed cornering
      const lowSteer = (carPhys.maxSteerLow ?? 0.56) * 0.96;
      const highSteer = (carPhys.maxSteerHigh ?? 0.21) * 0.82 * (handbrake ? 1.10 : 1.0);
      const maxSteer = THREE.MathUtils.lerp(lowSteer, highSteer, Math.pow(speedNorm, 0.56));
      const targetSteer = steerInput * maxSteer;
      const baseSteerSmooth = carPhys.steerSmooth ?? 7.2;
      const isReversingSteer = steerInput !== 0 && targetSteer * this.steerAngle < -0.002;
      const steerRate = steerInput !== 0
        ? THREE.MathUtils.lerp(baseSteerSmooth * 0.94, baseSteerSmooth * 0.62, speedNorm) * (isReversingSteer ? (1.45 + rainWet * 0.25) : 1.0)
        : THREE.MathUtils.lerp(9.6, 6.8, speedNorm);
      this.steerAngle = THREE.MathUtils.lerp(this.steerAngle, targetSteer, 1 - Math.exp(-steerRate * subDt));

      this.velocity.x += fx * (netForwardAccel * subDt);
      this.velocity.z += fz * (netForwardAccel * subDt);

      if (isAirborne) {
        this.angularVel *= Math.exp(-1.5 * subDt);
        this.yaw += this.angularVel * subDt;
      } else if (spd < 1.6) {
        const kinOmega = (vFwd / wheelbase) * Math.tan(this.steerAngle);
        this.angularVel = THREE.MathUtils.lerp(this.angularVel, kinOmega, 1 - Math.exp(-12 * subDt));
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
        const absFwd = Math.max(2.2, Math.abs(vFwd));
        const vLatF = vLat + this.angularVel * Lf;
        const vLatR = vLat - this.angularVel * Lr;
        const effSteer = vFwd >= 0 ? this.steerAngle : -this.steerAngle;
        const alphaF = effSteer - Math.atan2(vLatF, absFwd);
        const alphaR = -Math.atan2(vLatR, absFwd);

        const baseGripF = carPhys.gripF ?? 17.5;
        const baseGripR = carPhys.gripR ?? 18.2;
        const powerDriftSlip = throttle > 0.65 && Math.abs(steerInput) > 0.35 && spd > 9
          ? (0.88 - rainWet * (this.isAI ? 0.04 : 0.10))
          : (1.0 - rainWet * (this.isAI ? 0.02 : 0.05));
        const maxGripF = baseGripF * surfaceGrip * (1 + brakeBias) * (handbrake ? 1.00 : 1.0);
        const maxGripR =
          (handbrake ? baseGripR * (0.62 - rainWet * 0.08) : baseGripR * powerDriftSlip) *
          surfaceGrip *
          (1 - brakeBias);
        // Smooth linear-to-peak tire stiffness: progressive wet-asphalt slip builds smooth, controllable drifts in rain
        const wetStiffF = 1.0 - rainWet * (this.isAI ? 0.12 : 0.20);
        const wetStiffR = 1.0 - rainWet * (this.isAI ? 0.14 : 0.26);
        const stiffF = (carPhys.stiffF ?? 6.4) * 0.86 * wetStiffF;
        const baseStiffR = (carPhys.stiffR ?? 7.0) * 0.88 * wetStiffR;
        const stiffR = handbrake ? baseStiffR * 0.56 : baseStiffR * powerDriftSlip;

        const fyF = maxGripF * Math.tanh(stiffF * alphaF);
        const fyR = maxGripR * Math.tanh(stiffR * alphaR);

        const yawAccel = (fyF * Lf - fyR * Lr) / Iz;
        this.angularVel += yawAccel * subDt;
        // Responsive yaw damping + stronger self-aligning caster torque in rain so wet drifts glide smoothly without spinning out
        const driftAngle = Math.atan2(vLat, absFwd);
        const baseYawDamp = THREE.MathUtils.lerp(2.1, 3.5, speedNorm);
        const yawDamp = handbrake || Math.abs(driftAngle) > 0.22 ? THREE.MathUtils.lerp(2.6, 3.3, speedNorm) : baseYawDamp;
        this.angularVel *= Math.exp(-yawDamp * subDt);
        const alignThresh = 0.48 - rainWet * 0.04;
        if (vFwd > 3.0 && Math.abs(driftAngle) > alignThresh) {
          this.angularVel += Math.sign(driftAngle) * (Math.abs(driftAngle) - alignThresh) * ((handbrake ? 18.5 : 10.5) + rainWet * 2.8) * subDt;
        }

        const midYaw = this.yaw + this.angularVel * subDt * 0.5;
        this.yaw += this.angularVel * subDt;
        const mFx = Math.sin(midYaw);
        const mFz = Math.cos(midYaw);
        const mLx = Math.cos(midYaw);
        const mLz = -Math.sin(midYaw);
        const totalLatAccel = fyF + fyR;
        this.velocity.x += mLx * (totalLatAccel * subDt);
        this.velocity.z += mLz * (totalLatAccel * subDt);

        // Light realistic tire scrub so corner drifts carry exhilarating momentum (and glide cleanly in wet rain)
        const absDrift = Math.abs(driftAngle);
        if (absDrift > 0.16 && spd > 6.0) {
          const scrubFactor = Math.min(1.0, (absDrift - 0.16) / 0.55);
          const scrubDecel = scrubFactor * (handbrake ? 2.4 : 1.5) * surfaceGrip * (1.0 - rainWet * 0.28);
          const curFwd = this.velocity.x * mFx + this.velocity.z * mFz;
          if (Math.abs(curFwd) > 1.0) {
            const bleed = Math.sign(curFwd) * Math.min(Math.abs(curFwd) * 0.5, scrubDecel * subDt);
            this.velocity.x -= mFx * bleed;
            this.velocity.z -= mFz * bleed;
          }
        }
        if (!handbrake && Math.abs(steerInput) < 0.08 && Math.abs(vLat) < 3.5) {
          const curFwd2 = this.velocity.x * mFx + this.velocity.z * mFz;
          const curLat2 = (this.velocity.x * mLx + this.velocity.z * mLz) * Math.exp(-2.2 * subDt);
          this.velocity.x = mFx * curFwd2 + mLx * curLat2;
          this.velocity.z = mFz * curFwd2 + mLz * curLat2;
        }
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

    const maxCapMs = carPhys.maxSpeedKmh > 0 ? carPhys.maxSpeedKmh / (3.6 * SPEED_DISPLAY_SCALE) : Infinity;
    const postSpdPreCap = Math.hypot(postFwd, postLat);
    if (postSpdPreCap > maxCapMs) {
      const capScale = maxCapMs / postSpdPreCap;
      this.velocity.x *= capScale;
      this.velocity.z *= capScale;
      newForward *= capScale;
    }

    const postSpd = Math.min(postSpdPreCap, maxCapMs);
    const slipRatio = Math.abs(postLat) / Math.max(5.5, postSpd);
    this.slipAmount = THREE.MathUtils.clamp(
      slipRatio * (2.1 + rainWet * 0.55) + (handbrake && postSpd > 5 ? 0.42 : 0),
      0,
      1
    );

    // Swept sub-stepped movement + multi-angle barrier collision (fast & anti-tunneling)
    this.lastWallImpact = 0;
    const moveStepX = this.velocity.x * dt;
    const moveStepZ = this.velocity.z * dt;
    const stepLen = Math.hypot(moveStepX, moveStepZ);
    const substeps = stepLen > 1.45 ? 2 : 1;

    for (let s = 0; s < substeps; s++) {
      const sx = moveStepX / substeps;
      const sz = moveStepZ / substeps;
      const sLen = Math.hypot(sx, sz);

      let skipFwdProbe = false;
      if (sLen > 0.005) {
        const alignFwd = (sx * this._forward.x + sz * this._forward.z) / sLen;
        skipFwdProbe = sLen > 0.05 && alignFwd > 0.985;
        this._resolveWallCollision(sx, sz, Math.max(sLen + 1.68, skipFwdProbe ? 1.72 : 0));
      }

      this.position.x += this.velocity.x * (dt / substeps);
      this.position.z += this.velocity.z * (dt / substeps);

      if (!skipFwdProbe) {
        this._resolveWallCollision(this._forward.x, this._forward.z, 1.72);
      }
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

    // Unified 2D OBB (Oriented Bounding Box) Car-to-Car collision solver for AI & Multiplayer identically
    const fxA = Math.sin(this.yaw);
    const fzA = Math.cos(this.yaw);
    const rxA = fzA;
    const rzA = -fxA;
    const hwA = this.halfW * 0.94;
    const hlA = this.halfL * 0.94;

    const selfWorldY = this.position.y + this.airHeight;
    for (let ci = 0; ci < aiCars.length; ci++) {
      const ai = aiCars[ci];
      if (!ai || !ai.position) continue;
      // Use true world Y including jump height so jumping OVER a car never triggers a mid-air ghost hit
      const aiWorldY = ai.position.y + (ai.airHeight || 0);
      if (Math.abs(selfWorldY - aiWorldY) > 2.2) continue;

      const hwB = (ai.car?.halfW ?? 0.90) * 0.94;
      const hlB = (ai.car?.halfL ?? 1.56) * 0.94;
      const maxReach = hwA + hlA + hwB + hlB;
      const dx = this.position.x - ai.position.x;
      const dz = this.position.z - ai.position.z;
      if (Math.abs(dx) > maxReach || Math.abs(dz) > maxReach) continue;

      const yawB = ai.yaw || 0;
      const fxB = Math.sin(yawB);
      const fzB = Math.cos(yawB);
      const rxB = fzB;
      const rzB = -fxB;

      // 4 SAT face axes of both cars (zero heap allocation)
      let minOverlap = Infinity;
      let nx = 0;
      let nz = 0;
      let separated = false;

      for (let axisIdx = 0; axisIdx < 4; axisIdx++) {
        let ax, az;
        if (axisIdx === 0) { ax = rxA; az = rzA; }
        else if (axisIdx === 1) { ax = fxA; az = fzA; }
        else if (axisIdx === 2) { ax = rxB; az = rzB; }
        else { ax = fxB; az = fzB; }

        const centerProj = Math.abs(dx * ax + dz * az);
        const radA = hwA * Math.abs(rxA * ax + rzA * az) + hlA * Math.abs(fxA * ax + fzA * az);
        const radB = hwB * Math.abs(rxB * ax + rzB * az) + hlB * Math.abs(fxB * ax + fzB * az);
        const pen = radA + radB - centerProj;
        if (pen <= 0) {
          separated = true;
          break;
        }
        if (pen < minOverlap) {
          minOverlap = pen;
          nx = ax;
          nz = az;
        }
      }

      if (separated || !Number.isFinite(minOverlap) || minOverlap <= 0) continue;

      // Orient separation normal cleanly from rival (ai) -> self (this)
      if (dx * nx + dz * nz < 0) {
        nx = -nx;
        nz = -nz;
      }

      const overlap = Math.min(minOverlap, 0.42);
      const selfShare = ai.isRemote ? 0.55 : 0.50;
      this.position.x += nx * overlap * selfShare;
      this.position.z += nz * overlap * selfShare;
      ai.position.x -= nx * overlap * (1 - selfShare);
      ai.position.z -= nz * overlap * (1 - selfShare);

      const relVn = (this.velocity.x - ai.velocity.x) * nx + (this.velocity.z - ai.velocity.z) * nz;
      if (relVn < -0.25 || (ai.isRemote && minOverlap > 0.025)) {
        const hitSpd = relVn < -0.25 ? Math.abs(relVn) : Math.max(4.5, minOverlap * 16);
        const impulse = Math.max(4.5, hitSpd * 1.12);
        const selfMass = carPhys.massScale ?? 1.0;
        const aiMass = ai.physics?.carProfile?.massScale ?? 1.0;
        const selfKnock = THREE.MathUtils.clamp(aiMass / Math.max(0.5, selfMass), 0.72, 1.35);
        const aiKnock = THREE.MathUtils.clamp(selfMass / Math.max(0.5, aiMass), 0.72, 1.35);
        this.velocity.x += nx * impulse * 0.65 * selfKnock;
        this.velocity.z += nz * impulse * 0.65 * selfKnock;
        this.velocity.multiplyScalar(0.92);
        ai.applyImpact(-nx, -nz, Math.max(5.5, impulse * 1.35 * aiKnock), hitSpd);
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

    // Step realistic gravity, weighted suspension landing & roof-scrape rollover physics
    if (this.airHeight > 0 || this.airVelY > 0) {
      this.airVelY -= 17.5 * dt;
      this.airHeight += this.airVelY * dt;
      if (this.airHeight <= 0) {
        const preLandVelY = this.airVelY;
        this.airHeight = 0;
        this.landingPitchKick = THREE.MathUtils.clamp(-preLandVelY * 0.012, 0.018, 0.095);
        if (preLandVelY < -6.2) {
          this.airVelY = -preLandVelY * 0.16; // Weighted realistic suspension rebound
          if (preLandVelY < -11.0) {
            this.lastWallImpact = Math.max(this.lastWallImpact, Math.min(0.65, -preLandVelY / 22));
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
      // Light rotational air drag so flips feel heavy and realistic instead of spinning infinitely in mid-air
      this.flipRollVel *= Math.exp(-1.15 * dt);
      this.flipPitchVel *= Math.exp(-1.35 * dt);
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
        const autoRightWait = this.ejectedTimer > 0 ? 1.35 : 3.0;
        if (this.upsideDownTimer >= autoRightWait) {
          // Auto-right cleanly onto all 4 wheels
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

    if (
      mapCfg?.hazardWaterY != null &&
      (this.position.y + this.airHeight) <= mapCfg.hazardWaterY + 0.12 &&
      (hits === 0 || this.position.y <= mapCfg.hazardWaterY + 0.05)
    ) {
      this._hazardPos.copy(this.position).setY(mapCfg.hazardWaterY + 0.12);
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
      this.justFellHazard = { pos: this._hazardPos };
    }

    let outJustEjected = this.justEjected;
    if (!outJustEjected && prevDmgForBlast < 0.88 && this.damage >= 0.88) {
      this.justCrashedBlast = true;
      this.applyWeaponHit(-this._forward.x, -this._forward.z, 'rocket');
      outJustEjected = this.pendingEjection || this.justEjected;
      this.pendingEjection = null;
    }

    const rawDisplayKmh = Math.round(speedMag * 3.6 * SPEED_DISPLAY_SCALE);
    const t = this._telem;
    t.speedKmh = carPhys.maxSpeedKmh > 0 ? Math.min(carPhys.maxSpeedKmh, rawDisplayKmh) : rawDisplayKmh;
    if (carPhys.maxSpeedKmh > 0) {
      const maxCapMs = carPhys.maxSpeedKmh / (3.6 * SPEED_DISPLAY_SCALE);
      if (speedMag > maxCapMs) {
        const sScale = maxCapMs / speedMag;
        this.velocity.x *= sScale;
        this.velocity.z *= sScale;
        newForward *= sScale;
        t.speedMs = maxCapMs;
      } else {
        t.speedMs = speedMag;
      }
    } else {
      t.speedMs = speedMag;
    }
    t.signedSpeedMs = newForward;
    t.gear = this.gear;
    t.rpm = this.rpm;
    t.surface = this.surface;
    t.slip = this.slipAmount;
    t.curbRumble = this.curbRumble;
    t.wallImpact = this.lastWallImpact;
    t.flipPitch = this.flipPitch;
    t.flipRoll = this.flipRoll;
    t.airHeight = this.airHeight;
    t.damage = this.damage;
    t.justFellHazard = this.justFellHazard;
    t.justEjected = outJustEjected;
    t.justCrashedBlast = this.justCrashedBlast;
    t.isEjected = isEjected;
    return t;
  }

  /**
   * Solid 2D OBB car-to-car separation without applying damage or crash impulses (used after finish).
   */
  separateFromCars(otherCars = []) {
    if (!Array.isArray(otherCars) || otherCars.length === 0) return;
    const fxA = Math.sin(this.yaw);
    const fzA = Math.cos(this.yaw);
    const rxA = fzA;
    const rzA = -fxA;
    const hwA = this.halfW * 0.98;
    const hlA = this.halfL * 0.98;

    for (let ci = 0; ci < otherCars.length; ci++) {
      const other = otherCars[ci];
      if (!other || !other.position || other === this) continue;
      if (Math.abs(this.position.y - other.position.y) > 2.2) continue;

      const hwB = (other.car?.halfW ?? 0.92) * 0.98;
      const hlB = (other.car?.halfL ?? 1.58) * 0.98;
      const maxReach = hwA + hlA + hwB + hlB;
      const dx = this.position.x - other.position.x;
      const dz = this.position.z - other.position.z;
      if (Math.abs(dx) > maxReach || Math.abs(dz) > maxReach) continue;

      const yawB = other.yaw || 0;
      const fxB = Math.sin(yawB);
      const fzB = Math.cos(yawB);
      const rxB = fzB;
      const rzB = -fxB;

      let minOverlap = Infinity;
      let nx = 0;
      let nz = 0;
      let separated = false;
      for (let axisIdx = 0; axisIdx < 4; axisIdx++) {
        let ax, az;
        if (axisIdx === 0) { ax = rxA; az = rzA; }
        else if (axisIdx === 1) { ax = fxA; az = fzA; }
        else if (axisIdx === 2) { ax = rxB; az = rzB; }
        else { ax = fxB; az = fzB; }

        const centerProj = Math.abs(dx * ax + dz * az);
        const radA = hwA * Math.abs(rxA * ax + rzA * az) + hlA * Math.abs(fxA * ax + fzA * az);
        const radB = hwB * Math.abs(rxB * ax + rzB * az) + hlB * Math.abs(fxB * ax + fzB * az);
        const pen = radA + radB - centerProj;
        if (pen <= 0) {
          separated = true;
          break;
        }
        if (pen < minOverlap) {
          minOverlap = pen;
          nx = ax;
          nz = az;
        }
      }

      if (separated || !Number.isFinite(minOverlap) || minOverlap <= 0) continue;
      if (dx * nx + dz * nz < 0) {
        nx = -nx;
        nz = -nz;
      }

      const overlap = Math.min(minOverlap, 1.6);
      // Push self fully out of stationary/remote car so hulls never clip together
      const pushSelf = other.isRemote ? 1.0 : 0.55;
      this.position.x += nx * overlap * pushSelf;
      this.position.z += nz * overlap * pushSelf;
      if (!other.isRemote && other.position) {
        other.position.x -= nx * overlap * (1 - pushSelf);
        other.position.z -= nz * overlap * (1 - pushSelf);
      }
    }
  }
}
