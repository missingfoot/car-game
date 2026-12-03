import initJolt from 'jolt-physics/wasm-compat';

export const LAYER_STATIC = 0;
export const LAYER_MOVING = 1;

/**
 * Thin wrapper around a Jolt PhysicsSystem.
 * Physics runs at a fixed 120 Hz which keeps tyre / suspension behaviour stable.
 */
export class Physics {
  static async create() {
    const Jolt = await initJolt();
    return new Physics(Jolt);
  }

  constructor(Jolt) {
    this.Jolt = Jolt;
    const settings = new Jolt.JoltSettings();
    settings.mMaxWorkerThreads = 1;

    const objectFilter = new Jolt.ObjectLayerPairFilterTable(2);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);

    const bpStatic = new Jolt.BroadPhaseLayer(0);
    const bpMoving = new Jolt.BroadPhaseLayer(1);
    const bpInterface = new Jolt.BroadPhaseLayerInterfaceTable(2, 2);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_STATIC, bpStatic);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, bpMoving);

    settings.mObjectLayerPairFilter = objectFilter;
    settings.mBroadPhaseLayerInterface = bpInterface;
    settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(
      settings.mBroadPhaseLayerInterface, 2, settings.mObjectLayerPairFilter, 2);

    this.jolt = new Jolt.JoltInterface(settings);
    Jolt.destroy(settings);

    this.system = this.jolt.GetPhysicsSystem();
    this.bodies = this.system.GetBodyInterface();

    const ps = this.system.GetPhysicsSettings();
    ps.mNumVelocitySteps = 12;
    ps.mNumPositionSteps = 3;
    this.system.SetPhysicsSettings(ps);

    this.fixedDt = 1 / 120;
    this.acc = 0;
    this.tmpV = new Jolt.Vec3();
    this.tmpR = new Jolt.RVec3();
    this.tmpQ = new Jolt.Quat();
    this.dynamic = []; // { body, mesh }
  }

  vec(x, y, z) { return new this.Jolt.Vec3(x, y, z); }

  addBody(shapeSettings, pos, quat, motion, layer, opts = {}) {
    const J = this.Jolt;
    const p = new J.RVec3(pos.x, pos.y, pos.z);
    const q = quat ? new J.Quat(quat.x, quat.y, quat.z, quat.w) : J.Quat.prototype.sIdentity();
    const shape = shapeSettings.Create().Get();
    const bcs = new J.BodyCreationSettings(shape, p, q, motion, layer);
    if (opts.friction !== undefined) bcs.mFriction = opts.friction;
    if (opts.restitution !== undefined) bcs.mRestitution = opts.restitution;
    if (opts.mass !== undefined) {
      bcs.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
      bcs.mMassPropertiesOverride.mMass = opts.mass;
    }
    if (opts.linearDamping !== undefined) bcs.mLinearDamping = opts.linearDamping;
    if (opts.angularDamping !== undefined) bcs.mAngularDamping = opts.angularDamping;
    if (opts.ccd) bcs.mMotionQuality = J.EMotionQuality_LinearCast;
    const body = this.bodies.CreateBody(bcs);
    this.bodies.AddBody(body.GetID(), motion === J.EMotionType_Static ? J.EActivation_DontActivate : J.EActivation_Activate);
    J.destroy(bcs); J.destroy(p);
    if (quat) J.destroy(q);
    return body;
  }

  /** Step with a fixed timestep. `preStep(dt)` runs before every sub-step (for forces / inputs). */
  update(frameDt, preStep) {
    this.acc += Math.min(frameDt, 0.1);
    let steps = 0;
    while (this.acc >= this.fixedDt && steps < 10) {
      preStep(this.fixedDt);
      this.jolt.Step(this.fixedDt, 1);
      this.acc -= this.fixedDt;
      steps++;
    }
    if (steps === 10) this.acc = 0;
  }

  syncDynamic() {
    for (const d of this.dynamic) {
      const p = d.body.GetPosition();
      const q = d.body.GetRotation();
      d.mesh.position.set(p.GetX(), p.GetY(), p.GetZ());
      d.mesh.quaternion.set(q.GetX(), q.GetY(), q.GetZ(), q.GetW());
    }
  }
}
