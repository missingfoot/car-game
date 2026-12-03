# Gyro Drift

A portrait-mode phone driving game. **Three.js** draws it and **Jolt Physics** (WebAssembly) simulates it.
Tilt the phone to steer. Very small movements are enough: by default 6° of roll gives full lock
(adjust with "Tilt for full lock" in the menu). Use the on-screen pedals for gas, brake/reverse and
handbrake. It's a driving sandbox, not a racing game: one flat grid test world full of things to drive on.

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

## The test world

A flat 1.2 km grid (lines every 1 m, 10 m and 100 m). The ☰ menu has a teleport button for each zone:

- **Stairs**: 10, 18, 25 and 35 cm steps (the K5 climbs up to 25 cm; the 35 cm flight usually beaches it. With assists on, TC can bog it down on the big ones)
- **Rock garden**: 240 half-buried rocks that get bigger the further in you go, ten boulders, and loose rocks you can push around
- **Jump park**: a 16 m gap jump (65–80 km/h), a tabletop, a 21° big kicker, a two-wheel ramp
  (30–50 km/h) and a platform with 28° loading ramps
- **Kicker ramps** (8°, 14°, 20°, 28°) and **hills** (10%, 25%, 40% and 60% grades)
- a helical **vertical loop** (R 12 m). Line up on the angled approach lane and hit it at 110+ km/h
- a 600 m **drag strip**, **slalom**, R 30 m **skidpad** and a 30° **banked oval**
- **speed bumps**, **washboard**, **curbs** and a 15° **side slope**
- **ice** and **dirt** patches, and a **crash zone** (box wall, barrels, 900 kg blocks)

RESET puts the truck back on its wheels where it is and repairs the body.

The **DATA** overlay shows each tyre's slip (colour) and load (bars), a g-g plot, lateral and
longitudinal g, rear slip angle, TC/ABS activity and the 0–100 time.

## The physics

The truck is a Jolt `VehicleConstraint` with a `WheeledVehicleController`, stepped at a fixed **120 Hz**.
All the numbers are in `CAR` at the top of `src/car.js`, in SI units, and are meant to be tweaked.

| System | Model |
|---|---|
| Body | 2200 kg 1978 Blazer K5 with a ~15 cm lift on 35" tyres. 2.78 m wheelbase, 1.81 m track (from the 3D model). Centre of mass ~0.8 m up, 55 % on the front axle. Inertia comes from the collision shape. |
| Suspension | Soft, long-travel springs, 1.1/1.25 Hz front/rear, 36 cm travel, light anti-roll bars, so you can see body roll (~3° in a hard turn) and the wheels articulate over rocks. The visible rig (solid axles front and rear on leaf springs, coilover shocks, tie rod, driveshafts) follows the real wheel positions every frame. |
| Tyres | Slip-based curves (longitudinal vs slip ratio, lateral vs slip angle) with a peak and fall-off, similar in shape to Pacejka. Wheel inertia is modelled, so wheels spin up and lock. |
| Engine | 620 Nm V8-style torque curve, 700–5800 rpm, engine inertia. |
| Drivetrain | 6-speed auto, 3.73 final drive, **4WD** (45/55 split) with limited-slip centre, front and rear diffs. |
| Brakes | Per-axle brake torque (front biased), plus a rear handbrake. |
| Aero | Quadratic drag (CdA 1.6), rolling resistance. |
| Surfaces | Each zone sets per-wheel grip and rolling drag (tarmac, dirt, ice) through Jolt's friction callback. |
| Assists (optional) | ABS and traction control work on wheel slip, plus g-limited steering so the truck won't flip at speed. Turn them off in the menu for raw handling. |

## Crash deformation (nodes and beams, BeamNG-lite)

BeamNG simulates the whole vehicle, chassis, suspension and tyres included, as thousands of nodes
and beams at around 2 kHz. That can't run on a phone inside Jolt: Jolt's soft bodies can't be a vehicle
chassis or drive on wheels. So this is a hybrid (`src/deform.js`):

- **Driving** stays on Jolt's rigid vehicle, so handling stays stable and accurate.
- **The body** (all of the 3D model except the wheels) is skinned to a 4×5×13 lattice of nodes (260 nodes) joined by about 2,700 beams
  (edges, diagonals and longer bending beams). The nodes along the frame rails are pinned to the chassis.
- Beams are **elasto-plastic**: past 1.5% strain their rest length flows, so dents stay.
- A Jolt contact listener measures every hit (closing speed, contact point, normal, and the other body's mass).
  Hard hits push a rounded "punch" into the lattice by a depth that grows with impact energy (~v²),
  and the truss is solved around it, so the metal crumples and spreads realistically.
  About 36 km/h makes a small dent, 50 km/h crushes the nose about 30 cm, and 70 km/h folds it.
- The DATA overlay shows a damage %. RESET repairs it.

What it doesn't do yet: deformation doesn't change the collision shape or the handling (a bent
axle, broken steering), and parts don't detach. The next steps toward BeamNG would be breakable parts
(hood, doors, bumpers on Jolt constraints that snap past a force) and damage that feeds back into the
suspension geometry.

## Code map

- `src/physics.js`: Jolt world setup and fixed-step loop
- `src/car.js`: vehicle setup, driver logic, assists, aero, crash detection
- `src/k5.js`: loads the K5 model, strips its static underbody, splits out the wheels, sets up materials and reflections
- `src/truck.js`: the animated suspension rig
- `src/deform.js`: node-beam crash deformation
- `src/gridmap.js`: the test world (all zones, the loop and banked-oval meshes, rocks, stairs, jumps)
- `src/telemetry.js`: DATA overlay
- `src/input.js`: gyro steering (roll angle from sensor-fused device orientation, with the accelerometer as fallback), touch pedals, keyboard
- `src/effects.js`: skid marks and tyre smoke
- `src/audio.js`: synthesized engine and tyre squeal (WebAudio)

## Credits

Truck model: ["1978 Chevrolet Blazer K5 Cheyenne"](https://sketchfab.com/3d-models/1978-chevrolet-blazer-k5-cheyenne-419524234c7043679abbb9bf6eb0f869)
by [Ddiaz Design](https://sketchfab.com/ddiaz-design), licensed under
[CC BY-NC-SA 4.0](http://creativecommons.org/licenses/by-nc-sa/4.0/). It's modified here: the underbody
is replaced by an animated rig, the wheels are rescaled and the materials are adjusted. Because of
that licence, the model (and this game while it includes it) can't be used commercially.
