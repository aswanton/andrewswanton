// Runs off the main thread: finds the operating point, gets the plant (averaged or measured),
// designs the compensators, then simulates the closed loop through a load step.

import { pfcPlants, pwmModel } from "./average";
import { logSpace, sampleResponse, type Compensator, type FreqResponse } from "./control";
import { analysisKey, design, loopGain, type Analysis, type Reply, type Request } from "./loop";
import { findOperatingPoint, freqOf, measurePlant, runClosedLoop, type OperatingPoint, type RunPlan } from "./simulate";
import { TOPOLOGIES, type P, type Topology } from "./topologies";

/** Put a measured response on a display grid, flat below its lowest measured frequency. */
function extend(r: FreqResponse, f0: number): FreqResponse {
  const f1 = r.f[r.f.length - 1];
  const f = logSpace(f0, f1, 260);
  const re = new Float64Array(f.length);
  const im = new Float64Array(f.length);
  let first = 0;
  f.forEach((fk, k) => {
    const v = sampleResponse(r, fk);
    re[k] = v.re;
    im[k] = v.im;
    if (fk < r.f[0]) first = k + 1;
  });
  return { f, re, im, valid: [first, f.length - 1] };
}

function analyse(t: Topology, p: P): Analysis {
  const key = analysisKey(t, p);
  if (t.family === "pfc") {
    const pl = pfcPlants(p);
    return {
      key,
      op: { vc: 0, state: { Co: p.vout }, vout: p.vout, ok: true, sf: 0 },
      plants: { i: pl.current(logSpace(10, p.fs / 2, 320)), v: pl.voltage(logSpace(0.1, 1000, 320)) },
      measured: false,
      fsw: p.fs,
    };
  }
  if (t.family === "resonant") {
    const op = findOperatingPoint(t, p, {}, 2.5);
    return { key, op, plants: { v: extend(measurePlant(t, p, op), 10) }, measured: true, fsw: freqOf(p, op.vc) };
  }
  const model = pwmModel(t, p);
  const avg = { duty: model.op.duty, vmax: model.op.vmax, ok: model.op.ok };
  if (p.plant === 1) {
    const op = findOperatingPoint(t, p, model.op.initial, model.op.vc, model.op.sf);
    return { key, op, plants: { v: extend(measurePlant(t, p, op), 10) }, measured: true, avg, fsw: p.fs };
  }
  const op: OperatingPoint = { vc: model.op.vc, state: model.op.initial, vout: p.vout, ok: model.op.ok, sf: model.op.sf };
  return { key, op, plants: { v: model.plant(logSpace(10, p.fs / 2, 320)) }, measured: false, avg, fsw: p.fs };
}

function plan(t: Topology, p: P, a: Analysis, comps: Record<string, Compensator>): RunPlan {
  if (t.family === "pfc") {
    const tEnd = 16 / p.fline;
    return { tEnd, tDown: 0.2 * tEnd, tUp: 0.45 * tEnd };
  }
  const T = 1 / a.fsw;
  const fc = loopGain(comps.v, a.plants.v).margins.fc ?? p["v.fc"] ?? 1e3;
  const seg = Math.min(2500 * T, Math.max(150 * T, 10 / fc));
  const tEnd = seg / 0.35;
  return { tEnd, tDown: 0.35 * tEnd, tUp: 0.7 * tEnd };
}

self.onmessage = (event: MessageEvent<Request>) => {
  const { id, topo, p, cache } = event.data;
  const post = (r: Reply) => (self as unknown as Worker).postMessage(r);
  try {
    const t = TOPOLOGIES.find((x) => x.id === topo)!;
    const key = analysisKey(t, p);
    const analysis = cache && cache.key === key ? cache : analyse(t, p);
    const comps = design(t, p, analysis.plants);
    post({ type: "plant", id, analysis, comps });
    const pl = plan(t, p, analysis, comps);
    const result = runClosedLoop(t, p, comps, pl, analysis.op);
    post({ type: "run", id, result, plan: pl });
  } catch (err) {
    post({ type: "error", id, message: err instanceof Error ? err.message : String(err) });
  }
};
