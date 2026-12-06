// The rider's surfaces, made from overlapping anatomical shapes (muscles, bones, fat pads)
// blended smoothly together: one skinned body (torso, neck, arms and legs) plus rigid head,
// hands, shoes and helmet that ride on their bones.
//
// Every vertex also records where it sits relative to the kit's edges (jersey hem, collar and
// cuffs, the shorts' grippers, sock tops), so the shader can draw crisp lines, and the jersey
// gets coordinates for its print. Pure maths, so it can be tested in Node.
import { add, cross, dot, frameFrom, length, meshSdf, normalize, scale, shapeBounds, shapeDistance, smax, smin, sub, type Mesh, type Shape, type Vec3 } from "./sdf.ts";
import { B, BONE_COUNT, type Fit, type Frame3, type Pose } from "./rider-fit.ts";

export const REGION = { body: 0, head: 3, hand: 4, shoe: 5 } as const;

export interface KitMesh extends Mesh {
  /** Per vertex: jersey, shorts and sock fields (positive inside), then the sleeve seam (body), hair, glove or sole. */
  kit: Float32Array;
  /** Per vertex: pattern coordinates (or beard, lips, dial) and the region. */
  pat: Float32Array;
  /** Per vertex: how open the surface is to the sky (1) or tucked into a crease (toward 0). */
  ao: Float32Array;
}

export interface BodyMesh extends KitMesh {
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
}

export interface HelmetMesh extends Mesh {
  /** Per vertex: outer shell, accent stripe, rim. */
  zone: Float32Array;
}

export interface RiderMeshes {
  body: BodyMesh;
  head: KitMesh;
  hands: [KitMesh, KitMesh];
  shoes: [KitMesh, KitMesh];
  helmet: HelmetMesh;
}

interface Part {
  shape: Shape;
  bone: number;
  k: number;
  lo: Vec3;
  hi: Vec3;
  tag: number;
}

function part(shape: Shape, bone: number, k: number, tag = 0): Part {
  const [lo, hi] = shapeBounds(shape);
  return { shape, bone, k, lo, hi, tag };
}

function boxDistance(p: Vec3, lo: Vec3, hi: Vec3) {
  const dx = Math.max(lo[0] - p[0], 0, p[0] - hi[0]);
  const dy = Math.max(lo[1] - p[1], 0, p[1] - hi[1]);
  const dz = Math.max(lo[2] - p[2], 0, p[2] - hi[2]);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function boundsOf(parts: Part[], pad: number): [Vec3, Vec3] {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const q of parts)
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], q.lo[a] - pad);
      hi[a] = Math.max(hi[a], q.hi[a] + pad);
    }
  return [lo, hi];
}

/**
 * Parts bucketed by a coarse grid, so a query only looks at parts that could be within `reach`.
 * Points with nothing nearby are simply `reach` outside the surface.
 */
class PartIndex {
  readonly lo: Vec3;
  readonly n: [number, number, number];
  readonly lists: (Int32Array | null)[];
  readonly parts: Part[];
  readonly reach: number;
  readonly cell: number;
  constructor(parts: Part[], reach: number, cell = 0.04) {
    this.parts = parts;
    this.reach = reach;
    this.cell = cell;
    const [lo, hi] = boundsOf(parts, reach);
    this.lo = lo;
    this.n = [0, 1, 2].map((a) => Math.max(1, Math.ceil((hi[a] - lo[a]) / cell))) as [number, number, number];
    const [nx, ny, nz] = this.n;
    const buckets: number[][] = [];
    const span = (a: number, v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor((v - lo[a]) / cell)));
    parts.forEach((q, i) => {
      const pad = reach + q.k;
      for (let k = span(2, q.lo[2] - pad, nz); k <= span(2, q.hi[2] + pad, nz); k++)
        for (let j = span(1, q.lo[1] - pad, ny); j <= span(1, q.hi[1] + pad, ny); j++)
          for (let ii = span(0, q.lo[0] - pad, nx); ii <= span(0, q.hi[0] + pad, nx); ii++) (buckets[ii + nx * (j + ny * k)] ??= []).push(i);
    });
    this.lists = Array.from({ length: nx * ny * nz }, (_, c) => (buckets[c] ? Int32Array.from(buckets[c]) : null));
  }
  near(p: Vec3) {
    const i = Math.floor((p[0] - this.lo[0]) / this.cell);
    const j = Math.floor((p[1] - this.lo[1]) / this.cell);
    const k = Math.floor((p[2] - this.lo[2]) / this.cell);
    const [nx, ny, nz] = this.n;
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return null;
    return this.lists[i + nx * (j + ny * k)];
  }
  /** Smooth union of the parts; parts too far away to change the result are skipped. */
  field = (p: Vec3) => {
    const list = this.near(p);
    if (!list) return this.reach;
    let d = 1e9;
    for (let j = 0; j < list.length; j++) {
      const q = this.parts[list[j]];
      const lim = d + q.k;
      // Already this deep inside: nothing else changes the surface.
      if (lim <= 0) break;
      if (boxDistance(p, q.lo, q.hi) >= lim) continue;
      d = smin(d, shapeDistance(p, q.shape), q.k);
    }
    return Math.min(d, this.reach);
  };
  /** The part whose surface is nearest a point. */
  nearest(p: Vec3) {
    const list = this.near(p) ?? new Int32Array(this.parts.map((_, i) => i));
    let best = this.parts[list[0]];
    let bestD = Infinity;
    for (let j = 0; j < list.length; j++) {
      const q = this.parts[list[j]];
      if (boxDistance(p, q.lo, q.hi) >= bestD) continue;
      const d = shapeDistance(p, q.shape);
      if (d < bestD) {
        bestD = d;
        best = q;
      }
    }
    return best;
  }
}

