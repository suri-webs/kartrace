const DEADZONE_STICK = 0.14;
const DEADZONE_LOOK = 0.16;
const DEADZONE_TRIGGER = 0.05;

function applyStickDeadzone(raw, dz = DEADZONE_STICK) {
  if (!Number.isFinite(raw)) return 0;
  const a = Math.abs(raw);
  if (a <= dz) return 0;
  const norm = Math.min(1, (a - dz) / (1 - dz));
  // Slight non-linear response gives silky fine steering around center
  return Math.sign(raw) * Math.pow(norm, 1.15);
}

function readButtonValue(gp, idx) {
  const btn = gp?.buttons?.[idx];
  if (!btn) return 0;
  const value = typeof btn.value === 'number' ? btn.value : 0;
  return btn.pressed ? Math.max(1, value) : value;
}

function isButtonPressed(gp, idx, threshold = 0.5) {
  const btn = gp?.buttons?.[idx];
  if (!btn) return false;
  return Boolean(btn.pressed) || (typeof btn.value === 'number' && btn.value >= threshold);
}

function makeEmptyActionState() {
  return {
    throttle: false,
    throttleAmount: 0,
    brake: false,
    brakeAmount: 0,
    left: false,
    right: false,
    steer: 0,
    handbrake: false,
    boost: false,
    footForward: false,
    footBack: false,
    footLeft: false,
    footRight: false,
    footSprint: false,
    footJump: false,
    lookX: 0,
    lookY: 0,
    weaponHeld: false,
    weaponJustPressed: false,
    weaponJustReleased: false,
    interactJustPressed: false,
    camJustPressed: false,
    aimCycleJustPressed: false,
    pauseJustPressed: false,
    respawnJustPressed: false,
    sourceLabel: 'KEYS',
    activeDeviceType: 'kb'
  };
}

function createPadEdgeTracker() {
  return {
    weaponHeld: false,
    interact: false,
    cam: false,
    aimCycle: false,
    pause: false,
    respawn: false,
    menuLeft: false,
    menuRight: false,
    menuUp: false,
    menuDown: false,
    menuConfirm: false
  };
}

function createKeyboardProfileState() {
  return {
    weaponHeld: false,
    interact: false,
    cam: false,
    aimCycle: false
  };
}

export class GamepadManager {
  constructor({ onDevicesChange = null } = {}) {
    this.onDevicesChange = onDevicesChange;
    this.keys = new Set();
    this.slotSources = ['auto', 'auto', 'auto']; // per-player override or 'auto'
    this._slots = [
      makeEmptyActionState(),
      makeEmptyActionState(),
      makeEmptyActionState()
    ];
    this._padPrev = [
      createPadEdgeTracker(),
      createPadEdgeTracker(),
      createPadEdgeTracker(),
      createPadEdgeTracker()
    ];
    this._activeSoloPadIdx = 0;
    this._slotPadIdx = [-1, -1, -1];
    this._padHaptics = Array.from({ length: 4 }, () => ({
      burstStrong: 0,
      burstWeak: 0,
      burstTimer: 0,
      contStrong: 0,
      contWeak: 0,
      lastStrong: 0,
      lastWeak: 0,
      accum: 0,
      effectParams: {
        startDelay: 0,
        duration: 90,
        weakMagnitude: 0,
        strongMagnitude: 0
      }
    }));
    this._kbPrev = {
      kb_wasd: createKeyboardProfileState(),
      kb_arrows: createKeyboardProfileState(),
      kb_ijkl: createKeyboardProfileState(),
      kb_combined: createKeyboardProfileState()
    };
    this._connectedPads = [];
    this._latchedKeys = new Set();
    this._lastPadSignature = '';
    this._menuJustPressed = {
      left: false,
      right: false,
      up: false,
      down: false,
      confirm: false,
      pause: false
    };

    this._onKeyDown = (e) => {
      if (this._isTypingTarget(e.target)) return;
      if (!this.keys.has(e.code)) this._latchedKeys.add(e.code);
      this.keys.add(e.code);
    };
    this._onKeyUp = (e) => {
      this.keys.delete(e.code);
    };
    this._onBlur = () => {
      this.keys.clear();
      this._latchedKeys.clear();
      this.stopAllHaptics();
    };
    this._onPadEvent = () => {
      this._refreshConnectedList();
      this.onDevicesChange?.(this.getConnectedPadsInfo());
    };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    window.addEventListener('gamepadconnected', this._onPadEvent);
    window.addEventListener('gamepaddisconnected', this._onPadEvent);
  }

