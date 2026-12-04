// The animals themselves: proportions, markings and extras (antlers, horns, manes, trunks, fins)
// for each species, from field-guide measurements. Bodies are built by creatures.ts.
import * as THREE from "three";
import {
  R,
  lin,
  mixRgb,
  shade,
  smooth,
  quadruped,
  bird,
  swimmer,
  finSurface,
  tubeAlong,
  cubic,
  curve,
  only,
  jointWeights,
  sweep,
  loft,
  type Rgb,
  type Paint,
  type QuadBuild,
  type Template,
  type FinKit,
} from "./creatures";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);

// ---------- Painting helpers ----------

function hash3(x: number, y: number, z: number) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function noise3(x: number, y: number, z: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const sz = fz * fz * (3 - 2 * fz);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(ix + dx, iy + dy, iz + dz);
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), sx), l(c(0, 1, 0), c(1, 1, 0), sx), sy),
    l(l(c(0, 0, 1), c(1, 0, 1), sx), l(c(0, 1, 1), c(1, 1, 1), sx), sy),
    sz,
  );
}

/** How much a surface faces down (belly), up (back), or in towards the body (inside of a leg). */
const under = (n: THREE.Vector3, a = -0.25, b = -0.7) => smooth(a, b, n.y);
const dorsal = (n: THREE.Vector3, a = 0.3, b = 0.85) => smooth(a, b, n.y);
const inside = (p: THREE.Vector3, n: THREE.Vector3) => (p.x * n.x < 0 ? smooth(0.2, 0.8, Math.abs(n.x)) : 0);
const mottle = (p: THREE.Vector3, f: number, amount: number) => 1 + (noise3(p.x * f + 11, p.y * f + 7, p.z * f + 3) - 0.5) * amount;

const BLACK = lin(0x15110e);
const NOSE = lin(0x1c1816);
const HOOF = lin(0x2a2420);
const antlerColour = (t: number) => mixRgb(lin(0x5e4a36), lin(0xdcd0b8), smooth(0.2, 0.95, t));

// ---------- Extras ----------

interface AntlerSpec {
  /** Beam control points and tip, relative to the pedicle, for the right antler (x mirrored for the left). */
  beam: [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  radius: number;
  /** Tines: position along the beam (0..1), direction, length. */
  tines: [number, THREE.Vector3, number][];
  /** Moose-style palm: span and chord directions, size. */
  palm?: { at: number; span: THREE.Vector3; chord: THREE.Vector3; width: number; points: number };
  /** Caribou brow shovel: a small palm reaching forward over the face. */
  shovel?: number;
}

function pedicle(q: QuadBuild, side: number) {
  return q.headAt(0.1).addScaledVector(q.headUp, q.spec.head.height * 0.72).add(V(side * q.spec.head.width * 0.5, 0, 0));
}

function antlers(q: QuadBuild, a: AntlerSpec) {
  const head = only(q.bones.head);
  for (const side of [-1, 1]) {
    const m = (v: THREE.Vector3) => V(v.x * side, v.y, v.z);
    const base = pedicle(q, side);
    const pts = cubic(base, base.clone().add(m(a.beam[0])), base.clone().add(m(a.beam[1])), base.clone().add(m(a.beam[2])), 12);
    const radii = pts.map((_, i) => a.radius * (i === 0 ? 1.3 : 1 - 0.6 * (i / 12)));
    tubeAlong(q.skin, pts, radii, 7, UP, head, R.horn, 1, 2);
    for (const [s, dir, length] of a.tines) {
      const start = pts[Math.round(s * 12)];
      const d = m(dir).normalize();
      const tip = start.clone().addScaledVector(d, length);
      const mid = start.clone().addScaledVector(d, length * 0.5).add(V(0, length * 0.08, 0));
      const tine = curve(start, mid, tip, 4);
      tubeAlong(q.skin, tine, tine.map((_, i) => a.radius * (0.7 - 0.13 * i) * (1 - s * 0.4) + 0.002), 6, UP, head, R.horn, 1, 2);
    }
    if (a.palm) {
      const root = pts[Math.round(a.palm.at * 12)];
      const span = m(a.palm.span);
      const chord = m(a.palm.chord);
      const w = a.palm.width;
      finSurface(q.skin, root, span, chord, [
        [0, w * 0.45, 0, a.radius * 0.7],
        [0.3, w * 0.9, w * 0.08, a.radius * 0.5],
        [0.65, w, w * 0.05, a.radius * 0.45],
        [0.9, w * 0.75, 0, a.radius * 0.4],
        [1, w * 0.35, -w * 0.05, a.radius * 0.3],
      ], head, R.horn, 2);
      // Points round the outer rim.
      const C = chord.clone().addScaledVector(span.clone().normalize(), -chord.dot(span.clone().normalize())).normalize();
      for (let i = 0; i < a.palm.points; i++) {
        const k = i / (a.palm.points - 1);
        const s = 0.35 + k * 0.65;
        const along = (k - 0.5) * w * 0.9;
        const start = root.clone().addScaledVector(span, s).addScaledVector(C, along + w * 0.4 * (1 - Math.abs(k - 0.5)));
        const dir = C.clone().multiplyScalar(0.6).add(span.clone().normalize()).add(V(0, 0.7, 0)).normalize();
        const tine = [start, start.clone().addScaledVector(dir, w * 0.22)];
        tubeAlong(q.skin, tine, [a.radius * 0.45, a.radius * 0.12], 5, UP, head, R.horn, 1, 2);
      }
    }
    if (a.shovel) {
      const root = pts[1];
      finSurface(q.skin, root, V(0, -0.15, 1).multiplyScalar(a.shovel), V(side, 0.6, 0), [
        [0, a.shovel * 0.12, 0, a.radius * 0.5],
        [0.5, a.shovel * 0.3, 0, a.radius * 0.4],
        [0.9, a.shovel * 0.38, 0, a.radius * 0.3],
        [1, a.shovel * 0.2, 0, a.radius * 0.2],
      ], head, R.horn, 2);
    }
  }
}

/** Horns: a ringed, tapering tube along a curve. */
function horns(q: QuadBuild, controls: [THREE.Vector3, THREE.Vector3, THREE.Vector3], radius: number, rings = 0, at = 0.12) {
  const head = only(q.bones.head);
  for (const side of [-1, 1]) {
    const m = (v: THREE.Vector3) => V(v.x * side, v.y, v.z);
    const base = q.headAt(at).addScaledVector(q.headUp, q.spec.head.height * 0.6).add(V(side * q.spec.head.width * 0.42, 0, 0));
    const pts = cubic(base.clone().addScaledVector(q.headUp, -radius), base.clone().add(m(controls[0])), base.clone().add(m(controls[1])), base.clone().add(m(controls[2])), 16);
    const radii = pts.map((_, i) => {
      const s = i / 16;
      const ridge = rings && s < 0.75 ? 1 + 0.12 * Math.max(0, Math.sin(s * rings * Math.PI * 2)) : 1;
      return Math.max(0.002, radius * (1 - s * 0.88) * ridge);
    });
    tubeAlong(q.skin, pts, radii, 8, UP, head, R.horn, 1, 2);
  }
}

/** A mane along the crest of the neck: an arc of hair from angle a0 to a1 round the neck, `depth` thick. */
function mane(q: QuadBuild, a0: number, a1: number, depth: (s: number) => number, from = 0.08, to = 1) {
  const rings = q.neckRings.slice(1);
  const sections: THREE.Vector3[][] = [];
  const steps = 7;
  for (let k = 0; k < rings.length; k++) {
    const s = k / (rings.length - 1);
    if (s < from - 1e-6 || s > to + 1e-6) continue;
    const ring = rings[k];
    const prev = rings[Math.max(0, k - 1)].c;
    const next = rings[Math.min(rings.length - 1, k + 1)].c;
    const T = next.clone().sub(prev).normalize();
    const S = new THREE.Vector3().crossVectors(UP, T).normalize();
    const U = new THREE.Vector3().crossVectors(T, S).normalize();
    const point = (a: number, grow: number) => {
      const up = Math.cos(a) >= 0 ? ring.up : ring.down;
      const off = S.clone().multiplyScalar(Math.sin(a) * ring.w).addScaledVector(U, Math.cos(a) * up);
      const n = S.clone().multiplyScalar(Math.sin(a) / ring.w).addScaledVector(U, Math.cos(a) / up).normalize();
      return ring.c.clone().add(off).addScaledVector(n, grow);
    };
    const d = depth(s);
    const outer: THREE.Vector3[] = [];
    const inner: THREE.Vector3[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps;
      const edge = Math.sin((Math.PI * i) / steps);
      outer.push(point(a, d * (0.35 + 0.65 * edge) + 0.004));
      inner.push(point(a, -0.01));
    }
    sections.push([...outer, ...inner.reverse()]);
  }
  const b = q.bones;
  sweep(q.skin, sections, (t) => jointWeights(from + (to - from) * t, [0.12, 0.55, 0.97], [b.chest, b.neck1, b.neck2, b.head], 0.12), R.mane);
}

// ---------- Hoofed animals ----------

/** White-tailed deer: v 0/1 summer red coat, 2/3 winter grey-brown; odd variants are bucks. */
function deer(v: number): Template {
  const buck = v % 2 === 1;
  const coat = lin(v < 2 ? 0x9a5a32 : 0x6e5a48);
  const white = lin(0xf0ece4);
  return quadruped({
    withers: 0.95, croup: 0.98, length: 1.05, depth: 0.42, width: 0.16, tuck: 1.3,
    neck: { length: 0.42, angle: 0.85, angleEnd: 0.6, thick: 0.14, width: 0.078, top: 0.07, crest: buck ? 0.18 : 0.05 },
    head: { length: 0.31, width: 0.066, height: 0.08, angle: 1.0, muzzle: 0.55 },
    ears: { length: 0.15, width: 0.045, out: 0.95, back: 0.25 },
    legs: { thigh: 0.1, arm: 0.05, cannon: 0.014, knee: 0.36, hock: 0.42, fetlock: 0.09, foot: "hoof", spread: 0.09 },
    tail: { length: 0.22, base: 0.035, tip: 0.04, hang: 1.15, bushy: true },
    gait: "walk",
    surface: "coat",
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      if (region === R.horn) return antlerColour(t);
      let c = shade(coat, mottle(p, 7, 0.14) * (0.86 + 0.14 * (1 - dorsal(n))));
      switch (region) {
        case R.torso:
          c = mixRgb(c, white, under(n, -0.4, -0.8));
          break;
        case R.neck:
          c = mixRgb(c, white, smooth(0.72, 0.85, t) * under(n, 0, -0.5));
          break;
        case R.head:
          if (t > 0.94) return NOSE;
          c = mixRgb(c, white, smooth(0.78, 0.84, t) * (1 - smooth(0.88, 0.92, t)) * (1 - dorsal(n, 0.2, 0.6)));
          c = mixRgb(c, white, smooth(0.45, 0.7, t) * under(n, -0.3, -0.7));
          c = mixRgb(c, shade(coat, 0.7), smooth(0.5, 0.9, t) * dorsal(n, 0.3, 0.8));
          break;
        case R.ear:
          c = mixRgb(c, lin(0xd8cfc2), smooth(0.2, 0.7, n.z) * (1 - smooth(0.85, 0.95, t)));
          c = mixRgb(c, shade(coat, 0.5), smooth(0.85, 0.98, t));
          break;
        case R.frontLeg:
        case R.hindLeg:
          c = mixRgb(c, white, inside(p, n) * smooth(0.6, 0.35, p.y));
          c = mixRgb(c, mixRgb(coat, lin(0x9a8a78), 0.4), smooth(0.45, 0.2, p.y));
          if (p.y < 0.035) return HOOF;
          break;
        case R.tail:
          c = mixRgb(c, white, smooth(0.1, -0.3, n.y));
          break;
      }
      return c;
    },
    extras: buck
      ? (q) =>
          antlers(q, {
            // Main beam grows back and out, then sweeps forward; tines rise straight up off it.
            beam: [V(0.12, 0.08, -0.12), V(0.26, 0.16, 0.0), V(0.16, 0.2, 0.22)],
            radius: 0.016,
            tines: [
              [0.08, V(0.1, 1, 0.3), 0.07],
              [0.45, V(0.05, 1, 0.05), 0.17],
              [0.68, V(-0.05, 1, 0.1), 0.15],
              [0.86, V(-0.1, 1, 0.2), 0.1],
            ],
          })
      : undefined,
  });
}

