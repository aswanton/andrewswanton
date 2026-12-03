// Runs a converter in closed loop through a load step, records waveforms, and measures it.
// Also finds operating points and measures small-signal plants by injecting a set of sine waves
// into the control voltage, the way a network analyser does on a bench.

import { CompensatorSim, type Compensator, type FreqResponse } from "./control";
import { pfcK, vref } from "./average";
import { Transient, type Netlist, type TransientState } from "./solver";
import type { P, Topology } from "./topologies";

export interface Bucketed {
  kind: "buckets";
  t0: number;
  t1: number;
  min: Float32Array[];
  max: Float32Array[];
}
export interface Raw {
  kind: "raw";
  t: Float32Array;
  v: Float32Array[];
}
export type Recording = Bucketed | Raw;

export interface RunResult {
  overview: Bucketed;
  detail: Recording;
  /** Times of the load step down and back up. */
  steps: [number, number];
  meas: Record<string, number>;
  warnings: string[];
  elapsed: number;
}

export interface RunPlan {
  /** Total time and load step times, in seconds. */
  tEnd: number;
  tDown: number;
  tUp: number;
}

// ---------- Recorder ----------

class Recorder {
  private bucketsOv: { min: Float32Array; max: Float32Array }[];
  private bucketsDet: { min: Float32Array; max: Float32Array }[] | null = null;
  private rawT: number[] = [];
  private rawV: number[][];
  constructor(
    private readers: (() => number)[],
    private overviewIdx: number[],
    private detailIdx: number[],
    private tEnd: number,
    private nOv: number,
    private det: { t0: number; raw: boolean; n: number },
  ) {
    const mk = () => ({ min: new Float32Array(nOv).fill(NaN), max: new Float32Array(nOv).fill(NaN) });
    this.bucketsOv = overviewIdx.map(mk);
    this.rawV = detailIdx.map(() => []);
    if (!det.raw) this.bucketsDet = detailIdx.map(() => ({ min: new Float32Array(det.n).fill(NaN), max: new Float32Array(det.n).fill(NaN) }));
  }
  sample(t: number) {
    const values = this.readers.map((r) => r());
    const k = Math.min(this.nOv - 1, Math.floor((t / this.tEnd) * this.nOv));
    this.overviewIdx.forEach((ri, j) => {
      const v = values[ri];
      const b = this.bucketsOv[j];
      if (!(v >= b.min[k])) b.min[k] = v;
      if (!(v <= b.max[k])) b.max[k] = v;
    });
    if (t < this.det.t0) return;
    if (this.det.raw) {
      this.rawT.push(t);
      this.detailIdx.forEach((ri, j) => this.rawV[j].push(values[ri]));
    } else {
      const kd = Math.min(this.det.n - 1, Math.floor(((t - this.det.t0) / (this.tEnd - this.det.t0)) * this.det.n));
      this.detailIdx.forEach((ri, j) => {
        const v = values[ri];
        const b = this.bucketsDet![j];
        if (!(v >= b.min[kd])) b.min[kd] = v;
        if (!(v <= b.max[kd])) b.max[kd] = v;
      });
    }
  }
  result(): { overview: Bucketed; detail: Recording } {
    const overview: Bucketed = { kind: "buckets", t0: 0, t1: this.tEnd, min: this.bucketsOv.map((b) => b.min), max: this.bucketsOv.map((b) => b.max) };
    const detail: Recording = this.det.raw
      ? { kind: "raw", t: Float32Array.from(this.rawT), v: this.rawV.map((v) => Float32Array.from(v)) }
      : { kind: "buckets", t0: this.det.t0, t1: this.tEnd, min: this.bucketsDet!.map((b) => b.min), max: this.bucketsDet!.map((b) => b.max) };
    return { overview, detail };
  }
}

// ---------- Controllers ----------

interface Event {
  at: number;
  run: () => void;
}

/** What a controller tells the stepping loop for one switching period. */
interface PeriodPlan {
  T: number;
  steps: number;
}

interface Controller {
  begin(t: number, ev: (at: number, run: () => void) => void): PeriodPlan;
  /** Comparator function: positive means the switch should turn off now (null: none active). */
  trip(t: number): number | null;
  tripped(t: number, ev: (at: number, run: () => void) => void): void;
  after(t: number, h: number): void;
  vc: number;
}

/** Fixed control voltage plus an optional injection, for open-loop runs. */
export interface OpenLoop {
  vc: number;
  inject?: (t: number) => number;
}

