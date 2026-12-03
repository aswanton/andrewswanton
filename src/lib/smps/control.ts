// Compensators: their frequency response, a time-domain version for the simulator, the
// k-factor design method, and the op-amp component values that would realise them.

import { cabs, carg, cmul, cdiv, cx, type Complex } from "./linalg";

export type CompType = "I" | "II" | "III";

export interface Compensator {
  type: CompType;
  /** Integrator unity-gain frequency (Hz) of the ωI/s term. */
  fi: number;
  fz1: number;
  fp1: number;
  fz2: number;
  fp2: number;
}

/** Gc(jω) = (ωI / s)·(1 + s/ωz1)(1 + s/ωz2) / ((1 + s/ωp1)(1 + s/ωp2)), sections by type. */
export function compResponse(c: Compensator, f: number): Complex {
  const s = cx(0, f);
  let g = cdiv(cx(c.fi), s);
  const lead = (fz: number, fp: number) => {
    g = cmul(g, cdiv(cx(1, f / fz), cx(1, f / fp)));
  };
  if (c.type === "II" || c.type === "III") lead(c.fz1, c.fp1);
  if (c.type === "III") lead(c.fz2, c.fp2);
  return g;
}

/** The compensator as a little state machine, stepped alongside the circuit. */
export class CompensatorSim {
  private w1 = 0;
  private w2 = 0;
  y = 0;
  constructor(
    private c: Compensator,
    public lo: number,
    public hi: number,
  ) {}
  preset(y: number) {
    this.y = Math.min(this.hi, Math.max(this.lo, y));
    this.w1 = 0;
    this.w2 = 0;
  }
  /** Advance by h with error e (reference minus measurement); returns the output. */
  step(e: number, h: number) {
    const c = this.c;
    let x = e;
    const section = (input: number, fz: number, fp: number, which: 1 | 2) => {
      const wp = 2 * Math.PI * fp;
      const k = fp / fz;
      const a = 1 - Math.exp(-wp * h);
      if (which === 1) {
        this.w1 += (input - this.w1) * a;
        return k * input + (1 - k) * this.w1;
      }
      this.w2 += (input - this.w2) * a;
      return k * input + (1 - k) * this.w2;
    };
    if (c.type === "II" || c.type === "III") x = section(x, c.fz1, c.fp1, 1);
    if (c.type === "III") x = section(x, c.fz2, c.fp2, 2);
    // The integrator holds the output; it stops winding up at the rails.
    this.y += 2 * Math.PI * c.fi * x * h;
    if (this.y > this.hi) this.y = this.hi;
    if (this.y < this.lo) this.y = this.lo;
    return this.y;
  }
}

export interface FreqResponse {
  f: Float64Array;
  re: Float64Array;
  im: Float64Array;
  /** Index of the first point measured rather than extrapolated, and last measured. */
  valid?: [number, number];
}

export function logSpace(f0: number, f1: number, n: number) {
  const out = new Float64Array(n);
  const a = Math.log10(f0);
  const b = Math.log10(f1);
  for (let i = 0; i < n; i++) out[i] = 10 ** (a + ((b - a) * i) / (n - 1));
  return out;
}

/** Phase in degrees, unwrapped along the sweep, anchored so the first point lies in (−270, 90]. */
export function unwrapPhase(re: ArrayLike<number>, im: ArrayLike<number>): Float64Array {
  const n = re.length;
  const out = new Float64Array(n);
  let prev = 0;
  let offset = 0;
  for (let i = 0; i < n; i++) {
    let p = (Math.atan2(im[i], re[i]) * 180) / Math.PI;
    if (i === 0) {
      if (p > 90) p -= 360;
      out[0] = p;
      prev = p;
      continue;
    }
    p += offset;
    while (p - prev > 180) {
      p -= 360;
      offset -= 360;
    }
    while (p - prev < -180) {
      p += 360;
      offset += 360;
    }
    out[i] = p;
    prev = p;
  }
  return out;
}

/** Interpolate a complex response at frequency f (log-frequency, linear in re/im). */
export function sampleResponse(r: FreqResponse, f: number): Complex {
  const { f: fs } = r;
  if (f <= fs[0]) return cx(r.re[0], r.im[0]);
  const n = fs.length;
  if (f >= fs[n - 1]) return cx(r.re[n - 1], r.im[n - 1]);
  let i = 1;
  while (fs[i] < f) i++;
  const t = (Math.log(f) - Math.log(fs[i - 1])) / (Math.log(fs[i]) - Math.log(fs[i - 1]));
  // Interpolate magnitude (log) and phase separately so steep resonances stay sensible.
  const m0 = Math.hypot(r.re[i - 1], r.im[i - 1]);
  const m1 = Math.hypot(r.re[i], r.im[i]);
  const p0 = Math.atan2(r.im[i - 1], r.re[i - 1]);
  let p1 = Math.atan2(r.im[i], r.re[i]);
  while (p1 - p0 > Math.PI) p1 -= 2 * Math.PI;
  while (p1 - p0 < -Math.PI) p1 += 2 * Math.PI;
  const m = Math.exp(Math.log(m0 || 1e-30) * (1 - t) + Math.log(m1 || 1e-30) * t);
  const p = p0 * (1 - t) + p1 * t;
  return cx(m * Math.cos(p), m * Math.sin(p));
}

export interface Margins {
  fc: number | null;
  pm: number | null;
  fg: number | null;
  gm: number | null;
}

