// Seeded noise for the world generator. Pure functions, no three.js, so the same code runs
// on the main thread and in the chunk worker and both agree on every height.

/** Small fast seeded PRNG (mulberry32). Returns floats in [0, 1). */
export function mulberry32(seed: number) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer hash of a lattice point, in [0, 1). */
export function hash2(x: number, z: number, seed: number) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;
const GRAD_X = new Float64Array([1, -1, 1, -1, 1, -1, 0, 0, 0.7071, -0.7071, 0.7071, -0.7071]);
const GRAD_Z = new Float64Array([0, 0, 1, 1, -1, -1, 1, -1, 0.7071, 0.7071, -0.7071, -0.7071]);

export type Noise2 = (x: number, z: number) => number;

/** 2D simplex noise in roughly [-1, 1], seeded through its permutation table. */
export function simplex2(seed: number): Noise2 {
  const random = mulberry32(seed);
  const perm = new Uint8Array(512);
  const permMod12 = new Uint8Array(512);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const t = p[i];
    p[i] = p[j];
    p[j] = t;
  }
  for (let i = 0; i < 512; i++) {
    perm[i] = p[i & 255];
    permMod12[i] = perm[i] % 12;
  }

  return (xin: number, zin: number) => {
    const s = (xin + zin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(zin + s);
    const t = (i + j) * G2;
    const x0 = xin - (i - t);
    const z0 = zin - (j - t);
    const i1 = x0 > z0 ? 1 : 0;
    const j1 = 1 - i1;
    const x1 = x0 - i1 + G2;
    const z1 = z0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const z2 = z0 - 1 + 2 * G2;
    const ii = i & 255;
    const jj = j & 255;
    let n = 0;
    let t0 = 0.5 - x0 * x0 - z0 * z0;
    if (t0 > 0) {
      const g = permMod12[ii + perm[jj]];
      t0 *= t0;
      n += t0 * t0 * (GRAD_X[g] * x0 + GRAD_Z[g] * z0);
    }
    let t1 = 0.5 - x1 * x1 - z1 * z1;
    if (t1 > 0) {
      const g = permMod12[ii + i1 + perm[jj + j1]];
      t1 *= t1;
      n += t1 * t1 * (GRAD_X[g] * x1 + GRAD_Z[g] * z1);
    }
    let t2 = 0.5 - x2 * x2 - z2 * z2;
    if (t2 > 0) {
      const g = permMod12[ii + 1 + perm[jj + 1]];
      t2 *= t2;
      n += t2 * t2 * (GRAD_X[g] * x2 + GRAD_Z[g] * z2);
    }
    return 70 * n;
  };
}

/** Fractal sum of octaves, normalised to roughly [-1, 1]. */
export function fbm(noise: Noise2, x: number, z: number, octaves: number, lacunarity = 2, gain = 0.5) {
  let sum = 0;
  let amplitude = 1;
  let norm = 0;
  let frequency = 1;
  for (let octave = 0; octave < octaves; octave++) {
    // Rotate each octave a little so the lattice never lines up.
    const rx = x * frequency + octave * 17.3;
    const rz = z * frequency - octave * 9.1;
    sum += noise(rx * 0.8 - rz * 0.6, rx * 0.6 + rz * 0.8) * amplitude;
    norm += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }
  return sum / norm;
}

/** Ridged multifractal in [0, 1]: sharp crests, the shape of mountain ranges. */
export function ridged(noise: Noise2, x: number, z: number, octaves: number) {
  let sum = 0;
  let amplitude = 0.5;
  let frequency = 1;
  let weight = 1;
  let norm = 0;
  for (let octave = 0; octave < octaves; octave++) {
    let n = 1 - Math.abs(noise(x * frequency + octave * 31.7, z * frequency - octave * 12.9));
    n *= n;
    n *= weight;
    weight = Math.min(1, Math.max(0, n * 2));
    sum += n * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return sum / norm;
}

export function smoothstep(edge0: number, edge1: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function clamp(x: number, min: number, max: number) {
  return x < min ? min : x > max ? max : x;
}

export function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

/** Polynomial smooth minimum: like Math.min, but blends over a width k. */
export function smin(a: number, b: number, k: number) {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return lerp(b, a, h) - k * h * (1 - h);
}
