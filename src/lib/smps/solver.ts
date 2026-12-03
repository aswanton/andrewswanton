// A small piecewise-linear circuit simulator: modified nodal analysis with ideal-ish
// switches and diodes (an on resistance, or an off resistance), linear R, L, C, voltage
// sources and ideal transformers. Time steps use the trapezoidal rule, with a backward-Euler
// step wherever the circuit's topology changes so switching edges don't ring numerically.
// Factorised matrices are cached by step size and switch states, so a converter that only
// ever visits a handful of topologies costs one triangular solve per step.

import { luFactor, luSolve, solveReal, type LU } from "./linalg";

export type Source = number | ((t: number) => number);

export type Element =
  | { kind: "R"; name: string; a: string; b: string; r: number }
  | { kind: "C"; name: string; a: string; b: string; c: number; v0?: number }
  | { kind: "L"; name: string; a: string; b: string; l: number; i0?: number }
  | { kind: "V"; name: string; a: string; b: string; v: Source }
  | { kind: "SW"; name: string; a: string; b: string; ron: number; roff: number; gate: string }
  | { kind: "D"; name: string; a: string; b: string; ron: number; vf: number; roff: number }
  /** Ideal transformer: v(a,b) = n · v(c,d); n = Np / Ns. */
  | { kind: "X"; name: string; a: string; b: string; c: string; d: string; n: number };

export class Netlist {
  elements: Element[] = [];
  R(name: string, a: string, b: string, r: number) {
    this.elements.push({ kind: "R", name, a, b, r: Math.max(r, 1e-6) });
    return this;
  }
  C(name: string, a: string, b: string, c: number, v0 = 0) {
    this.elements.push({ kind: "C", name, a, b, c, v0 });
    return this;
  }
  L(name: string, a: string, b: string, l: number, i0 = 0) {
    this.elements.push({ kind: "L", name, a, b, l, i0 });
    return this;
  }
  V(name: string, a: string, b: string, v: Source) {
    this.elements.push({ kind: "V", name, a, b, v });
    return this;
  }
  SW(name: string, a: string, b: string, gate: string, ron = 0.01, roff = 1e7) {
    this.elements.push({ kind: "SW", name, a, b, gate, ron, roff });
    return this;
  }
  D(name: string, a: string, b: string, vf = 0.5, ron = 0.01, roff = 1e7) {
    this.elements.push({ kind: "D", name, a, b, vf, ron, roff });
    return this;
  }
  X(name: string, a: string, b: string, c: string, d: string, n: number) {
    this.elements.push({ kind: "X", name, a, b, c, d, n });
    return this;
  }
  get(name: string) {
    return this.elements.find((e) => e.name === name);
  }
}

const GMIN = 1e-9;

/** Node and branch numbering shared by the transient and state-space solvers. */
class Layout {
  nodes = new Map<string, number>();
  nodeCount = 0;
  constructor(elements: Element[]) {
    const add = (n: string) => {
      if (n !== "0" && !this.nodes.has(n)) this.nodes.set(n, this.nodeCount++);
    };
    for (const e of elements) {
      add(e.a);
      add(e.b);
      if (e.kind === "X") {
        add(e.c);
        add(e.d);
      }
    }
  }
  idx(n: string) {
    return n === "0" ? -1 : this.nodes.get(n)!;
  }
}

/** Stamp a conductance between two node indices. */
function stampG(m: Float64Array, size: number, a: number, b: number, g: number) {
  if (a >= 0) m[a * size + a] += g;
  if (b >= 0) m[b * size + b] += g;
  if (a >= 0 && b >= 0) {
    m[a * size + b] -= g;
    m[b * size + a] -= g;
  }
}

/** A current i flowing from a to b through an element: KCL right-hand side. */
function stampI(rhs: Float64Array, a: number, b: number, i: number) {
  if (a >= 0) rhs[a] -= i;
  if (b >= 0) rhs[b] += i;
}

interface Compiled {
  el: Element;
  a: number;
  b: number;
  c: number;
  d: number;
  branch: number;
}

