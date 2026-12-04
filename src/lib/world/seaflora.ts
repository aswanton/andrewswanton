// Life on the sea floor, modelled procedurally like the land plants: branching staghorn coral,
// brain coral, table coral, sea fans, sponges, anemones, seagrass and giant kelp. Shapes and
// colours follow reef field guides; the water itself (see underwater.ts) takes the reds out
// with depth, as it does to a diver's eye.
import * as THREE from "three";
import { mulberry32 } from "./noise";
import { basis, PlantGeometry } from "./trees";
import type { PlantModels, WindUniforms } from "./flora";

type Rgb = [number, number, number];
const UP = new THREE.Vector3(0, 1, 0);

function lin(hex: number): Rgb {
  const c = new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
  return [c.r, c.g, c.b];
}

/** A tube along a path, with a rounded tip. `shade(t)` colours it from base (0) to tip (1). */
function limb(out: PlantGeometry, points: THREE.Vector3[], radii: number[], radial: number, shade: (t: number, n: THREE.Vector3) => Rgb, tip = true) {
  const rings = points.length;
  let tangent = points[1].clone().sub(points[0]).normalize();
  const normal = basis(tangent)[0].clone();
  const binormal = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const base = out.count;
  for (let k = 0; k < rings; k++) {
    const next = k < rings - 1 ? points[k + 1].clone().sub(points[k]).normalize() : tangent.clone();
    const t = k === 0 ? tangent.clone() : tangent.clone().add(next).normalize();
    if (k > 0) {
      q.setFromUnitVectors(tangent, t);
      normal.applyQuaternion(q);
      tangent = t;
    }
    binormal.crossVectors(tangent, normal).normalize();
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      n.copy(normal).multiplyScalar(Math.cos(a)).addScaledVector(binormal, Math.sin(a));
      p.copy(points[k]).addScaledVector(n, radii[k]);
      out.vertex(p, n, shade(k / (rings - 1), n), j / radial, k / (rings - 1), 0);
    }
  }
  for (let k = 0; k < rings - 1; k++) {
    for (let j = 0; j < radial; j++) {
      const a = base + k * (radial + 1) + j;
      out.tri(a, a + 1, a + radial + 1);
      out.tri(a + 1, a + radial + 2, a + radial + 1);
    }
  }
  if (tip) {
    const end = points[rings - 1];
    const r = radii[rings - 1];
    const apex = out.vertex(end.clone().addScaledVector(tangent, r * 0.9), tangent, shade(1, tangent), 0.5, 1, 0);
    const ring = base + (rings - 1) * (radial + 1);
    for (let j = 0; j < radial; j++) out.tri(ring + j, ring + j + 1, apex);
  }
}

/** Points along a gently curving path from `start` in direction `dir`. */
function path(start: THREE.Vector3, dir: THREE.Vector3, length: number, steps: number, bend: THREE.Vector3, random: () => number) {
  const points = [start.clone()];
  const d = dir.clone().normalize();
  const p = start.clone();
  for (let i = 1; i <= steps; i++) {
    d.addScaledVector(bend, 1 / steps).normalize();
    d.x += (random() - 0.5) * 0.12;
    d.z += (random() - 0.5) * 0.12;
    d.normalize();
    p.addScaledVector(d, length / steps);
    points.push(p.clone());
  }
  return points;
}