  _isTypingTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
  }

  _isRealGamepad(gp) {
    if (!gp || !gp.connected) return false;
    const btnLen = gp.buttons ? gp.buttons.length : 0;
    const axLen = gp.axes ? gp.axes.length : 0;
    // Filter out 0/1/2-button dummy HID virtual devices / sensors when real pads exist
    if (btnLen < 6 || axLen < 2) return false;
    const low = String(gp.id || '').toLowerCase();
    if (low.includes('vjoy') || low.includes('virtual') || low.includes('spacenavigator')) {
      return gp.mapping === 'standard';
    }
    return true;
  }

  _refreshConnectedList() {
    this._connectedPads.length = 0;
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    const list = navigator.getGamepads();
    if (!list) return;
    const realPads = [];
    const fallbackPads = [];
    for (let i = 0; i < list.length; i++) {
      const gp = list[i];
      if (!gp || !gp.connected) continue;
      if (this._isRealGamepad(gp)) realPads.push(gp);
      else fallbackPads.push(gp);
    }
    // Prioritize standard-mapped real gamepads first so ghost HID devices never steal Slot 0
    realPads.sort((a, b) => (b.mapping === 'standard' ? 1 : 0) - (a.mapping === 'standard' ? 1 : 0));
    const chosen = realPads.length > 0 ? realPads : fallbackPads;
    for (let i = 0; i < chosen.length && i < 4; i++) {
      this._connectedPads.push(chosen[i]);
    }
    if (this._activeSoloPadIdx >= this._connectedPads.length) {
      this._activeSoloPadIdx = 0;
    }
    const sig = this._connectedPads.map((g) => `${g.index}:${g.id}`).join('|');
    if (sig !== this._lastPadSignature) {
      this._lastPadSignature = sig;
      this.onDevicesChange?.(this.getConnectedPadsInfo());
    }
  }

  getConnectedPadsInfo() {
    return this._connectedPads.map((gp, idx) => {
      const rawName = String(gp.id || `Controller ${idx + 1}`).replace(/\s*\([^)]*Vendor:[^)]*\)/gi, '').trim();
      return {
        padSlot: idx,
        gpIndex: gp.index,
        name: rawName || `Controller ${idx + 1}`,
        standard: gp.mapping === 'standard'
      };
    });
  }

  getConnectedPadCount() {
    return this._connectedPads.length;
  }

  setSlotSource(slotIdx, source) {
    if (slotIdx < 0 || slotIdx > 2) return;
    this.slotSources[slotIdx] = source || 'auto';
  }

  cycleSlotSource(slotIdx) {
    const order = ['auto', 'pad0', 'pad1', 'pad2', 'kb_wasd', 'kb_arrows', 'kb_ijkl'];
    const cur = this.slotSources[slotIdx] || 'auto';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    this.slotSources[slotIdx] = next;
    return next;
  }

  /**
   * Determines which physical device(s) drive each local player slot [0..playerCount-1].
   */
  resolveSlotBindings(playerCount = 1, isSingleOrOnline = false) {
    const pads = this._connectedPads;
    if (isSingleOrOnline || playerCount <= 1) {
      return [
        {
          padSlot: pads.length > 0 ? 0 : -1,
          kbProfile: 'kb_combined',
          label: pads.length > 0 ? 'PAD 1 + KEYS' : 'KEYBOARD'
        }
      ];
    }

    const n = Math.min(3, Math.max(2, playerCount));
    const bindings = [];
    for (let i = 0; i < n; i++) {
      const override = this.slotSources[i] || 'auto';
      if (override === 'pad0' || override === 'pad1' || override === 'pad2') {
        const ps = Number(override.slice(3));
        bindings.push({
          padSlot: ps,
          kbProfile: ps === 0 ? 'kb_wasd' : null,
          label: pads[ps] ? `PAD ${ps + 1}` : `PAD ${ps + 1} (WAIT)`
        });
        continue;
      }
      if (override === 'kb_wasd' || override === 'kb_arrows' || override === 'kb_ijkl') {
        const kLabel = override === 'kb_wasd' ? 'KEYS WASD' : override === 'kb_arrows' ? 'KEYS ARROWS' : 'KEYS IJKL';
        bindings.push({ padSlot: -1, kbProfile: override, label: kLabel });
        continue;
      }

      // Smart AUTO mapping: seamlessly supports 1, 2, or 3 controllers + laptop keyboard
      if (n === 2) {
        if (pads.length >= 2) {
          bindings.push(
            i === 0
              ? { padSlot: 0, kbProfile: 'kb_wasd', label: 'PAD 1' }
              : { padSlot: 1, kbProfile: 'kb_arrows', label: 'PAD 2' }
          );
        } else if (pads.length === 1) {
          bindings.push(
            i === 0
              ? { padSlot: -1, kbProfile: 'kb_wasd', label: 'LAPTOP WASD' }
              : { padSlot: 0, kbProfile: 'kb_arrows', label: 'PAD 1 + ARROWS' }
          );
        } else {
          bindings.push(
            i === 0
              ? { padSlot: -1, kbProfile: 'kb_wasd', label: 'KEYS WASD' }
              : { padSlot: -1, kbProfile: 'kb_arrows', label: 'KEYS ARROWS' }
          );
        }
      } else {
        // 3-Player match
        if (pads.length >= 3) {
          const kbBackup = i === 0 ? 'kb_wasd' : null;
          bindings.push({ padSlot: i, kbProfile: kbBackup, label: `PAD ${i + 1}` });
        } else if (pads.length === 2) {
          if (i === 0) bindings.push({ padSlot: -1, kbProfile: 'kb_wasd', label: 'LAPTOP WASD' });
          else if (i === 1) bindings.push({ padSlot: 0, kbProfile: 'kb_arrows', label: 'PAD 1' });
          else bindings.push({ padSlot: 1, kbProfile: null, label: 'PAD 2' });
        } else if (pads.length === 1) {
          if (i === 0) bindings.push({ padSlot: -1, kbProfile: 'kb_wasd', label: 'LAPTOP WASD' });
          else if (i === 1) bindings.push({ padSlot: -1, kbProfile: 'kb_arrows', label: 'KEYS ARROWS' });
          else bindings.push({ padSlot: 0, kbProfile: null, label: 'PAD 1' });
        } else {
          const kbName = i === 0 ? 'kb_wasd' : i === 1 ? 'kb_arrows' : 'kb_ijkl';
          const lbl = i === 0 ? 'KEYS WASD' : i === 1 ? 'KEYS ARROWS' : 'KEYS IJKL';
          bindings.push({ padSlot: -1, kbProfile: kbName, label: lbl });
        }
      }
    }
    if (padCountChanged) {
      this.onDevicesChange?.(this._connectedPads);
    }
    return bindings;
  }

  _readKeyboardProfile(profileName, out) {
    if (!profileName) return;
    const k = this.keys;
    const lk = this._latchedKeys;
    const down = (c) => k.has(c) || lk.has(c);
    let thr = false;
    let brk = false;
    let lft = false;
    let rgt = false;
    let hb = false;
    let bst = false;
    let wpn = false;
    let intr = false;
    let cam = false;
    let aimC = false;

    if (profileName === 'kb_wasd' || profileName === 'kb_combined') {
      thr = thr || k.has('KeyW');
      brk = brk || k.has('KeyS');
      lft = lft || k.has('KeyA');
      rgt = rgt || k.has('KeyD');
      hb = hb || down('Space');
      bst = bst || k.has('ShiftLeft') || (profileName === 'kb_combined' && k.has('ShiftRight'));
      wpn = wpn || down('KeyF');
      intr = intr || down('KeyE');
      cam = cam || down('KeyC');
      aimC = aimC || down('Tab');
    }
    if (profileName === 'kb_arrows' || profileName === 'kb_combined') {
      thr = thr || k.has('ArrowUp');
      brk = brk || k.has('ArrowDown');
      lft = lft || k.has('ArrowLeft');
      rgt = rgt || k.has('ArrowRight');
      hb = hb || down('Slash') || down('Period') || down('Numpad0');
      bst = bst || k.has('ShiftRight') || k.has('ControlRight');
      wpn = wpn || down('Quote') || down('Backslash') || down('NumpadEnter');
      intr = intr || down('Enter');
      cam = cam || down('BracketRight') || down('NumpadDecimal');
      aimC = aimC || down('BracketLeft');
    }
    if (profileName === 'kb_ijkl') {
      thr = k.has('KeyI');
      brk = k.has('KeyK');
      lft = k.has('KeyJ');
      rgt = k.has('KeyL');
      hb = down('KeyM') || down('Comma');
      bst = k.has('KeyH');
      wpn = down('KeyU');
      intr = down('KeyO');
      cam = down('KeyP');
      aimC = down('KeyY');
    }

    const prev = this._kbPrev[profileName];
    if (thr) {
      out.throttle = true;
      out.throttleAmount = 1;
      out.footForward = true;
    }
    if (brk) {
      out.brake = true;
      out.brakeAmount = 1;
      out.footBack = true;
    }
    if (lft) {
      out.left = true;
      out.footLeft = true;
    }
    if (rgt) {
      out.right = true;
      out.footRight = true;
    }
    const kbSteer = (lft ? 1 : 0) - (rgt ? 1 : 0);
    if (kbSteer !== 0) out.steer = kbSteer;
    if (hb) {
      out.handbrake = true;
      out.footJump = true;
    }
    if (bst) {
      out.boost = true;
      out.footSprint = true;
    }

    if (wpn) out.weaponHeld = true;
    if (wpn && !prev.weaponHeld) out.weaponJustPressed = true;
    if (!wpn && prev.weaponHeld) out.weaponJustReleased = true;
    if (intr && !prev.interact) out.interactJustPressed = true;
    if (cam && !prev.cam) out.camJustPressed = true;
    if (aimC && !prev.aimCycle) out.aimCycleJustPressed = true;

    prev.weaponHeld = wpn;
    prev.interact = intr;
    prev.cam = cam;
    prev.aimCycle = aimC;
  }

  _readGamepadIntoState(gp, prev, out) {
    if (!gp || !gp.connected) return false;
    let hadActivity = false;

    const ax0 = gp.axes?.[0] ?? 0; // Left Stick X: -1 Left, +1 Right
    const ax1 = gp.axes?.[1] ?? 0; // Left Stick Y: -1 Up, +1 Down
    const isStandard = gp.mapping === 'standard';
    const ax2 = gp.axes?.[2] ?? 0;
    const ax3 = gp.axes?.[3] ?? 0;
    const ax4 = gp.axes?.[4] ?? 0;
    const ax5 = gp.axes?.[5] ?? 0;

    const lx = applyStickDeadzone(ax0, DEADZONE_STICK);
    const ly = applyStickDeadzone(ax1, DEADZONE_STICK);

    let rawRx = 0;
    let rawRy = 0;
    if (isStandard) {
      rawRx = ax2;
      rawRy = ax3;
    } else if (gp.axes && gp.axes.length >= 6) {
      // Only treat D-Input look axes after they have rested near center so idle -1 triggers cannot spin the camera
      if (Math.abs(ax2) < 0.45) prev.ax2Neutral = true;
      if (Math.abs(ax5) < 0.45) prev.ax5Neutral = true;
      if (prev.ax2Neutral) rawRx = ax2;
      if (prev.ax5Neutral) rawRy = ax5;
    }
    const rx = applyStickDeadzone(rawRx, DEADZONE_LOOK);
    const ry = applyStickDeadzone(rawRy, DEADZONE_LOOK);

    let dUp = isButtonPressed(gp, 12);
    let dDown = isButtonPressed(gp, 13);
    let dLeft = isButtonPressed(gp, 14);
    let dRight = isButtonPressed(gp, 15);

    // DirectInput HAT switch (axes[9] in Chrome/Edge when mapping !== 'standard')
    if (!isStandard && gp.axes && gp.axes.length > 9) {
      const hat = gp.axes[9];
      if (hat >= -1.05 && hat <= 1.05) {
        if (hat < -0.62 || hat > 0.88) dUp = true;
        if (hat > -0.82 && hat < -0.08) dRight = true;
        if (hat > -0.25 && hat < 0.55) dDown = true;
        if (hat > 0.32 && hat <= 1.05) dLeft = true;
      }
    }

    const btnA = isButtonPressed(gp, 0); // Cross / A: Gas in car | Jump on foot
    const btnB = isButtonPressed(gp, 1); // Circle / B: Handbrake / Drift in car
    const btnX = isButtonPressed(gp, 2); // Square / X: Weapon aim/fire
    const btnY = isButtonPressed(gp, 3); // Triangle / Y: Enter/Drive car [E]
    const btnLB = isButtonPressed(gp, 4); // L1 / LB: Nitro Boost in car | Sprint on foot
    const btnRB = isButtonPressed(gp, 5); // R1 / RB: Weapon aim/fire
    const btnBack = isButtonPressed(gp, 8); // Select / Back: Respawn
    const btnStart = isButtonPressed(gp, 9); // Start / Options: Pause
    const btnL3 = isButtonPressed(gp, 10);
    const btnR3 = isButtonPressed(gp, 11);

    let valLT = readButtonValue(gp, 6);
    let valRT = readButtonValue(gp, 7);
    if (!isStandard && gp.axes && gp.axes.length >= 6) {
      // Some Windows DirectInput / DualSense pads send L2/R2 on axes[3]/axes[4] resting at -1.0
      if (Math.abs(ax3) < 0.45) prev.ax3Neutral = true;
      else if (!prev.ax3Neutral && ax3 < -0.85) prev.ax3Trigger = true;
      if (Math.abs(ax4) < 0.45) prev.ax4Neutral = true;
      else if (!prev.ax4Neutral && ax4 < -0.85) prev.ax4Trigger = true;
      if (valLT <= 0.05 && prev.ax3Trigger) valLT = Math.max(0, Math.min(1, (ax3 + 1) * 0.5));
      if (valRT <= 0.05 && prev.ax4Trigger) valRT = Math.max(0, Math.min(1, (ax4 + 1) * 0.5));
    }
    const rtAmt = valRT > DEADZONE_TRIGGER ? valRT : 0;
    const ltAmt = valLT > DEADZONE_TRIGGER ? valLT : 0;

    if (
      Math.abs(lx) > 0.05 ||
      Math.abs(ly) > 0.05 ||
      Math.abs(rx) > 0.05 ||
      Math.abs(ry) > 0.05 ||
      rtAmt > 0.05 ||
      ltAmt > 0.05 ||
      btnA || btnB || btnX || btnY || btnLB || btnRB || btnStart || btnBack ||
      dUp || dDown || dLeft || dRight
    ) {
      hadActivity = true;
      out.activeDeviceType = 'gamepad';
    }

    // Car throttle & brake/reverse (RT trigger or A button for gas; LT trigger for brake/reverse)
    const gasAmt = Math.max(rtAmt, btnA ? 1 : 0);
    if (gasAmt > 0.04) {
      out.throttle = true;
      out.throttleAmount = Math.max(out.throttleAmount, Math.min(1, gasAmt));
    }
    if (ltAmt > 0.04) {
      out.brake = true;
      // Match the keyboard brake's full-strength response as soon as LT is pressed.
      out.brakeAmount = 1;
    }

    // Analog steering (-lx because CarPhysics steer +1 = Left, -1 = Right)
    let stickSteer = -lx;
    if (Math.abs(stickSteer) < 0.02 && (dLeft || dRight)) {
      stickSteer = (dLeft ? 1 : 0) - (dRight ? 1 : 0);
    }
    if (Math.abs(stickSteer) > Math.abs(out.steer)) {
      out.steer = stickSteer;
    }
    if (stickSteer > 0.22 || dLeft) out.left = true;
    if (stickSteer < -0.22 || dRight) out.right = true;

    if (btnB) out.handbrake = true;
    if (btnLB || btnL3) out.boost = true;

    // Complete On-Foot controller locomotion (Left Stick 360 walk/back + A Jump + LB/RT Sprint + Right Stick look)
    if (ly < -0.28) out.footForward = true;
    if (ly > 0.28 || dDown) out.footBack = true;
    if (lx < -0.28 || dLeft) out.footLeft = true;
    if (lx > 0.28 || dRight) out.footRight = true;
    if (btnA) out.footJump = true;
    if (btnLB || btnL3 || rtAmt > 0.35) out.footSprint = true;

    if (Math.abs(rx) > 0.01) out.lookX += rx;
    if (Math.abs(ry) > 0.01) out.lookY += ry;

    const wpnHeld = btnX || btnRB;
    if (wpnHeld) out.weaponHeld = true;
    if (wpnHeld && !prev.weaponHeld) out.weaponJustPressed = true;
    if (!wpnHeld && prev.weaponHeld) out.weaponJustReleased = true;

    const camBtn = dUp;
    const aimCycleBtn = btnR3;
    if (btnY && !prev.interact) out.interactJustPressed = true;
    if (camBtn && !prev.cam) out.camJustPressed = true;
    if (aimCycleBtn && !prev.aimCycle) out.aimCycleJustPressed = true;
    if (btnStart && !prev.pause) out.pauseJustPressed = true;
    if (btnBack && !prev.respawn) out.respawnJustPressed = true;

    prev.weaponHeld = wpnHeld;
    prev.interact = btnY;
    prev.cam = camBtn;
    prev.aimCycle = aimCycleBtn;
    prev.pause = btnStart;
    prev.respawn = btnBack;
    return hadActivity;
  }

  /**
   * Poll all gamepads & keyboard once per animation frame (zero GC allocations).
   */
  pollFrame(playerCount = 1, isSingleOrOnline = false) {
    const prevPadCount = this._connectedPads.length;
    this._refreshConnectedList();
    const padCountChanged = this._connectedPads.length !== prevPadCount;

    const bindings = this.resolveSlotBindings(playerCount, isSingleOrOnline);
    const isSoloMerged = isSingleOrOnline || playerCount <= 1;
    for (let i = 0; i < 3; i++) {
      const s = this._slots[i];
      s.throttle = false;
      s.throttleAmount = 0;
      s.brake = false;
      s.brakeAmount = 0;
      s.left = false;
      s.right = false;
      s.steer = 0;
      s.handbrake = false;
      s.boost = false;
      s.footForward = false;
      s.footBack = false;
      s.footLeft = false;
      s.footRight = false;
      s.footSprint = false;
      s.footJump = false;
      s.lookX = 0;
      s.lookY = 0;
      s.weaponHeld = false;
      s.weaponJustPressed = false;
      s.weaponJustReleased = false;
      s.interactJustPressed = false;
      s.camJustPressed = false;
      s.aimCycleJustPressed = false;
      s.pauseJustPressed = false;
      s.respawnJustPressed = false;
      s.activeDeviceType = 'kb';

      const b = bindings[i];
      if (!b) {
        this._slotPadIdx[i] = -1;
        continue;
      }
      s.sourceLabel = b.label;
      if (b.kbProfile) {
        this._readKeyboardProfile(b.kbProfile, s);
      }
      if (i === 0 && isSoloMerged && this._connectedPads.length > 0) {
        // In Solo/Online mode, read EVERY connected controller so whichever USB/Bluetooth slot Windows assigned works immediately
        this._slotPadIdx[0] = this._activeSoloPadIdx;
        for (let p = 0; p < this._connectedPads.length; p++) {
          if (this._readGamepadIntoState(this._connectedPads[p], this._padPrev[p], s)) {
            this._activeSoloPadIdx = p;
            this._slotPadIdx[0] = p;
          }
        }
      } else if (b.padSlot >= 0 && this._connectedPads[b.padSlot]) {
        this._slotPadIdx[i] = b.padSlot;
        this._readGamepadIntoState(this._connectedPads[b.padSlot], this._padPrev[b.padSlot], s);
      } else {
        this._slotPadIdx[i] = -1;
      }
    }
    this._latchedKeys.clear();

    // Track Start, A (confirm), D-Pad (incl. D-Input HAT), and Left Stick across ALL connected pads
    this._menuJustPressed.left = false;
    this._menuJustPressed.right = false;
    this._menuJustPressed.up = false;
    this._menuJustPressed.down = false;
    this._menuJustPressed.confirm = false;
    this._menuJustPressed.pause =
      Boolean(this._slots[0]?.pauseJustPressed || this._slots[1]?.pauseJustPressed || this._slots[2]?.pauseJustPressed);

    for (let i = 0; i < this._connectedPads.length; i++) {
      const gp = this._connectedPads[i];
      const prev = this._padPrev[i];
      if (!gp || !prev) continue;
      let hatUp = false;
      let hatDown = false;
      let hatLeft = false;
      let hatRight = false;
      if (gp.mapping !== 'standard' && gp.axes && gp.axes.length > 9) {
        const hat = gp.axes[9];
        if (hat >= -1.05 && hat <= 1.05) {
          if (hat < -0.62 || hat > 0.88) hatUp = true;
          if (hat > -0.82 && hat < -0.08) hatRight = true;
          if (hat > -0.25 && hat < 0.55) hatDown = true;
          if (hat > 0.32 && hat <= 1.05) hatLeft = true;
        }
      }
      const l = isButtonPressed(gp, 14) || hatLeft || (gp.axes?.[0] ?? 0) < -0.6;
      const r = isButtonPressed(gp, 15) || hatRight || (gp.axes?.[0] ?? 0) > 0.6;
      const u = isButtonPressed(gp, 12) || hatUp || (gp.axes?.[1] ?? 0) < -0.6;
      const d = isButtonPressed(gp, 13) || hatDown || (gp.axes?.[1] ?? 0) > 0.6;
      const conf = isButtonPressed(gp, 0);
      if (l && !prev.menuLeft) this._menuJustPressed.left = true;
      if (r && !prev.menuRight) this._menuJustPressed.right = true;
      if (u && !prev.menuUp) this._menuJustPressed.up = true;
      if (d && !prev.menuDown) this._menuJustPressed.down = true;
      if (conf && !prev.menuConfirm) this._menuJustPressed.confirm = true;
      prev.menuLeft = l;
      prev.menuRight = r;
      prev.menuUp = u;
      prev.menuDown = d;
      prev.menuConfirm = conf;

      // Ensure unbound pads (e.g., 4th pad) can also trigger Start/Pause
      const padBound =
        this._slotPadIdx[0] === i || this._slotPadIdx[1] === i || this._slotPadIdx[2] === i;
      if (!padBound) {
        const st = isButtonPressed(gp, 9);
        if (st && !prev.pause) this._menuJustPressed.pause = true;
        prev.pause = st;
      }
    }

    if (padCountChanged) {
      this.onDevicesChange?.(this._connectedPads);
    }
    return bindings;
  }

  getSlotInput(slotIdx = 0) {
    return this._slots[slotIdx] || this._slots[0];
  }

  getMenuActions() {
    return this._menuJustPressed;
  }

  /**
   * Triggers a crisp one-shot rumble burst on the physical controller driving slotIdx.
   */
  addSlotRumblePulse(slotIdx = 0, strong = 0.5, weak = 0.4, durationSec = 0.16) {
    let padIdx = this._slotPadIdx[slotIdx];
    if ((padIdx === undefined || padIdx < 0) && slotIdx === 0 && this._connectedPads.length > 0) {
      padIdx = 0;
    }
    if (padIdx === undefined || padIdx < 0) return;
    const h = this._padHaptics[padIdx];
    if (!h) return;
    const s = Math.max(0, Math.min(1, strong));
    const w = Math.max(0, Math.min(1, weak));
    const dur = Math.max(0.05, Math.min(1.0, durationSec));
    if (s >= h.burstStrong * 0.85 || w >= h.burstWeak * 0.85 || h.burstTimer <= 0.02) {
      h.burstStrong = Math.max(h.burstStrong, s);
      h.burstWeak = Math.max(h.burstWeak, w);
      h.burstTimer = Math.max(h.burstTimer, dur);
    }
  }

  /**
   * Updates smooth continuous controller feedback (slow drift rumble, curbstones, gravel, boost).
   */
  stepSlotContinuousHaptics(
    slotIdx = 0,
    dt = 0.016,
    {
      driftAmt = 0,
      curbRumble = 0,
      offroadAmt = 0,
      boostActive = false,
      speedNorm = 0,
      isFrozen = false,
      isOnFoot = false
    } = {}
  ) {
    const padIdx = this._slotPadIdx[slotIdx];
    if (padIdx === undefined || padIdx < 0) return;
    const h = this._padHaptics[padIdx];
    if (!h) return;

    let tgtStrong = 0;
    let tgtWeak = 0;
    if (!isOnFoot) {
      if (isFrozen) {
        tgtStrong = 0.16;
        tgtWeak = 0.30;
      } else {
        // Gentle, silky low-frequency purr during smooth drifting
        const driftStrong = driftAmt * 0.24;
        const driftWeak = driftAmt * 0.14;
        // High-frequency tactile texture for kerbs, off-road gravel, and nitro boost
        const curbS = curbRumble * 0.14;
        const curbW = curbRumble * 0.34;
        const offS = offroadAmt * 0.15;
        const offW = offroadAmt * 0.22;
        const boostS = boostActive ? 0.08 : 0;
        const boostW = boostActive ? 0.15 : 0;
        const roadHum = speedNorm > 0.62 ? (speedNorm - 0.62) * 0.09 : 0;
        tgtStrong = Math.min(0.45, Math.max(driftStrong, curbS, offS) + boostS * 0.6);
        tgtWeak = Math.min(0.55, Math.max(driftWeak, curbW, offW) + boostW + roadHum);
      }
    }

    const blend = 1 - Math.exp(-8.5 * Math.min(0.05, Math.max(0.002, dt)));
    h.contStrong += (tgtStrong - h.contStrong) * blend;
    h.contWeak += (tgtWeak - h.contWeak) * blend;
    if (h.contStrong < 0.015) h.contStrong = 0;
    if (h.contWeak < 0.015) h.contWeak = 0;
  }

  _sendPadEffect(gp, strong, weak, durMs) {
    if (!gp) return;
    const act = gp.vibrationActuator;
    if (act && typeof act.playEffect === 'function') {
      const hIdx = this._connectedPads.indexOf(gp);
      const h = hIdx >= 0 ? this._padHaptics[hIdx] : null;
      const p = h ? h.effectParams : { startDelay: 0, duration: durMs, weakMagnitude: weak, strongMagnitude: strong };
      p.startDelay = 0;
      p.duration = durMs;
      p.weakMagnitude = weak;
      p.strongMagnitude = strong;
      try {
        const res = act.playEffect(act.type === 'dual-rumble' ? 'dual-rumble' : 'dual-rumble', p);
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch {}
      return;
    }
    const legacy = gp.hapticActuators?.[0];
    if (legacy && typeof legacy.pulse === 'function') {
      try {
        const mag = Math.max(strong, weak * 0.85);
        const res = legacy.pulse(mag, durMs);
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch {}
    }
  }

  /**
   * Flushes blended rumble bursts & continuous drift/road vibration once per frame (~25Hz throttle).
   */
  flushHaptics(dt = 0.016) {
    for (let i = 0; i < this._padHaptics.length; i++) {
      const h = this._padHaptics[i];
      const gp = this._connectedPads[i];
      if (!gp) {
        h.burstTimer = 0;
        h.burstStrong = 0;
        h.burstWeak = 0;
        h.contStrong = 0;
        h.contWeak = 0;
        continue;
      }

      if (h.burstTimer > 0) {
        h.burstTimer = Math.max(0, h.burstTimer - dt);
        if (h.burstTimer <= 0) {
          h.burstStrong = 0;
          h.burstWeak = 0;
        }
      }

      const outStrong = Math.min(1, Math.max(h.burstStrong, h.contStrong));
      const outWeak = Math.min(1, Math.max(h.burstWeak, h.contWeak));
      const bigJump =
        Math.abs(outStrong - h.lastStrong) > 0.20 ||
        Math.abs(outWeak - h.lastWeak) > 0.20 ||
        ((outStrong === 0 && outWeak === 0) && (h.lastStrong > 0 || h.lastWeak > 0));

      h.accum += dt;
      if (bigJump || (h.accum >= 0.042 && (outStrong > 0.01 || outWeak > 0.01))) {
        h.accum = 0;
        h.lastStrong = outStrong;
        h.lastWeak = outWeak;
        if (outStrong <= 0.01 && outWeak <= 0.01) {
          const act = gp.vibrationActuator;
          if (act && typeof act.reset === 'function') {
            try { act.reset().catch?.(() => {}); } catch {}
          } else {
            this._sendPadEffect(gp, 0, 0, 40);
          }
        } else {
          this._sendPadEffect(gp, outStrong, outWeak, 95);
        }
      }
    }
  }

  stopAllHaptics() {
    for (let i = 0; i < this._padHaptics.length; i++) {
      const h = this._padHaptics[i];
      h.burstTimer = 0;
      h.burstStrong = 0;
      h.burstWeak = 0;
      h.contStrong = 0;
      h.contWeak = 0;
      h.lastStrong = 0;
      h.lastWeak = 0;
      const gp = this._connectedPads[i];
      const act = gp?.vibrationActuator;
      if (act && typeof act.reset === 'function') {
        try { act.reset().catch?.(() => {}); } catch {}
      } else if (gp) {
        this._sendPadEffect(gp, 0, 0, 30);
      }
    }
  }

  dispose() {
    this.stopAllHaptics();
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
    window.removeEventListener('gamepadconnected', this._onPadEvent);
    window.removeEventListener('gamepaddisconnected', this._onPadEvent);
  }
}