const vert = (m: Mesh, i: number): Vec3 => [m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]];
const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Ambient occlusion baked per vertex from the shape's distance field: step out along the
 * normal and see how much nearer the surface is than the step (creases, eye sockets, armpits
 * and the gap behind the ears stay darker, as they would under a sky).
 */
function bakeOcclusion(mesh: Mesh, field: (p: Vec3) => number, s: number, steps: number[]): Float32Array {
  const count = mesh.positions.length / 3;
  const ao = new Float32Array(count);
  const P = mesh.positions;
  const N = mesh.normals;
  const weights = steps.map((_, i) => 1 / (i + 1.5));
  const total = weights.reduce((a, b) => a + b, 0);
  for (let v = 0; v < count; v++) {
    let occ = 0;
    for (let i = 0; i < steps.length; i++) {
      const d = steps[i] * s;
      const f = field([P[v * 3] + N[v * 3] * d, P[v * 3 + 1] + N[v * 3 + 1] * d, P[v * 3 + 2] + N[v * 3 + 2] * d]);
      occ += weights[i] * Math.min(1, Math.max(0, (d - f) / d));
    }
    ao[v] = Math.max(0.15, 1 - 1.6 * (occ / total));
  }
  return ao;
}

// ---------- Authoring helpers ----------

/** A bone's axes in the bind pose: along the bone, to the outside, and to the front. */
interface Basis {
  o: Vec3;
  y: Vec3;
  lat: Vec3;
  ant: Vec3;
}

function basisOf(f: Frame3, limb: boolean, side: number): Basis {
  return { o: f.o, y: f.y, lat: limb ? scale(f.x, side) : f.x, ant: limb ? f.z : scale(f.z, -1) };
}

const at = (b: Basis, along: number, lat: number, ant: number): Vec3 => add(add(add(b.o, scale(b.y, along)), scale(b.lat, lat)), scale(b.ant, ant));

function ell(b: Basis, along: number, lat: number, ant: number, rAlong: number, rLat: number, rAnt: number): Shape {
  return { kind: "ellipsoid", c: at(b, along, lat, ant), f: frameFrom(b.y, b.lat), r: [rAlong, rLat, rAnt] };
}

function cone(b: Basis, from: Vec3, to: Vec3, ra: number, rb: number): Shape {
  return { kind: "cone", a: at(b, from[0], from[1], from[2]), b: at(b, to[0], to[1], to[2]), ra, rb };
}

/** Local-space ellipsoid with radii along x, y, z. */
const LOCAL = frameFrom([0, 1, 0], [1, 0, 0]);
function le(c: Vec3, rx: number, ry: number, rz: number): Shape {
  return { kind: "ellipsoid", c, f: LOCAL, r: [ry, rx, rz] };
}
const lc = (a: Vec3, b: Vec3, ra: number, rb: number): Shape => ({ kind: "cone", a, b, ra, rb });
const sc = (v: Vec3, k: number): Vec3 => [v[0] * k, v[1] * k, v[2] * k];

// ---------- Body ----------

const sideOf = (bone: number) => (bone === B.upperL || bone === B.foreL || bone === B.thighL || bone === B.shinL || bone === B.handL || bone === B.footL ? -1 : 1);

