// A thrown pebble and what happens when it lands, following the sequence high-speed footage
// of small-stone impacts shows:
//
// 1. The pebble punches a cavity and throws up a thin crown sheet whose rim breaks into
//    droplets (Rayleigh–Plateau), flung outward at 50–80°.
// 2. The cavity collapses after ~0.1 s; the inrushing water shoots a Worthington jet straight
//    up, which pinches a droplet off its tip before falling back.
// 3. Every one of those events disturbs the surface: the cavity launches the main ripple
//    packet, and the collapse, the jet and the bigger droplets each add their own smaller rings.
// 4. The pebble keeps sinking, slowed by drag, and fades into the murk.
//
// Lengths are world units (0.5 m). Gravity is scaled accordingly.

import * as THREE from "three";
import type { RippleKind } from "./ripples";
import { UNIT_METRES } from "./ripples";

const GRAVITY = 9.81 / UNIT_METRES;
const MAX_DROPLETS = 420;
const POOL = 6;

export interface SplashContext {
  scene: THREE.Scene;
  heightAt(x: number, z: number): number;
  floorAt(x: number, z: number): number;
  addRipple(x: number, z: number, kind: RippleKind, strength: number): void;
}

export interface SplashSystem {
  /** Lob a pebble from `from` so it lands at `to`. */
  throwPebble(from: THREE.Vector3, to: THREE.Vector3): void;
  /** A burst of droplets and rings, e.g. a fish breaking the surface. */
  splash(x: number, z: number, energy: number): void;
  update(delta: number): void;
  dispose(): void;
}

interface Droplet {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  size: number;
  ripples: boolean;
}

interface Impact {
  x: number;
  z: number;
  age: number;
  energy: number;
  crown: THREE.Mesh;
  jet: THREE.Mesh;
  jetHeight: number;
  pinched: boolean;
  collapsed: boolean;
  fell: boolean;
}

interface Pebble {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  spin: THREE.Vector3;
  inWater: boolean;
  sinkTime: number;
}

function createPebbleGeometry() {
  const geometry = new THREE.IcosahedronGeometry(1, 3);
  const position = geometry.getAttribute("position");
  const point = new THREE.Vector3();
  const seed = Math.random() * 10;
  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i);
    // Water-worn: flattened, slightly lumpy, no sharp edges.
    const lump = 1 + 0.07 * Math.sin(point.x * 3.1 + seed) * Math.sin(point.y * 2.7 + seed * 1.3) * Math.sin(point.z * 2.3 - seed);
    point.multiplyScalar(lump);
    point.y *= 0.62;
    point.z *= 1.18;
    position.setXYZ(i, point.x, point.y, point.z);
  }
  geometry.computeVertexNormals();
  return geometry;
}

