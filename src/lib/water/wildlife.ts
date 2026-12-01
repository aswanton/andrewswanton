// Who lives on the pond this visit, and how they behave.
//
// Waterfowl (mallard drakes, hens, ducklings, mute swans) share one steering model: pick a
// goal, swim to it, keep clear of each other and the boat, now and then dabble (upend) or rest.
// Ducklings trail their mother in a loose line. A grey heron stands in the shallows and
// strikes at the water; dragonflies dart along the margin and dip to lay eggs.

import * as THREE from "three";
import type { RippleKind } from "./ripples";
import { createDragonfly, createHeron, createMallard, createSwan, type Dragonfly, type Heron, type MallardVariant, type Waterfowl } from "./models";
import type { WorldRecipe } from "./recipe";

export interface WildlifeContext {
  scene: THREE.Scene;
  fauna: WorldRecipe["fauna"];
  poolWidth: number;
  poolDepth: number;
  viewAngle: number;
  heightAt(x: number, z: number): number;
  floorAt(x: number, z: number): number;
  poolShapeFactor(angle: number): number;
  poolPoint(angle: number, factor: number): THREE.Vector3;
  keepInsidePool(position: THREE.Vector3, margin: number): THREE.Vector3;
  addRipple(x: number, z: number, kind: RippleKind, strength: number): void;
  /** The boat, if there is one this visit. */
  boat: { position: THREE.Vector3; radius: number } | null;
}

export interface Wildlife {
  update(elapsed: number, delta: number): void;
  /** Positions fish should keep clear of. */
  obstacles(): THREE.Vector3[];
  /** e.g. ["two mallards", "a heron"] */
  inhabitants: string[];
  resources: Array<THREE.BufferGeometry | THREE.Material | THREE.Texture>;
}

type BirdKind = MallardVariant | "swan";
type Behaviour = "cruise" | "dabble" | "rest" | "follow";

interface Bird {
  kind: BirdKind;
  model: Waterfowl;
  heading: number;
  speed: number;
  behaviour: Behaviour;
  timer: number;
  target: THREE.Vector2;
  dip: number;
  wakeTimer: number;
  leader: Bird | null;
  slot: number;
  radius: number;
  maxSpeed: number;
  turnRate: number;
  wakeStrength: number;
  phase: number;
}

const rand = THREE.MathUtils.randFloat;
const clamp = THREE.MathUtils.clamp;

function turnToward(current: number, target: number, maxStep: number) {
  const difference = Math.atan2(Math.sin(target - current), Math.cos(target - current));
  return current + clamp(difference, -maxStep, maxStep);
}

