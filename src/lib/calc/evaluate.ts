// Evaluate parsed worksheet statements, top to bottom, with units.
//
// Arithmetic goes through mathjs, so every operation checks and combines units (adding metres
// to seconds is an error; kN × m is energy). Calculus is numeric, the way Mathcad does it:
// derivatives by central differences, definite integrals by Gauss–Legendre quadrature. Both
// work on quantities with units, so d/dx of a deflection in m with x in m comes out
// dimensionless, and EI·y'' comes out as a moment.
//
// Values can be complex (j or i is √−1), with or without units, so impedances like
// R + 1/(j·ω·C) work directly. Laplace transforms are numeric too: 𝓛{f(t)} integrates
// f(t)·e^(−s·t) for the s it's called with, and 𝓛⁻¹{F(s)} inverts at a given t along a Talbot
// contour, which is accurate for the rational transfer functions circuits produce.

import type { Complex, Unit } from "mathjs";
import { math } from "./math";
import type { Node, Statement } from "./parse";

export type Value = number | Complex | Unit;

export interface UserFunction {
  kind: "function";
  name: string;
  params: string[];
  body: Node;
}

export type Binding = Value | UserFunction;
export type Scope = Map<string, Binding>;

export class EvalError extends Error {}

const isFunction = (binding: Binding | undefined): binding is UserFunction =>
  typeof binding === "object" && binding !== null && (binding as UserFunction).kind === "function";

// Names that read as units in engineering worksheets but that mathjs spells differently.
const UNIT_ALIASES: Record<string, string> = {
  "°": "deg",
  "°C": "degC",
  "°F": "degF",
  "Ω": "ohm",
  "kΩ": "kohm",
  "MΩ": "Mohm",
  "μm": "um",
  "μs": "us",
  "μF": "uF",
  "μA": "uA",
  "μH": "uH",
  "μV": "uV",
  "μg": "ug",
  "kph": "km/h",
  "rpm": "1/minute",
  "kip": "kip",
  "ksi": "ksi",
  "psf": "lbf/ft^2",
  "pcf": "lbf/ft^3",
  "hr": "h",
  "sec": "s",
  "yr": "year",
  gm: "g",
};

const unitCache = new Map<string, Unit | null>();

/** Resolve a name to a unit (1 kN, 1 mm, …) or null if it isn't one. */
export function unitFor(name: string): Unit | null {
  if (unitCache.has(name)) return unitCache.get(name) ?? null;
  let result: Unit | null = null;
  const candidate = UNIT_ALIASES[name] ?? name.replace(/^μ/, "u");
  if (!name.includes("_")) {
    try {
      result = math.unit(1, candidate);
    } catch {
      result = null;
    }
  }
  unitCache.set(name, result);
  return result;
}

const CONSTANTS: Record<string, () => Value> = {
  "π": () => Math.PI,
  e: () => Math.E,
  "∞": () => Infinity,
  g: () => math.unit(9.80665, "m/s^2"),
  "%": () => 0.01,
  i: () => math.complex(0, 1),
  j: () => math.complex(0, 1),
};

/** A complex number with a negligible imaginary part is real. */
function collapse(value: Complex): number | Complex {
  return Math.abs(value.im) <= 1e-12 * Math.abs(value.re) || value.im === 0 ? value.re : value;
}

function toNumber(value: Value, what: string): number {
  if (typeof value === "number") return value;
  if (math.isComplex(value)) throw new EvalError(`${what} needs a real number`);
  if (math.isUnit(value)) {
    // Angles and other dimensionless units collapse to plain numbers.
    const unit = value as Unit;
    const dims = (unit as unknown as { units: Array<{ unit: { base: { dimensions: number[] } }; power: number }> }).units
      .reduce((total, part) => total.map((d, i) => d + part.unit.base.dimensions[i] * part.power), new Array(9).fill(0));
    if (dims.slice(0, 7).every((d: number) => Math.abs(d) < 1e-9)) {
      const raw = (unit as unknown as { value: number | Complex | null }).value ?? 1;
      if (typeof raw === "number") return raw;
      throw new EvalError(`${what} needs a real number`);
    }
  }
  throw new EvalError(`${what} needs a plain number, without units`);
}

