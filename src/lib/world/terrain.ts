// The world's shape: continents and ocean, hills, mountain ranges, desert dunes, river valleys
// and ponds, plus the climate (temperature, moisture) that picks each place's biome.
// Deterministic for a seed; shared by the chunk worker and the main thread.
import { clamp, fbm, hash2, ridged, simplex2, smin, smoothstep } from "./noise";
import { createRoadField, type RoadHit, type RouteData } from "../ride/route";

/** Flat, graded ground each side of a ride's road centreline, then a blend back to the land. */
const ROAD_FLAT = 5.5;
/** Banks widen with the depth of a cutting or embankment, up to the road's reach (40 m). */
const ROAD_BLEND_MIN = 12;
const ROAD_BLEND_MAX = 34;

export enum Biome {
  Ocean = 0,
  Beach = 1,
  Desert = 2,
  Savanna = 3,
  Grassland = 4,
  Forest = 5,
  Swamp = 6,
  Taiga = 7,
  Tundra = 8,
  Alpine = 9,
}
export const BIOME_COUNT = 10;
export const BIOME_NAMES = [
  "Ocean",
  "Beach",
  "Desert",
  "Savanna",
  "Grassland",
  "Temperate forest",
  "Wetland",
  "Boreal forest",
  "Tundra",
  "Alpine",
];

export enum WaterKind {
  None = 0,
  Ocean = 1,
  River = 2,
  Pond = 3,
}

export interface Sample {
  height: number;
  /** Water surface height here (sea level, river or pond), or -Infinity where there is none. */
  water: number;
  waterKind: WaterKind;
  biome: Biome;
  /** Normalised biome weights, for blending colours and plants across borders. */
  weights: Float32Array;
  /** 0 (polar) to 1 (hot), after altitude. */
  temperature: number;
  /** 0 (arid) to 1 (wet). */
  moisture: number;
  /** 1 on a ride's road and its verge, fading to 0 a few metres out (no plants there). */
  road: number;
}

interface Pond {
  x: number;
  z: number;
  radius: number;
  level: number;
  depth: number;
  phase1: number;
  phase2: number;
  wobble: number;
}

const POND_CELL = 240;

// Where each biome sits in (temperature, moisture).
const CLIMATE: [Biome, number, number][] = [
  [Biome.Desert, 0.86, 0.14],
  [Biome.Savanna, 0.78, 0.4],
  [Biome.Grassland, 0.54, 0.36],
  [Biome.Forest, 0.55, 0.68],
  [Biome.Swamp, 0.72, 0.9],
  [Biome.Taiga, 0.3, 0.6],
  [Biome.Tundra, 0.1, 0.36],
];

export interface Terrain {
  seed: number;
  /** Fills and returns `out` (or a shared sample) for the point. */
  sample(x: number, z: number, out?: Sample): Sample;
  height(x: number, z: number): number;
  /** Smooth river surface height, for flow direction. */
  riverLevel(x: number, z: number): number;
  /** A dry, gentle spot near the origin in a pleasant biome. */
  findSpawn(): { x: number; z: number };
}

export function newSample(): Sample {
  return {
    height: 0,
    water: -Infinity,
    waterKind: WaterKind.None,
    biome: Biome.Grassland,
    weights: new Float32Array(BIOME_COUNT),
    temperature: 0.5,
    moisture: 0.5,
    road: 0,
  };
}

