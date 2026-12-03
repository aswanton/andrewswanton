// Schematics drawn as SVG: a small symbol set, a hand-laid circuit for each converter with its
// live component values, the feedback loop as a block diagram, and the op-amp compensator.

import type { Network } from "./control";
import { eng } from "./plot";
import type { P, Topology } from "./topologies";

const INK = "#1d2226";
const FAINT = "#6b7378";

class Sheet {
  parts: string[] = [];
  constructor(
    public w: number,
    public h: number,
  ) {}
  add(s: string) {
    this.parts.push(s);
    return this;
  }
  wire(...pts: [number, number][]) {
    return this.add(`<polyline class="w" points="${pts.map((p) => p.join(",")).join(" ")}"/>`);
  }
  dot(x: number, y: number) {
    return this.add(`<circle class="dot" cx="${x}" cy="${y}" r="2.6"/>`);
  }
  text(x: number, y: number, s: string, cls = "lbl", anchor = "start") {
    return this.add(`<text class="${cls}" x="${x}" y="${y}" text-anchor="${anchor}">${s}</text>`);
  }
  /** Name in italics with its value below. */
  label(x: number, y: number, name: string, value: string, anchor = "start") {
    return this.add(
      `<text class="lbl" x="${x}" y="${y}" text-anchor="${anchor}"><tspan class="nm">${name}</tspan><tspan x="${x}" dy="14" class="val">${value}</tspan></text>`,
    );
  }
  gnd(x: number, y: number, isolated = false) {
    if (isolated) return this.add(`<path class="w" d="M${x},${y} v6 M${x - 9},${y + 6} h18 l-9,8 z"/>`);
    return this.add(`<path class="w" d="M${x},${y} v6 M${x - 10},${y + 6} h20 M${x - 6},${y + 10} h12 M${x - 2},${y + 14} h4"/>`);
  }
  probe(x: number, y: number, text: string, color: string, anchor = "start") {
    const dx = anchor === "end" ? -7 : anchor === "middle" ? 0 : 7;
    return this.add(
      `<circle cx="${x}" cy="${y}" r="3.2" fill="${color}"/><text class="probe" x="${x + dx}" y="${y - 6}" fill="${color}" text-anchor="${anchor}">${text}</text>`,
    );
  }
  /** A two-terminal symbol from (x1, y1) to (x2, y2), drawn along its own axis. */
  two(kind: Kind, x1: number, y1: number, x2: number, y2: number, opts: { flip?: boolean; gate?: string } = {}) {
    const L = Math.hypot(x2 - x1, y2 - y1);
    const a = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const flip = opts.flip ? " scale(1,-1)" : "";
    const body = SYMBOLS[kind](L / 2, opts.gate ?? "");
    this.add(`<g transform="translate(${mx},${my}) rotate(${a})${flip}">${body}</g>`);
    if (opts.gate) {
      // The gate label stays upright: place it off the end of the gate lead.
      const r = (a * Math.PI) / 180;
      const ly = opts.flip ? 33 : -33;
      const gx = mx - ly * Math.sin(r);
      const gy = my + ly * Math.cos(r);
      const anchor = Math.abs(Math.sin(r)) < 0.5 ? "middle" : gx > mx ? "start" : "end";
      this.text(gx + (anchor === "start" ? -4 : anchor === "end" ? 4 : 0), gy + 4, opts.gate, "gate", anchor);
    }
    return this;
  }
  /** Coupled windings between y1 and y2: primary at px, secondary at sx, with polarity dots. */
  xfmr(px: number, sx: number, y1: number, y2: number, dotP: "top" | "bottom", dotS: "top" | "bottom") {
    const coil = (x: number, dir: 1 | -1) => {
      const n = 4;
      const step = (y2 - y1 - 16) / n;
      let d = `M${x},${y1} v8`;
      for (let i = 0; i < n; i++) d += ` a${step / 2},${step / 2} 0 0 ${dir === 1 ? 1 : 0} 0,${step}`;
      return `<path class="w" d="${d} v8"/>`;
    };
    const cx = (px + sx) / 2;
    this.add(coil(px, 1)).add(coil(sx, -1));
    this.add(`<path class="w" d="M${cx - 3},${y1 + 6} V${y2 - 6} M${cx + 3},${y1 + 6} V${y2 - 6}"/>`);
    const dy = (where: "top" | "bottom") => (where === "top" ? y1 + 12 : y2 - 12);
    this.add(`<circle class="dot" cx="${px - 10}" cy="${dy(dotP)}" r="2.4"/><circle class="dot" cx="${sx + 10}" cy="${dy(dotS)}" r="2.4"/>`);
    return this;
  }
  svg(cls: string, title: string) {
    return `<svg class="${cls}" viewBox="0 0 ${this.w} ${this.h}" role="img" aria-label="${title}">${this.parts.join("")}</svg>`;
  }
}

