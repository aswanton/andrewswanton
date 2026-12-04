// Plant models and their materials (no downloaded assets). Trees come from the branching
// generator in trees.ts; this file adds palms, saguaros, rocks, cattails, ferns, water lilies,
// grass and wildflowers, and the shared plant shader: wind sway, leaf flutter, and light
// shining through thin leaves when you look towards the sun.
import * as THREE from "three";
import { mergeVertices, toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { mulberry32 } from "./noise";
import { barkSurface, cactusSurface, flowerTexture, FLOWER_ATLAS, leafTexture, type LeafKind } from "./textures";
import { basis, buildTree, PlantGeometry, TREE_SPECS, tube, type Branch } from "./trees";
import { createSeaFlora } from "./seaflora";

export interface PlantPart {
  near: THREE.BufferGeometry;
  far: THREE.BufferGeometry;
  material: THREE.Material;
}

export interface PlantModels {
  parts: PlantPart[];
}

const UP = new THREE.Vector3(0, 1, 0);

/** An sRGB hex colour as linear [r, g, b] (vertex colours are linear). */
function lin(hex: number): [number, number, number] {
  const c = new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
  return [c.r, c.g, c.b];
}

function scaleColor(c: [number, number, number], k: number): [number, number, number] {
  return [c[0] * k, c[1] * k, c[2] * k];
}

function mixColor(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** A flat card: `base` is the middle of its bottom edge, it rises along `dir` and spans `side`. */
function card(
  out: PlantGeometry,
  base: THREE.Vector3,
  dir: THREE.Vector3,
  side: THREE.Vector3,
  width: number,
  height: number,
  uv: readonly [number, number, number, number],
  normal: THREE.Vector3,
  color: [number, number, number],
  leaf: number,
) {
  const p = new THREE.Vector3();
  const start = out.count;
  const corners: [number, number][] = [[-1, 0], [1, 0], [1, 1], [-1, 1]];
  for (const [sx, sy] of corners) {
    p.copy(base).addScaledVector(side, sx * width * 0.5).addScaledVector(dir, sy * height);
    out.vertex(p, normal, color, uv[0] + ((sx + 1) / 2) * (uv[2] - uv[0]), uv[1] + sy * (uv[3] - uv[1]), leaf);
  }
  out.tri(start, start + 1, start + 2);
  out.tri(start, start + 2, start + 3);
}

/** A curved, textured strip (palm frond, fern frond) along a drooping path, folded into a shallow V. */
function frondStrip(
  out: PlantGeometry,
  base: THREE.Vector3,
  azimuth: number,
  elevation: number,
  length: number,
  width: number,
  segments: number,
  droop: number,
  fold: number,
  color: [number, number, number],
  random: () => number,
) {
  const d = new THREE.Vector3(Math.cos(elevation) * Math.cos(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.sin(azimuth));
  const p = base.clone();
  const step = length / segments;
  const rows: number[][] = [];
  for (let k = 0; k <= segments; k++) {
    const t = k / segments;
    if (k > 0) {
      d.addScaledVector(UP, -droop * step / length * (0.6 + t)).normalize();
      d.x += (random() - 0.5) * 0.04;
      d.z += (random() - 0.5) * 0.04;
      d.normalize();
      p.addScaledVector(d, step);
    }
    const side = new THREE.Vector3().crossVectors(d, UP);
    if (side.lengthSq() < 1e-4) side.set(Math.sin(azimuth), 0, -Math.cos(azimuth));
    side.normalize();
    const lift = new THREE.Vector3().crossVectors(side, d).normalize();
    const hw = width * 0.5;
    const left = p.clone().addScaledVector(side, -Math.cos(fold) * hw).addScaledVector(lift, Math.sin(fold) * hw);
    const right = p.clone().addScaledVector(side, Math.cos(fold) * hw).addScaledVector(lift, Math.sin(fold) * hw);
    const n = lift.clone().lerp(UP, 0.4).normalize();
    const shade = scaleColor(color, 0.8 + 0.25 * t);
    rows.push([out.vertex(left, n, shade, 0, t, 1), out.vertex(p, n, shade, 0.5, t, 1), out.vertex(right, n, shade, 1, t, 1)]);
  }
  for (let k = 0; k < segments; k++) {
    const [l0, c0, r0] = rows[k];
    const [l1, c1, r1] = rows[k + 1];
    out.tri(l0, c0, l1);
    out.tri(c0, c1, l1);
    out.tri(c0, r0, c1);
    out.tri(r0, r1, c1);
  }
}

/** A low-poly ellipsoid (coconut, cattail head). */
function blob(out: PlantGeometry, center: THREE.Vector3, radii: THREE.Vector3, color: [number, number, number], uv: [number, number], leaf: number, lat = 5, lon = 7) {
  const start = out.count;
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i <= lat; i++) {
    const theta = (i / lat) * Math.PI;
    for (let j = 0; j <= lon; j++) {
      const phi = (j / lon) * Math.PI * 2;
      n.set(Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi));
      p.copy(n).multiply(radii).add(center);
      out.vertex(p, n, color, uv[0], uv[1], leaf);
    }
  }
  for (let i = 0; i < lat; i++) {
    for (let j = 0; j < lon; j++) {
      const a = start + i * (lon + 1) + j;
      const b = a + lon + 1;
      out.tri(a, b, a + 1);
      out.tri(a + 1, b, b + 1);
    }
  }
}

// ---------- Palm ----------

/**
 * Coconut palm: a slender, leaning, gently curved trunk with a swollen base and old leaf-scar
 * rings, topped by a crown of long arching pinnate fronds, a few dead ones hanging, and nuts.
 */
function palm(near: boolean) {
  const random = mulberry32(61);
  const wood = new PlantGeometry();
  const leaves = new PlantGeometry();
  const height = 12.5;
  const rings = near ? 14 : 6;
  const points: THREE.Vector3[] = [];
  const radii: number[] = [];
  for (let k = 0; k <= rings; k++) {
    const t = k / rings;
    const y = -0.4 + t * (height + 0.4);
    const x = 2.2 * Math.pow(t, 1.8) + 0.25 * Math.sin(t * Math.PI);
    points.push(new THREE.Vector3(x, y, 0.15 * Math.sin(t * 5)));
    radii.push(0.165 + 0.19 * Math.exp(-Math.max(0, y) / 0.6) + 0.025 * (1 - t));
  }
  const trunk: Branch = { points, radii, level: 0, length: height, v0: 0 };
  const surface = barkSurface("palm");
  tube(wood, trunk, near ? 10 : 6, surface.tile, (p) => scaleColor([1, 1, 1], 0.7 + 0.3 * Math.min(1, (p.y + 0.4) / 2)), 0, true);
  const top = points[points.length - 1].clone();
  if (near) {
    // Coconuts in a cluster under the crown.
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + random() * 0.4;
      const c = top.clone().add(new THREE.Vector3(Math.cos(a) * 0.32, -0.35 - random() * 0.25, Math.sin(a) * 0.32));
      blob(wood, c, new THREE.Vector3(0.14, 0.16, 0.14), i % 3 ? [0.95, 0.85, 0.45] : [0.75, 0.6, 0.42], [0.5, 0.5], 0, 4, 6);
    }
  }
  const fronds = near ? 24 : 12;
  for (let i = 0; i < fronds; i++) {
    const age = i / fronds;
    const azimuth = i * 2.39996 + random() * 0.3;
    const elevation = 0.95 - age * 1.25 + (random() - 0.5) * 0.15;
    const length = 4.4 + random() * 1.1 - age * 0.4;
    frondStrip(leaves, top.clone().addScaledVector(UP, -0.15), azimuth, elevation, length, 1.6, near ? 9 : 4, 1.2 + age * 1.2, -0.5, [1, 1, 1], random);
  }
  // Old fronds hang brown against the trunk.
  for (let i = 0; i < (near ? 4 : 2); i++) {
    frondStrip(leaves, top.clone().addScaledVector(UP, -0.3), i * 1.7 + 0.5, -1.15, 3.4, 1.1, near ? 5 : 3, 0.3, -0.3, [1.7, 1.05, 0.55], random);
  }
  return { wood: wood.build(), leaves: leaves.build() };
}

