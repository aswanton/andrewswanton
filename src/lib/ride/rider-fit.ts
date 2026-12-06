// A rider's proportions, a bike set up to fit them, and the pose of their skeleton at any point
// in the pedal stroke. Pure maths, so it can be tested in Node.
//
// Coordinates are the bike's: forward is −Z, up is +Y, the rider's right is +X, and the tyres
// touch y = 0. Bike-fit targets come from fitting and motion-capture studies:
// - knee bent about 33° at the bottom of the stroke;
// - torso 40–50° above horizontal on the hoods;
// - elbows bent 15–35°;
// - foot level at 3 o'clock and 10–15° toe-down at the bottom.
// Segment lengths are fractions of standing height (Drillis and Contini).
import { add, cross, dot, length, lerp3, normalize, scale, sub, type Vec3 } from "./sdf.ts";

export interface Body {
  /** Standing height, metres. */
  height: number;
  /** Muscle size: 0.92 lean … 1.1 muscular. */
  build: number;
  form: "m" | "f";
  /** 0 relaxed … 1 racy: a lower, longer reach to the bars. */
  posture: number;
  hair: "bald" | "crop" | "short" | "long" | "ponytail";
  beard: "none" | "stubble" | "full";
}

export const B = {
  pelvis: 0,
  abdomen: 1,
  chest: 2,
  neck: 3,
  head: 4,
  upperL: 5,
  upperR: 6,
  foreL: 7,
  foreR: 8,
  handL: 9,
  handR: 10,
  thighL: 11,
  thighR: 12,
  shinL: 13,
  shinR: 14,
  footL: 15,
  footR: 16,
} as const;
export const BONE_COUNT = 17;

/** A bone's frame: origin at its joint, y along the bone, z = x × y; `s` scales x and z (breathing). */
export interface Frame3 {
  o: Vec3;
  x: Vec3;
  y: Vec3;
  z: Vec3;
  s: number;
}

export type Grip = "hoods" | "tops" | "drops";

export interface Fit {
  body: Body;
  /** Height relative to a 1.78 m rider. */
  s: number;
  thigh: number;
  shin: number;
  upper: number;
  fore: number;
  /** Ankle joint above the pedal axle (along the sole's normal) and behind it (along the foot). */
  ankleUp: number;
  ankleBack: number;
  hipHalf: number;
  shoulderHalf: number;
  spine: [number, number, number];
  neck: number;
  crank: number;
  /** Distance of each foot's centre from the bike's centre line. */
  pedalX: number;
  wheel: number;
  bb: Vec3;
  rearAxle: Vec3;
  frontAxle: Vec3;
  /** Saddle: where the sit bones rest, and the seat tube's direction. */
  sit: Vec3;
  seatDir: Vec3;
  saddleHeight: number;
  hip: Vec3;
  standHip: Vec3;
  seatTop: Vec3;
  headTop: Vec3;
  headBottom: Vec3;
  /** Steering axis, pointing up the head tube. */
  steer: Vec3;
  stemStart: Vec3;
  /** Bar clamp centre. */
  bar: Vec3;
  barHalf: number;
  /** Right-hand grip points (the axis of whatever the hand holds); the left mirrors x. */
  grips: Record<Grip, Vec3>;
}

export interface PoseInput {
  /** Right crank angle: 0 at the top, increasing as it turns forwards. */
  crank: number;
  stand: number;
  tops: number;
  drops: number;
  /** The bike's roll under a standing rider; the body leans against it to stay upright. */
  roll: number;
  /** Breathing phase and depth (0–1). */
  breath: number;
  breathDepth: number;
  lookYaw: number;
  lookPitch: number;
  /** Effort, 0–1: how much the hips and shoulders move with each stroke. */
  effort: number;
}

export const BIND_INPUT: PoseInput = {
  crank: Math.PI / 2,
  stand: 0,
  tops: 0,
  drops: 0,
  roll: 0,
  breath: 0,
  breathDepth: 0,
  lookYaw: 0,
  lookPitch: 0,
  effort: 0,
};

export interface Pose {
  frames: Frame3[];
  /** Pedal axle centres and the pedals' toe-down angles: left, right. */
  pedals: [Vec3, Vec3];
  pedalPitch: [number, number];
  /** Between the eyes. */
  eye: Vec3;
}