// ---------- Staghorn coral ----------
// Antler-like branches a couple of centimetres thick, forking upwards and outwards into a
// thicket; the growing tips are pale where new skeleton is laid down.
function staghorn(near: boolean) {
  const random = mulberry32(301);
  const out = new PlantGeometry();
  // Relative shading only: the colony's colour comes from the palette. Growing tips are pale.
  const body: Rgb = [0.92, 0.92, 0.92];
  const tipColor: Rgb = [1.7, 1.65, 1.5];
  const radial = near ? 5 : 4;
  const grow = (start: THREE.Vector3, dir: THREE.Vector3, length: number, r0: number, depth: number) => {
    const steps = near ? 3 : 2;
    const pts = path(start, dir, length, steps, new THREE.Vector3(0, 0.25, 0), random);
    const radii = pts.map((_, i) => r0 * (1 - (i / steps) * 0.35));
    const last = depth === 0 || length < 0.12;
    limb(out, pts, radii, radial, (t) => {
      const k = last ? THREE.MathUtils.smoothstep(t, 0.55, 1) : 0;
      return [body[0] + (tipColor[0] - body[0]) * k, body[1] + (tipColor[1] - body[1]) * k, body[2] + (tipColor[2] - body[2]) * k];
    });
    if (last) return;
    const end = pts[pts.length - 1];
    const forks = depth > 1 ? 2 : 2 + (random() < 0.5 ? 1 : 0);
    for (let f = 0; f < forks; f++) {
      const [e1, e2] = basis(dir.clone().normalize());
      const a = random() * Math.PI * 2;
      const spread = 0.35 + random() * 0.4;
      const nd = dir.clone().normalize().multiplyScalar(Math.cos(spread)).addScaledVector(e1, Math.sin(spread) * Math.cos(a)).addScaledVector(e2, Math.sin(spread) * Math.sin(a));
      nd.y = Math.max(nd.y, 0.25);
      // Side branches also sprout part way along.
      const from = f === 0 ? end : pts[Math.max(1, pts.length - 2 - Math.floor(random() * 2))];
      grow(from, nd, length * (0.62 + random() * 0.2), r0 * 0.78, depth - 1);
    }
  };
  const trunks = near ? 8 : 5;
  for (let i = 0; i < trunks; i++) {
    const a = (i / trunks) * Math.PI * 2 + random() * 0.5;
    const tilt = 0.35 + random() * 0.55;
    const dir = new THREE.Vector3(Math.cos(a) * Math.sin(tilt), Math.cos(tilt), Math.sin(a) * Math.sin(tilt));
    grow(new THREE.Vector3(Math.cos(a) * 0.12, 0, Math.sin(a) * 0.12), dir, 0.36 + random() * 0.12, 0.03, near ? 2 : 1);
  }
  return out.build();
}

// ---------- Brain coral ----------
// A massive dome; the meandering valleys and ridges are drawn by the coral shader.
function brainCoral(near: boolean) {
  const out = new PlantGeometry();
  const lat = near ? 14 : 7;
  const lon = near ? 28 : 12;
  const random = mulberry32(17);
  const lumps = Array.from({ length: 5 }, () => [random() * Math.PI * 2, random() * 0.6 + 0.2, random() * 0.08]);
  const start = out.count;
  const base: Rgb = [1, 1, 1];
  for (let i = 0; i <= lat; i++) {
    const theta = (i / lat) * Math.PI * 0.5 * 1.08;
    for (let j = 0; j <= lon; j++) {
      const phi = (j / lon) * Math.PI * 2;
      const n = new THREE.Vector3(Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi));
      let r = 0.62;
      for (const [a, b, c] of lumps) r += c * Math.cos(phi - a) * Math.sin(theta * 2 + b);
      const p = new THREE.Vector3(n.x * r * 1.05, Math.max(-0.08, n.y * r * 0.72 - 0.04), n.z * r);
      const shade = 0.75 + 0.25 * n.y;
      out.vertex(p, n, [base[0] * shade, base[1] * shade, base[2] * shade], j / lon, i / lat, 0);
    }
  }
  for (let i = 0; i < lat; i++) {
    for (let j = 0; j < lon; j++) {
      const a = start + i * (lon + 1) + j;
      out.tri(a, a + 1, a + lon + 1);
      out.tri(a + 1, a + lon + 2, a + lon + 1);
    }
  }
  return out.build();
}

