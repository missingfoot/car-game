import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * 1978 Chevrolet Blazer K5 model.
 * "1978 Chevrolet Blazer K5 Cheyenne" by Ddiaz Design (sketchfab.com/ddiaz-design),
 * CC-BY-NC-SA-4.0. See public/models/k5/license.txt.
 *
 * The glTF is Y-up, in metres, with the front of the car towards -Z. Vehicle-local space here is
 * Jolt's: +Z forward, +Y up, +X left, so the model is turned 180° about Y and its static
 * underbody (axles, diffs, leaf springs, shocks, driveshafts) is stripped out: those parts are
 * drawn by the animated rig in truck.js instead, so they follow the simulated wheels.
 */

export const K5 = {
  url: `${import.meta.env.BASE_URL}models/k5/scene.gltf`,
  wheelCentre: new THREE.Vector3(-0.906, -0.101, -1.586), // model space, one of the left wheels
  stockRadius: 0.42,
  axleZ: [-1.586, 1.198],                                 // model space front / rear axle
};

export function loadK5() {
  return new GLTFLoader().loadAsync(K5.url);
}

/** A small outdoor environment (sky gradient, sun, ground) for reflections on paint and glass. */
export function makeCarEnv(renderer) {
  const s = new THREE.Scene();
  const sky = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
    fragmentShader: `varying vec3 vP; void main(){
      float y = vP.y;
      vec3 sky = mix(vec3(0.80,0.88,0.95), vec3(0.25,0.48,0.82), pow(clamp(y,0.,1.),0.6));
      vec3 ground = mix(vec3(0.55,0.53,0.50), vec3(0.32,0.31,0.30), clamp(-y*3.,0.,1.));
      vec3 c = y > 0. ? sky : ground;
      c += vec3(1.,0.95,0.85) * 25. * pow(max(dot(vP, normalize(vec3(0.4,0.7,0.3))),0.), 400.);
      gl_FragColor = vec4(c,1.); }`,
  }));
  s.add(sky);
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(s, 0.02);
  pm.dispose();
  return rt.texture;
}

/** Group triangles of a geometry into connected pieces (welded by position). Returns piece id per triangle. */
function pieces(geo) {
  const P = geo.attributes.position, idx = geo.index;
  const triCount = idx ? idx.count / 3 : P.count / 3;
  const vi = (t, k) => (idx ? idx.getX(t * 3 + k) : t * 3 + k);
  const weld = new Map(), wid = new Int32Array(P.count);
  for (let v = 0; v < P.count; v++) {
    const key = `${P.getX(v).toFixed(4)},${P.getY(v).toFixed(4)},${P.getZ(v).toFixed(4)}`;
    let id = weld.get(key); if (id === undefined) { id = weld.size; weld.set(key, id); }
    wid[v] = id;
  }
  const par = new Int32Array(weld.size).map((_, i) => i);
  const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  for (let t = 0; t < triCount; t++) {
    const a = find(wid[vi(t, 0)]);
    par[find(wid[vi(t, 1)])] = a; par[find(wid[vi(t, 2)])] = a;
  }
  return { triCount, vi, piece: (t) => find(wid[vi(t, 0)]) };
}

/** Remove the static suspension / driveline parts under the body (model space). */
function stripUnderbody(geo) {
  const { triCount, vi, piece } = pieces(geo);
  const P = geo.attributes.position;
  const box = new Map();
  for (let t = 0; t < triCount; t++) {
    const id = piece(t);
    let b = box.get(id); if (!b) { b = new THREE.Box3(); box.set(id, b); }
    for (let k = 0; k < 3; k++) { const v = vi(t, k); b.expandByPoint(new THREE.Vector3(P.getX(v), P.getY(v), P.getZ(v))); }
  }
  const nearAxle = (b) => K5.axleZ.some(z => b.max.z > z - 0.45 && b.min.z < z + 0.45);
  const drop = new Set();
  for (const [id, b] of box) if (b.max.y < 0.12 && nearAxle(b)) drop.add(id);
  const keep = [];
  for (let t = 0; t < triCount; t++) if (!drop.has(piece(t))) keep.push(vi(t, 0), vi(t, 1), vi(t, 2));
  geo.setIndex(keep);
  return drop.size;
}

function plainAttributes(geo) {
  for (const k of Object.keys(geo.attributes)) {
    const a = geo.attributes[k];
    if (a.isInterleavedBufferAttribute) geo.setAttribute(k, a.clone());
  }
  return geo;
}