function bodyParts(fit: Fit, pose: Pose): Part[] {
  const s = fit.s;
  const m = fit.body.build;
  const female = fit.body.form === "f";
  const F = pose.frames;
  const parts: Part[] = [];
  const put = (shape: Shape, bone: number, k: number) => parts.push(part(shape, bone, k * s));
  const sw = fit.shoulderHalf / (0.178 * s);

  // Pelvis and seat.
  const bp = basisOf(F[B.pelvis], false, 1);
  put(ell(bp, 0.035 * s, 0, -0.005 * s, 0.105 * s, (female ? 0.166 : 0.15) * s, 0.1 * s), B.pelvis, 0.04);
  // Glutes: about 11 cm behind the hips, no wider than them (bigger read as a cartoon from behind).
  for (const side of [-1, 1]) put(ell(bp, 0.004 * s, side * 0.062 * s, -0.05 * s, 0.09 * s, 0.072 * s, 0.062 * s * m), B.pelvis, 0.03);
  put(ell(bp, 0.05 * s, 0, 0.045 * s, 0.075 * s, 0.11 * s, 0.06 * s), B.pelvis, 0.04);

  // Waist and lower back.
  const ba = basisOf(F[B.abdomen], false, 1);
  put(ell(ba, 0.075 * s, 0, 0, 0.11 * s, (female ? 0.128 : 0.136) * s, 0.086 * s), B.abdomen, 0.04);
  // The abdominal wall: flat on a lean rider (it was a round belly), fuller with build.
  put(ell(ba, 0.07 * s, 0, 0.026 * s, 0.12 * s, 0.075 * s, 0.058 * s * (1 + 1.2 * Math.max(0, m - 1))), B.abdomen, 0.035);
  for (const side of [-1, 1]) put(ell(ba, 0.08 * s, side * 0.036 * s, -0.064 * s, 0.11 * s, 0.035 * s, 0.03 * s), B.abdomen, 0.03);

  // Ribcage, chest, lats, shoulder blades and trapezius.
  const bc = basisOf(F[B.chest], false, 1);
  const top = fit.spine[2];
  put(ell(bc, 0.09 * s, 0, 0, 0.16 * s, 0.15 * s * sw, 0.108 * s), B.chest, 0.04);
  for (const side of [-1, 1]) {
    if (female) put(ell(bc, 0.13 * s, side * 0.066 * s, 0.084 * s, 0.058 * s, 0.064 * s, 0.054 * s), B.chest, 0.03);
    else put(ell(bc, 0.155 * s, side * 0.064 * s, 0.07 * s, 0.062 * s, 0.078 * s, 0.032 * s * m), B.chest, 0.04);
    put(ell(bc, 0.1 * s, side * 0.1 * s * sw, -0.03 * s, 0.12 * s, 0.055 * s * m, 0.07 * s), B.chest, 0.035);
    put(ell(bc, 0.17 * s, side * 0.075 * s, -0.07 * s, 0.08 * s, 0.065 * s, 0.035 * s), B.chest, 0.03);
    put(cone(bc, [top + 0.02 * s, 0, -0.035 * s], [top - 0.02 * s, side * 0.15 * s * sw, -0.005 * s], 0.045 * s, 0.038 * s), B.chest, 0.03);
    put(ell(bc, top - 0.035 * s, side * (fit.shoulderHalf - 0.01 * s), 0.0, 0.04 * s, 0.05 * s, 0.045 * s), B.chest, 0.03);
  }

  // Neck.
  const bn = basisOf(F[B.neck], false, 1);
  put(cone(bn, [-0.03 * s, 0, -0.01 * s], [fit.neck + 0.005 * s, 0, 0.008 * s], (female ? 0.05 : 0.058) * s, (female ? 0.045 : 0.05) * s), B.neck, 0.03);

  for (const side of [-1, 1]) {
    // Upper arm: deltoid cap, biceps, triceps.
    const U = fit.upper;
    const bu = basisOf(F[side < 0 ? B.upperL : B.upperR], true, side);
    const ub = side < 0 ? B.upperL : B.upperR;
    // The fold of chest muscle running into the upper arm, so the armpit doesn't open as a pit
    // in the front of the chest when the arms reach for the bars.
    put({ kind: "cone", a: at(bc, 0.16 * s, side * 0.1 * s, 0.05 * s), b: at(bu, 0.12 * U, 0, 0.012 * s), ra: 0.028 * s, rb: 0.021 * s }, B.chest, 0.03);
    put(cone(bu, [0, 0, 0], [U, 0, 0], 0.042 * s, 0.032 * s), ub, 0.02);
    put(ell(bu, 0.045 * s, 0.012 * s, 0, 0.08 * s, 0.048 * s * m, 0.052 * s * m), ub, 0.02);
    put(ell(bu, 0.56 * U, 0, 0.014 * s, 0.09 * s, 0.032 * s * m, 0.033 * s * m), ub, 0.018);
    put(ell(bu, 0.42 * U, 0, -0.015 * s, 0.11 * s, 0.034 * s * m, 0.032 * s * m), ub, 0.018);
    put(ell(bu, U, 0, -0.005 * s, 0.032 * s, 0.031 * s, 0.03 * s), ub, 0.018);

    // Forearm tapering to the wrist.
    const Fo = fit.fore;
    const bf = basisOf(F[side < 0 ? B.foreL : B.foreR], true, side);
    const fb = side < 0 ? B.foreL : B.foreR;
    put(cone(bf, [0, 0, 0], [Fo, 0, 0], 0.035 * s, 0.022 * s), fb, 0.02);
    put(ell(bf, 0.26 * Fo, 0.006 * s, 0.004 * s, 0.095 * s, 0.041 * s * m, 0.034 * s * m), fb, 0.02);
    put(ell(bf, Fo - 0.005 * s, 0, 0, 0.021 * s, 0.028 * s, 0.018 * s), fb, 0.014);

    // Thigh: quadriceps (with the teardrop above the knee), hamstrings, adductors, kneecap.
    const T = fit.thigh;
    const bt = basisOf(F[side < 0 ? B.thighL : B.thighR], true, side);
    const tb = side < 0 ? B.thighL : B.thighR;
    put(cone(bt, [0, 0, 0], [T, 0, 0], 0.078 * s, 0.05 * s), tb, 0.025);
    put(ell(bt, 0.45 * T, 0.008 * s, 0.026 * s, 0.2 * s, 0.068 * s * m, 0.07 * s * m), tb, 0.02);
    put(ell(bt, 0.55 * T, 0.036 * s, 0.004 * s, 0.17 * s, 0.045 * s * m, 0.055 * s * m), tb, 0.02);
    put(ell(bt, 0.82 * T, -0.03 * s, 0.024 * s, 0.075 * s, 0.045 * s * m, 0.042 * s * m), tb, 0.02);
    put(ell(bt, 0.5 * T, 0, -0.035 * s, 0.19 * s, 0.06 * s * m, 0.055 * s * m), tb, 0.02);
    put(ell(bt, 0.27 * T, -0.038 * s, -0.005 * s, 0.15 * s, 0.055 * s, 0.06 * s), tb, 0.025);
    put(ell(bt, T - 0.005 * s, 0, 0.04 * s, 0.03 * s, 0.03 * s, 0.02 * s), tb, 0.012);
    put(ell(bt, T, 0, 0, 0.05 * s, 0.05 * s, 0.048 * s), tb, 0.02);

    // Shin: two calf heads, the shin muscle, Achilles tendon and ankle bones.
    const Sh = fit.shin;
    const bs = basisOf(F[side < 0 ? B.shinL : B.shinR], true, side);
    const sb = side < 0 ? B.shinL : B.shinR;
    put(cone(bs, [0, 0, 0], [Sh, 0, 0], 0.047 * s, 0.03 * s), sb, 0.02);
    put(ell(bs, 0.27 * Sh, -0.018 * s, -0.04 * s, 0.11 * s, 0.04 * s * m, 0.045 * s * m), sb, 0.02);
    put(ell(bs, 0.25 * Sh, 0.02 * s, -0.035 * s, 0.095 * s, 0.035 * s * m, 0.04 * s * m), sb, 0.02);
    put(ell(bs, 0.35 * Sh, 0.012 * s, 0.018 * s, 0.14 * s, 0.025 * s, 0.025 * s), sb, 0.015);
    put(cone(bs, [0.62 * Sh, 0, -0.035 * s], [Sh, 0, -0.045 * s], 0.02 * s, 0.014 * s), sb, 0.015);
    put(ell(bs, Sh, 0, -0.005 * s, 0.03 * s, 0.036 * s, 0.03 * s), sb, 0.015);
  }
  return parts;
}

