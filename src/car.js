import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { LAYER_MOVING } from './physics.js';

/**
 * Car parameters. All units SI (kg, m, N, Nm, s). Values are modelled on a
 * ~300 hp front-engine, rear-wheel-drive sports coupe.
 */
export const CAR = {
  mass: 1350,
  bodyHalf: { x: 0.9, y: 0.28, z: 2.2 },
  comOffset: { x: 0, y: -0.2, z: 0.16 },   // shift CoM low and slightly forward (front engine, ~53/47)

  wheelRadius: 0.33,
  wheelWidth: 0.245,
  wheelInertia: 1.2,                        // kg·m² (wheel + tyre + brake disc)
  frontZ: 1.36, rearZ: -1.26,               // 2.62 m wheelbase
  trackHalf: 0.79,                          // 1.58 m track
  attachY: 0.12,
  suspMin: 0.10, suspMax: 0.38,
  springFreqFront: 1.75, springFreqRear: 1.9, // Hz (sporty road car)
  damping: 0.42,                            // fraction of critical
  antiRollFront: 22000, antiRollRear: 11000, // N/m
  maxSteerDeg: 34,

  brakeFront: 2500, brakeRear: 1400, handBrake: 3800, // Nm per wheel

  // Tyre model (Jolt uses piece-wise linear curves; peaks + fall-off approximate Pacejka)
  longFriction: [[0, 0], [0.03, 0.75], [0.08, 1.15], [0.12, 1.12], [0.25, 0.98], [0.5, 0.88], [1, 0.82]],
  latFriction: [[0, 0], [2, 0.62], [5, 1.08], [8, 1.16], [12, 1.08], [20, 0.95], [40, 0.85], [90, 0.78]],

  engineMaxTorque: 410,
  engineMinRPM: 900, engineMaxRPM: 7300,
  torqueCurve: [[0, 0.55], [0.2, 0.78], [0.45, 0.95], [0.65, 1.0], [0.85, 0.93], [1, 0.78]],
  engineInertia: 0.22,
  gears: [3.55, 2.21, 1.52, 1.17, 0.94, 0.79],
  reverse: [-3.3],
  finalDrive: 3.73,
  shiftUp: 6800, shiftDown: 3000,
  lsd: 1.35,                                // limited slip ratio (1 = locked, big = open)

  cdA: 0.68,                                // drag coefficient × frontal area
  clA: 0.55,                                // lift (downforce) coefficient × area
  rollingResistance: 0.013,
};

const RHO = 1.225;

export class Car {
  constructor(scene, physics, world) {
    this.scene = scene;
    this.physics = physics;
    this.world = world;
    this.Jolt = physics.Jolt;

    this.input = { throttle: 0, brake: 0, handbrake: 0, steer: 0 };
    this.assists = true;
    this.steerSmoothed = 0;
    this.direction = 1;          // 1 forward, -1 reverse
    this.reverseHold = 0;
    this.surface = [0, 0, 0, 0]; // per-wheel 'dirt' factor (for effects)
    this.grip = [1, 1, 1, 1];    // per-wheel surface grip multiplier
    this.drag = [0, 0, 0, 0];    // per-wheel extra rolling resistance coefficient
    this.abs = 1; this.tc = 1;

    this.buildPhysics();
    this.buildVisual();
    this.respawn(0);
  }

