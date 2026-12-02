// On-screen keypads for touch devices: a calculator-style number pad with the worksheet's own
// operators (≔ to define, = to evaluate, fraction, power, root), then a tab of the units an
// electronics notebook uses most, a tab for complex numbers and Laplace transforms, then
// MathLive's letters and Greek.

import type { VirtualKeyboardLayout } from "mathlive";

const key = (latex: string, label?: string, extra: Record<string, unknown> = {}) => ({ latex, ...(label ? { label } : {}), ...extra });
const unit = (latex: string, label: string) => ({ latex, label, class: "small" });

const numberPad: VirtualKeyboardLayout = {
  label: "123",
  tooltip: "Numbers and operators",
  rows: [
    [key("7"), key("8"), key("9"), key("\\frac{#@}{#?}", "a/b"), key("\\coloneq", "≔", { class: "action" }), "[backspace]"],
    [key("4"), key("5"), key("6"), key("\\cdot", "×"), key("#@^{#?}", "xⁿ"), key("\\sqrt{#0}", "√")],
    [key("1"), key("2"), key("3"), key("-", "−"), key("\\left(#0\\right)", "( )"), key("#@_{#?}", "x₁")],
    [key("0"), key("."), key("=", "=", { class: "action" }), key("+"), "[left]", "[right]"],
  ],
};

const units: VirtualKeyboardLayout = {
  label: "units",
  tooltip: "Units",
  rows: [
    [unit("\\mathrm{V}", "V"), unit("\\mathrm{mV}", "mV"), unit("\\mathrm{A}", "A"), unit("\\mathrm{mA}", "mA"), unit("\\mu\\mathrm{A}", "μA"), unit("\\mathrm{W}", "W")],
    [unit("\\Omega", "Ω"), unit("\\mathrm{k}\\Omega", "kΩ"), unit("\\mathrm{M}\\Omega", "MΩ"), unit("\\mu\\mathrm{F}", "μF"), unit("\\mathrm{nF}", "nF"), unit("\\mathrm{pF}", "pF")],
    [unit("\\mathrm{Hz}", "Hz"), unit("\\mathrm{kHz}", "kHz"), unit("\\mathrm{MHz}", "MHz"), unit("\\mathrm{s}", "s"), unit("\\mathrm{ms}", "ms"), unit("\\mu\\mathrm{s}", "μs")],
    [unit("\\mathrm{H}", "H"), unit("\\mathrm{mH}", "mH"), unit("\\mu\\mathrm{H}", "μH"), key("\\pi", "π"), key("\\cdot", "×"), "[backspace]"],
  ],
};

const circuits: VirtualKeyboardLayout = {
  label: "j 𝓛",
  tooltip: "Complex numbers and Laplace transforms",
  rows: [
    [key("j", "j"), key("\\left|#0\\right|", "|z|"), key("\\arg\\left(#0\\right)", "arg"), key("\\operatorname{Re}\\left(#0\\right)", "Re"), key("\\operatorname{Im}\\left(#0\\right)", "Im"), "[backspace]"],
    [key("\\mathcal{L}\\left\\lbrace #0\\right\\rbrace", "𝓛{ }"), key("\\mathcal{L}^{-1}\\left\\lbrace #0\\right\\rbrace", "𝓛⁻¹{ }"), key("s"), key("t"), key("\\Phi\\left(#0\\right)", "Φ"), key("\\omega", "ω")],
    [key("e^{#0}", "eˣ"), key("\\frac{\\mathrm{d}}{\\mathrm{d}#0}", "d/dx"), key("\\int_{#0}^{#0}#0\\,\\mathrm{d}#0", "∫"), key("\\log\\left(#0\\right)", "log"), key("\\pi", "π"), key("\\cdot", "×")],
    [key("f"), key("\\left(#0\\right)", "( )"), key("\\coloneq", "≔", { class: "action" }), key("=", "=", { class: "action" }), "[left]", "[right]"],
  ],
};

export const KEYPAD_LAYOUTS = [numberPad, units, circuits, "alphabetic", "greek"] as const;
