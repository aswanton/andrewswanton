// Chunk building, run in a worker: terrain mesh data with biome colours, the water surface,
// plants, ground cover and the minimap. Returns plain typed arrays for the main thread.
import { clamp, hash2, lerp, smoothstep } from "./noise";
import { Biome, BIOME_COUNT, newSample, WaterKind, type Terrain } from "./terrain";
import { FLOWER_DENSITY, GRASS_COLOR, GRASS_DENSITY, INSTANCE_STRIDE, PLANTS } from "./species";

// Ground colours per biome, sRGB.
const GROUND: [number, number, number][] = [
  [0.62, 0.56, 0.42], // ocean floor sand
  [0.74, 0.68, 0.52], // beach
  [0.77, 0.61, 0.42], // desert
  [0.62, 0.56, 0.32], // savanna
  [0.34, 0.47, 0.18], // grassland
  [0.25, 0.33, 0.14], // forest floor
  [0.27, 0.31, 0.16], // wetland
  [0.27, 0.32, 0.19], // boreal
  [0.5, 0.5, 0.4], // tundra
  [0.47, 0.45, 0.42], // alpine scree
];
const ROCK: [number, number, number] = [0.44, 0.42, 0.39];
const SNOW: [number, number, number] = [0.84, 0.87, 0.9];
const MUD: [number, number, number] = [0.33, 0.27, 0.19];
const RIVERBED: [number, number, number] = [0.42, 0.38, 0.3];

function toLinear(c: number) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export interface ChunkRequest {
  cx: number;
  cz: number;
  size: number;
  segs: number;
  /** Which plants to place: those whose `rings` is at least this. -1 for none. */
  plantRing: number;
}

export interface ChunkResult {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  minY: number;
  maxY: number;
  water: null | {
    positions: Float32Array;
    depth: Float32Array;
    flow: Float32Array;
    indices: Uint32Array;
  };
  plants: (Float32Array | null)[];
}