function pwmController(t: Topology, p: P, sim: Transient, comp: Compensator | null, open: OpenLoop | null, preset: number, sf: number): Controller {
  const spec = t.pwm!;
  const T = 1 / p.fs;
  const pcm = p.mode === 1;
  const vcMax = pcm ? 5 : p.vramp;
  const cs = comp ? new CompensatorSim(comp, 0, vcMax) : null;
  cs?.preset(preset);
  const H = vref(p.vout) / p.vout;
  const vout = sim.reader("v:out");
  const isense = sim.reader(`i:${spec.sense}`);
  const sync = spec.sync?.(p) ?? null;
  const dead = Math.max(20e-9, 0.01 * T);
  const blank = 0.04 * T;
  const se = (p.se ?? 0.5) * Math.max(0, sf);
  let t0 = 0;
  let on = false;
  const ctl: Controller = {
    vc: preset,
    begin(t, ev) {
      t0 = t;
      on = true;
      for (const g of spec.gates) sim.gates[g] = true;
      if (sync) sim.gates[sync] = false;
      ev(t + spec.dmax * T, () => {
        if (on) ctl.tripped(t + spec.dmax * T, ev);
      });
      return { T, steps: spec.steps };
    },
    trip(t) {
      if (!on) return null;
      const vc = ctl.vc;
      if (!pcm) return (p.vramp * (t - t0)) / T - vc;
      if (t - t0 < blank) return null;
      return p.ri * isense() + se * (t - t0) - vc;
    },
    tripped(t, ev) {
      on = false;
      for (const g of spec.gates) sim.gates[g] = false;
      if (sync) {
        const onAt = t + dead;
        const offAt = t0 + T - dead;
        if (offAt > onAt) {
          ev(onAt, () => (sim.gates[sync] = true));
          ev(offAt, () => (sim.gates[sync] = false));
        }
      }
    },
    after(t, h) {
      if (open) ctl.vc = open.vc + (open.inject ? open.inject(t) : 0);
      else if (cs) ctl.vc = cs.step(vref(p.vout) - H * vout(), h);
    },
  };
  return ctl;
}

function resonantController(t: Topology, p: P, sim: Transient, comp: Compensator | null, open: OpenLoop | null, preset: number): Controller {
  const vcMax = 5;
  const cs = comp ? new CompensatorSim(comp, 0, vcMax) : null;
  cs?.preset(preset);
  const H = vref(p.vout) / p.vout;
  const vout = sim.reader("v:out");
  const ctl: Controller = {
    vc: preset,
    begin(t0, ev) {
      const f = freqOf(p, ctl.vc);
      const T = 1 / f;
      const dead = Math.min(p.dead, 0.2 * T);
      sim.gates.GH = false;
      sim.gates.GL = false;
      ev(t0 + dead, () => (sim.gates.GH = true));
      ev(t0 + T / 2, () => (sim.gates.GH = false));
      ev(t0 + T / 2 + dead, () => (sim.gates.GL = true));
      return { T, steps: t.resonant!.steps };
    },
    trip: () => null,
    tripped: () => {},
    after(tt, h) {
      if (open) ctl.vc = open.vc + (open.inject ? open.inject(tt) : 0);
      else if (cs) ctl.vc = cs.step(vref(p.vout) - H * vout(), h);
    },
  };
  return ctl;
}

/** Voltage-controlled oscillator: more control voltage, lower frequency, more gain. */
export function freqOf(p: P, vc: number) {
  const x = Math.min(1, Math.max(0, vc / 5));
  return Math.exp(Math.log(p.fmax) + (Math.log(p.fmin) - Math.log(p.fmax)) * x);
}

function pfcController(p: P, sim: Transient, ci: Compensator, cv: Compensator): Controller {
  const T = 1 / p.fs;
  const K = pfcK(p);
  const vpk = p.vac * Math.SQRT2;
  const H = 2.5 / p.vout;
  const iLoop = new CompensatorSim(ci, 0, p.vramp);
  const vLoop = new CompensatorSim(cv, 0, 5);
  iLoop.preset(p.vramp * 0.5);
  vLoop.preset((p.pout * 1.04) / K);
  const vout = sim.reader("v:out");
  const vline = sim.reader("v:L-N");
  const iL = sim.reader("i:L1");
  let t0 = 0;
  let on = false;
  const ctl: Controller = {
    vc: iLoop.y,
    begin(t, ev) {
      t0 = t;
      on = true;
      sim.gates.G = true;
      ev(t + 0.97 * T, () => {
        if (on) ctl.tripped(t + 0.97 * T, ev);
      });
      return { T, steps: 50 };
    },
    trip(t) {
      return on ? (p.vramp * (t - t0)) / T - ctl.vc : null;
    },
    tripped() {
      on = false;
      sim.gates.G = false;
    },
    after(_t, h) {
      const vea = vLoop.step(2.5 - H * vout(), h);
      const iref = (vea * K * 2 * Math.abs(vline())) / (vpk * vpk);
      ctl.vc = iLoop.step(p.ri * (iref - iL()), h);
    },
  };
  return ctl;
}

