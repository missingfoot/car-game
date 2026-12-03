import * as THREE from 'three';

/**
 * Animated suspension and driveline under the body. Vehicle-local space: +Z forward, +Y up,
 * +X = LEFT (Jolt convention).
 *
 * Like the real K5: a solid axle front and rear on leaf springs, here with lift-kit coilover
 * shocks so the travel is easy to see. Every link follows the simulated wheel positions.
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

function helixGeometry(radius, turns, wire) {
  const pts = [];
  const n = turns * 16;
  for (let i = 0; i <= n; i++) {
    const t = i / n, a = t * turns * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * radius, t - 0.5, Math.sin(a) * radius));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), n * 2, wire, 5, false);
}

export const RIG = {
  frameX: 0.45,   // leaf spring / frame rail half-spacing
  frameY: 0.04,   // spring hanger height
  leafHalf: 0.66, // half length of the leaf springs
  shockX: 0.62, shockTopY: 0.42,
  frontDiffX: -0.24, // GM K-series: front diff on the passenger side
  transfer: new THREE.Vector3(-0.12, 0.02, 0.4),
};

export function buildRig(group, C) {
  const mat = {
    axle: new THREE.MeshStandardMaterial({ color: 0x3c4046, roughness: 0.5, metalness: 0.5, emissive: 0x111316 }),
    leaf: new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.6, metalness: 0.5, emissive: 0x0c0d0f }),
    steel: new THREE.MeshStandardMaterial({ color: 0xc0c6ce, roughness: 0.3, metalness: 0.7, emissive: 0x202326 }),
    spring: new THREE.MeshStandardMaterial({ color: 0xff4a2e, roughness: 0.45, metalness: 0.2, emissive: 0x5a1208 }),
    shock: new THREE.MeshStandardMaterial({ color: 0xffd23a, roughness: 0.4, metalness: 0.3, emissive: 0x4a3a08 }),
  };
  const add = (geo, m) => { const mesh = new THREE.Mesh(geo, m); mesh.castShadow = true; group.add(mesh); return mesh; };
  const unitBox = (w, h, m) => add(new THREE.BoxGeometry(w, 1, h), m);
  const unitCyl = (r, m) => add(new THREE.CylinderGeometry(r, r, 1, 12), m);
  const springGeo = helixGeometry(0.07, 6, 0.012);
  const axle = (front) => ({
    tube: unitCyl(0.05, mat.axle),
    diff: add(new THREE.SphereGeometry(front ? 0.14 : 0.16, 14, 10), mat.axle),
    drive: unitCyl(0.035, mat.steel),
    sides: [1, -1].map(sx => ({
      sx,
      leafA: unitBox(0.065, 0.025, mat.leaf), leafB: unitBox(0.065, 0.025, mat.leaf),
      block: add(new THREE.BoxGeometry(0.08, 0.09, 0.14), mat.steel),
      shaft: unitCyl(0.016, mat.steel), shockBody: unitCyl(0.04, mat.shock),
      spring: add(springGeo, mat.spring),
    })),
  });
  return { front: axle(true), rear: axle(false), tie: unitCyl(0.018, mat.steel), drag: unitCyl(0.018, mat.steel), mat };
}

const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), d = new THREE.Vector3();
const top = new THREE.Vector3(), bot = new THREE.Vector3();

/** Move every suspension link to match the wheel centres (vehicle-local). */
export function updateRig(rig, wheelPos, steer, C) {
  const R = RIG;
  for (const [ax, L, Rt, front] of [[rig.front, wheelPos[0], wheelPos[1], true], [rig.rear, wheelPos[2], wheelPos[3], false]]) {
    const inset = C.wheelWidth * 0.5 + 0.03;
    const al = a.set(L.x - inset, L.y, L.z), ar = b.set(Rt.x + inset, Rt.y, Rt.z);
    span(ax.tube, al, ar);
    // point on the axle at a given x
    const onAxle = (x, out) => out.copy(al).lerp(ar, THREE.MathUtils.clamp((x - al.x) / (ar.x - al.x || 1e-4), 0, 1));
    onAxle(front ? R.frontDiffX : 0, ax.diff.position);
    span(ax.drive, R.transfer, ax.diff.position);
    for (const sd of ax.sides) {
      const sx = sd.sx;
      // leaf spring: front hanger -> top of the axle (on a lift block) -> rear shackle
      const seat = onAxle(sx * R.frameX, c); seat.y += 0.1;
      sd.block.position.copy(seat).y -= 0.045;
      span(sd.leafA, d.set(sx * R.frameX, R.frameY, L.z + R.leafHalf), seat);
      span(sd.leafB, seat, d.set(sx * R.frameX, R.frameY - 0.06, L.z - R.leafHalf));
      // coilover: axle near the wheel -> frame tower
      onAxle(sx * R.shockX, bot); bot.z += front ? -0.12 : 0.12;
      top.set(sx * (R.shockX - 0.04), R.shockTopY, bot.z + (front ? -0.06 : 0.06));
      span(sd.shaft, bot, top);
      span(sd.shockBody, d.copy(bot).lerp(top, 0.45), top);
      span(sd.spring, c.copy(bot).lerp(top, 0.18), d.copy(top).lerp(bot, 0.05));
      sd.spring.scale.x = sd.spring.scale.z = 1;
    }
  }
  // steering: tie rod between the knuckle arms behind the front axle, drag link to the box
  const FL = wheelPos[0], FR = wheelPos[1];
  const armL = a.set(FL.x - 0.22 + Math.sin(steer) * 0.15, FL.y - 0.02, FL.z - 0.2);
  const armR = b.set(FR.x + 0.22 + Math.sin(steer) * 0.15, FR.y - 0.02, FR.z - 0.2);
  span(rig.tie, armL, armR);
  span(rig.drag, c.set(0.42, 0.12, FL.z + 0.35), armL);
}