export function createTerrain(seed: number, road?: RouteData | null): Terrain {
  const roadField = road ? createRoadField(road) : null;
  const roadHit: RoadHit = { dist: 0, offset: 0, y: 0 };
  const nWarpX = simplex2(seed + 1);
  const nWarpZ = simplex2(seed + 2);
  const nContinent = simplex2(seed + 3);
  const nHills = simplex2(seed + 4);
  const nRolling = simplex2(seed + 5);
  const nMountainMask = simplex2(seed + 6);
  const nRidge = simplex2(seed + 7);
  const nTemp = simplex2(seed + 8);
  const nMoist = simplex2(seed + 9);
  const nRiver = simplex2(seed + 10);
  const nDune = simplex2(seed + 11);
  const nRiverWarp = simplex2(seed + 12);

  const shared = newSample();
  const scratch = newSample();
  const pondProbe = newSample();
  const ponds = new Map<number, Pond | null>();

  // Everything except ponds; ponds need this to find their own water level.
  function landform(x: number, z: number, out: Sample, withRivers: boolean) {
    const warpX = x + 160 * nWarpX(x / 1100, z / 1100);
    const warpZ = z + 160 * nWarpZ(x / 1100 + 40, z / 1100 - 30);

    const c = fbm(nContinent, warpX * 0.00017, warpZ * 0.00017, 5) * 1.1 + 0.16;
    const land = smoothstep(-0.02, 0.12, c);
    const hillsLowN = fbm(nHills, warpX / 700, warpZ / 700, 2);
    const hillsN = hillsLowN * 0.8 + fbm(nHills, warpX / 175 + 50, warpZ / 175, 3) * 0.2;
    const hills = Math.pow(hillsN * 0.5 + 0.5, 1.6) * 48 * land;
    const hillsLow = Math.pow(hillsLowN * 0.5 + 0.5, 1.6) * 48 * land * 0.8;
    const rolling = fbm(nRolling, x / 150, z / 150, 3) * 3.2 * land;
    const mountainMask = smoothstep(0.12, 0.5, fbm(nMountainMask, x / 3200, z / 3200, 3)) * smoothstep(0.06, 0.32, c);
    const ridge = mountainMask > 0.001 ? ridged(nRidge, warpX / 1250, warpZ / 1250, 6) : 0;
    const mountains = (Math.pow(ridge, 2.1) * 560 + 24) * mountainMask;

    const coast = c * 70;
    let h = coast + hills + rolling + mountains;
    h -= smoothstep(0, 0.35, -c) * 60;

    // Climate. Temperature drops with altitude (about 6.5 °C per km in the real atmosphere,
    // exaggerated here so mountains wear snow).
    const temperatureRaw = clamp(fbm(nTemp, x / 4200, z / 4200, 3) * 1.0 + 0.52, 0, 1);
    const moisture = clamp(fbm(nMoist, x / 3200 + 20, z / 3200, 3) * 1.0 + 0.5 + (1 - land) * 0.15, 0, 1);
    const temperature = clamp(temperatureRaw - Math.max(0, h) / 650, 0, 1);

    const w = out.weights;
    w.fill(0);
    let total = 0;
    for (const [biome, ct, cm] of CLIMATE) {
      const dt = temperature - ct;
      const dm = moisture - cm;
      let weight = Math.exp(-(dt * dt + dm * dm) / (2 * 0.11 * 0.11));
      if (biome === Biome.Swamp) weight *= 1 - smoothstep(5, 20, h);
      w[biome] = weight;
      total += weight;
    }
    const alpine = smoothstep(150, 250, h) * 4;
    const beach = (1 - smoothstep(1.2, 3.4, h)) * (1 - smoothstep(0.07, 0.17, c)) * (1 - w[Biome.Swamp] / Math.max(total, 1e-6)) * 3;
    const ocean = smoothstep(-0.4, -2.5, h) * 6;
    w[Biome.Alpine] = alpine * Math.max(total, 0.2);
    w[Biome.Beach] = beach * Math.max(total, 0.2);
    w[Biome.Ocean] = ocean * Math.max(total, 0.2);
    total = 0;
    for (let i = 0; i < BIOME_COUNT; i++) total += w[i];
    let best = 0;
    let bestWeight = -1;
    for (let i = 0; i < BIOME_COUNT; i++) {
      w[i] /= total;
      if (w[i] > bestWeight) {
        bestWeight = w[i];
        best = i;
      }
    }

    // Wind-shaped dunes in the desert.
    const desert = w[Biome.Desert] * land;
    if (desert > 0.02) {
      const phase = (x * 0.8 + z * 0.35) / 42 + 3.2 * nDune(x / 380, z / 380);
      const dune = Math.pow(1 - Math.abs(Math.sin(phase)), 2.2) * 8 + nDune(x / 90, z / 90) * 1.5;
      h += dune * desert;
    }

    out.height = h;
    out.water = h < 0.6 ? 0 : -Infinity;
    out.waterKind = h < 0.6 ? WaterKind.Ocean : WaterKind.None;
    out.biome = best as Biome;
    out.temperature = temperature;
    out.moisture = moisture;

    // Rivers wind along the zero contour of a warped noise field, carving valleys down to
    // a water level that follows a smoothed version of the land and meets the sea at 0 m.
    if (!withRivers) return;
    const allowed = land * (1 - mountainMask) * (1 - w[Biome.Desert] * 0.8) * (1 - w[Biome.Tundra] * 0.5);
    if (allowed < 0.02) return;
    const rwx = x + 260 * nRiverWarp(x / 1300, z / 1300);
    const rwz = z + 260 * nRiverWarp(x / 1300 + 70, z / 1300 + 11);
    const r = Math.abs(fbm(nRiver, rwx / 2100, rwz / 2100, 3));
    const smoothLevel = coast + hillsLow - 2.2;
    const width = (0.0075 + 0.013 * (1 - smoothstep(2, 45, smoothLevel))) * allowed;
    const d = r / width;
    if (d > 30) return;
    const level = Math.max(0, Math.min(smoothLevel, h - 0.7));
    const depth = 1.1 + 1.6 * (1 - smoothstep(2, 40, smoothLevel));
    const valley = d < 1 ? level - depth * (1 - d * d) : level + (d - 1) * 1.6 + (d - 1) * (d - 1) * 0.55;
    out.height = smin(h, valley, 1.2);
    if (d < 1.25 && level > 0.05) {
      out.water = level;
      out.waterKind = WaterKind.River;
    }
  }

  function pondInCell(cx: number, cz: number): Pond | null {
    const key = cx * 100003 + cz;
    const cached = ponds.get(key);
    if (cached !== undefined) return cached;
    let pond: Pond | null = null;
    const roll = hash2(cx, cz, seed + 101);
    const px = (cx + 0.2 + hash2(cx, cz, seed + 102) * 0.6) * POND_CELL;
    const pz = (cz + 0.2 + hash2(cx, cz, seed + 103) * 0.6) * POND_CELL;
    landform(px, pz, pondProbe, true);
    const wet = pondProbe.weights[Biome.Swamp] + pondProbe.weights[Biome.Forest] * 0.4 + pondProbe.weights[Biome.Grassland] * 0.3 + pondProbe.weights[Biome.Taiga] * 0.5;
    const dry = pondProbe.weights[Biome.Desert] + pondProbe.weights[Biome.Alpine] + pondProbe.weights[Biome.Beach] + pondProbe.weights[Biome.Ocean];
    const chance = (0.22 + wet * 0.55) * (1 - dry);
    if (roll < chance && pondProbe.waterKind === WaterKind.None) {
      const swamp = pondProbe.weights[Biome.Swamp];
      const radius = 9 + hash2(cx, cz, seed + 104) * (18 + swamp * 26);
      let low = pondProbe.height;
      let high = pondProbe.height;
      for (let k = 0; k < 10; k++) {
        const angle = (k / 10) * Math.PI * 2;
        landform(px + Math.cos(angle) * radius * 1.3, pz + Math.sin(angle) * radius * 1.3, pondProbe, true);
        if (pondProbe.waterKind !== WaterKind.None) {
          low = -Infinity;
          break;
        }
        low = Math.min(low, pondProbe.height);
        high = Math.max(high, pondProbe.height);
      }
      const level = low - 0.35;
      if (level > 1.5 && high - low < radius * 0.55) {
        pond = {
          x: px,
          z: pz,
          radius,
          level,
          depth: 1.2 + hash2(cx, cz, seed + 105) * 2.2,
          phase1: hash2(cx, cz, seed + 106) * Math.PI * 2,
          phase2: hash2(cx, cz, seed + 107) * Math.PI * 2,
          wobble: 0.08 + hash2(cx, cz, seed + 108) * 0.14,
        };
      }
    }
    ponds.set(key, pond);
    return pond;
  }

  function sample(x: number, z: number, out: Sample = shared): Sample {
    landform(x, z, out, true);
    out.road = 0;
    const cx = Math.floor(x / POND_CELL);
    const cz = Math.floor(z / POND_CELL);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const pond = pondInCell(cx + i, cz + j);
        if (!pond) continue;
        const dx = x - pond.x;
        const dz = z - pond.z;
        const reach = pond.radius * 2.6;
        if (dx * dx + dz * dz > reach * reach) continue;
        const angle = Math.atan2(dz, dx);
        const shape = 1 + pond.wobble * Math.sin(angle * 2 + pond.phase1) + pond.wobble * 0.6 * Math.sin(angle * 3 + pond.phase2);
        const dist = Math.hypot(dx, dz) / (pond.radius * shape);
        const bowl = dist < 1
          ? pond.level - pond.depth * Math.pow(1 - dist * dist, 0.7)
          : pond.level + (dist - 1) * pond.radius * 0.16;
        out.height = smin(out.height, bowl, 0.6);
        if (dist < 1.12 && pond.level > out.water) {
          out.water = pond.level;
          out.waterKind = WaterKind.Pond;
        }
      }
    }
    // A ride's road: cut and fill the ground to the road's graded height, then blend back.
    if (roadField && roadField.query(x, z, roadHit)) {
      const side = Math.abs(roadHit.offset);
      const bed = roadHit.y - 0.18;
      const blend = Math.min(ROAD_BLEND_MAX, Math.max(ROAD_BLEND_MIN, Math.abs(out.height - bed) * 1.6));
      const t = smoothstep(ROAD_FLAT, ROAD_FLAT + blend, side);
      out.height = bed + (out.height - bed) * t;
      out.road = 1 - smoothstep(4.5, 9, side);
      if (out.water > -Infinity && out.height > out.water - 0.1 && side < ROAD_FLAT + 3) {
        out.water = -Infinity;
        out.waterKind = WaterKind.None;
      }
    }
    return out;
  }

  function riverLevel(x: number, z: number) {
    const warpX = x + 160 * nWarpX(x / 1100, z / 1100);
    const warpZ = z + 160 * nWarpZ(x / 1100 + 40, z / 1100 - 30);
    const c = fbm(nContinent, warpX * 0.00017, warpZ * 0.00017, 5) * 1.1 + 0.16;
    const land = smoothstep(-0.02, 0.12, c);
    const hillsLowN = fbm(nHills, warpX / 700, warpZ / 700, 2);
    return c * 70 + Math.pow(hillsLowN * 0.5 + 0.5, 1.6) * 48 * land * 0.8;
  }

  function findSpawn() {
    const probe = newSample();
    let best = { x: 0, z: 0, score: -Infinity };
    for (let ring = 0; ring < 60; ring++) {
      const radius = ring * 220;
      const steps = Math.max(1, ring * 6);
      for (let k = 0; k < steps; k++) {
        const angle = (k / steps) * Math.PI * 2 + ring;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        sample(x, z, probe);
        if (probe.waterKind !== WaterKind.None || probe.height < 3) continue;
        const slope = Math.abs(sample(x + 4, z, scratch).height - probe.height) + Math.abs(sample(x, z + 4, scratch).height - probe.height);
        const pleasant = probe.weights[Biome.Grassland] + probe.weights[Biome.Forest] * 0.8 + probe.weights[Biome.Savanna] * 0.5;
        const score = pleasant * 2 - slope * 0.3 - ring * 0.02;
        if (score > best.score) best = { x, z, score };
      }
      if (best.score > 1.5) break;
    }
    return { x: best.x, z: best.z };
  }

  return {
    seed,
    sample,
    height: (x, z) => sample(x, z).height,
    riverLevel,
    findSpawn,
  };
}
