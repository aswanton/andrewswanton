// Procedural plant models (no downloaded assets): trees, shrubs, rocks, reeds, lily pads,
// grass tufts and wildflowers, each with a near (detailed) and far (light) version.
// Plants share one material whose vertex shader sways foliage in the wind.
import * as THREE from "three";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { mulberry32 } from "./noise";

export interface PlantPart {
  near: THREE.BufferGeometry;
  far: THREE.BufferGeometry;
  material: THREE.Material;
}

export interface PlantModels {
  parts: PlantPart[];
}

const UP = new THREE.Vector3(0, 1, 0);

function srgb(hex: number) {
  return new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
}

/** Cheap smooth 3D pseudo-noise for lumpy shapes. */
function lump(x: number, y: number, z: number, seed: number) {
  return (
    Math.sin(x * 1.7 + seed) * Math.sin(y * 2.1 - seed * 0.7) * Math.sin(z * 1.9 + seed * 1.3) * 0.6 +
    Math.sin(x * 4.3 - seed) * Math.sin(y * 3.7 + seed) * Math.sin(z * 4.1 - seed * 0.4) * 0.3
  );
}

/** Make every part non-indexed with exactly position, normal, color and leaf. */
function finish(geometry: THREE.BufferGeometry, color: THREE.Color | ((p: THREE.Vector3, n: THREE.Vector3) => THREE.Color), leaf: number) {
  let g = geometry.index ? geometry.toNonIndexed() : geometry;
  for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal") g.deleteAttribute(name);
  if (!g.attributes.normal) g.computeVertexNormals();
  const count = g.attributes.position.count;
  const colors = new Float32Array(count * 3);
  const leaves = new Float32Array(count).fill(leaf);
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    p.fromBufferAttribute(g.attributes.position, i);
    n.fromBufferAttribute(g.attributes.normal, i);
    const c = typeof color === "function" ? color(p, n) : color;
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  g.setAttribute("leaf", new THREE.BufferAttribute(leaves, 1));
  g = g.clone();
  return g;
}

/** A tapered cylinder from `from` along `dir` (a branch or trunk). */
function limb(from: THREE.Vector3, dir: THREE.Vector3, length: number, r0: number, r1: number, segments: number, color: THREE.Color) {
  const g = new THREE.CylinderGeometry(r1, r0, length, segments, 1, true);
  g.translate(0, length / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, dir.clone().normalize()));
  g.translate(from.x, from.y, from.z);
  const dark = color.clone().multiplyScalar(0.7);
  return finish(g, (p) => (p.y - from.y < 0.4 ? dark : color), 0);
}

/**
 * A lumpy foliage clump. Normals bend towards "away from the crown centre", the usual trick
 * that makes a pile of blobs light like one soft canopy; the underside and inside get darker.
 */
function clump(
  center: THREE.Vector3,
  radius: number,
  detail: number,
  color: THREE.Color,
  crown: THREE.Vector3,
  crownRadius: number,
  squash = new THREE.Vector3(1, 1, 1),
  seed = 1,
) {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(radius, detail);
  g.deleteAttribute("normal");
  g.deleteAttribute("uv");
  g = mergeVertices(g);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const k = 1 + lump(v.x / radius * 2, v.y / radius * 2, v.z / radius * 2, seed) * 0.35;
    v.multiplyScalar(k).multiply(squash).add(center);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  const normal = g.attributes.normal as THREE.BufferAttribute;
  const n = new THREE.Vector3();
  const out = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(normal, i);
    out.subVectors(v, crown).normalize().lerp(n, 0.35).normalize();
    normal.setXYZ(i, out.x, out.y, out.z);
  }
  const shade = new THREE.Color();
  return finish(g, (p) => {
    const outward = Math.min(1, p.distanceTo(crown) / crownRadius);
    const below = THREE.MathUtils.clamp((p.y - (crown.y - crownRadius)) / (crownRadius * 2), 0, 1);
    const ao = 0.45 + 0.35 * outward + 0.25 * below;
    return shade.copy(color).multiplyScalar(ao);
  }, 1);
}

