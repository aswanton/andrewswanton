// Trees grown from a branching skeleton instead of blobs: a trunk with root flare, scaffold
// limbs, branches and twigs, each species with its own habit (spreading oak, slender birch,
// conical spruce, flat-topped Scots pine, umbrella acacia, weeping willow, shrubs and snags).
// Wood is bark-textured tubes; foliage is leaf-spray cards set on the twigs.
import * as THREE from "three";
import { mulberry32 } from "./noise";
import { barkSurface, type BarkKind, type LeafKind } from "./textures";

const UP = new THREE.Vector3(0, 1, 0);

/** Collects vertices for one plant part: position, normal, colour, uv and a "leaf" flag for the wind shader. */
export class PlantGeometry {
  positions: number[] = [];
  normals: number[] = [];
  colors: number[] = [];
  uvs: number[] = [];
  leaf: number[] = [];
  indices: number[] = [];

  get count() {
    return this.positions.length / 3;
  }

  vertex(p: THREE.Vector3, n: THREE.Vector3, c: [number, number, number], u: number, v: number, leaf: number) {
    this.positions.push(p.x, p.y, p.z);
    this.normals.push(n.x, n.y, n.z);
    this.colors.push(c[0], c[1], c[2]);
    this.uvs.push(u, v);
    this.leaf.push(leaf);
    return this.count - 1;
  }

  tri(a: number, b: number, c: number) {
    this.indices.push(a, b, c);
  }

  /** Append another built geometry (with the same attributes) transformed by a matrix. */
  add(other: PlantGeometry) {
    const offset = this.count;
    this.positions.push(...other.positions);
    this.normals.push(...other.normals);
    this.colors.push(...other.colors);
    this.uvs.push(...other.uvs);
    this.leaf.push(...other.leaf);
    for (const i of other.indices) this.indices.push(i + offset);
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2));
    g.setAttribute("leaf", new THREE.Float32BufferAttribute(this.leaf, 1));
    g.setIndex(this.indices);
    g.computeBoundingSphere();
    return g;
  }
}

// ---------- Skeleton ----------

export interface Branch {
  points: THREE.Vector3[];
  radii: number[];
  level: number;
  length: number;
  /** Distance along the bark (for texture v) at the first point. */
  v0: number;
}

interface TrunkSpec {
  height: number;
  radius: number;
  taper: number;
  segments: number;
  lean: number;
  wiggle: number;
  gravity?: number;
  /** Several stems from the ground (shrubs) instead of one trunk. */
  stems?: number;
  spread?: number;
  /** Buttress at the base. */
  flare?: number;
  /** Mesh the trunk this far below ground so it sits in slopes. */
  sink?: number;
}

interface LevelSpec {
  count: number;
  /** Children per attachment point (conifer whorls). */
  whorl?: number;
  range: [number, number];
  /** Angle from the parent's direction, by position u along the parent's branching range. */
  angle: (u: number) => number;
  /** Length relative to the parent's, by u. */
  length: (u: number) => number;
  radius: number;
  taper?: number;
  segments: number;
  /** Bend per metre: + towards the sky, - drooping. */
  gravity: number;
  wiggle: number;
  /** Push children towards pointing up rather than down (0..1). */
  upBias?: number;
  /** Chance to snap off short (dead trees). */
  broken?: number;
}

interface LeafSpec {
  kind: LeafKind;
  /** Which skeleton levels carry leaf cards. */
  levels: number[];
  perBranch: number;
  /** Stretch of each branch the cards sit on (0 base, 1 tip). */
  along: [number, number];
  size: [number, number];
  /** Card height / width. */
  aspect: number;
  mode: "spray" | "flat" | "hang" | "bough" | "tuft";
  /** Share of cards kept for the far version, and how much bigger they get. */
  farKeep: number;
  farScale: number;
  /** Lean of the card plane towards facing the sky (spray mode). */
  face?: number;
}

