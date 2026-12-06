# Experiment 004 Cycling Game — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `/experiment-004`, a Zwift-style indoor cycling game. You ride a random road through the
procedural world on a Bluetooth trainer, and the finished ride uploads to Strava through a locked-down
Worker.

**Architecture:**
- The route is generated on the main thread from the plain terrain, then passed to `createTerrain`
  (main thread and chunk workers), which carves a graded corridor into the ground and keeps plants off it.
- `createWorld` gains a `ride` hook that replaces the walking controls and places the camera.
- Pure logic (physics, Bluetooth parsing and encoding, GPX, ride summary, Worker crypto and flow) lives
  in small modules tested with `node --test`.
- A Cloudflare Worker script, run only for `/api/*`, handles Strava.

**Tech Stack:** Astro 7 (static), three.js 0.187, Web Bluetooth, Cloudflare Workers with static assets,
Web Crypto AES-GCM, `node --test` with built-in type stripping (Node 22.23).

**Spec:** `docs/superpowers/specs/2026-12-06-cycling-game-design.md`

## Global Constraints

- Static Astro build; the only server code is `worker/index.ts`, serving `/api/strava/*` only.
- Never commit unless Andrew says "push to main". The skill's commit steps become "no commit".
- No secrets, emails or employer details in the repo. Strava secrets come from Worker env vars:
  `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_ATHLETE_ID`, `SESSION_KEY`.
- Tested modules use only erasable TypeScript (no `enum`) and type-only imports, so Node can run them.
- Verify with `npx astro build`, `node --test`, and the browser pane at localhost:4321. `tsc` isn't installed.
- Experiment 003 must look and behave exactly as before. The road only exists when a route is passed.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Bluetooth unavailable** (Safari, iOS, or Bluetooth off): the pairing screen explains this, and
   riding with the keyboard still works.
2. **A device drops mid-ride:** the ride continues. The power reading shows 0 and "reconnecting", the
   page retries, and recording never stops.
3. **Zero speed or zero power on a climb:** the physics never produces NaN or negative speed. The rider
   stops and pedals again.
4. **A Strava account other than `STRAVA_ATHLETE_ID` signs in:** the Worker deauthorises it and returns
   403. No cookie is set.
5. **The tab closes mid-ride:** the ride is restored from local storage on the next visit and offered
   for upload.

---

### Task 1: Ride maths — physics, ride summary, GPX

**Files:**
- Create `src/lib/ride/physics.ts`
- Create `src/lib/ride/ridefile.ts`
- Test `tests/ride.test.ts`

**Produces:**
- `stepSpeed(v: number, power: number, grade: number, opts: { mass: number; cda: number; crr?: number; rho?: number }, dt: number): number`
  - Uses Crr 0.004, ρ 1.2, η 0.976, rotating inertia +1 kg, and drive force `P·η / max(v, 1)`.
  - The result is clamped to 0 or more.
- `interface RideSample { t: number; x: number; z: number; y: number; dist: number; speed: number; power: number; cadence: number; hr: number }`
  - `t` is in seconds since the start.
- `worldToLatLon(x, z): [lat, lon]`
  - Origin −30.0, −125.0; −z is north.
- `toGpx(samples: RideSample[], meta: { name: string; start: Date }): string`
  - GPX 1.1 with `<type>VirtualRide</type>`.
  - Garmin TrackPointExtension `hr` and `cad`, plus `<power>`.
- `summarize(samples): { time, distance, climb, avgPower, normPower, maxPower, avgHr, maxHr, avgCadence, kj, kcal }`
  - `normPower` uses a 30 s rolling average to the 4th power.
  - `kcal` is roughly `kj`.

Tests:
- `stepSpeed` from 0 at 250 W on 0% with a 83 kg system reaches about 10.5 m/s steady.
- At 0 W on 5% it slows to 0 and stays at 0, never NaN.
- At 0 W on −6% it speeds up.
- `toGpx` output contains `<power>250</power>` and `<gpxtpx:hr>140</gpxtpx:hr>`, and parses with the
  lat for z = −1000 being greater than −30.
- `summarize` of 60 samples at a constant 200 W gives an average and NP of 200, and kJ of 12.

### Task 2: Bluetooth parsing and encoding

**Files:**
- Create `src/lib/ride/ble-codec.ts`
- Test `tests/ble.test.ts`

