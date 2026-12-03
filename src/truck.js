import * as THREE from 'three';

/**
 * Visual model of a lifted pickup truck. Vehicle-local space: +Z forward, +Y up, +X = LEFT
 * (Jolt convention). The ground sits at about y = -0.65 at ride height.
 *
 * The body panels are subdivided boxes so the node-beam deformer has vertices to move.
 * The suspension is drawn with real links that follow the simulated wheel positions:
 * double wishbones + coilovers at the front, and a solid axle on leaf springs at the rear.
 */

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const tmpV = new THREE.Vector3(), tmpQ = new THREE.Quaternion();

/** Position a unit-length, Y-aligned mesh so it spans a -> b. */
function span(mesh, a, b, keepScaleXZ = true) {
  tmpV.subVectors(b, a);
  const len = tmpV.length() || 1e-4;
  mesh.position.addVectors(a, b).multiplyScalar(0.5);
  mesh.quaternion.copy(tmpQ.setFromUnitVectors(Y_AXIS, tmpV.divideScalar(len)));
  if (keepScaleXZ) mesh.scale.set(1, len, 1);
}

/** Box from min/max corners, subdivided ~`dens` segments per metre, baked into local space. */
function segBox(x0, x1, y0, y1, z0, z1, dens = 4) {
  const w = x1 - x0, h = y1 - y0, d = z1 - z0;
  const s = (v) => Math.max(1, Math.ceil(v * dens));
  const g = new THREE.BoxGeometry(w, h, d, s(w), s(h), s(d));
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return g;
}

function helixGeometry(radius, turns, wire) {
  const pts = [];
  const n = turns * 16;
  for (let i = 0; i <= n; i++) {
    const t = i / n, a = t * turns * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * radius, t - 0.5, Math.sin(a) * radius));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), n * 2, wire, 5, false);
}

