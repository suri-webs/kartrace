import * as THREE from 'three';
import { TRACK_CENTERLINE } from '../data/trackPath.js';

export class TrackProgress {
  constructor(pointsData = TRACK_CENTERLINE, { laneSpread = 2.4, isPointToPoint = false, mapConfig = null } = {}) {
    this.laneSpread = laneSpread;
    this.isPointToPoint = isPointToPoint;
    this.mapConfig = mapConfig;
    this.points = pointsData.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
    this.count = this.points.length;
    this.tangents = new Array(this.count);
    this.cumDist = new Float32Array(this.count);
    this.curvatures = new Float32Array(this.count);
    this.totalLength = 0;

    for (let i = 0; i < this.count; i++) {
      const prev = isPointToPoint
        ? this.points[Math.max(0, i - 1)]
        : this.points[(i - 1 + this.count) % this.count];
      const cur = this.points[i];
      const next = isPointToPoint
        ? this.points[Math.min(this.count - 1, i + 1)]
        : this.points[(i + 1) % this.count];

      const t = new THREE.Vector3().subVectors(next, prev);
      t.y = 0;
      if (t.lengthSq() > 1e-6) t.normalize();
      else t.set(0, 0, 1);
      this.tangents[i] = t;

      if (i > 0) {
        const seg = cur.distanceTo(this.points[i - 1]);
        this.totalLength += seg;
        this.cumDist[i] = this.totalLength;
      }
    }
    if (!isPointToPoint) {
      this.totalLength += this.points[0].distanceTo(this.points[this.count - 1]);
    }

    // Compute curvature at each waypoint for AI braking & cornering intelligence
    for (let i = 0; i < this.count; i++) {
      const iPrev = isPointToPoint ? Math.max(0, i - 2) : (i - 2 + this.count) % this.count;
      const iNext = isPointToPoint ? Math.min(this.count - 1, i + 2) : (i + 2) % this.count;
      const dot = THREE.MathUtils.clamp(this.tangents[iPrev].dot(this.tangents[iNext]), -1, 1);
      this.curvatures[i] = Math.acos(dot);
    }

    // Minimap 2D bounds
    this.minX = Infinity;
    this.maxX = -Infinity;
    this.minZ = Infinity;
    this.maxZ = -Infinity;
    for (const p of this.points) {
      if (p.x < this.minX) this.minX = p.x;
      if (p.x > this.maxX) this.maxX = p.x;
      if (p.z < this.minZ) this.minZ = p.z;
      if (p.z > this.maxZ) this.maxZ = p.z;
    }

    // Ring pools eliminate per-frame Vector3/object GC churn in hot physics & AI loops
    this._projPoolIdx = 0;
    this._projPool = Array.from({ length: 8 }, () => ({
      index: 0,
      progress: 0,
      distanceFromCenter: 0,
      tangent: new THREE.Vector3(),
      point: new THREE.Vector3(),
      roadRefY: 0
    }));
    this._samplePoolIdx = 0;
    this._samplePool = Array.from({ length: 8 }, () => ({
      pos: new THREE.Vector3(),
      tangent: new THREE.Vector3(),
      index: 0
    }));
    this._cornerResult = { nearTurn: 0, peakTurn: 0, turnSign: 0 };
    this._cTan0 = new THREE.Vector3();
    this._cTanA = new THREE.Vector3();
    this._cTanB = new THREE.Vector3();
  }

  /**
   * Returns closest centerline index, signed progress [0..1), distance to centerline,
   * and forward tangent vector at that point.
   */
  project(pos, hintIndex = -1) {
    let bestIdx = 0;
    let bestD2 = Infinity;

    if (hintIndex >= 0) {
      // Fast local search +-14 points (and Y-weighted) so figure-8 crossovers stay locked to current road
      for (let offset = -14; offset <= 14; offset++) {
        const raw = hintIndex + offset;
        if (this.isPointToPoint && (raw < 0 || raw >= this.count)) continue;
        const idx = (raw + this.count) % this.count;
        const p = this.points[idx];
        const dx = pos.x - p.x;
        const dy = (pos.y - p.y) * 2.0;
        const dz = pos.z - p.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = idx;
        }
      }
    }

