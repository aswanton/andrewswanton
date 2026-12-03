// Small-signal plants. PWM converters use state-space averaging, extracted numerically from the
// same netlist the simulator runs: the state equations for the switch-on and switch-off circuits,
// averaged by duty and linearised about the operating point. The PFC loops use the standard
// analytic models.

import { samplingGain, type FreqResponse } from "./control";
import { cabs, cadd, cdiv, cmul, cx, solveShifted, type Complex } from "./linalg";
import { stateSpace, steadyState } from "./solver";
import type { P, Topology } from "./topologies";

export const VREF = 1.25;
export const vref = (vout: number) => Math.min(VREF, vout * 0.8);

export interface PwmOperatingPoint {
  ok: boolean;
  duty: number;
  /** Steady control voltage for the chosen mode (ramp or peak current). */
  vc: number;
  /** Averaged states by element name: capacitor voltages, inductor currents. */
  initial: Record<string, number>;
  /** Peak current mode slopes (V/s at the comparator). */
  sn: number;
  sf: number;
  /** Highest output the averaged model reaches at maximum duty. */
  vmax: number;
}

export interface PwmModel {
  op: PwmOperatingPoint;
  /** Loop plant (from compensator output to compensator input), excluding the compensator. */
  plant(f: Float64Array): FreqResponse;
  /** Duty-to-output Gvd, for reference. */
  gvd(f: Float64Array): FreqResponse;
}

export function pwmModel(t: Topology, p: P): PwmModel {
  const spec = t.pwm!;
  const net = t.build(p, true);
  const [i1, i2] = spec.intervals(p);
  const outs = ["v:out", `i:${spec.sense}`];
  const s1 = stateSpace(net, { ...i1.gates, LOAD: true }, i1.diodes, outs);
  const s2 = stateSpace(net, { ...i2.gates, LOAD: true }, i2.diodes, outs);
  const n = s1.n;
  const mix = (a: Float64Array, b: Float64Array, d: number) => a.map((v, i) => d * v + (1 - d) * b[i]);
  const evalAt = (d: number) => {
    const A = mix(s1.A, s2.A, d);
    const b = mix(s1.b, s2.b, d);
    const X = steadyState(A, b, n);
    const C = mix(s1.C, s2.C, d);
    const e = mix(s1.e, s2.e, d);
    let y = e[0];
    for (let j = 0; j < n; j++) y += C[j] * X[j];
    return { A, b, X, C, e, y };
  };
  // Find the duty that gives the wanted output (the output rises with duty in every converter here).
  let lo = 0.001;
  let hi = spec.dmax;
  const vmax = evalAt(hi).y;
  let ok = vmax >= p.vout && evalAt(lo).y <= p.vout;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (evalAt(mid).y < p.vout) lo = mid;
    else hi = mid;
  }
  const D = ok ? (lo + hi) / 2 : vmax < p.vout ? spec.dmax : 0.001;
  const m = evalAt(D);
  const { A, X } = m;
  // Duty perturbation input: Bd = (A1 − A2) X + (b1 − b2); direct term in the output too.
  const Bd = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = s1.b[i] - s2.b[i];
    for (let j = 0; j < n; j++) s += (s1.A[i * n + j] - s2.A[i * n + j]) * X[j];
    Bd[i] = s;
  }
  const row = (C: Float64Array, r: number) => C.subarray(r * n, (r + 1) * n);
  const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  };
  let Dd = s1.e[0] - s2.e[0];
  for (let j = 0; j < n; j++) Dd += (s1.C[j] - s2.C[j]) * X[j];
  const Cv = row(m.C, 0);
  const Cs = row(s1.C, 1);
  // Sensed-current slopes during the on and off intervals.
  const slope = (S: typeof s1) => {
    const dx = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = S.b[i];
      for (let j = 0; j < n; j++) s += S.A[i * n + j] * X[j];
      dx[i] = s;
    }
    return dot(Cs, dx);
  };
  const Ts = 1 / p.fs;
  const ri = p.ri ?? 0.1;
  const sn = ri * slope(s1);
  const sf = -ri * slope(s2);
  const se = (p.se ?? 0.5) * Math.max(0, sf);
  const iAvgOn = dot(Cs, X) + s1.e[1];
  const ipk = iAvgOn + 0.5 * (sn / ri) * D * Ts;
  const vc = p.mode === 1 ? ri * ipk + se * D * Ts : D * p.vramp;
  const initial: Record<string, number> = {};
  s1.states.forEach((name, k) => (initial[name] = X[k]));

  const H = vref(p.vout) / p.vout;
  const gvdAt = (f: number): { gvd: Complex; gid: Complex } => {
    const [xr, xi] = solveShifted(A, n, 2 * Math.PI * f, Bd);
    let vr = Dd;
    let vi = 0;
    let ir = 0;
    let ii = 0;
    for (let j = 0; j < n; j++) {
      vr += Cv[j] * xr[j];
      vi += Cv[j] * xi[j];
      ir += Cs[j] * xr[j];
      ii += Cs[j] * xi[j];
    }
    return { gvd: cx(vr, vi), gid: cx(ir, ii) };
  };
  const response = (f: Float64Array, fn: (f: number) => Complex): FreqResponse => {
    const re = new Float64Array(f.length);
    const im = new Float64Array(f.length);
    f.forEach((fk, k) => {
      const v = fn(fk);
      re[k] = v.re;
      im[k] = v.im;
    });
    return { f, re, im };
  };
  return {
    op: { ok, duty: D, vc, initial, sn, sf, vmax },
    gvd: (f) => response(f, (fk) => gvdAt(fk).gvd),
    plant: (f) =>
      response(f, (fk) => {
        const { gvd, gid } = gvdAt(fk);
        if (p.mode !== 1) return cmul(gvd, cx(H / p.vramp));
        // Ridley's current-mode model: modulator gain Fm, sampling gain He(s) in the current loop.
        const fm = 1 / ((sn + se) * Ts);
        const inner = cadd(cx(1), cmul(cx(fm * ri), cmul(samplingGain(fk, p.fs), gid)));
        return cmul(cx(H), cdiv(cmul(gvd, cx(fm)), inner));
      }),
  };
}