function normalise(value: unknown): Value {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return value;
  if (math.isComplex(value)) return collapse(value as Complex);
  if (math.isUnit(value)) {
    let unit = value as Unit;
    const raw = (unit as unknown as { value: number | Complex | null }).value;
    if (raw !== null && typeof raw === "object") {
      const real = collapse(raw);
      if (typeof real === "number") {
        unit = unit.clone();
        (unit as unknown as { value: number }).value = real;
      }
    }
    // Collapse units that cancel completely (m/mm → 1000), but keep angles (rad, deg) so
    // that rad/s stays an angular rate. Functions like sin() accept angles directly.
    const plain = () => {
      const v = (unit as unknown as { value: number | Complex | null }).value ?? 1;
      return typeof v === "number" ? v : collapse(v);
    };
    const parts = (unit as unknown as { units: Array<{ unit: { base: { dimensions: number[] } }; power: number }> }).units;
    if (parts.length === 0) return plain();
    const dims = parts.reduce((total, part) => total.map((d, i) => d + part.unit.base.dimensions[i] * part.power), new Array(9).fill(0));
    if (dims.every((d: number) => Math.abs(d) < 1e-9)) return plain();
    return unit;
  }
  throw new EvalError("That result isn't a number");
}

function wrap<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof EvalError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (/Units do not match|do not match/i.test(message)) throw new EvalError("The units don't match");
    if (/dimension/i.test(message)) throw new EvalError("The units don't match");
    throw new EvalError(message);
  }
}

// A bare 0 is compatible with any unit (0 + 5 m = 5 m), as in Mathcad.
const zeroWithUnit = (a: Value, b: Value) => (a === 0 && math.isUnit(b)) || (b === 0 && math.isUnit(a));

const angleOf = (value: Value) => (math.isUnit(value) ? dimsOfValue(value as Unit)[7] : 0);

function dimsOfValue(unit: Unit): number[] {
  return (unit as unknown as { units: Array<{ unit: { base: { dimensions: number[] } }; power: number }> }).units
    .reduce((total, part) => total.map((d, i) => d + part.unit.base.dimensions[i] * part.power), new Array(9).fill(0));
}

/**
 * Radians are dimensionless, as in Mathcad: R + 1/(j·ω·C) with ω in rad/s is ohms plus
 * ohms-per-radian, which still adds. Only kicks in when everything but the angle matches.
 */
function addIgnoringAngle(a: Value, b: Value, sign: 1 | -1): Value | null {
  const da = math.isUnit(a) ? dimsOfValue(a as Unit) : new Array(9).fill(0);
  const db = math.isUnit(b) ? dimsOfValue(b as Unit) : new Array(9).fill(0);
  if (da[7] === db[7] || !da.slice(0, 7).every((d, i) => Math.abs(d - db[i]) < 1e-9)) return null;
  const pa = splitSI(a);
  const pb = splitSI(b);
  const keep = Math.abs(angleOf(a)) <= Math.abs(angleOf(b)) ? pa.one : pb.one;
  return joinSI(pa.re + sign * pb.re, pa.im + sign * pb.im, keep);
}

const arithmetic = {
  "+": (a: Value, b: Value): Value => {
    if (zeroWithUnit(a, b)) return a === 0 ? b : a;
    try {
      return wrap(() => normalise(math.add(a as never, b as never)));
    } catch (error) {
      const sum = addIgnoringAngle(a, b, 1);
      if (sum === null) throw error;
      return sum;
    }
  },
  "-": (a: Value, b: Value): Value => {
    if (zeroWithUnit(a, b)) return a === 0 ? wrap(() => normalise(math.unaryMinus(b as never))) : a;
    try {
      return wrap(() => normalise(math.subtract(a as never, b as never)));
    } catch (error) {
      const difference = addIgnoringAngle(a, b, -1);
      if (difference === null) throw error;
      return difference;
    }
  },
  "*": (a: Value, b: Value) => wrap(() => normalise(math.multiply(a as never, b as never))),
  "/": (a: Value, b: Value) => wrap(() => normalise(math.divide(a as never, b as never))),
  "^": (a: Value, b: Value) => {
    if (math.isComplex(b)) {
      if (math.isUnit(a)) throw new EvalError("A quantity with units can't have a complex exponent");
      return wrap(() => normalise(math.pow(a as never, b as never)));
    }
    const exponent = toNumber(b, "An exponent");
    if (typeof a === "number") {
      const result = Math.pow(a, exponent);
      if (Number.isNaN(result) && !Number.isNaN(a)) return wrap(() => normalise(math.pow(math.complex(a, 0), exponent)));
      return result;
    }
    return wrap(() => normalise(math.pow(a as never, exponent as never)));
  },
};

