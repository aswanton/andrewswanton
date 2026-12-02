// The engineering notebook: a graph-paper sheet where you click anywhere and start typing.
//
// Mathcad conventions:
//   - Click empty paper to put the red crosshair there; start typing to create a math region.
//   - Type " to start a text region instead.
//   - In math, : gives ≔ (define), = at the end shows the result, / makes a fraction,
//     ^ a power, _ a subscript, * a multiplication dot.
//   - Enter or Esc leaves the region; the crosshair drops below it.
//   - Results are recomputed live, top to bottom. Click a result's unit to change it.
//   - Plot regions: y expression(s) on the left, the swept variable and its limits below.

import { convertLatexToMarkup, MathfieldElement } from "mathlive";
import "mathlive/fonts.css";
import "mathlive/static.css";
import type { PlotSpec } from "../calc/plot";
import { evaluateSheet, type RegionOutcome } from "../calc/sheet";
import { parseDisplayUnit } from "../calc/units";
import { EXAMPLE_REVISION, exampleSheet } from "./example";
import { KEYPAD_LAYOUTS } from "./keypad";
import { drawPlot, PLOT_HEIGHT, PLOT_WIDTH, traceColour } from "./plot-view";
import { createSchematicEditor, type SchematicData } from "./schematic";

export const CELL = 20;
const STORAGE_KEY = "notebook:sheet:v1";

export interface RegionData {
  id: string;
  kind: "math" | "text" | "plot" | "schematic";
  /** Grid cells from the top-left of the paper. */
  x: number;
  y: number;
  latex?: string;
  text?: string;
  unit?: string;
  plot?: PlotSpec;
  schematic?: SchematicData;
}

export interface SheetData {
  version: 1;
  title: { project: string; subject: string; by: string; date: string; sheet: string };
  regions: RegionData[];
  /** Set while the sheet is an untouched copy of the worked example (its revision). */
  example?: number;
}

MathfieldElement.fontsDirectory = null; // fonts.css above supplies them
MathfieldElement.soundsDirectory = null;

/** Phones and tablets: no physical keyboard, so maths gets an on-screen keypad. */
const TOUCH = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
if (TOUCH && typeof window !== "undefined" && window.mathVirtualKeyboard) {
  window.mathVirtualKeyboard.layouts = KEYPAD_LAYOUTS as never;
}

const newId = () => Math.random().toString(36).slice(2, 10);

/**
 * An untouched copy of an older worked example is swapped for the current one, so a returning
 * visitor sees the new example. Sheets saved before the revision flag existed count as the old
 * example while every region still carries the example's ids.
 */
function isStaleExample(sheet: SheetData) {
  if (sheet.example !== undefined) return sheet.example < EXAMPLE_REVISION;
  return sheet.title?.project === "Status LED and input filter" && sheet.regions.every((region) => region.id.startsWith("ex"));
}

function load(): SheetData {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as SheetData;
      if (parsed?.version === 1 && Array.isArray(parsed.regions) && !isStaleExample(parsed)) return parsed;
    }
  } catch {
    // Private mode or corrupt data: start from the example.
  }
  return exampleSheet();
}