export interface TransientState {
  capV: Float64Array;
  capI: Float64Array;
  indI: Float64Array;
  indV: Float64Array;
  diode: Uint8Array;
  x: Float64Array;
  topoKey: string;
}

export class Transient {
  readonly layout: Layout;
  readonly size: number;
  private items: Compiled[] = [];
  private caps: Compiled[] = [];
  private inds: Compiled[] = [];
  private switches: Compiled[] = [];
  private diodes: Compiled[] = [];
  private sources: Compiled[] = [];
  private byName = new Map<string, Compiled>();
  private capIndex = new Map<string, number>();
  private indIndex = new Map<string, number>();
  private diodeIndex = new Map<string, number>();
  gates: Record<string, boolean> = {};

  capV: Float64Array;
  capI: Float64Array;
  indI: Float64Array;
  indV: Float64Array;
  diode: Uint8Array;
  x: Float64Array;
  private rhs: Float64Array;
  private cache = new Map<string, LU>();
  private lastTopo = "";

  constructor(net: Netlist) {
    this.layout = new Layout(net.elements);
    let branch = this.layout.nodeCount;
    for (const el of net.elements) {
      const item: Compiled = {
        el,
        a: this.layout.idx(el.a),
        b: this.layout.idx(el.b),
        c: el.kind === "X" ? this.layout.idx(el.c) : -1,
        d: el.kind === "X" ? this.layout.idx(el.d) : -1,
        branch: el.kind === "V" || el.kind === "X" ? branch++ : -1,
      };
      this.items.push(item);
      this.byName.set(el.name, item);
      if (el.kind === "C") {
        this.capIndex.set(el.name, this.caps.length);
        this.caps.push(item);
      } else if (el.kind === "L") {
        this.indIndex.set(el.name, this.inds.length);
        this.inds.push(item);
      } else if (el.kind === "SW") {
        this.switches.push(item);
        this.gates[el.gate] ??= false;
      } else if (el.kind === "D") {
        this.diodeIndex.set(el.name, this.diodes.length);
        this.diodes.push(item);
      } else if (el.kind === "V") this.sources.push(item);
    }
    this.size = branch;
    this.capV = new Float64Array(this.caps.length).map((_, i) => (this.caps[i].el as { v0?: number }).v0 ?? 0);
    this.capI = new Float64Array(this.caps.length);
    this.indI = new Float64Array(this.inds.length).map((_, i) => (this.inds[i].el as { i0?: number }).i0 ?? 0);
    this.indV = new Float64Array(this.inds.length);
    this.diode = new Uint8Array(this.diodes.length);
    this.x = new Float64Array(this.size);
    this.rhs = new Float64Array(this.size);
  }

  private topoKey() {
    let k = "";
    for (const s of this.switches) k += this.gates[(s.el as { gate: string }).gate] ? "1" : "0";
    k += "|";
    for (let i = 0; i < this.diode.length; i++) k += this.diode[i];
    return k;
  }

  private factor(h: number, be: boolean, key: string): LU {
    const ck = `${h.toPrecision(12)}${be ? "E" : "T"}${key}`;
    let lu = this.cache.get(ck);
    if (lu) return lu;
    const n = this.size;
    const m = new Float64Array(n * n);
    for (let i = 0; i < this.layout.nodeCount; i++) m[i * n + i] += GMIN;
    for (const it of this.items) {
      const e = it.el;
      switch (e.kind) {
        case "R":
          stampG(m, n, it.a, it.b, 1 / e.r);
          break;
        case "SW":
          stampG(m, n, it.a, it.b, 1 / (this.gates[e.gate] ? e.ron : e.roff));
          break;
        case "D":
          stampG(m, n, it.a, it.b, 1 / (this.diode[this.diodeIndex.get(e.name)!] ? e.ron : e.roff));
          break;
        case "C":
          stampG(m, n, it.a, it.b, (be ? 1 : 2) * e.c / h);
          break;
        case "L":
          stampG(m, n, it.a, it.b, (be ? 1 : 0.5) * h / e.l);
          break;
        case "V": {
          const k = it.branch;
          if (it.a >= 0) {
            m[it.a * n + k] += 1;
            m[k * n + it.a] += 1;
          }
          if (it.b >= 0) {
            m[it.b * n + k] -= 1;
            m[k * n + it.b] -= 1;
          }
          break;
        }
        case "X": {
          const k = it.branch;
          const pairs: [number, number][] = [
            [it.a, 1],
            [it.b, -1],
            [it.c, -e.n],
            [it.d, e.n],
          ];
          for (const [node, coef] of pairs) {
            if (node < 0) continue;
            m[node * n + k] += coef;
            m[k * n + node] += coef;
          }
          break;
        }
      }
    }
    lu = luFactor(m, n);
    if (this.cache.size > 400) this.cache.clear();
    this.cache.set(ck, lu);
    return lu;
  }

