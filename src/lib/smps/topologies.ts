// The built-in converters: their adjustable values, netlists, how they're controlled, what
// to plot, and a short explanation of each.

import { Netlist } from "./solver";

export type P = Record<string, number>;

export interface Param {
  key: string;
  label: string;
  unit: string;
  group: "Source" | "Power stage" | "Load" | "Control" | "Compensator" | "Current loop" | "Voltage loop" | "Simulation";
  value: number;
  min: number;
  max: number;
  log?: boolean;
  /** Discrete choices instead of a slider. */
  choices?: [number, string][];
  /** Shown only when this returns true. */
  show?: (p: P) => boolean;
  hint?: string;
}

export interface Trace {
  probe: string;
  label: string;
  unit: string;
  panel: number;
  color: string;
}

export interface Interval {
  gates: Record<string, boolean>;
  diodes: Record<string, boolean>;
}

export interface PwmSpec {
  /** Gates driven by the PWM signal (both switches of a two-switch forward). */
  gates: string[];
  /** Synchronous rectifier gate, driven in antiphase with dead time when enabled. */
  sync?: (p: P) => string | null;
  /** The switch whose current peak current mode senses. */
  sense: string;
  /** Output rectifier diode, to spot discontinuous conduction. */
  rectifier: (p: P) => string | null;
  intervals: (p: P) => [Interval, Interval];
  dmax: number;
  steps: number;
}

export interface ResonantSpec {
  steps: number;
  /** Tank kind for the first-harmonic gain plot. */
  tank: "llc" | "lcc";
}

export interface LoopDef {
  /** Parameter key prefix, e.g. "v" for v.fc, v.pm… */
  id: string;
  name: string;
}

export interface Topology {
  id: string;
  name: string;
  tagline: string;
  family: "pwm" | "resonant" | "pfc";
  params: Param[];
  build(p: P, avg?: boolean): Netlist;
  /** Initial conditions not covered by the averaged steady state. */
  initial?(p: P): Record<string, number>;
  pwm?: PwmSpec;
  resonant?: ResonantSpec;
  loops: LoopDef[];
  detail: Trace[];
  overview: Trace[];
  /** Explanation shown beside the circuit (HTML). */
  notes: string;
}

// ---------- Shared parameter sets ----------

const INK = "#1d2226";
const BLUE = "#2f5f86";
const RED = "#c2412d";
const GREEN = "#3d7a4a";
const AMBER = "#b0782a";
const PURPLE = "#7a4c8a";

const yes = (key: string) => (p: P) => p[key] === 1;
const no = (key: string) => (p: P) => p[key] !== 1;

function loadParams(vout: number, iout: number, iMax: number): Param[] {
  return [
    { key: "vout", label: "Output voltage", unit: "V", group: "Load", value: vout, min: vout * 0.25, max: vout * 2.5, hint: "The set point: feedback divider ratio Vref / Vout." },
    { key: "iout", label: "Load current", unit: "A", group: "Load", value: iout, min: iMax / 200, max: iMax, log: true },
    { key: "step", label: "Load step to", unit: "%", group: "Load", value: 50, min: 5, max: 100, hint: "Partway through the run the load drops to this share of full load, then comes back." },
  ];
}

function loopParams(id: string, group: Param["group"], d: { type: number; fc: number; pm: number; fcMax: number; fcMin?: number }): Param[] {
  const manual = (p: P) => p[`${id}.auto`] !== 1;
  return [
    { key: `${id}.type`, label: "Compensator", unit: "", group, value: d.type, min: 1, max: 3, choices: [[1, "Type I"], [2, "Type II"], [3, "Type III"]] },
    { key: `${id}.auto`, label: "Design", unit: "", group, value: 1, min: 0, max: 1, choices: [[1, "Auto (k-factor)"], [0, "Manual"]], hint: "Auto places the poles and zeros for the crossover and margin below. Moving any of them switches to manual." },
    { key: `${id}.fc`, label: "Target crossover", unit: "Hz", group, value: d.fc, min: d.fcMin ?? d.fcMax / 1000, max: d.fcMax, log: true, show: (p) => p[`${id}.auto`] === 1 },
    { key: `${id}.pm`, label: "Target phase margin", unit: "°", group, value: d.pm, min: 20, max: 85, show: (p) => p[`${id}.auto`] === 1 },
    { key: `${id}.fi`, label: "Integrator gain fI", unit: "Hz", group, value: 1000, min: 0.01, max: 1e7, log: true, show: manual },
    { key: `${id}.fz1`, label: "Zero 1", unit: "Hz", group, value: 1000, min: 0.1, max: 1e7, log: true, show: (p) => manual(p) && p[`${id}.type`] >= 2 },
    { key: `${id}.fp1`, label: "Pole 1", unit: "Hz", group, value: 10000, min: 0.1, max: 1e7, log: true, show: (p) => manual(p) && p[`${id}.type`] >= 2 },
    { key: `${id}.fz2`, label: "Zero 2", unit: "Hz", group, value: 1000, min: 0.1, max: 1e7, log: true, show: (p) => manual(p) && p[`${id}.type`] === 3 },
    { key: `${id}.fp2`, label: "Pole 2", unit: "Hz", group, value: 10000, min: 0.1, max: 1e7, log: true, show: (p) => manual(p) && p[`${id}.type`] === 3 },
  ];
}

