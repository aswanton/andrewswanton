# Experiment 004: indoor cycling game — design

## Intent

Turn the procedural 3D world (Experiment 003) into an indoor cycling game in the spirit of Zwift and Rouvy,
for Andrew's own training rides. Ride a randomly generated road through the world on a Bluetooth smart
trainer, feel the hills through the trainer's resistance, track power, cadence and heart rate, and push
the finished ride to Strava like Zwift does.

It is for one person for now. Visitors can load the page and look around, but only Andrew can upload.

## Goals

- A new page, `/experiment-004`, built on the existing world engine. Experiment 003 is left as it is.
- A random road, new each ride, that runs through the world's biomes. The rider is locked to the road.
- A randomly generated rider and bike: kit design and colours, helmet, skin tone, frame, wheels.
  Re-rollable before the ride.
- A pairing screen before the ride: smart trainer, power meter, heart-rate strap, cadence sensor.
- The trainer's resistance follows the road's gradient (FTMS simulation mode).
- Power, cadence, heart rate, speed, distance and elevation are recorded every second.
- A Zwift-style HUD while riding, and a summary screen at the end.
- **Upload to Strava** from the summary: GPX with the map, elevation, power, heart rate and cadence,
  as a Virtual Ride. Only Andrew's Strava account can upload.