// ---------- Saguaro ----------

/** A fluted column: `ribs` crests with grooves between, a rounded top. */
function ribbed(out: PlantGeometry, points: THREE.Vector3[], radii: number[], ribs: number, depth: number, tile: [number, number], color: [number, number, number]) {
  const radial = ribs * 2;
  let tangent = points[1].clone().sub(points[0]).normalize();
  let normal = basis(tangent)[0].clone();
  const binormal = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const start = out.count;
  let v = 0;
  for (let k = 0; k < points.length; k++) {
    const next = k < points.length - 1 ? points[k + 1].clone().sub(points[k]).normalize() : tangent.clone();
    const t = k === 0 ? tangent.clone() : tangent.clone().add(next).normalize();
    if (k > 0) {
      q.setFromUnitVectors(tangent, t);
      normal.applyQuaternion(q);
      tangent = t;
      v += points[k].distanceTo(points[k - 1]) / tile[1];
    }
    binormal.crossVectors(tangent, normal).normalize();
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      n.copy(normal).multiplyScalar(Math.cos(a)).addScaledVector(binormal, Math.sin(a));
      const r = radii[k] * (j % 2 === 1 ? 1 : 1 - depth);
      p.copy(points[k]).addScaledVector(n, r);
      out.vertex(p, n, color, j / 2, v, 0);
    }
  }
  for (let k = 0; k < points.length - 1; k++) {
    for (let j = 0; j < radial; j++) {
      const a = start + k * (radial + 1) + j;
      const b = a + 1;
      const c = a + radial + 1;
      const d = c + 1;
      out.tri(a, b, c);
      out.tri(b, d, c);
    }
  }
  const tip = out.vertex(points[points.length - 1].clone().addScaledVector(tangent, radii[radii.length - 1] * 0.3), tangent, color, 0, v, 0);
  const ring = start + (points.length - 1) * (radial + 1);
  for (let j = 0; j < radial; j++) out.tri(ring + j, ring + j + 1, tip);
}

/** Radii for a column of radius r that rounds off into a dome over its last `dome` metres. */
function domed(lengths: number[], r: number, dome: number, total: number) {
  return lengths.map((s) => {
    const fromTop = total - s;
    return fromTop < dome ? r * Math.sqrt(Math.max(0.02, 1 - Math.pow(1 - fromTop / dome, 2))) : r;
  });
}

/**
 * Saguaro: a tall fluted green column (about 16 ribs, white-grey spine clusters along each crest)
 * with a rounded top; arms grow out level, then turn and climb parallel to the trunk.
 */