function pwmControl(d: { mode: number; vramp: number; ri: number; type: number; fc: number; pm: number; fs: number }): Param[] {
  return [
    { key: "mode", label: "Control mode", unit: "", group: "Control", value: d.mode, min: 0, max: 1, choices: [[0, "Voltage mode"], [1, "Peak current mode"]] },
    { key: "vramp", label: "PWM ramp", unit: "V", group: "Control", value: d.vramp, min: 0.2, max: 10, log: true, show: no("mode"), hint: "Modulator gain is 1 / ramp: a bigger ramp means less loop gain." },
    { key: "ri", label: "Current sense", unit: "V/A", group: "Control", value: d.ri, min: d.ri / 10, max: d.ri * 10, log: true, show: yes("mode") },
    { key: "se", label: "Slope compensation", unit: "× off slope", group: "Control", value: 0.5, min: 0, max: 2, show: yes("mode"), hint: "Below 0.5 the current loop goes unstable above 50 % duty: subharmonic oscillation." },
    { key: "plant", label: "Plant model", unit: "", group: "Control", value: 0, min: 0, max: 1, choices: [[0, "Averaged (CCM)"], [1, "Measured from simulation"]], hint: "Measured injects small sine waves into the open loop and reads the response, like a network analyser." },
    ...loopParams("v", "Compensator", { type: d.type, fc: d.fc, pm: d.pm, fcMax: d.fs / 3 }),
  ];
}

const fs = (value: number, min: number, max: number): Param => ({ key: "fs", label: "Switching frequency", unit: "Hz", group: "Power stage", value, min, max, log: true });

/** Output capacitor with ESR, and a load in two halves so part of it can be switched off. */
function outputStage(n: Netlist, p: P, node = "out") {
  n.R("Resr", node, "cx", p.esr).C("Co", "cx", "0", p.co, p.vout);
  const r = p.vout / p.iout;
  const s = Math.min(1, Math.max(0.01, p.step / 100));
  // Full load: RL1 ∥ RL2. The step disconnects RL2, leaving the share s.
  n.R("RL1", node, "0", r / s);
  if (s < 0.999) n.SW("SL", node, "ld", "LOAD", 1e-3, 1e9).R("RL2", "ld", "0", r / (1 - s));
}

const outCaps = (co: number, esr: number, coMax = 4700e-6): Param[] => [
  { key: "co", label: "Output capacitor", unit: "F", group: "Power stage", value: co, min: co / 50, max: coMax, log: true },
  { key: "esr", label: "Capacitor ESR", unit: "Ω", group: "Power stage", value: esr, min: 1e-4, max: 1, log: true, hint: "ESR adds a zero to the plant, and ripple at the output." },
];

// ---------- Buck ----------

const buck: Topology = {
  id: "buck",
  name: "Buck",
  tagline: "Step-down",
  family: "pwm",
  params: [
    { key: "vin", label: "Input voltage", unit: "V", group: "Source", value: 12, min: 4, max: 60 },
    fs(200e3, 20e3, 2e6),
    { key: "l", label: "Inductor", unit: "H", group: "Power stage", value: 4.7e-6, min: 0.2e-6, max: 220e-6, log: true },
    { key: "dcr", label: "Inductor DCR", unit: "Ω", group: "Power stage", value: 0.01, min: 1e-4, max: 1, log: true },
    ...outCaps(100e-6, 0.01),
    { key: "rds", label: "Switch on resistance", unit: "Ω", group: "Power stage", value: 0.01, min: 1e-3, max: 1, log: true },
    { key: "sync", label: "Rectifier", unit: "", group: "Power stage", value: 0, min: 0, max: 1, choices: [[0, "Diode"], [1, "Synchronous"]] },
    ...loadParams(3.3, 5, 20),
    ...pwmControl({ mode: 0, vramp: 1, ri: 0.1, type: 3, fc: 20e3, pm: 55, fs: 200e3 }),
  ],
  build(p, avg) {
    const n = new Netlist();
    n.V("Vin", "in", "0", p.vin).SW("S1", "in", "sw", "G", p.rds);
    if (p.sync === 1) n.SW("S2", "sw", "0", "GL", p.rds).D("D1", "0", "sw", 0.8);
    else n.D("D1", "0", "sw", 0.45, 0.01);
    n.L("L1", "sw", "lx", p.l).R("Rdcr", "lx", "out", p.dcr);
    outputStage(n, p);
    void avg;
    return n;
  },
  pwm: {
    gates: ["G"],
    sync: (p) => (p.sync === 1 ? "GL" : null),
    sense: "S1",
    rectifier: (p) => (p.sync === 1 ? null : "D1"),
    intervals: (p) =>
      p.sync === 1
        ? [
            { gates: { G: true, GL: false }, diodes: { D1: false } },
            { gates: { G: false, GL: true }, diodes: { D1: false } },
          ]
        : [
            { gates: { G: true }, diodes: { D1: false } },
            { gates: { G: false }, diodes: { D1: true } },
          ],
    dmax: 0.95,
    steps: 200,
  },
  loops: [{ id: "v", name: "Voltage loop" }],
  detail: [
    { probe: "v:sw", label: "Switch node", unit: "V", panel: 0, color: INK },
    { probe: "i:L1", label: "Inductor current", unit: "A", panel: 1, color: RED },
    { probe: "v:out", label: "Output", unit: "V", panel: 2, color: BLUE },
  ],
  overview: [
    { probe: "v:out", label: "Output", unit: "V", panel: 0, color: BLUE },
    { probe: "i:L1", label: "Inductor current", unit: "A", panel: 1, color: RED },
  ],
  notes: `<p>The switch chops the input into a square wave at the switch node, and the LC filter
  averages it: <b>V<sub>out</sub> = D · V<sub>in</sub></b>. While the switch is on the inductor current
  ramps up; when it is off the diode (or the synchronous switch) carries it and it ramps down.</p>
  <p>To the control loop the power stage is a second-order LC filter: a double pole at
  1 / 2π√(LC) where the phase drops 180°, and a zero from the capacitor's ESR. In voltage mode that
  needs a Type III compensator to add phase back near crossover. Peak current mode turns the
  inductor into a current source, leaving a single pole that a Type II handles easily.</p>
  <p><b>Try:</b> lower the load until the diode version enters discontinuous conduction; make the
  ESR tiny and watch the phase margin go; switch to current mode with slope compensation below 0.5
  and duty above 50 %.</p>`,
};

