// A road bike built around a rider's fit: frame, fork, cockpit, wheels with disc brakes, and a
// drivetrain whose cranks and pedals follow the rider's feet.
// Bike frame: forward is −Z, up is +Y, the rider's right is +X; the tyres touch y = 0.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Fit } from "./rider-fit";

export interface BikeLook {
  frameStyle: "round" | "aero";
  frame: string;
  frameAccent: string;
  wheels: "shallow" | "deep" | "disc";
  rims: string;
  tape: string;
  saddle: string;
  bottle: string;
}

const Y = new THREE.Vector3(0, 1, 0);
const v3 = (p: readonly number[]) => new THREE.Vector3(p[0], p[1], p[2]);

/** A toothed ring in the YZ plane (normal along X). */
function chainringGeometry(teeth: number, outer: number, inner: number, thickness: number) {
  const shape = new THREE.Shape();
  for (let t = 0; t < teeth; t++) {
    const a0 = (t / teeth) * Math.PI * 2;
    const a1 = ((t + 0.35) / teeth) * Math.PI * 2;
    const a2 = ((t + 0.65) / teeth) * Math.PI * 2;
    const rRoot = outer - 0.0045;
    const point = (r: number, a: number): [number, number] => [Math.cos(a) * r, Math.sin(a) * r];
    if (t === 0) shape.moveTo(...point(rRoot, a0));
    else shape.lineTo(...point(rRoot, a0));
    shape.lineTo(...point(outer, a1));
    shape.lineTo(...point(outer, a2));
  }
  shape.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, inner, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments: 4 });
  geometry.translate(0, 0, -thickness / 2);
  geometry.rotateY(Math.PI / 2);
  return geometry;
}

/** A crank arm pointing up +Y from the spindle, in the YZ plane. */
function crankGeometry(length: number) {
  const shape = new THREE.Shape();
  shape.moveTo(-0.018, 0);
  shape.quadraticCurveTo(-0.019, length * 0.5, -0.011, length);
  shape.absarc(0, length, 0.011, Math.PI, 0, true);
  shape.quadraticCurveTo(0.019, length * 0.5, 0.018, 0);
  shape.absarc(0, 0, 0.018, 0, Math.PI, true);
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.012, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.003, bevelSegments: 2, curveSegments: 10 });
  geometry.translate(0, 0, -0.006);
  geometry.rotateY(Math.PI / 2);
  return geometry;
}