export function createGenerator(terrain: Terrain) {
  const s = newSample();
  const probe = newSample();
  // Keep a little clearing where the viewer arrives.
  const spawn = terrain.findSpawn();

  function buildChunk(req: ChunkRequest): ChunkResult {
    const { cx, cz, size, segs } = req;
    const step = size / segs;
    const x0 = cx * size;
    const z0 = cz * size;
    const row = segs + 3; // one extra ring of samples for normals
    const heights = new Float32Array(row * row);
    for (let j = 0; j < row; j++) {
      for (let i = 0; i < row; i++) {
        heights[j * row + i] = terrain.sample(x0 + (i - 1) * step, z0 + (j - 1) * step, s).height;
      }
    }

    const vertsPerSide = segs + 1;
    const gridCount = vertsPerSide * vertsPerSide;
    const skirtCount = segs * 4;
    const total = gridCount + skirtCount;
    const positions = new Float32Array(total * 3);
    const normals = new Float32Array(total * 3);
    const colors = new Float32Array(total * 3);
    const waterLevel = new Float32Array(gridCount);
    const waterKinds = new Uint8Array(gridCount);
    const normalY = new Float32Array(gridCount);
    let minY = Infinity;
    let maxY = -Infinity;
    let anyWater = false;

    for (let j = 0; j < vertsPerSide; j++) {
      for (let i = 0; i < vertsPerSide; i++) {
        const x = x0 + i * step;
        const z = z0 + j * step;
        const h = heights[(j + 1) * row + (i + 1)];
        const hl = heights[(j + 1) * row + i];
        const hr = heights[(j + 1) * row + i + 2];
        const hd = heights[j * row + i + 1];
        const hu = heights[(j + 2) * row + i + 1];
        let nx = hl - hr;
        let ny = 2 * step;
        let nz = hd - hu;
        const len = Math.hypot(nx, ny, nz);
        nx /= len;
        ny /= len;
        nz /= len;
        const v = j * vertsPerSide + i;
        positions[v * 3] = x;
        positions[v * 3 + 1] = h;
        positions[v * 3 + 2] = z;
        normals[v * 3] = nx;
        normals[v * 3 + 1] = ny;
        normals[v * 3 + 2] = nz;
        normalY[v] = ny;
        minY = Math.min(minY, h);
        maxY = Math.max(maxY, h);

        terrain.sample(x, z, s);
        waterLevel[v] = s.water;
        waterKinds[v] = s.waterKind;
        if (s.water > h - 0.3) anyWater = true;
        groundColor(x, z, h, ny, colors, v * 3);
      }
    }

    // Skirts hang below every edge so neighbouring chunks at other resolutions never show cracks.
    const drop = Math.max(2, step * 1.5);
    let k = gridCount;
    for (const v of perimeter(segs)) {
      positions[k * 3] = positions[v * 3];
      positions[k * 3 + 1] = positions[v * 3 + 1] - drop;
      positions[k * 3 + 2] = positions[v * 3 + 2];
      normals.copyWithin(k * 3, v * 3, v * 3 + 3);
      colors.copyWithin(k * 3, v * 3, v * 3 + 3);
      k++;
    }
    minY -= drop;

    const water = anyWater ? buildWater(x0, z0, step, segs, positions, waterLevel, waterKinds) : null;
    const plants = req.plantRing >= 0 ? placePlants(x0, z0, size, step, segs, positions, normalY, req.plantRing) : [];
    if (water) maxY = Math.max(maxY, 2);
    return { positions, normals, colors, minY, maxY, water, plants };
  }

  const seaOut = { reef: 0, meadow: 0 };
  /** Where reefs (patch reefs and coral heads with sand channels between) and seagrass meadows lie. */
  function seaPattern(x: number, z: number) {
    seaOut.reef = smoothHash(x / 46, z / 46, 77) * 0.55 + smoothHash(x / 13, z / 13, 78) * 0.3 + smoothHash(x / 4.5, z / 4.5, 79) * 0.15;
    seaOut.meadow = smoothHash(x / 30, z / 30, 81) * 0.7 + smoothHash(x / 7, z / 7, 82) * 0.3;
    return seaOut;
  }

  function groundColor(x: number, z: number, h: number, ny: number, out: Float32Array, o: number) {
    const w = s.weights;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < BIOME_COUNT; i++) {
      if (w[i] < 0.002) continue;
      r += GROUND[i][0] * w[i];
      g += GROUND[i][1] * w[i];
      b += GROUND[i][2] * w[i];
    }
    // Patchy variation so open ground never looks flat-painted.
    const patch = smoothHash(x / 3, z / 3, 7) * 0.5 + smoothHash(x / 11, z / 11, 9) * 0.5;
    const vary = 0.86 + patch * 0.26;
    r *= vary;
    g *= vary * (0.97 + patch * 0.05);
    b *= vary;

    // Tundra: moss and lichen between snow patches.
    const tundra = w[Biome.Tundra] * smoothstep(-1, 0.3, h);
    if (tundra > 0.05) {
      const snowPatch = smoothstep(0.42, 0.6, smoothHash(x / 7, z / 7, 13) * 0.35 + smoothHash(x / 23, z / 23, 14) * 0.45 + smoothHash(x / 2.3, z / 2.3, 15) * 0.2);
      const t = tundra * snowPatch;
      r = lerp(r, SNOW[0], t);
      g = lerp(g, SNOW[1], t);
      b = lerp(b, SNOW[2], t);
    }

    // Bare rock on steep ground.
    const rock = smoothstep(0.84, 0.66, ny);
    r = lerp(r, ROCK[0], rock);
    g = lerp(g, ROCK[1], rock);
    b = lerp(b, ROCK[2], rock);

    // The ride's road verge: packed dusty gravel, then worn grass.
    if (s.road > 0.6) {
      // A narrow gravel shoulder (road > 0.75 is within about 5.5 m of the centreline).
      const verge = smoothstep(0.62, 0.92, s.road) * (0.7 + smoothHash(x / 1.3, z / 1.3, 17) * 0.3);
      r = lerp(r, 0.47, verge * 0.8);
      g = lerp(g, 0.43, verge * 0.8);
      b = lerp(b, 0.37, verge * 0.8);
    }

    // Snow where it is cold enough and flat enough to settle.
    const snow = smoothstep(0.13, 0.04, s.temperature) * smoothstep(0.6, 0.8, ny) * smoothstep(-1, 0.3, h);
    r = lerp(r, SNOW[0], snow);
    g = lerp(g, SNOW[1], snow);
    b = lerp(b, SNOW[2], snow);

    // Wet mud and gravel along rivers and ponds; sand and silt under water.
    if (s.water > -Infinity && s.waterKind !== WaterKind.Ocean) {
      const above = h - s.water;
      const bank = smoothstep(1.4, 0.1, above);
      const bed = smoothstep(0.1, -0.6, above);
      const sandy = w[Biome.Desert] + w[Biome.Beach] + w[Biome.Savanna] * 0.5;
      r = lerp(r, lerp(MUD[0], GROUND[Biome.Beach][0] * 0.8, sandy), bank * (1 - snow));
      g = lerp(g, lerp(MUD[1], GROUND[Biome.Beach][1] * 0.8, sandy), bank * (1 - snow));
      b = lerp(b, lerp(MUD[2], GROUND[Biome.Beach][2] * 0.8, sandy), bank * (1 - snow));
      r = lerp(r, RIVERBED[0], bed);
      g = lerp(g, RIVERBED[1], bed);
      b = lerp(b, RIVERBED[2], bed);
    } else if (s.waterKind === WaterKind.Ocean && h < -0.4) {
      // Sea floor: bright coral sand in the tropics, grey-brown silt and gravel in cold seas,
      // darker under reefs and seagrass.
      const warm = smoothstep(0.5, 0.66, s.temperature);
      const sea = seaPattern(x, z);
      const fine = smoothHash(x / 1.7, z / 1.7, 83);
      let sr = lerp(0.46, 0.86, warm);
      let sg = lerp(0.44, 0.81, warm);
      let sb = lerp(0.38, 0.68, warm);
      const rubble = smoothstep(0.45, 0.6, sea.reef) * (0.7 + fine * 0.3);
      sr = lerp(sr, lerp(0.4, 0.6, warm), rubble);
      sg = lerp(sg, lerp(0.4, 0.55, warm), rubble);
      sb = lerp(sb, lerp(0.34, 0.45, warm), rubble);
      const grassy = smoothstep(0.5, 0.35, sea.reef) * smoothstep(0.35, 0.6, sea.meadow) * smoothstep(-0.6, -1.5, h) * smoothstep(-10, -7, h) * smoothstep(0.34, 0.45, s.temperature);
      sr = lerp(sr, 0.36, grassy * 0.6);
      sg = lerp(sg, 0.4, grassy * 0.6);
      sb = lerp(sb, 0.26, grassy * 0.6);
      const k = smoothstep(-0.4, -2.2, h) * (1 - rock * 0.6);
      const vary = 0.9 + fine * 0.18;
      r = lerp(r, sr * vary, k);
      g = lerp(g, sg * vary, k);
      b = lerp(b, sb * vary, k);
    } else if (h < 1.2) {
      // Wet sand at the tide line.
      const wet = smoothstep(1.2, 0.2, h);
      r *= 1 - wet * 0.3;
      g *= 1 - wet * 0.28;
      b *= 1 - wet * 0.22;
    }

    out[o] = toLinear(clamp(r, 0, 1));
    out[o + 1] = toLinear(clamp(g, 0, 1));
    out[o + 2] = toLinear(clamp(b, 0, 1));
  }

  function buildWater(
    x0: number,
    z0: number,
    step: number,
    segs: number,
    ground: Float32Array,
    levels: Float32Array,
    kinds: Uint8Array,
  ) {
    const side = segs + 1;
    // Spread each water level one vertex into the dry bank, so the surface runs under the bank
    // instead of stopping short of it.
    const level = new Float32Array(levels);
    for (let pass = 0; pass < 2; pass++) {
      const source = new Float32Array(level);
      for (let j = 0; j < side; j++) {
        for (let i = 0; i < side; i++) {
          const v = j * side + i;
          if (source[v] > -Infinity) continue;
          let best = -Infinity;
          for (let dj = -1; dj <= 1; dj++) {
            for (let di = -1; di <= 1; di++) {
              const ii = i + di;
              const jj = j + dj;
              if (ii < 0 || jj < 0 || ii >= side || jj >= side) continue;
              best = Math.max(best, source[jj * side + ii]);
            }
          }
          level[v] = best;
        }
      }
    }

    const positions = new Float32Array(side * side * 3);
    const depth = new Float32Array(side * side);
    const flow = new Float32Array(side * side * 3);
    for (let j = 0; j < side; j++) {
      for (let i = 0; i < side; i++) {
        const v = j * side + i;
        const x = x0 + i * step;
        const z = z0 + j * step;
        const h = ground[v * 3 + 1];
        const surface = level[v] > -Infinity ? level[v] : h - 2;
        positions[v * 3] = x;
        positions[v * 3 + 1] = surface;
        positions[v * 3 + 2] = z;
        depth[v] = surface - h;
        // flow.xy: direction and speed of the current; flow.z: 1 for open sea (waves), 0 inland.
        if (kinds[v] === WaterKind.River) {
          const e = 4;
          const gx = terrain.riverLevel(x + e, z) - terrain.riverLevel(x - e, z);
          const gz = terrain.riverLevel(x, z + e) - terrain.riverLevel(x, z - e);
          const len = Math.hypot(gx, gz) || 1;
          const speed = clamp((len / (2 * e)) * 9, 0.3, 1.5);
          flow[v * 3] = (-gx / len) * speed;
          flow[v * 3 + 1] = (-gz / len) * speed;
        } else if (kinds[v] === WaterKind.Ocean || (kinds[v] === WaterKind.None && Math.abs(surface) < 0.01)) {
          flow[v * 3 + 2] = 1;
        }
      }
    }

    const indices: number[] = [];
    for (let j = 0; j < segs; j++) {
      for (let i = 0; i < segs; i++) {
        const a = j * side + i;
        const b = a + 1;
        const c = a + side;
        const d = c + 1;
        if (Math.max(depth[a], depth[b], depth[c], depth[d]) <= 0.01) continue;
        if (level[a] === -Infinity && level[b] === -Infinity && level[c] === -Infinity && level[d] === -Infinity) continue;
        indices.push(a, c, b, b, c, d);
      }
    }
    if (!indices.length) return null;
    return { positions, depth, flow, indices: new Uint32Array(indices) };
  }

  function placePlants(
    x0: number,
    z0: number,
    size: number,
    step: number,
    segs: number,
    ground: Float32Array,
    normalY: Float32Array,
    ring: number,
  ) {
    const side = segs + 1;
    const out: (Float32Array | null)[] = [];
    PLANTS.forEach((plant, id) => {
      if (plant.rings < ring) {
        out.push(null);
        return;
      }
      const cells = Math.round(size / plant.cell);
      const cell = size / cells;
      const list: number[] = [];
      const gx0 = Math.round(x0 / cell);
      const gz0 = Math.round(z0 / cell);
      for (let j = 0; j < cells; j++) {
        for (let i = 0; i < cells; i++) {
          const gx = gx0 + i;
          const gz = gz0 + j;
          const salt = terrain.seed + id * 7919;
          const roll = hash2(gx, gz, salt);
          // Quick reject before the (comparatively costly) terrain sample: no biome gives more than 0.75.
          if (roll > 0.75) continue;
          const x = (gx + 0.1 + hash2(gx, gz, salt + 1) * 0.8) * cell;
          const z = (gz + 0.1 + hash2(gx, gz, salt + 2) * 0.8) * cell;
          terrain.sample(x, z, probe);
          if (probe.road > 0.02) continue;
          let chance = 0;
          for (const key in plant.chance) {
            const biome = Number(key) as Biome;
            chance += (plant.chance[biome] ?? 0) * probe.weights[biome];
          }
          if (roll >= chance) continue;
          if (plant.minTemperature && probe.temperature < plant.minTemperature) continue;
          let y = probe.height;
          let scaleOverride = 0;
          if (plant.maxTemperature !== undefined && probe.temperature > plant.maxTemperature) continue;
          if (plant.place === "sea") {
            if (probe.waterKind !== WaterKind.Ocean) continue;
            const depth = probe.water - probe.height;
            const [d0, d1] = plant.depth ?? [1, 30];
            if (depth < d0 || depth > d1) continue;
            // Thin out gently towards the ends of the depth range.
            const edge = Math.min(depth - d0, d1 - depth) / Math.max(1, (d1 - d0) * 0.2);
            if (hash2(gx, gz, salt + 7) > Math.min(1, edge)) continue;
            const reef = seaPattern(x, z);
            const want = plant.cluster === "reef" ? smoothstep(0.42, 0.54, reef.reef)
              : plant.cluster === "sand" ? smoothstep(0.5, 0.35, reef.reef) * smoothstep(0.3, 0.55, reef.meadow)
              : plant.cluster === "kelp" ? smoothstep(0.35, 0.55, reef.reef + 0.15)
              : smoothstep(0.55, 0.75, reef.reef) + smoothstep(0.7, 0.85, reef.meadow) * 0.3;
            if (hash2(gx, gz, salt + 8) > want) continue;
            if (plant.reach && plant.height) scaleOverride = (depth * plant.reach) / plant.height * (0.85 + hash2(gx, gz, salt + 3) * 0.2);
          } else if (plant.place === "land") {
            if (probe.water > probe.height - 0.25) continue;
          } else if (plant.place === "shore") {
            if (probe.waterKind === WaterKind.None || probe.waterKind === WaterKind.Ocean) continue;
            const above = probe.height - probe.water;
            if (above < -0.5 || above > 0.35) continue;
          } else {
            if (probe.waterKind !== WaterKind.Pond && probe.waterKind !== WaterKind.River) continue;
            const depth = probe.water - probe.height;
            if (depth < 0.35 || depth > 2.4) continue;
            y = probe.water + 0.015;
          }
          // Slope from the nearest grid vertex's normal.
          const ii = clamp(Math.round((x - x0) / step), 0, segs);
          const jj = clamp(Math.round((z - z0) / step), 0, segs);
          if (normalY[jj * side + ii] < plant.minNormalY) continue;
          void ground;
          if (plant.place === "land" && Math.hypot(x - spawn.x, z - spawn.z) < (plant.castShadow ? 9 : 3)) continue;
          const scale = scaleOverride || lerp(plant.scale[0], plant.scale[1], hash2(gx, gz, salt + 3));
          const yaw = hash2(gx, gz, salt + 4) * Math.PI * 2;
          if (plant.place === "sea") {
            // Each colony its own colour: the model's colours are the species' range, the
            // instance picks a place in it (see the sea plant material).
            const v = 0.8 + hash2(gx, gz, salt + 6) * 0.4;
            if (plant.tint) list.push(x, y - 0.1, z, yaw, scale, plant.tint[0] * v, plant.tint[1] * v, plant.tint[2] * v);
            else list.push(x, y - 0.05, z, yaw, scale, v, hash2(gx, gz, salt + 9), hash2(gx, gz, salt + 5));
            continue;
          }
          const tint = 0.86 + hash2(gx, gz, salt + 5) * 0.26;
          const warm = hash2(gx, gz, salt + 6) * 0.12;
          list.push(x, y, z, yaw, scale, tint + warm, tint, tint - warm * 0.5);
        }
      }
      out.push(list.length ? new Float32Array(list) : null);
    });
    return out;
  }

  /** Grass tufts and flowers for one square cell near the viewer. */
  function buildGroundCover(x0: number, z0: number, size: number, density: number) {
    const grass: number[] = [];
    const flowers: number[][] = [[], [], []];
    const spacing = 1 / Math.sqrt(Math.max(0.05, density));
    const cells = Math.round(size / spacing);
    const cell = size / cells;
    const gx0 = Math.round(x0 / cell);
    const gz0 = Math.round(z0 / cell);
    const salt = terrain.seed + 31337;
    for (let j = 0; j < cells; j++) {
      for (let i = 0; i < cells; i++) {
        const gx = gx0 + i;
        const gz = gz0 + j;
        const x = (gx + hash2(gx, gz, salt) ) * cell;
        const z = (gz + hash2(gx, gz, salt + 1)) * cell;
        terrain.sample(x, z, probe);
        if (probe.water > probe.height - 0.08 || probe.road > 0.05) continue;
        const roll = hash2(gx, gz, salt + 2);
        let grassChance = 0;
        let flowerChance = 0;
        let r = 0;
        let g = 0;
        let b = 0;
        for (let k = 0; k < BIOME_COUNT; k++) {
          const w = probe.weights[k];
          grassChance += GRASS_DENSITY[k] * w;
          flowerChance += FLOWER_DENSITY[k] * w;
          r += GRASS_COLOR[k][0] * w;
          g += GRASS_COLOR[k][1] * w;
          b += GRASS_COLOR[k][2] * w;
        }
        // No grass on snow.
        const cold = smoothstep(0.13, 0.05, probe.temperature);
        grassChance *= 1 - cold;
        flowerChance *= 1 - cold;
        const scale = 0.7 + hash2(gx, gz, salt + 3) * 0.6;
        const yaw = hash2(gx, gz, salt + 4) * Math.PI * 2;
        if (roll < flowerChance / density) {
          const kind = Math.floor(hash2(gx, gz, salt + 5) * 3);
          flowers[kind].push(x, probe.height, z, yaw, scale, 1, 1, 1);
        } else if (roll < (grassChance + flowerChance) / density) {
          const v = 0.85 + hash2(gx, gz, salt + 6) * 0.3;
          // Taller, lusher grass where it's wet.
          const tall = 1 + probe.moisture * 0.4 + probe.weights[Biome.Savanna] * 0.5;
          grass.push(x, probe.height - 0.02, z, yaw, scale * tall, toLinear(r * v), toLinear(g * v), toLinear(b * v));
        }
      }
    }
    return [new Float32Array(grass), ...flowers.map((list) => new Float32Array(list))];
  }

  /** A top-down colour map around a point, for the minimap. */
  function buildMap(centerX: number, centerZ: number, res: number, metresPerPixel: number) {
    const data = new Uint8ClampedArray(res * res * 4);
    const heights = new Float32Array(res * res);
    for (let j = 0; j < res; j++) {
      for (let i = 0; i < res; i++) {
        const x = centerX + (i - res / 2) * metresPerPixel;
        const z = centerZ + (j - res / 2) * metresPerPixel;
        terrain.sample(x, z, s);
        heights[j * res + i] = s.height;
        let r = 0;
        let g = 0;
        let b = 0;
        for (let k = 0; k < BIOME_COUNT; k++) {
          r += GROUND[k][0] * s.weights[k];
          g += GROUND[k][1] * s.weights[k];
          b += GROUND[k][2] * s.weights[k];
        }
        const snow = smoothstep(0.13, 0.04, s.temperature);
        r = lerp(r, 0.95, snow);
        g = lerp(g, 0.96, snow);
        b = lerp(b, 0.98, snow);
        if (s.road > 0.25) {
          // The ride's road, drawn pale so it reads at a glance.
          r = lerp(r, 0.93, 0.85);
          g = lerp(g, 0.88, 0.85);
          b = lerp(b, 0.74, 0.85);
        }
        if (s.water > s.height) {
          const d = clamp((s.water - s.height) / 40, 0, 1);
          r = lerp(0.36, 0.1, d);
          g = lerp(0.6, 0.24, d);
          b = lerp(0.72, 0.42, d);
        }
        const o = (j * res + i) * 4;
        data[o] = r * 255;
        data[o + 1] = g * 255;
        data[o + 2] = b * 255;
        data[o + 3] = 255;
      }
    }
    // Hill shading, lit from the north-west.
    for (let j = 1; j < res - 1; j++) {
      for (let i = 1; i < res - 1; i++) {
        const v = j * res + i;
        const dx = heights[v + 1] - heights[v - 1];
        const dz = heights[v + res] - heights[v - res];
        const shade = clamp(1 - (dx + dz) / (metresPerPixel * 6), 0.6, 1.35);
        const o = v * 4;
        if (heights[v] < 0) continue;
        data[o] *= shade;
        data[o + 1] *= shade;
        data[o + 2] *= shade;
      }
    }
    return data;
  }

  return { buildChunk, buildGroundCover, buildMap };
}