  private nodeV(i: number, x = this.x) {
    return i < 0 ? 0 : x[i];
  }

  /**
   * Advance the circuit by h seconds to time t + h. A diode that changes state inside the
   * step is caught at its crossing, like a comparator: the step is cut there and the diode
   * flipped. Where the topology has just changed, a tiny backward-Euler step first settles
   * the inductor voltages and capacitor currents (trapezoidal integration would ring on the
   * jump); it is kept short because backward Euler damps, and a resonant tank switched every
   * half cycle would otherwise lose energy that a real one keeps.
   */
  step(t: number, h: number) {
    let left = h;
    for (let guard = 0; guard < 12 && left > h * 1e-9; guard++) {
      if (this.topoKey() !== this.lastTopo) {
        const hs = Math.min(left, h * 0.02);
        this.advance(t, hs, true);
        t += hs;
        left -= hs;
        continue;
      }
      const a = this.advance(t, left, false);
      if (a >= 1) return;
      const hc = a * left;
      if (hc > h * 1e-3) {
        if (this.advance(t, hc, false) < 1) this.advance(t, hc, true);
        t += hc;
        left -= hc;
      }
      // Flip the diode at its crossing; the backward-Euler step that follows settles the rest.
      this.diode[this.pending] ^= 1;
    }
    if (left > h * 1e-9) this.advance(t, left, true);
  }

  /** The diode whose crossing cut the last trapezoidal step short. */
  private pending = 0;

