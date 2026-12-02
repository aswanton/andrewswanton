// Every surface texture in the world, painted at load time (no image files): tiling bark with
// matching normal maps, leaf sprays for each tree, cactus skin, flower heads, butterfly and
// dragonfly wings, and bird feathers. Shapes and colours follow the real species.
import * as THREE from "three";
import { mulberry32 } from "./noise";

// ---------- Tiling noise ----------

const LATTICE = 256;

function lattice(seed: number) {
  const random = mulberry32(seed);
  const table = new Float32Array(LATTICE * LATTICE);
  for (let i = 0; i < table.length; i++) table[i] = random();
  return table;
}

const wrap = (i: number, period: number) => ((i % period) + period) % period;

/** Value noise in [0, 1] that repeats every `px` by `py` units, so textures tile seamlessly. */
function pnoise(t: Float32Array, x: number, y: number, px: number, py: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const x0 = wrap(xi, px);
  const x1 = wrap(xi + 1, px);
  const y0 = wrap(yi, py) * LATTICE;
  const y1 = wrap(yi + 1, py) * LATTICE;
  const a = t[y0 + x0];
  const b = t[y0 + x1];
  const c = t[y1 + x0];
  const d = t[y1 + x1];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function pfbm(t: Float32Array, x: number, y: number, px: number, py: number, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * pnoise(t, x, y, px, py);
    norm += amp;
    x *= 2;
    y *= 2;
    px *= 2;
    py *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

/** Tiling Voronoi: distance to the nearest and second-nearest cell point, and the nearest cell's id. */
function pvoronoi(t: Float32Array, x: number, y: number, px: number, py: number, jitter = 0.85) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  let f1 = 9;
  let f2 = 9;
  let id = 0;
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) {
      const cx = xi + di;
      const cy = yi + dj;
      const k = wrap(cy, py) * LATTICE + wrap(cx, px);
      const ox = 0.5 + (t[k] - 0.5) * jitter;
      const oy = 0.5 + (t[(k + 7919) % t.length] - 0.5) * jitter;
      const d = Math.hypot(cx + ox - x, cy + oy - y);
      if (d < f1) {
        f2 = f1;
        f1 = d;
        id = t[(k + 104729) % t.length];
      } else if (d < f2) f2 = d;
    }
  }
  return { f1, f2, id };
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function hex(value: number): [number, number, number] {
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

function mixColor(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
}

// ---------- Height field to textures ----------

function dataTexture(data: Uint8Array, width: number, height: number, srgb: boolean) {
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** A tangent-space normal map from a tiling height field (wraps at the edges). */
function normalMap(height: Float32Array, width: number, rows: number, strength: number) {
  // Sobel sums four differences; scale back to a believable relief.
  strength *= 0.28;
  const data = new Uint8Array(width * rows * 4);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) {
      const h = (i: number, j: number) => height[wrap(j, rows) * width + wrap(i, width)];
      const dx = (h(x + 1, y - 1) + 2 * h(x + 1, y) + h(x + 1, y + 1) - h(x - 1, y - 1) - 2 * h(x - 1, y) - h(x - 1, y + 1)) * strength;
      // Rows run down the image but v runs up the texture, so flip the y slope.
      const dy = -(h(x - 1, y + 1) + 2 * h(x, y + 1) + h(x + 1, y + 1) - h(x - 1, y - 1) - 2 * h(x, y - 1) - h(x + 1, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const o = (y * width + x) * 4;
      data[o] = Math.round((-dx / len * 0.5 + 0.5) * 255);
      data[o + 1] = Math.round((-dy / len * 0.5 + 0.5) * 255);
      data[o + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
      data[o + 3] = 255;
    }
  }
  return dataTexture(data, width, rows, false);
}

interface Surface {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  /** Metres of surface one tile covers: around, along. */
  tile: [number, number];
}

/** Paint a surface from a function of (u, v) in [0, 1) returning height and colour. */
function paintSurface(width: number, rows: number, tile: [number, number], strength: number, texel: (u: number, v: number) => [number, number, number, number]): Surface {
  const height = new Float32Array(width * rows);
  const color = new Uint8Array(width * rows * 4);
  for (let y = 0; y < rows; y++) {
    // Row 0 is the top of the image, which is v = 1.
    const v = 1 - (y + 0.5) / rows;
    for (let x = 0; x < width; x++) {
      const [h, r, g, b] = texel((x + 0.5) / width, v);
      height[y * width + x] = h;
      const o = (y * width + x) * 4;
      color[o] = Math.round(Math.min(1, Math.max(0, r)) * 255);
      color[o + 1] = Math.round(Math.min(1, Math.max(0, g)) * 255);
      color[o + 2] = Math.round(Math.min(1, Math.max(0, b)) * 255);
      color[o + 3] = 255;
    }
  }
  return { map: dataTexture(color, width, rows, true), normalMap: normalMap(height, width, rows, strength), tile };
}

// ---------- Bark ----------

export type BarkKind = "oak" | "birch" | "pine" | "spruce" | "acacia" | "willow" | "palm" | "dead" | "twig";

const barkCache = new Map<BarkKind, Surface>();

export function barkSurface(kind: BarkKind): Surface {
  const cached = barkCache.get(kind);
  if (cached) return cached;
  const t = lattice(1000 + kind.length * 31 + kind.charCodeAt(0));
  let surface: Surface;
  switch (kind) {
    case "oak": {
      // English oak: thick grey-brown bark broken by deep vertical fissures into long ridged plates.
      const plate = hex(0x6b5f52);
      const plateLight = hex(0x847768);
      const crack = hex(0x221b16);
      const lichen = hex(0x7d8a5c);
      surface = paintSurface(256, 512, [1.1, 2.2], 2.6, (u, v) => {
        const warp = pfbm(t, u * 4, v * 6, 4, 6, 3) - 0.5;
        const f = pfbm(t, u * 11 + warp * 3, v * 7, 11, 7, 3);
        const fissure = smooth(0.0, 0.11, Math.abs(f - 0.5));
        const breaks = smooth(0.0, 0.06, Math.abs(pfbm(t, u * 5 + 40, v * 20, 5, 20, 2) - 0.5) + 0.02);
        const grain = pfbm(t, u * 64, v * 24, 64, 24, 2);
        const h = fissure * breaks * (0.72 + 0.28 * grain);
        let c = mixColor(plate, plateLight, grain * fissure);
        c = mixColor(crack, c, h);
        const moss = smooth(0.6, 0.72, pfbm(t, u * 3 + 9, v * 4, 3, 4, 3)) * 0.45;
        c = mixColor(c, lichen, moss * h);
        return [h, ...c];
      });
      break;
    }
    case "birch": {
      // Silver birch: chalky white with dark horizontal lenticels and black diamond-shaped scars.
      const width = 256;
      const rows = 512;
      const random = mulberry32(77);
      const dark = new Float32Array(width * rows);
      const stamp = (cx: number, cy: number, rx: number, ry: number, depth: number, rough: number) => {
        for (let y = Math.floor(cy - ry - 2); y <= cy + ry + 2; y++) {
          for (let x = Math.floor(cx - rx - 2); x <= cx + rx + 2; x++) {
            const nx = (x - cx) / rx;
            const ny = (y - cy) / ry;
            const edge = 1 + (pnoise(t, x * 0.25, y * 0.25, 64, 128) - 0.5) * rough;
            const d = Math.sqrt(nx * nx + ny * ny) / edge;
            if (d >= 1) continue;
            const k = wrap(y, rows) * width + wrap(x, width);
            dark[k] = Math.max(dark[k], depth * smooth(1, 0.7, d));
          }
        }
      };
      for (let i = 0; i < 420; i++) stamp(random() * width, random() * rows, 4 + random() * 13, 0.9 + random() * 1.3, 0.55 + random() * 0.4, 0.5);
      for (let i = 0; i < 9; i++) stamp(random() * width, random() * rows, 14 + random() * 30, 5 + random() * 12, 0.95, 1.3);
      const white = hex(0xe8e4da);
      const cream = hex(0xd9cfbf);
      const peel = hex(0xc9a68a);
      const black = hex(0x1e1b19);
      surface = paintSurface(width, rows, [0.7, 1.4], 1.4, (u, v) => {
        const x = Math.min(width - 1, Math.floor(u * width));
        const y = Math.min(rows - 1, Math.floor((1 - v) * rows));
        const d = dark[y * width + x];
        const n = pfbm(t, u * 8, v * 40, 8, 40, 3);
        const strip = smooth(0.62, 0.7, pfbm(t, u * 3, v * 50, 3, 50, 2));
        let c = mixColor(white, cream, n * 0.7);
        c = mixColor(c, peel, strip * 0.35);
        c = mixColor(c, black, d);
        const h = 0.7 + n * 0.2 + strip * 0.15 - d * 0.5;
        return [h, ...c];
      });
      break;
    }
    case "pine": {
      // Scots pine: flaky orange-red plates high up (the trunk darkens to grey-brown at the base).
      const plateA = hex(0xb0673c);
      const plateB = hex(0xc98656);
      const edge = hex(0x4a2c1e);
      surface = paintSurface(256, 512, [0.8, 1.6], 2.2, (u, v) => {
        const warp = pfbm(t, u * 6, v * 6, 6, 6, 2) - 0.5;
        const cell = pvoronoi(t, u * 9 + warp * 0.8, v * 12, 9, 12);
        const gap = smooth(0.02, 0.16, cell.f2 - cell.f1);
        const flake = pfbm(t, u * 48, v * 48, 48, 48, 2);
        const h = gap * (0.6 + cell.id * 0.25 + flake * 0.15);
        let c = mixColor(plateA, plateB, cell.id * 0.7 + flake * 0.3);
        c = mixColor(edge, c, gap);
        return [h, ...c];
      });
      break;
    }
    case "spruce": {
      // Spruce: thin grey-brown bark in small round scales.
      const scaleA = hex(0x6c584a);
      const scaleB = hex(0x857060);
      const edge = hex(0x2f251e);
      surface = paintSurface(256, 512, [0.7, 1.4], 1.8, (u, v) => {
        const cell = pvoronoi(t, u * 16, v * 30, 16, 30);
        const gap = smooth(0.0, 0.2, cell.f2 - cell.f1);
        const n = pfbm(t, u * 32, v * 64, 32, 64, 2);
        const h = gap * (0.6 + 0.4 * (1 - cell.f1)) + n * 0.1;
        let c = mixColor(scaleA, scaleB, cell.id * 0.6 + n * 0.4);
        c = mixColor(edge, c, gap);
        return [h, ...c];
      });
      break;
    }
    case "acacia": {
      // Umbrella thorn: dark grey-brown, rough, with fine lengthwise fissures.
      const base = hex(0x50443a);
      const light = hex(0x6c6052);
      const crack = hex(0x1f1915);
      surface = paintSurface(256, 512, [0.8, 1.6], 2.4, (u, v) => {
        const warp = pfbm(t, u * 5, v * 8, 5, 8, 2) - 0.5;
        const f = pfbm(t, u * 18 + warp * 4, v * 5, 18, 5, 3);
        const fissure = smooth(0.0, 0.08, Math.abs(f - 0.5));
        const grain = pfbm(t, u * 40, v * 60, 40, 60, 2);
        const h = fissure * (0.7 + grain * 0.3);
        let c = mixColor(base, light, grain);
        c = mixColor(crack, c, h);
        return [h, ...c];
      });
      break;
    }
    case "willow": {
      // Willow: grey, deeply furrowed in a criss-cross diamond net.
      const ridge = hex(0x77705f);
      const ridgeLight = hex(0x8d8674);
      const furrow = hex(0x2a251f);
      surface = paintSurface(256, 512, [1.0, 2.0], 2.8, (u, v) => {
        const a = pfbm(t, u * 8 + v * 3, v * 9, 8, 9, 3);
        const b = pfbm(t, u * 8 - v * 3 + 17, v * 9 + 5, 8, 9, 3);
        const fa = smooth(0.0, 0.08, Math.abs(a - 0.5));
        const fb = smooth(0.0, 0.08, Math.abs(b - 0.5));
        const grain = pfbm(t, u * 50, v * 30, 50, 30, 2);
        const h = Math.min(fa, 0.5 + fb * 0.5) * (0.75 + 0.25 * grain);
        let c = mixColor(ridge, ridgeLight, grain);
        c = mixColor(furrow, c, h);
        return [h, ...c];
      });
      break;
    }
    case "palm": {
      // Coconut palm: grey-brown trunk ringed with old leaf scars, fibrous between them.
      const base = hex(0x8c7f6c);
      const light = hex(0xa29682);
      const scar = hex(0x4d4338);
      surface = paintSurface(128, 256, [1.0, 1.2], 2.0, (u, v) => {
        const wobble = (pfbm(t, u * 4, v * 2, 4, 2, 2) - 0.5) * 0.25;
        const ring = Math.abs(((v * 12 + wobble) % 1 + 1) % 1 - 0.5) * 2;
        const groove = smooth(0.82, 0.97, ring);
        const fibre = pfbm(t, u * 64, v * 6, 64, 6, 3);
        const h = 0.8 - groove * 0.5 + fibre * 0.15;
        let c = mixColor(base, light, fibre);
        c = mixColor(c, scar, groove * 0.85);
        return [h, ...c];
      });
      break;
    }
    case "dead": {
      // Bare, sun-bleached deadwood: silver grain with a few dark checks.
      const silver = hex(0xa7a196);
      const grey = hex(0x857f74);
      const check = hex(0x35312b);
      surface = paintSurface(128, 512, [0.6, 2.0], 1.6, (u, v) => {
        const warp = pfbm(t, u * 3, v * 4, 3, 4, 2) - 0.5;
        const grain = pfbm(t, u * 40 + warp * 6, v * 3, 40, 3, 3);
        const crack = smooth(0.0, 0.015, Math.abs(pfbm(t, u * 6 + warp * 2, v * 2, 6, 2, 3) - 0.5));
        const h = (0.6 + grain * 0.4) * (0.3 + 0.7 * crack);
        let c = mixColor(grey, silver, grain);
        c = mixColor(check, c, crack);
        return [h, ...c];
      });
      break;
    }
    case "twig": {
      // Young stems: smooth grey-brown with pale lenticels.
      const base = hex(0x5f5145);
      const light = hex(0x76675a);
      surface = paintSurface(64, 128, [0.3, 0.6], 1.0, (u, v) => {
        const n = pfbm(t, u * 6, v * 12, 6, 12, 3);
        const dot = smooth(0.78, 0.84, pnoise(t, u * 24, v * 48, 24, 48));
        const h = 0.6 + n * 0.3 + dot * 0.1;
        return [h, ...mixColor(mixColor(base, light, n), hex(0xb0a48e), dot * 0.6)];
      });
      break;
    }
  }
  barkCache.set(kind, surface);
  return surface;
}

/** Saguaro skin, one rib wide: dusty green with a line of felted areoles and spine clusters on the crest. */
export function cactusSurface(): Surface {
  const t = lattice(4242);
  const width = 64;
  const rows = 256;
  const spines = new Float32Array(width * rows);
  const felt = new Float32Array(width * rows);
  const random = mulberry32(99);
  const areoles = 14;
  for (let i = 0; i < areoles; i++) {
    const cy = (i + 0.5) * (rows / areoles);
    const cx = width / 2;
    for (let y = -4; y <= 4; y++) {
      for (let x = -4; x <= 4; x++) {
        const d = Math.hypot(x, y);
        if (d < 3.4) felt[wrap(Math.round(cy + y), rows) * width + wrap(Math.round(cx + x), width)] = smooth(3.4, 1.5, d);
      }
    }
    for (let s = 0; s < 14; s++) {
      const a = random() * Math.PI * 2;
      const len = 6 + random() * 11;
      for (let k = 2; k < len; k += 0.5) {
        const x = Math.round(cx + Math.cos(a) * k);
        const y = Math.round(cy + Math.sin(a) * k * 0.8);
        const idx = wrap(y, rows) * width + wrap(x, width);
        spines[idx] = Math.max(spines[idx], 1 - k / (len + 2));
      }
    }
  }
  const skin = hex(0x667f52);
  const skinLight = hex(0x8a9c74);
  const groove = hex(0x3f5233);
  const spine = hex(0xb8ab98);
  const pad = hex(0x8a7f70);
  return paintSurface(width, rows, [0.12, 0.5], 1.6, (u, v) => {
    const x = Math.min(width - 1, Math.floor(u * width));
    const y = Math.min(rows - 1, Math.floor((1 - v) * rows));
    const across = Math.abs(u - 0.5) * 2;
    const n = pfbm(t, u * 4, v * 40, 4, 40, 3);
    let c = mixColor(skinLight, skin, across * 0.8 + n * 0.3);
    c = mixColor(c, groove, smooth(0.75, 1, across) * 0.6);
    const f = felt[y * width + x];
    const s = spines[y * width + x];
    c = mixColor(c, pad, f);
    c = mixColor(c, spine, s * 0.85);
    return [0.5 + f * 0.4 + s * 0.3 + n * 0.1, ...c];
  });
}

// ---------- Leaf sprays ----------
// Each card is one spray of real-shaped leaves on a twig. The twig enters at the bottom middle
// of the card (v = 0) and runs up it, so cards attach to branch tips by their base.

export type LeafKind = "oak" | "birch" | "willow" | "acacia" | "pine" | "spruce" | "shrub" | "scrub" | "palm" | "fern" | "lily";

type Ctx = CanvasRenderingContext2D;

function makeCanvas(width: number, height: number): [HTMLCanvasElement, Ctx] {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return [canvas, canvas.getContext("2d")!];
}

function canvasTexture(canvas: HTMLCanvasElement) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** Leaf outline: half-width as a function of t along the leaf (0 at the stalk, 1 at the tip). */
type Outline = (t: number) => number;

const OUTLINES: Record<string, Outline> = {
  // Pedunculate oak: obovate with four or five pairs of deep rounded lobes and small ear-lobes at the base.
  oak: (t) => {
    const body = Math.pow(Math.sin(Math.PI * Math.min(1, t * 0.92 + 0.04)), 0.8) * (0.55 + 0.45 * t);
    const lobes = 0.62 + 0.38 * Math.pow(Math.abs(Math.cos(Math.PI * 4.5 * t)), 0.7);
    return body * (t < 0.12 ? 0.75 + t * 2 : lobes);
  },
  // Silver birch: triangular-ovate with a long point and double-toothed edge.
  birch: (t) => {
    const body = t < 0.3 ? Math.sin((t / 0.3) * Math.PI * 0.5) : Math.pow(1 - (t - 0.3) / 0.7, 1.15);
    return body * (1 - 0.1 * Math.abs(Math.sin(t * 34)) - 0.05 * Math.abs(Math.sin(t * 68)));
  },
  // Willow: long, narrow, finely toothed lance.
  willow: (t) => Math.pow(Math.sin(Math.PI * t), 0.75) * (1 - 0.04 * Math.abs(Math.sin(t * 60))),
  // Generic shrub (hazel, dogwood): broad oval with a short drip tip and fine teeth.
  shrub: (t) => Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.05)), 0.65) * (1 - 0.35 * Math.pow(t, 4)) * (1 - 0.05 * Math.abs(Math.sin(t * 40))),
  // Small, rounded leaflets (creosote, dwarf birch).
  small: (t) => Math.pow(Math.sin(Math.PI * t), 0.6),
};

