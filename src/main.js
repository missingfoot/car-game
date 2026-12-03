import * as THREE from 'three';
import { Physics } from './physics.js';
import { World } from './world.js';
import { GridMap } from './gridmap.js';
import { Telemetry } from './telemetry.js';
import { Car, CAR } from './car.js';
import { Input } from './input.js';
import { SkidMarks, Smoke } from './effects.js';
import { CarAudio } from './audio.js';

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Renderer / scene
// ---------------------------------------------------------------------------
const canvas = $('scene');
const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: dpr < 1.5, powerPreference: 'high-performance' });
renderer.setPixelRatio(dpr);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
const skyColor = new THREE.Color(0x9cc7ee);
scene.background = skyColor;
scene.fog = new THREE.Fog(0xb9d3ea, 120, 420);

// Gradient sky dome
{
  const geo = new THREE.SphereGeometry(900, 24, 12);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(0x3f7fcf) }, bottom: { value: new THREE.Color(0xcfe3f2) } },
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying vec3 vP; void main(){ float t = clamp(vP.y*1.6+0.05,0.,1.); gl_FragColor = vec4(mix(bottom, top, pow(t,0.7)),1.); }',
  });
  const sky = new THREE.Mesh(geo, mat); sky.name = 'sky';
  scene.add(sky);
}

scene.add(new THREE.HemisphereLight(0xcfe6ff, 0x4a5a30, 0.9));
const sun = new THREE.DirectionalLight(0xfff1dc, 2.4);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
const sc = sun.shadow.camera; sc.left = -28; sc.right = 28; sc.top = 28; sc.bottom = -28; sc.near = 1; sc.far = 160;
sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.03;
const sunOffset = new THREE.Vector3(-40, 70, -25);
scene.add(sun, sun.target);

const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1500);

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // Keep a ~55° horizontal FOV in portrait, without going too fish-eye.
  const hfov = THREE.MathUtils.degToRad(55);
  const vfov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(hfov / 2) / camera.aspect));
  camera.fov = THREE.MathUtils.clamp(vfov, 55, 85);
  // In portrait the pedals cover the bottom of the screen: shift the projection centre up
  // so the car sits above them and more road ahead is visible (less sky).
  if (h > w) camera.setViewOffset(w, h * 1.22, 0, h * 0.22, w, h);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------
let physics, world, car, skids, smoke, telemetry;
const input = new Input();
const audio = new CarAudio();
let running = false;
let camMode = 0;
const camPos = new THREE.Vector3();
const camLook = new THREE.Vector3();
let camYaw = 0;
let flippedTime = 0;
// Touch camera: drag = orbit around the car, pinch = zoom. Springs back behind the car.
const orbit = { yaw: 0, pitch: 0, zoom: 1, lastTouch: -1e9, pointers: new Map(), pinchDist: 0 };

const lap = { start: 0, best: Infinity, cp1: false, cp2: false, lastIdx: 0, running: false };

const settings = JSON.parse(localStorage.getItem('gyrodrift.settings') || '{}');
const mapSel = $('mapSel');
mapSel.value = new URLSearchParams(location.search).get('map') || settings.map || 'circuit';
const sens = $('sens'), invert = $('invert'), assists = $('assists'), sound = $('sound');
if (settings.sens) sens.value = settings.sens;
invert.checked = !!settings.invert;
if (settings.assists !== undefined) assists.checked = settings.assists;
if (settings.sound !== undefined) sound.checked = settings.sound;
if (settings.best) lap.best = settings.best;
function applySettings() {
  input.sensitivity = +sens.value;
  input.invert = invert.checked;
  audio.enabled = sound.checked;
  if (car) car.assists = assists.checked;
  $('sensVal').textContent = `${sens.value}°`;
  localStorage.setItem('gyrodrift.settings', JSON.stringify({
    map: mapSel.value, sens: +sens.value, invert: invert.checked, assists: assists.checked, sound: sound.checked,
    best: Number.isFinite(lap.best) ? lap.best : undefined,
  }));
}
[sens, invert, assists, sound].forEach(el => el.addEventListener('input', applySettings));
applySettings();
mapSel.addEventListener('change', () => {
  applySettings();
  const u = new URL(location.href); u.searchParams.delete('map'); location.replace(u); // rebuild the world cleanly
});

input.bindPedal($('btnGas'), 'gas');
input.bindPedal($('btnBrake'), 'brake');
input.bindPedal($('btnHand'), 'hand');

function resetCar() {
  if (!car) return;
  const st = car.getState();
  car.placeAt(world.resetPose(st.pos, st.fwd));
  skids.last = [null, null, null, null];
}
$('btnReset').addEventListener('click', resetCar);
$('btnCam').addEventListener('click', () => { camMode = (camMode + 1) % 3; });
$('btnMenu').addEventListener('click', () => { running = false; $('menu').classList.remove('hidden'); $('btnStart').textContent = 'RESUME'; });
$('btnCalib').addEventListener('click', () => input.calibrate());
$('btnData').addEventListener('click', () => telemetry.toggle());