  /**
   * One integration step with the present switch states. Backward-Euler steps iterate the
   * diodes to a consistent set and always commit (returning 1). A trapezoidal step that finds
   * a diode wanting to change commits nothing and returns the fraction of the step at which
   * the first such diode crosses its threshold.
   */
  private advance(t: number, h: number, be: boolean): number {
    let key = this.topoKey();
    const x = this.rhs;
    for (let iter = 0; iter < 12; iter++) {
      x.fill(0);
      for (const it of this.sources) {
        const e = it.el as { v: Source };
        x[it.branch] = typeof e.v === "number" ? e.v : e.v(t + h);
      }
      for (let k = 0; k < this.caps.length; k++) {
        const it = this.caps[k];
        const C = (it.el as { c: number }).c;
        const g = ((be ? 1 : 2) * C) / h;
        const ieq = be ? -g * this.capV[k] : -g * this.capV[k] - this.capI[k];
        stampI(x, it.a, it.b, ieq);
      }
      for (let k = 0; k < this.inds.length; k++) {
        const it = this.inds[k];
        const L = (it.el as { l: number }).l;
        const ieq = be ? this.indI[k] : this.indI[k] + ((0.5 * h) / L) * this.indV[k];
        stampI(x, it.a, it.b, ieq);
      }
      for (let k = 0; k < this.diodes.length; k++) {
        if (!this.diode[k]) continue;
        const it = this.diodes[k];
        const e = it.el as { vf: number; ron: number };
        stampI(x, it.a, it.b, -e.vf / e.ron);
      }
      luSolve(this.factor(h, be, key), x);
      // Check every diode against the solution.
      let flipped = false;
      let first = 1;
      for (let k = 0; k < this.diodes.length; k++) {
        const it = this.diodes[k];
        const e = it.el as { vf: number; ron: number };
        const v = this.nodeV(it.a, x) - this.nodeV(it.b, x) - e.vf;
        const wrong = this.diode[k] ? v < -1e-9 : v > 1e-9;
        if (!wrong) continue;
        if (be) {
          this.diode[k] ^= 1;
          flipped = true;
          continue;
        }
        // Where between the start and end of the step did it cross?
        const v0 = this.nodeV(it.a) - this.nodeV(it.b) - e.vf;
        const a = (this.diode[k] ? v0 >= 0 : v0 <= 0) ? Math.min(1, Math.max(0, v0 / (v0 - v))) : 0;
        if (a < first) {
          first = a;
          this.pending = k;
        }
        flipped = true;
      }
      if (!flipped) break;
      if (!be) return Math.min(first, 0.999999);
      key = this.topoKey();
    }
    // Commit the step.
    for (let k = 0; k < this.caps.length; k++) {
      const it = this.caps[k];
      const C = (it.el as { c: number }).c;
      const v = this.nodeV(it.a, x) - this.nodeV(it.b, x);
      this.capI[k] = be ? (C / h) * (v - this.capV[k]) : ((2 * C) / h) * (v - this.capV[k]) - this.capI[k];
      this.capV[k] = v;
    }
    for (let k = 0; k < this.inds.length; k++) {
      const it = this.inds[k];
      const L = (it.el as { l: number }).l;
      const v = this.nodeV(it.a, x) - this.nodeV(it.b, x);
      this.indI[k] = be ? this.indI[k] + (h / L) * v : this.indI[k] + ((0.5 * h) / L) * (v + this.indV[k]);
      this.indV[k] = v;
    }
    for (const m of this.meters) m.e += (h / 2) * (this.power(m.it, this.x) + this.power(m.it, x));
    this.x.set(x);
    this.lastTopo = key;
    return 1;
  }

  private meters: { it: Compiled; e: number }[] = [];

  /**
   * Energy absorbed by a source or resistive element, integrated inside every sub-step (the
   * spikes at switching edges are too brief to catch by sampling). Returns a reader of joules.
   */
  meter(name: string): () => number {
    const m = { it: this.byName.get(name)!, e: 0 };
    this.meters.push(m);
    return () => m.e;
  }

  private power(it: Compiled, x: Float64Array) {
    const e = it.el;
    const v = this.nodeV(it.a, x) - this.nodeV(it.b, x);
    switch (e.kind) {
      case "V":
        return v * x[it.branch];
      case "R":
        return (v * v) / e.r;
      case "SW":
        return (v * v) / (this.gates[e.gate] ? e.ron : e.roff);
      case "D":
        return this.diode[this.diodeIndex.get(e.name)!] ? (v * (v - e.vf)) / e.ron : (v * v) / e.roff;
      default:
        return 0;
    }
  }

  /** Node voltage by name. */
  v(node: string) {
    return node === "0" ? 0 : this.x[this.layout.nodes.get(node)!];
  }

  /** Current through a named element, from its a terminal to its b terminal. */
  i(name: string): number {
    const it = this.byName.get(name);
    if (!it) return 0;
    const e = it.el;
    const v = this.nodeV(it.a) - this.nodeV(it.b);
    switch (e.kind) {
      case "R":
        return v / e.r;
      case "SW":
        return v / (this.gates[e.gate] ? e.ron : e.roff);
      case "D":
        return this.diode[this.diodeIndex.get(e.name)!] ? (v - e.vf) / e.ron : v / e.roff;
      case "C":
        return this.capI[this.capIndex.get(e.name)!];
      case "L":
        return this.indI[this.indIndex.get(e.name)!];
      case "V":
      case "X":
        return this.x[it.branch];
    }
  }