type Kind = "R" | "C" | "L" | "D" | "SW" | "V" | "AC" | "LOAD";

/** Symbols in a local frame: terminals at ±h on the x axis, body within ±20. */
const SYMBOLS: Record<Kind, (h: number, gate: string) => string> = {
  R: (h) => {
    let d = `M${-h},0 H-18`;
    for (let i = 0; i < 6; i++) d += ` L${-15 + i * 6},${i % 2 ? 6 : -6}`;
    d += ` L18,0 H${h}`;
    return `<path class="w" d="${d}"/>`;
  },
  LOAD: (h) => {
    let d = `M${-h},0 H-18`;
    for (let i = 0; i < 6; i++) d += ` L${-15 + i * 6},${i % 2 ? 6 : -6}`;
    d += ` L18,0 H${h}`;
    return `<path class="w" d="${d}"/><path class="w thin" d="M-14,12 L14,-12 m-6,0 h6 v6"/>`;
  },
  C: (h) => `<path class="w" d="M${-h},0 H-4 M-4,-12 V12 M4,-12 V12 M4,0 H${h}"/>`,
  L: (h) => {
    let d = `M${-h},0 H-20`;
    for (let i = 0; i < 4; i++) d += ` a5,5 0 0 1 10,0`;
    d += ` H${h}`;
    return `<path class="w" d="${d}"/>`;
  },
  D: (h) => `<path class="w" d="M${-h},0 H-9 M9,0 H${h} M9,-9 V9"/><path class="fill" d="M-9,-9 L9,0 L-9,9 Z"/>`,
  SW: (h, gate) =>
    `<path class="w" d="M${-h},0 H-12 V-9 M12,-9 V0 H${h} M-16,-9 h9 M-4,-9 h8 M7,-9 h9 M-15,-16 H15 M0,-16 V-26"/>` +
    `<path class="fill" d="M12,-9 l-6,-3.5 v7 z"/>`,
  V: (h) =>
    `<path class="w" d="M${-h},0 H-15 M15,0 H${h}"/><circle class="w" r="15"/><text class="pm" x="-7" y="4" text-anchor="middle" transform="rotate(90 -7 0)">+</text><text class="pm" x="8" y="4" text-anchor="middle" transform="rotate(90 8 0)">−</text>`,
  AC: (h) => `<path class="w" d="M${-h},0 H-15 M15,0 H${h}"/><circle class="w" r="15"/><path class="w" d="M-6,-7 C-6,0 -1,0 0,0 C1,0 6,0 6,7" transform="rotate(90)"/>`,
};

const ohm = (r: number) => eng(r, "Ω");

/** Load resistance at full load. */
const rLoad = (p: P) => p.vout / p.iout;

function outputSide(s: Sheet, p: P, x: number, yTop: number, yBot: number, opts: { iso?: boolean; probeColor: string } ) {
  s.two("C", x, yTop, x, yBot);
  s.label(x + 14, yTop + (yBot - yTop) / 2 - 8, "C<tspan dy='3' font-size='10'>o</tspan>", `<tspan dy='-3'></tspan>${eng(p.co, "F")}, ESR ${ohm(p.esr)}`);
  const xl = x + 150;
  s.w = Math.max(s.w, xl + 130);
  s.wire([x, yTop], [xl, yTop]).dot(x, yTop);
  s.wire([x, yBot], [xl, yBot]).dot(x, yBot);
  s.two("LOAD", xl, yTop, xl, yBot);
  s.label(xl + 14, yTop + (yBot - yTop) / 2 - 8, "Load", p.iout ? `${eng(rLoad(p), "Ω")} (${eng(p.iout, "A")})` : `${eng(p.pout, "W")}`);
  s.probe(xl, yTop, "V<tspan font-size='10' dy='3'>out</tspan>", opts.probeColor, "end");
}

const BLUE = "#2f5f86";
const RED = "#c2412d";
const AMBER = "#b0782a";
const GREEN = "#3d7a4a";
const PURPLE = "#7a4c8a";

// ---------- Converters ----------

