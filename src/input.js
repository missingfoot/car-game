const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/**
 * Steering from the phone's accelerometer (gravity vector), pedals from touch buttons,
 * keyboard as a desktop fallback.
 *
 * The steering angle is the roll of the phone around its long axis, measured from the
 * gravity vector: asin(gx / |g|). That works both when the phone is held upright like a
 * steering wheel and when it's held flat-ish and tilted, and it's insensitive to pitch.
 */
export class Input {
  constructor() {
    this.state = { throttle: 0, brake: 0, handbrake: 0, steer: 0 };
    this.pedals = { gas: false, brake: false, hand: false };
    this.keys = new Set();
    this.sensitivity = 30;   // degrees of tilt for full lock
    this.invert = false;
    this.center = 0;
    this.rawTilt = 0;        // degrees, low-pass filtered
    this.hasGyro = false;
    this.gyroEnabled = false;
    this.onMotion = this.onMotion.bind(this);

    window.addEventListener('keydown', e => { this.keys.add(e.code); });
    window.addEventListener('keyup', e => { this.keys.delete(e.code); });
  }

  async enableGyro() {
    try {
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        const res = await DeviceMotionEvent.requestPermission();
        if (res !== 'granted') return false;
      }
      window.addEventListener('devicemotion', this.onMotion);
      this.gyroEnabled = true;
      return true;
    } catch (e) {
      console.warn('Gyro unavailable', e);
      return false;
    }
  }

  onMotion(e) {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x === null) return;
    let x = a.x, y = a.y;
    const z = a.z || 0;
    // Compensate if the UI is rotated (we target portrait, but be robust)
    const ang = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * Math.PI / 180;
    if (ang) { const c = Math.cos(ang), s = Math.sin(ang); [x, y] = [x * c + y * s, -x * s + y * c]; }
    const g = Math.hypot(x, y, z) || 9.81;
    let tilt = Math.asin(Math.max(-1, Math.min(1, x / g))) * 180 / Math.PI;
    if (!isIOS) tilt = -tilt; // Android reports the reaction force; iOS the opposite sign
    this.rawTilt += (tilt - this.rawTilt) * 0.45;
    this.hasGyro = true;
  }

  calibrate() { this.center = this.rawTilt; }

  bindPedal(el, key) {
    const down = (e) => { e.preventDefault(); el.setPointerCapture?.(e.pointerId); this.pedals[key] = true; el.classList.add('active'); navigator.vibrate?.(8); };
    const up = (e) => { e.preventDefault(); this.pedals[key] = false; el.classList.remove('active'); };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
    el.addEventListener('contextmenu', e => e.preventDefault());
  }

  update(dt) {
    const k = this.keys;
    const gas = this.pedals.gas || k.has('ArrowUp') || k.has('KeyW');
    const brk = this.pedals.brake || k.has('ArrowDown') || k.has('KeyS');
    const hand = this.pedals.hand || k.has('Space');

    // Pedals ramp in/out like a real foot rather than switching instantly
    const ramp = (cur, on, up, downRate) => on ? Math.min(1, cur + up * dt) : Math.max(0, cur - downRate * dt);
    this.state.throttle = ramp(this.state.throttle, gas, 5, 8);
    this.state.brake = ramp(this.state.brake, brk, 7, 10);
    this.state.handbrake = hand ? 1 : 0;

    let steer = 0;
    const left = k.has('ArrowLeft') || k.has('KeyA');
    const right = k.has('ArrowRight') || k.has('KeyD');
    if (left || right) {
      steer = (right ? 1 : 0) - (left ? 1 : 0);
    } else if (this.hasGyro) {
      let t = this.rawTilt - this.center;
      if (this.invert) t = -t;
      const dead = 1.5;
      t = Math.sign(t) * Math.max(0, Math.abs(t) - dead);
      const n = Math.max(-1, Math.min(1, t / (this.sensitivity - dead)));
      steer = Math.sign(n) * (0.55 * Math.abs(n) + 0.45 * n * n); // mild expo for precision near centre
    }
    this.state.steer = steer;
    return this.state;
  }
}
