// Run a worksheet: regions are evaluated in reading order (top to bottom, then left to right),
// so a value can only be used below or to the right of where it's defined, as in Mathcad.

import { EvalError, runStatement, type Scope } from "./evaluate";
import { ParseError, parseStatement } from "./parse";
import { runPlot, type PlotResult, type PlotSpec } from "./plot";
import { formatValue, type Formatted } from "./units";

export interface MathRegionInput {
  id: string;
  x: number;
  y: number;
  latex: string;
  /** Display unit override for the result, mathjs syntax (e.g. "kN*m"). */
  unit?: string;
  /** Present for X–Y plot regions instead of latex. */
  plot?: PlotSpec;
}

export interface RegionOutcome {
  id: string;
  result?: Formatted;
  error?: string;
  defines?: string;
  plot?: PlotResult;
}

export function evaluateSheet(regions: MathRegionInput[]): Map<string, RegionOutcome> {
  const scope: Scope = new Map();
  const outcomes = new Map<string, RegionOutcome>();
  const ordered = regions.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
  for (const region of ordered) {
    const outcome: RegionOutcome = { id: region.id };
    outcomes.set(region.id, outcome);
    if (region.plot) {
      try {
        outcome.plot = runPlot(region.plot, scope);
      } catch (error) {
        outcome.error = error instanceof Error ? error.message : String(error);
      }
      continue;
    }
    if (!region.latex.trim()) continue;
    try {
      const statement = parseStatement(region.latex);
      const result = runStatement(statement, scope);
      if (result.defined) outcome.defines = result.defined;
      if (result.value !== undefined) outcome.result = formatValue(result.value, region.unit);
    } catch (error) {
      if (error instanceof ParseError || error instanceof EvalError) outcome.error = error.message;
      else outcome.error = error instanceof Error ? error.message : String(error);
    }
  }
  return outcomes;
}
