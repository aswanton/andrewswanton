// Life in open water: schools of fish, from swirling bait balls of silversides to reef fish
// hovering over the coral, that part around a diver and pack together when a shark comes by;
// drifting particles of marine snow; and a diver's exhaled bubbles rising to the surface.
import * as THREE from "three";
import { mulberry32 } from "./noise";
import { newSample, WaterKind, type Terrain } from "./terrain";
import { WATER_GLSL, waterUniforms } from "./underwater";

interface FishSpecies {
  name: string;
  /** Body length in metres. */
  length: number;
  /** Body depth and width as fractions of length. */
  depth: number;
  width: number;
  count: [number, number];
  back: number;
  side: number;
  belly: number;
  /** Markings: horizontal stripes, vertical bars, or none. */
  marks?: { kind: "stripes" | "bars"; color: number; count: number; width: number };
  /** Fin colour. */
  fin: number;
  metal: number;
  speed: number;
  /** Reef fish stay over coral near the bottom; open-water fish school in mid-water. */
  habitat: "reef" | "open";
  /** Water temperatures (0–1) and floor depths they're found in. */
  temperature: [number, number];
  floor: [number, number];
  /** Bait-ball fish circle tightly as one. */
  swirl: number;
  /** How far apart they swim, in body lengths. */
  spacing: number;
  weight: number;
}

// Shapes and colours from field guides; sizes are typical adults.
const SPECIES: FishSpecies[] = [
  { name: "silversides", length: 0.12, depth: 0.16, width: 0.09, count: [260, 420], back: 0x4a7a8a, side: 0xc8d4d8, belly: 0xf0f2f2, fin: 0xb0c0c4, metal: 0.85, speed: 1.4, habitat: "open", temperature: [0.3, 1], floor: [6, 200], swirl: 0.35, spacing: 1.6, weight: 2 },
  { name: "bigeye trevally", length: 0.6, depth: 0.3, width: 0.1, count: [30, 60], back: 0x5a6c78, side: 0xb8c4c8, belly: 0xe8ecec, fin: 0x8a9aa0, metal: 0.75, speed: 1.2, habitat: "open", temperature: [0.55, 1], floor: [8, 200], swirl: 0.22, spacing: 1.3, weight: 1.2 },
  { name: "great barracuda", length: 1.1, depth: 0.12, width: 0.08, count: [10, 22], back: 0x4a5a5e, side: 0xbcc4c4, belly: 0xe8eae8, marks: { kind: "bars", color: 0x3a4448, count: 18, width: 0.3 }, fin: 0x5a6468, metal: 0.6, speed: 0.6, habitat: "open", temperature: [0.55, 1], floor: [6, 200], swirl: 0, spacing: 1.0, weight: 0.7 },
  { name: "blue-green chromis", length: 0.08, depth: 0.42, width: 0.12, count: [40, 90], back: 0x4ab4c8, side: 0x7ad0d4, belly: 0xb8e8e0, fin: 0x6ac0d0, metal: 0.25, speed: 0.5, habitat: "reef", temperature: [0.56, 1], floor: [1.5, 18], swirl: 0, spacing: 2.4, weight: 2 },
  { name: "anthias", length: 0.09, depth: 0.36, width: 0.11, count: [50, 110], back: 0xf07848, side: 0xf49a6a, belly: 0xd8a0c8, fin: 0xf06a40, metal: 0.15, speed: 0.6, habitat: "reef", temperature: [0.56, 1], floor: [4, 30], swirl: 0, spacing: 2.2, weight: 1.6 },
  { name: "bluestripe snapper", length: 0.3, depth: 0.34, width: 0.12, count: [20, 45], back: 0xd8b830, side: 0xf0d040, belly: 0xf4ecc8, marks: { kind: "stripes", color: 0x3a7ad8, count: 4, width: 0.25 }, fin: 0xf0c830, metal: 0.2, speed: 0.6, habitat: "reef", temperature: [0.56, 1], floor: [3, 30], swirl: 0.05, spacing: 1.2, weight: 1.2 },
  { name: "yellow tang", length: 0.17, depth: 0.62, width: 0.1, count: [8, 20], back: 0xf2d020, side: 0xf6dc30, belly: 0xf6e050, fin: 0xf2d020, metal: 0.1, speed: 0.5, habitat: "reef", temperature: [0.58, 1], floor: [1.5, 20], swirl: 0, spacing: 2.6, weight: 0.9 },
  { name: "Atlantic herring", length: 0.25, depth: 0.2, width: 0.09, count: [140, 260], back: 0x2e5a70, side: 0xb8c8d0, belly: 0xeef0f0, fin: 0x90a4ac, metal: 0.85, speed: 1.1, habitat: "open", temperature: [0.08, 0.55], floor: [6, 200], swirl: 0.25, spacing: 1.4, weight: 2.2 },
  { name: "pollock", length: 0.5, depth: 0.2, width: 0.1, count: [25, 50], back: 0x4a5a3c, side: 0x9aa08a, belly: 0xd8dacc, fin: 0x6a7058, metal: 0.4, speed: 0.8, habitat: "reef", temperature: [0.08, 0.55], floor: [4, 40], swirl: 0.08, spacing: 1.5, weight: 1.2 },
];