/** Moose: v 0 cow, 1 bull with palmate antlers. */
function moose(v: number): Template {
  const bull = v === 1;
  const coat = lin(0x33251b);
  const legs = lin(0xa89a88);
  return quadruped({
    withers: 1.85, croup: 1.68, length: 1.75, depth: 0.82, width: 0.33,
    hump: { z: 0.62, height: 0.14, length: 0.7 },
    neck: { length: 0.72, angle: 0.5, angleEnd: 0.3, thick: 0.32, width: 0.2, top: 0.2, crest: 0.22 },
    head: { length: 0.7, width: 0.12, height: 0.15, angle: 0.95, muzzle: 1.05, drop: 0.07, jowl: 1.1 },
    ears: { length: 0.26, width: 0.075, out: 1.05, back: 0.4 },
    legs: { thigh: 0.2, arm: 0.09, cannon: 0.03, knee: 0.37, hock: 0.4, fetlock: 0.075, foot: "hoof", spread: 0.19 },
    tail: { length: 0.12, base: 0.05, tip: 0.04, hang: 1.2 },
    gait: "walk",
    surface: "fur",
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      if (region === R.horn) return mixRgb(lin(0x5a4a38), lin(0xb4a284), smooth(0.0, 0.9, t));
      let c = shade(coat, mottle(p, 4, 0.18) * (0.9 + 0.2 * dorsal(n)));
      switch (region) {
        case R.head:
          c = mixRgb(c, lin(0x5a4636), smooth(0.55, 0.9, t));
          if (t > 0.97) return NOSE;
          break;
        case R.frontLeg:
        case R.hindLeg:
          c = mixRgb(c, legs, smooth(1.05, 0.7, p.y));
          if (p.y < 0.05) return HOOF;
          break;
        case R.ear:
          c = mixRgb(c, lin(0x6a5a4a), smooth(0.3, 0.8, n.z));
          break;
      }
      return c;
    },
    extras: (q) => {
      // The bell: a flap of skin and hair hanging from the throat.
      const throat = q.neckRings[q.neckRings.length - 2];
      const b = q.bones;
      finSurface(q.skin, throat.c.clone().add(V(0, -throat.down * 0.8, 0)), V(0, -(bull ? 0.32 : 0.16), -0.03), V(0, 0, 1), [
        [0, 0.12, 0, 0.03],
        [0.5, 0.1, -0.01, 0.025],
        [1, 0.05, -0.02, 0.015],
      ], () => [[b.neck2, 0.5], [b.head, 0.5]], R.neck);
      if (bull)
        antlers(q, {
          beam: [V(0.12, 0.02, -0.02), V(0.2, 0.04, -0.02), V(0.26, 0.06, -0.02)],
          radius: 0.035,
          tines: [],
          palm: { at: 1, span: V(0.66, 0.2, -0.12), chord: V(0, 0.3, 1), width: 0.46, points: 7 },
        });
    },
  });
}

/** Caribou: v 0 cow (smaller antlers), 1 bull. */
function caribou(v: number): Template {
  const bull = v === 1;
  const k = bull ? 1 : 0.55;
  const coat = lin(0x6a5644);
  const cream = lin(0xe6e0d2);
  const dark = lin(0x3a2e24);
  return quadruped({
    withers: 1.15, croup: 1.12, length: 1.3, depth: 0.55, width: 0.22,
    neck: { length: 0.55, angle: 0.72, angleEnd: 0.5, thick: 0.18, width: 0.1, top: 0.085, crest: 0.12 },
    head: { length: 0.42, width: 0.075, height: 0.088, angle: 0.95, muzzle: 0.85 },
    ears: { length: 0.11, width: 0.04, out: 1.0, back: 0.3 },
    legs: { thigh: 0.13, arm: 0.065, cannon: 0.02, knee: 0.33, hock: 0.38, fetlock: 0.085, foot: "hoof", spread: 0.12 },
    tail: { length: 0.13, base: 0.035, tip: 0.04, hang: 1.0 },
    gait: "walk",
    surface: "coat",
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      if (region === R.horn) return antlerColour(t);
      let c = shade(coat, mottle(p, 5, 0.15));
      switch (region) {
        case R.torso: {
          // Pale rump and belly, a dark band along the lower flank.
          c = mixRgb(c, cream, smooth(-0.35, -0.6, p.z));
          const band = smooth(-0.2, -0.45, n.y) * (1 - smooth(-0.65, -0.85, n.y));
          c = mixRgb(c, dark, band * 0.7);
          c = mixRgb(c, cream, under(n, -0.75, -0.9));
          break;
        }
        case R.neck:
        case R.mane:
          c = mixRgb(c, cream, 0.85);
          break;
        case R.head:
          c = mixRgb(shade(coat, 0.85), cream, smooth(0.0, 0.1, -t + 0.1) * 0.5);
          if (t > 0.95) return mixRgb(c, NOSE, 0.6);
          break;
        case R.frontLeg:
        case R.hindLeg:
          c = mixRgb(c, dark, smooth(0.85, 0.55, p.y));
          c = mixRgb(c, cream, smooth(0.1, 0.07, p.y) * (1 - smooth(0.045, 0.035, p.y)));
          if (p.y < 0.04) return HOOF;
          break;
        case R.tail:
          c = mixRgb(c, cream, smooth(0.2, -0.3, n.y));
          break;
      }
      return c;
    },
    extras: (q) => {
      mane(q, -0.9, 0.9, (s) => 0.06 * (1 - s) * (1 - s) + 0.008, 0.05, 0.75);
      antlers(q, {
        // Sweeping back and up in a long curve, then forward, flattened tips.
        beam: [V(0.1, 0.4, -0.38).multiplyScalar(k), V(0.32, 0.95, -0.2).multiplyScalar(k), V(0.22, 1.12, 0.22).multiplyScalar(k)],
        radius: 0.022 * Math.sqrt(k),
        tines: [
          [0.18, V(0.05, 0.6, 1), 0.2 * k],
          [0.75, V(-0.2, 0.4, 1), 0.18 * k],
          [0.9, V(0.1, 0.8, 0.6), 0.16 * k],
          [0.6, V(0.4, 0.2, -1), 0.16 * k],
        ],
        shovel: bull ? 0.32 : undefined,
      });
    },
  });
}

