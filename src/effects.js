import * as THREE from 'three';

/** Skid marks: ring buffer of quads, one strip per wheel. */
export class SkidMarks {
  constructor(scene, maxQuads = 4000) {
    this.max = maxQuads;
    this.pos = new Float32Array(maxQuads * 4 * 3);
    this.col = new Float32Array(maxQuads * 4 * 4);
    const idx = new Uint32Array(maxQuads * 6);
    for (let i = 0; i < maxQuads; i++) {
      const v = i * 4;
      idx.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], i * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.setDrawRange(0, 0);
    this.geo = g;
    const m = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
    this.head = 0;
    this.count = 0;
    this.last = [null, null, null, null];
    this.dirty = false;
  }

  /** p: contact point, side: lateral direction, intensity 0..1, color rgb */
  add(wheel, p, side, intensity, rgb, width) {
    const last = this.last[wheel];
    if (intensity <= 0.02 || !p) { this.last[wheel] = null; return; }
    const lift = 0.025;
    const l = new THREE.Vector3(p.x + side.x * width / 2, p.y + lift, p.z + side.z * width / 2);
    const r = new THREE.Vector3(p.x - side.x * width / 2, p.y + lift, p.z - side.z * width / 2);
    if (!last) { this.last[wheel] = { l, r, a: intensity, p: p.clone() }; return; }
    if (last.p.distanceToSquared(p) < 0.09) return;
    if (last.p.distanceToSquared(p) > 9) { this.last[wheel] = { l, r, a: intensity, p: p.clone() }; return; }

    const q = this.head;
    const o = q * 12;
    this.pos.set([last.l.x, last.l.y, last.l.z, last.r.x, last.r.y, last.r.z, l.x, l.y, l.z, r.x, r.y, r.z], o);
    const c = q * 16;
    const a0 = last.a * 0.75, a1 = intensity * 0.75;
    this.col.set([rgb[0], rgb[1], rgb[2], a0, rgb[0], rgb[1], rgb[2], a0, rgb[0], rgb[1], rgb[2], a1, rgb[0], rgb[1], rgb[2], a1], c);
    this.head = (this.head + 1) % this.max;
    this.count = Math.min(this.max, this.count + 1);
    this.last[wheel] = { l, r, a: intensity, p: p.clone() };
    this.dirty = true;
  }

  flush() {
    if (!this.dirty) return;
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
    this.geo.setDrawRange(0, this.count * 6);
    this.dirty = false;
  }
}

/** Tyre smoke / dust puffs */
export class Smoke {
  constructor(scene, max = 260) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.rgb = new Float32Array(max * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const ctx = c.getContext('2d');
    const grd = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.5, 'rgba(255,255,255,.45)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grd; ctx.fillRect(0, 0, 64, 64);
    const m = new THREE.PointsMaterial({
      size: 2.8, map: new THREE.CanvasTexture(c), vertexColors: true, transparent: true, depthWrite: false, sizeAttenuation: true,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    scene.add(this.points);
    this.next = 0;
  }

  emit(p, v, rgb, amount) {
    const i = this.next; this.next = (this.next + 1) % this.max;
    this.pos.set([p.x + (Math.random() - .5) * .3, p.y + 0.15, p.z + (Math.random() - .5) * .3], i * 3);
    this.vel.set([v.x * 0.3 + (Math.random() - .5), 0.6 + Math.random() * 0.8, v.z * 0.3 + (Math.random() - .5)], i * 3);
    this.life[i] = this.maxLife[i] = 1.0 + Math.random() * 0.8 * amount;
    this.rgb.set(rgb, i * 3);
  }

  update(dt) {
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) { this.col[i * 4 + 3] = 0; continue; }
      this.life[i] -= dt;
      const k = i * 3;
      this.pos[k] += this.vel[k] * dt; this.pos[k + 1] += this.vel[k + 1] * dt; this.pos[k + 2] += this.vel[k + 2] * dt;
      this.vel[k] *= 0.97; this.vel[k + 2] *= 0.97;
      const t = Math.max(0, this.life[i] / this.maxLife[i]);
      this.col[i * 4] = this.rgb[k]; this.col[i * 4 + 1] = this.rgb[k + 1]; this.col[i * 4 + 2] = this.rgb[k + 2];
      this.col[i * 4 + 3] = t * (1 - t) * 0.55; // light haze, not a wall of smoke
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.color.needsUpdate = true;
  }
}
