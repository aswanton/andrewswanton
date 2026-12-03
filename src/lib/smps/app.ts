// The page: converter tabs, parameter controls, and everything drawn from the worker's results.

import { tankGain } from "./average";
import { compResponse, logSpace, opAmpNetwork, unwrapPhase, type Compensator } from "./control";
import { cabs } from "./linalg";
import { analysisKey, loopGain, type Analysis, type Reply, type Request } from "./loop";
import { drawBode, drawGain, drawWaves, eng, type BodeCurve, type WaveSeries } from "./plot";
import { feedback, opAmp, powerStage } from "./schematic";
import type { RunPlan, RunResult } from "./simulate";
import { TOPOLOGIES, defaults, type P, type Param } from "./topologies";

interface Els {
  tabs: HTMLElement;
  title: HTMLElement;
  tagline: HTMLElement;
  status: HTMLElement;
  schematic: HTMLElement;
  blocks: HTMLElement;
  readouts: HTMLElement;
  warnings: HTMLElement;
  controls: HTMLElement;
  loopTabs: HTMLElement;
  bode: HTMLCanvasElement;
  bodeNote: HTMLElement;
  comp: HTMLElement;
  opamp: HTMLElement;
  overview: HTMLCanvasElement;
  detail: HTMLCanvasElement;
  detailTitle: HTMLElement;
  gainBox: HTMLElement;
  gain: HTMLCanvasElement;
  notes: HTMLElement;
  reset: HTMLButtonElement;
}

const COLORS = { loop: "#1d2226", plant: "#2f5f86", comp: "#3d7a4a" };

