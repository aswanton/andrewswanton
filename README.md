# andrewswanton.com — engineering notebook (experiment)

The home page (`/`) is the notebook's cover, listing experiments. Experiment 001
(`/experiment-001/`) is a Mathcad-style calculation pad in the browser. Click anywhere on the
graph paper and type maths the way it looks on paper; units are carried through every
operation and results come out in the simplest unit. Astro, fully static, hosted on
Cloudflare (free tier).

## Run it

```sh
npm install
npx astro dev --background   # http://localhost:4321
npm run build                # outputs ./dist
```

## Writing on the sheet

| Type | Gets you |
| --- | --- |
| `:` | define, `L ≔ 6 m` |
| `=` at the end | show the result |
| `/` `^` `_` `*` | fraction, power, subscript, multiply |
| `"` on empty paper | a text region |
| `f(x) ≔ …` | a function |
| `d/dx`, `int`, `sum`, `sqrt` | derivative, integral, sum, root |
| `j` (or `i`) | imaginary unit: `Z := R + 1/(j·ω·C)`; `|Z|`, `arg(Z)` (shown in degrees), `Re`, `Im`, `conj` |
| `laplace`, `ilaplace` | `F(s) := 𝓛{f(t)}` and `f(t) := 𝓛⁻¹{F(s)}`, numeric (quadrature forward, Talbot contour inverse); `Φ(t)` is the unit step |
| **Plot** button | an X–Y graph: y expression(s) left (commas for more traces), variable and limits below, optional log x |
| **Schematic** button | a drawing: R, C, L, diode, NPN, N/P-MOSFET, op-amp, source, VCC, ground; `R` rotates, `W` wires, `Ctrl/⌘ Z` undoes; wires through a part's pins connect (LTspice style); drag or double-click labels to move or edit |
| Drag a region | dashed guides when edges line up; snaps to the column/row spacing of its neighbours, and new regions follow that spacing |

Names are letter runs with an optional subscript (`M_1`, `I_x`, `θ_1`), so `EI` is one name
and multiplication is explicit (`E·I`), as in Mathcad. A name that isn't defined and is a unit
(`kN`, `mm`, `GPa`, `ft`, `psi`, …) is the unit. Click a result's unit to display it in
another (`kN*m`, `mm^4`, `kWh`).

## How it works

| Path | What |
| --- | --- |
| `src/pages/index.astro` | Cover page: introduction and the list of experiments |
| `src/pages/experiment-001.astro`, `src/styles/notebook.css` | The calculation notebook page and its styles |
| `src/lib/calc/parse.ts` | LaTeX from MathLive → expression tree (definitions, functions, d/dx, ∫, Σ) |
| `src/lib/calc/evaluate.ts` | Evaluates with units via mathjs (real or complex); numeric derivatives, Gauss–Legendre integrals and Laplace transforms |
| `src/lib/calc/units.ts` | Picks the simplest unit (fewest named/base units) and an engineering prefix |
| `src/lib/calc/sheet.ts` | Runs regions top to bottom, left to right |
| `src/lib/calc/plot.ts` | Samples plot traces with units and picks axis units |
| `src/lib/sheet/plot-view.ts` | Draws plots as SVG (linear or log x) |
| `src/lib/sheet/schematic.ts` | Schematic editor: symbols, placing, rotating, wiring, junction dots, wire hops, alignment guides |
| `src/lib/sheet/notebook.ts` | The graph-paper sheet: regions, crosshair, dragging, saving to localStorage |
| `src/lib/sheet/example.ts` | The worked electronics example (op-amp low-pass filter: H(s) with complex numbers, Bode plot, step response by inverse Laplace) |

Math editing is [MathLive](https://cortexjs.io/mathlive/) (MIT); arithmetic and units are
[mathjs](https://mathjs.org) (Apache 2.0).

## Cloudflare

Deployed as a Worker serving static assets (`wrangler.jsonc`). Keep it static: no SSR
adapter, no Functions. Free tier: 500 builds a month, 20,000 files, 25 MiB per file.