// ---------- Boost ----------

const boost: Topology = {
  id: "boost",
  name: "Boost",
  tagline: "Step-up",
  family: "pwm",
  params: [
    { key: "vin", label: "Input voltage", unit: "V", group: "Source", value: 5, min: 2, max: 40 },
    fs(300e3, 20e3, 2e6),
    { key: "l", label: "Inductor", unit: "H", group: "Power stage", value: 10e-6, min: 0.5e-6, max: 470e-6, log: true },
    { key: "dcr", label: "Inductor DCR", unit: "Ω", group: "Power stage", value: 0.02, min: 1e-4, max: 1, log: true },
    ...outCaps(47e-6, 0.02),
    { key: "rds", label: "Switch on resistance", unit: "Ω", group: "Power stage", value: 0.02, min: 1e-3, max: 1, log: true },
    { key: "sync", label: "Rectifier", unit: "", group: "Power stage", value: 0, min: 0, max: 1, choices: [[0, "Diode"], [1, "Synchronous"]] },
    ...loadParams(12, 1, 5),
    ...pwmControl({ mode: 0, vramp: 1, ri: 0.1, type: 3, fc: 3e3, pm: 50, fs: 300e3 }),
  ],
  build(p) {
    const n = new Netlist();
    n.V("Vin", "in", "0", p.vin).L("L1", "in", "lx", p.l).R("Rdcr", "lx", "sw", p.dcr).SW("S1", "sw", "0", "G", p.rds);
    if (p.sync === 1) n.SW("S2", "sw", "out", "GL", p.rds).D("D1", "sw", "out", 0.8);
    else n.D("D1", "sw", "out", 0.45, 0.02);
    outputStage(n, p);
    return n;
  },
  pwm: {
    gates: ["G"],
    sync: (p) => (p.sync === 1 ? "GL" : null),
    sense: "S1",
    rectifier: (p) => (p.sync === 1 ? null : "D1"),
    intervals: (p) =>
      p.sync === 1
        ? [
            { gates: { G: true, GL: false }, diodes: { D1: false } },
            { gates: { G: false, GL: true }, diodes: { D1: false } },
          ]
        : [
            { gates: { G: true }, diodes: { D1: false } },
            { gates: { G: false }, diodes: { D1: true } },
          ],
    dmax: 0.9,
    steps: 200,
  },
  loops: [{ id: "v", name: "Voltage loop" }],
  detail: [
    { probe: "v:sw", label: "Switch node", unit: "V", panel: 0, color: INK },
    { probe: "i:L1", label: "Inductor current", unit: "A", panel: 1, color: RED },
    { probe: "v:out", label: "Output", unit: "V", panel: 2, color: BLUE },
  ],
  overview: [
    { probe: "v:out", label: "Output", unit: "V", panel: 0, color: BLUE },
    { probe: "i:L1", label: "Inductor current", unit: "A", panel: 1, color: RED },
  ],
  notes: `<p>The inductor charges from the input while the switch is on, then dumps its energy, on
  top of the input voltage, into the output: <b>V<sub>out</sub> = V<sub>in</sub> / (1 − D)</b>.</p>
  <p>The boost's famous problem is the <b>right-half-plane zero</b> at R(1 − D)² / 2πL. Ask for more
  output and the duty rises, which first <i>cuts</i> the time the inductor feeds the output: the
  output dips before it climbs. That zero adds gain and phase lag together, which no compensator can
  undo, so the crossover must stay well below it (a fifth to a tenth).</p>
  <p><b>Try:</b> push the target crossover towards the RHP zero and watch the load step ring; raise
  the inductance (the zero moves down); compare voltage and current mode.</p>`,
};

