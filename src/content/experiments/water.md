---
number: 1
title: A pond that generates itself
date: 2026-10-27
summary: >-
  A pond at eye level, built with three.js. Every page load grows a new one: the
  shape, the season, the light, the water and whoever lives there. The ripples come from
  real water-wave physics, so a thrown pebble, a paddling duck or the pond yacht (when
  there is one) all leave rings and wakes that spread the way they would outdoors.
status: live
tags: [three.js, simulation, procedural]
href: /projects/water/
cover: /images/water-cover.jpg
snag: >-
  Ripples don't bounce off the bank. Each ring is worked out as if the pond went on
  forever, so they fade into the shore instead of reflecting back.
---

## How it works

**Ripples that disperse.** A pebble doesn't make one ring. It makes a packet of rings,
because every wavelength travels at its own speed. Surface tension and gravity set that
speed through the dispersion relation ω² = (gk + σk³/ρ)·tanh(kh). Each impact is solved as
a Cauchy–Poisson problem: an initial crater, decomposed into wavelengths with a Hankel
transform, each one advanced in time, then summed back up. That gives the details you see
on a real pond. New rings appear in the middle, the spacing changes across the packet,
and a calm disc opens up at the centre because no ripple can travel slower than about
18 cm/s.

**A pebble, not a click.** Clicking throws a stone from where you're standing. When it lands
it punches a cavity and throws up a crown that breaks into droplets. The cavity then
collapses and fires a thin jet upward, which pinches off a drop from its tip. Each of
those, and every droplet that falls back, adds its own smaller rings. Then the stone sinks
and disappears into the murk.

**Wakes for free.** The boat and the duck shed a small disturbance every fraction of a
second. Overlapping rings from a moving source add up to the familiar V-shaped Kelvin wake,
so nothing draws the wake explicitly.

**Light at the surface.** How much the water reflects follows the Fresnel equations for
water (refractive index 1.333). It's a near mirror at grazing angles and almost clear
looking straight down. Light that goes in is absorbed per colour channel over the real
underwater path length (the Beer–Lambert law, using the depth buffer and Snell's law), so
the shallows show the silt bed and the middle goes dark olive. Wind ripples drift
downwind in gusts that leave glassy patches between them, and the sun glints off them.

**A place, not a diorama.** The first version was an island floating in a void, seen from
above. It now sits at eye level, with a meadow rolling out to a wooded horizon. The pond
yacht is lofted from hull sections, with a fin keel and lead bulb under the waterline. The
mallard upends when it dabbles.

## What it isn't

It's linear wave theory, not a full fluid solver, and the splash is choreographed from
high-speed footage rather than simulated. The shrub models and the HDR sky are CC0 assets
from Poly Haven ([credits](/assets/polyhaven/CC0-CREDITS.txt)). Everything else is
generated in the browser.