// ---- Orbit / pinch-zoom camera (pointer events on the 3D view only) ----
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  orbit.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  orbit.pinchDist = 0;
});
canvas.addEventListener('pointermove', (e) => {
  const p = orbit.pointers.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  orbit.lastTouch = performance.now();
  if (orbit.pointers.size === 1) {
    const k = 5 / Math.max(window.innerWidth, 320);
    orbit.yaw -= dx * k;
    orbit.pitch = THREE.MathUtils.clamp(orbit.pitch + dy * k, -0.2, 1.25);
  } else if (orbit.pointers.size === 2) {
    const [a, b] = [...orbit.pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (orbit.pinchDist > 0) orbit.zoom = THREE.MathUtils.clamp(orbit.zoom * orbit.pinchDist / d, 0.45, 4);
    orbit.pinchDist = d;
  }
});
const endPointer = (e) => { orbit.pointers.delete(e.pointerId); orbit.pinchDist = 0; };
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  orbit.zoom = THREE.MathUtils.clamp(orbit.zoom * Math.exp(e.deltaY * 0.001), 0.45, 4);
}, { passive: false });
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyR') resetCar();
  if (e.code === 'KeyC') camMode = (camMode + 1) % 3;
});

$('btnStart').addEventListener('click', async () => {
  // Must happen inside a user gesture (iOS permission prompt, audio, fullscreen)
  audio.start();
  if (!input.gyroEnabled) await input.enableGyro();
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen && matchMedia('(pointer: coarse)').matches) {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    }
    await screen.orientation?.lock?.('portrait');
  } catch { /* not supported – fine */ }
  setTimeout(() => input.calibrate(), 250);
  $('menu').classList.add('hidden');
  $('hud').classList.remove('hidden');
  running = true;
  if (!lap.running) { lap.running = true; lap.start = performance.now(); }
});

