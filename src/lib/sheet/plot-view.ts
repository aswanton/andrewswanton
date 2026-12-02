// Draw a PlotResult as an SVG X–Y graph in the style of a Mathcad plot: thin frame, light grid,
// serif tick labels, coloured traces. Log x axes get decade ticks with faint minor lines.

import type { PlotResult } from "../calc/plot";

export const PLOT_WIDTH = 440;
export const PLOT_HEIGHT = 260;
const MARGIN = { left: 56, right: 16, top: 24, bottom: 36 };
const TRACE_COLOURS = ["#c2412d", "#2f5f86", "#3f7f3a", "#7a4f9a"];
const SVG = "http://www.w3.org/2000/svg";

function niceTicks(min: number, max: number, target = 5): number[] {
  const span = max - min || Math.abs(max) || 1;
  const raw = span / target;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => span / s <= target + 1) ?? magnitude * 10;
  const ticks: number[] = [];
  // Extend to whole steps either side so the axis ends on a labelled tick.
  const end = Math.ceil(max / step - 1e-9) * step;
  for (let value = Math.floor(min / step + 1e-9) * step; value <= end + step * 1e-9; value += step) {
    ticks.push(Math.abs(value) < step * 1e-9 ? 0 : value);
  }
  return ticks;
}

function label(value: number): string {
  if (value === 0) return "0";
  const magnitude = Math.abs(value);
  let text: string;
  if (magnitude >= 1e5 || magnitude < 1e-3) {
    const exponent = Math.floor(Math.log10(magnitude));
    text = `${Number((value / 10 ** exponent).toPrecision(2))}e${exponent}`;
  } else {
    text = String(Number(value.toPrecision(4)));
  }
  return text.replace("-", "−");
}

function element<K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string | number>, parent: SVGElement) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  parent.append(node);
  return node;
}

export function drawPlot(svg: SVGSVGElement, plot: PlotResult) {
  svg.replaceChildren();
  svg.setAttribute("viewBox", `0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`);
  const innerWidth = PLOT_WIDTH - MARGIN.left - MARGIN.right;
  const innerHeight = PLOT_HEIGHT - MARGIN.top - MARGIN.bottom;

  // ---- domains
  const xMin = plot.xs[0];
  const xMax = plot.xs[plot.xs.length - 1];
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const series of plot.series) {
    for (const y of series.ys) {
      if (!Number.isFinite(y)) continue;
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
    }
  }
  if (!Number.isFinite(yMin)) {
    yMin = -1;
    yMax = 1;
  }
  if (yMax - yMin < 1e-12 * Math.max(1, Math.abs(yMax))) {
    yMin -= Math.abs(yMin) * 0.1 || 1;
    yMax += Math.abs(yMax) * 0.1 || 1;
  }
  const yTicks = niceTicks(yMin, yMax);
  yMin = Math.min(yMin, yTicks[0]);
  yMax = Math.max(yMax, yTicks[yTicks.length - 1]);

  const sx = plot.logX
    ? (x: number) => MARGIN.left + ((Math.log10(x) - Math.log10(xMin)) / (Math.log10(xMax) - Math.log10(xMin))) * innerWidth
    : (x: number) => MARGIN.left + ((x - xMin) / (xMax - xMin)) * innerWidth;
  const sy = (y: number) => MARGIN.top + (1 - (y - yMin) / (yMax - yMin)) * innerHeight;

  const grid = element("g", { stroke: "rgba(58,120,168,0.28)", "stroke-width": 1 }, svg);
  const minorGrid = element("g", { stroke: "rgba(58,120,168,0.12)", "stroke-width": 1 }, svg);
  const labels = element("g", { fill: "#1d2226", "font-family": "KaTeX_Main, 'Times New Roman', serif", "font-size": 12 }, svg);

  // ---- x ticks
  let xTicks: number[];
  if (plot.logX) {
    xTicks = [];
    for (let decade = Math.floor(Math.log10(xMin)); decade <= Math.ceil(Math.log10(xMax)); decade++) {
      const base = 10 ** decade;
      if (base >= xMin * 0.999 && base <= xMax * 1.001) xTicks.push(base);
      for (let m = 2; m <= 9; m++) {
        const minor = m * base;
        if (minor > xMin && minor < xMax) {
          const x = sx(minor);
          element("line", { x1: x, x2: x, y1: MARGIN.top, y2: MARGIN.top + innerHeight }, minorGrid);
        }
      }
    }
  } else {
    const span = xMax - xMin;
    xTicks = niceTicks(xMin, xMax).filter((x) => x >= xMin - span * 1e-9 && x <= xMax + span * 1e-9);
  }
  for (const tick of xTicks) {
    const x = sx(tick);
    element("line", { x1: x, x2: x, y1: MARGIN.top, y2: MARGIN.top + innerHeight }, grid);
    element("text", { x, y: MARGIN.top + innerHeight + 16, "text-anchor": "middle" }, labels).textContent = label(tick);
  }
  for (const tick of yTicks) {
    const y = sy(tick);
    element("line", { x1: MARGIN.left, x2: MARGIN.left + innerWidth, y1: y, y2: y }, grid);
    element("text", { x: MARGIN.left - 6, y: y + 4, "text-anchor": "end" }, labels).textContent = label(tick);
  }
  if (plot.yUnit) {
    element("text", { x: MARGIN.left - 6, y: MARGIN.top - 9, "text-anchor": "end", "font-style": "italic" }, labels).textContent = plot.yUnit;
  }
  if (plot.xUnit) {
    element("text", { x: MARGIN.left + innerWidth, y: MARGIN.top + innerHeight + 31, "text-anchor": "end", "font-style": "italic" }, labels).textContent = plot.xUnit;
  }

  // ---- frame (under the traces, so a trace along the edge stays visible)
  element("rect", {
    x: MARGIN.left,
    y: MARGIN.top,
    width: innerWidth,
    height: innerHeight,
    fill: "none",
    stroke: "#1d2226",
    "stroke-width": 1,
  }, svg);

  // ---- traces
  const clipId = `clip-${Math.random().toString(36).slice(2, 8)}`;
  const clip = element("clipPath", { id: clipId }, svg);
  element("rect", { x: MARGIN.left - 2, y: MARGIN.top - 2, width: innerWidth + 4, height: innerHeight + 4 }, clip);
  plot.series.forEach((series, index) => {
    let d = "";
    let pen = false;
    series.ys.forEach((y, i) => {
      if (!Number.isFinite(y)) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${sx(plot.xs[i]).toFixed(2)},${sy(y).toFixed(2)}`;
      pen = true;
    });
    element("path", {
      d,
      fill: "none",
      stroke: TRACE_COLOURS[index % TRACE_COLOURS.length],
      "stroke-width": 1.8,
      "stroke-linejoin": "round",
      "clip-path": `url(#${clipId})`,
    }, svg);
  });
}

export function traceColour(index: number) {
  return TRACE_COLOURS[index % TRACE_COLOURS.length];
}