  /** Probe: "v:node", "v:a-b" (difference), or "i:element"; a leading "-" negates. */
  probe(spec: string): number {
    if (spec.startsWith("-")) return -this.probe(spec.slice(1));
    if (spec.startsWith("i:")) return this.i(spec.slice(2));
    const body = spec.slice(2);
    const dash = body.indexOf("-");
    if (dash > 0) return this.v(body.slice(0, dash)) - this.v(body.slice(dash + 1));
    return this.v(body);
  }

  /** Compile a probe spec into a fast reader. */
  reader(spec: string): () => number {
    if (spec.startsWith("-")) {
      const r = this.reader(spec.slice(1));
      return () => -r();
    }
    if (spec.startsWith("i:")) {
      const name = spec.slice(2);
      return () => this.i(name);
    }
    const body = spec.slice(2);
    const dash = body.indexOf("-");
    if (dash > 0) {
      const a = this.layout.idx(body.slice(0, dash));
      const b = this.layout.idx(body.slice(dash + 1));
      return () => this.nodeV(a) - this.nodeV(b);
    }
    const a = this.layout.idx(body);
    return () => this.nodeV(a);
  }

  /** Snapshot the state, reusing a previous snapshot's buffers when given one. */
  save(into?: TransientState): TransientState {
    if (into) {
      into.capV.set(this.capV);
      into.capI.set(this.capI);
      into.indI.set(this.indI);
      into.indV.set(this.indV);
      into.diode.set(this.diode);
      into.x.set(this.x);
      into.topoKey = this.lastTopo;
      return into;
    }
    return {
      capV: Float64Array.from(this.capV),
      capI: Float64Array.from(this.capI),
      indI: Float64Array.from(this.indI),
      indV: Float64Array.from(this.indV),
      diode: Uint8Array.from(this.diode),
      x: Float64Array.from(this.x),
      topoKey: this.lastTopo,
    };
  }

  restore(s: TransientState) {
    this.capV.set(s.capV);
    this.capI.set(s.capI);
    this.indI.set(s.indI);
    this.indV.set(s.indV);
    this.diode.set(s.diode);
    this.x.set(s.x);
    this.lastTopo = s.topoKey;
  }

  /** Set initial conditions by element name (capacitor voltage or inductor current). */
  setInitial(name: string, value: number) {
    const c = this.capIndex.get(name);
    if (c !== undefined) this.capV[c] = value;
    const l = this.indIndex.get(name);
    if (l !== undefined) this.indI[l] = value;
  }
}

// ---------- State-space extraction ----------

export interface StateSpace {
  /** State names: capacitor or inductor element names. */
  states: string[];
  n: number;
  /** dx/dt = A x + b (b collects every independent source and diode drop). */
  A: Float64Array;
  b: Float64Array;
  /** Outputs y = C x + e, one row per requested probe. */
  C: Float64Array;
  e: Float64Array;
  outputs: string[];
}

/**
 * The linear state equations of a netlist with every switch and diode held in a given state
 * (diodes on are an on resistance plus their drop, off are open). Each capacitor becomes a
 * voltage source holding its state and each inductor a current source; solving the
 * resistive network for a unit of each state gives the columns of A.
 */