export function createWildlife(ctx: WildlifeContext): Wildlife {
  const { scene, fauna } = ctx;
  const resources: Wildlife["resources"] = [];
  const birds: Bird[] = [];

  function openWaterPoint(spread = 0.68) {
    const angle = Math.random() * Math.PI * 2;
    return ctx.poolPoint(angle, ctx.poolShapeFactor(angle) * Math.sqrt(Math.random()) * spread);
  }

  function addBird(kind: BirdKind, leader: Bird | null = null, slot = 0) {
    const model = kind === "swan" ? createSwan() : createMallard(kind);
    resources.push(...model.resources);
    const start = leader
      ? new THREE.Vector3(leader.model.group.position.x + rand(-0.8, 0.8), 0, leader.model.group.position.z + rand(-0.8, 0.8))
      : openWaterPoint();
    model.group.position.copy(start);
    if (kind === "duckling") model.group.scale.setScalar(rand(0.38, 0.46));
    scene.add(model.group);
    const bird: Bird = {
      kind,
      model,
      heading: Math.random() * Math.PI * 2,
      speed: 0,
      behaviour: leader ? "follow" : "cruise",
      timer: rand(1, 4),
      target: new THREE.Vector2(start.x, start.z),
      dip: 0,
      wakeTimer: 0,
      leader,
      slot,
      radius: kind === "swan" ? 1.0 : kind === "duckling" ? 0.2 : 0.45,
      maxSpeed: kind === "swan" ? 0.42 : kind === "duckling" ? 0.62 : 0.7,
      turnRate: kind === "swan" ? 0.7 : kind === "duckling" ? 2.4 : 1.15,
      wakeStrength: kind === "swan" ? 0.22 : kind === "duckling" ? 0.06 : 0.12,
      phase: Math.random() * 10,
    };
    bird.model.group.rotation.y = bird.heading;
    birds.push(bird);
    return bird;
  }

  for (let i = 0; i < fauna.swans; i++) addBird("swan");
  for (let i = 0; i < fauna.drakes; i++) addBird("drake");
  const hens: Bird[] = [];
  for (let i = 0; i < fauna.hens; i++) hens.push(addBird("hen"));
  if (hens.length > 0) {
    for (let i = 0; i < fauna.ducklings; i++) addBird("duckling", hens[0], i);
  }

  function chooseBehaviour(bird: Bird) {
    if (bird.leader) {
      bird.behaviour = Math.random() < 0.15 ? "dabble" : "follow";
      bird.timer = bird.behaviour === "dabble" ? rand(0.8, 1.8) : rand(2, 6);
      return;
    }
    const roll = Math.random();
    // Mothers with young keep moving and rarely upend.
    const hasYoung = birds.some((other) => other.leader === bird);
    bird.behaviour = roll < (hasYoung ? 0.08 : 0.26) ? "dabble" : roll < 0.43 ? "rest" : "cruise";
    bird.timer = bird.behaviour === "dabble" ? rand(2.2, 4.6) : bird.behaviour === "rest" ? rand(1.5, 4) : rand(5, 11);
    if (bird.behaviour === "cruise") {
      const point = openWaterPoint(bird.kind === "swan" ? 0.6 : 0.72);
      bird.target.set(point.x, point.z);
    }
  }

  // ---------- Heron ----------
  let heron: (Heron & { strikeTimer: number; strike: number; lookTimer: number; lookTarget: number; struck: boolean }) | null = null;
  if (fauna.heron) {
    const model = createHeron();
    resources.push(...model.resources);
    // Stand on the far side so it's in view, where the shelf is ankle deep.
    for (let attempt = 0; attempt < 40 && !heron; attempt++) {
      const angle = ctx.viewAngle + Math.PI + rand(-1.1, 1.1);
      for (let factor = ctx.poolShapeFactor(angle) - 0.005; factor > 0.6; factor -= 0.004) {
        const point = ctx.poolPoint(angle, factor);
        const floor = ctx.floorAt(point.x, point.z);
        if (floor < -0.08) {
          if (floor < -0.3) break;
          model.group.position.set(point.x, floor, point.z);
          model.group.rotation.y = Math.atan2(point.x, point.z) + rand(-0.6, 0.6); // face the open water
          heron = { ...model, strikeTimer: rand(5, 12), strike: 0, lookTimer: 2, lookTarget: 0, struck: false };
          scene.add(model.group);
          break;
        }
      }
    }
  }

  // ---------- Dragonflies ----------
  interface Darter {
    model: Dragonfly;
    position: THREE.Vector3;
    velocity: THREE.Vector3;
    target: THREE.Vector3;
    home: THREE.Vector3;
    timer: number;
    heading: number;
  }
  const darters: Darter[] = [];
  for (let i = 0; i < fauna.dragonflies; i++) {
    const model = createDragonfly();
    resources.push(...model.resources);
    const angle = Math.random() * Math.PI * 2;
    const home = ctx.poolPoint(angle, ctx.poolShapeFactor(angle) * rand(0.82, 0.98));
    home.y = rand(0.25, 0.6);
    model.group.position.copy(home);
    scene.add(model.group);
    darters.push({ model, position: home.clone(), velocity: new THREE.Vector3(), target: home.clone(), home, timer: rand(0.2, 1.5), heading: 0 });
  }

  const desired = new THREE.Vector2();
  const away = new THREE.Vector2();
  const tipWorld = new THREE.Vector3();

  function updateBird(bird: Bird, elapsed: number, delta: number) {
    const group = bird.model.group;
    const position = group.position;
    bird.timer -= delta;
    if (bird.timer <= 0) chooseBehaviour(bird);

    desired.set(0, 0);
    if (bird.behaviour === "cruise") {
      const dx = bird.target.x - position.x;
      const dz = bird.target.y - position.z;
      const distance = Math.hypot(dx, dz);
      if (distance < 0.6) bird.timer = 0;
      else desired.set(dx, dz).multiplyScalar(Math.min(bird.maxSpeed, distance * 0.3) / distance);
    } else if (bird.behaviour === "follow" && bird.leader) {
      // Trail behind the mother in a loose, wobbling line.
      const leader = bird.leader.model.group;
      const back = 0.45 + bird.slot * 0.32;
      const sway = Math.sin(elapsed * 0.9 + bird.phase) * 0.3;
      const fx = -Math.sin(leader.rotation.y);
      const fz = -Math.cos(leader.rotation.y);
      const tx = leader.position.x - fx * back - fz * sway;
      const tz = leader.position.z - fz * back + fx * sway;
      const dx = tx - position.x;
      const dz = tz - position.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 0.05) desired.set(dx, dz).multiplyScalar(Math.min(bird.maxSpeed, distance * 1.2) / distance);
    } else if (bird.behaviour === "dabble") {
      desired.set(-Math.sin(bird.heading), -Math.cos(bird.heading)).multiplyScalar(bird.speed * 0.3);
    }

    // Keep clear of each other and of the boat.
    for (const other of birds) {
      if (other === bird || other.leader === bird || bird.leader === other) continue;
      away.set(position.x - other.model.group.position.x, position.z - other.model.group.position.z);
      const distance = away.length();
      const minimum = bird.radius + other.radius + 0.35;
      if (distance < minimum && distance > 1e-3) desired.addScaledVector(away, ((minimum - distance) / minimum) * 0.6 / distance);
    }
    if (ctx.boat) {
      away.set(position.x - ctx.boat.position.x, position.z - ctx.boat.position.z);
      const distance = away.length();
      const minimum = bird.radius + ctx.boat.radius + 0.6;
      if (distance < minimum && distance > 1e-3) desired.addScaledVector(away, ((minimum - distance) / minimum) * 1.2 / distance);
    }

    const desiredSpeed = desired.length();
    if (desiredSpeed > 0.025) bird.heading = turnToward(bird.heading, Math.atan2(-desired.x, -desired.y), bird.turnRate * delta);
    bird.speed = THREE.MathUtils.damp(bird.speed, Math.min(desiredSpeed, bird.maxSpeed), bird.behaviour === "cruise" ? 0.85 : 1.4, delta);
    const previousX = position.x;
    const previousZ = position.z;
    // Models face local −z, so heading h points along (−sin h, −cos h).
    position.x -= Math.sin(bird.heading) * bird.speed * delta;
    position.z -= Math.cos(bird.heading) * bird.speed * delta;
    ctx.keepInsidePool(position, bird.radius + 0.35);
    group.rotation.y = bird.heading;

    // Float, bob and upend.
    bird.dip = THREE.MathUtils.damp(bird.dip, bird.behaviour === "dabble" ? 1 : 0, 1.7, delta);
    position.y = ctx.heightAt(position.x, position.z) + Math.sin(elapsed * 1.7 + bird.phase) * 0.004;
    group.rotation.x = Math.sin(elapsed * 1.5 + bird.phase) * 0.01;
    group.rotation.z = Math.sin(elapsed * 1.1 + bird.phase) * 0.012;
    bird.model.body.rotation.x = -bird.dip * (bird.kind === "swan" ? 0.95 : 1.25);
    const restless = bird.behaviour === "rest" ? Math.sin(elapsed * 0.7 + bird.phase) * 0.5 : 0;
    bird.model.head.rotation.x = -bird.dip * (bird.kind === "swan" ? 1.1 : 0.5) + Math.sin(elapsed * 1.2 + bird.phase) * 0.04;
    bird.model.head.rotation.y = restless;
    bird.model.wings[0].rotation.z = -bird.model.wingRest + Math.sin(elapsed * 1.7 + bird.phase) * 0.01;
    bird.model.wings[1].rotation.z = bird.model.wingRest - Math.sin(elapsed * 1.7 + bird.phase) * 0.01;
    const paddle = Math.sin(elapsed * (bird.kind === "duckling" ? 9 : bird.kind === "swan" ? 3.2 : 5.4) + bird.phase) *
      Math.min(bird.speed / 0.28, 1);
    bird.model.feet[0].rotation.x = paddle * 0.7;
    bird.model.feet[1].rotation.x = -paddle * 0.7;

    // A moving breast pushes out a little bow wave; a train of these forms the V wake.
    const travelled = Math.hypot(position.x - previousX, position.z - previousZ) / Math.max(delta, 1e-3);
    bird.wakeTimer += delta;
    const reach = bird.kind === "swan" ? 0.75 : 0.26 * group.scale.x;
    if (bird.wakeTimer >= 0.16 && travelled > 0.04) {
      ctx.addRipple(position.x - Math.sin(bird.heading) * reach, position.z - Math.cos(bird.heading) * reach, "wake", clamp(travelled * bird.wakeStrength, 0.006, bird.wakeStrength * 0.6));
      bird.wakeTimer = 0;
    }
    if (bird.behaviour === "dabble" && bird.dip > 0.6 && Math.random() < delta * 1.5) {
      ctx.addRipple(position.x - Math.sin(bird.heading) * reach * 1.2, position.z - Math.cos(bird.heading) * reach * 1.2, "droplet", bird.kind === "swan" ? 0.3 : 0.15);
    }
  }

  function updateHeron(elapsed: number, delta: number) {
    if (!heron) return;
    heron.lookTimer -= delta;
    if (heron.lookTimer <= 0) {
      heron.lookTarget = rand(-0.7, 0.7);
      heron.lookTimer = rand(1.5, 5);
    }
    heron.head.rotation.y = THREE.MathUtils.damp(heron.head.rotation.y, heron.lookTarget, 3, delta);
    heron.strikeTimer -= delta;
    if (heron.strikeTimer <= 0 && heron.strike === 0) {
      heron.strike = 1e-4;
      heron.struck = false;
    }
    if (heron.strike > 0) {
      heron.strike += delta;
      // Lightning-fast lunge (0.12 s), a pause with the bill in the water, then a slow recovery.
      const t = heron.strike;
      const lunge = t < 0.12 ? t / 0.12 : t < 0.5 ? 1 : Math.max(0, 1 - (t - 0.5) / 0.9);
      heron.neck.rotation.x = -lunge * 1.05;
      if (!heron.struck && t >= 0.12) {
        heron.struck = true;
        tipWorld.copy(heron.billTip);
        heron.neck.localToWorld(tipWorld);
        ctx.addRipple(tipWorld.x, tipWorld.z, "droplet", 0.35);
        ctx.addRipple(tipWorld.x, tipWorld.z, "pebble", 0.12);
      }
      if (t > 1.4) {
        heron.strike = 0;
        heron.neck.rotation.x = 0;
        heron.strikeTimer = rand(8, 22);
      }
    } else {
      // Breathing sway while it waits.
      heron.neck.rotation.x = Math.sin(elapsed * 0.6) * 0.02;
    }
  }

  function updateDarter(darter: Darter, elapsed: number, delta: number) {
    darter.timer -= delta;
    if (darter.timer <= 0) {
      darter.timer = rand(0.35, 2.4);
      const roll = Math.random();
      if (roll < 0.14) {
        // Dip to the surface to lay eggs.
        darter.target.set(darter.position.x + rand(-0.4, 0.4), 0.02, darter.position.z + rand(-0.4, 0.4));
        darter.timer = 0.45;
      } else {
        darter.target.set(darter.home.x + rand(-1.6, 1.6), rand(0.2, 0.9), darter.home.z + rand(-1.6, 1.6));
      }
      ctx.keepInsidePool(darter.target, -0.4);
    }
    // Stiff, well-damped spring: quick darts that stop dead, like the real thing.
    const stiffness = 26;
    const damping = 9;
    darter.velocity.x += ((darter.target.x - darter.position.x) * stiffness - darter.velocity.x * damping) * delta;
    darter.velocity.y += ((darter.target.y - darter.position.y) * stiffness - darter.velocity.y * damping) * delta;
    darter.velocity.z += ((darter.target.z - darter.position.z) * stiffness - darter.velocity.z * damping) * delta;
    darter.position.addScaledVector(darter.velocity, delta);
    const surface = ctx.heightAt(darter.position.x, darter.position.z);
    if (darter.position.y < surface + 0.03) {
      darter.position.y = surface + 0.03;
      ctx.addRipple(darter.position.x, darter.position.z, "droplet", 0.1);
      darter.target.y = rand(0.3, 0.7);
    }
    const horizontal = Math.hypot(darter.velocity.x, darter.velocity.z);
    if (horizontal > 0.15) darter.heading = Math.atan2(-darter.velocity.x, -darter.velocity.z);
    darter.model.group.position.copy(darter.position);
    darter.model.group.rotation.y = darter.heading;
    darter.model.group.rotation.x = clamp(-darter.velocity.y * 0.15, -0.5, 0.5);
    const beat = Math.sin(elapsed * 95 + darter.home.x) * 0.55;
    darter.model.wings.forEach((wing, index) => {
      wing.rotation.z = index < 2 ? beat : -beat;
    });
  }

  const obstacleList: THREE.Vector3[] = birds.map((bird) => bird.model.group.position);

  const count = (n: number, one: string, many: string) => (n === 0 ? null : n === 1 ? `a ${one}` : `${["", "", "two", "three", "four", "five", "six", "seven"][n] ?? n} ${many}`);
  const inhabitants = [
    count(fauna.swans, "mute swan", "mute swans"),
    count(fauna.drakes + fauna.hens, "mallard", "mallards"),
    hens.length > 0 && fauna.ducklings > 0 ? `${fauna.ducklings} ducklings` : null,
    heron ? "a grey heron" : null,
    count(darters.length, "dragonfly", "dragonflies"),
  ].filter((item): item is string => item !== null);

  return {
    update(elapsed, delta) {
      if (delta <= 0) return;
      for (const bird of birds) updateBird(bird, elapsed, delta);
      updateHeron(elapsed, delta);
      for (const darter of darters) updateDarter(darter, elapsed, delta);
    },
    obstacles: () => obstacleList,
    inhabitants,
    resources,
  };
}
