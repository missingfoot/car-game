import * as THREE from 'three';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import { LAYER_STATIC, LAYER_MOVING } from './physics.js';

const deg = THREE.MathUtils.degToRad;
const HALF = 600;

/**
 * A flat test map in the spirit of a "grid map": a big grid-shaded plane with
 * handling test zones and teleport spots.
 */
export class GridMap {
  constructor(scene, physics) {
    this.scene = scene;
    this.physics = physics;
    this.J = physics.Jolt;
    this.track = null;
    this.patches = [];   // surface areas { x0, x1, z0, z1, grip, drag, dirt }
    this.spots = [];     // teleport targets { name, x, y, z, heading }

    this.mat = {
      concrete: new THREE.MeshStandardMaterial({ color: 0xb9b4aa, roughness: 0.9 }),
      ramp: new THREE.MeshStandardMaterial({ color: 0xe0a33a, roughness: 0.7, flatShading: true }),
      yellow: new THREE.MeshStandardMaterial({ color: 0xf2c230, roughness: 0.6 }),
      box: new THREE.MeshStandardMaterial({ color: 0x9a6b3c, roughness: 0.85 }),
      barrel: new THREE.MeshStandardMaterial({ color: 0x2d6fd0, roughness: 0.5, metalness: 0.3 }),
      cone: new THREE.MeshStandardMaterial({ color: 0xff6a1a, roughness: 0.6 }),
      loop: new THREE.MeshStandardMaterial({ color: 0x8fa3b8, roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide }),
      bank: new THREE.MeshStandardMaterial({ color: 0x7c8086, roughness: 0.9, side: THREE.DoubleSide }),
      white: new THREE.MeshBasicMaterial({ color: 0xffffff }),
      rock: new THREE.MeshStandardMaterial({ color: 0xb0aaa0, roughness: 0.95, flatShading: true }),
      rockDark: new THREE.MeshStandardMaterial({ color: 0x8c867d, roughness: 0.95, flatShading: true }),
      step: new THREE.MeshStandardMaterial({ color: 0xc9c3b8, roughness: 0.85 }),
    };

    this.buildGround();
    this.buildZones();
  }

  // ------------------------------------------------------------------ API
  heightAt() { return 0; }
  surfaceAt(x, y, z) {
    if (y < 0.3) {
      for (const p of this.patches) {
        if (x > p.x0 && x < p.x1 && z > p.z0 && z < p.z1) return p;
      }
    }
    return SURF_TARMAC;
  }
  spawnAt(i) { return this.spots[i % this.spots.length]; }
  /** RESET on the grid map: put the car back on its wheels where it is. */
  resetPose(pos, fwd) {
    return { x: pos.x, y: pos.y + 1.2, z: pos.z, heading: Math.atan2(fwd.x, fwd.z) };
  }
  trackIndexAt() { return -1; }

