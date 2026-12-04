// Wildlife: herds that graze, wander and bolt when you get close; birds overhead; fish,
// ducks, herons, dolphins and whales in the water; butterflies, dragonflies and fireflies.
// Bodies are smooth skinned meshes (see bestiary.ts), built once per species and cloned.
import * as THREE from "three";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { Biome, newSample, WaterKind, type Terrain } from "./terrain";
import { mulberry32 } from "./noise";
import { BODIES } from "./bestiary";
import { butterfly, dragonfly as createDragonfly, smooth, type Anim, type Insect, type Template } from "./creatures";
import { BUTTERFLIES, butterflyTexture, dragonflyTexture } from "./textures";

type Habitat = "land" | "shore" | "pond" | "sea" | "air";

interface Body {
  root: THREE.SkinnedMesh;
  animate: (a: Anim) => void;
  /** Half the body's length, for following the slope of the ground. */
  half: number;
}

interface Kind {
  /** Key into BODIES (filled in below). */
  key?: string;
  name: string;
  habitat: Habitat;
  herd: [number, number];
  walk: number;
  run: number;
  /** Distance at which they notice you and run. 0 = never. */
  shy: number;
  gait: "walk" | "hop" | "fly" | "soar" | "swim" | "leap" | "paddle" | "wade" | "cruise";
  stride: number;
  /** Height above ground (air) or below the surface (swimmers). */
  altitude?: [number, number];
  /** Wading birds: height of the body above their feet. */
  stand?: number;
  /** Sea creatures: the water temperatures (0–1) they live in. */
  temperature?: [number, number];
  /** Least water depth they swim in. */
  minDepth?: number;
}

interface Member {
  body: Body;
  pos: THREE.Vector3;
  heading: number;
  speed: number;
  phase: number;
  offset: THREE.Vector2;
  bob: number;
  graze: number;
  scale: number;
  /** Wading birds that have taken off: height above the water. */
  lift: number;
}

interface Herd {
  kind: Kind;
  members: Member[];
  target: THREE.Vector2;
  center: THREE.Vector2;
  state: "idle" | "graze" | "walk" | "flee";
  timer: number;
  altitude: number;
  circle: number;
}

const templates = new Map<string, { template: Template; half: number }>();

function makeBody(name: string, variant: number): Body {
  const builder = BODIES[name];
  const v = Math.min(builder.variants - 1, Math.floor(variant * builder.variants));
  const key = `${name}|${v}`;
  let entry = templates.get(key);
  if (!entry) {
    const template = builder.make(v);
    template.mesh.geometry.computeBoundingBox();
    const box = template.mesh.geometry.boundingBox!;
    entry = { template, half: (box.max.z - box.min.z) * 0.32 };
    templates.set(key, entry);
  }
  const root = cloneSkinned(entry.template.mesh) as THREE.SkinnedMesh;
  root.customDepthMaterial = entry.template.mesh.customDepthMaterial;
  return { root, animate: entry.template.rig(root.skeleton.bones), half: entry.half };
}

function disposeBody(body: Body) {
  body.root.removeFromParent();
  body.root.skeleton.dispose();
}

// ---------- Species ----------