/** Wild horse: v 0 bay, 1 chestnut, 2 black, 3 grey, 4 dun. */
function horse(v: number): Template {
  const coats = [0x6b3a1f, 0x8e4a22, 0x1e1a17, 0xb7b1a6, 0xb08f5f];
  const coat = lin(coats[v]);
  const points = v === 1 ? lin(0x6a3518) : v === 3 ? lin(0x5a5550) : lin(0x15110e);
  const blackPoints = v === 0 || v === 2 || v === 4;
  const blaze = v === 1 || v === 0;
  const socks = v === 1;
  return quadruped({
    withers: 1.45, croup: 1.45, length: 1.55, depth: 0.66, width: 0.27,
    neck: { length: 0.85, angle: 0.9, angleEnd: 0.55, thick: 0.24, width: 0.12, top: 0.11, crest: 0.25 },
    head: { length: 0.58, width: 0.1, height: 0.15, angle: 1.1, muzzle: 0.78, jowl: 1.4 },
    ears: { length: 0.16, width: 0.045, out: 0.25, back: 0.15 },
    legs: { thigh: 0.17, arm: 0.075, cannon: 0.032, knee: 0.33, hock: 0.38, fetlock: 0.11, foot: "hoof", spread: 0.17 },
    tail: { length: 0.85, base: 0.05, tip: 0.075, hang: 1.25, bushy: true },
    gait: "walk",
    surface: "coat",
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      let c = shade(coat, 0.92 + 0.08 * (1 - dorsal(n)));
      if (v === 3) {
        // Dapple grey: lighter rings in a darker coat, paler with age towards the head.
        const d = noise3(p.x * 9, p.y * 9, p.z * 9);
        c = mixRgb(shade(coat, 0.7), shade(coat, 1.1), smooth(0.35, 0.6, d));
      } else c = shade(c, mottle(p, 10, 0.06));
      switch (region) {
        case R.torso:
          if (v === 4) c = mixRgb(c, points, (1 - smooth(0.015, 0.03, Math.abs(p.x))) * dorsal(n, 0.8, 0.95));
          c = mixRgb(c, shade(c, 1.12), under(n) * 0.5);
          break;
        case R.mane:
        case R.tail:
          return v === 1 ? lin(0xb06a30) : points;
        case R.head:
          if (t > 0.9) c = mixRgb(c, lin(0x2a2420), smooth(0.9, 0.97, t));
          if (blaze && Math.abs(p.x) < 0.028 && n.y > -0.3 && t > 0.15 && t < 0.92) c = lin(0xeeebe4);
          break;
        case R.ear:
          if (blackPoints) c = mixRgb(c, points, smooth(0.6, 0.95, t));
          break;
        case R.frontLeg:
        case R.hindLeg:
          if (blackPoints) c = mixRgb(c, points, smooth(0.62, 0.48, p.y));
          if (socks && p.y < 0.28 && p.x * (region === R.frontLeg ? 1 : -1) > 0) c = lin(0xeeebe4);
          if (p.y < 0.065) return lin(0x3a342e);
          break;
      }
      return c;
    },
    extras: (q) => mane(q, -0.12, 1.25, (s) => 0.035 + 0.02 * s, 0.06, 1),
  });
}

/** Grey wolf: v 0 grey, 1 pale, 2 dark. */
function wolf(v: number): Template {
  const base = lin([0x857a6c, 0xcfc7b8, 0x3e3a36][v]);
  const saddle = lin([0x3a3530, 0x8a8478, 0x1e1c1a][v]);
  const pale = lin([0xd8cfbf, 0xeee9e0, 0x8a847c][v]);
  const tawny = lin([0xa48a6a, 0xd2c6b2, 0x4a443e][v]);
  return quadruped({
    withers: 0.8, croup: 0.78, length: 0.95, depth: 0.38, width: 0.13, tuck: 1.6,
    neck: { length: 0.32, angle: 0.55, angleEnd: 0.35, thick: 0.15, width: 0.1, top: 0.095, crest: 0.25 },
    head: { length: 0.3, width: 0.085, height: 0.085, angle: 0.3, muzzle: 0.42, brow: 1.05, jowl: 1.15 },
    ears: { length: 0.11, width: 0.045, out: 0.35, back: 0.1 },
    legs: { thigh: 0.085, arm: 0.045, cannon: 0.017, knee: 0.3, hock: 0.3, fetlock: 0.1, foot: "paw", spread: 0.075 },
    tail: { length: 0.46, base: 0.04, tip: 0.05, hang: 1.25, bushy: true },
    gait: "walk",
    surface: "fur",
    paint: (p, n, region, t) => {
      if (region === R.eye) return lin(0x6a5020);
      let c = shade(base, mottle(p, 14, 0.25));
      switch (region) {
        case R.torso:
          c = mixRgb(c, saddle, dorsal(n, 0.4, 0.9) * smooth(-0.55, -0.15, p.z) * 0.85);
          c = mixRgb(c, pale, under(n));
          break;
        case R.neck:
          c = mixRgb(c, saddle, dorsal(n, 0.5, 0.9) * 0.6);
          c = mixRgb(c, pale, under(n, -0.1, -0.6));
          break;
        case R.head:
          // A pale mask round the muzzle and cheeks, darker forehead.
          c = mixRgb(c, pale, (1 - dorsal(n, 0.0, 0.6)) * smooth(0.25, 0.55, t));
          c = mixRgb(c, shade(base, 0.8), dorsal(n, 0.5, 0.9) * (1 - smooth(0.6, 0.8, t)));
          if (t > 0.95) return NOSE;
          break;
        case R.ear:
          c = mixRgb(c, saddle, smooth(0.2, -0.5, n.z));
          break;
        case R.frontLeg:
        case R.hindLeg:
          c = mixRgb(tawny, pale, inside(p, n));
          break;
        case R.tail:
          c = mixRgb(c, saddle, smooth(0.75, 0.95, t) + dorsal(n) * 0.4);
          break;
      }
      return c;
    },
  });
}

function fox(): Template {
  const red = lin(0xc0602a);
  const white = lin(0xf0ebe2);
  const black = lin(0x1e1714);
  return quadruped({
    withers: 0.38, croup: 0.38, length: 0.5, depth: 0.17, width: 0.07, tuck: 1.5,
    neck: { length: 0.16, angle: 0.6, angleEnd: 0.4, thick: 0.07, width: 0.05, top: 0.048 },
    head: { length: 0.16, width: 0.045, height: 0.045, angle: 0.25, muzzle: 0.36, brow: 1.05, jowl: 1.1 },
    ears: { length: 0.085, width: 0.036, out: 0.3, back: 0.05 },
    legs: { thigh: 0.045, arm: 0.022, cannon: 0.009, knee: 0.3, hock: 0.3, fetlock: 0.1, foot: "paw", spread: 0.04 },
    tail: { length: 0.42, base: 0.025, tip: 0.04, hang: 1.05, bushy: true },
    gait: "walk",
    surface: "fur",
    paint: (p, n, region, t) => {
      if (region === R.eye) return lin(0x7a5a18);
      let c = shade(red, mottle(p, 30, 0.15) * (0.9 + 0.1 * dorsal(n)));
      switch (region) {
        case R.torso:
          c = mixRgb(c, lin(0xd8d0c4), under(n, -0.5, -0.85));
          break;
        case R.neck:
          c = mixRgb(c, white, under(n, 0, -0.5));
          break;
        case R.head:
          c = mixRgb(c, white, under(n, 0.1, -0.4) * smooth(0.2, 0.4, t));
          if (t > 0.93) return black;
          break;
        case R.ear:
          c = mixRgb(c, black, smooth(0.2, -0.4, n.z) + smooth(0.75, 0.95, t));
          c = mixRgb(c, white, smooth(0.3, 0.8, n.z) * 0.6);
          break;
        case R.frontLeg:
        case R.hindLeg:
          c = mixRgb(c, black, smooth(0.22, 0.14, p.y));
          break;
        case R.tail:
          c = mixRgb(c, white, smooth(0.86, 0.92, t));
          c = mixRgb(c, shade(red, 0.55), dorsal(n) * 0.35 * (1 - smooth(0.86, 0.9, t)));
          break;
      }
      return c;
    },
  });
}

/** v 0 brown (grizzly), 1 American black bear. */
function bear(v: number): Template {
  const black = v === 1;
  const coat = lin(black ? 0x171412 : 0x4a2e1b);
  const tips = lin(black ? 0x2a2522 : 0x94714c);
  const legs = lin(black ? 0x141210 : 0x2e1f15);
  return quadruped({
    roundness: 2.1,
    withers: black ? 0.85 : 1.02, croup: black ? 0.86 : 0.96, length: black ? 1.15 : 1.35, depth: black ? 0.52 : 0.62, width: black ? 0.27 : 0.33, tuck: 0.9,
    hump: black ? undefined : { z: 0.42, height: 0.13, length: 0.5 },
    neck: { length: 0.36, angle: 0.4, angleEnd: 0.15, thick: 0.28, width: 0.22, top: 0.19 },
    // A broad, furry skull with wide cheeks and a short, deep muzzle; small round ears set wide.
    head: { length: black ? 0.36 : 0.4, width: black ? 0.16 : 0.19, height: black ? 0.16 : 0.18, angle: 0.28, muzzle: 0.5, brow: 1.15, jowl: 1.3 },
    ears: { length: 0.1, width: 0.06, out: 0.6, back: 0.05, round: true },
    legs: { thigh: 0.16, arm: 0.11, cannon: 0.072, knee: 0.25, hock: 0.22, fetlock: 0.08, foot: "plantigrade", spread: 0.18 },
    tail: { length: 0.09, base: 0.04, tip: 0.03, hang: 1.0 },
    gait: "walk",
    surface: "fur",
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      let c = shade(coat, mottle(p, 6, 0.2));
      // Grizzled: pale tips to the guard hairs over the hump and back.
      c = mixRgb(c, tips, dorsal(n, 0.2, 0.8) * (black ? 0.2 : 0.65) * mottle(p, 9, 0.6));
      switch (region) {
        case R.head:
          if (black) c = mixRgb(c, lin(0x8a6a48), smooth(0.6, 0.75, t));
          else c = mixRgb(c, lin(0x7a5a3e), smooth(0.55, 0.75, t));
          if (t > 0.95) return NOSE;
          break;
        case R.frontLeg:
        case R.hindLeg:
          c = mixRgb(c, legs, smooth(0.75, 0.45, p.y));
          if (p.y < 0.025) return lin(0x2a2622);
          break;
      }
      return c;
    },
  });
}

function goat(): Template {
  const white = lin(0xe9e5da);
  return quadruped({
    withers: 0.95, croup: 0.92, length: 1.05, depth: 0.52, width: 0.18,
    hump: { z: 0.36, height: 0.09, length: 0.45 },
    neck: { length: 0.3, angle: 0.8, angleEnd: 0.5, thick: 0.17, width: 0.1, top: 0.09, crest: 0.2 },
    head: { length: 0.3, width: 0.068, height: 0.08, angle: 1.05, muzzle: 0.6 },
    ears: { length: 0.12, width: 0.035, out: 1.1, back: 0.3 },
    legs: { thigh: 0.13, arm: 0.075, cannon: 0.022, knee: 0.33, hock: 0.34, fetlock: 0.08, foot: "hoof", spread: 0.1 },
    tail: { length: 0.1, base: 0.04, tip: 0.035, hang: 1.2 },
    gait: "walk",
    surface: "fur",
    paint: (p, n, region, t) => {
      if (region === R.eye) return lin(0x3a2a10);
      if (region === R.horn) return lin(0x141210);
      let c = shade(white, mottle(p, 8, 0.1) * (0.95 + 0.05 * dorsal(n)));
      c = mixRgb(c, lin(0xd8d0b8), smooth(0.6, 0.2, p.y) * 0.5);
      if (region === R.head && t > 0.95) return NOSE;
      if ((region === R.frontLeg || region === R.hindLeg) && p.y < 0.04) return lin(0x141210);
      return c;
    },
    extras: (q) => {
      horns(q, [V(0.0, 0.1, -0.04), V(0.02, 0.18, -0.12), V(0.03, 0.18, -0.2)], 0.018);
      // The beard.
      const chin = q.headAt(0.72).addScaledVector(q.headUp, -q.spec.head.height * 0.4);
      const pts = curve(chin, chin.clone().add(V(0, -0.08, -0.02)), chin.clone().add(V(0, -0.15, -0.05)), 4);
      tubeAlong(q.skin, pts, [0.022, 0.026, 0.022, 0.014, 0.004], 6, V(0, 0, 1), only(q.bones.head), R.mane, 0.6);
    },
  });
}