export function createBike(fit: Fit, look: BikeLook) {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => (disposables.push(x), x);
  const aero = look.frameStyle === "aero";

  const paint = keep(new THREE.MeshPhysicalMaterial({ color: look.frame, roughness: 0.3, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 }));
  const accent = keep(new THREE.MeshPhysicalMaterial({ color: look.frameAccent, roughness: 0.35, metalness: 0.2, clearcoat: 1 }));
  const carbon = keep(new THREE.MeshPhysicalMaterial({ color: "#16171a", roughness: 0.35, metalness: 0.1, clearcoat: 0.6 }));
  const black = keep(new THREE.MeshStandardMaterial({ color: "#121212", roughness: 0.55 }));
  const rubber = keep(new THREE.MeshStandardMaterial({ color: "#1b1b1b", roughness: 0.92 }));
  const alloy = keep(new THREE.MeshStandardMaterial({ color: "#a3a7ad", roughness: 0.28, metalness: 0.95 }));
  const steel = keep(new THREE.MeshStandardMaterial({ color: "#c9ccd1", roughness: 0.2, metalness: 1 }));
  const rotorMat = keep(new THREE.MeshStandardMaterial({ color: "#b9bcc2", roughness: 0.32, metalness: 1, side: THREE.DoubleSide }));
  const darkMetal = keep(new THREE.MeshStandardMaterial({ color: "#3a3c40", roughness: 0.35, metalness: 0.85 }));
  const rim = keep(new THREE.MeshPhysicalMaterial({ color: look.rims, roughness: 0.35, metalness: 0.2, clearcoat: 0.7, side: THREE.DoubleSide }));
  const tape = keep(new THREE.MeshStandardMaterial({ color: look.tape, roughness: 0.85 }));
  const saddleMat = keep(new THREE.MeshPhysicalMaterial({ color: look.saddle, roughness: 0.55, sheen: 0.3 }));
  const bottleMat = keep(new THREE.MeshPhysicalMaterial({ color: look.bottle, roughness: 0.4, transmission: 0, clearcoat: 0.4 }));
  const screen = keep(new THREE.MeshPhysicalMaterial({ color: "#0a0d10", roughness: 0.1, clearcoat: 1, emissive: "#0c1a14" }));

  const meshes: THREE.Mesh[] = [];
  function add(geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D = group) {
    keep(geometry);
    const m = new THREE.Mesh(geometry, material);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    meshes.push(m);
    return m;
  }

  /** A tube from a to b, radius r0 at a and r1 at b; aero tubes are deep fore-aft and narrow across. */
  function tube(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, material: THREE.Material, deep = 1, parent: THREE.Object3D = group) {
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    const geometry = new THREE.CylinderGeometry(r1, r0, len, 18, 1);
    if (deep !== 1) geometry.scale(1 / Math.sqrt(deep), 1, deep);
    const m = add(geometry, material, parent);
    m.position.addVectors(a, b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(Y, dir.divideScalar(len));
    return m;
  }
  function curve(points: THREE.Vector3[], radius: number, material: THREE.Material, segments = 24, parent: THREE.Object3D = group) {
    return add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), segments, radius, 10), material, parent);
  }

  // ---------- Frame ----------
  const bb = v3(fit.bb);
  const steer = v3(fit.steer);
  const seatDir = v3(fit.seatDir);
  const headTop = v3(fit.headTop);
  const headBottom = v3(fit.headBottom);
  const seatTop = v3(fit.seatTop);
  const rear = v3(fit.rearAxle);
  const front = v3(fit.frontAxle);
  const deep = aero ? 1.7 : 1.05;
  tube(headBottom.clone().addScaledVector(steer, -0.012), headTop.clone().addScaledVector(steer, 0.008), 0.029, 0.023, paint, aero ? 1.25 : 1);
  tube(headTop.clone().addScaledVector(steer, -0.03), seatTop.clone().addScaledVector(seatDir, 0.01), 0.0185, 0.016, paint, deep);
  const downEnd = headBottom.clone().addScaledVector(steer, 0.035);
  tube(bb, downEnd, 0.027, 0.024, paint, deep);
  tube(bb, seatTop.clone().addScaledVector(seatDir, 0.02), 0.019, 0.017, paint, deep);
  // Bottom bracket shell.
  const shell = add(new THREE.CylinderGeometry(0.024, 0.024, 0.086, 20), paint);
  shell.position.copy(bb);
  shell.rotation.z = Math.PI / 2;
  const stayTop = seatTop.clone().addScaledVector(seatDir, aero ? -0.1 : -0.015);
  for (const side of [-1, 1]) {
    tube(bb.clone().setX(side * 0.035).add(new THREE.Vector3(0, 0, 0.02)), rear.clone().setX(side * 0.066), 0.013, 0.008, paint, 1.2);
    tube(stayTop.clone().setX(side * 0.018), rear.clone().setX(side * 0.064).add(new THREE.Vector3(0, 0.012, -0.006)), aero ? 0.011 : 0.009, 0.007, paint, aero ? 1.5 : 1);
    const dropout = add(new THREE.BoxGeometry(0.008, 0.035, 0.03), paint);
    dropout.position.copy(rear).setX(side * 0.066);
  }
  // A contrasting band on the down tube and seat tube, and a decal panel on the top tube.
  tube(bb.clone().lerp(downEnd, 0.42), bb.clone().lerp(downEnd, 0.66), 0.0255, 0.0248, accent, deep * 1.01);
  tube(bb.clone().lerp(seatTop, 0.6), bb.clone().lerp(seatTop, 0.7), 0.0193, 0.0191, accent, deep * 1.01);

  // Fork: crown and curved blades with a little rake.
  const forward = new THREE.Vector3(0, steer.z, -steer.y);
  const crown = headBottom.clone().addScaledVector(steer, -0.02);
  const crownBox = add(new THREE.BoxGeometry(0.1, 0.032, 0.05), paint);
  crownBox.position.copy(crown);
  crownBox.quaternion.setFromUnitVectors(Y, steer);
  for (const side of [-1, 1]) {
    const top = crown.clone().setX(side * 0.042);
    const mid = crown.clone().addScaledVector(steer, -0.2).addScaledVector(forward, 0.012).setX(side * 0.05);
    const end = front.clone().setX(side * 0.052);
    curve([top, mid, end], 0.013, paint, 16);
  }

  // ---------- Cockpit ----------
  const bar = v3(fit.bar);
  const stemStart = v3(fit.stemStart);
  const half = fit.barHalf;
  tube(headTop, stemStart.clone().addScaledVector(steer, -0.016), 0.0175, 0.0175, black);
  const steerCap = add(new THREE.CylinderGeometry(0.019, 0.021, 0.042, 18), aero ? paint : black);
  steerCap.position.copy(stemStart);
  steerCap.quaternion.setFromUnitVectors(Y, steer);
  tube(stemStart, bar, 0.017, 0.016, aero ? paint : black, 0.9);
  const clamp = add(new THREE.CylinderGeometry(0.021, 0.021, 0.046, 16), aero ? paint : black);
  clamp.position.copy(bar);
  clamp.rotation.z = Math.PI / 2;
  // Bars: bare alloy at the clamp, taped from the tops round the drops.
  const tops = half - 0.045;
  tube(new THREE.Vector3(-0.03, bar.y, bar.z), new THREE.Vector3(0.03, bar.y, bar.z), 0.0159, 0.0159, black);
  for (const side of [-1, 1]) {
    const x = (d: number) => side * (half + d);
    tube(new THREE.Vector3(side * 0.03, bar.y, bar.z), new THREE.Vector3(side * tops, bar.y, bar.z), 0.0165, 0.0165, tape);
    curve(
      [
        new THREE.Vector3(side * tops, bar.y, bar.z),
        new THREE.Vector3(x(-0.012), bar.y, bar.z - 0.014),
        new THREE.Vector3(x(0), bar.y + 0.002, bar.z - 0.045),
        new THREE.Vector3(x(0), bar.y, bar.z - 0.075),
        new THREE.Vector3(x(0.002), bar.y - 0.03, bar.z - 0.093),
        new THREE.Vector3(x(0.006), bar.y - 0.075, bar.z - 0.087),
        new THREE.Vector3(x(0.01), bar.y - 0.112, bar.z - 0.05),
        new THREE.Vector3(x(0.012), bar.y - 0.125, bar.z - 0.005),
        new THREE.Vector3(x(0.012), bar.y - 0.122, bar.z + 0.055),
      ],
      0.0165,
      tape,
      40,
    );
    // Brake/shift hood with its horn, and the lever blade below.
    const hoodBack = new THREE.Vector3(x(0), bar.y + 0.012, bar.z - 0.058);
    const hoodFront = new THREE.Vector3(x(0), bar.y + 0.034, bar.z - 0.112);
    const hood = add(new THREE.CapsuleGeometry(0.0185, hoodBack.distanceTo(hoodFront), 6, 14), black);
    hood.position.addVectors(hoodBack, hoodFront).multiplyScalar(0.5);
    hood.quaternion.setFromUnitVectors(Y, hoodFront.clone().sub(hoodBack).normalize());
    hood.scale.set(0.85, 1, 1.15);
    const horn = add(new THREE.SphereGeometry(0.013, 14, 10), black);
    horn.position.set(x(0), bar.y + 0.046, bar.z - 0.121);
    curve([new THREE.Vector3(x(0), bar.y + 0.02, bar.z - 0.122), new THREE.Vector3(x(0.003), bar.y - 0.04, bar.z - 0.127), new THREE.Vector3(x(0.008), bar.y - 0.098, bar.z - 0.098)], 0.0065, carbon, 12);
  }
  // Bike computer on an out-front mount.
  const mount = add(new THREE.BoxGeometry(0.016, 0.01, 0.07), black);
  mount.position.set(0, bar.y + 0.005, bar.z - 0.04);
  const unit = add(new THREE.BoxGeometry(0.05, 0.016, 0.08), black);
  unit.position.set(0, bar.y + 0.022, bar.z - 0.085);
  unit.rotation.x = 0.18;
  const display = add(new THREE.PlaneGeometry(0.042, 0.066), screen);
  display.position.set(0, bar.y + 0.031, bar.z - 0.083);
  display.rotation.x = -Math.PI / 2 + 0.18;

  // ---------- Saddle ----------
  const sit = v3(fit.sit);
  const rails = sit.clone().addScaledVector(seatDir, -0.04);
  tube(seatTop, rails.clone().addScaledVector(seatDir, -0.01), aero ? 0.0155 : 0.0136, aero ? 0.0155 : 0.0136, aero ? paint : black, aero ? 1.6 : 1);
  const seatClamp = add(new THREE.CylinderGeometry(0.02, 0.02, 0.016, 16), darkMetal);
  seatClamp.position.copy(seatTop);
  seatClamp.quaternion.setFromUnitVectors(Y, seatDir);
  const postHead = add(new THREE.BoxGeometry(0.03, 0.016, 0.05), black);
  postHead.position.copy(rails);
  {
    // Outline from above: broad at the back, a long narrow nose. Then a slight dip in the middle.
    const shape = new THREE.Shape();
    shape.moveTo(0, 0.1);
    shape.bezierCurveTo(0.05, 0.1, 0.072, 0.085, 0.07, 0.04);
    shape.bezierCurveTo(0.068, -0.01, 0.035, -0.04, 0.022, -0.09);
    shape.bezierCurveTo(0.016, -0.14, 0.018, -0.165, 0.0, -0.172);
    shape.bezierCurveTo(-0.018, -0.165, -0.016, -0.14, -0.022, -0.09);
    shape.bezierCurveTo(-0.035, -0.04, -0.068, -0.01, -0.07, 0.04);
    shape.bezierCurveTo(-0.072, 0.085, -0.05, 0.1, 0, 0.1);
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.012, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.01, bevelSegments: 4, curveSegments: 16 });
    geometry.rotateX(Math.PI / 2);
    const pos = geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i);
      const x = pos.getX(i);
      // Saddle-top z runs from +0.1 (back) to −0.172 (nose): dip the middle, lift the tail a touch.
      pos.setY(i, pos.getY(i) - 0.006 * Math.exp(-(((z + 0.02) / 0.07) ** 2)) + 0.004 * Math.max(0, z / 0.1) - 0.004 * (x / 0.07) ** 2);
    }
    geometry.computeVertexNormals();
    const saddle = add(geometry, saddleMat);
    saddle.position.set(0, sit.y + 0.002, sit.z);
    for (const side of [-1, 1]) curve([new THREE.Vector3(side * 0.02, sit.y - 0.01, sit.z - 0.13), new THREE.Vector3(side * 0.022, sit.y - 0.035, sit.z - 0.06), new THREE.Vector3(side * 0.024, sit.y - 0.035, sit.z + 0.02), new THREE.Vector3(side * 0.035, sit.y - 0.012, sit.z + 0.075)], 0.0035, steel, 12);
  }

  // ---------- Bottle ----------
  {
    const a = bb.clone().lerp(downEnd, 0.32);
    const b = bb.clone().lerp(downEnd, 0.62);
    const along = b.clone().sub(a).normalize();
    const up = new THREE.Vector3(0, along.z, -along.y).negate();
    if (up.y < 0) up.negate();
    const base = a.clone().addScaledVector(up, 0.05);
    const top = b.clone().addScaledVector(up, 0.05);
    tube(base, top, 0.036, 0.034, bottleMat);
    const cap = tube(top, top.clone().addScaledVector(along, 0.03), 0.02, 0.012, black);
    cap.castShadow = false;
    tube(a.clone().addScaledVector(up, 0.03), b.clone().addScaledVector(up, 0.03), 0.004, 0.004, black);
  }

  // ---------- Wheels ----------
  const R = fit.wheel;
  const depth = look.wheels === "shallow" ? 0.032 : 0.055;
  const wheels: THREE.Group[] = [];
  for (const at of [rear, front]) {
    const wheel = new THREE.Group();
    wheel.position.copy(at);
    group.add(wheel);
    const isRear = at === rear;
    const tyre = add(new THREE.TorusGeometry(R - 0.0135, 0.0135, 14, 72), rubber, wheel);
    tyre.rotation.y = Math.PI / 2;
    // Rim cross-section turned round the axle: tyre bed, deep flanks, rounded spoke bed.
    const rr = R - 0.025;
    const profile = [
      new THREE.Vector2(rr, -0.0115),
      new THREE.Vector2(rr - depth * 0.45, -0.0125),
      new THREE.Vector2(rr - depth * 0.9, -0.0085),
      new THREE.Vector2(rr - depth, 0),
      new THREE.Vector2(rr - depth * 0.9, 0.0085),
      new THREE.Vector2(rr - depth * 0.45, 0.0125),
      new THREE.Vector2(rr, 0.0115),
    ];
    const rimGeometry = new THREE.LatheGeometry(profile, 72);
    rimGeometry.rotateZ(Math.PI / 2);
    add(rimGeometry, rim, wheel);
    if (look.wheels === "disc" && isRear) {
      const lens = new THREE.LatheGeometry([new THREE.Vector2(0.02, 0.028), new THREE.Vector2(0.15, 0.019), new THREE.Vector2(rr - depth * 0.95, 0.008)], 64);
      lens.rotateZ(Math.PI / 2);
      add(lens, rim, wheel);
      const other = lens.clone();
      other.scale(-1, 1, 1);
      add(other, rim, wheel);
    } else {
      const spokes: THREE.BufferGeometry[] = [];
      const count = 24;
      for (let k = 0; k < count; k++) {
        const angle = (k / count) * Math.PI * 2;
        const side = k % 2 ? 1 : -1;
        const flange = isRear ? (side > 0 ? 0.026 : 0.036) : 0.03;
        const hubR = 0.022;
        const twist = isRear ? side * 0.22 : 0;
        const a = new THREE.Vector3(side * flange, Math.sin(angle + twist) * hubR, Math.cos(angle + twist) * hubR);
        const b = new THREE.Vector3(0, Math.sin(angle) * (rr - depth), Math.cos(angle) * (rr - depth));
        const dir = b.clone().sub(a);
        const g = new THREE.CylinderGeometry(0.0011, 0.0011, dir.length(), 4, 1);
        g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, dir.clone().normalize()));
        g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
        spokes.push(g);
      }
      add(mergeGeometries(spokes)!, darkMetal, wheel).castShadow = false;
      for (const g of spokes) g.dispose();
    }
    const hub = add(new THREE.CylinderGeometry(0.018, 0.018, 0.1, 16), darkMetal, wheel);
    hub.rotation.z = Math.PI / 2;
    for (const side of [-1, 1]) {
      const flange = add(new THREE.CylinderGeometry(0.026, 0.026, 0.004, 20), darkMetal, wheel);
      flange.rotation.z = Math.PI / 2;
      flange.position.x = side * (isRear ? (side > 0 ? 0.026 : 0.036) : 0.03);
    }
    // Disc rotor on the left.
    const rotor = add(new THREE.RingGeometry(0.056, 0.08, 48), rotorMat, wheel);
    rotor.rotation.y = -Math.PI / 2;
    rotor.position.x = -0.05;
    const spider = add(new THREE.CircleGeometry(0.056, 6), darkMetal, wheel);
    spider.rotation.y = -Math.PI / 2;
    spider.position.x = -0.049;
    wheels.push(wheel);
    // Caliper (doesn't turn with the wheel).
    const caliper = add(new THREE.BoxGeometry(0.03, 0.035, 0.065), black);
    caliper.position.copy(at).add(isRear ? new THREE.Vector3(-0.05, 0.035, -0.06) : new THREE.Vector3(-0.05, 0.055, 0.045));
    caliper.rotation.x = isRear ? 0.6 : -0.9;
    const axleEnd = add(new THREE.CylinderGeometry(0.009, 0.009, 0.15, 10), black);
    axleEnd.position.copy(at);
    axleEnd.rotation.z = Math.PI / 2;
  }

  // ---------- Drivetrain ----------
  const crankset = new THREE.Group();
  crankset.position.copy(bb);
  group.add(crankset);
  const ringX = 0.045;
  const big = add(chainringGeometry(52, 0.106, 0.088, 0.004), steel, crankset);
  big.position.x = ringX + 0.004;
  const small = add(chainringGeometry(36, 0.074, 0.06, 0.004), darkMetal, crankset);
  small.position.x = ringX - 0.003;
  for (let k = 0; k < 4; k++) {
    const arm = add(new THREE.BoxGeometry(0.008, 0.09, 0.016), black, crankset);
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    arm.position.set(ringX + 0.006, Math.cos(a) * 0.045, Math.sin(a) * 0.045);
    arm.rotation.x = -a;
  }
  const spindle = add(new THREE.CylinderGeometry(0.012, 0.012, 0.15, 12), darkMetal, crankset);
  spindle.rotation.z = Math.PI / 2;
  const rightArm = add(crankGeometry(fit.crank), carbon, crankset);
  rightArm.position.x = 0.072;
  const leftArm = add(crankGeometry(fit.crank), carbon, crankset);
  leftArm.position.x = -0.072;
  leftArm.rotation.x = Math.PI;
  const pedals: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    const pedal = new THREE.Group();
    group.add(pedal);
    const body = add(new THREE.BoxGeometry(0.06, 0.016, 0.085), black, pedal);
    body.position.x = side * 0.025;
    const plate = add(new THREE.BoxGeometry(0.05, 0.004, 0.05), steel, pedal);
    plate.position.set(side * 0.025, 0.0095, -0.005);
    const axle = add(new THREE.CylinderGeometry(0.007, 0.007, 0.05, 8), steel, pedal);
    axle.rotation.z = Math.PI / 2;
    axle.position.x = -side * 0.003;
    pedals.push(pedal);
  }

  // Cassette, derailleurs and chain on the right.
  for (let k = 0; k < 11; k++) {
    const r = 0.025 + (k / 10) * 0.036;
    const cog = add(new THREE.CylinderGeometry(r, r, 0.0018, 28), k % 2 ? steel : darkMetal);
    cog.rotation.z = Math.PI / 2;
    cog.position.copy(rear).setX(0.058 - k * 0.0038);
  }
  const chainCog = 0.038;
  const jockeyTop = rear.clone().add(new THREE.Vector3(0, -0.055, 0.008)).setX(ringX);
  const jockeyLow = rear.clone().add(new THREE.Vector3(0, -0.12, -0.01)).setX(ringX);
  for (const at of [jockeyTop, jockeyLow]) {
    const pulley = add(new THREE.CylinderGeometry(0.016, 0.016, 0.006, 16), black);
    pulley.rotation.z = Math.PI / 2;
    pulley.position.copy(at);
  }
  const cage = add(new THREE.BoxGeometry(0.004, 0.1, 0.03), darkMetal);
  cage.position.copy(jockeyTop.clone().lerp(jockeyLow, 0.5)).setX(ringX + 0.008);
  cage.rotation.x = Math.atan2(jockeyTop.z - jockeyLow.z, jockeyTop.y - jockeyLow.y);
  const mech = add(new THREE.BoxGeometry(0.02, 0.05, 0.035), black);
  mech.position.copy(rear).add(new THREE.Vector3(0.06, -0.025, 0.02));
  mech.rotation.x = 0.4;
  const frontMech = add(new THREE.BoxGeometry(0.012, 0.03, 0.06), black);
  frontMech.position.copy(bb.clone().addScaledVector(seatDir, 0.155)).setX(0.045);
  {
    const ringR = 0.106;
    const points = [
      new THREE.Vector3(ringX, bb.y + ringR, bb.z),
      new THREE.Vector3(ringX, rear.y + chainCog, rear.z),
      new THREE.Vector3(ringX, rear.y + chainCog * 0.7, rear.z + chainCog * 0.7),
      new THREE.Vector3(ringX, rear.y, rear.z + chainCog),
      new THREE.Vector3(ringX, jockeyTop.y + 0.012, jockeyTop.z + 0.016),
      new THREE.Vector3(ringX, jockeyTop.y - 0.014, jockeyTop.z + 0.016),
      new THREE.Vector3(ringX, jockeyLow.y + 0.012, jockeyLow.z - 0.016),
      new THREE.Vector3(ringX, jockeyLow.y - 0.016, jockeyLow.z),
      new THREE.Vector3(ringX, jockeyLow.y - 0.012, jockeyLow.z + 0.016),
      new THREE.Vector3(ringX, bb.y - ringR, bb.z + 0.01),
      new THREE.Vector3(ringX, bb.y - ringR * 0.7, bb.z - ringR * 0.7),
      new THREE.Vector3(ringX, bb.y, bb.z - ringR),
      new THREE.Vector3(ringX, bb.y + ringR * 0.7, bb.z - ringR * 0.7),
    ];
    const chain = new THREE.CatmullRomCurve3(points, true, "centripetal");
    add(new THREE.TubeGeometry(chain, 160, 0.0038, 5, true), darkMetal);
  }

  /** Turn the cranks and wheels and set each pedal under its foot. */
  function update(crank: number, pedalsAt: [readonly number[], readonly number[]], pitch: [number, number], wheelTurn: number) {
    crankset.rotation.x = -crank;
    for (let i = 0; i < 2; i++) {
      pedals[i].position.set(pedalsAt[i][0] - (i ? 1 : -1) * 0.025, pedalsAt[i][1], pedalsAt[i][2]);
      pedals[i].rotation.x = -pitch[i];
    }
    for (const wheel of wheels) wheel.rotation.x -= wheelTurn / R;
  }

  return {
    group,
    update,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