// ---------- Table coral ----------
// A flat, layered plate of fine branches on a short stout stalk: shade below, light on top.
function tableCoral(near: boolean) {
  const out = new PlantGeometry();
  const random = mulberry32(91);
  const top: Rgb = [1, 1, 1];
  const under: Rgb = [0.5, 0.48, 0.45];
  // Stalk.
  limb(out, [new THREE.Vector3(0, -0.05, 0), new THREE.Vector3(0.02, 0.25, 0), new THREE.Vector3(0, 0.5, 0.02)], [0.16, 0.11, 0.13], near ? 8 : 5, () => under, false);
  const tiers = near ? 2 : 1;
  for (let tier = 0; tier < tiers; tier++) {
    const R = tier === 0 ? 1.1 : 0.55;
    const y0 = tier === 0 ? 0.5 : 0.62;
    const cx = tier === 0 ? 0 : 0.3;
    const rings = near ? 7 : 3;
    const seg = near ? 30 : 12;
    const wob = Array.from({ length: 4 }, () => [random() * Math.PI * 2, 0.05 + random() * 0.08]);
    const rim = (phi: number) => {
      let r = R;
      for (const [a, w] of wob) r += w * Math.sin(phi * 3 + a) * R;
      return r;
    };
    for (const side of [1, -1]) {
      const start = out.count;
      for (let i = 0; i <= rings; i++) {
        const t = i / rings;
        for (let j = 0; j <= seg; j++) {
          const phi = (j / seg) * Math.PI * 2;
          const r = rim(phi) * t;
          // Slightly dished, lifting at the rim.
          const y = y0 + 0.08 * t * t + (side < 0 ? -0.07 : 0) * (1 - t * 0.6);
          const p = new THREE.Vector3(cx + Math.cos(phi) * r, y, Math.sin(phi) * r);
          const n = side > 0 ? new THREE.Vector3(-Math.cos(phi) * 0.15 * t, 1, -Math.sin(phi) * 0.15 * t).normalize() : new THREE.Vector3(0, -1, 0);
          const c = side > 0 ? top : under;
          out.vertex(p, n, [c[0] * (0.9 + 0.15 * t), c[1] * (0.9 + 0.15 * t), c[2] * (0.9 + 0.15 * t)], Math.cos(phi) * t * 0.5 + 0.5, Math.sin(phi) * t * 0.5 + 0.5, 1);
        }
      }
      for (let i = 0; i < rings; i++) {
        for (let j = 0; j < seg; j++) {
          const a = start + i * (seg + 1) + j;
          const b = a + seg + 1;
          if (side > 0) {
            out.tri(a, a + 1, b);
            out.tri(a + 1, b + 1, b);
          } else {
            out.tri(a, b, a + 1);
            out.tri(a + 1, b, b + 1);
          }
        }
      }
    }
  }
  return out.build();
}

// ---------- Sea fan ----------
// A gorgonian: a flat lacy net on a short trunk, set across the current. The net itself is
// cut out by the shader; this is the fan's outline, two crossing panels.
function seaFan(near: boolean) {
  const out = new PlantGeometry();
  const c = lin(0xffffff);
  const panels = near ? 2 : 1;
  for (let k = 0; k < panels; k++) {
    const yaw = k * 0.5 - 0.25;
    const side = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
    const n = new THREE.Vector3(-Math.sin(yaw), 0, Math.cos(yaw));
    const w = k === 0 ? 1.3 : 0.9;
    const h = k === 0 ? 1.25 : 0.95;
    const off = k === 0 ? 0 : 0.25;
    const cols = near ? 8 : 4;
    const rows = near ? 6 : 3;
    const start = out.count;
    for (let i = 0; i <= rows; i++) {
      for (let j = 0; j <= cols; j++) {
        const u = j / cols;
        const v = i / rows;
        // Fan outline: narrow at the base, wide and rounded at the top, bowed slightly.
        const width = w * Math.sin(Math.min(1, v * 1.25 + 0.15) * Math.PI * 0.5) * (1 - 0.25 * v * v);
        const p = new THREE.Vector3().addScaledVector(side, (u - 0.5) * width + off).add(new THREE.Vector3(0, v * h, 0)).addScaledVector(n, Math.sin(u * Math.PI) * 0.08 * v);
        out.vertex(p, n, c, u, v, 1);
      }
    }
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < cols; j++) {
        const a = start + i * (cols + 1) + j;
        out.tri(a, a + 1, a + cols + 1);
        out.tri(a + 1, a + cols + 2, a + cols + 1);
      }
    }
  }
  return out.build();
}

// ---------- Sponges ----------
// A cluster of tube sponges: open-topped tubes, darker inside.
function sponge(near: boolean) {
  const out = new PlantGeometry();
  const random = mulberry32(55);
  const outside = lin(0xffffff);
  const count = near ? 5 : 3;
  for (let i = 0; i < count; i++) {
    const a = random() * Math.PI * 2;
    const d = i === 0 ? 0 : 0.12 + random() * 0.15;
    const h = 0.28 + random() * 0.5;
    const r = 0.05 + random() * 0.05;
    const base = new THREE.Vector3(Math.cos(a) * d, -0.05, Math.sin(a) * d);
    const lean = new THREE.Vector3(Math.cos(a) * 0.25 * (d > 0 ? 1 : 0), 1, Math.sin(a) * 0.25 * (d > 0 ? 1 : 0)).normalize();
    const steps = near ? 5 : 2;
    const pts: THREE.Vector3[] = [];
    const radii: number[] = [];
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      pts.push(base.clone().addScaledVector(lean, h * t));
      radii.push(r * (0.75 + 0.25 * t + 0.08 * Math.sin(t * 9)));
    }
    limb(out, pts, radii, near ? 10 : 6, (t) => [outside[0] * (0.7 + 0.3 * t), outside[1] * (0.7 + 0.3 * t), outside[2] * (0.7 + 0.3 * t)], false);
    // The dark inside of the tube, seen over its rim.
    const inner = pts.slice(-2).reverse();
    inner[1] = inner[0].clone().addScaledVector(lean, -h * 0.5);
    limb(out, inner, [radii[radii.length - 1] * 0.82, radii[radii.length - 1] * 0.7], near ? 10 : 6, () => [0.12, 0.1, 0.09], true);
  }
  return out.build();
}