  // ------------------------------------------------------------------------
  buildPhysics() {
    const J = this.Jolt, C = CAR, ph = this.physics;

    // Body: lower tub + cabin, CoM shifted down/forward
    const compound = new J.StaticCompoundShapeSettings();
    // Collision tub sits a little higher than the visual body (underbody clearance at full bump)
    compound.AddShape(new J.Vec3(0, 0.07, 0), J.Quat.prototype.sIdentity(),
      new J.BoxShapeSettings(new J.Vec3(C.bodyHalf.x, C.bodyHalf.y - 0.07, C.bodyHalf.z - 0.05), 0.08), 0);
    compound.AddShape(new J.Vec3(0, 0.5, -0.35), J.Quat.prototype.sIdentity(),
      new J.BoxShapeSettings(new J.Vec3(0.72, 0.22, 1.0), 0.08), 0);
    const shape = new J.OffsetCenterOfMassShapeSettings(
      new J.Vec3(C.comOffset.x, C.comOffset.y, C.comOffset.z), compound);

    this.body = ph.addBody(shape, { x: 0, y: 5, z: 0 }, null, J.EMotionType_Dynamic, LAYER_MOVING, {
      mass: C.mass, friction: 0.4, restitution: 0.05, linearDamping: 0, angularDamping: 0.02, ccd: true,
    });
    this.bodyID = this.body.GetID();

    const vs = new J.VehicleConstraintSettings();
    vs.mMaxPitchRollAngle = Math.PI; // no artificial roll limit: you CAN flip it
    vs.mWheels.clear();

    const curve = (lc, pts) => { lc.Clear(); pts.forEach(([x, y]) => lc.AddPoint(x, y)); };
    const wheelPos = [
      [C.trackHalf, C.frontZ], [-C.trackHalf, C.frontZ],   // FL, FR (+X is left in Jolt)
      [C.trackHalf, C.rearZ], [-C.trackHalf, C.rearZ],     // RL, RR
    ];
    wheelPos.forEach(([x, z], i) => {
      const front = i < 2;
      const w = new J.WheelSettingsWV();
      w.mPosition = new J.Vec3(x, C.attachY, z);
      w.mSuspensionDirection = new J.Vec3(0, -1, 0);
      w.mSuspensionMinLength = C.suspMin;
      w.mSuspensionMaxLength = C.suspMax;
      w.mSuspensionSpring.mFrequency = front ? C.springFreqFront : C.springFreqRear;
      w.mSuspensionSpring.mDamping = C.damping;
      w.mRadius = C.wheelRadius;
      w.mWidth = C.wheelWidth;
      w.mInertia = C.wheelInertia;
      w.mAngularDamping = 0.15;
      w.mMaxSteerAngle = front ? THREE.MathUtils.degToRad(C.maxSteerDeg) : 0;
      w.mMaxBrakeTorque = front ? C.brakeFront : C.brakeRear;
      w.mMaxHandBrakeTorque = front ? 0 : C.handBrake;
      curve(w.mLongitudinalFriction, C.longFriction);
      curve(w.mLateralFriction, C.latFriction);
      vs.mWheels.push_back(w);
    });

    const cs = new J.WheeledVehicleControllerSettings();
    cs.mEngine.mMaxTorque = C.engineMaxTorque;
    cs.mEngine.mMinRPM = C.engineMinRPM;
    cs.mEngine.mMaxRPM = C.engineMaxRPM;
    cs.mEngine.mInertia = C.engineInertia;
    cs.mEngine.mAngularDamping = 0.25;
    curve(cs.mEngine.mNormalizedTorque, C.torqueCurve);

    const tr = cs.mTransmission;
    tr.mMode = J.ETransmissionMode_Auto;
    tr.mGearRatios.clear(); C.gears.forEach(g => tr.mGearRatios.push_back(g));
    tr.mReverseGearRatios.clear(); C.reverse.forEach(g => tr.mReverseGearRatios.push_back(g));
    tr.mShiftUpRPM = C.shiftUp;
    tr.mShiftDownRPM = C.shiftDown;
    tr.mSwitchTime = 0.22;
    tr.mClutchReleaseTime = 0.25;
    tr.mSwitchLatency = 0.4;
    tr.mClutchStrength = 12;

    cs.mDifferentials.clear();
    const rear = new J.VehicleDifferentialSettings();
    rear.mLeftWheel = 2; rear.mRightWheel = 3;
    rear.mDifferentialRatio = C.finalDrive;
    rear.mLimitedSlipRatio = C.lsd;
    rear.mEngineTorqueRatio = 1;
    cs.mDifferentials.push_back(rear);
    vs.mController = cs;

    vs.mAntiRollBars.clear();
    const arbF = new J.VehicleAntiRollBar(); arbF.mLeftWheel = 0; arbF.mRightWheel = 1; arbF.mStiffness = C.antiRollFront;
    const arbR = new J.VehicleAntiRollBar(); arbR.mLeftWheel = 2; arbR.mRightWheel = 3; arbR.mStiffness = C.antiRollRear;
    vs.mAntiRollBars.push_back(arbF); vs.mAntiRollBars.push_back(arbR);

    this.constraint = new J.VehicleConstraint(this.body, vs);
    this.constraint.SetVehicleCollisionTester(new J.VehicleCollisionTesterCastCylinder(LAYER_MOVING, 0.05));
    ph.system.AddConstraint(this.constraint);
    ph.system.AddStepListener(new J.VehicleConstraintStepListener(this.constraint));
    this.controller = J.castObject(this.constraint.GetController(), J.WheeledVehicleController);

    // Surface-dependent grip (asphalt vs grass) through Jolt's friction callback
    const cb = new J.VehicleConstraintCallbacksJS();
    cb.GetCombinedFriction = (wheelIndex, dir, tireFriction /* , body2, subShape */) =>
      tireFriction * this.grip[wheelIndex];
    cb.OnPreStepCallback = () => {};
    cb.OnPostCollideCallback = () => {};
    cb.OnPostStepCallback = () => {};
    cb.SetVehicleConstraint(this.constraint);
    this.callbacks = cb;

    this.wheels = [0, 1, 2, 3].map(i => J.castObject(this.constraint.GetWheel(i), J.WheelWV));
    this.wheelRight = new J.Vec3(0, 1, 0);
    this.wheelUp = new J.Vec3(1, 0, 0);
    this.tmpV = new J.Vec3();
    this.tmpR = new J.RVec3();
  }

