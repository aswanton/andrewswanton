// Wildlife: herds that graze, wander and bolt when you get close; birds overhead; fish,
// ducks, herons, dolphins and whales in the water; butterflies, dragonflies and fireflies.
// Animals are built from simple procedural shapes and animated with walk cycles.
import * as THREE from "three";
import { Biome, newSample, WaterKind, type Terrain } from "./terrain";
import { mulberry32 } from "./noise";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

type Habitat = "land" | "shore" | "pond" | "sea" | "air";

interface Rig {
  root: THREE.Group;
  legs: THREE.Object3D[];
  neck?: THREE.Object3D;
  tail?: THREE.Object3D;
  wings?: THREE.Object3D[];
}

interface Kind {
  name: string;
  habitat: Habitat;
  herd: [number, number];
  walk: number;
  run: number;
  /** Distance at which they notice you and run. 0 = never. */
  shy: number;
  gait: "walk" | "hop" | "fly" | "soar" | "swim" | "leap" | "paddle" | "wade";
  stride: number;
  build: (variant: number) => Rig;
  /** Height above ground (air) or below the surface (swimmers). */
  altitude?: [number, number];
}

interface Member {
  rig: Rig;
  pos: THREE.Vector3;
  heading: number;
  speed: number;
  phase: number;
  offset: THREE.Vector2;
  bob: number;
  graze: number;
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

const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 });
const wingMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0, side: THREE.DoubleSide });
const glassWing = new THREE.MeshStandardMaterial({ color: 0xd8e8f0, roughness: 0.2, metalness: 0, transparent: true, opacity: 0.45, side: THREE.DoubleSide });

function srgb(hex: number) {
  return new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
}

type Paint = THREE.Color | ((p: THREE.Vector3) => THREE.Color);

function paint(geometry: THREE.BufferGeometry, color: Paint) {
  const pos = geometry.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const c = typeof color === "function" ? color(p) : color;
    colors.set([c.r, c.g, c.b], i * 3);
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function mesh(geometry: THREE.BufferGeometry, color: Paint, mat: THREE.Material = material) {
  const m = new THREE.Mesh(paint(geometry, color), mat);
  m.castShadow = true;
  return m;
}

function placed<T extends THREE.Object3D>(object: T, at: THREE.Vector3) {
  object.position.copy(at);
  return object;
}

/**
 * Merge each rig's parts into one mesh per moving piece (body, each leg, neck and head, tail,
 * each wing), so a whole herd costs a handful of draw calls instead of hundreds.
 */
function bake(rig: Rig) {
  const pivots = new Set<THREE.Object3D>([rig.root, ...rig.legs, ...(rig.wings ?? []), ...(rig.neck ? [rig.neck] : []), ...(rig.tail ? [rig.tail] : [])]);
  rig.root.updateMatrixWorld(true);
  for (const pivot of pivots) {
    const inverse = pivot.matrixWorld.clone().invert();
    const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const used: THREE.Mesh[] = [];
    pivot.traverse((object) => {
      if (object === pivot || pivots.has(object) || !(object as THREE.Mesh).isMesh) return;
      for (let parent = object.parent; parent && parent !== pivot; parent = parent.parent) if (pivots.has(parent)) return;
      const m = object as THREE.Mesh;
      let g = m.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, m.matrixWorld));
      if (g.index) g = g.toNonIndexed();
      for (const name of Object.keys(g.attributes)) if (!["position", "normal", "color"].includes(name)) g.deleteAttribute(name);
      const material = m.material as THREE.Material;
      if (!buckets.has(material)) buckets.set(material, []);
      buckets.get(material)!.push(g);
      used.push(m);
    });
    for (const m of used) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    for (const [material, parts] of buckets) {
      const merged = mergeGeometries(parts, false);
      parts.forEach((part) => part.dispose());
      if (!merged) continue;
      const m = new THREE.Mesh(merged, material);
      m.castShadow = material !== glassWing;
      pivot.add(m);
    }
  }
  return rig;
}

function disposeRig(rig: Rig) {
  rig.root.traverse((object) => (object as THREE.Mesh).geometry?.dispose());
  rig.root.removeFromParent();
}

/** A capsule lying along z. */
function capsule(radius: number, length: number, segments = 10) {
  const g = new THREE.CapsuleGeometry(radius, Math.max(0.001, length), 4, segments);
  g.rotateX(Math.PI / 2);
  return g;
}

/** A tapered cylinder from the origin along a direction. */
function rod(r0: number, r1: number, length: number, dir = new THREE.Vector3(0, -1, 0), segments = 6) {
  const g = new THREE.CylinderGeometry(r1, r0, length, segments);
  g.translate(0, length / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize()));
  return g;
}

interface QuadSpec {
  length: number;
  height: number;
  body: number;
  leg: number;
  neckLength: number;
  neckAngle: number;
  neckRadius: number;
  head: number;
  coat: Paint;
  belly: THREE.Color;
  legColor?: THREE.Color;
  tail?: number;
  tailColor?: THREE.Color;
  extras?: (head: THREE.Object3D, body: THREE.Object3D, spec: QuadSpec) => void;
  hump?: number;
  depth?: number;
}

