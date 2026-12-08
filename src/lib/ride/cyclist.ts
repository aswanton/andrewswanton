// A randomly kitted rider on a road bike set up to fit them.
//
// The body is one smooth skinned mesh shaped from anatomy (rider-shape.ts). Every frame a
// skeleton is solved from the pedals and the bars (rider-fit.ts):
// - ankles flex through the stroke;
// - hips rock and shoulders breathe;
// - the rider moves between the hoods, tops and drops;
// - on steep climbs they stand and the bike rocks under them.
// Bike frame: forward is −Z, up is +Y, the rider's right is +X; the tyres touch y = 0.
import * as THREE from "three";
import { sunglasses } from "./glasses";
import { createBike } from "./bike";
import { BIND_INPUT, B, BONE_COUNT, fitRider, solvePose, type Body, type Frame3, type Pose, type PoseInput } from "./rider-fit";
import { buildRider, type HelmetMesh, type KitMesh, type RiderMeshes } from "./rider-shape";

export type KitPattern = "stripes" | "hoops" | "panels" | "chevron" | "fade" | "sash" | "split";

export interface CyclistLook {
  pattern: KitPattern;
  kit: [string, string, string];
  shorts: string;
  skin: string;
  hair: string;
  /** Iris colour (missing from looks saved before eyes had one). */
  eyes?: string;
  helmet: string;
  helmetAccent: string;
  lenses: string;
  socks: string;
  shoes: string;
  gloves: string;
  frameStyle: "round" | "aero";
  frame: string;
  frameAccent: string;
  wheels: "shallow" | "deep" | "disc";
  rims: string;
  tape: string;
  saddle: string;
  bottle: string;
  body: Body;
}

const PALETTES: [string, string, string][] = [
  ["#0f2a4a", "#e94f37", "#f6f7eb"],
  ["#111111", "#f2c14e", "#ffffff"],
  ["#1b998b", "#f8f1e5", "#2d3047"],
  ["#c3423f", "#fde74c", "#211a1e"],
  ["#5b2a86", "#9bc53d", "#ffffff"],
  ["#f4f1de", "#e07a5f", "#3d405b"],
  ["#0b6e4f", "#f2f4f3", "#fa8334"],
  ["#2e86ab", "#f6ae2d", "#f6f6f6"],
  ["#14213d", "#fca311", "#e5e5e5"],
  ["#ff6f91", "#2b2d42", "#ffffff"],
  ["#d00000", "#ffffff", "#03071e"],
  ["#264653", "#e9c46a", "#f4a261"],
  ["#00a6a6", "#efca08", "#08415c"],
  ["#ef476f", "#118ab2", "#ffd166"],
  ["#e5e5e5", "#1d3557", "#e63946"],
  ["#283618", "#dda15e", "#fefae0"],
];
const FRAMES = ["#111111", "#f2f2f2", "#b3001b", "#0d3b66", "#1b4332", "#f77f00", "#6a4c93", "#c9a227", "#00a6ed", "#7d8597", "#ff006e", "#3a5a40"];
const ACCENTS = ["#ffffff", "#111111", "#e63946", "#ffd166", "#06d6a0", "#118ab2", "#ff9f1c", "#c0c0c0"];
const PATTERNS: KitPattern[] = ["stripes", "hoops", "panels", "chevron", "fade", "sash", "split"];

function rng(seed: number) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * The rider: a lean pro triathlete's build (1.77 m, about 66 kg) with an angular face, short
 * dark-brown hair, light stubble, brown eyes and skin tanned from training outside.
 */
export const ATHLETE: Body = { height: 1.77, build: 0.95, form: "m", posture: 0.6, hair: "short", beard: "stubble" };
const ATHLETE_SKIN = "#d6a27c";
const ATHLETE_HAIR = "#2b1e16";
const ATHLETE_EYES = "#4a3222";

