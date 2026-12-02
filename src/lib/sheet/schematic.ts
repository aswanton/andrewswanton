// A small schematic editor for illustration (no simulation).
//
// Parts snap to a 10 px grid and rotate in 90° steps. Wires are orthogonal polylines; a wire
// connects wherever its end lands on a pin, another wire's end, or the middle of another wire
// (a T, drawn with a dot). Wires that merely cross get a hop. While placing, moving or wiring,
// dashed guides show when pins line up, and the pin or wire you're about to connect to glows.

export type PartType = "R" | "C" | "L" | "D" | "NPN" | "NMOS" | "PMOS" | "OPAMP" | "V" | "VCC" | "GND";

export interface Point {
  x: number;
  y: number;
}

export interface Part {
  id: string;
  type: PartType;
  x: number;
  y: number;
  /** Quarter turns clockwise. */
  rot: 0 | 1 | 2 | 3;
  label: string;
  value: string;
  /** Where the designator / value text sits, relative to the part, once moved by hand. */
  labelAt?: Point;
  valueAt?: Point;
}

export interface Wire {
  id: string;
  points: Point[];
}

export interface SchematicData {
  width: number;
  height: number;
  parts: Part[];
  wires: Wire[];
}

const GRID = 10;
const SVG = "http://www.w3.org/2000/svg";
const INK = "#1d2226";
const ACCENT = "#c2412d";
const GUIDE = "rgba(47, 95, 134, 0.75)";
const HOP = 5;
const SNAP_RADIUS = 9;

// ---------------------------------------------------------------- symbols (local coordinates)

interface Symbol {
  pins: Point[];
  /** SVG path data, drawn with a stroke. */
  path: string;
  /** Extra elements: filled arrowheads, op-amp signs. */
  extras?: (rotate: (p: Point) => Point) => SVGElement[];
  /** Half-extent for hit testing. */
  box: { w: number; h: number };
  /** Where the label sits (rotated with the part, text stays upright). */
  label: Point;
  prefix: string;
  defaultValue: string;
  name: string;
}

const zigzag = (() => {
  // US-style resistor: leads to ±20, six peaks between.
  const peaks = [-20, -16.7, -10, -3.3, 3.3, 10, 16.7, 20];
  const ys = [0, -7, 7, -7, 7, -7, 7, 0];
  return `M-30 0 L-20 0 ${peaks.map((x, i) => `L${x} ${ys[i]}`).join(" ")} L30 0`;
})();

const coils = "M-30 0 L-20 0 " + [0, 1, 2, 3].map((i) => `A5 5 0 0 1 ${-10 + i * 10} 0`).join(" ") + " L30 0";

function arrowhead(tip: Point, from: Point, rotate: (p: Point) => Point): SVGElement {
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  const size = 6;
  const a = { x: tip.x - ux * size - uy * size * 0.55, y: tip.y - uy * size + ux * size * 0.55 };
  const b = { x: tip.x - ux * size + uy * size * 0.55, y: tip.y - uy * size - ux * size * 0.55 };
  const pts = [tip, a, b].map(rotate);
  const polygon = document.createElementNS(SVG, "polygon");
  polygon.setAttribute("points", pts.map((p) => `${p.x},${p.y}`).join(" "));
  polygon.setAttribute("fill", INK);
  return polygon;
}

function textAt(p: Point, content: string, size = 13): SVGElement {
  const text = document.createElementNS(SVG, "text");
  text.setAttribute("x", String(p.x));
  text.setAttribute("y", String(p.y));
  text.setAttribute("font-size", String(size));
  text.setAttribute("text-anchor", "middle");
  text.setAttribute("dominant-baseline", "central");
  text.setAttribute("fill", INK);
  text.textContent = content;
  return text;
}