- Screenshots: taken automatically at scenic moments and with a button, shown on the summary for
  download (Strava doesn't let non-partner apps attach photos; see Constraints).

## Non-goals (for now)

- Other riders, drafting, races, group rides.
- Structured workouts and ERG mode.
- Accounts, ride history or uploads for visitors.
- iPhone support (no Web Bluetooth in any iOS browser except paid ones such as Bluefy).
- Older trainers that only speak a proprietary protocol and not FTMS.

## Anti-goals

- Leaking Strava tokens or the client secret, or letting anyone else upload to Andrew's Strava.
- Breaking Experiment 003, or the site's free-tier, mostly static hosting.
- Any employer or private detail (such as an email address) in the site or the repo.
- Copying Zwift's or Rouvy's look, names or worlds. Same genre, original design.

## Constraints

- **Web Bluetooth:** Chrome and Edge on Mac, Windows and Android only. Needs a user gesture to pair,
  and HTTPS or localhost.
- **Strava photos:** the public API can't attach photos to an activity; only partner apps such as Zwift
  and Peloton can.
- **Strava sign-in:** exchanging the sign-in code needs the app's client secret, which can't live in
  browser code. A small Cloudflare Worker script holds it. Free tier: 100,000 requests a day.
- **Strava app capacity:** a new Strava API app connects only its owner's account. That suits "just me".
- **Hosting:** the site stays a static Astro build. The Worker script handles only `/api/strava/*`.
- **Verification:** `tsc` isn't installed. Verify with `npx astro build` and the browser.
- **Commits:** only when Andrew says "push to main".

## Approaches considered

1. **New page on the existing world engine (chosen).** Reuses the terrain, lighting, water, plants and
   weather. Riding becomes another movement mode with a road baked into the terrain.
2. **A separate cycling engine.** A clean slate, but throws away the world that's already there and
   doubles the code to maintain.
3. **Experiment 003 with a cycling mode toggle.** Fewer pages, but mixes two products in one screen and
   risks breaking 003.

**Strava:** Andrew picked the **upload button with a Worker** over downloading a file and dragging it
into Strava by hand.

## Design

### 1. The road

- **Route:** each ride gets a random route seed. The route is generated ahead of the rider endlessly,
  so a ride can be as long as wanted. The rider picks a target distance (10, 20, 40 km, or open), shown
  as progress.
- **Centreline:** a smooth spline that steers around the sea and lakes and favours gentle land. It
  bridges rivers with a simple deck. Generation is deterministic from the seed, so the main thread and
  the chunk workers compute the same road.
- **Grading:** the road's height profile is smoothed so gradients stay rideable. Most climbs are 2–8%,
  the steepest 12–14%, with real descents.
- **Terrain fits the road:** `terrain.sample` blends the ground towards the road height inside a corridor
  (cut and fill), with soft verge shoulders. Plants, trees and animals are kept off the road surface.
- **Look:** an asphalt ribbon with a worn centre line, edge lines, verges and marker posts. Asphalt
  near towns, packed gravel in remote biomes. It casts and receives shadows like the ground.

### 2. Rider and physics

- **Bound to the road:** the rider moves along the route by distance travelled.
  - Left and right drift between lane positions; holding none returns to the riding line.
  - Corners lean the rider and bike.
- **Speed:** from power using the standard cycling model, `P = (m·g·(Crr·cosθ + sinθ) + ½·ρ·CdA·v²) · v / η`.
  - Rider weight is set on the pairing screen; bike mass is 8 kg.
  - CdA changes a little with posture: on the hoods, or out of the saddle on steep climbs.
- **Without a trainer:** keyboard and on-screen controls set a virtual power (up and down in 10 W steps),
  so the game can be tried and tested without hardware.

### 3. Random rider and bike

- **Kit:** a jersey pattern (stripes, hoops, panels, chevrons, gradient fade, sash) drawn onto a
  procedural texture with 2–3 colours from harmonious palettes. Bib shorts match or contrast.
  - Also random: helmet colour and vents, glasses, socks, shoes and skin tone.
- **Bike:**
  - Frame style: round tubes or aero.
  - Frame colour and finish.
  - Wheels: shallow, deep or disc.
  - Bar tape, saddle and tyre wall colours.
- **Animation:** legs and cranks turn at the real cadence; the rider stands on steep climbs and tucks
  on fast descents.
- **Re-roll:** a button on the pairing screen gives a new rider and bike, previewed in 3D. The choice is
  saved in this browser.

### 4. Bluetooth devices

| Device | Service | Used for |
|---|---|---|
| Smart trainer | FTMS `0x1826`: Indoor Bike Data `0x2AD2`, Control Point `0x2AD9` | power, cadence, speed; gradient control |
| Power meter (or trainer) | Cycling Power `0x1818`: Measurement `0x2A63` | power; cadence from crank revolutions |
| Heart-rate strap | Heart Rate `0x180D`: Measurement `0x2A37` | heart rate |
| Cadence sensor | Cycling Speed and Cadence `0x1816`: `0x2A5B` | cadence |

- **Data source pickers:** the power and cadence sources can each be chosen when more than one device
  provides them. A power meter is preferred over trainer power by default.
- **Gradient control:**
  1. Request control (`0x00`).
  2. Start (`0x07`).
  3. Send Set Indoor Bike Simulation Parameters (`0x11`), with grade in 0.01% steps, plus wind, rolling
     resistance and wind drag.
- **Gradient smoothing:** the grade sent is the road grade just ahead, smoothed. It is scaled by a
  "trainer difficulty" slider, 50% by default as in Zwift, and sent at most about twice a second.
- **Reconnect:** dropped devices reconnect automatically, and the HUD shows their state. The page
  remembers paired devices where the browser allows it (`getDevices`).

### 4b. Virtual shifting with the Zwift Click and Cog (added on request)

- **The Cog** is a single fixed gear, so the game supplies the gears: 24 virtual gears, ratios
  0.75–4.9 (a 34×34 low to a 53×11 high), starting in gear 12.
- **How a gear changes resistance:** the trainer is still driven over standard FTMS simulation mode.
  1. Each update, the game works out the in-game speed the chosen gear would give at the current cadence:
     `v_g = cadence / 60 × ratio × 2.1 m`.
  2. It works out the power that speed needs on the current road grade.
  3. It sends the trainer whatever grade makes the trainer, at its own measured speed `v_t` (from FTMS
     Indoor Bike Data), ask for that same power, with wind drag sent as 0:
     `grade = P_req / (m·g·v_t) − Crr`.
- **Feel:** shifting up makes it harder at the same cadence, as on a real bike. The difficulty slider
  still scales the road's part.
- **Speed in game:** speed still comes from measured power, so the ride is honest whatever the gear.
- **Without a Cog:** virtual shifting is a toggle. Off, the gradient is sent as in section 4 for
  trainers with real gears.
- **Zwift Click:** connects over Bluetooth.
  - Service `00000001-19ca-4651-86e5-fa29dcdd09d1`, notify `…0002`, write `…0003`, indicate `…0004`.
  - The unencrypted `RideOn` handshake is written to `…0003`.
  - Button messages are type `0x37` with protobuf fields 1 (plus) and 2 (minus); 0 means pressed.
  - **Unknown firmware:** if the Click sends messages in another layout (for example newer
    firmware), the pairing screen has a "press + then −" learn step. It records which message bit
    changes for each button.
  - Keyboard `[` and `]` and on-screen buttons also shift.
- **HUD:** a gear indicator (e.g. "14 / 24") with a short animation on each shift.

### 5. Screens

1. **Pairing (before the ride)**
   - Device cards, each with a Pair button, a live reading and a status.
   - Power and cadence source pickers.
   - Rider weight, FTP and trainer difficulty.
   - Route target distance.
   - Rider and bike preview with Re-roll.
   - Strava connection status.
   - Start ride.
   - Browsers without Bluetooth get a clear message plus the keyboard option.
2. **Riding (HUD)**
   - Power: big, with 3-second smoothing and W/kg.
   - Speed, distance, time and elevation gained.
   - Heart rate, coloured by zone.
   - Cadence.
   - Current gradient.
   - Elevation profile strip with the rider's position.
   - Mini map.
   - Camera views: chase, close, first person.
   - Screenshot and pause buttons.
3. **Summary**
   - Totals: time, distance, elevation, average and normalized power, average heart rate, average
     cadence and calories.
   - Power, heart rate and elevation charts.
   - Route map.
   - Screenshot gallery to download.
   - Upload to Strava, with a name and description.
   - Download GPX.

### 6. Recording and GPX

- **Samples:** one per second.
  - Time, position, elevation, distance, speed, power, cadence and heart rate.
  - Paused time isn't recorded.
- **Coordinates:** world metres map to latitude and longitude around a fixed origin in the open South
  Pacific, so the ride draws a real-looking map on Strava without crossing real roads.
- **GPX:**
  - Track points carry elevation.
  - Heart rate and cadence go in the Garmin `TrackPointExtension`.
  - Power goes in the `<power>` extension Strava reads.
- **Crash safety:** the ride in progress is saved to this browser every 30 s, so a crash or a closed tab
  doesn't lose it.

### 7. Strava, secured for Andrew only

- **Worker:** a small Worker script is added alongside the existing static assets in `wrangler.jsonc`.
  It runs only for `/api/strava/*`; everything else is served as today.
- **Secrets:** set by Andrew in the Cloudflare dashboard, never in the repo:
  - `STRAVA_CLIENT_ID`
  - `STRAVA_CLIENT_SECRET`
  - `STRAVA_ATHLETE_ID` (Andrew's numeric Strava id)
  - `SESSION_KEY` (random, for encrypting the cookie)

**Layers of protection:**

1. **Strava itself.** The API app stays in single-athlete mode, so Strava only lets its owner authorise it.
2. **Athlete allow-list.** After exchanging the sign-in code, the Worker checks that the athlete id in
   Strava's response matches `STRAVA_ATHLETE_ID`. If it doesn't, the Worker revokes the token
   (deauthorise) and refuses. So even a second Strava account added later can't get in.
3. **Tokens never reach the page.**
   - The refresh token is encrypted (AES-GCM with `SESSION_KEY`) into an `HttpOnly`, `Secure`,
     `SameSite=Strict` cookie scoped to `/api/strava`.
   - Page scripts can't read it, so a bug or injected script can't steal it.
   - Only the browser Andrew connected from holds it.
4. **Uploads go through the Worker.**
   - It decrypts the cookie and refreshes the access token.
   - It re-checks the athlete id, then forwards the GPX to Strava's upload endpoint.
   - It tracks processing and sets the sport type to Virtual Ride.
5. **Cross-site protection.**
   - Every POST must come from the site's own origin.
   - The sign-in uses a random `state` value held in a short-lived cookie.
   - Scopes are the minimum needed: `activity:write`.
6. **Disconnect.** A button revokes the token at Strava and clears the cookie.

**Endpoints:**
- `GET /api/strava/connect`: redirect to Strava.
- `GET /api/strava/callback`
- `GET /api/strava/status`: connected yes or no, plus first name.
- `POST /api/strava/upload`
- `GET /api/strava/upload/:id`: processing status.
- `POST /api/strava/disconnect`

**Development:** local secrets go in a gitignored `.dev.vars` file. The Worker is tested with
`wrangler dev` against the built site; `astro dev` serves the game itself.

## What Andrew needs to do (one-off)

1. Create a Strava API app at strava.com/settings/api. Set its callback domain to `andrewswanton.com`
   (and `localhost` for testing).
2. Add the four secrets in the Cloudflare dashboard. Claude will explain each one and never handles the
   values.

## Left to the builder

- Exact road spline maths, corridor widths and verge blending.
- Mesh detail of the rider and bike.
- HUD styling, within the site's existing look.
- Auto-screenshot triggers, such as summits, biome changes or a sunset.
- Calorie estimate (from work done) and normalized power maths.

## Calls Claude made (check these)

- The road is endless, with a target distance, rather than a closed loop.
- Rivers get simple bridges; the road avoids sea and lakes.
- Trainer difficulty defaults to 50%; bike mass is 8 kg.
- Keyboard virtual power exists for testing without a trainer.
- Map origin in the open South Pacific.
- Strava tokens live in an encrypted cookie. Nothing is stored server-side, so no database is needed.
