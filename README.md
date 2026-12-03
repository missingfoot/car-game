# Gyro Drift

A portrait-mode phone driving game. **Three.js** draws it and **Jolt Physics** (WebAssembly) simulates it.
Tilt the phone to steer. Use the on-screen pedals for gas, brake/reverse and handbrake.

## Run it

```bash
npm install
npm run dev          # http://<your-ip>:5173 (desktop, Android)
npm run dev:https    # https://<your-ip>:5173 (needed for gyro on iPhone)
npm run build        # static build in dist/ (host anywhere; HTTPS needed for iOS motion sensors)
```

On iPhone, open the HTTPS URL and accept the self-signed certificate warning. Tap **DRIVE** and
allow motion access. Hold the phone the way you want to drive when you tap DRIVE, because that
position becomes the centre (you can re-centre from the ☰ menu).

Camera: drag the 3D view to orbit around the car, pinch to zoom (mouse drag / wheel on desktop).
It swings back behind the car shortly after you let go.

Desktop controls: arrows/WASD, Space = handbrake, R = reset, C = camera.

## Maps

Pick a map in the ☰ menu (or open with `?map=grid`).

- **Circuit**: a closed track through hills, with a lap timer and an infield plaza (ramps, box wall, cones).
- **Grid map (test area)**: a flat 1.2 km grid (1 m / 10 m / 100 m lines) for testing handling.
  The menu has teleport buttons for each zone:
  - 600 m drag strip with 100 m boards, and a 0–100 timer in the DATA overlay
  - slalom (18 m cone spacing) and an R 30 m skidpad
  - a helical vertical loop (R 12 m). Line up on the angled approach lane and hit it at 110+ km/h
  - kicker ramps (8°, 14°, 20°, 28°) and hills (10%, 25%, 40% and 60% grades)
  - speed bumps, washboard, 10/20/30 cm curbs and a 15° side slope
  - ice (grip 0.18) and dirt (grip 0.62) patches
  - a crash zone with a box wall, barrels and 900 kg concrete blocks
  - a 30° banked oval
  - RESET on this map puts the car back on its wheels where it is

The **DATA** overlay shows each tyre's slip (colour) and load (bars), a g-g plot, lateral and
longitudinal g, rear slip angle, TC/ABS activity and the 0–100 time.

## The physics

The car is a Jolt `VehicleConstraint` with a `WheeledVehicleController`, stepped at a fixed **120 Hz**.
All the numbers are in `CAR` at the top of `src/car.js`, in SI units, and are meant to be tweaked.

| System | Model |
|---|---|
| Body | 1350 kg rigid body (tub + cabin). Centre of mass is low and slightly forward (~53/47 split). Inertia comes from the shape. |
| Suspension | Spring-damper per wheel: 1.75/1.9 Hz front/rear, 0.42 damping ratio, 28 cm travel. Front and rear anti-roll bars. |
| Tyres | Slip-based curves (longitudinal vs slip ratio, lateral vs slip angle) with a peak and fall-off, similar in shape to Pacejka. Wheel inertia is modelled, so wheels spin up and lock. |
| Engine | 410 Nm torque curve, 900–7300 rpm, engine inertia and friction. |
| Drivetrain | Clutch, 6-speed auto box with shift time and latency, 3.73 final drive, rear-wheel drive through a limited-slip diff. |
| Brakes | Per-axle brake torque (front biased), plus a rear handbrake. |
| Aero | Quadratic drag (CdA 0.68), downforce at the axles (rear biased), rolling resistance. |
| Surfaces | Tarmac vs grass: grip drops ~40% on grass and rolling drag goes up. This uses Jolt's per-wheel friction callback. |
| Assists (optional) | ABS and traction control work on wheel slip, plus speed-sensitive steering. Turn them off in the menu for raw handling. |

Reference numbers from the automated test: 0–100 km/h in **~5.9 s** with assists off and ~6.5 s with
TC on. On full throttle in 1st gear with assists off, you get wheelspin.

## Code map

- `src/physics.js`: Jolt world setup and fixed-step loop
- `src/car.js`: vehicle setup, driver logic, assists, aero, visual model
- `src/gridmap.js`: grid map test area (height-field-free, meshes for the loop and the banked oval)
- `src/telemetry.js`: DATA overlay
- `src/world.js`: procedural terrain (Jolt height field), circuit, plaza with ramps, trees, cones, boxes
- `src/input.js`: gyro steering (roll angle from the gravity vector), touch pedals, keyboard
- `src/effects.js`: skid marks and tyre smoke
- `src/audio.js`: synthesized engine and tyre squeal (WebAudio)
