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

- **Stairs**: 10, 18 and 25 cm steps, plus 35 cm steps the car beaches on. Turn driver assists off for
  the bigger stairs, because traction control cuts power when the wheels scrabble on the edges.
- **Rock garden**: 240 half-buried rocks that get bigger the further in you go, ten boulders, and loose rocks you can push around
- **Jump park**: a 16 m gap jump (65–80 km/h), a tabletop, a 21° big kicker, a two-wheel ramp
  (30–50 km/h) and a platform with 28° loading ramps
- **Kicker ramps** (8°, 14°, 20°, 28°) and **hills** (10%, 25%, 40% and 60% grades)
- a helical **vertical loop** (R 12 m). Line up on the angled approach lane and hit it at 110+ km/h
- a 600 m **drag strip**, **slalom**, R 30 m **skidpad** and a 30° **banked oval**
- **speed bumps**, **washboard**, **curbs** and a 15° **side slope**
- **ice** and **dirt** patches, and a **crash zone** (box wall, barrels, 900 kg blocks)

RESET puts the car back on its wheels where it is.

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
| Surfaces | Each zone sets per-wheel grip and rolling drag (tarmac, dirt, ice) through Jolt's friction callback. |
| Assists (optional) | ABS and traction control work on wheel slip, plus speed-sensitive steering. Turn them off in the menu for raw handling. |

Reference numbers from the automated test: 0–100 km/h in **~5.9 s** with assists off and ~6.5 s with
TC on. On full throttle in 1st gear with assists off, you get wheelspin.

## Code map

- `src/physics.js`: Jolt world setup and fixed-step loop
- `src/car.js`: vehicle setup, driver logic, assists, aero, visual model
- `src/gridmap.js`: the test world (all zones, the loop and banked-oval meshes, rocks, stairs, jumps)
- `src/telemetry.js`: DATA overlay
- `src/input.js`: gyro steering (roll angle from sensor-fused device orientation, with the accelerometer as fallback), touch pedals, keyboard
- `src/effects.js`: skid marks and tyre smoke
- `src/audio.js`: synthesized engine and tyre squeal (WebAudio)