function quadruped(spec: QuadSpec): Rig {
  const root = new THREE.Group();
  const bodyY = spec.height - spec.body * 0.35;
  const legLength = bodyY;
  const torso = capsule(spec.body, spec.length - spec.body * 2, 12);
  torso.scale(1, spec.depth ?? 1.05, 1);
  const body = mesh(torso, (p) => {
    if (p.y < -spec.body * 0.45) return spec.belly;
    return typeof spec.coat === "function" ? spec.coat(p) : spec.coat;
  });
  body.position.y = bodyY;
  root.add(body);
  if (spec.hump) {
    const hump = mesh(new THREE.SphereGeometry(spec.hump, 10, 8), spec.coat instanceof THREE.Color ? spec.coat : srgb(0xb08a58));
    hump.position.set(0, bodyY + spec.body * 0.8, 0);
    hump.scale.set(0.9, 0.8, 1.1);
    root.add(hump);
  }
  const legColor = spec.legColor ?? (spec.coat instanceof THREE.Color ? spec.coat : spec.belly);
  const hoof = legColor.clone().multiplyScalar(0.35);
  const legs: THREE.Object3D[] = [];
  const halfZ = spec.length / 2 - spec.body * 0.75;
  for (const [x, z] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const pivot = new THREE.Group();
    pivot.position.set(x * spec.body * 0.55, bodyY, z * halfZ);
    const leg = mesh(rod(spec.leg, spec.leg * 0.62, legLength), (p) => (p.y < -legLength * 0.9 ? hoof : legColor));
    pivot.add(leg);
    root.add(pivot);
    legs.push(pivot);
  }
  const neck = new THREE.Group();
  neck.position.set(0, bodyY + spec.body * 0.35, spec.length / 2 - spec.body * 0.6);
  const neckDir = new THREE.Vector3(0, Math.sin(spec.neckAngle), Math.cos(spec.neckAngle));
  neck.add(mesh(rod(spec.neckRadius, spec.neckRadius * 0.75, spec.neckLength, neckDir), typeof spec.coat === "function" ? spec.coat : spec.coat));
  const head = new THREE.Group();
  head.position.copy(neckDir).multiplyScalar(spec.neckLength);
  const skull = capsule(spec.head * 0.42, spec.head, 8);
  skull.translate(0, 0, spec.head * 0.45);
  skull.rotateX(0.5);
  head.add(mesh(skull, spec.coat instanceof THREE.Color ? spec.coat : spec.belly));
  for (const side of [-1, 1]) {
    const eye = mesh(new THREE.SphereGeometry(spec.head * 0.08, 5, 4), srgb(0x111111));
    eye.position.set(side * spec.head * 0.36, spec.head * 0.05, spec.head * 0.35);
    head.add(eye);
  }
  neck.add(head);
  spec.extras?.(head, body, spec);
  root.add(neck);
  let tail: THREE.Object3D | undefined;
  if (spec.tail) {
    tail = new THREE.Group();
    tail.position.set(0, bodyY + spec.body * 0.4, -spec.length / 2 + spec.body * 0.2);
    tail.add(mesh(rod(spec.body * 0.16, spec.body * 0.06, spec.tail, new THREE.Vector3(0, -0.6, -1)), spec.tailColor ?? legColor));
    root.add(tail);
  }
  return { root, legs, neck, tail };
}

function ears(head: THREE.Object3D, size: number, color: THREE.Color, upright = 0.8) {
  for (const side of [-1, 1]) {
    const ear = mesh(new THREE.ConeGeometry(size * 0.35, size, 4), color);
    ear.position.set(side * size * 0.7, size * 0.6, 0);
    ear.rotation.z = -side * (1 - upright);
    head.add(ear);
  }
}

function antlers(head: THREE.Object3D, size: number, color: THREE.Color, palmate = false) {
  for (const side of [-1, 1]) {
    const base = new THREE.Vector3(side * size * 0.15, size * 0.25, 0.05);
    const main = new THREE.Vector3(side * 0.7, 1, -0.35);
    head.add(placed(mesh(rod(0.03 * size * 2, 0.015 * size * 2, size, main), color), base));
    const tip = base.clone().addScaledVector(main.clone().normalize(), size);
    if (palmate) {
      const palm = mesh(new THREE.BoxGeometry(size * 0.9, 0.05, size * 0.5), color);
      palm.position.copy(base).addScaledVector(main.clone().normalize(), size * 0.75);
      palm.rotation.z = side * 0.5;
      head.add(palm);
    } else {
      for (let k = 0; k < 3; k++) {
        const at = base.clone().addScaledVector(main.clone().normalize(), size * (0.35 + k * 0.25));
        head.add(placed(mesh(rod(0.02 * size * 2, 0.01 * size * 2, size * 0.35, new THREE.Vector3(side * 0.2, 1, 0.5)), color), at));
      }
      void tip;
    }
  }
}