export interface TreeSpec {
  seed: number;
  bark: BarkKind;
  trunk: TrunkSpec;
  levels: LevelSpec[];
  leaves?: LeafSpec;
  /** Bark tint by height above ground (multiplies the bark texture). */
  barkTint?: (y: number, height: number) => [number, number, number];
  /** Short dead stubs on the bare lower trunk (pines). */
  stubs?: { count: number; range: [number, number]; length: [number, number] };
  /** Smallest branch radius worth meshing up close, and far away. */
  meshRadius: [number, number];
  /** Deepest skeleton level meshed far away. */
  farLevel: number;
}

export function basis(d: THREE.Vector3) {
  const e1 = Math.abs(d.y) > 0.95 ? new THREE.Vector3(1, 0, 0).cross(d).normalize() : new THREE.Vector3().crossVectors(d, UP).normalize();
  const e2 = new THREE.Vector3().crossVectors(d, e1).normalize();
  return [e1, e2] as const;
}

function growBranch(
  random: () => number,
  start: THREE.Vector3,
  dir: THREE.Vector3,
  length: number,
  r0: number,
  taper: number,
  segments: number,
  gravity: number,
  wiggle: number,
  level: number,
  v0: number,
): Branch {
  const points = [start.clone()];
  const radii = [r0];
  const d = dir.clone().normalize();
  const p = start.clone();
  const step = length / segments;
  const jitter = new THREE.Vector3();
  for (let i = 1; i <= segments; i++) {
    jitter.set(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(wiggle);
    d.add(jitter).addScaledVector(UP, gravity * step).normalize();
    p.addScaledVector(d, step);
    points.push(p.clone());
    radii.push(r0 * (1 - (1 - taper) * (i / segments)));
  }
  return { points, radii, level, length, v0 };
}

/** Point, direction and radius at fraction t along a branch. */
function sampleBranch(b: Branch, t: number) {
  const f = t * (b.points.length - 1);
  const i = Math.min(b.points.length - 2, Math.floor(f));
  const k = f - i;
  const point = b.points[i].clone().lerp(b.points[i + 1], k);
  const dir = b.points[i + 1].clone().sub(b.points[i]).normalize();
  const radius = b.radii[i] + (b.radii[i + 1] - b.radii[i]) * k;
  return { point, dir, radius };
}

export function growTree(spec: TreeSpec): Branch[] {
  const random = mulberry32(spec.seed);
  const all: Branch[] = [];
  const t = spec.trunk;
  const stems = t.stems ?? 1;
  const sink = t.sink ?? 0.4;
  let generation: Branch[] = [];
  for (let s = 0; s < stems; s++) {
    const azimuth = (s / stems) * Math.PI * 2 + random() * 0.6;
    const tilt = stems > 1 ? (t.spread ?? 0.4) * (0.6 + random() * 0.6) : t.lean * (0.5 + random() * 0.5);
    const dir = new THREE.Vector3(Math.sin(tilt) * Math.cos(azimuth), Math.cos(tilt), Math.sin(tilt) * Math.sin(azimuth));
    const start = new THREE.Vector3(stems > 1 ? Math.cos(azimuth) * t.radius : 0, -sink, stems > 1 ? Math.sin(azimuth) * t.radius : 0);
    const height = t.height * (stems > 1 ? 0.75 + random() * 0.4 : 1) + sink;
    const trunk = growBranch(random, start, dir, height, t.radius, t.taper, t.segments, t.gravity ?? 0, t.wiggle, 0, 0);
    generation.push(trunk);
    all.push(trunk);
  }
  spec.levels.forEach((level, li) => {
    const next: Branch[] = [];
    for (const parent of generation) {
      const whorl = level.whorl ?? 1;
      const nodes = Math.max(1, Math.round(level.count / whorl));
      let azimuth = random() * Math.PI * 2;
      for (let n = 0; n < nodes; n++) {
        const u = nodes === 1 ? 0.5 : (n + 0.5 + (random() - 0.5) * 0.6) / nodes;
        const tAt = level.range[0] + (level.range[1] - level.range[0]) * Math.min(1, Math.max(0, u));
        const at = sampleBranch(parent, tAt);
        // Skip points below ground (multi-stem shrubs start under it).
        for (let w = 0; w < whorl; w++) {
          azimuth += whorl > 1 ? (Math.PI * 2) / whorl + (random() - 0.5) * 0.5 : 2.39996 + (random() - 0.5) * 0.5;
          const [e1, e2] = basis(at.dir);
          const side = e1.clone().multiplyScalar(Math.cos(azimuth)).addScaledVector(e2, Math.sin(azimuth));
          const angle = level.angle(u) * (0.85 + random() * 0.3);
          const dir = at.dir.clone().multiplyScalar(Math.cos(angle)).addScaledVector(side, Math.sin(angle));
          if (level.upBias) dir.y += level.upBias * 0.6 * (1 - Math.max(0, dir.y));
          dir.normalize();
          let length = parent.length * level.length(u) * (0.8 + random() * 0.4);
          if (level.broken && random() < level.broken) length *= 0.25 + random() * 0.4;
          const r0 = Math.min(at.radius * 0.85, at.radius * level.radius * (0.9 + random() * 0.2));
          if (length < 0.05 || r0 < 0.002) continue;
          const start = at.point.clone().addScaledVector(dir, -at.radius * 0.3);
          const child = growBranch(random, start, dir, length, r0, level.taper ?? 0.2, level.segments, level.gravity, level.wiggle, li + 1, 0);
          next.push(child);
          all.push(child);
        }
      }
    }
    generation = next;
  });
  if (spec.stubs) {
    const trunk = all[0];
    for (let i = 0; i < spec.stubs.count; i++) {
      const at = sampleBranch(trunk, spec.stubs.range[0] + random() * (spec.stubs.range[1] - spec.stubs.range[0]));
      const a = random() * Math.PI * 2;
      const dir = new THREE.Vector3(Math.cos(a), -0.1 + random() * 0.3, Math.sin(a)).normalize();
      const length = spec.stubs.length[0] + random() * (spec.stubs.length[1] - spec.stubs.length[0]);
      all.push(growBranch(random, at.point, dir, length, at.radius * 0.18, 0.5, 2, 0, 0.1, 1, 0));
    }
  }
  return all;
}

// ---------- Wood ----------

export function tube(
  out: PlantGeometry,
  b: Branch,
  radial: number,
  tile: [number, number],
  tint: (p: THREE.Vector3) => [number, number, number],
  flare: number,
  cap: boolean,
) {
  const rings = b.points.length;
  const uRepeat = Math.max(1, Math.round((Math.PI * 2 * b.radii[0]) / tile[0]));
  // Parallel-transported frame, so the tube doesn't twist.
  let tangent = b.points[1].clone().sub(b.points[0]).normalize();
  let normal = basis(tangent)[0].clone();
  const binormal = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  let v = b.v0;
  const base = out.count;
  for (let k = 0; k < rings; k++) {
    const next = k < rings - 1 ? b.points[k + 1].clone().sub(b.points[k]).normalize() : tangent.clone();
    const t = k === 0 ? tangent.clone() : tangent.clone().add(next).normalize();
    if (k > 0) {
      q.setFromUnitVectors(tangent, t);
      normal.applyQuaternion(q);
      tangent = t;
    }
    binormal.crossVectors(tangent, normal).normalize();
    if (k > 0) v += b.points[k].distanceTo(b.points[k - 1]) / tile[1];
    const center = b.points[k];
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      n.copy(normal).multiplyScalar(Math.cos(a)).addScaledVector(binormal, Math.sin(a));
      let r = b.radii[k];
      if (flare > 0 && b.level === 0) {
        // Root buttresses: lobes that swell into the ground.
        const h = Math.max(0, center.y);
        r *= 1 + flare * Math.exp(-h / 0.55) * (0.55 + 0.45 * Math.cos(a * 5 + 0.7));
      }
      p.copy(center).addScaledVector(n, r);
      out.vertex(p, n, tint(p), (j / radial) * uRepeat, v, 0);
    }
  }
  for (let k = 0; k < rings - 1; k++) {
    for (let j = 0; j < radial; j++) {
      const a = base + k * (radial + 1) + j;
      const b1 = a + 1;
      const c = a + radial + 1;
      const d = c + 1;
      out.tri(a, b1, c);
      out.tri(b1, d, c);
    }
  }
  if (cap && b.radii[rings - 1] > 0.02) {
    const end = b.points[rings - 1];
    const tip = out.vertex(end.clone().addScaledVector(tangent, b.radii[rings - 1] * 0.4), tangent, tint(end), 0.5, v + 0.05, 0);
    const ring = base + (rings - 1) * (radial + 1);
    for (let j = 0; j < radial; j++) out.tri(ring + j, ring + j + 1, tip);
  }
}