// ---------- The stepping loop ----------

interface LoopHooks {
  onStep?(t: number, h: number): void;
  onPeriod?(t: number, T: number): void;
  onEvent?(t: number): void;
}

/** Step the circuit and controller from t to tEnd. Returns the end time. */
export function runLoop(sim: Transient, ctl: Controller, tStart: number, tEnd: number, hooks: LoopHooks, timed: Event[] = []) {
  let t = tStart;
  const queue: Event[] = [];
  const ev = (at: number, run: () => void) => {
    let i = queue.length;
    while (i > 0 && queue[i - 1].at > at) i--;
    queue.splice(i, 0, { at, run });
  };
  for (const e of timed) if (e.at >= tStart) ev(e.at, e.run);
  let saved: TransientState | undefined;
  while (t < tEnd) {
    const plan = ctl.begin(t, ev);
    hooks.onPeriod?.(t, plan.T);
    const tp = t + plan.T;
    const hBase = plan.T / plan.steps;
    const eps = plan.T * 1e-9;
    while (t < tp - eps) {
      while (queue.length && queue[0].at <= t + eps) {
        queue.shift()!.run();
        hooks.onEvent?.(t);
      }
      const te = Math.min(tp, queue.length ? queue[0].at : Infinity);
      const h = Math.min(hBase, te - t);
      if (h <= eps) continue;
      const g0 = ctl.trip(t);
      if (g0 !== null) saved = sim.save(saved);
      sim.step(t, h);
      const g1 = ctl.trip(t + h);
      if (g0 !== null && g1 !== null && g1 >= 0) {
        // The comparator flipped inside the step: go back and land on the crossing.
        const a = g0 >= 0 ? 0 : g0 / (g0 - g1);
        if (a < 0.999) {
          sim.restore(saved!);
          const h1 = a * h;
          if (h1 > hBase * 1e-4) {
            sim.step(t, h1);
            t += h1;
            ctl.after(t, h1);
            hooks.onStep?.(t, h1);
          }
          ctl.tripped(t, ev);
          hooks.onEvent?.(t);
          continue;
        }
        ctl.tripped(t + h, ev);
      }
      t += h;
      ctl.after(t, h);
      hooks.onStep?.(t, h);
    }
    t = Math.max(t, tp);
  }
  return t;
}

// ---------- Setting up a simulation ----------

export function makeSim(t: Topology, p: P, state: Record<string, number>, coScale = 1): Transient {
  const net: Netlist = t.build(coScale === 1 ? p : { ...p, co: p.co * coScale });
  const sim = new Transient(net);
  for (const [k, v] of Object.entries({ ...state, ...(t.initial?.(p) ?? {}) })) sim.setInitial(k, v);
  if (!("Co" in state)) sim.setInitial("Co", p.vout);
  sim.gates.LOAD = true;
  return sim;
}

export function controllerFor(t: Topology, p: P, sim: Transient, comps: Record<string, Compensator>, open: OpenLoop | null, preset: number, sf = 0) {
  if (t.family === "pwm") return pwmController(t, p, sim, open ? null : comps.v, open, preset, sf);
  if (t.family === "resonant") return resonantController(t, p, sim, open ? null : comps.v, open, preset);
  return pfcController(p, sim, comps.i, comps.v);
}

/** Highest control voltage: the PWM ramp, the peak-current command, or the VCO input. */
export function vcMax(t: Topology, p: P) {
  return t.family === "pwm" && p.mode !== 1 ? p.vramp : 5;
}

export interface OperatingPoint {
  vc: number;
  /** Element states at the operating point, to start simulations from. */
  state: Record<string, number>;
  /** Output reached at that control voltage. */
  vout: number;
  ok: boolean;
  /** Peak current mode: the sensed off-slope (V/s) that slope compensation is scaled from. */
  sf: number;
}

