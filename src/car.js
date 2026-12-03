import * as THREE from 'three';
import { buildRig, updateRig } from './truck.js';
import { buildK5 } from './k5.js';
import { NodeBeamBody } from './deform.js';
import { LAYER_MOVING } from './physics.js';

/**
 * Vehicle parameters. All units SI (kg, m, N, Nm, s). Modelled on a 1978 Chevrolet Blazer K5
 * (V8, 4x4) with a ~15 cm lift and 35" tyres. Geometry matches the 3D model: 2.78 m wheelbase,
 * 1.81 m track.
 */
export const CAR = {
  mass: 2200,
  comOffset: { x: 0, y: -0.54, z: 0.43 },   // CoM ~0.8 m above ground, 55 % on the front axle

  wheelRadius: 0.45,                        // 35" tyres
  wheelWidth: 0.3,
  wheelInertia: 3.4,                        // kg·m² (heavy wheel + tyre)
  frontZ: 1.586, rearZ: -1.198,             // 2.78 m wheelbase (body origin = model origin)
  trackHalf: 0.906,                         // 1.81 m track
  attachY: 0.3,
  suspMin: 0.3, suspMax: 0.66,              // 36 cm of wheel travel (bump stop before the tyre hits the fender)
  springFreqFront: 1.1, springFreqRear: 1.25, // Hz (soft truck springs, stiffer rear for load)
  damping: 0.33,
  antiRollFront: 900, antiRollRear: 700, // N/m (soft: lets you see the body roll)
  maxSteerDeg: 36,

  brakeFront: 3600, brakeRear: 2400, handBrake: 5000, // Nm per wheel

  // All-terrain tyres: a little less peak grip than road tyres, softer fall-off
  longFriction: [[0, 0], [0.04, 0.7], [0.1, 1.05], [0.2, 1.0], [0.5, 0.9], [1, 0.85]],
  latFriction: [[0, 0], [3, 0.65], [7, 0.98], [10, 1.02], [15, 0.96], [30, 0.86], [90, 0.78]],

  engineMaxTorque: 620,                     // 6.2 L V8
  engineMinRPM: 700, engineMaxRPM: 5800,
  torqueCurve: [[0, 0.7], [0.25, 0.92], [0.45, 1.0], [0.7, 0.95], [1, 0.78]],
  engineInertia: 0.4,
  gears: [4.17, 2.34, 1.52, 1.14, 0.87, 0.69],
  reverse: [-3.4],
  finalDrive: 3.73,
  shiftUp: 5200, shiftDown: 2000,
  lsd: 1.4,                                 // limited slip in each axle diff
  frontTorque: 0.45,                        // 4x4 torque split front / rear
  centreLsd: 1.3,                           // limited slip between the axles

  cdA: 1.6,                                 // brick-shaped truck
  clA: 0,
  rollingResistance: 0.016,
};

const RHO = 1.225;

export class Car {
  constructor(scene, physics, world, model) {
    this.scene = scene;
    this.physics = physics;
    this.world = world;
    this.Jolt = physics.Jolt;

    this.mass = CAR.mass;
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
    this.buildVisual(model);
    this.buildContactListener();
    this.respawn(0);
  }