/** Vertex order around a chunk's edge, for its skirt. */
export function perimeter(segs: number) {
  const side = segs + 1;
  const list: number[] = [];
  for (let i = 0; i < segs; i++) list.push(i); // top edge, left to right
  for (let j = 0; j < segs; j++) list.push(j * side + segs); // right edge, down
  for (let i = segs; i > 0; i--) list.push(segs * side + i); // bottom edge, right to left
  for (let j = segs; j > 0; j--) list.push(j * side); // left edge, up
  return list;
}

/** Triangle indices for a chunk grid plus its skirt (two-sided). */
export function chunkIndices(segs: number) {
  const side = segs + 1;
  const indices: number[] = [];
  for (let j = 0; j < segs; j++) {
    for (let i = 0; i < segs; i++) {
      const a = j * side + i;
      const b = a + 1;
      const c = a + side;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const ring = perimeter(segs);
  const base = side * side;
  for (let k = 0; k < ring.length; k++) {
    const top0 = ring[k];
    const top1 = ring[(k + 1) % ring.length];
    const low0 = base + k;
    const low1 = base + ((k + 1) % ring.length);
    indices.push(top0, low0, top1, top1, low0, low1);
    indices.push(top0, top1, low0, top1, low1, low0);
  }
  return new Uint32Array(indices);
}

export { INSTANCE_STRIDE };

/** Value noise: the hash on a grid, smoothly interpolated, so patches have soft natural edges. */
function smoothHash(x: number, z: number, seed: number) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  let fx = x - ix;
  let fz = z - iz;
  fx = fx * fx * (3 - 2 * fx);
  fz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return lerp(lerp(a, b, fx), lerp(c, d, fx), fz);
}