function horns(head: THREE.Object3D, size: number, color: THREE.Color, back = 0.8) {
  for (const side of [-1, 1]) {
    const horn = mesh(rod(size * 0.07, size * 0.015, size, new THREE.Vector3(side * 0.25, 1, -back)), color);
    horn.position.set(side * size * 0.12, size * 0.2, 0.05);
    head.add(horn);
  }
}

function bird(size: number, body: THREE.Color, wing: THREE.Color, options: { span?: number; neck?: number; bill?: THREE.Color; legs?: number } = {}): Rig {
  const root = new THREE.Group();
  const torso = mesh(capsule(size * 0.18, size * 0.45, 8), body);
  torso.scale.set(1, 0.9, 1);
  root.add(torso);
  const headBall = mesh(new THREE.SphereGeometry(size * 0.14, 8, 6), body);
  const neckLength = options.neck ?? 0;
  headBall.position.set(0, size * 0.1 + neckLength, size * 0.38 + neckLength * 0.2);
  root.add(headBall);
  if (neckLength) {
    const neck = mesh(rod(size * 0.06, size * 0.05, neckLength * 1.05, new THREE.Vector3(0, 1, 0.2)), body);
    neck.position.set(0, size * 0.05, size * 0.3);
    root.add(neck);
  }
  const bill = mesh(new THREE.ConeGeometry(size * 0.05, size * (neckLength ? 0.45 : 0.18), 5), options.bill ?? srgb(0xd8a030));
  bill.rotation.x = Math.PI / 2;
  bill.position.set(0, headBall.position.y, headBall.position.z + size * (neckLength ? 0.3 : 0.17));
  root.add(bill);
  const tail = mesh(new THREE.ConeGeometry(size * 0.12, size * 0.35, 4), wing);
  tail.rotation.x = -Math.PI / 2;
  tail.scale.set(1.4, 0.3, 1);
  tail.position.set(0, 0, -size * 0.45);
  root.add(tail);
  const wings: THREE.Object3D[] = [];
  const span = (options.span ?? 1) * size;
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(side * size * 0.12, size * 0.05, size * 0.05);
    const shape = new THREE.BufferGeometry();
    const tip = side * span;
    shape.setAttribute("position", new THREE.Float32BufferAttribute([
      0, 0, size * 0.22, tip * 0.55, 0, size * 0.12, 0, 0, -size * 0.2,
      tip * 0.55, 0, size * 0.12, tip, 0, -size * 0.12, 0, 0, -size * 0.2,
    ], 3));
    shape.computeVertexNormals();
    const w = mesh(shape, (p) => (Math.abs(p.x) > span * 0.7 ? wing.clone().multiplyScalar(0.55) : wing), wingMaterial);
    pivot.add(w);
    root.add(pivot);
    wings.push(pivot);
  }
  const legs: THREE.Object3D[] = [];
  if (options.legs) {
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * size * 0.07, -size * 0.1, 0);
      pivot.add(mesh(rod(size * 0.025, size * 0.02, options.legs), srgb(0x3a3a30)));
      root.add(pivot);
      legs.push(pivot);
    }
  }
  return { root, legs, wings };
}

function fishRig(size: number, color: THREE.Color): Rig {
  const root = new THREE.Group();
  const back = color.clone().multiplyScalar(0.5);
  root.add(mesh(capsule(size * 0.12, size * 0.5, 8), (p) => (p.y > size * 0.03 ? back : color)));
  root.children[0].scale.set(0.55, 1, 1);
  const tail = new THREE.Group();
  tail.position.z = -size * 0.34;
  const fin = mesh(new THREE.ConeGeometry(size * 0.14, size * 0.25, 3), color, wingMaterial);
  fin.rotation.x = Math.PI / 2;
  fin.scale.set(0.15, 1, 1);
  fin.position.z = -size * 0.1;
  tail.add(fin);
  root.add(tail);
  return { root, legs: [], tail };
}

function cetacean(size: number, color: THREE.Color, belly: THREE.Color): Rig {
  const root = new THREE.Group();
  const body = mesh(capsule(size * 0.12, size * 0.75, 12), (p) => (p.y < -size * 0.04 ? belly : color));
  body.scale.set(0.9, 0.85, 1);
  root.add(body);
  const dorsal = mesh(new THREE.ConeGeometry(size * 0.05, size * 0.12, 4), color);
  dorsal.position.set(0, size * 0.12, -size * 0.05);
  dorsal.rotation.x = -0.4;
  dorsal.scale.set(0.3, 1, 1);
  root.add(dorsal);
  const tail = new THREE.Group();
  tail.position.z = -size * 0.48;
  const fluke = mesh(new THREE.BoxGeometry(size * 0.32, size * 0.015, size * 0.1), color);
  fluke.position.z = -size * 0.05;
  tail.add(fluke);
  root.add(tail);
  return { root, legs: [], tail };
}