/** The skinned body: mesh, bone weights and kit fields. */
export function buildBody(fit: Fit, bind: Pose, cell = 0.0085): BodyMesh {
  const s = fit.s;
  const parts = bodyParts(fit, bind);
  const [lo, hi] = boundsOf(parts, 0.03);
  const index = new PartIndex(parts, 0.07 * s, 0.04 * s);
  const mesh = meshSdf(index.field, lo, hi, cell * s);
  const count = mesh.positions.length / 3;
  const skinIndex = new Uint16Array(count * 4);
  const skinWeight = new Float32Array(count * 4);
  const kit = new Float32Array(count * 4);
  const pat = new Float32Array(count * 4);
  const F = bind.frames;


  // Kit edges, in the bind pose.
  const P = F[B.pelvis].o;
  const N = F[B.neck].o;
  const up = normalize(sub(N, P));
  const right: Vec3 = [1, 0, 0];
  const front = cross(up, right);
  const torsoLength = length(sub(N, P));
  const hem = 0.075 * s;
  const collar = 0.03 * s;
  const collarField = (p: Vec3) => collar - dot(sub(p, N), F[B.neck].y);

  const none = -0.1 * s;
  /** One bone's say in the kit: [jersey, shorts, sock, sleeve seam], each positive inside. */
  const kitFields = (bone: number, p: Vec3, along: number): number[] => {
    if (bone === B.pelvis || bone === B.abdomen || bone === B.chest || bone === B.neck) return [Math.min(along - hem, collarField(p)), collarField(p) - 0.03 * s, none, -none];
    const side = sideOf(bone);
    if (bone === B.upperL || bone === B.upperR || bone === B.foreL || bone === B.foreR) {
      const arm = F[side < 0 ? B.upperL : B.upperR];
      return [0.5 * fit.upper - dot(sub(p, arm.o), arm.y), none, none, none];
    }
    const thigh = F[side < 0 ? B.thighL : B.thighR];
    const shin = F[side < 0 ? B.shinL : B.shinR];
    return [none, 0.66 * fit.thigh - dot(sub(p, thigh.o), thigh.y), dot(sub(p, shin.o), shin.y) - (fit.shin - 0.13 * s), -none];
  };

  const TAU = 0.014 * s;
  const dists = new Float64Array(BONE_COUNT);
  for (let v = 0; v < count; v++) {
    const p = vert(mesh, v);
    // Weights: each bone by how close its shapes are, falling off over a couple of centimetres.
    dists.fill(Infinity);
    for (const j of index.near(p) ?? []) {
      const q = parts[j];
      if (boxDistance(p, q.lo, q.hi) >= dists[q.bone]) continue;
      dists[q.bone] = Math.min(dists[q.bone], shapeDistance(p, q.shape));
    }
    let best = Infinity;
    for (let b = 0; b < BONE_COUNT; b++) best = Math.min(best, dists[b]);
    const ranked: { b: number; w: number }[] = [];
    for (let b = 0; b < BONE_COUNT; b++) if (dists[b] - best < 6 * TAU) ranked.push({ b, w: Math.exp(-(dists[b] - best) / TAU) });
    ranked.sort((a, c) => c.w - a.w).splice(4);
    const total = ranked.reduce((acc, r) => acc + r.w, 0);

    // Kit fields, blended by the same weights so every edge is a smooth line across the mesh
    // (taking them from the nearest bone alone made collars and hems step along the triangles).
    const rel = sub(p, P);
    const along = dot(rel, up);
    const field = [0, 0, 0, 0];
    ranked.forEach((r, i) => {
      const w = r.w / total;
      skinIndex[v * 4 + i] = r.b;
      skinWeight[v * 4 + i] = w;
      const f = kitFields(r.b, p, along);
      for (let c = 0; c < 4; c++) field[c] += w * f[c];
    });
    kit.set(field, v * 4);
    const lateral = dot(rel, right) / (0.17 * s);
    const height = (along - hem) / (torsoLength - collar - hem);
    const depth = dot(sub(rel, scale(up, along)), front) / (0.11 * s);
    pat.set([lateral, height, depth, REGION.body], v * 4);
  }
  return { ...mesh, skinIndex, skinWeight, kit, pat, ao: bakeOcclusion(mesh, index.field, s, [0.008, 0.018, 0.035, 0.06]) };
}

// ---------- Head ----------

/**
 * The head in its bone's frame: x right, y up, z back (the face looks along −z). Laid out from
 * facial landmarks for a lean adult (metres at 1.78 m): eyes at mid-height of the head, brow,
 * nose base and chin a face-third apart, the jaw's angle below the ear, the nose standing about
 * 2 cm proud of the lips, and ears that stand a little off the skull.
 *
 * Kit channels on the head: x eye white, y iris (1 at the pupil's centre), z brows, w hair;
 * pattern channels: x beard, y lips.
 */