function buck(p: P) {
  const s = new Sheet(600, 232);
  const top = 50;
  const bot = 190;
  s.two("V", 40, top, 40, bot).label(62, 112, "V<tspan font-size='10' dy='3'>in</tspan>", `<tspan dy='-3'></tspan>${eng(p.vin, "V")}`);
  s.wire([40, top], [90, top]);
  s.two("SW", 90, top, 170, top, { flip: false, gate: "G" }).label(108, top + 30, "S<tspan font-size='10' dy='3'>1</tspan>", `<tspan dy='-3'></tspan>${ohm(p.rds)}`);
  s.wire([170, top], [250, top]).dot(220, top);
  if (p.sync === 1) {
    s.two("SW", 220, bot, 220, top, { gate: "G̅" });
    s.label(160, 140, "S<tspan font-size='10' dy='3'>2</tspan>", "sync");
  } else {
    s.two("D", 220, bot, 220, top).label(156, 128, "D<tspan font-size='10' dy='3'>1</tspan>", "0.45 V");
  }
  s.two("L", 250, top, 340, top).label(268, top - 32, "L", `${eng(p.l, "H")}, ${ohm(p.dcr)}`);
  s.wire([340, top], [380, top]);
  s.probe(220, top, "V<tspan font-size='10' dy='3'>sw</tspan>", INK, "middle");
  s.text(295, top + 22, "→ i<tspan font-size='10' dy='3'>L</tspan>", "probe-t");
  s.wire([40, bot], [380, bot]).dot(220, bot).gnd(40, bot);
  outputSide(s, p, 380, top, bot, { probeColor: BLUE });
  return s;
}

function boost(p: P) {
  const s = new Sheet(600, 232);
  const top = 50;
  const bot = 190;
  s.two("V", 40, top, 40, bot).label(62, 112, "V<tspan font-size='10' dy='3'>in</tspan>", `<tspan dy='-3'></tspan>${eng(p.vin, "V")}`);
  s.two("L", 40, top, 160, top).label(78, top - 32, "L", `${eng(p.l, "H")}, ${ohm(p.dcr)}`);
  s.text(84, top + 22, "→ i<tspan font-size='10' dy='3'>L</tspan>", "probe-t");
  s.wire([160, top], [190, top]).dot(190, top);
  s.two("SW", 190, top, 190, bot, { flip: true, gate: "G" }).label(208, 128, "S<tspan font-size='10' dy='3'>1</tspan>", `<tspan dy='-3'></tspan>${ohm(p.rds)}`);
  if (p.sync === 1) s.two("SW", 190, top, 290, top, { gate: "G̅" }).label(222, top - 32, "S<tspan font-size='10' dy='3'>2</tspan>", "sync");
  else s.two("D", 190, top, 290, top).label(228, top - 32, "D<tspan font-size='10' dy='3'>1</tspan>", "0.45 V");
  s.wire([290, top], [380, top]);
  s.probe(190, top, "V<tspan font-size='10' dy='3'>sw</tspan>", INK, "middle");
  s.wire([40, bot], [380, bot]).dot(190, bot).gnd(40, bot);
  outputSide(s, p, 380, top, bot, { probeColor: BLUE });
  return s;
}

function flyback(p: P) {
  const s = new Sheet(700, 262);
  const rail = 40;
  const gnd = 226;
  const px = 300;
  const sx = 330;
  s.two("V", 40, rail, 40, gnd).label(62, 140, "V<tspan font-size='10' dy='3'>in</tspan>", `<tspan dy='-3'></tspan>${eng(p.vin, "V")}`);
  s.wire([40, rail], [210, rail]).dot(110, rail).dot(160, rail);
  // RCD clamp.
  s.two("R", 110, rail, 110, 110).two("C", 160, rail, 160, 110);
  s.wire([110, 110], [160, 110]).dot(135, 110);
  s.label(98, 66, "R<tspan font-size='10' dy='3'>c</tspan>", `<tspan dy='-3'></tspan>${ohm(p.rc)}`, "end");
  s.label(174, 66, "C<tspan font-size='10' dy='3'>c</tspan>", "10 nF");
  s.two("D", 135, 172, 135, 110).label(147, 146, "D<tspan font-size='10' dy='3'>c</tspan>", "");
  s.text(135, 124, "clamp", "note", "middle");
  // Leakage, then the primary.
  if (p.lk > 1e-9) s.two("L", 210, rail, 280, rail).label(226, rail - 30, "L<tspan font-size='10' dy='3'>k</tspan>", `<tspan dy='-3'></tspan>${eng(p.lk, "H")}`);
  else s.wire([210, rail], [280, rail]);
  s.wire([280, rail], [px, rail], [px, 80]);
  s.xfmr(px, sx, 80, 150, "top", "bottom");
  s.label(sx + 18, 104, `${p.n.toFixed(2).replace(/\.?0+$/, "")} : 1`, `L<tspan font-size='10' dy='3'>m</tspan><tspan dy='-3'> ${eng(p.lm, "H")}</tspan>`);
  s.wire([px, 150], [px, 172], [135, 172]).dot(px, 172);
  s.probe(px, 172, "V<tspan font-size='10' dy='3'>d</tspan>", INK, "start");
  s.two("SW", px, 172, px, gnd, { flip: true, gate: "G" }).label(px + 14, 214, "S<tspan font-size='10' dy='3'>1</tspan>", `<tspan dy='-3'></tspan>${ohm(p.rds)}`);
  s.wire([40, gnd], [px, gnd]).gnd(40, gnd);
  // Secondary.
  s.wire([sx, 80], [sx, rail], [360, rail]);
  s.two("D", 360, rail, 430, rail).label(380, rail - 30, "D<tspan font-size='10' dy='3'>1</tspan>", "");
  s.wire([430, rail], [460, rail]);
  s.wire([sx, 150], [sx, 180], [460, 180]).gnd(sx, 180, true);
  outputSide(s, p, 460, rail, 180, { probeColor: BLUE });
  return s;
}

