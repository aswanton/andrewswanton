// Canvas plots drawn on graph paper: stacked waveform panels, the Bode plot of the loop, and
// the resonant tank's gain curves.

const PAPER = "#fbfbf6";
const INK = "#1d2226";
const FAINT = "#6b7378";
const GRID = "rgba(58, 120, 168, 0.13)";
const GRID_MAJOR = "rgba(58, 120, 168, 0.32)";
const FONT = '13px KaTeX_Main, "Times New Roman", Times, serif';
const FONT_I = 'italic 13px KaTeX_Main, "Times New Roman", Times, serif';

// ---------- Numbers ----------

const PREFIX: [number, string][] = [
  [1e9, "G"],
  [1e6, "M"],
  [1e3, "k"],
  [1, ""],
  [1e-3, "m"],
  [1e-6, "µ"],
  [1e-9, "n"],
  [1e-12, "p"],
];

/** Engineering notation: 4.7 µH, 220 kHz, 1.25 V. */
export function eng(v: number, unit = "", digits = 3): string {
  if (!Number.isFinite(v)) return "—";
  if (v === 0) return `0 ${unit}`.trim();
  const a = Math.abs(v);
  let [scale, prefix] = PREFIX[PREFIX.length - 1];
  for (const [s, pre] of PREFIX) {
    if (a >= s * 0.9995) {
      scale = s;
      prefix = pre;
      break;
    }
  }
  const x = v / scale;
  const ax = Math.abs(x);
  const dec = Math.max(0, digits - (ax >= 100 ? 3 : ax >= 10 ? 2 : 1));
  const s = x.toFixed(dec).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return `${s} ${prefix}${unit}`.trim();
}

function niceStep(range: number, target: number) {
  const raw = range / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}

/** A tick label: plain digits, as many decimals as the step needs. */
function tickText(v: number, step: number) {
  const dec = Math.max(0, Math.min(6, -Math.floor(Math.log10(step) + 1e-9)));
  return v.toFixed(dec);
}

function ticks(lo: number, hi: number, target: number) {
  const step = niceStep(hi - lo, target);
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return { out, step };
}

// ---------- Canvas setup ----------

function setup(canvas: HTMLCanvasElement) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  ctx.font = FONT;
  ctx.textBaseline = "middle";
  return { ctx, w, h };
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function frame(ctx: CanvasRenderingContext2D, b: Box) {
  ctx.strokeStyle = GRID_MAJOR;
  ctx.lineWidth = 1;
  ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w, b.h);
}

function hLine(ctx: CanvasRenderingContext2D, b: Box, y: number, style: string, dash: number[] = []) {
  ctx.strokeStyle = style;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(b.x, Math.round(y) + 0.5);
  ctx.lineTo(b.x + b.w, Math.round(y) + 0.5);
  ctx.stroke();
  ctx.setLineDash([]);
}