/** An arching leaf strip (palm frond, fern frond), double-sided. */
function frond(base: THREE.Vector3, yaw: number, length: number, width: number, droop: number, rise: number, segments: number, color: THREE.Color) {
  const positions: number[] = [];
  const dir = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
  const side = new THREE.Vector3(-dir.z, 0, dir.x);
  const point = (t: number, s: number) => {
    const w = width * Math.sin(Math.min(1, t * 1.15) * Math.PI) * 0.5 + width * 0.05;
    return base
      .clone()
      .addScaledVector(dir, t * length)
      .addScaledVector(UP, Math.sin(t * Math.PI * 0.55) * rise - t * t * droop + Math.abs(s) * w * 0.25)
      .addScaledVector(side, s * w);
  };
  for (let i = 0; i < segments; i++) {
    const t0 = i / segments;
    const t1 = (i + 1) / segments;
    const a = point(t0, -1);
    const b = point(t0, 1);
    const c = point(t1, -1);
    const d = point(t1, 1);
    const m0 = point(t0, 0);
    const m1 = point(t1, 0);
    for (const tri of [[a, m0, c], [m0, m1, c], [m0, b, m1], [b, d, m1]]) {
      for (const p of tri) positions.push(p.x, p.y, p.z);
      for (const p of [tri[0], tri[2], tri[1]]) positions.push(p.x, p.y, p.z);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.computeVertexNormals();
  // Leaves read best lit mostly from above.
  const normal = g.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < normal.count; i++) {
    const n = new THREE.Vector3().fromBufferAttribute(normal, i);
    if (n.y < 0) n.negate();
    n.lerp(UP, 0.5).normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
  }
  const tip = color.clone().multiplyScalar(1.1);
  return finish(g, (p) => (p.distanceTo(base) > length * 0.6 ? tip : color), 1);
}

function rockShape(radius: number, detail: number, squash: THREE.Vector3, seed: number, color: THREE.Color) {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(radius, detail);
  g.deleteAttribute("normal");
  g.deleteAttribute("uv");
  g = mergeVertices(g);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const k = 1 + lump(v.x / radius * 1.3, v.y / radius * 1.3, v.z / radius * 1.3, seed) * 0.45;
    v.multiplyScalar(k).multiply(squash);
    // Flatten facets a little, the way weathered rock breaks.
    v.y = Math.max(v.y, -radius * 0.25);
    pos.setXYZ(i, v.x, v.y - radius * 0.12, v.z);
  }
  g.computeVertexNormals();
  const light = color.clone().multiplyScalar(1.12);
  const dark = color.clone().multiplyScalar(0.62);
  const moss = srgb(0x5c6b3a);
  const out = new THREE.Color();
  return finish(g, (p, n) => {
    out.copy(dark).lerp(light, THREE.MathUtils.clamp(p.y / radius + 0.4, 0, 1));
    if (n.y > 0.75) out.lerp(moss, 0.25);
    return out.clone();
  }, 0);
}

function merge(parts: THREE.BufferGeometry[]) {
  const g = mergeGeometries(parts, false)!;
  g.computeBoundingSphere();
  return g;
}

// ---------- Leaf cards ----------
// Crowns are clouds of alpha-tested cards, each painted with a cluster of leaves (drawn here on
// a canvas, no image files), the way real-time foliage is usually built.

type LeafKind = "broad" | "small" | "needle" | "feather" | "willow" | "bough";