const KINDS: Record<string, Kind> = {
  deer: { name: "deer", habitat: "land", herd: [2, 5], walk: 1.3, run: 11, shy: 28, gait: "walk", stride: 1.4 },
  moose: { name: "moose", habitat: "land", herd: [1, 2], walk: 1.1, run: 8, shy: 22, gait: "walk", stride: 2.2 },
  caribou: { name: "caribou", habitat: "land", herd: [4, 9], walk: 1.4, run: 10, shy: 30, gait: "walk", stride: 1.6 },
  horse: { name: "wild horse", habitat: "land", herd: [3, 7], walk: 1.5, run: 13, shy: 32, gait: "walk", stride: 1.8 },
  wolf: { name: "wolf", habitat: "land", herd: [3, 6], walk: 1.6, run: 12, shy: 14, gait: "walk", stride: 1.1 },
  fox: { name: "red fox", habitat: "land", herd: [1, 2], walk: 1.5, run: 11, shy: 20, gait: "walk", stride: 0.8 },
  bear: { name: "bear", habitat: "land", herd: [1, 1], walk: 1.0, run: 9, shy: 10, gait: "walk", stride: 1.0 },
  goat: { name: "mountain goat", habitat: "land", herd: [2, 5], walk: 1.0, run: 7, shy: 24, gait: "walk", stride: 1.0 },
  antelope: { name: "impala", habitat: "land", herd: [4, 10], walk: 1.4, run: 15, shy: 34, gait: "walk", stride: 1.3 },
  zebra: { name: "zebra", habitat: "land", herd: [4, 9], walk: 1.4, run: 12, shy: 30, gait: "walk", stride: 1.6 },
  giraffe: { name: "giraffe", habitat: "land", herd: [1, 4], walk: 1.1, run: 9, shy: 26, gait: "walk", stride: 2.4 },
  elephant: { name: "elephant", habitat: "land", herd: [2, 6], walk: 1.0, run: 5, shy: 16, gait: "walk", stride: 2.4 },
  camel: { name: "camel", habitat: "land", herd: [1, 4], walk: 1.2, run: 8, shy: 18, gait: "walk", stride: 2.0 },
  rabbit: { name: "rabbit", habitat: "land", herd: [1, 3], walk: 0.8, run: 9, shy: 12, gait: "hop", stride: 0.6 },
  snowhare: { name: "snowshoe hare", habitat: "land", herd: [1, 2], walk: 0.8, run: 10, shy: 12, gait: "hop", stride: 0.6 },
  songbird: { name: "songbirds", habitat: "air", herd: [6, 14], walk: 7, run: 11, shy: 0, gait: "fly", stride: 0, altitude: [6, 22] },
  hawk: { name: "red-tailed hawk", habitat: "air", herd: [1, 2], walk: 9, run: 12, shy: 0, gait: "soar", stride: 0, altitude: [45, 90] },
  vulture: { name: "vultures", habitat: "air", herd: [2, 5], walk: 8, run: 10, shy: 0, gait: "soar", stride: 0, altitude: [60, 120] },
  gull: { name: "gulls", habitat: "air", herd: [3, 7], walk: 7, run: 10, shy: 0, gait: "soar", stride: 0, altitude: [8, 26] },
  duck: { name: "mallards", habitat: "pond", herd: [2, 6], walk: 0.5, run: 2.2, shy: 9, gait: "paddle", stride: 0 },
  heron: { name: "grey heron", habitat: "shore", herd: [1, 1], walk: 0.4, run: 6, shy: 18, gait: "wade", stride: 0.5, stand: 0.64 },
  fish: { name: "trout", habitat: "pond", herd: [5, 12], walk: 0.8, run: 3, shy: 5, gait: "swim", stride: 0, altitude: [0.25, 1.1] },
  dolphin: { name: "dolphins", habitat: "sea", herd: [3, 6], walk: 6, run: 8, shy: 0, gait: "leap", stride: 0 },
  whale: { name: "humpback whale", habitat: "sea", herd: [1, 2], walk: 1.6, run: 3, shy: 0, gait: "cruise", stride: 0, altitude: [5, 14], minDepth: 18 },
  // Grey reef sharks patrol reef edges in warm water; whale sharks, the largest fish, cruise
  // slowly just under the surface filtering plankton.
  shark: { name: "grey reef shark", habitat: "sea", herd: [1, 3], walk: 1.1, run: 4, shy: 0, gait: "cruise", stride: 0, altitude: [3, 12], temperature: [0.5, 1], minDepth: 5 },
  whaleshark: { name: "whale shark", habitat: "sea", herd: [1, 1], walk: 1.0, run: 1.5, shy: 0, gait: "cruise", stride: 0, altitude: [2, 6], temperature: [0.58, 1], minDepth: 9 },
};