    // Fallback global search if far from hint (include Y bias for overpasses/bridges)
    if (bestD2 > 45 * 45) {
      bestD2 = Infinity;
      for (let idx = 0; idx < this.count; idx++) {
        const p = this.points[idx];
        const dx = pos.x - p.x;
        const dy = (pos.y - p.y) * 2.5;
        const dz = pos.z - p.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = idx;
        }
      }
    }

    const p = this.points[bestIdx];
    const tBase = this.tangents[bestIdx];
    const roughAlong = (pos.x - p.x) * tBase.x + (pos.z - p.z) * tBase.z;

    const neighborIdx = this.isPointToPoint
      ? THREE.MathUtils.clamp(bestIdx + (roughAlong >= 0 ? 1 : -1), 0, this.count - 1)
      : roughAlong >= 0
        ? (bestIdx + 1) % this.count
        : (bestIdx - 1 + this.count) % this.count;
    const pn = this.points[neighborIdx];

    // True continuous segment closest point (lateral perpendicular distance & interpolated deck Y)
    const segDx = pn.x - p.x;
    const segDz = pn.z - p.z;
    const segLenSq = segDx * segDx + segDz * segDz;
    let alpha = segLenSq > 1e-6 ? ((pos.x - p.x) * segDx + (pos.z - p.z) * segDz) / segLenSq : 0;
    alpha = THREE.MathUtils.clamp(alpha, 0, 1);

    const slot = this._projPool[this._projPoolIdx];
    this._projPoolIdx = (this._projPoolIdx + 1) & 7;

    slot.point.set(
      p.x + segDx * alpha,
      THREE.MathUtils.lerp(p.y, pn.y, alpha),
      p.z + segDz * alpha
    );
    const perpDist = Math.hypot(pos.x - slot.point.x, pos.z - slot.point.z);

    if (segLenSq > 1e-6) {
      const tn = this.tangents[neighborIdx];
      slot.tangent.set(
        THREE.MathUtils.lerp(tBase.x, tn.x, alpha),
        0,
        THREE.MathUtils.lerp(tBase.z, tn.z, alpha)
      ).normalize();
    } else {
      slot.tangent.copy(tBase);
    }

    const signedSegDist = (roughAlong >= 0 ? 1 : -1) * alpha * Math.sqrt(segLenSq);
    let distAlong = this.cumDist[bestIdx] + signedSegDist;
    distAlong = this.isPointToPoint
      ? THREE.MathUtils.clamp(distAlong, 0, this.totalLength)
      : ((distAlong % this.totalLength) + this.totalLength) % this.totalLength;

    slot.index = bestIdx;
    slot.progress = distAlong / this.totalLength;
    slot.distanceFromCenter = perpDist;
    slot.roadRefY = slot.point.y;
    return slot;
  }

  /**
   * Sample position and tangent at normalized progress s in [0..1)
   */
  sampleAtProgress(s) {
    const wrapped = this.isPointToPoint
      ? THREE.MathUtils.clamp(s, 0, 0.9999)
      : ((s % 1) + 1) % 1;
    const targetDist = wrapped * this.totalLength;
    let lo = 0;
    let hi = this.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.cumDist[mid] <= targetDist) lo = mid;
      else hi = mid - 1;
    }
    const nextIdx = this.isPointToPoint ? Math.min(this.count - 1, lo + 1) : (lo + 1) % this.count;
    const d0 = this.cumDist[lo];
    const d1 = !this.isPointToPoint && nextIdx === 0 ? this.totalLength : this.cumDist[nextIdx];
    const alpha = d1 > d0 ? (targetDist - d0) / (d1 - d0) : 0;

    const slot = this._samplePool[this._samplePoolIdx];
    this._samplePoolIdx = (this._samplePoolIdx + 1) & 7;
    slot.pos.lerpVectors(this.points[lo], this.points[nextIdx], alpha);
    slot.tangent.lerpVectors(this.tangents[lo], this.tangents[nextIdx], alpha).normalize();
    slot.index = lo;
    return slot;
  }

  /**
   * Starting grid slot (slot 0 = pole, 1..3 staggered behind)
   */
  getGridPose(slotIndex) {
    if (this.mapConfig && typeof this.mapConfig.getGridPose === 'function') {
      return this.mapConfig.getGridPose(slotIndex, this);
    }
    const s = this.isPointToPoint
      ? (28 - slotIndex * 6.5) / this.totalLength
      : 1 - (10 + slotIndex * 7.5) / this.totalLength;
    const sample = this.sampleAtProgress(s);
    const tangent = sample.tangent.clone();
    const right = new THREE.Vector3(-tangent.z, 0, tangent.x);
    const lateral = slotIndex % 2 === 0 ? -this.laneSpread : this.laneSpread;
    const pos = sample.pos.clone().addScaledVector(right, lateral);
    const yaw = Math.atan2(tangent.x, tangent.z);
    return { pos, yaw, tangent };
  }

  /**
   * Lookahead curvature for AI speed control
   */
  getLookaheadCurvature(index, stepsAhead = 8) {
    let maxCurv = 0;
    for (let i = 1; i <= stepsAhead; i++) {
      const idx = this.isPointToPoint
        ? Math.min(this.count - 1, index + i)
        : (index + i) % this.count;
      if (this.curvatures[idx] > maxCurv) maxCurv = this.curvatures[idx];
    }
    return maxCurv;
  }

  /**
   * True distance-normalized sample ahead by meters along track centerline (zero heap alloc).
   */
  sampleAhead(progress, metersAhead = 10) {
    const stepS = metersAhead / Math.max(1, this.totalLength);
    return this.sampleAtProgress(progress + stepS);
  }

  /**
   * Measures upcoming corner angle in physical meters so tight turns & hairpins work uniformly across all tracks.
   */
  getCornerMetrics(progress) {
    const invLen = 1 / Math.max(1, this.totalLength);
    const s0 = this.sampleAtProgress(progress);
    this._cTan0.copy(s0.tangent);

    const s7 = this.sampleAtProgress(progress + 7 * invLen);
    this._cTanA.copy(s7.tangent);
    const s16 = this.sampleAtProgress(progress + 16 * invLen);
    this._cTanB.copy(s16.tangent);
    const nearTurn = Math.acos(THREE.MathUtils.clamp(this._cTan0.dot(this._cTanB), -1, 1));
    const chord1 = Math.acos(THREE.MathUtils.clamp(this._cTanA.dot(this._cTanB), -1, 1));

    const s26 = this.sampleAtProgress(progress + 26 * invLen);
    const chord2 = Math.acos(THREE.MathUtils.clamp(this._cTanB.dot(s26.tangent), -1, 1));
    const s36 = this.sampleAtProgress(progress + 36 * invLen);
    const chord3 = Math.acos(THREE.MathUtils.clamp(s26.tangent.dot(s36.tangent), -1, 1));

    // Positive cross Y => turning toward +X (left of +Z); negative => turning toward -X
    const crossY = this._cTan0.z * this._cTanB.x - this._cTan0.x * this._cTanB.z;
    const out = this._cornerResult;
    out.nearTurn = Math.max(nearTurn, chord1 * 1.15);
    out.peakTurn = Math.max(nearTurn, chord1 * 1.25, chord2 * 1.20, chord3 * 0.95);
    out.turnSign = Math.abs(crossY) > 0.04 ? (crossY > 0 ? 1 : -1) : 0;
    return out;
  }
}
