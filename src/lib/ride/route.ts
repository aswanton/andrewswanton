// The ride's road: a winding route picked across the world's terrain, with a graded height
// profile (flat or hilly), and a fast lookup the terrain uses to carve the road into the ground.

export type RouteProfile = "flat" | "hilly";

export interface RouteData {
  /** Metres between nodes. */
  spacing: number;
  xs: Float32Array;
  zs: Float32Array;
  /** Road surface height at each node. */
  ys: Float32Array;
  /** Total length, metres. */
  length: number;
  profile: RouteProfile;
}

export interface RoadHit {
  /** Distance along the route of the nearest point. */
  dist: number;
  /** Signed distance to the side; positive is to the rider's right. */
  offset: number;
  /** Road surface height there. */
  y: number;
}

export interface RoutePoint {
  x: number;
  z: number;
  y: number;
  /** Yaw facing along the route (forward is (−sin, −cos)). */
  heading: number;
  /** Rise over run. */
  grade: number;
  /** Change in heading per metre (positive turns left). */
  curvature: number;
}

interface GroundSample {
  height: number;
  water: number;
}
interface GroundSource {
  sample(x: number, z: number, out?: any): GroundSample;
}

const SPACING = 10;
/** How far the road shapes the ground on each side (see terrain.ts). */
export const ROAD_REACH = 40;
export const ROAD_HALF_WIDTH = 3.5;

