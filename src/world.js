import * as THREE from 'three';
import { LAYER_STATIC, LAYER_MOVING } from './physics.js';

// ---------------------------------------------------------------------------
// Small deterministic noise helpers
// ---------------------------------------------------------------------------
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(1337);

function hash2(x, y) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function valueNoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}
function fbm(x, y, oct = 4) {
  let s = 0, amp = 0.5, f = 1;
  for (let i = 0; i < oct; i++) { s += valueNoise(x * f, y * f) * amp; f *= 2; amp *= 0.5; }
  return s;
}
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------------------
// World layout
// ---------------------------------------------------------------------------
const N = 256;            // heightfield samples per side
const CELL = 2.0;         // metres per sample
const SIZE = (N - 1) * CELL;
const X0 = -SIZE / 2, Z0 = -SIZE / 2;
export const ROAD_HALF = 6.0;
const PLAZA = { x: 0, z: 0, r: 40 };

const TRACK_POINTS = [
  [0, -180], [90, -190], [170, -150], [200, -70], [150, -20], [170, 60], [210, 130], [150, 200],
  [75, 165], [25, 112], [5, 112], [-45, 165], [-130, 200], [-200, 140], [-190, 40], [-120, 10], [-170, -70],
  [-150, -160], [-80, -195],
].map(([x, z]) => new THREE.Vector3(x * 0.9, 0, z * 0.9));

function baseHeight(x, z) {
  let h = fbm(x / 140 + 3.1, z / 140 - 7.3) * 13 + fbm(x / 35, z / 35, 3) * 1.8;
  const edge = Math.max(Math.abs(x), Math.abs(z));
  h += smoothstep(222, 252, edge) * 35; // mountains keep you inside the map
  return h;
}

export class World {
  constructor(scene, physics) {
    this.scene = scene;
    this.physics = physics;
    this.buildTrack();
    this.buildHeights();
    this.buildTerrainPhysics();
    this.buildTerrainMesh();
    this.buildProps();
  }