/** Impala: v 0 ewe, 1 ram with lyre horns. */
function impala(v: number): Template {
  const ram = v === 1;
  const saddle = lin(0x8e5530);
  const flank = lin(0xc89468);
  const white = lin(0xf2eee6);
  const black = lin(0x1a1410);
  const L = 0.95;
  return quadruped({
    withers: 0.88, croup: 0.9, length: L, depth: 0.36, width: 0.12, tuck: 1.4,
    neck: { length: 0.42, angle: 1.0, angleEnd: 0.75, thick: 0.1, width: 0.055, top: 0.055, crest: ram ? 0.12 : 0 },
    head: { length: 0.27, width: 0.055, height: 0.064, angle: 1.05, muzzle: 0.5 },
    ears: { length: 0.14, width: 0.04, out: 0.75, back: 0.3 },
    legs: { thigh: 0.09, arm: 0.042, cannon: 0.012, knee: 0.36, hock: 0.42, fetlock: 0.09, foot: "hoof", spread: 0.075 },
    tail: { length: 0.26, base: 0.025, tip: 0.03, hang: 1.1, bushy: true },
    gait: "walk",
    surface: "coat",
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      if (region === R.horn) return lin(0x2a241e);
      let c = mixRgb(flank, saddle, dorsal(n, 0.1, 0.65));
      c = shade(c, mottle(p, 12, 0.08));
      switch (region) {
        case R.torso:
          c = mixRgb(c, white, under(n, -0.35, -0.6));
          // A black vertical stripe down each buttock.
          if (p.z < -0.42 * L && Math.abs(p.x) > 0.035) c = mixRgb(c, black, smooth(-0.44 * L, -0.47 * L, p.z) * smooth(0.55, 0.62, p.y) * (1 - smooth(0.82, 0.86, p.y)));
          if (p.z < -0.47 * L) c = mixRgb(c, white, 1 - smooth(0.03, 0.05, Math.abs(p.x)));
          break;
        case R.neck:
          c = mixRgb(c, white, under(n, -0.1, -0.5) * smooth(0.7, 0.9, t));
          break;
        case R.head:
          c = mixRgb(c, white, under(n, -0.1, -0.5));
          if (t > 0.94) return NOSE;
          break;
        case R.ear:
          c = mixRgb(c, black, smooth(0.85, 0.95, t));
          c = mixRgb(c, white, smooth(0.3, 0.8, n.z) * 0.7);
          break;
        case R.frontLeg:
        case R.hindLeg:
          c = mixRgb(flank, white, inside(p, n));
          // Black tufts over the hind fetlocks.
          if (region === R.hindLeg && p.y > 0.09 && p.y < 0.16 && n.z < -0.4) c = black;
          if (p.y < 0.03) return HOOF;
          break;
        case R.tail:
          c = mixRgb(white, black, dorsal(n, 0.2, 0.6));
          break;
      }
      return c;
    },
    extras: ram
      ? (q) => horns(q, [V(0.03, 0.2, -0.14), V(0.17, 0.42, -0.08), V(0.07, 0.56, 0.08)], 0.02, 9)
      : undefined,
  });
}

function zebra(): Template {
  const base = lin(0xebe6da);
  return quadruped({
    withers: 1.3, croup: 1.32, length: 1.35, depth: 0.6, width: 0.25,
    neck: { length: 0.7, angle: 0.92, angleEnd: 0.55, thick: 0.22, width: 0.11, top: 0.1, crest: 0.15 },
    head: { length: 0.55, width: 0.09, height: 0.12, angle: 1.1, muzzle: 0.75, jowl: 1.25 },
    ears: { length: 0.19, width: 0.06, out: 0.25, back: 0.15, round: true },
    legs: { thigh: 0.15, arm: 0.07, cannon: 0.027, knee: 0.34, hock: 0.4, fetlock: 0.11, foot: "hoof", spread: 0.15 },
    tail: { length: 0.55, base: 0.04, tip: 0.025, hang: 1.3 },
    gait: "walk",
    surface: "coat",
    pattern: "zebra",
    paint: (p, n, region) => {
      if (region === R.eye) return BLACK;
      return shade(base, mottle(p, 10, 0.06));
    },
    extras: (q) => mane(q, -0.16, 0.16, () => 0.1, 0.04, 1),
  });
}

function giraffe(): Template {
  const cream = lin(0xe8d3a8);
  return quadruped({
    withers: 2.9, croup: 2.25, length: 1.9, depth: 0.95, width: 0.3, tuck: 1.2,
    neck: { length: 1.95, angle: 1.0, angleEnd: 1.15, thick: 0.3, width: 0.17, top: 0.11 },
    head: { length: 0.6, width: 0.1, height: 0.12, angle: 1.25, muzzle: 0.7 },
    ears: { length: 0.17, width: 0.05, out: 1.25, back: 0.2 },
    legs: { thigh: 0.2, arm: 0.09, cannon: 0.04, knee: 0.38, hock: 0.49, fetlock: 0.07, foot: "hoof", spread: 0.16 },
    tail: { length: 0.95, base: 0.04, tip: 0.015, hang: 1.4 },
    gait: "pace",
    // Giraffes browse at head height rather than graze: reach forward and up.
    graze: [-0.15, -0.08, -0.45],
    surface: "coat",
    pattern: "giraffe",
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      if (region === R.horn) return t > 0.75 ? lin(0x1a1410) : lin(0x8a6440);
      let c = shade(cream, mottle(p, 6, 0.08));
      if (region === R.mane) return lin(0x6a4024);
      if (region === R.tail && t > 0.75) return lin(0x15110e);
      if ((region === R.frontLeg || region === R.hindLeg) && p.y < 0.07) return HOOF;
      if (region === R.head && t > 0.92) c = mixRgb(c, lin(0x5a4636), 0.6);
      return c;
    },
    extras: (q) => {
      mane(q, -0.12, 0.12, () => 0.06, 0.05, 0.92);
      // Ossicones: two skin-covered horns, tufted black at the tips.
      const head = only(q.bones.head);
      for (const side of [-1, 1]) {
        const base = q.headAt(0.1).addScaledVector(q.headUp, q.spec.head.height * 0.6).add(V(side * 0.05, 0, 0));
        const pts = curve(base, base.clone().add(V(side * 0.02, 0.08, -0.01)), base.clone().add(V(side * 0.03, 0.15, -0.03)), 4);
        tubeAlong(q.skin, pts, [0.03, 0.026, 0.024, 0.026, 0.02], 7, UP, head, R.horn, 1, 2);
      }
    },
  });
}

/** African bush elephant: v 0 grey, 1 dusted with red earth. */
function elephant(v: number): Template {
  const grey = lin(v === 1 ? 0x8a7564 : 0x7a746d);
  return quadruped({
    withers: 2.9, croup: 2.7, length: 2.5, depth: 1.45, width: 0.62, tuck: 0.8, roundness: 2.0,
    neck: { length: 0.5, angle: 0.4, angleEnd: 0.2, thick: 0.6, width: 0.45, top: 0.55 },
    head: { length: 1.0, width: 0.42, height: 0.5, angle: 1.3, muzzle: 0.6, brow: 1.15 },
    legs: { thigh: 0.3, arm: 0.23, cannon: 0.19, knee: 0.32, hock: 0.27, fetlock: 0.12, foot: "column", spread: 0.38 },
    tail: { length: 1.0, base: 0.06, tip: 0.025, hang: 1.45 },
    gait: "walk",
    graze: [0.12, 0.05, 0.1],
    surface: "skin",
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      if (region === R.tusk) return mixRgb(lin(0xe8dcc4), lin(0xc8b490), 1 - t);
      let c = shade(grey, mottle(p, 2, 0.16) * (0.92 + 0.1 * dorsal(n)));
      if (region === R.ear) c = mixRgb(c, shade(grey, 1.1), smooth(0.2, 0.8, Math.abs(n.x)) * 0.3);
      if (region === R.tail && t > 0.85) return BLACK;
      if ((region === R.frontLeg || region === R.hindLeg) && p.y < 0.05) return shade(grey, 0.6);
      return c;
    },
    extras: (q) => {
      const b = q.bones;
      const skin = q.skin;
      // Ears: huge flaps hanging from the sides of the head over the shoulders, on their own bones.
      const ears: number[] = [];
      for (const side of [-1, 1]) {
        const root = q.headAt(0.12).add(V(side * 0.38, 0.05, -0.12));
        const ear = skin.bone(b.head, root);
        ears.push(ear);
        finSurface(skin, root, V(side * 0.18, -1.45, -0.2), V(side * 0.35, 0.05, -1), [
          [0, 0.7, 0.32, 0.03],
          [0.2, 1.15, 0.55, 0.03],
          [0.5, 1.25, 0.6, 0.025],
          [0.75, 0.95, 0.45, 0.02],
          [0.92, 0.5, 0.22, 0.02],
          [1, 0.18, 0.08, 0.015],
        ], (t) => (t < 0.05 ? [[b.head, 0.5], [ear, 0.5]] : [[ear, 1]]), R.ear);
      }
      // Trunk: hangs from the face nearly to the ground, on a chain of four bones.
      const start = q.headAt(0.9);
      const pts = cubic(start, start.clone().add(V(0, -0.6, 0.18)), start.clone().add(V(0, -1.4, 0.18)), start.clone().add(V(0, -1.95, 0.32)), 12);
      const trunk = [b.head];
      for (const s of [0, 0.3, 0.55, 0.8]) trunk.push(skin.bone(trunk[trunk.length - 1], pts[Math.round(s * 12)]));
      tubeAlong(skin, pts, pts.map((_, i) => THREE.MathUtils.lerp(0.18, 0.055, Math.pow(i / 12, 0.8))), 12, V(0, 0, 1), (t) => jointWeights(t, [0.04, 0.3, 0.55, 0.8], trunk, 0.08), R.trunk);
      // Tusks: from the upper lip, curving forward and up.
      for (const side of [-1, 1]) {
        const base = q.headAt(0.72).add(V(side * 0.2, -0.05, 0));
        const tusk = cubic(base, base.clone().add(V(side * 0.03, -0.4, 0.2)), base.clone().add(V(side * 0.08, -0.6, 0.55)), base.clone().add(V(side * 0.06, -0.45, 0.85)), 8);
        tubeAlong(skin, tusk, tusk.map((_, i) => 0.065 * (1 - i / 10)), 8, UP, only(b.head), R.tusk, 1, 2);
      }
      q.onAnimate = (a, bones) => {
        const flap = Math.sin(a.time * 0.9 + a.seed * 4);
        ears.forEach((e, i) => (bones[e].rotation.y = (i ? -1 : 1) * (0.12 + 0.18 * Math.max(0, flap) * (1 - a.run))));
        const sway = Math.sin(a.time * 0.7 + a.seed * 3);
        for (let i = 1; i < trunk.length; i++) {
          bones[trunk[i]].rotation.x = -a.graze * 0.25 * i + (1 - a.graze) * 0.04 * i * Math.sin(a.time * 0.5 + a.seed) - a.run * 0.12;
          bones[trunk[i]].rotation.z = sway * 0.05 * i;
        }
      };
    },
  });
}