  // --------------------------------------------------------------- ground
  buildGround() {
    const J = this.J;
    this.physics.addBody(new J.BoxShapeSettings(new J.Vec3(HALF, 1, HALF), 0.05),
      { x: 0, y: -1, z: 0 }, null, J.EMotionType_Static, LAYER_STATIC, { friction: 1 });

    const mat = new THREE.MeshStandardMaterial({ color: 0x8b9097, roughness: 0.92 });
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vWPos;
float gridLine(vec2 p, float spacing, float width) {
  vec2 d = abs(fract(p / spacing + 0.5) - 0.5) * spacing;
  vec2 aa = fwidth(p) * 0.75;
  vec2 l = 1.0 - smoothstep(vec2(width * 0.5) - aa, vec2(width * 0.5) + aa, d);
  return max(l.x, l.y);
}`)
        .replace('#include <map_fragment>', `#include <map_fragment>
  vec2 gp = vWPos.xz;
  float tile = mod(floor(gp.x / 10.0) + floor(gp.y / 10.0), 2.0);
  diffuseColor.rgb *= 0.94 + 0.06 * tile;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.38, 0.41), gridLine(gp, 1.0, 0.04) * 0.55);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.5, 0.16), gridLine(gp, 10.0, 0.12));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.15, 0.15, 0.16), gridLine(gp, 100.0, 0.35));`);
    };
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(HALF * 2, HALF * 2).rotateX(-Math.PI / 2), mat);
    ground.receiveShadow = true;
    ground.renderOrder = -1000; // ground first, then the painted decals on top of it
    this.scene.add(ground);
  }

  // ------------------------------------------------------------- helpers
  addStatic(shapeSettings, geo, mat, pos, quat, opts = {}) {
    this.physics.addBody(shapeSettings, pos, quat, this.J.EMotionType_Static, LAYER_STATIC, { friction: 1, ...opts });
    const m = new THREE.Mesh(geo, mat);
    m.position.set(pos.x, pos.y, pos.z);
    if (quat) m.quaternion.copy(quat);
    m.castShadow = m.receiveShadow = true;
    this.scene.add(m);
    return m;
  }
  addDynamic(shapeSettings, geo, mat, pos, mass, quat = null, friction = 0.7) {
    const body = this.physics.addBody(shapeSettings, pos, quat, this.J.EMotionType_Dynamic, LAYER_MOVING, { mass, friction });
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = m.receiveShadow = true;
    this.scene.add(m);
    this.physics.dynamic.push({ body, mesh: m });
    return body;
  }
  box(w, h, d, x, y, z, mat, quat = null) {
    const J = this.J;
    return this.addStatic(new J.BoxShapeSettings(new J.Vec3(w / 2, h / 2, d / 2), Math.min(0.05, h / 4)),
      new THREE.BoxGeometry(w, h, d), mat, { x, y, z }, quat);
  }
  hull(points, mat) {
    const J = this.J;
    const hs = new J.ConvexHullShapeSettings();
    points.forEach(p => hs.mPoints.push_back(new J.Vec3(p.x, p.y, p.z)));
    hs.mMaxConvexRadius = 0.02;
    return this.addStatic(hs, new ConvexGeometry(points), mat, { x: 0, y: 0, z: 0 });
  }
  /** Static triangle mesh. `normalHint(centroid)` gives the side the drivable surface should face. */
  mesh(positions, indices, mat, normalHint, friction = 1) {
    const J = this.J;
    const v = (i) => new THREE.Vector3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
    const list = new J.TriangleList();
    const fixed = [];
    const a = new THREE.Vector3(), b = new THREE.Vector3(), n = new THREE.Vector3();
    for (let t = 0; t < indices.length; t += 3) {
      let [i0, i1, i2] = [indices[t], indices[t + 1], indices[t + 2]];
      const p0 = v(i0), p1 = v(i1), p2 = v(i2);
      n.crossVectors(a.subVectors(p1, p0), b.subVectors(p2, p0));
      const c = p0.clone().add(p1).add(p2).divideScalar(3);
      if (n.dot(normalHint(c)) < 0) [i1, i2] = [i2, i1];
      fixed.push(i0, i1, i2);
      const q = [v(i0), v(i1), v(i2)].map(p => new J.Vec3(p.x, p.y, p.z));
      const tri = new J.Triangle(q[0], q[1], q[2]);
      list.push_back(tri);
      J.destroy(tri); q.forEach(x => J.destroy(x));
    }
    const ms = new J.MeshShapeSettings(list);
    this.physics.addBody(ms, { x: 0, y: 0, z: 0 }, null, J.EMotionType_Static, LAYER_STATIC, { friction });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    geo.setIndex(fixed);
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = m.receiveShadow = true;
    this.scene.add(m);
  }
  /**
   * Ground markings are flat decals lying on the ground. To avoid z-fighting they don't write
   * depth: they are pulled towards the camera with a polygon offset so they pass the depth test
   * against the ground, and overlapping decals are layered by draw order (later ones on top)
   * instead of by depth, which would flicker.
   */
  decal(mesh) {
    this.decalCount = (this.decalCount || 0) + 1;
    Object.assign(mesh.material, { depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
    mesh.renderOrder = -900 + this.decalCount;
    mesh.position.y = 0.01;
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    return mesh;
  }
  paint(w, d, x, z, color, opacity = 1, rotY = 0) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color, roughness: 0.8, transparent: opacity < 1, opacity }));
    m.position.set(x, 0, z); m.rotation.y = rotY;
    return this.decal(m);
  }
  sign(text, x, z, sub = '') {
    const c = document.createElement('canvas'); c.width = 512; c.height = 160;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(20,22,28,0.85)'; ctx.fillRect(0, 0, 512, 160);
    ctx.fillStyle = '#f2a33a'; ctx.fillRect(0, 0, 512, 10);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 64px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(text, 256, sub ? 88 : 104);
    if (sub) { ctx.font = '36px system-ui, sans-serif'; ctx.fillStyle = '#ccc'; ctx.fillText(sub, 256, 140); }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, fog: true }));
    s.scale.set(8, 2.5, 1); s.position.set(x, 3.6, z);
    this.scene.add(s);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.4, 6), this.mat.concrete);
    post.position.set(x, 1.2, z); this.scene.add(post);
  }
  cone(x, z) {
    const J = this.J;
    if (!this.coneShape) {
      this.coneShape = new J.CylinderShapeSettings(0.35, 0.2, 0.02);
      this.coneGeo = new THREE.ConeGeometry(0.2, 0.7, 12);
    }
    this.addDynamic(this.coneShape, this.coneGeo, this.mat.cone, { x, y: 0.36, z }, 4, null, 0.8);
  }
  spot(name, x, z, heading = 0, y = 0.6) { this.spots.push({ name, x, y, z, heading }); }

  // --------------------------------------------------------------- zones
  buildZones() {
    const J = this.J;

    // ---- Spawn + drag strip (600 m, boards every 100 m) ----
    this.spot('Spawn / drag strip', 0, 5, 0);
    this.paint(14, 600, 0, 320, 0x3c3f45);
    this.paint(0.25, 600, -6.8, 320, 0xffffff); this.paint(0.25, 600, 6.8, 320, 0xffffff);
    this.paint(0.2, 600, 0, 320, 0xffffff, 0.5);
    this.paint(14, 1.0, 0, 20, 0xffffff);
    for (let d = 100; d <= 600; d += 100) { this.paint(14, 0.5, 0, 20 + d, 0xf2c230); this.sign(`${d} m`, -10, 20 + d); }
    this.sign('DRAG STRIP', -10, 18, '0 – 600 m');

    // ---- Slalom: cones every 18 m ----
    this.spot('Slalom', 40, 15, 0);
    this.sign('SLALOM', 34, 25, '18 m spacing');
    for (let k = 0; k < 11; k++) this.cone(40, 40 + k * 18);

    // ---- Vertical loop (R = 12 m) with an angled approach lane ----
    {
      const x0 = -40, z0 = 260;
      const h = this.buildLoop(x0, z0, 12, 8, 11);
      const sx = Math.sin(h), sz = Math.cos(h);
      const L = 240, back = (d) => [x0 - sx * d, z0 - sz * d];
      const [lx, lz] = back(L / 2);
      this.paint(8, L, lx, lz, 0x3c3f45, 1, h);
      this.paint(0.25, L, lx, lz, 0xf2c230, 1, h);
      const [ax, az] = back(L - 5);
      this.spot('Loop (needs ~110 km/h)', ax, az, h);
      this.sign('LOOP', ax - 8, az + 8, 'go straight, 110+ km/h');
      const [ex, ez] = [x0 + 11 + sx * 40, z0 + sz * 40];
      this.paint(8, 80, ex, ez, 0x3c3f45, 1, h);
    }

    // ---- Kicker ramps ----
    this.spot('Ramps', 102, 40, 0);
    this.sign('RAMPS', 102, 60, '8° 14° 20° 28°');
    [[80, 8, 10], [95, 14, 8], [110, 20, 7], [125, 28, 6]].forEach(([x, a, len]) => this.ramp(x, 90, len, 6, a));

    // ---- Hills: 10 / 25 / 40 / 60 % grades, 4 m high ----
    this.spot('Hills', 160, 15, 0);
    this.sign('HILLS', 182, 22, '10% 25% 40% 60%');
    [0.10, 0.25, 0.40, 0.60].forEach((g, i) => this.hill(160 + i * 15, 40, 9, 4, g, 10));

    // ---- Speed bumps / washboard / curbs / side slope ----
    this.spot('Speed bumps', -80, 25, 0);
    this.sign('SPEED BUMPS', -80, 32, '10 cm');
    for (let z = 45; z <= 165; z += 10) this.bump(-80, z, 7, 1.0, 0.1, this.mat.yellow);

    this.spot('Washboard', -100, 25, 0);
    this.sign('WASHBOARD', -100, 32, '5 cm, 0.7 m');
    for (let z = 45; z <= 105; z += 0.7) this.bump(-100, z, 7, 0.35, 0.05, this.mat.concrete);

    this.spot('Curbs', -120, 25, 0);
    this.sign('CURBS', -120, 32, '10 / 20 / 30 cm');
    [[50, 0.1], [70, 0.2], [90, 0.3]].forEach(([z, h]) => this.box(7, h, 0.35, -120, h / 2, z, this.mat.yellow));

    this.spot('Side slope', -150, 25, 0);
    this.sign('SIDE SLOPE', -150, 32, '15°');
    {
      const x0 = -155, w = 10, h = w * Math.tan(deg(15)), z0 = 40, z1 = 140;
      const P = (x, y, z) => new THREE.Vector3(x, y, z);
      this.hull([P(x0, 0, z0), P(x0 + w, 0, z0), P(x0 + w, h, z0), P(x0, 0, z1), P(x0 + w, 0, z1), P(x0 + w, h, z1)], this.mat.concrete);
    }

    // ---- Skidpad (R = 30 m) ----
    this.spot('Skidpad', -30, -110, Math.PI);
    this.sign('SKIDPAD', -18, -95, 'R 30 m');
    {
      const ring = (r, wdt, col) => {
        const m = new THREE.Mesh(new THREE.RingGeometry(r - wdt / 2, r + wdt / 2, 128).rotateX(-Math.PI / 2),
          new THREE.MeshStandardMaterial({ color: col, roughness: 0.8 }));
        m.position.set(-60, 0, -110); this.decal(m);
      };
      ring(30, 8, 0x3c3f45); ring(26, 0.2, 0xffffff); ring(34, 0.2, 0xffffff); ring(30, 0.15, 0xf2c230);
      for (let a = 0; a < 360; a += 30) this.cone(-60 + Math.cos(deg(a)) * 25, -110 + Math.sin(deg(a)) * 25);
    }

    // ---- Low-grip surfaces ----
    this.spot('Ice', 35, -60, Math.PI);
    this.sign('ICE', 35, -64, 'grip 0.18');
    this.patches.push({ x0: 10, x1: 60, z0: -150, z1: -70, grip: 0.18, drag: 0, dirt: 0 });
    this.paint(50, 80, 35, -110, 0xcfe8ff, 0.85);

    this.spot('Dirt', 115, -60, Math.PI);
    this.sign('DIRT', 115, -64, 'grip 0.62');
    this.patches.push({ x0: 80, x1: 150, z0: -160, z1: -70, grip: 0.62, drag: 0.04, dirt: 1 });
    this.paint(70, 90, 115, -115, 0x7a5c3a);

    // ---- Crash zone: box wall, barrels, concrete blocks ----
    this.spot('Crash zone', -160, -55, Math.PI);
    this.sign('CRASH ZONE', -160, -62);
    {
      const bs = new J.BoxShapeSettings(new J.Vec3(0.5, 0.5, 0.5), 0.05), bg = new THREE.BoxGeometry(1, 1, 1);
      for (let row = 0; row < 5; row++) for (let col = 0; col < 8 - row; col++) {
        this.addDynamic(bs, bg, this.mat.box, { x: -164 + col + row * 0.5, y: 0.5 + row, z: -100 }, 25);
      }
      const cs = new J.CylinderShapeSettings(0.45, 0.3, 0.03), cg = new THREE.CylinderGeometry(0.3, 0.3, 0.9, 16);
      for (let i = 0; i < 12; i++) this.addDynamic(cs, cg, this.mat.barrel, { x: -175 + (i % 4) * 0.8, y: 0.45, z: -85 - Math.floor(i / 4) * 0.8 }, 40);
      const ks = new J.BoxShapeSettings(new J.Vec3(1, 0.5, 0.4), 0.05), kg = new THREE.BoxGeometry(2, 1, 0.8);
      for (let i = 0; i < 5; i++) this.addDynamic(ks, kg, this.mat.concrete, { x: -150 + i * 2.1, y: 0.5, z: -110 }, 900);
    }

    // ---- Crash wall (static concrete) ----
    this.spot('Crash wall', -200, -50, Math.PI);
    this.sign('CRASH WALL', -192, -58, 'reset = repair');
    this.box(16, 2.6, 1.2, -200, 1.3, -130, this.mat.concrete);

    this.buildStairs();
    this.buildRocks();
    this.buildJumps();

    // ---- Banked oval (30° bank, inner radius 80 m) ----
    this.spot('Banked oval', 0, -255, Math.PI / 2);
    this.sign('BANKED OVAL', 0, -245, '30° banking');
    this.buildBank(0, -330, 80, 16, 30);
  }

  // ------------------------------------------------------------ stairs
  buildStairs() {
    this.spot('Stairs', -245, 25, 0);
    this.sign('STAIRS', -232.5, 36, '10 · 18 · 25 · 35 cm');
    // [x, step height, tread, steps]
    [[-225, 0.10, 0.8, 8], [-240, 0.18, 0.9, 8], [-255, 0.25, 1.1, 7], [-270, 0.35, 2.6, 5]].forEach(([x, h, tread, n], si) => {
      const w = 7, z0 = 45, landing = 6;
      const mat = si % 2 ? this.mat.step : this.mat.concrete;
      for (let k = 1; k <= n; k++) {
        const hk = k * h;
        this.box(w, hk, tread, x, hk / 2, z0 + (k - 0.5) * tread, mat);                          // up
        this.box(w, hk, tread, x, hk / 2, z0 + n * tread * 2 + landing - (k - 0.5) * tread, mat); // down
      }
      const top = (n + 1) * h; // landing is one step higher than the last step
      this.box(w, top, landing, x, top / 2, z0 + n * tread + landing / 2, this.mat.yellow);
    });
  }

  // ------------------------------------------------------------- rocks
  rockPoints(r, rand) {
    const pts = [], n = 16;
    const sy = 0.55 + rand() * 0.35, sx = 0.8 + rand() * 0.4;
    for (let i = 0; i < n; i++) {
      const u = rand() * 2 - 1, a = rand() * Math.PI * 2, q = Math.sqrt(1 - u * u);
      const k = r * (0.75 + rand() * 0.35);
      pts.push(new THREE.Vector3(Math.cos(a) * q * k * sx, u * k * sy, Math.sin(a) * q * k));
    }
    return pts;
  }
  rock(x, y, z, r, rand, dynamic = false) {
    const J = this.J;
    const pts = this.rockPoints(r, rand);
    const hs = new J.ConvexHullShapeSettings();
    pts.forEach(p => hs.mPoints.push_back(new J.Vec3(p.x, p.y, p.z)));
    hs.mMaxConvexRadius = Math.min(0.05, r * 0.1);
    const geo = new ConvexGeometry(pts);
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(rand() * 0.4, rand() * Math.PI * 2, rand() * 0.4));
    const mat = rand() < 0.5 ? this.mat.rock : this.mat.rockDark;
    if (dynamic) {
      const vol = 4 / 3 * Math.PI * r * r * r * 0.55;
      return this.addDynamic(hs, geo, mat, { x, y, z }, Math.max(8, vol * 2600), quat, 0.9);
    }
    return this.addStatic(hs, geo, mat, { x, y, z }, quat, { friction: 0.9 });
  }
  buildRocks() {
    let seed = 7;
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    this.spot('Rock garden', 280, 5, 0);
    this.sign('ROCK GARDEN', 266, 16, 'crawl it slowly');
    this.paint(80, 110, 280, 75, 0x7d6a52);
    this.patches.push({ x0: 240, x1: 320, z0: 20, z1: 130, grip: 0.8, drag: 0.02, dirt: 1 });
    // Scattered half-buried rocks, getting bigger the further in you go
    for (let i = 0; i < 240; i++) {
      const x = 242 + rand() * 76, z = 24 + rand() * 102;
      const r = 0.18 + rand() * (0.3 + (z - 24) / 102 * 0.8);
      this.rock(x, r * (0.05 + rand() * 0.3), z, r, rand);
    }
    // Boulders
    for (let i = 0; i < 10; i++) this.rock(250 + rand() * 60, 0.4, 60 + rand() * 65, 1.4 + rand() * 1.2, rand);
    // Loose rocks you can push around
    for (let i = 0; i < 25; i++) {
      const r = 0.15 + rand() * 0.22;
      this.rock(244 + rand() * 30, r + 0.05, 22 + rand() * 20, r, rand, true);
    }
  }

  // ------------------------------------------------------------- jumps
  buildJumps() {
    const P = (x, y, z) => new THREE.Vector3(x, y, z);
    const z0 = -200;
    this.spot('Jump park', -260, z0 - 40, 0);
    this.sign('JUMP PARK', -255.5, z0 - 28);

    // 1) Gap jump: 15° kicker, landing slope 16 m later
    {
      const x = -230, w = 7, len = 8, a = 15;
      this.ramp(x, z0, len, w, a);
      const h = Math.sin(deg(a)) * len, zl = z0 + len / 2 + 16, run = h / Math.tan(deg(12));
      const pts = [];
      for (const xx of [x - w / 2, x + w / 2]) pts.push(P(xx, 0, zl - 3), P(xx, h, zl), P(xx, h, zl + 2), P(xx, 0, zl + 2 + run));
      this.hull(pts, this.mat.ramp);
      this.sign('GAP 16 m', x + 4.8, z0 - 12, '65–80 km/h');
    }
    // 2) Tabletop
    this.tabletop(-247, z0, 7, 1.6, 15, 16);
    this.sign('TABLETOP', -247 + 4.8, z0 - 12);
    // 3) Big kicker
    this.ramp(-264, z0, 11, 7, 21);
    this.sign('BIG KICKER', -264 + 4.8, z0 - 12, '21°, 4 m');
    // 4) Two-wheel ramp: a narrow ramp under the left wheels only
    {
      const a = deg(7.5), len = 5.5, w = 1.3, thick = 0.4, x = -280 + 0.8;
      const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-a, 0, 0, 'YXZ'));
      const J = this.J;
      this.addStatic(new J.BoxShapeSettings(new J.Vec3(w / 2, thick / 2, len / 2), 0.05),
        new THREE.BoxGeometry(w, thick, len), this.mat.ramp, { x, y: Math.sin(a) * len / 2 - thick / 2 * Math.cos(a), z: z0 }, quat);
      this.paint(0.2, 30, -280, z0 - 15, 0xffffff);
      this.sign('TWO WHEELS', -280 + 5.5, z0 - 12, 'centre on the line, 30–50 km/h');
    }
    // 5) Steep loading ramps onto a platform, then drop off
    {
      const x = -297, h = 1.5, a = 28, run = h / Math.tan(deg(a));
      const pts = [];
      for (const xx of [x - 3.5, x + 3.5]) pts.push(P(xx, 0, z0 - run), P(xx, h, z0), P(xx, h, z0 + 12), P(xx, 0, z0 + 12));
      this.hull(pts, this.mat.concrete);
      this.sign('PLATFORM', -297 - 5.5, z0 - 14, '28° up, 1.5 m drop');
    }
  }

  tabletop(x, z0, w, h, angleDeg, top) {
    const P = (x, y, z) => new THREE.Vector3(x, y, z);
    const run = h / Math.tan(deg(angleDeg)), pts = [];
    for (const xx of [x - w / 2, x + w / 2]) pts.push(P(xx, 0, z0), P(xx, h, z0 + run), P(xx, h, z0 + run + top), P(xx, 0, z0 + 2 * run + top));
    this.hull(pts, this.mat.ramp);
  }

  ramp(x, z, len, w, angleDeg) {
    const J = this.J, a = deg(angleDeg), thick = 0.4;
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-a, 0, 0, 'YXZ'));
    const y = Math.sin(a) * len / 2 - thick / 2 * Math.cos(a);
    this.addStatic(new J.BoxShapeSettings(new J.Vec3(w / 2, thick / 2, len / 2), 0.05),
      new THREE.BoxGeometry(w, thick, len), this.mat.ramp, { x, y, z }, quat);
  }

  hill(x, z0, w, h, grade, plateau) {
    const run = h / grade, P = (x, y, z) => new THREE.Vector3(x, y, z);
    const xs = [x - w / 2, x + w / 2], z1 = z0 + run, z2 = z1 + plateau, z3 = z2 + run;
    const pts = [];
    for (const xx of xs) pts.push(P(xx, 0, z0), P(xx, h, z1), P(xx, h, z2), P(xx, 0, z3));
    this.hull(pts, this.mat.ramp);
  }

  /** A bump made of a cylinder segment sticking `h` out of the ground. */
  bump(x, z, w, r, h, mat) {
    const J = this.J;
    const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
    this.addStatic(new J.CylinderShapeSettings(w / 2, r, 0.02), new THREE.CylinderGeometry(r, r, w, 24), mat,
      { x, y: h - r, z }, quat);
  }

  /**
   * Vertical loop as a helical band on a cylinder of radius R. A car driving straight on a
   * cylinder follows a helix, so entering at a slight angle carries you out to the side.
   * Returns the entry heading.
   */
  buildLoop(x0, z0, R, W, shift) {
    const segs = 180, pos = [], idx = [];
    for (let i = 0; i <= segs; i++) {
      const th = (i / segs) * Math.PI * 2;
      const xc = x0 + shift * i / segs;
      const y = 0.02 + R * (1 - Math.cos(th)), z = z0 + R * Math.sin(th);
      pos.push(xc - W / 2, y, z, xc + W / 2, y, z);
      if (i < segs) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    }
    this.mesh(pos, idx, this.mat.loop, (c) => new THREE.Vector3(0, R - c.y, z0 - c.z));

    // Guide walls (0.7 m, low friction) along both edges keep the car on the band
    const wallH = 0.7, wpos = [], widx = [];
    for (let i = 0; i <= segs; i++) {
      const th = (i / segs) * Math.PI * 2;
      const xc = x0 + shift * i / segs;
      const y = 0.02 + R * (1 - Math.cos(th)), z = z0 + R * Math.sin(th);
      const k = wallH / R, yi = y + (R - y) * k, zi = z + (z0 - z) * k; // towards the axis
      for (const xe of [xc - W / 2, xc + W / 2]) wpos.push(xe, y, z, xe, yi, zi);
      if (i < segs) {
        const a = i * 4, b = a + 4;
        widx.push(a, b, a + 1, a + 1, b, b + 1);             // left wall
        widx.push(a + 2, b + 2, a + 3, a + 3, b + 2, b + 3); // right wall
      }
    }
    const centreX = (c) => {
      let t = Math.atan2(c.z - z0, R - c.y) / (Math.PI * 2); if (t < 0) t += 1;
      const a = x0 + shift * t, b = x0 + shift * (t + (t < 0.5 ? 1 : -1));
      return Math.abs(c.x - a) < Math.abs(c.x - b) ? a : b;
    };
    this.mesh(wpos, widx, this.mat.yellow, (c) => new THREE.Vector3(Math.sign(centreX(c) - c.x), 0, 0), 0.15);
    return Math.atan2(shift, 2 * Math.PI * R);
  }

  buildBank(cx, cz, rIn, width, bankDeg) {
    const b = deg(bankDeg), segs = 128, across = 4, pos = [], idx = [];
    const rOut = rIn + width * Math.cos(b), hOut = width * Math.sin(b);
    const cols = across + 2; // bank columns + wall bottom
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      for (let k = 0; k <= across; k++) {
        const r = rIn + (rOut - rIn) * k / across, y = 0.02 + hOut * k / across;
        pos.push(cx + ca * r, y, cz + sa * r);
      }
      pos.push(cx + ca * rOut, 0, cz + sa * rOut); // outer wall foot
      if (i < segs) {
        for (let k = 0; k < cols - 1; k++) {
          const p = i * cols + k;
          idx.push(p, p + cols, p + 1, p + 1, p + cols, p + cols + 1);
        }
      }
    }
    this.mesh(pos, idx, this.mat.bank, (c) => {
      const r = Math.hypot(c.x - cx, c.z - cz);
      if (r > rOut - 0.05) return new THREE.Vector3(c.x - cx, 0, c.z - cz); // wall faces out
      return new THREE.Vector3(0, 1, 0);
    });
  }
}

const SURF_TARMAC = { grip: 1, drag: 0, dirt: 0 };
