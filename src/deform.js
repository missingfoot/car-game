import * as THREE from 'three';

/**
 * A small node-and-beam body for crash deformation, in the spirit of BeamNG but much simpler.
 *
 * - Nodes sit on a lattice that encloses the vehicle body (in vehicle-local space).
 * - Beams connect each node to its neighbours (edges + face/volume diagonals) plus longer
 *   "bending" beams, so the lattice behaves like a stiff 3-D truss.
 * - Beams are elasto-plastic: past a yield strain their rest length flows to the new
 *   length, so dents stay. Nodes along the frame rails are pinned to the (rigid) chassis.
 * - In a crash the obstacle intrudes into the lattice by a depth set by the impact energy;
 *   the truss is solved around it (position-based), so the dent spreads and yields naturally.
 * - Visual meshes are skinned to the lattice with trilinear weights.
 *
 * Driving physics stay on Jolt's rigid vehicle. This only deforms what you see.
 */
export class NodeBeamBody {
  constructor({ min, max, dims, fixed }) {
    this.min = min; this.max = max; this.dims = dims;
    const [nx, ny, nz] = dims;
    const n = nx * ny * nz;
    this.n = n;
    this.rest = new Float32Array(n * 3);
    this.pos = new Float32Array(n * 3);
    this.fixed = new Uint8Array(n);
    this.cell = new THREE.Vector3((max.x - min.x) / (nx - 1), (max.y - min.y) / (ny - 1), (max.z - min.z) / (nz - 1));
    const id = (i, j, k) => (k * ny + j) * nx + i;
    this.id = id;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const p = id(i, j, k);
      const x = min.x + i * this.cell.x, y = min.y + j * this.cell.y, z = min.z + k * this.cell.z;
      this.rest.set([x, y, z], p * 3);
      if (fixed(x, y, z, i, j, k)) this.fixed[p] = 1;
    }
    // Beams
    const a = [], b = [], stiff = [];
    const link = (p, q, s) => { a.push(p); b.push(q); stiff.push(s); };
    const dirs = [];
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (dz > 0 || (dz === 0 && dy > 0) || (dz === 0 && dy === 0 && dx > 0)) dirs.push([dx, dy, dz]);
    }
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      for (const [dx, dy, dz] of dirs) {
        const i2 = i + dx, j2 = j + dy, k2 = k + dz;
        if (i2 < 0 || j2 < 0 || k2 < 0 || i2 >= nx || j2 >= ny || k2 >= nz) continue;
        const diag = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
        link(id(i, j, k), id(i2, j2, k2), diag === 1 ? 1 : 0.7);
      }
      // bending beams (skip one node) resist folding
      if (i + 2 < nx) link(id(i, j, k), id(i + 2, j, k), 0.35);
      if (j + 2 < ny) link(id(i, j, k), id(i, j + 2, k), 0.35);
      if (k + 2 < nz) link(id(i, j, k), id(i, j, k + 2), 0.35);
    }
    this.ba = Int32Array.from(a); this.bb = Int32Array.from(b);
    this.bk = Float32Array.from(stiff);
    this.L0 = new Float32Array(a.length);
    this.Lorig = new Float32Array(a.length);
    this.yieldStrain = 0.015;
    this.meshes = [];
    this.reset();
  }

  reset() {
    this.pos.set(this.rest);
    this.resetting = true;
    for (let e = 0; e < this.ba.length; e++) {
      const p = this.ba[e] * 3, q = this.bb[e] * 3;
      const L = Math.hypot(this.rest[q] - this.rest[p], this.rest[q + 1] - this.rest[p + 1], this.rest[q + 2] - this.rest[p + 2]);
      this.L0[e] = this.Lorig[e] = L;
    }
    this.dirty = true;
    this.updateMeshes();
    this.resetting = false;
  }

  /** Skin a mesh (its geometry must already be in vehicle-local space). */
  bind(mesh) {
    const g = mesh.geometry;
    const P = g.attributes.position;
    const base = new Float32Array(P.array);
    const cellIdx = new Int32Array(P.count);
    const t = new Float32Array(P.count * 3);
    const [nx, ny, nz] = this.dims;
    for (let v = 0; v < P.count; v++) {
      const fx = THREE.MathUtils.clamp((base[v * 3] - this.min.x) / this.cell.x, 0, nx - 1.0001);
      const fy = THREE.MathUtils.clamp((base[v * 3 + 1] - this.min.y) / this.cell.y, 0, ny - 1.0001);
      const fz = THREE.MathUtils.clamp((base[v * 3 + 2] - this.min.z) / this.cell.z, 0, nz - 1.0001);
      const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
      cellIdx[v] = this.id(i, j, k);
      t[v * 3] = fx - i; t[v * 3 + 1] = fy - j; t[v * 3 + 2] = fz - k;
    }
    // Keep the authored normals (hard edges, smoothing groups) and add only the change the
    // dent makes: n = authored + (normals of the dented shape - normals of the undented shape)
    const N = g.attributes.normal;
    const authored = N ? new Float32Array(N.array) : null;
    let restN = null;
    if (authored) {
      g.computeVertexNormals();
      restN = new Float32Array(g.attributes.normal.array);
      g.attributes.normal.array.set(authored);
    }
    this.meshes.push({ mesh, base, cellIdx, t, authored, restN, moved: false });
  }

  /**
   * Crash input. `p` = contact point, `dir` = unit direction pushing INTO the body,
   * `speed` = effective impact speed (m/s), all in vehicle-local space.
   *
   * The obstacle is modelled as a rounded punch that intrudes into the lattice by a depth
   * that grows with impact energy (~v²). Nodes it reaches are held on its surface while the
   * truss is solved, so the surrounding beams stretch and yield and the dent stays.
   */
  impact(p, dir, speed) {
    const depth = Math.min(1.0, 0.0034 * speed * speed);
    if (depth < 0.01) return;
    const R = THREE.MathUtils.clamp(0.55 + speed * 0.045, 0.55, 1.5); // contact patch radius
    const pos = this.pos;
    const probe = (v) => {
      const o = v * 3, rx = pos[o] - p.x, ry = pos[o + 1] - p.y, rz = pos[o + 2] - p.z;
      const along = rx * dir.x + ry * dir.y + rz * dir.z;
      return [along, Math.sqrt(Math.max(0, rx * rx + ry * ry + rz * rz - along * along))];
    };
    // Body surface along `dir` near the contact = outermost node in the patch
    let surf = Infinity;
    for (let v = 0; v < this.n; v++) { const [along, lat] = probe(v); if (lat < R) surf = Math.min(surf, along); }
    if (!Number.isFinite(surf)) return;
    const held = [];
    for (let v = 0; v < this.n; v++) {
      if (this.fixed[v]) continue;
      const [along, lat] = probe(v);
      if (lat >= R) continue;
      const reach = surf + depth * Math.cos((lat / R) * Math.PI / 2); // rounded punch face
      if (along < reach) held.push([v, reach - along]);
    }
    // Push the held nodes in gradually, solving the truss at each increment (quasi-static crush)
    const incs = 12;
    for (let k = 1; k <= incs; k++) {
      const snap = held.map(([v, push]) => {
        const o = v * 3, s = push / incs;
        pos[o] += dir.x * s; pos[o + 1] += dir.y * s; pos[o + 2] += dir.z * s;
        return [pos[o], pos[o + 1], pos[o + 2]];
      });
      for (let it = 0; it < 6; it++) {
        this.solveBeams();
        held.forEach(([v], i) => { const o = v * 3; pos[o] = snap[i][0]; pos[o + 1] = snap[i][1]; pos[o + 2] = snap[i][2]; });
      }
    }
    // Release: the structure springs back elastically, the plastic set remains
    for (let it = 0; it < 20; it++) this.solveBeams();
    this.dirty = true;
  }

  /** Re-skin meshes after impacts (no-op otherwise). */
  update() {
    if (!this.dirty) return false;
    this.dirty = false;
    this.updateMeshes();
    return true;
  }

  solveBeams() {
    const pos = this.pos, fixed = this.fixed, L0 = this.L0, Lorig = this.Lorig, Y = this.yieldStrain;
    for (let e = 0; e < this.ba.length; e++) {
      const pi = this.ba[e], qi = this.bb[e];
      const p = pi * 3, q = qi * 3;
      const dx = pos[q] - pos[p], dy = pos[q + 1] - pos[p + 1], dz = pos[q + 2] - pos[p + 2];
      const L = Math.hypot(dx, dy, dz) || 1e-6;
      // Plastic flow: beyond the yield strain the rest length follows the deformation
      const strain = (L - L0[e]) / L0[e];
      if (strain > Y) L0[e] = L / (1 + Y);
      else if (strain < -Y) L0[e] = L / (1 - Y);
      // Don't let a beam crush below 35 % or stretch beyond 160 % of its original length
      L0[e] = THREE.MathUtils.clamp(L0[e], Lorig[e] * 0.35, Lorig[e] * 1.6);
      const c = (L - L0[e]) / L * this.bk[e];
      const wp = fixed[pi] ? 0 : 1, wq = fixed[qi] ? 0 : 1;
      const wsum = wp + wq;
      if (!wsum) continue;
      const kx = dx * c / wsum, ky = dy * c / wsum, kz = dz * c / wsum;
      if (wp) { pos[p] += kx; pos[p + 1] += ky; pos[p + 2] += kz; }
      if (wq) { pos[q] -= kx; pos[q + 1] -= ky; pos[q + 2] -= kz; }
    }
  }

  updateMeshes() {
    const pos = this.pos, rest = this.rest;
    const [nx, ny] = this.dims;
    const sy = nx, sz = nx * ny;
    for (const m of this.meshes) {
      const arr = m.mesh.geometry.attributes.position.array;
      for (let v = 0; v < m.cellIdx.length; v++) {
        const c = m.cellIdx[v];
        const tx = m.t[v * 3], ty = m.t[v * 3 + 1], tz = m.t[v * 3 + 2];
        let ox = 0, oy = 0, oz = 0;
        for (let corner = 0; corner < 8; corner++) {
          const ix = corner & 1, iy = (corner >> 1) & 1, iz = (corner >> 2) & 1;
          const w = (ix ? tx : 1 - tx) * (iy ? ty : 1 - ty) * (iz ? tz : 1 - tz);
          if (w === 0) continue;
          const o = (c + ix + iy * sy + iz * sz) * 3;
          ox += w * (pos[o] - rest[o]); oy += w * (pos[o + 1] - rest[o + 1]); oz += w * (pos[o + 2] - rest[o + 2]);
        }
        arr[v * 3] = m.base[v * 3] + ox; arr[v * 3 + 1] = m.base[v * 3 + 1] + oy; arr[v * 3 + 2] = m.base[v * 3 + 2] + oz;
      }
      const geo = m.mesh.geometry;
      geo.attributes.position.needsUpdate = true;
      if (m.authored) {
        const nrm = geo.attributes.normal.array;
        if (this.resetting) nrm.set(m.authored);
        else {
          geo.computeVertexNormals();
          for (let i = 0; i < nrm.length; i += 3) {
            let x = m.authored[i] + nrm[i] - m.restN[i], y = m.authored[i + 1] + nrm[i + 1] - m.restN[i + 1], z = m.authored[i + 2] + nrm[i + 2] - m.restN[i + 2];
            const l = Math.hypot(x, y, z) || 1;
            nrm[i] = x / l; nrm[i + 1] = y / l; nrm[i + 2] = z / l;
          }
        }
        geo.attributes.normal.needsUpdate = true;
      } else geo.computeVertexNormals();
      geo.computeBoundingSphere();
    }
  }

  /** 0..1 rough damage measure (mean permanent beam deformation) */
  damage() {
    let s = 0;
    for (let e = 0; e < this.L0.length; e++) s += Math.abs(this.L0[e] - this.Lorig[e]) / this.Lorig[e];
    return Math.min(1, s / this.L0.length * 12);
  }
}