  // ---- Track centre line -------------------------------------------------
  buildTrack() {
    const curve = new THREE.CatmullRomCurve3(TRACK_POINTS, true, 'centripetal');
    const len = curve.getLength();
    const n = Math.floor(len); // ~1 m spacing
    const pts = curve.getSpacedPoints(n).slice(0, n);
    // Road elevation follows the terrain, heavily smoothed so grades stay realistic.
    let h = pts.map(p => baseHeight(p.x, p.z));
    for (let pass = 0; pass < 4; pass++) {
      const w = 35, out = new Array(n);
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let k = -w; k <= w; k++) s += h[(i + k + n) % n];
        out[i] = s / (2 * w + 1);
      }
      h = out;
    }
    pts.forEach((p, i) => { p.y = h[i]; });
    this.track = pts;
    this.trackLength = n;
    this.plazaH = baseHeight(PLAZA.x, PLAZA.z);
  }

  // ---- Heights + road distance field -------------------------------------
  buildHeights() {
    const dist = new Float32Array(N * N).fill(1e9);
    const nearest = new Int32Array(N * N).fill(-1);
    const R = ROAD_HALF + 34;
    const rc = Math.ceil(R / CELL);
    this.track.forEach((p, i) => {
      const cx = Math.round((p.x - X0) / CELL), cz = Math.round((p.z - Z0) / CELL);
      for (let gz = Math.max(0, cz - rc); gz <= Math.min(N - 1, cz + rc); gz++) {
        for (let gx = Math.max(0, cx - rc); gx <= Math.min(N - 1, cx + rc); gx++) {
          const x = X0 + gx * CELL, z = Z0 + gz * CELL;
          const d = Math.hypot(x - p.x, z - p.z);
          const idx = gz * N + gx;
          if (d < dist[idx]) { dist[idx] = d; nearest[idx] = i; }
        }
      }
    });
    const heights = new Float32Array(N * N);
    for (let gz = 0; gz < N; gz++) {
      for (let gx = 0; gx < N; gx++) {
        const idx = gz * N + gx;
        const x = X0 + gx * CELL, z = Z0 + gz * CELL;
        let h = baseHeight(x, z);
        // Flat plaza in the infield with a ramp and some stuff to crash into
        const pd = Math.hypot(x - PLAZA.x, z - PLAZA.z);
        h += (this.plazaH - h) * (1 - smoothstep(PLAZA.r, PLAZA.r + 25, pd));
        if (nearest[idx] >= 0) {
          const rh = this.track[nearest[idx]].y;
          const t = smoothstep(ROAD_HALF + 2, ROAD_HALF + 32, dist[idx]);
          h = rh + (h - rh) * t;
          if (dist[idx] < ROAD_HALF + 2) h = rh; // keep the road dead flat across
        }
        heights[idx] = h;
      }
    }
    this.heights = heights;
    this.dist = dist;
    this.nearest = nearest;
  }

  // Bilinear lookup in a grid
  sampleGrid(grid, x, z, fallback) {
    const fx = (x - X0) / CELL, fz = (z - Z0) / CELL;
    if (fx < 0 || fz < 0 || fx >= N - 1 || fz >= N - 1) return fallback;
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const tx = fx - ix, tz = fz - iz;
    const a = grid[iz * N + ix], b = grid[iz * N + ix + 1];
    const c = grid[(iz + 1) * N + ix], d = grid[(iz + 1) * N + ix + 1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  }
  heightAt(x, z) { return this.sampleGrid(this.heights, x, z, 0); }
  /** 0 = asphalt, 1 = grass. Blends over the road edge. */
  offRoad(x, z) {
    const d = this.sampleGrid(this.dist, x, z, 1e9);
    const pd = Math.hypot(x - PLAZA.x, z - PLAZA.z);
    if (pd < PLAZA.r) return 0; // plaza is tarmac
    return smoothstep(ROAD_HALF + 0.3, ROAD_HALF + 1.2, d);
  }
  /** Surface properties at a contact point: grip multiplier, extra rolling drag, dirt (effects) */
  surfaceAt(x, y, z) {
    const off = this.offRoad(x, z);
    return { grip: 1 - 0.42 * off, drag: 0.035 * off, dirt: off };
  }
  /** Pose used by the RESET button */
  resetPose(pos) { return this.spawnAt(this.nearestTrackIndex(pos.x, pos.z)); }
  /** Nearest track index (or -1 if far away) */
  trackIndexAt(x, z) {
    const gx = Math.round((x - X0) / CELL), gz = Math.round((z - Z0) / CELL);
    if (gx < 0 || gz < 0 || gx >= N || gz >= N) return -1;
    return this.nearest[gz * N + gx];
  }
  nearestTrackIndex(x, z) {
    let best = 0, bd = Infinity;
    this.track.forEach((p, i) => { const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = i; } });
    return best;
  }
  /** Position + heading for respawning at a given track index */
  spawnAt(i) {
    const n = this.trackLength;
    const p = this.track[(i + n) % n];
    const q = this.track[(i + 4) % n];
    const heading = Math.atan2(q.x - p.x, q.z - p.z);
    return { x: p.x, y: p.y + 1.0, z: p.z, heading };
  }

  // ---- Physics terrain ---------------------------------------------------
  buildTerrainPhysics() {
    const J = this.physics.Jolt;
    const hs = new J.HeightFieldShapeSettings();
    hs.mSampleCount = N;
    hs.mBlockSize = 4;
    hs.mOffset = new J.Vec3(X0, 0, Z0);
    hs.mScale = new J.Vec3(CELL, 1, CELL);
    hs.mHeightSamples.resize(N * N);
    const view = new Float32Array(J.HEAPF32.buffer, J.getPointer(hs.mHeightSamples.data()), N * N);
    view.set(this.heights);
    this.physics.addBody(hs, { x: 0, y: 0, z: 0 }, null, J.EMotionType_Static, LAYER_STATIC, { friction: 1.0 });
  }

  // ---- Visual terrain ----------------------------------------------------
  buildTerrainMesh() {
    const pos = new Float32Array(N * N * 3);
    const uv = new Float32Array(N * N * 2);
    for (let gz = 0; gz < N; gz++) {
      for (let gx = 0; gx < N; gx++) {
        const i = gz * N + gx;
        pos[i * 3] = X0 + gx * CELL; pos[i * 3 + 1] = this.heights[i]; pos[i * 3 + 2] = Z0 + gz * CELL;
        uv[i * 2] = gx / (N - 1); uv[i * 2 + 1] = 1 - gz / (N - 1);
      }
    }
    // Same diagonal split as Jolt's height field
    const idx = new Uint32Array((N - 1) * (N - 1) * 6);
    let k = 0;
    for (let gz = 0; gz < N - 1; gz++) {
      for (let gx = 0; gx < N - 1; gx++) {
        const a = gz * N + gx, b = a + 1, c = a + N, d = c + 1;
        idx[k++] = a; idx[k++] = c; idx[k++] = d;
        idx[k++] = a; idx[k++] = d; idx[k++] = b;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();

    const tex = new THREE.CanvasTexture(this.paintGround());
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;

    const detail = this.makeDetailTexture();
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95, metalness: 0 });
    // Add a tiled grain on top of the big painted map so close-up asphalt/grass isn't blurry
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.detailMap = { value: detail };
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D detailMap;')
        .replace('#include <map_fragment>', `#include <map_fragment>
          float g = texture2D(detailMap, vMapUv * 160.0).r;
          float g2 = texture2D(detailMap, vMapUv * 23.0).r;
          diffuseColor.rgb *= 0.75 + 0.35 * g + 0.15 * (g2 - 0.5);`);
    };
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    this.scene.add(mesh);
  }

  makeDetailTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(256, 256);
    for (let i = 0; i < 256 * 256; i++) {
      const x = i % 256, y = (i / 256) | 0;
      const v = 0.5 + 0.35 * (hash2(x, y) - 0.5) + 0.3 * (valueNoise(x / 8, y / 8) * 0.5);
      const b = Math.max(0, Math.min(255, v * 255));
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    return t;
  }

  paintGround() {
    const W = 2048;
    const s = W / SIZE; // px per metre
    const c = document.createElement('canvas');
    c.width = c.height = W;
    const ctx = c.getContext('2d');
    const px = (p) => [(p.x - X0) * s, (p.z - Z0) * s];

    // Grass with large-scale colour variation (painted small, then upscaled)
    const G = 512, gs = G / SIZE;
    const gc = document.createElement('canvas'); gc.width = gc.height = G;
    const gctx = gc.getContext('2d');
    const img = gctx.createImageData(G, G);
    for (let y = 0; y < G; y++) {
      for (let x = 0; x < G; x++) {
        const wx = X0 + x / gs, wz = Z0 + y / gs;
        const n = fbm(wx / 30, wz / 30, 3) * 0.5 + 0.5;
        const rock = smoothstep(14, 26, this.heightAt(wx, wz));
        const i = (y * G + x) * 4;
        img.data[i] = 62 + n * 30 + rock * 60;
        img.data[i + 1] = 98 + n * 40 + rock * 10;
        img.data[i + 2] = 40 + n * 12 + rock * 50;
        img.data[i + 3] = 255;
      }
    }
    gctx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(gc, 0, 0, W, W);

    const pathTrack = () => {
      ctx.beginPath();
      this.track.forEach((p, i) => { const [x, y] = px(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.closePath();
    };
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';

    // Dirt shoulder
    ctx.strokeStyle = 'rgba(120, 100, 70, 0.55)';
    ctx.lineWidth = (ROAD_HALF * 2 + 4) * s; pathTrack(); ctx.stroke();
    // Kerbs (red / white)
    ctx.lineWidth = (ROAD_HALF * 2 + 1.0) * s;
    ctx.strokeStyle = '#eee'; pathTrack(); ctx.stroke();
    ctx.setLineDash([3 * s, 3 * s]); ctx.strokeStyle = '#c62a2a'; pathTrack(); ctx.stroke(); ctx.setLineDash([]);
    // Asphalt
    ctx.strokeStyle = '#3b3d42'; ctx.lineWidth = ROAD_HALF * 2 * s; pathTrack(); ctx.stroke();
    // Centre dashes
    ctx.setLineDash([4 * s, 6 * s]); ctx.strokeStyle = 'rgba(240,240,240,0.75)'; ctx.lineWidth = 0.25 * s;
    pathTrack(); ctx.stroke(); ctx.setLineDash([]);

    // Plaza
    const [pcx, pcy] = px({ x: PLAZA.x, z: PLAZA.z });
    ctx.fillStyle = '#eee'; ctx.beginPath(); ctx.arc(pcx, pcy, (PLAZA.r + 0.5) * s, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#45474c'; ctx.beginPath(); ctx.arc(pcx, pcy, PLAZA.r * s, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,220,80,.6)'; ctx.lineWidth = 0.3 * s;
    for (let r = 10; r < PLAZA.r; r += 10) { ctx.beginPath(); ctx.arc(pcx, pcy, r * s, 0, Math.PI * 2); ctx.stroke(); }

    // Start / finish chequers across track index 0
    const p0 = this.track[0], p1 = this.track[1];
    const ang = Math.atan2(p1.z - p0.z, p1.x - p0.x);
    const [sx, sy] = px(p0);
    ctx.save(); ctx.translate(sx, sy); ctx.rotate(ang);
    const sq = 1.0 * s;
    for (let r = 0; r < 2; r++) for (let k = -ROAD_HALF; k < ROAD_HALF; k++) {
      ctx.fillStyle = ((k + r) & 1) ? '#111' : '#f4f4f4';
      ctx.fillRect(r * sq - sq, k * s, sq, s);
    }
    ctx.restore();
    return c;
  }

  // ---- Props -------------------------------------------------------------
  buildProps() {
    const J = this.physics.Jolt;
    const ph = this.physics;

    // Trees (instanced) with static cylinder colliders
    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 2.2, 6); trunkGeo.translate(0, 1.1, 0);
    const leafGeo = new THREE.ConeGeometry(1.8, 5.5, 7); leafGeo.translate(0, 4.6, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a3d28, roughness: 1 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x2f6b34, roughness: 0.9, flatShading: true });
    const trees = [];
    for (let tries = 0; trees.length < 260 && tries < 5000; tries++) {
      const x = (rand() - 0.5) * 440, z = (rand() - 0.5) * 440;
      const d = this.sampleGrid(this.dist, x, z, 1e9);
      if (d < ROAD_HALF + 9) continue;
      if (Math.hypot(x - PLAZA.x, z - PLAZA.z) < PLAZA.r + 12) continue;
      trees.push({ x, z, y: this.heightAt(x, z) - 0.1, s: 0.75 + rand() * 0.6, r: rand() * Math.PI });
    }
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
    const leaves = new THREE.InstancedMesh(leafGeo, leafMat, trees.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    const trunkShape = new J.CylinderShapeSettings(1.5, 0.3, 0.05);
    trees.forEach((t, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.r); sc.setScalar(t.s);
      m.compose(new THREE.Vector3(t.x, t.y, t.z), q, sc);
      trunks.setMatrixAt(i, m); leaves.setMatrixAt(i, m);
      ph.addBody(trunkShape, { x: t.x, y: t.y + 1.5, z: t.z }, null, J.EMotionType_Static, LAYER_STATIC);
    });
    trunks.castShadow = leaves.castShadow = true;
    this.scene.add(trunks, leaves);

    // Plaza: kicker ramps
    const rampMat = new THREE.MeshStandardMaterial({ color: 0xd8b04a, roughness: 0.7 });
    const addRamp = (x, z, heading, len, w, angleDeg) => {
      const a = THREE.MathUtils.degToRad(angleDeg);
      const thick = 0.4;
      const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-a, heading, 0, 'YXZ'));
      const y = this.plazaH + Math.sin(a) * len / 2 - thick / 2 * Math.cos(a);
      const shape = new J.BoxShapeSettings(new J.Vec3(w / 2, thick / 2, len / 2), 0.05);
      ph.addBody(shape, { x, y, z }, quat, J.EMotionType_Static, LAYER_STATIC, { friction: 1.0 });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, thick, len), rampMat);
      mesh.position.set(x, y, z); mesh.quaternion.copy(quat);
      mesh.castShadow = mesh.receiveShadow = true;
      this.scene.add(mesh);
    };
    addRamp(-18, 0, 0, 9, 5, 14);
    addRamp(18, 8, Math.PI, 7, 5, 18);

    // Plaza: a wall of light boxes to smash through
    const boxMat = new THREE.MeshStandardMaterial({ color: 0x9a6b3c, roughness: 0.85 });
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const boxShape = new J.BoxShapeSettings(new J.Vec3(0.5, 0.5, 0.5), 0.05);
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 6 - row; col++) {
        const x = -2.5 + col + row * 0.5, y = this.plazaH + 0.5 + row * 1.0, z = 22;
        const body = ph.addBody(boxShape, { x, y, z }, null, J.EMotionType_Dynamic, LAYER_MOVING, { mass: 25, friction: 0.7 });
        const mesh = new THREE.Mesh(boxGeo, boxMat); mesh.castShadow = mesh.receiveShadow = true;
        this.scene.add(mesh); ph.dynamic.push({ body, mesh });
      }
    }

    // Traffic cones: plaza slalom + apex markers around the circuit
    const coneGeo = new THREE.ConeGeometry(0.2, 0.7, 12); coneGeo.translate(0, 0.0, 0);
    const coneMat = new THREE.MeshStandardMaterial({ color: 0xff6a1a, roughness: 0.6 });
    const coneShape = new J.CylinderShapeSettings(0.35, 0.2, 0.02);
    const addCone = (x, z) => {
      const y = this.heightAt(x, z) + 0.36;
      const body = ph.addBody(coneShape, { x, y, z }, null, J.EMotionType_Dynamic, LAYER_MOVING, { mass: 4, friction: 0.8 });
      const mesh = new THREE.Mesh(coneGeo, coneMat); mesh.castShadow = true;
      this.scene.add(mesh); ph.dynamic.push({ body, mesh });
    };
    for (let i = 0; i < 7; i++) addCone(-15 + i * 5, -20);
    for (let i = 40; i < this.trackLength; i += 90) {
      const p = this.track[i], q = this.track[(i + 2) % this.trackLength];
      const tx = q.x - p.x, tz = q.z - p.z, l = Math.hypot(tx, tz);
      const side = (i / 90) & 1 ? 1 : -1;
      addCone(p.x - tz / l * (ROAD_HALF + 1.5) * side, p.z + tx / l * (ROAD_HALF + 1.5) * side);
    }
  }
}