// ---------- Flyback ----------

const flyback: Topology = {
  id: "flyback",
  name: "Flyback",
  tagline: "Isolated buck-boost",
  family: "pwm",
  params: [
    { key: "vin", label: "Input voltage", unit: "V", group: "Source", value: 48, min: 12, max: 400, log: true },
    fs(100e3, 20e3, 500e3),
    { key: "n", label: "Turns ratio Np : Ns", unit: ":1", group: "Power stage", value: 2, min: 0.25, max: 20, log: true },
    { key: "lm", label: "Magnetising inductance", unit: "H", group: "Power stage", value: 50e-6, min: 5e-6, max: 2e-3, log: true },
    { key: "lk", label: "Leakage inductance", unit: "H", group: "Power stage", value: 1e-6, min: 0, max: 20e-6, hint: "Energy in the leakage can't reach the secondary: the RCD clamp catches and burns it." },
    { key: "rc", label: "Clamp resistor", unit: "Ω", group: "Power stage", value: 4.7e3, min: 100, max: 100e3, log: true },
    ...outCaps(220e-6, 0.03),
    { key: "rds", label: "Switch on resistance", unit: "Ω", group: "Power stage", value: 0.05, min: 1e-3, max: 2, log: true },
    ...loadParams(12, 2, 8),
    ...pwmControl({ mode: 1, vramp: 1, ri: 0.2, type: 2, fc: 2e3, pm: 60, fs: 100e3 }),
  ],
  build(p, avg) {
    const n = new Netlist();
    n.V("Vin", "in", "0", p.vin);
    if (!avg && p.lk > 1e-9) {
      n.L("Lk", "in", "p1", p.lk);
      // RCD clamp from the drain back to the input rail.
      n.D("Dc", "d", "cl", 0.7).R("Rc", "cl", "in", p.rc).C("Cc", "cl", "in", 10e-9, p.n * p.vout * 1.4);
    } else n.R("Rp", "in", "p1", 1e-4);
    n.L("Lm", "p1", "d", p.lm).X("T1", "p1", "d", "0", "sx", p.n).SW("S1", "d", "0", "G", p.rds);
    n.D("D1", "sx", "out", 0.5, 0.01);
    outputStage(n, p);
    return n;
  },
  pwm: {
    gates: ["G"],
    sense: "S1",
    rectifier: () => "D1",
    intervals: () => [
      { gates: { G: true }, diodes: { D1: false } },
      { gates: { G: false }, diodes: { D1: true } },
    ],
    dmax: 0.75,
    steps: 240,
  },
  loops: [{ id: "v", name: "Voltage loop" }],
  detail: [
    { probe: "v:d", label: "Drain", unit: "V", panel: 0, color: INK },
    { probe: "i:S1", label: "Primary (switch) current", unit: "A", panel: 1, color: RED },
    { probe: "i:D1", label: "Secondary (diode) current", unit: "A", panel: 1, color: AMBER },
    { probe: "v:out", label: "Output", unit: "V", panel: 2, color: BLUE },
  ],
  overview: [
    { probe: "v:out", label: "Output", unit: "V", panel: 0, color: BLUE },
    { probe: "i:Lm", label: "Magnetising current", unit: "A", panel: 1, color: RED },
  ],
  notes: `<p>A buck-boost whose inductor is a two-winding transformer. While the switch is on the
  primary stores energy in the core (the secondary diode is reverse-biased); when it turns off the
  stored energy leaves through the secondary. <b>V<sub>out</sub> = V<sub>in</sub> · D / (n (1 − D))</b>
  with n = N<sub>p</sub>/N<sub>s</sub>.</p>
  <p>The drain sees V<sub>in</sub> plus the reflected output n·V<sub>out</sub>, plus a spike from the
  leakage inductance, which the RCD clamp catches. Like the boost, the continuous-mode flyback has a
  <b>right-half-plane zero</b>; in discontinuous mode it disappears and the plant becomes a single pole,
  which is one reason so many small flybacks run discontinuous.</p>
  <p><b>Try:</b> lower the magnetising inductance or the load to cross into DCM; raise the leakage and
  watch the clamp voltage and the efficiency.</p>`,
};

// ---------- Forward ----------