function forward(p: P) {
  const s = new Sheet(760, 262);
  const rail = 40;
  const gnd = 226;
  const ca = 120;
  const cb = 210;
  const px = 270;
  const sx = 300;
  s.two("V", 40, rail, 40, gnd).label(62, 140, "V<tspan font-size='10' dy='3'>in</tspan>", `<tspan dy='-3'></tspan>${eng(p.vin, "V")}`);
  s.wire([40, rail], [cb, rail]).dot(ca, rail);
  const p1 = 100;
  const p2 = 172;
  // Two switches and two reset diodes.
  s.two("SW", ca, rail, ca, p1, { flip: true, gate: "G" }).label(ca + 12, 62, "S<tspan font-size='10' dy='3'>1</tspan>", "");
  s.two("D", ca, gnd, ca, p1).label(ca + 14, 196, "D<tspan font-size='10' dy='3'>r2</tspan>", "");
  s.two("D", cb, p2, cb, rail).label(cb + 14, 66, "D<tspan font-size='10' dy='3'>r1</tspan>", "");
  s.two("SW", cb, p2, cb, gnd, { flip: true, gate: "G" }).label(cb + 12, 206, "S<tspan font-size='10' dy='3'>2</tspan>", "");
  s.wire([ca, p1], [px, p1]).dot(ca, p1);
  s.wire([cb, p2], [px, p2]).dot(cb, p2);
  s.xfmr(px, sx, p1, p2, "top", "top");
  s.wire([40, gnd], [cb, gnd]).dot(ca, gnd).gnd(40, gnd);
  s.label(sx + 14, 128, `${p.n.toFixed(2).replace(/\.?0+$/, "")} : 1`, `L<tspan font-size='10' dy='3'>m</tspan><tspan dy='-3'> ${eng(p.lm, "H")}</tspan>`);
  // Secondary: forward diode, freewheel diode, output inductor.
  s.wire([sx, p1], [320, p1]);
  s.two("D", 320, p1, 380, p1).label(336, p1 - 30, "D<tspan font-size='10' dy='3'>1</tspan>", "");
  s.wire([380, p1], [400, p1]).dot(400, p1);
  s.two("D", 400, 200, 400, p1).label(412, 156, "D<tspan font-size='10' dy='3'>2</tspan>", "");
  s.two("L", 400, p1, 490, p1).label(418, p1 - 32, "L", eng(p.l, "H"));
  s.text(432, p1 + 22, "→ i<tspan font-size='10' dy='3'>L</tspan>", "probe-t");
  s.wire([490, p1], [520, p1]);
  s.wire([sx, p2], [sx, 200], [520, 200]).dot(400, 200).gnd(sx, 200, true);
  outputSide(s, p, 520, p1, 200, { probeColor: BLUE });
  return s;
}

function sepic(p: P) {
  const s = new Sheet(620, 232);
  const top = 50;
  const bot = 190;
  s.two("V", 40, top, 40, bot).label(62, 112, "V<tspan font-size='10' dy='3'>in</tspan>", `<tspan dy='-3'></tspan>${eng(p.vin, "V")}`);
  s.two("L", 40, top, 150, top).label(74, top - 32, "L<tspan font-size='10' dy='3'>1</tspan>", `<tspan dy='-3'></tspan>${eng(p.l, "H")}`);
  s.wire([150, top], [170, top]).dot(170, top);
  s.two("SW", 170, top, 170, bot, { flip: true, gate: "G" }).label(186, 150, "S<tspan font-size='10' dy='3'>1</tspan>", `<tspan dy='-3'></tspan>${ohm(p.rds)}`);
  s.probe(170, top, "V<tspan font-size='10' dy='3'>sw</tspan>", INK, "middle");
  s.two("C", 170, top, 260, top).label(200, top - 32, "C<tspan font-size='10' dy='3'>s</tspan>", `<tspan dy='-3'></tspan>${eng(p.cs, "F")}`);
  s.wire([260, top], [280, top]).dot(280, top);
  s.two("L", 280, top, 280, bot).label(292, 112, "L<tspan font-size='10' dy='3'>2</tspan>", `<tspan dy='-3'></tspan>${eng(p.l, "H")}`);
  s.two("D", 280, top, 380, top).label(318, top - 32, "D<tspan font-size='10' dy='3'>1</tspan>", "");
  s.wire([380, top], [400, top]);
  s.wire([40, bot], [400, bot]).dot(170, bot).dot(280, bot).gnd(40, bot);
  outputSide(s, p, 400, top, bot, { probeColor: BLUE });
  return s;
}