const DEG = Math.PI / 180;
/** Unit vector at angle a above horizontal, pointing forwards. */
const dirAt = (a: number): Vec3 => [0, Math.sin(a), -Math.cos(a)];
/** Perpendicular to dirAt(a), on the underside (a leaning torso's chest). */
const belowAt = (a: number): Vec3 => [0, -Math.cos(a), -Math.sin(a)];
const orth = (v: Vec3, axis: Vec3): Vec3 => sub(v, scale(axis, dot(v, axis)));
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const rotY = (v: Vec3, a: number): Vec3 => [v[0] * Math.cos(a) + v[2] * Math.sin(a), v[1], -v[0] * Math.sin(a) + v[2] * Math.cos(a)];

/** Frame with y along `y` and x as close to `xHint` as possible. */
export function frameXY(o: Vec3, y: Vec3, xHint: Vec3, s = 1): Frame3 {
  const yy = normalize(y);
  let x = orth(xHint, yy);
  if (length(x) < 1e-6) x = orth([0, 0, 1], yy);
  x = normalize(x);
  return { o, x, y: yy, z: cross(x, yy), s };
}

/** Frame with y along `y` and z as close to `zHint` as possible. */
export function frameYZ(o: Vec3, y: Vec3, zHint: Vec3): Frame3 {
  const yy = normalize(y);
  const z = normalize(orth(zHint, yy));
  return { o, x: cross(yy, z), y: yy, z, s: 1 };
}

/** Two-bone IK: the middle joint, bending towards `pole`, and the bend's hinge axis (axis × bend). */
export function solveLimb(root: Vec3, end: Vec3, l1: number, l2: number, pole: Vec3) {
  const span = sub(end, root);
  const raw = length(span);
  const axis = scale(span, 1 / (raw || 1));
  const d = clamp(raw, Math.abs(l1 - l2) + 1e-4, l1 + l2 - 1e-4);
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const up = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const bend = normalize(orth(pole, axis));
  return { joint: add(add(root, scale(axis, along)), scale(bend, up)), hinge: cross(axis, bend) };
}

/** Degrees the foot points toe-down at crank angle phi: level at 3 o'clock, most toe-down on the back stroke. */
export const toeDown = (phi: number) => (11 - 4 * Math.cos(phi) - 11 * Math.sin(phi)) * DEG;

interface FootFit {
  bb: Vec3;
  crank: number;
  pedalX: number;
  ankleUp: number;
  ankleBack: number;
}

function footAt(f: FootFit, phi: number, side: number, stand: number) {
  const pedal: Vec3 = [side * f.pedalX, f.bb[1] + Math.cos(phi) * f.crank, f.bb[2] - Math.sin(phi) * f.crank];
  const pitch = toeDown(phi) * (1 - 0.35 * stand);
  const fwd: Vec3 = [0, -Math.sin(pitch), -Math.cos(pitch)];
  const up: Vec3 = [0, Math.cos(pitch), -Math.sin(pitch)];
  const ankle = add(add(pedal, scale(fwd, -f.ankleBack)), scale(up, f.ankleUp));
  return { pedal, pitch, fwd, ankle };
}

/** Where each hand's frame sits for a grip; y runs wrist to knuckles, z out of the back of the hand. */
function handAxes(grip: Grip, side: number): [Vec3, Vec3] {
  if (grip === "hoods") return [[0.08 * side, -0.38, -0.92], [0.75 * side, 0.66, 0]];
  if (grip === "tops") return [[0.02 * side, -0.3, -0.95], [0, 0.95, -0.3]];
  return [[0.05 * side, -0.6, -0.8], [side, 0.1, 0]];
}

/** Torso segment angles (pelvis, lumbar, thoracic) for an overall lean alpha: a rounded back. */
const spineAngles = (alpha: number): [number, number, number] => [alpha + 26 * DEG, alpha + 6 * DEG, alpha - 10 * DEG];

function spinePoints(fit: Fit, P: Vec3, alpha: number) {
  const a = spineAngles(alpha);
  const p1 = add(P, scale(dirAt(a[0]), fit.spine[0]));
  const p2 = add(p1, scale(dirAt(a[1]), fit.spine[1]));
  const n = add(p2, scale(dirAt(a[2]), fit.spine[2]));
  return { a, pts: [P, p1, p2, n] as Vec3[] };
}