function hash(n: number, seed: number) {
  let h = Math.imul(n ^ Math.imul(seed, 0x9e3779b1), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth 1D value noise in −1…1. */
function noise1(x: number, seed: number) {
  const i = Math.floor(x);
  let f = x - i;
  f = f * f * (3 - 2 * f);
  const a = hash(i, seed) * 2 - 1;
  const b = hash(i + 1, seed) * 2 - 1;
  return a + (b - a) * f;
}

function angleDiff(a: number, b: number) {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function movingAverage(values: Float32Array | number[], radius: number) {
  const n = values.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += values[Math.min(n - 1, Math.max(0, i + k))];
    out[i] = sum / (radius * 2 + 1);
  }
  return out;
}

/** Limit the grade both ways and average the two, so the road neither lags nor leads the land. */
function limitGrade(ys: Float32Array, maxRise: number) {
  const n = ys.length;
  const fwd = new Float32Array(ys);
  const back = new Float32Array(ys);
  for (let i = 1; i < n; i++) fwd[i] = Math.min(fwd[i - 1] + maxRise, Math.max(fwd[i - 1] - maxRise, fwd[i]));
  for (let i = n - 2; i >= 0; i--) back[i] = Math.min(back[i + 1] + maxRise, Math.max(back[i + 1] - maxRise, back[i]));
  for (let i = 0; i < n; i++) ys[i] = (fwd[i] + back[i]) / 2;
}

export interface RouteOptions {
  seed: number;
  start: { x: number; z: number };
  heading: number;
  length: number;
  profile: RouteProfile;
}

export function generateRoute(terrain: GroundSource, options: RouteOptions): RouteData {
  const { seed, profile } = options;
  const flat = profile === "flat";
  const ground = (x: number, z: number) => terrain.sample(x, z);

  // Coarse grid of the path so far, to keep the road from crossing itself.
  const visited = new Map<number, number>();
  const cellKey = (x: number, z: number) => (Math.floor(x / 60) + 32768) * 65536 + (Math.floor(z / 60) + 32768);
  const nearOld = (x: number, z: number, index: number) => {
    const cx = Math.floor(x / 60);
    const cz = Math.floor(z / 60);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        const seen = visited.get((cx + i + 32768) * 65536 + (cz + j + 32768));
        if (seen !== undefined && index - seen > 40) return true;
      }
    return false;
  };

  const rawX: number[] = [options.start.x];
  const rawZ: number[] = [options.start.z];
  let x = options.start.x;
  let z = options.start.z;
  let heading = options.heading;
  let target = heading;
  let travelled = 0;
  const wanted = options.length * 1.04 + 200;
  const LOOK = [25, 50, 80, 120];
  while (travelled < wanted) {
    const index = rawX.length;
    if (index % 3 === 1) {
      const here = ground(x, z).height;
      const wander = options.heading + 1.7 * noise1(travelled / 4000, seed) + 0.6 * noise1(travelled / 900, seed + 5);
      // Hilly: alternate climbs and descents along the way; flat: stay level.
      const targetGrade = flat ? 0 : 0.085 * noise1(travelled / 1600, seed + 9) + 0.03 * noise1(travelled / 420, seed + 13);
      let best = Infinity;
      for (let c = -3; c <= 3; c++) {
        const h = heading + c * 0.1;
        const fx = -Math.sin(h);
        const fz = -Math.cos(h);
        let cost = Math.abs(c) * 0.05 + Math.abs(angleDiff(h, wander)) * 0.8;
        for (const d of LOOK) {
          const px = x + fx * d;
          const pz = z + fz * d;
          const s = ground(px, pz);
          if (s.water > s.height - 0.3) cost += 1000 / (d / 25);
          const g = (s.height - here) / d;
          cost += flat ? Math.abs(g) * 60 : Math.abs(g - targetGrade) * 30 + Math.max(0, Math.abs(g) - 0.13) * 200;
          if (d >= 50 && nearOld(px, pz, index)) cost += 400;
        }
        if (cost < best) {
          best = cost;
          target = h;
        }
      }
    }
    heading += angleDiff(target, heading) * 0.4;
    x += -Math.sin(heading) * SPACING;
    z += -Math.cos(heading) * SPACING;
    travelled += SPACING;
    rawX.push(x);
    rawZ.push(z);
    visited.set(cellKey(x, z), visited.get(cellKey(x, z)) ?? index);
  }

  // Round off the corners, then place nodes exactly SPACING apart along the curve.
  let sx = movingAverage(rawX, 3);
  let sz = movingAverage(rawZ, 3);
  sx = movingAverage(sx, 3);
  sz = movingAverage(sz, 3);
  const count = Math.floor(options.length / SPACING) + 1;
  const xs = new Float32Array(count);
  const zs = new Float32Array(count);
  xs[0] = sx[0];
  zs[0] = sz[0];
  let seg = 0;
  let segStart = 0;
  let segLen = Math.hypot(sx[1] - sx[0], sz[1] - sz[0]);
  for (let k = 1; k < count; k++) {
    const want = k * SPACING;
    while (segStart + segLen < want && seg < sx.length - 2) {
      segStart += segLen;
      seg++;
      segLen = Math.hypot(sx[seg + 1] - sx[seg], sz[seg + 1] - sz[seg]);
    }
    const t = segLen > 0 ? (want - segStart) / segLen : 0;
    xs[k] = sx[seg] + (sx[seg + 1] - sx[seg]) * t;
    zs[k] = sz[seg] + (sz[seg + 1] - sz[seg]) * t;
  }
  // Arc length along a smooth curve slightly exceeds the chord: re-space by chord.
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 1; k < count; k++) {
      const dx = xs[k] - xs[k - 1];
      const dz = zs[k] - zs[k - 1];
      const d = Math.hypot(dx, dz) || 1;
      xs[k] = xs[k - 1] + (dx / d) * SPACING;
      zs[k] = zs[k - 1] + (dz / d) * SPACING;
    }
  }

  // Height profile: follow the land (over water, a causeway), smooth it, cap the grade.
  let ys = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    const s = ground(xs[k], zs[k]);
    ys[k] = Math.max(s.height, s.water > -Infinity ? s.water + 1.2 : s.height, 1.5);
  }
  // Flat roads iron the land out; hilly ones follow it more closely (fewer deep cuttings).
  const radius = flat ? 30 : 6;
  ys = movingAverage(movingAverage(ys, radius), radius);
  if (flat) ys = movingAverage(ys, radius);
  limitGrade(ys, (flat ? 0.035 : 0.12) * SPACING);
  ys = movingAverage(ys, 3);
  for (let k = 0; k < count; k++) ys[k] = Math.max(1.5, ys[k]);

  return { spacing: SPACING, xs, zs, ys, length: (count - 1) * SPACING, profile };
}