function compare(op: string, a: Value, b: Value): number {
  return wrap(() => {
    const fn = { "<": math.smaller, ">": math.larger, "<=": math.smallerEq, ">=": math.largerEq, "!=": math.unequal, "==": math.equal }[op];
    if (!fn) throw new EvalError(`Unknown comparison ${op}`);
    return (fn as (x: never, y: never) => boolean)(a as never, b as never) ? 1 : 0;
  });
}

const ANGLE_FUNCTIONS = new Set(["sin", "cos", "tan", "sec", "csc", "cot"]);

function callBuiltin(name: string, args: Value[]): Value {
  const one = () => {
    if (args.length !== 1) throw new EvalError(`${name} takes one argument`);
    return args[0];
  };
  if (ANGLE_FUNCTIONS.has(name) || COMPLEX_FUNCTIONS.has(name)) {
    const x = one();
    if (math.isComplex(x)) {
      const fn = name === "ln" ? "log" : name;
      return wrap(() => normalise((math as unknown as Record<string, (v: never) => unknown>)[fn](x as never)));
    }
  }
  if (ANGLE_FUNCTIONS.has(name)) {
    const x = one();
    const radians = typeof x === "number" ? x : toNumber(x, name);
    return wrap(() => normalise((math as unknown as Record<string, (v: number) => number>)[name](radians)));
  }
  switch (name) {
    case "arcsin": return Math.asin(toNumber(one(), name));
    case "arccos": return Math.acos(toNumber(one(), name));
    case "arctan": return Math.atan(toNumber(one(), name));
    case "atan2": {
      if (args.length !== 2) throw new EvalError("atan2 takes two arguments: atan2(y, x)");
      const [y, x] = args;
      arithmetic["-"](y, x); // throws if the units differ
      return Math.atan2(siMagnitude(y), siMagnitude(x));
    }
    case "sinh": return Math.sinh(toNumber(one(), name));
    case "cosh": return Math.cosh(toNumber(one(), name));
    case "tanh": return Math.tanh(toNumber(one(), name));
    case "ln": {
      const x = toNumber(one(), "ln");
      return x < 0 ? wrap(() => normalise(math.log(math.complex(x, 0)))) : Math.log(x);
    }
    case "exp": return Math.exp(toNumber(one(), "exp"));
    case "log": {
      if (args.length === 2) return Math.log(toNumber(args[0], "log")) / Math.log(toNumber(args[1], "log"));
      return Math.log10(toNumber(one(), "log"));
    }
    case "floor": case "ceil": case "round": case "sign":
      return wrap(() => normalise((math as unknown as Record<string, (v: never) => unknown>)[name](one() as never)));
    case "max": case "min": {
      if (args.length === 0) throw new EvalError(`${name} needs arguments`);
      return wrap(() => normalise((math as unknown as Record<string, (...v: never[]) => unknown>)[name](...(args as never[]))));
    }
    case "mod": {
      if (args.length !== 2) throw new EvalError("mod takes two arguments");
      return wrap(() => normalise(math.mod(args[0] as never, args[1] as never)));
    }
    case "gcd": case "lcm":
      return wrap(() => normalise((math as unknown as Record<string, (...v: number[]) => number>)[name](...args.map((a) => toNumber(a, name)))));
    case "Re": case "Im": {
      const x = one();
      const raw = math.isUnit(x) ? ((x as unknown as { value: number | Complex | null }).value ?? 1) : x;
      const part = typeof raw === "number" ? (name === "Re" ? raw : 0) : name === "Re" ? (raw as Complex).re : (raw as Complex).im;
      return math.isUnit(x) ? normalise(stepLike(x, part)) : part;
    }
    case "conj": {
      const x = one();
      if (math.isUnit(x)) {
        const raw = (x as unknown as { value: number | Complex | null }).value ?? 1;
        const out = (x as Unit).clone();
        (out as unknown as { value: unknown }).value = typeof raw === "number" ? raw : math.conj(raw);
        return out;
      }
      return typeof x === "number" ? x : normalise(math.conj(x as Complex));
    }
    case "arg": {
      const x = one();
      const raw = math.isUnit(x) ? ((x as unknown as { value: number | Complex | null }).value ?? 1) : x;
      const angle = typeof raw === "number" ? (raw < 0 ? Math.PI : 0) : Math.atan2((raw as Complex).im, (raw as Complex).re);
      return math.unit(angle, "rad");
    }
    case "Φ": case "heaviside":
      return siMagnitudeReal(one(), "Φ") >= 0 ? 1 : 0;
    case "if": {
      if (args.length !== 3) throw new EvalError("if takes three arguments: if(condition, then, else)");
      return toNumber(args[0], "if") !== 0 ? args[1] : args[2];
    }
  }
  throw new EvalError(`Unknown function ${name}`);
}