/** A fish: a lofted body from tail (z = −L/2) to nose (z = +L/2), forked tail, dorsal and pectoral fins. */
function fishGeometry(sp: FishSpecies) {
  const positions: number[] = [];
  const normals: number[] = [];
  const along: number[] = [];
  const fin: number[] = [];
  const index: number[] = [];
  const L = 1; // unit length; instances are scaled
  const stations = 11;
  const radial = 10;
  const H = sp.depth * 0.5;
  const W = sp.width * 0.5;
  const shape = (t: number) => {
    // t: 0 tail .. 1 nose. A narrow caudal peduncle, the deepest point about 60% of the way forward.
    const body = Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, (t - 0.1) / 0.9)) ** 0.85), 0.75);
    const peduncle = 0.18 + 0.82 * THREE.MathUtils.smoothstep(t, 0.08, 0.35);
    return Math.max(0.04, body * peduncle);
  };
  for (let i = 0; i < stations; i++) {
    const t = 0.06 + (i / (stations - 1)) * 0.94;
    const z = (t - 0.5) * L;
    const k = shape(t);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const nx = Math.sin(a);
      const ny = Math.cos(a);
      // Flatter belly than back.
      const h = ny > 0 ? H * k : H * k * 0.85;
      positions.push(nx * W * k, ny * h, z);
      const n = new THREE.Vector3(nx / Math.max(W, 1e-3), ny / Math.max(h, 1e-3), 0).normalize();
      normals.push(n.x, n.y, n.z);
      along.push(t);
      fin.push(0);
    }
  }
  for (let i = 0; i < stations - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j;
      index.push(a, a + radial + 1, a + 1, a + 1, a + radial + 1, a + radial + 2);
    }
  }
  // Nose cap.
  const noseCenter = positions.length / 3;
  positions.push(0, 0, 0.5 * L + 0.01);
  normals.push(0, 0, 1);
  along.push(1);
  fin.push(0);
  const lastRing = (stations - 1) * (radial + 1);
  for (let j = 0; j < radial; j++) index.push(lastRing + j, noseCenter, lastRing + j + 1);
  // Flat fins (drawn double-sided).
  const flat = (pts: [number, number, number, number][]) => {
    const start = positions.length / 3;
    for (const [x, y, z, t] of pts) {
      positions.push(x, y, z);
      normals.push(1, 0, 0);
      along.push(t);
      fin.push(1);
    }
    for (let i = 1; i < pts.length - 1; i++) index.push(start, start + i, start + i + 1);
  };
  const tz = (t: number) => (t - 0.5) * L;
  const ped = H * shape(0.08);
  // Forked tail.
  flat([[0, ped * 0.6, tz(0.08), 0.08], [0, H * 0.95, tz(-0.06), 0], [0, H * 0.25, tz(0.0), 0.02], [0, 0, tz(0.03), 0.03], [0, -H * 0.25, tz(0.0), 0.02], [0, -H * 0.9, tz(-0.06), 0], [0, -ped * 0.6, tz(0.08), 0.08]]);
  // Dorsal fin.
  flat([[0, H * shape(0.62) * 0.95, tz(0.62), 0.62], [0, H * shape(0.5) + H * 0.42, tz(0.48), 0.48], [0, H * shape(0.3) + H * 0.2, tz(0.28), 0.28], [0, H * shape(0.3) * 0.9, tz(0.28), 0.28]]);
  // Anal fin.
  flat([[0, -H * shape(0.42) * 0.8, tz(0.42), 0.42], [0, -H * shape(0.34) - H * 0.25, tz(0.3), 0.3], [0, -H * shape(0.25) * 0.8, tz(0.25), 0.25]]);
  // Pectoral fins.
  for (const sx of [-1, 1]) {
    const x = sx * W * shape(0.72) * 0.9;
    flat([[x, -H * 0.2, tz(0.74), 0.74], [x + sx * W * 0.9, -H * 0.45, tz(0.6), 0.6], [x + sx * W * 0.3, -H * 0.35, tz(0.6), 0.6]]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute("along", new THREE.Float32BufferAttribute(along, 1));
  g.setAttribute("fin", new THREE.Float32BufferAttribute(fin, 1));
  g.setIndex(index);
  g.computeBoundingSphere();
  return g;
}

function fishMaterial(sp: FishSpecies, time: { value: number }) {
  const material = new THREE.MeshStandardMaterial({ roughness: sp.metal > 0.5 ? 0.22 : 0.45, metalness: sp.metal, side: THREE.DoubleSide });
  material.envMapIntensity = 1.2;
  const col = (hex: number) => new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
  const marks = sp.marks;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uTime: time,
      uBack: { value: col(sp.back) },
      uSide: { value: col(sp.side) },
      uBelly: { value: col(sp.belly) },
      uFin: { value: col(sp.fin) },
      uMark: { value: col(marks?.color ?? sp.side) },
      uMarks: { value: new THREE.Vector3(marks ? (marks.kind === "stripes" ? 1 : 2) : 0, marks?.count ?? 0, marks?.width ?? 0) },
      uDepthRatio: { value: sp.depth * 0.5 },
    });
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uTime;
        attribute float along;
        attribute float fin;
        attribute vec2 aSwim;
        varying vec3 vFishLocal;
        varying float vFin;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vFishLocal = position;
        vFin = fin;
        // Swimming: a wave runs down the body to the tail, growing towards the back.
        float back = 1.0 - along;
        float wave = sin(uTime * aSwim.y - back * 5.5 + aSwim.x);
        transformed.x += wave * 0.11 * back * back;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform vec3 uBack;
        uniform vec3 uSide;
        uniform vec3 uBelly;
        uniform vec3 uFin;
        uniform vec3 uMark;
        uniform vec3 uMarks;
        uniform float uDepthRatio;
        varying vec3 vFishLocal;
        varying float vFin;`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        {
          // Countershading: dark back, pale belly, as almost every fish has.
          float h = vFishLocal.y / max(uDepthRatio, 1e-3);
          vec3 c = mix(uBelly, uSide, smoothstep(-0.7, -0.05, h));
          c = mix(c, uBack, smoothstep(0.15, 0.75, h));
          float t = vFishLocal.z + 0.5;
          if (uMarks.x > 0.5 && uMarks.x < 1.5) {
            // Horizontal stripes along the flank.
            float s = fract(h * uMarks.y * 0.5 + 0.5);
            c = mix(c, uMark, (1.0 - smoothstep(uMarks.z * 0.5, uMarks.z * 0.5 + 0.08, abs(s - 0.5))) * smoothstep(0.85, 0.2, abs(h)) * step(0.12, t));
          } else if (uMarks.x > 1.5) {
            // Vertical bars, on the upper flank.
            float s = fract(t * uMarks.y);
            c = mix(c, uMark, (1.0 - smoothstep(uMarks.z * 0.5, uMarks.z * 0.5 + 0.1, abs(s - 0.5))) * smoothstep(-0.2, 0.4, h) * step(0.15, t) * step(t, 0.82));
          }
          // Head a shade darker, and the eye.
          vec2 eye = vec2(vFishLocal.z - 0.4, h - 0.15);
          c = mix(c, vec3(0.02), 1.0 - smoothstep(0.022, 0.03, length(eye * vec2(1.0, uDepthRatio))));
          c = mix(c, uFin, vFin);
          diffuseColor.rgb = c;
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.6, vFin);`,
      )
      .replace(
        "#include <metalnessmap_fragment>",
        `#include <metalnessmap_fragment>
        // Silver flanks are mirror-like guanine; backs and fins less so.
        metalnessFactor *= (1.0 - vFin) * smoothstep(0.9, 0.2, vFishLocal.y / max(uDepthRatio, 1e-3));`,
      );
  };
  material.customProgramCacheKey = () => `fish|${sp.name}`;
  return material;
}