  // ------------------------------------------------------------------------
  buildPhysics() {
    const J = this.Jolt, C = CAR, ph = this.physics;

    // Collision: frame + body + cab boxes; CoM moved down to where the mass really is
    const compound = new J.StaticCompoundShapeSettings();
    const I = J.Quat.prototype.sIdentity();
    compound.AddShape(new J.Vec3(0, 0.29, 0.07), I, new J.BoxShapeSettings(new J.Vec3(1.02, 0.32, 2.38), 0.06), 0);  // lower body + bumpers
    compound.AddShape(new J.Vec3(0, 1.04, -0.65), I, new J.BoxShapeSettings(new J.Vec3(0.96, 0.43, 1.53), 0.06), 0); // cab + hardtop
    compound.AddShape(new J.Vec3(0, 0.78, 1.62), I, new J.BoxShapeSettings(new J.Vec3(1.0, 0.17, 0.75), 0.05), 0);   // hood / fenders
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

    // 4x4: front + rear limited-slip diffs, torque split through a limited-slip centre diff
    cs.mDifferentials.clear();
    for (const [l, r, share] of [[0, 1, C.frontTorque], [2, 3, 1 - C.frontTorque]]) {
      const d = new J.VehicleDifferentialSettings();
      d.mLeftWheel = l; d.mRightWheel = r;
      d.mDifferentialRatio = C.finalDrive;
      d.mLimitedSlipRatio = C.lsd;
      d.mEngineTorqueRatio = share;
      cs.mDifferentials.push_back(d);
    }
    cs.mDifferentialLimitedSlipRatio = C.centreLsd;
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
  buildVisual(model) {
    const g = new THREE.Group();
    this.group = g;
    this.scene.add(g);
    const k5 = buildK5(g, model.gltf, CAR, model.envMap);
    this.wheelMeshes = k5.wheels;
    this.tailMat = k5.tailMat;
    this.rig = buildRig(g, CAR);

    // Node-beam crash lattice around the body; nodes along the frame rails are pinned
    this.deform = new NodeBeamBody({
      min: new THREE.Vector3(-1.15, -0.1, -2.45), max: new THREE.Vector3(1.15, 1.55, 2.6),
      dims: [4, 5, 13],
      fixed: (x, y) => y < 0.0 && Math.abs(x) < 0.5,
    });
    k5.body.forEach(m => this.deform.bind(m));
    this.wheelLocal = [0, 1, 2, 3].map(() => new THREE.Vector3());
    this.wheelOutward = new THREE.Vector3();
  }

  /** Crash detection: Jolt tells us about new contacts on the truck body. */
  buildContactListener() {
    const J = this.Jolt;
    const L = new J.ContactListenerJS();
    this.impacts = [];
    const myIndex = this.bodyID.GetIndexAndSequenceNumber();
    const pointVel = (b, p) => {
      const v = b.GetLinearVelocity(), w = b.GetAngularVelocity(), c = b.GetCenterOfMassPosition();
      const rx = p.x - c.GetX(), ry = p.y - c.GetY(), rz = p.z - c.GetZ();
      const wx = w.GetX(), wy = w.GetY(), wz = w.GetZ();
      return new THREE.Vector3(v.GetX() + wy * rz - wz * ry, v.GetY() + wz * rx - wx * rz, v.GetZ() + wx * ry - wy * rx);
    };
    L.OnContactValidate = () => J.ValidateResult_AcceptAllContactsForThisBodyPair;
    L.OnContactPersisted = () => {};
    L.OnContactRemoved = () => {};
    L.OnContactAdded = (b1p, b2p, manp) => {
      const b1 = J.wrapPointer(b1p, J.Body), b2 = J.wrapPointer(b2p, J.Body);
      const id1 = b1.GetID().GetIndexAndSequenceNumber(), id2 = b2.GetID().GetIndexAndSequenceNumber();
      if (id1 !== myIndex && id2 !== myIndex) return;
      const me = id1 === myIndex ? b1 : b2, other = me === b1 ? b2 : b1;
      const man = J.wrapPointer(manp, J.ContactManifold);
      const cp = man.GetWorldSpaceContactPointOn1(0);
      const p = new THREE.Vector3(cp.GetX(), cp.GetY(), cp.GetZ());
      const nn = man.mWorldSpaceNormal;
      const n = new THREE.Vector3(nn.GetX(), nn.GetY(), nn.GetZ());
      if (me === b2) n.negate(); // n now points from the truck towards the other body
      const closing = pointVel(me, p).sub(pointVel(other, p)).dot(n);
      // Light objects barely dent a 2.2 t truck: scale by the mass ratio
      let k = 1;
      if (!other.IsStatic()) {
        const im = other.GetMotionProperties().GetInverseMass();
        const mo = im > 0 ? 1 / im : 1e6;
        k = Math.min(1, 2 * mo / (mo + CAR.mass));
      }
      const speed = closing * k;
      if (speed > 3) this.impacts.push({ p, n, speed });
    };
    this.physics.system.SetContactListener(L);
    this.contactListener = L;
  }

  processImpacts() {
    if (!this.impacts.length) return;
    const p = this.body.GetPosition(), r = this.body.GetRotation();
    const inv = new THREE.Quaternion(r.GetX(), r.GetY(), r.GetZ(), r.GetW()).invert();
    const origin = new THREE.Vector3(p.GetX(), p.GetY(), p.GetZ());
    // Merge impacts from the same frame: keep the strongest few
    this.impacts.sort((x, y) => y.speed - x.speed);
    for (const im of this.impacts.slice(0, 2)) {
      const lp = im.p.clone().sub(origin).applyQuaternion(inv);
      const dir = im.n.clone().negate().applyQuaternion(inv); // push into the body
      this.deform.impact(lp, dir, im.speed - 2.5);
      this.lastImpact = im.speed;
    }
    this.impacts.length = 0;
  }

  repair() { this.deform.reset(); }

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
    // With assists on, limit the steering angle so the demanded cornering stays below ~0.8 g
    // (a tall truck tips before its tyres let go). Assists off: raw steering, you can roll it.
    const maxSteer = THREE.MathUtils.degToRad(C.maxSteerDeg);
    const v2 = Math.max(v * v, 1);
    const speedScale = this.assists
      ? Math.min(1, Math.atan((C.frontZ - C.rearZ) * 0.8 * 9.81 / v2) / maxSteer)
      : 1 / (1 + Math.abs(v) / 45);
    const target = THREE.MathUtils.clamp(inp.steer, -1, 1) * (this.assists ? speedScale : Math.max(speedScale, 0.18));
    const rate = 4.5 * dt;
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
  syncVisual(dt = 1 / 60) {
    this.processImpacts();
    this.deform.update(dt);
    const p = this.body.GetPosition(), r = this.body.GetRotation();
    this.group.position.set(p.GetX(), p.GetY(), p.GetZ());
    this.group.quaternion.set(r.GetX(), r.GetY(), r.GetZ(), r.GetW());

    for (let i = 0; i < 4; i++) {
      const m = this.constraint.GetWheelLocalTransform(i, this.wheelRight, this.wheelUp);
      const t = m.GetTranslation(), q = m.GetQuaternion();
      const w = this.wheelMeshes[i];
      w.position.set(t.GetX(), t.GetY(), t.GetZ());
      w.quaternion.set(q.GetX(), q.GetY(), q.GetZ(), q.GetW());
      // the rim's outer face must point away from the body
      const out = this.wheelOutward.set(0, 1, 0).applyQuaternion(w.quaternion).x * Math.sign(w.position.x);
      w.userData.setOutward(out >= 0 ? w.userData.outward : -w.userData.outward);
      this.wheelLocal[i].copy(w.position);
    }
    updateRig(this.rig, this.wheelLocal, this.wheels[0].GetSteerAngle(), CAR);
    const braking = this.controller.GetBrakeInput() > 0 || this.input.handbrake > 0;
    this.tailMat.emissiveIntensity = braking ? 5 : 0.8;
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