const COMPLEX_FUNCTIONS = new Set(["sinh", "cosh", "tanh", "exp", "ln"]);

const BUILTIN_NAMES = new Set(["Re", "Im", "conj", "arg", "Φ", "heaviside", "sin", "cos", "tan", "sec", "csc", "cot", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "ln", "log", "exp", "max", "min", "floor", "ceil", "round", "mod", "sign", "if", "atan2", "gcd", "lcm"]);

// Gauss–Legendre, 5 points on [-1, 1].
const GL_NODES = [-0.906179845938664, -0.538469310105683, 0, 0.538469310105683, 0.906179845938664];
const GL_WEIGHTS = [0.236926885056189, 0.478628670499366, 0.568888888888889, 0.478628670499366, 0.236926885056189];

/** A unit-carrying step of size `si` in the same units as `like`. */
export function stepLike(like: Value, si: number): Value {
  if (typeof like === "number") return si;
  const step = (like as Unit).clone();
  (step as unknown as { value: number }).value = si;
  return step;
}

export function siMagnitude(value: Value) {
  if (math.isComplex(value)) return NaN;
  const raw = typeof value === "number" ? value : ((value as unknown as { value: number | Complex | null }).value ?? 0);
  return typeof raw === "number" ? raw : NaN;
}

function siMagnitudeReal(value: Value, what: string) {
  const si = siMagnitude(value);
  if (Number.isNaN(si) && !(typeof value === "number")) throw new EvalError(`${what} needs a real value`);
  return si;
}

/** SI real and imaginary parts, plus "one of the same unit" to rebuild a value from them. */
function splitSI(value: Value): { re: number; im: number; one: Value } {
  if (typeof value === "number") return { re: value, im: 0, one: 1 };
  if (math.isComplex(value)) return { re: (value as Complex).re, im: (value as Complex).im, one: 1 };
  const raw = (value as unknown as { value: number | Complex | null }).value ?? 1;
  const one = stepLike(value, 1);
  return typeof raw === "number" ? { re: raw, im: 0, one } : { re: raw.re, im: raw.im, one };
}

const joinSI = (re: number, im: number, one: Value): Value =>
  arithmetic["*"](one, im === 0 ? re : math.complex(re, im));

// Fixed Talbot contour (Abate & Valkó): M points give about 0.6·M significant figures, until
// double precision runs out; 24 is the sweet spot.
const TALBOT_M = 24;