export function randomLook(seed: number): CyclistLook {
  const r = rng(seed * 7919 + 13);
  const pick = <T,>(list: T[]) => list[Math.floor(r() * list.length)];
  const palette = [...pick(PALETTES)] as [string, string, string];
  if (r() < 0.5) [palette[0], palette[1]] = [palette[1], palette[0]];
  const darkShorts = r() < 0.65;
  const frame = r() < 0.4 ? palette[Math.floor(r() * 2)] : pick(FRAMES);
  // The rider is always the same athlete; only the kit and bike change.
  const body = ATHLETE;
  return {
    pattern: pick(PATTERNS),
    kit: palette,
    shorts: darkShorts ? "#141416" : palette[0],
    skin: ATHLETE_SKIN,
    hair: ATHLETE_HAIR,
    eyes: ATHLETE_EYES,
    helmet: r() < 0.5 ? palette[r() < 0.5 ? 0 : 2] : pick(["#ffffff", "#111111", "#e5e5e5"]),
    helmetAccent: palette[1],
    lenses: pick(["#1a1a1a", "#3b82f6", "#ef4444", "#f59e0b", "#a855f7", "#10b981"]),
    socks: r() < 0.5 ? "#f4f4f4" : r() < 0.5 ? "#111111" : palette[1],
    shoes: pick(["#f4f4f4", "#111111", palette[1], "#c9c9c9"]),
    gloves: r() < 0.6 ? "#161616" : r() < 0.5 ? palette[0] : "#efefef",
    frameStyle: r() < 0.55 ? "aero" : "round",
    frame,
    frameAccent: pick(ACCENTS),
    wheels: r() < 0.35 ? "shallow" : r() < 0.8 ? "deep" : "disc",
    rims: r() < 0.8 ? "#151515" : "#d0d0d0",
    tape: r() < 0.5 ? "#151515" : r() < 0.5 ? "#f2f2f2" : palette[1],
    saddle: r() < 0.75 ? "#151515" : "#f2f2f2",
    bottle: pick(["#f2f2f2", "#151515", palette[0], palette[1]]),
    body,
  };
}


// ---------- Meshes, built in a worker ----------

let worker: Worker | null = null;
let workerFailed = false;
let nextJob = 1;
const jobs = new Map<number, { body: Body; resolve: (m: RiderMeshes) => void }>();

function buildHere(body: Body) {
  const fit = fitRider(body);
  return buildRider(fit, solvePose(fit, BIND_INPUT));
}

function requestMeshes(body: Body): Promise<RiderMeshes> {
  if (!workerFailed && !worker) {
    try {
      worker = new Worker(new URL("./rider-worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<{ id: number; meshes: RiderMeshes }>) => {
        jobs.get(event.data.id)?.resolve(event.data.meshes);
        jobs.delete(event.data.id);
      };
      worker.onerror = () => {
        // No worker after all: finish anything waiting on this thread.
        workerFailed = true;
        worker = null;
        for (const [id, job] of jobs) {
          jobs.delete(id);
          job.resolve(buildHere(job.body));
        }
      };
    } catch {
      workerFailed = true;
    }
  }
  if (!worker) return new Promise((resolve) => setTimeout(() => resolve(buildHere(body)), 0));
  const id = nextJob++;
  return new Promise((resolve) => {
    jobs.set(id, { body, resolve });
    worker!.postMessage({ id, body });
  });
}

function kitGeometry(m: KitMesh) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(m.positions, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(m.normals, 3));
  g.setAttribute("aKit", new THREE.BufferAttribute(m.kit, 4));
  g.setAttribute("aPat", new THREE.BufferAttribute(m.pat, 4));
  g.setAttribute("aAo", new THREE.BufferAttribute(m.ao, 1));
  g.setIndex(new THREE.BufferAttribute(m.indices, 1));
  g.computeBoundingSphere();
  return g;
}

function helmetGeometry(m: HelmetMesh) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(m.positions, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(m.normals, 3));
  g.setAttribute("aZone", new THREE.BufferAttribute(m.zone, 3));
  g.setIndex(new THREE.BufferAttribute(m.indices, 1));
  g.computeBoundingSphere();
  return g;
}

// ---------- Materials ----------

/** Crisp, antialiased edge: 1 where v > 0. */
const COVER = /* glsl */ `
float cover(float v) {
  float w = max(fwidth(v), 1e-5) * 0.75;
  return smoothstep(-w, w, v);
}`;