function halfBridge(s: Sheet, p: P, rail: number, gnd: number, hb: number) {
  s.two("V", 40, rail, 40, gnd).label(62, (rail + gnd) / 2 - 6, "V<tspan font-size='10' dy='3'>in</tspan>", `<tspan dy='-3'></tspan>${eng(p.vin, "V")}`);
  s.wire([40, rail], [120, rail]);
  s.two("SW", 120, rail, 120, hb, { flip: true, gate: "GH" }).label(132, (rail + hb) / 2, "S<tspan font-size='10' dy='3'>1</tspan>", "");
  s.two("SW", 120, hb, 120, gnd, { flip: true, gate: "GL" }).label(132, (hb + gnd) / 2 + 8, "S<tspan font-size='10' dy='3'>2</tspan>", "");
  s.wire([40, gnd], [120, gnd]).gnd(40, gnd).dot(120, hb);
  s.probe(120, hb, "V<tspan font-size='10' dy='3'>hb</tspan>", INK, "end");
}

function rectifier(s: Sheet, p: P, sTop: number, sBot: number, x0: number, out: number, gnd: number) {
  const a = x0 + 40;
  const b = x0 + 100;
  // Each AC node sits between its pair of diodes; the diodes are kept short so the second
  // node's wire crosses the first column on plain wire.
  s.wire([x0, sTop], [a, sTop]).dot(a, sTop);
  s.wire([x0, sBot], [b, sBot]).dot(b, sBot);
  s.two("D", a, sTop, a, out + 4).two("D", a, sTop + 60, a, sTop).wire([a, gnd], [a, sTop + 60]);
  s.two("D", b, sBot, b, sBot - 60).wire([b, sBot - 60], [b, out]).two("D", b, gnd, b, sBot);
  s.wire([a, out], [a, out + 4]);
  s.wire([a, out], [b + 40, out]).dot(b, out);
  s.wire([a, gnd], [b + 40, gnd]).dot(b, gnd).gnd(a, gnd, true);
  s.text((a + b) / 2, gnd + 18, "bridge", "note", "middle");
  outputSide(s, p, b + 40, out, gnd, { probeColor: BLUE });
}

function llc(p: P) {
  const s = new Sheet(700, 272);
  const rail = 40;
  const gnd = 236;
  const hb = 138;
  halfBridge(s, p, rail, gnd, hb);
  const t1 = 100;
  const t2 = 176;
  s.wire([120, hb], [160, hb], [160, t1]);
  s.two("L", 160, t1, 250, t1).label(176, t1 - 32, "L<tspan font-size='10' dy='3'>r</tspan>", `<tspan dy='-3'></tspan>${eng(p.lr, "H")}`);
  s.text(196, t1 + 22, "→ i<tspan font-size='10' dy='3'>r</tspan>", "probe-t");
  s.wire([250, t1], [300, t1]).dot(260, t1);
  s.two("L", 260, t1, 260, t2).label(248, 130, "L<tspan font-size='10' dy='3'>m</tspan>", `<tspan dy='-3'></tspan>${eng(p.lm, "H")}`, "end");
  s.wire([260, t2], [300, t2]).dot(260, t2);
  s.two("C", 260, t2, 260, gnd).label(248, 208, "C<tspan font-size='10' dy='3'>r</tspan>", `<tspan dy='-3'></tspan>${eng(p.cr, "F")}`, "end");
  s.wire([120, gnd], [260, gnd]);
  s.xfmr(300, 330, t1, t2, "top", "top");
  s.text(315, t1 - 8, `${p.n.toFixed(2).replace(/\.?0+$/, "")} : 1`, "note", "middle");
  rectifier(s, p, t1, t2, 330, rail, gnd);
  return s;
}