function inverseLaplace(body: Node, scope: Scope, t: Value, ev: (n: Node, s: Scope) => Value): Value {
  const tSI = siMagnitudeReal(t, "𝓛⁻¹ at t");
  // s carries the reciprocal of t's unit (1/s when t is in seconds).
  const sOne: Value = typeof t === "number" ? 1 : arithmetic["/"](1, stepLike(t, 1));
  const F = (re: number, im: number) => {
    const local: Scope = new Map(scope);
    local.set("s", joinSI(re, im, sOne));
    return splitSI(ev(body, local));
  };
  if (tSI < 0) {
    const sample = F(1, 0);
    return arithmetic["*"](arithmetic["*"](sample.one, sOne), 0);
  }
  if (tSI === 0) {
    // Initial value theorem: f(0⁺) = lim s·F(s) as s → ∞. If s·F(s) is still shrinking
    // between two huge s, the limit is 0.
    const near = F(1e12, 0);
    const far = F(1e15, 0);
    const a = near.re * 1e12;
    const b = far.re * 1e15;
    const limit = Math.abs(b) < 0.01 * Math.abs(a) ? 0 : b;
    return arithmetic["*"](arithmetic["*"](far.one, sOne), limit);
  }
  const M = TALBOT_M;
  const r = (2 * M) / (5 * tSI);
  const first = F(r, 0);
  let total = 0.5 * first.re * Math.exp(r * tSI);
  for (let k = 1; k < M; k++) {
    const theta = (k * Math.PI) / M;
    const cot = Math.cos(theta) / Math.sin(theta);
    const sRe = r * theta * cot;
    const sIm = r * theta;
    const sigma = theta + (theta * cot - 1) * cot;
    const value = F(sRe, sIm);
    // Re( e^{s t} · F(s) · (1 + jσ) )
    const growth = Math.exp(sRe * tSI);
    const cos = Math.cos(sIm * tSI);
    const sin = Math.sin(sIm * tSI);
    const eRe = growth * cos;
    const eIm = growth * sin;
    const pRe = value.re - value.im * sigma;
    const pIm = value.im + value.re * sigma;
    total += eRe * pRe - eIm * pIm;
  }
  const result = (r / M) * total;
  return arithmetic["*"](arithmetic["*"](first.one, sOne), result);
}

function forwardLaplace(body: Node, scope: Scope, s: Value, ev: (n: Node, s: Scope) => Value): Value {
  const parts = splitSI(s);
  if (!(parts.re > 0)) throw new EvalError("𝓛{f(t)} needs s with a positive real part");
  // t carries the reciprocal of s's unit.
  const tOne: Value = typeof s === "number" || math.isComplex(s) ? 1 : arithmetic["/"](1, parts.one);
  const T = 46 / parts.re; // e^(−46) ≈ 1e−20
  const panels = Math.min(4000, Math.max(64, Math.ceil(64 + (8 * Math.abs(parts.im) * T) / (2 * Math.PI))));
  const width = T / panels;
  let re = 0;
  let im = 0;
  let one: Value = 1;
  for (let p = 0; p < panels; p++) {
    for (let k = 0; k < GL_NODES.length; k++) {
      const t = (p + (GL_NODES[k] + 1) / 2) * width;
      const local: Scope = new Map(scope);
      local.set("t", arithmetic["*"](tOne, t));
      const f = splitSI(ev(body, local));
      one = f.one;
      const decay = Math.exp(-parts.re * t);
      const cos = Math.cos(parts.im * t);
      const sin = -Math.sin(parts.im * t);
      const w = (GL_WEIGHTS[k] / 2) * width * decay;
      re += w * (f.re * cos - f.im * sin);
      im += w * (f.re * sin + f.im * cos);
    }
  }
  return arithmetic["*"](arithmetic["*"](one, tOne), Math.abs(im) <= 1e-12 * Math.abs(re) ? re : math.complex(re, im));
}

