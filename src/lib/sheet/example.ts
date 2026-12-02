import type { SheetData } from "./notebook";

/** A worked example: a simply supported beam with a point load, solved by integrating EI·y''. */
export function exampleSheet(): SheetData {
  let id = 0;
  const math = (x: number, y: number, latex: string, unit?: string) => ({ id: `ex${id++}`, kind: "math" as const, x, y, latex, unit });
  const text = (x: number, y: number, value: string) => ({ id: `ex${id++}`, kind: "text" as const, x, y, text: value });
  return {
    version: 1,
    title: {
      project: "Footbridge, east span",
      subject: "Beam deflection under a point load",
      by: "A. Swanton",
      date: new Date().toISOString().slice(0, 10),
      sheet: "1 of 1",
    },
    regions: [
      text(2, 1, "Inputs"),
      math(2, 3, "L\\coloneq6\\,\\mathrm{m}"),
      math(11, 3, "a\\coloneq2\\,\\mathrm{m}"),
      math(20, 3, "W\\coloneq12\\,\\mathrm{kN}"),
      math(2, 6, "E\\coloneq200\\,\\mathrm{GPa}"),
      math(14, 6, "I_{x}\\coloneq20\\cdot10^6\\,\\mathrm{mm}^4"),
      math(29, 6, "E\\cdot I_{x}="),

      text(2, 10, "Support conditions"),
      math(2, 12, "R_1\\coloneq\\frac{W\\cdot\\left(L-a\\right)}{L}="),
      math(17, 12, "M_1\\coloneq0\\,\\mathrm{kN}\\cdot\\mathrm{m}"),
      math(29, 12, "y_1\\coloneq0\\,\\mathrm{m}"),
      math(2, 16, "\\theta_1\\coloneq-\\frac{R_1\\cdot L^3-W\\cdot\\left(L-a\\right)^3}{6\\cdot E\\cdot I_{x}\\cdot L}="),

      text(2, 21, "Deflection"),
      math(9, 21, "y\\left(x\\right)\\coloneq y_1+\\theta_1\\cdot x+\\frac{M_1\\cdot x^2}{2\\,E\\cdot I_{x}}+\\frac{R_1\\cdot x^3}{6\\,E\\cdot I_{x}}-\\left(x>a\\right)\\cdot\\left(\\frac{W}{6\\,E\\cdot I_{x}}\\left(x-a\\right)^3\\right)"),
      text(2, 26, "Moment"),
      math(9, 26, "M\\left(x\\right)\\coloneq\\left(\\frac{\\mathrm{d}^2}{\\mathrm{d}x^2}y\\left(x\\right)\\right)\\cdot E\\cdot I_{x}"),
      text(2, 31, "Shear"),
      math(9, 31, "V\\left(x\\right)\\coloneq\\left(\\frac{\\mathrm{d}^3}{\\mathrm{d}x^3}y\\left(x\\right)\\right)\\cdot E\\cdot I_{x}"),

      text(2, 36, "Results"),
      math(2, 38, "y\\left(a\\right)="),
      math(13, 38, "M\\left(a\\right)="),
      math(24, 38, "V\\left(1\\,\\mathrm{m}\\right)="),
      math(2, 41, "y\\left(L\\right)="),
      math(13, 41, "\\int_0^L M\\left(x\\right)\\,\\mathrm{d}x="),
      text(2, 45, "Serviceability: limit deflection to span/360"),
      math(2, 47, "\\delta_{\\mathrm{lim}}\\coloneq\\frac{L}{360}=", "mm"),
      math(17, 47, "\\left|y\\left(a\\right)\\right|<\\delta_{\\mathrm{lim}}="),
      text(29, 47, "(1 = passes)"),
    ],
  };
}