function insect(colorA: THREE.Color, dragonfly: boolean): Rig {
  const root = new THREE.Group();
  const body = mesh(capsule(0.012, dragonfly ? 0.09 : 0.03, 5), dragonfly ? srgb(0x2a6fb0) : srgb(0x222222));
  root.add(body);
  const wings: THREE.Object3D[] = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    const g = dragonfly ? new THREE.PlaneGeometry(0.09, 0.022) : new THREE.CircleGeometry(0.035, 8);
    g.rotateX(-Math.PI / 2);
    g.translate(side * (dragonfly ? 0.045 : 0.03), 0, 0);
    const w = dragonfly ? new THREE.Mesh(g, glassWing) : mesh(g, colorA, wingMaterial);
    pivot.add(w);
    root.add(pivot);
    wings.push(pivot);
  }
  return { root, legs: [], wings };
}

// ---------- Species ----------

const C = {
  deer: srgb(0x8a5a36),
  cream: srgb(0xdcc8a6),
  white: srgb(0xe9e6df),
  grey: srgb(0x6f6b65),
  dark: srgb(0x2e2620),
  antler: srgb(0xcab79a),
  horn: srgb(0x3a3530),
};

const zebraCoat = (p: THREE.Vector3) => (Math.sin(p.z * 22 + Math.sin(p.y * 8) * 1.5) > 0.1 ? C.white : srgb(0x1c1c1c));
const giraffeCoat = (p: THREE.Vector3) => {
  const n = Math.sin(p.x * 13 + p.y * 7) * Math.sin(p.z * 11 - p.y * 9) + Math.sin(p.y * 17 + p.z * 5) * 0.4;
  return n > 0.15 ? srgb(0x8a4f22) : srgb(0xe3c48e);
};

