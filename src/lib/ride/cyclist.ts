// A randomly kitted rider on a randomly specced road bike. Everything is built from simple
// shapes; the legs follow the pedals (two-bone IK) at the real cadence.
// Bike frame: forward is −Z, up is +Y, the rider's right is +X; ground contact at y = 0.
import * as THREE from "three";

export type KitPattern = "stripes" | "hoops" | "panels" | "chevron" | "fade" | "sash" | "split";

export interface CyclistLook {
  pattern: KitPattern;
  kit: [string, string, string];
  shorts: string;
  skin: string;
  hair: string;
  helmet: string;
  helmetAccent: string;
  lenses: string;
  socks: string;
  shoes: string;
  frameStyle: "round" | "aero";
  frame: string;
  frameAccent: string;
  wheels: "shallow" | "deep" | "disc";
  rims: string;
  tape: string;
  saddle: string;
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
const SKINS = ["#f3d2c1", "#e8b896", "#d29a72", "#b57a52", "#8d5a3b", "#6a4029", "#4a2c1d"];
const HAIR = ["#1c1410", "#3b2a1e", "#6b4a2e", "#a87b4f", "#d9b57a", "#8a3b1e", "#9a9a9a"];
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

export function randomLook(seed: number): CyclistLook {
  const r = rng(seed * 7919 + 13);
  const pick = <T,>(list: T[]) => list[Math.floor(r() * list.length)];
  const palette = [...pick(PALETTES)] as [string, string, string];
  if (r() < 0.5) [palette[0], palette[1]] = [palette[1], palette[0]];
  const darkShorts = r() < 0.65;
  const frame = r() < 0.4 ? palette[Math.floor(r() * 2)] : pick(FRAMES);
  return {
    pattern: pick(PATTERNS),
    kit: palette,
    shorts: darkShorts ? "#141416" : palette[0],
    skin: pick(SKINS),
    hair: pick(HAIR),
    helmet: r() < 0.5 ? palette[r() < 0.5 ? 0 : 2] : pick(["#ffffff", "#111111", "#e5e5e5"]),
    helmetAccent: palette[1],
    lenses: pick(["#1a1a1a", "#3b82f6", "#ef4444", "#f59e0b", "#a855f7", "#10b981"]),
    socks: r() < 0.5 ? "#f4f4f4" : r() < 0.5 ? "#111111" : palette[1],
    shoes: pick(["#f4f4f4", "#111111", palette[1], "#c9c9c9"]),
    frameStyle: r() < 0.55 ? "aero" : "round",
    frame,
    frameAccent: pick(ACCENTS),
    wheels: r() < 0.35 ? "shallow" : r() < 0.8 ? "deep" : "disc",
    rims: r() < 0.8 ? "#151515" : "#d0d0d0",
    tape: r() < 0.5 ? "#151515" : r() < 0.5 ? "#f2f2f2" : palette[1],
    saddle: r() < 0.75 ? "#151515" : "#f2f2f2",
  };
}

/** The jersey's print, wrapped around the torso: u goes around (0 = back), v from waist to shoulders. */
function jerseyTexture(look: CyclistLook) {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const [a, b, c] = look.kit;
  ctx.fillStyle = a;
  ctx.fillRect(0, 0, size, size);
  // Canvas y is flipped against v: y = 0 is the shoulders.
  switch (look.pattern) {
    case "stripes":
      for (let k = 0; k < 8; k++) {
        ctx.fillStyle = k % 2 ? b : c;
        ctx.fillRect((k / 8) * size + size * 0.02, 0, size * 0.035, size);
      }
      break;
    case "hoops":
      for (let k = 0; k < 5; k++) {
        ctx.fillStyle = k % 2 ? c : b;
        ctx.fillRect(0, size * (0.18 + k * 0.15), size, size * 0.07);
      }
      break;
    case "panels":
      ctx.fillStyle = b;
      ctx.fillRect(size * 0.18, 0, size * 0.14, size);
      ctx.fillRect(size * 0.68, 0, size * 0.14, size);
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, size, size * 0.12);
      break;
    case "chevron":
      ctx.fillStyle = b;
      for (const centre of [0, 0.5, 1]) {
        ctx.beginPath();
        ctx.moveTo((centre - 0.25) * size, size * 0.25);
        ctx.lineTo(centre * size, size * 0.6);
        ctx.lineTo((centre + 0.25) * size, size * 0.25);
        ctx.lineTo((centre + 0.25) * size, size * 0.4);
        ctx.lineTo(centre * size, size * 0.75);
        ctx.lineTo((centre - 0.25) * size, size * 0.4);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = c;
      ctx.fillRect(0, size * 0.92, size, size * 0.08);
      break;
    case "fade": {
      const g = ctx.createLinearGradient(0, 0, 0, size);
      g.addColorStop(0, a);
      g.addColorStop(0.55, b);
      g.addColorStop(1, b);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = c;
      ctx.fillRect(0, size * 0.48, size, size * 0.025);
      break;
    }
    case "sash":
      ctx.fillStyle = b;
      for (const shift of [-size, 0, size]) {
        ctx.beginPath();
        ctx.moveTo(shift, size * 0.1);
        ctx.lineTo(shift + size * 0.15, size * 0.1);
        ctx.lineTo(shift + size * 1.15, size * 0.9);
        ctx.lineTo(shift + size, size * 0.9);
        ctx.closePath();
        ctx.fill();
      }
      break;
    case "split":
      ctx.fillStyle = b;
      ctx.fillRect(0, size * 0.5, size, size * 0.5);
      ctx.fillStyle = c;
      ctx.fillRect(0, size * 0.47, size, size * 0.03);
      break;
  }
  // Collar and a contrasting zip down the front.
  ctx.fillStyle = c;
  ctx.fillRect(0, 0, size, size * 0.035);
  ctx.fillStyle = "rgba(0,0,0,0.25)";
  ctx.fillRect(size * 0.497, 0, size * 0.006, size);
  // Fabric weave.
  ctx.globalAlpha = 0.05;
  for (let y = 0; y < size; y += 2) {
    ctx.fillStyle = y % 4 ? "#000" : "#fff";
    ctx.fillRect(0, y, size, 1);
  }
  ctx.globalAlpha = 1;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  return texture;
}

function helmetTexture(look: CyclistLook) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = look.helmet;
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = look.helmetAccent;
  ctx.fillRect(0, 70, 256, 10);
  // Vents running front to back.
  ctx.fillStyle = "#0c0c0c";
  for (let k = 0; k < 6; k++) {
    const x = 40 + k * 36;
    ctx.beginPath();
    ctx.ellipse(x, 30, 7, 22, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const Y = new THREE.Vector3(0, 1, 0);
const tmpDir = new THREE.Vector3();

/** Point a mesh whose geometry runs along +Y (centred) from a to b. */
function place(mesh: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3) {
  tmpDir.subVectors(b, a);
  const len = tmpDir.length();
  if (len < 1e-6) return;
  mesh.position.addVectors(a, b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(Y, tmpDir.divideScalar(len));
}

/** Two-bone IK: the middle joint for a limb from `root` to `end`, bending towards `pole`. */
function solveJoint(root: THREE.Vector3, end: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3, out: THREE.Vector3) {
  const axis = new THREE.Vector3().subVectors(end, root);
  let d = axis.length();
  d = Math.min(Math.max(d, Math.abs(l1 - l2) + 1e-3), l1 + l2 - 1e-3);
  axis.normalize();
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const up = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const bend = pole.clone().addScaledVector(axis, -pole.dot(axis)).normalize();
  return out.copy(root).addScaledVector(axis, along).addScaledVector(bend, up);
}

export interface CyclistState {
  cadence: number;
  /** m/s */
  speed: number;
  grade: number;
  power: number;
}

export function createCyclist(look: CyclistLook) {
  const group = new THREE.Group();
  const bike = new THREE.Group();
  const body = new THREE.Group();
  group.add(bike, body);
  const disposables: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => (disposables.push(x), x);

  const paint = keep(new THREE.MeshPhysicalMaterial({ color: look.frame, roughness: 0.32, metalness: 0.25, clearcoat: 1, clearcoatRoughness: 0.12 }));
  const accent = keep(new THREE.MeshPhysicalMaterial({ color: look.frameAccent, roughness: 0.35, metalness: 0.2, clearcoat: 1 }));
  const black = keep(new THREE.MeshStandardMaterial({ color: "#151515", roughness: 0.55 }));
  const rubber = keep(new THREE.MeshStandardMaterial({ color: "#1a1a1a", roughness: 0.9 }));
  const alloy = keep(new THREE.MeshStandardMaterial({ color: "#9a9ea3", roughness: 0.3, metalness: 0.9 }));
  const rim = keep(new THREE.MeshStandardMaterial({ color: look.rims, roughness: 0.4, metalness: 0.3, side: THREE.DoubleSide }));
  const tape = keep(new THREE.MeshStandardMaterial({ color: look.tape, roughness: 0.8 }));
  const saddleMat = keep(new THREE.MeshStandardMaterial({ color: look.saddle, roughness: 0.6 }));
  const jersey = keep(new THREE.MeshStandardMaterial({ map: keep(jerseyTexture(look)), roughness: 0.75 }));
  const sleeve = keep(new THREE.MeshStandardMaterial({ color: look.kit[0], roughness: 0.75 }));
  const sleeveCuff = keep(new THREE.MeshStandardMaterial({ color: look.kit[2], roughness: 0.75 }));
  const shorts = keep(new THREE.MeshStandardMaterial({ color: look.shorts, roughness: 0.6 }));
  const skin = keep(new THREE.MeshStandardMaterial({ color: look.skin, roughness: 0.62 }));
  const hair = keep(new THREE.MeshStandardMaterial({ color: look.hair, roughness: 0.9 }));
  const helmet = keep(new THREE.MeshPhysicalMaterial({ map: keep(helmetTexture(look)), roughness: 0.3, clearcoat: 0.8 }));
  const lens = keep(new THREE.MeshPhysicalMaterial({ color: look.lenses, roughness: 0.05, metalness: 0.6, clearcoat: 1 }));
  const sock = keep(new THREE.MeshStandardMaterial({ color: look.socks, roughness: 0.8 }));
  const shoe = keep(new THREE.MeshPhysicalMaterial({ color: look.shoes, roughness: 0.35, clearcoat: 0.6 }));
  const glove = keep(new THREE.MeshStandardMaterial({ color: "#1b1b1b", roughness: 0.8 }));

  const meshes: THREE.Mesh[] = [];
  function mesh(geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D) {
    keep(geometry);
    const m = new THREE.Mesh(geometry, material);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    meshes.push(m);
    return m;
  }
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  // ---------- Bike ----------
  const R = 0.34;
  const rear = v(0, R, 0.41);
  const front = v(0, R, -0.58);
  const bb = v(0, 0.27, 0);
  const seatTop = v(0, 0.77, 0.15);
  const headTop = v(0, 0.84, -0.39);
  const headBottom = v(0, 0.70, -0.435);
  const aero = look.frameStyle === "aero";

  function tube(a: THREE.Vector3, b: THREE.Vector3, radius: number, material: THREE.Material, deep = aero ? 1.6 : 1) {
    const geometry = new THREE.CylinderGeometry(radius, radius, a.distanceTo(b), 14);
    geometry.scale(deep > 1 ? 0.7 : 1, 1, deep);
    const m = mesh(geometry, material, bike);
    place(m, a, b);
    return m;
  }
  tube(seatTop, headTop, 0.018, paint);
  tube(bb, headBottom, 0.024, paint);
  tube(bb, seatTop, 0.019, paint);
  tube(headBottom, headTop, 0.024, paint, 1.2);
  for (const side of [-1, 1]) {
    tube(bb.clone().setX(side * 0.03), rear.clone().setX(side * 0.065), 0.011, paint, 1);
    tube(seatTop.clone().setY(0.74).setZ(0.16), rear.clone().setX(side * 0.065), 0.009, paint, 1);
    tube(headBottom.clone().setX(side * 0.03), front.clone().setX(side * 0.05), 0.012, paint, aero ? 1.4 : 1);
  }
  // A contrasting band on the down tube and seat tube.
  tube(bb.clone().lerp(headBottom, 0.45), bb.clone().lerp(headBottom, 0.62), 0.0245, accent, aero ? 1.62 : 1.02);
  tube(bb.clone().lerp(seatTop, 0.62), bb.clone().lerp(seatTop, 0.72), 0.0195, accent, aero ? 1.62 : 1.02);
  // Seat post, saddle.
  const saddleAt = v(0, 0.955, 0.2);
  tube(seatTop, saddleAt.clone().setY(0.93), 0.013, aero ? paint : black, aero ? 1.5 : 1);
  {
    const shape = new THREE.Shape();
    shape.moveTo(0, -0.14);
    shape.quadraticCurveTo(0.075, -0.12, 0.07, 0.06);
    shape.quadraticCurveTo(0.03, 0.13, 0.02, 0.14);
    shape.lineTo(-0.02, 0.14);
    shape.quadraticCurveTo(-0.03, 0.13, -0.07, 0.06);
    shape.quadraticCurveTo(-0.075, -0.12, 0, -0.14);
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.02, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.01, bevelSegments: 2 });
    geometry.rotateX(Math.PI / 2);
    geometry.rotateY(Math.PI);
    const saddle = mesh(geometry, saddleMat, bike);
    saddle.position.copy(saddleAt).setZ(0.2 - 0.01);
  }
  // Stem, bars (tops, drops and hoods).
  const stemEnd = v(0, 0.87, -0.49);
  tube(headTop, stemEnd, 0.016, aero ? paint : black, 1);
  tube(v(-0.21, 0.87, -0.49), v(0.21, 0.87, -0.49), 0.013, tape, 1);
  for (const side of [-1, 1]) {
    const x = side * 0.205;
    const curve = new THREE.CatmullRomCurve3([v(x, 0.87, -0.49), v(x, 0.875, -0.56), v(x, 0.83, -0.6), v(x, 0.77, -0.57), v(x, 0.76, -0.5)]);
    mesh(new THREE.TubeGeometry(curve, 16, 0.013, 8), tape, bike);
    const hood = mesh(new THREE.CapsuleGeometry(0.017, 0.05, 4, 8), black, bike);
    hood.position.set(x, 0.89, -0.575);
    hood.rotation.x = -1.2;
  }
  // Wheels.
  const wheels: THREE.Group[] = [];
  const depth = look.wheels === "shallow" ? 0.03 : 0.06;
  for (const at of [rear, front]) {
    const wheel = new THREE.Group();
    wheel.position.copy(at);
    bike.add(wheel);
    const tyre = mesh(new THREE.TorusGeometry(R - 0.014, 0.014, 10, 48), rubber, wheel);
    tyre.rotation.y = Math.PI / 2;
    const band = mesh(new THREE.CylinderGeometry(R - 0.026, R - 0.026, 0.022, 48, 1, true), rim, wheel);
    band.rotation.z = Math.PI / 2;
    if (look.wheels === "disc" && at === rear) {
      const disc = mesh(new THREE.CircleGeometry(R - 0.026, 48), rim, wheel);
      disc.rotation.y = Math.PI / 2;
    } else {
      for (const side of [-1, 1]) {
        const ring = mesh(new THREE.RingGeometry(R - 0.026 - depth, R - 0.026, 48), rim, wheel);
        ring.rotation.y = Math.PI / 2;
        ring.position.x = side * 0.011;
      }
      const spokes: number[] = [];
      for (let k = 0; k < 20; k++) {
        const a = (k / 20) * Math.PI * 2;
        const side = k % 2 ? 0.03 : -0.03;
        spokes.push(side, 0, 0, 0, Math.sin(a) * (R - 0.03 - depth), Math.cos(a) * (R - 0.03 - depth));
      }
      const geometry = keep(new THREE.BufferGeometry());
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(spokes, 3));
      wheel.add(new THREE.LineSegments(geometry, keep(new THREE.LineBasicMaterial({ color: "#2a2a2a" }))));
    }
    const hub = mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.1, 12), alloy, wheel);
    hub.rotation.z = Math.PI / 2;
    wheels.push(wheel);
  }
  // Drivetrain: chainring, cassette, chain, cranks and pedals.
  const ring = mesh(new THREE.TorusGeometry(0.1, 0.006, 6, 40), alloy, bike);
  ring.position.copy(bb).setX(0.06);
  ring.rotation.y = Math.PI / 2;
  const cassette = mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.03, 20), alloy, bike);
  cassette.position.copy(rear).setX(0.05);
  cassette.rotation.z = Math.PI / 2;
  {
    const chain = new THREE.CatmullRomCurve3([v(0.06, 0.37, 0), v(0.055, 0.39, 0.41), v(0.055, 0.29, 0.41), v(0.06, 0.17, 0)], true);
    mesh(new THREE.TubeGeometry(chain, 40, 0.004, 4, true), black, bike);
  }
  const CRANK = 0.172;
  const crankArms = [mesh(new THREE.BoxGeometry(0.014, CRANK, 0.03), black, bike), mesh(new THREE.BoxGeometry(0.014, CRANK, 0.03), black, bike)];
  const pedals = [mesh(new THREE.BoxGeometry(0.09, 0.015, 0.07), black, bike), mesh(new THREE.BoxGeometry(0.09, 0.015, 0.07), black, bike)];

  // ---------- Rider ----------
  const THIGH = 0.44;
  const SHIN = 0.43;
  const UPPER = 0.3;
  const FORE = 0.29;
  const torsoGeo = new THREE.CapsuleGeometry(0.14, 0.4, 6, 18);
  torsoGeo.scale(1.25, 1, 0.85);
  const torso = mesh(torsoGeo, jersey, body);
  const pelvis = mesh(new THREE.SphereGeometry(0.15, 16, 12), shorts, body);
  pelvis.scale.set(1.15, 0.8, 1);
  const neck = mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.12, 10), skin, body);
  const head = mesh(new THREE.SphereGeometry(0.095, 20, 16), skin, body);
  head.scale.set(0.95, 1.05, 1.12);
  const hairCap = mesh(new THREE.SphereGeometry(0.098, 16, 10, 0, Math.PI * 2, Math.PI * 0.35, Math.PI * 0.3), hair, head);
  hairCap.rotation.x = -0.3;
  const shell = mesh(new THREE.SphereGeometry(0.128, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.55), helmet, head);
  shell.scale.set(0.92, 0.9, 1.25);
  shell.position.set(0, 0.02, 0.01);
  shell.rotation.x = -0.15;
  // A wraparound lens band across the front of the face (−Z is phi = 1.5π).
  mesh(new THREE.SphereGeometry(0.104, 20, 8, Math.PI * 1.12, Math.PI * 0.76, Math.PI * 0.42, Math.PI * 0.13), lens, head);
  const limbs = {
    thigh: [0, 1].map(() => mesh(new THREE.CapsuleGeometry(0.068, THIGH - 0.1, 4, 12), shorts, body)),
    shin: [0, 1].map(() => mesh(new THREE.CapsuleGeometry(0.048, SHIN - 0.12, 4, 12), skin, body)),
    sock: [0, 1].map(() => mesh(new THREE.CylinderGeometry(0.043, 0.04, 0.11, 12), sock, body)),
    shoe: [0, 1].map(() => {
      const g = new THREE.CapsuleGeometry(0.042, 0.17, 4, 10);
      g.rotateX(Math.PI / 2);
      g.scale(0.95, 0.75, 1);
      return mesh(g, shoe, body);
    }),
    upper: [0, 1].map(() => mesh(new THREE.CapsuleGeometry(0.044, UPPER - 0.08, 4, 10), skin, body)),
    sleeve: [0, 1].map(() => mesh(new THREE.CylinderGeometry(0.056, 0.052, 0.2, 12), sleeve, body)),
    cuff: [0, 1].map(() => mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.025, 12), sleeveCuff, body)),
    fore: [0, 1].map(() => mesh(new THREE.CapsuleGeometry(0.037, FORE - 0.07, 4, 10), skin, body)),
    hand: [0, 1].map(() => mesh(new THREE.SphereGeometry(0.042, 10, 8), glove, body)),
  };

  // ---------- Animation ----------
  let crank = Math.random() * Math.PI * 2;
  let roll = 0;
  let stand = 0;
  let tuck = 0;
  const hip = new THREE.Vector3();
  const shoulder = new THREE.Vector3();
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const knee = new THREE.Vector3();
  const elbow = new THREE.Vector3();
  const ankle = new THREE.Vector3();
  const toe = new THREE.Vector3();
  const pedal = new THREE.Vector3();
  const hand = new THREE.Vector3();
  const neckBase = new THREE.Vector3();
  const headAt = new THREE.Vector3();
  const pole = new THREE.Vector3();

  function update(dt: number, state: CyclistState) {
    crank += (state.cadence / 60) * Math.PI * 2 * dt;
    for (const wheel of wheels) wheel.rotation.x -= (state.speed / R) * dt;
    const wantStand = state.grade > 0.075 && state.power > 220 && state.cadence > 30 ? 1 : 0;
    const wantTuck = state.grade < -0.035 && state.speed > 13 && state.power < 120 ? 1 : 0;
    stand += (wantStand - stand) * Math.min(1, dt * 2.5);
    tuck += (wantTuck - tuck) * Math.min(1, dt * 2);
    // Out of the saddle the bike rocks under the rider with each pedal stroke.
    roll = Math.sin(crank) * 0.09 * stand;
    bike.rotation.z = roll;

    // Hips over the saddle; standing lifts and pushes them forward.
    hip.set(0, 0.99 + stand * 0.13 - tuck * 0.02, 0.19 - stand * 0.17);
    shoulder.set(0, 1.37 + stand * 0.1 - tuck * 0.15, -0.25 - stand * 0.05 - tuck * 0.03);
    // Pelvis and torso.
    pelvis.position.copy(hip).add(tmpA.set(0, 0.02, 0.02));
    tmpA.set(hip.x, hip.y + 0.06, hip.z);
    tmpB.set(shoulder.x, shoulder.y - 0.04, shoulder.z + 0.03);
    place(torso, tmpA, tmpB);
    // Head looks up the road.
    neckBase.copy(shoulder).add(tmpA.set(0, 0.06, -0.06));
    headAt.copy(neckBase).add(tmpA.set(0, 0.12 - tuck * 0.03, -0.1));
    place(neck, neckBase, headAt);
    head.position.copy(headAt).add(tmpA.set(0, 0.02, -0.02));
    head.rotation.x = 0.12 + tuck * 0.15;

    for (let side = 0; side < 2; side++) {
      const s = side ? 1 : -1;
      const phase = crank + (side ? 0 : Math.PI);
      // Pedal: forward at the top of the stroke.
      pedal.set(s * 0.12, bb.y + Math.cos(phase) * CRANK, bb.z - Math.sin(phase) * CRANK);
      place(crankArms[side], tmpA.copy(bb).setX(s * 0.085), tmpB.copy(pedal).setX(s * 0.085));
      pedals[side].position.copy(pedal);
      // Foot: ball over the pedal, heel dropping a little through the downstroke.
      const heel = 0.05 + 0.04 * Math.sin(phase + 0.6);
      ankle.copy(pedal).add(tmpA.set(0, 0.075, 0.085));
      ankle.y += heel * 0.4;
      toe.copy(pedal).add(tmpA.set(0, 0.03, -0.07));
      const hipSide = tmpB.copy(hip).setX(s * 0.095);
      pole.set(s * 0.12, 0.2, -1);
      solveJoint(hipSide, ankle, THIGH, SHIN, pole, knee);
      place(limbs.thigh[side], hipSide, knee);
      place(limbs.shin[side], knee, tmpA.copy(knee).lerp(ankle, 0.82));
      place(limbs.sock[side], tmpA.copy(knee).lerp(ankle, 0.72), ankle);
      place(limbs.shoe[side], ankle.clone().add(tmpA.set(0, -0.035, 0.03)), toe);

      // Arms to the hoods, or the drops on a fast descent.
      hand.set(s * 0.2, 0.9 - tuck * 0.11, -0.57 + tuck * 0.03);
      const shoulderSide = tmpB.copy(shoulder).setX(s * 0.19);
      pole.set(s * 0.6, -0.5, 0.6);
      solveJoint(shoulderSide, hand, UPPER, FORE, pole, elbow);
      place(limbs.upper[side], shoulderSide, elbow);
      place(limbs.sleeve[side], tmpA.copy(shoulderSide).lerp(elbow, -0.05), elbow.clone().lerp(shoulderSide, 0.4));
      place(limbs.cuff[side], tmpA.copy(shoulderSide).lerp(elbow, 0.58), elbow.clone().lerp(shoulderSide, 0.36));
      place(limbs.fore[side], elbow, hand);
      limbs.hand[side].position.copy(hand);
    }
    // The upper body moves with the bike's rocking, less than the bike does.
    body.rotation.z = roll * 0.35;
  }

  update(0, { cadence: 0, speed: 0, grade: 0, power: 0 });

  return {
    group,
    look,
    update,
    dispose() {
      group.removeFromParent();
      for (const d of disposables) d.dispose();
    },
  };
}

export type Cyclist = ReturnType<typeof createCyclist>;