export function evaluateNode(node: Node, scope: Scope, depth = 0): Value {
  if (depth > 200) throw new EvalError("Too deeply nested (is a function calling itself?)");
  const ev = (n: Node, s: Scope = scope) => evaluateNode(n, s, depth + 1);
  switch (node.type) {
    case "num":
      return node.value;
    case "id": {
      const bound = scope.get(node.name);
      if (bound !== undefined) {
        if (isFunction(bound)) throw new EvalError(`${node.name} is a function; call it like ${node.name}(x)`);
        return bound;
      }
      if (CONSTANTS[node.name] && !scope.has(node.name)) return CONSTANTS[node.name]();
      const unit = unitFor(node.name);
      if (unit) return unit;
      // jω, j2, iπ: the imaginary unit written straight against a name or number.
      const first = node.name[0];
      if ((first === "j" || first === "i") && node.name.length > 1 && !scope.has(first)) {
        const rest = node.name.slice(1);
        const restValue = /^\d+(\.\d+)?$/.test(rest) ? Number(rest) : (() => {
          try {
            return ev({ type: "id", name: rest });
          } catch {
            return null;
          }
        })();
        if (restValue !== null) return arithmetic["*"](math.complex(0, 1), restValue);
      }
      throw new EvalError(`${node.name} isn't defined yet`);
    }
    case "bin":
      return arithmetic[node.op](ev(node.a), ev(node.b));
    case "neg":
      return wrap(() => normalise(math.unaryMinus(ev(node.a) as never)));
    case "cmp":
      return compare(node.op, ev(node.a), ev(node.b));
    case "abs":
      return wrap(() => normalise(math.abs(ev(node.a) as never)));
    case "fact": {
      const n = toNumber(ev(node.a), "Factorial");
      if (!Number.isInteger(n) || n < 0) throw new EvalError("Factorial needs a whole number ≥ 0");
      return math.factorial(n) as number;
    }
    case "root": {
      const value = ev(node.a);
      const index = node.index ? toNumber(ev(node.index), "A root index") : 2;
      if (typeof value === "number") {
        if (value < 0 && index % 2 === 1) return -Math.pow(-value, 1 / index);
        if (value < 0) return wrap(() => normalise(math.pow(math.complex(value, 0), 1 / index)));
        return Math.pow(value, 1 / index);
      }
      return wrap(() => normalise(math.pow(value as never, (1 / index) as never)));
    }
    case "laplace": {
      if (node.inverse) {
        const t = scope.get("t");
        if (t === undefined || isFunction(t)) throw new EvalError("𝓛⁻¹{F(s)} needs t: use it in a function of t, like f(t) := 𝓛⁻¹{F(s)}");
        return inverseLaplace(node.body, scope, t, (n, s) => evaluateNode(n, s, depth + 1));
      }
      const s = scope.get("s");
      if (s === undefined || isFunction(s)) throw new EvalError("𝓛{f(t)} needs s: use it in a function of s, like F(s) := 𝓛{f(t)}");
      return forwardLaplace(node.body, scope, s, (n, sc) => evaluateNode(n, sc, depth + 1));
    }
    case "func":
      return callBuiltin(node.name, node.args.map((arg) => ev(arg)));
    case "apply": {
      const bound = scope.get(node.name);
      if (isFunction(bound)) {
        if (bound.params.length !== node.args.length) {
          throw new EvalError(`${node.name} takes ${bound.params.length} argument${bound.params.length === 1 ? "" : "s"}`);
        }
        const local: Scope = new Map(scope);
        bound.params.forEach((param, index) => local.set(param, ev(node.args[index])));
        return evaluateNode(bound.body, local, depth + 1);
      }
      if (BUILTIN_NAMES.has(node.name)) return callBuiltin(node.name, node.args.map((arg) => ev(arg)));
      // Otherwise it's multiplication: a(b + c)
      if (node.args.length !== 1) throw new EvalError(`${node.name} isn't a function`);
      return arithmetic["*"](ev({ type: "id", name: node.name }), ev(node.args[0]));
    }
    case "deriv": {
      const x0 = scope.get(node.variable);
      if (x0 === undefined || isFunction(x0)) {
        throw new EvalError(`d/d${node.variable}: ${node.variable} needs a value here (use it inside a function of ${node.variable})`);
      }
      const at = (offset: number) => {
        const local: Scope = new Map(scope);
        local.set(node.variable, arithmetic["+"](x0, stepLike(x0, offset)));
        return ev(node.body, local);
      };
      const scale = Math.max(Math.abs(siMagnitude(x0)), 1e-3);
      const order = node.order;
      if (order < 1 || order > 4 || !Number.isInteger(order)) throw new EvalError("Derivatives of order 1–4 only");
      // Central differences; step grows with order to keep round-off in check.
      const h = scale * [0, 1e-5, 1e-4, 2e-3, 1e-2][order];
      const H = stepLike(x0, h);
      const combine = (coefficients: Array<[number, number]>, divisorPower: number) => {
        let total: Value | null = null;
        for (const [offset, weight] of coefficients) {
          const term = arithmetic["*"](at(offset * h), weight);
          total = total === null ? term : arithmetic["+"](total, term);
        }
        let divisor: Value = arithmetic["^"](H, divisorPower);
        if (order === 1) divisor = arithmetic["*"](divisor, 12);
        return arithmetic["/"](total as Value, divisor);
      };
      switch (order) {
        case 1: return combine([[-2, 1], [-1, -8], [1, 8], [2, -1]], 1);
        case 2: return combine([[-1, 1], [0, -2], [1, 1]], 2);
        case 3: return arithmetic["/"](combine([[-2, -1], [-1, 2], [1, -2], [2, 1]], 3), 2);
        default: return combine([[-2, 1], [-1, -4], [0, 6], [1, -4], [2, 1]], 4);
      }
    }
    case "integral": {
      const a = ev(node.lower);
      const b = ev(node.upper);
      const width = arithmetic["-"](b, a);
      const panels = 64;
      const panel = arithmetic["/"](width, panels);
      let total: Value | null = null;
      for (let p = 0; p < panels; p++) {
        const start = arithmetic["+"](a, arithmetic["*"](panel, p));
        for (let k = 0; k < GL_NODES.length; k++) {
          const x = arithmetic["+"](start, arithmetic["*"](panel, (GL_NODES[k] + 1) / 2));
          const local: Scope = new Map(scope);
          local.set(node.variable, x);
          const term = arithmetic["*"](ev(node.body, local), GL_WEIGHTS[k] / 2);
          total = total === null ? term : arithmetic["+"](total, term);
        }
      }
      return arithmetic["*"](total as Value, panel);
    }
    case "series": {
      const from = toNumber(ev(node.lower), "The lower limit");
      const to = toNumber(ev(node.upper), "The upper limit");
      if (!Number.isInteger(from) || !Number.isInteger(to)) throw new EvalError("Sum and product limits must be whole numbers");
      if (to - from > 100000) throw new EvalError("That's too many terms");
      let total: Value = node.kind === "sum" ? 0 : 1;
      let first = true;
      for (let i = from; i <= to; i++) {
        const local: Scope = new Map(scope);
        local.set(node.variable, i);
        const term = ev(node.body, local);
        if (first) total = term;
        else total = node.kind === "sum" ? arithmetic["+"](total, term) : arithmetic["*"](total, term);
        first = false;
      }
      return total;
    }
  }
}

export interface StatementResult {
  value?: Value;
  defined?: string;
}

/** Run one statement against the scope (definitions update it). */
export function runStatement(statement: Statement, scope: Scope): StatementResult {
  if (statement.kind === "define") {
    if (statement.params) {
      const fn: UserFunction = { kind: "function", name: statement.name, params: statement.params, body: statement.body };
      scope.set(statement.name, fn);
      if (statement.show) throw new EvalError("A function has no single value; evaluate it at a point, like f(2) =");
      return { defined: statement.name };
    }
    const value = evaluateNode(statement.body, scope);
    scope.set(statement.name, value);
    return statement.show ? { value, defined: statement.name } : { defined: statement.name };
  }
  if (statement.kind === "evaluate") return { value: evaluateNode(statement.expr, scope) };
  // A bare expression: check it evaluates, but show nothing.
  evaluateNode(statement.expr, scope);
  return {};
}
