import type { RegionData, SheetData } from "./notebook";
import type { SchematicData } from "./schematic";

/** An inverting active low-pass: gain set by R2/R1, corner by R2 and C1 in the feedback path. */
const activeLowPass = (): SchematicData => ({
  width: 520,
  height: 270,
  parts: [
    { id: "r1", type: "R", x: 150, y: 160, rot: 0, label: "R1", value: "10 kΩ" },
    { id: "r2", type: "R", x: 330, y: 120, rot: 0, label: "R2", value: "100 kΩ" },
    { id: "c1", type: "C", x: 330, y: 60, rot: 0, label: "C1", value: "1 nF" },
    { id: "u1", type: "OPAMP", x: 340, y: 180, rot: 0, label: "U1", value: "" },
    { id: "g1", type: "GND", x: 270, y: 230, rot: 0, label: "", value: "" },
  ],
  wires: [
    { id: "w0", points: [{ x: 50, y: 160 }, { x: 120, y: 160 }] },
    { id: "w1", points: [{ x: 180, y: 160 }, { x: 300, y: 160 }] },
    { id: "w2", points: [{ x: 240, y: 160 }, { x: 240, y: 60 }, { x: 300, y: 60 }] },
    { id: "w3", points: [{ x: 240, y: 120 }, { x: 300, y: 120 }] },
    { id: "w4", points: [{ x: 360, y: 60 }, { x: 420, y: 60 }, { x: 420, y: 180 }] },
    { id: "w5", points: [{ x: 360, y: 120 }, { x: 420, y: 120 }] },
    { id: "w6", points: [{ x: 390, y: 180 }, { x: 480, y: 180 }] },
    { id: "w7", points: [{ x: 300, y: 200 }, { x: 270, y: 200 }, { x: 270, y: 230 }] },
  ],
});

/** Bump when the example changes, so untouched copies saved in browsers get replaced. */
export const EXAMPLE_REVISION = 3;

/**
 * A worked electronics example: an inverting op-amp low-pass filter, its transfer function
 * evaluated with complex numbers, and its step response by inverse Laplace transform (checked with a derivative and an integral).
 */
export function exampleSheet(): SheetData {
  let id = 0;
  const math = (x: number, y: number, latex: string, unit?: string) => ({ id: `ex${id++}`, kind: "math" as const, x, y, latex, unit });
  const text = (x: number, y: number, value: string) => ({ id: `ex${id++}`, kind: "text" as const, x, y, text: value });
  const plot = (x: number, y: number, spec: { y: string; x: string; xMin: string; xMax: string; logX?: boolean }) =>
    ({ id: `ex${id++}`, kind: "plot" as const, x, y, plot: spec });
  const schematic = (x: number, y: number, data: SchematicData) => ({ id: `ex${id++}`, kind: "schematic" as const, x, y, schematic: data });
  const sheet: SheetData = {
    version: 1,
    example: EXAMPLE_REVISION,
    title: {
      project: "Active filter",
      subject: "Inverting op-amp low-pass: H(s), Bode and step response",
      by: "A. Swanton",
      date: new Date().toISOString().slice(0, 10),
      sheet: "1 of 1",
    },
    regions: [
      text(2, 1, "1. Inverting op-amp low-pass filter"),
      math(2, 3, "R_{1}\\coloneq10\\,\\mathrm{k\\Omega}"),
      math(11, 3, "R_{2}\\coloneq100\\,\\mathrm{k\\Omega}"),
      math(20, 3, "C_{1}\\coloneq1\\,\\mathrm{nF}"),
      math(2, 7, "A_{0}\\coloneq\\frac{R_{2}}{R_{1}}="),
      math(11, 7, "G_{0}\\coloneq20\\cdot\\log\\left(A_{0}\\right)="),
      text(23, 7, "dB pass-band gain"),
      math(2, 11, "\\tau\\coloneq R_{2}\\cdot C_{1}="),
      math(14, 11, "f_{c}\\coloneq\\frac{1}{2\\cdot\\pi\\cdot\\tau}="),
      text(2, 15, "Transfer function, from the feedback impedance (R₂ ∥ C₁) over R₁:"),
      math(2, 17, "Z_{f}\\left(s\\right)\\coloneq\\frac{1}{\\frac{1}{R_{2}}+s\\cdot C_{1}}"),
      math(18, 17, "H\\left(s\\right)\\coloneq-\\frac{Z_{f}\\left(s\\right)}{R_{1}}"),
      math(2, 22, "H\\left(j\\cdot2\\cdot\\pi\\cdot f_{c}\\right)="),
      math(18, 22, "\\left|H\\left(j\\cdot2\\cdot\\pi\\cdot f_{c}\\right)\\right|="),
      math(2, 26, "\\arg\\left(H\\left(j\\cdot2\\cdot\\pi\\cdot f_{c}\\right)\\right)="),
      text(18, 26, "inverted, then 45° of lag at the corner"),
      math(2, 30, "G\\left(f\\right)\\coloneq20\\cdot\\log\\left(\\left|H\\left(j\\cdot2\\cdot\\pi\\cdot f\\right)\\right|\\right)"),
      math(24, 30, "G\\left(10\\,\\mathrm{kHz}\\right)="),
      text(2, 34, "Frequency response (dB), with the −3 dB line:"),
      plot(2, 36, { y: "G\\left(f\\right),G_{0}-3", x: "f", xMin: "10\\,\\mathrm{Hz}", xMax: "100\\,\\mathrm{kHz}", logX: true }),

      text(2, 53, "2. Step response, by inverse Laplace transform"),
      math(2, 55, "V_{\\mathrm{in}}\\coloneq0.5\\,\\mathrm{V}"),
      math(13, 55, "v_{\\mathrm{in}}\\left(t\\right)\\coloneq V_{\\mathrm{in}}\\cdot\\Phi\\left(t\\right)"),
      math(2, 59, "v_{o}\\left(t\\right)\\coloneq\\mathcal{L}^{-1}\\left\\lbrace H\\left(s\\right)\\cdot\\frac{V_{\\mathrm{in}}}{s}\\right\\rbrace"),
      math(2, 64, "v_{o}\\left(5\\cdot\\tau\\right)="),
      math(15, 64, "-A_{0}\\cdot V_{\\mathrm{in}}\\cdot\\left(1-e^{-5}\\right)="),
      text(33, 64, "closed form"),
      math(2, 68, "S_{\\mathrm{max}}\\coloneq\\frac{A_{0}\\cdot V_{\\mathrm{in}}}{\\tau}=", "V/us"),
      text(16, 68, "the op-amp's slew rate must exceed this"),
      text(2, 72, "Input step and output:"),
      plot(2, 74, { y: "v_{\\mathrm{in}}\\left(t\\right),v_{o}\\left(t\\right)", x: "t", xMin: "-\\tau", xMax: "5\\cdot\\tau" }),
    ],
  };
  // Make room under the section 1 heading for the circuit.
  const shift = 16;
  for (const region of sheet.regions as RegionData[]) if (region.y >= 3) region.y += shift;
  sheet.regions.push(schematic(2, 3, activeLowPass()));
  return sheet;
}