function vLine(ctx: CanvasRenderingContext2D, b: Box, x: number, style: string, dash: number[] = []) {
  ctx.strokeStyle = style;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(Math.round(x) + 0.5, b.y);
  ctx.lineTo(Math.round(x) + 0.5, b.y + b.h);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** A label with a paper-coloured backing so it reads over traces. */
function tag(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, align: CanvasTextAlign = "left", font = FONT) {
  ctx.font = font;
  ctx.textAlign = align;
  const w = ctx.measureText(text).width;
  const x0 = align === "left" ? x : align === "right" ? x - w : x - w / 2;
  ctx.fillStyle = "rgba(251, 251, 246, 0.86)";
  ctx.fillRect(x0 - 3, y - 8, w + 6, 16);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

/** Time axis units for a span. */
function timeUnit(span: number): [number, string] {
  if (span < 2e-6) return [1e9, "ns"];
  if (span < 2e-3) return [1e6, "µs"];
  if (span < 2) return [1e3, "ms"];
  return [1, "s"];
}

// ---------- Waveforms ----------

export type Recorded =
  | { kind: "raw"; t: Float32Array; v: Float32Array }
  | { kind: "buckets"; t0: number; t1: number; min: Float32Array; max: Float32Array };

export interface WaveSeries {
  label: string;
  unit: string;
  color: string;
  panel: number;
  rec: Recorded;
}

export interface WaveOptions {
  t0: number;
  t1: number;
  /** Vertical marks, such as the load steps. */
  marks?: { t: number; label: string }[];
  /** Cursor position as a fraction of the plot width. */
  cursor?: number | null;
}

function range(series: WaveSeries[]) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series) {
    const arrs = s.rec.kind === "raw" ? [s.rec.v] : [s.rec.min, s.rec.max];
    for (const a of arrs)
      for (let i = 0; i < a.length; i++) {
        const v = a[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
  }
  if (!Number.isFinite(lo)) return [0, 1];
  const span = hi - lo;
  const pad = Math.max(span * 0.08, Math.abs(hi) * 0.002, 1e-6);
  return [lo - pad, hi + pad];
}

/** Value of a series at time t (for the cursor readout). */
function valueAt(s: WaveSeries, t: number): string {
  const r = s.rec;
  if (r.kind === "raw") {
    let lo = 0;
    let hi = r.t.length - 1;
    if (hi < 0) return "—";
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (r.t[mid] < t) lo = mid;
      else hi = mid;
    }
    const k = Math.abs(r.t[lo] - t) < Math.abs(r.t[hi] - t) ? lo : hi;
    return eng(r.v[k], s.unit);
  }
  const n = r.min.length;
  const k = Math.min(n - 1, Math.max(0, Math.floor(((t - r.t0) / (r.t1 - r.t0)) * n)));
  if (!Number.isFinite(r.min[k])) return "—";
  return Math.abs(r.max[k] - r.min[k]) < Math.abs(r.max[k]) * 0.002 ? eng((r.min[k] + r.max[k]) / 2, s.unit) : `${eng(r.min[k], "", 3)} … ${eng(r.max[k], s.unit)}`;
}

export function drawWaves(canvas: HTMLCanvasElement, series: WaveSeries[], o: WaveOptions) {
  const { ctx, w, h } = setup(canvas);
  const panels = [...new Set(series.map((s) => s.panel))].sort((a, b) => a - b);
  const left = 62;
  const right = 12;
  const top = 6;
  const bottom = 24;
  const gap = 10;
  const ph = (h - top - bottom - gap * (panels.length - 1)) / panels.length;
  const [tScale, tUnit] = timeUnit(o.t1 - o.t0);
  const X = (t: number) => left + ((t - o.t0) / (o.t1 - o.t0)) * (w - left - right);
  const tt = ticks(0, (o.t1 - o.t0) * tScale, Math.max(3, Math.floor((w - left) / 90)));
  const cursorT = o.cursor == null ? null : o.t0 + o.cursor * (o.t1 - o.t0);

  panels.forEach((pn, pi) => {
    const b: Box = { x: left, y: top + pi * (ph + gap), w: w - left - right, h: ph };
    const mine = series.filter((s) => s.panel === pn);
    const [lo, hi] = range(mine);
    const Y = (v: number) => b.y + b.h - ((v - lo) / (hi - lo)) * b.h;
    // Grid.
    const yt = ticks(lo, hi, Math.max(2, Math.floor(b.h / 34)));
    ctx.lineWidth = 1;
    for (const v of yt.out) hLine(ctx, b, Y(v), v === 0 ? GRID_MAJOR : GRID);
    for (const v of tt.out) vLine(ctx, b, X(o.t0 + v / tScale), GRID);
    frame(ctx, b);
    ctx.fillStyle = FAINT;
    ctx.textAlign = "right";
    ctx.font = FONT;
    for (const v of yt.out) {
      const y = Y(v);
      if (y > b.y + 6 && y < b.y + b.h - 6) ctx.fillText(Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-3 && v !== 0) ? eng(v, "", 3) : tickText(v, yt.step), left - 6, y);
    }
    // Load step marks.
    for (const m of o.marks ?? []) if (m.t > o.t0 && m.t < o.t1) vLine(ctx, b, X(m.t), "rgba(194, 65, 45, 0.45)", [4, 4]);
    // Traces.
    ctx.save();
    ctx.beginPath();
    ctx.rect(b.x, b.y, b.w, b.h);
    ctx.clip();
    for (const s of mine) {
      ctx.strokeStyle = s.color;
      ctx.fillStyle = s.color;
      ctx.lineWidth = 1.4;
      const r = s.rec;
      if (r.kind === "raw") {
        ctx.beginPath();
        for (let i = 0; i < r.t.length; i++) {
          const x = X(r.t[i]);
          const y = Y(r.v[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      } else {
        // Min/max envelope: each bucket a vertical bar, joined into a band.
        const n = r.min.length;
        const bx = (k: number) => X(r.t0 + ((k + 0.5) / n) * (r.t1 - r.t0));
        let run: number[] = [];
        const flush = () => {
          if (!run.length) return;
          ctx.globalAlpha = 0.85;
          ctx.beginPath();
          run.forEach((k, j) => (j ? ctx.lineTo(bx(k), Y(r.max[k])) : ctx.moveTo(bx(k), Y(r.max[k]))));
          for (let j = run.length - 1; j >= 0; j--) ctx.lineTo(bx(run[j]), Y(r.min[run[j]]) + 0.6);
          ctx.closePath();
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.lineWidth = 1;
          ctx.stroke();
          run = [];
        };
        for (let k = 0; k < n; k++) {
          if (Number.isFinite(r.min[k])) run.push(k);
          else flush();
        }
        flush();
      }
    }
    ctx.restore();
    // Legend.
    let lx = b.x + 8;
    for (const s of mine) {
      const text = s.label;
      ctx.font = FONT_I;
      const tw = ctx.measureText(text).width;
      tag(ctx, text, lx, b.y + 12, s.color, "left", FONT_I);
      lx += tw + 18;
    }
    // Cursor readout.
    if (cursorT !== null) {
      vLine(ctx, b, X(cursorT), "rgba(29, 34, 38, 0.5)");
      let ry = b.y + 30;
      for (const s of mine) {
        const xr = X(cursorT);
        const align: CanvasTextAlign = xr > b.x + b.w - 150 ? "right" : "left";
        tag(ctx, valueAt(s, cursorT), xr + (align === "left" ? 6 : -6), ry, s.color, align);
        ry += 17;
      }
    }
  });
  // Time axis.
  ctx.fillStyle = FAINT;
  ctx.textAlign = "center";
  ctx.font = FONT;
  for (const v of tt.out) {
    const x = X(o.t0 + v / tScale);
    if (x > left + 10 && x < w - right - 24) ctx.fillText(tickText(v, tt.step), x, h - bottom / 2);
  }
  ctx.textAlign = "right";
  ctx.fillText(tUnit, w - right, h - bottom / 2);
  if (cursorT !== null) {
    tag(ctx, `${eng((cursorT - o.t0) * tScale, "", 4)} ${tUnit}`, X(cursorT), h - bottom / 2, INK, "center");
  }
}

// ---------- Bode plot ----------

export interface BodeCurve {
  label: string;
  color: string;
  width: number;
  dash?: number[];
  f: Float64Array;
  /** Linear magnitude. */
  mag: Float64Array;
  /** Degrees, unwrapped. */
  phase: Float64Array;
}

export interface BodeOptions {
  f0: number;
  f1: number;
  fc?: number | null;
  pm?: number | null;
  fg?: number | null;
  gm?: number | null;
  /** Frequencies below this weren't measured (shaded). */
  measuredFrom?: number | null;
  cursor?: number | null;
}

function interpLog(f: Float64Array, y: Float64Array, x: number) {
  if (x <= f[0]) return y[0];
  const n = f.length;
  if (x >= f[n - 1]) return y[n - 1];
  let i = 1;
  while (f[i] < x) i++;
  const t = (Math.log(x) - Math.log(f[i - 1])) / (Math.log(f[i]) - Math.log(f[i - 1]));
  return y[i - 1] + t * (y[i] - y[i - 1]);
}

export function drawBode(canvas: HTMLCanvasElement, curves: BodeCurve[], o: BodeOptions) {
  const { ctx, w, h } = setup(canvas);
  const left = 52;
  const right = 12;
  const top = 6;
  const bottom = 24;
  const gap = 12;
  const ph = (h - top - bottom - gap) / 2;
  const mb: Box = { x: left, y: top, w: w - left - right, h: ph * 1.05 };
  const pb: Box = { x: left, y: top + mb.h + gap, w: w - left - right, h: h - top - bottom - gap - mb.h };
  const lf0 = Math.log10(o.f0);
  const lf1 = Math.log10(o.f1);
  const X = (f: number) => left + ((Math.log10(f) - lf0) / (lf1 - lf0)) * mb.w;

  // Ranges.
  let dbLo = Infinity;
  let dbHi = -Infinity;
  let phLo = Infinity;
  let phHi = -Infinity;
  for (const c of curves)
    for (let i = 0; i < c.f.length; i++) {
      if (c.f[i] < o.f0 || c.f[i] > o.f1) continue;
      const db = 20 * Math.log10(c.mag[i] || 1e-12);
      dbLo = Math.min(dbLo, db);
      dbHi = Math.max(dbHi, db);
      phLo = Math.min(phLo, c.phase[i]);
      phHi = Math.max(phHi, c.phase[i]);
    }
  dbLo = Math.max(-100, Math.floor(Math.min(dbLo, -20) / 20) * 20);
  dbHi = Math.min(120, Math.ceil(Math.max(dbHi, 20) / 20) * 20);
  phLo = Math.floor(Math.min(phLo, -200) / 45) * 45;
  phHi = Math.ceil(Math.max(phHi, 0) / 45) * 45;
  const Ym = (db: number) => mb.y + mb.h - ((db - dbLo) / (dbHi - dbLo)) * mb.h;
  const Yp = (deg: number) => pb.y + pb.h - ((deg - phLo) / (phHi - phLo)) * pb.h;

  // Grid: decades and their 2–9 lines.
  for (const b of [mb, pb]) {
    for (let d = Math.floor(lf0); d <= Math.ceil(lf1); d++)
      for (let m = 1; m < 10; m++) {
        const f = m * 10 ** d;
        if (f < o.f0 || f > o.f1) continue;
        vLine(ctx, b, X(f), m === 1 ? GRID_MAJOR : GRID);
      }
  }
  ctx.font = FONT;
  ctx.fillStyle = FAINT;
  ctx.textAlign = "right";
  const dbStep = dbHi - dbLo > 120 ? 40 : 20;
  for (let db = dbLo; db <= dbHi; db += dbStep) {
    hLine(ctx, mb, Ym(db), db === 0 ? "rgba(29, 34, 38, 0.55)" : GRID);
    if (db > dbLo && db < dbHi) ctx.fillText(`${db}`, left - 6, Ym(db));
  }
  const phStep = phHi - phLo > 360 ? 90 : 45;
  for (let d = phLo; d <= phHi; d += phStep) {
    hLine(ctx, pb, Yp(d), d === -180 ? "rgba(194, 65, 45, 0.55)" : GRID, d === -180 ? [5, 4] : []);
    if (d > phLo && d < phHi) {
      ctx.fillStyle = FAINT;
      ctx.fillText(`${d}°`, left - 6, Yp(d));
    }
  }
  frame(ctx, mb);
  frame(ctx, pb);
  ctx.save();
  ctx.translate(12, mb.y + mb.h / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = "center";
  ctx.fillStyle = FAINT;
  ctx.fillText("dB", 0, 0);
  ctx.restore();

  // Unmeasured region.
  if (o.measuredFrom && o.measuredFrom > o.f0) {
    ctx.fillStyle = "rgba(29, 34, 38, 0.05)";
    for (const b of [mb, pb]) ctx.fillRect(b.x, b.y, X(o.measuredFrom) - b.x, b.h);
    tag(ctx, "extrapolated", X(o.measuredFrom) - 6, pb.y + pb.h - 12, FAINT, "right", FONT_I);
  }

  // Curves.
  for (const b of [mb, pb]) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(b.x, b.y, b.w, b.h);
    ctx.clip();
    for (const c of curves) {
      ctx.strokeStyle = c.color;
      ctx.lineWidth = c.width;
      ctx.setLineDash(c.dash ?? []);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < c.f.length; i++) {
        if (c.f[i] < o.f0 * 0.999 || c.f[i] > o.f1 * 1.001) continue;
        const x = X(c.f[i]);
        const y = b === mb ? Ym(20 * Math.log10(c.mag[i] || 1e-12)) : Yp(c.phase[i]);
        if (!started) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        started = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  // Margins.
  const loop = curves[0];
  if (o.fc && o.fc >= o.f0 && o.fc <= o.f1) {
    const x = X(o.fc);
    vLine(ctx, mb, x, "rgba(29, 34, 38, 0.4)", [3, 3]);
    vLine(ctx, pb, x, "rgba(29, 34, 38, 0.4)", [3, 3]);
    const phc = interpLog(loop.f, loop.phase, o.fc);
    const ref = phc - (o.pm ?? 0);
    ctx.strokeStyle = "#3d7a4a";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(x, Yp(ref));
    ctx.lineTo(x, Yp(phc));
    ctx.stroke();
    tag(ctx, `fc ${eng(o.fc, "Hz")}`, x + 6, mb.y + 12, INK);
    if (o.pm != null) tag(ctx, `PM ${o.pm.toFixed(0)}°`, x + 6, (Yp(ref) + Yp(phc)) / 2, "#3d7a4a");
  }
  if (o.fg && o.gm != null && o.fg >= o.f0 && o.fg <= o.f1) {
    const x = X(o.fg);
    const m = 20 * Math.log10(interpLog(loop.f, loop.mag, o.fg));
    ctx.strokeStyle = "#b0782a";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(x, Ym(0));
    ctx.lineTo(x, Ym(m));
    ctx.stroke();
    tag(ctx, `GM ${o.gm.toFixed(0)} dB`, x + 6, (Ym(0) + Ym(m)) / 2, "#b0782a");
  }

  // Legend.
  let lx = mb.x + mb.w - 8;
  for (let i = curves.length - 1; i >= 0; i--) {
    const c = curves[i];
    ctx.font = FONT_I;
    const tw = ctx.measureText(c.label).width;
    tag(ctx, c.label, lx, mb.y + mb.h - 12, c.color, "right", FONT_I);
    lx -= tw + 16;
  }

  // Frequency axis.
  ctx.font = FONT;
  ctx.fillStyle = FAINT;
  ctx.textAlign = "center";
  for (let d = Math.ceil(lf0); d <= Math.floor(lf1); d++) {
    const x = X(10 ** d);
    if (x > left + 12 && x < w - right - 24) ctx.fillText(eng(10 ** d, "", 1), x, h - bottom / 2);
  }
  ctx.textAlign = "right";
  ctx.fillText("Hz", w - right, h - bottom / 2);

  // Cursor readout.
  if (o.cursor != null) {
    const f = 10 ** (lf0 + o.cursor * (lf1 - lf0));
    const x = X(f);
    vLine(ctx, mb, x, "rgba(29, 34, 38, 0.5)");
    vLine(ctx, pb, x, "rgba(29, 34, 38, 0.5)");
    const align: CanvasTextAlign = x > w - 170 ? "right" : "left";
    const dx = align === "left" ? 6 : -6;
    let y = mb.y + 30;
    for (const c of curves) {
      tag(ctx, `${(20 * Math.log10(interpLog(c.f, c.mag, f))).toFixed(1)} dB`, x + dx, y, c.color, align);
      y += 17;
    }
    y = pb.y + 14;
    for (const c of curves) {
      tag(ctx, `${interpLog(c.f, c.phase, f).toFixed(0)}°`, x + dx, y, c.color, align);
      y += 17;
    }
    tag(ctx, eng(f, "Hz", 3), x, h - bottom / 2, INK, "center");
  }
}

// ---------- Resonant tank gain ----------

export interface GainCurve {
  label: string;
  color: string;
  f: Float64Array;
  g: Float64Array;
}

export function drawGain(canvas: HTMLCanvasElement, curves: GainCurve[], o: { f0: number; f1: number; need: number; fop: number; fmin: number; fmax: number; cursor?: number | null }) {
  const { ctx, w, h } = setup(canvas);
  const left = 44;
  const right = 12;
  const top = 6;
  const bottom = 24;
  const b: Box = { x: left, y: top, w: w - left - right, h: h - top - bottom };
  const lf0 = Math.log10(o.f0);
  const lf1 = Math.log10(o.f1);
  const X = (f: number) => left + ((Math.log10(f) - lf0) / (lf1 - lf0)) * b.w;
  let gHi = o.need * 1.4;
  for (const c of curves) for (let i = 0; i < c.g.length; i++) if (c.g[i] < 6) gHi = Math.max(gHi, c.g[i]);
  gHi = Math.min(6, Math.ceil(gHi * 4) / 4);
  const Y = (g: number) => b.y + b.h - (g / gHi) * b.h;
  for (let d = Math.floor(lf0); d <= Math.ceil(lf1); d++)
    for (let m = 1; m < 10; m++) {
      const f = m * 10 ** d;
      if (f >= o.f0 && f <= o.f1) vLine(ctx, b, X(f), m === 1 ? GRID_MAJOR : GRID);
    }
  const gt = ticks(0, gHi, 5);
  ctx.textAlign = "right";
  for (const g of gt.out) {
    hLine(ctx, b, Y(g), GRID);
    ctx.fillStyle = FAINT;
    ctx.font = FONT;
    if (g > 0 && g < gHi) ctx.fillText(g.toFixed(gt.step < 0.5 ? 2 : 1), left - 6, Y(g));
  }
  frame(ctx, b);
  // The control range.
  ctx.fillStyle = "rgba(47, 95, 134, 0.06)";
  ctx.fillRect(X(o.fmin), b.y, X(o.fmax) - X(o.fmin), b.h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(b.x, b.y, b.w, b.h);
  ctx.clip();
  for (const c of curves) {
    ctx.strokeStyle = c.color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < c.f.length; i++) (i ? ctx.lineTo : ctx.moveTo).call(ctx, X(c.f[i]), Y(c.g[i]));
    ctx.stroke();
  }
  ctx.restore();
  hLine(ctx, b, Y(o.need), "rgba(194, 65, 45, 0.7)", [5, 4]);
  tag(ctx, `needed ${o.need.toFixed(2)}`, b.x + 8, Y(o.need) - 10, "#c2412d");
  vLine(ctx, b, X(o.fop), "rgba(29, 34, 38, 0.6)", [3, 3]);
  tag(ctx, `running at ${eng(o.fop, "Hz")}`, X(o.fop) + 6, b.y + 12, INK);
  let lx = b.x + b.w - 8;
  for (let i = curves.length - 1; i >= 0; i--) {
    const c = curves[i];
    ctx.font = FONT_I;
    const tw = ctx.measureText(c.label).width;
    tag(ctx, c.label, lx, b.y + b.h - 12, c.color, "right", FONT_I);
    lx -= tw + 14;
  }
  ctx.font = FONT;
  ctx.fillStyle = FAINT;
  ctx.textAlign = "center";
  for (let d = Math.floor(lf0); d <= Math.ceil(lf1); d++)
    for (const m of [1, 2, 5]) {
      const f = m * 10 ** d;
      const x = X(f);
      if (f >= o.f0 && f <= o.f1 && x > left + 12 && x < w - right - 24) ctx.fillText(eng(f, "", 2), x, h - bottom / 2);
    }
  ctx.textAlign = "right";
  ctx.fillText("Hz", w - right, h - bottom / 2);
  if (o.cursor != null) {
    const f = 10 ** (lf0 + o.cursor * (lf1 - lf0));
    const x = X(f);
    vLine(ctx, b, x, "rgba(29, 34, 38, 0.5)");
    let y = b.y + 30;
    const align: CanvasTextAlign = x > w - 150 ? "right" : "left";
    for (const c of curves) {
      tag(ctx, `${interpLog(c.f, c.g, f).toFixed(2)}`, x + (align === "left" ? 6 : -6), y, c.color, align);
      y += 17;
    }
    tag(ctx, eng(f, "Hz", 3), x, h - bottom / 2, INK, "center");
  }
}