function woodGeometry(spec: TreeSpec, branches: Branch[], near: boolean) {
  const out = new PlantGeometry();
  const surface = barkSurface(spec.bark);
  const height = spec.trunk.height;
  const minRadius = near ? spec.meshRadius[0] : spec.meshRadius[1];
  for (const b of branches) {
    if (!near && b.level > spec.farLevel) continue;
    if (b.radii[0] < minRadius && b.level > 0) continue;
    const r = b.radii[0];
    const radial = near
      ? r > 0.25 ? 12 : r > 0.12 ? 9 : r > 0.05 ? 6 : r > 0.02 ? 4 : 3
      : r > 0.2 ? 6 : r > 0.06 ? 4 : 3;
    let used = b;
    if (!near && b.points.length > 4) {
      // Fewer rings far away.
      const keep = b.points.filter((_, i) => i % 2 === 0 || i === b.points.length - 1);
      const radii = b.radii.filter((_, i) => i % 2 === 0 || i === b.radii.length - 1);
      used = { ...b, points: keep, radii };
    }
    const tint = (p: THREE.Vector3): [number, number, number] => {
      const base = spec.barkTint ? spec.barkTint(p.y, height) : ([1, 1, 1] as [number, number, number]);
      // Ground contact and the shade deep under the crown.
      const ao = 0.62 + 0.38 * Math.min(1, Math.max(0, (p.y + 0.3) / 1.6));
      return [base[0] * ao, base[1] * ao, base[2] * ao];
    };
    tube(out, used, radial, surface.tile, tint, b.level === 0 ? spec.trunk.flare ?? 0 : 0, true);
  }
  return out;
}