const KINDS: Record<string, Kind> = {
  deer: {
    name: "deer", habitat: "land", herd: [2, 5], walk: 1.3, run: 11, shy: 28, gait: "walk", stride: 1.4,
    build: (v) => quadruped({ length: 1.5, height: 1.0, body: 0.3, leg: 0.06, neckLength: 0.55, neckAngle: 0.95, neckRadius: 0.1, head: 0.36, coat: C.deer, belly: C.cream, tail: 0.18, tailColor: C.white,
      extras: (h) => { ears(h, 0.13, C.deer); if (v > 0.6) antlers(h, 0.45, C.antler); } }),
  },
  moose: {
    name: "moose", habitat: "land", herd: [1, 2], walk: 1.1, run: 8, shy: 22, gait: "walk", stride: 2.2,
    build: (v) => quadruped({ length: 2.4, height: 1.9, body: 0.5, leg: 0.1, neckLength: 0.6, neckAngle: 0.55, neckRadius: 0.22, head: 0.7, coat: srgb(0x3c2b1f), belly: srgb(0x2e2219), legColor: srgb(0x6e5a44), hump: 0.35,
      extras: (h) => { ears(h, 0.18, srgb(0x3c2b1f)); if (v > 0.4) antlers(h, 0.7, C.antler, true); } }),
  },
  caribou: {
    name: "caribou", habitat: "land", herd: [4, 9], walk: 1.4, run: 10, shy: 30, gait: "walk", stride: 1.6,
    build: () => quadruped({ length: 1.8, height: 1.15, body: 0.36, leg: 0.07, neckLength: 0.55, neckAngle: 0.8, neckRadius: 0.14, head: 0.42, coat: srgb(0x7c6b58), belly: C.white, legColor: srgb(0x5a4c3e), tail: 0.12, tailColor: C.white,
      extras: (h) => { ears(h, 0.12, srgb(0x7c6b58)); antlers(h, 0.6, C.antler); } }),
  },
  horse: {
    name: "wild horse", habitat: "land", herd: [3, 7], walk: 1.5, run: 13, shy: 32, gait: "walk", stride: 1.8,
    build: (v) => {
      const coat = [srgb(0x5a3a22), srgb(0x2a201a), srgb(0x9a7a56), srgb(0xd8d2c6)][Math.floor(v * 4)];
      return quadruped({ length: 2.0, height: 1.45, body: 0.38, leg: 0.075, neckLength: 0.85, neckAngle: 0.85, neckRadius: 0.16, head: 0.6, coat, belly: coat, tail: 0.7, tailColor: srgb(0x1e1812),
        extras: (h) => ears(h, 0.12, coat) });
    },
  },
  wolf: {
    name: "wolf", habitat: "land", herd: [3, 6], walk: 1.6, run: 12, shy: 14, gait: "walk", stride: 1.1,
    build: (v) => {
      const coat = v > 0.7 ? srgb(0xc9c4ba) : srgb(0x6f6a62);
      return quadruped({ length: 1.25, height: 0.78, body: 0.22, leg: 0.05, neckLength: 0.3, neckAngle: 0.45, neckRadius: 0.12, head: 0.36, coat, belly: srgb(0xbdb6aa), tail: 0.5, tailColor: coat,
        extras: (h) => ears(h, 0.12, coat, 1) });
    },
  },
  fox: {
    name: "fox", habitat: "land", herd: [1, 2], walk: 1.5, run: 11, shy: 20, gait: "walk", stride: 0.8,
    build: () => quadruped({ length: 0.8, height: 0.42, body: 0.14, leg: 0.03, neckLength: 0.18, neckAngle: 0.5, neckRadius: 0.07, head: 0.22, coat: srgb(0xc0622a), belly: C.white, legColor: srgb(0x2a1e18), tail: 0.4, tailColor: srgb(0xc0622a),
      extras: (h) => ears(h, 0.09, srgb(0xc0622a), 1) }),
  },
  bear: {
    name: "bear", habitat: "land", herd: [1, 1], walk: 1.0, run: 9, shy: 10, gait: "walk", stride: 1.0,
    build: () => quadruped({ length: 1.8, height: 1.05, body: 0.48, leg: 0.12, neckLength: 0.3, neckAngle: 0.25, neckRadius: 0.25, head: 0.45, coat: srgb(0x4a3324), belly: srgb(0x3a281c), depth: 1.1, hump: 0.3,
      extras: (h) => ears(h, 0.08, srgb(0x4a3324), 1) }),
  },
  goat: {
    name: "mountain goat", habitat: "land", herd: [2, 5], walk: 1.0, run: 7, shy: 24, gait: "walk", stride: 1.0,
    build: () => quadruped({ length: 1.2, height: 0.85, body: 0.28, leg: 0.06, neckLength: 0.35, neckAngle: 0.8, neckRadius: 0.12, head: 0.32, coat: srgb(0xebe7df), belly: srgb(0xdcd6ca), legColor: srgb(0xdcd6ca), tail: 0.1,
      extras: (h) => horns(h, 0.22, C.horn) }),
  },
  antelope: {
    name: "antelope", habitat: "land", herd: [4, 10], walk: 1.4, run: 15, shy: 34, gait: "walk", stride: 1.3,
    build: () => quadruped({ length: 1.25, height: 0.9, body: 0.24, leg: 0.045, neckLength: 0.45, neckAngle: 0.95, neckRadius: 0.08, head: 0.3, coat: srgb(0xc48d52), belly: C.white, tail: 0.15, tailColor: C.dark,
      extras: (h) => { horns(h, 0.35, C.horn, 0.5); ears(h, 0.1, srgb(0xc48d52)); } }),
  },
  zebra: {
    name: "zebra", habitat: "land", herd: [4, 9], walk: 1.4, run: 12, shy: 30, gait: "walk", stride: 1.6,
    build: () => quadruped({ length: 1.9, height: 1.3, body: 0.37, leg: 0.07, neckLength: 0.75, neckAngle: 0.8, neckRadius: 0.15, head: 0.55, coat: zebraCoat, belly: C.white, legColor: C.white, tail: 0.6, tailColor: srgb(0x1c1c1c),
      extras: (h) => ears(h, 0.13, C.white) }),
  },
  giraffe: {
    name: "giraffe", habitat: "land", herd: [1, 4], walk: 1.1, run: 9, shy: 26, gait: "walk", stride: 2.4,
    build: () => quadruped({ length: 1.9, height: 2.6, body: 0.4, leg: 0.07, neckLength: 2.2, neckAngle: 1.12, neckRadius: 0.14, head: 0.5, coat: giraffeCoat, belly: srgb(0xe3c48e), legColor: srgb(0xe3c48e), tail: 0.8, tailColor: C.dark,
      extras: (h) => { horns(h, 0.15, srgb(0x6a4a2a), 0.2); ears(h, 0.1, srgb(0xe3c48e)); } }),
  },
  elephant: {
    name: "elephant", habitat: "land", herd: [2, 6], walk: 1.0, run: 6, shy: 16, gait: "walk", stride: 2.4,
    build: () => quadruped({ length: 3.2, height: 2.7, body: 0.95, leg: 0.3, neckLength: 0.35, neckAngle: 0.2, neckRadius: 0.55, head: 0.95, coat: srgb(0x7b756e), belly: srgb(0x6e6862), depth: 1.05, tail: 0.9,
      extras: (h) => {
        const grey = srgb(0x7b756e);
        for (const side of [-1, 1]) {
          const ear = mesh(new THREE.CircleGeometry(0.75, 10), grey, wingMaterial);
          ear.position.set(side * 0.55, 0.1, -0.05);
          ear.rotation.y = side * 1.2;
          h.add(ear);
          const tusk = mesh(rod(0.06, 0.03, 0.8, new THREE.Vector3(side * 0.1, -0.4, 1)), srgb(0xeee6d4));
          tusk.position.set(side * 0.22, -0.3, 0.6);
          h.add(tusk);
        }
        const trunk = mesh(rod(0.18, 0.08, 1.9, new THREE.Vector3(0, -1, 0.25)), grey);
        trunk.position.set(0, -0.1, 0.85);
        h.add(trunk);
      } }),
  },
  camel: {
    name: "camel", habitat: "land", herd: [1, 4], walk: 1.2, run: 8, shy: 18, gait: "walk", stride: 2.0,
    build: () => quadruped({ length: 1.9, height: 1.9, body: 0.42, leg: 0.07, neckLength: 1.0, neckAngle: 0.55, neckRadius: 0.13, head: 0.5, coat: srgb(0xc19a62), belly: srgb(0xb08a58), hump: 0.42, tail: 0.4,
      extras: (h) => ears(h, 0.08, srgb(0xc19a62)) }),
  },
  rabbit: {
    name: "rabbit", habitat: "land", herd: [1, 3], walk: 0.8, run: 9, shy: 12, gait: "hop", stride: 0.6,
    build: (v) => {
      const coat = v > 0.5 ? srgb(0x8a7258) : srgb(0x9a8a74);
      return quadruped({ length: 0.36, height: 0.2, body: 0.1, leg: 0.025, neckLength: 0.05, neckAngle: 0.8, neckRadius: 0.06, head: 0.13, coat, belly: C.white, tail: 0.04, tailColor: C.white,
        extras: (h) => { for (const side of [-1, 1]) { const ear = mesh(capsule(0.02, 0.1, 5), coat); ear.rotation.x = -1.2; ear.position.set(side * 0.03, 0.1, -0.02); h.add(ear); } } });
    },
  },
  snowhare: {
    name: "snowshoe hare", habitat: "land", herd: [1, 2], walk: 0.8, run: 10, shy: 12, gait: "hop", stride: 0.6,
    build: () => quadruped({ length: 0.4, height: 0.22, body: 0.11, leg: 0.025, neckLength: 0.05, neckAngle: 0.8, neckRadius: 0.06, head: 0.14, coat: C.white, belly: C.white, tail: 0.04,
      extras: (h) => { for (const side of [-1, 1]) { const ear = mesh(capsule(0.02, 0.11, 5), C.white); ear.rotation.x = -1.2; ear.position.set(side * 0.03, 0.1, -0.02); h.add(ear); } } }),
  },
  songbird: {
    name: "songbirds", habitat: "air", herd: [6, 14], walk: 7, run: 11, shy: 0, gait: "fly", stride: 0, altitude: [6, 22],
    build: (v) => bird(0.16, v > 0.5 ? srgb(0x5a4a3a) : srgb(0x2e3440), srgb(0x3a3028), { span: 1.4 }),
  },
  hawk: {
    name: "hawk", habitat: "air", herd: [1, 2], walk: 9, run: 12, shy: 0, gait: "soar", stride: 0, altitude: [45, 90],
    build: () => bird(0.6, srgb(0x5a4030), srgb(0x4a3426), { span: 2.1, bill: srgb(0x30302a) }),
  },
  vulture: {
    name: "vultures", habitat: "air", herd: [2, 5], walk: 8, run: 10, shy: 0, gait: "soar", stride: 0, altitude: [60, 120],
    build: () => bird(0.8, srgb(0x2a2420), srgb(0x1e1a16), { span: 2.4, bill: srgb(0xbca888) }),
  },
  gull: {
    name: "gulls", habitat: "air", herd: [3, 7], walk: 7, run: 10, shy: 0, gait: "soar", stride: 0, altitude: [8, 26],
    build: () => bird(0.4, srgb(0xf2f2ee), srgb(0xa9b0b6), { span: 2.2 }),
  },
  duck: {
    name: "ducks", habitat: "pond", herd: [2, 6], walk: 0.5, run: 2.2, shy: 9, gait: "paddle", stride: 0,
    build: (v) => {
      const rig = bird(0.36, v > 0.5 ? srgb(0x7a6650) : srgb(0x8f8a80), srgb(0x6a5a48), { span: 1.1 });
      if (v > 0.5) (rig.root.children[1] as THREE.Mesh).geometry = paint((rig.root.children[1] as THREE.Mesh).geometry.clone(), srgb(0x1f5a32));
      rig.wings!.forEach((w) => (w.rotation.z = 0));
      return rig;
    },
  },
  heron: {
    name: "heron", habitat: "shore", herd: [1, 1], walk: 0.4, run: 6, shy: 18, gait: "wade", stride: 0.5,
    build: () => bird(0.55, srgb(0x9aa2a8), srgb(0x7d858c), { neck: 0.45, legs: 0.75, span: 1.8, bill: srgb(0xd8b040) }),
  },
  fish: {
    name: "fish", habitat: "pond", herd: [5, 12], walk: 0.8, run: 3, shy: 5, gait: "swim", stride: 0, altitude: [0.25, 1.1],
    build: (v) => fishRig(0.28 + v * 0.18, v > 0.5 ? srgb(0x8a9a7a) : srgb(0xa8aaa0)),
  },
  dolphin: {
    name: "dolphins", habitat: "sea", herd: [3, 6], walk: 6, run: 8, shy: 0, gait: "leap", stride: 0,
    build: () => cetacean(2.4, srgb(0x5a6670), srgb(0xc8ccd0)),
  },
  whale: {
    name: "whale", habitat: "sea", herd: [1, 2], walk: 2, run: 3, shy: 0, gait: "leap", stride: 0,
    build: () => cetacean(13, srgb(0x2c3238), srgb(0x8a9298)),
  },
};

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
  [Biome.Beach]: [["gull", 4], ["dolphin", 1]],
  [Biome.Ocean]: [["dolphin", 2], ["whale", 0.6], ["gull", 2]],
};
const WATERSIDE: [string, number][] = [["duck", 2], ["fish", 3], ["heron", 1]];