// ---------- PFC ----------

/** Multiplier gain: watts of input power per volt at the voltage-loop output. */
export const pfcK = (p: P) => p.pout / 2.5;

export function pfcPlants(p: P) {
  const vo = p.vout;
  const r = (vo * vo) / p.pout;
  const H = 2.5 / vo;
  const K = pfcK(p);
  return {
    current(f: Float64Array): FreqResponse {
      const re = new Float64Array(f.length);
      const im = new Float64Array(f.length);
      f.forEach((fk, k) => {
        // Average inductor current from duty, with the output held up by the big capacitor.
        const gid = cdiv(cx(vo), cx(0.1, 2 * Math.PI * fk * p.l));
        const v = cmul(gid, cx(p.ri / p.vramp));
        re[k] = v.re;
        im[k] = v.im;
      });
      return { f, re, im };
    },
    voltage(f: Float64Array): FreqResponse {
      const re = new Float64Array(f.length);
      const im = new Float64Array(f.length);
      f.forEach((fk, k) => {
        // Power balance: C dVo/dt = K·vEA / Vo − Vo / R, linearised: a pole at 2 / RC.
        const w = 2 * Math.PI * fk;
        const g = cdiv(cmul(cx((H * K * r) / (2 * vo)), cx(1, w * p.co * p.esr)), cx(1, (w * r * p.co) / 2));
        re[k] = g.re;
        im[k] = g.im;
      });
      return { f, re, im };
    },
  };
}

// ---------- Resonant tank gain (first harmonic approximation) ----------

/**
 * Gain from the half-bridge's fundamental to the reflected output's fundamental, n·Vout / (Vin/2)
 * in the usual normalisation, with the rectifier and load as the equivalent resistance 8n²R/π².
 */
export function tankGain(t: Topology, p: P, f: number, rLoad: number): number {
  const w = 2 * Math.PI * f;
  const rac = (8 * p.n * p.n * rLoad) / (Math.PI * Math.PI);
  const j = (x: number) => cx(0, x);
  const par = (a: Complex, b: Complex) => cdiv(cmul(a, b), cadd(a, b));
  let zp = par(j(w * p.lm), cx(rac));
  let zs = j(w * p.lr);
  if (t.resonant!.tank === "llc") {
    zs = cadd(zs, cx(0, -1 / (w * p.cr)));
  } else {
    zs = cadd(zs, cx(0, -1 / (w * p.cs)));
    zp = par(zp, cx(0, -1 / (w * p.cp)));
  }
  return cabs(cdiv(zp, cadd(zp, zs)));
}
