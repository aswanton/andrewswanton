// What grows where. Shared by the worker (placement) and the main thread (geometry).
import { Biome, BIOME_COUNT } from "./terrain";

export type Placement = "land" | "shore" | "water";

export interface PlantSpecies {
  name: string;
  /** Jittered-grid spacing in metres: at most one plant per cell. */
  cell: number;
  /** Chance per cell in each biome; blended by the biome weights at the spot. */
  chance: Partial<Record<Biome, number>>;
  scale: [number, number];
  place: Placement;
  /** Smallest surface normal y (1 = flat) the plant will grow on. */
  minNormalY: number;
  /** Only within this many chunk rings of the viewer (small plants aren't worth drawing far away). */
  rings: number;
  minTemperature?: number;
  castShadow?: boolean;
}

export const PLANTS: PlantSpecies[] = [
  { name: "oak", cell: 9, chance: { [Biome.Forest]: 0.55, [Biome.Grassland]: 0.04, [Biome.Swamp]: 0.08 }, scale: [0.75, 1.3], place: "land", minNormalY: 0.82, rings: 6, castShadow: true },
  { name: "birch", cell: 9, chance: { [Biome.Forest]: 0.2, [Biome.Taiga]: 0.12, [Biome.Grassland]: 0.015 }, scale: [0.8, 1.25], place: "land", minNormalY: 0.82, rings: 6, castShadow: true },
  { name: "spruce", cell: 7, chance: { [Biome.Taiga]: 0.72, [Biome.Tundra]: 0.035, [Biome.Alpine]: 0.06, [Biome.Forest]: 0.05 }, scale: [0.65, 1.4], place: "land", minNormalY: 0.75, rings: 6, castShadow: true },
  { name: "pine", cell: 11, chance: { [Biome.Taiga]: 0.22, [Biome.Grassland]: 0.012, [Biome.Alpine]: 0.05, [Biome.Beach]: 0.02 }, scale: [0.8, 1.3], place: "land", minNormalY: 0.75, rings: 6, castShadow: true },
  { name: "acacia", cell: 22, chance: { [Biome.Savanna]: 0.32, [Biome.Desert]: 0.015 }, scale: [0.8, 1.25], place: "land", minNormalY: 0.85, rings: 6, castShadow: true },
  { name: "palm", cell: 13, chance: { [Biome.Beach]: 0.2, [Biome.Swamp]: 0.03, [Biome.Savanna]: 0.01 }, scale: [0.8, 1.2], place: "land", minNormalY: 0.85, rings: 6, minTemperature: 0.56, castShadow: true },
  { name: "cactus", cell: 15, chance: { [Biome.Desert]: 0.22, [Biome.Savanna]: 0.015 }, scale: [0.7, 1.3], place: "land", minNormalY: 0.85, rings: 5, castShadow: true },
  { name: "willow", cell: 13, chance: { [Biome.Swamp]: 0.35, [Biome.Grassland]: 0.008, [Biome.Forest]: 0.02 }, scale: [0.8, 1.2], place: "land", minNormalY: 0.85, rings: 6, castShadow: true },
  { name: "bush", cell: 6, chance: { [Biome.Forest]: 0.22, [Biome.Grassland]: 0.05, [Biome.Savanna]: 0.05, [Biome.Taiga]: 0.07, [Biome.Swamp]: 0.15, [Biome.Tundra]: 0.04, [Biome.Beach]: 0.025 }, scale: [0.6, 1.4], place: "land", minNormalY: 0.7, rings: 3 },
  { name: "rock", cell: 10, chance: { [Biome.Alpine]: 0.45, [Biome.Tundra]: 0.12, [Biome.Desert]: 0.05, [Biome.Grassland]: 0.02, [Biome.Forest]: 0.03, [Biome.Taiga]: 0.05, [Biome.Savanna]: 0.03, [Biome.Beach]: 0.04 }, scale: [0.4, 1.6], place: "land", minNormalY: 0.3, rings: 4 },
  { name: "boulder", cell: 34, chance: { [Biome.Alpine]: 0.35, [Biome.Tundra]: 0.12, [Biome.Grassland]: 0.04, [Biome.Forest]: 0.04, [Biome.Taiga]: 0.08, [Biome.Desert]: 0.08, [Biome.Savanna]: 0.05, [Biome.Beach]: 0.04 }, scale: [0.8, 2.2], place: "land", minNormalY: 0.5, rings: 6, castShadow: true },
  { name: "deadtree", cell: 24, chance: { [Biome.Swamp]: 0.22, [Biome.Desert]: 0.03, [Biome.Savanna]: 0.03, [Biome.Tundra]: 0.04, [Biome.Taiga]: 0.02 }, scale: [0.7, 1.2], place: "land", minNormalY: 0.8, rings: 6, castShadow: true },
  { name: "reeds", cell: 2.6, chance: { [Biome.Swamp]: 0.75, [Biome.Grassland]: 0.45, [Biome.Forest]: 0.4, [Biome.Taiga]: 0.3, [Biome.Savanna]: 0.3, [Biome.Tundra]: 0.1 }, scale: [0.7, 1.25], place: "shore", minNormalY: 0.6, rings: 2 },
  { name: "fern", cell: 4, chance: { [Biome.Forest]: 0.3, [Biome.Taiga]: 0.14, [Biome.Swamp]: 0.2 }, scale: [0.6, 1.3], place: "land", minNormalY: 0.75, rings: 2 },
  { name: "scrub", cell: 8, chance: { [Biome.Desert]: 0.16, [Biome.Savanna]: 0.14, [Biome.Tundra]: 0.1, [Biome.Alpine]: 0.06, [Biome.Beach]: 0.05 }, scale: [0.6, 1.3], place: "land", minNormalY: 0.7, rings: 3 },
  { name: "lily", cell: 3, chance: { [Biome.Swamp]: 0.55, [Biome.Grassland]: 0.25, [Biome.Forest]: 0.3, [Biome.Taiga]: 0.12, [Biome.Savanna]: 0.2 }, scale: [0.6, 1.4], place: "water", minNormalY: 0, rings: 2 },
];