export function buildTruck(group, C) {
  const mat = {
    paint: new THREE.MeshPhysicalMaterial({ color: 0x2b6cb0, metalness: 0.35, roughness: 0.4, clearcoat: 0.8, clearcoatRoughness: 0.15 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x24384c, metalness: 0.2, roughness: 0.1, clearcoat: 1 }),
    black: new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.7 }),
    frame: new THREE.MeshStandardMaterial({ color: 0x4a5058, roughness: 0.55, metalness: 0.4, emissive: 0x15181c }),
    steel: new THREE.MeshStandardMaterial({ color: 0xb8bec6, roughness: 0.35, metalness: 0.6, emissive: 0x202326 }),
    spring: new THREE.MeshStandardMaterial({ color: 0xff4a2e, roughness: 0.45, metalness: 0.2, emissive: 0x5a1208 }),
    shock: new THREE.MeshStandardMaterial({ color: 0xffd23a, roughness: 0.4, metalness: 0.3, emissive: 0x4a3a08 }),
    head: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2d0, emissiveIntensity: 1.5 }),
    tail: new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff1a10, emissiveIntensity: 0.6 }),
  };
  const body = [];
  const addBody = (geo, m) => { const mesh = new THREE.Mesh(geo, m); mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh); body.push(mesh); return mesh; };
  const add = (geo, m, shadow = true) => { const mesh = new THREE.Mesh(geo, m); mesh.castShadow = shadow; group.add(mesh); return mesh; };

  // ---------------- Body (skinned to the node-beam lattice) ----------------
  const yb = 0.45; // body floor
  addBody(segBox(-1.0, 1.0, yb, 1.0, 1.35, 2.75), mat.paint);                // hood / front clip
  addBody(segBox(-1.0, 1.0, yb, 1.02, -0.45, 1.35), mat.paint);              // cab lower
  {
    const g = segBox(-0.93, 0.93, 1.02, 1.52, -0.4, 1.12, 5);                // greenhouse
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {                                       // rake the windscreen / rear glass
      const y = p.getY(i), z = p.getZ(i), k = (y - 1.02) / 0.5;
      if (z > 0.3) p.setZ(i, z - k * 0.42 * ((z - 0.3) / 0.82));
      if (z < -0.2) p.setZ(i, z + k * 0.06);
    }
    g.computeVertexNormals();
    addBody(g, mat.glass);
  }
  addBody(segBox(-0.9, 0.9, 1.52, 1.57, -0.36, 0.68, 5), mat.paint);         // roof
  addBody(segBox(-1.0, 1.0, yb, 0.56, -2.75, -0.45), mat.paint);             // bed floor
  addBody(segBox(0.93, 1.0, 0.56, 1.0, -2.75, -0.45), mat.paint);            // bed sides
  addBody(segBox(-1.0, -0.93, 0.56, 1.0, -2.75, -0.45), mat.paint);
  addBody(segBox(-1.0, 1.0, 0.56, 1.0, -2.75, -2.69), mat.paint);            // tailgate
  addBody(segBox(-0.75, 0.75, 0.52, 0.95, 2.75, 2.78), mat.black);           // grille
  addBody(segBox(-1.06, 1.06, 0.32, 0.58, 2.75, 2.97), mat.black);           // front bumper
  addBody(segBox(-1.06, 1.06, 0.32, 0.55, -2.97, -2.75), mat.black);         // rear bumper
  for (const sx of [-1, 1]) {
    addBody(segBox(sx * 0.55 - 0.18, sx * 0.55 + 0.18, 0.74, 0.88, 2.76, 2.8, 8), mat.head);
    addBody(segBox(sx * 0.97 - 0.04, sx * 0.97 + 0.04, 0.66, 0.92, -2.79, -2.75, 8), mat.tail);
    // fender flares over the wheels
    for (const z of [C.frontZ, C.rearZ]) addBody(segBox(sx * 1.0 - (sx > 0 ? 0 : 0.1), sx * 1.0 + (sx > 0 ? 0.1 : 0), yb - 0.04, yb + 0.12, z - 0.62, z + 0.62, 6), mat.black);
  }

  // ---------------- Frame (rigid, not skinned) ----------------
  for (const sx of [-1, 1]) add(segBox(sx * 0.48 - 0.05, sx * 0.48 + 0.05, 0.14, 0.34, -2.7, 2.7, 1), mat.frame);
  for (const z of [-2.5, -1.1, 0.3, 2.4]) add(segBox(-0.48, 0.48, 0.18, 0.3, z - 0.05, z + 0.05, 1), mat.frame);
  add(segBox(-0.3, 0.3, 0.2, 0.55, 1.4, 2.4, 1), mat.frame);                 // engine block
  add(segBox(-0.15, 0.15, 0.15, 0.4, 0.3, 1.4, 1), mat.frame);               // gearbox / transfer case

  // ---------------- Wheels ----------------
  const R = C.wheelRadius, W = C.wheelWidth;
  const tyreGeo = new THREE.CylinderGeometry(R - 0.03, R - 0.03, W, 32, 1);
  const lugGeo = new THREE.BoxGeometry(0.1, W * 0.92, 0.07);
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2c, roughness: 0.95 });
  const rimGeo = new THREE.CylinderGeometry(0.29, 0.29, W + 0.015, 20, 1, true);
  const rimFace = new THREE.CylinderGeometry(0.25, 0.25, W + 0.03, 20); // pokes out of the tyre walls
  const wheels = [];
  for (let i = 0; i < 4; i++) {
    const w = new THREE.Group();
    const tyre = new THREE.Mesh(tyreGeo, tyreMat); tyre.castShadow = true; w.add(tyre);
    for (let k = 0; k < 22; k++) {                                            // tread lugs show rotation
      const a = (k / 22) * Math.PI * 2;
      const lug = new THREE.Mesh(lugGeo, tyreMat);
      lug.position.set(Math.cos(a) * (R - 0.025), (k & 1 ? 0.04 : -0.04), Math.sin(a) * (R - 0.025));
      lug.rotation.y = -a;
      w.add(lug);
    }
    w.add(new THREE.Mesh(rimGeo, mat.black));
    w.add(new THREE.Mesh(rimFace, mat.steel));
    group.add(w);
    wheels.push(w);
  }

  // ---------------- Suspension rig ----------------
  const unitBox = (t, m) => add(new THREE.BoxGeometry(t, 1, t), m, false);
  const unitCyl = (r, m) => add(new THREE.CylinderGeometry(r, r, 1, 10), m, false);
  const springGeo = helixGeometry(0.075, 7, 0.013);
  const rig = { front: [], rear: [] };
  for (let i = 0; i < 2; i++) {
    const sx = i === 0 ? 1 : -1;
    rig.front.push({
      sx,
      lower: unitBox(0.06, mat.frame), upper: unitBox(0.05, mat.frame),
      knuckle: unitBox(0.07, mat.steel), shock: unitCyl(0.028, mat.shock), shockBody: unitCyl(0.045, mat.shock),
      spring: add(springGeo, mat.spring, false), cv: unitCyl(0.03, mat.steel), tie: unitCyl(0.018, mat.steel),
    });
  }
  rig.axle = unitCyl(0.055, mat.frame);
  rig.diff = add(new THREE.SphereGeometry(0.16, 14, 10), mat.frame, false);
  rig.frontDiff = add(new THREE.SphereGeometry(0.13, 12, 8), mat.frame, false);
  rig.driveRear = unitCyl(0.04, mat.steel);
  rig.driveFront = unitCyl(0.035, mat.steel);
  for (let i = 0; i < 2; i++) {
    const sx = i === 0 ? 1 : -1;
    rig.rear.push({ sx, leafA: unitBox(0.07, mat.black), leafB: unitBox(0.07, mat.black), shock: unitCyl(0.028, mat.shock), shockBody: unitCyl(0.045, mat.shock) });
  }

  return { body, wheels, rig, mat };
}