export const SYMBOLS: Record<PartType, Symbol> = {
  R: { name: "Resistor", prefix: "R", defaultValue: "10 kΩ", pins: [{ x: -30, y: 0 }, { x: 30, y: 0 }], path: zigzag, box: { w: 30, h: 9 }, label: { x: 0, y: -18 } },
  C: {
    name: "Capacitor", prefix: "C", defaultValue: "100 nF",
    pins: [{ x: -30, y: 0 }, { x: 30, y: 0 }],
    path: "M-30 0 L-4 0 M-4 -12 L-4 12 M4 -12 L4 12 M4 0 L30 0",
    box: { w: 30, h: 13 }, label: { x: 0, y: -22 },
  },
  L: { name: "Inductor", prefix: "L", defaultValue: "10 µH", pins: [{ x: -30, y: 0 }, { x: 30, y: 0 }], path: coils, box: { w: 30, h: 9 }, label: { x: 0, y: -16 } },
  NPN: {
    name: "BJT (NPN)", prefix: "Q", defaultValue: "2N3904",
    // B left, C top, E bottom
    pins: [{ x: -30, y: 0 }, { x: 10, y: -30 }, { x: 10, y: 30 }],
    path: "M-30 0 L-8 0 M-8 -14 L-8 14 M-8 -6 L10 -18 L10 -30 M-8 6 L10 18 L10 30",
    extras: (rotate) => [arrowhead({ x: 7, y: 16 }, { x: -8, y: 6 }, rotate)],
    box: { w: 26, h: 30 }, label: { x: 30, y: -6 },
  },
  NMOS: {
    name: "MOSFET (N-channel)", prefix: "M", defaultValue: "2N7000",
    // G left, D top, S bottom
    pins: [{ x: -30, y: 0 }, { x: 10, y: -30 }, { x: 10, y: 30 }],
    path: "M-30 0 L-12 0 M-12 -12 L-12 12 M-6 -14 L-6 -7 M-6 -3 L-6 3 M-6 7 L-6 14 M-6 -10 L10 -10 L10 -30 M-6 10 L10 10 L10 30 M-6 0 L10 0 L10 10",
    extras: (rotate) => [arrowhead({ x: -5, y: 0 }, { x: 4, y: 0 }, rotate)],
    box: { w: 26, h: 30 }, label: { x: 30, y: -6 },
  },
  D: {
    name: "Diode", prefix: "D", defaultValue: "1N4148",
    // anode left, cathode right
    pins: [{ x: -30, y: 0 }, { x: 30, y: 0 }],
    path: "M-30 0 L-8 0 M-8 -9 L-8 9 L8 0 Z M8 -9 L8 9 M8 0 L30 0",
    box: { w: 30, h: 10 }, label: { x: 0, y: -19 },
  },
  PMOS: {
    name: "MOSFET (P-channel)", prefix: "M", defaultValue: "BSS84",
    // G left, S top, D bottom; body arrow points out of the channel
    pins: [{ x: -30, y: 0 }, { x: 10, y: -30 }, { x: 10, y: 30 }],
    path: "M-30 0 L-12 0 M-12 -12 L-12 12 M-6 -14 L-6 -7 M-6 -3 L-6 3 M-6 7 L-6 14 M-6 -10 L10 -10 L10 -30 M-6 10 L10 10 L10 30 M-6 0 L10 0 L10 -10",
    extras: (rotate) => [arrowhead({ x: 8, y: 0 }, { x: -2, y: 0 }, rotate)],
    box: { w: 26, h: 30 }, label: { x: 30, y: -6 },
  },
  V: {
    name: "Voltage source", prefix: "V", defaultValue: "5 V",
    // + top, − bottom
    pins: [{ x: 0, y: -30 }, { x: 0, y: 30 }],
    path: "M0 -30 L0 -16 M0 16 L0 30 M16 0 A16 16 0 1 1 -16 0 A16 16 0 1 1 16 0",
    extras: (rotate) => [textAt(rotate({ x: 0, y: -7 }), "+", 13), textAt(rotate({ x: 0, y: 8 }), "−", 13)],
    box: { w: 17, h: 30 }, label: { x: 22, y: 0 },
  },
  VCC: {
    name: "Power net", prefix: "", defaultValue: "VCC",
    pins: [{ x: 0, y: 0 }],
    path: "M0 0 L0 -12 M-10 -12 L10 -12",
    box: { w: 11, h: 14 }, label: { x: 0, y: -22 },
  },
  OPAMP: {
    name: "Op-amp", prefix: "U", defaultValue: "",
    // − input, + input, output
    pins: [{ x: -40, y: -20 }, { x: -40, y: 20 }, { x: 50, y: 0 }],
    path: "M-30 -40 L-30 40 L40 0 Z M-40 -20 L-30 -20 M-40 20 L-30 20 M40 0 L50 0",
    extras: (rotate) => [textAt(rotate({ x: -21, y: -20 }), "−", 15), textAt(rotate({ x: -21, y: 20 }), "+", 15)],
    box: { w: 45, h: 40 }, label: { x: 10, y: -32 },
  },
  GND: { name: "Ground", prefix: "", defaultValue: "", pins: [{ x: 0, y: 0 }], path: "M0 0 L0 10 M-10 10 L10 10 M-6 14 L6 14 M-2 18 L2 18", box: { w: 11, h: 20 }, label: { x: 0, y: 0 } },
};

export const PALETTE: PartType[] = ["R", "C", "L", "D", "NPN", "NMOS", "PMOS", "OPAMP", "V", "VCC", "GND"];
const PALETTE_LABELS: Record<PartType, string> = {
  R: "R", C: "C", L: "L", D: "Diode", NPN: "BJT", NMOS: "N-FET", PMOS: "P-FET", OPAMP: "Op-amp", V: "Source", VCC: "VCC", GND: "GND",
};

// ---------------------------------------------------------------- geometry

const snap = (v: number) => Math.round(v / GRID) * GRID;
const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

function rotatePoint(p: Point, rot: number): Point {
  let { x, y } = p;
  for (let i = 0; i < rot; i++) [x, y] = [-y, x];
  return { x, y };
}