function lcc(p: P) {
  const s = new Sheet(760, 272);
  const rail = 40;
  const gnd = 236;
  const hb = 138;
  halfBridge(s, p, rail, gnd, hb);
  const t1 = 100;
  const t2 = 176;
  s.wire([120, hb], [160, hb], [160, t1]);
  s.two("L", 160, t1, 240, t1).label(174, t1 - 32, "L<tspan font-size='10' dy='3'>r</tspan>", `<tspan dy='-3'></tspan>${eng(p.lr, "H")}`);
  s.text(186, t1 + 22, "→ i<tspan font-size='10' dy='3'>r</tspan>", "probe-t");
  s.two("C", 240, t1, 300, t1).label(256, t1 - 32, "C<tspan font-size='10' dy='3'>s</tspan>", `<tspan dy='-3'></tspan>${eng(p.cs, "F")}`);
  s.wire([300, t1], [370, t1]).dot(310, t1).dot(340, t1);
  s.two("C", 310, t1, 310, gnd).label(298, 196, "C<tspan font-size='10' dy='3'>p</tspan>", `<tspan dy='-3'></tspan>${eng(p.cp, "F")}`, "end");
  s.two("L", 340, t1, 340, gnd);
  s.text(340, gnd + 18, `L<tspan font-size='10' dy='3'>m</tspan><tspan dy='-3'> ${eng(p.lm, "H")}</tspan>`, "note", "middle");
  s.wire([370, t2], [370, gnd]);
  s.wire([120, gnd], [370, gnd]).dot(310, gnd).dot(340, gnd);
  s.probe(310, t1, "V<tspan font-size='10' dy='3'>p</tspan>", GREEN, "middle");
  s.xfmr(370, 400, t1, t2, "top", "top");
  s.text(385, t1 - 8, `${p.n.toFixed(2).replace(/\.?0+$/, "")} : 1`, "note", "middle");
  rectifier(s, p, t1, t2, 400, rail, gnd);
  return s;
}

function pfc(p: P) {
  const s = new Sheet(640, 262);
  const rail = 50;
  const gnd = 226;
  const lN = 112;
  const nN = 168;
  s.two("AC", 40, lN, 40, nN).label(10, 92, "", "");
  s.text(40, 60, `${eng(p.vac, "V")} rms`, "val", "middle");
  s.text(40, 76, `${p.fline} Hz`, "val", "middle");
  s.wire([40, lN], [90, lN], [90, 138], [120, 138]);
  s.wire([40, nN], [170, nN]);
  s.probe(70, lN, "i<tspan font-size='10' dy='3'>line</tspan>", RED, "middle");
  s.two("D", 120, 138, 120, rail).two("D", 120, gnd, 120, 180).wire([120, 180], [120, 138]).dot(120, 138);
  s.two("D", 170, nN, 170, rail).two("D", 170, gnd, 170, nN).dot(170, nN);
  s.text(145, gnd + 18, "bridge", "note", "middle");
  s.wire([120, rail], [240, rail]).dot(170, rail).dot(220, rail);
  s.two("C", 220, rail, 220, gnd).label(232, 140, "C<tspan font-size='10' dy='3'>in</tspan>", "470 nF");
  s.two("L", 240, rail, 330, rail).label(256, rail - 32, "L", eng(p.l, "H"));
  s.text(270, rail + 22, "→ i<tspan font-size='10' dy='3'>L</tspan>", "probe-t");
  s.wire([330, rail], [350, rail]).dot(350, rail);
  s.two("SW", 350, rail, 350, gnd, { flip: true, gate: "G" }).label(366, 150, "S<tspan font-size='10' dy='3'>1</tspan>", "");
  s.two("D", 350, rail, 430, rail).label(376, rail - 32, "D<tspan font-size='10' dy='3'>1</tspan>", "");
  s.wire([430, rail], [450, rail]);
  s.wire([120, gnd], [450, gnd]).dot(170, gnd).dot(220, gnd).dot(350, gnd).gnd(120, gnd);
  outputSide(s, { ...p, iout: 0 }, 450, rail, gnd, { probeColor: BLUE });
  return s;
}

const BUILDERS: Record<string, (p: P) => Sheet> = { buck, boost, flyback, forward, sepic, llc, lcc, pfc };

export function powerStage(t: Topology, p: P) {
  return BUILDERS[t.id](p).svg("schematic", `${t.name} converter schematic`);
}

// ---------- Feedback block diagram ----------

function block(s: Sheet, x: number, y: number, w: number, title: string, sub: string, color = INK) {
  s.add(`<rect class="blk" x="${x}" y="${y - 20}" width="${w}" height="40" rx="3" style="stroke:${color}"/>`);
  s.text(x + w / 2, y - 3, title, "bt", "middle");
  if (sub) s.text(x + w / 2, y + 13, sub, "bs", "middle");
}

function arrow(s: Sheet, pts: [number, number][], label = "") {
  s.add(`<polyline class="sig" points="${pts.map((q) => q.join(",")).join(" ")}" marker-end="url(#arr)"/>`);
  if (label) {
    const [x0, y0] = pts[0];
    const [x1, y1] = pts[1];
    s.text((x0 + x1) / 2, (y0 + y1) / 2 - 6, label, "sl", "middle");
  }
}