  // ------------------------------------------------------------------------
  buildVisual() {
    const g = new THREE.Group();
    this.group = g;
    this.scene.add(g);

    const paint = new THREE.MeshPhysicalMaterial({ color: 0xd8261c, metalness: 0.4, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.08 });
    const black = new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.6 });
    const glass = new THREE.MeshPhysicalMaterial({ color: 0x0b1118, metalness: 0.2, roughness: 0.05, clearcoat: 1 });

    // Side profile (z forward, y up), extruded across the width
    const prof = [
      [-2.22, -0.26], [2.2, -0.26], [2.27, 0.02], [2.1, 0.2], [0.85, 0.34],
      [-1.6, 0.36], [-2.2, 0.32], [-2.27, 0.02],
    ];
    const extrudeAcross = (pts, width, bevel) => {
      const s = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
      const geo = new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 4 });
      geo.rotateY(-Math.PI / 2);
      geo.translate((width - bevel * 2) / 2, 0, 0);
      return geo;
    };
    const bodyMesh = new THREE.Mesh(extrudeAcross(prof, 1.82, 0.08), paint);
    const cabin = new THREE.Mesh(extrudeAcross([[0.9, 0.33], [-0.05, 0.76], [-0.85, 0.78], [-1.65, 0.36]], 1.5, 0.06), glass);
    const roof = new THREE.Mesh(new RoundedBoxGeometry(1.44, 0.06, 0.9, 2, 0.03), paint);
    roof.position.set(0, 0.8, -0.43);
    const pillarL = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.42, 0.08), paint);
    // Bumpers / splitter / skirts
    const splitter = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.05, 0.3), black); splitter.position.set(0, -0.26, 2.1);
    const diffuser = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.12, 0.25), black); diffuser.position.set(0, -0.2, -2.15);
    const wing = new THREE.Mesh(new RoundedBoxGeometry(1.6, 0.04, 0.32, 2, 0.02), black); wing.position.set(0, 0.55, -2.0);
    const wingL = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.2, 0.12), black); wingL.position.set(0.6, 0.44, -2.0);
    const wingR = wingL.clone(); wingR.position.x = -0.6;
    void pillarL;

    // Lights
    this.headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2d0, emissiveIntensity: 1.5 });
    this.tailMat = new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff1a10, emissiveIntensity: 0.6 });
    const headGeo = new RoundedBoxGeometry(0.42, 0.09, 0.08, 2, 0.03);
    const tailGeo = new RoundedBoxGeometry(0.5, 0.08, 0.06, 2, 0.03);
    for (const sx of [-1, 1]) {
      const h = new THREE.Mesh(headGeo, this.headMat); h.position.set(sx * 0.6, 0.14, 2.18); h.rotation.x = -0.35; g.add(h);
      const t = new THREE.Mesh(tailGeo, this.tailMat); t.position.set(sx * 0.58, 0.2, -2.25); g.add(t);
    }
    [bodyMesh, cabin, roof, splitter, diffuser, wing, wingL, wingR].forEach(m => { m.castShadow = true; g.add(m); });

    // Wheels: built along Y axle to match GetWheelLocalTransform(right=(0,1,0), up=(1,0,0))
    const tyreGeo = new THREE.CylinderGeometry(CAR.wheelRadius, CAR.wheelRadius, CAR.wheelWidth, 28, 1);
    const tyreMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.95 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xc8ccd2, metalness: 0.9, roughness: 0.25 });
    const rimGeo = new THREE.CylinderGeometry(0.23, 0.23, CAR.wheelWidth + 0.01, 24, 1, true);
    const hubGeo = new THREE.CylinderGeometry(0.06, 0.06, CAR.wheelWidth + 0.02, 12);
    const spokeGeo = new THREE.BoxGeometry(0.05, CAR.wheelWidth + 0.015, 0.42);
    const caliperMat = new THREE.MeshStandardMaterial({ color: 0xf2c014, roughness: 0.5 });
    this.wheelMeshes = [];
    for (let i = 0; i < 4; i++) {
      const w = new THREE.Group();
      const tyre = new THREE.Mesh(tyreGeo, tyreMat); tyre.castShadow = true; w.add(tyre);
      w.add(new THREE.Mesh(rimGeo, rimMat));
      w.add(new THREE.Mesh(hubGeo, rimMat));
      for (let s = 0; s < 5; s++) {
        const sp = new THREE.Mesh(spokeGeo, rimMat); sp.rotation.y = s * Math.PI / 5; w.add(sp);
      }
      g.add(w);
      // Calipers don't spin: separate object updated with the wheel's position + steer only
      const cal = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.1, 0.2), caliperMat);
      g.add(cal);
      this.wheelMeshes.push({ w, cal });
    }
  }

  // ------------------------------------------------------------------------
  respawn(trackIndex) { this.placeAt(this.world.spawnAt(trackIndex)); }

  /** Teleport to {x, y, z, heading}, upright and at rest. */
  placeAt(s) {
    const J = this.Jolt;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.heading);
    const p = new J.RVec3(s.x, s.y, s.z), jq = new J.Quat(q.x, q.y, q.z, q.w);
    const bi = this.physics.bodies;
    bi.SetPositionAndRotation(this.bodyID, p, jq, J.EActivation_Activate);
    this.tmpV.Set(0, 0, 0);
    bi.SetLinearAndAngularVelocity(this.bodyID, this.tmpV, this.tmpV);
    this.wheels.forEach(w => w.SetAngularVelocity(0));
    this.controller.GetTransmission().Set(1, 1);
    J.destroy(p); J.destroy(jq);
    this.direction = 1;
  }

  /** World-space state helpers */
  getState() {
    const b = this.body;
    const p = b.GetPosition(), r = b.GetRotation(), v = b.GetLinearVelocity();
    const pos = new THREE.Vector3(p.GetX(), p.GetY(), p.GetZ());
    const quat = new THREE.Quaternion(r.GetX(), r.GetY(), r.GetZ(), r.GetW());
    const vel = new THREE.Vector3(v.GetX(), v.GetY(), v.GetZ());
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
    return { pos, quat, vel, fwd, up, forwardSpeed: vel.dot(fwd), speed: vel.length() };
  }

  // ------------------------------------------------------------------------
  /** Called before every physics sub-step (120 Hz). */
  preStep(dt) {
    const J = this.Jolt, C = CAR, bi = this.physics.bodies;
    const st = this.getState();
    const inp = this.input;
    const v = st.forwardSpeed;

    // ---- Surface under each wheel (asphalt vs grass) ----
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      if (w.HasContact()) {
        const cp = w.GetContactPosition();
        const sf = this.world.surfaceAt(cp.GetX(), cp.GetY(), cp.GetZ());
        this.surface[i] = sf.dirt; this.grip[i] = sf.grip; this.drag[i] = sf.drag;
      }
    }

    // ---- Driver: throttle/brake/reverse logic ----
    let forward = 0, brake = 0;
    if (inp.throttle > 0 && inp.brake === 0) {
      if (this.direction < 0 && v < -0.8) { brake = 1; } // still rolling backwards: brake first
      else { this.direction = 1; forward = inp.throttle; }
      this.reverseHold = 0;
    } else if (inp.brake > 0) {
      if (this.direction > 0 && v > 0.8) { brake = inp.brake; this.reverseHold = 0; }
      else {
        this.reverseHold += dt;
        if (this.reverseHold > 0.25 || this.direction < 0) { this.direction = -1; forward = -inp.brake; }
        else brake = inp.brake;
      }
      if (inp.throttle > 0) { brake = Math.max(brake, inp.brake); } // left-foot braking
    } else {
      this.reverseHold = 0;
    }

    // ---- Driver assists (computed from wheel surface speed vs ground speed) ----
    const r = C.wheelRadius;
    const ref = Math.max(Math.abs(v), 5);
    let spin = 0, lock = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      if (!w.HasContact()) continue;
      const ws = w.GetAngularVelocity() * r;            // wheel surface speed
      const rel = (ws - v) * Math.sign(v || 1) / ref;    // >0 spinning, <0 locking
      if (i >= 2) spin = Math.max(spin, rel);
      lock = Math.max(lock, -rel);
    }
    this.dbgSpin = spin; this.dbgLock = lock;
    if (this.assists) {
      // Traction control: proportional throttle trim around ~10% slip
      const tcTarget = THREE.MathUtils.clamp(1 - (spin - 0.12) * 3, 0.3, 1);
      this.tc += (tcTarget - this.tc) * Math.min(1, dt * (tcTarget < this.tc ? 15 : 8));
      if (forward > 0) forward *= this.tc;
      // ABS: modulate brake pressure to hold ~12% slip
      const absTarget = Math.abs(v) > 2 ? THREE.MathUtils.clamp(1 - (lock - 0.12) * 4, 0.25, 1) : 1;
      this.abs += (absTarget - this.abs) * Math.min(1, dt * 40);
      brake *= this.abs;
    } else { this.tc = 1; this.abs = 1; }

    // ---- Steering: rate-limited, speed-sensitive (like a real rack + driver) ----
    const speedScale = this.assists ? 1 / (1 + Math.abs(v) / 22) : 1 / (1 + Math.abs(v) / 45);
    const target = THREE.MathUtils.clamp(inp.steer, -1, 1) * Math.max(speedScale, 0.18);
    const rate = 3.2 * dt;
    this.steerSmoothed += THREE.MathUtils.clamp(target - this.steerSmoothed, -rate, rate);

    this.controller.SetDriverInput(forward, this.steerSmoothed, brake, inp.handbrake);
    if (forward !== 0 || brake !== 0 || inp.handbrake || Math.abs(inp.steer) > 0.01) bi.ActivateBody(this.bodyID);

    // ---- Aerodynamics + rolling resistance ----
    const speed = st.speed;
    if (speed > 0.5) {
      const drag = 0.5 * RHO * C.cdA * speed * speed;
      let anyContact = false, offRoad = 0;
      for (let i = 0; i < 4; i++) { if (this.wheels[i].HasContact()) { anyContact = true; offRoad += this.drag[i] / 4; } }
      const roll = anyContact ? C.mass * 9.81 * (C.rollingResistance + offRoad) : 0;
      const f = (drag + roll) / speed;
      this.tmpV.Set(-st.vel.x * f, -st.vel.y * f, -st.vel.z * f);
      bi.AddForce(this.bodyID, this.tmpV, J.EActivation_Activate);

      // Downforce applied at the axles (rear-biased for stability)
      const lift = 0.5 * RHO * C.clA * v * v;
      const down = st.up.clone().multiplyScalar(-lift);
      for (const [z, share] of [[C.frontZ, 0.42], [C.rearZ, 0.58]]) {
        const at = new THREE.Vector3(0, 0, z).applyQuaternion(st.quat).add(st.pos);
        this.tmpV.Set(down.x * share, down.y * share, down.z * share);
        this.tmpR.Set(at.x, at.y, at.z);
        bi.AddForce(this.bodyID, this.tmpV, this.tmpR, J.EActivation_Activate);
      }
    }
  }

  // ------------------------------------------------------------------------
  /** Sync visuals with physics (once per rendered frame). */
  syncVisual() {
    const p = this.body.GetPosition(), r = this.body.GetRotation();
    this.group.position.set(p.GetX(), p.GetY(), p.GetZ());
    this.group.quaternion.set(r.GetX(), r.GetY(), r.GetZ(), r.GetW());

    for (let i = 0; i < 4; i++) {
      const m = this.constraint.GetWheelLocalTransform(i, this.wheelRight, this.wheelUp);
      const t = m.GetTranslation(), q = m.GetQuaternion();
      const { w, cal } = this.wheelMeshes[i];
      w.position.set(t.GetX(), t.GetY(), t.GetZ());
      w.quaternion.set(q.GetX(), q.GetY(), q.GetZ(), q.GetW());
      const steer = this.wheels[i].GetSteerAngle();
      const side = i % 2 === 0 ? 1 : -1;
      cal.position.set(t.GetX() - side * 0.06, t.GetY() + 0.08, t.GetZ() + (i < 2 ? -0.12 : 0.12));
      cal.rotation.set(0, steer, 0);
    }
    const braking = this.controller.GetBrakeInput() > 0 || this.input.handbrake > 0;
    this.tailMat.emissiveIntensity = braking ? 3.5 : 0.6;
  }

  telemetry() {
    const eng = this.controller.GetEngine();
    const tr = this.controller.GetTransmission();
    return {
      rpm: eng.GetCurrentRPM(),
      gear: tr.GetCurrentGear(),
      wheels: this.wheels.map((w, i) => ({
        contact: w.HasContact(),
        lat: w.mLateralSlip,
        long: w.mLongitudinalSlip,
        surface: this.surface[i],
        grip: this.grip[i],
        load: w.HasContact() ? w.GetSuspensionLambda() / this.physics.fixedDt : 0,
        susp: w.GetSuspensionLength(),
        pos: w.HasContact() ? (() => { const c = w.GetContactPosition(); return new THREE.Vector3(c.GetX(), c.GetY(), c.GetZ()); })() : null,
      })),
    };
  }
}