const KIT_FRAGMENT = /* glsl */ `
varying vec4 vKit;
varying vec4 vPat;
uniform vec3 uKitA;
uniform vec3 uKitB;
uniform vec3 uKitC;
uniform vec3 uShorts;
uniform vec3 uSkin;
uniform vec3 uSocks;
uniform vec3 uHair;
uniform vec3 uGlove;
uniform vec3 uShoe;
uniform float uPattern;
uniform float uHairAmount;
uniform float uBeard;
uniform vec3 uIris;
${COVER}

// The jersey's print. q: across (−1 left … 1 right), up (0 hem … 1 collar), front (+) or back (−).
vec3 jerseyPrint(vec3 q) {
  float h = q.y;
  float f = q.z;
  // Across the jersey as an angle round the body (0 front, ±1 at the sides), mirrored onto the
  // back: a flat projection would ring into bullseyes on the flanks, where the torso is widest.
  float u = atan(q.x, q.z) / 1.5708;
  float x = abs(u) <= 1.0 ? u : sign(u) * (2.0 - abs(u));
  vec3 c = uKitA;
  if (uPattern < 0.5) {
    float s = abs(fract(x * 1.6 + 0.5) - 0.5);
    c = mix(c, uKitB, cover(0.1 - s));
    c = mix(c, uKitC, cover(0.018 - abs(s - 0.25)));
  } else if (uPattern < 1.5) {
    float s = abs(fract(h * 2.6 + 0.2) - 0.5);
    c = mix(c, uKitB, cover(0.14 - s));
    c = mix(c, uKitC, cover(0.02 - abs(s - 0.3)));
  } else if (uPattern < 2.5) {
    c = mix(c, uKitB, cover(abs(x) - 0.72));
    c = mix(c, uKitC, cover(h - 0.8));
  } else if (uPattern < 3.5) {
    float d = h - (0.62 - 0.55 * abs(x));
    c = mix(c, uKitB, cover(0.11 - abs(d)));
    c = mix(c, uKitC, cover(0.015 - abs(abs(d) - 0.13)));
  } else if (uPattern < 4.5) {
    c = mix(uKitB, uKitA, smoothstep(0.1, 0.85, h));
    c = mix(c, uKitC, cover(0.012 - abs(h - 0.5)));
  } else if (uPattern < 5.5) {
    float d = x * 0.55 - (h - 0.5);
    c = mix(c, uKitB, cover(0.11 - abs(d)));
    c = mix(c, uKitC, cover(0.015 - abs(abs(d) - 0.13)));
  } else {
    c = mix(c, uKitB, cover(0.48 - h));
    c = mix(c, uKitC, cover(0.025 - abs(h - 0.48)));
  }
  // Zip down the front; three pockets across the back.
  float side = q.x;
  c = mix(c, c * 0.35, cover(f - 0.3) * cover(0.02 - abs(side)));
  c = mix(c, vec3(0.08), cover(f - 0.3) * cover(0.007 - abs(side)));
  float pockets = cover(-f - 0.3) * cover(0.31 - h);
  c = mix(c, c * 0.62, pockets * max(cover(0.01 - abs(h - 0.3)), cover(0.006 - abs(abs(side) - 0.3))));
  return c;
}

struct RiderLook {
  vec3 color;
  float rough;
  float fabric;
  float gloss;
  float skin;
};

RiderLook riderLook() {
  RiderLook L;
  float region = vPat.w;
  float jersey = cover(vKit.x);
  float shorts = cover(vKit.y) * (1.0 - jersey);
  float sock = cover(vKit.z) * (1.0 - jersey) * (1.0 - shorts);

  // The print on the body, plain sleeves past the seam (w: torso side positive).
  vec3 top = mix(uKitA, jerseyPrint(vPat.xyz), cover(vKit.w));
  // Hem, collar and cuff bands.
  top = mix(top, uKitC, cover(0.016 - vKit.x));
  vec3 bib = mix(uShorts, uKitB, cover(0.028 - vKit.y));
  vec3 socks = mix(uSocks, uKitB, cover(0.008 - abs(vKit.z - 0.09)));

  vec3 c = uSkin;
  c = mix(c, socks, sock);
  c = mix(c, bib, shorts);
  c = mix(c, top, jersey);
  L.rough = mix(mix(mix(0.5, 0.86, sock), 0.52, shorts), 0.62, jersey);
  L.fabric = max(max(jersey, shorts * 0.7), sock);
  L.gloss = 0.0;
  L.skin = (1.0 - jersey) * (1.0 - shorts) * (1.0 - sock);

  // Head channels: x eye white, y iris (1 at the pupil), z brows, w hair; pattern x beard, y lips.
  // (Covers are taken outside the branches: their screen-space slopes need every pixel.)
  float eye = cover(vKit.x);
  float iris = cover(vKit.y);
  float pupil = cover(vKit.y - 0.62);
  float brow = cover(vKit.z);
  float hairLine = cover(vKit.w);
  float beardLine = cover(vPat.x);
  float lipLine = cover(vPat.y);

  if (region > 2.5 && region < 3.5) {
    // Head: lips, stubble or beard, hair and brows, then the eyes.
    vec3 lips = uSkin * vec3(0.84, 0.6, 0.58);
    c = mix(uSkin, lips, lipLine * 0.8);
    float hair = max(max(beardLine * uBeard, hairLine * uHairAmount), brow * 0.9);
    c = mix(c, uHair, hair);
    // Eyes: a white a shade off white, the iris darker at its rim, a gloss over all of it.
    vec3 white = vec3(0.84, 0.8, 0.76);
    vec3 irisColor = uIris * mix(0.45, 1.0, smoothstep(0.0, 0.45, vKit.y));
    vec3 ball = mix(mix(white, irisColor, iris), vec3(0.012), pupil);
    c = mix(c, ball, eye);
    L.rough = mix(mix(0.52, 0.72, hair), 0.06, eye);
    L.fabric = hair * 0.5 * (1.0 - eye);
    L.gloss = eye;
    L.skin = (1.0 - hair) * (1.0 - eye);
  } else if (region > 3.5 && region < 4.5) {
    float glove = hairLine;
    c = mix(uSkin, uGlove, glove);
    L.rough = mix(0.52, 0.78, glove);
    L.fabric = glove;
    L.skin = 1.0 - glove;
  } else if (region > 4.5) {
    float sole = hairLine;
    float dial = beardLine;
    c = mix(mix(uShoe, vec3(0.025), sole), vec3(0.06), dial);
    L.rough = mix(0.3, 0.55, sole);
    L.fabric = 0.0;
    L.gloss = 1.0 - sole;
    L.skin = 0.0;
  }
  L.color = c;
  return L;
}`;