const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), d = new THREE.Vector3();

/** Move every suspension link to match the wheel centres (vehicle-local). */
export function updateRig(rig, wheelPos, steer, C) {
  // ---- Front: double wishbone, coilover, CV shaft, tie rod ----
  for (let i = 0; i < 2; i++) {
    const r = rig.front[i], sx = r.sx, wc = wheelPos[i];
    const inset = C.wheelWidth * 0.5 + 0.06;
    const knLow = c.set(wc.x - sx * inset, wc.y - 0.13, wc.z);
    const knUp = d.set(wc.x - sx * inset, wc.y + 0.17, wc.z);
    span(r.knuckle, knLow, knUp);
    span(r.lower, a.set(sx * 0.42, 0.18, wc.z), knLow);
    span(r.upper, a.set(sx * 0.46, 0.44, wc.z), knUp);
    // Coilover: frame tower -> lower arm at 70 %
    const top = a.set(sx * 0.6, 0.62, wc.z + 0.04);
    const bot = b.set(sx * 0.42, 0.18, wc.z).lerp(knLow, 0.72);
    span(r.shock, bot, top);
    const mid = c.copy(bot).lerp(top, 0.55);
    span(r.shockBody, mid, top);
    span(r.spring, bot.clone().lerp(top, 0.12), top.clone().lerp(bot, 0.08));
    r.spring.scale.x = r.spring.scale.z = 1;
    span(r.cv, a.set(sx * 0.12, 0.2, wc.z + 0.02), wc);
    // tie rod to the steering arm (behind the axle line, swings with steer)
    const arm = b.set(wc.x - sx * inset, wc.y, wc.z - 0.18);
    arm.x += Math.sin(steer) * 0.18;
    span(r.tie, a.set(sx * 0.32, 0.2, wc.z - 0.2), arm);
  }
  rig.frontDiff.position.set(0.05, 0.2, wheelPos[0].z);

  // ---- Rear: solid axle on leaf springs ----
  const L = wheelPos[2], Rr = wheelPos[3];
  const inset = C.wheelWidth * 0.5 + 0.02;
  const al = a.set(L.x - inset, L.y, L.z), ar = b.set(Rr.x + inset, Rr.y, Rr.z);
  span(rig.axle, al, ar);
  rig.diff.position.copy(al).lerp(ar, 0.45);
  span(rig.driveRear, c.set(0, 0.22, 0.3), rig.diff.position);
  span(rig.driveFront, c.set(0, 0.22, 0.4), d.copy(rig.frontDiff.position));
  for (let i = 0; i < 2; i++) {
    const r = rig.rear[i], sx = r.sx;
    // point on the axle under this frame rail
    const t = (sx * 0.5 - al.x) / (ar.x - al.x || 1e-4);
    const onAxle = c.copy(al).lerp(ar, THREE.MathUtils.clamp(t, 0, 1));
    onAxle.y += 0.07;
    const hangF = d.set(sx * 0.5, 0.16, L.z + 0.75);
    span(r.leafA, hangF, onAxle);
    const shackle = new THREE.Vector3(sx * 0.5, 0.2, L.z - 0.75);
    span(r.leafB, onAxle, shackle);
    const top = new THREE.Vector3(sx * 0.62, 0.55, L.z - 0.25);
    const bot = c.copy(al).lerp(ar, THREE.MathUtils.clamp((sx * 0.62 - al.x) / (ar.x - al.x || 1e-4), 0, 1));
    span(r.shock, bot, top);
    span(r.shockBody, bot.clone().lerp(top, 0.5), top);
  }
}