function cactus(near: boolean) {
  const out = new PlantGeometry();
  const surface = cactusSurface();
  const ribs = near ? 16 : 10;
  const green: [number, number, number] = [1, 1, 1];
  const random = mulberry32(73);
  const height = 8.2;
  const steps = near ? 16 : 7;
  const pts: THREE.Vector3[] = [];
  const along: number[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    // Finer steps near the top for the dome.
    const s = -0.3 + (height + 0.3) * (1 - Math.pow(1 - t, 1.6));
    pts.push(new THREE.Vector3(0.03 * Math.sin(s * 0.7), s, 0));
    along.push(s + 0.3);
  }
  const trunkRadii = domed(along, 0.3, 0.45, height + 0.3).map((r, k) => r * (1 + 0.06 * Math.sin((k / steps) * Math.PI)));
  ribbed(out, pts, trunkRadii, ribs, 0.1, surface.tile, green);
  const arms: [number, number, number][] = [[3.1, 0.3, 2.6], [3.9, 2.4, 2.0], [4.6, 4.3, 1.5]];
  for (const [y, azimuth, rise] of arms) {
    const dir = new THREE.Vector3(Math.cos(azimuth), 0, Math.sin(azimuth));
    const armPts: THREE.Vector3[] = [];
    const armAlong: number[] = [];
    const n = near ? 12 : 6;
    const out0 = 0.15;
    const reach = 0.55 + random() * 0.15;
    const bend = 0.42;
    // Out level from inside the trunk, a quarter-turn upwards, then straight up.
    const path = (t: number) => {
      const total = reach + (Math.PI / 2) * bend + rise;
      const s = t * total;
      if (s < reach) return new THREE.Vector3().addScaledVector(dir, out0 + s).setY(y + s * 0.15);
      if (s < reach + (Math.PI / 2) * bend) {
        const a = (s - reach) / bend;
        return new THREE.Vector3().addScaledVector(dir, out0 + reach + Math.sin(a) * bend).setY(y + reach * 0.15 + (1 - Math.cos(a)) * bend);
      }
      return new THREE.Vector3().addScaledVector(dir, out0 + reach + bend).setY(y + reach * 0.15 + bend + (s - reach - (Math.PI / 2) * bend));
    };
    let len = 0;
    for (let k = 0; k <= n; k++) {
      const p = path(1 - Math.pow(1 - k / n, 1.4));
      if (k > 0) len += p.distanceTo(armPts[armPts.length - 1]);
      armPts.push(p);
      armAlong.push(len);
    }
    ribbed(out, armPts, domed(armAlong, 0.22, 0.32, len), Math.round(ribs * 0.8), 0.1, surface.tile, green);
  }
  const g = out.build();
  g.computeVertexNormals();
  return g;
}

// ---------- Rocks ----------

/**
 * A weathered rock: a lumpy core broken by flat fracture planes, the base settled into the soil.
 * Edges stay sharp (creased normals) while the weathered faces stay smooth.
 */
function rockShape(radius: number, detail: number, squash: THREE.Vector3, seed: number, cuts: number) {
  const random = mulberry32(seed);
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(radius, detail);
  g.deleteAttribute("normal");
  g.deleteAttribute("uv");
  g = mergeVertices(g);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const lumps = Array.from({ length: 4 }, () => new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize());
  const planes = Array.from({ length: cuts }, () => ({
    n: new THREE.Vector3(random() - 0.5, (random() - 0.3) * 1.2, random() - 0.5).normalize(),
    d: radius * (0.5 + random() * 0.3),
  }));
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const dir = v.clone().normalize();
    let k = 1;
    for (const l of lumps) k += Math.max(0, dir.dot(l)) ** 3 * 0.18;
    k += Math.sin(dir.x * 7.1 + seed) * Math.sin(dir.y * 6.3) * Math.sin(dir.z * 5.7 - seed) * 0.08;
    v.multiplyScalar(k);
    for (const plane of planes) {
      const over = v.dot(plane.n) - plane.d;
      if (over > 0) v.addScaledVector(plane.n, -over);
    }
    v.multiply(squash);
    v.y = Math.max(v.y, -radius * squash.y * 0.35);
    pos.setXYZ(i, v.x, v.y - radius * squash.y * 0.18, v.z);
  }
  const creased = toCreasedNormals(g, 0.55);
  creased.computeBoundingSphere();
  return creased;
}

function rockGeometry(parts: { radius: number; detail: number; squash: THREE.Vector3; seed: number; cuts: number; offset: THREE.Vector3; color: number }[]) {
  const out = new PlantGeometry();
  for (const part of parts) {
    const g = rockShape(part.radius, part.detail, part.squash, part.seed, part.cuts);
    const pos = g.attributes.position;
    const nor = g.attributes.normal;
    const base = lin(part.color);
    const p = new THREE.Vector3();
    const n = new THREE.Vector3();
    const start = out.count;
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i).add(part.offset);
      n.fromBufferAttribute(nor, i);
      // Darker in the soil line and under overhangs.
      const ground = Math.min(1, Math.max(0, (p.y + part.radius * 0.1) / (part.radius * 0.5)));
      out.vertex(p, n, scaleColor(base, 0.62 + 0.38 * ground * (0.8 + 0.2 * Math.max(0, n.y))), 0, 0, 0);
    }
    for (let i = 0; i < pos.count; i += 3) out.tri(start + i, start + i + 1, start + i + 2);
  }
  return out.build();
}

// ---------- Wetland and understorey ----------

/**
 * Cattails (bulrush): fans of long, flat, blue-green strap leaves, and stiff stalks carrying the
 * brown velvety seed head with a thin spike above.
 */