function camel(): Template {
  const sand = lin(0xc09a6a);
  return quadruped({
    withers: 1.85, croup: 1.75, length: 1.45, depth: 0.75, width: 0.3, tuck: 1.1,
    hump: { z: -0.05, height: 0.5, length: 0.85 },
    neck: { length: 1.05, angle: -0.25, angleEnd: 1.3, thick: 0.2, width: 0.1, top: 0.09 },
    head: { length: 0.5, width: 0.1, height: 0.1, angle: 0.3, muzzle: 0.75, jowl: 1.1, brow: 1.15 },
    ears: { length: 0.08, width: 0.04, out: 0.9, back: 0.5, round: true },
    legs: { thigh: 0.16, arm: 0.065, cannon: 0.03, knee: 0.4, hock: 0.4, fetlock: 0.07, foot: "pad", spread: 0.15 },
    tail: { length: 0.45, base: 0.03, tip: 0.028, hang: 1.45 },
    gait: "pace",
    surface: "coat",
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      let c = shade(sand, mottle(p, 5, 0.14));
      c = mixRgb(c, lin(0xa47c4c), dorsal(n, 0.6, 0.95) * smooth(1.9, 2.2, p.y));
      switch (region) {
        case R.frontLeg:
        case R.hindLeg:
          c = mixRgb(c, lin(0xd8c0a0), smooth(0.9, 0.5, p.y) * 0.6);
          // Callused knees.
          if (region === R.frontLeg && Math.abs(p.y - 0.4 * 1.85) < 0.05 && n.z > 0.3) c = lin(0x5a4a3a);
          if (p.y < 0.03) c = lin(0x6a5a48);
          break;
        case R.head:
          if (t > 0.94) c = mixRgb(c, lin(0x5a4a3a), 0.6);
          break;
        case R.tail:
          if (t > 0.8) c = lin(0x5a4430);
          break;
      }
      return c;
    },
  });
}

/** Rabbit: v 0 brown, 1 grey-brown. */
function rabbit(v: number): Template {
  // Agouti: each hair banded, so the coat reads as a fine grey-brown speckle over buff.
  const coat = lin(v ? 0x7f766a : 0x7c6650);
  const buff = lin(0xb08a5a);
  const white = lin(0xf2eee6);
  return quadruped({
    withers: 0.16, croup: 0.22, length: 0.24, depth: 0.13, width: 0.07, roundness: 2.0,
    neck: { length: 0.05, angle: 0.9, angleEnd: 0.6, thick: 0.05, width: 0.04, top: 0.04 },
    // A short, blunt, round head with big eyes set high on the sides.
    head: { length: 0.072, width: 0.033, height: 0.04, angle: 0.95, muzzle: 0.8, brow: 1.15, jowl: 1.3, eye: 1.45 },
    ears: { length: 0.085, width: 0.022, out: 0.25, back: 0.6, round: true },
    legs: { thigh: 0.055, arm: 0.012, cannon: 0.008, knee: 0.35, hock: 0.1, fetlock: 0.1, foot: "hare", spread: 0.045 },
    tail: { length: 0.05, base: 0.022, tip: 0.03, hang: -0.4, bushy: true },
    gait: "hop",
    surface: "fur",
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      let c = shade(coat, mottle(p, 60, 0.3) * mottle(p, 160, 0.35) * (0.9 + 0.1 * (1 - dorsal(n))));
      switch (region) {
        case R.torso:
          c = mixRgb(c, buff, (1 - dorsal(n, 0.2, 0.7)) * 0.35);
          c = mixRgb(c, white, under(n, -0.4, -0.75));
          break;
        case R.neck:
          c = mixRgb(c, buff, 0.45);
          break;
        case R.tail:
          c = mixRgb(c, white, smooth(0.3, -0.2, n.y));
          break;
        case R.ear:
          c = mixRgb(c, shade(coat, 0.5), smooth(0.8, 0.95, t));
          break;
        case R.head:
          c = mixRgb(c, white, under(n, 0, -0.5) * 0.7);
          break;
      }
      return c;
    },
  });
}

function snowshoeHare(): Template {
  const white = lin(0xf3f1ec);
  return quadruped({
    withers: 0.2, croup: 0.27, length: 0.3, depth: 0.15, width: 0.08, roundness: 2.0,
    neck: { length: 0.06, angle: 0.9, angleEnd: 0.6, thick: 0.06, width: 0.045, top: 0.045 },
    head: { length: 0.088, width: 0.038, height: 0.045, angle: 0.9, muzzle: 0.78, brow: 1.12, jowl: 1.25, eye: 1.4 },
    ears: { length: 0.1, width: 0.024, out: 0.25, back: 0.55, round: true },
    legs: { thigh: 0.065, arm: 0.014, cannon: 0.01, knee: 0.35, hock: 0.1, fetlock: 0.1, foot: "hare", spread: 0.05 },
    tail: { length: 0.05, base: 0.025, tip: 0.03, hang: -0.4, bushy: true },
    gait: "hop",
    surface: "fur",
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      if (region === R.ear && t > 0.82) return lin(0x1e1a18);
      if (region === R.head && t > 0.95) return lin(0x8a6a60);
      return shade(white, mottle(p, 50, 0.08));
    },
  });
}

// ---------- Birds ----------

/** Paint folded wings onto the flanks (the wing sheets themselves are drawn in only for flight). */
function foldedWing(p: THREE.Vector3, n: THREE.Vector3, L: number, width: number) {
  return Math.abs(n.x) > 0.25 && n.y > -0.3 && p.z < L * 0.22 && p.z > -L * 0.5 && Math.abs(p.x) > width * 0.3 ? smooth(L * 0.22, L * 0.12, p.z) : 0;
}

/** Songbirds: v 0 house sparrow, 1 starling, 2 chaffinch. */
function songbird(v: number): Template {
  if (v === 1) {
    const black = lin(0x1a1c1c);
    return bird({
      body: 0.1, width: 0.026, height: 0.027, neck: 0.012, neckAngle: 0.9, headSize: 0.015,
      bill: { length: 0.024, depth: 0.0045, down: 0.05 },
      tail: { length: 0.05, width: 0.02 },
      span: 0.17, chord: 0.055, shape: "pointed", legs: 0.028, feathers: "starling", beat: 12,
      paint: (p, n, region) => {
        if (region === R.eye) return BLACK;
        if (region === R.bill) return lin(0xd8c040);
        if (region === R.foot) return lin(0x9a6a50);
        // Glossy black with pale speckles.
        const speck = noise3(p.x * 900, p.y * 900, p.z * 900) > 0.82 ? 1 : 0;
        return mixRgb(black, lin(0xd8d0b8), speck * 0.7);
      },
    });
  }
  const finch = v === 2;
  return bird({
    body: 0.085, width: 0.024, height: 0.025, neck: 0.01, neckAngle: 1.0, headSize: 0.015,
    bill: { length: 0.011, depth: 0.0065, down: 0.1 },
    tail: { length: 0.058, width: 0.022, fork: finch ? 0.15 : 0 },
    span: 0.12, chord: 0.05, shape: "rounded", legs: 0.024, feathers: "songbird", beat: 15,
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      if (region === R.bill) return finch ? lin(0x8a9aa8) : lin(0x2a2622);
      if (region === R.foot) return lin(0x9a7a62);
      const back = lin(finch ? 0x6a5a4a : 0x7a5a3a);
      const breast = lin(finch ? 0xc08a78 : 0xb8b0a4);
      let c = mixRgb(breast, back, dorsal(n, -0.1, 0.5));
      if (!finch && region === R.torso && dorsal(n) > 0.3) c = shade(c, noise3(p.x * 400, p.y * 400, p.z * 120) > 0.55 ? 0.5 : 1.1);
      if (region === R.torso) c = mixRgb(c, lin(0x5a4430), foldedWing(p, n, 0.085, 0.024) * 0.8);
      if (region === R.head || region === R.neck) {
        if (finch) c = mixRgb(lin(0xc08a78), lin(0x6a7a8e), dorsal(n, -0.2, 0.4));
        else {
          c = mixRgb(lin(0xc8c0b4), lin(0x7a7672), dorsal(n, 0.2, 0.7));
          // Male sparrow: black bib, chestnut stripe behind the eye.
          if (region === R.neck && n.z > 0.2 && n.y < 0.3) c = lin(0x1e1c1a);
          if (region === R.head && Math.abs(n.x) > 0.6 && t < 0.6) c = mixRgb(c, lin(0x7a4a2a), 0.7);
        }
      }
      if (region === R.tail) c = shade(back, 0.7);
      return c;
    },
  });
}

