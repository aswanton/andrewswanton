// On-screen keypads for touch devices: a calculator-style number pad with the worksheet's own
// operators (≔ to define, = to evaluate, fraction, power, root), then a tab of the units an
// electronics notebook uses most, then MathLive's letters and Greek.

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

export const KEYPAD_LAYOUTS = [numberPad, units, "alphabetic", "greek"] as const;
