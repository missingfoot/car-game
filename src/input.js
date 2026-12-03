const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/**
 * Steering from the phone's orientation, pedals from touch buttons, keyboard as a desktop fallback.
 *
 * The steering angle is the roll of the phone around its long axis, i.e. the sideways
 * component of the gravity direction in the phone's frame. That works both when the phone
 * is held upright like a steering wheel and when it's held flat-ish, and ignores pitch.
 *
 * We prefer `deviceorientation` (sensor-fused with the gyroscope: smooth, and it doesn't
 * react to hand jolts the way the raw accelerometer does), so tiny tilts can be used for
 * full lock. `devicemotion` (accelerometer) is the fallback.
 */
export class Input {
  constructor() {
    this.state = { throttle: 0, brake: 0, handbrake: 0, steer: 0 };
    this.pedals = { gas: false, brake: false, hand: false };
    this.keys = new Set();
    this.sensitivity = 6;    // degrees of tilt for full lock
    this.invert = false;
    this.center = 0;
    this.rawTilt = 0;        // degrees, low-pass filtered
    this.hasGyro = false;
    this.gyroEnabled = false;
    this.source = null;      // 'orientation' | 'motion'
    this.onMotion = this.onMotion.bind(this);
    this.onOrientation = this.onOrientation.bind(this);

    window.addEventListener('keydown', e => { this.keys.add(e.code); });
    window.addEventListener('keyup', e => { this.keys.delete(e.code); });
  }

  async enableGyro() {
    try {
      // iOS 13+: both need an explicit permission from a user gesture
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        await DeviceOrientationEvent.requestPermission().catch(() => 'denied');
      }
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        await DeviceMotionEvent.requestPermission().catch(() => 'denied');
      }
      window.addEventListener('deviceorientation', this.onOrientation);
      window.addEventListener('devicemotion', this.onMotion);
      this.gyroEnabled = true;
      return true;
    } catch (e) {
      console.warn('Gyro unavailable', e);
      return false;
    }
  }

  screenAngle() {
    return ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * Math.PI / 180;
  }

  onOrientation(e) {
    if (e.beta === null || e.gamma === null) return;
    const b = e.beta * Math.PI / 180, g = e.gamma * Math.PI / 180;
    // Earth "up" expressed in the device frame (W3C Z-X'-Y'' Euler angles)
    let x = -Math.cos(b) * Math.sin(g), y = Math.sin(b);
    const ang = this.screenAngle();
    if (ang) { const c = Math.cos(ang), s = Math.sin(ang); [x, y] = [x * c + y * s, -x * s + y * c]; }
    const tilt = -Math.asin(Math.max(-1, Math.min(1, x))) * 180 / Math.PI;
    this.source = 'orientation';
    this.filter(tilt, 0.6);
  }

  filter(tilt, k) {
    // Light smoothing: reject sensor noise without adding noticeable lag
    if (!this.hasGyro) this.rawTilt = tilt;
    this.rawTilt += (tilt - this.rawTilt) * k;
    this.hasGyro = true;
  }

  onMotion(e) {
    if (this.source === 'orientation') return;
    const a = e.accelerationIncludingGravity;
    if (!a || a.x === null) return;
    let x = a.x, y = a.y;
    const z = a.z || 0;
    // Compensate if the UI is rotated (we target portrait, but be robust)
    const ang = this.screenAngle();
    if (ang) { const c = Math.cos(ang), s = Math.sin(ang); [x, y] = [x * c + y * s, -x * s + y * c]; }
    const g = Math.hypot(x, y, z) || 9.81;
    let tilt = Math.asin(Math.max(-1, Math.min(1, x / g))) * 180 / Math.PI;
    if (!isIOS) tilt = -tilt; // Android reports the reaction force; iOS the opposite sign
    this.source = 'motion';
    this.filter(tilt, 0.3);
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
      const dead = 0.15; // tiny dead zone, just enough to hold dead-straight
      t = Math.sign(t) * Math.max(0, Math.abs(t) - dead);
      steer = Math.max(-1, Math.min(1, t / (this.sensitivity - dead))); // linear: small moves = small steer
    }
    this.state.steer = steer;
    return this.state;
  }
}