export function createSplashSystem(context: SplashContext): SplashSystem {
  const { scene } = context;

  // Water in flight: clear, so mostly specular. Without a transmission pass, a bright,
  // glossy, slightly translucent material reads correctly at this size.
  const waterMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xd9e7e4,
    roughness: 0.04,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.78,
    envMapIntensity: 1.6,
  });
  const sheetMaterial = waterMaterial.clone();
  sheetMaterial.side = THREE.DoubleSide;
  sheetMaterial.depthWrite = false;

  const dropletGeometry = new THREE.SphereGeometry(1, 8, 6);
  const droplets = new THREE.InstancedMesh(dropletGeometry, waterMaterial, MAX_DROPLETS);
  droplets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  droplets.frustumCulled = false;
  droplets.count = 0;
  scene.add(droplets);
  const dropletStates: Droplet[] = [];

  // Crown: an open, flaring sheet with a scalloped rim (the cusps where droplets form).
  const crownProfile: THREE.Vector2[] = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    crownProfile.push(new THREE.Vector2(1 + t * 0.45 + t * t * 0.3, t));
  }
  const crownGeometry = new THREE.LatheGeometry(crownProfile, 40);
  {
    const position = crownGeometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i);
      const y = position.getY(i);
      const z = position.getZ(i);
      const angle = Math.atan2(z, x);
      const cusp = 1 + Math.max(0, Math.sin(angle * 11)) ** 3 * 0.35 * y;
      position.setY(i, y * cusp);
    }
    crownGeometry.computeVertexNormals();
  }

  // Worthington jet: a tapered column with a bulb forming at its tip.
  const jetProfile: THREE.Vector2[] = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const column = 1 - t * 0.62;
    const bulb = Math.exp(-((t - 0.9) ** 2) / 0.004) * 0.55;
    jetProfile.push(new THREE.Vector2(Math.max(0.001, column * (1 - t ** 8) + bulb), t));
  }
  jetProfile.push(new THREE.Vector2(0.001, 1.0));
  const jetGeometry = new THREE.LatheGeometry(jetProfile, 18);

  const impacts: Impact[] = [];
  const freeCrowns: THREE.Mesh[] = [];
  const freeJets: THREE.Mesh[] = [];
  for (let i = 0; i < POOL; i++) {
    const crown = new THREE.Mesh(crownGeometry, sheetMaterial);
    crown.visible = false;
    crown.renderOrder = 2;
    const jet = new THREE.Mesh(jetGeometry, waterMaterial);
    jet.visible = false;
    scene.add(crown, jet);
    freeCrowns.push(crown);
    freeJets.push(jet);
  }

  const pebbleGeometry = createPebbleGeometry();
  const pebbleMaterial = new THREE.MeshStandardMaterial({ color: 0x8a857a, roughness: 0.78 });
  const pebbles: Pebble[] = [];
  const freePebbles: THREE.Mesh[] = [];
  for (let i = 0; i < POOL; i++) {
    const mesh = new THREE.Mesh(pebbleGeometry, pebbleMaterial.clone());
    mesh.visible = false;
    mesh.castShadow = true;
    scene.add(mesh);
    freePebbles.push(mesh);
  }

  function spawnDroplet(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, ripples: boolean) {
    if (dropletStates.length >= MAX_DROPLETS) return;
    dropletStates.push({
      position: new THREE.Vector3(x, y, z),
      velocity: new THREE.Vector3(vx, vy, vz),
      size,
      ripples,
    });
  }

  function impact(x: number, z: number, energy: number) {
    // Main ripple packet from the cavity.
    context.addRipple(x, z, "pebble", 0.55 * energy);
    context.addRipple(x, z, "droplet", 0.25 * energy);

    const crown = freeCrowns.pop();
    const jet = freeJets.pop();
    if (crown && jet) {
      impacts.push({
        x,
        z,
        age: 0,
        energy,
        crown,
        jet,
        jetHeight: THREE.MathUtils.randFloat(0.32, 0.5) * energy,
        pinched: false,
        collapsed: false,
        fell: false,
      });
    }

    // Rim break-up.
    const count = Math.round(THREE.MathUtils.randFloat(28, 42) * energy);
    const surface = context.heightAt(x, z);
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const elevation = THREE.MathUtils.randFloat(0.9, 1.4);
      const speed = THREE.MathUtils.randFloat(1.1, 2.6) * Math.sqrt(energy);
      const rim = THREE.MathUtils.randFloat(0.05, 0.09);
      const horizontal = Math.cos(elevation) * speed;
      spawnDroplet(
        x + Math.cos(angle) * rim,
        surface + THREE.MathUtils.randFloat(0.03, 0.09),
        z + Math.sin(angle) * rim,
        Math.cos(angle) * horizontal,
        Math.sin(elevation) * speed,
        Math.sin(angle) * horizontal,
        THREE.MathUtils.randFloat(0.006, 0.016),
        i % 3 === 0,
      );
    }
  }

  function throwPebble(from: THREE.Vector3, to: THREE.Vector3) {
    const mesh = freePebbles.pop() ?? pebbles.shift()?.mesh;
    if (!mesh) return;
    const distance = from.distanceTo(to);
    const flightTime = THREE.MathUtils.clamp(0.42 + distance * 0.028, 0.5, 0.95);
    const velocity = new THREE.Vector3(
      (to.x - from.x) / flightTime,
      (to.y - from.y + 0.5 * GRAVITY * flightTime * flightTime) / flightTime,
      (to.z - from.z) / flightTime,
    );
    mesh.position.copy(from);
    mesh.scale.setScalar(THREE.MathUtils.randFloat(0.05, 0.075));
    mesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    const material = mesh.material as THREE.MeshStandardMaterial;
    material.color.setHSL(THREE.MathUtils.randFloat(0.07, 0.13), THREE.MathUtils.randFloat(0.05, 0.16), THREE.MathUtils.randFloat(0.22, 0.38));
    material.opacity = 1;
    material.transparent = false;
    mesh.visible = true;
    pebbles.push({
      mesh,
      velocity,
      spin: new THREE.Vector3(THREE.MathUtils.randFloatSpread(18), THREE.MathUtils.randFloatSpread(18), THREE.MathUtils.randFloatSpread(18)),
      inWater: false,
      sinkTime: 0,
    });
  }

  function splash(x: number, z: number, energy: number) {
    context.addRipple(x, z, "pebble", 0.3 * energy);
    context.addRipple(x, z, "droplet", 0.3 * energy);
    const surface = context.heightAt(x, z);
    const count = Math.round(22 * energy);
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = THREE.MathUtils.randFloat(0.6, 2.0) * Math.sqrt(energy);
      const elevation = THREE.MathUtils.randFloat(0.8, 1.45);
      spawnDroplet(
        x + Math.cos(angle) * 0.08,
        surface + 0.04,
        z + Math.sin(angle) * 0.08,
        Math.cos(angle) * Math.cos(elevation) * speed,
        Math.sin(elevation) * speed,
        Math.sin(angle) * Math.cos(elevation) * speed,
        THREE.MathUtils.randFloat(0.006, 0.014),
        i % 4 === 0,
      );
    }
  }

  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const stretchAxis = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);

  function update(delta: number) {
    if (delta <= 0) return;

    // ---- Pebbles ----
    for (let i = pebbles.length - 1; i >= 0; i--) {
      const pebble = pebbles[i];
      const { mesh, velocity, spin } = pebble;
      if (!pebble.inWater) {
        velocity.y -= GRAVITY * delta;
        mesh.position.addScaledVector(velocity, delta);
        mesh.rotation.x += spin.x * delta;
        mesh.rotation.y += spin.y * delta;
        mesh.rotation.z += spin.z * delta;
        const surface = context.heightAt(mesh.position.x, mesh.position.z);
        if (mesh.position.y <= surface && velocity.y < 0) {
          pebble.inWater = true;
          const speed = velocity.length();
          impact(mesh.position.x, mesh.position.z, THREE.MathUtils.clamp(speed / 9, 0.7, 1.25));
          // Water is ~800× denser than air: most of the momentum goes on the splash.
          velocity.multiplyScalar(0.18);
          spin.multiplyScalar(0.2);
        }
      } else {
        pebble.sinkTime += delta;
        // Terminal sinking speed for a small stone is ~0.5 m/s; drag pulls it toward that.
        const floor = context.floorAt(mesh.position.x, mesh.position.z) + mesh.scale.y * 0.6;
        velocity.x *= Math.exp(-4 * delta);
        velocity.z *= Math.exp(-4 * delta);
        velocity.y += (-1.0 - velocity.y) * (1 - Math.exp(-6 * delta));
        mesh.position.addScaledVector(velocity, delta);
        mesh.rotation.x += spin.x * delta;
        mesh.rotation.z += spin.z * delta;
        if (mesh.position.y <= floor) {
          mesh.position.y = floor;
          velocity.set(0, 0, 0);
          spin.set(0, 0, 0);
        }
        if (pebble.sinkTime > 9) {
          mesh.visible = false;
          pebbles.splice(i, 1);
          freePebbles.push(mesh);
        }
      }
    }

    // ---- Crowns and jets ----
    for (let i = impacts.length - 1; i >= 0; i--) {
      const impactState = impacts[i];
      impactState.age += delta;
      const { age, crown, jet, x, z, energy } = impactState;
      const surface = context.heightAt(x, z);

      // Crown sheet: rises and flares for ~0.12 s, then drains back.
      const crownLife = 0.26;
      if (age < crownLife) {
        const t = age / crownLife;
        crown.visible = true;
        crown.position.set(x, surface - 0.005, z);
        const radius = (0.05 + t * 0.07) * energy;
        const height = Math.sin(Math.min(t * 1.6, 1) * Math.PI) * 0.12 * energy;
        crown.scale.set(radius, Math.max(height, 0.001), radius);
        (crown.material as THREE.MeshPhysicalMaterial).opacity = 0.7;
      } else {
        crown.visible = false;
      }

      // Cavity collapse launches the jet.
      const jetStart = 0.11;
      const jetLife = 0.42;
      if (age >= jetStart && !impactState.collapsed) {
        impactState.collapsed = true;
        context.addRipple(x, z, "droplet", 0.35 * energy);
      }
      if (age >= jetStart && age < jetStart + jetLife) {
        const t = (age - jetStart) / jetLife;
        const height = Math.sin(t * Math.PI) * impactState.jetHeight;
        jet.visible = height > 0.01;
        jet.position.set(x, surface - 0.01, z);
        const thickness = 0.022 * energy * (1 - t * 0.35);
        jet.scale.set(thickness, Math.max(height, 0.001), thickness);
        if (!impactState.pinched && t > 0.42) {
          impactState.pinched = true;
          const tipSpeed = Math.PI * impactState.jetHeight / jetLife * Math.cos(t * Math.PI);
          spawnDroplet(x, surface + height, z, THREE.MathUtils.randFloatSpread(0.08), tipSpeed + 0.9, THREE.MathUtils.randFloatSpread(0.08), 0.018, true);
        }
      } else if (age >= jetStart + jetLife) {
        jet.visible = false;
        if (!impactState.fell) {
          impactState.fell = true;
          context.addRipple(x, z, "droplet", 0.28 * energy);
        }
      }

      if (age > jetStart + jetLife && age > crownLife) {
        crown.visible = false;
        jet.visible = false;
        freeCrowns.push(crown);
        freeJets.push(jet);
        impacts.splice(i, 1);
      }
    }

    // ---- Droplets ----
    let visible = 0;
    for (let i = dropletStates.length - 1; i >= 0; i--) {
      const droplet = dropletStates[i];
      droplet.velocity.y -= GRAVITY * delta;
      droplet.position.addScaledVector(droplet.velocity, delta);
      const surface = context.heightAt(droplet.position.x, droplet.position.z);
      if (droplet.position.y <= surface && droplet.velocity.y < 0) {
        if (droplet.ripples) {
          context.addRipple(droplet.position.x, droplet.position.z, "droplet", 0.06 + droplet.size * 7);
        }
        dropletStates.splice(i, 1);
      }
    }
    for (const droplet of dropletStates) {
      // Stretch along the velocity, as drops in flight look in a 1/60 s exposure.
      const speed = droplet.velocity.length();
      stretchAxis.copy(droplet.velocity).normalize();
      quaternion.setFromUnitVectors(up, stretchAxis.lengthSq() > 0 ? stretchAxis : up);
      scale.set(droplet.size, droplet.size * (1 + speed * 0.35), droplet.size);
      matrix.compose(droplet.position, quaternion, scale);
      droplets.setMatrixAt(visible++, matrix);
    }
    droplets.count = visible;
    droplets.instanceMatrix.needsUpdate = true;
  }

  return {
    throwPebble,
    splash,
    update,
    dispose() {
      dropletGeometry.dispose();
      crownGeometry.dispose();
      jetGeometry.dispose();
      pebbleGeometry.dispose();
      waterMaterial.dispose();
      sheetMaterial.dispose();
      pebbleMaterial.dispose();
      for (const mesh of [...freePebbles, ...pebbles.map((p) => p.mesh)]) (mesh.material as THREE.Material).dispose();
      droplets.dispose();
    },
  };
}