for (const [key, kind] of Object.entries(KINDS)) kind.key = key;

// Who lives where: [kind, weight].
const RESIDENTS: Partial<Record<Biome, [string, number][]>> = {
  [Biome.Grassland]: [["horse", 3], ["deer", 2], ["rabbit", 3], ["fox", 1], ["songbird", 3], ["hawk", 1]],
  [Biome.Forest]: [["deer", 3], ["bear", 0.6], ["fox", 1.5], ["rabbit", 2], ["songbird", 3], ["wolf", 0.4]],
  [Biome.Taiga]: [["moose", 2], ["wolf", 1.5], ["bear", 1], ["deer", 1], ["songbird", 1], ["hawk", 0.5]],
  [Biome.Tundra]: [["caribou", 3], ["wolf", 1], ["snowhare", 1.5], ["hawk", 0.4]],
  [Biome.Alpine]: [["goat", 3], ["hawk", 2]],
  [Biome.Savanna]: [["zebra", 3], ["giraffe", 2], ["elephant", 1.5], ["antelope", 3], ["vulture", 2]],
  [Biome.Desert]: [["camel", 2], ["vulture", 2], ["antelope", 0.4]],
  [Biome.Swamp]: [["heron", 3], ["duck", 3], ["deer", 1], ["songbird", 2], ["fish", 2]],
  [Biome.Beach]: [["gull", 4], ["dolphin", 1], ["shark", 0.8]],
  [Biome.Ocean]: [["dolphin", 2], ["whale", 0.8], ["gull", 2], ["shark", 1.6], ["whaleshark", 0.5]],
};
const WATERSIDE: [string, number][] = [["duck", 2], ["fish", 3], ["heron", 1]];

export interface Fauna {
  update(dt: number, viewer: THREE.Vector3, viewerSpeed: number, daylight: number, time: number, underwater?: boolean): void;
  /** Where sharks are, for fish to keep away from. */
  predators(): THREE.Vector3[];
  /** Names of animals currently nearby, closest first. */
  nearby(): string[];
  dispose(): void;
}