/**
 * Build the K5 into `group` (vehicle-local). Returns body meshes (for the crash lattice),
 * wheel groups (axle along their local Y; `outward` sign set per wheel by the caller), the
 * tail-light material and the materials used.
 * `C` gives the physics wheel radius; `liftY` raises the body relative to the model's origin.
 */
export function buildK5(group, gltf, C, envMap, liftY = 0) {
  const root = gltf.scene.getObjectByName('RootNode');
  root.removeFromParent();
  root.position.set(0, 0, 0); root.quaternion.identity(); root.scale.set(1, 1, 1);
  root.updateMatrixWorld(true);
  const toLocal = new THREE.Matrix4().makeRotationY(Math.PI).premultiply(new THREE.Matrix4().makeTranslation(0, liftY, 0));

  // ---- materials: tune for real-time on phones ----
  const mats = new Map();
  root.traverse(o => { if (o.isMesh) mats.set(o.material.name, o.material); });
  for (const m of mats.values()) { m.envMap = envMap; m.envMapIntensity = 0.8; }
  const paint = [mats.get('CarPaint'), mats.get('CarPaint_2')];
  for (const m of paint) {
    if (!m) continue;
    if (m.isMeshPhysicalMaterial) { m.clearcoat = 0.7; m.clearcoatRoughness = 0.08; m.specularIntensity = 0.5; }
    m.roughness = 0.42; m.envMapIntensity = 0.55;
  }
  const tire = mats.get('tire');
  if (tire) { tire.metalness = 0; tire.roughness = 0.88; tire.envMapIntensity = 0.4; }
  // Transmission needs an extra render pass: plain tinted glass is far cheaper on phones
  const windows = new THREE.MeshPhysicalMaterial({
    name: 'windows', color: 0x0b1118, transparent: true, opacity: 0.45, roughness: 0.04, metalness: 0,
    clearcoat: 1, envMap, envMapIntensity: 1.4, depthWrite: false, side: THREE.DoubleSide,
  });
  const lamps = mats.get('Det_2');
  const tailMat = lamps ? lamps.clone() : new THREE.MeshStandardMaterial();
  if (lamps) lamps.emissiveIntensity = 2.0;
  tailMat.emissiveIntensity = 0.8;

  // ---- body ----
  const body = [];
  const wheelParts = [];
  let stripped = 0;
  root.traverse(o => {
    if (!o.isMesh) return;
    const n = o.name;
    if (/Wheel_/.test(n)) { wheelParts.push(o); return; }
    let geo = plainAttributes(o.geometry.clone()).applyMatrix4(o.matrixWorld);
    if (o.material.name === 'Details') stripped = stripUnderbody(geo);
    geo.applyMatrix4(toLocal);
    let mat = o.material;
    if (mat.name === 'windows') mat = windows;
    if (mat.name === 'Det_2') {
      geo.computeBoundingBox();
      if (geo.boundingBox.max.z < 0) mat = tailMat; // rear lamps (local -Z)
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = mat.transparent !== true;
    mesh.receiveShadow = true;
    if (mat.transparent) mesh.renderOrder = 2;
    group.add(mesh);
    body.push(mesh);
  });

  // ---- wheels: take the three parts (tyre, rim, spokes) of one left wheel ----
  const c = K5.wheelCentre;
  const near = wheelParts.filter(o => {
    const p = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
    return p.distanceTo(c) < 0.05 && o.matrixWorld.elements[0] > 0; // un-mirrored copy
  });
  const s = C.wheelRadius / K5.stockRadius;
  const variant = (outwardSign) => near.map(o => {
    const geo = plainAttributes(o.geometry.clone()).applyMatrix4(o.matrixWorld);
    geo.translate(-c.x, -c.y, -c.z);
    // model left wheel: outward face is -X. Axle -> local Y, outward -> +Y (or -Y)
    geo.rotateZ(-Math.PI / 2);
    if (outwardSign < 0) geo.rotateX(Math.PI);
    geo.scale(s, s, s);
    return { geo, mat: o.material };
  });
  const variants = { [1]: variant(1), [-1]: variant(-1) };
  const wheels = [];
  for (let i = 0; i < 4; i++) {
    const w = new THREE.Group();
    w.userData.variants = variants;
    w.userData.setOutward = (sign) => {
      if (w.userData.outward === sign) return;
      w.userData.outward = sign;
      w.clear();
      for (const { geo, mat } of variants[sign]) {
        const m = new THREE.Mesh(geo, mat); m.castShadow = true; m.receiveShadow = true; w.add(m);
      }
    };
    w.userData.setOutward(1);
    group.add(w);
    wheels.push(w);
  }
  return { body, wheels, tailMat, stripped };
}