// ---------- Foliage ----------

interface Card {
  base: THREE.Vector3;
  dir: THREE.Vector3;
  side: THREE.Vector3;
  width: number;
  height: number;
  shade: number;
}

function placeCards(spec: TreeSpec, branches: Branch[]): Card[] {
  const leaves = spec.leaves!;
  const random = mulberry32(spec.seed * 7 + 3);
  const cards: Card[] = [];
  const down = new THREE.Vector3(0, -1, 0);
  for (const b of branches) {
    if (!leaves.levels.includes(b.level)) continue;
    const perBranch = leaves.mode === "bough" ? Math.max(1, Math.ceil(b.length / (leaves.size[1] * 0.55))) : leaves.perBranch;
    for (let i = 0; i < perBranch; i++) {
      const f = leaves.mode === "bough"
        ? i / perBranch
        : perBranch === 1 ? 0.5 + (random() - 0.5) * 0.6 : (i + (random() - 0.5) * 0.6) / (perBranch - 1);
      const tAt = leaves.mode === "bough" ? f : leaves.along[0] + (leaves.along[1] - leaves.along[0]) * f;
      const at = sampleBranch(b, Math.min(1, Math.max(0, tAt)));
      const outward = new THREE.Vector3(at.point.x, 0, at.point.z);
      if (outward.lengthSq() < 1e-4) outward.set(random() - 0.5, 0, random() - 0.5);
      outward.normalize();
      let size = leaves.size[0] + random() * (leaves.size[1] - leaves.size[0]);
      const dir = new THREE.Vector3();
      const side = new THREE.Vector3();
      switch (leaves.mode) {
        case "spray":
        case "tuft": {
          dir.copy(at.dir).addScaledVector(UP, leaves.mode === "tuft" ? 0.9 : 0.25).addScaledVector(outward, 0.25);
          dir.add(new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(0.7)).normalize();
          // Side vector: horizontal across the spray, then rolled a little, so most sprays face the sky.
          side.crossVectors(dir, UP);
          if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
          side.normalize().applyAxisAngle(dir, (random() - 0.5) * 2 * (1 - (leaves.face ?? 0.5)) * 1.6);
          break;
        }
        case "flat": {
          dir.copy(at.dir).setY(0);
          if (dir.lengthSq() < 1e-4) dir.copy(outward);
          dir.normalize().applyAxisAngle(UP, (random() - 0.5) * 1.2);
          // Mostly level sprays, tipped enough that the canopy has depth seen from the ground.
          dir.y = (random() - 0.5) * 0.9;
          dir.normalize();
          side.crossVectors(UP, dir).normalize();
          side.y += (random() - 0.5) * 0.9;
          side.normalize();
          break;
        }
        case "hang": {
          dir.copy(down).addScaledVector(at.dir, 0.35).addScaledVector(outward, 0.15);
          dir.add(new THREE.Vector3(random() - 0.5, 0, random() - 0.5).multiplyScalar(0.3)).normalize();
          side.crossVectors(dir, outward);
          if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
          side.normalize().applyAxisAngle(dir, (random() - 0.5) * 1.4);
          break;
        }
        case "bough": {
          dir.copy(at.dir);
          side.crossVectors(dir, UP).normalize();
          size *= 1 - 0.35 * (i / perBranch);
          // Two cards per spot in a shallow V, so boughs have thickness from the side.
          for (const roll of [-0.45, 0.45]) {
            const s2 = side.clone().applyAxisAngle(dir, roll + (random() - 0.5) * 0.2);
            cards.push({ base: at.point.clone(), dir: dir.clone(), side: s2, width: size / leaves.aspect, height: size, shade: 1 });
          }
          continue;
        }
      }
      cards.push({ base: at.point.clone().addScaledVector(dir, -size * 0.08), dir, side, width: size / leaves.aspect, height: size, shade: 1 });
    }
  }
  if (spec.bark === "spruce") {
    // The leader: a few upright shoots crowning the spire.
    const trunk = branches[0];
    const top = trunk.points[trunk.points.length - 1];
    for (let i = 0; i < 3; i++) {
      const side = new THREE.Vector3(Math.cos(i * 2.1), 0, Math.sin(i * 2.1));
      cards.push({ base: top.clone().addScaledVector(UP, -1.6), dir: UP.clone().addScaledVector(side, 0.08).normalize(), side, width: 0.9, height: 2.2, shade: 1 });
    }
  }
  return cards;
}

