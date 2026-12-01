// Everything that makes one visit's pond different from the next, rolled once per page load:
// the basin's shape, the season, the light, the water itself, how overgrown the banks are and
// who lives there.

import * as THREE from "three";

export type Season = "spring" | "summer" | "late summer" | "autumn";
export type Weather = "golden hour" | "afternoon" | "midday" | "overcast";
export type PondKind = "round" | "long" | "kidney" | "lobed" | "irregular";

export interface WorldRecipe {
  pond: {
    kind: PondKind;
    width: number;
    depth: number;
    floor: number;
    harmonics: Array<{ n: number; amplitude: number; phase: number }>;
  };
  season: Season;
  weather: Weather;
  light: {
    /** Unit vector toward the sun. */
    sunDirection: THREE.Vector3;
    sunColor: number;
    sunIntensity: number;
    skyColor: number;
    groundColor: number;
    hemisphereIntensity: number;
    fogColor: number;
    fogNear: number;
    fogFar: number;
    exposure: number;
    /** Whether the downloaded clear-sky HDR suits this weather. */
    useSkyHdr: boolean;
    sky: { zenith: string; horizon: string; glow: string; ground: string };
  };
  /** Camera's starting direction around the pond (radians). */
  viewAngle: number;
  water: {
    name: string;
    absorption: [number, number, number];
    scatter: [number, number, number];
  };
  flora: {
    woodland: number;
    conifers: number;
    crownGreens: number[];
    leafHue: [number, number];
    grassHue: [number, number];
    grassLightness: [number, number];
    flowers: number;
    petals: number[];
    reeds: number;
    cattails: number;
    lilies: number;
    lilyFlowers: number;
    lilyHue: [number, number];
    shoreTrees: number;
    shoreBushes: number;
  };
  fauna: {
    boat: boolean;
    drakes: number;
    hens: number;
    ducklings: number;
    swans: number;
    heron: boolean;
    dragonflies: number;
    fish: number;
  };
  wind: number;
}

const weighted = <T>(items: Array<[T, number]>) => {
  const total = items.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = Math.random() * total;
  for (const [item, weight] of items) {
    roll -= weight;
    if (roll <= 0) return item;
  }
  return items[items.length - 1][0];
};
const rand = THREE.MathUtils.randFloat;
const randInt = THREE.MathUtils.randInt;

function pondShape(kind: PondKind) {
  const harmonics: WorldRecipe["pond"]["harmonics"] = [];
  const phase = () => Math.random() * Math.PI * 2;
  let width: number;
  let depth: number;
  switch (kind) {
    case "round":
      width = rand(13, 18);
      depth = width * rand(0.85, 1.05);
      harmonics.push({ n: 2, amplitude: rand(0.02, 0.06), phase: phase() });
      harmonics.push({ n: 3, amplitude: rand(0.02, 0.05), phase: phase() });
      harmonics.push({ n: 5, amplitude: rand(0.01, 0.025), phase: phase() });
      break;
    case "long":
      width = rand(22, 28);
      depth = rand(9, 12.5);
      harmonics.push({ n: 2, amplitude: rand(0.04, 0.1), phase: phase() });
      harmonics.push({ n: 3, amplitude: rand(0.05, 0.11), phase: phase() });
      harmonics.push({ n: 4, amplitude: rand(0.02, 0.05), phase: phase() });
      break;
    case "kidney":
      width = rand(17, 23);
      depth = rand(12, 16);
      // A strong first harmonic shifts the bulk to one side; the second pinches the other.
      harmonics.push({ n: 1, amplitude: rand(0.12, 0.2), phase: phase() });
      harmonics.push({ n: 2, amplitude: rand(0.18, 0.26), phase: phase() });
      harmonics.push({ n: 3, amplitude: rand(0.03, 0.06), phase: phase() });
      break;
    case "lobed":
      width = rand(15, 21);
      depth = rand(13, 18);
      harmonics.push({ n: randInt(3, 4), amplitude: rand(0.13, 0.2), phase: phase() });
      harmonics.push({ n: 2, amplitude: rand(0.04, 0.09), phase: phase() });
      harmonics.push({ n: 6, amplitude: rand(0.015, 0.035), phase: phase() });
      break;
    default:
      width = rand(14, 24);
      depth = rand(11, 18);
      for (let n = 1; n <= 7; n++) {
        harmonics.push({ n, amplitude: (rand(0.05, 0.16) / n ** 0.9) * (n === 1 ? 0.6 : 1), phase: phase() });
      }
  }

  // Keep the shoreline from folding in on itself or pinching shut.
  const factor = (angle: number) =>
    1 + harmonics.reduce((sum, h) => sum + Math.sin(angle * h.n + h.phase) * h.amplitude, 0);
  let min = Infinity;
  for (let i = 0; i < 720; i++) min = Math.min(min, factor((i / 720) * Math.PI * 2));
  if (min < 0.6) {
    const scale = 0.4 / (1 - min);
    for (const h of harmonics) h.amplitude *= scale;
  }
  return { width, depth, harmonics };
}