/** Ground cover drawn near the viewer only: grass tufts and three colours of wildflower. */
export const GROUND_COVER = ["grass", "flowerYellow", "flowerWhite", "flowerViolet"] as const;

/** Grass tufts per square metre by biome. */
export const GRASS_DENSITY = new Float32Array(BIOME_COUNT);
GRASS_DENSITY[Biome.Grassland] = 1.1;
GRASS_DENSITY[Biome.Savanna] = 0.95;
GRASS_DENSITY[Biome.Forest] = 0.3;
GRASS_DENSITY[Biome.Swamp] = 0.8;
GRASS_DENSITY[Biome.Taiga] = 0.22;
GRASS_DENSITY[Biome.Tundra] = 0.3;
GRASS_DENSITY[Biome.Beach] = 0.07;
GRASS_DENSITY[Biome.Alpine] = 0.18;
GRASS_DENSITY[Biome.Desert] = 0.015;

export const FLOWER_DENSITY = new Float32Array(BIOME_COUNT);
FLOWER_DENSITY[Biome.Grassland] = 0.12;
FLOWER_DENSITY[Biome.Forest] = 0.02;
FLOWER_DENSITY[Biome.Savanna] = 0.015;
FLOWER_DENSITY[Biome.Tundra] = 0.05;
FLOWER_DENSITY[Biome.Alpine] = 0.04;
FLOWER_DENSITY[Biome.Swamp] = 0.03;

/** Grass colour per biome (sRGB). */
export const GRASS_COLOR: [number, number, number][] = [
  [0.45, 0.55, 0.3], // ocean (unused)
  [0.66, 0.64, 0.42], // beach dune grass
  [0.7, 0.62, 0.38], // desert
  [0.78, 0.66, 0.36], // savanna, dry and golden
  [0.46, 0.6, 0.22], // grassland
  [0.36, 0.48, 0.2], // forest
  [0.42, 0.5, 0.24], // wetland
  [0.42, 0.48, 0.28], // boreal
  [0.56, 0.55, 0.36], // tundra
  [0.48, 0.54, 0.32], // alpine
];

export const CHUNK_SIZE = 128;
export const GRASS_CELL = 32;
/** Floats per plant instance: x, y, z, yaw, scale, r, g, b. */
export const INSTANCE_STRIDE = 8;