// ---------- Anemones and soft corals ----------
// A short column crowned with tentacles that stream in the surge.
function softCoral(near: boolean) {
  const out = new PlantGeometry();
  const random = mulberry32(73);
  const c = lin(0xffffff);
  limb(out, [new THREE.Vector3(0, -0.05, 0), new THREE.Vector3(0, 0.12, 0), new THREE.Vector3(0, 0.2, 0)], [0.13, 0.11, 0.14], near ? 9 : 5, (t) => [c[0] * (0.55 + 0.3 * t), c[1] * (0.55 + 0.3 * t), c[2] * (0.55 + 0.3 * t)], false);
  const count = near ? 34 : 12;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 * 2.618;
    const ring = 0.03 + (i % 3) * 0.04;
    const start = new THREE.Vector3(Math.cos(a) * ring, 0.2, Math.sin(a) * ring);
    const out1 = 0.4 + (i % 3) * 0.25;
    const dir = new THREE.Vector3(Math.cos(a) * out1, 1, Math.sin(a) * out1).normalize();
    const pts = path(start, dir, 0.16 + random() * 0.08, near ? 3 : 2, new THREE.Vector3(Math.cos(a) * 0.4, -0.2, Math.sin(a) * 0.4), random);
    limb(out, pts, pts.map((_, k) => 0.012 * (1 - k / pts.length * 0.4)), near ? 4 : 3, (t) => [c[0] * (0.85 + 0.15 * t), c[1] * (0.85 + 0.15 * t), c[2] * (0.85 + 0.15 * t)]);
  }
  // Leaf flag marks the bendable parts for the surge.
  for (let i = 0; i < out.leaf.length; i++) out.leaf[i] = out.positions[i * 3 + 1] > 0.19 ? 1 : 0;
  return out.build();
}

// ---------- Seagrass ----------
function seagrass(near: boolean) {
  const out = new PlantGeometry();
  const random = mulberry32(12);
  const green: Rgb = [1, 1, 1];
  const blades = near ? 12 : 6;
  for (let i = 0; i < blades; i++) {
    const a = random() * Math.PI * 2;
    const d = random() * 0.12;
    const base = new THREE.Vector3(Math.cos(a) * d, -0.03, Math.sin(a) * d);
    const h = 0.35 + random() * 0.4;
    const lean = new THREE.Vector3(Math.cos(a) * 0.25, 1, Math.sin(a) * 0.25).normalize();
    const side = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
    const w = 0.012 + random() * 0.008;
    const steps = near ? 5 : 2;
    const start = out.count;
    const tone = 0.75 + random() * 0.35;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const p = base.clone().addScaledVector(lean, h * t);
      p.addScaledVector(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), 0.08 * t * t);
      const n = new THREE.Vector3().crossVectors(side, lean).normalize();
      // Old blade tips brown and grow a fuzz of epiphytes.
      const tip = THREE.MathUtils.smoothstep(t, 0.6, 1);
      const col: Rgb = [green[0] * tone * (1 + tip * 0.6), green[1] * tone * (1 - tip * 0.15), green[2] * tone * (1 - tip * 0.3)];
      out.vertex(p.clone().addScaledVector(side, -w), n, col, 0, t, 1);
      out.vertex(p.clone().addScaledVector(side, w), n, col, 1, t, 1);
    }
    for (let k = 0; k < steps; k++) {
      const a0 = start + k * 2;
      out.tri(a0, a0 + 1, a0 + 2);
      out.tri(a0 + 1, a0 + 3, a0 + 2);
    }
  }
  return out.build();
}