/**
 * Find the control voltage that gives the wanted output by bisection on open-loop runs.
 * The output capacitor is shrunk while searching (the steady state doesn't depend on it), so
 * each trial settles in tens of cycles.
 */
export function findOperatingPoint(t: Topology, p: P, initial: Record<string, number>, guess: number, sf = 0): OperatingPoint {
  const top = vcMax(t, p);
  // Shrink the output capacitor so the output settles in about twenty switching periods
  // (at light load its time constant would otherwise run to thousands).
  const T0g = t.family === "resonant" ? 1 / freqOf(p, guess) : 1 / p.fs;
  const scale = Math.min(0.05, Math.max(0.002, (20 * T0g) / ((p.vout / p.iout) * p.co)));
  const sim = makeSim(t, p, initial, scale);
  const vout = sim.reader("v:out");
  // Each trial lasts a few output time constants (with the shrunken capacitor).
  const tau = (p.vout / p.iout) * p.co * scale;
  const trial = (vc: number, settle: number) => {
    const ctl = controllerFor(t, p, sim, {}, { vc }, vc, sf);
    const T0 = t.family === "resonant" ? 1 / freqOf(p, vc) : 1 / p.fs;
    const tEnd = Math.min(600 * T0, Math.max(40 * T0, settle * tau));
    let acc = 0;
    let w = 0;
    runLoop(sim, ctl, 0, tEnd, {
      onStep(time, h) {
        if (time > tEnd * 0.6) {
          acc += vout() * h;
          w += h;
        }
      },
    });
    return acc / w;
  };
  let lo = 0;
  let hi = top;
  let vc = Math.min(hi, Math.max(lo, guess));
  let v = trial(vc, 10);
  let best = { vc, v };
  for (let k = 0; k < 13; k++) {
    if (v < p.vout) lo = vc;
    else hi = vc;
    vc = (lo + hi) / 2;
    v = trial(vc, 4);
    if (Math.abs(v - p.vout) < Math.abs(best.v - p.vout)) best = { vc, v };
  }
  if (best.vc !== vc) {
    vc = best.vc;
    v = trial(vc, 5);
  }
  const state: Record<string, number> = {};
  for (const e of t.build(p).elements) {
    if (e.kind === "C") state[e.name] = sim.probe(`v:${e.a}-${e.b}`);
    if (e.kind === "L") state[e.name] = sim.i(e.name);
  }
  state.Co = v;
  return { vc, state, vout: v, ok: Math.abs(v - p.vout) < p.vout * 0.03, sf };
}