function pinsOf(part: Part): Point[] {
  return SYMBOLS[part.type].pins.map((pin) => {
    const r = rotatePoint(pin, part.rot);
    return { x: part.x + r.x, y: part.y + r.y };
  });
}

function segments(wire: Wire): Array<[Point, Point]> {
  const result: Array<[Point, Point]> = [];
  for (let i = 0; i < wire.points.length - 1; i++) result.push([wire.points[i], wire.points[i + 1]]);
  return result;
}

/** Is p strictly inside segment ab (not at its ends)? Segments are axis-aligned. */
function onSegmentInterior(p: Point, a: Point, b: Point) {
  if (Math.abs(a.y - b.y) < 0.5 && Math.abs(p.y - a.y) < 0.5) return p.x > Math.min(a.x, b.x) + 0.5 && p.x < Math.max(a.x, b.x) - 0.5;
  if (Math.abs(a.x - b.x) < 0.5 && Math.abs(p.x - a.x) < 0.5) return p.y > Math.min(a.y, b.y) + 0.5 && p.y < Math.max(a.y, b.y) - 0.5;
  return false;
}

function distanceToSegment(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return { distance: Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)), point: { x: a.x + dx * t, y: a.y + dy * t } };
}

/** Remove repeated points and merge straight runs. */
function tidy(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    if (out.length && same(out[out.length - 1], p)) continue;
    out.push({ x: p.x, y: p.y });
    while (out.length >= 3) {
      const [a, b, c] = out.slice(-3);
      const collinear = (Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5) || (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5);
      if (!collinear) break;
      out.splice(out.length - 2, 1);
    }
  }
  return out;
}

/** Right-angle route from a to b: horizontal first, or vertical first. */
function route(a: Point, b: Point, verticalFirst: boolean): Point[] {
  if (Math.abs(a.x - b.x) < 0.5 || Math.abs(a.y - b.y) < 0.5) return [a, b];
  return verticalFirst ? [a, { x: a.x, y: b.y }, b] : [a, { x: b.x, y: a.y }, b];
}

// ---------------------------------------------------------------- editor

type Tool = { kind: "select" } | { kind: "wire" } | { kind: "place"; type: PartType };

export interface SchematicEditor {
  element: HTMLElement;
  render(): void;
}

