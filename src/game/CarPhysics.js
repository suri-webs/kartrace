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
    this._smoothSteerInput = 0;
    this._dynPitch = 0;
    this._dynRoll = 0;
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
    this._supportWheelY = [0, 0, 0, 0];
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

  setCarDimensions(halfW = 0.90, halfL = 1.56, wheelFootprint = null) {
    this.halfW = Math.max(0.65, Number(halfW) || 0.90);
    this.halfL = Math.max(1.10, Number(halfL) || 1.56);
    if (wheelFootprint && Number.isFinite(wheelFootprint.wOffFront) && Number.isFinite(wheelFootprint.wOffRear)) {
      this.wheelFootprint = {
        wOffX: THREE.MathUtils.clamp(Number(wheelFootprint.wOffX) || this.halfW * 0.80, 0.45, this.halfW * 0.96),
        wOffFront: THREE.MathUtils.clamp(Number(wheelFootprint.wOffFront), 0.45, this.halfL * 0.92),
        wOffRear: -THREE.MathUtils.clamp(Math.abs(Number(wheelFootprint.wOffRear)), 0.45, this.halfL * 0.92)
      };
    } else {
      this.wheelFootprint = null;
    }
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
    this._smoothSteerInput = 0;
    this._dynPitch = 0;
    this._dynRoll = 0;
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
    this.prevFrontY = null;
    this._peakClimbVel = 0;
    this._peakClimbPitch = 0;
    this._climbHoldTimer = 0;
    this.groundVertVel = 0;
    this.landingPitchKick = 0;
    this.throttleLevel = 0;
    this.damage = 0;
    this.damageCooldown = 0;
    this.damageRecoveryDelay = 0;
    this._alignToGroundImmediate();
  }

  _getWheelFootprint() {
    if (this.wheelFootprint) return this.wheelFootprint;
    const wOffX = Math.max(0.58, this.halfW * 0.80);
    const wOffFront = Math.max(0.68, this.halfL * 0.54);
    const wOffRear = -Math.max(0.76, this.halfL * 0.60);
    return { wOffX, wOffFront, wOffRear };
  }

  _computeSupportY(wheelY, hitMask, wOffX, wOffFront, wOffRear, pitchA, rollA, centerG, centerOnRoad, baseAvgY, pitchB = pitchA, rollB = rollA) {
    let supportY = baseAvgY;
    const sinPA = Math.sin(pitchA);
    const sinRA = Math.sin(rollA);
    const sinPB = Math.sin(pitchB);
    const sinRB = Math.sin(rollB);
    for (let i = 0; i < 4; i++) {
      if (!hitMask[i]) continue;
      const wxLocal = i % 2 === 0 ? wOffX : -wOffX;
      const wzLocal = i < 2 ? wOffFront : wOffRear;
      const reqA = wheelY[i] - (wxLocal * sinRA - wzLocal * sinPA);
      if (reqA > supportY) supportY = reqA;
      if (pitchB !== pitchA || rollB !== rollA) {
        const reqB = wheelY[i] - (wxLocal * sinRB - wzLocal * sinPB);
        if (reqB > supportY) supportY = reqB;
      }
    }
    if (centerOnRoad && centerG && centerG.y - 0.015 > supportY) {
      supportY = centerG.y - 0.015;
    }
    return supportY;
  }

  _resolveTireSupportY(wxOff, wzOff, rayY, baseY, baseSurface, fx, fz, rx, rz) {
    if (this.isAI || (baseSurface !== SURFACE.ROAD && baseSurface !== SURFACE.CURB)) {
      return baseY;
    }
    let bestY = baseY;
    for (let k = 0; k < 2; k++) {
      const dz = k === 0 ? -0.16 : 0.08;
      const gt = this.track.sampleGround(
        this.position.x + rx * wxOff + fx * (wzOff + dz),
        rayY,
        this.position.z + rz * wxOff + fz * (wzOff + dz)
      );
      if (gt && (gt.surface === SURFACE.ROAD || gt.surface === SURFACE.CURB) && gt.y > bestY && gt.y - baseY < 0.65) {
        bestY = gt.y;
      }
    }
    const outerX = wxOff + Math.sign(wxOff || 1) * 0.12;
    const gtOuter = this.track.sampleGround(
      this.position.x + rx * outerX + fx * (wzOff - 0.14),
      rayY,
      this.position.z + rz * outerX + fz * (wzOff - 0.14)
    );
    if (
      gtOuter &&
      (gtOuter.surface === SURFACE.ROAD || gtOuter.surface === SURFACE.CURB) &&
      gtOuter.normal.y > 0.80 &&
      gtOuter.y > bestY &&
      gtOuter.y - baseY < 0.42
    ) {
      bestY = gtOuter.y;
    }
    return bestY;
  }

  _sampleWheelHeights(wOffX, wOffFront, wOffRear, rayY, roadRefY) {
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    const flipSmall = Math.abs(this.flipRoll || 0) < 0.55 && Math.abs(this.flipPitch || 0) < 0.55;
    const pAtt = flipSmall ? (this.pitch || 0) : 0;
    const rAtt = flipSmall ? (this.roll || 0) : 0;
    const cosP = Math.cos(pAtt);
    const sinP = Math.sin(pAtt);
    const cosR = Math.cos(rAtt);
    const sinR = Math.sin(rAtt);
    const offsetsX = [wOffX, -wOffX, wOffX, -wOffX];
    const offsetsZ = [wOffFront, wOffFront, wOffRear, wOffRear];
    let avgY = 0;
    let hits = 0;
    let roadHits = 0;
    let roadSumY = 0;
    let curbHits = 0;
    let offHits = 0;
    for (let i = 0; i < 4; i++) {
      const wxOff = offsetsX[i] * cosR + 0.48 * sinR;
      const wzOff = offsetsZ[i] * cosP - 0.48 * sinP;
      const g = this.track.sampleGround(
        this.position.x + rx * wxOff + fx * wzOff,
        rayY,
        this.position.z + rz * wxOff + fz * wzOff
      );
      if (g && g.y >= roadRefY - 5.2) {
        this._wheelY[i] = g.y;
        this._supportWheelY[i] = this._resolveTireSupportY(wxOff, wzOff, rayY, g.y, g.surface, fx, fz, rx, rz);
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
        this._wheelY[i] = this.position.y;
        this._supportWheelY[i] = this.position.y;
        this._groundHitsMask[i] = false;
      }
    }
    const validSurfaceHits = roadHits + curbHits;
    const refAvgY = validSurfaceHits > 0 ? roadSumY / validSurfaceHits : (hits > 0 ? avgY / hits : roadRefY);
    return { hits, avgY: refAvgY, rawSumY: avgY, validSurfaceHits, curbHits, offHits };
  }

  _sanitizeCornerWheelSpikes(wheelY, supportWheelY, hits, validSurfaceHits, roadAvgY) {
    if (this.airHeight > 0.06 || hits < 4) return false;
    let clamped = false;
    for (let i = 0; i < 4; i++) {
      const y = wheelY[i];
      if (validSurfaceHits >= 2 && this._groundSurfaceMask[i] === SURFACE.OFFTRACK && y > roadAvgY + 0.45) {
        const cap = roadAvgY + 0.20;
        wheelY[i] = cap;
        supportWheelY[i] = Math.min(supportWheelY[i], cap);
        clamped = true;
        continue;
      }
      const adjMax = Math.max(wheelY[i ^ 1], wheelY[i ^ 2]);
      if (y - adjMax > 0.78) {
        let oMin = Infinity;
        let oMax = -Infinity;
        for (let j = 0; j < 4; j++) {
          if (j === i) continue;
          if (wheelY[j] < oMin) oMin = wheelY[j];
          if (wheelY[j] > oMax) oMax = wheelY[j];
        }
        if (oMax - oMin < 0.42) {
          const cap = adjMax + 0.32;
          wheelY[i] = cap;
          supportWheelY[i] = Math.min(supportWheelY[i], cap);
          clamped = true;
        }
      }
    }
    return clamped;
  }

  _syncPostMoveGround(dt, preX, preZ, preYaw) {
    if (!this.track?.sampleGround || !this.trackProgress) return null;
    const moveSq = (this.position.x - preX) ** 2 + (this.position.z - preZ) ** 2 + Math.abs(this.yaw - preYaw) * 0.05;
    if (moveSq < 0.0001) return null;

    const { wOffX, wOffFront, wOffRear } = this._getWheelFootprint();
    const proj = this.trackProgress.project(this.position, this.hintIndex);
    this.hintIndex = proj.index;
    const roadRefY = proj.roadRefY;
    const rayY = this.position.y + this.airHeight + 1.15;
    const res = this._sampleWheelHeights(wOffX, wOffFront, wOffRear, rayY, roadRefY);
    if (res.hits === 0) return null;

    let avgY = res.avgY;
    const wheelY = this._wheelY;
    if (this._sanitizeCornerWheelSpikes(wheelY, this._supportWheelY, res.hits, res.validSurfaceHits, avgY)) {
      let sSum = 0;
      let rSum = 0;
      let rCnt = 0;
      for (let i = 0; i < 4; i++) {
        if (!this._groundHitsMask[i]) continue;
        sSum += wheelY[i];
        const s = this._groundSurfaceMask[i];
        if (s === SURFACE.ROAD || s === SURFACE.CURB) {
          rSum += wheelY[i];
          rCnt++;
        }
      }
      avgY = rCnt > 0 ? rSum / rCnt : sSum / res.hits;
    }
    if (res.validSurfaceHits === 0 && proj.distanceFromCenter < 24 && avgY < roadRefY - 4.8) {
      avgY = roadRefY;
    }

    const fY = (wheelY[0] + wheelY[1]) * 0.5;
    const rY = (wheelY[2] + wheelY[3]) * 0.5;
    const lY = (wheelY[0] + wheelY[2]) * 0.5;
    const rtY = (wheelY[1] + wheelY[3]) * 0.5;
    const wheelSpanX = wOffX * 2;
    const wheelSpanZ = wOffFront - wOffRear;

    if (this.airHeight <= 0.28) {
      // Hold launch/bridge attitude when one axle overhangs a sheer cliff/bridge drop (>1.6m vertical drop)
      if (Math.abs(rY - fY) <= 1.6) {
        const targetSlopePitch = THREE.MathUtils.clamp(Math.atan2(rY - fY, wheelSpanZ), -0.48, 0.48);
        this.slopePitch = THREE.MathUtils.lerp(this.slopePitch || 0, targetSlopePitch, 1 - Math.exp(-24 * dt));
      }
      if (Math.abs(lY - rtY) <= 1.2) {
        const targetSlopeRoll = THREE.MathUtils.clamp(Math.atan2(lY - rtY, wheelSpanX), -0.40, 0.40);
        this.slopeRoll = THREE.MathUtils.lerp(this.slopeRoll || 0, targetSlopeRoll, 1 - Math.exp(-24 * dt));
      }
    }

    const unevenSpread = Math.max(Math.abs(fY - rY), Math.abs(lY - rtY));
    const centerG = (res.validSurfaceHits < 4 || unevenSpread > 0.12)
      ? this.track.sampleGround(this.position.x, rayY, this.position.z)
      : null;
    const centerOnRoad = Boolean(
      centerG &&
      centerG.y >= roadRefY - 5.2 &&
      (centerG.surface === SURFACE.ROAD || centerG.surface === SURFACE.CURB)
    );

    const flipSmall = Math.abs(this.flipRoll) < 0.65 && Math.abs(this.flipPitch) < 0.65;
    const estRollBias = THREE.MathUtils.clamp((this.roll || 0) - (this.slopeRoll || 0), -0.075, 0.075);
    const estPitchBias = THREE.MathUtils.clamp((this.pitch || 0) - (this.slopePitch || 0), -0.065, 0.085);
    const postSupWheels = this.isAI ? wheelY : this._supportWheelY;
    const supportY = flipSmall
      ? this._computeSupportY(
          postSupWheels, this._groundHitsMask, wOffX, wOffFront, wOffRear,
          this.slopePitch + this.flipPitch, this.slopeRoll + this.flipRoll, centerG, centerOnRoad, avgY,
          this.slopePitch + estPitchBias + this.flipPitch, this.slopeRoll + estRollBias + this.flipRoll
        )
      : avgY;
    this._stepSupportY = flipSmall ? supportY : null;
    this._stepCenterG = centerG;
    this._stepCenterOnRoad = centerOnRoad;
    this._stepAvgY = avgY;

    const worldY = this.position.y + this.airHeight;
    if (worldY < supportY) {
      this.position.y = supportY;
      if (this.airHeight > 0 && this.airVelY < -10.5) {
        this.landingPitchKick = THREE.MathUtils.clamp(-this.airVelY * 0.009, 0.014, 0.085);
        this.airVelY = Math.min(0.75, -this.airVelY * 0.042);
        this.airHeight = 0.004;
      } else {
        this.airHeight = 0;
        if (this.airVelY < 0) this.airVelY = 0;
      }
    } else if (this.airHeight <= 0.015 && this.airVelY <= 0) {
      if (supportY >= this.position.y) {
        this.position.y = supportY;
        this.airHeight = 0;
      } else if (this.position.y - supportY <= 0.45) {
        this.position.y = THREE.MathUtils.lerp(this.position.y, supportY, 1 - Math.exp(-70 * dt));
        if (this.position.y < supportY - 0.004) this.position.y = supportY - 0.004;
        this.airHeight = 0;
      } else {
        this.position.y = supportY;
        this.airHeight = Math.max(0.04, worldY - supportY);
      }
    } else if (Math.abs(avgY - this.position.y) < 2.8) {
      this.position.y = THREE.MathUtils.lerp(this.position.y, avgY, 1 - Math.exp(-18 * dt));
      this.airHeight = Math.max(0, worldY - this.position.y);
    }
    return res.hits;
  }

  _alignToGroundImmediate() {
    if (!this.track?.sampleGround || !this.trackProgress) return;
    const { wOffX, wOffFront, wOffRear } = this._getWheelFootprint();
    const proj = this.trackProgress.project(this.position, this.hintIndex);
    this.hintIndex = proj.index;
    const rayY = Math.max(this.position.y + 3.0, proj.roadRefY + 3.0);
    const res = this._sampleWheelHeights(wOffX, wOffFront, wOffRear, rayY, proj.roadRefY);
    if (res.hits > 0) {
      const fY = (this._wheelY[0] + this._wheelY[1]) * 0.5;
      const rY = (this._wheelY[2] + this._wheelY[3]) * 0.5;
      const lY = (this._wheelY[0] + this._wheelY[2]) * 0.5;
      const rtY = (this._wheelY[1] + this._wheelY[3]) * 0.5;
      this.slopePitch = THREE.MathUtils.clamp(Math.atan2(rY - fY, wOffFront - wOffRear), -0.48, 0.48);
      this.slopeRoll = THREE.MathUtils.clamp(Math.atan2(lY - rtY, wOffX * 2), -0.40, 0.40);
      this.pitch = this.slopePitch;
      this.roll = this.slopeRoll;
      this.position.y = this._computeSupportY(
        this._wheelY, this._groundHitsMask, wOffX, wOffFront, wOffRear,
        this.slopePitch, this.slopeRoll, null, false, res.rawSumY / res.hits
      );
      this.prevGroundY = this.position.y;
      this.prevFrontY = fY;
    }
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
    this._smoothSteerInput = 0;
    this._dynPitch = 0;
    this._dynRoll = 0;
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
    this.prevFrontY = null;
    this._peakClimbVel = 0;
    this._peakClimbPitch = 0;
    this._climbHoldTimer = 0;
    this.groundVertVel = 0;
    this.landingPitchKick = 0;
    this.throttleLevel = 0;
    this.damage = 0;
    this.damageCooldown = 0.5;
    this.damageRecoveryDelay = 0;
    this._alignToGroundImmediate();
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
    this._probeOrigin.set(this.position.x, baseY + 0.56, this.position.z);
    const highHit = this.track.probeWall(this._probeOrigin, this._probeDir, distLimit);
    this._probeOrigin.set(this.position.x, baseY + 0.30, this.position.z);
    const lowHit = this.track.probeWall(this._probeOrigin, this._probeDir, distLimit);

    let hit = highHit;
    if (lowHit && lowHit.face) {
      const lnx = lowHit.face.normal.x;
      const lnz = lowHit.face.normal.z;
      const lny = Math.abs(lowHit.face.normal.y);
      // Accept low bumper-height hit only on genuine vertical walls/rails (never wooden ramp bevel planks or road lips)
      if (Math.hypot(lnx, lnz) > 0.78 && lny < 0.22) {
        if (!hit || lowHit.distance < hit.distance) {
          hit = lowHit;
        }
      }
    }

    if (hit && hit.face) {
      const rawPen = Math.max(0, distLimit - hit.distance);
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
        // Project ray penetration onto outward wall normal so oblique fence corners never teleport sideways
        const cosHit = Math.abs(nx * this._probeDir.x + nz * this._probeDir.z);
        const maxPush = cosHit > 0.70 ? 0.85 : 0.24;
        const perpPush = Math.min(rawPen * Math.max(0.28, cosHit), maxPush);
        this.position.x += nx * (perpPush + 0.004);
        this.position.z += nz * (perpPush + 0.004);

        const vn = this.velocity.x * nx + this.velocity.z * nz;
        if (vn < 0) {
          const impactSpd = Math.abs(vn);
          if (impactSpd > 3.6) {
            if (impactSpd > 4.2) {
              this.lastWallImpact = Math.max(this.lastWallImpact, Math.min(1, impactSpd / 22));
            }
            if (impactSpd > 7.5 && this.damageCooldown <= 0) {
              this.damage = Math.min(1, this.damage + Math.min(0.28, (impactSpd - 6.5) / 55));
              this.damageCooldown = 0.38;
              this.damageRecoveryDelay = 5.5;
            }
            this.velocity.x -= 1.03 * vn * nx;
            this.velocity.z -= 1.03 * vn * nz;
            this.velocity.multiplyScalar(Math.max(0.95, 1 - (impactSpd - 2.5) * 0.007));
          } else {
            // Pure tangential wall slide on gentle scrapes so car glides smoothly along barriers without bounce jitter
            this.velocity.x -= vn * nx;
            this.velocity.z -= vn * nz;
          }

          // Realistic directional crash flip: only high-speed head-on slams pitch/flip car (corner guardrail scrapes stay planted!)
          if (impactSpd > 19.5 && this.airHeight < 0.25) {
            const fwdDot = Math.abs(nx * this._forward.x + nz * this._forward.z);
            if (fwdDot > 0.52) {
              const sideDot = nx * this._right.x + nz * this._right.z;
              const sideSign = sideDot >= 0 ? -1 : 1;
              const severity = THREE.MathUtils.clamp((impactSpd - 19.5) / 35, 0.2, 1.0);

              this.airVelY = Math.max(this.airVelY, 1.6 + severity * 3.0);
              if (fwdDot > 0.68) {
                // Head-on / rear impact lifts rear/front into a realistic pitch flip + slight twist
                const hitDirSign = (nx * this._forward.x + nz * this._forward.z) < 0 ? 1 : -1;
                this.flipPitchVel += hitDirSign * (3.2 + severity * 3.6);
                this.flipRollVel += sideSign * (1.8 + severity * 2.4);
              } else {
                // Hard angled corner wreck trips the suspension into a rollover
                this.flipRollVel += sideSign * (3.0 + severity * 3.6);
                this.flipPitchVel += (Math.random() - 0.5) * 1.2;
              }
            }
          }
        }
        return true;
      }
    }
    return false;
  }

  _probeBoxWalls(skipFwdProbe, checkRear) {
    if (!skipFwdProbe) {
      this._resolveWallCollision(this._forward.x, this._forward.z, 1.72);
    }
    const sideLim = Math.max(0.88, this.halfW + 0.02);
    this._resolveWallCollision(this._right.x, this._right.z, sideLim);
    this._resolveWallCollision(-this._right.x, -this._right.z, sideLim);
    // Probe front diagonal bumper corners aligned with side hull so curved barriers repel without sudden snaps
    const diagDist = Math.min((this.halfW + 0.02) / 0.58, (this.halfL * 0.92) / 0.815);
    const fx = this._forward.x * 0.815;
    const fz = this._forward.z * 0.815;
    const rx = this._right.x * 0.58;
    const rz = this._right.z * 0.58;
    this._resolveWallCollision(fx + rx, fz + rz, diagDist);
    this._resolveWallCollision(fx - rx, fz - rz, diagDist);
    if (checkRear) {
      this._resolveWallCollision(-this._forward.x, -this._forward.z, 1.70);
      this._resolveWallCollision(-fx + rx, -fz + rz, diagDist);
      this._resolveWallCollision(-fx - rx, -fz - rz, diagDist);
    }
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
    const preStepX = this.position.x;
    const preStepZ = this.position.z;
    const preStepYaw = this.yaw;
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
    const rayStartY = this.position.y + this.airHeight + 1.15;

    const wheelY = this._wheelY;
    const reuseParkedGround =
      this.isAI &&
      this.prevGroundY !== null &&
      this.airHeight <= 0.005 &&
      speedMag < 0.05 &&
      Math.abs(this.angularVel) < 0.02;

    let avgY = 0;
    let hits = 0;
    let roadHits = 0;
    let roadSumY = 0;
    let curbHits = 0;
    let offHits = 0;

    const { wOffX, wOffFront, wOffRear } = this._getWheelFootprint();
    const wheelSpanX = wOffX * 2;
    const wheelSpanZ = wOffFront - wOffRear;
    this._stepSupportY = null;
    this._stepCenterG = null;
    this._stepCenterOnRoad = false;
    this._stepAvgY = this.position.y;

    const flipAttSmall = Math.abs(this.flipRoll || 0) < 0.55 && Math.abs(this.flipPitch || 0) < 0.55;
    const pAttStep = flipAttSmall ? (this.pitch || 0) : 0;
    const rAttStep = flipAttSmall ? (this.roll || 0) : 0;
    const cosPStep = Math.cos(pAttStep);
    const sinPStep = Math.sin(pAttStep);
    const cosRStep = Math.cos(rAttStep);
    const sinRStep = Math.sin(rAttStep);

    if (reuseParkedGround) {
      for (let i = 0; i < 4; i++) {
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
        const wxOff = wxLocal * cosRStep + 0.48 * sinRStep;
        const wzOff = wzLocal * cosPStep - 0.48 * sinPStep;
        const wx = this.position.x + this._right.x * wxOff + this._forward.x * wzOff;
        const wz = this.position.z + this._right.z * wxOff + this._forward.z * wzOff;
        const g = this.track.sampleGround(wx, rayStartY, wz);
        if (g && g.y >= roadRefY - 5.2) {
          wheelY[i] = g.y;
          this._supportWheelY[i] = this._resolveTireSupportY(
            wxOff, wzOff, rayStartY, g.y, g.surface,
            this._forward.x, this._forward.z, this._right.x, this._right.z
          );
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
      if (this._sanitizeCornerWheelSpikes(wheelY, this._supportWheelY, hits, validSurfaceHits, avgY)) {
        let sSum = 0;
        let rSum = 0;
        let rCnt = 0;
        for (let i = 0; i < 4; i++) {
          if (!this._groundHitsMask[i]) continue;
          sSum += wheelY[i];
          const s = this._groundSurfaceMask[i];
          if (s === SURFACE.ROAD || s === SURFACE.CURB) {
            rSum += wheelY[i];
            rCnt++;
          }
        }
        avgY = rCnt > 0 ? rSum / rCnt : sSum / hits;
      }
      const frontYRaw = (wheelY[0] + wheelY[1]) * 0.5;
      const rearYRaw = (wheelY[2] + wheelY[3]) * 0.5;
      const leftYRaw = (wheelY[0] + wheelY[2]) * 0.5;
      const rightYRaw = (wheelY[1] + wheelY[3]) * 0.5;
      const unevenWheelSpread = Math.max(Math.abs(frontYRaw - rearYRaw), Math.abs(leftYRaw - rightYRaw));
      const centerG = (validSurfaceHits < 4 || unevenWheelSpread > 0.12)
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
        this.prevFrontY = null;
        offHits = 4;
      } else {
        // Rescue from genuine under-world gaps without overriding valid banked road/curb raycasts
        if (validSurfaceHits === 0 && !isOverHazardWater && curProj.distanceFromCenter < 24 && avgY < roadRefY - 4.8) {
          avgY = roadRefY;
        }

        const prevUpVel = this.groundVertVel || 0;
        if (this.prevGroundY === null) this.prevGroundY = avgY;
        const clampedDt = Math.max(0.001, dt);
        const stepDrop = avgY - this.prevGroundY;
        const rawGroundVel = stepDrop / clampedDt;
        if (Math.abs(rawGroundVel) < 35) {
          this.groundVertVel = THREE.MathUtils.lerp(this.groundVertVel || 0, rawGroundVel, 1 - Math.exp(-18 * clampedDt));
        }
        this.prevGroundY = avgY;

        const prevFrontY = this.prevFrontY ?? frontYRaw;
        this.prevFrontY = frontYRaw;
        const frontStep = frontYRaw - prevFrontY;
        const frontVelY = frontStep / clampedDt;
        const frontDroppingOffLip = rearYRaw - frontYRaw > 0.52 || frontStep < -0.35;

        // Track recent upward ramp climb momentum & pitch so ramp lips don't zero out launch speed when front wheels leave first
        const pitchClimbVel = Math.max(0, -Math.sin(this.slopePitch || 0)) * Math.max(0, forwardSpeed);
        const instClimbVel = Math.max(this.groundVertVel || 0, pitchClimbVel);
        this._downhillTime = (this.airHeight <= 0.03 && !frontDroppingOffLip && (this.slopePitch || 0) > 0.06)
          ? (this._downhillTime || 0) + clampedDt
          : 0;
        if (this._downhillTime >= 0.08) {
          this._peakClimbVel = 0;
          this._peakClimbPitch = 0;
          this._climbHoldTimer = 0;
        } else if (this.airHeight <= 0.03 && instClimbVel > 0.35 && validSurfaceHits >= 2) {
          this._peakClimbVel = Math.max((this._peakClimbVel || 0) * Math.exp(-4.5 * clampedDt), instClimbVel);
          this._peakClimbPitch = Math.min(this._peakClimbPitch || 0, this.slopePitch || 0);
          this._climbHoldTimer = 0.24;
        } else if ((this._climbHoldTimer || 0) > 0) {
          this._climbHoldTimer = Math.max(0, this._climbHoldTimer - clampedDt);
          this._peakClimbVel *= Math.exp(-1.8 * clampedDt);
        } else {
          this._peakClimbVel = 0;
          this._peakClimbPitch = 0;
        }

        const worldYBefore = this.position.y + this.airHeight;
        const launchUpVel = Math.max(
          prevUpVel,
          -Math.sin(this.slopePitch || 0) * Math.max(0, forwardSpeed),
          this._peakClimbVel || 0
        );
        const roadCurveDrop = launchUpVel - Math.max(this.groundVertVel || 0, frontVelY);

        const targetSlopePitchPre =
          this.airHeight > 0.28
            ? THREE.MathUtils.clamp(-this.airVelY * 0.024, -0.30, 0.24)
            : Math.abs(rearYRaw - frontYRaw) <= 1.6
              ? THREE.MathUtils.clamp(Math.atan2(rearYRaw - frontYRaw, wheelSpanZ), -0.48, 0.48)
              : (this.slopePitch || 0);
        const targetSlopeRollPre =
          this.airHeight > 0.28
            ? 0
            : Math.abs(leftYRaw - rightYRaw) <= 1.2
              ? THREE.MathUtils.clamp(Math.atan2(leftYRaw - rightYRaw, wheelSpanX), -0.40, 0.40)
              : (this.slopeRoll || 0);
        const estRollBiasPre = THREE.MathUtils.clamp((this.roll || 0) - (this.slopeRoll || 0), -0.075, 0.075);
        const estPitchBiasPre = THREE.MathUtils.clamp((this.pitch || 0) - (this.slopePitch || 0), -0.065, 0.085);
        const flipActiveSmall = Math.abs(this.flipRoll) < 0.65 && Math.abs(this.flipPitch) < 0.65;
        const supportYPre = flipActiveSmall
          ? this._computeSupportY(
              wheelY, this._groundHitsMask, wOffX, wOffFront, wOffRear,
              targetSlopePitchPre + this.flipPitch, targetSlopeRollPre + this.flipRoll, centerG, centerOnRoad, avgY,
              targetSlopePitchPre + estPitchBiasPre + this.flipPitch, targetSlopeRollPre + estRollBiasPre + this.flipRoll
            )
          : avgY;
        const supDiff = supportYPre - this.position.y;

        const isUpwardClimb = (this._peakClimbVel || 0) > 0.45 && (this._peakClimbPitch || 0) < -0.05;
        const effectiveClimbPitch = isUpwardClimb
          ? Math.min(this.slopePitch || 0, this._peakClimbPitch || 0)
          : (this.slopePitch || 0);
        const isGoingDownhill = !isUpwardClimb && (this.slopePitch || 0) > 0.08;
        const levelOnRoad = validSurfaceHits >= 2 && Math.abs(targetSlopeRollPre) < 0.16 && Math.abs(leftYRaw - rightYRaw) < 0.42;
        const sharpDrop = stepDrop < -0.48 || (frontStep < -0.52 && stepDrop < -0.20) || (supDiff < -0.56 && stepDrop < -0.24);
        const rampTipping =
          isUpwardClimb &&
          levelOnRoad &&
          forwardSpeed > 4.2 &&
          ((rearYRaw - frontYRaw > 0.18 && (supDiff < -0.08 || frontStep < -0.14)) || supDiff < -0.22);

        const isCrestCandidate =
          this.airHeight <= 0.02 &&
          levelOnRoad &&
          Math.abs(this.flipRoll) < 0.55 &&
          forwardSpeed > 13.5 &&
          (this._peakClimbVel || 0) > 3.6 &&
          (this._peakClimbPitch || 0) < -0.22 &&
          (this.slopePitch || 0) > -0.16 &&
          supDiff <= 0.04;
        const isDropCandidate =
          this.airHeight <= 0.02 &&
          levelOnRoad &&
          Math.abs(this.flipRoll) < 0.55 &&
          forwardSpeed > 4.2 &&
          (sharpDrop || rampTipping || frontDroppingOffLip || (isGoingDownhill && stepDrop < -0.22));

        let aheadDrop = 0;
        let tangentDrop = 0;
        let aheadIsDrivable = false;
        if ((isCrestCandidate || isDropCandidate) && this.track?.sampleGround) {
          const lookDist = THREE.MathUtils.clamp(forwardSpeed * 0.18, 2.4, 4.6);
          const gAhead = this.track.sampleGround(
            this.position.x + this._forward.x * lookDist,
            worldYBefore + 1.15,
            this.position.z + this._forward.z * lookDist
          );
          if (gAhead) {
            aheadIsDrivable = gAhead.surface === SURFACE.ROAD || gAhead.surface === SURFACE.CURB;
            const aheadY = gAhead.y;
            aheadDrop = worldYBefore - aheadY;
            const refPitch = THREE.MathUtils.clamp(this.slopePitch || 0, 0, 0.28);
            tangentDrop = (worldYBefore - Math.sin(refPitch) * lookDist) - aheadY;
          } else if (sharpDrop) {
            aheadDrop = worldYBefore - (roadRefY - 12.0);
            tangentDrop = aheadDrop;
          }
        }

        // Only launch if the road genuinely drops away ahead onto a drivable drop zone (never on wall scrapes, offtrack hills, or smooth downhills!)
        const isCrestPop = isCrestCandidate && aheadIsDrivable && aheadDrop > 0.72 && tangentDrop > 0.62;
        const isLipDrop =
          (rampTipping && (aheadIsDrivable || sharpDrop) && aheadDrop > 0.78) ||
          (isDropCandidate && !isGoingDownhill && (aheadIsDrivable || sharpDrop) && (sharpDrop ? aheadDrop > 0.80 : tangentDrop > 0.88)) ||
          (isDropCandidate && isGoingDownhill && aheadIsDrivable && forwardSpeed > 5.0 && tangentDrop > 1.25 && aheadDrop > 1.65);
        const crestLaunch = isCrestPop || isLipDrop;

        if (crestLaunch) {
          // Ballistic ramp/bridge takeoff with heavy gravity (no mini-bump, wall hop, or moon float!)
          const lipHeight = Math.max(worldYBefore, this.position.y);
          const launchBaseAvg = Math.min(avgY, lipHeight - 0.06);
          this.position.y = launchBaseAvg;
          this.airHeight = Math.max(0.06, lipHeight - launchBaseAvg);
          const isRealUpwardRamp = isUpwardClimb && effectiveClimbPitch <= -0.05 && (this._peakClimbVel || 0) > 0.6;
          if (isRealUpwardRamp) {
            const rampPop =
              (sharpDrop || aheadDrop > 0.85) && effectiveClimbPitch <= 0.10 && forwardSpeed > 4.5
                ? THREE.MathUtils.clamp(forwardSpeed * 0.34, 2.4, 9.6)
                : THREE.MathUtils.clamp(forwardSpeed * 0.26, 1.8, 7.2);
            this.airVelY = THREE.MathUtils.clamp(Math.max(launchUpVel * 1.15, rampPop), 2.0, 10.2);
          } else if (isGoingDownhill) {
            this.airVelY = THREE.MathUtils.clamp(forwardSpeed * 0.16, 1.4, 3.8);
          } else {
            this.airVelY = THREE.MathUtils.clamp(forwardSpeed * 0.14, 0.8, 3.2);
          }
          this.slopePitch = Math.min(this.slopePitch || 0, this._peakClimbPitch || 0);
          this._peakClimbVel = 0;
          this._climbHoldTimer = 0;
        } else {
          const targetSlopePitch = targetSlopePitchPre;
          const targetSlopeRoll = targetSlopeRollPre;
          const attitudeRate = this.airHeight > 0.28 ? 8.5 : 24.0;
          this.slopePitch = THREE.MathUtils.lerp(this.slopePitch || 0, targetSlopePitch, 1 - Math.exp(-attitudeRate * dt));
          this.slopeRoll = THREE.MathUtils.lerp(this.slopeRoll || 0, targetSlopeRoll, 1 - Math.exp(-attitudeRate * dt));

          // Always compute exact tire-contact support floor across slope + dynamic roll/pitch + flip recovery so NO tire sinks underground
          const estRollBias = THREE.MathUtils.clamp((this.roll || 0) - (this.slopeRoll || 0), -0.075, 0.075);
          const estPitchBias = THREE.MathUtils.clamp((this.pitch || 0) - (this.slopePitch || 0), -0.065, 0.085);
          const sinPA = Math.sin(this.pitch + this.flipPitch);
          const stepSupWheels = this.isAI ? wheelY : this._supportWheelY;
          let supportY = flipActiveSmall
            ? this._computeSupportY(
                stepSupWheels, this._groundHitsMask, wOffX, wOffFront, wOffRear,
                this.slopePitch + this.flipPitch, this.slopeRoll + this.flipRoll, centerG, centerOnRoad, avgY,
                this.slopePitch + estPitchBias + this.flipPitch, this.slopeRoll + estRollBias + this.flipRoll
              )
            : avgY;
          if (!this.isAI && flipActiveSmall && unevenWheelSpread > 0.14) {
            const zMidF = wOffFront * 0.65;
            const gfMid = this.track.sampleGround(
              this.position.x + this._forward.x * (zMidF * cosPStep - 0.48 * sinPStep),
              rayStartY,
              this.position.z + this._forward.z * (zMidF * cosPStep - 0.48 * sinPStep)
            );
            if (gfMid && gfMid.y >= roadRefY - 5.2 && (gfMid.surface === SURFACE.ROAD || gfMid.surface === SURFACE.CURB)) {
              const reqMidF = gfMid.y + zMidF * sinPA;
              if (reqMidF > supportY) supportY = reqMidF;
            }
          }
          this._stepSupportY = flipActiveSmall ? supportY : null;
          this._stepCenterG = centerG;
          this._stepCenterOnRoad = centerOnRoad;
          this._stepAvgY = avgY;

          const isGrounded = this.airHeight <= 0.015 && this.airVelY <= 0;
          const isClearingLaunchLip =
            this.airVelY > 0.05 &&
            hits > 0 &&
            frontYRaw < worldYBefore - 0.12 &&
            rearYRaw > frontYRaw + 0.22;
          if (worldYBefore < supportY && !isClearingLaunchLip) {
            // Road/ramp/bank rose into tires: snap car onto support floor cleanly without sinking
            this.position.y = supportY;
            if (this.airHeight > 0 && this.airVelY < -10.5) {
              this.landingPitchKick = THREE.MathUtils.clamp(-this.airVelY * 0.009, 0.014, 0.085);
              this.airVelY = Math.min(0.75, -this.airVelY * 0.042);
              this.airHeight = 0.004;
            } else {
              this.airHeight = 0;
              if (this.airVelY < 0) this.airVelY = 0;
            }
          } else if (isGrounded) {
            if (supportY >= this.position.y) {
              this.position.y = supportY;
              this.airHeight = 0;
            } else if (worldYBefore - supportY > 0.45 && forwardSpeed > 3.8) {
              this.position.y = supportY;
              this.airHeight = Math.max(0.04, worldYBefore - supportY);
            } else if (Math.abs(supportY - this.position.y) < 2.8) {
              this.position.y = THREE.MathUtils.lerp(this.position.y, supportY, 1 - Math.exp(-70 * dt));
              if (this.position.y < supportY - 0.006) this.position.y = supportY - 0.006;
              this.airHeight = 0;
            } else {
              this.position.y = supportY;
              this.airHeight = 0;
            }
          } else if (isClearingLaunchLip) {
            const safeBase = Math.min(avgY, worldYBefore - 0.04);
            this.position.y = safeBase;
            this.airHeight = Math.max(0.04, worldYBefore - safeBase);
          } else {
            // Airborne well above surface: track ground avgY smoothly while keeping true worldYBefore altitude
            if (Math.abs(avgY - this.position.y) < 2.8) {
              this.position.y = THREE.MathUtils.lerp(this.position.y, avgY, 1 - Math.exp(-18 * dt));
            } else {
              this.position.y = avgY;
            }
            this.airHeight = Math.max(0, worldYBefore - this.position.y);
          }
        }
        this.velocity.y = 0;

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

    if (offHits >= 3 || (offHits >= 2 && roadHits + curbHits <= 1)) this.surface = SURFACE.OFFTRACK;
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

    // Sub-stepped Real-Car Dynamic Bicycle Model (uniform fine substeps eliminate Euler oscillation & dt-threshold jumps)
    const speedDenom = Math.max(22, 54 * speedScale);
    const tireSubSteps = Math.max(3, Math.min(5, Math.ceil(dt / 0.0082)));
    const subDt = dt / tireSubSteps;
    const Lf = 1.24;
    const Lr = 1.32;
    const wheelbase = Lf + Lr;
    const Iz = Math.max(0.98, carPhys.inertiaZ ?? 1.12);
    const brakeBias = brakeInput && forwardSpeed > 1 ? 0.13 : throttle && !brakeInput ? 0.0 : 0;

    for (let stepIdx = 0; stepIdx < tireSubSteps; stepIdx++) {
      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      const lx = Math.cos(this.yaw);
      const lz = -Math.sin(this.yaw);
      const vFwd = this.velocity.x * fx + this.velocity.z * fz;
      const vLat = this.velocity.x * lx + this.velocity.z * lz;
      const spd = Math.hypot(vFwd, vLat);

      const speedNorm = THREE.MathUtils.clamp(spd / speedDenom, 0, 1);
      // Smooth abrupt digital A/D key steps (~130ms ramp) while keeping continuous corner corrections nimble
      if (!this.isAI) {
        const deltaStep = Math.abs(steerInput - (this._smoothSteerInput || 0));
        const inRate = deltaStep > 0.35 ? 9.5 : 16.0;
        this._smoothSteerInput = THREE.MathUtils.lerp(this._smoothSteerInput || 0, steerInput, 1 - Math.exp(-inRate * subDt));
      } else {
        this._smoothSteerInput = steerInput;
      }

      // Speed-progressive wheel lock: smooth agile low/mid hairpins, calm planted high-speed cornering
      const lowSteer = THREE.MathUtils.clamp((carPhys.maxSteerLow ?? 0.58) * 1.05, 0.56, 0.66);
      const highSteer = THREE.MathUtils.clamp((carPhys.maxSteerHigh ?? 0.22) * 1.02, 0.21, 0.265) * (handbrake ? 1.16 : 1.0);
      const maxSteer = THREE.MathUtils.lerp(lowSteer, highSteer, Math.pow(speedNorm, 0.82));
      const targetSteer = this._smoothSteerInput * maxSteer;
      const baseSteerSmooth = (carPhys.steerSmooth ?? 7.5) * (!this.isAI ? 0.86 : 0.96);
      const isReversingSteer = this._smoothSteerInput !== 0 && targetSteer * this.steerAngle < -0.002;
      const steerRate = Math.abs(this._smoothSteerInput) > 0.01
        ? THREE.MathUtils.lerp(baseSteerSmooth * 1.18, baseSteerSmooth * 0.90, speedNorm) * (isReversingSteer ? (1.32 + rainWet * 0.20) : 1.0)
        : THREE.MathUtils.lerp(10.5, 8.2, speedNorm);
      this.steerAngle = THREE.MathUtils.lerp(this.steerAngle, targetSteer, 1 - Math.exp(-steerRate * subDt));

      this.velocity.x += fx * (netForwardAccel * subDt);
      this.velocity.z += fz * (netForwardAccel * subDt);

      if (isAirborne) {
        this.angularVel *= Math.exp(-1.5 * subDt);
        this.yaw += this.angularVel * subDt;
      } else if (spd < 1.6) {
        const kinOmega = (vFwd / wheelbase) * Math.tan(this.steerAngle);
        this.angularVel = THREE.MathUtils.lerp(this.angularVel, kinOmega, 1 - Math.exp(-15 * subDt));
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
        const absFwd = Math.max(1.9, Math.abs(vFwd));
        const vLatF = vLat + this.angularVel * Lf;
        const vLatR = vLat - this.angularVel * Lr;
        const effSteer = vFwd >= 0 ? this.steerAngle : -this.steerAngle;
        const alphaF = effSteer - Math.atan2(vLatF, absFwd);
        const alphaR = -Math.atan2(vLatR, absFwd);

        const baseGripF = carPhys.gripF ?? 18.2;
        const baseGripR = carPhys.gripR ?? 18.0;
        const powerDriftSlip = throttle > 0.65 && Math.abs(steerInput) > 0.35 && spd > 9
          ? (0.94 - rainWet * (this.isAI ? 0.04 : 0.10))
          : (1.0 - rainWet * (this.isAI ? 0.02 : 0.05));
        const cornerDownforceMul = surfaceGrip * (1.16 + 0.18 * speedNorm);
        const maxGripF = baseGripF * cornerDownforceMul * (1 + brakeBias) * (handbrake ? 1.05 : 1.0);
        const maxGripR =
          (handbrake ? baseGripR * (0.56 - rainWet * 0.08) : baseGripR * powerDriftSlip) *
          cornerDownforceMul *
          (1 - brakeBias * 0.65);
        // Responsive front turn-in stiffness + planted rear tracking (full tail-out drifts via Space handbrake)
        const wetStiffF = 1.0 - rainWet * (this.isAI ? 0.10 : 0.18);
        const wetStiffR = 1.0 - rainWet * (this.isAI ? 0.14 : 0.24);
        const stiffF = (carPhys.stiffF ?? 6.7) * 1.00 * wetStiffF;
        const baseStiffR = (carPhys.stiffR ?? 6.8) * 1.04 * wetStiffR;
        const stiffR = handbrake ? baseStiffR * 0.52 : baseStiffR * powerDriftSlip;

        const fyF = maxGripF * Math.tanh(stiffF * alphaF);
        const fyR = maxGripR * Math.tanh(stiffR * alphaR);

        const yawAccel = (fyF * Lf - fyR * Lr) / Iz;
        this.angularVel += yawAccel * subDt;
        // Weighted yaw damping + self-aligning caster torque so corners carve smoothly without snap or spinout
        const driftAngle = Math.atan2(vLat, absFwd);
        const baseYawDamp = THREE.MathUtils.lerp(2.25, 3.35, speedNorm);
        const yawDamp = handbrake || Math.abs(driftAngle) > 0.22 ? THREE.MathUtils.lerp(2.5, 3.1, speedNorm) : baseYawDamp;
        this.angularVel *= Math.exp(-yawDamp * subDt);
        const alignThresh = 0.46 - rainWet * 0.04;
        if (vFwd > 3.0 && Math.abs(driftAngle) > alignThresh) {
          this.angularVel += Math.sign(driftAngle) * (Math.abs(driftAngle) - alignThresh) * ((handbrake ? 18.8 : 11.2) + rainWet * 2.8) * subDt;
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

      this._probeBoxWalls(skipFwdProbe, newForward < -0.5 || Math.abs(steerInput) > 0.25);
    }

    // Track corridor safety barrier using exact perpendicular centerline distance (smooth wall slide, zero snap)
    const proj = this._clampToTrackCorridor(mapCfg, true);

    // Unified 2D OBB (Oriented Bounding Box) Car-to-Car collision solver for AI & Multiplayer identically
    const fxA = Math.sin(this.yaw);
    const fzA = Math.cos(this.yaw);
    const rxA = fzA;
    const rzA = -fxA;
    const hwA = this.halfW * 0.94;
    const hlA = this.halfL * 0.94;

    const selfWorldY = this.position.y + this.airHeight;
    let obbPushed = false;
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

      const overlap = minOverlap <= 0.10 ? minOverlap * 0.65 : Math.min(minOverlap, 0.24);
      const selfShare = ai.isRemote ? 0.55 : 0.50;
      this.position.x += nx * overlap * selfShare;
      this.position.z += nz * overlap * selfShare;
      ai.position.x -= nx * overlap * (1 - selfShare);
      ai.position.z -= nz * overlap * (1 - selfShare);
      obbPushed = true;

      const relVn = (this.velocity.x - ai.velocity.x) * nx + (this.velocity.z - ai.velocity.z) * nz;
      if (relVn < -0.18 || (ai.isRemote && minOverlap > 0.055)) {
        const hitSpd = relVn < -0.18 ? Math.abs(relVn) : Math.min(3.5, minOverlap * 14);
        const restitution = hitSpd > 11 ? 0.32 : hitSpd > 3.5 ? 0.20 : 0.08;
        const impulse = (1 + restitution) * hitSpd * 0.50;
        const selfMass = carPhys.massScale ?? 1.0;
        const aiMass = ai.physics?.carProfile?.massScale ?? 1.0;
        const totalMass = Math.max(0.8, selfMass + aiMass);
        const selfKnock = (2 * aiMass) / totalMass;
        const aiKnock = (2 * selfMass) / totalMass;
        this.velocity.x += nx * impulse * selfKnock * 0.85;
        this.velocity.z += nz * impulse * selfKnock * 0.85;
        if (hitSpd > 3.0) {
          this.velocity.multiplyScalar(Math.max(0.93, 1 - (hitSpd - 3.0) * 0.006));
        }
        ai.applyImpact(-nx, -nz, impulse * aiKnock * 0.95, hitSpd);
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
        if (hitSpd > 2.2) {
          this.lastWallImpact = Math.max(this.lastWallImpact, Math.min(1, hitSpd / 18));
        }
      }
    }

    // Prevent car-to-car OBB separation from squeezing a car through a thin guardrail onto grass
    if (obbPushed) {
      this._probeBoxWalls(false, true);
      this._clampToTrackCorridor(mapCfg, false);
    }

    const postHits = this._syncPostMoveGround(dt, preStepX, preStepZ, preStepYaw);
    if (postHits !== null) hits = postHits;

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

    this.landingPitchKick = THREE.MathUtils.lerp(this.landingPitchKick || 0, 0, 1 - Math.exp(-9 * dt));
    const targetDynPitch = THREE.MathUtils.clamp(-netForwardAccel * 0.0026 + this.landingPitchKick, -0.065, 0.085);
    const targetDynRoll = isAirborne ? 0 : THREE.MathUtils.clamp((this.angularVel * speedMag) * 0.0036 * (carPhys.rollFactor ?? 1.0), -0.082, 0.082);
    this._dynPitch = THREE.MathUtils.lerp(this._dynPitch || 0, targetDynPitch, 1 - Math.exp(-8.5 * dt));
    this._dynRoll = THREE.MathUtils.lerp(this._dynRoll || 0, targetDynRoll, 1 - Math.exp(-7.2 * dt));
    this.pitch = (this.slopePitch || 0) + this._dynPitch;
    this.roll = (this.slopeRoll || 0) + this._dynRoll;

    // Step heavy realistic gravity, planted suspension landing & roof-scrape rollover physics
    if (this.airHeight > 0 || this.airVelY > 0) {
      this.airVelY -= 40.0 * dt;
      this.airHeight += this.airVelY * dt;
      if (this.airHeight <= 0) {
        const preLandVelY = this.airVelY;
        this.airHeight = 0;
        this.landingPitchKick = THREE.MathUtils.clamp(-preLandVelY * 0.009, 0.014, 0.085);
        this.pitch = (this.slopePitch || 0) + THREE.MathUtils.clamp(-netForwardAccel * 0.0026 + this.landingPitchKick, -0.065, 0.085);
        if (preLandVelY < -10.5) {
          // Pure damped suspension absorption on landing without secondary tire micro-bounce
          this.airVelY = 0;
          if (preLandVelY < -14.0) {
            this.lastWallImpact = Math.max(this.lastWallImpact, Math.min(0.65, -preLandVelY / 26));
          }
          // Scrub angular spin on tarmac hit
          this.flipRollVel *= 0.65;
          this.flipPitchVel *= 0.55;
        } else {
          this.airVelY = 0;
        }
        if (hits > 0 && Math.abs(this.flipRoll) < 0.65 && Math.abs(this.flipPitch) < 0.65) {
          const landSupportY = this._computeSupportY(
            wheelY, this._groundHitsMask, wOffX, wOffFront, wOffRear,
            this.pitch + this.flipPitch, this.roll + this.flipRoll,
            this._stepCenterG, this._stepCenterOnRoad, this._stepAvgY
          );
          if (this.position.y < landSupportY) this.position.y = landSupportY;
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
      if (hits > 0 && Math.abs(this.flipRoll) < 0.65 && Math.abs(this.flipPitch) < 0.65) {
        const finalSupWheels = this.isAI ? wheelY : this._supportWheelY;
        const finalSupportY = this._computeSupportY(
          finalSupWheels, this._groundHitsMask, wOffX, wOffFront, wOffRear,
          this.pitch + this.flipPitch, this.roll + this.flipRoll,
          this._stepCenterG, this._stepCenterOnRoad, this._stepAvgY
        );
        if (this.position.y < finalSupportY) {
          this.position.y = finalSupportY;
        }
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

  _clampToTrackCorridor(mapCfg, applyBounce = true) {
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
      if (applyBounce) {
        const vn = this.velocity.x * cx + this.velocity.z * cz;
        if (vn < 0) {
          const imp = Math.abs(vn);
          if (imp > 3.2) {
            this.lastWallImpact = Math.max(this.lastWallImpact, Math.min(1, imp / 22));
            this.velocity.x -= 1.02 * vn * cx;
            this.velocity.z -= 1.02 * vn * cz;
            this.velocity.multiplyScalar(Math.max(0.94, 1 - (imp - 2.2) * 0.008));
          } else {
            this.velocity.x -= vn * cx;
            this.velocity.z -= vn * cz;
          }
        }
      }
    }
    return proj;
  }
}