function cardGeometry(cards: Card[], near: boolean, spec: TreeSpec) {
  const leaves = spec.leaves!;
  const out = new PlantGeometry();
  if (!cards.length) return out;
  // Crown bounds, for soft "one mass" normals and self-shadowing (inner and lower leaves darker).
  const box = new THREE.Box3();
  for (const c of cards) box.expandByPoint(c.base.clone().addScaledVector(c.dir, c.height * 0.5));
  const center = box.getCenter(new THREE.Vector3());
  const radii = box.getSize(new THREE.Vector3()).multiplyScalar(0.5).max(new THREE.Vector3(0.3, 0.3, 0.3));
  const random = mulberry32(spec.seed * 13 + 1);
  const keep = near ? 1 : leaves.farKeep;
  const grow = near ? 1 : leaves.farScale;
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const radial = new THREE.Vector3();
  cards.forEach((c, index) => {
    if (!near && random() > keep) return;
    const w = c.width * grow * 0.5;
    const h = c.height * grow;
    const mid = c.base.clone().addScaledVector(c.dir, h * 0.5);
    radial.subVectors(mid, center).divide(radii);
    const depth = Math.min(1, radial.length());
    const lift = THREE.MathUtils.clamp(radial.y * 0.5 + 0.5, 0, 1);
    const ao = 0.5 + 0.32 * depth + 0.22 * lift;
    const vary = 0.88 + random() * 0.24;
    const shade = ao * vary * c.shade;
    // Normal: mostly "out of the crown", partly the card's own facing.
    const own = new THREE.Vector3().crossVectors(c.side, c.dir).normalize();
    radial.normalize();
    if (own.dot(radial) < 0) own.negate();
    n.copy(radial).multiplyScalar(0.62).addScaledVector(own, 0.38).addScaledVector(UP, 0.18).normalize();
    const color: [number, number, number] = [shade, shade, shade];
    const base = out.count;
    const corners: [number, number][] = [[-1, 0], [1, 0], [1, 1], [-1, 1]];
    for (const [sx, sy] of corners) {
      p.copy(c.base).addScaledVector(c.side, sx * w).addScaledVector(c.dir, sy * h);
      out.vertex(p, n, color, (sx + 1) / 2, sy, 1);
    }
    out.tri(base, base + 1, base + 2);
    out.tri(base, base + 2, base + 3);
    void index;
  });
  return out;
}