function rightShoulder(fit: Fit, P: Vec3, alpha: number): Vec3 {
  const { a, pts } = spinePoints(fit, P, alpha);
  return add(add(add(pts[3], [fit.shoulderHalf, 0, 0]), scale(dirAt(a[2]), -0.05 * fit.s)), scale(belowAt(a[2]), 0.03 * fit.s));
}

const armSpan = (fit: Fit, bendDeg: number) => Math.sqrt(fit.upper ** 2 + fit.fore ** 2 + 2 * fit.upper * fit.fore * Math.cos(bendDeg * DEG));

/** The torso lean that puts the shoulders an arm's length (with the elbows bent) from the wrists. */
function solveTorso(fit: Fit, P: Vec3, wrist: Vec3, bendDeg: number) {
  const want = armSpan(fit, bendDeg);
  const gap = (alpha: number) => length(sub(rightShoulder(fit, P, alpha), wrist)) - want;
  let lo = -5 * DEG;
  let hi = 85 * DEG;
  if (gap(lo) > 0) return lo;
  if (gap(hi) < 0) return hi;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (gap(mid) < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function wristFor(fit: Fit, grip: Vec3, y: Vec3, z: Vec3) {
  return add(add(grip, scale(y, -0.062 * fit.s)), scale(z, 0.028 * fit.s));
}

/** Proportions from the body, then a bike built around them. */
export function fitRider(body: Body): Fit {
  const H = body.height;
  const s = H / 1.78;
  const female = body.form === "f";
  const thigh = 0.245 * H;
  const shin = 0.246 * H;
  const upper = 0.186 * H * (female ? 0.98 : 1);
  const fore = 0.146 * H * (female ? 0.97 : 1);
  const ankleUp = 0.039 * H + 0.022;
  const ankleBack = 0.074 * H;
  const hipHalf = (female ? 0.053 : 0.05) * H;
  const shoulderHalf = (female ? 0.091 : 0.1) * H * (0.97 + 0.3 * (body.build - 1));
  const trunk = 0.275 * H;
  const spine: [number, number, number] = [0.22 * trunk, 0.34 * trunk, 0.44 * trunk];
  const neck = 0.07 * H;
  const crank = clamp(Math.round((0.17 + (H - 1.7) * 0.025) / 0.0025) * 0.0025, 0.165, 0.175);
  const wheel = 0.34;
  const bb: Vec3 = [0, 0.27, 0];
  const foot: FootFit = { bb, crank, pedalX: 0.1, ankleUp, ankleBack };

  // Saddle height: the knee bent 33° with the pedal at the bottom.
  const seatDir: Vec3 = [0, Math.sin(73.5 * DEG), Math.cos(73.5 * DEG)];
  const hipOffset: Vec3 = [0, 0.085 * s, -0.035 * s];
  const bottom = footAt(foot, Math.PI, 1, 0).ankle;
  const legReach = Math.sqrt(thigh ** 2 + shin ** 2 + 2 * thigh * shin * Math.cos(33 * DEG));
  const hipAt = (L: number) => add(add(bb, scale(seatDir, L)), hipOffset);
  let lo = 0.3;
  let hi = 1.2;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    const h = hipAt(mid);
    if (Math.hypot(h[1] - bottom[1], h[2] - bottom[2]) < legReach) lo = mid;
    else hi = mid;
  }
  const saddleHeight = (lo + hi) / 2;
  const sit = add(bb, scale(seatDir, saddleHeight));
  const hip = hipAt(saddleHeight);

  // Out of the saddle the hips sit over the cranks with the legs nearly straight at the bottom.
  const standBottom = footAt(foot, Math.PI, 1, 1).ankle;
  const standZ = 0.03 * s;
  const standHip: Vec3 = [0, standBottom[1] + Math.sqrt((0.98 * (thigh + shin)) ** 2 - (standZ - standBottom[2]) ** 2), standZ];

  // Hoods: reach and drop from the saddle grow with height and with a racier posture.
  const barHalf = clamp(Math.round((shoulderHalf + 0.02) * 100) / 100, 0.18, 0.22);
  const hood: Vec3 = [barHalf, sit[1] - (0.03 + 0.08 * body.posture) * s, -(0.32 + 0.03 * body.posture) * H];
  const bar: Vec3 = [0, hood[1] - 0.03, hood[2] + 0.085];
  const grips: Record<Grip, Vec3> = {
    hoods: hood,
    tops: [0.6 * barHalf, bar[1], bar[2] + 0.002],
    drops: [barHalf + 0.012, bar[1] - 0.125, bar[2] + 0.005],
  };

  // Front end: stem, spacers, head tube and fork, back from the bars.
  const steer: Vec3 = [0, Math.sin(73 * DEG), Math.cos(73 * DEG)];
  const stemLength = clamp(0.1 + (H - 1.7) * 0.1, 0.08, 0.13);
  const stem = scale(dirAt(8 * DEG), stemLength);
  const fork = 0.37;
  const rake = 0.045;
  const forward: Vec3 = [0, steer[2], -steer[1]];
  const headBottomY = wheel + fork * steer[1] - rake * forward[1];
  let stemStart = sub(bar, stem);
  let headTop = sub(stemStart, scale(steer, 0.032));
  let headLength = (headTop[1] - headBottomY) / steer[1];
  if (headLength < 0.09) {
    // Very low bars: keep a real head tube and angle the stem down to reach them.
    headLength = 0.09;
    headTop = [0, headBottomY + 0.09 * steer[1], headTop[2] - (headTop[1] - headBottomY - 0.09 * steer[1]) * (steer[2] / steer[1])];
    stemStart = add(headTop, scale(steer, 0.032));
  }
  const headBottom = sub(headTop, scale(steer, headLength));
  const frontAxle = add(sub(headBottom, scale(steer, fork)), scale(forward, rake));
  const seatTopLength = Math.min(saddleHeight - 0.12, (headTop[1] - 0.045 * s - bb[1]) / seatDir[1]);
  const seatTop = add(bb, scale(seatDir, seatTopLength));

  return {
    body,
    s,
    thigh,
    shin,
    upper,
    fore,
    ankleUp,
    ankleBack,
    hipHalf,
    shoulderHalf,
    spine,
    neck,
    crank,
    pedalX: foot.pedalX,
    wheel,
    bb,
    rearAxle: [0, wheel, 0.405],
    frontAxle,
    sit,
    seatDir,
    saddleHeight,
    hip,
    standHip,
    seatTop,
    headTop,
    headBottom,
    steer,
    stemStart,
    bar,
    barHalf,
    grips,
  };
}

/** The skeleton for one moment: feet on the pedals, hands on the bars, everything between solved. */
export function solvePose(fit: Fit, q: PoseInput): Pose {
  const s = fit.s;
  const frames: Frame3[] = new Array(BONE_COUNT);
  const X: Vec3 = [1, 0, 0];
  const stand = q.stand;
  const stroke = Math.sin(q.crank);

  const feet = [-1, 1].map((side) => footAt(fit, q.crank + (side < 0 ? Math.PI : 0), side, stand));

  // Hands on the bars: a blend of the three grips.
  const wTops = clamp(q.tops, 0, 1);
  const wDrops = clamp(q.drops, 0, 1 - wTops);
  const wHoods = 1 - wTops - wDrops;
  const hands = [-1, 1].map((side) => {
    let g: Vec3 = [0, 0, 0];
    let y: Vec3 = [0, 0, 0];
    let z: Vec3 = [0, 0, 0];
    for (const [grip, w] of [["hoods", wHoods], ["tops", wTops], ["drops", wDrops]] as [Grip, number][]) {
      if (w <= 0) continue;
      const at = fit.grips[grip];
      const [hy, hz] = handAxes(grip, side);
      g = add(g, scale([side * at[0], at[1], at[2]], w));
      y = add(y, scale(hy, w));
      z = add(z, scale(hz, w));
    }
    const frame = frameYZ(g, y, z);
    const wrist = wristFor(fit, g, frame.y, frame.z);
    frame.o = wrist;
    return frame;
  });

  // Hips over the saddle (or the cranks when standing), the torso leaning to reach the bars.
  const P0 = lerp3(fit.hip, fit.standHip, stand);
  const bend = 20 * wHoods + 14 * wTops + 34 * wDrops + 14 * stand;
  const alpha = solveTorso(fit, P0, hands[1].o, bend);
  const { a, pts } = spinePoints(fit, P0, alpha);
  // Standing, the hips swing over the pushing pedal; the whole body leans against the bike's roll.
  const sway = 0.03 * stand * stroke;
  const spineAt = pts.map((p): Vec3 => [p[0] + sway * (1 - (p[1] - P0[1]) * 2) - p[1] * q.roll * 0.9, p[1], p[2]]);
  const breathe = 1 + 0.018 * q.breathDepth * Math.sin(q.breath);
  const lift = 0.004 * q.breathDepth * Math.sin(q.breath) * s;

  // Pelvis tilts a little with each stroke (the pushing side drops), more when standing.
  const tilt = -stroke * (0.02 + 0.03 * q.effort + 0.05 * stand) + q.roll * 0.5;
  const twist = stroke * (0.015 + 0.03 * q.effort + 0.06 * stand);
  frames[B.pelvis] = frameXY(spineAt[0], sub(spineAt[1], spineAt[0]), [Math.cos(tilt), Math.sin(tilt), 0]);
  frames[B.abdomen] = frameXY(spineAt[1], sub(spineAt[2], spineAt[1]), [Math.cos(tilt * 0.4), Math.sin(tilt * 0.4), 0]);
  const chestX: Vec3 = [Math.cos(twist), Math.sin(q.roll * 0.6), Math.sin(twist)];
  frames[B.chest] = frameXY(spineAt[2], sub(spineAt[3], spineAt[2]), chestX, breathe);

  // Neck extended so the eyes look up the road; head turns for an occasional look around.
  const N = spineAt[3];
  const neckAngle = clamp(a[2] + 40 * DEG, 45 * DEG, 82 * DEG);
  const neckDir = normalize(add(dirAt(neckAngle), [-q.roll * 0.4, 0, 0]));
  const pivot = add(N, scale(neckDir, fit.neck));
  frames[B.neck] = frameXY(N, neckDir, X);
  const pitch = 12 * DEG + q.lookPitch;
  const headUp = rotY([0, Math.cos(pitch), -Math.sin(pitch)], q.lookYaw);
  frames[B.head] = frameXY(pivot, headUp, rotY([Math.cos(q.roll), -Math.sin(q.roll), 0], q.lookYaw));
  const head = frames[B.head];
  const eye = add(add(pivot, scale(head.y, 0.03 * s)), scale(head.z, -0.09 * s));

  // Arms: shoulders from the chest, elbows bent outwards.
  const chest = frames[B.chest];
  for (const side of [-1, 1]) {
    const k = side < 0 ? 0 : 1;
    const shoulder = add(add(add(add(N, scale(chest.x, side * fit.shoulderHalf)), scale(chest.y, -0.05 * s)), scale(chest.z, -0.03 * s)), [0, lift, 0]);
    const wrist = hands[k].o;
    const { joint: elbow, hinge } = solveLimb(shoulder, wrist, fit.upper, fit.fore, [side * 0.65, -0.35, 0.6]);
    const x = scale(hinge, -1);
    frames[side < 0 ? B.upperL : B.upperR] = frameXY(shoulder, sub(elbow, shoulder), x);
    frames[side < 0 ? B.foreL : B.foreR] = frameXY(elbow, sub(wrist, elbow), x);
    frames[side < 0 ? B.handL : B.handR] = hands[k];
  }

  // Legs: hips to the ankles, knees tracking forwards over the feet.
  const pelvis = frames[B.pelvis];
  for (const side of [-1, 1]) {
    const k = side < 0 ? 0 : 1;
    const hipJoint = add(spineAt[0], scale(pelvis.x, side * fit.hipHalf));
    const { ankle, fwd } = feet[k];
    const { joint: knee, hinge } = solveLimb(hipJoint, ankle, fit.thigh, fit.shin, [side * 0.12, 0.1, -1]);
    frames[side < 0 ? B.thighL : B.thighR] = frameXY(hipJoint, sub(knee, hipJoint), hinge);
    frames[side < 0 ? B.shinL : B.shinR] = frameXY(knee, sub(ankle, knee), hinge);
    frames[side < 0 ? B.footL : B.footR] = frameXY(ankle, fwd, X);
  }

  return {
    frames,
    pedals: [feet[0].pedal, feet[1].pedal],
    pedalPitch: [feet[0].pitch, feet[1].pitch],
    eye,
  };
}

/** Angle in degrees between two directions. */
export const angleBetween = (a: Vec3, b: Vec3) => Math.acos(clamp(dot(normalize(a), normalize(b)), -1, 1)) / DEG;
