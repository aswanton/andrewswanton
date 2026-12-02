// X–Y plots, Mathcad style: one or more y expressions (comma-separated) against a variable
// swept between two limits. Every sample is evaluated with units, then both axes are scaled
// into the simplest unit for the largest value on them (so a filter sweep reads in kHz and a
// charging curve in ms and V).

import { evaluateNode, EvalError, siMagnitude, stepLike, type Scope, type Value } from "./evaluate";
import { math } from "./math";
import { ParseError, parseStatement, type Node } from "./parse";
import { applyPrefix, dimsOf, isDimensionless, isPureAngle, simplestTerms, type UnitTerm } from "./units";

export interface PlotSpec {
  /** y expression(s), LaTeX, comma-separated for several traces. */
  y: string;
  /** The swept variable's name, LaTeX. */
  x: string;
  xMin: string;
  xMax: string;
  logX?: boolean;
}

export interface PlotSeries {
  label: string;
  ys: number[];
}

export interface PlotResult {
  xs: number[];
  series: PlotSeries[];
  xUnit: string;
  yUnit: string;
  logX: boolean;
}

const SAMPLES = 241;

function isComplexValue(value: Value) {
  if (math.isComplex(value)) return true;
  return math.isUnit(value) && math.isComplex((value as unknown as { value: unknown }).value);
}

/** Split on commas that aren't inside braces or brackets. */
export function splitTopLevel(latex: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < latex.length; i++) {
    const c = latex[i];
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") depth--;
    else if (c === "\\") {
      // \left( / \right) count as brackets; \, is spacing; skip the command name
      if (latex.startsWith("\\left", i)) depth++;
      else if (latex.startsWith("\\right", i)) depth--;
      if (latex[i + 1] === ",") i++;
    } else if (c === "," && depth === 0) {
      parts.push(latex.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(latex.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function expression(latex: string, what: string): Node {
  if (!latex.trim()) throw new ParseError(`Fill in the ${what}`);
  const statement = parseStatement(latex);
  if (statement.kind === "define") throw new ParseError(`The ${what} can't be a definition`);
  return statement.expr;
}

/** Display unit for an axis: simplest unit, prefixed for the largest magnitude. */
function axisScale(sample: Value | null, largest: number): { factor: number; unit: string } {
  if (sample === null || typeof sample === "number" || !math.isUnit(sample)) return { factor: 1, unit: "" };
  const dims = dimsOf(sample);
  // Pure angles (phase) read in degrees.
  if (isPureAngle(dims)) return { factor: Math.PI / 180, unit: "°" };
  if (isDimensionless(dims)) return { factor: 1, unit: "" };
  const terms = simplestTerms(dims);
  const shown = applyPrefix(largest || 1, terms);
  const factor = (largest || 1) / shown.value;
  return { factor, unit: plainUnit(shown.terms) };
}

const SUPERSCRIPT: Record<string, string> = { "-": "⁻", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", ".": "·" };

export function plainUnit(terms: UnitTerm[]) {
  const part = (term: UnitTerm, sign: number) => {
    const exponent = term.exponent * sign;
    return exponent === 1 ? term.symbol : term.symbol + String(exponent).split("").map((c) => SUPERSCRIPT[c] ?? c).join("");
  };
  const top = terms.filter((t) => t.exponent > 0).map((t) => part(t, 1));
  const bottom = terms.filter((t) => t.exponent < 0).map((t) => part(t, -1));
  if (!bottom.length) return top.join("·");
  return `${top.length ? top.join("·") : "1"}/${bottom.join("·")}`;
}

export function runPlot(spec: PlotSpec, scope: Scope): PlotResult {
  const xNode = expression(spec.x, "x-axis variable");
  if (xNode.type !== "id") throw new ParseError("Put a single variable name under the x-axis");
  const variable = xNode.name;
  const low = evaluateNode(expression(spec.xMin, "lower x limit"), scope);
  const high = evaluateNode(expression(spec.xMax, "upper x limit"), scope);
  try {
    math.subtract(low as never, high as never);
  } catch {
    if (!(low === 0 || high === 0)) throw new EvalError("The x limits have different units");
  }
  const lowSI = siMagnitude(low);
  const highSI = siMagnitude(high);
  if (!(highSI > lowSI)) throw new EvalError("The upper x limit must be bigger than the lower");
  const logX = Boolean(spec.logX);
  if (logX && lowSI <= 0) throw new EvalError("A log axis needs a lower limit above zero");
  const like = math.isUnit(high) ? high : low;

  const traces = splitTopLevel(spec.y).map((latex) => ({ latex, node: expression(latex, "y expression") }));
  if (traces.length === 0) throw new ParseError("Fill in the y expression");

  const xsSI: number[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const t = i / (SAMPLES - 1);
    xsSI.push(logX ? lowSI * (highSI / lowSI) ** t : lowSI + (highSI - lowSI) * t);
  }

  let ySample: Value | null = null;
  let yDims: string | null = null;
  let largestY = 0;
  let firstError: string | null = null;
  const rawSeries = traces.map((trace) => {
    const ys = xsSI.map((xSI) => {
      const local: Scope = new Map(scope);
      local.set(variable, stepLike(like, xSI));
      try {
        const value = evaluateNode(trace.node, local);
        if (siMagnitude(value) !== siMagnitude(value) && isComplexValue(value)) {
          throw new EvalError("That trace is complex: plot |…|, arg(…), Re(…) or Im(…) of it");
        }
        const dimsKey = typeof value === "number" ? "" : JSON.stringify(dimsOf(value as never).slice(0, 7));
        if (yDims === null) {
          yDims = dimsKey;
          ySample = value;
        } else if (dimsKey !== yDims) {
          throw new EvalError("The traces have different units");
        }
        const si = siMagnitude(value);
        if (Number.isFinite(si)) largestY = Math.max(largestY, Math.abs(si));
        return si;
      } catch (error) {
        if (error instanceof EvalError && /different units|is complex/.test(error.message)) throw error;
        firstError ??= error instanceof Error ? error.message : String(error);
        return NaN;
      }
    });
    return { label: trace.latex, ys };
  });
  if (rawSeries.every((series) => series.ys.every((y) => !Number.isFinite(y)))) {
    throw new EvalError(firstError ?? "Nothing to plot");
  }

  const xScale = axisScale(like, Math.max(Math.abs(lowSI), Math.abs(highSI)));
  const yScale = axisScale(ySample, largestY);
  return {
    xs: xsSI.map((x) => x / xScale.factor),
    series: rawSeries.map((series) => ({ label: series.label, ys: series.ys.map((y) => y / yScale.factor) })),
    xUnit: xScale.unit,
    yUnit: yScale.unit,
    logX,
  };
}
