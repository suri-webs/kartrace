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
  if (typeof btn.value === 'number') return btn.value;
  return btn.pressed ? 1 : 0;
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

  _refreshConnectedList() {
    this._connectedPads.length = 0;
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    const list = navigator.getGamepads();
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const gp = list[i];
      if (gp && gp.connected) {
        this._connectedPads.push(gp);
      }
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
    if (!gp || !gp.connected) return;
    out.activeDeviceType = 'gamepad';

    const ax0 = gp.axes?.[0] ?? 0; // Left Stick X: -1 Left, +1 Right
    const ax1 = gp.axes?.[1] ?? 0; // Left Stick Y: -1 Up, +1 Down
    const ax2 = gp.axes?.[2] ?? 0; // Right Stick X
    const ax3 = gp.axes?.[3] ?? 0; // Right Stick Y

    const lx = applyStickDeadzone(ax0, DEADZONE_STICK);
    const ly = applyStickDeadzone(ax1, DEADZONE_STICK);
    const rx = applyStickDeadzone(ax2, DEADZONE_LOOK);
    const ry = applyStickDeadzone(ax3, DEADZONE_LOOK);

    const dUp = isButtonPressed(gp, 12);
    const dDown = isButtonPressed(gp, 13);
    const dLeft = isButtonPressed(gp, 14);
    const dRight = isButtonPressed(gp, 15);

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

    const valLT = readButtonValue(gp, 6);
    const valRT = readButtonValue(gp, 7);
    const rtAmt = valRT > DEADZONE_TRIGGER ? valRT : 0;
    const ltAmt = valLT > DEADZONE_TRIGGER ? valLT : 0;

    // Car throttle & brake/reverse (RT trigger or A button for gas; LT trigger for brake/reverse)
    const gasAmt = Math.max(rtAmt, btnA ? 1 : 0);
    if (gasAmt > 0.04) {
      out.throttle = true;
      out.throttleAmount = Math.max(out.throttleAmount, Math.min(1, gasAmt));
    }
    if (ltAmt > 0.04) {
      out.brake = true;
      out.brakeAmount = Math.max(out.brakeAmount, Math.min(1, ltAmt));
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
  }

  /**
   * Poll all gamepads & keyboard once per animation frame (zero GC allocations).
   */
  pollFrame(playerCount = 1, isSingleOrOnline = false) {
    this._refreshConnectedList();

    const bindings = this.resolveSlotBindings(playerCount, isSingleOrOnline);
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
      if (!b) continue;
      s.sourceLabel = b.label;
      if (b.kbProfile) {
        this._readKeyboardProfile(b.kbProfile, s);
      }
      if (b.padSlot >= 0 && this._connectedPads[b.padSlot]) {
        this._readGamepadIntoState(this._connectedPads[b.padSlot], this._padPrev[b.padSlot], s);
      }
    }
    this._latchedKeys.clear();

    // Track Start button & D-Pad on Pad 0 for menu / modal convenience
    this._menuJustPressed.left = false;
    this._menuJustPressed.right = false;
    this._menuJustPressed.up = false;
    this._menuJustPressed.down = false;
    this._menuJustPressed.confirm = false;
    this._menuJustPressed.pause = false;

    for (let i = 0; i < this._connectedPads.length; i++) {
      const gp = this._connectedPads[i];
      const prev = this._padPrev[i];
      if (!gp || !prev) continue;
      if (i === 0) {
        const l = isButtonPressed(gp, 14) || (gp.axes?.[0] ?? 0) < -0.6;
        const r = isButtonPressed(gp, 15) || (gp.axes?.[0] ?? 0) > 0.6;
        const u = isButtonPressed(gp, 12) || (gp.axes?.[1] ?? 0) < -0.6;
        const d = isButtonPressed(gp, 13) || (gp.axes?.[1] ?? 0) > 0.6;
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
      }
      // Pressing Start on ANY connected controller triggers Pause / Menu Confirm
      const st = isButtonPressed(gp, 9);
      if (st && !prev.pause && this._slots[i] === undefined) {
        prev.pause = st;
      }
      if (this._slots[0]?.pauseJustPressed || this._slots[1]?.pauseJustPressed || this._slots[2]?.pauseJustPressed) {
        this._menuJustPressed.pause = true;
      }
    }

    return bindings;
  }

  getSlotInput(slotIdx = 0) {
    return this._slots[slotIdx] || this._slots[0];
  }

  getMenuActions() {
    return this._menuJustPressed;
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
    window.removeEventListener('gamepadconnected', this._onPadEvent);
    window.removeEventListener('gamepaddisconnected', this._onPadEvent);
  }
}