export function stateSpace(net: Netlist, gates: Record<string, boolean>, diodesOn: Record<string, boolean>, outputs: string[]): StateSpace {
  const els = net.elements;
  const layout = new Layout(els);
  const states = els.filter((e) => e.kind === "C" || e.kind === "L");
  const nStates = states.length;
  let branch = layout.nodeCount;
  const branchOf = new Map<string, number>();
  for (const e of els) if (e.kind === "V" || e.kind === "X" || e.kind === "C") branchOf.set(e.name, branch++);
  const size = branch;
  const m = new Float64Array(size * size);
  for (let i = 0; i < layout.nodeCount; i++) m[i * size + i] += GMIN;
  const resistanceOf = (e: Element): number | null => {
    if (e.kind === "R") return e.r;
    if (e.kind === "SW") return gates[e.gate] ? e.ron : e.roff;
    if (e.kind === "D") return diodesOn[e.name] ? e.ron : e.roff;
    return null;
  };
  for (const e of els) {
    const a = layout.idx(e.a);
    const b = layout.idx(e.b);
    const r = resistanceOf(e);
    if (r !== null) {
      stampG(m, size, a, b, 1 / r);
      continue;
    }
    if (e.kind === "V" || e.kind === "C") {
      const k = branchOf.get(e.name)!;
      if (a >= 0) {
        m[a * size + k] += 1;
        m[k * size + a] += 1;
      }
      if (b >= 0) {
        m[b * size + k] -= 1;
        m[k * size + b] -= 1;
      }
    } else if (e.kind === "X") {
      const k = branchOf.get(e.name)!;
      const c = layout.idx(e.c);
      const d = layout.idx(e.d);
      for (const [node, coef] of [
        [a, 1],
        [b, -1],
        [c, -e.n],
        [d, e.n],
      ] as [number, number][]) {
        if (node < 0) continue;
        m[node * size + k] += coef;
        m[k * size + node] += coef;
      }
    }
  }
  const lu = luFactor(m, size);
  const nodeV = (x: Float64Array, name: string) => (name === "0" ? 0 : x[layout.idx(name)]);

  // Solve for one excitation: unit state j (or j = -1: the sources alone).
  const excite = (j: number) => {
    const rhs = new Float64Array(size);
    states.forEach((s, k) => {
      const val = k === j ? 1 : 0;
      if (s.kind === "C") rhs[branchOf.get(s.name)!] = val;
      else stampI(rhs, layout.idx(s.a), layout.idx(s.b), val);
    });
    if (j < 0) {
      for (const e of els) {
        if (e.kind === "V") rhs[branchOf.get(e.name)!] = typeof e.v === "number" ? e.v : e.v(0);
        if (e.kind === "D" && diodesOn[e.name]) stampI(rhs, layout.idx(e.a), layout.idx(e.b), -e.vf / e.ron);
      }
    }
    luSolve(lu, rhs);
    const deriv = new Float64Array(nStates);
    states.forEach((s, k) => {
      if (s.kind === "C") deriv[k] = rhs[branchOf.get(s.name)!] / s.c;
      else deriv[k] = (nodeV(rhs, s.a) - nodeV(rhs, s.b)) / s.l;
    });
    const ys = outputs.map((spec) => {
      if (spec.startsWith("v:")) {
        const body = spec.slice(2);
        const dash = body.indexOf("-");
        return dash > 0 ? nodeV(rhs, body.slice(0, dash)) - nodeV(rhs, body.slice(dash + 1)) : nodeV(rhs, body);
      }
      const name = spec.slice(2);
      const e = els.find((x) => x.name === name)!;
      const v = nodeV(rhs, e.a) - nodeV(rhs, e.b);
      if (e.kind === "L") {
        const k = states.indexOf(e);
        return k === j ? 1 : 0;
      }
      if (e.kind === "C" || e.kind === "V" || e.kind === "X") return rhs[branchOf.get(e.name)!];
      if (e.kind === "D" && diodesOn[e.name]) return (v - (j < 0 ? e.vf : 0)) / e.ron;
      return v / resistanceOf(e)!;
    });
    return { deriv, ys };
  };

  const A = new Float64Array(nStates * nStates);
  const C = new Float64Array(outputs.length * nStates);
  for (let j = 0; j < nStates; j++) {
    const { deriv, ys } = excite(j);
    for (let i = 0; i < nStates; i++) A[i * nStates + j] = deriv[i];
    for (let i = 0; i < outputs.length; i++) C[i * nStates + j] = ys[i];
  }
  const src = excite(-1);
  return { states: states.map((s) => s.name), n: nStates, A, b: src.deriv, C, e: Float64Array.from(src.ys), outputs };
}

/** Steady state of dx/dt = A x + b: x = −A⁻¹ b. */
export function steadyState(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const negB = b.map((v) => -v);
  return solveReal(A, n, negB);
}