/** Crossover (the highest |T| = 1 crossing), phase margin, and gain margin. */
export function margins(f: ArrayLike<number>, mag: ArrayLike<number>, phase: ArrayLike<number>): Margins {
  let fc: number | null = null;
  let pm: number | null = null;
  for (let i = f.length - 1; i > 0; i--) {
    const a = mag[i - 1];
    const b = mag[i];
    if (!(Number.isFinite(a) && Number.isFinite(b))) continue;
    if ((a >= 1 && b < 1) || (a < 1 && b >= 1)) {
      const t = Math.log(a) / (Math.log(a) - Math.log(b));
      fc = Math.exp(Math.log(f[i - 1]) + t * (Math.log(f[i]) - Math.log(f[i - 1])));
      const ph = phase[i - 1] + t * (phase[i] - phase[i - 1]);
      // Phase margin relative to the nearest −180° (multiple of 360° away).
      let p = ph + 180;
      while (p > 180) p -= 360;
      while (p <= -180) p += 360;
      pm = p;
      break;
    }
  }
  let fg: number | null = null;
  let gm: number | null = null;
  for (let i = 1; i < f.length; i++) {
    const a = phase[i - 1];
    const b = phase[i];
    if (!(Number.isFinite(a) && Number.isFinite(b))) continue;
    // First crossing of −180° (or −540°…) after the crossover.
    const k = Math.floor((a + 180) / 360);
    const level = -180 + 360 * k;
    if ((a - level) * (b - level) < 0 && (fc === null || f[i] > fc * 0.999)) {
      const t = (a - level) / (a - b);
      fg = Math.exp(Math.log(f[i - 1]) + t * (Math.log(f[i]) - Math.log(f[i - 1])));
      const m = Math.exp(Math.log(mag[i - 1]) + t * (Math.log(mag[i]) - Math.log(mag[i - 1])));
      gm = -20 * Math.log10(m);
      break;
    }
  }
  return { fc, pm, fg, gm };
}

/**
 * Venable's k-factor: place the compensator's zeros and poles symmetrically about the target
 * crossover so it supplies just enough phase boost for the wanted margin, then set the gain
 * so the loop crosses 0 dB there.
 */
export function kFactor(plant: FreqResponse, type: CompType, fc: number, pmTarget: number): Compensator {
  const p = sampleResponse(plant, fc);
  // Unwrapped plant phase at fc.
  const ph = unwrapPhase(plant.re, plant.im);
  let idx = 0;
  while (idx < plant.f.length - 1 && plant.f[idx] < fc) idx++;
  let phase = ph[idx];
  // Use the interpolated phase, nudged to the unwrapped branch.
  const raw = (carg(p) * 180) / Math.PI;
  phase = raw + 360 * Math.round((phase - raw) / 360);
  const boost = pmTarget - 90 - phase;
  const c: Compensator = { type, fi: 1, fz1: fc, fp1: fc, fz2: fc, fp2: fc };
  if (type === "II") {
    const b = Math.min(85, Math.max(5, boost));
    const k = Math.tan(((b / 2 + 45) * Math.PI) / 180);
    c.fz1 = fc / k;
    c.fp1 = fc * k;
    c.fz2 = c.fz1 * 0.5;
    c.fp2 = c.fp1 * 2;
  } else if (type === "III") {
    const b = Math.min(170, Math.max(5, boost));
    const k = Math.tan(((b / 4 + 45) * Math.PI) / 180) ** 2;
    c.fz1 = c.fz2 = fc / Math.sqrt(k);
    c.fp1 = c.fp2 = fc * Math.sqrt(k);
  } else {
    c.fz1 = fc / 10;
    c.fp1 = fc * 10;
    c.fz2 = fc / 10;
    c.fp2 = fc * 10;
  }
  const g = compResponse({ ...c, fi: 1 }, fc);
  c.fi = 1 / Math.max(1e-30, cabs(g) * cabs(p));
  return c;
}

export interface Network {
  R1: number;
  R2?: number;
  R3?: number;
  C1?: number;
  C2?: number;
  C3?: number;
}

/** Component values for the classic inverting op-amp Type I/II/III networks, given R1. */
export function opAmpNetwork(c: Compensator, R1 = 10e3): Network {
  const wi = 2 * Math.PI * c.fi;
  const Csum = 1 / (R1 * wi);
  if (c.type === "I") return { R1, C1: Csum };
  const wz1 = 2 * Math.PI * c.fz1;
  const wp1 = 2 * Math.PI * c.fp1;
  const C2 = (Csum * wz1) / wp1;
  const C1 = Csum - C2;
  const R2 = 1 / (wz1 * C1);
  if (c.type === "II") return { R1, R2, C1, C2 };
  const wz2 = 2 * Math.PI * c.fz2;
  const wp2 = 2 * Math.PI * c.fp2;
  const R3 = R1 / Math.max(1e-6, wp2 / wz2 - 1);
  const C3 = 1 / (wp2 * R3);
  return { R1, R2, R3, C1, C2, C3 };
}

/** Second-order sampling gain of peak current mode (Ridley): He(s) = 1 + s/(ωn Qz) + s²/ωn². */
export function samplingGain(f: number, fs: number): Complex {
  const wn = Math.PI * fs;
  const Qz = -2 / Math.PI;
  const w = 2 * Math.PI * f;
  return cx(1 - (w * w) / (wn * wn), w / (wn * Qz));
}