function cattails(near: boolean) {
  const out = new PlantGeometry();
  const random = mulberry32(101);
  const leafColor = lin(0x6a7d3c);
  const old = lin(0x9a8a54);
  const shoots = near ? 7 : 4;
  for (let s = 0; s < shoots; s++) {
    const a0 = random() * Math.PI * 2;
    const r0 = Math.sqrt(random()) * 0.5;
    const root = new THREE.Vector3(Math.cos(a0) * r0, -0.25, Math.sin(a0) * r0);
    const blades = near ? 5 : 3;
    for (let b = 0; b < blades; b++) {
      const azimuth = random() * Math.PI * 2;
      const height = 1.5 + random() * 0.8;
      const lean = 0.08 + random() * 0.25;
      const d = new THREE.Vector3(Math.cos(azimuth) * lean, 1, Math.sin(azimuth) * lean).normalize();
      const p = root.clone();
      const segs = near ? 5 : 3;
      const width = 0.022 + random() * 0.01;
      const twist = (random() - 0.5) * 1.2;
      const color = random() < 0.15 ? old : leafColor;
      let prev: [number, number] | null = null;
      for (let k = 0; k <= segs; k++) {
        const t = k / segs;
        if (k > 0) {
          d.addScaledVector(new THREE.Vector3(Math.cos(azimuth), 0, Math.sin(azimuth)), 0.18 * t).normalize();
          p.addScaledVector(d, height / segs);
        }
        const side = new THREE.Vector3(-Math.sin(azimuth + twist * t), 0, Math.cos(azimuth + twist * t));
        const w = width * (1 - t * 0.85);
        const n = new THREE.Vector3().crossVectors(side, d).normalize().lerp(UP, 0.3).normalize();
        const shade = scaleColor(color, 0.55 + 0.5 * t);
        const pair: [number, number] = [
          out.vertex(p.clone().addScaledVector(side, -w), n, shade, 0, t, 1),
          out.vertex(p.clone().addScaledVector(side, w), n, shade, 1, t, 1),
        ];
        if (prev) {
          out.tri(prev[0], prev[1], pair[0]);
          out.tri(prev[1], pair[1], pair[0]);
        }
        prev = pair;
      }
    }
    if (s % 2 === 0) {
      // Flower stalk with the brown seed head.
      const h = 1.7 + random() * 0.5;
      const lean = new THREE.Vector3((random() - 0.5) * 0.08, 1, (random() - 0.5) * 0.08).normalize();
      const stalk: Branch = { points: [root.clone(), root.clone().addScaledVector(lean, h + 0.18)], radii: [0.008, 0.005], level: 2, length: h, v0: 0 };
      tube(out, stalk, 3, [1, 1], () => lin(0x6f7f44), 0, false);
      blob(out, root.clone().addScaledVector(lean, h - 0.09), new THREE.Vector3(0.017, 0.1, 0.017), lin(0x4e3220), [0.5, 0.5], 1, 4, 6);
    }
  }
  return out.build();
}

/** Male fern: a shuttlecock of lance-shaped fronds rising from one crown and arching outwards. */
function fern(near: boolean) {
  const out = new PlantGeometry();
  const random = mulberry32(111);
  const fronds = near ? 11 : 6;
  for (let i = 0; i < fronds; i++) {
    const length = 0.85 + random() * 0.4;
    frondStrip(out, new THREE.Vector3(0, 0.03, 0), i * 2.39996, 0.95 + random() * 0.35, length, length * 0.5, near ? 6 : 3, 1.3, 0.12, [1, 1, 1], random);
  }
  return out.build();
}

/** Water lily: notched round pads lying on the water, and a cupped white-to-pink flower. */
function lilyPads(near: boolean) {
  const out = new PlantGeometry();
  const random = mulberry32(131);
  const pads = near ? 6 : 3;
  for (let i = 0; i < pads; i++) {
    const a = random() * Math.PI * 2;
    const d = i === 0 ? 0 : 0.35 + random() * 0.55;
    const r = 0.14 + random() * 0.14;
    const center = new THREE.Vector3(Math.cos(a) * d, 0.01, Math.sin(a) * d);
    const spin = random() * Math.PI * 2;
    const forward = new THREE.Vector3(Math.cos(spin), 0, Math.sin(spin));
    const side = new THREE.Vector3(-forward.z, 0, forward.x);
    const shade = 0.85 + random() * 0.25;
    card(out, center.clone().addScaledVector(forward, -r), forward, side, r * 2, r * 2, [0, 0, 1, 1], UP, [shade, shade, shade], 0);
  }
  return out.build();
}