/** A good place to start: dry land, gentle for flat routes, among hills for hilly ones. */
export function findRouteStart(terrain: GroundSource, profile: RouteProfile, seed: number) {
  const at = (x: number, z: number) => terrain.sample(x, z);
  let best = { x: 0, z: 0, heading: 0, score: -Infinity };
  const offset = hash(1, seed) * Math.PI * 2;
  for (let ring = 1; ring < 40; ring++) {
    const radius = ring * 400;
    const steps = ring * 5;
    for (let k = 0; k < steps; k++) {
      const angle = offset + (k / steps) * Math.PI * 2;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const s = at(x, z);
      if (s.water > s.height - 0.5 || s.height < 4) continue;
      const h0 = s.height;
      if (h0 > 260) continue;
      let relief = 0;
      let wet = 0;
      for (let a = 0; a < 8; a++) {
        const ax = x + Math.cos(a * 0.785) * 350;
        const az = z + Math.sin(a * 0.785) * 350;
        const t = at(ax, az);
        relief += Math.abs(t.height - h0);
        if (t.water > t.height) wet++;
      }
      relief /= 8;
      const score = (profile === "flat" ? -relief : -Math.abs(relief - 35)) - wet * 15 - ring * 0.3;
      if (score > best.score) best = { x, z, heading: 0, score };
    }
    if (ring > 6 && best.score > (profile === "flat" ? -4 : -10)) break;
  }
  // Set off towards the most open, dry direction.
  let bestDir = -Infinity;
  for (let a = 0; a < 16; a++) {
    const h = (a / 16) * Math.PI * 2;
    let score = 0;
    for (const d of [100, 250, 500]) {
      const t = at(best.x - Math.sin(h) * d, best.z - Math.cos(h) * d);
      if (t.water > t.height) score -= 10;
    }
    if (score > bestDir) {
      bestDir = score;
      best.heading = h;
    }
  }
  return { x: best.x, z: best.z, heading: best.heading };
}

export interface RoadField {
  query(x: number, z: number, out: RoadHit): boolean;
  at(dist: number, out: RoutePoint): RoutePoint;
}

export function createRoadField(route: RouteData): RoadField {
  const { xs, zs, ys, spacing } = route;
  const n = xs.length;
  const CELL = 32;
  const grid = new Map<number, number[]>();
  const key = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768);
  for (let i = 0; i < n - 1; i++) {
    const x0 = Math.floor((Math.min(xs[i], xs[i + 1]) - ROAD_REACH) / CELL);
    const x1 = Math.floor((Math.max(xs[i], xs[i + 1]) + ROAD_REACH) / CELL);
    const z0 = Math.floor((Math.min(zs[i], zs[i + 1]) - ROAD_REACH) / CELL);
    const z1 = Math.floor((Math.max(zs[i], zs[i + 1]) + ROAD_REACH) / CELL);
    for (let cx = x0; cx <= x1; cx++)
      for (let cz = z0; cz <= z1; cz++) {
        const k = key(cx, cz);
        const list = grid.get(k);
        if (list) list.push(i);
        else grid.set(k, [i]);
      }
  }

  function query(x: number, z: number, out: RoadHit) {
    const list = grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!list) return false;
    let best = ROAD_REACH * ROAD_REACH;
    let found = false;
    for (const i of list) {
      const ax = xs[i];
      const az = zs[i];
      const dx = xs[i + 1] - ax;
      const dz = zs[i + 1] - az;
      const len2 = dx * dx + dz * dz;
      let t = ((x - ax) * dx + (z - az) * dz) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = ax + dx * t - x;
      const pz = az + dz * t - z;
      const d2 = px * px + pz * pz;
      if (d2 < best) {
        best = d2;
        found = true;
        const len = Math.sqrt(len2);
        out.dist = (i + t) * spacing;
        // Right of forward (fx, fz) is (−fz, fx).
        out.offset = ((x - ax) * -dz + (z - az) * dx) / len;
        out.y = ys[i] + (ys[i + 1] - ys[i]) * t;
      }
    }
    return found;
  }

  const tmp = { x: 0, z: 0, y: 0 };
  function pos(dist: number) {
    const d = Math.max(0, Math.min(route.length, dist)) / spacing;
    const i = Math.min(n - 2, Math.floor(d));
    const t = d - i;
    tmp.x = xs[i] + (xs[i + 1] - xs[i]) * t;
    tmp.z = zs[i] + (zs[i + 1] - zs[i]) * t;
    tmp.y = ys[i] + (ys[i + 1] - ys[i]) * t;
    return tmp;
  }
  function headingAt(dist: number) {
    const a = pos(dist - 6);
    const ax = a.x;
    const az = a.z;
    const b = pos(dist + 6);
    return Math.atan2(-(b.x - ax), -(b.z - az));
  }

  function at(dist: number, out: RoutePoint) {
    const back = pos(dist - 15).y;
    const ahead = pos(dist + 15).y;
    const span = Math.min(route.length, dist + 15) - Math.max(0, dist - 15);
    out.grade = span > 0 ? (ahead - back) / span : 0;
    out.curvature = angleDiff(headingAt(dist + 10), headingAt(dist - 10)) / 20;
    out.heading = headingAt(dist);
    const p = pos(dist);
    out.x = p.x;
    out.z = p.z;
    out.y = p.y;
    return out;
  }

  return { query, at };
}