export function buildHead(fit: Fit, cell = 0.0034): KitMesh {
  const body = fit.body;
  const female = body.form === "f";
  const s = fit.s * (female ? 0.95 : 1);
  const parts: Part[] = [];
  const HAIR = 1;
  const EAR = 2;
  const put = (shape: Shape, k: number, tag = 0) => parts.push(part(shape, B.head, k * s, tag));
  const P = (x: number, y: number, z: number): Vec3 => [x * s, y * s, z * s];
  const E = (x: number, y: number, z: number, rx: number, ry: number, rz: number) => le(P(x, y, z), rx * s, ry * s, rz * s);
  const C = (a: Vec3, b: Vec3, ra: number, rb: number) => lc(P(...a), P(...b), ra * s, rb * s);
  const jaw = female ? 0.85 : 1;

  // Skull: braincase, forehead, the brow ridge and the sides down to the jaw joint.
  put(E(0, 0.06, 0.012, 0.075, 0.08, 0.093), 0.02);
  put(E(0, 0.062, -0.03, 0.062, 0.06, 0.062), 0.02);
  put(E(0, 0.036, -0.083, 0.05, 0.0105, female ? 0.011 : 0.0135), 0.012);
  put(E(0, 0.018, 0.0, 0.069, 0.058, 0.08), 0.02);
  // Midface, cheekbones and their arches back to the ears, the mouth's muzzle.
  put(E(0, -0.01, -0.058, 0.05, 0.042, 0.04), 0.018);
  put(E(0, -0.048, -0.08, 0.033, 0.028, 0.022), 0.016);
  // The lower face as one smooth mass: cheeks, the chewing muscles and the floor of the mouth,
  // tapering from the cheekbones to the chin. Jaw and chin stand just proud of it.
  put(E(0, -0.03, -0.048, 0.058, 0.062, 0.054), 0.02);
  // Jaw: the angle below the ear, the body of the jaw forward to a squared chin.
  for (const side of [-1, 1]) {
    put(E(side * 0.051, 0.008, -0.056, 0.018, 0.011, 0.02), 0.018);
    // Below the eye and beside the nose: fills the face out between the bones.
    put(E(side * 0.034, -0.012, -0.07, 0.02, 0.022, 0.022), 0.016);
    put(C([side * 0.056, 0.006, -0.048], [side * 0.064, 0.004, -0.01], 0.0065, 0.006), 0.012);

    put(C([side * 0.056, -0.012, 0.002], [side * 0.052, -0.06, -0.006], 0.0095 * jaw, 0.0095 * jaw), 0.016);
    put(C([side * 0.052, -0.06, -0.006], [side * 0.02, -0.088, -0.078], 0.0095 * jaw, 0.011 * jaw), 0.016);
  }
  put(E(0, -0.083, -0.09, 0.021 * jaw, 0.016, 0.014), 0.012);
  // Lips.
  put(E(0, -0.0445, -0.0975, 0.021, female ? 0.0065 : 0.0055, 0.0085), 0.005);
  put(E(0, -0.0555, -0.096, 0.019, female ? 0.0075 : 0.0065, 0.0085), 0.005);
  // Nose: a straight bridge, the tip, the wings either side and the column between the nostrils.
  put(C([0, 0.023, -0.093], [0, -0.011, -0.114], 0.0058, 0.0078), 0.008);
  put(E(0, -0.008, -0.1, 0.0135, 0.021, 0.0095), 0.01);
  put(E(0, -0.016, -0.1135, 0.0092, 0.0088, 0.0095), 0.008);
  for (const side of [-1, 1]) put(E(side * 0.011, -0.024, -0.1035, 0.0066, 0.0058, 0.0074), 0.006);
  put(E(0, -0.0265, -0.108, 0.0045, 0.0038, 0.007), 0.005);
  // Ears, turned out from the skull about 25°.
  const earNormal = (side: number): Vec3 => [side * Math.cos(0.44), 0, -Math.sin(0.44)];
  const earFrame = (side: number) => frameFrom([0, 1, 0.22], earNormal(side));
  const earCentre = (side: number): Vec3 => [side * 0.075, 0.006, 0.016];
  for (const side of [-1, 1]) put({ kind: "ellipsoid", c: P(...earCentre(side)), f: earFrame(side), r: [0.03 * s, 0.0075 * s, 0.0175 * s] }, 0.006, EAR);
  // Neck: the column, the two muscles from behind the ears to the breastbone, the larynx.
  put(C([0, -0.03, 0.02], [0, -0.11, 0.016], 0.052, 0.055), 0.02);
  for (const side of [-1, 1]) put(C([side * 0.05, -0.035, 0.035], [side * 0.016, -0.115, -0.026], 0.011, 0.008), 0.015);
  if (!female) put(E(0, -0.098, -0.04, 0.0085, 0.012, 0.006), 0.008);

  if (body.hair === "long") put(E(0, -0.04, 0.07, 0.07, 0.085, 0.045), 0.02, HAIR);
  if (body.hair === "ponytail") {
    put(C([0, 0.0, 0.1], [0, -0.11, 0.135], 0.022, 0.012), 0.015, HAIR);
    put(E(0, -0.004, 0.104, 0.014, 0.012, 0.012), 0.004, HAIR);
  }
  if (body.beard === "full") {
    for (const side of [-1, 1]) put(C([side * 0.054, -0.03, -0.004], [side * 0.019, -0.09, -0.082], 0.016, 0.017), 0.012, HAIR);
    put(E(0, -0.092, -0.088, 0.026, 0.02, 0.019), 0.012, HAIR);
    put(E(0, -0.038, -0.101, 0.022, 0.0055, 0.008), 0.006, HAIR);
  }

  // Carved and added detail: eye sockets, eyeballs and lids, ear bowls, nostrils, the mouth line.
  const EYE_R = 0.0118;
  const eyeAt = (side: number): Vec3 => [side * 0.031, 0.0205, -0.0805];
  // The lids are the skin over the eyeball; the eye shows through an almond-shaped opening,
  // its outer corner a little higher, with a crease above.
  const sockets = [-1, 1].map((side) => E(side * 0.031, 0.022, -0.096, 0.0165, 0.0115, 0.0095));
  const eyes = [-1, 1].map((side) => E(...eyeAt(side), EYE_R, EYE_R, EYE_R));
  const lids = [-1, 1].map((side) => E(...eyeAt(side), EYE_R + 0.0014, EYE_R + 0.0012, EYE_R + 0.0012));
  const openings = [-1, 1].map((side): Shape => ({ kind: "ellipsoid", c: P(side * 0.031, 0.0198, -0.094), f: frameFrom([side, 0.12, 0], [0, 1, 0]), r: [0.0142 * s, 0.0047 * s, 0.0048 * s] }));
  const creases = [-1, 1].map((side) => E(side * 0.031, 0.0278, -0.0935, 0.0125, 0.0008, 0.0035));
  const conchas = [-1, 1].map((side): Shape => ({ kind: "ellipsoid", c: add(P(...earCentre(side)), scale(earNormal(side), 0.006 * s)), f: earFrame(side), r: [0.016 * s, 0.006 * s, 0.0085 * s] }));
  const nostrils = [-1, 1].map((side) => E(side * 0.0062, -0.0285, -0.109, 0.0032, 0.0022, 0.0042));
  const mouth = E(0, -0.0502, -0.104, 0.0215, 0.0009, 0.008);
  const index = new PartIndex(parts, 0.03 * s, 0.02 * s);
  const base = index.field;
  const field = (p: Vec3) => {
    let d = base(p);
    for (const c of sockets) d = smax(d, -shapeDistance(p, c), 0.005 * s);
    for (const l of lids) d = smin(d, shapeDistance(p, l), 0.004 * s);
    for (const o of openings) d = smax(d, -shapeDistance(p, o), 0.0012 * s);
    for (const c of creases) d = smax(d, -shapeDistance(p, c), 0.0015 * s);
    for (const e of eyes) d = smin(d, shapeDistance(p, e), 0.0008 * s);
    for (const c of conchas) d = smax(d, -shapeDistance(p, c), 0.003 * s);
    for (const n of nostrils) d = smax(d, -shapeDistance(p, n), 0.0015 * s);
    d = smax(d, -shapeDistance(p, mouth), 0.0012 * s);
    return d;
  };
  const [lo, hi] = boundsOf(parts, 0.015 * s);
  const mesh = meshSdf(field, lo, hi, cell * fit.s);
  const count = mesh.positions.length / 3;
  const kit = new Float32Array(count * 4);
  const pat = new Float32Array(count * 4);
  for (let v = 0; v < count; v++) {
    const p = vert(mesh, v);
    const [x, y, z] = [p[0] / s, p[1] / s, p[2] / s];
    const ax = Math.abs(x);
    const side = x < 0 ? -1 : 1;
    const near = index.nearest(p);
    const around = Math.abs(Math.atan2(x, -z));

    // Eyes: white where the surface is the eyeball itself, the iris round the gaze (straight
    // ahead, turned in a touch).
    const q = sub([x, y, z], eyeAt(side));
    const onEye = 0.0005 - Math.abs(length(q) - EYE_R);
    const gaze = normalize([-side * 0.03, 0, -1]);
    const ahead = dot(q, gaze);
    const off = length(sub(q, scale(gaze, ahead)));
    const iris = ahead > 0 ? 1 - off / 0.0058 : -1;

    // Brows along the top of the eye sockets, heavier toward the nose.
    const browY = 0.0385 + 0.0035 * (1 - ((ax - 0.032) / 0.022) ** 2);
    const browHalf = 0.0045 - 0.0017 * Math.min(1, Math.max(0, (ax - 0.011) / 0.043));
    const brow = Math.min(browHalf - Math.abs(y - browY), ax - 0.011, 0.054 - ax, -0.075 - z);

    // Hairline: high on the forehead, down to the nape at the back, sideburns in front of the ears.
    let hair = -1;
    if (body.hair !== "bald") {
      const line = 0.094 - 0.125 * smoothstep(0.25 * Math.PI, 0.9 * Math.PI, around) - 0.04 * Math.exp(-(((around - 0.47 * Math.PI) / (0.07 * Math.PI)) ** 2));
      hair = y - line;
      if (near.tag === EAR) hair = Math.min(hair, -0.004);
      if (near.tag === HAIR && body.beard !== "full") hair = 0.01;
      if (near.tag === HAIR && (body.hair === "long" || body.hair === "ponytail") && z > 0.02) hair = 0.01;
    }
    let beard = -1;
    if (body.beard !== "none") {
      const topLine = -0.035 + 0.045 * smoothstep(0.3 * Math.PI, 0.5 * Math.PI, around);
      const main = Math.min(topLine - y, y + 0.108, (0.62 * Math.PI - around) * 0.07);
      const moustache = Math.min(0.026 - ax, y + 0.041, -0.031 - y, -0.095 - z);
      beard = Math.max(main, moustache);
      if (near.tag === HAIR && z < 0.02) beard = 0.01;
    }
    const lips = Math.min(0.01 * (1 - ((x / 0.021) ** 2 + ((y + 0.0502) / 0.0115) ** 2)), -0.094 - z);
    kit.set([onEye * s, onEye > 0 ? iris : -1, brow * s, hair], v * 4);
    pat.set([beard, lips, 0, REGION.head], v * 4);
  }
  return { ...mesh, kit, pat, ao: bakeOcclusion(mesh, field, s, [0.004, 0.009, 0.016, 0.024]) };
}