const forward: Topology = {
  id: "forward",
  name: "Forward",
  tagline: "Isolated buck",
  family: "pwm",
  params: [
    { key: "vin", label: "Input voltage", unit: "V", group: "Source", value: 48, min: 18, max: 400, log: true },
    fs(200e3, 20e3, 1e6),
    { key: "n", label: "Turns ratio Np : Ns", unit: ":1", group: "Power stage", value: 3, min: 0.5, max: 40, log: true },
    { key: "lm", label: "Magnetising inductance", unit: "H", group: "Power stage", value: 300e-6, min: 20e-6, max: 5e-3, log: true },
    { key: "l", label: "Output inductor", unit: "H", group: "Power stage", value: 10e-6, min: 0.5e-6, max: 220e-6, log: true },
    ...outCaps(100e-6, 0.01),
    { key: "rds", label: "Switch on resistance", unit: "Ω", group: "Power stage", value: 0.05, min: 1e-3, max: 2, log: true },
    ...loadParams(5, 5, 20),
    ...pwmControl({ mode: 0, vramp: 1, ri: 0.5, type: 3, fc: 15e3, pm: 55, fs: 200e3 }),
  ],
  build(p, avg) {
    const n = new Netlist();
    n.V("Vin", "in", "0", p.vin).SW("S1", "in", "p1", "G", p.rds).SW("S2", "p2", "0", "G", p.rds);
    n.X("T1", "p1", "p2", "s1", "0", p.n);
    if (!avg) {
      n.L("Lm", "p1", "p2", p.lm);
      // The two clamp diodes return magnetising energy to the input and reset the core.
      n.D("Dr1", "p2", "in", 0.8).D("Dr2", "0", "p1", 0.8);
    }
    n.D("D1", "s1", "x", 0.45, 0.01).D("D2", "0", "x", 0.45, 0.01);
    n.L("L1", "x", "lx", p.l).R("Rdcr", "lx", "out", 0.005);
    outputStage(n, p);
    return n;
  },
  initial: () => ({ Lm: 0 }),
  pwm: {
    gates: ["G"],
    sense: "S1",
    rectifier: () => "D2",
    intervals: () => [
      { gates: { G: true }, diodes: { D1: true, D2: false } },
      { gates: { G: false }, diodes: { D1: false, D2: true } },
    ],
    dmax: 0.48,
    steps: 200,
  },
  loops: [{ id: "v", name: "Voltage loop" }],
  detail: [
    { probe: "v:p1-p2", label: "Primary winding", unit: "V", panel: 0, color: INK },
    { probe: "i:L1", label: "Output inductor", unit: "A", panel: 1, color: RED },
    { probe: "i:Lm", label: "Magnetising current", unit: "A", panel: 2, color: PURPLE },
    { probe: "v:out", label: "Output", unit: "V", panel: 3, color: BLUE },
  ],
  overview: [
    { probe: "v:out", label: "Output", unit: "V", panel: 0, color: BLUE },
    { probe: "i:L1", label: "Output inductor", unit: "A", panel: 1, color: RED },
  ],
  notes: `<p>A buck with a transformer in it: energy goes straight through the transformer while the
  switches are on (forward), and the output inductor filters it as in a buck:
  <b>V<sub>out</sub> = D · V<sub>in</sub> / n</b>.</p>
  <p>The catch is the core. Magnetising current builds up every on-time and must be returned before
  the next, or the core walks into saturation. This is the <b>two-switch forward</b>: when both
  switches turn off, the two diodes put −V<sub>in</sub> across the primary, ramping the magnetising
  current back to zero in the same time it took to build. That limits the duty to 50 %, and the
  switches only ever see V<sub>in</sub>.</p>
  <p>To the loop it's a buck: an LC double pole, so voltage mode needs a Type III.
  <b>Try:</b> raise the turns ratio until the duty hits its 48 % limit and the output sags.</p>`,
};

// ---------- SEPIC ----------