function kitMaterial(look: CyclistLook) {
  const c = (hex: string) => ({ value: new THREE.Color(hex) });
  const hairAmount = { bald: 0, crop: 0.55, short: 1, long: 1, ponytail: 1 }[look.body.hair];
  const uniforms = {
    uKitA: c(look.kit[0]),
    uKitB: c(look.kit[1]),
    uKitC: c(look.kit[2]),
    uShorts: c(look.shorts),
    uSkin: c(look.skin),
    uSocks: c(look.socks),
    uHair: c(look.hair),
    uGlove: c(look.gloves),
    uShoe: c(look.shoes),
    uPattern: { value: PATTERNS.indexOf(look.pattern) },
    uHairAmount: { value: hairAmount },
    uBeard: { value: { none: 0, stubble: 0.3, full: 1 }[look.body.beard] },
    uIris: c(look.eyes ?? "#4a3424"),
  };
  const material = new THREE.MeshPhysicalMaterial({
    roughness: 0.55,
    sheen: 1,
    sheenRoughness: 0.45,
    sheenColor: new THREE.Color(0.35, 0.35, 0.35),
    clearcoat: 1,
    clearcoatRoughness: 0.12,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aKit;\nattribute vec4 aPat;\nattribute float aAo;\nvarying vec4 vKit;\nvarying vec4 vPat;\nvarying float vAo;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvKit = aKit;\nvPat = aPat;\nvAo = aAo;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying float vAo;\n${KIT_FRAGMENT}`)
      .replace("#include <color_fragment>", "#include <color_fragment>\nRiderLook rider = riderLook();\ndiffuseColor.rgb = rider.color;")
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = rider.rough;")
      .replace(
        "#include <lights_physical_fragment>",
        // Fabric gets a grey sheen; skin a warm one, a cheap stand-in for light scattering
        // under the skin and glowing at its edges.
        "#include <lights_physical_fragment>\n#ifdef USE_SHEEN\nmaterial.sheenColor = material.sheenColor * rider.fabric + uSkin * vec3(1.0, 0.5, 0.38) * 0.45 * rider.skin;\nmaterial.sheenRoughness = mix(material.sheenRoughness, 0.65, rider.skin);\n#endif\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= rider.gloss;\n#endif",
      )
      // Baked crease shadows: all of the sky light, some of the sun (its shadow map is too coarse
      // to darken eye sockets, the gap under the jaw or between the fingers).
      .replace(
        "#include <aomap_fragment>",
        "#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= vAo;\nreflectedLight.indirectSpecular *= mix(1.0, vAo, 0.7);\nreflectedLight.directDiffuse *= mix(1.0, vAo, 0.45);\nreflectedLight.directSpecular *= mix(1.0, vAo, 0.45);",
      );
  };
  material.customProgramCacheKey = () => "rider-kit-3";
  return material;
}

function helmetMaterial(look: CyclistLook) {
  const uniforms = { uHelmet: { value: new THREE.Color(look.helmet) }, uAccent: { value: new THREE.Color(look.helmetAccent) } };
  const material = new THREE.MeshPhysicalMaterial({ roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 aZone;\nvarying vec3 vZone;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvZone = aZone;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vZone;\nuniform vec3 uHelmet;\nuniform vec3 uAccent;\n${COVER}`)
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float outer = cover(vZone.x);
        vec3 shell = mix(uHelmet, uAccent, cover(vZone.y));
        shell = mix(shell, shell * 0.55 + 0.05, cover(vZone.z));
        diffuseColor.rgb = mix(vec3(0.03), shell, outer);`,
      )
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(0.85, 0.28, outer);")
      .replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= outer;\n#endif");
  };
  material.customProgramCacheKey = () => "rider-helmet-1";
  return material;
}

export interface CyclistState {
  cadence: number;
  /** m/s */
  speed: number;
  grade: number;
  power: number;
}

const basis = new THREE.Matrix4();
const tmpV = new THREE.Vector3();

function setBone(bone: THREE.Object3D, f: Frame3) {
  bone.position.set(f.o[0], f.o[1], f.o[2]);
  basis.makeBasis(tmpV.set(f.x[0], f.x[1], f.x[2]), new THREE.Vector3(f.y[0], f.y[1], f.y[2]), new THREE.Vector3(f.z[0], f.z[1], f.z[2]));
  bone.quaternion.setFromRotationMatrix(basis);
  bone.scale.set(f.s, 1, f.s);
}

export function createCyclist(look: CyclistLook) {
  const body = look.body ?? ATHLETE;
  const fit = fitRider(body);
  const s = fit.s * (body.form === "f" ? 0.95 : 1);
  const group = new THREE.Group();
  // The rig rolls when the rider stands and rocks the bike.
  const rig = new THREE.Group();
  group.add(rig);
  const bike = createBike(fit, look);
  rig.add(bike.group);
  const rider = new THREE.Group();
  rig.add(rider);
  const disposables: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => (disposables.push(x), x);

  // Skeleton, flat: every bone is placed directly from the solved pose.
  const bones = Array.from({ length: BONE_COUNT }, () => new THREE.Bone());
  for (const bone of bones) rider.add(bone);
  const bind = solvePose(fit, BIND_INPUT);
  const inverses = bind.frames.map((f) => {
    const m = new THREE.Matrix4();
    m.makeBasis(new THREE.Vector3(...f.x), new THREE.Vector3(...f.y), new THREE.Vector3(...f.z));
    m.setPosition(f.o[0], f.o[1], f.o[2]);
    return m.invert();
  });
  const skeleton = new THREE.Skeleton(bones, inverses);
  const headParts: THREE.Object3D[] = [];
  let firstPerson = false;

  const kit = keep(kitMaterial(look));
  const helmetMat = keep(helmetMaterial(look));
  // Mirrored lenses, nearly opaque as real ones look from outside: a tinted metal coat reflecting
  // a small sky-and-road panorama, so they flash with the sky rather than show the eyes.
  const lensMat = keep(
    new THREE.MeshPhysicalMaterial({ color: new THREE.Color(look.lenses).lerp(new THREE.Color("#ffffff"), 0.3), roughness: 0.1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.05, iridescence: 0.6, iridescenceIOR: 1.6, envMap: mirrorSky(), side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthWrite: false }),
  );
  const frameMat = keep(new THREE.MeshPhysicalMaterial({ color: "#15171a", roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.15 }));
  const strapMat = keep(new THREE.MeshStandardMaterial({ color: "#1a1a1a", roughness: 0.8 }));

  function attach(geometry: THREE.BufferGeometry, material: THREE.Material, bone: number) {
    keep(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    bones[bone].add(mesh);
    if (bone === B.head) headParts.push(mesh);
    return mesh;
  }

  let disposed = false;
  const ready = requestMeshes(body).then((m) => {
    if (disposed) return;
    const g = kitGeometry(m.body);
    g.setAttribute("skinIndex", new THREE.BufferAttribute(m.body.skinIndex, 4));
    g.setAttribute("skinWeight", new THREE.BufferAttribute(m.body.skinWeight, 4));
    keep(g);
    const skinned = new THREE.SkinnedMesh(g, kit);
    skinned.castShadow = true;
    skinned.receiveShadow = true;
    skinned.frustumCulled = false;
    rider.add(skinned);
    skinned.bind(skeleton, new THREE.Matrix4());

    attach(kitGeometry(m.head), kit, B.head);
    attach(kitGeometry(m.hands[0]), kit, B.handL);
    attach(kitGeometry(m.hands[1]), kit, B.handR);
    attach(kitGeometry(m.shoes[0]), kit, B.footL);
    attach(kitGeometry(m.shoes[1]), kit, B.footR);
    attach(helmetGeometry(m.helmet), helmetMat, B.head);

    // Sport sunglasses: one wrapped shield lens with a half-rim along its top, arms back over the ears.
    const shades = sunglasses(s);
    const lens = attach(shades.lens, lensMat, B.head);
    lens.castShadow = false;
    lens.renderOrder = 2;
    attach(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(shades.rim), 64, 0.0026 * s, 6), frameMat, B.head);
    for (const side of [-1, 1]) {
      const P = (x: number, y: number, z: number) => new THREE.Vector3(side * x * s, y * s, z * s);
      const end = shades.ends[side < 0 ? 0 : 1];
      const arm = new THREE.CatmullRomCurve3([end, P(0.081, 0.039, -0.035), P(0.083, 0.04, 0.0), P(0.08, 0.036, 0.035), P(0.072, 0.024, 0.052)]);
      const armGeo = new THREE.TubeGeometry(arm, 24, 0.0026 * s, 6);
      attach(armGeo, frameMat, B.head);
      // Helmet straps: in front of and behind the ear, meeting below it, then under the chin.
      const strap = (points: THREE.Vector3[]) => attach(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 20, 0.0032 * s, 5), strapMat, B.head);
      strap([P(0.081, 0.045, -0.018), P(0.074, 0.0, -0.022), P(0.064, -0.045, -0.028), P(0.058, -0.062, -0.028)]);
      strap([P(0.079, 0.04, 0.05), P(0.077, 0.0, 0.03), P(0.066, -0.045, -0.012), P(0.058, -0.062, -0.028)]);
      strap([P(0.058, -0.062, -0.028), P(0.045, -0.09, -0.045), P(0.02, -0.1, -0.055), P(0.0, -0.102, -0.056)]);
    }
    for (const part of headParts) part.visible = !firstPerson;
  });

  // ---------- Animation ----------
  let crank = Math.random() * Math.PI * 2;
  let stand = 0;
  let tops = 0;
  let drops = 0;
  let standing = false;
  let standTimer = 3;
  let breath = 0;
  let lookYaw = 0;
  let lookPitch = 0;
  let glance: { yaw: number; pitch: number; until: number } | null = null;
  let lookTimer = 4 + Math.random() * 6;
  let clock = 0;
  const input: PoseInput = { ...BIND_INPUT };
  const eye = new THREE.Vector3();
  const ease = (from: number, to: number, rate: number, dt: number) => from + (to - from) * Math.min(1, rate * dt);

  function apply(pose: Pose) {
    for (let i = 0; i < BONE_COUNT; i++) setBone(bones[i], pose.frames[i]);
  }

  function update(dt: number, state: CyclistState) {
    clock += dt;
    const pedalling = state.cadence > 5;
    if (pedalling) crank += (state.cadence / 60) * Math.PI * 2 * dt;
    else {
      // Coasting: cranks come round to level, whichever foot is nearer the front.
      const level = Math.round((crank - Math.PI / 2) / Math.PI) * Math.PI + Math.PI / 2;
      crank = ease(crank, level, 2.5, dt);
    }
    const effort = Math.min(1.3, state.power / 320);

    // Stand for a while now and then on steep climbs, and for every hard sprint.
    standTimer -= dt;
    if (standTimer <= 0) {
      if (state.grade > 0.06 && state.power > 150 && pedalling) {
        standing = !standing;
        standTimer = standing ? 8 + Math.random() * 10 : 18 + Math.random() * 35;
      } else {
        standing = false;
        standTimer = 2;
      }
    }
    const sprint = pedalling && state.power > 650;
    stand = ease(stand, (standing && state.grade > 0.05) || sprint ? 1 : 0, 2.2, dt);
    // Drops when fast, tops on seated climbs, otherwise the hoods.
    const wantDrops = (state.speed > 12.5 && (state.grade < -0.02 || state.power > 280)) || sprint;
    const wantTops = !wantDrops && state.grade > 0.045 && stand < 0.3;
    drops = ease(drops, wantDrops ? 1 : 0, 1.6, dt);
    tops = ease(tops, wantTops ? 1 : 0, 1.6, dt);

    // Breathing quickens and deepens with effort.
    breath += dt * Math.PI * 2 * (0.22 + 0.35 * Math.min(1, effort));

    // Now and then a glance to the side or down at the computer.
    lookTimer -= dt;
    if (lookTimer <= 0 && !glance) {
      const down = Math.random() < 0.4;
      glance = { yaw: down ? 0 : (Math.random() < 0.5 ? -1 : 1) * (0.35 + Math.random() * 0.35), pitch: down ? 0.45 : 0.05, until: clock + 0.8 + Math.random() * 1 };
    }
    if (glance && clock > glance.until) {
      glance = null;
      lookTimer = 6 + Math.random() * 10;
    }
    lookYaw = ease(lookYaw, glance?.yaw ?? 0, 5, dt);
    lookPitch = ease(lookPitch, glance?.pitch ?? 0, 5, dt);

    // Out of the saddle the bike rocks under the rider, away from the pushing pedal.
    const roll = Math.sin(crank) * 0.09 * stand * (0.6 + 0.4 * Math.min(1, effort));
    input.crank = crank;
    input.stand = stand;
    input.tops = tops;
    input.drops = drops;
    input.roll = roll;
    input.breath = breath;
    input.breathDepth = 0.4 + 0.6 * Math.min(1, effort);
    input.lookYaw = lookYaw;
    input.lookPitch = lookPitch;
    input.effort = Math.min(1, effort);
    const pose = solvePose(fit, input);
    apply(pose);
    rig.rotation.z = roll;
    bike.update(crank, pose.pedals, pose.pedalPitch, state.speed * dt);
    eye.set(pose.eye[0], pose.eye[1], pose.eye[2]).applyEuler(rig.rotation);
  }

  update(0, { cadence: 0, speed: 0, grade: 0, power: 0 });

  return {
    group,
    look,
    fit,
    /** Between the rider's eyes, in the group's frame. */
    eye,
    ready,
    update,
    /** Hide the head (and helmet and glasses) for a view from the rider's eyes. */
    setFirstPerson(on: boolean) {
      if (on === firstPerson) return;
      firstPerson = on;
      for (const part of headParts) part.visible = !on;
    },
    dispose() {
      disposed = true;
      group.removeFromParent();
      bike.dispose();
      skeleton.dispose();
      for (const d of disposables) d.dispose();
    },
  };
}

export type Cyclist = ReturnType<typeof createCyclist>;

/** A tiny sky-over-road panorama for the lenses to mirror (equirectangular, no lights needed). */
let skyTexture: THREE.CanvasTexture | null = null;
function mirrorSky(): THREE.Texture | null {
  if (skyTexture) return skyTexture;
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 32;
  const g = canvas.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, 0, 32);
  grad.addColorStop(0, "#5d8fd6");
  grad.addColorStop(0.42, "#cfe2f5");
  grad.addColorStop(0.5, "#f4f6f2");
  grad.addColorStop(0.53, "#6f7a5a");
  grad.addColorStop(1, "#2a2c28");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 32);
  skyTexture = new THREE.CanvasTexture(canvas);
  skyTexture.mapping = THREE.EquirectangularReflectionMapping;
  skyTexture.colorSpace = THREE.SRGBColorSpace;
  return skyTexture;
}