interface LeafStyle {
  hue: [number, number];
  sat: [number, number];
  light: [number, number];
  veins?: number;
}

function drawLeaf(ctx: Ctx, random: () => number, x: number, y: number, angle: number, length: number, width: number, outline: Outline, style: LeafStyle) {
  const hue = mix(style.hue[0], style.hue[1], random());
  const sat = mix(style.sat[0], style.sat[1], random());
  const light = mix(style.light[0], style.light[1], random());
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  // Stalk.
  const stalk = length * 0.12;
  ctx.strokeStyle = `hsl(${hue - 10}, ${sat * 0.6}%, ${light * 0.9}%)`;
  ctx.lineWidth = Math.max(1, width * 0.08);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(stalk, 0);
  ctx.stroke();
  ctx.translate(stalk, 0);
  const steps = 28;
  const path = new Path2D();
  path.moveTo(0, 0);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    path.lineTo(t * length, -outline(t) * width);
  }
  for (let i = steps; i >= 0; i--) {
    const t = i / steps;
    path.lineTo(t * length, outline(t) * width);
  }
  path.closePath();
  // Base colour, then a fold: one half of the blade catches less light.
  const gradient = ctx.createLinearGradient(0, -width, 0, width);
  gradient.addColorStop(0, `hsl(${hue}, ${sat}%, ${light * 1.12}%)`);
  gradient.addColorStop(0.5, `hsl(${hue}, ${sat}%, ${light}%)`);
  gradient.addColorStop(0.51, `hsl(${hue + 3}, ${sat}%, ${light * 0.78}%)`);
  gradient.addColorStop(1, `hsl(${hue + 4}, ${sat}%, ${light * 0.88}%)`);
  ctx.fillStyle = gradient;
  ctx.fill(path);
  // Midrib and side veins.
  ctx.save();
  ctx.clip(path);
  ctx.strokeStyle = `hsla(${hue - 15}, ${sat * 0.7}%, ${Math.min(85, light * 1.7)}%, 0.55)`;
  ctx.lineWidth = Math.max(0.8, width * 0.07);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(length * 0.95, 0);
  ctx.stroke();
  const veins = style.veins ?? 0;
  if (veins && length > 18) {
    ctx.lineWidth = Math.max(0.5, width * 0.035);
    ctx.globalAlpha = 0.6;
    for (let k = 1; k <= veins; k++) {
      const t = k / (veins + 1);
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(t * length, 0);
        ctx.lineTo((t + 0.14) * length, side * outline(Math.min(1, t + 0.1)) * width * 0.95);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
  ctx.restore();
}

function stroke(ctx: Ctx, points: [number, number][], width0: number, width1: number, color: string) {
  ctx.strokeStyle = color;
  ctx.lineCap = "round";
  for (let i = 0; i < points.length - 1; i++) {
    ctx.lineWidth = mix(width0, width1, i / Math.max(1, points.length - 2));
    ctx.beginPath();
    ctx.moveTo(points[i][0], points[i][1]);
    ctx.lineTo(points[i + 1][0], points[i + 1][1]);
    ctx.stroke();
  }
}

/** A wandering twig from (x, y) heading at `angle` (radians, 0 = up the card). */
function twigPath(random: () => number, x: number, y: number, angle: number, length: number, wiggle: number, steps = 10, droop = 0): [number, number][] {
  const points: [number, number][] = [[x, y]];
  let a = angle;
  for (let i = 0; i < steps; i++) {
    a += (random() - 0.5) * wiggle + droop / steps;
    x += Math.sin(a) * (length / steps);
    y -= Math.cos(a) * (length / steps);
    points.push([x, y]);
  }
  return points;
}

function along(points: [number, number][], t: number): [number, number, number] {
  const f = t * (points.length - 1);
  const i = Math.min(points.length - 2, Math.floor(f));
  const k = f - i;
  const [x0, y0] = points[i];
  const [x1, y1] = points[i + 1];
  return [mix(x0, x1, k), mix(y0, y1, k), Math.atan2(x1 - x0, -(y1 - y0))];
}

const leafCache = new Map<LeafKind, THREE.Texture>();

export function leafTexture(kind: LeafKind): THREE.Texture {
  const cached = leafCache.get(kind);
  if (cached) return cached;
  const random = mulberry32(5000 + kind.length * 131 + kind.charCodeAt(0) * 7);
  const tall = kind === "willow" || kind === "palm" || kind === "fern";
  const W = tall ? 256 : 512;
  const H = 512;
  const [canvas, ctx] = makeCanvas(W, H);
  const bark = "rgb(74, 58, 44)";
  // Leaf angle in canvas terms: drawLeaf points along +x, so rotate by (twig angle - 90deg).
  const leafAt = (x: number, y: number, dir: number, length: number, width: number, outline: Outline, style: LeafStyle) =>
    drawLeaf(ctx, random, x, y, dir - Math.PI / 2, length, width, outline, style);

  switch (kind) {
    case "oak": {
      const style: LeafStyle = { hue: [92, 108], sat: [32, 48], light: [17, 29], veins: 5 };
      const main = twigPath(random, W / 2, H, 0, H * 0.78, 0.35);
      stroke(ctx, main, 9, 3, bark);
      const tips: [number, number, number][] = [along(main, 1)];
      for (const t of [0.3, 0.45, 0.6, 0.72, 0.85]) {
        const [x, y, a] = along(main, t);
        const side = random() < 0.5 ? -1 : 1;
        const branch = twigPath(random, x, y, a + side * (0.6 + random() * 0.5), H * (0.22 + random() * 0.12), 0.4, 5);
        stroke(ctx, branch, 5, 2, bark);
        tips.push(along(branch, 1));
      }
      // Oak leaves crowd in rosettes at the shoot tips, with a few singly along the shoots.
      for (let i = 0; i < 16; i++) {
        const [x, y, a] = along(main, 0.25 + random() * 0.7);
        leafAt(x, y, a + (random() < 0.5 ? -1 : 1) * (0.7 + random() * 0.6), 56 + random() * 20, 20, OUTLINES.oak, style);
      }
      for (const [x, y, a] of tips) {
        const n = 6 + Math.floor(random() * 3);
        for (let i = 0; i < n; i++) {
          const dir = a + (i / (n - 1) - 0.5) * 3.0 + (random() - 0.5) * 0.3;
          const len = 64 + random() * 28;
          leafAt(x, y, dir, len, len * 0.36, OUTLINES.oak, style);
        }
      }
      break;
    }
    case "birch": {
      const style: LeafStyle = { hue: [80, 96], sat: [40, 55], light: [21, 31], veins: 6 };
      // Fine pendulous twigs with alternate leaves on short stalks.
      for (let s = 0; s < 4; s++) {
        const x0 = W / 2 + (random() - 0.5) * 60;
        const path = twigPath(random, x0, H, (s - 1.5) * 0.35, H * (0.75 + random() * 0.2), 0.3, 12);
        stroke(ctx, path, 3.2, 1.2, "rgb(60, 40, 32)");
        for (let t = 0.12; t < 0.98; t += 0.075 + random() * 0.04) {
          const [x, y, a] = along(path, t);
          const side = Math.round(t * 13) % 2 ? 1 : -1;
          const len = 34 + random() * 16;
          leafAt(x, y, a + side * (0.7 + random() * 0.5), len, len * 0.42, OUTLINES.birch, style);
        }
      }
      break;
    }
    case "willow": {
      const style: LeafStyle = { hue: [76, 92], sat: [26, 40], light: [25, 37], veins: 0 };
      // Long hanging whips densely set with narrow leaves pointing towards the tip.
      for (let s = 0; s < 4; s++) {
        const x0 = W * (0.25 + s * 0.17) + (random() - 0.5) * 20;
        const path = twigPath(random, x0, H, (random() - 0.5) * 0.2, H * (0.85 + random() * 0.13), 0.12, 14);
        stroke(ctx, path, 2.6, 1.2, "rgb(120, 110, 60)");
        for (let t = 0.05; t < 1; t += 0.035) {
          const [x, y, a] = along(path, t);
          const side = Math.round(t / 0.035) % 2 ? 1 : -1;
          const len = 44 + random() * 22;
          leafAt(x, y, a + side * (0.35 + random() * 0.25), len, len * 0.11, OUTLINES.willow, style);
        }
      }
      break;
    }
    case "acacia": {
      // Umbrella thorn: zig-zag twigs with paired white thorns and feathery bipinnate leaves of tiny leaflets.
      const main = twigPath(random, W / 2, H, 0, H * 0.85, 0.5, 8);
      stroke(ctx, main, 6, 2.5, "rgb(70, 55, 45)");
      const shoots: [number, number, number][] = [];
      for (let t = 0.15; t < 0.98; t += 0.12) {
        const [x, y, a] = along(main, t);
        ctx.strokeStyle = "rgb(235, 230, 215)";
        ctx.lineWidth = 2;
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + Math.sin(a + side * 1.1) * 18, y - Math.cos(a + side * 1.1) * 18);
          ctx.stroke();
        }
        for (const side of [-1, 1]) shoots.push([x, y, a + side * (0.5 + random() * 0.7)]);
      }
      shoots.push(along(main, 1));
      for (const [x, y, a] of shoots) {
        const rachis = twigPath(random, x, y, a, 70 + random() * 40, 0.2, 6);
        stroke(ctx, rachis, 1.6, 1, "rgb(90, 100, 60)");
        for (let p = 0.2; p <= 1; p += 0.2) {
          const [px, py, pa] = along(rachis, p);
          for (const side of [-1, 1]) {
            const pinna = twigPath(random, px, py, pa + side * 1.15, 22 + random() * 8, 0.1, 5);
            stroke(ctx, pinna, 1, 0.6, "rgb(95, 105, 62)");
            for (let q = 0.15; q < 1; q += 0.12) {
              const [lx, ly, la] = along(pinna, q);
              for (const s2 of [-1, 1]) {
                const l = 5 + random() * 2;
                ctx.fillStyle = `hsl(${84 + random() * 12}, ${26 + random() * 12}%, ${26 + random() * 12}%)`;
                ctx.save();
                ctx.translate(lx, ly);
                ctx.rotate(la + s2 * 1.3 - Math.PI / 2);
                ctx.beginPath();
                ctx.ellipse(l * 0.5, 0, l * 0.5, 1.5, 0, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
              }
            }
          }
        }
      }
      break;
    }
    case "pine": {
      // Scots pine shoots: blue-green needles in pairs, crowded towards the tip like a bottle brush.
      const shoots = 6;
      for (let s = 0; s < shoots; s++) {
        const angle = (s / (shoots - 1) - 0.5) * 1.5 + (random() - 0.5) * 0.2;
        const len = H * (0.55 + random() * 0.35);
        const path = twigPath(random, W / 2 + (random() - 0.5) * 30, H, angle, len, 0.15, 10);
        stroke(ctx, path, 7, 4, "rgb(140, 90, 55)");
        for (let t = 0.3; t < 1.02; t += 0.018) {
          const [x, y, a] = along(path, Math.min(1, t));
          const crowd = 0.4 + t * 0.8;
          for (const side of [-1, 1]) {
            if (random() > crowd) continue;
            const na = a + side * (0.35 + random() * 0.5);
            const l = 46 + random() * 22;
            ctx.strokeStyle = `hsl(${138 + random() * 20}, ${20 + random() * 16}%, ${13 + random() * 14}%)`;
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.quadraticCurveTo(x + Math.sin(na) * l * 0.5, y - Math.cos(na) * l * 0.5, x + Math.sin(na + side * 0.15) * l, y - Math.cos(na + side * 0.15) * l);
            ctx.stroke();
          }
        }
        const [bx, by] = along(path, 1);
        ctx.fillStyle = "rgb(150, 95, 60)";
        ctx.beginPath();
        ctx.ellipse(bx, by, 4, 7, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case "spruce": {
      // A spruce bough seen from above: a main branch with hanging side shoots, short stiff needles all round.
      const needle = (x: number, y: number, a: number, len: number) => {
        ctx.strokeStyle = `hsl(${128 + random() * 18}, ${22 + random() * 14}%, ${10 + random() * 15}%)`;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.sin(a) * len, y - Math.cos(a) * len);
        ctx.stroke();
      };
      const shoot = (path: [number, number][], scale: number) => {
        stroke(ctx, path, 4 * scale, 2 * scale, "rgb(95, 70, 50)");
        for (let t = 0; t < 1; t += 0.02) {
          const [x, y, a] = along(path, t);
          for (let k = 0; k < 4; k++) needle(x, y, a + (random() - 0.5) * 2.8, (16 + random() * 9) * scale * (1.05 - t * 0.3));
        }
      };
      const main = twigPath(random, W / 2, H, 0, H * 0.96, 0.12, 12);
      for (let t = 0.06; t < 0.94; t += 0.065) {
        const [x, y, a] = along(main, t);
        for (const side of [-1, 1]) {
          const reach = W * 0.42 * (1 - t * 0.6) * (0.8 + random() * 0.3);
          shoot(twigPath(random, x, y, a + side * (0.9 + random() * 0.3), reach, 0.15, 8, side * 0.3), 0.85);
        }
      }
      shoot(main, 1.1);
      break;
    }
    case "shrub": {
      const style: LeafStyle = { hue: [88, 104], sat: [36, 50], light: [21, 32], veins: 6 };
      for (let s = 0; s < 3; s++) {
        const path = twigPath(random, W / 2 + (random() - 0.5) * 40, H, (s - 1) * 0.5, H * (0.7 + random() * 0.2), 0.3, 10);
        stroke(ctx, path, 4, 1.5, bark);
        for (let t = 0.15; t < 1; t += 0.085) {
          const [x, y, a] = along(path, t);
          const side = Math.round(t / 0.085) % 2 ? 1 : -1;
          const len = 48 + random() * 20;
          leafAt(x, y, a + side * (0.6 + random() * 0.4), len, len * 0.42, OUTLINES.shrub, style);
        }
        const [x, y, a] = along(path, 1);
        leafAt(x, y, a, 50, 20, OUTLINES.shrub, style);
      }
      break;
    }
    case "scrub": {
      // Creosote and dwarf shrubs: wiry grey stems with small paired olive leaves.
      const style: LeafStyle = { hue: [68, 84], sat: [26, 40], light: [20, 30] };
      for (let s = 0; s < 7; s++) {
        const path = twigPath(random, W / 2 + (random() - 0.5) * 80, H, (s / 6 - 0.5) * 1.6, H * (0.5 + random() * 0.45), 0.7, 9);
        stroke(ctx, path, 3.5, 1.2, "rgb(105, 95, 82)");
        for (let t = 0.2; t < 1; t += 0.06) {
          const [x, y, a] = along(path, t);
          for (const side of [-1, 1]) {
            if (random() < 0.3) continue;
            const len = 13 + random() * 7;
            leafAt(x, y, a + side * (0.7 + random() * 0.4), len, len * 0.45, OUTLINES.small, style);
          }
        }
      }
      break;
    }
    case "palm": {
      // One coconut frond: a yellowish midrib with long narrow leaflets angled towards the tip.
      ctx.strokeStyle = "rgb(150, 150, 70)";
      ctx.lineCap = "round";
      for (let y = H; y > 4; y -= 2) {
        const t = 1 - y / H;
        ctx.lineWidth = 7 * (1 - t * 0.8);
        ctx.beginPath();
        ctx.moveTo(W / 2, y);
        ctx.lineTo(W / 2, y - 2);
        ctx.stroke();
      }
      for (let t = 0.1; t < 0.99; t += 0.011) {
        const y = H * (1 - t);
        const reach = W * 0.48 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.1 + 0.05)), 0.55);
        for (const side of [-1, 1]) {
          if (random() < 0.05) continue;
          const hue = 78 + random() * 14;
          const light = 24 + random() * 12;
          const dry = random() < 0.08;
          ctx.strokeStyle = dry ? `hsl(45, 35%, 45%)` : `hsl(${hue}, ${38 + random() * 14}%, ${light}%)`;
          ctx.lineWidth = 3.4;
          const ex = W / 2 + side * reach;
          const ey = y - reach * 0.9;
          ctx.beginPath();
          ctx.moveTo(W / 2, y);
          ctx.quadraticCurveTo(W / 2 + side * reach * 0.5, y - reach * 0.7, ex, ey);
          ctx.stroke();
        }
      }
      break;
    }
    case "fern": {
      // A male-fern frond: lance-shaped, with opposite pinnae each cut into rounded pinnules.
      ctx.strokeStyle = "rgb(80, 105, 40)";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(W / 2, H);
      ctx.lineTo(W / 2, 4);
      ctx.stroke();
      for (let t = 0.06; t < 0.97; t += 0.035) {
        const y = H * (1 - t);
        const reach = W * 0.47 * Math.pow(Math.sin(Math.PI * Math.min(1, (t - 0.02) * 1.0)), 0.7) * (1 - t * 0.35);
        for (const side of [-1, 1]) {
          const angle = side * (1.25 - t * 0.35);
          const steps = Math.max(3, Math.round(reach / 9));
          for (let k = 0; k < steps; k++) {
            const f = k / steps;
            const px = W / 2 + Math.sin(angle) * reach * f;
            const py = y - Math.cos(angle) * reach * f;
            const r = 7.5 * (1 - f * 0.6);
            ctx.fillStyle = `hsl(${92 + random() * 12}, ${44 + random() * 14}%, ${21 + random() * 10 + (1 - f) * 2}%)`;
            for (const s2 of [-1, 1]) {
              ctx.beginPath();
              ctx.ellipse(px + Math.cos(angle) * s2 * r * 0.6, py + Math.sin(angle) * s2 * r * 0.6, r, r * 0.55, angle + s2 * 0.5, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
      break;
    }
    case "lily": {
      // A water-lily pad seen from above: round, notched to the centre, with radiating veins.
      const c = W / 2;
      const r = W * 0.48;
      const notch = 0.2;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(c, c);
      ctx.arc(c, c, r, -Math.PI / 2 + notch / 2, Math.PI * 1.5 - notch / 2);
      ctx.closePath();
      const gradient = ctx.createRadialGradient(c, c, 0, c, c, r);
      gradient.addColorStop(0, "rgb(70, 108, 42)");
      gradient.addColorStop(0.85, "rgb(56, 96, 36)");
      gradient.addColorStop(0.97, "rgb(80, 70, 40)");
      gradient.addColorStop(1, "rgb(120, 60, 50)");
      ctx.fillStyle = gradient;
      ctx.fill();
      ctx.clip();
      ctx.strokeStyle = "rgba(140, 170, 90, 0.35)";
      ctx.lineWidth = 2;
      for (let i = 0; i < 26; i++) {
        const a = (i / 26) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(c, c);
        ctx.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r);
        ctx.stroke();
      }
      for (let i = 0; i < 40; i++) {
        ctx.fillStyle = `rgba(${30 + random() * 40}, ${70 + random() * 40}, 30, 0.25)`;
        ctx.beginPath();
        ctx.arc(c + (random() - 0.5) * r * 1.6, c + (random() - 0.5) * r * 1.6, 6 + random() * 18, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      break;
    }
  }
  const texture = canvasTexture(canvas);
  leafCache.set(kind, texture);
  return texture;
}

// ---------- Wildflowers ----------

/** UV rectangles in the flower atlas: [u0, v0, u1, v1]. */
export const FLOWER_ATLAS = {
  daisy: [0, 0.5, 0.5, 1] as const,
  buttercup: [0.5, 0.5, 1, 1] as const,
  lupine: [0, 0, 0.5, 0.5] as const,
  leaf: [0.5, 0.25, 1, 0.5] as const,
  stem: [0.55, 0.03, 0.95, 0.2] as const,
};

let flowerAtlas: THREE.Texture | null = null;

export function flowerTexture() {
  if (flowerAtlas) return flowerAtlas;
  const random = mulberry32(31337);
  const [canvas, ctx] = makeCanvas(512, 512);
  // Oxeye daisy (top left): about 25 white rays round a domed yellow disc.
  {
    const cx = 128;
    const cy = 128;
    const rays = 26;
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * Math.PI * 2 + random() * 0.08;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a);
      const g = ctx.createLinearGradient(20, 0, 118, 0);
      g.addColorStop(0, "rgb(225, 225, 215)");
      g.addColorStop(1, "rgb(252, 252, 246)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(70, 0, 50, 9 + random() * 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    const disc = ctx.createRadialGradient(cx - 6, cy - 6, 2, cx, cy, 30);
    disc.addColorStop(0, "rgb(250, 205, 60)");
    disc.addColorStop(1, "rgb(200, 140, 20)");
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(cx, cy, 28, 0, Math.PI * 2);
    ctx.fill();
  }
  // Meadow buttercup (top right): five glossy, overlapping yellow petals.
  {
    const cx = 384;
    const cy = 128;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a);
      const g = ctx.createRadialGradient(40, 0, 4, 55, 0, 70);
      g.addColorStop(0, "rgb(255, 240, 120)");
      g.addColorStop(0.6, "rgb(250, 205, 20)");
      g.addColorStop(1, "rgb(215, 160, 10)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(58, 0, 62, 50, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = "rgb(170, 150, 40)";
    for (let i = 0; i < 30; i++) {
      const a = random() * Math.PI * 2;
      const r = random() * 18;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // Lupine (bottom left): a tapering spike of violet pea flowers, paler at the unopened tip.
  {
    ctx.strokeStyle = "rgb(70, 100, 45)";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(128, 510);
    ctx.lineTo(128, 270);
    ctx.stroke();
    for (let y = 500; y > 266; y -= 7) {
      const t = (500 - y) / 234;
      const reach = 46 * (1 - t * 0.75);
      for (const side of [-1, 1, 0]) {
        const x = 128 + side * reach * (0.55 + random() * 0.4);
        const light = 38 + t * 22 + random() * 8;
        ctx.fillStyle = `hsl(${262 + random() * 16 - t * 10}, ${55 - t * 15}%, ${light}%)`;
        ctx.beginPath();
        ctx.ellipse(x, y, 12 * (1 - t * 0.5), 8 * (1 - t * 0.4), side * 0.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `hsla(0, 0%, 96%, ${0.6 - t * 0.4})`;
        ctx.beginPath();
        ctx.ellipse(x + side * 2, y - 3, 4, 3, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  // Basal leaves (right, middle band): a fan of deeply cut leaves.
  {
    const style: LeafStyle = { hue: [90, 104], sat: [36, 48], light: [22, 32], veins: 3 };
    for (let i = 0; i < 7; i++) {
      const a = -1.3 + (i / 6) * 2.6;
      drawLeaf(ctx, random, 384, 382, a - Math.PI / 2, 92 + random() * 14, 22, OUTLINES.oak, style);
    }
  }
  // Solid stem green (bottom right).
  ctx.fillStyle = "rgb(78, 108, 46)";
  ctx.fillRect(272, 400, 240, 112);
  flowerAtlas = canvasTexture(canvas);
  return flowerAtlas;
}

// ---------- Insects ----------

/** Butterfly wings, one species per row of the atlas; the left half of each row is the upperside. */
export const BUTTERFLIES = ["monarch", "cabbage white", "common blue", "red admiral", "brimstone"] as const;

let butterflyAtlas: THREE.Texture | null = null;

export function butterflyTexture() {
  if (butterflyAtlas) return butterflyAtlas;
  const rows = BUTTERFLIES.length;
  const size = 128;
  const [canvas, ctx] = makeCanvas(size, size * rows);
  const random = mulberry32(808);
  BUTTERFLIES.forEach((species, row) => {
    ctx.save();
    ctx.translate(0, row * size);
    // One right-hand pair of wings: body along the left edge, forewing up and out, hindwing below.
    const fore = new Path2D();
    fore.moveTo(4, 60);
    fore.bezierCurveTo(20, 10, 70, 2, 120, 8);
    fore.bezierCurveTo(118, 30, 100, 56, 70, 66);
    fore.closePath();
    const hind = new Path2D();
    hind.moveTo(4, 64);
    hind.bezierCurveTo(50, 60, 92, 74, 92, 98);
    hind.bezierCurveTo(80, 124, 30, 126, 6, 96);
    hind.closePath();
    const both = (fill: string | CanvasGradient) => {
      ctx.fillStyle = fill;
      ctx.fill(fore);
      ctx.fill(hind);
    };
    const veins = (color: string, width: number) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      for (const [x, y] of [[118, 10], [112, 28], [100, 46], [84, 60], [60, 20], [86, 84], [86, 104], [60, 118], [30, 120]]) {
        ctx.beginPath();
        ctx.moveTo(6, 62);
        ctx.quadraticCurveTo((x + 6) * 0.5, (y + 62) * 0.5 + (y < 62 ? 6 : -6), x, y);
        ctx.stroke();
      }
      ctx.restore();
    };
    const border = (color: string, width: number, dots?: string) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.clip(fore);
      ctx.stroke(fore);
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.clip(hind);
      ctx.stroke(hind);
      ctx.restore();
      if (dots) {
        ctx.fillStyle = dots;
        for (let i = 0; i < 16; i++) {
          const t = i / 15;
          const x = t < 0.5 ? mix(118, 74, t * 2) : mix(90, 20, (t - 0.5) * 2);
          const y = t < 0.5 ? mix(12, 62, t * 2) : mix(96, 118, (t - 0.5) * 2);
          ctx.beginPath();
          ctx.arc(x - 3, y, 1.6, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };
    switch (species) {
      case "monarch":
        both("rgb(232, 118, 26)");
        veins("rgb(20, 16, 14)", 3.2);
        border("rgb(20, 16, 14)", 13, "rgb(250, 250, 240)");
        ctx.fillStyle = "rgb(20, 16, 14)";
        ctx.beginPath();
        ctx.ellipse(110, 14, 10, 8, 0.4, 0, Math.PI * 2);
        ctx.fill();
        break;
      case "cabbage white":
        both("rgb(244, 242, 230)");
        ctx.save();
        ctx.clip(fore);
        ctx.fillStyle = "rgb(60, 58, 56)";
        ctx.beginPath();
        ctx.ellipse(118, 8, 26, 16, 0.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(78, 34, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        ctx.fillStyle = "rgba(120, 120, 110, 0.3)";
        ctx.fillRect(0, 50, 20, 30);
        break;
      case "common blue": {
        const g = ctx.createLinearGradient(0, 0, 120, 60);
        g.addColorStop(0, "rgb(70, 90, 180)");
        g.addColorStop(1, "rgb(120, 150, 235)");
        both(g);
        border("rgb(40, 40, 50)", 3);
        ctx.save();
        ctx.strokeStyle = "rgb(250, 250, 250)";
        ctx.lineWidth = 2;
        ctx.stroke(fore);
        ctx.stroke(hind);
        ctx.restore();
        break;
      }
      case "red admiral":
        both("rgb(26, 22, 20)");
        ctx.save();
        ctx.clip(fore);
        ctx.strokeStyle = "rgb(214, 70, 30)";
        ctx.lineWidth = 12;
        ctx.beginPath();
        ctx.moveTo(40, 12);
        ctx.quadraticCurveTo(70, 40, 92, 60);
        ctx.stroke();
        ctx.fillStyle = "rgb(245, 245, 240)";
        for (const [x, y, r] of [[106, 14, 5], [96, 22, 4], [112, 26, 3], [86, 12, 3]]) {
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        ctx.save();
        ctx.clip(hind);
        ctx.strokeStyle = "rgb(214, 70, 30)";
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.moveTo(90, 92);
        ctx.quadraticCurveTo(70, 120, 24, 116);
        ctx.stroke();
        ctx.restore();
        break;
      case "brimstone":
        both("rgb(228, 232, 120)");
        veins("rgba(170, 180, 80, 0.6)", 1.5);
        ctx.fillStyle = "rgb(230, 130, 40)";
        ctx.beginPath();
        ctx.arc(60, 40, 3.5, 0, Math.PI * 2);
        ctx.arc(54, 92, 3, 0, Math.PI * 2);
        ctx.fill();
        break;
    }
    // A soft dusting of scales.
    for (let i = 0; i < 300; i++) {
      ctx.fillStyle = `rgba(255, 255, 255, ${random() * 0.06})`;
      ctx.fillRect(random() * size, random() * size, 2, 2);
    }
    ctx.restore();
  });
  butterflyAtlas = canvasTexture(canvas);
  return butterflyAtlas;
}

let dragonflyWings: THREE.Texture | null = null;

/** A dragonfly wing: clear membrane with a dense net of dark veins and a dark pterostigma. */
export function dragonflyTexture() {
  if (dragonflyWings) return dragonflyWings;
  const [canvas, ctx] = makeCanvas(256, 64);
  const random = mulberry32(17);
  const wing = new Path2D();
  wing.moveTo(2, 30);
  wing.bezierCurveTo(60, 6, 200, 4, 252, 20);
  wing.bezierCurveTo(250, 40, 200, 58, 2, 36);
  wing.closePath();
  ctx.fillStyle = "rgba(225, 235, 240, 0.22)";
  ctx.fill(wing);
  ctx.save();
  ctx.clip(wing);
  ctx.strokeStyle = "rgba(40, 45, 50, 0.75)";
  ctx.lineWidth = 1;
  for (let y = 8; y < 60; y += 7) {
    ctx.beginPath();
    ctx.moveTo(0, 32);
    ctx.quadraticCurveTo(120, y, 256, y * 0.6 + 8);
    ctx.stroke();
  }
  for (let x = 6; x < 256; x += 5 + random() * 4) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + (random() - 0.5) * 4, 64);
    ctx.stroke();
  }
  ctx.fillStyle = "rgba(30, 25, 20, 0.9)";
  ctx.fillRect(214, 12, 14, 7);
  ctx.restore();
  ctx.strokeStyle = "rgba(30, 30, 30, 0.9)";
  ctx.lineWidth = 2;
  ctx.stroke(wing);
  dragonflyWings = canvasTexture(canvas);
  return dragonflyWings;
}

// ---------- Feathers ----------

export type FeatherKind = "songbird" | "starling" | "hawk" | "vulture" | "gull" | "mallard" | "duckHen" | "heron";

interface FeatherStyle {
  covert: string;
  covertEdge: string;
  flight: string;
  flightEdge: string;
  primary: string;
  bars?: string;
  speculum?: string;
  mirror?: boolean;
  fingers: number;
}

const FEATHER_STYLES: Record<FeatherKind, { upper: FeatherStyle; under: FeatherStyle }> = {
  songbird: {
    upper: { covert: "#7a5a3c", covertEdge: "#c9a77a", flight: "#4a3a2c", flightEdge: "#a88a62", primary: "#3a2e24", bars: "#e6dcc8", fingers: 0 },
    under: { covert: "#cbbba0", covertEdge: "#e0d4bc", flight: "#8a7c6a", flightEdge: "#b0a48e", primary: "#7a6c5c", fingers: 0 },
  },
  starling: {
    upper: { covert: "#1e2222", covertEdge: "#7a6a4a", flight: "#202424", flightEdge: "#8a7a5a", primary: "#1a1c1c", fingers: 0 },
    under: { covert: "#3a3c3a", covertEdge: "#5a5a50", flight: "#505250", flightEdge: "#6a6a60", primary: "#454745", fingers: 0 },
  },
  hawk: {
    // Red-tailed hawk: mottled brown above; pale below with dark barred flight feathers and dark wrist patch.
    upper: { covert: "#5c4128", covertEdge: "#9a7650", flight: "#4e3a28", flightEdge: "#8a6c4c", primary: "#2c2018", bars: "#33241a", fingers: 5 },
    under: { covert: "#e8dcc6", covertEdge: "#d6c4a6", flight: "#d8d0c4", flightEdge: "#3a3028", primary: "#c8c0b4", bars: "#7a6c5c", fingers: 5 },
  },
  vulture: {
    // White-backed vulture: brown coverts above, blackish flight feathers; from below a white band
    // of coverts along the leading edge against the dark flight feathers.
    upper: { covert: "#5e4c3c", covertEdge: "#7e6a56", flight: "#2c241e", flightEdge: "#4a3e34", primary: "#1e1914", fingers: 6 },
    under: { covert: "#e4ded2", covertEdge: "#cfc6b6", flight: "#2e2824", flightEdge: "#423a34", primary: "#221e1a", fingers: 6 },
  },
  gull: {
    // Herring gull: pale grey mantle, white trailing edge, black wingtips with white "mirrors".
    upper: { covert: "#a9b0b6", covertEdge: "#b8bec4", flight: "#a3aab0", flightEdge: "#f4f4f2", primary: "#1c1c1c", mirror: true, fingers: 0 },
    under: { covert: "#f2f2f0", covertEdge: "#e8e8e6", flight: "#dcdedf", flightEdge: "#f4f4f2", primary: "#6a6c6e", mirror: true, fingers: 0 },
  },
  mallard: {
    upper: { covert: "#8a8478", covertEdge: "#a49c8e", flight: "#5a554c", flightEdge: "#f2f0ea", primary: "#6e675c", speculum: "#2a3c9a", fingers: 0 },
    under: { covert: "#e6e2da", covertEdge: "#d8d2c6", flight: "#b8b2a6", flightEdge: "#d8d2c6", primary: "#a8a296", fingers: 0 },
  },
  duckHen: {
    upper: { covert: "#7a5e40", covertEdge: "#c09a6a", flight: "#4e3e2e", flightEdge: "#f2f0ea", primary: "#5a4a3a", speculum: "#2a3c9a", fingers: 0 },
    under: { covert: "#d8ccb8", covertEdge: "#c8bca6", flight: "#a89c88", flightEdge: "#c8bca6", primary: "#988c78", fingers: 0 },
  },
  heron: {
    // Grey heron: blue-grey coverts, black flight feathers.
    upper: { covert: "#8f979e", covertEdge: "#a7aeb4", flight: "#2a2c30", flightEdge: "#3a3c40", primary: "#1c1d20", fingers: 4 },
    under: { covert: "#a2a8ae", covertEdge: "#b4b9be", flight: "#46484c", flightEdge: "#55575c", primary: "#2c2d30", fingers: 4 },
  },
};

/**
 * A wing, upper and under side. u runs from the shoulder (0) to the tip (1); v from the leading
 * edge (1) to the trailing edge (0). Soaring birds get separated primary "fingers".
 */
export function featherTextures(kind: FeatherKind) {
  const make = (style: FeatherStyle) => {
    const W = 256;
    const H = 128;
    const [canvas, ctx] = makeCanvas(W, H);
    const random = mulberry32(kind.length * 97 + (style === FEATHER_STYLES[kind].under ? 1 : 0));
    // Leading edge at the top (v = 1), trailing at the bottom.
    const feather = (x: number, y: number, angle: number, length: number, width: number, fill: string, edge: string, bars?: string) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      const path = new Path2D();
      path.moveTo(0, -width * 0.5);
      path.lineTo(length - width * 0.5, -width * 0.5);
      path.arc(length - width * 0.5, 0, width * 0.5, -Math.PI / 2, Math.PI / 2);
      path.lineTo(0, width * 0.5);
      path.closePath();
      ctx.fillStyle = fill;
      ctx.fill(path);
      ctx.save();
      ctx.clip(path);
      if (bars) {
        ctx.fillStyle = bars;
        for (let b = length * 0.25; b < length; b += width * 0.9) ctx.fillRect(b, -width, width * 0.3, width * 2);
      }
      ctx.fillStyle = edge;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.arc(length - width * 0.5, 0, width * 0.5, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(length - width * 0.9, width * 0.5);
      ctx.lineTo(length - width * 0.9, -width * 0.5);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.25)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(length, 0);
      ctx.stroke();
      ctx.restore();
      ctx.restore();
    };
    // Primaries fan out from the hand (outer 45%); fingered wings separate their tips.
    const hand = W * 0.55;
    const primaries = 10;
    for (let i = primaries - 1; i >= 0; i--) {
      const f = i / (primaries - 1);
      const finger = style.fingers && i >= primaries - style.fingers;
      const angle = mix(1.1, 0.05, f) + (finger ? 0.1 * (i - (primaries - style.fingers)) * 0.15 : 0);
      const length = (W - hand) * (finger ? 1.0 : 0.95) + 14;
      const width = finger ? 11 : 15;
      let fill = style.primary;
      if (style.mirror && i >= primaries - 3) fill = style.primary;
      feather(hand - 10, H * 0.42, -angle + 0.05, length, width, fill, style.primary, style.bars);
      if (style.mirror && i >= primaries - 2) {
        ctx.fillStyle = "#f4f4f2";
        ctx.beginPath();
        ctx.arc(hand - 10 + Math.cos(-angle) * length * 0.88, H * 0.42 + Math.sin(-angle) * length * 0.88, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Secondaries along the trailing edge of the arm.
    for (let x = 4; x < hand; x += 13) {
      const f = x / hand;
      const fill = style.speculum && f > 0.45 && f < 0.85 ? style.speculum : style.flight;
      feather(x, H * 0.36, 1.35 + (random() - 0.5) * 0.06, H * 0.62, 15, fill, style.flightEdge, style.bars);
    }
    // Rows of coverts over the leading edge.
    for (let row = 0; row < 3; row++) {
      const y = H * (0.02 + row * 0.13);
      const len = H * (0.22 + row * 0.08);
      for (let x = row * 5; x < hand + 30 - row * 25; x += 10 - row * 1.5) {
        feather(x, y, 1.25 + (random() - 0.5) * 0.1, len, 11 - row * 2, style.covert, style.covertEdge);
      }
    }
    // Leading edge (the patagium), solid.
    ctx.fillStyle = style.covert;
    ctx.fillRect(0, 0, hand + 10, H * 0.08);
    return canvasTexture(canvas);
  };
  const styles = FEATHER_STYLES[kind];
  return { upper: make(styles.upper), under: make(styles.under) };
}
