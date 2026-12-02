// Picking "the simplest unit" for a result, and writing values as LaTeX.
//
// mathjs carries every quantity as an SI value plus a dimension vector. To display it, search
// for the shortest way to write those dimensions: at most one named SI unit (N, Pa, J, W, …)
// raised to ±1, times whatever base units are left over. Shorter wins; ties go to the units
// engineers reach for first (N before J, so EI reads N·m² rather than J·m). Then choose an
// engineering prefix that puts the number between 1 and 1000: 0.0225 m → 22.5 mm.

import type { Unit } from "mathjs";
import { math } from "./math";

// mathjs dimension order: MASS, LENGTH, TIME, CURRENT, TEMPERATURE, LUMINOUS_INTENSITY,
// AMOUNT_OF_SUBSTANCE, ANGLE, BIT
type Dims = number[];
const BASE = ["kg", "m", "s", "A", "K", "cd", "mol", "rad", "b"];
const SIGNIFICANT_DIMS = 7; // angle and bit are treated as dimensionless

interface Named {
  symbol: string;
  dims: Dims;
  preference: number;
  /** Only when it is the whole unit: 20 Hz, but never Hz·m for a speed or 1/Hz for a time. */
  alone?: boolean;
}

const d = (mass: number, length: number, time: number, current = 0, temperature = 0): Dims =>
  [mass, length, time, current, temperature, 0, 0, 0, 0];

const NAMED: Named[] = [
  { symbol: "N", dims: d(1, 1, -2), preference: 0 },
  { symbol: "Pa", dims: d(1, -1, -2), preference: 0.05 },
  // Energy reads as J (W·h → MJ). For a torque or moment, set the display unit to N*m.
  { symbol: "J", dims: d(1, 2, -2), preference: 0.15 },
  { symbol: "W", dims: d(1, 2, -3), preference: 0.1 },
  // Anything per second reads as a frequency (Hz) rather than 1/s.
  { symbol: "Hz", dims: d(0, 0, -1), preference: -0.1, alone: true },
  { symbol: "C", dims: d(0, 0, 1, 1), preference: 0.1 },
  { symbol: "V", dims: d(1, 2, -3, -1), preference: 0.1 },
  { symbol: "Ω", dims: d(1, 2, -3, -2), preference: 0.1 },
  { symbol: "F", dims: d(-1, -2, 4, 2), preference: 0.1 },
  { symbol: "H", dims: d(1, 2, -2, -2), preference: 0.1 },
  { symbol: "Wb", dims: d(1, 2, -2, -1), preference: 0.1 },
  { symbol: "T", dims: d(1, 0, -2, -1), preference: 0.1 },
  { symbol: "S", dims: d(-1, -2, 3, 2), preference: 0.15 },
];

export interface UnitTerm {
  symbol: string;
  exponent: number;
}

export function dimsOf(unit: Unit): Dims {
  // Combined dimensions of all the unit's parts.
  const dims = new Array(9).fill(0);
  for (const part of (unit as unknown as { units: Array<{ unit: { base: { dimensions: number[] } }; power: number }> }).units) {
    part.unit.base.dimensions.forEach((value, index) => {
      dims[index] += value * part.power;
    });
  }
  return dims;
}

export function isDimensionless(dims: Dims) {
  return dims.slice(0, SIGNIFICANT_DIMS).every((value) => Math.abs(value) < 1e-9);
}

/** Exactly one angle (rad, °) and nothing else: a phase. Shown in degrees. */
export function isPureAngle(dims: Dims) {
  return isDimensionless(dims) && Math.abs(dims[7] - 1) < 1e-9;
}