// ---------- Hands ----------

/**
 * A hand closed around a bar, in its bone's frame: y runs wrist to knuckles, the bar lies along x
 * under the palm, z points out of the back of the hand. Fingerless gloves stop halfway along the
 * fingers' first bones.
 */
export function buildHand(fit: Fit, side: number, cell = 0.003): KitMesh {
  const s = fit.s * (fit.body.form === "f" ? 0.93 : 1);
  const parts: Part[] = [];
  const PALM = 0;
  const PROXIMAL = 1;
  const DISTAL = 2;
  const THUMB_BASE = 3;
  const put = (shape: Shape, k: number, tag: number) => parts.push(part(shape, B.handR, k * s, tag));
  const P = (x: number, y: number, z: number): Vec3 => [x * s, y * s, z * s];
  const t = -side; // thumb side

  put({ kind: "box", c: P(0, 0.046, -0.002), f: LOCAL, h: [0.04 * s, 0.039 * s, 0.0125 * s], round: 0.011 * s }, 0.01, PALM);
  put(le(P(0, 0.052, 0.004), 0.037 * s, 0.038 * s, 0.011 * s), 0.01, PALM);
  put(le(P(t * 0.024, 0.03, -0.012), 0.019 * s, 0.027 * s, 0.016 * s), 0.012, PALM);
  put(le(P(-t * 0.03, 0.036, -0.009), 0.012 * s, 0.03 * s, 0.012 * s), 0.01, PALM);
  put(le(P(0, -0.006, 0), 0.031 * s, 0.03 * s, 0.021 * s), 0.012, PALM);
  put(lc(P(0, -0.04, 0), P(0, -0.006, 0), 0.023 * s, 0.026 * s), 0.01, PALM);

  // Fingers wrap around the bar's axis (y 0.062, z −0.03).
  const fingers: [number, number][] = [
    [t * 0.027, 0.96],
    [t * 0.009, 1],
    [-t * 0.009, 0.97],
    [-t * 0.026, 0.82],
  ];
  const deg = Math.PI / 180;
  for (const [x, len] of fingers) {
    const rho = 0.03 * len;
    const cy = 0.062 + (len - 1) * 0.02;
    const point = (a: number) => P(x, cy + rho * Math.cos(a * deg), -0.03 + rho * Math.sin(a * deg));
    const r = len < 0.9 ? 0.88 : 1;
    const joints = [point(60), point(-15), point(-75), point(-122)];
    const radii = [0.0098, 0.0088, 0.008, 0.0072].map((v) => v * r * s);
    for (let j = 0; j < 3; j++) put(lc(joints[j], joints[j + 1], radii[j], radii[j + 1]), 0.004, j === 0 ? PROXIMAL : DISTAL);
  }
  const thumb = [P(t * 0.022, 0.022, -0.012), P(t * 0.036, 0.046, -0.03), P(t * 0.03, 0.068, -0.046), P(t * 0.017, 0.08, -0.052)];
  const thumbR = [0.012, 0.0105, 0.0095, 0.0085].map((v) => v * s);
  for (let j = 0; j < 3; j++) put(lc(thumb[j], thumb[j + 1], thumbR[j], thumbR[j + 1]), 0.005, j === 0 ? THUMB_BASE : j === 1 ? PROXIMAL : DISTAL);

  const [lo, hi] = boundsOf(parts, 0.01 * s);
  const index = new PartIndex(parts, 0.025 * s, 0.015 * s);
  const mesh = meshSdf(index.field, lo, hi, cell * fit.s);
  const count = mesh.positions.length / 3;
  const kit = new Float32Array(count * 4);
  const pat = new Float32Array(count * 4);
  for (let v = 0; v < count; v++) {
    const p = vert(mesh, v);
    const near = index.nearest(p);
    let glove = 0.02;
    if (near.tag === DISTAL) glove = -0.02;
    else if (near.tag === PROXIMAL && near.shape.kind === "cone") {
      // Along the first finger bone: glove for the first 55 %.
      const ab = sub(near.shape.b, near.shape.a);
      const u = dot(sub(p, near.shape.a), ab) / dot(ab, ab);
      glove = (0.55 - u) * length(ab);
    }
    kit.set([-1, -1, -1, glove], v * 4);
    pat.set([0, 0, 0, REGION.hand], v * 4);
  }
  return { ...mesh, kit, pat, ao: bakeOcclusion(mesh, index.field, s, [0.003, 0.007, 0.013, 0.02]) };
}