export function createFauna(scene: THREE.Scene, terrain: Terrain, seed: number, maxHerds = 32): Fauna {
  const random = mulberry32(seed ^ 0x5eed);
  const herds: Herd[] = [];
  const s = newSample();
  let spawnTimer = 0;
  const group = new THREE.Group();
  scene.add(group);

  function suits(kind: Kind, x: number, z: number) {
    terrain.sample(x, z, s);
    const depth = s.water - s.height;
    switch (kind.habitat) {
      case "land":
        return depth < -0.3;
      case "shore":
        return (s.waterKind === WaterKind.Pond || s.waterKind === WaterKind.River) && depth > 0.02 && depth < 0.35;
      case "pond":
        return (s.waterKind === WaterKind.Pond || s.waterKind === WaterKind.River || (s.waterKind === WaterKind.Ocean && kind.name === "fish")) && depth > 0.6;
      case "sea":
        if (kind.temperature && (s.temperature < kind.temperature[0] || s.temperature > kind.temperature[1])) return false;
        return s.waterKind === WaterKind.Ocean && depth > (kind.minDepth ?? 5);
      case "air":
        return true;
    }
  }

  function pick(list: [string, number][]) {
    const total = list.reduce((sum, [, w]) => sum + w, 0);
    let roll = random() * total;
    for (const [name, w] of list) {
      roll -= w;
      if (roll <= 0) return KINDS[name];
    }
    return KINDS[list[0][0]];
  }

  function spawn(viewer: THREE.Vector3, underwater: boolean) {
    // Try a few spots around the viewer; the land decides who lives there. Under the sea you
    // can only see a few tens of metres, so sea creatures come in close.
    for (let attempt = 0; attempt < 10; attempt++) {
      const angle = random() * Math.PI * 2;
      const dist = underwater ? 22 + random() * 45 : 45 + random() * 190;
      const x = viewer.x + Math.cos(angle) * dist;
      const z = viewer.z + Math.sin(angle) * dist;
      terrain.sample(x, z, s);
      const inland = s.waterKind === WaterKind.Pond || s.waterKind === WaterKind.River;
      let list = inland && s.water > s.height - 0.4 ? WATERSIDE : RESIDENTS[s.biome];
      if (underwater) list = list?.filter(([name]) => KINDS[name].habitat === "sea");
      if (!list || !list.length) continue;
      const kind = pick(list);
      if (!suits(kind, x, z)) continue;
      // Lean towards the larger end of each herd size.
      const count = kind.herd[0] + Math.floor(Math.sqrt(random()) * (kind.herd[1] - kind.herd[0] + 1));
      const altitude = kind.altitude ? kind.altitude[0] + random() * (kind.altitude[1] - kind.altitude[0]) : 0;
      const herd: Herd = { kind, members: [], target: new THREE.Vector2(x, z), center: new THREE.Vector2(x, z), state: "graze", timer: 3 + random() * 8, altitude, circle: random() * Math.PI * 2 };
      const spread = kind.habitat === "air" ? 6 : kind.gait === "leap" ? 8 : Math.sqrt(count) * (kind.stride + 1.2);
      for (let i = 0; i < count; i++) {
        const body = makeBody(kind.key!, random());
        const scale = 0.88 + random() * 0.24;
        body.root.scale.setScalar(scale);
        const offset = new THREE.Vector2((random() - 0.5) * spread * 2, (random() - 0.5) * spread * 2);
        const member: Member = { body, pos: new THREE.Vector3(x + offset.x, 0, z + offset.y), heading: random() * Math.PI * 2, speed: 0, phase: random() * 10, offset, bob: random() * 10, graze: 0, scale, lift: 0 };
        group.add(body.root);
        herd.members.push(member);
      }
      herds.push(herd);
      return;
    }
  }

  function chooseTarget(herd: Herd, viewer: THREE.Vector3, flee: boolean) {
    const kind = herd.kind;
    for (let attempt = 0; attempt < 8; attempt++) {
      let tx: number;
      let tz: number;
      if (flee) {
        const away = Math.atan2(herd.center.y - viewer.z, herd.center.x - viewer.x) + (random() - 0.5) * 0.8;
        tx = herd.center.x + Math.cos(away) * 45;
        tz = herd.center.y + Math.sin(away) * 45;
      } else {
        const range = kind.habitat === "air" ? 120 : kind.habitat === "sea" ? 80 : kind.habitat === "pond" ? 14 : 30;
        tx = herd.center.x + (random() - 0.5) * range * 2;
        tz = herd.center.y + (random() - 0.5) * range * 2;
      }
      if (suits(kind, tx, tz)) {
        herd.target.set(tx, tz);
        return true;
      }
    }
    return false;
  }

  const tmp = new THREE.Vector2();

  function update(dt: number, viewer: THREE.Vector3, viewerSpeed: number, daylight: number, time: number, underwater = false) {
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      // Fill up quickly at first, then top up as herds wander off.
      spawnTimer = herds.length < maxHerds * 0.6 ? 0.15 : 0.4;
      // Diving: keep a few sea creatures within sight, making room by letting land herds go.
      const seaNear = underwater ? herds.filter((h) => h.kind.habitat === "sea" && h.members[0]?.pos.distanceTo(viewer) < 80).length : 0;
      if (underwater && seaNear < 4) {
        spawnTimer = 2.5;
        if (herds.length >= maxHerds) {
          const far = herds.findIndex((h) => h.kind.habitat !== "sea");
          if (far >= 0) {
            for (const m of herds[far].members) disposeBody(m.body);
            herds.splice(far, 1);
          }
        }
        spawn(viewer, true);
      } else if (herds.length < maxHerds) spawn(viewer, false);
    }
    insects.update(dt, viewer, daylight, time);

    for (let h = herds.length - 1; h >= 0; h--) {
      const herd = herds[h];
      const kind = herd.kind;
      const dx = herd.center.x - viewer.x;
      const dz = herd.center.y - viewer.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 330) {
        for (const m of herd.members) disposeBody(m.body);
        herds.splice(h, 1);
        continue;
      }

      // Decide what the herd is doing.
      herd.timer -= dt;
      const spooked = kind.shy > 0 && distance < kind.shy * (viewerSpeed > 8 ? 1.6 : 1) && herd.state !== "flee";
      if (spooked) {
        herd.state = "flee";
        herd.timer = 6 + random() * 3;
        chooseTarget(herd, viewer, true);
      } else if (herd.timer <= 0) {
        if (kind.habitat === "air" || kind.habitat === "sea" || kind.gait === "swim") {
          herd.altitude = kind.altitude ? kind.altitude[0] + random() * (kind.altitude[1] - kind.altitude[0]) : herd.altitude;
          herd.state = "walk";
          chooseTarget(herd, viewer, false);
          herd.timer = 8 + random() * 12;
        } else {
          const roll = random();
          herd.state = roll < 0.45 ? "graze" : roll < 0.6 ? "idle" : "walk";
          if (herd.state === "walk" && !chooseTarget(herd, viewer, false)) herd.state = "idle";
          herd.timer = herd.state === "walk" ? 12 : 4 + random() * 10;
        }
      }

      // Move the herd's centre towards its target.
      const moving = herd.state === "walk" || herd.state === "flee";
      const speed = herd.state === "flee" ? kind.run : kind.walk;
      tmp.subVectors(herd.target, herd.center);
      const remaining = tmp.length();
      if (moving && remaining > 1) herd.center.addScaledVector(tmp.normalize(), Math.min(remaining, speed * dt));
      else if (moving && remaining <= 1 && herd.state === "walk") herd.state = kind.habitat === "land" ? "graze" : "walk";
      if (kind.gait === "soar") herd.circle += dt * (speed / 35);

      for (const m of herd.members) {
        animateMember(herd, m, dt, moving ? speed : 0, time);
      }
    }
  }

  const anim: Anim = { dt: 0, time: 0, speed: 0, run: 0, graze: 0, seed: 0, scale: 1, flap: 1 };

  function animateMember(herd: Herd, m: Member, dt: number, speed: number, time: number) {
    const kind = herd.kind;
    const body = m.body;
    let goalX = herd.center.x + m.offset.x;
    let goalZ = herd.center.y + m.offset.y;
    if (kind.gait === "soar") {
      const radius = 30 + m.offset.x * 2;
      goalX = herd.center.x + Math.cos(herd.circle + m.phase) * radius;
      goalZ = herd.center.y + Math.sin(herd.circle + m.phase) * radius;
    } else if (kind.gait === "fly") {
      goalX += Math.sin(time * 0.9 + m.phase) * 4;
      goalZ += Math.cos(time * 0.7 + m.phase * 1.3) * 4;
    } else if (kind.gait === "swim" || kind.gait === "paddle") {
      goalX += Math.sin(time * 0.3 + m.phase) * 1.5;
      goalZ += Math.cos(time * 0.25 + m.phase) * 1.5;
    }
    const toX = goalX - m.pos.x;
    const toZ = goalZ - m.pos.z;
    const gap = Math.hypot(toX, toZ);
    const wanted = kind.habitat === "air" || kind.gait === "leap" ? Math.max(speed, kind.walk) : gap > 0.6 ? Math.max(speed, Math.min(kind.walk * 1.5, gap * 0.8)) : 0;
    m.speed += (wanted - m.speed) * Math.min(1, dt * 3);
    if (gap > 0.05 && m.speed > 0.01) {
      const target = Math.atan2(toX, toZ);
      let diff = target - m.heading;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      m.heading += diff * Math.min(1, dt * (kind.habitat === "air" ? 1.5 : 3));
    }
    const step = m.speed * dt;
    const nx = m.pos.x + Math.sin(m.heading) * step;
    const nz = m.pos.z + Math.cos(m.heading) * step;
    // Land animals won't walk into water; swimmers won't beach themselves.
    if (kind.habitat === "air" || m.lift > 0.5 || suits(kind, nx, nz)) {
      m.pos.x = nx;
      m.pos.z = nz;
    } else {
      m.heading += Math.PI * 0.6 * dt;
      m.speed *= 0.5;
    }
    terrain.sample(m.pos.x, m.pos.z, s);
    const ground = s.height;
    const water = s.water;

    anim.dt = dt;
    anim.time = time;
    anim.speed = m.speed;
    anim.run = smooth(kind.walk * 1.6, kind.run * 0.7, m.speed);
    anim.seed = m.bob;
    anim.scale = m.scale;
    anim.flap = 1;
    const grazing = herd.state === "graze" && m.speed < 0.3 ? 1 : 0;
    m.graze += (grazing - m.graze) * Math.min(1, dt * 1.5);
    anim.graze = m.graze;

    let y = ground;
    let pitch = 0;
    let roll = 0;
    switch (kind.gait) {
      case "walk":
      case "hop": {
        // Follow the slope of the ground from hind feet to fore feet.
        const reach = body.half * m.scale;
        const ahead = terrain.sample(m.pos.x + Math.sin(m.heading) * reach, m.pos.z + Math.cos(m.heading) * reach, s).height;
        const behind = terrain.sample(m.pos.x - Math.sin(m.heading) * reach, m.pos.z - Math.cos(m.heading) * reach, s).height;
        y = Math.min(ground, (ahead + behind) / 2);
        pitch = -Math.atan2(ahead - behind, reach * 2);
        break;
      }
      case "fly": {
        y = Math.max(ground, water) + herd.altitude + Math.sin(time * 1.3 + m.bob) * 1.5;
        // Bounding flight: bursts of wingbeats between short glides on closed wings.
        anim.flap = Math.sin(time * 1.7 + m.bob * 3) > -0.4 ? 1 : -1;
        pitch = -0.1;
        break;
      }
      case "soar": {
        y = Math.max(ground, water) + herd.altitude + m.offset.y * 0.5;
        const flapping = Math.sin(time * 0.4 + m.bob) > 0.7;
        anim.flap = flapping ? 1 : 0;
        roll = -0.35;
        break;
      }
      case "paddle": {
        y = water - 0.015 * m.scale + Math.sin(time * 1.6 + m.bob) * 0.008;
        anim.flap = -1;
        break;
      }
      case "wade": {
        // Herons stand in the shallows; when alarmed they take off with slow deep beats.
        const flying = herd.state === "flee";
        m.lift = Math.max(0, Math.min(14, m.lift + dt * (flying ? 2.5 : -2)));
        y = ground + (kind.stand ?? 0.6) * m.scale + m.lift;
        anim.flap = m.lift > 0.2 ? 1 : -1;
        pitch = m.lift > 0.2 ? -0.15 : 0;
        break;
      }
      case "swim": {
        const depth = Math.max(0.3, water - ground);
        y = water - Math.min(depth - 0.2, herd.altitude + Math.sin(m.bob) * 0.3);
        break;
      }
      case "cruise": {
        // Steady swimming at a depth that drifts slowly, clear of the bottom and the surface.
        // Whales come up to breathe every few minutes.
        const breathe = kind.key === "whale" ? Math.max(0, Math.sin(time * 0.035 + m.bob) - 0.85) / 0.15 : 0;
        const want = water - herd.altitude * (1 - breathe) - 0.6 * breathe + m.offset.y * 0.15 + Math.sin(time * 0.11 + m.bob) * 1.2;
        const size = body.half * m.scale * 0.5;
        const target = Math.min(water - size - 0.4 * (1 - breathe), Math.max(ground + size + 1.2, want));
        const prevY = m.pos.y || target;
        const ny = prevY + (target - prevY) * Math.min(1, dt * 0.4);
        pitch = Math.atan2(-(ny - prevY) / Math.max(dt, 1e-3), Math.max(m.speed, 0.4)) * 0.8;
        m.pos.y = ny;
        y = ny;
        roll = Math.sin(time * 0.3 + m.bob) * 0.04;
        break;
      }
      case "leap": {
        // Long low arcs: mostly just below the surface, now and then clear of it.
        const big = kind.key === "whale";
        const cycle = (time * (big ? 0.08 : 0.35) + m.bob) % 1;
        const arc = Math.sin(cycle * Math.PI * 2);
        y = (big ? -1.6 : -0.7) + arc * (big ? 1.9 : 1.5);
        pitch = -Math.cos(cycle * Math.PI * 2) * (big ? 0.25 : 0.6);
        break;
      }
    }
    body.root.position.set(m.pos.x, y, m.pos.z);
    body.root.rotation.set(pitch, m.heading, roll, "YXZ");
    body.animate(anim);
  }

  const insects = createInsects(scene, terrain, random);

  return {
    update,
    predators() {
      predatorList.length = 0;
      for (const herd of herds) {
        if (herd.kind.key !== "shark") continue;
        for (const m of herd.members) predatorList.push(m.body.root.position);
      }
      return predatorList;
    },
    nearby() {
      return herds
        .map((herd) => herd)
        .filter((herd) => herd.members.length)
        .map((herd) => ({ name: herd.kind.name, d: herd.members[0].pos.distanceTo(lastViewer) }))
        .filter((entry) => entry.d < 120)
        .sort((a, b) => a.d - b.d)
        .map((entry) => entry.name);
    },
    dispose() {
      scene.remove(group);
      insects.dispose();
    },
  };
}