const SEASONS: Record<Season, Omit<WorldRecipe["flora"], "woodland" | "conifers" | "reeds" | "lilies" | "shoreTrees" | "shoreBushes">> = {
  spring: {
    crownGreens: [0x6f9a3c, 0x81a845, 0x5d8a35, 0x93b553, 0x4f7a32],
    leafHue: [80, 105],
    grassHue: [0.2, 0.27],
    grassLightness: [0.6, 0.88],
    flowers: 1.6,
    petals: [0xf6e04a, 0xf7f4ea, 0xf3d63c, 0xffffff, 0xe7d8f2],
    cattails: 0.25,
    lilyFlowers: 0.03,
    lilyHue: [0.22, 0.28],
  },
  summer: {
    crownGreens: [0x3f5a2e, 0x4e6a34, 0x5d7038, 0x354d2c, 0x6b7a3e],
    leafHue: [78, 108],
    grassHue: [0.17, 0.25],
    grassLightness: [0.55, 0.85],
    flowers: 1,
    petals: [0xf4f1e6, 0xf1d35a, 0xb59ad6, 0xf2f2f2, 0xe6c34a],
    cattails: 0.45,
    lilyFlowers: 0.16,
    lilyHue: [0.2, 0.27],
  },
  "late summer": {
    crownGreens: [0x3b4f2a, 0x4a5a2c, 0x55602f, 0x36472a, 0x6a6a34],
    leafHue: [62, 92],
    grassHue: [0.11, 0.17],
    grassLightness: [0.55, 0.8],
    flowers: 0.5,
    petals: [0x9b7fc4, 0xf2efe4, 0xc2a3d9, 0xe8c34e],
    cattails: 0.6,
    lilyFlowers: 0.22,
    lilyHue: [0.18, 0.24],
  },
  autumn: {
    crownGreens: [0xb2622a, 0xc98a2f, 0x9c3a20, 0xd4a43a, 0x6b6a35, 0x8a4a22, 0x5a6a30],
    leafHue: [18, 58],
    grassHue: [0.1, 0.16],
    grassLightness: [0.45, 0.72],
    flowers: 0,
    petals: [0xe8e3d4],
    cattails: 0.7,
    lilyFlowers: 0,
    lilyHue: [0.1, 0.17],
  },
};

const WATERS: Array<[WorldRecipe["water"], number]> = [
  [{ name: "murky green", absorption: [2.1, 1.05, 1.6], scatter: [0.022, 0.045, 0.03] }, 3],
  [{ name: "clear", absorption: [1.1, 0.42, 0.36], scatter: [0.012, 0.03, 0.032] }, 2],
  [{ name: "peaty brown", absorption: [1.3, 2.0, 3.4], scatter: [0.045, 0.028, 0.012] }, 2],
  [{ name: "algal", absorption: [2.6, 0.95, 2.3], scatter: [0.02, 0.065, 0.026] }, 1.5],
];

