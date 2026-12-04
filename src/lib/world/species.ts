// What grows where. Shared by the worker (placement) and the main thread (geometry).
import { Biome, BIOME_COUNT } from "./terrain";

export type Placement = "land" | "shore" | "water" | "sea";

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
  maxTemperature?: number;
  castShadow?: boolean;
  /** Sea plants: water depth range in metres. */
  depth?: [number, number];
  /** Sea plants: how they gather. Reef builders crowd onto reefs; seagrass fills the sand between. */
  cluster?: "reef" | "sand" | "kelp" | "rock";
  /** Grow tall enough to reach this fraction of the water depth (kelp); the model is `height` tall. */
  reach?: number;
  height?: number;
  /** Multiplies the instance colour, for species that share another's model. */
  tint?: [number, number, number];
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
  // ---------- The sea ----------
  // Warm, clear, shallow water: coral reefs. Branching coral crowds the sunlit shallows; brain
  // corals and other mounds a little deeper; flat table corals spread to catch the dimmer light
  // further down, and sea fans and sponges take over where it gets darker still.
  { name: "staghorn", cell: 1.8, chance: { [Biome.Ocean]: 0.75, [Biome.Beach]: 0.5 }, scale: [0.7, 1.4], place: "sea", minNormalY: 0.7, rings: 1, minTemperature: 0.56, depth: [1.2, 14], cluster: "reef" },
  { name: "braincoral", cell: 2.6, chance: { [Biome.Ocean]: 0.5, [Biome.Beach]: 0.3 }, scale: [0.5, 1.5], place: "sea", minNormalY: 0.6, rings: 1, minTemperature: 0.56, depth: [2, 24], cluster: "reef" },
  { name: "tablecoral", cell: 4.4, chance: { [Biome.Ocean]: 0.55, [Biome.Beach]: 0.3 }, scale: [0.6, 1.4], place: "sea", minNormalY: 0.75, rings: 1, minTemperature: 0.58, depth: [4, 26], cluster: "reef", castShadow: true },
  { name: "seafan", cell: 3, chance: { [Biome.Ocean]: 0.5, [Biome.Beach]: 0.2 }, scale: [0.6, 1.3], place: "sea", minNormalY: 0.4, rings: 1, minTemperature: 0.52, depth: [5, 34], cluster: "reef" },
  { name: "sponge", cell: 3.3, chance: { [Biome.Ocean]: 0.45, [Biome.Beach]: 0.15 }, scale: [0.6, 1.5], place: "sea", minNormalY: 0.5, rings: 1, minTemperature: 0.5, depth: [6, 40], cluster: "reef" },
  { name: "softcoral", cell: 2, chance: { [Biome.Ocean]: 0.45, [Biome.Beach]: 0.3 }, scale: [0.6, 1.3], place: "sea", minNormalY: 0.5, rings: 1, minTemperature: 0.56, depth: [2, 28], cluster: "reef" },
  { name: "reefrock", cell: 7, chance: { [Biome.Ocean]: 0.4, [Biome.Beach]: 0.25 }, scale: [0.45, 1.2], place: "sea", minNormalY: 0.4, rings: 1, depth: [0.8, 60], cluster: "rock", castShadow: true, tint: [0.62, 0.66, 0.6] },
  // Sheltered sand: seagrass meadows, in warm and temperate seas.
  { name: "seagrass", cell: 1.3, chance: { [Biome.Ocean]: 0.7, [Biome.Beach]: 0.75 }, scale: [0.7, 1.3], place: "sea", minNormalY: 0.85, rings: 1, minTemperature: 0.36, depth: [0.6, 9], cluster: "sand" },
  // Cool water: kelp forests, tall stipes from the rocks up towards the light.
  { name: "kelp", cell: 3.2, chance: { [Biome.Ocean]: 0.8, [Biome.Beach]: 0.6 }, scale: [0.85, 1.1], place: "sea", minNormalY: 0.55, rings: 1, maxTemperature: 0.52, minTemperature: 0.12, depth: [3, 22], cluster: "kelp", reach: 0.92, height: 12 },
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
