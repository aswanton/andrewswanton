# andrewswanton.com

Personal notebook site. Astro, fully static, hosted on Cloudflare Pages (free tier).

## Run it

```sh
npm install
npx astro dev --background   # http://localhost:4321
npm run build                # outputs ./dist
```

## Adding an experiment

1. Add `src/content/experiments/<slug>.md` with the frontmatter defined in
   `src/content.config.ts` (`number`, `title`, `date`, `summary`, `status`, `tags`,
   optional `href`, `cover`, `snag`). The markdown body is the write-up.
2. It appears in the homepage log automatically, newest first.
3. If it has an interactive page, create `src/pages/projects/<slug>.astro`. Use
   `src/pages/projects/water.astro` as the template: it renders the write-up with
   `getEntry` + `render`.
4. Put a 16:10 cover image in `public/images/` (about 640px wide, JPEG).

## Layout

| Path | What |
| --- | --- |
| `src/layouts/Base.astro` | `<head>`, fonts, Open Graph tags |
| `src/styles/global.css` | Colour tokens (light and dark), type, prose |
| `src/lib/water/world.ts` | The pond scene. `lite: true` skips the large assets (homepage hero) |
| `src/lib/water/ripples.ts` | Dispersive ripples (Cauchy–Poisson, capillary-gravity waves) splatted into a height texture |
| `src/lib/water/surface.ts` | Water shading: Fresnel, planar reflection, depth-based refraction and absorption, sun glints |
| `src/lib/water/splash.ts` | Thrown pebble: crown, droplets, Worthington jet, sinking stone |
| `src/lib/water/models.ts` | Lofted pond yacht and mallard |
| `public/assets/polyhaven/` | CC0 models (meshopt + WebP compressed `.glb`) and HDR sky |

## Cloudflare Pages limits

Keep it static: no SSR adapter, no Pages Functions. The free tier allows 500 builds a
month, 20,000 files and 25 MiB per file. To shrink a new model:

```sh
npx @gltf-transform/cli optimize in.gltf out.glb --compress meshopt --texture-compress webp --texture-size 1024 --simplify false
```
