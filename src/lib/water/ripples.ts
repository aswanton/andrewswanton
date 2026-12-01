// Dispersive surface ripples from linear water-wave theory.
//
// A pebble, droplet or moving hull disturbs the surface; the disturbance then spreads as the
// sum of many wavelengths, each travelling at its own speed. The dispersion relation for
// capillary-gravity waves is
//
//   ω²(k) = (g·k + (σ/ρ)·k³) · tanh(k·h)
//
// and the axisymmetric response to an initial crater η₀(r) is the Cauchy–Poisson integral
//
//   η(r, t) = ∫ k · Ĥ(k) · J₀(k·r) · cos(ω(k)·t) · e^(−2νk²t) dk
//
// where Ĥ is the Hankel transform of the crater. That's what gives real pebble ripples their
// look: an expanding packet of rings whose spacing changes across the packet, new rings
// appearing at the centre, and a calm disc that opens up inside the slowest group velocity.
//
// Because the profile only depends on (r, t) for a given source size, each kind of source is
// tabulated once (lazily, a few rows per frame) and every individual ripple is just a scaled
// lookup. Ripples are splatted additively into a world-space height texture that the water
// shader differentiates for normals.

import * as THREE from "three";

/** Metres per world unit. A mallard is about 1.1 units long. */
export const UNIT_METRES = 0.5;

const GRAVITY = 9.81;
/** Surface tension over density for clean water, m³/s². */
const SURFACE_TENSION = 7.28e-5;
const POND_DEPTH_METRES = 1.4;

export type RippleKind = "pebble" | "droplet" | "wake";

interface KindSpec {
  /** Peak wavenumber of the source, 1/m. */
  peakK: number;
  /** Log-normal spectral width. */
  spread: number;
  /** How long a ripple of this kind lasts, seconds. */
  maxAge: number;
  /** Effective kinematic viscosity (clean water is 1e-6; pond films damp ripples faster). */
  viscosity: number;
}

const ROWS_PER_SECOND = 30;
const RADIAL_SAMPLES = 384;
const MAX_RIPPLES = 220;
const REFERENCE_AGE = 0.3;

interface KindTable {
  spec: KindSpec;
  rows: number;
  rowStart: number;
  rMaxMetres: number;
  rMaxUnits: number;
  ks: Float32Array;
  weights: Float32Array;
  omegas: Float32Array;
  damping: Float32Array;
  computedRows: number;
  /** Radius (units) beyond which the row is negligible. */
  rowRadius: Float32Array;
  normalisation: number;
  globalPeak: number;
}

interface Ripple {
  x: number;
  z: number;
  kind: KindTable;
  strength: number;
  born: number;
}

// ---------- Bessel J0 ----------
// Numerical Recipes rational/asymptotic approximation, tabulated for speed.
function besselJ0(x: number) {
  const ax = Math.abs(x);
  if (ax < 8) {
    const y = x * x;
    const a = 57568490574.0 + y * (-13362590354.0 + y * (651619640.7 + y * (-11214424.18 + y * (77392.33017 + y * -184.9052456))));
    const b = 57568490411.0 + y * (1029532985.0 + y * (9494680.718 + y * (59272.64853 + y * (267.8532712 + y))));
    return a / b;
  }
  const z = 8 / ax;
  const y = z * z;
  const xx = ax - 0.785398164;
  const p = 1.0 + y * (-0.1098628627e-2 + y * (0.2734510407e-4 + y * (-0.2073370639e-5 + y * 0.2093887211e-6)));
  const q = -0.1562499995e-1 + y * (0.1430488765e-3 + y * (-0.6911147651e-5 + y * (0.7621095161e-6 - y * 0.934935152e-7)));
  return Math.sqrt(0.636619772 / ax) * (Math.cos(xx) * p - z * Math.sin(xx) * q);
}

const J0_STEP = 0.01;
let j0Table: Float32Array | null = null;
function ensureJ0Table(maxX: number) {
  const needed = Math.ceil(maxX / J0_STEP) + 2;
  if (j0Table && j0Table.length >= needed) return j0Table;
  const table = new Float32Array(needed);
  for (let i = 0; i < needed; i++) table[i] = besselJ0(i * J0_STEP);
  j0Table = table;
  return table;
}