function sum(s: Sheet, x: number, y: number) {
  s.add(`<circle class="blk" cx="${x}" cy="${y}" r="10"/><path class="w thin" d="M${x - 6},${y} h12 M${x},${y - 6} v12"/>`);
  s.text(x - 14, y - 10, "+", "sl", "middle");
  s.text(x + 13, y + 20, "−", "sl", "middle");
}

const DEFS = `<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${INK}"/></marker></defs>`;
const TYPE_NAME: Record<number, string> = { 1: "Type I", 2: "Type II", 3: "Type III" };

export function feedback(t: Topology, p: P) {
  if (t.family === "pfc") {
    const s = new Sheet(720, 150).add(DEFS);
    const y1 = 40;
    const y2 = 112;
    s.text(10, y1 + 4, "V<tspan font-size='10' dy='3'>out</tspan>", "sl");
    arrow(s, [[44, y1], [70, y1]]);
    block(s, 70, y1, 70, "Divider", `× ${(2.5 / p.vout).toFixed(4)}`);
    arrow(s, [[140, y1], [180, y1]]);
    sum(s, 190, y1);
    s.text(190, y1 - 16, "2.5 V", "sl", "middle");
    arrow(s, [[200, y1], [230, y1]]);
    block(s, 230, y1, 104, "G<tspan font-size='10' dy='3'>cv</tspan><tspan dy='-3'>(s)</tspan>", `voltage loop, ${TYPE_NAME[p["v.type"]]}`, GREEN);
    arrow(s, [[334, y1], [370, y1]], "P");
    block(s, 370, y1, 120, "Multiplier", "× |v<tspan font-size='9' dy='2'>line</tspan><tspan dy='-2'>| / V</tspan><tspan font-size='9' dy='2'>pk</tspan><tspan dy='-2'>²</tspan>");
    arrow(s, [[490, y1], [520, y1], [520, y2 - 24]], "");
    s.text(530, (y1 + y2) / 2 - 10, "i<tspan font-size='10' dy='3'>ref</tspan>", "sl");
    sum(s, 520, y2 - 14);
    s.text(500, y2 + 14, "R<tspan font-size='10' dy='3'>i</tspan><tspan dy='-3'> i</tspan><tspan font-size='10' dy='3'>L</tspan>", "sl", "end");
    arrow(s, [[530, y2 - 14], [560, y2 - 14]]);
    block(s, 560, y2 - 14, 100, "G<tspan font-size='10' dy='3'>ci</tspan><tspan dy='-3'>(s)</tspan>", `current loop, ${TYPE_NAME[p["i.type"]]}`, RED);
    arrow(s, [[610, y2 + 6], [610, y2 + 30], [470, y2 + 30]]);
    block(s, 380, y2 + 16, 90, "PWM", `ramp ${eng(p.vramp, "V")}`);
    arrow(s, [[380, y2 + 16], [340, y2 + 16]]);
    s.text(332, y2 + 20, "G", "gate-t", "end");
    return s.svg("blocks", "Feedback loops");
  }
  const s = new Sheet(720, 96).add(DEFS);
  const y = 44;
  s.text(10, y + 4, "V<tspan font-size='10' dy='3'>out</tspan>", "sl");
  arrow(s, [[44, y], [70, y]]);
  const vr = Math.min(1.25, 0.8 * p.vout);
  block(s, 70, y, 80, "Divider", `× ${(vr / p.vout).toPrecision(3)}`);
  arrow(s, [[150, y], [190, y]]);
  sum(s, 200, y);
  s.text(200, y - 16, `V<tspan font-size='10' dy='3'>ref</tspan><tspan dy='-3'> ${eng(vr, "V")}</tspan>`, "sl", "middle");
  arrow(s, [[210, y], [244, y]]);
  block(s, 244, y, 118, "G<tspan font-size='10' dy='3'>c</tspan><tspan dy='-3'>(s)</tspan>", `${TYPE_NAME[p["v.type"]]} compensator`, GREEN);
  arrow(s, [[362, y], [402, y]], "v<tspan font-size='9' dy='2'>c</tspan>");
  let gate = "G";
  if (t.family === "resonant") {
    block(s, 402, y, 150, "VCO", `${eng(p.fmin, "Hz")} … ${eng(p.fmax, "Hz")}, 50 %`);
    gate = "GH, GL";
  } else if (p.mode === 1) {
    block(s, 402, y, 170, "Peak current comparator", `R<tspan font-size='9' dy='2'>i</tspan><tspan dy='-2'> ${eng(p.ri, "V/A")}, slope ${p.se.toFixed(2)}</tspan>`);
    s.text(487, y + 36, "senses the switch current, every cycle", "bs", "middle");
  } else {
    block(s, 402, y, 150, "PWM comparator", `ramp ${eng(p.vramp, "V")}, ${eng(p.fs, "Hz")}`);
  }
  const x = t.family !== "resonant" && p.mode === 1 ? 572 : 552;
  arrow(s, [[x, y], [x + 40, y]]);
  s.text(x + 46, y + 4, gate, "gate-t");
  return s.svg("blocks", "Feedback loop");
}