function lilyFlower() {
  const out = new PlantGeometry();
  const random = mulberry32(137);
  const center = new THREE.Vector3(0.12, 0.02, -0.06);
  const white = lin(0xf6f0ea);
  const pink = lin(0xf0b8cc);
  const sepal = lin(0x6f8a48);
  const layers: [number, number, number, [number, number, number]][] = [
    [4, 0.075, 0.2, sepal],
    [8, 0.07, 0.55, white],
    [8, 0.058, 0.95, white],
    [6, 0.042, 1.25, pink],
  ];
  for (const [count, length, rise, color] of layers) {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + random() * 0.2 + rise;
      const dir = new THREE.Vector3(Math.cos(a) * Math.cos(rise * 0.7), Math.sin(rise * 0.7), Math.sin(a) * Math.cos(rise * 0.7)).normalize();
      const side = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
      const n = new THREE.Vector3().crossVectors(dir, side).normalize();
      if (n.y < 0) n.negate();
      // A pointed oval petal as a diamond fan.
      const tip = center.clone().addScaledVector(dir, length);
      const mid = center.clone().addScaledVector(dir, length * 0.45);
      const w = length * 0.28;
      const tint = mixColor(color, white, 0.1);
      const s = out.count;
      out.vertex(center, n, tint, 0.5, 0.5, 0);
      out.vertex(mid.clone().addScaledVector(side, -w), n, tint, 0.5, 0.5, 0);
      out.vertex(tip, n, tint, 0.5, 0.5, 0);
      out.vertex(mid.clone().addScaledVector(side, w), n, tint, 0.5, 0.5, 0);
      out.tri(s, s + 1, s + 2);
      out.tri(s, s + 2, s + 3);
    }
  }
  blob(out, center.clone().add(new THREE.Vector3(0, 0.012, 0)), new THREE.Vector3(0.02, 0.012, 0.02), lin(0xf2c230), [0.5, 0.5], 0, 3, 6);
  return out.build();
}

// ---------- Ground cover ----------

/**
 * A grass tuft: tapered, arching blades in a range of greens with some sun-bleached tips, and a
 * couple of flowering stems with seed heads. Colours multiply the biome's grass colour.
 */
function grassTuft() {
  const out = new PlantGeometry();
  const random = mulberry32(151);
  const blades = 13;
  for (let b = 0; b < blades; b++) {
    const a = random() * Math.PI * 2;
    const r = random() * 0.16;
    const root = new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r);
    const h = 0.22 + random() * 0.34;
    const w = 0.012 + random() * 0.01;
    const lean = (random() * 0.55 + 0.15) * h;
    const yaw = a + (random() - 0.5) * 0.8;
    const out2 = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
    const side = new THREE.Vector3(-out2.z, 0, out2.x).applyAxisAngle(UP, (random() - 0.5) * 0.6);
    const dry = random() < 0.2;
    const tone = 0.78 + random() * 0.3;
    const n = out2.clone().multiplyScalar(0.25).add(UP).normalize();
    let prev: [number, number] | null = null;
    const segs = 3;
    for (let k = 0; k <= segs; k++) {
      const t = k / segs;
      const p = root.clone().addScaledVector(out2, lean * t * t).setY(h * (t - 0.18 * t * t * (lean / h)));
      const width = w * (1 - t * 0.92);
      // Dark at the base, lighter up the blade, straw-coloured tips on dry blades.
      let c: [number, number, number] = [tone * (0.4 + 0.55 * t), tone * (0.4 + 0.55 * t), tone * (0.4 + 0.5 * t)];
      if (dry) c = mixColor(c, [1.25, 1.08, 0.6], Math.max(0, t - 0.4) * 1.5);
      const pair: [number, number] = [
        out.vertex(p.clone().addScaledVector(side, -width), n, c, 0, t, 1),
        out.vertex(p.clone().addScaledVector(side, width), n, c, 1, t, 1),
      ];
      if (prev) {
        out.tri(prev[0], pair[0], prev[1]);
        out.tri(prev[1], pair[0], pair[1]);
      }
      prev = pair;
    }
  }
  // Flowering stems: thin culms with a narrow, drooping seed head.
  for (let s = 0; s < 2; s++) {
    const a = random() * Math.PI * 2;
    const h = 0.55 + random() * 0.25;
    const lean = new THREE.Vector3(Math.cos(a) * 0.15, 1, Math.sin(a) * 0.15).normalize();
    const side = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
    const n = UP.clone();
    const top = lean.clone().multiplyScalar(h);
    const stem = out.count;
    out.vertex(new THREE.Vector3().addScaledVector(side, -0.003), n, [0.75, 0.75, 0.7], 0, 0, 1);
    out.vertex(new THREE.Vector3().addScaledVector(side, 0.003), n, [0.75, 0.75, 0.7], 1, 0, 1);
    out.vertex(top.clone().addScaledVector(side, 0.002), n, [1.1, 1.05, 0.8], 1, 1, 1);
    out.vertex(top.clone().addScaledVector(side, -0.002), n, [1.1, 1.05, 0.8], 0, 1, 1);
    out.tri(stem, stem + 1, stem + 2);
    out.tri(stem, stem + 2, stem + 3);
    // Seed head: a slim spindle of spikelets.
    const headDir = lean.clone().add(new THREE.Vector3(Math.cos(a) * 0.4, 0, Math.sin(a) * 0.4)).normalize();
    const base = top.clone().addScaledVector(headDir, -0.02);
    const head = out.count;
    const tint: [number, number, number] = [1.35, 1.18, 0.75];
    out.vertex(base, n, tint, 0, 0, 1);
    out.vertex(base.clone().addScaledVector(headDir, 0.06).addScaledVector(side, 0.012), n, tint, 0, 0, 1);
    out.vertex(base.clone().addScaledVector(headDir, 0.13), n, tint, 0, 0, 1);
    out.vertex(base.clone().addScaledVector(headDir, 0.06).addScaledVector(side, -0.012), n, tint, 0, 0, 1);
    out.tri(head, head + 1, head + 2);
    out.tri(head, head + 2, head + 3);
  }
  return out.build();
}

type FlowerKind = "buttercup" | "daisy" | "lupine";