const sepic: Topology = {
  id: "sepic",
  name: "SEPIC",
  tagline: "Up or down, same polarity",
  family: "pwm",
  params: [
    { key: "vin", label: "Input voltage", unit: "V", group: "Source", value: 9, min: 3, max: 40 },
    fs(200e3, 20e3, 1e6),
    { key: "l", label: "Inductors L1, L2", unit: "H", group: "Power stage", value: 22e-6, min: 1e-6, max: 470e-6, log: true },
    { key: "cs", label: "Coupling capacitor", unit: "F", group: "Power stage", value: 4.7e-6, min: 0.1e-6, max: 100e-6, log: true, hint: "Cs resonates with the inductors: a resonance in the plant that the loop must stay below." },
    ...outCaps(47e-6, 0.02),
    { key: "rds", label: "Switch on resistance", unit: "Ω", group: "Power stage", value: 0.03, min: 1e-3, max: 1, log: true },
    ...loadParams(12, 1, 4),
    ...pwmControl({ mode: 0, vramp: 1, ri: 0.1, type: 3, fc: 500, pm: 60, fs: 200e3 }),
  ],
  build(p) {
    const n = new Netlist();
    n.V("Vin", "in", "0", p.vin).L("L1", "in", "a", p.l).R("R1", "a", "sw", 0.03).SW("S1", "sw", "0", "G", p.rds);
    n.R("Rcs", "sw", "c1", 0.005).C("Cs", "c1", "b", p.cs, p.vin);
    n.L("L2", "b", "b2", p.l).R("R2", "b2", "0", 0.03);
    n.D("D1", "b", "out", 0.45, 0.02);
    outputStage(n, p);
    return n;
  },
  pwm: {
    gates: ["G"],
    sense: "S1",
    rectifier: () => "D1",
    intervals: () => [
      { gates: { G: true }, diodes: { D1: false } },
      { gates: { G: false }, diodes: { D1: true } },
    ],
    dmax: 0.85,
    steps: 200,
  },
  loops: [{ id: "v", name: "Voltage loop" }],
  detail: [
    { probe: "v:sw", label: "Switch node", unit: "V", panel: 0, color: INK },
    { probe: "i:L1", label: "L1 current", unit: "A", panel: 1, color: RED },
    { probe: "i:L2", label: "L2 current", unit: "A", panel: 1, color: AMBER },
    { probe: "v:c1-b", label: "Coupling capacitor", unit: "V", panel: 2, color: GREEN },
    { probe: "v:out", label: "Output", unit: "V", panel: 3, color: BLUE },
  ],
  overview: [
    { probe: "v:out", label: "Output", unit: "V", panel: 0, color: BLUE },
    { probe: "v:c1-b", label: "Coupling capacitor", unit: "V", panel: 1, color: GREEN },
  ],
  notes: `<p>The SEPIC can step up or down without inverting:
  <b>V<sub>out</sub> = V<sub>in</sub> · D / (1 − D)</b>. The coupling capacitor sits at
  V<sub>in</sub> on average and carries energy from the input side to L2 and the output; the input
  current is continuous, which makes it gentle on the source.</p>
  <p>It is a fourth-order circuit (two inductors, two capacitors), so the plant has an extra
  resonance between the coupling capacitor and the inductors, with a sharp phase drop, as well as
  the right-half-plane zero it inherits from the boost. Crossover must sit below both.</p>
  <p><b>Try:</b> shrink the coupling capacitor and watch the resonance move down into the loop;
  sweep the input from 5 V to 20 V and see the plant change.</p>`,
};

// ---------- Resonant converters ----------

function resonantControl(fc: number): Param[] {
  return [
    { key: "fmin", label: "Minimum frequency", unit: "Hz", group: "Control", value: 60e3, min: 10e3, max: 500e3, log: true },
    { key: "fmax", label: "Maximum frequency", unit: "Hz", group: "Control", value: 300e3, min: 30e3, max: 1e6, log: true },
    { key: "dead", label: "Dead time", unit: "s", group: "Control", value: 200e-9, min: 20e-9, max: 1e-6, log: true, hint: "Long enough for the magnetising current to swing the half-bridge across: zero-voltage switching." },
    ...loopParams("v", "Compensator", { type: 2, fc, pm: 60, fcMax: 20e3, fcMin: 20 }),
  ];
}

function halfBridge(n: Netlist, p: P) {
  n.V("Vin", "in", "0", p.vin);
  n.SW("S1", "in", "hb", "GH", 0.2).D("DB1", "hb", "in", 0.8).C("Coss1", "in", "hb", 200e-12, p.vin / 2);
  n.SW("S2", "hb", "0", "GL", 0.2).D("DB2", "0", "hb", 0.8).C("Coss2", "hb", "0", 200e-12, p.vin / 2);
}

function bridgeRectifier(n: Netlist, p: P) {
  n.D("D1", "s1", "out", 0.5, 0.01).D("D2", "s2", "out", 0.5, 0.01).D("D3", "0", "s1", 0.5, 0.01).D("D4", "0", "s2", 0.5, 0.01);
  n.R("Rs", "s2", "0", 1e6);
  outputStage(n, p);
}