let idCounter = 0;
const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(idCounter++).toString(36)}`;

export function createSchematicEditor(data: SchematicData, onChange: () => void): SchematicEditor {
  const root = document.createElement("div");
  root.className = "schematic";

  // ---- palette
  const bar = document.createElement("div");
  bar.className = "schematic-bar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Schematic tools");
  const buttons = new Map<string, HTMLButtonElement>();
  const addButton = (key: string, label: string, title: string, action: () => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = title;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      action();
      svg.focus({ preventScroll: true });
    });
    bar.append(button);
    buttons.set(key, button);
  };
  addButton("select", "Select", "Select and move (Esc)", () => setTool({ kind: "select" }));
  addButton("wire", "Wire", "Draw wires (W)", () => setTool({ kind: "wire" }));
  for (const type of PALETTE) addButton(type, PALETTE_LABELS[type], `Place ${SYMBOLS[type].name}`, () => setTool({ kind: "place", type }));
  addButton("rotate", "⟳", "Rotate (R)", () => rotateSelection());
  addButton("delete", "Delete", "Delete selection (Del)", () => deleteSelection());
  addButton("undo", "↶", "Undo (Ctrl/⌘+Z)", () => undo());
  addButton("redo", "↷", "Redo (Ctrl/⌘+Shift+Z)", () => redo());

  // ---- drawing surface
  const svg = document.createElementNS(SVG, "svg");
  svg.classList.add("schematic-svg");
  svg.setAttribute("tabindex", "0");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Schematic drawing");
  const resize = document.createElement("span");
  resize.className = "schematic-resize";
  resize.title = "Drag to resize";
  root.append(bar, svg, resize);

  let tool: Tool = { kind: "select" };
  let selected: { kind: "part" | "wire"; id: string } | null = null;
  let cursor: Point | null = null;
  let ghostRot: Part["rot"] = 0;
  let drawing: Point[] | null = null;
  let verticalFirst = false;
  let dragging: { part: Part; offset: Point; attached: Array<{ wire: Wire; end: 0 | -1 }> } | null = null;
  let draggingText: { part: Part; field: "label" | "value"; offset: Point } | null = null;
  let hover: Point | null = null;

  function setTool(next: Tool) {
    tool = next;
    drawing = null;
    if (next.kind !== "select") selected = null;
    for (const [key, button] of buttons) {
      const active = (next.kind === "place" && key === next.type) || key === next.kind;
      button.setAttribute("aria-pressed", String(active));
    }
    svg.style.cursor = next.kind === "select" ? "default" : "crosshair";
    render();
  }

  // ---- history: a snapshot after every change
  const snapshot = () => JSON.stringify({ width: data.width, height: data.height, parts: data.parts, wires: data.wires });
  const history: string[] = [snapshot()];
  let historyIndex = 0;

  function restore(state: string) {
    const parsed = JSON.parse(state) as SchematicData;
    data.width = parsed.width;
    data.height = parsed.height;
    data.parts = parsed.parts;
    data.wires = parsed.wires;
    selected = null;
    drawing = null;
    dragging = null;
    onChange();
    render();
  }

  function undo() {
    if (drawing) {
      drawing = null;
      render();
      return;
    }
    if (historyIndex === 0) return;
    historyIndex--;
    restore(history[historyIndex]);
  }

  function redo() {
    if (historyIndex >= history.length - 1) return;
    historyIndex++;
    restore(history[historyIndex]);
  }

  function changed() {
    cutThroughParts();
    const state = snapshot();
    if (state !== history[historyIndex]) {
      history.splice(historyIndex + 1);
      history.push(state);
      if (history.length > 200) history.shift();
      historyIndex = history.length - 1;
    }
    updateHistoryButtons();
    onChange();
    render();
  }

  function updateHistoryButtons() {
    buttons.get("undo")?.toggleAttribute("disabled", historyIndex === 0);
    buttons.get("redo")?.toggleAttribute("disabled", historyIndex >= history.length - 1);
  }

  /**
   * LTspice-style: where a straight run of wire passes over two pins of the same part, the
   * wire connects at both pins and the stretch across the part's body is removed. A single
   * pin lying on a wire simply connects there (shown with a dot).
   */
  function cutThroughParts() {
    const onSegment = (p: Point, a: Point, b: Point) =>
      (Math.abs(a.y - b.y) < 0.5 && Math.abs(p.y - a.y) < 0.5 && p.x >= Math.min(a.x, b.x) - 0.5 && p.x <= Math.max(a.x, b.x) + 0.5) ||
      (Math.abs(a.x - b.x) < 0.5 && Math.abs(p.x - a.x) < 0.5 && p.y >= Math.min(a.y, b.y) - 0.5 && p.y <= Math.max(a.y, b.y) + 0.5);
    for (let guard = 0; guard < 50; guard++) {
      let cut = false;
      outer: for (const part of data.parts) {
        const pins = pinsOf(part);
        if (pins.length < 2) continue;
        for (let w = 0; w < data.wires.length; w++) {
          const wire = data.wires[w];
          for (let k = 0; k < wire.points.length - 1; k++) {
            const a = wire.points[k];
            const b = wire.points[k + 1];
            const hits = pins.filter((pin) => onSegment(pin, a, b));
            if (hits.length < 2) continue;
            // The two pins furthest apart along the segment bound the part's body.
            const along = (p: Point) => Math.abs(p.x - a.x) + Math.abs(p.y - a.y);
            hits.sort((p, q) => along(p) - along(q));
            const near = hits[0];
            const far = hits[hits.length - 1];
            const before = tidy([...wire.points.slice(0, k + 1), near]);
            const after = tidy([far, ...wire.points.slice(k + 1)]);
            const replacement = [before, after].filter((points) => points.length >= 2).map((points, index) => ({ id: index === 0 ? wire.id : newId("w"), points }));
            data.wires.splice(w, 1, ...replacement);
            cut = true;
            break outer;
          }
        }
      }
      if (!cut) return;
    }
  }

  function localPoint(event: PointerEvent | MouseEvent): Point {
    const bounds = svg.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }

  // ---- connectable nodes
  function allPins(except?: Part) {
    return data.parts.filter((part) => part !== except).flatMap(pinsOf);
  }

  /** Nearest pin, wire end, or point on a wire, within reach of p. */
  function nearestNode(p: Point, exceptWire?: Point[]): Point | null {
    let best: Point | null = null;
    let bestDistance = SNAP_RADIUS;
    const consider = (q: Point) => {
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < bestDistance) {
        bestDistance = d;
        best = q;
      }
    };
    allPins().forEach(consider);
    for (const wire of data.wires) {
      consider(wire.points[0]);
      consider(wire.points[wire.points.length - 1]);
    }
    if (!best) {
      for (const wire of data.wires) {
        for (const [a, b] of segments(wire)) {
          const hit = distanceToSegment(p, a, b);
          if (hit.distance < SNAP_RADIUS) {
            // Land on the grid along the wire.
            const q = Math.abs(a.y - b.y) < 0.5 ? { x: snap(hit.point.x), y: a.y } : { x: a.x, y: snap(hit.point.y) };
            if (hit.distance < bestDistance) {
              bestDistance = hit.distance;
              best = q;
            }
          }
        }
      }
    }
    if (best && exceptWire?.some((q) => same(q, best!))) return null;
    return best;
  }

  function isConnectable(p: Point) {
    if (allPins().some((q) => same(q, p))) return true;
    return data.wires.some((wire) => same(wire.points[0], p) || same(wire.points[wire.points.length - 1], p) || segments(wire).some(([a, b]) => onSegmentInterior(p, a, b)));
  }

  // ---- hit testing
  function partAt(p: Point): Part | null {
    for (let i = data.parts.length - 1; i >= 0; i--) {
      const part = data.parts[i];
      const box = SYMBOLS[part.type].box;
      const local = rotatePoint({ x: p.x - part.x, y: p.y - part.y }, (4 - part.rot) % 4);
      if (Math.abs(local.x) <= box.w + 4 && Math.abs(local.y) <= box.h + 4) return part;
    }
    return null;
  }

  function wireAt(p: Point): Wire | null {
    for (const wire of data.wires) {
      if (segments(wire).some(([a, b]) => distanceToSegment(p, a, b).distance < 5)) return wire;
    }
    return null;
  }

  // ---- actions
  function placePart(type: PartType, at: Point) {
    const symbol = SYMBOLS[type];
    let label = "";
    if (symbol.prefix) {
      const used = new Set(data.parts.filter((p) => p.type === type || SYMBOLS[p.type].prefix === symbol.prefix).map((p) => p.label));
      let n = 1;
      while (used.has(`${symbol.prefix}${n}`)) n++;
      label = `${symbol.prefix}${n}`;
    }
    const part: Part = { id: newId("p"), type, x: snap(at.x), y: snap(at.y), rot: ghostRot, label, value: symbol.defaultValue };
    data.parts.push(part);
    selected = { kind: "part", id: part.id };
    setTool({ kind: "select" });
    changed();
  }

  function rotateSelection() {
    if (tool.kind === "place") {
      ghostRot = ((ghostRot + 1) % 4) as Part["rot"];
      render();
      return;
    }
    if (selected?.kind !== "part") return;
    const part = data.parts.find((p) => p.id === selected!.id);
    if (!part) return;
    const before = pinsOf(part);
    part.rot = ((part.rot + 1) % 4) as Part["rot"];
    delete part.labelAt;
    delete part.valueAt;
    // Keep attached wires attached.
    const after = pinsOf(part);
    before.forEach((old, index) => moveWireEnds(old, after[index]));
    changed();
  }

  function deleteSelection() {
    if (!selected) return;
    if (selected.kind === "part") data.parts = data.parts.filter((p) => p.id !== selected!.id);
    else data.wires = data.wires.filter((w) => w.id !== selected!.id);
    selected = null;
    changed();
  }

  /** Move every wire end sitting on `from` to `to`, bending its neighbour to stay square. */
  function moveWireEnds(from: Point, to: Point) {
    for (const wire of data.wires) {
      for (const end of [0, -1] as const) {
        const index = end === 0 ? 0 : wire.points.length - 1;
        if (!same(wire.points[index], from)) continue;
        followEnd(wire, end, to);
      }
    }
  }

  /**
   * Move one end of a wire to `to`, keeping every segment horizontal or vertical. A straight
   * wire becomes a dog-leg (the bend halfway), so both ends still leave their pins square.
   */
  function followEnd(wire: Wire, end: 0 | -1, to: Point) {
    const points = wire.points;
    const index = end === 0 ? 0 : points.length - 1;
    if (points.length === 1) {
      points[0] = { ...to };
      return;
    }
    const neighbourIndex = end === 0 ? 1 : points.length - 2;
    const old = points[index];
    const neighbour = points[neighbourIndex];
    const wasHorizontal = Math.abs(old.y - neighbour.y) < 0.5;
    if (points.length === 2) {
      const fixed = neighbour;
      let path: Point[];
      if (wasHorizontal) {
        const mx = snap((fixed.x + to.x) / 2);
        path = [fixed, { x: mx, y: fixed.y }, { x: mx, y: to.y }, { ...to }];
      } else {
        const my = snap((fixed.y + to.y) / 2);
        path = [fixed, { x: fixed.x, y: my }, { x: to.x, y: my }, { ...to }];
      }
      wire.points = tidy(end === 0 ? path.reverse() : path);
      return;
    }
    if (wasHorizontal) neighbour.y = to.y;
    else neighbour.x = to.x;
    points[index] = { ...to };
    wire.points = tidy(points);
  }

  function finishWire(points: Point[]) {
    const clean = tidy(points);
    if (clean.length >= 2) data.wires.push({ id: newId("w"), points: clean });
    drawing = null;
    changed();
  }

  /** Edit a designator or value in place, with a small box over the text. */
  function editText(part: Part, field: "label" | "value") {
    root.querySelector(".schematic-edit")?.remove();
    const at = textPositions(part)[field];
    const input = document.createElement("input");
    input.className = "schematic-edit";
    input.value = part[field];
    input.setAttribute("aria-label", field === "label" ? "Designator" : "Value");
    const svgBox = svg.getBoundingClientRect();
    const rootBox = root.getBoundingClientRect();
    input.style.left = `${svgBox.left - rootBox.left + part.x + at.x - 4}px`;
    input.style.top = `${svgBox.top - rootBox.top + part.y + at.y - 11}px`;
    root.append(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      if (commit && input.value.trim() !== part[field]) {
        part[field] = input.value.trim();
        changed();
      }
      input.remove();
      svg.focus({ preventScroll: true });
    };
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") finish(true);
      if (event.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("pointerdown", (event) => event.stopPropagation());
  }

  // ---- pointer
  svg.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
    svg.focus({ preventScroll: true });
    const p = localPoint(event);
    const g = { x: snap(p.x), y: snap(p.y) };
    if (tool.kind === "place") {
      placePart(tool.type, g);
      return;
    }
    if (tool.kind === "wire") {
      const node = nearestNode(p);
      const target = node ?? g;
      if (!drawing) {
        drawing = [target];
      } else {
        const last = drawing[drawing.length - 1];
        const path = route(last, target, verticalFirst);
        drawing.push(...path.slice(1));
        // Ending on something you can connect to finishes the wire.
        if (node && isConnectable(node) && drawing.length > 1) finishWire(drawing);
      }
      render();
      return;
    }
    // select: a designator or value grabs just that text
    const textTarget = (event.target as Element).closest?.("[data-field]");
    if (textTarget) {
      const textPart = data.parts.find((candidate) => candidate.id === textTarget.getAttribute("data-part"));
      const field = textTarget.getAttribute("data-field") as "label" | "value";
      if (textPart) {
        selected = { kind: "part", id: textPart.id };
        const at = textPositions(textPart)[field];
        draggingText = { part: textPart, field, offset: { x: p.x - (textPart.x + at.x), y: p.y - (textPart.y + at.y) } };
        svg.setPointerCapture(event.pointerId);
        render();
        return;
      }
    }
    const part = partAt(p);
    if (part) {
      selected = { kind: "part", id: part.id };
      const pins = pinsOf(part);
      const attached: Array<{ wire: Wire; end: 0 | -1 }> = [];
      for (const wire of data.wires) {
        if (pins.some((pin) => same(pin, wire.points[0]))) attached.push({ wire, end: 0 });
        if (pins.some((pin) => same(pin, wire.points[wire.points.length - 1]))) attached.push({ wire, end: -1 });
      }
      dragging = { part, offset: { x: p.x - part.x, y: p.y - part.y }, attached };
      svg.setPointerCapture(event.pointerId);
    } else {
      const wire = wireAt(p);
      selected = wire ? { kind: "wire", id: wire.id } : null;
    }
    render();
  });

  svg.addEventListener("pointermove", (event) => {
    const p = localPoint(event);
    cursor = { x: snap(p.x), y: snap(p.y) };
    hover = tool.kind === "wire" ? nearestNode(p) : null;
    if (draggingText) {
      const { part, field, offset } = draggingText;
      const at = { x: Math.round(p.x - offset.x - part.x), y: Math.round(p.y - offset.y - part.y) };
      if (field === "label") part.labelAt = at;
      else part.valueAt = at;
    }
    if (dragging) {
      const part = dragging.part;
      const before = pinsOf(part);
      const nx = snap(p.x - dragging.offset.x);
      const ny = snap(p.y - dragging.offset.y);
      if (nx !== part.x || ny !== part.y) {
        part.x = nx;
        part.y = ny;
        const after = pinsOf(part);
        for (const { wire, end } of dragging.attached) {
          const index = end === 0 ? 0 : wire.points.length - 1;
          const pinIndex = before.findIndex((pin) => same(pin, wire.points[index]));
          if (pinIndex >= 0) followEnd(wire, end, after[pinIndex]);
        }
      }
    }
    render();
  });

  const endDrag = () => {
    if (dragging || draggingText) {
      dragging = null;
      draggingText = null;
      changed();
    }
  };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", endDrag);
  svg.addEventListener("pointerleave", () => {
    cursor = null;
    hover = null;
    if (!dragging) render();
  });

  svg.addEventListener("dblclick", (event) => {
    const p = localPoint(event);
    if (tool.kind === "wire" && drawing) {
      finishWire(drawing);
      return;
    }
    const textTarget = (event.target as Element).closest?.("[data-field]");
    if (textTarget) {
      const textPart = data.parts.find((candidate) => candidate.id === textTarget.getAttribute("data-part"));
      if (textPart) editText(textPart, textTarget.getAttribute("data-field") as "label" | "value");
      return;
    }
    const part = partAt(p);
    if (part && part.type !== "GND") editText(part, "value");
  });

  svg.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && (event.key === "z" || event.key === "Z")) {
      if (event.shiftKey) redo();
      else undo();
    } else if ((event.metaKey || event.ctrlKey) && (event.key === "y" || event.key === "Y")) {
      redo();
    } else if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    } else if (event.key === "Escape") {
      if (drawing && drawing.length > 1) finishWire(drawing);
      else setTool({ kind: "select" });
    } else if (event.key === "r" || event.key === "R") {
      rotateSelection();
    } else if (event.key === "w" || event.key === "W") {
      setTool({ kind: "wire" });
    } else if (event.key === "/" || event.key === " ") {
      verticalFirst = !verticalFirst;
      render();
    } else if (event.key === "Delete" || event.key === "Backspace") {
      deleteSelection();
    } else if (event.key === "Enter" && drawing) {
      finishWire(drawing);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });

  // ---- resize handle
  resize.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    resize.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startY = event.clientY;
    const width = data.width;
    const height = data.height;
    const move = (e: PointerEvent) => {
      data.width = Math.max(200, Math.round((width + e.clientX - startX) / 20) * 20);
      data.height = Math.max(120, Math.round((height + e.clientY - startY) / 20) * 20);
      render();
    };
    const up = () => {
      resize.removeEventListener("pointermove", move);
      resize.removeEventListener("pointerup", up);
      onChange();
    };
    resize.addEventListener("pointermove", move);
    resize.addEventListener("pointerup", up);
  });

  // ---------------------------------------------------------------- rendering
  function el<K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string | number>, parent: Element = svg) {
    const node = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    parent.append(node);
    return node;
  }

  function drawPart(part: Part, options: { ghost?: boolean; selected?: boolean } = {}) {
    const symbol = SYMBOLS[part.type];
    const group = el("g", {
      transform: `translate(${part.x} ${part.y})`,
      opacity: options.ghost ? 0.5 : 1,
    });
    const rotate = (p: Point) => rotatePoint(p, part.rot);
    const body = el("g", { transform: `rotate(${part.rot * 90})` }, group);
    if (options.selected) {
      el("rect", { x: -symbol.box.w - 5, y: -symbol.box.h - 5, width: symbol.box.w * 2 + 10, height: symbol.box.h * 2 + 10, fill: "rgba(194,65,45,0.07)", stroke: ACCENT, "stroke-dasharray": "3 3", "stroke-width": 1 }, body);
    }
    el("path", { d: symbol.path, fill: part.type === "OPAMP" ? "rgba(255,255,255,0.6)" : "none", stroke: INK, "stroke-width": 1.6, "stroke-linejoin": "round", "stroke-linecap": "round" }, body);
    for (const extra of symbol.extras?.(rotate) ?? []) group.append(extra);
    if (!options.ghost) {
      const positions = textPositions(part);
      const isSelected = options.selected;
      for (const field of ["label", "value"] as const) {
        const content = part[field];
        if (!content) continue;
        const at = positions[field];
        const text = el("text", {
          x: at.x,
          y: at.y,
          "font-size": 13,
          "text-anchor": positions.anchor,
          "dominant-baseline": "central",
          "font-style": field === "label" ? "italic" : "normal",
          fill: INK,
          class: "schematic-label",
          "data-part": part.id,
          "data-field": field,
          style: "cursor: move",
        }, group);
        text.textContent = content;
        if (isSelected) text.setAttribute("text-decoration", "underline");
      }
    }
  }

  /** Default spots for designator and value: stacked beside or above the symbol, text upright. */
  function textPositions(part: Part): { label: Point; value: Point; anchor: "start" | "middle" | "end" } {
    const base = rotatePoint(SYMBOLS[part.type].label, part.rot);
    const anchor = Math.abs(base.x) < 1 ? "middle" : base.x > 0 ? "start" : "end";
    let label: Point;
    let value: Point;
    if (anchor === "middle") {
      if (base.y < 0) {
        label = { x: base.x, y: base.y - 14 };
        value = { x: base.x, y: base.y };
      } else {
        label = { x: base.x, y: base.y };
        value = { x: base.x, y: base.y + 14 };
      }
    } else {
      label = { x: base.x, y: base.y - 7 };
      value = { x: base.x, y: base.y + 8 };
    }
    // A part with only a value (power nets) puts it where the designator would go.
    if (!part.label) value = SYMBOLS[part.type].prefix ? value : { x: base.x, y: base.y };
    return { label: part.labelAt ?? label, value: part.valueAt ?? value, anchor };
  }

  function render() {
    svg.replaceChildren();
    svg.setAttribute("width", String(data.width));
    svg.setAttribute("height", String(data.height));
    svg.setAttribute("viewBox", `0 0 ${data.width} ${data.height}`);
    root.style.width = `${data.width}px`;

    // ---- alignment guides for whatever is being placed, moved or wired
    const subject: Point[] = [];
    let exclude: Part | undefined;
    if (tool.kind === "place" && cursor) {
      const ghost: Part = { id: "ghost", type: tool.type, x: cursor.x, y: cursor.y, rot: ghostRot, label: "", value: "" };
      subject.push(...pinsOf(ghost), { x: ghost.x, y: ghost.y });
    } else if (dragging) {
      exclude = dragging.part;
      subject.push(...pinsOf(dragging.part));
    } else if (tool.kind === "wire" && cursor) {
      subject.push(hover ?? cursor);
    }
    if (subject.length) {
      const others = [
        ...allPins(exclude),
        ...data.wires.flatMap((w) => [w.points[0], w.points[w.points.length - 1]]),
      ];
      const xs = new Set<number>();
      const ys = new Set<number>();
      for (const s of subject) {
        for (const o of others) {
          if (same(s, o)) continue;
          if (Math.abs(s.x - o.x) < 0.5) xs.add(s.x);
          if (Math.abs(s.y - o.y) < 0.5) ys.add(s.y);
        }
      }
      for (const x of xs) el("line", { x1: x, x2: x, y1: 0, y2: data.height, stroke: GUIDE, "stroke-width": 1, "stroke-dasharray": "4 4" });
      for (const y of ys) el("line", { x1: 0, x2: data.width, y1: y, y2: y, stroke: GUIDE, "stroke-width": 1, "stroke-dasharray": "4 4" });
    }

    // ---- wires, with hops where they cross without connecting
    const allSegments = data.wires.flatMap((wire) => segments(wire).map((s) => ({ wire, a: s[0], b: s[1] })));
    const verticals = allSegments.filter((s) => Math.abs(s.a.x - s.b.x) < 0.5);
    for (const wire of data.wires) {
      const isSelected = selected?.kind === "wire" && selected.id === wire.id;
      let d = "";
      segments(wire).forEach(([a, b], index) => {
        if (index === 0) d += `M${a.x} ${a.y}`;
        const horizontal = Math.abs(a.y - b.y) < 0.5;
        if (horizontal) {
          const direction = Math.sign(b.x - a.x) || 1;
          const crossings = verticals
            .filter((v) => v.wire !== wire || true)
            .map((v) => ({ x: v.a.x, v }))
            .filter(({ x, v }) => {
              const crossing = { x, y: a.y };
              return onSegmentInterior(crossing, a, b) && onSegmentInterior(crossing, v.a, v.b);
            })
            .map(({ x }) => x)
            .sort((p, q) => (p - q) * direction);
          for (const x of crossings) {
            d += ` L${x - HOP * direction} ${a.y} A${HOP} ${HOP} 0 0 ${direction > 0 ? 1 : 0} ${x + HOP * direction} ${a.y}`;
          }
        }
        d += ` L${b.x} ${b.y}`;
      });
      el("path", { d, fill: "none", stroke: isSelected ? ACCENT : INK, "stroke-width": isSelected ? 2.2 : 1.6, "stroke-linejoin": "round", "stroke-linecap": "round" });
    }

    // ---- parts
    for (const part of data.parts) drawPart(part, { selected: selected?.kind === "part" && selected.id === part.id });

    // ---- junction dots: three or more connections meeting at a point
    const pins = allPins();
    const candidates: Point[] = [...pins];
    for (const wire of data.wires) candidates.push(wire.points[0], wire.points[wire.points.length - 1]);
    const dotted: Point[] = [];
    for (const p of candidates) {
      if (dotted.some((q) => same(p, q))) continue;
      let count = 0;
      for (const wire of data.wires) {
        if (same(wire.points[0], p)) count++;
        if (same(wire.points[wire.points.length - 1], p)) count++;
        for (const [a, b] of segments(wire)) if (onSegmentInterior(p, a, b)) count += 2;
        // A corner sitting on the point counts as two ends.
        for (let i = 1; i < wire.points.length - 1; i++) if (same(wire.points[i], p)) count += 2;
      }
      count += pins.filter((q) => same(q, p)).length;
      if (count >= 3) {
        dotted.push(p);
        el("circle", { cx: p.x, cy: p.y, r: 3.2, fill: INK });
      }
    }

    // ---- unconnected pin ends: small open circles, like a hand-drawn schematic
    for (const pin of pins) {
      const connected = data.wires.some((w) => w.points.some((q) => same(q, pin)) || segments(w).some(([a, b]) => onSegmentInterior(pin, a, b))) ||
        pins.filter((q) => same(q, pin)).length > 1;
      if (!connected) el("circle", { cx: pin.x, cy: pin.y, r: 2, fill: "var(--paper, #fbfbf6)", stroke: INK, "stroke-width": 1 });
    }

    // ---- wire being drawn
    if (tool.kind === "wire" && drawing && cursor) {
      const last = drawing[drawing.length - 1];
      const preview = [...drawing, ...route(last, hover ?? cursor, verticalFirst).slice(1)];
      el("polyline", { points: preview.map((p) => `${p.x},${p.y}`).join(" "), fill: "none", stroke: ACCENT, "stroke-width": 1.6, "stroke-dasharray": "5 3" });
    }

    // ---- node highlight
    if (tool.kind === "wire" && hover) {
      el("circle", { cx: hover.x, cy: hover.y, r: 7, fill: "rgba(194,65,45,0.15)", stroke: ACCENT, "stroke-width": 1.5 });
    } else if (tool.kind === "wire" && cursor) {
      el("circle", { cx: cursor.x, cy: cursor.y, r: 2.5, fill: ACCENT });
    }

    // ---- part being placed
    if (tool.kind === "place" && cursor) {
      drawPart({ id: "ghost", type: tool.type, x: cursor.x, y: cursor.y, rot: ghostRot, label: "", value: "" }, { ghost: true });
    }
  }

  setTool({ kind: "select" });
  updateHistoryButtons();
  return { element: root, render };
}