/** A wildflower clump: basal leaves, stems, and real flower heads from the painted atlas. */
function flowerClump(kind: FlowerKind) {
  const out = new PlantGeometry();
  const random = mulberry32(kind.length * 991);
  const green: [number, number, number] = [1, 1, 1];
  // Basal leaves splayed on the ground.
  const leaves = kind === "lupine" ? 5 : 4;
  for (let i = 0; i < leaves; i++) {
    const a = (i / leaves) * Math.PI * 2 + random() * 0.5;
    const out2 = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    const dir = out2.clone().multiplyScalar(0.8).addScaledVector(UP, 0.45 + random() * 0.3).normalize();
    const side = new THREE.Vector3(-out2.z, 0, out2.x);
    card(out, new THREE.Vector3(0, 0.005, 0), dir, side, 0.12, 0.13, FLOWER_ATLAS.leaf, UP, scaleColor(green, 0.8 + random() * 0.25), 1);
  }
  const stems = kind === "lupine" ? 3 : kind === "daisy" ? 4 : 5;
  for (let i = 0; i < stems; i++) {
    const a = random() * Math.PI * 2;
    const r = random() * 0.12;
    const base = new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r);
    const h = kind === "lupine" ? 0.32 + random() * 0.15 : kind === "daisy" ? 0.38 + random() * 0.2 : 0.3 + random() * 0.25;
    const lean = new THREE.Vector3((random() - 0.5) * 0.2, 1, (random() - 0.5) * 0.2).normalize();
    const top = base.clone().addScaledVector(lean, h);
    // The stem: two crossed thin strips.
    for (const yaw of [0, Math.PI / 2]) {
      const side = new THREE.Vector3(Math.cos(yaw + a), 0, Math.sin(yaw + a));
      card(out, base, lean, side, 0.006, h, FLOWER_ATLAS.stem, UP, green, 1);
    }
    if (kind === "lupine") {
      // The flower spike: crossed cards of the raceme.
      const spike = 0.26 + random() * 0.1;
      for (const yaw of [0, Math.PI / 2]) {
        const side = new THREE.Vector3(Math.cos(yaw + a), 0, Math.sin(yaw + a));
        card(out, top.clone().addScaledVector(lean, -0.04), lean, side, spike * 0.55, spike, FLOWER_ATLAS.lupine, UP, [1, 1, 1], 1);
      }
    } else {
      // A head facing the sky, tilted a little.
      const size = kind === "daisy" ? 0.055 + random() * 0.015 : 0.03 + random() * 0.008;
      const tilt = new THREE.Vector3((random() - 0.5) * 0.6, 1, (random() - 0.5) * 0.6).normalize();
      const [e1, e2] = basis(tilt);
      card(out, top.clone().addScaledVector(e2, -size / 2), e2, e1, size, size, kind === "daisy" ? FLOWER_ATLAS.daisy : FLOWER_ATLAS.buttercup, tilt, [1, 1, 1], 1);
    }
  }
  return out.build();
}

// ---------- Materials ----------

export interface WindUniforms {
  uTime: { value: number };
  uWind: { value: number };
  uWindDir: { value: THREE.Vector2 };
  uFadeNear: { value: number };
  uFadeFar: { value: number };
}

export function createWindUniforms(): WindUniforms {
  return {
    uTime: { value: 0 },
    uWind: { value: 0.3 },
    uWindDir: { value: new THREE.Vector2(1, 0.3).normalize() },
    uFadeNear: { value: 40 },
    uFadeFar: { value: 62 },
  };
}

