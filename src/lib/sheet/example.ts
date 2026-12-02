import type { SheetData } from "./notebook";

/**
 * A worked electronics example: sizing an LED's current-limiting resistor, an RC low-pass
 * filter, and the RC charging curve (checked with a derivative and an integral).
 */
export function exampleSheet(): SheetData {
  let id = 0;
  const math = (x: number, y: number, latex: string, unit?: string) => ({ id: `ex${id++}`, kind: "math" as const, x, y, latex, unit });
  const text = (x: number, y: number, value: string) => ({ id: `ex${id++}`, kind: "text" as const, x, y, text: value });
  const plot = (x: number, y: number, spec: { y: string; x: string; xMin: string; xMax: string; logX?: boolean }) =>
    ({ id: `ex${id++}`, kind: "plot" as const, x, y, plot: spec });
  return {
    version: 1,
    title: {
      project: "Status LED and input filter",
      subject: "LED resistor, RC low-pass and charging curve",
      by: "A. Swanton",
      date: new Date().toISOString().slice(0, 10),
      sheet: "1 of 1",
    },
    regions: [
      text(2, 1, "1. LED current-limiting resistor"),
      math(2, 3, "V_{s}\\coloneq12\\,\\mathrm{V}"),
      math(11, 3, "V_{f}\\coloneq3.2\\,\\mathrm{V}"),
      math(20, 3, "I_{f}\\coloneq20\\,\\mathrm{mA}"),
      math(2, 7, "R_{\\mathrm{calc}}\\coloneq\\frac{V_{s}-V_{f}}{I_{f}}="),
      text(20, 7, "next E12 value up:"),
      math(30, 7, "R_{\\mathrm{LED}}\\coloneq470\\,\\Omega"),
      math(2, 11, "I_{\\mathrm{LED}}\\coloneq\\frac{V_{s}-V_{f}}{R_{\\mathrm{LED}}}="),
      math(20, 11, "P_{R}\\coloneq I_{\\mathrm{LED}}^2\\cdot R_{\\mathrm{LED}}="),
      text(2, 14, "A 0.25 W resistor has plenty of margin."),

      text(2, 18, "2. RC low-pass filter"),
      math(2, 20, "R_{1}\\coloneq10\\,\\mathrm{k\\Omega}"),
      math(11, 20, "C_{1}\\coloneq100\\,\\mathrm{nF}"),
      math(20, 20, "\\tau\\coloneq R_{1}\\cdot C_{1}="),
      math(2, 24, "f_{c}\\coloneq\\frac{1}{2\\cdot\\pi\\cdot R_{1}\\cdot C_{1}}="),
      math(2, 28, "H\\left(f\\right)\\coloneq\\frac{1}{\\sqrt{1+\\left(\\frac{f}{f_{c}}\\right)^2}}"),
      math(20, 28, "G\\left(f\\right)\\coloneq20\\cdot\\log\\left(H\\left(f\\right)\\right)"),
      math(2, 33, "H\\left(f_{c}\\right)="),
      math(11, 33, "G\\left(f_{c}\\right)="),
      math(20, 33, "G\\left(1\\,\\mathrm{kHz}\\right)="),
      text(31, 33, "dB"),
      text(2, 37, "Frequency response (dB), with the −3 dB line:"),
      plot(2, 39, { y: "G\\left(f\\right),-3", x: "f", xMin: "10\\,\\mathrm{Hz}", xMax: "100\\,\\mathrm{kHz}", logX: true }),

      text(2, 56, "3. Charging C₁ from the supply through R₁"),
      math(2, 58, "v_{C}\\left(t\\right)\\coloneq V_{s}\\cdot\\left(1-e^{-\\frac{t}{\\tau}}\\right)"),
      math(20, 58, "i_{C}\\left(t\\right)\\coloneq C_{1}\\cdot\\frac{\\mathrm{d}}{\\mathrm{d}t}v_{C}\\left(t\\right)"),
      math(2, 62, "v_{C}\\left(3\\cdot\\tau\\right)="),
      math(14, 62, "i_{C}\\left(0\\,\\mathrm{s}\\right)="),
      text(26, 62, "= Vₛ / R₁"),
      plot(2, 66, { y: "v_{C}\\left(t\\right),V_{s}", x: "t", xMin: "0\\,\\mathrm{s}", xMax: "5\\cdot\\tau" }),
      math(2, 83, "E_{C}\\coloneq\\frac{1}{2}\\cdot C_{1}\\cdot V_{s}^2=", "uJ"),
      math(17, 83, "\\int_0^{10\\cdot\\tau}i_{C}\\left(t\\right)^2\\cdot R_{1}\\,\\mathrm{d}t=", "uJ"),
      text(2, 87, "The resistor burns as much energy as the capacitor stores, whatever R₁ is."),
    ],
  };
}