**Produces:**
- `parseHeartRate(dv)`: returns `{ bpm }`.
- `parseCyclingPower(dv)`: returns `{ power, crank?: { revs, time } }`.
- `parseCsc(dv)`: returns `{ crank?: { revs, time } }`.
- `parseIndoorBikeData(dv)`: returns `{ speed?, cadence?, power?, hr? }`, with speed in km/h.
- `cadenceFrom(prev, cur)`: rpm from crank revolutions. Handles uint16 rollover; time is in 1/1024 s.
  Returns `null` when no time has passed.
- `encodeSimulation(gradePct, windMs = 0, crr = 0.004, cw = 0.51)`: a `Uint8Array`.
  - Op `0x11`, then wind as sint16 in 0.001 m/s.
  - Grade as sint16 in 0.01%.
  - Crr as uint8 in 0.0001.
  - Cw as uint8 in 0.01.
- `FTMS = { service: 0x1826, bikeData: 0x2ad2, control: 0x2ad9 }`, plus the CP, CSC and HR UUIDs.

Tests use byte arrays built by hand from the GATT specifications:
- HR in uint8 and uint16 forms.
- CP with crank data.
- FTMS flags `0x0244`: speed, cadence and power present.
- `encodeSimulation(5.25)` gives `[0x11, 0, 0, 0x0d, 0x02, 40, 51]`.
- `cadenceFrom` across a rollover.

### Task 3: Route generation and road field

**Files:**
- Create `src/lib/ride/route.ts`
- Modify `src/lib/world/terrain.ts`: optional `road` parameter and `Sample.road`.
- Modify `src/lib/world/generate.ts`: skip plants and cover where `road > 0.02`; road colours on the
  ground and minimap.
- Modify `src/lib/world/chunk-worker.ts`: `init` carries `road`.

**Produces:**
- `interface RouteData { spacing: number; xs: Float32Array; zs: Float32Array; ys: Float32Array; length: number }`
- `generateRoute(terrain: Terrain, seed: number, start: {x, z}, lengthM: number): RouteData`
  - 10 m spacing.
  - Every 30 m, picks among 7 headings within ±0.3 rad.
  - Scores by grade over an 80 m lookahead, water (×1000), and nearness to the route more than
    3 km back (within 60 m).
  - A slow simplex "wander" target heading.
  - Then smooths XZ, resamples, smooths the elevation (200 m moving average, 3 passes), and limits
    grades to ±12% with forward and backward passes, keeping y ≥ 1.5.
- `createRoadField(route): { query(x, z, out: RoadHit): boolean; at(dist, out: RoutePoint): RoutePoint }`
  - `RoadHit = { dist, offset, y }`.
  - `RoutePoint = { x, z, y, heading, grade, curvature }`.
  - Lookup uses a 32 m grid of segments, padded by the 24 m corridor.
- `createTerrain(seed, road?: RouteData)`:
  - Inside |offset| < 5.5 m, height becomes `y − 0.18`.
  - Blends back to the natural ground over 18 m.
  - Water is cleared where the fill is above it.
  - `Sample.road = 1 − smoothstep(4.5, 9, |offset|)`.

Tests in `tests/route.test.ts`:
- `generateRoute` against a fake terrain (a sine-hill heightfield) gives a length within 1% of the
  request.
- No grade beyond 12.5%.
- Consecutive node spacing is 10 ± 0.5 m.
- `query` at a node returns offset ≈ 0, and at 3 m to the side returns |offset| ≈ 3.
- Far away it returns `false`.

### Task 4: Road mesh, ride hook in the world

**Files:**
- Create `src/lib/ride/road-mesh.ts`
- Modify `src/lib/world/world.ts`

**Produces:**
- `WorldOptions.ride?: { route: RouteData; update(dt: number, ctx: { scene: THREE.Scene; camera: THREE.PerspectiveCamera; terrain: Terrain; elapsed: number }): void }`
  - With `ride` set, `movePlayer` is skipped, the world keys are ignored, and `player.x`, `z`, `y` and
    `yaw` follow the camera for streaming.
- `World.capture(): Promise<Blob>`: a JPEG taken right after the next render.
- `createRoadMesh(scene, route): { update(dist: number): void; dispose(): void }`
  - 500 m mesh segments kept from 300 m behind to 2 km ahead.
  - 7 m asphalt with an edge line and a dashed centre line, from a canvas texture.
  - Gravel in desert and tundra, chosen by biome at the segment.
  - Receives shadows; polygon offset.

