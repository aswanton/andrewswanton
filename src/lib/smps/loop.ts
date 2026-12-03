// Shared between the page and the worker: message shapes, the compensator design from the
// parameters, and the loop gain with its margins.

import { compResponse, kFactor, margins, unwrapPhase, type CompType, type Compensator, type FreqResponse } from "./control";
import { cabs, cmul } from "./linalg";
import type { OperatingPoint, RunPlan, RunResult } from "./simulate";
import type { P, Topology } from "./topologies";

export interface Analysis {
  key: string;
  op: OperatingPoint;
  plants: Record<string, FreqResponse>;
  measured: boolean;
  /** The averaged model's operating point, for PWM converters. */
  avg?: { duty: number; vmax: number; ok: boolean };
  /** Switching frequency at the operating point. */
  fsw: number;
}

export interface Request {
  id: number;
  topo: string;
  p: P;
  cache?: Analysis;
}

export type Reply =
  | { type: "plant"; id: number; analysis: Analysis; comps: Record<string, Compensator> }
  | { type: "run"; id: number; result: RunResult; plan: RunPlan }
  | { type: "error"; id: number; message: string };

const TYPES: CompType[] = ["I", "I", "II", "III"];

/** Everything the operating point and plant depend on (not the loop design or the load step). */
export function analysisKey(t: Topology, p: P) {
  const keep = Object.keys(p)
    .filter((k) => !k.startsWith("v.") && !k.startsWith("i.") && k !== "step")
    .sort();
  return t.id + JSON.stringify(keep.map((k) => [k, p[k]]));
}

export function design(t: Topology, p: P, plants: Record<string, FreqResponse>): Record<string, Compensator> {
  const comps: Record<string, Compensator> = {};
  for (const loop of t.loops) {
    const k = (s: string) => p[`${loop.id}.${s}`];
    const type = TYPES[k("type")] ?? "II";
    comps[loop.id] =
      k("auto") === 1
        ? kFactor(plants[loop.id], type, k("fc"), k("pm"))
        : { type, fi: k("fi"), fz1: k("fz1"), fp1: k("fp1"), fz2: k("fz2"), fp2: k("fp2") };
  }
  return comps;
}

/** Loop gain T = Gc · plant on the plant's grid, with its margins. */
export function loopGain(c: Compensator, plant: FreqResponse) {
  const n = plant.f.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const mag = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const g = cmul(compResponse(c, plant.f[k]), { re: plant.re[k], im: plant.im[k] });
    re[k] = g.re;
    im[k] = g.im;
    mag[k] = cabs(g);
  }
  const phase = unwrapPhase(re, im);
  return { re, im, mag, phase, margins: margins(plant.f, mag, phase) };
}