/** Red-tailed hawk. */
function hawk(): Template {
  const brown = lin(0x5c4128);
  const pale = lin(0xece2d0);
  return bird({
    body: 0.25, width: 0.075, height: 0.07, neck: 0.03, neckAngle: 0.6, headSize: 0.036,
    bill: { length: 0.03, depth: 0.013, hook: true, down: 0.3 },
    tail: { length: 0.2, width: 0.075 },
    span: 0.6, chord: 0.22, shape: "broad", legs: 0.07, feathers: "hawk", beat: 4,
    paint: (p, n, region) => {
      if (region === R.eye) return lin(0x2a1a0a);
      if (region === R.bill) return lin(0x2a2826);
      if (region === R.foot) return lin(0xd8b040);
      if (region === R.tail) return dorsal(n, -0.2, 0.3) > 0.5 ? lin(0xa8502a) : lin(0xe8c8a8);
      let c = mixRgb(pale, brown, dorsal(n, -0.1, 0.4));
      // A band of dark streaks across the belly.
      if (region === R.torso && n.y < 0 && p.z < 0.02 && p.z > -0.08) c = mixRgb(c, lin(0x4a3424), noise3(p.x * 200, p.y * 60, p.z * 200) > 0.5 ? 0.85 : 0.2);
      if (region === R.head) c = mixRgb(c, brown, 0.6);
      return c;
    },
  });
}

/** White-backed vulture. */
function vulture(): Template {
  const brown = lin(0x5a4a3a);
  return bird({
    body: 0.45, width: 0.13, height: 0.12, neck: 0.14, neckAngle: 0.5, headSize: 0.05,
    bill: { length: 0.065, depth: 0.025, hook: true, down: 0.2 },
    tail: { length: 0.25, width: 0.12 },
    span: 1.0, chord: 0.45, shape: "broad", legs: 0.1, feathers: "vulture", beat: 3,
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      if (region === R.bill) return lin(0x2a2622);
      if (region === R.foot) return lin(0x4a4440);
      // Bare, dark grey head and neck with a pale ruff of down at the base of the neck.
      if (region === R.head) return lin(0x4e4644);
      if (region === R.neck) return mixRgb(lin(0x5a5250), lin(0xe2d8c8), smooth(0.3, 0.05, t));
      let c = shade(brown, mottle(p, 30, 0.2));
      if (region === R.torso) {
        // Buff, streaked underparts; the white lower back that names the species shows in flight.
        c = mixRgb(c, shade(lin(0x8a7258), mottle(p, 90, 0.4)), under(n, 0.1, -0.4));
        c = mixRgb(c, lin(0xe8e0d4), dorsal(n, 0.2, 0.6) * smooth(-0.02, -0.18, p.z / 0.45));
      }
      if (region === R.tail) c = lin(0x2a221c);
      return c;
    },
  });
}

/** Herring gull. */
function gull(): Template {
  const white = lin(0xf4f4f2);
  const mantle = lin(0xa9b0b6);
  return bird({
    body: 0.27, width: 0.075, height: 0.07, neck: 0.04, neckAngle: 0.7, headSize: 0.04,
    bill: { length: 0.055, depth: 0.011, down: 0.05, flat: 0.75 },
    tail: { length: 0.14, width: 0.06 },
    span: 0.62, chord: 0.17, shape: "pointed", legs: 0.07, feathers: "gull", beat: 3.5,
    paint: (p, n, region, t) => {
      if (region === R.eye) return lin(0xd8c860);
      if (region === R.bill) return t > 0.75 && n.y < 0 ? lin(0xc83a2a) : lin(0xe8c84a);
      if (region === R.foot) return lin(0xe0a8a0);
      if (region === R.torso) return mixRgb(white, mantle, dorsal(n, 0.35, 0.7) * smooth(0.12, 0.0, p.z / 0.27));
      return white;
    },
  });
}

/** Mallard: v 0 drake, 1 hen. */
function mallard(v: number): Template {
  const drake = v === 0;
  return bird({
    body: 0.3, width: 0.12, height: 0.08, neck: 0.07, neckAngle: 1.25, headSize: 0.042,
    bill: { length: 0.055, depth: 0.012, flat: 2.0, down: 0.18 },
    tail: { length: 0.08, width: 0.06 },
    span: 0.42, chord: 0.16, shape: "pointed", legs: 0.05, feathers: drake ? "mallard" : "duckHen", beat: 6,
    paint: (p, n, region, t) => {
      if (region === R.eye) return BLACK;
      if (region === R.foot) return lin(0xe07a2a);
      if (!drake) {
        if (region === R.bill) return mixRgb(lin(0xc87a3a), lin(0x3a2a20), smooth(0.3, 0.7, noise3(p.x * 300, p.y * 300, p.z * 300)));
        const base = lin(0x8a6a48);
        let c = shade(base, noise3(p.x * 220, p.y * 220, p.z * 80) > 0.5 ? 0.55 : 1.05);
        if (region === R.head) {
          c = mixRgb(lin(0xb09070), lin(0x5a4430), dorsal(n, 0.4, 0.8));
          if (Math.abs(n.x) > 0.6 && Math.abs(p.y - 0.12) < 0.006) c = lin(0x3a2a1e);
        }
        if (region === R.torso) c = mixRgb(c, lin(0x6a5038), foldedWing(p, n, 0.3, 0.12) * 0.6);
        return c;
      }
      if (region === R.bill) return lin(0xd8c040);
      switch (region) {
        case R.head:
          return mixRgb(lin(0x1d5a2e), lin(0x163a3e), smooth(0.2, 0.8, n.x * n.x));
        case R.neck:
          // Glossy green above a narrow white collar.
          return t > 0.4 ? lin(0x1d5a2e) : t > 0.3 ? lin(0xf2f0ea) : lin(0x5a2e1e);
        case R.torso: {
          const z = p.z / 0.3;
          let c = lin(0xa8a49a);
          if (z > 0.2) c = mixRgb(c, lin(0x5a2e1e), smooth(0.2, 0.32, z));
          c = mixRgb(c, lin(0x6a6458), dorsal(n, 0.4, 0.9));
          if (z < -0.32) c = lin(0x1a1a1c);
          c = mixRgb(c, lin(0x8a8478), foldedWing(p, n, 0.3, 0.12) * 0.8);
          return c;
        }
        case R.tail:
          return t > 0.4 ? lin(0xe8e6e0) : lin(0x1a1a1c);
      }
      return lin(0xa8a49a);
    },
  });
}

/** Grey heron. */
function heron(): Template {
  const grey = lin(0x8f979e);
  const white = lin(0xeeeeea);
  return bird({
    body: 0.36, width: 0.085, height: 0.09, neck: 0.45, neckAngle: 1.25, sneck: 0.5, headSize: 0.035, crest: 0.12,
    bill: { length: 0.12, depth: 0.016, down: 0.03, flat: 0.7 },
    tail: { length: 0.1, width: 0.06 },
    span: 0.85, chord: 0.34, shape: "rounded", legs: 0.6, feathers: "heron", beat: 2.2, retract: true,
    paint: (p, n, region, t) => {
      if (region === R.eye) return lin(0xd8c040);
      if (region === R.bill) return lin(0xd8b040);
      if (region === R.foot) return lin(0x8a7a50);
      if (region === R.mane) return BLACK;
      if (region === R.head) return Math.abs(n.x) > 0.5 && n.y > 0.1 && t < 0.7 ? BLACK : white;
      if (region === R.neck) return n.z > 0.5 && Math.sin(t * 40) > 0.3 ? lin(0x2a2a2e) : white;
      if (region === R.torso) {
        let c = mixRgb(lin(0xc8ccd0), grey, dorsal(n, -0.3, 0.3));
        c = mixRgb(c, lin(0x2a2c30), foldedWing(p, n, 0.36, 0.085) * smooth(0.06, 0.02, p.z) * 0.5);
        return c;
      }
      return grey;
    },
  });
}

// ---------- Swimmers ----------