const llc: Topology = {
  id: "llc",
  name: "LLC",
  tagline: "Resonant half-bridge",
  family: "resonant",
  params: [
    { key: "vin", label: "Input voltage", unit: "V", group: "Source", value: 400, min: 250, max: 450 },
    { key: "lr", label: "Resonant inductor Lr", unit: "H", group: "Power stage", value: 60e-6, min: 10e-6, max: 300e-6, log: true },
    { key: "cr", label: "Resonant capacitor Cr", unit: "F", group: "Power stage", value: 22e-9, min: 2.2e-9, max: 220e-9, log: true },
    { key: "lm", label: "Magnetising inductance Lm", unit: "H", group: "Power stage", value: 300e-6, min: 60e-6, max: 3e-3, log: true, hint: "The ratio Lm / Lr shapes the gain curve: smaller gives more boost below resonance but more circulating current." },
    { key: "n", label: "Turns ratio Np : Ns", unit: ":1", group: "Power stage", value: 8, min: 1, max: 30, log: true },
    ...outCaps(470e-6, 0.02),
    ...loadParams(24, 5, 10),
    ...resonantControl(500),
  ],
  build(p) {
    const n = new Netlist();
    halfBridge(n, p);
    n.L("Lr", "hb", "r1", p.lr);
    n.L("Lm", "r1", "r2", p.lm).X("T1", "r1", "r2", "s1", "s2", p.n);
    n.C("Cr", "r2", "0", p.cr, p.vin / 2);
    bridgeRectifier(n, p);
    return n;
  },
  resonant: { steps: 200, tank: "llc" },
  loops: [{ id: "v", name: "Voltage loop" }],
  detail: [
    { probe: "v:hb", label: "Half-bridge", unit: "V", panel: 0, color: INK },
    { probe: "i:Lr", label: "Resonant current", unit: "A", panel: 1, color: RED },
    { probe: "i:Lm", label: "Magnetising current", unit: "A", panel: 1, color: PURPLE },
    { probe: "v:r2", label: "Resonant capacitor", unit: "V", panel: 2, color: GREEN },
    { probe: "v:out", label: "Output", unit: "V", panel: 3, color: BLUE },
  ],
  overview: [
    { probe: "v:out", label: "Output", unit: "V", panel: 0, color: BLUE },
    { probe: "i:Lr", label: "Resonant current", unit: "A", panel: 1, color: RED },
  ],
  notes: `<p>The half-bridge drives a square wave into a series Lr–Cr tank, the transformer's
  magnetising inductance Lm forms the second L, and the output is rectified. Instead of duty, the
  controller changes the <b>frequency</b>: at the series resonance f<sub>r</sub> = 1/2π√(LrCr)
  the gain is 1 whatever the load; below it Lm joins in and the gain rises; above it the gain falls.</p>
  <p>Run above the lower resonance and the tank current lags the voltage, so the magnetising
  current swings the half-bridge during the dead time and the switches turn on at
  <b>zero voltage</b> — the LLC's big win. The gain curve (first harmonic approximation) shows where
  you are.</p>
  <p>The small-signal plant has no simple averaged model; this page measures it from the simulation.
  <b>Try:</b> change the load and watch the operating point slide along the gain curve; shorten the
  dead time until ZVS is lost.</p>`,
};

const lcc: Topology = {
  id: "lcc",
  name: "LCC",
  tagline: "Series-parallel resonant",
  family: "resonant",
  params: [
    { key: "vin", label: "Input voltage", unit: "V", group: "Source", value: 400, min: 250, max: 450 },
    { key: "lr", label: "Resonant inductor Lr", unit: "H", group: "Power stage", value: 150e-6, min: 20e-6, max: 1e-3, log: true },
    { key: "cs", label: "Series capacitor Cs", unit: "F", group: "Power stage", value: 33e-9, min: 3.3e-9, max: 330e-9, log: true },
    { key: "cp", label: "Parallel capacitor Cp", unit: "F", group: "Power stage", value: 6.8e-9, min: 0.47e-9, max: 100e-9, log: true, hint: "Cp across the transformer gives the converter a voltage-source character and a second resonance." },
    { key: "lm", label: "Magnetising inductance", unit: "H", group: "Power stage", value: 2e-3, min: 200e-6, max: 20e-3, log: true },
    { key: "n", label: "Turns ratio Np : Ns", unit: ":1", group: "Power stage", value: 3, min: 0.5, max: 20, log: true },
    ...outCaps(220e-6, 0.03),
    ...loadParams(48, 2, 5),
    ...resonantControl(300).map((q) => (q.key === "fmin" ? { ...q, value: 80e3 } : q.key === "fmax" ? { ...q, value: 400e3 } : q)),
  ],
  build(p) {
    const n = new Netlist();
    halfBridge(n, p);
    n.L("Lr", "hb", "r1", p.lr).C("Cs", "r1", "p", p.cs, p.vin / 2);
    n.C("Cp", "p", "0", p.cp).L("Lm", "p", "0", p.lm).X("T1", "p", "0", "s1", "s2", p.n);
    bridgeRectifier(n, p);
    return n;
  },
  resonant: { steps: 200, tank: "lcc" },
  loops: [{ id: "v", name: "Voltage loop" }],
  detail: [
    { probe: "v:hb", label: "Half-bridge", unit: "V", panel: 0, color: INK },
    { probe: "i:Lr", label: "Resonant current", unit: "A", panel: 1, color: RED },
    { probe: "v:p", label: "Parallel capacitor", unit: "V", panel: 2, color: GREEN },
    { probe: "v:out", label: "Output", unit: "V", panel: 3, color: BLUE },
  ],
  overview: [
    { probe: "v:out", label: "Output", unit: "V", panel: 0, color: BLUE },
    { probe: "i:Lr", label: "Resonant current", unit: "A", panel: 1, color: RED },
  ],
  notes: `<p>The LCC puts a capacitor Cs in series with Lr and another, Cp, across the transformer.
  It has two resonances: Lr with Cs, and Lr with Cs and Cp in series, higher up. Between them the
  gain can rise well above 1, and Cp makes the output behave like a voltage source at light load,
  so it regulates down to no load without the frequency running away — why LCCs are used for
  wide-range supplies such as high-voltage and lighting.</p>
  <p>The cost is circulating current: Cp is charged and discharged every half cycle even with no
  load. Watch the parallel capacitor's voltage: the rectifier only conducts once it reaches the
  reflected output.</p>
  <p><b>Try:</b> raise Cp and see the light-load gain flatten and the current grow; drop the load
  to 5 % and compare with the LLC.</p>`,
};