Verify in the browser: Experiment 003 is unchanged. On 004 the road sits on the ground with no gaps or
z-fighting near the rider.

### Task 5: Random cyclist and bike

**Files:**
- Create `src/lib/ride/cyclist.ts`

**Produces:**
- `createCyclist(seed: number): { group: THREE.Group; look: CyclistLook; update(dt, cadence, speed, grade, lean): void; dispose(): void }`
- `CyclistLook`: a JSON-serialisable description of the random choices.
  - Pattern: stripes, hoops, panels, chevrons, fade or sash.
  - Palette, skin tone, helmet, frame style, frame colour, wheels (shallow, deep or disc), tape and
    saddle.

Details:
- Cranks turn at the cadence.
- Legs use 2-bone IK to the pedals.
- The rider stands when grade > 8% and power is high, and tucks when grade < −4% and speed > 14 m/s.
- Wheels spin with speed.

Verify in the browser: re-roll 5 times and every rider looks plausible from the chase camera.

### Task 6: Bluetooth devices

**Files:**
- Create `src/lib/ride/sensors.ts`

**Produces:**
- `createSensors(): Sensors`, where `Sensors` provides:
  - `supported: boolean`
  - `pair(kind: "trainer" | "power" | "hr" | "cadence"): Promise<void>`
  - `state(kind): "none" | "connecting" | "connected" | "reconnecting"`
  - `name(kind)`
  - `read(): { power: number | null; cadence: number | null; hr: number | null }`, using the chosen
    sources and treating stale data (> 3 s) as null.
  - `setSource(metric: "power" | "cadence", kind)`
  - `setGrade(gradePct: number)`: throttled to 2 Hz, only when the change is ≥ 0.1%, scaled by difficulty.
  - `difficulty`
  - `onChange(cb)`
- Behaviour:
  - FTMS control point: request control, then start, then simulation, with indications on.
  - On disconnect, reconnect with backoff (1, 2, 4, … 30 s).

### Task 7: Page, HUD, recording, summary

**Files:**
- Create `src/pages/experiment-004.astro`
- Create `src/lib/ride/session.ts`
- Modify `src/pages/index.astro`: link to the new page.

**Produces:**
- `createRide(opts): RideSession`
  - Handles physics, the position on the route, the chase, close and first-person cameras, 1 Hz
    recording, screenshots (auto on a new biome and at summits after a ≥ 30 m climb, max 12, plus manual),
    and pause.
  - Saves the ride in progress to `localStorage["ride-004"]` every 30 s.
- Page screens: pairing, riding HUD and summary, as listed in the spec.
- Keyboard: ↑ and ↓ change virtual power by ±10 W, ← and → change lane, 1–3 change camera, P pauses,
  K takes a screenshot.

### Task 8: Strava Worker

**Files:**
- Create `worker/index.ts`
- Create `worker/strava.ts`
- Modify `wrangler.jsonc`:
  - `main: "worker/index.ts"`
  - `assets.binding: "ASSETS"`
  - `assets.run_worker_first: ["/api/*"]`
- Modify `.gitignore`: add `.dev.vars`.
- Test `tests/strava.test.ts`

**Produces:** the endpoints from the spec.
- **Session cookie:** `strava_session`.
  - AES-GCM using the SHA-256 of `SESSION_KEY`.
  - `HttpOnly; Secure; SameSite=Strict; Path=/api/strava; Max-Age=15552000`.
- **State cookie:** `strava_state`, with `SameSite=Lax; Max-Age=600`.
- **Every POST:** requires `Origin` to equal the request origin.

Tests mock `fetch`:
- An athlete mismatch leads to a deauthorize call and a 403, with no `Set-Cookie`.
- A matching athlete leads to a 302 with an encrypted cookie that doesn't contain the token in plain text.
- An upload with an expired token refreshes, then uploads, then re-sets the cookie.
- A POST from a foreign `Origin` gets a 403.
- A callback whose `state` doesn't match gets a 400.

### Task 9: Verify

- `node --test tests/` passes.
- `npx astro build` passes.
- Browser pane, Experiment 004:
  - Ride 2 minutes with the keyboard.
  - The HUD updates.
  - The summary shows charts and a GPX download.
  - No console errors.
- Experiment 003 looks unchanged.