/** Trout: v 0 rainbow, 1 brown. */
function trout(v: number): Template {
  const rainbow = v === 0;
  const back = lin(rainbow ? 0x4a5a3a : 0x5a4a2a);
  const side = lin(rainbow ? 0xb8b8a8 : 0xc0a060);
  const belly = lin(0xeeeae0);
  return swimmer({
    length: 0.4,
    profile: [
      [0.0, 0.006, 0.02, 0.02],
      [0.08, 0.012, 0.034, 0.034],
      [0.25, 0.03, 0.06, 0.055],
      [0.45, 0.045, 0.085, 0.08],
      [0.62, 0.05, 0.09, 0.085],
      [0.78, 0.045, 0.075, 0.07],
      [0.9, 0.035, 0.055, 0.05],
      [0.97, 0.022, 0.035, 0.032],
      [1.0, 0.008, 0.012, 0.012],
    ],
    vertical: false,
    eye: [0.92, 0.018, 0.031],
    surface: "scales",
    pattern: "spots",
    beat: 2.2,
    fins: (k: FinKit) => {
      const [body, t1, t2, t3] = k.bones;
      const L = k.L;
      const top = (s: number) => k.at(s).add(V(0, k.size(s)[1] * 0.9, 0));
      const bottom = (s: number) => k.at(s).add(V(0, -k.size(s)[2] * 0.9, 0));
      finSurface(k.skin, top(0.52), V(0, 0.075 * L, -0.03 * L), V(0, 0, 1), [[0, 0.12 * L, 0, 0.004 * L], [0.6, 0.09 * L, -0.02 * L, 0.003 * L], [1, 0.04 * L, -0.04 * L, 0.002 * L]], () => [[t1, 0.5], [body, 0.5]], R.fin);
      finSurface(k.skin, top(0.2), V(0, 0.03 * L, -0.01 * L), V(0, 0, 1), [[0, 0.04 * L, 0, 0.004 * L], [1, 0.02 * L, -0.01 * L, 0.003 * L]], only(t2), R.fin);
      for (const dir of [1, -1]) {
        finSurface(k.skin, k.at(0.03), V(0, dir * 0.12 * L, -0.11 * L), V(0, 0, 1), [[0, 0.05 * L, 0, 0.004 * L], [0.5, 0.07 * L, -0.01 * L, 0.003 * L], [0.9, 0.06 * L, -0.03 * L, 0.002 * L], [1, 0.03 * L, -0.04 * L, 0.002 * L]], only(t3), R.fin);
      }
      finSurface(k.skin, bottom(0.27), V(0, -0.055 * L, -0.03 * L), V(0, 0, 1), [[0, 0.08 * L, 0, 0.003 * L], [1, 0.04 * L, -0.03 * L, 0.002 * L]], only(t2), R.fin);
      for (const sx of [-1, 1]) {
        finSurface(k.skin, bottom(0.47).add(V(sx * 0.02 * L, 0, 0)), V(sx * 0.03 * L, -0.04 * L, -0.03 * L), V(0, 0, 1), [[0, 0.04 * L, 0, 0.003 * L], [1, 0.02 * L, -0.02 * L, 0.002 * L]], only(t1), R.fin);
        finSurface(k.skin, k.at(0.82).add(V(sx * 0.04 * L, -0.045 * L, 0)), V(sx * 0.06 * L, -0.03 * L, -0.06 * L), V(0, 0, 1), [[0, 0.04 * L, 0, 0.003 * L], [1, 0.025 * L, -0.02 * L, 0.002 * L]], only(body), R.fin);
      }
    },
    paint: (p, n, region) => {
      if (region === R.eye) return BLACK;
      if (region === R.fin) return mixRgb(lin(0x8a8a70), lin(0x6a5a40), 0.5);
      let c = mixRgb(belly, side, smooth(-0.4, 0.0, n.y));
      c = mixRgb(c, back, dorsal(n, 0.2, 0.7));
      // Rainbow trout: a pink band along the lateral line.
      if (rainbow) c = mixRgb(c, lin(0xd87a8a), (1 - smooth(0.0, 0.012, Math.abs(p.y - 0.002))) * smooth(0.3, 0.7, Math.abs(n.x)) * 0.8);
      return c;
    },
  });
}

/** Common bottlenose dolphin. */
function dolphin(): Template {
  const back = lin(0x56616b);
  const flank = lin(0x8a949c);
  const belly = lin(0xe2e2e0);
  return swimmer({
    length: 2.6,
    profile: [
      [0.0, 0.006, 0.01, 0.01],
      [0.06, 0.016, 0.032, 0.03],
      [0.14, 0.03, 0.055, 0.05],
      [0.3, 0.068, 0.085, 0.08],
      [0.5, 0.085, 0.1, 0.095],
      [0.66, 0.08, 0.095, 0.09],
      [0.79, 0.066, 0.082, 0.07],
      [0.86, 0.052, 0.07, 0.055],
      [0.9, 0.036, 0.042, 0.04],
      [0.94, 0.022, 0.022, 0.024],
      [0.985, 0.016, 0.016, 0.018],
      [1.0, 0.006, 0.006, 0.008],
    ],
    vertical: true,
    eye: [0.87, -0.005, 0.048],
    surface: "smooth",
    beat: 1.4,
    fins: (k) => {
      const [body, t1, , t3] = k.bones;
      const L = k.L;
      finSurface(k.skin, k.at(0.52).add(V(0, k.size(0.52)[1] * 0.92, 0)), V(0, 0.11 * L, -0.07 * L), V(0, 0, 1), [
        [0, 0.15 * L, 0, 0.012 * L],
        [0.4, 0.11 * L, -0.025 * L, 0.009 * L],
        [0.8, 0.06 * L, -0.05 * L, 0.006 * L],
        [1, 0.02 * L, -0.07 * L, 0.003 * L],
      ], () => [[body, 0.6], [t1, 0.4]], R.fin);
      for (const sx of [-1, 1]) {
        finSurface(k.skin, k.at(0.73).add(V(sx * 0.06 * L, -0.05 * L, 0)), V(sx * 0.1 * L, -0.06 * L, -0.06 * L), V(0, 0, 1), [
          [0, 0.07 * L, 0, 0.01 * L],
          [0.5, 0.06 * L, -0.012 * L, 0.007 * L],
          [1, 0.02 * L, -0.03 * L, 0.003 * L],
        ], only(body), R.fin);
        finSurface(k.skin, k.at(0.03), V(sx * 0.13 * L, 0, -0.05 * L), V(0, 0, 1), [
          [0, 0.07 * L, 0, 0.012 * L],
          [0.4, 0.075 * L, -0.015 * L, 0.008 * L],
          [0.85, 0.045 * L, -0.03 * L, 0.004 * L],
          [1, 0.015 * L, -0.03 * L, 0.002 * L],
        ], only(t3), R.fin);
      }
    },
    paint: (p, n, region) => {
      if (region === R.eye) return BLACK;
      let c = mixRgb(belly, flank, smooth(-0.55, -0.15, n.y));
      c = mixRgb(c, back, dorsal(n, 0.1, 0.6));
      if (region === R.fin) c = mixRgb(back, flank, under(n) * 0.5);
      return c;
    },
  });
}

/** Humpback whale. */
function whale(): Template {
  const black = lin(0x1e2228);
  const white = lin(0xdcdee0);
  return swimmer({
    length: 13,
    profile: [
      [0.0, 0.004, 0.005, 0.005],
      [0.06, 0.018, 0.04, 0.032],
      [0.16, 0.04, 0.062, 0.055],
      [0.35, 0.088, 0.085, 0.09],
      [0.55, 0.1, 0.088, 0.1],
      [0.72, 0.095, 0.068, 0.1],
      [0.85, 0.075, 0.045, 0.078],
      [0.95, 0.045, 0.024, 0.045],
      [1.0, 0.012, 0.01, 0.012],
    ],
    vertical: true,
    eye: [0.8, -0.02, 0.07],
    surface: "smooth",
    pattern: "pleats",
    beat: 0.25,
    fins: (k) => {
      const [body, t1, , t3] = k.bones;
      const L = k.L;
      // A low dorsal hump.
      finSurface(k.skin, k.at(0.33).add(V(0, k.size(0.33)[1] * 0.9, 0)), V(0, 0.03 * L, -0.025 * L), V(0, 0, 1), [[0, 0.07 * L, 0, 0.012 * L], [1, 0.02 * L, -0.02 * L, 0.005 * L]], () => [[body, 0.3], [t1, 0.7]], R.fin);
      // Long white flippers, a third of the body length.
      for (const sx of [-1, 1]) {
        finSurface(k.skin, k.at(0.68).add(V(sx * 0.08 * L, -0.06 * L, 0)), V(sx * 0.22 * L, -0.12 * L, -0.18 * L), V(0, 0, 1), [
          [0, 0.07 * L, 0, 0.012 * L],
          [0.3, 0.06 * L, -0.005 * L, 0.009 * L],
          [0.7, 0.045 * L, -0.008 * L, 0.006 * L],
          [1, 0.01 * L, -0.01 * L, 0.003 * L],
        ], only(body), R.fin);
        finSurface(k.skin, k.at(0.03), V(sx * 0.17 * L, 0.005 * L, -0.03 * L), V(0, 0, 1), [
          [0, 0.06 * L, 0, 0.01 * L],
          [0.4, 0.06 * L, -0.012 * L, 0.006 * L],
          [0.85, 0.035 * L, -0.025 * L, 0.003 * L],
          [1, 0.012 * L, -0.03 * L, 0.002 * L],
        ], only(t3), R.fin);
      }
      // Tubercles: staggered rows of low knobs over the top of the head, half sunk in the skin.
      for (let i = 0; i < 7; i++) {
        for (const sx of [-1, 0, 1]) {
          const s = 0.86 + (i + (sx ? 0.5 : 0)) * 0.018;
          const c = k.at(s).add(V(sx * 0.02 * L, k.size(s)[1] * 0.86, 0));
          const r = 0.06;
          loft(k.skin, [{ c: c.clone().add(V(0, 0, -r)), w: r * 0.5, up: r * 0.5, down: r * 0.5 }, { c, w: r, up: r, down: r }, { c: c.clone().add(V(0, 0, r)), w: r * 0.5, up: r * 0.5, down: r * 0.5 }], 6, UP, only(body), R.head);
        }
      }
    },
    paint: (p, n, region) => {
      if (region === R.eye) return BLACK;
      if (region === R.fin && Math.abs(p.x) > 1.0 && p.z > -3) return mixRgb(white, black, smooth(0.6, 0.95, n.y) * 0.4);
      if (region === R.fin && p.z < -5) return mixRgb(white, black, smooth(-0.3, 0.2, n.y));
      let c = mixRgb(white, black, smooth(-0.8, -0.35, n.y) * 0.85 + 0.15);
      c = shade(c, mottle(p, 1.5, 0.3));
      return c;
    },
  });
}