const lastViewer = new THREE.Vector3();
const predatorList: THREE.Vector3[] = [];

/** Butterflies and dragonflies by day, fireflies at night, all close to the viewer. */
function createInsects(scene: THREE.Scene, terrain: Terrain, random: () => number) {
  const s = newSample();
  const flyers: { insect: Insect; pos: THREE.Vector3; vel: THREE.Vector3; home: THREE.Vector3; phase: number; dragonfly: boolean }[] = [];
  // Wing pair widths (one side), metres: monarch, cabbage white, common blue, red admiral, brimstone.
  const butterflySize = [0.05, 0.03, 0.02, 0.033, 0.032];
  const group = new THREE.Group();
  scene.add(group);

  const fireflyCount = 120;
  const fireflyGeometry = new THREE.BufferGeometry();
  const fireflyPositions = new Float32Array(fireflyCount * 3);
  const fireflyColors = new Float32Array(fireflyCount * 3);
  const fireflyPhase = new Float32Array(fireflyCount).map(() => random() * 20);
  fireflyGeometry.setAttribute("position", new THREE.BufferAttribute(fireflyPositions, 3));
  fireflyGeometry.setAttribute("color", new THREE.BufferAttribute(fireflyColors, 3));
  const fireflies = new THREE.Points(
    fireflyGeometry,
    new THREE.PointsMaterial({ size: 0.12, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true }),
  );
  fireflies.frustumCulled = false;
  scene.add(fireflies);
  let fireflyHome = new THREE.Vector3(1e9, 0, 0);

  return {
    update(dt: number, viewer: THREE.Vector3, daylight: number, time: number) {
      lastViewer.copy(viewer);
      terrain.sample(viewer.x, viewer.z, s);
      const warm = s.temperature > 0.35;
      const lush = s.weights[Biome.Grassland] + s.weights[Biome.Forest] + s.weights[Biome.Swamp] + s.weights[Biome.Savanna] * 0.5;
      const want = daylight > 0.5 && warm && s.water < s.height ? Math.round(lush * 10) : 0;
      while (flyers.length < want) {
        const nearWater = random() < 0.3;
        const dragonfly = nearWater && s.weights[Biome.Swamp] + s.weights[Biome.Forest] > 0.3;
        const row = Math.floor(random() * BUTTERFLIES.length);
        const insect = dragonfly ? createDragonfly(dragonflyTexture()) : butterfly(row, BUTTERFLIES.length, butterflySize[row], butterflyTexture());
        const home = viewer.clone().add(new THREE.Vector3((random() - 0.5) * 30, 0, (random() - 0.5) * 30));
        flyers.push({ insect, pos: home.clone(), vel: new THREE.Vector3(), home, phase: random() * 10, dragonfly });
        group.add(insect.root);
      }
      while (flyers.length > want) flyers.pop()!.insect.root.removeFromParent();
      for (const f of flyers) {
        if (f.home.distanceTo(viewer) > 25) f.home.set(viewer.x + (random() - 0.5) * 30, 0, viewer.z + (random() - 0.5) * 30);
        const ground = terrain.sample(f.pos.x, f.pos.z, s).height;
        const wander = new THREE.Vector3(Math.sin(time * 1.3 + f.phase * 3), 0, Math.cos(time * 1.1 + f.phase * 2)).multiplyScalar(f.dragonfly ? 4 : 1.5);
        const pull = new THREE.Vector3(f.home.x - f.pos.x, 0, f.home.z - f.pos.z).multiplyScalar(0.05);
        f.vel.lerp(wander.add(pull), Math.min(1, dt * (f.dragonfly ? 3 : 1.5)));
        f.pos.addScaledVector(f.vel, dt);
        const hover = f.dragonfly ? 0.9 + Math.sin(time * 0.8 + f.phase) * 0.3 : 0.6 + Math.abs(Math.sin(time * 2.2 + f.phase)) * 0.9;
        f.pos.y = ground + hover;
        f.insect.root.position.copy(f.pos);
        f.insect.root.rotation.y = Math.atan2(f.vel.x, f.vel.z);
        f.insect.animate(time, dt);
      }

      // Fireflies on warm nights in grass, woods and wetland.
      const night = 1 - daylight;
      const show = night > 0.6 && warm && lush > 0.4;
      fireflies.visible = show;
      if (show) {
        if (fireflyHome.distanceTo(viewer) > 30) {
          fireflyHome = viewer.clone();
          for (let i = 0; i < fireflyCount; i++) {
            const x = viewer.x + (random() - 0.5) * 60;
            const z = viewer.z + (random() - 0.5) * 60;
            fireflyPositions.set([x, terrain.sample(x, z, s).height + 0.4 + random() * 2, z], i * 3);
          }
        }
        for (let i = 0; i < fireflyCount; i++) {
          const blink = Math.max(0, Math.sin(time * 1.3 + fireflyPhase[i]) * 1.6 - 0.6) * night;
          fireflyColors.set([blink * 0.9, blink * 1.0, blink * 0.35], i * 3);
          fireflyPositions[i * 3] += Math.sin(time * 0.5 + fireflyPhase[i]) * dt * 0.3;
          fireflyPositions[i * 3 + 1] += Math.cos(time * 0.7 + fireflyPhase[i]) * dt * 0.15;
        }
        fireflyGeometry.attributes.position.needsUpdate = true;
        fireflyGeometry.attributes.color.needsUpdate = true;
      }
    },
    dispose() {
      scene.remove(group, fireflies);
      fireflyGeometry.dispose();
    },
  };
}