// ---------- PFC ----------

const pfc: Topology = {
  id: "pfc",
  name: "PFC boost",
  tagline: "Power factor correction",
  family: "pfc",
  params: [
    { key: "vac", label: "Line voltage", unit: "V rms", group: "Source", value: 230, min: 85, max: 265 },
    { key: "fline", label: "Line frequency", unit: "Hz", group: "Source", value: 50, min: 50, max: 60, choices: [[50, "50 Hz"], [60, "60 Hz"]] },
    fs(40e3, 20e3, 100e3),
    { key: "l", label: "Boost inductor", unit: "H", group: "Power stage", value: 2e-3, min: 200e-6, max: 10e-3, log: true, hint: "Too small and the ripple is so large the converter runs discontinuous near the line peaks and the current loop loses track." },
    ...outCaps(220e-6, 0.2, 2200e-6),
    { key: "vout", label: "Output voltage", unit: "V", group: "Load", value: 400, min: 300, max: 450 },
    { key: "pout", label: "Output power", unit: "W", group: "Load", value: 300, min: 10, max: 1000, log: true },
    { key: "step", label: "Load step to", unit: "%", group: "Load", value: 50, min: 5, max: 100 },
    { key: "ri", label: "Current sense", unit: "V/A", group: "Control", value: 0.25, min: 0.025, max: 2.5, log: true },
    { key: "vramp", label: "PWM ramp", unit: "V", group: "Control", value: 1, min: 0.2, max: 10, log: true },
    ...loopParams("i", "Current loop", { type: 2, fc: 4e3, pm: 60, fcMax: 30e3, fcMin: 100 }),
    ...loopParams("v", "Voltage loop", { type: 2, fc: 8, pm: 60, fcMax: 200, fcMin: 0.5 }),
  ],
  build(p) {
    const n = new Netlist();
    const vpk = p.vac * Math.SQRT2;
    const w = 2 * Math.PI * p.fline;
    n.V("Vac", "L", "N", (t) => vpk * Math.sin(w * t)).R("Rn", "N", "0", 1e6);
    n.D("B1", "L", "r", 0.9, 0.05).D("B2", "N", "r", 0.9, 0.05).D("B3", "0", "L", 0.9, 0.05).D("B4", "0", "N", 0.9, 0.05);
    n.C("Cin", "r", "0", 0.47e-6);
    n.L("L1", "r", "lx", p.l).R("Rdcr", "lx", "sw", 0.1).SW("S1", "sw", "0", "G", 0.15);
    n.D("D1", "sw", "out", 1.0, 0.05);
    outputStage(n, { ...p, iout: p.pout / p.vout });
    return n;
  },
  loops: [
    { id: "i", name: "Current loop" },
    { id: "v", name: "Voltage loop" },
  ],
  detail: [
    { probe: "v:L-N", label: "Line voltage", unit: "V", panel: 0, color: INK },
    { probe: "-i:Vac", label: "Line current", unit: "A", panel: 1, color: RED },
    { probe: "i:L1", label: "Inductor current", unit: "A", panel: 2, color: AMBER },
    { probe: "v:out", label: "Output", unit: "V", panel: 3, color: BLUE },
  ],
  overview: [
    { probe: "v:out", label: "Output", unit: "V", panel: 0, color: BLUE },
    { probe: "-i:Vac", label: "Line current", unit: "A", panel: 1, color: RED },
  ],
  notes: `<p>A boost converter after a bridge rectifier, controlled so the current drawn from the
  line follows the line voltage: the supply looks like a resistor, so the power factor is near 1
  and the line current near harmonic-free.</p>
  <p>There are two loops. The fast <b>current loop</b> makes the average inductor current track a
  reference shaped like the rectified line. The slow <b>voltage loop</b> sets that reference's size
  to hold the output at 400 V. Power arrives in pulses at twice line frequency, so the output carries
  a 100/120 Hz ripple; the voltage loop must be slow enough (around 10 Hz) to ignore it, or the
  ripple modulates the current reference and distorts the line current.</p>
  <p><b>Try:</b> raise the voltage-loop crossover towards 100 Hz and watch the power factor and
  THD; lower the current-loop crossover and see the current lag near the zero crossings.</p>`,
};

export const TOPOLOGIES: Topology[] = [buck, boost, flyback, forward, sepic, llc, lcc, pfc];

export function defaults(t: Topology): P {
  const p: P = {};
  for (const q of t.params) p[q.key] = q.value;
  return p;
}