/** Run closed loop through a load step and measure the result. */
export function runClosedLoop(t: Topology, p: P, comps: Record<string, Compensator>, plan: RunPlan, op: OperatingPoint): RunResult {
  const started = performance.now();
  const sim = makeSim(t, p, op.state);
  const ctl = controllerFor(t, p, sim, comps, null, op.vc, op.sf);
  const probes = [...new Set([...t.detail, ...t.overview].map((x) => x.probe))];
  const readers = probes.map((s) => sim.reader(s));
  const isPfc = t.family === "pfc";
  const Tnom = t.family === "resonant" ? 1 / freqOf(p, op.vc) : 1 / p.fs;
  const tLine = isPfc ? 1 / p.fline : 0;
  const detT0 = isPfc ? plan.tEnd - tLine : plan.tEnd - 3 * Tnom;
  const rec = new Recorder(
    readers,
    t.overview.map((x) => probes.indexOf(x.probe)),
    t.detail.map((x) => probes.indexOf(x.probe)),
    plan.tEnd,
    1200,
    { t0: detT0, raw: !isPfc, n: 1200 },
  );

  // Measurements over the final stretch at full load.
  const mt0 = isPfc ? plan.tEnd - 2 * tLine : Math.max(plan.tUp, plan.tEnd - Math.max(20 * Tnom, (plan.tEnd - plan.tUp) * 0.3));
  const vout = sim.reader("v:out");
  const vinV = sim.reader(isPfc ? "v:L-N" : "v:in");
  const iin = sim.reader(isPfc ? "-i:Vac" : "-i:Vin");
  const eIn = sim.meter(isPfc ? "Vac" : "Vin");
  const eRL1 = sim.meter("RL1");
  const eRL2 = t.build(p).get("RL2") ? sim.meter("RL2") : () => 0;
  let e0: number[] | null = null;
  const syncGate = t.pwm?.sync?.(p) ?? null;
  const rect = t.pwm?.rectifier(p) ?? null;
  const iRect = rect ? sim.reader(`i:${rect}`) : null;
  const gate = t.pwm ? t.pwm.gates[0] : "G";
  const sense = sim.reader(t.pwm ? `i:${t.pwm.sense}` : t.family === "resonant" ? "i:Lr" : "i:L1");
  const iout = isPfc ? p.pout / p.vout : p.iout;
  const m = { w: 0, vo: 0, vmin: Infinity, vmax: -Infinity, on: 0, dcm: 0, ipk: 0, irms: 0, vrms: 0 };
  let peakHi = -Infinity;
  let peakLo = Infinity;
  const NH = 40;
  const hre = new Float64Array(NH);
  const him = new Float64Array(NH);
  let periods = 0;
  let zvsWorst = 0;

  const timed: Event[] = [];
  if (plan.tDown < plan.tEnd) timed.push({ at: plan.tDown, run: () => (sim.gates.LOAD = false) });
  if (plan.tUp < plan.tEnd) timed.push({ at: plan.tUp, run: () => (sim.gates.LOAD = true) });

  runLoop(
    sim,
    ctl,
    0,
    plan.tEnd,
    {
      onStep(time, h) {
        rec.sample(time);
        const v = vout();
        if (time > plan.tDown && time < plan.tUp) peakHi = Math.max(peakHi, v);
        if (time > plan.tUp) peakLo = Math.min(peakLo, v);
        if (time <= mt0) return;
        e0 ??= [eIn(), eRL1(), eRL2()];
        m.w += h;
        m.vo += v * h;
        m.vmin = Math.min(m.vmin, v);
        m.vmax = Math.max(m.vmax, v);
        const vi = vinV();
        const ii = iin();
        if (sim.gates[gate]) m.on += h;
        else if (iRect && !syncGate && iRect() < 1e-3 * iout) m.dcm += h;
        m.ipk = Math.max(m.ipk, Math.abs(sense()));
        m.irms += ii * ii * h;
        m.vrms += vi * vi * h;
        if (isPfc) {
          const w = 2 * Math.PI * p.fline * (time - mt0);
          for (let k = 1; k < NH; k++) {
            hre[k] += ii * Math.cos(k * w) * h;
            him[k] += ii * Math.sin(k * w) * h;
          }
        }
      },
      onPeriod(time) {
        if (time > mt0) periods++;
      },
      onEvent(time) {
        if (t.family !== "resonant" || time <= mt0) return;
        // At each turn-on, the voltage left across the switch that is turning on.
        if (sim.gates.GH) zvsWorst = Math.max(zvsWorst, (p.vin - sim.v("hb")) / p.vin);
        if (sim.gates.GL) zvsWorst = Math.max(zvsWorst, sim.v("hb") / p.vin);
      },
    },
    timed,
  );

  const meas: Record<string, number> = {};
  const warnings: string[] = [];
  meas.vout = m.vo / m.w;
  meas.ripple = m.vmax - m.vmin;
  if (e0) {
    meas.pin = -(eIn() - e0[0]) / m.w;
    meas.pout = (eRL1() - e0[1] + eRL2() - e0[2]) / m.w;
  }
  meas.eff = meas.pout / meas.pin;
  meas.ipk = m.ipk;
  meas.overshoot = peakHi - p.vout;
  meas.undershoot = p.vout - peakLo;
  if (t.family === "pwm") {
    meas.duty = m.on / m.w;
    meas.dcm = m.dcm / m.w;
  }
  if (t.family === "resonant") {
    meas.fsw = periods / m.w;
    meas.zvs = zvsWorst;
  }
  if (isPfc) {
    const irms = Math.sqrt(m.irms / m.w);
    const vrms = Math.sqrt(m.vrms / m.w);
    meas.pf = meas.pin / (vrms * irms);
    const amp = (k: number) => Math.hypot(hre[k], him[k]);
    let sum = 0;
    for (let k = 2; k < NH; k++) sum += amp(k) ** 2;
    meas.thd = Math.sqrt(sum) / amp(1);
    meas.irms = irms;
  }
  if (!Number.isFinite(meas.vout)) warnings.push("The simulation diverged.");
  else if (Math.abs(meas.vout - p.vout) > p.vout * 0.05) warnings.push("The output isn't regulating at its set point: the control has run out of range, or the loop is unstable.");
  return { ...rec.result(), steps: [plan.tDown, plan.tUp], meas, warnings, elapsed: performance.now() - started };
}

