---
number: 1
title: A pond that generates itself
date: 2026-10-27
summary: >-
  A pond at eye level, built with three.js. Every page load grows a new one: the
  shoreline, reeds, lily pads and trees out to a hazy horizon. The water is a damped wave
  equation, so the duck, the fish, the sailboat you steer and every stone you drop all
  leave ripples.
status: live
tags: [three.js, simulation, procedural]
href: /projects/water/
cover: /images/water-cover.jpg
snag: >-
  The waves live on a tiling texture, so if you stare at the far shore long enough you
  can catch the pattern repeating.
---

## How it works

**Waves with momentum.** The water surface is a 128×128 height field driven by a damped
wave equation. Each splash pushes a crest out and pulls a matching trough in around it,
so the mean water level never drifts, no matter how many stones you throw.

**Things that make ripples.** The sailboat (arrow keys), the mallard and the fish all
sample the height field and push back into it. Their wakes are the same physics as the
stone you drop.

**A place, not a diorama.** The first version was an island floating in a void, seen from
above, with a big white ball in the middle. It now sits at eye level. The meadow rolls out
to a wooded horizon that fades into haze, and the bank is mud with reeds and cattails.
Thousands of instanced grass clumps sway in the vertex shader, so the wind slider moves
the whole field for a few draw calls.

**Light.** Moving wave normals bend highlights across the surface. On the full page, an
HDR sky from Poly Haven lights everything. The sun sits behind the pond so the water
picks up glints. The homepage version skips the downloaded models and sky and uses a
painted gradient instead.

## What it isn't

It's an approximation, not a fluid solver or a ray tracer. The shrub models and the HDR
sky are CC0 assets from Poly Haven ([credits](/assets/polyhaven/CC0-CREDITS.txt)).
Everything else is generated in the browser.