/** The directional-light block of three's lighting, with light transmitted through thin leaves added. */
const TRANSLUCENT_LIGHTS = THREE.ShaderChunk.lights_fragment_begin.replace(
  /(#if \( NUM_DIR_LIGHTS > 0 \) && defined\( RE_Direct \)[\s\S]*?RE_Direct\( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight \);)/,
  `$1
    {
      // Looking towards the sun through a leaf: it glows yellow-green. Leaves facing away from
      // the sun still pass some light through.
      float facing = max(dot(geometryNormal, directLight.direction), 0.0);
      float through = pow(max(dot(-geometryViewDir, directLight.direction), 0.0), 4.0);
      reflectedLight.directDiffuse += directLight.color * diffuseColor.rgb * uTranslucency * (0.35 * (1.0 - facing) + 1.8 * through) * vec3(1.0, 1.1, 0.62);
    }`,
);

interface PlantMaterialOptions {
  sway: number;
  doubleSided?: boolean;
  fade?: boolean;
  roughness?: number;
  map?: THREE.Texture;
  normalMap?: THREE.Texture;
  alphaTest?: number;
  translucency?: number;
  speckle?: boolean;
  env?: number;
}

function plantMaterial(wind: WindUniforms, options: PlantMaterialOptions) {
  const cutout = options.alphaTest !== undefined;
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: options.roughness ?? 0.82,
    metalness: 0,
    side: options.doubleSided || cutout ? THREE.DoubleSide : THREE.FrontSide,
    map: options.map ?? null,
    normalMap: options.normalMap ?? null,
    alphaTest: options.alphaTest ?? 0,
    alphaToCoverage: cutout,
  });
  material.envMapIntensity = options.env ?? (options.fade ? 0.55 : 0.8);
  const translucency = options.translucency ?? 0;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, wind);
    shader.uniforms.uTranslucency = { value: translucency };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uTime;
        uniform float uWind;
        uniform vec2 uWindDir;
        uniform float uFadeNear;
        uniform float uFadeFar;
        attribute float leaf;
        varying float vLeaf;
        varying vec3 vLocal;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vLeaf = leaf;
        vLocal = position;
        #ifdef USE_INSTANCING
          vec3 rootPos = instanceMatrix[3].xyz;
        #else
          vec3 rootPos = vec3(0.0);
        #endif
        float phase = rootPos.x * 0.21 + rootPos.z * 0.17;
        float gust = 0.6 + 0.4 * sin(uTime * 0.35 + rootPos.x * 0.013 + rootPos.z * 0.011);
        float bendAmount = uWind * gust * ${options.sway.toFixed(5)} * max(transformed.y, 0.0) * max(transformed.y, 0.0);
        float flutter = sin(uTime * 2.1 + phase) * 0.6 + sin(uTime * 3.7 + phase * 1.7) * 0.25;
        // Wind direction in the plant's own frame (instances are rotated about y).
        #ifdef USE_INSTANCING
          vec3 windLocal = normalize((vec4(uWindDir.x, 0.0, uWindDir.y, 0.0) * instanceMatrix).xyz + 1e-5);
        #else
          vec3 windLocal = vec3(uWindDir.x, 0.0, uWindDir.y);
        #endif
        transformed.xz += windLocal.xz * bendAmount * (0.75 + 0.35 * flutter);
        transformed.y -= bendAmount * 0.15;
        // Leaves shiver on their own.
        transformed += leaf * normal * sin(uTime * 6.0 + position.x * 9.0 + position.y * 7.0 + phase) * 0.025 * uWind;
        ${options.fade ? `
        float fadeDist = distance(cameraPosition.xz, (modelMatrix * vec4(rootPos, 1.0)).xz);
        transformed *= 1.0 - smoothstep(uFadeNear, uFadeFar, fadeDist);` : ""}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uTranslucency;
        varying float vLeaf;
        varying vec3 vLocal;
        float leafHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }`,
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        ${cutout ? `
        // Mipmaps average a leaf's alpha with the gaps around it, so distant foliage would thin
        // out and go see-through. Boost alpha with the mip level to keep crowns solid.
        {
          vec2 texel = vMapUv * vec2(textureSize(map, 0));
          vec2 ddx = dFdx(texel);
          vec2 ddy = dFdy(texel);
          float lod = max(0.0, 0.5 * log2(max(dot(ddx, ddx), dot(ddy, ddy))));
          diffuseColor.a *= 1.0 + lod * 0.3;
        }` : ""}`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        ${options.speckle ? "diffuseColor.rgb *= mix(1.0, 0.8 + 0.4 * leafHash(floor(vLocal * 9.0)), vLeaf);" : ""}`,
      )
      .replace(
        "#include <normal_fragment_begin>",
        `#include <normal_fragment_begin>
        // Thin leaves and blades: light both sides the same (no flipped, unlit back faces).
        ${options.doubleSided || cutout ? "normal = normalize( vNormal );" : ""}`,
      );
    if (translucency > 0) {
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <lights_fragment_begin>", TRANSLUCENT_LIGHTS)
        // Leaves and blades are matte and fuzzy: no mirror-like sheen of sky at grazing angles.
        .replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\nmaterial.specularF90 = 0.25;\nmaterial.specularColor *= 0.6;");
    }
  };
  // Programs are cached by this key: include everything baked into the shader text.
  material.customProgramCacheKey = () => `plant|${options.sway}|${!!options.fade}|${options.doubleSided || cutout}|${translucency > 0}|${!!options.speckle}`;
  return material;
}

/** Rock: mineral grain, weathered blotches, lichen on the upper faces, and a fine procedural bump. */
function rockMaterial() {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRock;\nvarying vec3 vRockNormal;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRock = position;\nvRockNormal = normal;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vRock;
        varying vec3 vRockNormal;
        float rHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float rNoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(rHash(i), rHash(i + vec3(1, 0, 0)), f.x), mix(rHash(i + vec3(0, 1, 0)), rHash(i + vec3(1, 1, 0)), f.x), f.y),
            mix(mix(rHash(i + vec3(0, 0, 1)), rHash(i + vec3(1, 0, 1)), f.x), mix(rHash(i + vec3(0, 1, 1)), rHash(i + vec3(1, 1, 1)), f.x), f.y),
            f.z);
        }
        float rFbm(vec3 p) {
          return rNoise(p) * 0.5 + rNoise(p * 2.03) * 0.25 + rNoise(p * 4.01) * 0.125 + rNoise(p * 8.05) * 0.0625;
        }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float camFade = 1.0 - smoothstep(30.0, 120.0, length(vViewPosition));
        float blotch = rFbm(vRock * 1.6);
        float grain = rNoise(vRock * 24.0);
        diffuseColor.rgb *= 0.74 + 0.34 * blotch + 0.16 * (grain - 0.5) * camFade;
        // Mineral grains: dark mica and pale feldspar.
        diffuseColor.rgb *= 1.0 - 0.45 * step(0.85, rNoise(vRock * 43.0)) * camFade;
        diffuseColor.rgb *= 1.0 + 0.35 * step(0.87, rNoise(vRock * 37.0 + 3.1)) * camFade;
        // Lichen on the upper faces: grey-green rosettes and orange crusts.
        float up = smoothstep(0.15, 0.7, normalize(vRockNormal).y);
        float lichen = smoothstep(0.58, 0.64, rFbm(vRock * 3.3 + 7.0)) * up;
        float orange = smoothstep(0.69, 0.73, rFbm(vRock * 5.1 + 19.0)) * up;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.4, 0.26), lichen * 0.7);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.6, 0.2, 0.03), orange * 0.65);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        {
          float bumpH = (rFbm(vRock * 5.0) + rNoise(vRock * 26.0) * 0.3) * camFade;
          vec3 dpdx = dFdx(-vViewPosition);
          vec3 dpdy = dFdy(-vViewPosition);
          float dhdx = dFdx(bumpH);
          float dhdy = dFdy(bumpH);
          vec3 r1 = cross(dpdy, normal);
          vec3 r2 = cross(normal, dpdx);
          float det = dot(dpdx, r1);
          vec3 grad = sign(det) * (dhdx * r1 + dhdy * r2);
          normal = normalize(abs(det) * normal - grad * 0.05);
        }`,
      );
  };
  material.customProgramCacheKey = () => "rock";
  return material;
}