/** Grey reef shark: grey above, white below, a black trailing edge to the tail. */
function shark(): Template {
  const back = lin(0x6b7580);
  const belly = lin(0xe8e8e4);
  const dark = lin(0x2a2e34);
  const L = 1.9;
  const z = (s: number) => (s - 0.5) * L;
  return swimmer({
    length: L,
    // A stout torpedo, deepest under the first dorsal, with the broad rounded snout of a requiem shark.
    profile: [
      [0.0, 0.005, 0.01, 0.01],
      [0.07, 0.014, 0.022, 0.022],
      [0.18, 0.034, 0.048, 0.044],
      [0.33, 0.058, 0.074, 0.066],
      [0.48, 0.08, 0.092, 0.084],
      [0.6, 0.087, 0.097, 0.088],
      [0.72, 0.082, 0.086, 0.074],
      [0.83, 0.07, 0.068, 0.055],
      [0.91, 0.054, 0.048, 0.036],
      [0.96, 0.036, 0.03, 0.022],
      [0.988, 0.016, 0.014, 0.01],
      [1.0, 0.004, 0.005, 0.003],
    ],
    vertical: false,
    eye: [0.91, 0.012, 0.042],
    surface: "skin",
    beat: 0.9,
    fins: (k: FinKit) => {
      const [body, t1, t2, t3] = k.bones;
      const top = (s: number) => k.at(s).add(V(0, k.size(s)[1] * 0.92, 0));
      const bottom = (s: number) => k.at(s).add(V(0, -k.size(s)[2] * 0.9, 0));
      // Tall first dorsal, swept back.
      finSurface(k.skin, top(0.58), V(0, 0.12 * L, -0.07 * L), V(0, 0, 1), [[0, 0.13 * L, 0, 0.008 * L], [0.5, 0.085 * L, -0.03 * L, 0.006 * L], [1, 0.025 * L, -0.07 * L, 0.003 * L]], () => [[body, 0.7], [t1, 0.3]], R.fin);
      finSurface(k.skin, top(0.24), V(0, 0.035 * L, -0.012 * L), V(0, 0, 1), [[0, 0.04 * L, 0, 0.004 * L], [1, 0.014 * L, -0.012 * L, 0.002 * L]], only(t2), R.fin);
      // Tail: the upper lobe longer than the lower (heterocercal), as in all requiem sharks.
      finSurface(k.skin, k.at(0.03), V(0, 0.19 * L, -0.12 * L), V(0, 0, 1), [[0, 0.07 * L, 0, 0.008 * L], [0.5, 0.05 * L, -0.012 * L, 0.005 * L], [1, 0.014 * L, -0.03 * L, 0.002 * L]], only(t3), R.fin);
      finSurface(k.skin, k.at(0.05), V(0, -0.1 * L, -0.05 * L), V(0, 0, 1), [[0, 0.06 * L, 0, 0.007 * L], [0.6, 0.04 * L, -0.012 * L, 0.004 * L], [1, 0.012 * L, -0.024 * L, 0.002 * L]], only(t3), R.fin);
      for (const sx of [-1, 1]) {
        // Long sickle-shaped pectorals.
        finSurface(k.skin, bottom(0.72).add(V(sx * 0.045 * L, 0.01 * L, 0)), V(sx * 0.17 * L, -0.06 * L, -0.08 * L), V(0, 0, 1), [[0, 0.09 * L, 0, 0.007 * L], [0.6, 0.06 * L, -0.03 * L, 0.005 * L], [1, 0.018 * L, -0.06 * L, 0.002 * L]], only(body), R.fin);
        finSurface(k.skin, bottom(0.4).add(V(sx * 0.025 * L, 0, 0)), V(sx * 0.04 * L, -0.035 * L, -0.03 * L), V(0, 0, 1), [[0, 0.04 * L, 0, 0.004 * L], [1, 0.015 * L, -0.02 * L, 0.002 * L]], only(t1), R.fin);
      }
      finSurface(k.skin, bottom(0.22), V(0, -0.035 * L, -0.015 * L), V(0, 0, 1), [[0, 0.035 * L, 0, 0.003 * L], [1, 0.012 * L, -0.015 * L, 0.002 * L]], only(t2), R.fin);
    },
    paint: (p, n, region) => {
      if (region === R.eye) return BLACK;
      let c = mixRgb(belly, back, smooth(-0.35, 0.05, n.y));
      if (region === R.fin) {
        c = mixRgb(back, belly, under(n) * 0.4);
        // Black trailing margin on the tail.
        if (p.z < z(0.08)) c = mixRgb(c, dark, smooth(z(0.06), z(-0.05), p.z) * 0.9);
      }
      // Five gill slits behind the head.
      const g = (p.z - z(0.76)) / (0.014 * L);
      if (g > 0 && g < 5 && Math.abs(n.x) > 0.45 && p.y > -0.02 * L && p.y < 0.035 * L) {
        const f = g - Math.floor(g);
        if (f < 0.22) c = shade(c, 0.55);
      }
      return shade(c, mottle(p, 4, 0.08));
    },
  });
}

/** Whale shark: the largest fish, dark blue-grey with a checkerboard of pale spots and stripes. */
function whaleShark(): Template {
  const back = lin(0x3c4a58);
  const belly = lin(0xdcdcd6);
  const spot = lin(0xd8dcd8);
  const L = 8;
  const z = (s: number) => (s - 0.5) * L;
  return swimmer({
    length: L,
    profile: [
      [0.0, 0.004, 0.01, 0.01],
      [0.08, 0.012, 0.022, 0.02],
      [0.2, 0.03, 0.046, 0.04],
      [0.35, 0.058, 0.07, 0.064],
      [0.5, 0.08, 0.084, 0.078],
      [0.65, 0.092, 0.085, 0.078],
      [0.78, 0.093, 0.07, 0.064],
      [0.88, 0.087, 0.052, 0.05],
      [0.95, 0.073, 0.036, 0.036],
      [0.99, 0.055, 0.022, 0.022],
      [1.0, 0.035, 0.01, 0.01],
    ],
    vertical: false,
    eye: [0.94, 0.0, 0.068],
    surface: "skin",
    beat: 0.35,
    fins: (k: FinKit) => {
      const [body, t1, t2, t3] = k.bones;
      const top = (s: number) => k.at(s).add(V(0, k.size(s)[1] * 0.92, 0));
      const bottom = (s: number) => k.at(s).add(V(0, -k.size(s)[2] * 0.9, 0));
      finSurface(k.skin, top(0.45), V(0, 0.09 * L, -0.06 * L), V(0, 0, 1), [[0, 0.11 * L, 0, 0.01 * L], [0.5, 0.07 * L, -0.025 * L, 0.007 * L], [1, 0.02 * L, -0.05 * L, 0.003 * L]], () => [[body, 0.4], [t1, 0.6]], R.fin);
      finSurface(k.skin, top(0.24), V(0, 0.03 * L, -0.012 * L), V(0, 0, 1), [[0, 0.035 * L, 0, 0.004 * L], [1, 0.012 * L, -0.012 * L, 0.002 * L]], only(t2), R.fin);
      finSurface(k.skin, k.at(0.03), V(0, 0.17 * L, -0.08 * L), V(0, 0, 1), [[0, 0.07 * L, 0, 0.008 * L], [0.5, 0.05 * L, -0.012 * L, 0.005 * L], [1, 0.015 * L, -0.025 * L, 0.002 * L]], only(t3), R.fin);
      finSurface(k.skin, k.at(0.04), V(0, -0.12 * L, -0.05 * L), V(0, 0, 1), [[0, 0.065 * L, 0, 0.007 * L], [0.6, 0.045 * L, -0.012 * L, 0.004 * L], [1, 0.014 * L, -0.022 * L, 0.002 * L]], only(t3), R.fin);
      for (const sx of [-1, 1]) {
        finSurface(k.skin, bottom(0.7).add(V(sx * 0.06 * L, 0.01 * L, 0)), V(sx * 0.16 * L, -0.05 * L, -0.06 * L), V(0, 0, 1), [[0, 0.09 * L, 0, 0.008 * L], [0.6, 0.06 * L, -0.02 * L, 0.005 * L], [1, 0.02 * L, -0.045 * L, 0.002 * L]], only(body), R.fin);
      }
    },
    paint: (p, n, region) => {
      if (region === R.eye) return BLACK;
      let c = mixRgb(belly, back, smooth(-0.45, -0.05, n.y));
      const dorsalSide = smooth(-0.3, 0.1, n.y);
      // The wide mouth across the front of the flat head.
      if (p.z > z(0.985) && Math.abs(p.y) < 0.006 * L) return lin(0x1a1c20);
      if (region !== R.fin) {
        // Pale vertical stripes with rows of spots between, like a checkerboard.
        const ang = Math.atan2(p.y, Math.abs(p.x));
        const u = p.z / (0.032 * L);
        const v = ang / 0.22;
        const stripe = 1 - smooth(0.06, 0.12, Math.abs(u - Math.round(u)));
        const fu = u * 2 - Math.floor(u * 2) - 0.5;
        const fv = v - Math.floor(v) - 0.5;
        const dot = 1 - smooth(0.16, 0.24, Math.hypot(fu, fv));
        const headSpots = p.z > z(0.8) ? 1 - smooth(0.12, 0.2, Math.hypot((p.z / (0.014 * L)) % 1 - 0.5, ((ang / 0.12) % 1 + 1) % 1 - 0.5)) : 0;
        const mark = Math.max(p.z > z(0.8) ? 0 : Math.max(stripe * 0.8, dot), headSpots) * dorsalSide;
        c = mixRgb(c, spot, mark * 0.85);
      } else {
        c = mixRgb(back, belly, under(n) * 0.3);
      }
      return shade(c, mottle(p, 1.2, 0.12));
    },
  });
}

// ---------- Registry ----------

export interface SpeciesBuilder {
  variants: number;
  make(variant: number): Template;
}

export const BODIES: Record<string, SpeciesBuilder> = {
  deer: { variants: 4, make: deer },
  moose: { variants: 2, make: moose },
  caribou: { variants: 2, make: caribou },
  horse: { variants: 5, make: horse },
  wolf: { variants: 3, make: wolf },
  fox: { variants: 1, make: fox },
  bear: { variants: 2, make: bear },
  goat: { variants: 1, make: goat },
  antelope: { variants: 2, make: impala },
  zebra: { variants: 1, make: zebra },
  giraffe: { variants: 1, make: giraffe },
  elephant: { variants: 2, make: elephant },
  camel: { variants: 1, make: camel },
  rabbit: { variants: 2, make: rabbit },
  snowhare: { variants: 1, make: snowshoeHare },
  songbird: { variants: 3, make: songbird },
  hawk: { variants: 1, make: hawk },
  vulture: { variants: 1, make: vulture },
  gull: { variants: 1, make: gull },
  duck: { variants: 2, make: mallard },
  heron: { variants: 1, make: heron },
  fish: { variants: 2, make: trout },
  dolphin: { variants: 1, make: dolphin },
  whale: { variants: 1, make: whale },
  shark: { variants: 1, make: shark },
  whaleshark: { variants: 1, make: whaleShark },
};

export type { Rgb, Paint };