// ---------- The compensator as an op-amp circuit ----------

export function opAmp(type: number, net: Network, h: number) {
  const s = new Sheet(470, 190).add(DEFS);
  const oy = 128; // op-amp centre
  const ox = 300;
  const inv = oy - 12;
  const nin = oy + 12;
  // Op-amp triangle.
  s.add(`<path class="w" d="M${ox - 30},${oy - 34} L${ox - 30},${oy + 34} L${ox + 30},${oy} Z"/>`);
  s.text(ox - 24, inv + 4, "−", "pm2").text(ox - 24, nin + 5, "+", "pm2");
  s.wire([ox - 30, nin], [ox - 50, nin], [ox - 50, nin + 22]);
  s.text(ox - 50, nin + 34, `V<tspan font-size='10' dy='3'>ref</tspan>`, "sl", "middle");
  // Input from Vout through R1 (the divider's top resistor).
  s.text(14, inv + 4, h > 0 ? "V<tspan font-size='10' dy='3'>out</tspan>" : "R<tspan font-size='10' dy='3'>i</tspan><tspan dy='-3'>i</tspan><tspan font-size='10' dy='3'>L</tspan>", "sl");
  s.wire([44, inv], [60, inv]);
  s.two("R", 60, inv, 170, inv);
  s.label(96, inv + 22, "R<tspan font-size='10' dy='3'>1</tspan>", `<tspan dy='-3'></tspan>${ohm(net.R1)}`);
  s.wire([170, inv], [ox - 30, inv]);
  // Lower divider resistor: it only sets the DC level, the op-amp holds its input at Vref.
  if (h > 0 && h < 1) {
    s.dot(200, inv).two("R", 200, inv, 200, 180);
    s.text(190, 160, `R<tspan font-size='10' dy='3'>b</tspan><tspan dy='-3'> ${ohm((net.R1 * h) / (1 - h))}</tspan>`, "val", "end");
  }
  if (type === 3) {
    const y3 = inv - 44;
    s.wire([60, inv], [60, y3]).dot(60, inv);
    s.two("R", 60, y3, 120, y3).two("C", 120, y3, 170, y3);
    s.wire([170, y3], [200, y3], [200, inv]);
    s.text(70, y3 - 14, `R<tspan font-size='10' dy='3'>3</tspan><tspan dy='-3'> ${ohm(net.R3!)}</tspan>`, "val");
    s.text(132, y3 + 26, `C<tspan font-size='10' dy='3'>3</tspan><tspan dy='-3'> ${eng(net.C3!, "F")}</tspan>`, "val");
  }
  // Feedback network from the inverting input to the output.
  const fx0 = 230;
  const fx1 = ox + 50;
  const yA = 28;
  const yB = 70;
  s.wire([fx0, inv], [fx0, yB]).dot(fx0, inv);
  s.wire([fx1, oy], [fx1, yB]).dot(fx1, oy);
  if (type === 1) {
    s.two("C", fx0, yB, fx1, yB);
    s.text((fx0 + fx1) / 2, yB - 18, `C<tspan font-size='10' dy='3'>1</tspan><tspan dy='-3'> ${eng(net.C1!, "F")}</tspan>`, "val", "middle");
  } else {
    s.two("R", fx0, yB, fx0 + 70, yB).two("C", fx0 + 70, yB, fx1, yB);
    s.text(fx0 + 34, yB - 12, `R<tspan font-size='10' dy='3'>2</tspan><tspan dy='-3'> ${ohm(net.R2!)}</tspan>`, "val", "middle");
    s.text(fx0 + 100, yB - 12, `C<tspan font-size='10' dy='3'>1</tspan><tspan dy='-3'> ${eng(net.C1!, "F")}</tspan>`, "val", "middle");
    s.wire([fx0, yB], [fx0, yA]).wire([fx1, yB], [fx1, yA]);
    s.two("C", fx0, yA, fx1, yA);
    s.text((fx0 + fx1) / 2, yA - 12, `C<tspan font-size='10' dy='3'>2</tspan><tspan dy='-3'> ${eng(net.C2!, "F")}</tspan>`, "val", "middle");
  }
  s.wire([ox + 30, oy], [ox + 110, oy]);
  s.text(ox + 116, oy + 4, "v<tspan font-size='10' dy='3'>c</tspan>", "sl");
  void FAINT;
  void PURPLE;
  void AMBER;
  return s.svg("opamp", "Compensator op-amp network");
}