// ---------- Giant kelp ----------
// A slender stipe rising 12 m to the light, with a blade every half metre or so, each on a small
// gas bladder that holds it up, and a canopy of blades trailing at the top.
function kelp(near: boolean) {
  const out = new PlantGeometry();
  const random = mulberry32(808);
  const stipeColor: Rgb = [0.6, 0.55, 0.45];
  const bladeColor: Rgb = [1, 1, 1];
  const H = 12;
  const fronds = near ? 3 : 2;
  for (let f = 0; f < fronds; f++) {
    const a = (f / fronds) * Math.PI * 2 + random();
    const base = new THREE.Vector3(Math.cos(a) * 0.08, -0.05, Math.sin(a) * 0.08);
    const height = H * (0.82 + random() * 0.18);
    const steps = near ? 16 : 6;
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      pts.push(new THREE.Vector3(base.x + Math.cos(a) * t * 0.9 + Math.sin(t * 5 + f) * 0.25, t * height, base.z + Math.sin(a) * t * 0.9 + Math.cos(t * 4 + f) * 0.25));
    }
    limb(out, pts, pts.map(() => 0.018), near ? 4 : 3, () => stipeColor, false);
    // Blades alternate up the stipe.
    const blades = Math.round(height / (near ? 0.55 : 1.1));
    for (let b = 0; b < blades; b++) {
      const t = (b + 0.5) / blades;
      const k = Math.min(steps - 1, Math.floor(t * steps));
      const along = t * steps - k;
      const at = pts[k].clone().lerp(pts[k + 1], along);
      const side = b % 2 ? 1 : -1;
      const yaw = a + side * 1.3 + random() * 0.6;
      const dir = new THREE.Vector3(Math.cos(yaw) * 0.55, 0.85, Math.sin(yaw) * 0.55).normalize();
      // Near the top the blades trail sideways, as the canopy does on the surface.
      if (t > 0.9) dir.set(Math.cos(yaw), 0.25, Math.sin(yaw)).normalize();
      const length = 0.7 + random() * 0.5;
      const width = 0.09 + random() * 0.05;
      const across = new THREE.Vector3().crossVectors(dir, UP).normalize();
      if (across.lengthSq() < 0.01) across.set(1, 0, 0);
      const nrm = new THREE.Vector3().crossVectors(across, dir).normalize();
      // Gas bladder.
      const bulb = at.clone().addScaledVector(dir, 0.04);
      const bladderSteps = near ? 5 : 3;
      for (let i = 0; i <= 0; i++) {
        limb(out, [bulb.clone().addScaledVector(dir, -0.03), bulb, bulb.clone().addScaledVector(dir, 0.05)], [0.012, 0.025, 0.012], bladderSteps, () => [bladeColor[0] * 0.9, bladeColor[1] * 0.9, bladeColor[2] * 0.6]);
      }
      const segs = near ? 4 : 2;
      const start = out.count;
      for (let s = 0; s <= segs; s++) {
        const u = s / segs;
        const p = bulb.clone().addScaledVector(dir, 0.06 + length * u);
        p.y -= 0.12 * u * u;
        const w = width * Math.sin(Math.min(1, u * 1.6 + 0.12) * Math.PI * 0.55) * (1 - 0.35 * u);
        // Wavy margins: both edges ripple together, so the blade never twists to show its other face.
        const ruffle = Math.sin(u * 13) * 0.02;
        const tone = 0.85 + 0.25 * u;
        out.vertex(p.clone().addScaledVector(across, -w).addScaledVector(nrm, ruffle), nrm, [bladeColor[0] * tone, bladeColor[1] * tone, bladeColor[2] * tone], 0, u, 1);
        out.vertex(p.clone().addScaledVector(across, w).addScaledVector(nrm, ruffle), nrm, [bladeColor[0] * tone, bladeColor[1] * tone, bladeColor[2] * tone], 1, u, 1);
      }
      for (let s = 0; s < segs; s++) {
        const a0 = start + s * 2;
        out.tri(a0, a0 + 1, a0 + 2);
        out.tri(a0 + 1, a0 + 3, a0 + 2);
      }
    }
  }
  // Holdfast: a tangle of root-like haptera gripping the rock.
  for (let i = 0; i < (near ? 8 : 3); i++) {
    const a = (i / 8) * Math.PI * 2;
    const pts = path(new THREE.Vector3(0, 0.2, 0), new THREE.Vector3(Math.cos(a), -0.6, Math.sin(a)), 0.35, 3, new THREE.Vector3(0, -0.5, 0), random);
    limb(out, pts, pts.map((_, k) => 0.025 - k * 0.004), 4, () => [stipeColor[0] * 0.8, stipeColor[1] * 0.8, stipeColor[2] * 0.8]);
  }
  return out.build();
}

// ---------- Material ----------