/** Shortest combination of named + base units for these dimensions. */
export function simplestTerms(dims: Dims): UnitTerm[] {
  let best: { terms: UnitTerm[]; score: number } | null = null;
  const candidates: Array<Named | null> = [null, ...NAMED];
  for (const named of candidates) {
    for (const exponent of named ? (named.alone ? [1] : [1, -1]) : [0]) {
      const residual = dims.slice(0, SIGNIFICANT_DIMS).map((value, index) => value - (named ? named.dims[index] * exponent : 0));
      if (named?.alone && residual.some((value) => Math.abs(value) > 1e-9)) continue;
      // Angular rates stay rad/s rather than becoming Hz.
      if (named?.alone && Math.abs(dims[7]) > 1e-9) continue;
      const terms: UnitTerm[] = [];
      if (named) terms.push({ symbol: named.symbol, exponent });
      residual.forEach((value, index) => {
        if (Math.abs(value) > 1e-9) terms.push({ symbol: BASE[index], exponent: Math.round(value * 1000) / 1000 });
      });
      const exponentSum = terms.reduce((sum, term) => sum + Math.abs(term.exponent), 0);
      // Dividing a named unit by kilograms (N/kg for an acceleration) reads badly.
      const awkward = named && residual[0] < -1e-9 ? 0.25 : 0;
      const score = terms.length + exponentSum * 0.1 + (named ? named.preference : 0) + awkward;
      if (!best || score < best.score - 1e-9) best = { terms, score };
    }
  }
  const terms = best?.terms ?? [];
  if (Math.abs(dims[7]) > 1e-9 && terms.length > 0) terms.push({ symbol: "rad", exponent: dims[7] });
  // Positive powers first, named unit leading.
  return terms.sort((a, b) => (b.exponent > 0 ? 1 : 0) - (a.exponent > 0 ? 1 : 0));
}

const PREFIXES: Array<[string, number]> = [
  ["G", 1e9], ["M", 1e6], ["k", 1e3], ["", 1], ["m", 1e-3], ["μ", 1e-6], ["n", 1e-9],
];
const ALLOWED_PREFIXES: Record<string, string[]> = {
  s: ["", "m", "μ", "n"],
  K: [""],
  rad: [""],
  cd: [""],
  b: [""],
  mol: ["", "m", "μ", "k"],
  g: ["", "k", "m", "μ"],
  Hz: ["", "k", "M", "G"],
};

/** Apply an engineering prefix to the leading term. Returns the value to display. */
export function applyPrefix(siValue: number, terms: UnitTerm[]): { value: number; terms: UnitTerm[] } {
  if (terms.length === 0) return { value: siValue, terms };
  const leadIndex = Math.max(0, terms.findIndex((term) => term.exponent > 0));
  const lead = terms[leadIndex];
  // Mass is prefixed on grams.
  const symbol = lead.symbol === "kg" ? "g" : lead.symbol;
  const massShift = lead.symbol === "kg" ? 1e3 ** lead.exponent : 1;
  const allowed = ALLOWED_PREFIXES[symbol] ?? PREFIXES.map(([p]) => p);
  const magnitude = Math.abs(siValue * massShift);
  let choice = lead.symbol === "kg" ? "k" : "";
  if (magnitude > 0 && Number.isFinite(magnitude)) {
    let bestDistance = Infinity;
    for (const [prefix, factor] of PREFIXES) {
      if (!allowed.includes(prefix)) continue;
      const shown = magnitude / factor ** lead.exponent;
      // Distance from [1, 1000) on a log scale.
      const log = Math.log10(shown);
      const distance = log < 0 ? -log : log >= 3 ? log - 2.999 : 0;
      if (distance < bestDistance - 1e-9) {
        bestDistance = distance;
        choice = prefix;
      }
    }
  }
  const factor = PREFIXES.find(([prefix]) => prefix === choice)?.[1] ?? 1;
  const value = (siValue * massShift) / factor ** lead.exponent;
  const updated = terms.slice();
  updated[leadIndex] = { symbol: `${choice}${symbol}`, exponent: lead.exponent };
  return { value, terms: updated };
}

// ---------------------------------------------------------------------------------------------
// LaTeX output