export function startApp(els: Els) {
  const state = {
    topo: TOPOLOGIES[0],
    params: new Map<string, P>(),
    loop: "v",
    analysis: null as Analysis | null,
    comps: null as Record<string, Compensator> | null,
    run: null as { result: RunResult; plan: RunPlan } | null,
    cursors: new Map<HTMLCanvasElement, number | null>(),
  };
  const cache = new Map<string, Analysis>();
  let worker: Worker | null = null;
  let busy = false;
  let reqId = 0;
  let timer = 0;
  let started = 0;

  const P = () => state.params.get(state.topo.id)!;
  for (const t of TOPOLOGIES) state.params.set(t.id, defaults(t));

  // ---------- Tabs ----------

  els.tabs.innerHTML = TOPOLOGIES.map(
    (t) => `<button type="button" role="tab" data-topo="${t.id}"><span class="tab-name">${t.name}</span><span class="tab-tag">${t.tagline}</span></button>`,
  ).join("");
  els.tabs.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-topo]");
    if (b) select(b.dataset.topo!);
  });
  els.reset.addEventListener("click", () => {
    state.params.set(state.topo.id, defaults(state.topo));
    buildControls();
    refresh(true);
  });

  function select(id: string) {
    const t = TOPOLOGIES.find((x) => x.id === id) ?? TOPOLOGIES[0];
    state.topo = t;
    state.loop = t.loops[t.loops.length - 1].id;
    state.analysis = null;
    state.comps = null;
    state.run = null;
    if (location.hash !== `#${t.id}`) history.replaceState(null, "", `#${t.id}`);
    for (const b of els.tabs.querySelectorAll<HTMLButtonElement>("[data-topo]")) b.setAttribute("aria-selected", String(b.dataset.topo === t.id));
    els.title.textContent = t.name;
    els.tagline.textContent = t.tagline;
    els.notes.innerHTML = t.notes;
    els.loopTabs.innerHTML =
      t.loops.length > 1
        ? t.loops.map((l) => `<button type="button" data-loop="${l.id}" aria-pressed="${l.id === state.loop}">${l.name}</button>`).join("")
        : "";
    els.gainBox.hidden = t.family !== "resonant";
    buildControls();
    refresh(true);
  }

  els.loopTabs.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-loop]");
    if (!b) return;
    state.loop = b.dataset.loop!;
    for (const x of els.loopTabs.querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
    drawLoop();
  });

  // ---------- Controls ----------

  const toSlider = (q: Param, v: number) => (q.log ? (Math.log(v) - Math.log(q.min)) / (Math.log(q.max) - Math.log(q.min)) : (v - q.min) / (q.max - q.min));
  const fromSlider = (q: Param, x: number) => {
    const v = q.log ? Math.exp(Math.log(q.min) + x * (Math.log(q.max) - Math.log(q.min))) : q.min + x * (q.max - q.min);
    return roundNice(v, q);
  };

  function roundNice(v: number, q: Param) {
    if (q.unit === "%" || q.unit === "°") return Math.round(v);
    const mag = 10 ** Math.floor(Math.log10(Math.abs(v) || 1));
    return Math.round((v / mag) * 100) / 100 * mag;
  }

  function show(q: Param, v: number) {
    if (q.unit === "%") return `${Math.round(v)} %`;
    if (q.unit === "°") return `${Math.round(v)}°`;
    if (q.unit === ":1") return `${+v.toPrecision(3)} : 1`;
    if (q.unit === "× off slope") return `${v.toFixed(2)} ×`;
    if (q.unit === "V rms") return `${eng(v, "V")} rms`;
    return eng(v, q.unit);
  }

  /** Parse "4.7u", "4.7 µH", "200k", "1e-6". */
  function parse(text: string): number | null {
    const m = text.trim().replace(",", ".").match(/^([-+]?\d*\.?\d+(?:e[-+]?\d+)?)\s*([pnuµmkMG]?)/i);
    if (!m) return null;
    const scale: Record<string, number> = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, "": 1 };
    const s = m[2] === "m" || m[2] === "M" ? m[2] : m[2].toLowerCase() === "k" ? "k" : m[2].toLowerCase();
    return Number(m[1]) * (scale[s] ?? 1);
  }

  function buildControls() {
    const t = state.topo;
    const groups = [...new Set(t.params.map((q) => q.group))];
    els.controls.innerHTML = groups
      .map((g) => {
        const rows = t.params
          .filter((q) => q.group === g)
          .map((q) => {
            const id = `q-${q.key.replace(".", "-")}`;
            const hint = q.hint ? `<p class="hint">${q.hint}</p>` : "";
            if (q.choices) {
              const opts = q.choices
                .map(([v, name]) => `<button type="button" data-v="${v}">${name}</button>`)
                .join("");
              return `<div class="row choice" data-key="${q.key}"><span class="row-label">${q.label}</span><div class="seg" role="group" aria-label="${q.label}">${opts}</div>${hint}</div>`;
            }
            return `<div class="row" data-key="${q.key}"><label class="row-label" for="${id}">${q.label}</label><input class="num" type="text" inputmode="decimal" aria-label="${q.label} value" spellcheck="false"/><input id="${id}" type="range" min="0" max="1000" step="1"/>${hint}</div>`;
          })
          .join("");
        return `<fieldset class="group"><legend>${g}</legend>${rows}</fieldset>`;
      })
      .join("");
    syncControls();
  }

  function syncControls() {
    const p = P();
    for (const row of els.controls.querySelectorAll<HTMLElement>(".row")) {
      const q = state.topo.params.find((x) => x.key === row.dataset.key)!;
      row.hidden = q.show ? !q.show(p) : false;
      const v = p[q.key];
      if (q.choices) {
        for (const b of row.querySelectorAll<HTMLButtonElement>("button")) b.setAttribute("aria-pressed", String(Number(b.dataset.v) === v));
      } else {
        const range = row.querySelector<HTMLInputElement>("input[type=range]")!;
        const num = row.querySelector<HTMLInputElement>(".num")!;
        range.value = String(Math.round(toSlider(q, v) * 1000));
        if (document.activeElement !== num) num.value = show(q, v);
      }
    }
    // Hide the groups whose rows are all hidden.
    for (const fs of els.controls.querySelectorAll<HTMLFieldSetElement>("fieldset")) fs.hidden = [...fs.querySelectorAll<HTMLElement>(".row")].every((r) => r.hidden);
  }

  function setParam(key: string, v: number) {
    const p = P();
    const loopKey = key.match(/^([vi])\.(fi|fz1|fp1|fz2|fp2)$/);
    // Touching a pole or zero means designing by hand.
    if (loopKey) p[`${loopKey[1]}.auto`] = 0;
    // Switching to manual starts from the current automatic design.
    if (/^[vi]\.auto$/.test(key) && v === 0 && p[key] === 1 && state.comps) {
      const c = state.comps[key[0]];
      if (c) Object.assign(p, { [`${key[0]}.fi`]: c.fi, [`${key[0]}.fz1`]: c.fz1, [`${key[0]}.fp1`]: c.fp1, [`${key[0]}.fz2`]: c.fz2, [`${key[0]}.fp2`]: c.fp2 });
    }
    p[key] = v;
    syncControls();
    refresh(false);
  }

  els.controls.addEventListener("input", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.type !== "range") return;
    const row = input.closest<HTMLElement>(".row")!;
    const q = state.topo.params.find((x) => x.key === row.dataset.key)!;
    setParam(q.key, fromSlider(q, Number(input.value) / 1000));
  });
  els.controls.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    if (!input.classList.contains("num")) return;
    const row = input.closest<HTMLElement>(".row")!;
    const q = state.topo.params.find((x) => x.key === row.dataset.key)!;
    const v = parse(input.value);
    if (v === null || !(v > 0 || (q.min <= 0 && v >= 0))) {
      input.value = show(q, P()[q.key]);
      return;
    }
    setParam(q.key, Math.min(q.max, Math.max(q.min, v)));
    input.value = show(q, P()[q.key]);
  });
  els.controls.addEventListener("keydown", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.classList?.contains("num") && e.key === "Enter") input.blur();
  });
  els.controls.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".seg button");
    if (!b) return;
    const row = b.closest<HTMLElement>(".row")!;
    setParam(row.dataset.key!, Number(b.dataset.v));
  });

  // ---------- Worker ----------

  function spawn() {
    const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<Reply>) => receive(e.data);
    w.onerror = (e) => {
      busy = false;
      setStatus(`The simulation stopped: ${e.message}`, false);
    };
    return w;
  }

  function refresh(now: boolean) {
    els.schematic.innerHTML = powerStage(state.topo, P());
    els.blocks.innerHTML = feedback(state.topo, P());
    clearTimeout(timer);
    timer = window.setTimeout(send, now ? 0 : 160);
  }

  function send() {
    const t = state.topo;
    const p = { ...P() };
    const id = ++reqId;
    if (busy && worker) {
      worker.terminate();
      worker = null;
    }
    worker ??= spawn();
    busy = true;
    started = performance.now();
    setStatus(t.family === "resonant" || p.plant === 1 ? "Finding the operating point and measuring the loop…" : "Simulating…", true);
    const req: Request = { id, topo: t.id, p, cache: cache.get(analysisKey(t, p)) };
    worker.postMessage(req);
  }

  function receive(msg: Reply) {
    if (msg.id !== reqId) return;
    if (msg.type === "error") {
      busy = false;
      setStatus(`The simulation failed: ${msg.message}`, false);
      return;
    }
    if (msg.type === "plant") {
      state.analysis = msg.analysis;
      state.comps = msg.comps;
      cache.set(msg.analysis.key, msg.analysis);
      if (cache.size > 40) cache.delete(cache.keys().next().value!);
      setStatus("Simulating the load step…", true);
      drawLoop();
      drawGainPlot();
      return;
    }
    busy = false;
    state.run = { result: msg.result, plan: msg.plan };
    const simTime = msg.plan.tEnd;
    setStatus(`${eng(simTime, "s")} of circuit time, simulated in ${eng((performance.now() - started) / 1000, "s", 2)}`, false);
    drawWaves2();
    drawReadouts();
    drawGainPlot();
  }

  function setStatus(text: string, working: boolean) {
    els.status.textContent = text;
    els.status.classList.toggle("working", working);
  }

  // ---------- Loop gain ----------

  function drawLoop() {
    const a = state.analysis;
    const comps = state.comps;
    if (!a || !comps) return;
    const t = state.topo;
    const p = P();
    const id = t.loops.some((l) => l.id === state.loop) ? state.loop : t.loops[0].id;
    const plant = a.plants[id];
    const c = comps[id];
    const T = loopGain(c, plant);
    const n = plant.f.length;
    const gm = new Float64Array(n);
    const gre = new Float64Array(n);
    const gim = new Float64Array(n);
    const pm = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      const g = compResponse(c, plant.f[k]);
      gre[k] = g.re;
      gim[k] = g.im;
      gm[k] = cabs(g);
      pm[k] = Math.hypot(plant.re[k], plant.im[k]);
    }
    const curves: BodeCurve[] = [
      { label: "loop gain T", color: COLORS.loop, width: 2.2, f: plant.f, mag: T.mag, phase: T.phase },
      { label: "plant", color: COLORS.plant, width: 1.3, f: plant.f, mag: pm, phase: unwrapPhase(plant.re, plant.im) },
      { label: "compensator", color: COLORS.comp, width: 1.3, dash: [5, 3], f: plant.f, mag: gm, phase: unwrapPhase(gre, gim) },
    ];
    const measuredFrom = plant.valid ? plant.f[plant.valid[0]] : null;
    const draw = () => drawBode(els.bode, curves, { f0: plant.f[0], f1: plant.f[n - 1], ...T.margins, measuredFrom, cursor: state.cursors.get(els.bode) ?? null });
    bodeDraw = draw;
    draw();

    const loopName = t.loops.find((l) => l.id === id)!.name.toLowerCase();
    const src = a.measured
      ? "Plant measured from the simulation by injecting sine waves into the open-loop control voltage."
      : t.family === "pfc"
        ? id === "i"
          ? "Plant: the boost inductor's current from duty, with the output held up by its capacitor."
          : "Plant: power balance into the output capacitor and load, averaged over the line cycle."
        : p.mode === 1
          ? "Plant: state-space averaged model with Ridley's sampled current loop."
          : "Plant: state-space averaged model of the power stage (continuous conduction).";
    els.bodeNote.textContent = `${t.loops.length > 1 ? `The ${loopName}. ` : ""}${src}`;

    const typeName = { I: "Type I", II: "Type II", III: "Type III" }[c.type];
    const zp: string[] = [`integrator f<sub>I</sub> ${eng(c.fi, "Hz")}`];
    if (c.type !== "I") zp.push(`zero ${eng(c.fz1, "Hz")}`, `pole ${eng(c.fp1, "Hz")}`);
    if (c.type === "III") zp.push(`zero ${eng(c.fz2, "Hz")}`, `pole ${eng(c.fp2, "Hz")}`);
    const auto = p[`${id}.auto`] === 1;
    let why = "";
    const pmGot = T.margins.pm;
    const pmWant = p[`${id}.pm`];
    if (auto && pmGot != null && Math.abs(pmGot - pmWant) > 5) {
      why =
        pmGot > pmWant
          ? ` <span class="aside">The margin comes out above the ${pmWant}° asked for: the plant's phase at crossover already leaves that much, even with the least boost a ${typeName} gives.</span>`
          : ` <span class="aside">The margin falls short of the ${pmWant}° asked for: the plant loses more phase at crossover than a ${typeName} can give back${c.type === "III" ? "" : " (try Type III, or a lower crossover)"}.</span>`;
    }
    els.comp.innerHTML = `<p><b>${typeName}</b>${auto ? " by the k-factor method" : ", placed by hand"}: ${zp.join(", ")}.${why}</p>`;
    const H = t.family === "pfc" ? (id === "v" ? 2.5 / p.vout : 0) : Math.min(1.25, 0.8 * p.vout) / p.vout;
    const net = opAmpNetwork(H > 0 ? { ...c, fi: c.fi * H } : c, 10e3);
    els.opamp.innerHTML = opAmp(c.type === "I" ? 1 : c.type === "II" ? 2 : 3, net, H);
  }
  let bodeDraw: (() => void) | null = null;

  // ---------- Waveforms ----------

  let wavesDraw: (() => void) | null = null;

  function drawWaves2() {
    const r = state.run;
    if (!r) return;
    const t = state.topo;
    const { overview, detail, steps } = r.result;
    const ov: WaveSeries[] = t.overview.map((tr, j) => ({
      label: tr.label,
      unit: tr.unit,
      color: tr.color,
      panel: tr.panel,
      rec: { kind: "buckets", t0: overview.t0, t1: overview.t1, min: overview.min[j], max: overview.max[j] },
    }));
    const det: WaveSeries[] = t.detail.map((tr, j) => ({
      label: tr.label,
      unit: tr.unit,
      color: tr.color,
      panel: tr.panel,
      rec: detail.kind === "raw" ? { kind: "raw", t: detail.t, v: detail.v[j] } : { kind: "buckets", t0: detail.t0, t1: detail.t1, min: detail.min[j], max: detail.max[j] },
    }));
    const dt0 = detail.kind === "raw" ? detail.t[0] : detail.t0;
    const dt1 = detail.kind === "raw" ? detail.t[detail.t.length - 1] : detail.t1;
    const marks = [
      { t: steps[0], label: "load drops" },
      { t: steps[1], label: "load returns" },
    ];
    const panels = new Set(t.detail.map((x) => x.panel)).size;
    els.detail.style.height = `${Math.max(240, panels * 92 + 30)}px`;
    els.detailTitle.textContent =
      t.family === "pfc" ? "One line cycle at full load" : `The last few switching cycles (${eng(1 / (r.result.meas.fsw ?? P().fs), "s")} each)`;
    wavesDraw = () => {
      drawWaves(els.overview, ov, { t0: overview.t0, t1: overview.t1, marks, cursor: state.cursors.get(els.overview) ?? null });
      drawWaves(els.detail, det, { t0: dt0, t1: dt1, cursor: state.cursors.get(els.detail) ?? null });
    };
    wavesDraw();
  }

  // ---------- Resonant tank gain ----------

  let gainDraw: (() => void) | null = null;

  function drawGainPlot() {
    const t = state.topo;
    if (t.family !== "resonant") return;
    const p = P();
    const f = logSpace(p.fmin * 0.5, p.fmax * 1.3, 300);
    const loads: [number, string, string][] = [
      [0.1, "10 % load", "#9aa7b0"],
      [0.5, "50 %", "#6f8fa8"],
      [1, "full load", "#2f5f86"],
      [1.5, "150 %", "#c2412d"],
    ];
    const curves = loads.map(([k, label, color]) => {
      const r = p.vout / (p.iout * k);
      return { label, color, f, g: f.map((fk) => tankGain(t, p, fk, r)) };
    });
    const need = (p.n * (p.vout + 1.0)) / (p.vin / 2);
    const fop = state.run?.result.meas.fsw ?? state.analysis?.fsw ?? p.fmax;
    gainDraw = () => drawGain(els.gain, curves, { f0: f[0], f1: f[f.length - 1], need, fop, fmin: p.fmin, fmax: p.fmax, cursor: state.cursors.get(els.gain) ?? null });
    gainDraw();
  }

  // ---------- Readouts ----------

  function drawReadouts() {
    const r = state.run;
    const a = state.analysis;
    if (!r || !a || !state.comps) return;
    const t = state.topo;
    const p = P();
    const m = r.result.meas;
    const rows: [string, string, string?][] = [];
    const pct = (x: number) => `${(x * 100).toFixed(1)} %`;
    rows.push(["Output", eng(m.vout, "V", 4)]);
    rows.push(["Ripple", `${eng(m.ripple, "V")} p–p`]);
    rows.push(["Efficiency", Number.isFinite(m.eff) ? pct(m.eff) : "—", `${eng(m.pin, "W")} in, ${eng(m.pout, "W")} out`]);
    if (t.family === "pwm") {
      rows.push(["Duty", pct(m.duty)]);
      rows.push(["Conduction", m.dcm > 0.03 ? "Discontinuous" : "Continuous", m.dcm > 0.03 ? `rectifier idle ${pct(m.dcm)} of the time` : undefined]);
      rows.push(["Peak switch current", eng(m.ipk, "A")]);
    }
    if (t.family === "resonant") {
      rows.push(["Switching frequency", eng(m.fsw, "Hz")]);
      rows.push(["Soft switching", m.zvs < 0.05 ? "Zero-voltage" : "Hard", m.zvs < 0.05 ? "the half-bridge swings fully in the dead time" : `switches turn on at ${pct(m.zvs)} of Vin`]);
      rows.push(["Peak tank current", eng(m.ipk, "A")]);
    }
    if (t.family === "pfc") {
      rows.push(["Power factor", m.pf.toFixed(3)]);
      rows.push(["Line current THD", pct(m.thd)]);
      rows.push(["Line current", `${eng(m.irms, "A")} rms`]);
    }
    rows.push(["Load step", `+${eng(Math.max(0, m.overshoot), "V")} / −${eng(Math.max(0, m.undershoot), "V")}`, `load to ${p.step} % and back`]);
    for (const l of t.loops) {
      const g = loopGain(state.comps[l.id], a.plants[l.id]).margins;
      const pre = t.loops.length > 1 ? `${l.name}: ` : "";
      rows.push([`${pre}crossover`, g.fc ? eng(g.fc, "Hz") : "none"]);
      rows.push([`${pre}phase margin`, g.pm != null ? `${g.pm.toFixed(0)}°` : "—", undefined]);
      rows.push([`${pre}gain margin`, g.gm != null ? `${g.gm.toFixed(1)} dB` : "∞"]);
    }
    els.readouts.innerHTML = rows
      .map(([k, v, sub]) => `<div class="ro"><span class="ro-k">${k}</span><span class="ro-v">${v}</span>${sub ? `<span class="ro-s">${sub}</span>` : ""}</div>`)
      .join("");

    // Warnings.
    const warn: string[] = [...r.result.warnings];
    if (a.avg && !a.avg.ok) warn.push(`The averaged model says ${eng(p.vout, "V")} is out of reach (at most ${eng(a.avg.vmax, "V")} within the duty limit).`);
    if (!a.measured && t.family === "pwm" && m.dcm > 0.05)
      warn.push(`The converter runs discontinuous (the rectifier is idle ${pct(m.dcm)} of the time), but the averaged plant assumes continuous conduction. Set the plant model to “Measured” to see the real one.`);
    if (t.family === "pwm" && p.mode === 1 && m.duty > 0.5 && p.se < 0.5) warn.push("Peak current mode above 50 % duty with slope compensation under 0.5: expect subharmonic oscillation (alternate cycles long and short).");
    if (t.family === "resonant" && !a.op.ok) warn.push(`The tank can't make ${eng(p.vout, "V")} between ${eng(p.fmin, "Hz")} and ${eng(p.fmax, "Hz")}: widen the frequency range or change the tank.`);
    for (const l of t.loops) {
      const lg = loopGain(state.comps[l.id], a.plants[l.id]);
      const g = lg.margins;
      const pre = t.loops.length > 1 ? `The ${l.name.toLowerCase()}` : "The loop";
      if (g.fc == null) {
        if (lg.mag[lg.mag.length - 1] > 1) warn.push(`${pre} gain is still above 0 dB at the top of the plot: there is no crossover, so it can't regulate cleanly and will oscillate.`);
        else warn.push(`${pre} gain never reaches 0 dB: it will regulate, but slowly.`);
      }
      if (g.pm != null && g.pm < 0) warn.push(`${pre} has negative phase margin: it is unstable.`);
      else if (g.pm != null && g.pm < 30) warn.push(`${pre} has only ${g.pm.toFixed(0)}° of phase margin: expect ringing after the load step.`);
      if (g.gm != null && g.gm < 0) warn.push(`${pre} has gain above 0 dB where the phase reaches −180°: it is unstable.`);
    }
    els.warnings.innerHTML = warn.map((w) => `<p>${w}</p>`).join("");
    els.warnings.hidden = !warn.length;
  }

  // ---------- Cursors and resizing ----------

  for (const c of [els.bode, els.overview, els.detail, els.gain]) {
    const redraw = () => (c === els.bode ? bodeDraw : c === els.gain ? gainDraw : wavesDraw)?.();
    c.addEventListener("pointermove", (e) => {
      const rect = c.getBoundingClientRect();
      const left = c === els.bode ? 52 : c === els.gain ? 44 : 62;
      const x = (e.clientX - rect.left - left) / (rect.width - left - 12);
      state.cursors.set(c, x >= 0 && x <= 1 ? x : null);
      redraw();
    });
    c.addEventListener("pointerleave", () => {
      state.cursors.set(c, null);
      redraw();
    });
  }
  let raf = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      bodeDraw?.();
      wavesDraw?.();
      gainDraw?.();
    });
  }).observe(els.bode.parentElement!.parentElement!);

  window.addEventListener("hashchange", () => select(location.hash.slice(1)));
  select(location.hash.slice(1) || TOPOLOGIES[0].id);
}