interface SeaMaterialOptions {
  /** Colours a colony may take (sRGB hex); each instance picks one. */
  palette: number[];
  /** How far tips move with the surge, per metre of height squared. */
  surge: number;
  doubleSided?: boolean;
  roughness?: number;
  /** Surface detail drawn by the shader. */
  pattern?: "polyps" | "brain" | "table" | "fan" | "sponge" | "blade";
  /** Light glowing through thin tissue (kelp blades, seagrass). */
  translucency?: number;
  /** Fluorescence for each palette colour (sRGB hex, 0 for none): coral proteins turn the deep
   * blue light into green, cyan and red glows, strongest at the growing tips. */
  fluor?: number[];
}

function seaMaterial(wind: WindUniforms, options: SeaMaterialOptions) {
  const fan = options.pattern === "fan";
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: options.roughness ?? 0.8,
    metalness: 0,
    side: options.doubleSided || fan ? THREE.DoubleSide : THREE.FrontSide,
    alphaTest: fan ? 0.5 : 0,
    alphaToCoverage: fan,
  });
  material.envMapIntensity = 0.7;
  const palette = options.palette.map((hex) => new THREE.Color().setHex(hex, THREE.SRGBColorSpace));
  while (palette.length < 4) palette.push(palette[palette.length - 1].clone());
  const pattern = options.pattern ?? "polyps";
  const fluor = (options.fluor ?? [0, 0, 0, 0]).map((hex) => new THREE.Color().setHex(hex, THREE.SRGBColorSpace));
  while (fluor.length < 4) fluor.push(new THREE.Color(0, 0, 0));
  const glows = fluor.some((c) => c.r + c.g + c.b > 0);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = wind.uTime;
    shader.uniforms.uPalette = { value: palette };
    shader.uniforms.uFluor = { value: fluor };
    shader.uniforms.uTranslucency = { value: options.translucency ?? 0 };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uTime;
        uniform vec3 uPalette[4];
        uniform vec3 uFluor[4];
        varying vec3 vSeaFluor;
        attribute float leaf;
        varying vec3 vSeaLocal;
        varying float vSeaLeaf;
        varying vec2 vSeaUv;`,
      )
      .replace(
        "#include <color_vertex>",
        `vSeaFluor = vec3(0.0);
        vColor = vec4(1.0);
        #ifdef USE_COLOR
          vColor.rgb *= color;
        #endif
        #ifdef USE_INSTANCING_COLOR
          // r: brightness, g: blend towards the next colour, b: which colour.
          int pick = int(clamp(instanceColor.b * 3.999, 0.0, 3.0));
          vec3 pal = uPalette[pick];
          vec3 nextPal = uPalette[(pick + 1) - 4 * ((pick + 1) / 4)];
          vColor.rgb *= mix(pal, nextPal, instanceColor.g * 0.3) * instanceColor.r;
          vSeaFluor = uFluor[pick];
        #endif
        #ifdef USE_COLOR
          // Pale growing tips fluoresce the most.
          vSeaFluor *= smoothstep(0.9, 1.5, max(color.r, max(color.g, color.b))) * 0.75 + 0.25;
        #endif`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vSeaLocal = position;
        vSeaLeaf = leaf;
        vSeaUv = uv;
        #ifdef USE_INSTANCING
          vec3 rootPos = instanceMatrix[3].xyz;
          vec3 surgeLocal = normalize((vec4(0.94, 0.0, 0.34, 0.0) * instanceMatrix).xyz + 1e-5);
        #else
          vec3 rootPos = vec3(0.0);
          vec3 surgeLocal = vec3(0.94, 0.0, 0.34);
        #endif
        // The surge: water rocking to and fro with each passing swell, a few seconds a cycle.
        float seaPhase = dot(rootPos.xz, vec2(0.94, 0.34)) * 0.07;
        float surge = sin(uTime * 0.85 - seaPhase) * 0.8 + sin(uTime * 1.9 - seaPhase * 2.1 + rootPos.x) * 0.2;
        float h = max(transformed.y, 0.0);
        float bend = ${options.surge.toFixed(5)} * h * h * surge;
        // Tall kelp carries slower waves up its length.
        bend += ${options.surge.toFixed(5)} * h * sin(uTime * 0.6 - h * 0.35 + rootPos.z * 0.1) * 0.6 * step(4.0, h);
        transformed.xz += surgeLocal.xz * bend;
        transformed.y -= abs(bend) * 0.12;
        transformed += leaf * normal * sin(uTime * 2.3 + position.y * 6.0 + rootPos.x) * 0.012;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uTranslucency;
        varying vec3 vSeaFluor;
        varying vec3 vSeaLocal;
        varying float vSeaLeaf;
        varying vec2 vSeaUv;
        float sHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float sNoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(sHash(i), sHash(i + vec3(1, 0, 0)), f.x), mix(sHash(i + vec3(0, 1, 0)), sHash(i + vec3(1, 1, 0)), f.x), f.y),
            mix(mix(sHash(i + vec3(0, 0, 1)), sHash(i + vec3(1, 0, 1)), f.x), mix(sHash(i + vec3(0, 1, 1)), sHash(i + vec3(1, 1, 1)), f.x), f.y),
            f.z);
        }
        // Surface relief, in the coral's own space: also darkens the colour in the hollows.
        float seaRelief(vec3 p) {
          ${
            pattern === "brain"
              ? `// Meandering ridges and valleys, about a centimetre apart.
              float w = sNoise(p * 3.0) * 6.0 + sNoise(p * 7.0) * 2.0;
              return pow(abs(sin((p.x + p.z * 0.6) * 38.0 + w * 3.0 + sin(p.y * 20.0 + w) * 2.0)), 0.6);`
              : pattern === "table"
                ? `// Fine branchlets radiating from the middle, with polyp tips.
                float a = atan(p.z, p.x);
                float r = length(p.xz);
                return 0.5 + 0.5 * sin(a * 90.0 + sNoise(p * 9.0) * 4.0) * smoothstep(0.1, 0.4, r) * 0.7 + sNoise(p * 60.0) * 0.3;`
                : pattern === "sponge"
                  ? `// Pitted and porous.
                  return smoothstep(0.35, 0.7, sNoise(p * 38.0)) * 0.8 + sNoise(p * 9.0) * 0.2;`
                  : pattern === "blade"
                    ? `// Soft lengthwise wrinkles and a mottle, not bands.
                    return 0.62 + 0.22 * sNoise(p * vec3(14.0, 2.5, 14.0)) + 0.16 * sNoise(p * 31.0);`
                    : `// Polyps: a stipple of tiny cups.
                    return smoothstep(0.55, 0.8, sNoise(p * 70.0)) * 0.7 + sNoise(p * 14.0) * 0.3;`
          }
        }`,
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        ${
          fan
            ? `{
              // The fan's net: a lattice of fine branches, denser towards the edge.
              vec2 uv = vSeaUv;
              // Irregular, like a real gorgonian's net: branches wander and the mesh varies in size.
              float warp = sNoise(vec3(uv * 6.0, 1.7)) * 0.08 + sNoise(vec3(uv * 17.0, 4.1)) * 0.025;
              vec2 g = vec2(uv.x * 40.0 + warp * 26.0, uv.y * 34.0 + sin(uv.x * 9.0) * 1.6 + sNoise(vec3(uv * 11.0, 8.3)) * 1.4);
              vec2 d = 0.5 - abs(fract(g) - 0.5);
              // Lines stay at least a pixel wide, so a distant fan reads as a lacy haze, not a ring.
              vec2 fw = fwidth(g);
              vec2 width = 0.09 + fw * 0.6;
              vec2 lines = 1.0 - smoothstep(width, width + fw * 1.2, d);
              float line = max(lines.x, lines.y) * mix(1.0, 0.75, clamp(fw.x * 2.0, 0.0, 1.0));
              float trunk = smoothstep(0.03 + fw.x / 22.0, 0.0, abs(uv.x - 0.5)) * (1.0 - smoothstep(0.15, 0.55, uv.y));
              float outline = smoothstep(1.0, 0.97, uv.y) * smoothstep(0.0, 0.03, uv.x) * smoothstep(1.0, 0.97, uv.x);
              diffuseColor.a = max(line * outline, trunk);
            }`
            : ""
        }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float camFadeSea = 1.0 - smoothstep(6.0, 40.0, length(vViewPosition));
        float relief = seaRelief(vSeaLocal);
        diffuseColor.rgb *= mix(1.0, ${pattern === "blade" ? "0.8 + 0.3 * relief" : "0.65 + 0.5 * relief"}, camFadeSea);`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        ${
          glows
            ? `#if NUM_DIR_LIGHTS > 0
            {
              // Fluorescence: excited by the blue light that survives to this depth.
              vec3 fP = cameraPosition + transpose(mat3(viewMatrix)) * (-vViewPosition);
              float fD = max(-fP.y, 0.0);
              float blue = dot(directionalLights[0].color, vec3(0.1, 0.3, 0.6)) * exp(-uwKd.b * fD) * smoothstep(0.5, 3.0, fD);
              totalEmissiveRadiance += vSeaFluor * blue * 0.14 * (0.6 + 0.4 * relief) * uwOn;
            }
            #endif`
            : ""
        }`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        {
          float bumpH = relief * camFadeSea;
          vec3 dpdx = dFdx(-vViewPosition);
          vec3 dpdy = dFdy(-vViewPosition);
          float dhdx = dFdx(bumpH);
          float dhdy = dFdy(bumpH);
          vec3 r1 = cross(dpdy, normal);
          vec3 r2 = cross(normal, dpdx);
          float det = dot(dpdx, r1);
          vec3 grad = sign(det) * (dhdx * r1 + dhdy * r2);
          normal = normalize(abs(det) * normal - grad * ${pattern === "brain" ? "0.012" : pattern === "blade" ? "0.0012" : "0.006"});
        }
        ${options.doubleSided || fan ? "normal = normalize(normal);" : ""}`,
      );
    if ((options.translucency ?? 0) > 0) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <lights_fragment_begin>",
        THREE.ShaderChunk.lights_fragment_begin.replace(
          /(#if \( NUM_DIR_LIGHTS > 0 \) && defined\( RE_Direct \)[\s\S]*?RE_Direct\( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight \);)/,
          `$1
          {
            // Sunlight through a kelp blade glows golden.
            float through = pow(max(dot(-geometryViewDir, directLight.direction), 0.0), 3.0);
            float facing = max(dot(geometryNormal, directLight.direction), 0.0);
            reflectedLight.directDiffuse += directLight.color * diffuseColor.rgb * uTranslucency * (0.4 * (1.0 - facing) + 2.0 * through) * vec3(1.15, 1.0, 0.55);
          }`,
        ),
      );
    }
  };
  material.customProgramCacheKey = () => `sea|${pattern}|${options.surge}|${!!options.doubleSided}|${options.translucency ?? 0}|${glows}`;
  return material;
}