export function createRecipe(): WorldRecipe {
  const kind = weighted<PondKind>([["round", 1], ["long", 1.2], ["kidney", 1.2], ["lobed", 1], ["irregular", 1.4]]);
  const shape = pondShape(kind);
  const season = weighted<Season>([["spring", 1], ["summer", 1.3], ["late summer", 1], ["autumn", 1.1]]);
  const weather = weighted<Weather>([["golden hour", 1], ["afternoon", 1.4], ["midday", 1], ["overcast", 0.8]]);

  const viewAngle = Math.random() * Math.PI * 2;
  // Sun roughly across the pond from the viewer (for glints), but swinging well to either side.
  const sunAzimuth = viewAngle + Math.PI + rand(-1.9, 1.9);
  const elevation = {
    "golden hour": rand(0.1, 0.22),
    afternoon: rand(0.35, 0.55),
    midday: rand(0.7, 1.0),
    overcast: rand(0.5, 0.9),
  }[weather];
  const sunDirection = new THREE.Vector3(
    Math.cos(sunAzimuth) * Math.cos(elevation),
    Math.sin(elevation),
    Math.sin(sunAzimuth) * Math.cos(elevation),
  );

  const light: WorldRecipe["light"] = {
    "golden hour": {
      sunDirection,
      sunColor: 0xffbf7a,
      sunIntensity: 2.6,
      skyColor: 0xd9cbb4,
      groundColor: 0x4b3f2b,
      hemisphereIntensity: 0.9,
      fogColor: 0xd9c5a4,
      fogNear: 0.9,
      fogFar: 5.5,
      exposure: 1.05,
      useSkyHdr: false,
      sky: { zenith: "#5d7590", horizon: "#e9c99a", glow: "rgba(255, 214, 150, 0.95)", ground: "#3b4030" },
    },
    afternoon: {
      sunDirection,
      sunColor: 0xffe0b5,
      sunIntensity: 3.1,
      skyColor: 0xcfe0ec,
      groundColor: 0x4b4a33,
      hemisphereIntensity: 1.15,
      fogColor: 0xc2ccca,
      fogNear: 1.1,
      fogFar: 7,
      exposure: 1.12,
      useSkyHdr: true,
      sky: { zenith: "#607f99", horizon: "#e6d9bb", glow: "rgba(255, 242, 210, 0.9)", ground: "#344b3b" },
    },
    midday: {
      sunDirection,
      sunColor: 0xfff3e2,
      sunIntensity: 3.4,
      skyColor: 0xc9dcf0,
      groundColor: 0x55553a,
      hemisphereIntensity: 1.2,
      fogColor: 0xc8d6de,
      fogNear: 1.3,
      fogFar: 8,
      exposure: 1.08,
      useSkyHdr: true,
      sky: { zenith: "#4f7fb0", horizon: "#d6e2e8", glow: "rgba(255, 252, 240, 0.9)", ground: "#3a4d3a" },
    },
    overcast: {
      sunDirection,
      sunColor: 0xe6eaee,
      sunIntensity: 0.75,
      skyColor: 0xd5dadd,
      groundColor: 0x4c4d42,
      hemisphereIntensity: 2.1,
      fogColor: 0xb9bfc0,
      fogNear: 0.7,
      fogFar: 4.2,
      exposure: 1.18,
      useSkyHdr: false,
      sky: { zenith: "#9aa3aa", horizon: "#d3d7d6", glow: "rgba(235, 238, 240, 0.35)", ground: "#454b42" },
    },
  }[weather];

  const seasonal = SEASONS[season];
  const flora: WorldRecipe["flora"] = {
    ...seasonal,
    woodland: rand(0.45, 1.35),
    conifers: weighted<number>([[rand(0, 0.12), 1], [rand(0.2, 0.45), 2], [rand(0.55, 0.85), 1]]),
    flowers: seasonal.flowers * rand(0.3, 1.5),
    reeds: weighted<number>([[rand(0.15, 0.4), 1], [rand(0.6, 1.1), 2], [rand(1.3, 2), 1]]),
    lilies: weighted<number>([[0, 0.8], [rand(0.3, 0.7), 1.5], [rand(0.9, 1.4), 1.5], [rand(1.8, 2.6), 0.8]]),
    shoreTrees: rand(0.3, 1.5),
    shoreBushes: rand(0.4, 1.4),
  };

  const family = Math.random() < 0.3;
  const fauna: WorldRecipe["fauna"] = {
    boat: Math.random() < 0.55,
    drakes: weighted<number>([[0, 1], [1, 2.5], [2, 1.5], [3, 0.6]]),
    hens: family ? 1 : weighted<number>([[0, 1.5], [1, 1.5], [2, 0.6]]),
    ducklings: family && season !== "autumn" ? randInt(3, 7) : 0,
    swans: weighted<number>([[0, 3], [1, 0.8], [2, 0.8]]),
    heron: Math.random() < 0.35,
    dragonflies: season === "autumn" || weather === "overcast" ? randInt(0, 1) : randInt(0, 6),
    fish: randInt(3, 13),
  };
  // A pond with nobody on it feels broken; make sure something swims.
  if (!fauna.boat && fauna.drakes + fauna.hens + fauna.swans === 0) fauna.drakes = 1;

  const wind = weather === "overcast" ? rand(0.35, 0.75) : weather === "golden hour" ? rand(0.05, 0.3) : rand(0.15, 0.6);

  return {
    pond: { kind, ...shape, floor: -rand(2.6, 4.3) },
    season,
    weather,
    light,
    viewAngle,
    water: weighted(WATERS),
    flora,
    fauna,
    wind,
  };
}

/** Short, human description of what this visit rolled. */
export function describeRecipe(recipe: WorldRecipe) {
  const parts = [`${recipe.season}`, recipe.weather, `a ${recipe.pond.kind} pond of ${recipe.water.name} water`];
  return parts.join(", ");
}