export interface Fauna {
  update(dt: number, viewer: THREE.Vector3, viewerSpeed: number, daylight: number, time: number): void;
  /** Names of animals currently nearby, closest first. */
  nearby(): string[];
  dispose(): void;
}

export function createFauna(scene: THREE.Scene, terrain: Terrain, seed: number): Fauna {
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
        return s.waterKind === WaterKind.Ocean && depth > (kind.name === "whale" ? 18 : 5);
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

  function spawn(viewer: THREE.Vector3) {
    // Try a few spots around the viewer; the land decides who lives there.
    for (let attempt = 0; attempt < 6; attempt++) {
      const angle = random() * Math.PI * 2;
      const dist = 60 + random() * 170;
      const x = viewer.x + Math.cos(angle) * dist;
      const z = viewer.z + Math.sin(angle) * dist;
      terrain.sample(x, z, s);
      const inland = s.waterKind === WaterKind.Pond || s.waterKind === WaterKind.River;
      const list = inland && s.water > s.height - 0.4 ? WATERSIDE : RESIDENTS[s.biome];
      if (!list) continue;
      const kind = pick(list);
      if (!suits(kind, x, z)) continue;
      const count = kind.herd[0] + Math.floor(random() * (kind.herd[1] - kind.herd[0] + 1));
      const altitude = kind.altitude ? kind.altitude[0] + random() * (kind.altitude[1] - kind.altitude[0]) : 0;
      const herd: Herd = { kind, members: [], target: new THREE.Vector2(x, z), center: new THREE.Vector2(x, z), state: "graze", timer: 3 + random() * 8, altitude, circle: random() * Math.PI * 2 };
      const spread = kind.habitat === "air" ? 6 : kind.gait === "leap" ? 8 : Math.sqrt(count) * (kind.stride + 1.2);
      for (let i = 0; i < count; i++) {
        const variant = random();
        const rig = bake(kind.build(variant));
        const scale = 0.85 + random() * 0.3;
        rig.root.scale.setScalar(scale);
        const offset = new THREE.Vector2((random() - 0.5) * spread * 2, (random() - 0.5) * spread * 2);
        const member: Member = { rig, pos: new THREE.Vector3(x + offset.x, 0, z + offset.y), heading: random() * Math.PI * 2, speed: 0, phase: random() * 10, offset, bob: random() * 10, graze: 0 };
        group.add(rig.root);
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

  function update(dt: number, viewer: THREE.Vector3, viewerSpeed: number, daylight: number, time: number) {
    spawnTimer -= dt;
    const maxHerds = 14;
    if (spawnTimer <= 0) {
      spawnTimer = 0.6;
      if (herds.length < maxHerds) spawn(viewer);
    }
    insects.update(dt, viewer, daylight, time);

    for (let h = herds.length - 1; h >= 0; h--) {
      const herd = herds[h];
      const kind = herd.kind;
      const dx = herd.center.x - viewer.x;
      const dz = herd.center.y - viewer.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 330) {
        for (const m of herd.members) disposeRig(m.rig);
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
        animateMember(herd, m, dt, moving ? speed : 0, time, daylight);
      }
    }
  }

  function animateMember(herd: Herd, m: Member, dt: number, speed: number, time: number, daylight: number) {
    const kind = herd.kind;
    const rig = m.rig;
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
    if (kind.habitat === "air" || suits(kind, nx, nz)) {
      m.pos.x = nx;
      m.pos.z = nz;
    } else {
      m.heading += Math.PI * 0.6 * dt;
      m.speed *= 0.5;
    }
    terrain.sample(m.pos.x, m.pos.z, s);
    const ground = s.height;
    m.phase += dt * (m.speed / Math.max(0.3, kind.stride)) * Math.PI;

    let y = ground;
    let pitch = 0;
    let roll = 0;
    switch (kind.gait) {
      case "walk": {
        const swing = Math.min(0.55, m.speed / (kind.walk * 2.5)) * (m.speed > kind.walk * 1.6 ? 1.25 : 1);
        rig.legs.forEach((leg, i) => (leg.rotation.x = Math.sin(m.phase + (i === 0 || i === 3 ? 0 : Math.PI)) * swing));
        y += Math.abs(Math.sin(m.phase)) * 0.04 * swing;
        const grazing = herd.state === "graze" && m.speed < 0.3 ? 1 : 0;
        m.graze += (grazing - m.graze) * Math.min(1, dt * 2);
        if (rig.neck) rig.neck.rotation.x = m.graze * 1.0 + Math.sin(time * 0.7 + m.bob) * 0.04 * (1 - m.graze);
        if (rig.tail) rig.tail.rotation.y = Math.sin(time * 3 + m.bob) * 0.3;
        break;
      }
      case "hop": {
        const hop = Math.max(0, Math.sin(m.phase));
        y += hop * Math.min(0.35, m.speed * 0.06);
        pitch = -Math.cos(m.phase) * 0.25 * Math.min(1, m.speed);
        rig.legs.forEach((leg, i) => (leg.rotation.x = (i < 2 ? -1 : 1) * hop * 0.6));
        break;
      }
      case "fly": {
        y = Math.max(ground, s.water) + herd.altitude + Math.sin(time * 1.3 + m.bob) * 1.5;
        const flap = Math.sin(time * 18 + m.bob) * 0.9;
        rig.wings?.forEach((w, i) => (w.rotation.z = (i ? -1 : 1) * flap));
        break;
      }
      case "soar": {
        y = Math.max(ground, s.water) + herd.altitude + m.offset.y * 0.5;
        const flapping = Math.sin(time * 0.4 + m.bob) > 0.7;
        const flap = flapping ? Math.sin(time * 7 + m.bob) * 0.6 : 0.08;
        rig.wings?.forEach((w, i) => (w.rotation.z = (i ? -1 : 1) * flap));
        roll = -0.35;
        break;
      }
      case "paddle": {
        y = s.water - 0.06 + Math.sin(time * 1.6 + m.bob) * 0.02;
        break;
      }
      case "wade": {
        y = ground + 0.72 * rig.root.scale.y;
        rig.legs.forEach((leg, i) => (leg.rotation.x = Math.sin(m.phase + i * Math.PI) * Math.min(0.5, m.speed)));
        break;
      }
      case "swim": {
        const depth = Math.max(0.3, s.water - ground);
        y = s.water - Math.min(depth - 0.2, herd.altitude + Math.sin(m.bob) * 0.3);
        if (rig.tail) rig.tail.rotation.y = Math.sin(time * 9 + m.bob) * 0.45;
        break;
      }
      case "leap": {
        // Long low arcs: mostly just below the surface, now and then clear of it.
        const cycle = (time * (kind.name === "whale" ? 0.08 : 0.35) + m.bob) % 1;
        const big = kind.name === "whale";
        const arc = Math.sin(cycle * Math.PI * 2);
        y = (big ? -1.6 : -0.7) + arc * (big ? 1.9 : 1.5);
        pitch = -Math.cos(cycle * Math.PI * 2) * (big ? 0.25 : 0.6);
        if (rig.tail) rig.tail.rotation.x = Math.sin(time * (big ? 1.2 : 4) + m.bob) * 0.35;
        break;
      }
    }
    rig.root.position.set(m.pos.x, y, m.pos.z);
    rig.root.rotation.set(pitch, m.heading, roll, "YXZ");
    // Animals with ground-level detail don't need to be drawn far away.
    void daylight;
  }

  const insects = createInsects(scene, terrain, random);

  return {
    update,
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

/** Butterflies and dragonflies by day, fireflies at night, all close to the viewer. */
function createInsects(scene: THREE.Scene, terrain: Terrain, random: () => number) {
  const s = newSample();
  const flyers: { rig: Rig; pos: THREE.Vector3; vel: THREE.Vector3; home: THREE.Vector3; phase: number; dragonfly: boolean }[] = [];
  const palette = [srgb(0xe8902a), srgb(0xf2e6a0), srgb(0x5a8ad8), srgb(0xffffff), srgb(0xd84a2a)];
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
        const rig = bake(insect(palette[Math.floor(random() * palette.length)], dragonfly));
        const home = viewer.clone().add(new THREE.Vector3((random() - 0.5) * 30, 0, (random() - 0.5) * 30));
        flyers.push({ rig, pos: home.clone(), vel: new THREE.Vector3(), home, phase: random() * 10, dragonfly });
        group.add(rig.root);
      }
      while (flyers.length > want) disposeRig(flyers.pop()!.rig);
      for (const f of flyers) {
        if (f.home.distanceTo(viewer) > 25) f.home.set(viewer.x + (random() - 0.5) * 30, 0, viewer.z + (random() - 0.5) * 30);
        const ground = terrain.sample(f.pos.x, f.pos.z, s).height;
        const wander = new THREE.Vector3(Math.sin(time * 1.3 + f.phase * 3), 0, Math.cos(time * 1.1 + f.phase * 2)).multiplyScalar(f.dragonfly ? 4 : 1.5);
        const pull = new THREE.Vector3(f.home.x - f.pos.x, 0, f.home.z - f.pos.z).multiplyScalar(0.05);
        f.vel.lerp(wander.add(pull), Math.min(1, dt * (f.dragonfly ? 3 : 1.5)));
        f.pos.addScaledVector(f.vel, dt);
        const hover = f.dragonfly ? 0.9 + Math.sin(time * 0.8 + f.phase) * 0.3 : 0.6 + Math.abs(Math.sin(time * 2.2 + f.phase)) * 0.9;
        f.pos.y = ground + hover;
        f.rig.root.position.copy(f.pos);
        f.rig.root.rotation.y = Math.atan2(f.vel.x, f.vel.z);
        const flap = f.dragonfly ? Math.sin(time * 60 + f.phase) * 0.3 : Math.sin(time * 16 + f.phase) * 1.1;
        f.rig.wings?.forEach((w, i) => (w.rotation.z = (i ? -1 : 1) * flap));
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