export function formatNumber(value: number): string {
  if (Number.isNaN(value)) return "\\mathrm{NaN}";
  if (!Number.isFinite(value)) return value > 0 ? "\\infty" : "-\\infty";
  if (Object.is(value, -0) || Math.abs(value) < 1e-300) return "0";
  const magnitude = Math.abs(value);
  if (magnitude >= 1e6 || magnitude < 1e-3) {
    const exponent = Math.floor(Math.log10(magnitude));
    let mantissa = Number((value / 10 ** exponent).toPrecision(4));
    let shift = exponent;
    if (Math.abs(mantissa) >= 10) {
      mantissa /= 10;
      shift += 1;
    }
    return `${trim(mantissa.toString())}\\cdot 10^{${shift}}`;
  }
  // Three decimals, like Mathcad, but keep at least four significant figures.
  const decimals = magnitude >= 1000 ? 1 : magnitude >= 1 ? 3 : 4;
  return trim(value.toFixed(decimals));
}

function trim(text: string) {
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

function symbolLatex(symbol: string) {
  const greek: Record<string, string> = { "μ": "\\mu ", "Ω": "\\Omega ", "°": "\\degree " };
  let out = "";
  let plain = "";
  for (const char of symbol) {
    if (greek[char]) {
      if (plain) out += `\\mathrm{${plain}}`;
      plain = "";
      out += greek[char];
    } else plain += char;
  }
  if (plain) out += `\\mathrm{${plain}}`;
  return out.trim();
}

export function termsLatex(terms: UnitTerm[]): string {
  const power = (term: UnitTerm, sign: number) => {
    const exponent = term.exponent * sign;
    return exponent === 1 ? symbolLatex(term.symbol) : `${symbolLatex(term.symbol)}^{${trim(exponent.toFixed(3))}}`;
  };
  const top = terms.filter((term) => term.exponent > 0).map((term) => power(term, 1));
  const bottom = terms.filter((term) => term.exponent < 0).map((term) => power(term, -1));
  if (bottom.length === 0) return top.join("\\cdot ");
  return `\\frac{${top.length ? top.join("\\cdot ") : "1"}}{${bottom.join("\\cdot ")}}`;
}

/** mathjs-syntax string for the same terms (for the unit override box). */
export function termsText(terms: UnitTerm[]): string {
  return terms.map((term) => (term.exponent === 1 ? term.symbol : `${term.symbol}^${trim(term.exponent.toFixed(3))}`)).join("*")
    .replace(/μ/g, "u").replace(/Ω/g, "ohm");
}

export interface Formatted {
  latex: string;
  numberLatex: string;
  unitLatex: string;
  unitText: string;
}

/** Format a value in its simplest unit, or in `displayUnit` if given and compatible. */
/** a + bj, with round-off on either part shown as 0. */
function formatComplex(re: number, im: number): string {
  const size = Math.hypot(re, im);
  const tiny = (x: number) => Math.abs(x) < 1e-15 || Math.abs(x) <= 1e-10 * size;
  if (tiny(im)) return formatNumber(tiny(re) ? 0 : re);
  const coefficient = formatNumber(Math.abs(im));
  const imaginary = `${coefficient === "1" ? "" : coefficient}\\mathrm{j}`;
  if (tiny(re)) return im < 0 ? `-${imaginary}` : imaginary;
  return `${formatNumber(re)}${im < 0 ? "-" : "+"}${imaginary}`;
}

function complexParts(value: unknown): { re: number; im: number } | null {
  if (math.isComplex(value)) return { re: (value as { re: number }).re, im: (value as { im: number }).im };
  return null;
}

export function formatValue(value: unknown, displayUnit?: string): Formatted {
  if (typeof value === "boolean") value = value ? 1 : 0;
  const plainComplex = complexParts(value);
  if (plainComplex) {
    const numberLatex = formatComplex(plainComplex.re, plainComplex.im);
    return { latex: numberLatex, numberLatex, unitLatex: "", unitText: "" };
  }
  if (math.isUnit(value)) {
    const raw = (value as unknown as { value: unknown }).value;
    const parts = complexParts(raw);
    if (parts) {
      const unit = value as Unit;
      const wrapNumber = (re: number, im: number) => {
        const text = formatComplex(re, im);
        return /[+-]/.test(text.slice(1)) ? `\\left(${text}\\right)` : text;
      };
      if (displayUnit) {
        const target = parseDisplayUnit(displayUnit);
        if (target && unit.equalBase(target)) {
          const scale = (math.unit(1, target.formatUnits()) as unknown as { value: number }).value;
          const numberLatex = wrapNumber(parts.re / scale, parts.im / scale);
          const terms = (target as unknown as { units: Array<{ prefix: { name: string }; unit: { name: string }; power: number }> }).units
            .map((part) => ({ symbol: `${part.prefix.name}${part.unit.name}`.replace(/^u(?=[a-zA-Z])/, "μ").replace(/ohm$/, "Ω"), exponent: part.power }));
          const unitLatex = termsLatex(terms);
          return { latex: `${numberLatex}\\,${unitLatex}`, numberLatex, unitLatex, unitText: displayUnit };
        }
      }
      const size = Math.hypot(parts.re, parts.im);
      const { value: shown, terms } = applyPrefix(size || 1, simplestTerms(dimsOf(unit)));
      const factor = (size || 1) / shown;
      const numberLatex = wrapNumber(parts.re / factor, parts.im / factor);
      const unitLatex = termsLatex(terms);
      return { latex: `${numberLatex}\\,${unitLatex}`, numberLatex, unitLatex, unitText: termsText(terms) };
    }
  }
  if (typeof value === "number") {
    const numberLatex = formatNumber(Math.abs(value) < 1e-15 ? 0 : value);
    return { latex: numberLatex, numberLatex, unitLatex: "", unitText: "" };
  }
  if (math.isUnit(value)) {
    const unit = value as Unit;
    if (displayUnit) {
      const target = parseDisplayUnit(displayUnit);
      if (target && unit.equalBase(target)) {
        const shown = unit.toNumber(target.formatUnits());
        const numberLatex = formatNumber(shown);
        const terms = (target as unknown as { units: Array<{ prefix: { name: string }; unit: { name: string }; power: number }> }).units
          .map((part) => ({ symbol: `${part.prefix.name}${part.unit.name}`.replace(/^u(?=[a-zA-Z])/, "μ").replace(/ohm$/, "Ω"), exponent: part.power }));
        const unitLatex = termsLatex(terms);
        return { latex: `${numberLatex}\\,${unitLatex}`, numberLatex, unitLatex, unitText: displayUnit };
      }
    }
    const dims = dimsOf(unit);
    let si = (unit as unknown as { value: number | null }).value ?? 0;
    // Zero threshold: round-off below 1e-15 (in SI) shows as 0, like Mathcad.
    if (Math.abs(si) < 1e-15) si = 0;
    if (isPureAngle(dims) && !displayUnit) {
      const numberLatex = formatNumber(Number(((si * 180) / Math.PI).toPrecision(12)));
      return { latex: `${numberLatex}\\degree`, numberLatex, unitLatex: "\\degree", unitText: "deg" };
    }
    if (isDimensionless(dims)) {
      const numberLatex = formatNumber(si);
      return { latex: numberLatex, numberLatex, unitLatex: "", unitText: "" };
    }
    const { value: shown, terms } = applyPrefix(si, simplestTerms(dims));
    const numberLatex = formatNumber(shown);
    const unitLatex = termsLatex(terms);
    return { latex: `${numberLatex}\\,${unitLatex}`, numberLatex, unitLatex, unitText: termsText(terms) };
  }
  if (typeof value === "function") throw new Error("That's a function; give it arguments to evaluate it");
  throw new Error("That result can't be displayed");
}

export function parseDisplayUnit(text: string): Unit | null {
  const cleaned = text.trim().replace(/·/g, "*").replace(/μ/g, "u").replace(/Ω/g, "ohm");
  if (!cleaned) return null;
  try {
    const parsed = math.unit(cleaned);
    return parsed.value === null ? parsed : math.unit(cleaned.replace(/^[\d.eE+-]+\s*/, ""));
  } catch {
    return null;
  }
}