/**
 * Measure the plant (control voltage to output, times the feedback divider) by injecting a
 * sum of sine waves at log-spaced multiples of a base frequency into the open-loop control
 * voltage, then dividing the output's Fourier components by the injection's.
 */
export function measurePlant(t: Topology, p: P, op: OperatingPoint): FreqResponse {
  const fNom = t.family === "resonant" ? freqOf(p, op.vc) : p.fs;
  const Nb = 512;
  const f0 = fNom / Nb;
  const ks: number[] = [];
  for (let i = 0; i < 40; i++) {
    const k = Math.round(10 ** ((i / 39) * Math.log10(Nb / 3)));
    if (!ks.includes(k)) ks.push(k);
  }
  const nt = ks.length;
  // Small enough to stay linear, large enough to stand above the switching ripple.
  const amp = (0.015 * vcMax(t, p)) / Math.sqrt(nt);
  // Schroeder phases keep the sum's peak low.
  const phase = ks.map((_, i) => (-Math.PI * i * (i - 1)) / nt);
  const w = ks.map((k) => 2 * Math.PI * k * f0);
  const inject = (time: number) => {
    let s = 0;
    for (let i = 0; i < nt; i++) s += Math.sin(w[i] * time + phase[i]);
    return amp * s;
  };
  const sim = makeSim(t, p, op.state);
  const ctl = controllerFor(t, p, sim, {}, { vc: op.vc, inject }, op.vc, op.sf);
  const vout = sim.reader("v:out");
  const T0 = 1 / f0;
  const tStart = 0.75 * T0;
  const tEnd = tStart + 1.02 * T0;
  const ore = new Float64Array(nt);
  const oim = new Float64Array(nt);
  const ire = new Float64Array(nt);
  const iim = new Float64Array(nt);
  // The Fourier sums run over each switching period's average output and control voltage, which
  // is what the averaged models describe. A sum over the raw waveform also picks up how the shape
  // of the switching ripple shifts with duty, which swamps the plant near the switching frequency.
  const rows: { tm: number; tp: number; v: number; u: number }[] = [];
  let pStart = -1;
  let vAcc = 0;
  let uAcc = 0;
  let vPrev = 0;
  let uPrev = 0;
  const endPeriod = (time: number) => {
    if (pStart >= 0) rows.push({ tm: (pStart + time) / 2, tp: time - pStart, v: vAcc, u: uAcc });
    pStart = time;
    vAcc = 0;
    uAcc = 0;
  };
  const end = runLoop(sim, ctl, 0, tEnd, {
    onStep(_time, h) {
      const v = vout();
      const u = ctl.vc - op.vc;
      vAcc += (h / 2) * (v + vPrev);
      uAcc += (h / 2) * (u + uPrev);
      vPrev = v;
      uPrev = u;
    },
    onPeriod: endPeriod,
  });
  endPeriod(end);
  // Resonant converters' periods vary, so the window isn't exactly T0 long: take out the mean
  // first, or the large DC output would leak into every tone.
  const win = rows.filter((r) => r.tm >= tStart && r.tm < tStart + T0);
  let vSum = 0;
  let uSum = 0;
  let tSum = 0;
  for (const r of win) {
    vSum += r.v;
    uSum += r.u;
    tSum += r.tp;
  }
  for (const r of win) {
    const v = r.v - (vSum / tSum) * r.tp;
    const u = r.u - (uSum / tSum) * r.tp;
    for (let i = 0; i < nt; i++) {
      const c = Math.cos(w[i] * r.tm);
      const s = Math.sin(w[i] * r.tm);
      ore[i] += v * c;
      oim[i] -= v * s;
      ire[i] += u * c;
      iim[i] -= u * s;
    }
  }
  const H = vref(p.vout) / p.vout;
  const f = new Float64Array(nt);
  const re = new Float64Array(nt);
  const im = new Float64Array(nt);
  for (let i = 0; i < nt; i++) {
    f[i] = ks[i] * f0;
    const d = ire[i] * ire[i] + iim[i] * iim[i];
    re[i] = (H * (ore[i] * ire[i] + oim[i] * iim[i])) / d;
    im[i] = (H * (oim[i] * ire[i] - ore[i] * iim[i])) / d;
  }
  return { f, re, im };
}