export function mountNotebook(root: HTMLElement) {
  const canvas = root.querySelector<HTMLElement>("[data-canvas]")!;
  const crosshair = root.querySelector<HTMLElement>("[data-crosshair]")!;
  const status = root.querySelector<HTMLElement>("[data-status]")!;
  const titleInputs = root.querySelectorAll<HTMLInputElement>("[data-title]");
  let sheet = load();
  const elements = new Map<string, HTMLElement>();
  let cross: { x: number; y: number } | null = null;
  let pendingField: MathfieldElement | null = null;

  // On touch screens there's no keyboard to start typing with, so a tap on the paper offers
  // the three kinds of region instead. Choosing one focuses it inside the tap, which is what
  // lets the phone open its keyboard (or MathLive's keypad).
  const chooser = document.createElement("div");
  chooser.className = "chooser";
  chooser.hidden = true;
  chooser.setAttribute("role", "toolbar");
  chooser.setAttribute("aria-label", "Add a region here");
  for (const [kind, label] of [["math", "Math"], ["text", "Text"], ["plot", "Plot"], ["schematic", "Schematic"]] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!cross) return;
      const { x, y } = cross;
      addRegion(kind, x, y);
    });
    chooser.append(button);
  }
  chooser.addEventListener("pointerdown", (event) => event.stopPropagation());
  canvas.append(chooser);

  // ---------------------------------------------------------------- persistence
  let saveTimer = 0;
  function save(edited = true) {
    if (edited) delete sheet.example;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(sheet));
        status.textContent = "Saved in this browser";
      } catch {
        status.textContent = "Couldn't save (storage is off)";
      }
    }, 400);
  }

  // ---------------------------------------------------------------- title block
  for (const input of titleInputs) {
    const key = input.dataset.title as keyof SheetData["title"];
    input.value = sheet.title[key] ?? "";
    input.addEventListener("input", () => {
      sheet.title[key] = input.value;
      save();
    });
  }

  // ---------------------------------------------------------------- layout helpers
  function place(element: HTMLElement, region: RegionData) {
    element.style.left = `${region.x * CELL}px`;
    element.style.top = `${region.y * CELL}px`;
  }

  function growPaper() {
    const extent = (region: RegionData) =>
      region.kind === "plot" ? 16 : region.kind === "schematic" ? Math.ceil((region.schematic?.height ?? 280) / CELL) + 3 : 0;
    const lowest = sheet.regions.reduce((max, region) => Math.max(max, region.y + extent(region)), 0);
    canvas.style.height = `${Math.max(60, lowest + 24) * CELL}px`;
  }

  function showCrosshair(x: number, y: number) {
    cross = { x: Math.max(0, x), y: Math.max(0, y) };
    crosshair.hidden = false;
    crosshair.style.left = `${cross.x * CELL}px`;
    crosshair.style.top = `${cross.y * CELL}px`;
    canvas.focus({ preventScroll: true });
  }

  function hideCrosshair() {
    cross = null;
    crosshair.hidden = true;
    chooser.hidden = true;
  }

  function regionAt(x: number, y: number) {
    return sheet.regions.find((region) => region.x === x && region.y === y);
  }

  // ---------------------------------------------------------------- evaluation
  let pending = 0;
  function recalculate() {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      const outcomes = evaluateSheet(
        sheet.regions
          .filter((region) => region.kind === "math" || region.kind === "plot")
          .map((region) => ({ id: region.id, x: region.x, y: region.y, latex: region.latex ?? "", unit: region.unit, plot: region.kind === "plot" ? region.plot : undefined })),
      );
      for (const region of sheet.regions) {
        const element = elements.get(region.id);
        if (!element) continue;
        if (region.kind === "math") render(element, region, outcomes.get(region.id));
        else if (region.kind === "plot") renderPlot(element, outcomes.get(region.id));
      }
    });
  }

  function render(element: HTMLElement, region: RegionData, outcome: RegionOutcome | undefined) {
    const result = element.querySelector<HTMLElement>("[data-result]")!;
    const error = element.querySelector<HTMLElement>("[data-error]")!;
    const empty = !(region.latex ?? "").trim();
    element.classList.toggle("has-error", Boolean(outcome?.error) && !empty);
    // While typing, only complain once you've asked for a result with "=".
    element.classList.toggle("evaluating", /=\s*$/.test(region.latex ?? ""));
    error.textContent = !empty && outcome?.error ? outcome.error : "";
    result.replaceChildren();
    if (outcome?.result) {
      const value = document.createElement("span");
      value.innerHTML = convertLatexToMarkup(outcome.result.numberLatex);
      result.append(value);
      if (outcome.result.unitLatex) {
        const unit = document.createElement("button");
        unit.type = "button";
        unit.className = "unit";
        // Degrees sit right against the number: 135°, not 135 °.
        if (outcome.result.unitText === "deg") unit.style.cssText = "margin-left:-5px;padding-left:1px";
        unit.title = "Change the unit";
        unit.innerHTML = convertLatexToMarkup(outcome.result.unitLatex);
        unit.addEventListener("click", (event) => {
          event.stopPropagation();
          editUnit(element, region, outcome.result!.unitText);
        });
        result.append(unit);
      }
    }
  }

  function renderPlot(element: HTMLElement, outcome: RegionOutcome | undefined) {
    const svg = element.querySelector<SVGSVGElement>("svg")!;
    const error = element.querySelector<HTMLElement>("[data-error]")!;
    element.classList.toggle("has-error", Boolean(outcome?.error));
    error.textContent = outcome?.error ?? "";
    if (outcome?.plot) drawPlot(svg, outcome.plot);
    else svg.replaceChildren();
    // Colour each trace's expression like Mathcad's legend-in-the-axis.
    const yField = element.querySelector<HTMLElement>("[data-part=y]");
    if (yField) yField.style.color = outcome?.plot?.series.length === 1 ? traceColour(0) : "";
  }

  function editUnit(element: HTMLElement, region: RegionData, current: string) {
    const existing = element.querySelector(".unit-editor");
    if (existing) existing.remove();
    const form = document.createElement("form");
    form.className = "unit-editor";
    const input = document.createElement("input");
    input.value = region.unit ?? current;
    input.setAttribute("aria-label", "Display unit, e.g. kN*m, mm, kWh. Leave empty for automatic.");
    input.placeholder = "auto";
    const hint = document.createElement("span");
    hint.textContent = "e.g. kN*m, mm^4, kWh · empty = auto";
    form.append(input, hint);
    element.append(form);
    input.focus();
    input.select();
    const close = () => form.remove();
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (text && !parseDisplayUnit(text)) {
        hint.textContent = "Not a unit I know";
        return;
      }
      region.unit = text || undefined;
      save();
      recalculate();
      close();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
    input.addEventListener("blur", () => setTimeout(close, 150));
  }

  // ---------------------------------------------------------------- regions
  function removeRegion(region: RegionData) {
    sheet.regions = sheet.regions.filter((r) => r !== region);
    elements.get(region.id)?.remove();
    elements.delete(region.id);
    save();
    recalculate();
  }

  function finishRegion(region: RegionData, element: HTMLElement) {
    const height = Math.max(1, Math.ceil(element.offsetHeight / CELL));
    showCrosshair(region.x, nextInColumn(region, height));
  }

  /** Where the next region below `region` goes: the column's usual step, or just below it. */
  function nextInColumn(region: RegionData, height = heightCells(region)) {
    const above = neighbour(region, "up");
    const pitch = above ? region.y - above.y : 0;
    return region.y + Math.max(height + 1, pitch);
  }

  // ---------------------------------------------------------------- alignment guides
  // While a region is dragged, dashed lines show when its left, right, top or bottom edge
  // lines up with the nearest other region on that line.
  const guideLayer = document.createElement("div");
  guideLayer.className = "guides";
  guideLayer.setAttribute("aria-hidden", "true");
  canvas.append(guideLayer);

  function showGuides(moving: HTMLElement) {
    guideLayer.replaceChildren();
    const box = (el: HTMLElement) => ({ left: el.offsetLeft, top: el.offsetTop, right: el.offsetLeft + el.offsetWidth, bottom: el.offsetTop + el.offsetHeight });
    const me = box(moving);
    const others = [...elements.values()].filter((el) => el !== moving).map(box);
    const tolerance = 3;
    const vertical = (edge: "left" | "right") => {
      let best: ReturnType<typeof box> | null = null;
      let bestGap = Infinity;
      for (const other of others) {
        for (const otherEdge of ["left", "right"] as const) {
          if (Math.abs(other[otherEdge] - me[edge]) > tolerance) continue;
          const gap = other.top > me.bottom ? other.top - me.bottom : me.top > other.bottom ? me.top - other.bottom : 0;
          if (gap < bestGap) {
            bestGap = gap;
            best = other;
          }
        }
      }
      if (!best) return;
      const line = document.createElement("div");
      line.className = "guide vertical";
      line.style.left = `${me[edge]}px`;
      line.style.top = `${Math.min(me.top, best.top) - 6}px`;
      line.style.height = `${Math.max(me.bottom, best.bottom) - Math.min(me.top, best.top) + 12}px`;
      guideLayer.append(line);
    };
    const horizontal = (edge: "top" | "bottom") => {
      let best: ReturnType<typeof box> | null = null;
      let bestGap = Infinity;
      for (const other of others) {
        for (const otherEdge of ["top", "bottom"] as const) {
          if (Math.abs(other[otherEdge] - me[edge]) > tolerance) continue;
          const gap = other.left > me.right ? other.left - me.right : me.left > other.right ? me.left - other.right : 0;
          if (gap < bestGap) {
            bestGap = gap;
            best = other;
          }
        }
      }
      if (!best) return;
      const line = document.createElement("div");
      line.className = "guide horizontal";
      line.style.top = `${me[edge]}px`;
      line.style.left = `${Math.min(me.left, best.left) - 6}px`;
      line.style.width = `${Math.max(me.right, best.right) - Math.min(me.left, best.left) + 12}px`;
      guideLayer.append(line);
    };
    vertical("left");
    vertical("right");
    horizontal("top");
    horizontal("bottom");
  }

  // ---------------------------------------------------------------- spacing
  // Regions in a column (same left edge) or a row (same top) usually step by a regular
  // amount. Dragging near that step snaps onto it, and new regions follow it too.
  const heightCells = (r: RegionData) => {
    const el = elements.get(r.id);
    return el ? Math.max(1, Math.ceil(el.offsetHeight / CELL)) : 2;
  };
  const sameColumn = (a: RegionData, b: RegionData) => Math.abs(a.x - b.x) <= 1;
  const sameRow = (a: RegionData, b: RegionData) => Math.abs(a.y - b.y) <= 1;

  /** Nearest region above / below / left / right of `r` in its column or row. */
  function neighbour(r: RegionData, direction: "up" | "down" | "left" | "right", from: { x: number; y: number } = r) {
    let best: RegionData | null = null;
    for (const other of sheet.regions) {
      if (other === r) continue;
      if (direction === "up" || direction === "down") {
        if (!sameColumn(other, from as RegionData)) continue;
        const ahead = direction === "up" ? other.y < from.y : other.y > from.y;
        if (ahead && (!best || Math.abs(other.y - from.y) < Math.abs(best.y - from.y))) best = other;
      } else {
        if (!sameRow(other, from as RegionData)) continue;
        const ahead = direction === "left" ? other.x < from.x : other.x > from.x;
        if (ahead && (!best || Math.abs(other.x - from.x) < Math.abs(best.x - from.x))) best = other;
      }
    }
    return best;
  }

  interface Spacing { axis: "y" | "x"; marks: Array<[number, number]>; at: number }

  /** Snap a dragged region onto the rhythm of its neighbours; returns markers to draw. */
  function snapToSpacing(r: RegionData): Spacing[] {
    const found: Spacing[] = [];
    // Vertical: A above, B above A → place r at A + (A − B). Or C below, D below C.
    const a = neighbour(r, "up");
    const b = a ? neighbour(r, "up", a) : null;
    if (a && b) {
      const pitch = a.y - b.y;
      if (pitch >= heightCells(a) && Math.abs(r.y - (a.y + pitch)) <= 1) {
        r.y = a.y + pitch;
        found.push({ axis: "y", marks: [[b.y, a.y], [a.y, r.y]], at: Math.min(r.x, a.x, b.x) });
      }
    }
    if (!found.length) {
      const c = neighbour(r, "down");
      const d = c ? neighbour(r, "down", c) : null;
      if (c && d) {
        const pitch = d.y - c.y;
        if (pitch >= heightCells(r) && Math.abs(c.y - pitch - r.y) <= 1) {
          r.y = c.y - pitch;
          found.push({ axis: "y", marks: [[r.y, c.y], [c.y, d.y]], at: Math.min(r.x, c.x, d.x) });
        }
      }
    }
    // Horizontal: the same along a row, using left edges.
    const left = neighbour(r, "left");
    const further = left ? neighbour(r, "left", left) : null;
    if (left && further) {
      const pitch = left.x - further.x;
      if (Math.abs(r.x - (left.x + pitch)) <= 1) {
        r.x = left.x + pitch;
        found.push({ axis: "x", marks: [[further.x, left.x], [left.x, r.x]], at: Math.min(r.y, left.y, further.y) });
      }
    }
    return found;
  }

  function drawSpacing(spacings: Spacing[]) {
    for (const spacing of spacings) {
      for (const [from, to] of spacing.marks) {
        const mark = document.createElement("div");
        if (spacing.axis === "y") {
          mark.className = "spacing vertical";
          mark.style.left = `${spacing.at * CELL - 16}px`;
          mark.style.top = `${from * CELL - 8}px`;
          mark.style.height = `${(to - from) * CELL}px`;
        } else {
          mark.className = "spacing horizontal";
          mark.style.top = `${spacing.at * CELL - 30}px`;
          mark.style.left = `${from * CELL}px`;
          mark.style.width = `${(to - from) * CELL}px`;
        }
        guideLayer.append(mark);
      }
    }
  }

  function attachDrag(element: HTMLElement, region: RegionData) {
    const grip = element.querySelector<HTMLElement>("[data-grip]")!;
    grip.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      grip.setPointerCapture(event.pointerId);
      const startX = event.clientX;
      const startY = event.clientY;
      const originX = region.x;
      const originY = region.y;
      element.classList.add("dragging");
      const move = (moveEvent: PointerEvent) => {
        region.x = Math.max(0, originX + Math.round((moveEvent.clientX - startX) / CELL));
        region.y = Math.max(0, originY + Math.round((moveEvent.clientY - startY) / CELL));
        const spacing = snapToSpacing(region);
        place(element, region);
        showGuides(element);
        drawSpacing(spacing);
      };
      const up = () => {
        element.classList.remove("dragging");
        guideLayer.replaceChildren();
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", up);
        growPaper();
        save();
        recalculate();
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", up);
    });
  }

  function shell(region: RegionData) {
    const element = document.createElement("div");
    element.className = `region ${region.kind}`;
    element.dataset.id = region.id;
    const grip = document.createElement("span");
    grip.className = "grip";
    grip.dataset.grip = "";
    grip.title = "Drag to move";
    grip.setAttribute("aria-hidden", "true");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove";
    remove.title = "Delete region";
    remove.setAttribute("aria-label", "Delete region");
    remove.textContent = "×";
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      removeRegion(region);
    });
    element.append(grip, remove);
    place(element, region);
    attachDrag(element, region);
    element.addEventListener("pointerdown", (event) => event.stopPropagation());
    return element;
  }

  function createMathElement(region: RegionData) {
    const element = shell(region);
    const field = new MathfieldElement();
    field.setAttribute("aria-label", "Math region");
    const result = document.createElement("span");
    result.className = "result";
    result.dataset.result = "";
    const error = document.createElement("div");
    error.className = "error";
    error.dataset.error = "";
    error.setAttribute("role", "status");
    element.append(field, result, error);

    field.addEventListener("input", () => {
      region.latex = field.getValue("latex");
      save();
      recalculate();
    });
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        field.blur();
        finishRegion(region, element);
      }
    }, { capture: true });
    field.addEventListener("focusout", () => {
      // Give a just-created field time to take focus before treating it as abandoned.
      setTimeout(() => {
        if (!(region.latex ?? "").trim() && document.activeElement !== field && !field.hasFocus()) removeRegion(region);
      }, 250);
    });
    return { element, field };
  }

  function createTextElement(region: RegionData) {
    const element = shell(region);
    const body = document.createElement("div");
    body.className = "text-body";
    body.contentEditable = "plaintext-only";
    if (body.contentEditable !== "plaintext-only") body.contentEditable = "true";
    body.spellcheck = true;
    body.setAttribute("role", "textbox");
    body.setAttribute("aria-label", "Text region");
    body.textContent = region.text ?? "";
    element.append(body);
    body.addEventListener("input", () => {
      region.text = body.innerText;
      save();
    });
    body.addEventListener("keydown", (event) => {
      if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) {
        event.preventDefault();
        body.blur();
        finishRegion(region, element);
      }
    });
    body.addEventListener("focusout", () => {
      setTimeout(() => {
        if (!(region.text ?? "").trim() && document.activeElement !== body) removeRegion(region);
      }, 0);
    });
    return { element, body };
  }

  function createPlotElement(region: RegionData) {
    const element = shell(region);
    region.plot ??= { y: "", x: "x", xMin: "0", xMax: "1" };
    const spec = region.plot;
    const grid = document.createElement("div");
    grid.className = "plot-grid";
    const makeField = (part: "y" | "x" | "xMin" | "xMax", label: string) => {
      const field = new MathfieldElement();
      field.setAttribute("aria-label", label);
      field.dataset.part = part;
      field.addEventListener("input", () => {
        spec[part] = field.getValue("latex");
        save();
        recalculate();
      });
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          field.blur();
        }
      }, { capture: true });
      return field;
    };
    const yField = makeField("y", "Plot: y expression(s), separated by commas");
    const yCell = document.createElement("div");
    yCell.className = "plot-y";
    yCell.append(yField);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("plot-svg");
    svg.setAttribute("width", String(PLOT_WIDTH));
    svg.setAttribute("height", String(PLOT_HEIGHT));
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "X–Y plot");
    const xRow = document.createElement("div");
    xRow.className = "plot-x";
    const xMin = makeField("xMin", "Plot: lower x limit");
    const xVar = makeField("x", "Plot: x-axis variable");
    const xMax = makeField("xMax", "Plot: upper x limit");
    const log = document.createElement("button");
    log.type = "button";
    log.className = "plot-log";
    log.textContent = "log x";
    log.setAttribute("aria-pressed", String(Boolean(spec.logX)));
    log.addEventListener("click", () => {
      spec.logX = !spec.logX;
      log.setAttribute("aria-pressed", String(spec.logX));
      save();
      recalculate();
    });
    xRow.append(xMin, xVar, xMax, log);
    grid.append(yCell, svg, xRow);
    const error = document.createElement("div");
    error.className = "error";
    error.dataset.error = "";
    error.setAttribute("role", "status");
    element.append(grid, error);
    return { element, fields: { y: yField, x: xVar, xMin, xMax } };
  }

  function createSchematicElement(region: RegionData) {
    const element = shell(region);
    region.schematic ??= { width: 560, height: 280, parts: [], wires: [] };
    const editor = createSchematicEditor(region.schematic, () => {
      growPaper();
      save();
    });
    element.append(editor.element);
    editor.render();
    return { element, schematic: editor };
  }

  /** MathLive only exposes its options once the field is in the document. */
  function configureField(field: MathfieldElement, latex: string) {
    // Touch: MathLive's keypad opens on focus. Desktop: the physical keyboard is enough.
    field.mathVirtualKeyboardPolicy = TOUCH ? "auto" : "manual";
    field.smartFence = true;
    field.inlineShortcuts = {
      ...field.inlineShortcuts,
      ":": "\\coloneq",
      // Laplace transforms: type the word and get 𝓛{…} or 𝓛⁻¹{…}.
      laplace: "\\mathcal{L}\\left\\lbrace #? \\right\\rbrace",
      ilaplace: "\\mathcal{L}^{-1}\\left\\lbrace #? \\right\\rbrace",
    };
    if (TOUCH) field.addEventListener("focusin", () => window.mathVirtualKeyboard.show());
    field.menuItems = [];
    field.value = latex;
  }

  function mount(region: RegionData) {
    const created =
      region.kind === "math" ? createMathElement(region)
      : region.kind === "plot" ? createPlotElement(region)
      : region.kind === "schematic" ? createSchematicElement(region)
      : createTextElement(region);
    canvas.append(created.element);
    elements.set(region.id, created.element);
    if ("field" in created) configureField(created.field, region.latex ?? "");
    if ("fields" in created && region.plot) {
      for (const [part, field] of Object.entries(created.fields)) configureField(field, region.plot[part as keyof typeof created.fields]);
    }
    return created;
  }

  function addRegion(kind: RegionData["kind"], x: number, y: number, initialKey?: string) {
    // Don't stack two regions on the same cell.
    while (regionAt(x, y)) y += 2;
    const region: RegionData = {
      id: newId(),
      kind,
      x,
      y,
      latex: kind === "math" ? "" : undefined,
      text: kind === "text" ? "" : undefined,
      // A starter plot you can edit straight away.
      plot: kind === "plot" ? { y: "\\sin\\left(x\\right)", x: "x", xMin: "0", xMax: "2\\pi" } : undefined,
      schematic: kind === "schematic" ? { width: 560, height: 280, parts: [], wires: [] } : undefined,
    };
    sheet.regions.push(region);
    const created = mount(region);
    hideCrosshair();
    growPaper();
    // Focus straight away. MathLive moves focus into its field asynchronously, so until it
    // lands, forward anything typed (fast typists) instead of dropping it.
    if ("field" in created) {
      const field = created.field;
      pendingField = field;
      field.addEventListener("focusin", () => {
        if (pendingField === field) pendingField = null;
      }, { once: true });
      // Never hold on to keystrokes for long, or after the user clicks somewhere else.
      window.setTimeout(() => {
        if (pendingField === field) pendingField = null;
      }, 1500);
      // A brand-new field finishes mounting a moment later; focus again once it has.
      const focusField = () => {
        if (field.hasFocus()) return;
        field.focus();
        if (TOUCH) window.mathVirtualKeyboard.show();
      };
      field.focus();
      if (!field.hasFocus()) {
        field.addEventListener("mount", focusField, { once: true });
        requestAnimationFrame(focusField);
        window.setTimeout(focusField, 120);
      } else if (TOUCH) {
        window.mathVirtualKeyboard.show();
      }
      if (initialKey) field.executeCommand(["typedText", initialKey, { simulateKeystroke: true }]);
    } else if ("body" in created) {
      if (TOUCH && window.mathVirtualKeyboard.visible) window.mathVirtualKeyboard.hide();
      created.body.focus();
    } else if ("schematic" in created) {
      growPaper();
      created.element.querySelector<SVGSVGElement>("svg")?.focus({ preventScroll: true });
    } else {
      growPaper();
      recalculate();
      created.fields.y.focus();
    }
  }

  function renderAll() {
    for (const element of elements.values()) element.remove();
    elements.clear();
    for (const region of sheet.regions) mount(region);
    for (const input of titleInputs) input.value = sheet.title[input.dataset.title as keyof SheetData["title"]] ?? "";
    growPaper();
    recalculate();
  }

  // ---------------------------------------------------------------- paper interaction
  canvas.addEventListener("pointerdown", (event) => {
    if (event.target !== canvas && event.target !== crosshair) return;
    const bounds = canvas.getBoundingClientRect();
    showCrosshair(Math.round((event.clientX - bounds.left) / CELL), Math.round((event.clientY - bounds.top) / CELL));
    event.preventDefault();
    if (TOUCH || event.pointerType === "touch") {
      chooser.hidden = false;
      chooser.style.left = `${cross!.x * CELL}px`;
      chooser.style.top = `${cross!.y * CELL + 14}px`;
    }
  });

  document.addEventListener("keydown", (event) => {
    if (!pendingField || event.target === pendingField || pendingField.contains(event.target as Node)) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.key.length !== 1) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    pendingField.executeCommand(["typedText", event.key, { simulateKeystroke: true }]);
    pendingField.focus();
  }, { capture: true });

  document.addEventListener("pointerdown", () => {
    pendingField = null;
  }, { capture: true });

  // While MathLive's keypad is open it pulls focus back to the last maths field. Close it as
  // soon as anything else (a text region, a title box) takes focus, so the phone's own
  // keyboard can open there instead.
  if (TOUCH) {
    document.addEventListener("focusin", (event) => {
      const target = event.target as HTMLElement;
      if (target.closest?.("math-field") || target.tagName === "MATH-FIELD") return;
      if (target.closest?.(".ML__keyboard")) return;
      if (window.mathVirtualKeyboard.visible) window.mathVirtualKeyboard.hide();
    }, { capture: true });
  }

  canvas.addEventListener("keydown", (event) => {
    if (!cross || event.target !== canvas) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const moves: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    if (moves[event.key]) {
      event.preventDefault();
      showCrosshair(cross.x + moves[event.key][0], cross.y + moves[event.key][1]);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      showCrosshair(cross.x, cross.y + 2);
      return;
    }
    if (event.key === "Escape") {
      hideCrosshair();
      return;
    }
    if (event.key === '"') {
      event.preventDefault();
      addRegion("text", cross.x, cross.y);
      return;
    }
    if (event.key.length === 1 && event.key !== " ") {
      event.preventDefault();
      addRegion("math", cross.x, cross.y, event.key);
    }
  });

  // ---------------------------------------------------------------- toolbar
  const insertionPoint = () => {
    if (cross) return cross;
    if (!sheet.regions.length) return { x: 2, y: 2 };
    // Below the lowest region, at the same step its column already uses.
    const lowest = sheet.regions.reduce((low, region) => (region.y + heightCells(region) > low.y + heightCells(low) ? region : low));
    return { x: lowest.x, y: nextInColumn(lowest) };
  };
  root.querySelector("[data-action=math]")?.addEventListener("click", () => {
    const point = insertionPoint();
    addRegion("math", point.x, point.y);
  });
  root.querySelector("[data-action=text]")?.addEventListener("click", () => {
    const point = insertionPoint();
    addRegion("text", point.x, point.y);
  });
  root.querySelector("[data-action=plot]")?.addEventListener("click", () => {
    const point = insertionPoint();
    addRegion("plot", point.x, point.y);
  });
  root.querySelector("[data-action=schematic]")?.addEventListener("click", () => {
    const point = insertionPoint();
    addRegion("schematic", point.x, point.y);
  });
  root.querySelector("[data-action=example]")?.addEventListener("click", () => {
    if (sheet.regions.length && !confirm("Replace this sheet with the worked example?")) return;
    sheet = exampleSheet();
    save(false);
    renderAll();
  });
  root.querySelector("[data-action=clear]")?.addEventListener("click", () => {
    if (sheet.regions.length && !confirm("Clear the whole sheet? This can't be undone.")) return;
    sheet = { version: 1, title: { project: "", subject: "", by: "", date: new Date().toISOString().slice(0, 10), sheet: "1 of 1" }, regions: [] };
    save();
    renderAll();
    showCrosshair(2, 2);
  });
  root.querySelector("[data-action=print]")?.addEventListener("click", () => window.print());

  renderAll();
}