function leafTexture(kind: LeafKind) {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const random = mulberry32(kind.length * 977 + kind.charCodeAt(0));
  const c = size / 2;
  const twig = "rgba(70, 52, 36, 1)";
  const leafColor = (light: number) => {
    const hue = kind === "bough" ? 120 + random() * 25 : kind === "small" ? 78 + random() * 14 : kind === "willow" ? 70 + random() * 12 : kind === "feather" ? 74 + random() * 10 : 88 + random() * 20;
    const sat = kind === "needle" ? 30 + random() * 15 : 38 + random() * 20;
    return `hsl(${hue}, ${sat}%, ${light}%)`;
  };
  // Twigs radiating from the middle.
  const twigs: [number, number, number][] = [];
  const twigCount = kind === "willow" ? 7 : kind === "needle" ? 9 : 6;
  ctx.lineCap = "round";
  for (let i = 0; i < twigCount; i++) {
    const a = kind === "willow" ? Math.PI / 2 + (random() - 0.5) * 0.5 : (i / twigCount) * Math.PI * 2 + random() * 0.5;
    const length = size * (0.3 + random() * 0.15);
    const x0 = kind === "willow" ? size * (0.15 + random() * 0.7) : c;
    const y0 = kind === "willow" ? size * 0.05 : c;
    ctx.strokeStyle = twig;
    ctx.lineWidth = kind === "needle" ? 4 : 3;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + Math.cos(a) * length, y0 + Math.sin(a) * length);
    ctx.stroke();
    twigs.push([x0, y0, a]);
  }
  const leaf = (x: number, y: number, angle: number, length: number, width: number, light: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = leafColor(light);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(length * 0.45, -width, length, 0);
    ctx.quadraticCurveTo(length * 0.45, width, 0, 0);
    ctx.fill();
    // Midrib, catching a little light.
    if (length > 20) {
      ctx.strokeStyle = `rgba(210, 225, 160, 0.25)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(length * 0.08, 0);
      ctx.lineTo(length * 0.85, 0);
      ctx.stroke();
    }
    ctx.restore();
  };
  if (kind === "bough") {
    // One spruce branch running left to right, side shoots and dense needles filling the card.
    ctx.clearRect(0, 0, size, size);
    const shoot = (x0: number, y0: number, a: number, length: number, width: number) => {
      ctx.strokeStyle = twig;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + Math.cos(a) * length, y0 + Math.sin(a) * length);
      ctx.stroke();
      for (let t = 0; t < 1; t += 0.03) {
        const x = x0 + Math.cos(a) * length * t;
        const y = y0 + Math.sin(a) * length * t;
        for (const side of [-1, 1]) {
          const na = a + side * (0.9 + random() * 0.4);
          const len = (18 + random() * 12) * (1.1 - t * 0.4);
          ctx.strokeStyle = leafColor(9 + random() * 16);
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + Math.cos(na) * len, y + Math.sin(na) * len);
          ctx.stroke();
        }
      }
    };
    shoot(0, c, 0, size * 0.98, 6);
    for (let i = 1; i < 9; i++) {
      const x = (i / 9) * size * 0.9;
      const spread = (1 - i / 10) * size * 0.42;
      for (const side of [-1, 1]) shoot(x, c, side * (0.5 + random() * 0.3), spread, 3);
    }
  } else if (kind === "needle") {
    for (const [x0, y0, a] of twigs) {
      for (let t = 0.05; t < 1; t += 0.018) {
        const r = size * 0.42 * t;
        const x = x0 + Math.cos(a) * r;
        const y = y0 + Math.sin(a) * r;
        for (const side of [-1, 1]) {
          const na = a + side * (0.7 + random() * 0.5);
          const len = 22 + random() * 16;
          ctx.strokeStyle = leafColor(16 + random() * 18);
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + Math.cos(na) * len, y + Math.sin(na) * len);
          ctx.stroke();
        }
      }
    }
  } else if (kind === "feather") {
    for (const [x0, y0, a] of twigs) {
      for (let t = 0.1; t < 1; t += 0.035) {
        const r = size * 0.42 * t;
        for (const side of [-1, 1]) leaf(x0 + Math.cos(a) * r, y0 + Math.sin(a) * r, a + side * 1.2, 16 + random() * 6, 5, 18 + random() * 18);
      }
    }
  } else if (kind === "willow") {
    for (let i = 0; i < 150; i++) {
      const [x0, y0, a] = twigs[Math.floor(random() * twigs.length)];
      const r = size * 0.42 * random();
      leaf(x0 + Math.cos(a) * r, y0 + Math.sin(a) * r, Math.PI / 2 + (random() - 0.5) * 0.6, 50 + random() * 40, 5, 22 + random() * 22);
    }
  } else {
    const count = kind === "small" ? 170 : 130;
    for (let i = 0; i < count; i++) {
      // Denser towards the middle, thinning to nothing at the card's edge.
      const r = size * 0.43 * Math.sqrt(random());
      const a = random() * Math.PI * 2;
      const len = kind === "small" ? 22 + random() * 12 : 36 + random() * 26;
      const light = 16 + random() * 26 + (1 - r / (size * 0.43)) * -6;
      leaf(c + Math.cos(a) * r, c + Math.sin(a) * r, a + (random() - 0.5) * 1.2, len, len * (kind === "small" ? 0.42 : 0.36), light);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

interface CardSpec {
  /** Centre and half-size of the ellipsoid the cards fill. */
  center: THREE.Vector3;
  radii: THREE.Vector3;
  count: number;
  size: [number, number];
  /** 0: cards face every way; 1: cards lie flat (canopies); -1: cards hang (willow). */
  flat?: number;
  tint: THREE.Color;
}

/** A cloud of leaf cards. Normals point away from the crown centre, so it lights as one soft mass. */
function leafCards(specs: CardSpec[], crown: THREE.Vector3, crownRadius: number, seed: number) {
  const random = mulberry32(seed);
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const t = new THREE.Vector3();
  const b = new THREE.Vector3();
  const out = new THREE.Vector3();
  for (const spec of specs) {
    for (let i = 0; i < spec.count; i++) {
      // A point inside the ellipsoid, biased towards its surface (leaves live on the outside).
      const u = random() * 2 - 1;
      const phi = random() * Math.PI * 2;
      const r = Math.pow(random(), 0.35);
      const s = Math.sqrt(1 - u * u);
      p.set(Math.cos(phi) * s * r, u * r, Math.sin(phi) * s * r).multiply(spec.radii).add(spec.center);
      out.subVectors(p, crown).normalize();
      const flat = spec.flat ?? 0;
      if (flat > 0) n.set(random() - 0.5, 1 / flat, random() - 0.5).normalize();
      else if (flat < 0) n.set(out.x, 0, out.z).normalize().add(new THREE.Vector3((random() - 0.5) * 0.6, 0, (random() - 0.5) * 0.6)).normalize();
      else n.set(random() - 0.5, random() - 0.5, random() - 0.5).normalize().lerp(out, 0.4).normalize();
      t.set(random() - 0.5, random() - 0.5, random() - 0.5).cross(n).normalize();
      if (flat < 0) t.set(0, 1, 0).cross(n).normalize();
      b.crossVectors(n, t).normalize();
      const size = spec.size[0] + random() * (spec.size[1] - spec.size[0]);
      const hw = size / 2;
      const hh = flat < 0 ? size * 1.1 : size / 2;
      const corners = [
        [-hw, -hh, 0, 0], [hw, -hh, 1, 0], [hw, hh, 1, 1], [-hw, hh, 0, 1],
      ];
      const depth = Math.min(1, p.distanceTo(crown) / crownRadius);
      const height = THREE.MathUtils.clamp((p.y - (crown.y - crownRadius)) / (crownRadius * 2), 0, 1);
      const ao = 0.42 + 0.4 * depth + 0.28 * height;
      const vary = 0.85 + random() * 0.3;
      const lit = out.clone().lerp(UP, 0.25).normalize();
      for (const k of [0, 1, 2, 0, 2, 3]) {
        const [x, y, cu, cv] = corners[k];
        const q = p.clone().addScaledVector(t, x).addScaledVector(b, y);
        positions.push(q.x, q.y, q.z);
        normals.push(lit.x, lit.y, lit.z);
        colors.push(spec.tint.r * ao * vary, spec.tint.g * ao * vary, spec.tint.b * ao * vary);
        uvs.push(cu, cv);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute("leaf", new THREE.BufferAttribute(new Float32Array(positions.length / 3).fill(1), 1));
  g.computeBoundingSphere();
  return g;
}

/** Spruce boughs: drooping needle cards radiating from the trunk in whorls. */
function boughs(height: number, base: number, maxRadius: number, whorls: number, perWhorl: number, seed: number, tint: THREE.Color) {
  const random = mulberry32(seed);
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  for (let w = 0; w < whorls; w++) {
    const f = w / whorls;
    const y = base + f * (height - base);
    const reach = maxRadius * (1 - f) * (0.85 + random() * 0.3) + 0.5;
    for (let i = 0; i < perWhorl; i++) {
      const a = (i / perWhorl) * Math.PI * 2 + w * 0.7 + random() * 0.4;
      const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const side = new THREE.Vector3(-dir.z, 0, dir.x);
      const width = 0.9 + reach * 0.45;
      const droop = 0.5 + reach * 0.32;
      const root = new THREE.Vector3(0, y, 0);
      const tip = root.clone().addScaledVector(dir, reach).add(new THREE.Vector3(0, -droop, 0));
      const quad = [
        root.clone().addScaledVector(side, -width * 0.25),
        root.clone().addScaledVector(side, width * 0.25),
        tip.clone().addScaledVector(side, width * 0.5),
        tip.clone().addScaledVector(side, -width * 0.5),
      ];
      const uv = [[0, 0.25], [0, 0.75], [1, 1], [1, 0]];
      const normal = dir.clone().multiplyScalar(0.6).add(new THREE.Vector3(0, 0.8, 0)).normalize();
      const ao = 0.45 + 0.35 * f;
      // A second card on edge, so a bough has some thickness from the side.
      const lift = new THREE.Vector3(0, width * 0.35, 0);
      const quad2 = [root.clone().sub(lift), root.clone().add(lift), tip.clone().add(lift), tip.clone().sub(lift).add(new THREE.Vector3(0, -droop * 0.4, 0))];
      for (const corners of [quad, quad2]) {
        for (const k of [0, 1, 2, 0, 2, 3]) {
          const q = corners[k];
          positions.push(q.x, q.y, q.z);
          normals.push(normal.x, normal.y, normal.z);
          const edge = k >= 2 ? 1.1 : 0.6;
          colors.push(tint.r * ao * edge, tint.g * ao * edge, tint.b * ao * edge);
          uvs.push(uv[k][0], uv[k][1]);
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute("leaf", new THREE.BufferAttribute(new Float32Array(positions.length / 3).fill(1), 1));
  g.computeBoundingSphere();
  return g;
}

// ---------- Species ----------

interface TreeParts {
  wood: THREE.BufferGeometry;
  leaves?: THREE.BufferGeometry;
}

function oak(near: boolean): TreeParts {
  const bark = srgb(0x4a3b2c);
  const parts = [limb(new THREE.Vector3(), UP, 6, 0.5, 0.3, near ? 8 : 5, bark)];
  const random = mulberry32(11);
  const crown = new THREE.Vector3(0, 9.5, 0);
  const branches = near ? 6 : 3;
  const specs: CardSpec[] = [];
  for (let i = 0; i < branches; i++) {
    const a = (i / branches) * Math.PI * 2 + random();
    const dir = new THREE.Vector3(Math.cos(a), 0.9 + random() * 0.5, Math.sin(a));
    parts.push(limb(new THREE.Vector3(0, 5, 0), dir, 4, 0.24, 0.08, near ? 6 : 4, bark));
  }
  const clumps = 8;
  for (let i = 0; i < clumps; i++) {
    const a = (i / clumps) * Math.PI * 2 + random() * 0.6;
    const r = i === 0 ? 0 : 2.4 + random() * 0.8;
    specs.push({
      center: new THREE.Vector3(Math.cos(a) * r, i === 0 ? 11 : 8.6 + random() * 2.4, Math.sin(a) * r),
      radii: new THREE.Vector3(2.6, 2, 2.6),
      count: near ? 20 : 5,
      size: near ? [1.4, 2.2] : [2.8, 3.6],
      tint: srgb(0xffffff),
    });
  }
  return { wood: merge(parts), leaves: leafCards(specs, crown, 5.5, 12) };
}

function birch(near: boolean): TreeParts {
  const white = srgb(0xd9d4c8);
  const dark = srgb(0x2c2a27);
  const random = mulberry32(21);
  const trunk = new THREE.CylinderGeometry(0.1, 0.2, 12, near ? 7 : 5, near ? 16 : 3, true);
  trunk.translate(0, 6, 0);
  const parts = [finish(trunk, (p) => (Math.sin(p.y * 7.3) * Math.sin(p.y * 3.1 + p.x * 9) > 0.55 ? dark : white), 0)];
  for (let i = 0; i < (near ? 5 : 3); i++) {
    const a = random() * Math.PI * 2;
    parts.push(limb(new THREE.Vector3(0, 6 + i * 1.1, 0), new THREE.Vector3(Math.cos(a), 1.4, Math.sin(a)), 2.2, 0.06, 0.02, 4, dark));
  }
  const crown = new THREE.Vector3(0, 9.5, 0);
  const specs: CardSpec[] = [];
  for (let i = 0; i < 6; i++) {
    const a = random() * Math.PI * 2;
    const r = 1.1 * Math.sqrt(random());
    specs.push({ center: new THREE.Vector3(Math.cos(a) * r, 7.5 + i * 0.9, Math.sin(a) * r), radii: new THREE.Vector3(1.7, 1.9, 1.7), count: near ? 16 : 4, size: near ? [1.1, 1.7] : [2.2, 2.8], tint: srgb(0xffffff) });
  }
  return { wood: merge(parts), leaves: leafCards(specs, crown, 4, 22) };
}

function spruce(near: boolean): TreeParts {
  const bark = srgb(0x3e3026);
  const parts = [limb(new THREE.Vector3(), UP, 19, 0.38, 0.06, near ? 7 : 5, bark)];
  const leaves = boughs(19.5, 1.6, 3.4, near ? 22 : 11, near ? 8 : 6, 31, srgb(0xffffff));
  return { wood: merge(parts), leaves };
}

function pine(near: boolean): TreeParts {
  const bark = srgb(0x7a4b30);
  const random = mulberry32(41);
  const parts = [limb(new THREE.Vector3(), new THREE.Vector3(0.05, 1, 0), 15, 0.36, 0.16, near ? 8 : 5, bark)];
  const crown = new THREE.Vector3(0, 14.5, 0);
  const specs: CardSpec[] = [];
  for (let i = 0; i < 7; i++) {
    const a = random() * Math.PI * 2;
    const r = 1.8 * Math.sqrt(random());
    const center = new THREE.Vector3(Math.cos(a) * r, 11.5 + random() * 5.5, Math.sin(a) * r);
    if (i < 5) parts.push(limb(new THREE.Vector3(0, center.y - 0.8, 0), center.clone().setY(1.0).normalize(), r + 0.6, 0.13, 0.05, 4, bark));
    specs.push({ center, radii: new THREE.Vector3(1.9, 0.9, 1.9), count: near ? 14 : 4, size: near ? [1.3, 1.9] : [2.4, 3.2], flat: 1.6, tint: srgb(0xffffff) });
  }
  return { wood: merge(parts), leaves: leafCards(specs, crown, 4, 42) };
}

function acacia(near: boolean): TreeParts {
  const bark = srgb(0x5a4632);
  const random = mulberry32(51);
  const parts = [limb(new THREE.Vector3(), new THREE.Vector3(0.1, 1, 0), 2.8, 0.32, 0.22, near ? 7 : 5, bark)];
  const crown = new THREE.Vector3(0, 6.2, 0);
  const forks = near ? 4 : 3;
  for (let i = 0; i < forks; i++) {
    const a = (i / forks) * Math.PI * 2 + random() * 0.5;
    parts.push(limb(new THREE.Vector3(0.2, 2.6, 0), new THREE.Vector3(Math.cos(a), 1.1, Math.sin(a)), 4.2, 0.2, 0.08, near ? 5 : 4, bark));
  }
  const specs: CardSpec[] = [];
  for (let i = 0; i < 7; i++) {
    const a = random() * Math.PI * 2;
    const r = i === 0 ? 0 : 2.6 + random() * 1;
    specs.push({ center: new THREE.Vector3(Math.cos(a) * r, 6.1 + random() * 0.5, Math.sin(a) * r), radii: new THREE.Vector3(2.4, 0.45, 2.4), count: near ? 16 : 5, size: near ? [1.4, 2.2] : [2.8, 3.4], flat: 3, tint: srgb(0xffffff) });
  }
  return { wood: merge(parts), leaves: leafCards(specs, crown, 4.5, 52) };
}

function palm(near: boolean) {
  const bark = srgb(0x7d6a52);
  const leaf = srgb(0x557a2a);
  const random = mulberry32(61);
  const parts: THREE.BufferGeometry[] = [];
  const segments = near ? 8 : 4;
  let point = new THREE.Vector3();
  for (let i = 0; i < segments; i++) {
    const t = i / segments;
    const dir = new THREE.Vector3(0.12 + t * 0.35, 1, 0).normalize();
    const length = 9 / segments;
    parts.push(limb(point, dir, length * 1.02, 0.28 - t * 0.08, 0.26 - t * 0.08, near ? 7 : 5, i % 2 ? bark : bark.clone().multiplyScalar(0.85)));
    point = point.clone().addScaledVector(dir, length);
  }
  const fronds = near ? 11 : 7;
  for (let i = 0; i < fronds; i++) {
    const yaw = (i / fronds) * Math.PI * 2 + random() * 0.3;
    parts.push(frond(point, yaw, 4.6 + random(), 1.1, 2.6, 1, near ? 7 : 3, leaf));
  }
  if (near) {
    const nut = srgb(0x4a3a20);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const g = new THREE.SphereGeometry(0.16, 6, 5);
      g.translate(point.x + Math.cos(a) * 0.3, point.y - 0.25, point.z + Math.sin(a) * 0.3);
      parts.push(finish(g, nut, 0));
    }
  }
  return merge(parts);
}

function cactus(near: boolean) {
  const green = srgb(0x557a3e);
  const segs = near ? 10 : 6;
  const ribbed = (g: THREE.BufferGeometry) => {
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const a = Math.atan2(z, x);
      const k = near ? 1 + Math.cos(a * 10) * 0.06 : 1;
      pos.setX(i, x * k);
      pos.setZ(i, z * k);
    }
    g.computeVertexNormals();
    return g;
  };
  const trunk = ribbed(new THREE.CapsuleGeometry(0.42, 5.6, 4, segs));
  trunk.translate(0, 3, 0);
  const parts = [finish(trunk, green, 0)];
  const arms: [number, number, number][] = [[1, 2.4, 1.8], [-1, 3.2, 1.4]];
  for (const [side, y, h] of arms) {
    const stub = ribbed(new THREE.CapsuleGeometry(0.3, 0.7, 3, segs));
    stub.rotateZ(Math.PI / 2);
    stub.translate(side * 0.75, y, 0);
    const up = ribbed(new THREE.CapsuleGeometry(0.3, h, 3, segs));
    up.translate(side * 1.15, y + h / 2 + 0.1, 0);
    parts.push(finish(stub, green, 0), finish(up, green, 0));
  }
  return merge(parts);
}

function willow(near: boolean): TreeParts {
  const bark = srgb(0x4b4033);
  const parts = [limb(new THREE.Vector3(), new THREE.Vector3(0.15, 1, 0.05), 4.6, 0.55, 0.35, near ? 8 : 5, bark)];
  const random = mulberry32(71);
  for (let i = 0; i < (near ? 6 : 3); i++) {
    const a = (i / 6) * Math.PI * 2;
    parts.push(limb(new THREE.Vector3(0.6, 4.4, 0), new THREE.Vector3(Math.cos(a), 0.9, Math.sin(a)), 3.4, 0.18, 0.06, 4, bark));
  }
  const crown = new THREE.Vector3(0.6, 6.5, 0);
  const specs: CardSpec[] = [
    { center: new THREE.Vector3(0.6, 7.6, 0), radii: new THREE.Vector3(3.4, 1.4, 3.4), count: near ? 40 : 10, size: near ? [1.6, 2.2] : [3, 3.6], tint: srgb(0xffffff) },
  ];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + random() * 0.3;
    const r = 3.4 + random() * 0.6;
    specs.push({ center: new THREE.Vector3(0.6 + Math.cos(a) * r, 4.6 + random() * 0.6, Math.sin(a) * r), radii: new THREE.Vector3(0.9, 1.6, 0.9), count: near ? 6 : 2, size: near ? [1.4, 1.9] : [2.4, 2.8], flat: -1, tint: srgb(0xffffff) });
  }
  return { wood: merge(parts), leaves: leafCards(specs, crown, 5, 72) };
}

function bush(near: boolean): TreeParts {
  const random = mulberry32(81);
  const wood = merge([limb(new THREE.Vector3(), new THREE.Vector3(0.2, 1, 0), 0.6, 0.05, 0.03, 4, srgb(0x4a3b2c))]);
  const specs: CardSpec[] = [];
  for (let i = 0; i < 4; i++) {
    const a = random() * Math.PI * 2;
    specs.push({ center: new THREE.Vector3(Math.cos(a) * 0.45, 0.55 + random() * 0.35, Math.sin(a) * 0.45), radii: new THREE.Vector3(0.65, 0.5, 0.65), count: near ? 10 : 4, size: near ? [0.7, 1.0] : [1.2, 1.4], tint: srgb(0xffffff) });
  }
  return { wood, leaves: leafCards(specs, new THREE.Vector3(0, 0.6, 0), 1.2, 82) };
}

function rock(near: boolean) {
  return merge([rockShape(0.8, near ? 3 : 1, new THREE.Vector3(1.2, 0.65, 0.95), 4.2, srgb(0x807c74))]);
}

function boulder(near: boolean) {
  return merge([
    rockShape(1.6, near ? 3 : 2, new THREE.Vector3(1.1, 0.8, 1), 9.1, srgb(0x77736b)),
    (() => {
      const g = rockShape(0.9, near ? 2 : 1, new THREE.Vector3(1, 0.7, 1.1), 2.7, srgb(0x6f6b63));
      g.translate(1.5, 0, 0.6);
      return g;
    })(),
  ]);
}

function deadtree(near: boolean) {
  const wood = srgb(0x6b625a);
  const random = mulberry32(91);
  const parts = [limb(new THREE.Vector3(), new THREE.Vector3(0.08, 1, 0), 8, 0.36, 0.12, near ? 7 : 5, wood)];
  const branches = near ? 7 : 4;
  for (let i = 0; i < branches; i++) {
    const a = random() * Math.PI * 2;
    const y = 3 + random() * 4.5;
    const dir = new THREE.Vector3(Math.cos(a), 0.6 + random() * 0.8, Math.sin(a));
    const length = 1.5 + random() * 2.5;
    parts.push(limb(new THREE.Vector3(0, y, 0), dir, length, 0.12, 0.03, 4, wood));
    if (near) {
      const end = new THREE.Vector3(0, y, 0).addScaledVector(dir.clone().normalize(), length * 0.7);
      parts.push(limb(end, dir.clone().add(new THREE.Vector3(random() - 0.5, 0.5, random() - 0.5)), length * 0.5, 0.05, 0.015, 3, wood));
    }
  }
  return merge(parts);
}

function reeds(near: boolean) {
  const green = srgb(0x6d7d3a);
  const brown = srgb(0x5a3e22);
  const random = mulberry32(101);
  const parts: THREE.BufferGeometry[] = [];
  const stems = near ? 16 : 8;
  for (let i = 0; i < stems; i++) {
    const a = random() * Math.PI * 2;
    const r = random() * 0.45;
    const base = new THREE.Vector3(Math.cos(a) * r, -0.2, Math.sin(a) * r);
    const h = 1.4 + random() * 1.1;
    const dir = new THREE.Vector3((random() - 0.5) * 0.25, 1, (random() - 0.5) * 0.25);
    const g = new THREE.ConeGeometry(0.03, h, 3, 1, true);
    g.translate(0, h / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize()));
    g.translate(base.x, base.y, base.z);
    parts.push(finish(g, (p) => green.clone().multiplyScalar(0.6 + 0.5 * Math.min(1, (p.y + 0.2) / h)), 1));
    if (i % 4 === 0) {
      const head = new THREE.CylinderGeometry(0.055, 0.055, 0.3, 5);
      head.translate(0, h * 0.85, 0);
      head.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, dir));
      head.translate(base.x, base.y, base.z);
      parts.push(finish(head, brown, 1));
    }
  }
  return merge(parts);
}

function fern(near: boolean) {
  const green = srgb(0x426a24);
  const random = mulberry32(111);
  const parts: THREE.BufferGeometry[] = [];
  const fronds = near ? 9 : 5;
  for (let i = 0; i < fronds; i++) {
    parts.push(frond(new THREE.Vector3(0, 0.05, 0), (i / fronds) * Math.PI * 2 + random() * 0.4, 0.9 + random() * 0.3, 0.32, 0.7, 0.6, near ? 5 : 2, green));
  }
  return merge(parts);
}

function scrub(near: boolean) {
  const twig = srgb(0x6e6a4a);
  const random = mulberry32(121);
  const crown = new THREE.Vector3(0, 0.35, 0);
  const parts: THREE.BufferGeometry[] = [];
  const blobs = near ? 6 : 3;
  for (let i = 0; i < blobs; i++) {
    const a = random() * Math.PI * 2;
    const center = new THREE.Vector3(Math.cos(a) * 0.35, 0.3 + random() * 0.25, Math.sin(a) * 0.35);
    parts.push(clump(center, 0.32 + random() * 0.15, near ? 1 : 0, twig.clone().multiplyScalar(0.85 + random() * 0.3), crown, 0.7, new THREE.Vector3(1, 0.8, 1), i * 2.9));
  }
  return merge(parts);
}

function lily(near: boolean) {
  const pad = srgb(0x3f6e2a);
  const parts: THREE.BufferGeometry[] = [];
  const pads: [number, number, number][] = [[0, 0, 0.42], [0.7, 0.35, 0.3], [-0.45, 0.6, 0.26]];
  pads.forEach(([x, z, r], i) => {
    const g = new THREE.CircleGeometry(r, near ? 14 : 7, 0.3 + i, Math.PI * 2 - 0.45);
    g.rotateX(-Math.PI / 2);
    g.translate(x, 0, z);
    parts.push(finish(g, pad.clone().multiplyScalar(0.85 + i * 0.1), 0));
  });
  if (near) {
    const petals = new THREE.ConeGeometry(0.12, 0.14, 7, 1, true);
    petals.rotateX(Math.PI);
    petals.translate(0.1, 0.07, -0.05);
    parts.push(finish(petals, srgb(0xf3e6ee), 0));
  }
  return merge(parts);
}

function grassTuft() {
  const random = mulberry32(131);
  const positions: number[] = [];
  const shade: number[] = [];
  const blades = 12;
  for (let b = 0; b < blades; b++) {
    const a = random() * Math.PI * 2;
    const r = random() * 0.2;
    const bx = Math.cos(a) * r;
    const bz = Math.sin(a) * r;
    const h = 0.2 + random() * 0.3;
    const w = 0.018 + random() * 0.012;
    const yaw = random() * Math.PI;
    const bend = (random() * 0.6 + 0.2) * h;
    const dx = Math.cos(a) * bend;
    const dz = Math.sin(a) * bend;
    const sx = Math.cos(yaw) * w;
    const sz = Math.sin(yaw) * w;
    const segments = 3;
    const at = (t: number, s: number) => {
      const width = 1 - t;
      return [bx + dx * t * t + sx * s * width, h * t, bz + dz * t * t + sz * s * width];
    };
    for (let i = 0; i < segments; i++) {
      const t0 = i / segments;
      const t1 = (i + 1) / segments;
      const quad = [at(t0, -1), at(t0, 1), at(t1, -1), at(t1, 1)];
      for (const k of [0, 2, 1, 1, 2, 3]) {
        positions.push(...quad[k]);
        shade.push(0.3 + 0.6 * (k < 2 ? t0 : t1));
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  // Grass normals point up: a field of blades lights like a soft surface, not a hedgehog.
  const normals = new Float32Array(positions.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  g.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  const colors = new Float32Array(positions.length);
  shade.forEach((s, i) => colors.fill(s, i * 3, i * 3 + 3));
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  g.setAttribute("leaf", new THREE.BufferAttribute(new Float32Array(positions.length / 3).fill(1), 1));
  g.computeBoundingSphere();
  return g;
}

function flowers(head: number) {
  const stem = srgb(0x4d6b2a);
  const color = srgb(head);
  const random = mulberry32(head & 0xffff);
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 4; i++) {
    const a = random() * Math.PI * 2;
    const base = new THREE.Vector3(Math.cos(a) * 0.15, 0, Math.sin(a) * 0.15);
    const h = 0.28 + random() * 0.25;
    const g = new THREE.CylinderGeometry(0.008, 0.012, h, 3, 1, true);
    g.translate(base.x, h / 2, base.z);
    parts.push(finish(g, stem, 1));
    const bloom = new THREE.IcosahedronGeometry(0.045, 0);
    bloom.scale(1, 0.5, 1);
    bloom.translate(base.x, h, base.z);
    parts.push(finish(bloom, color, 1));
  }
  return merge(parts);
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

function plantMaterial(wind: WindUniforms, options: { doubleSided?: boolean; fade?: boolean; sway: number; roughness?: number; map?: THREE.Texture }) {
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: options.roughness ?? 0.82,
    metalness: 0,
    side: options.doubleSided || options.map ? THREE.DoubleSide : THREE.FrontSide,
    map: options.map ?? null,
    alphaTest: options.map ? 0.32 : 0,
    alphaToCoverage: !!options.map,
  });
  // Foliage and grass are rough and scatter light; keep the sky's sheen off them.
  material.envMapIntensity = options.fade ? 0.55 : 0.8;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, wind);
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
        float bendAmount = uWind * gust * ${options.sway.toFixed(4)} * transformed.y * transformed.y;
        float flutter = sin(uTime * 2.1 + phase) * 0.6 + sin(uTime * 3.7 + phase * 1.7) * 0.25;
        // Wind direction in the plant's own frame (instances are rotated about y).
        #ifdef USE_INSTANCING
          vec3 windLocal = normalize((vec4(uWindDir.x, 0.0, uWindDir.y, 0.0) * instanceMatrix).xyz + 1e-5);
        #else
          vec3 windLocal = vec3(uWindDir.x, 0.0, uWindDir.y);
        #endif
        transformed.xz += windLocal.xz * bendAmount * (0.75 + 0.35 * flutter);
        transformed.y -= bendAmount * 0.15;
        // Small leaves shiver on their own.
        transformed += leaf * normal * sin(uTime * 6.0 + position.x * 9.0 + position.y * 7.0 + phase) * 0.025 * uWind;
        ${options.fade ? `
        float fadeDist = distance(cameraPosition.xz, (modelMatrix * vec4(rootPos, 1.0)).xz);
        transformed *= 1.0 - smoothstep(uFadeNear, uFadeFar, fadeDist);` : ""}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying float vLeaf;
        varying vec3 vLocal;
        float leafHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        // Leafy speckle: light catching individual leaves.
        float speck = leafHash(floor(vLocal * 7.0));
        ${options.map ? "" : "diffuseColor.rgb *= mix(1.0, 0.78 + 0.42 * speck, vLeaf);"}`,
      )
      .replace(
        "#include <normal_fragment_begin>",
        `#include <normal_fragment_begin>
        // Thin leaves and blades: light both sides the same (no flipped, unlit back faces).
        ${options.doubleSided || options.map ? "normal = normalize( vNormal );" : ""}`,
      );
  };
  return material;
}