function buildTeleports() {
  const box = $('teleports');
  box.classList.remove('hidden');
  world.spots.forEach((sp) => {
    const b = document.createElement('button');
    b.className = 'small'; b.textContent = sp.name;
    b.addEventListener('click', () => {
      car.placeAt(sp);
      skids.last = [null, null, null, null];
      camYaw = sp.heading;
      $('btnStart').click();
    });
    box.appendChild(b);
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  physics = await Physics.create();
  world = mapSel.value === 'grid' ? new GridMap(scene, physics) : new World(scene, physics);
  if (world.spots) buildTeleports();
  if (!world.track) $('lap').classList.add('hidden');
  if (mapSel.value === 'grid') { scene.fog.near = 250; scene.fog.far = 900; }
  car = new Car(scene, physics, world);
  car.assists = assists.checked;
  skids = new SkidMarks(scene);
  smoke = new Smoke(scene);
  telemetry = new Telemetry($('telemetry'));
  if (mapSel.value === 'grid') telemetry.toggle(true);

  const s = car.getState();
  camPos.copy(s.pos).add(new THREE.Vector3(0, 3, -8).applyQuaternion(s.quat));
  camLook.copy(s.pos);
  camYaw = Math.atan2(s.fwd.x, s.fwd.z);

  window.__game = { car, physics, world, stats: { frames: 0, simTime: 0 } };
  $('loading').classList.add('hidden');
  $('btnStart').classList.remove('hidden');
  requestAnimationFrame(loop);
}
boot().catch(err => { console.error(err); $('loading').textContent = 'Failed to load: ' + err.message; });

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------
let last = performance.now();
const tmp = new THREE.Vector3();
const fmt = (ms) => {
  if (!Number.isFinite(ms)) return '--:--.--';
  const s = ms / 1000; const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toFixed(2).padStart(5, '0')}`;
};

function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;

  if (running) {
    const inp = input.update(dt);
    Object.assign(car.input, inp);
  } else {
    Object.assign(car.input, { throttle: 0, brake: 0, handbrake: 1, steer: 0 });
  }

  physics.update(dt, (h) => { car.preStep(h); if (window.__game) window.__game.stats.simTime += h; });
  if (window.__game) window.__game.stats.frames++;
  physics.syncDynamic();
  car.syncVisual();

  const st = car.getState();
  const tel = car.telemetry();

  // ---- Effects: skid marks, smoke, audio ----
  let maxSlip = 0, grassy = 0;
  tel.wheels.forEach((w, i) => {
    if (!w.contact) { skids.add(i, null); return; }
    const latDeg = Math.abs(w.lat) * 57.3;
    const slip = Math.max((latDeg - 7) / 18, (Math.abs(w.long) - 0.15) / 0.5);
    const k = THREE.MathUtils.clamp(slip, 0, 1) * Math.min(1, st.speed / 3);
    maxSlip = Math.max(maxSlip, k);
    grassy += w.surface / 4;
    const side = tmp.set(1, 0, 0).applyQuaternion(st.quat);
    const rgb = w.surface > 0.5 ? [0.28, 0.2, 0.1] : [0.06, 0.06, 0.06];
    skids.add(i, w.pos, side, k, rgb, CAR.wheelWidth);
    if (k > 0.25 && Math.random() < k * 0.9) {
      smoke.emit(w.pos, st.vel, w.surface > 0.5 ? [0.55, 0.45, 0.3] : [0.92, 0.92, 0.92], k);
    }
  });
  skids.flush();
  smoke.update(dt);
  audio.update(tel.rpm, car.input.throttle, maxSlip, grassy);

  // ---- Auto-reset when on the roof ----
  if (st.up.y < 0.2 && st.speed < 2) { flippedTime += dt; if (flippedTime > 2.5) { resetCar(); flippedTime = 0; } }
  else flippedTime = 0;

  // ---- Lap timing ----
  const idx = world.trackIndexAt(st.pos.x, st.pos.z);
  if (idx >= 0 && running) {
    const n = world.trackLength;
    if (Math.abs(idx - n / 3) < 30) lap.cp1 = true;
    if (lap.cp1 && Math.abs(idx - 2 * n / 3) < 30) lap.cp2 = true;
    if (lap.lastIdx > n - 40 && idx < 40) {
      if (lap.cp1 && lap.cp2) {
        const t = now - lap.start;
        if (t < lap.best) { lap.best = t; applySettings(); }
      }
      lap.start = now; lap.cp1 = lap.cp2 = false;
    }
    lap.lastIdx = idx;
  }

  // ---- Camera ----
  const yaw = Math.atan2(st.fwd.x, st.fwd.z);
  let dy = yaw - camYaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  camYaw += dy * Math.min(1, dt * (camMode === 1 ? 20 : 4.5));
  const camF = tmp.set(Math.sin(camYaw), 0, Math.cos(camYaw));
  const speedK = Math.min(st.speed / 50, 1);
  if (camMode === 1) {
    // Bonnet cam
    const p = new THREE.Vector3(0, 0.95, 0.3).applyQuaternion(st.quat).add(st.pos);
    camera.position.copy(p);
    camera.lookAt(new THREE.Vector3(0, 0.75, 12).applyQuaternion(st.quat).add(st.pos));
  } else {
    const touching = orbit.pointers.size > 0 || now - orbit.lastTouch < 1500;
    if (!touching) { const k = Math.exp(-dt * 2.5); orbit.yaw *= k; orbit.pitch *= k; }
    const baseDist = camMode === 0 ? 7.0 + speedK * 1.5 : 11;
    const baseH = camMode === 0 ? 2.6 : 4.6;
    const dist = baseDist * orbit.zoom;
    const pitch = THREE.MathUtils.clamp(Math.atan2(baseH - 0.9, baseDist) + orbit.pitch, -0.05, 1.45);
    const ang = camYaw + orbit.yaw;
    const center = st.pos.clone().add(new THREE.Vector3(0, 0.9, 0));
    const target = center.clone().add(new THREE.Vector3(
      -Math.sin(ang) * Math.cos(pitch) * dist, Math.sin(pitch) * dist, -Math.cos(ang) * Math.cos(pitch) * dist));
    target.y = Math.max(target.y, world.heightAt(target.x, target.z) + 0.6);
    // Look a bit ahead of the car when driving; straight at it while orbiting
    const ahead = Math.max(0, 1 - Math.abs(orbit.yaw) * 2 - Math.abs(orbit.pitch) * 2) * 4;
    camPos.lerp(target, 1 - Math.exp(-dt * (touching ? 25 : 10)));
    camLook.lerp(center.addScaledVector(camF, ahead), 1 - Math.exp(-dt * 14));
    camera.position.copy(camPos);
    camera.lookAt(camLook);
  }

  sun.position.copy(st.pos).add(sunOffset);
  sun.target.position.copy(st.pos);
  scene.getObjectByName('sky').position.copy(camera.position);

  // ---- HUD ----
  telemetry.update(dt, st, tel, car, now);
  if (running) {
    $('speed').textContent = Math.round(Math.abs(st.forwardSpeed) * 3.6);
    const gear = tel.gear;
    $('gear').textContent = gear < 0 ? 'R' : gear === 0 ? 'N' : gear;
    $('rpmFill').style.width = `${THREE.MathUtils.clamp(tel.rpm / CAR.engineMaxRPM, 0, 1) * 100}%`;
    $('steerDot').style.left = `${50 + car.steerSmoothed * 50}%`;
    $('lapTime').textContent = fmt(now - lap.start);
    $('bestTime').textContent = fmt(lap.best);
  }

  renderer.render(scene, camera);
}