// ---------- Shoes ----------

/** A road shoe in its foot bone's frame (x right, y forward, z up, ankle at the origin). */
export function buildShoe(fit: Fit, side: number, cell = 0.004): KitMesh {
  const s = fit.s;
  const parts: Part[] = [];
  const put = (shape: Shape, k: number, tag = 0) => parts.push(part(shape, B.footR, k, tag));
  const zb = -fit.ankleUp + 0.018;
  const ball = fit.ankleBack;
  const DIAL = 1;

  put({ kind: "box", c: [0, 0.06 * s, zb + 0.007], f: LOCAL, h: [0.135 * s, 0.044 * s, 0.0075], round: 0.0055 }, 0.008);
  put(le([side * 0.004, ball * 0.9, zb + 0.033], 0.047 * s, 0.085 * s, 0.031 * s), 0.02);
  put(le([side * 0.002, ball + 0.055 * s, zb + 0.025], 0.041 * s, 0.052 * s, 0.024 * s), 0.02);
  put(le([0, 0.025 * s, zb + 0.05], 0.042 * s, 0.075 * s, 0.045 * s), 0.02);
  put(le([0, -0.045 * s, zb + 0.052], 0.038 * s, 0.042 * s, 0.055 * s), 0.02);
  put(lc([0, -0.032 * s, zb + 0.06], [0, -0.012 * s, 0.005], 0.041 * s, 0.043 * s), 0.02);
  const dialAt: Vec3 = [side * 0.034 * s, 0.035 * s, zb + 0.083];
  const dialN = normalize([side * 0.45, 0.1, 0.9]);
  put(lc(dialAt, add(dialAt, scale(dialN, 0.009)), 0.014 * s, 0.013 * s), 0.003, DIAL);
  put({ kind: "box", c: [0, ball, zb - 0.005], f: LOCAL, h: [0.042 * s, 0.034 * s, 0.006], round: 0.004 }, 0.002);

  const [lo, hi] = boundsOf(parts, 0.012);
  const index = new PartIndex(parts, 0.03, 0.02);
  const mesh = meshSdf(index.field, lo, hi, cell * s);
  const count = mesh.positions.length / 3;
  const kit = new Float32Array(count * 4);
  const pat = new Float32Array(count * 4);
  const dial = parts.find((q) => q.tag === DIAL)!;
  for (let v = 0; v < count; v++) {
    const p = vert(mesh, v);
    kit.set([-1, -1, -1, zb + 0.0135 - p[2]], v * 4);
    pat.set([0.0015 - shapeDistance(p, dial.shape), 0, 0, REGION.shoe], v * 4);
  }
  return { ...mesh, kit, pat, ao: bakeOcclusion(mesh, index.field, s, [0.004, 0.009, 0.016, 0.024]) };
}