export function dispersionOmega(k: number) {
  return Math.sqrt((GRAVITY * k + SURFACE_TENSION * k * k * k) * Math.tanh(k * POND_DEPTH_METRES));
}

function groupVelocity(k: number) {
  const dk = k * 1e-3;
  return (dispersionOmega(k + dk) - dispersionOmega(k - dk)) / (2 * dk);
}

export interface RippleFieldOptions {
  renderer: THREE.WebGLRenderer;
  /** World-space rectangle the height texture covers. */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** Height texture resolution along its longer side. */
  resolution: number;
}

export interface RippleField {
  /** World-space height texture (R channel, world units). */
  texture: THREE.Texture;
  /** minX, minZ, 1/width, 1/depth. */
  boundsUniform: THREE.Vector4;
  /** 1/width, 1/height in texels. */
  texelUniform: THREE.Vector2;
  /** World units per texel along x and z. */
  texelWorld: THREE.Vector2;
  add(x: number, z: number, kind: RippleKind, strength: number): void;
  heightAt(x: number, z: number): number;
  update(elapsed: number): void;
  render(): void;
  dispose(): void;
}

export function createRippleField({ renderer, bounds, resolution }: RippleFieldOptions): RippleField {
  const width = bounds.maxX - bounds.minX;
  const depth = bounds.maxZ - bounds.minZ;
  const aspect = width / depth;
  const textureWidth = aspect >= 1 ? resolution : Math.round(resolution * aspect);
  const textureHeight = aspect >= 1 ? Math.round(resolution / aspect) : resolution;
  const texelMetres = Math.max(width / textureWidth, depth / textureHeight) * UNIT_METRES;
  // Highest wavenumber the height texture can carry without aliasing (with some headroom).
  const kCap = (Math.PI / texelMetres) * 0.78;

  const specs: Record<RippleKind, KindSpec> = {
    // A thrown pebble: crater a few centimetres across, ~5 cm dominant wavelength.
    pebble: { peakK: Math.min(125, kCap * 0.55), spread: 0.36, maxAge: 6.5, viscosity: 1.1e-5 },
    // Falling droplets and insects: short, mostly capillary ripples.
    droplet: { peakK: Math.min(250, kCap * 0.8), spread: 0.3, maxAge: 3, viscosity: 1.6e-5 },
    // Hulls and paddling feet: longer gravity waves. A train of these forms a Kelvin wake.
    wake: { peakK: 30, spread: 0.34, maxAge: 4.5, viscosity: 6e-6 },
  };

  const tables = {} as Record<RippleKind, KindTable>;
  let rowCursor = 0;
  let maxJ0Argument = 0;
  for (const kind of Object.keys(specs) as RippleKind[]) {
    const spec = specs[kind];
    const spreadRange = 3.6 * spec.spread;
    const kLow = spec.peakK * Math.exp(-spreadRange);
    const kHigh = Math.min(spec.peakK * Math.exp(spreadRange), kCap);
    let fastest = 0;
    for (let i = 0; i <= 64; i++) {
      const k = kLow + ((kHigh - kLow) * i) / 64;
      fastest = Math.max(fastest, groupVelocity(k));
    }
    const rMaxMetres = fastest * spec.maxAge + (4 * Math.PI) / spec.peakK;
    // Wavenumber spacing small enough that the integral's spurious recurrence lies outside rMax.
    const dk = (2 * Math.PI) / (1.3 * rMaxMetres);
    const count = Math.max(16, Math.ceil((kHigh - kLow) / dk));
    const ks = new Float32Array(count);
    const weights = new Float32Array(count);
    const omegas = new Float32Array(count);
    const damping = new Float32Array(count);
    const step = (kHigh - kLow) / count;
    for (let i = 0; i < count; i++) {
      const k = kLow + (i + 0.5) * step;
      const logRatio = Math.log(k / spec.peakK) / spec.spread;
      ks[i] = k;
      // Negative: the impact starts as a crater (with the rim implied by the band limit).
      weights[i] = -k * Math.exp(-0.5 * logRatio * logRatio) * step;
      omegas[i] = dispersionOmega(k);
      damping[i] = 2 * spec.viscosity * k * k;
    }
    const rows = Math.ceil(spec.maxAge * ROWS_PER_SECOND) + 1;
    tables[kind] = {
      spec,
      rows,
      rowStart: rowCursor,
      rMaxMetres,
      rMaxUnits: rMaxMetres / UNIT_METRES,
      ks,
      weights,
      omegas,
      damping,
      computedRows: 0,
      rowRadius: new Float32Array(rows),
      normalisation: 0,
      globalPeak: 0,
    };
    rowCursor += rows;
    maxJ0Argument = Math.max(maxJ0Argument, kHigh * rMaxMetres);
  }
  const totalRows = rowCursor;
  const j0 = ensureJ0Table(maxJ0Argument);

  const profile = new Float32Array(RADIAL_SAMPLES * totalRows);
  const profileHalf = new Uint16Array(RADIAL_SAMPLES * totalRows);
  const profileTexture = new THREE.DataTexture(
    profileHalf,
    RADIAL_SAMPLES,
    totalRows,
    THREE.RedFormat,
    THREE.HalfFloatType,
  );
  profileTexture.minFilter = THREE.LinearFilter;
  profileTexture.magFilter = THREE.LinearFilter;
  profileTexture.wrapS = THREE.ClampToEdgeWrapping;
  profileTexture.wrapT = THREE.ClampToEdgeWrapping;
  profileTexture.needsUpdate = true;
  let profileDirty = false;

  const coefficients = new Float32Array(Math.max(...Object.values(tables).map((table) => table.ks.length)));
  function evaluateRow(table: KindTable, row: number, target: Float32Array, offset: number) {
    const t = row / ROWS_PER_SECOND;
    const { ks, weights, omegas, damping } = table;
    const count = ks.length;
    for (let i = 0; i < count; i++) {
      coefficients[i] = weights[i] * Math.cos(omegas[i] * t) * Math.exp(-damping[i] * t);
    }
    const lastSample = RADIAL_SAMPLES - 1;
    for (let sample = 0; sample < RADIAL_SAMPLES; sample++) {
      const r = (sample / lastSample) * table.rMaxMetres;
      let sum = 0;
      for (let i = 0; i < count; i++) {
        const x = (ks[i] * r) / J0_STEP;
        const index = x | 0;
        const fraction = x - index;
        sum += coefficients[i] * (j0[index] + (j0[index + 1] - j0[index]) * fraction);
      }
      target[offset + sample] = sum;
    }
  }

  // Normalise each kind so that strength 1 means a peak surface slope of 1 at REFERENCE_AGE.
  const scratch = new Float32Array(RADIAL_SAMPLES);
  for (const table of Object.values(tables)) {
    evaluateRow(table, Math.round(REFERENCE_AGE * ROWS_PER_SECOND), scratch, 0);
    const dr = table.rMaxMetres / (RADIAL_SAMPLES - 1);
    let maxSlope = 1e-9;
    for (let i = 1; i < RADIAL_SAMPLES - 1; i++) {
      maxSlope = Math.max(maxSlope, Math.abs(scratch[i + 1] - scratch[i - 1]) / (2 * dr));
    }
    // Profile values are stored in world units (metres / UNIT_METRES).
    table.normalisation = 1 / maxSlope / UNIT_METRES;
    let peak = 0;
    for (let i = 0; i < RADIAL_SAMPLES; i++) peak = Math.max(peak, Math.abs(scratch[i] * table.normalisation));
    table.globalPeak = peak;
  }

  function computeRow(table: KindTable) {
    const row = table.computedRows;
    if (row >= table.rows) return;
    const offset = (table.rowStart + row) * RADIAL_SAMPLES;
    evaluateRow(table, row, profile, offset);
    // Fade the last fifth of the lifetime so ripples never pop out.
    const age = row / ROWS_PER_SECOND;
    const fade = 1 - THREE.MathUtils.smoothstep(age, table.spec.maxAge * 0.75, table.spec.maxAge);
    const scale = table.normalisation * fade;
    const threshold = table.globalPeak * 0.012;
    let radiusSample = 0;
    for (let i = 0; i < RADIAL_SAMPLES; i++) {
      const value = profile[offset + i] * scale;
      profile[offset + i] = value;
      profileHalf[offset + i] = THREE.DataUtils.toHalfFloat(value);
      if (Math.abs(value) > threshold) radiusSample = i;
    }
    table.rowRadius[row] = Math.min(((radiusSample + 2) / (RADIAL_SAMPLES - 1)) * table.rMaxUnits, table.rMaxUnits);
    table.computedRows++;
    profileDirty = true;
  }

  function ensureRows(table: KindTable, row: number) {
    while (table.computedRows <= Math.min(row, table.rows - 1)) computeRow(table);
  }

  // ---------- Splatting into the world-space height texture ----------
  const target = new THREE.WebGLRenderTarget(textureWidth, textureHeight, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    depthBuffer: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  });

  const quad = new THREE.PlaneGeometry(2, 2);
  const splatGeometry = new THREE.InstancedBufferGeometry();
  splatGeometry.index = quad.index;
  splatGeometry.setAttribute("position", quad.getAttribute("position"));
  const centers = new THREE.InstancedBufferAttribute(new Float32Array(MAX_RIPPLES * 2), 2);
  const shapes = new THREE.InstancedBufferAttribute(new Float32Array(MAX_RIPPLES * 4), 4);
  centers.setUsage(THREE.DynamicDrawUsage);
  shapes.setUsage(THREE.DynamicDrawUsage);
  splatGeometry.setAttribute("aCenter", centers);
  splatGeometry.setAttribute("aShape", shapes);
  splatGeometry.instanceCount = 0;

  const boundsUniform = new THREE.Vector4(bounds.minX, bounds.minZ, 1 / width, 1 / depth);
  const splatMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tProfile: { value: profileTexture },
      uBounds: { value: boundsUniform },
      uRows: { value: totalRows },
    },
    vertexShader: /* glsl */ `
      attribute vec2 aCenter;
      // radius (units), 1/rMax (units), row (absolute, fractional), strength
      attribute vec4 aShape;
      uniform vec4 uBounds;
      varying vec2 vLocal;
      varying vec4 vShape;
      void main() {
        vLocal = position.xy * aShape.x;
        vShape = aShape;
        vec2 world = aCenter + vLocal;
        vec2 uv = (world - uBounds.xy) * uBounds.zw;
        gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tProfile;
      uniform float uRows;
      varying vec2 vLocal;
      varying vec4 vShape;
      void main() {
        float r = length(vLocal);
        if (r > vShape.x) discard;
        float u = r * vShape.y;
        float h = texture2D(tProfile, vec2(u * ${(RADIAL_SAMPLES - 1).toFixed(1)} / ${RADIAL_SAMPLES.toFixed(1)} + ${(0.5 / RADIAL_SAMPLES).toFixed(6)}, (vShape.z + 0.5) / uRows)).r;
        gl_FragColor = vec4(h * vShape.w, 0.0, 0.0, 1.0);
      }
    `,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    depthTest: false,
    depthWrite: false,
  });
  const splatMesh = new THREE.Mesh(splatGeometry, splatMaterial);
  splatMesh.frustumCulled = false;
  const splatScene = new THREE.Scene();
  splatScene.add(splatMesh);
  const splatCamera = new THREE.Camera();

  const ripples: Ripple[] = [];
  let now = 0;
  const kindOrder: KindTable[] = [tables.pebble, tables.droplet, tables.wake];

  function add(x: number, z: number, kind: RippleKind, strength: number) {
    if (!(strength > 0)) return;
    if (ripples.length >= MAX_RIPPLES) {
      // Out of slots: the oldest ripple has the least left to show.
      ripples.shift();
    }
    ripples.push({ x, z, kind: tables[kind], strength, born: now });
  }

  function sampleProfile(table: KindTable, age: number, rUnits: number) {
    const rowFloat = Math.min(age * ROWS_PER_SECOND, table.rows - 1);
    const row0 = Math.floor(rowFloat);
    const row1 = Math.min(row0 + 1, table.rows - 1);
    if (table.computedRows <= row1) ensureRows(table, row1);
    const rowMix = rowFloat - row0;
    const s = (rUnits / table.rMaxUnits) * (RADIAL_SAMPLES - 1);
    if (s >= RADIAL_SAMPLES - 1) return 0;
    const i = Math.floor(s);
    const f = s - i;
    const base0 = (table.rowStart + row0) * RADIAL_SAMPLES + i;
    const base1 = (table.rowStart + row1) * RADIAL_SAMPLES + i;
    const a = profile[base0] + (profile[base0 + 1] - profile[base0]) * f;
    const b = profile[base1] + (profile[base1 + 1] - profile[base1]) * f;
    return a + (b - a) * rowMix;
  }

  function heightAt(x: number, z: number) {
    let height = 0;
    for (const ripple of ripples) {
      const age = now - ripple.born;
      const r = Math.hypot(x - ripple.x, z - ripple.z);
      const row = Math.min(Math.floor(age * ROWS_PER_SECOND), ripple.kind.rows - 1);
      if (ripple.kind.computedRows > row && r > ripple.kind.rowRadius[row]) continue;
      height += sampleProfile(ripple.kind, age, r) * ripple.strength;
    }
    return height;
  }

  function update(elapsed: number) {
    now = elapsed;
    for (let i = ripples.length - 1; i >= 0; i--) {
      if (now - ripples[i].born >= ripples[i].kind.spec.maxAge) ripples.splice(i, 1);
    }
    // Make sure every live ripple has the rows it needs (plus one for interpolation)...
    for (const ripple of ripples) {
      ensureRows(ripple.kind, Math.floor((now - ripple.born) * ROWS_PER_SECOND) + 1);
    }
    // ...and spend a little idle time filling tables ahead, pebbles first.
    const budgetEnd = performance.now() + 1.5;
    for (const table of kindOrder) {
      while (table.computedRows < table.rows && performance.now() < budgetEnd) computeRow(table);
    }
  }

  function render() {
    if (profileDirty) {
      profileTexture.needsUpdate = true;
      profileDirty = false;
    }
    let count = 0;
    for (const ripple of ripples) {
      const age = now - ripple.born;
      const table = ripple.kind;
      const rowFloat = Math.min(age * ROWS_PER_SECOND, table.rows - 1);
      const row = Math.min(Math.ceil(rowFloat), table.rows - 1);
      const radius = Math.max(table.rowRadius[row], table.rowRadius[Math.floor(rowFloat)]);
      if (radius <= 0) continue;
      centers.setXY(count, ripple.x, ripple.z);
      shapes.setXYZW(count, radius, 1 / table.rMaxUnits, table.rowStart + rowFloat, ripple.strength);
      count++;
    }
    centers.needsUpdate = true;
    shapes.needsUpdate = true;
    splatGeometry.instanceCount = count;

    const previousTarget = renderer.getRenderTarget();
    const previousClear = renderer.getClearColor(new THREE.Color());
    const previousAlpha = renderer.getClearAlpha();
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    if (count > 0) renderer.render(splatScene, splatCamera);
    renderer.setRenderTarget(previousTarget);
    renderer.setClearColor(previousClear, previousAlpha);
  }

  return {
    texture: target.texture,
    boundsUniform,
    texelUniform: new THREE.Vector2(1 / textureWidth, 1 / textureHeight),
    texelWorld: new THREE.Vector2(width / textureWidth, depth / textureHeight),
    add,
    heightAt,
    update,
    render,
    dispose() {
      target.dispose();
      profileTexture.dispose();
      quad.dispose();
      splatGeometry.dispose();
      splatMaterial.dispose();
    },
  };
}