export function createSeaFlora(wind: WindUniforms): Record<string, PlantModels> {
  const models: Record<string, PlantModels> = {};
  const add = (name: string, build: (near: boolean) => THREE.BufferGeometry, material: THREE.Material) => {
    models[name] = { parts: [{ near: build(true), far: build(false), material }] };
  };
  // Reef colours from field guides: living hard corals are mostly browns, tans and olive
  // greens (their algae), with some blue, purple and pink; sponges and fans are the bright ones.
  add("staghorn", staghorn, seaMaterial(wind, { palette: [0xd0a060, 0xc4ac70, 0xb090d0, 0xdcae80], fluor: [0x40ff90, 0, 0xc060ff, 0x40e0ff], surge: 0, roughness: 0.75 }));
  add("braincoral", brainCoral, seaMaterial(wind, { palette: [0xc8a650, 0xaaae5c, 0xc48a52, 0x8aa888], fluor: [0x60ff70, 0x90ff40, 0, 0x40ffd0], surge: 0, pattern: "brain", roughness: 0.7 }));
  add("tablecoral", tableCoral, seaMaterial(wind, { palette: [0xb4b45a, 0x78b4a0, 0xc48c58, 0xa88cd0], fluor: [0x50ff80, 0x40e8ff, 0, 0xd070ff], surge: 0, pattern: "table", roughness: 0.8 }));
  add("seafan", seaFan, seaMaterial(wind, { palette: [0x9a4a9a, 0xd9a830, 0xc0443a, 0x8a5ab8], surge: 0.05, pattern: "fan", roughness: 0.7 }));
  add("sponge", sponge, seaMaterial(wind, { palette: [0xe0782a, 0xd8c23a, 0x8a4aa0, 0xb04a3a], surge: 0, pattern: "sponge", roughness: 0.9 }));
  add("softcoral", softCoral, seaMaterial(wind, { palette: [0xe68aa8, 0x9ad0a0, 0xc0a0e0, 0xf0b070], fluor: [0xff60a0, 0x50ff90, 0xb070ff, 0xffa040], surge: 0.6, roughness: 0.6, translucency: 0.3 }));
  add("seagrass", seagrass, seaMaterial(wind, { palette: [0xb8c890, 0xa8c080, 0xc0c898, 0xa0b878], surge: 0.45, doubleSided: true, pattern: "blade", roughness: 0.65, translucency: 0.5 }));
  add("kelp", kelp, seaMaterial(wind, { palette: [0x8a7238, 0x7e6a30, 0x957a40, 0x74642c], surge: 0.012, doubleSided: true, pattern: "blade", roughness: 0.55, translucency: 0.5 }));
  return models;
}