export function createFlora(wind: WindUniforms) {
  const wood = plantMaterial(wind, { sway: 0.0016 });
  const soft = plantMaterial(wind, { sway: 0.03, doubleSided: true });
  const rocks = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0 });
  const water = plantMaterial(wind, { sway: 0, doubleSided: true, roughness: 0.4 });
  const foliage = (kind: LeafKind, sway = 0.0016) => plantMaterial(wind, { sway, map: leafTexture(kind), roughness: 0.75 });
  const broad = foliage("broad");
  const small = foliage("small");
  const needle = foliage("needle");
  const feather = foliage("feather");
  const willowLeaves = foliage("willow", 0.004);
  const shrub = foliage("broad", 0.012);

  const models: Record<string, PlantModels> = {};
  const single = (name: string, build: (near: boolean) => THREE.BufferGeometry, material: THREE.Material) => {
    models[name] = { parts: [{ near: build(true), far: build(false), material }] };
  };
  const tree = (name: string, build: (near: boolean) => TreeParts, leaves: THREE.Material) => {
    const near = build(true);
    const far = build(false);
    const parts: PlantPart[] = [{ near: near.wood, far: far.wood, material: wood }];
    if (near.leaves && far.leaves) parts.push({ near: near.leaves, far: far.leaves, material: leaves });
    models[name] = { parts };
  };
  tree("oak", oak, broad);
  tree("birch", birch, small);
  tree("spruce", spruce, foliage("bough"));
  tree("pine", pine, needle);
  tree("acacia", acacia, feather);
  tree("willow", willow, willowLeaves);
  tree("bush", bush, shrub);
  single("palm", palm, plantMaterial(wind, { sway: 0.004, doubleSided: true }));
  single("cactus", cactus, rocks);
  single("rock", rock, rocks);
  single("boulder", boulder, rocks);
  single("deadtree", deadtree, rocks);
  single("reeds", reeds, soft);
  single("fern", fern, soft);
  single("scrub", scrub, plantMaterial(wind, { sway: 0.012 }));
  single("lily", lily, water);

  const grass = plantMaterial(wind, { sway: 0.9, doubleSided: true, fade: true, roughness: 0.95 });
  const cover = [
    { geometry: grassTuft(), material: grass },
    { geometry: flowers(0xf2c230), material: grass },
    { geometry: flowers(0xf4f1ea), material: grass },
    { geometry: flowers(0x8a5cc4), material: grass },
  ];
  return { models, cover };
}