export interface TreeModel {
  wood: { near: THREE.BufferGeometry; far: THREE.BufferGeometry };
  leaves?: { near: THREE.BufferGeometry; far: THREE.BufferGeometry };
}

export function buildTree(spec: TreeSpec): TreeModel {
  const branches = growTree(spec);
  const model: TreeModel = {
    wood: { near: woodGeometry(spec, branches, true).build(), far: woodGeometry(spec, branches, false).build() },
  };
  if (spec.leaves) {
    const cards = placeCards(spec, branches);
    model.leaves = { near: cardGeometry(cards, true, spec).build(), far: cardGeometry(cards, false, spec).build() };
  }
  return model;
}

// ---------- Species ----------
// Sizes are for a mature tree at scale 1 (instances vary from about 0.7 to 1.3).

const lerp = THREE.MathUtils.lerp;

export const TREE_SPECS: Record<string, TreeSpec> = {
  // Pedunculate oak: a short stout bole dividing into heavy, twisting limbs; broad domed crown,
  // as wide as it is tall. Deep-fissured grey-brown bark.
  oak: {
    seed: 11,
    bark: "oak",
    trunk: { height: 8.5, radius: 0.46, taper: 0.4, segments: 8, lean: 0.08, wiggle: 0.12, flare: 0.55 },
    levels: [
      { count: 7, range: [0.42, 1], angle: (u) => lerp(1.05, 0.45, u), length: (u) => lerp(0.82, 0.55, u), radius: 0.62, taper: 0.22, segments: 6, gravity: -0.015, wiggle: 0.32, upBias: 0.2 },
      { count: 5, range: [0.25, 1], angle: () => 0.75, length: (u) => lerp(0.55, 0.38, u), radius: 0.55, taper: 0.25, segments: 4, gravity: 0.03, wiggle: 0.4, upBias: 0.35 },
      { count: 4, range: [0.3, 1], angle: () => 0.7, length: () => 0.55, radius: 0.6, taper: 0.3, segments: 2, gravity: 0.05, wiggle: 0.35, upBias: 0.3 },
    ],
    leaves: { kind: "oak", levels: [2, 3], perBranch: 4, along: [0.3, 1], size: [1.3, 1.8], aspect: 1, mode: "spray", farKeep: 0.3, farScale: 2.0, face: 0.6 },
    meshRadius: [0.028, 0.09],
    farLevel: 1,
  },
  // Silver birch: slender white trunk to the top, narrow oval crown, ascending branches whose
  // fine twigs hang in curtains.
  birch: {
    seed: 21,
    bark: "birch",
    barkTint: (y) => {
      // Older birches go dark and fissured at the base.
      const k = THREE.MathUtils.smoothstep(y, 0.2, 2.4);
      return [lerp(0.32, 1, k), lerp(0.3, 1, k), lerp(0.29, 1, k)];
    },
    trunk: { height: 16, radius: 0.19, taper: 0.08, segments: 12, lean: 0.06, wiggle: 0.06, flare: 0.25 },
    levels: [
      { count: 18, range: [0.32, 0.97], angle: (u) => lerp(0.95, 0.55, u), length: (u) => lerp(0.3, 0.14, u), radius: 0.45, taper: 0.2, segments: 5, gravity: -0.07, wiggle: 0.22, upBias: 0.3 },
      { count: 8, range: [0.2, 1], angle: () => 0.65, length: () => 0.5, radius: 0.5, taper: 0.3, segments: 3, gravity: -0.35, wiggle: 0.25 },
    ],
    leaves: { kind: "birch", levels: [1, 2], perBranch: 4, along: [0.2, 1], size: [1.2, 1.6], aspect: 1, mode: "hang", farKeep: 0.3, farScale: 1.9, face: 0.4 },
    meshRadius: [0.018, 0.05],
    farLevel: 1,
  },
  // Norway spruce: dead-straight trunk to a pointed leader; whorls of branches all the way down,
  // longest at the bottom, sweeping down then up at the tips. A narrow cone.
  spruce: {
    seed: 31,
    bark: "spruce",
    trunk: { height: 21, radius: 0.32, taper: 0.03, segments: 10, lean: 0.02, wiggle: 0.02, flare: 0.35 },
    levels: [
      { count: 150, whorl: 6, range: [0.05, 0.97], angle: (u) => lerp(1.95, 1.2, u), length: (u) => lerp(0.21, 0.04, u), radius: 0.22, taper: 0.25, segments: 3, gravity: 0.05, wiggle: 0.08 },
    ],
    leaves: { kind: "spruce", levels: [1], perBranch: 1, along: [0, 1], size: [1.5, 2.1], aspect: 0.8, mode: "bough", farKeep: 0.3, farScale: 1.7 },
    meshRadius: [0.035, 1],
    farLevel: 0,
  },
  // Scots pine: tall bare bole, orange-red higher up; a high, open, flat-topped crown of crooked
  // branches carrying blue-green needle tufts.
  pine: {
    seed: 41,
    bark: "pine",
    barkTint: (y, h) => {
      // Grey-brown plated bark low down, the famous orange "fox" colour higher up.
      const k = THREE.MathUtils.smoothstep(y / h, 0.25, 0.6);
      return [lerp(0.62, 1.05, k), lerp(0.58, 1, k), lerp(0.58, 0.95, k)];
    },
    trunk: { height: 18.5, radius: 0.3, taper: 0.28, segments: 10, lean: 0.1, wiggle: 0.06, flare: 0.3 },
    levels: [
      { count: 13, range: [0.58, 1], angle: (u) => lerp(1.3, 0.6, u), length: (u) => lerp(0.3, 0.14, u), radius: 0.42, taper: 0.25, segments: 5, gravity: 0.05, wiggle: 0.32, upBias: 0.25 },
      { count: 7, range: [0.25, 1], angle: () => 0.75, length: () => 0.48, radius: 0.5, taper: 0.3, segments: 3, gravity: 0.12, wiggle: 0.3, upBias: 0.4 },
    ],
    leaves: { kind: "pine", levels: [1, 2], perBranch: 4, along: [0.3, 1], size: [1.3, 1.8], aspect: 1, mode: "tuft", farKeep: 0.3, farScale: 1.9, face: 0.7 },
    stubs: { count: 9, range: [0.2, 0.55], length: [0.25, 0.8] },
    meshRadius: [0.022, 0.07],
    farLevel: 1,
  },
  // Umbrella thorn acacia: a short trunk forking low into several ascending stems that spread into
  // a wide, flat-topped, layered canopy.
  acacia: {
    seed: 51,
    bark: "acacia",
    trunk: { height: 1.9, radius: 0.24, taper: 0.8, segments: 3, lean: 0.12, wiggle: 0.1, flare: 0.3 },
    levels: [
      { count: 4, range: [0.8, 1], angle: () => 0.62, length: () => 2.4, radius: 0.72, taper: 0.4, segments: 5, gravity: -0.035, wiggle: 0.22 },
      { count: 6, range: [0.4, 1], angle: () => 0.95, length: (u) => lerp(0.75, 0.45, u), radius: 0.5, taper: 0.3, segments: 4, gravity: -0.12, wiggle: 0.3 },
      { count: 4, range: [0.3, 1], angle: () => 1.0, length: () => 0.55, radius: 0.5, taper: 0.3, segments: 2, gravity: -0.15, wiggle: 0.35 },
    ],
    leaves: { kind: "acacia", levels: [2, 3], perBranch: 4, along: [0.2, 1], size: [1.4, 2.0], aspect: 1, mode: "flat", farKeep: 0.3, farScale: 2.0 },
    meshRadius: [0.025, 0.07],
    farLevel: 1,
  },
  // Weeping willow: short thick trunk, big arching limbs, and long pale-green whips hanging
  // almost to the ground in a curtain.
  willow: {
    seed: 71,
    bark: "willow",
    trunk: { height: 3.4, radius: 0.52, taper: 0.65, segments: 4, lean: 0.18, wiggle: 0.12, flare: 0.5 },
    levels: [
      { count: 6, range: [0.7, 1], angle: () => 0.62, length: () => 2.0, radius: 0.62, taper: 0.25, segments: 6, gravity: -0.05, wiggle: 0.22 },
      { count: 6, range: [0.3, 1], angle: () => 0.9, length: (u) => lerp(0.6, 0.42, u), radius: 0.5, taper: 0.3, segments: 4, gravity: -0.16, wiggle: 0.25 },
    ],
    leaves: { kind: "willow", levels: [2], perBranch: 5, along: [0.15, 1], size: [2.6, 3.6], aspect: 2, mode: "hang", farKeep: 0.3, farScale: 1.7 },
    meshRadius: [0.03, 0.08],
    farLevel: 1,
  },
  // A leafy deciduous shrub (hazel, dogwood): many stems from the ground arching outwards.
  bush: {
    seed: 81,
    bark: "twig",
    trunk: { height: 2.0, radius: 0.035, taper: 0.3, segments: 4, lean: 0, wiggle: 0.2, stems: 6, spread: 0.45, gravity: -0.06, sink: 0.15 },
    levels: [{ count: 4, range: [0.35, 1], angle: () => 0.75, length: () => 0.42, radius: 0.6, taper: 0.3, segments: 2, gravity: 0, wiggle: 0.3, upBias: 0.3 }],
    leaves: { kind: "shrub", levels: [0, 1], perBranch: 2, along: [0.45, 1], size: [0.7, 0.95], aspect: 1, mode: "spray", farKeep: 0.35, farScale: 1.8, face: 0.5 },
    meshRadius: [0.01, 0.03],
    farLevel: 0,
  },
  // Low twiggy shrubs: creosote in the desert, dwarf birch and willow in the tundra.
  scrub: {
    seed: 121,
    bark: "twig",
    trunk: { height: 0.95, radius: 0.025, taper: 0.3, segments: 3, lean: 0, wiggle: 0.35, stems: 8, spread: 0.6, sink: 0.1 },
    levels: [{ count: 3, range: [0.3, 1], angle: () => 0.8, length: () => 0.45, radius: 0.6, taper: 0.3, segments: 2, gravity: 0.05, wiggle: 0.4, upBias: 0.4 }],
    leaves: { kind: "scrub", levels: [0, 1], perBranch: 2, along: [0.4, 1], size: [0.45, 0.65], aspect: 1, mode: "spray", farKeep: 0.4, farScale: 1.6, face: 0.4 },
    meshRadius: [0.008, 0.02],
    farLevel: 0,
  },
  // A standing dead tree: bleached, barkless, with snapped-off limbs.
  deadtree: {
    seed: 91,
    bark: "dead",
    trunk: { height: 8.5, radius: 0.3, taper: 0.3, segments: 7, lean: 0.12, wiggle: 0.1, flare: 0.35 },
    levels: [
      { count: 6, range: [0.35, 0.95], angle: (u) => lerp(1.0, 0.6, u), length: (u) => lerp(0.4, 0.22, u), radius: 0.45, taper: 0.25, segments: 4, gravity: 0.03, wiggle: 0.4, upBias: 0.3, broken: 0.35 },
      { count: 3, range: [0.3, 1], angle: () => 0.7, length: () => 0.45, radius: 0.5, taper: 0.3, segments: 3, gravity: 0.05, wiggle: 0.45, broken: 0.3 },
    ],
    meshRadius: [0.02, 0.07],
    farLevel: 1,
  },
};
