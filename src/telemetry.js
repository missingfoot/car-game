import * as THREE from 'three';

/**
 * Small handling-telemetry overlay: per-wheel slip (colour) and load (bars),
 * a g-g diagram, and a 0-100 km/h timer.
 */
export class Telemetry {
  constructor(canvas) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.visible = false;
    this.prevVel = null;
    this.acc = new THREE.Vector3();
    this.trail = [];
    this.launch = { armed: false, t0: 0, result: null, top: 0 };
    this.frame = 0;
  }

  toggle(force) {
    this.visible = force ?? !this.visible;
    this.c.classList.toggle('hidden', !this.visible);
  }

  update(dt, st, tel, car, now) {
    // Acceleration (low-passed) in the car frame
    if (this.prevVel && dt > 0) {
      const a = st.vel.clone().sub(this.prevVel).divideScalar(dt);
      this.acc.lerp(a, Math.min(1, dt * 8));
    }
    this.prevVel = st.vel.clone();
    const right = new THREE.Vector3(-1, 0, 0).applyQuaternion(st.quat); // Jolt +X is the car's left
    const gLat = this.acc.dot(right) / 9.81, gLong = this.acc.dot(st.fwd) / 9.81;

    // 0-100 timer: arms when stopped, starts when moving
    const kmh = Math.abs(st.forwardSpeed) * 3.6;
    const L = this.launch;
    if (kmh < 0.5) { L.armed = true; L.t0 = 0; L.top = 0; }
    else if (L.armed && !L.t0) L.t0 = now;
    if (L.armed && L.t0 && kmh >= 100) { L.result = (now - L.t0) / 1000; L.armed = false; }
    L.top = Math.max(L.top, kmh);

    this.trail.push([gLat, gLong]);
    if (this.trail.length > 90) this.trail.shift();
    if (!this.visible || (this.frame++ & 1)) return; // draw at half rate

    const ctx = this.ctx;
    ctx.clearRect(0, 0, 300, 300);

    // ---- Car diagram with wheels ----
    const cx = 70, cy = 105;
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(cx - 28, cy - 62, 56, 124);
    const wp = [[-1, -1], [1, -1], [-1, 1], [1, 1]]; // screen: FL(left, top) FR, RL, RR (Jolt wheel 0 = FL)
    tel.wheels.forEach((w, i) => {
      const [sx, sy] = wp[i];
      const x = cx + sx * 38, y = cy + sy * 44;
      const slip = Math.max(Math.abs(w.lat) * 57.3 / 12, Math.abs(w.long) / 0.15);
      const k = w.contact ? Math.min(1, slip) * Math.min(1, st.speed / 3) : 0;
      ctx.save(); ctx.translate(x, y);
      if (i < 2) ctx.rotate(car.wheels[i].GetSteerAngle() * -1);
      ctx.fillStyle = w.contact ? `hsl(${120 - k * 120}, 85%, 50%)` : '#555';
      ctx.fillRect(-7, -15, 14, 30);
      ctx.restore();
      // Load bar (normalised to the static corner weight)
      const load = Math.min(2.2, w.load / (car.mass / 4 * 9.81));
      const bx = x + sx * 16 - (sx < 0 ? 5 : 0);
      ctx.fillStyle = 'rgba(255,255,255,0.15)'; ctx.fillRect(bx, y - 22, 5, 44);
      ctx.fillStyle = '#7fd4ff'; ctx.fillRect(bx, y + 22 - load * 20, 5, load * 20);
    });

    // ---- g-g diagram ----
    const gx = 225, gy = 80, gr = 60; // radius = 1.5 g
    ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 1.5;
    for (const r of [0.5, 1, 1.5]) { ctx.beginPath(); ctx.arc(gx, gy, gr * r / 1.5, 0, Math.PI * 2); ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(gx - gr, gy); ctx.lineTo(gx + gr, gy); ctx.moveTo(gx, gy - gr); ctx.lineTo(gx, gy + gr); ctx.stroke();
    ctx.fillStyle = 'rgba(255,200,80,0.35)';
    for (const [a, b] of this.trail) ctx.fillRect(gx + a / 1.5 * gr - 1.5, gy - b / 1.5 * gr - 1.5, 3, 3);
    ctx.fillStyle = '#ffcf4d';
    ctx.beginPath(); ctx.arc(gx + THREE.MathUtils.clamp(gLat, -1.6, 1.6) / 1.5 * gr, gy - THREE.MathUtils.clamp(gLong, -1.6, 1.6) / 1.5 * gr, 6, 0, Math.PI * 2); ctx.fill();

    // ---- Numbers ----
    ctx.fillStyle = '#fff'; ctx.font = 'bold 22px system-ui, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(`lat ${gLat.toFixed(2)}g`, 160, 172);
    ctx.fillText(`lon ${gLong.toFixed(2)}g`, 160, 198);
    ctx.font = '20px system-ui, sans-serif';
    ctx.fillText(`0-100  ${L.result ? L.result.toFixed(2) + ' s' : '—'}`, 12, 236);
    ctx.fillText(`top ${L.top.toFixed(0)} km/h`, 160, 236);
    const rearSlip = (Math.abs(tel.wheels[2].lat) + Math.abs(tel.wheels[3].lat)) / 2 * 57.3;
    ctx.fillText(`rear slip ${rearSlip.toFixed(0)}°`, 12, 264);
    ctx.fillText(`TC ${(car.tc * 100).toFixed(0)}%`, 160, 264);
    ctx.fillText(`damage ${(car.deform.damage() * 100).toFixed(0)}%`, 12, 290);
    ctx.fillText(`ABS ${(car.abs * 100).toFixed(0)}%`, 160, 290);
  }
}