// ---------- Helmet ----------

/** A vented road helmet in the head bone's frame. */
export function buildHelmet(fit: Fit, cell = 0.0042): HelmetMesh {
  const s = fit.s * (fit.body.form === "f" ? 0.95 : 1);
  const P = (x: number, y: number, z: number): Vec3 => [x * s, y * s, z * s];
  const outer = le(P(0, 0.062, 0.014), 0.101 * s, 0.1 * s, 0.131 * s);
  const tail = le(P(0, 0.04, 0.1), 0.075 * s, 0.055 * s, 0.055 * s);
  const inner = le(P(0, 0.055, 0.01), 0.083 * s, 0.096 * s, 0.104 * s);
  // The shell's lower edge: level about 1.5 cm above the brows and the ears, dropping behind
  // them to the base of the skull.
  const cut = (p: Vec3) => (0.05 - 0.5 * Math.max(0, p[2] / s - 0.03)) * s - p[1];
  const shell = (p: Vec3) => smin(shapeDistance(p, outer), shapeDistance(p, tail), 0.03 * s);
  // Vents: slots through the shell in rows from front to back.
  const vents: Shape[] = [];
  const rows: [number, number[]][] = [
    [-0.075, [0.018, 0.052]],
    [-0.02, [0.03, 0.065]],
    [0.04, [0.025, 0.06]],
    [0.09, [0.03]],
  ];
  for (const [z, xs] of rows)
    for (const ax of xs)
      for (const side of [-1, 1]) {
        const x = side * ax;
        const q = 1 - (x / 0.101) ** 2 - ((z - 0.014) / 0.131) ** 2;
        if (q <= 0.05) continue;
        const y = 0.062 + 0.1 * Math.sqrt(q);
        const n = normalize([x / 0.101 ** 2, (y - 0.062) / 0.1 ** 2, (z - 0.014) / 0.131 ** 2]);
        vents.push({ kind: "ellipsoid", c: P(x, y, z), f: frameFrom(n, [1, 0, 0]), r: [0.03 * s, 0.0085 * s, 0.024 * s] });
      }
  const field = (p: Vec3) => {
    let d = smax(shell(p), -shapeDistance(p, inner), 0.004 * s);
    d = smax(d, cut(p), 0.006 * s);
    for (const v of vents) d = smax(d, -shapeDistance(p, v), 0.003 * s);
    return d;
  };
  const mesh = meshSdf(field, P(-0.12, -0.04, -0.15), P(0.12, 0.18, 0.18), cell * fit.s);
  const count = mesh.positions.length / 3;
  const zone = new Float32Array(count * 3);
  for (let v = 0; v < count; v++) {
    const p = vert(mesh, v);
    const [x, y, z] = [p[0] / s, p[1] / s, p[2] / s];
    const surface = 0.003 * s - Math.abs(shell(p));
    const stripe = Math.max(0.007 - Math.abs(y - (0.052 - 0.2 * z)), 0.006 - Math.abs(x));
    zone.set([surface, stripe, 0.008 * s + cut(p)], v * 3);
  }
  return { ...mesh, zone };
}

/** Every rider surface for a fit, posed at its bind pose. */
export function buildRider(fit: Fit, bind: Pose): RiderMeshes {
  return {
    body: buildBody(fit, bind),
    head: buildHead(fit),
    hands: [buildHand(fit, -1), buildHand(fit, 1)],
    shoes: [buildShoe(fit, -1), buildShoe(fit, 1)],
    helmet: buildHelmet(fit),
  };
}