interface School {
  sp: FishSpecies;
  mesh: THREE.InstancedMesh;
  n: number;
  pos: Float32Array;
  vel: Float32Array;
  slot: Float32Array;
  size: Float32Array;
  center: THREE.Vector3;
  centerVel: THREE.Vector3;
  target: THREE.Vector3;
  home: THREE.Vector3;
  timer: number;
  swirl: number;
  /** 1 when the school is scared together (a shark near). */
  fear: number;
}

export interface SeaLife {
  update(dt: number, camera: THREE.PerspectiveCamera, time: number, underwater: boolean, swimSpeed: number, predators: THREE.Vector3[], pixelScale: number): void;
  /** A breath out: a burst of bubbles from the diver. */
  exhale(camera: THREE.Camera, amount: number): void;
  /** Names of the fish schools in sight. */
  nearby(viewer: THREE.Vector3): string[];
  dispose(): void;
}

export function createSeaLife(scene: THREE.Scene, terrain: Terrain, seed: number, lowEnd: boolean): SeaLife {
  const random = mulberry32(seed ^ 0xf15f);
  const group = new THREE.Group();
  scene.add(group);
  const time = { value: 0 };
  const geometries = SPECIES.map((sp) => fishGeometry(sp));
  const materials = SPECIES.map((sp) => fishMaterial(sp, time));
  const schools: School[] = [];
  const maxSchools = lowEnd ? 5 : 9;
  const s = newSample();
  let spawnTimer = 0;

  /** Spawns a school somewhere near the viewer, usually ahead of them where it will be seen. */
  function spawnSchool(viewer: THREE.Vector3, heading: number) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const a = random() < 0.75 ? heading + (random() - 0.5) * 1.6 : random() * Math.PI * 2;
      const d = 6 + random() * 20;
      const x = viewer.x + Math.cos(a) * d;
      const z = viewer.z + Math.sin(a) * d;
      terrain.sample(x, z, s);
      if (s.waterKind !== WaterKind.Ocean) continue;
      const floor = s.water - s.height;
      const options = SPECIES.map((sp, i) => ({ sp, i })).filter(({ sp }) => s.temperature >= sp.temperature[0] && s.temperature <= sp.temperature[1] && floor >= sp.floor[0] && floor <= sp.floor[1]);
      if (!options.length) continue;
      const total = options.reduce((sum, o) => sum + o.sp.weight, 0);
      let roll = random() * total;
      let pick = options[0];
      for (const o of options) {
        roll -= o.sp.weight;
        if (roll <= 0) {
          pick = o;
          break;
        }
      }
      const sp = pick.sp;
      const n = Math.round((sp.count[0] + random() * (sp.count[1] - sp.count[0])) * (lowEnd ? 0.6 : 1));
      const y = sp.habitat === "reef" ? s.height + 1 + random() * Math.min(3, floor * 0.4) : s.water - Math.min(floor - 2, 3 + random() * Math.min(12, floor * 0.5));
      const center = new THREE.Vector3(x, y, z);
      const mesh = new THREE.InstancedMesh(geometries[pick.i], materials[pick.i], n);
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      const swim = new Float32Array(n * 2);
      const pos = new Float32Array(n * 3);
      const vel = new Float32Array(n * 3);
      const slot = new Float32Array(n * 3);
      const size = new Float32Array(n);
      // Slots fill an ellipsoid (a ball for bait fish, a flatter cloud for reef fish).
      const radius = Math.cbrt(n) * sp.length * sp.spacing * 0.75;
      const flat = sp.habitat === "reef" ? 0.45 : sp.swirl > 0.1 ? 0.8 : 0.55;
      for (let i = 0; i < n; i++) {
        let px = 0;
        let py = 0;
        let pz = 0;
        do {
          px = random() * 2 - 1;
          py = random() * 2 - 1;
          pz = random() * 2 - 1;
        } while (px * px + py * py + pz * pz > 1);
        // Bait balls are hollow-ish: fish crowd the outside.
        const shell = sp.swirl > 0.1 ? 0.55 + 0.45 * Math.cbrt(random()) : 1;
        const len = Math.hypot(px, py, pz) || 1;
        const r = sp.swirl > 0.1 ? shell / len * Math.min(1, len * 3) : 1;
        slot[i * 3] = px * r * radius;
        slot[i * 3 + 1] = py * r * radius * flat;
        slot[i * 3 + 2] = pz * r * radius;
        pos[i * 3] = x + slot[i * 3];
        pos[i * 3 + 1] = y + slot[i * 3 + 1];
        pos[i * 3 + 2] = z + slot[i * 3 + 2];
        size[i] = sp.length * (0.8 + random() * 0.4);
        swim[i * 2] = random() * 6.28;
        swim[i * 2 + 1] = (8 + random() * 3) * Math.min(2.2, 0.35 / Math.sqrt(sp.length));
      }
      mesh.geometry = mesh.geometry.clone();
      mesh.geometry.setAttribute("aSwim", new THREE.InstancedBufferAttribute(swim, 2));
      group.add(mesh);
      schools.push({ sp, mesh, n, pos, vel, slot, size, center, centerVel: new THREE.Vector3(), target: center.clone(), home: center.clone(), timer: 0, swirl: random() * 6.28, fear: 0 });
      return;
    }
  }

  function removeSchool(i: number) {
    const school = schools[i];
    school.mesh.removeFromParent();
    school.mesh.geometry.dispose();
    school.mesh.dispose();
    schools.splice(i, 1);
  }

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler(0, 0, 0, "YXZ");
  const p3 = new THREE.Vector3();
  const sc = new THREE.Vector3();
  const tmp = new THREE.Vector3();

  function chooseTarget(school: School) {
    const sp = school.sp;
    for (let k = 0; k < 6; k++) {
      const range = sp.habitat === "reef" ? 9 : 30;
      const x = school.home.x + (random() - 0.5) * range * 2;
      const z = school.home.z + (random() - 0.5) * range * 2;
      terrain.sample(x, z, s);
      if (s.waterKind !== WaterKind.Ocean) continue;
      const floor = s.water - s.height;
      if (floor < sp.floor[0] * 0.7) continue;
      const y = sp.habitat === "reef" ? s.height + 0.8 + random() * Math.min(3.5, floor * 0.45) : s.water - Math.min(floor - 2, 2.5 + random() * Math.min(14, floor * 0.6));
      school.target.set(x, y, z);
      return;
    }
  }

  function updateSchool(school: School, dt: number, viewer: THREE.Vector3, predators: THREE.Vector3[]) {
    const sp = school.sp;
    // The school as a whole wanders between spots, and keeps its distance from a diver.
    school.timer -= dt;
    if (school.timer <= 0 || school.center.distanceTo(school.target) < 1.5) {
      chooseTarget(school);
      school.timer = 8 + random() * 14;
    }
    tmp.subVectors(school.target, school.center);
    const cruise = sp.speed * (sp.habitat === "reef" ? 0.35 : 0.6);
    if (tmp.lengthSq() > 0.01) tmp.setLength(cruise);
    // Shy of the diver: the whole school drifts away, fast if you rush at it.
    const toViewer = p3.subVectors(school.center, viewer);
    const dv = toViewer.length();
    const shy = sp.habitat === "reef" ? 3.5 : 6;
    if (dv < shy * 2) tmp.addScaledVector(toViewer.normalize(), (shy * 2 - dv) * 0.35);
    let threat: THREE.Vector3 | null = null;
    let threatDist = 14;
    for (const p of predators) {
      const d = p.distanceTo(school.center);
      if (d < threatDist) {
        threat = p;
        threatDist = d;
      }
    }
    school.fear += ((threat ? 1 : 0) - school.fear) * Math.min(1, dt * 1.5);
    if (threat) tmp.add(p3.subVectors(school.center, threat).setLength(sp.speed * 1.5));
    school.centerVel.lerp(tmp, Math.min(1, dt * 0.6));
    school.center.addScaledVector(school.centerVel, dt);
    terrain.sample(school.center.x, school.center.z, s);
    school.center.y = Math.min(s.water - 0.8, Math.max(s.height + 0.6, school.center.y));
    school.swirl += dt * sp.swirl * (1 + school.fear * 1.5);

    const cosS = Math.cos(school.swirl);
    const sinS = Math.sin(school.swirl);
    const tight = 1 - school.fear * 0.35;
    const maxSpeed = sp.speed * (1.6 + school.fear * 1.2);
    const { pos, vel, slot, n } = school;
    const ground = s.height;
    const surface = s.water;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      // Where this fish wants to be: its place in the school, turning with the swirl.
      const sx = slot[o] * cosS - slot[o + 2] * sinS;
      const sz = slot[o] * sinS + slot[o + 2] * cosS;
      const gx = school.center.x + sx * tight;
      const gy = school.center.y + slot[o + 1] * tight;
      const gz = school.center.z + sz * tight;
      let ax = (gx - pos[o]) * 1.6 + (school.centerVel.x - vel[o]) * 0.9;
      let ay = (gy - pos[o + 1]) * 1.6 + (school.centerVel.y - vel[o + 1]) * 0.9;
      let az = (gz - pos[o + 2]) * 1.6 + (school.centerVel.z - vel[o + 2]) * 0.9;
      // In a swirl, fish swim round the ball rather than holding still.
      if (sp.swirl > 0) {
        ax += -sz * sp.swirl * 2.2;
        az += sx * sp.swirl * 2.2;
      }
      // Part around the diver: a bubble of open water a couple of metres across.
      const dx = pos[o] - viewer.x;
      const dy = pos[o + 1] - viewer.y;
      const dz = pos[o + 2] - viewer.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      const clear = 2.4 + sp.length * 4;
      if (d2 < clear * clear) {
        const d = Math.sqrt(d2) + 1e-3;
        const push = ((clear - d) / clear) * 14;
        ax += (dx / d) * push;
        ay += (dy / d) * push;
        az += (dz / d) * push;
      }
      if (threat) {
        const tx = pos[o] - threat.x;
        const ty = pos[o + 1] - threat.y;
        const tz = pos[o + 2] - threat.z;
        const td = Math.hypot(tx, ty, tz) + 1e-3;
        if (td < 4) {
          const push = ((4 - td) / 4) * 22;
          ax += (tx / td) * push;
          ay += (ty / td) * push;
          az += (tz / td) * push;
        }
      }
      // Keep apart from the next fish in the school.
      const j = ((i + 1) % n) * 3;
      const nx = pos[o] - pos[j];
      const ny = pos[o + 1] - pos[j + 1];
      const nz = pos[o + 2] - pos[j + 2];
      const nd2 = nx * nx + ny * ny + nz * nz;
      const minGap = sp.length * 0.8;
      if (nd2 < minGap * minGap && nd2 > 1e-8) {
        const nd = Math.sqrt(nd2);
        const push = ((minGap - nd) / minGap) * 6;
        ax += (nx / nd) * push;
        ay += (ny / nd) * push;
        az += (nz / nd) * push;
      }
      vel[o] += ax * dt;
      vel[o + 1] += ay * dt;
      vel[o + 2] += az * dt;
      const sp2 = Math.hypot(vel[o], vel[o + 1], vel[o + 2]);
      if (sp2 > maxSpeed) {
        const k = maxSpeed / sp2;
        vel[o] *= k;
        vel[o + 1] *= k;
        vel[o + 2] *= k;
      }
      // Fish always keep a little way on: they glide forward, never hang backwards.
      pos[o] += vel[o] * dt;
      pos[o + 1] += vel[o + 1] * dt;
      pos[o + 2] += vel[o + 2] * dt;
      pos[o + 1] = Math.min(surface - 0.25, Math.max(ground + 0.25, pos[o + 1]));

      const hx = vel[o];
      const hz = vel[o + 2];
      const horizontal = Math.hypot(hx, hz);
      e.set(-Math.atan2(vel[o + 1], Math.max(horizontal, 0.05)) * 0.8, Math.atan2(hx, hz), 0);
      q.setFromEuler(e);
      p3.set(pos[o], pos[o + 1], pos[o + 2]);
      sc.setScalar(school.size[i]);
      m4.compose(p3, q, sc);
      school.mesh.setMatrixAt(i, m4);
    }
    school.mesh.instanceMatrix.needsUpdate = true;
  }

  // ---------- Marine snow ----------
  // Specks of organic matter drifting in the water: they show the water as a volume, and
  // light up when you look towards the sun.
  const snowCount = lowEnd ? 1500 : 3500;
  const snowGeometry = new THREE.BufferGeometry();
  {
    const p = new Float32Array(snowCount * 3);
    const r = new Float32Array(snowCount);
    for (let i = 0; i < snowCount; i++) {
      p[i * 3] = random() * 26;
      p[i * 3 + 1] = random() * 26;
      p[i * 3 + 2] = random() * 26;
      r[i] = random();
    }
    snowGeometry.setAttribute("position", new THREE.BufferAttribute(p, 3));
    snowGeometry.setAttribute("seed", new THREE.BufferAttribute(r, 1));
  }
  const pointUniforms = { uScale: { value: 500 }, uCam: { value: new THREE.Vector3() }, uTime: time };
  const additive = (material: THREE.ShaderMaterial) => {
    material.transparent = true;
    material.depthWrite = false;
    material.blending = THREE.CustomBlending;
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.OneFactor;
    // Keep the alpha the post-processing reads.
    material.blendSrcAlpha = THREE.ZeroFactor;
    material.blendDstAlpha = THREE.OneFactor;
    return material;
  };
  const snowMaterial = additive(
    new THREE.ShaderMaterial({
      uniforms: { ...waterUniforms, ...pointUniforms },
      vertexShader: /* glsl */ `
        uniform float uScale;
        uniform vec3 uCam;
        uniform float uTime;
        attribute float seed;
        varying float vFade;
        varying vec3 vDir;
        varying float vDist;
        void main() {
          // Wrap a 26 m box of specks around the camera, slowly sinking and drifting.
          vec3 drift = vec3(sin(uTime * 0.11 + seed * 20.0) * 0.4, -uTime * 0.02 * (0.5 + seed), cos(uTime * 0.09 + seed * 13.0) * 0.4);
          vec3 p = mod(position + drift - uCam + 13.0, 26.0) - 13.0 + uCam;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float dist = -mv.z;
          vDist = length(mv.xyz);
          vDir = normalize(p - uCam);
          vFade = smoothstep(13.0, 6.0, length(p - uCam)) * smoothstep(0.3, 1.2, dist) * step(p.y, 0.0);
          gl_PointSize = clamp(uScale * (0.012 + seed * 0.02) / max(dist, 0.1), 1.0, 6.0);
        }`,
      fragmentShader: /* glsl */ `
        ${WATER_GLSL}
        uniform vec3 uCam;
        varying float vFade;
        varying vec3 vDir;
        varying float vDist;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.1, length(d)) * vFade;
          if (a < 0.01) discard;
          // Each speck scatters the light around it, most when backlit by the sun.
          float g = 0.7;
          float cosT = dot(vDir, uwSunDir);
          float hg = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * cosT, 1.5);
          vec3 c = uwInscatter(vDir, -uCam.y) * 0.9 + uwSunCol * hg * 0.05 * exp(-uwKd * max(-uCam.y, 0.0) / max(uwSunDir.y, 0.3));
          c *= exp(-uwSigma * vDist);
          gl_FragColor = vec4(c * a, 0.0);
        }`,
    }),
  );
  const snow = new THREE.Points(snowGeometry, snowMaterial);
  snow.frustumCulled = false;
  snow.layers.set(1);
  snow.renderOrder = 6;
  scene.add(snow);

  // ---------- Bubbles ----------
  const bubbleMax = 160;
  const bubblePos = new Float32Array(bubbleMax * 3);
  const bubbleSize = new Float32Array(bubbleMax);
  const bubbleVel = new Float32Array(bubbleMax * 3);
  const bubbleLife = new Float32Array(bubbleMax);
  const bubbleGeometry = new THREE.BufferGeometry();
  bubbleGeometry.setAttribute("position", new THREE.BufferAttribute(bubblePos, 3));
  bubbleGeometry.setAttribute("size", new THREE.BufferAttribute(bubbleSize, 1));
  const bubbleMaterial = additive(
    new THREE.ShaderMaterial({
      uniforms: { ...waterUniforms, ...pointUniforms },
      vertexShader: /* glsl */ `
        uniform float uScale;
        attribute float size;
        varying vec3 vDir;
        varying float vDist;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          vDist = length(mv.xyz);
          vDir = normalize((inverse(viewMatrix) * vec4(normalize(mv.xyz), 0.0)).xyz);
          gl_PointSize = size > 0.0 ? clamp(uScale * size / max(-mv.z, 0.05), 1.5, 90.0) : 0.0;
        }`,
      fragmentShader: /* glsl */ `
        ${WATER_GLSL}
        uniform vec3 uCam;
        varying vec3 vDir;
        varying float vDist;
        void main() {
          vec2 d = (gl_PointCoord - 0.5) * 2.0;
          float r = length(d);
          if (r > 1.0) discard;
          // A bubble is a mirror at its rim (total internal reflection) and clear in the middle.
          float rim = smoothstep(0.55, 0.95, r) * (1.0 - smoothstep(0.95, 1.0, r));
          float glint = smoothstep(0.3, 0.0, length(d - vec2(-0.35, 0.4)));
          vec3 light = uwInscatter(vec3(0.0, 1.0, 0.0), -uCam.y) * 2.5 + uwSunCol * 0.15;
          vec3 c = light * (rim * 0.9 + glint * 1.5) * exp(-uwSigma * vDist);
          gl_FragColor = vec4(c, 0.0);
        }`,
    }),
  );
  const bubbles = new THREE.Points(bubbleGeometry, bubbleMaterial);
  bubbles.frustumCulled = false;
  bubbles.layers.set(1);
  bubbles.renderOrder = 7;
  scene.add(bubbles);
  let nextBubble = 0;
  let breath = 2;

  function exhale(camera: THREE.Camera, amount: number) {
    const count = Math.round((14 + random() * 14) * amount);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    for (let k = 0; k < count; k++) {
      const i = nextBubble;
      nextBubble = (nextBubble + 1) % bubbleMax;
      // From the regulator, just below and in front of the mouth, then up past the face.
      bubblePos[i * 3] = camera.position.x + fwd.x * 0.25 + (random() - 0.5) * 0.12;
      bubblePos[i * 3 + 1] = camera.position.y - 0.18 + (random() - 0.5) * 0.08;
      bubblePos[i * 3 + 2] = camera.position.z + fwd.z * 0.25 + (random() - 0.5) * 0.12;
      const big = random();
      bubbleSize[i] = 0.003 + big * big * 0.016;
      bubbleVel[i * 3] = (random() - 0.5) * 0.25;
      bubbleVel[i * 3 + 1] = 0.25 + bubbleSize[i] * 25 + random() * 0.15;
      bubbleVel[i * 3 + 2] = (random() - 0.5) * 0.25;
      bubbleLife[i] = 1;
    }
  }

  function updateBubbles(dt: number, t: number) {
    for (let i = 0; i < bubbleMax; i++) {
      if (bubbleLife[i] <= 0) continue;
      const o = i * 3;
      // Rising and wobbling; expanding slightly as the pressure falls.
      bubblePos[o] += (bubbleVel[o] + Math.sin(t * 9 + i) * 0.08) * dt;
      bubblePos[o + 1] += bubbleVel[o + 1] * dt;
      bubblePos[o + 2] += (bubbleVel[o + 2] + Math.cos(t * 7 + i * 1.3) * 0.08) * dt;
      bubbleVel[o] *= 1 - dt * 1.5;
      bubbleVel[o + 2] *= 1 - dt * 1.5;
      bubbleSize[i] *= 1 + dt * 0.02;
      if (bubblePos[o + 1] > -0.05) {
        bubbleLife[i] = 0;
        bubbleSize[i] = 0;
      }
    }
    bubbleGeometry.attributes.position.needsUpdate = true;
    bubbleGeometry.attributes.size.needsUpdate = true;
  }

  return {
    update(dt, camera, t, underwater, swimSpeed, predators, pixelScale) {
      time.value = t;
      pointUniforms.uCam.value.copy(camera.position);
      pointUniforms.uScale.value = pixelScale;
      const viewer = camera.position;
      terrain.sample(viewer.x, viewer.z, s);
      const inSea = s.waterKind === WaterKind.Ocean && s.water - s.height > 1.5 && viewer.y < 3;
      snow.visible = underwater;
      bubbles.visible = underwater;
      if (underwater) {
        breath -= dt;
        if (breath <= 0) {
          // A breath every four seconds or so; quicker when working hard.
          breath = 3.4 + random() * 1.4 - Math.min(1.2, swimSpeed * 0.3);
          exhale(camera, 1);
        }
      }
      updateBubbles(dt, t);
      // Schools.
      for (let i = schools.length - 1; i >= 0; i--) {
        if (!inSea || schools[i].center.distanceTo(viewer) > (underwater ? 60 : 95)) removeSchool(i);
      }
      if (inSea) {
        spawnTimer -= dt;
        if (spawnTimer <= 0 && schools.length < maxSchools) {
          spawnTimer = 0.6;
          camera.getWorldDirection(tmp);
          spawnSchool(viewer, Math.atan2(tmp.z, tmp.x));
        }
      }
      for (const school of schools) {
        const far = school.center.distanceTo(viewer) > 70;
        school.mesh.visible = !far;
        if (!far || Math.random() < 0.1) updateSchool(school, far ? dt * 10 : dt, viewer, predators);
      }
    },
    exhale,
    nearby(viewer) {
      return schools
        .filter((sch) => sch.center.distanceTo(viewer) < 30)
        .sort((a, b) => a.center.distanceTo(viewer) - b.center.distanceTo(viewer))
        .map((sch) => sch.sp.name);
    },
    dispose() {
      while (schools.length) removeSchool(0);
      scene.remove(group, snow, bubbles);
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      snowGeometry.dispose();
      snowMaterial.dispose();
      bubbleGeometry.dispose();
      bubbleMaterial.dispose();
    },
  };
}