export function createFlora(wind: WindUniforms) {
  const models: Record<string, PlantModels> = {};
  const bark = (kind: Parameters<typeof barkSurface>[0], sway: number) => {
    const surface = barkSurface(kind);
    return plantMaterial(wind, { sway, map: surface.map, normalMap: surface.normalMap, roughness: 0.92, env: 0.6 });
  };
  const foliage = (kind: LeafKind, sway: number, translucency = 0.6) =>
    plantMaterial(wind, { sway, map: leafTexture(kind), alphaTest: 0.42, roughness: 0.82, translucency, env: 0.4 });

  const trees: [string, number, LeafKind | null][] = [
    ["oak", 0.0014, "oak"],
    ["birch", 0.0018, "birch"],
    ["spruce", 0.0011, "spruce"],
    ["pine", 0.0012, "pine"],
    ["acacia", 0.003, "acacia"],
    ["willow", 0.0035, "willow"],
    ["bush", 0.02, "shrub"],
    ["scrub", 0.03, "scrub"],
    ["deadtree", 0.0008, null],
  ];
  for (const [name, sway, leafKind] of trees) {
    const spec = TREE_SPECS[name];
    const model = buildTree(spec);
    const parts: PlantPart[] = [{ near: model.wood.near, far: model.wood.far, material: bark(spec.bark, sway) }];
    if (model.leaves && leafKind) parts.push({ near: model.leaves.near, far: model.leaves.far, material: foliage(leafKind, sway, leafKind === "spruce" || leafKind === "pine" ? 0.35 : 0.6) });
    models[name] = { parts };
  }

  const palmNear = palm(true);
  const palmFar = palm(false);
  models.palm = {
    parts: [
      { near: palmNear.wood, far: palmFar.wood, material: bark("palm", 0.004) },
      { near: palmNear.leaves, far: palmFar.leaves, material: foliage("palm", 0.004, 0.55) },
    ],
  };

  const cactusSurfaceTextures = cactusSurface();
  models.cactus = {
    parts: [{ near: cactus(true), far: cactus(false), material: plantMaterial(wind, { sway: 0, map: cactusSurfaceTextures.map, normalMap: cactusSurfaceTextures.normalMap, roughness: 0.7, env: 0.7 }) }],
  };

  const rocks = rockMaterial();
  const rock = (detail: number) =>
    rockGeometry([{ radius: 0.8, detail, squash: new THREE.Vector3(1.2, 0.75, 0.95), seed: 42, cuts: 10, offset: new THREE.Vector3(), color: 0x8d8981 }]);
  const boulder = (detail: number) =>
    rockGeometry([
      { radius: 1.6, detail, squash: new THREE.Vector3(1.1, 0.85, 1), seed: 91, cuts: 8, offset: new THREE.Vector3(), color: 0x8a867f },
      { radius: 0.85, detail: Math.max(1, detail - 1), squash: new THREE.Vector3(1, 0.8, 1.1), seed: 27, cuts: 7, offset: new THREE.Vector3(1.7, 0, 0.9), color: 0x827e76 },
    ]);
  models.rock = { parts: [{ near: rock(3), far: rock(1), material: rocks }] };
  models.boulder = { parts: [{ near: boulder(3), far: boulder(2), material: rocks }] };
  // Rock on the sea floor: the same boulders, crusted (see the instance tint).
  models.reefrock = models.boulder;
  Object.assign(models, createSeaFlora(wind));

  const soft = plantMaterial(wind, { sway: 0.035, doubleSided: true, translucency: 0.45, roughness: 0.7 });
  models.reeds = { parts: [{ near: cattails(true), far: cattails(false), material: soft }] };
  models.fern = { parts: [{ near: fern(true), far: fern(false), material: foliage("fern", 0.05, 0.65) }] };
  const flower = lilyFlower();
  models.lily = {
    parts: [
      { near: lilyPads(true), far: lilyPads(false), material: plantMaterial(wind, { sway: 0, map: leafTexture("lily"), alphaTest: 0.5, roughness: 0.35, env: 0.9 }) },
      { near: flower, far: flower, material: plantMaterial(wind, { sway: 0, doubleSided: true, roughness: 0.6, translucency: 0.5 }) },
    ],
  };

  const grass = plantMaterial(wind, { sway: 0.9, doubleSided: true, fade: true, roughness: 0.9, translucency: 0.25 });
  const flowers = plantMaterial(wind, { sway: 0.9, fade: true, map: flowerTexture(), alphaTest: 0.4, roughness: 0.75, translucency: 0.4 });
  const cover = [
    { geometry: grassTuft(), material: grass },
    { geometry: flowerClump("buttercup"), material: flowers },
    { geometry: flowerClump("daisy"), material: flowers },
    { geometry: flowerClump("lupine"), material: flowers },
  ];
  return { models, cover };
}
