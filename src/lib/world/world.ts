// The procedural world: an endless generated landscape (once Experiment 003, now archived at src/pages/_world.astro). Streams terrain chunks from
// workers around the viewer, with plants, water, wildlife, sky and weather.
import * as THREE from "three";
// First: it hooks every lit material so the sea can light and colour it (see underwater.ts).
import { newWaterType, swellAmplitude, swellAt, waterTypeFor, waterUniforms, type SwellSample } from "./underwater";
import { createSeaLife } from "./sealife";
import { createAtmosphere, type WeatherName } from "./atmosphere";
import { createFauna } from "./fauna";
import { createFlora, createWindUniforms } from "./flora";
import { chunkIndices, type ChunkResult } from "./generate";
import { createSurfaceUniforms, createTerrainMaterial, createWaterMaterial } from "./materials";
import { createPipeline } from "./postfx";
import { CHUNK_SIZE, GRASS_CELL, INSTANCE_STRIDE, PLANTS } from "./species";
import { Biome, BIOME_NAMES, createTerrain, newSample, WaterKind, type Terrain } from "./terrain";
import type { RouteData } from "../ride/route";

/** Ride mode (Experiment 003): a road through the world and a controller that drives the camera. */
export interface RideHook {
  route: RouteData;
  /** Runs every frame in place of the walking controls; must place the camera. */
  update(dt: number, ctx: { scene: THREE.Scene; camera: THREE.PerspectiveCamera; terrain: Terrain; elapsed: number }): void;
}

export interface HudState {
  biome: string;
  weather: string;
  time: string;
  temperature: number;
  elevation: number;
  wind: number;
  x: number;
  z: number;
  heading: number;
  mode: "walking" | "swimming" | "diving" | "flying";
  /** Metres below the surface while diving. */
  depth: number;
  wildlife: string[];
  loading: number;
}

export interface WorldOptions {
  canvas: HTMLCanvasElement;
  stage: HTMLElement;
  seed: number;
  map?: HTMLCanvasElement;
  onHud?: (hud: HudState) => void;
  onReady?: () => void;
  startHours?: number;
  startWeather?: WeatherName;
  ride?: RideHook;
}

export interface World {
  /** Hold a direction from on-screen buttons. */
  press(key: string, down: boolean): void;
  cycleWeather(): void;
  advanceTime(hours: number): void;
  toggleFly(): void;
  /** Look around by turning the phone or tablet (device orientation). */
  setMotionLook(on: boolean): void;
  /** A JPEG of the next rendered frame. */
  capture(): Promise<Blob | null>;
  dispose(): void;
}

interface Chunk {
  key: string;
  cx: number;
  cz: number;
  config: string;
  pending: string | null;
  group: THREE.Group | null;
  /** Detail ring the chunk is built (or being built) for; held with some slack so it doesn't flip at every boundary. */
  ring: number;
}

interface CoverCell {
  key: string;
  group: THREE.Group | null;
  pending: boolean;
}

type Job =
  | { kind: "chunk"; key: string; config: string; cx: number; cz: number; segs: number; plantRing: number; near: boolean; priority: number }
  | { kind: "cover"; key: string; x0: number; z0: number; priority: number }
  | { kind: "map"; x: number; z: number; priority: number };

export function createWorld(options: WorldOptions): World | null {
  const { canvas, stage, seed } = options;
  const coarse = matchMedia("(pointer: coarse)").matches;
  const lowEnd = coarse || (navigator.hardwareConcurrency ?? 4) <= 4;
  const quality = {
    rings: lowEnd ? 6 : 9,
    pixelRatio: Math.min(window.devicePixelRatio, lowEnd ? 1.25 : 1.75),
    shadow: lowEnd ? 1024 : 4096,
    coverRadius: lowEnd ? 40 : 60,
    coverDensity: lowEnd ? 0.8 : 1.3,
  };

  let renderer: THREE.WebGLRenderer;
  try {
    // Antialiasing happens in the scene's own multisampled target (see postfx.ts).
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", reversedDepthBuffer: true });
  } catch (error) {
    console.error("WebGL unavailable", error);
    return null;
  }
  renderer.setPixelRatio(quality.pixelRatio);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(65, 1, 0.25, 12000);
  const viewDistance = (quality.rings + 0.5) * CHUNK_SIZE;

  const ride = options.ride ?? null;
  const terrain = createTerrain(seed, ride?.route);
  const probe = newSample();
  const spawn = ride ? { x: ride.route.xs[0], z: ride.route.zs[0] } : terrain.findSpawn();

  const atmosphere = createAtmosphere(renderer, scene, camera, {
    viewDistance,
    shadowSize: quality.shadow,
    startHours: options.startHours ?? 7 + Math.random() * 9,
    startWeather: options.startWeather,
  });
  const surface = createSurfaceUniforms();
  const wind = createWindUniforms();
  wind.uFadeNear.value = quality.coverRadius * 0.62;
  wind.uFadeFar.value = quality.coverRadius * 0.98;
  const terrainMaterial = createTerrainMaterial(surface);
  const waterMaterial = createWaterMaterial(surface, lowEnd ? 20 : 40);
  const flora = createFlora(wind);
  const fauna = createFauna(scene, terrain, seed, lowEnd ? 18 : 32);
  const pipeline = createPipeline(renderer, scene, camera, surface, { ao: !lowEnd, samples: lowEnd ? 2 : 4, bloomLevels: 6 });
  const sunRadiance = new THREE.Color();
  const indexCache = new Map<number, THREE.BufferAttribute>();
  const world = new THREE.Group();
  scene.add(world);

  // ---------- Workers ----------
  const workerCount = Math.max(1, Math.min(4, (navigator.hardwareConcurrency ?? 4) - 1));
  const workers: { worker: Worker; busy: boolean }[] = [];
  const results: { data: any; job: Job }[] = [];
  const inflight = new Map<number, Job>();
  let jobId = 0;
  for (let i = 0; i < workerCount; i++) {
    const worker = new Worker(new URL("./chunk-worker.ts", import.meta.url), { type: "module" });
    worker.postMessage({ type: "init", seed, road: ride?.route ?? null });
    const slot = { worker, busy: false };
    worker.onmessage = (event) => {
      slot.busy = false;
      const job = inflight.get(event.data.id);
      inflight.delete(event.data.id);
      if (job) results.push({ data: event.data, job });
    };
    workers.push(slot);
  }
  let queue: Job[] = [];

  function dispatch() {
    if (!queue.length) return;
    queue.sort((a, b) => a.priority - b.priority);
    for (const slot of workers) {
      if (slot.busy || !queue.length) continue;
      const job = queue.shift()!;
      const id = ++jobId;
      inflight.set(id, job);
      markPending(job);
      slot.busy = true;
      if (job.kind === "chunk") {
        slot.worker.postMessage({ type: "chunk", id, cx: job.cx, cz: job.cz, size: CHUNK_SIZE, segs: job.segs, plantRing: job.plantRing });
      } else if (job.kind === "cover") {
        slot.worker.postMessage({ type: "cover", id, x0: job.x0, z0: job.z0, size: GRASS_CELL, density: quality.coverDensity });
      } else {
        slot.worker.postMessage({ type: "map", id, x: job.x, z: job.z, res: 128, scale: 10 });
      }
    }
  }

  // ---------- Chunks ----------
  const chunks = new Map<string, Chunk>();

  function lodFor(ring: number) {
    const segs = ring <= 1 ? 64 : ring <= 3 ? 32 : ring <= 6 ? 16 : 8;
    const plantRing = ring <= 1 ? 1 : ring <= 2 ? 2 : ring <= 3 ? 3 : ring <= 4 ? 4 : ring <= 6 ? 6 : -1;
    const near = ring <= 1;
    return { segs, plantRing, near, config: `${segs}|${plantRing}|${near ? 1 : 0}` };
  }

  function indexFor(segs: number) {
    let index = indexCache.get(segs);
    if (!index) {
      index = new THREE.BufferAttribute(chunkIndices(segs), 1);
      indexCache.set(segs, index);
    }
    return index;
  }

  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const color = new THREE.Color();

  function instanced(geometry: THREE.BufferGeometry, material: THREE.Material, list: Float32Array, castShadow: boolean) {
    const count = list.length / INSTANCE_STRIDE;
    const meshInstances = new THREE.InstancedMesh(geometry, material, count);
    for (let i = 0; i < count; i++) {
      const o = i * INSTANCE_STRIDE;
      position.set(list[o], list[o + 1], list[o + 2]);
      quaternion.setFromAxisAngle(UP, list[o + 3]);
      scale.setScalar(list[o + 4]);
      matrix.compose(position, quaternion, scale);
      meshInstances.setMatrixAt(i, matrix);
      meshInstances.setColorAt(i, color.setRGB(list[o + 5], list[o + 6], list[o + 7]));
    }
    meshInstances.instanceMatrix.needsUpdate = true;
    if (meshInstances.instanceColor) meshInstances.instanceColor.needsUpdate = true;
    meshInstances.computeBoundingSphere();
    meshInstances.castShadow = castShadow;
    meshInstances.receiveShadow = true;
    return meshInstances;
  }

  function buildChunkGroup(result: ChunkResult, segs: number, near: boolean) {
    const group = new THREE.Group();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(result.positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(result.normals, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(result.colors, 3));
    geometry.setIndex(indexFor(segs));
    const x0 = result.positions[0];
    const z0 = result.positions[2];
    geometry.boundingBox = new THREE.Box3(new THREE.Vector3(x0, result.minY, z0), new THREE.Vector3(x0 + CHUNK_SIZE, result.maxY, z0 + CHUNK_SIZE));
    geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
    const ground = new THREE.Mesh(geometry, terrainMaterial);
    ground.receiveShadow = true;
    ground.castShadow = near;
    group.add(ground);

    if (result.water) {
      const w = result.water;
      const count = w.depth.length;
      const waterGeometry = new THREE.BufferGeometry();
      waterGeometry.setAttribute("position", new THREE.BufferAttribute(w.positions, 3));
      const normals = new Float32Array(count * 3);
      const uvs = new Float32Array(count * 2);
      for (let i = 0; i < count; i++) {
        normals[i * 3 + 1] = 1;
        uvs[i * 2] = w.positions[i * 3] / 19;
        uvs[i * 2 + 1] = w.positions[i * 3 + 2] / 19;
      }
      waterGeometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
      waterGeometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
      waterGeometry.setAttribute("depth", new THREE.BufferAttribute(w.depth, 1));
      waterGeometry.setAttribute("flow", new THREE.BufferAttribute(w.flow, 3));
      waterGeometry.setIndex(new THREE.BufferAttribute(w.indices, 1));
      waterGeometry.computeBoundingSphere();
      if (waterGeometry.boundingSphere) waterGeometry.boundingSphere.radius += 4;
      const water = new THREE.Mesh(waterGeometry, waterMaterial);
      water.receiveShadow = true;
      water.renderOrder = 2;
      water.layers.set(1);
      group.add(water);
    }

    result.plants.forEach((list, i) => {
      if (!list) return;
      const species = PLANTS[i];
      for (const part of flora.models[species.name].parts) {
        group.add(instanced(near ? part.near : part.far, part.material, list, near && !!species.castShadow));
      }
    });
    return group;
  }

  function disposeGroup(group: THREE.Group) {
    group.traverse((object) => {
      const m = object as THREE.Mesh;
      if (m.isMesh && !(m as THREE.InstancedMesh).isInstancedMesh) {
        // Shared index buffers stay cached; only per-chunk attributes go.
        m.geometry.dispose();
      } else if ((m as THREE.InstancedMesh).isInstancedMesh) {
        (m as THREE.InstancedMesh).dispose();
      }
    });
    group.removeFromParent();
  }

  // ---------- Ground cover (grass and flowers near the viewer) ----------
  const cover = new Map<string, CoverCell>();

  function buildCover(lists: Float32Array[]) {
    const group = new THREE.Group();
    lists.forEach((list, i) => {
      if (!list.length) return;
      const { geometry, material } = flora.cover[i];
      const m = instanced(geometry, material, list, false);
      group.add(m);
    });
    return group;
  }

  // ---------- Player ----------
  const player = {
    x: spawn.x,
    z: spawn.z,
    y: terrain.sample(spawn.x, spawn.z, probe).height + 1.7,
    yaw: 0,
    pitch: -0.04,
    speed: 0,
    turn: 0,
    vy: 0,
    jump: 0,
    flying: false,
    flyHeight: 0,
    bob: 0,
    /** Under the sea surface, swimming in three dimensions. */
    diving: false,
    /** Swimming velocity while diving. */
    sx: 0,
    sy: 0,
    sz: 0,
    /** Head tilt from the waves while floating. */
    tiltPitch: 0,
    tiltRoll: 0,
  };
  // Face whichever way has the longest view (the lowest ground ahead).
  {
    let best = Infinity;
    for (let a = 0; a < 16; a++) {
      const yaw = (a / 16) * Math.PI * 2;
      let sum = 0;
      for (const d of [60, 140, 260]) sum += terrain.sample(spawn.x - Math.sin(yaw) * d, spawn.z - Math.cos(yaw) * d, probe).height;
      if (sum < best) {
        best = sum;
        player.yaw = yaw;
      }
    }
  }

  const debug = { renderer, scene, camera, fx: pipeline.settings, pipeline, terrain, flora, get fauna() { return fauna; }, get player() { return player; }, atmosphere, step: (dt: number, n = 1) => { for (let i = 0; i < n; i++) step(dt); } };
  if (import.meta.env.DEV) (window as any).__world = debug;
  const keys = new Set<string>();
  const KEYMAP: Record<string, string> = {
    ArrowUp: "forward", KeyW: "forward",
    ArrowDown: "back", KeyS: "back",
    ArrowLeft: "left", ArrowRight: "right",
    KeyA: "strafeLeft", KeyD: "strafeRight",
    ShiftLeft: "fast", ShiftRight: "fast",
    Space: "jump",
    KeyC: "dive", KeyX: "dive",
  };
  function onKeyDown(event: KeyboardEvent) {
    if (ride) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const action = KEYMAP[event.code];
    if (action) {
      keys.add(action);
      event.preventDefault();
    } else if (event.code === "KeyF") {
      toggleFly();
    } else if (event.code === "KeyM" && options.map) {
      options.map.hidden = !options.map.hidden;
    }
  }
  function onKeyUp(event: KeyboardEvent) {
    const action = KEYMAP[event.code];
    if (action) keys.delete(action);
  }
  function onBlur() {
    keys.clear();
  }
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);

  // Drag to look around.
  let dragging: { id: number; x: number; y: number } | null = null;
  function onPointerDown(event: PointerEvent) {
    if (ride) return;
    dragging = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    canvas.focus({ preventScroll: true });
  }
  function onPointerMove(event: PointerEvent) {
    if (!dragging || dragging.id !== event.pointerId) return;
    const dx = event.clientX - dragging.x;
    const dy = event.clientY - dragging.y;
    dragging.x = event.clientX;
    dragging.y = event.clientY;
    player.yaw -= dx * 0.0045;
    player.pitch = THREE.MathUtils.clamp(player.pitch - dy * 0.0035, -1.3, 1.2);
  }
  function onPointerUp(event: PointerEvent) {
    if (dragging?.id === event.pointerId) dragging = null;
  }
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);

  // Turn the phone to look around. Device orientation gives an absolute attitude; only the change
  // since the last reading is applied, so it mixes with dragging and the turn buttons, and
  // switching it on never jerks the view.
  let motionLook = false;
  let lastDevice: { yaw: number; pitch: number } | null = null;
  const deviceEuler = new THREE.Euler();
  const deviceQuat = new THREE.Quaternion();
  const screenQuat = new THREE.Quaternion();
  const deviceLook = new THREE.Vector3();
  const TO_CAMERA = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -90° about X: the camera looks out of the back of the screen
  const Z_AXIS = new THREE.Vector3(0, 0, 1);
  function onDeviceOrientation(event: DeviceOrientationEvent) {
    if (!motionLook || event.alpha === null || event.beta === null || event.gamma === null) return;
    const deg = Math.PI / 180;
    deviceEuler.set(event.beta * deg, event.alpha * deg, -event.gamma * deg, "YXZ");
    deviceQuat.setFromEuler(deviceEuler).multiply(TO_CAMERA);
    const screenAngle = (screen.orientation?.angle ?? (window as { orientation?: number }).orientation ?? 0) * deg;
    deviceQuat.multiply(screenQuat.setFromAxisAngle(Z_AXIS, -screenAngle));
    deviceLook.set(0, 0, -1).applyQuaternion(deviceQuat);
    const yaw = Math.atan2(-deviceLook.x, -deviceLook.z);
    const pitch = Math.asin(THREE.MathUtils.clamp(deviceLook.y, -1, 1));
    if (lastDevice) {
      // Heading is meaningless looking straight up or down.
      if (Math.abs(deviceLook.y) < 0.96) {
        let dYaw = yaw - lastDevice.yaw;
        dYaw -= Math.round(dYaw / (Math.PI * 2)) * Math.PI * 2;
        player.yaw += dYaw;
      }
      player.pitch = THREE.MathUtils.clamp(player.pitch + (pitch - lastDevice.pitch), -1.3, 1.2);
    }
    lastDevice = { yaw, pitch };
  }
  window.addEventListener("deviceorientation", onDeviceOrientation);
  function setMotionLook(on: boolean) {
    motionLook = on;
    lastDevice = null;
  }

  function toggleFly() {
    player.flying = !player.flying;
  }

  let mode: HudState["mode"] = "walking";

  function movePlayer(dt: number) {
    const fast = keys.has("fast");
    const forward = (keys.has("forward") ? 1 : 0) - (keys.has("back") ? 1 : 0);
    const strafe = (keys.has("strafeRight") ? 1 : 0) - (keys.has("strafeLeft") ? 1 : 0);
    const turn = (keys.has("left") ? 1 : 0) - (keys.has("right") ? 1 : 0);
    player.turn += (turn * 1.7 - player.turn) * Math.min(1, dt * 8);
    player.yaw += player.turn * dt;

    terrain.sample(player.x, player.z, probe);
    const swimming = !player.flying && probe.water > probe.height + 1.35;
    const openSea = swimming && probe.waterKind === WaterKind.Ocean;
    if (player.diving && !openSea) player.diving = false;
    if (player.diving) {
      dive(dt, fast, forward, strafe);
      return;
    }
    // Dive: C, or swim forward looking well down, where there's room.
    if (openSea && probe.water - probe.height > 2.4 && (keys.has("dive") || (forward > 0 && player.pitch < -0.55))) {
      player.diving = true;
      player.sx = -Math.sin(player.yaw) * player.speed * 0.5;
      player.sz = -Math.cos(player.yaw) * player.speed * 0.5;
      player.sy = -1.6;
      player.y = Math.min(player.y, probe.water - 0.2);
      bubbleBurst = 1;
      dive(dt, fast, forward, strafe);
      return;
    }
    mode = player.flying ? "flying" : swimming ? "swimming" : "walking";
    const base = player.flying ? (fast ? 120 : 35) : swimming ? (fast ? 9 : 2.4) : fast ? 28 : 5.5;
    const target = (forward !== 0 || strafe !== 0 ? base : 0) * (forward < 0 && !strafe ? 0.6 : 1);
    player.speed += (target - player.speed) * Math.min(1, dt * (target > player.speed ? 3 : 5));
    const length = Math.hypot(forward, strafe) || 1;
    const fx = -Math.sin(player.yaw);
    const fz = -Math.cos(player.yaw);
    const rx = -fz;
    const rz = fx;
    const dirX = (fx * forward + rx * strafe) / length;
    const dirZ = (fz * forward + rz * strafe) / length;
    if (forward || strafe) {
      player.x += dirX * player.speed * dt;
      player.z += dirZ * player.speed * dt;
    } else if (player.speed > 0.01) {
      player.x += fx * player.speed * dt * 0.3;
      player.z += fz * player.speed * dt * 0.3;
    }

    terrain.sample(player.x, player.z, probe);
    const ground = probe.height;
    let eye: number;
    if (player.flying) {
      player.flyHeight += (70 - player.flyHeight) * Math.min(1, dt * 0.8);
      eye = Math.max(ground, probe.water) + player.flyHeight;
    } else {
      player.flyHeight += (0 - player.flyHeight) * Math.min(1, dt * 1.5);
      const walking = ground + 1.7;
      // Floating: ride the actual swell (the same waves the water draws), head just clear.
      let floating = probe.water + 0.4 + Math.sin(performance.now() * 0.0016) * 0.06;
      let tiltP = 0;
      let tiltR = 0;
      if (probe.waterKind === WaterKind.Ocean) {
        swellAt(player.x, player.z, elapsed, swellAmplitude(probe.water - ground, atmosphere.wind), 0, swell);
        floating = probe.water + swell.height + 0.28;
        if (swimming) {
          tiltP = Math.atan(swell.dx * fx + swell.dz * fz) * 0.55;
          tiltR = Math.atan(swell.dx * rx + swell.dz * rz) * 0.55;
        }
      }
      player.tiltPitch += (tiltP - player.tiltPitch) * Math.min(1, dt * 3);
      player.tiltRoll += (tiltR - player.tiltRoll) * Math.min(1, dt * 3);
      eye = (probe.water > ground + 1.35 ? floating : walking) + player.flyHeight;
      // Jump.
      if (keys.has("jump") && player.jump === 0 && !swimming) player.vy = 4.6;
      player.vy -= 9.81 * dt;
      player.jump = Math.max(0, player.jump + player.vy * dt);
      if (player.jump === 0) player.vy = 0;
      eye += player.jump;
      // Footsteps.
      if (player.speed > 0.5 && !swimming && player.jump === 0) player.bob += dt * player.speed * 1.9;
      eye += Math.sin(player.bob) * 0.035 * Math.min(1, player.speed / 5) * (fast ? 0.4 : 1);
    }
    // Ease vertical motion so steps over rough ground feel like walking, not teleporting.
    const ease = player.flying ? 3 : 14;
    player.y += (eye - player.y) * Math.min(1, dt * ease);
    if (player.y < ground + 0.6) player.y = ground + 0.6;
    camera.position.set(player.x, player.y, player.z);
    camera.rotation.set(player.pitch + player.tiltPitch, player.yaw, Math.sin(player.bob * 0.5) * 0.004 - player.tiltRoll, "YXZ");
  }

  const swell: SwellSample = { height: 0, dx: 0, dz: 0, ox: 0, oy: 0, oz: 0 };
  let bubbleBurst = 0;

  /**
   * Swimming under the sea: the way you look is the way you go. Water is thick, so you speed
   * up slowly and glide to a stop; the swell rocks you to and fro (less the deeper you are),
   * and you come up when you reach the surface.
   */
  function dive(dt: number, fast: boolean, forward: number, strafe: number) {
    mode = "diving";
    const speed = fast ? 4.2 : 1.7;
    const cp = Math.cos(player.pitch);
    const lx = -Math.sin(player.yaw) * cp;
    const ly = Math.sin(player.pitch);
    const lz = -Math.cos(player.yaw) * cp;
    const rx = Math.cos(player.yaw);
    const rz = -Math.sin(player.yaw);
    const up = (keys.has("jump") ? 1 : 0) - (keys.has("dive") ? 1 : 0);
    let tx = lx * forward + rx * strafe;
    let ty = ly * forward + up;
    let tz = lz * forward + rz * strafe;
    const len = Math.hypot(tx, ty, tz);
    if (len > 1) {
      tx /= len;
      ty /= len;
      tz /= len;
    }
    const k = 1 - Math.exp(-dt * (len > 0 ? 1.5 : 0.8));
    player.sx += (tx * speed - player.sx) * k;
    player.sy += (ty * speed - player.sy) * k;
    player.sz += (tz * speed - player.sz) * k;
    // Close to neutral buoyancy: a slow drift up when you stop finning.
    if (len === 0) player.sy += 0.05 * dt;

    let nx = player.x + player.sx * dt;
    let nz = player.z + player.sz * dt;
    terrain.sample(nx, nz, probe);
    if (probe.waterKind !== WaterKind.Ocean || probe.water - probe.height < 1.2) {
      // The shore: slide along it rather than swim into the beach.
      nx = player.x;
      nz = player.z;
      player.sx *= 0.3;
      player.sz *= 0.3;
      terrain.sample(nx, nz, probe);
    }
    player.x = nx;
    player.z = nz;
    let y = player.y + player.sy * dt;
    const ground = probe.height;
    if (y < ground + 0.7) {
      y = ground + 0.7;
      player.sy = Math.max(player.sy, 0);
    }
    const below = Math.max(0, probe.water - y);
    swellAt(player.x, player.z, elapsed, swellAmplitude(probe.water - ground, atmosphere.wind), below, swell);
    const surfaceY = probe.water + swell.height;
    if (y > surfaceY - 0.5) {
      if (player.sy > -0.1 && up >= 0 && !(forward > 0 && player.pitch < -0.3)) {
        // Break the surface.
        player.diving = false;
        player.speed = Math.hypot(player.sx, player.sz);
        player.y = surfaceY + 0.28;
        surfaced = 1;
        camera.position.set(player.x, player.y, player.z);
        return;
      }
      y = surfaceY - 0.5;
    }
    player.y = y;
    player.speed = Math.hypot(player.sx, player.sz);
    // A swimmer's rhythm: a slow rock with each kick.
    const effort = Math.min(1, Math.hypot(player.sx, player.sy, player.sz) / 2);
    player.bob += dt * (0.9 + effort * 1.6);
    player.tiltPitch += (0 - player.tiltPitch) * Math.min(1, dt * 2);
    player.tiltRoll += (0 - player.tiltRoll) * Math.min(1, dt * 2);
    camera.position.set(player.x + swell.ox, player.y + swell.oy * 0.8 + Math.sin(player.bob) * 0.03 * effort, player.z + swell.oz);
    camera.rotation.set(player.pitch + Math.sin(player.bob) * 0.008 * effort, player.yaw, Math.sin(player.bob * 0.5) * 0.012 * effort + swell.ox * 0.01, "YXZ");
  }
  let surfaced = 0;

  // ---------- Streaming ----------
  let loading = 1;
  let ready = false;

  function stream() {
    const pcx = Math.floor(player.x / CHUNK_SIZE);
    const pcz = Math.floor(player.z / CHUNK_SIZE);
    const forwardX = -Math.sin(player.yaw);
    const forwardZ = -Math.cos(player.yaw);
    const wanted = new Set<string>();
    const jobs: Job[] = [];
    let missingNear = 0;
    let nearTotal = 0;
    for (let dz = -quality.rings; dz <= quality.rings; dz++) {
      for (let dx = -quality.rings; dx <= quality.rings; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dz));
        if (Math.hypot(dx, dz) > quality.rings + 0.7) continue;
        const cx = pcx + dx;
        const cz = pcz + dz;
        const key = `${cx},${cz}`;
        wanted.add(key);
        let chunk = chunks.get(key);
        if (!chunk) {
          chunk = { key, cx, cz, config: "", pending: null, group: null, ring };
          chunks.set(key, chunk);
        } else if (chunk.ring !== ring) {
          // Hysteresis: only change detail once the viewer is well past the boundary, so a
          // whole ring of chunks doesn't rebuild every time you cross a chunk edge.
          const rx = Math.abs((cx + 0.5) * CHUNK_SIZE - player.x) / CHUNK_SIZE;
          const rz = Math.abs((cz + 0.5) * CHUNK_SIZE - player.z) / CHUNK_SIZE;
          if (Math.abs(Math.max(rx, rz) - chunk.ring) > 0.8 || ring <= 1) chunk.ring = ring;
        }
        const lod = lodFor(chunk.ring);
        if (ring <= 2) {
          nearTotal++;
          if (!chunk.group) missingNear++;
        }
        if (chunk.config !== lod.config && chunk.pending !== lod.config) {
          // Nearer first; things in front before things behind.
          const centerX = (cx + 0.5) * CHUNK_SIZE - player.x;
          const centerZ = (cz + 0.5) * CHUNK_SIZE - player.z;
          const dist = Math.hypot(centerX, centerZ);
          const ahead = dist > 1 ? (centerX * forwardX + centerZ * forwardZ) / dist : 1;
          const priority = dist * (1.4 - ahead * 0.5) - (chunk.group ? 0 : 60);
          jobs.push({ kind: "chunk", key, config: lod.config, cx, cz, segs: lod.segs, plantRing: lod.plantRing, near: lod.near, priority });
        }
      }
    }
    for (const [key, chunk] of chunks) {
      if (!wanted.has(key)) {
        if (chunk.group) disposeGroup(chunk.group);
        chunks.delete(key);
      }
    }

    // Ground cover cells.
    const coverWanted = new Set<string>();
    const reach = quality.coverRadius + GRASS_CELL;
    const gx0 = Math.floor((player.x - reach) / GRASS_CELL);
    const gx1 = Math.floor((player.x + reach) / GRASS_CELL);
    const gz0 = Math.floor((player.z - reach) / GRASS_CELL);
    const gz1 = Math.floor((player.z + reach) / GRASS_CELL);
    if (!player.flying) {
      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const cxm = (gx + 0.5) * GRASS_CELL - player.x;
          const czm = (gz + 0.5) * GRASS_CELL - player.z;
          const dist = Math.hypot(cxm, czm);
          if (dist > quality.coverRadius + GRASS_CELL * 0.75) continue;
          const key = `${gx},${gz}`;
          coverWanted.add(key);
          let cell = cover.get(key);
          if (!cell) {
            cell = { key, group: null, pending: false };
            cover.set(key, cell);
          }
          if (!cell.group && !cell.pending) jobs.push({ kind: "cover", key, x0: gx * GRASS_CELL, z0: gz * GRASS_CELL, priority: dist * 1.2 + 20 });
        }
      }
    }
    for (const [key, cell] of cover) {
      if (!coverWanted.has(key)) {
        if (cell.group) disposeGroup(cell.group);
        cover.delete(key);
      }
    }

    // Replace the queue with this frame's wishes (keeps the order fresh as you turn and move).
    queue = jobs;
    const mapJob = mapWanted();
    if (mapJob) queue.push(mapJob);
    dispatch();
    loading = nearTotal ? missingNear / nearTotal : 0;
  }

  function markPending(job: Job) {
    if (job.kind === "chunk") {
      const chunk = chunks.get(job.key);
      if (chunk) chunk.pending = job.config;
    } else if (job.kind === "cover") {
      const cell = cover.get(job.key);
      if (cell) cell.pending = true;
    } else {
      mapPending = true;
      mapRequested = { x: job.x, z: job.z };
    }
  }
  function applyResults(budgetMs: number, maxChunks: number) {
    // Both a time budget and a count cap: the GPU uploads for new meshes happen at the next
    // render, outside the timed work here, so a burst of chunks would still land in one frame.
    const start = performance.now();
    let built = 0;
    while (results.length && performance.now() - start < budgetMs) {
      if (results[0].job.kind === "chunk" && built >= maxChunks) {
        const next = results.findIndex((r) => r.job.kind !== "chunk");
        if (next < 0) break;
        results.unshift(results.splice(next, 1)[0]);
      }
      const { data, job } = results.shift()!;
      if (job.kind === "chunk") {
        const chunk = chunks.get(job.key);
        if (!chunk) continue;
        built++;
        if (chunk.pending === job.config) chunk.pending = null;
        const group = buildChunkGroup(data.result as ChunkResult, job.segs, job.near);
        if (chunk.group) disposeGroup(chunk.group);
        chunk.group = group;
        chunk.config = job.config;
        world.add(group);
      } else if (job.kind === "cover") {
        const cell = cover.get(job.key);
        if (!cell) continue;
        cell.pending = false;
        if (cell.group) disposeGroup(cell.group);
        cell.group = buildCover(data.lists as Float32Array[]);
        world.add(cell.group);
      } else {
        mapPending = false;
        drawMapImage(data.data as Uint8ClampedArray, job.x, job.z);
      }
    }
  }

  // ---------- Minimap ----------
  const mapCanvas = options.map;
  const mapContext = mapCanvas?.getContext("2d") ?? null;
  const mapImage = document.createElement("canvas");
  mapImage.width = mapImage.height = 128;
  const mapImageContext = mapImage.getContext("2d");
  let mapCenter: { x: number; z: number } | null = null;
  let mapRequested: { x: number; z: number } | null = null;
  let mapPending = false;

  function mapWanted(): Job | null {
    if (!mapContext || mapPending) return null;
    const ref = mapRequested ?? mapCenter;
    if (ref && Math.hypot(ref.x - player.x, ref.z - player.z) < 120) return null;
    return { kind: "map", x: player.x, z: player.z, priority: 150 };
  }

  function drawMapImage(data: Uint8ClampedArray, x: number, z: number) {
    if (!mapImageContext) return;
    mapImageContext.putImageData(new ImageData(new Uint8ClampedArray(data), 128, 128), 0, 0);
    mapCenter = { x, z };
  }

  function drawMap() {
    if (!mapContext || !mapCanvas || mapCanvas.hidden || !mapCenter) return;
    const size = mapCanvas.width;
    const metresPerPixel = 10;
    const scaleFactor = size / 128 * 1.6; // zoom in: show ~800 m across
    mapContext.save();
    mapContext.clearRect(0, 0, size, size);
    mapContext.beginPath();
    mapContext.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2);
    mapContext.clip();
    mapContext.translate(size / 2, size / 2);
    mapContext.rotate(player.yaw);
    mapContext.scale(scaleFactor, scaleFactor);
    mapContext.translate(-(player.x - mapCenter.x) / metresPerPixel - 64, -(player.z - mapCenter.z) / metresPerPixel - 64);
    mapContext.imageSmoothingEnabled = true;
    mapContext.drawImage(mapImage, 0, 0);
    mapContext.restore();
    // The viewer, always pointing up.
    mapContext.save();
    mapContext.translate(size / 2, size / 2);
    mapContext.fillStyle = "#c2412d";
    mapContext.strokeStyle = "#fbfbf6";
    mapContext.lineWidth = 1.5;
    mapContext.beginPath();
    mapContext.moveTo(0, -8);
    mapContext.lineTo(5.5, 6);
    mapContext.lineTo(0, 3);
    mapContext.lineTo(-5.5, 6);
    mapContext.closePath();
    mapContext.fill();
    mapContext.stroke();
    // North marker on the rim.
    const north = -player.yaw - Math.PI / 2 + Math.PI;
    const r = size / 2 - 9;
    mapContext.fillStyle = "#fbfbf6";
    mapContext.font = "bold 11px KaTeX_Main, serif";
    mapContext.textAlign = "center";
    mapContext.textBaseline = "middle";
    mapContext.fillText("N", Math.cos(north) * r, Math.sin(north) * r);
    mapContext.restore();
  }

  // ---------- HUD ----------
  let hudTimer = 0;
  function hud() {
    if (!options.onHud) return;
    terrain.sample(player.x, player.z, probe);
    const hours = atmosphere.hours;
    const hh = Math.floor(hours);
    const mm = Math.floor((hours - hh) * 60);
    const diurnal = Math.sin(((hours - 9) / 24) * Math.PI * 2) * 5;
    const celsius = -12 + probe.temperature * 45 + diurnal - atmosphere.precipitation * 3;
    const inWater = probe.water > probe.height;
    let biome = inWater && probe.waterKind === WaterKind.Pond ? "Pond" : inWater && probe.waterKind === WaterKind.River ? "River" : BIOME_NAMES[probe.biome];
    if (mode === "diving") {
      const floor = probe.water - probe.height;
      const t = probe.temperature;
      biome = t >= 0.56 && floor < 26 ? "Coral reef" : t < 0.52 && t >= 0.12 && floor < 22 ? "Kelp forest" : t >= 0.36 && floor < 9 ? "Seagrass meadow" : "Open ocean";
    }
    options.onHud({
      biome,
      weather: atmosphere.weatherLabel,
      time: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`,
      temperature: Math.round(celsius),
      elevation: Math.round(Math.max(probe.height, probe.water > -Infinity ? probe.water : probe.height)),
      wind: Math.round(atmosphere.wind * 60),
      x: Math.round(player.x),
      z: Math.round(player.z),
      heading: ((-player.yaw * 180) / Math.PI % 360 + 360) % 360,
      mode,
      depth: mode === "diving" ? Math.max(0, Math.round(-camera.position.y)) : 0,
      wildlife: [...new Set(mode === "diving" ? [...fauna.nearby(), ...seaLife.nearby(camera.position)] : fauna.nearby())].slice(0, 4),
      loading,
    });
  }

  // ---------- Loop ----------
  function resize() {
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    const buffer = renderer.getDrawingBufferSize(new THREE.Vector2());
    pipeline.setSize(buffer.x, buffer.y);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    pixelScale = buffer.y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    if (mapCanvas) {
      const css = mapCanvas.clientWidth || 150;
      mapCanvas.width = mapCanvas.height = Math.round(css * Math.min(2, window.devicePixelRatio));
    }
  }
  let pixelScale = 600;
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  resize();

  // ---------- The sea ----------
  const waterType = newWaterType();
  const seaProbe = newSample();
  const skyIrradiance = new THREE.Vector3();
  const whiteBalance = new THREE.Vector3(1, 1, 1);
  const balanceTarget = new THREE.Vector3();
  const adaptTarget = new THREE.Vector3();
  const seaLife = createSeaLife(scene, terrain, seed, lowEnd);
  /** Updates the shared water uniforms; true while the camera is under the sea. */
  function updateWater(dt: number) {
    terrain.sample(camera.position.x, camera.position.z, seaProbe);
    const under = seaProbe.waterKind === WaterKind.Ocean && camera.position.y < seaProbe.water - 0.05 && player.diving;
    waterTypeFor(seaProbe.temperature, waterType);
    const u = waterUniforms;
    u.uwTime.value = elapsed;
    u.uwOn.value = under ? 1 : 0;
    u.uwKd.value.copy(waterType.kd);
    u.uwSigma.value.copy(waterType.sigma);
    // Sunlight bends towards the vertical as it enters the water (Snell's law, n = 1.333).
    const sun = atmosphere.sunDirection;
    const horizontal = Math.hypot(sun.x, sun.z);
    const sinW = Math.min(0.99, horizontal / 1.333);
    const scale = horizontal > 1e-4 ? sinW / horizontal : 0;
    u.uwSunDir.value.set(sun.x * scale, Math.sqrt(1 - sinW * sinW), sun.z * scale);
    const sunUp = Math.max(0, sun.y);
    // Light arriving at the surface: direct sun plus the sky.
    skyIrradiance.set(atmosphere.skyColor.r, atmosphere.skyColor.g, atmosphere.skyColor.b).multiplyScalar(1.4);
    skyIrradiance.x += sunRadiance.r * sunUp * 0.5;
    skyIrradiance.y += sunRadiance.g * sunUp * 0.5;
    skyIrradiance.z += sunRadiance.b * sunUp * 0.5;
    u.uwBase.value.copy(skyIrradiance).multiply(waterType.albedo);
    const clear = 1 - atmosphere.overcast * 0.8;
    u.uwSunCol.value.set(sunRadiance.r, sunRadiance.g, sunRadiance.b).multiply(waterType.albedo).multiplyScalar(6 * clear * THREE.MathUtils.smoothstep(sun.y, -0.02, 0.1));
    u.uwCaustic.value = atmosphere.daylight * clear * THREE.MathUtils.smoothstep(sun.y, 0.02, 0.25);
    atmosphere.setUnderwater(under);
    // The eye adapts to the blue over a few seconds. Colour constancy gives lit surfaces back much
    // of what the water took on the way down (applied before the haze, so open water stays blue),
    // and a gentler white balance takes the edge off the whole picture.
    if (under) {
      const d = Math.max(0, -camera.position.y) * 1.1 + 1;
      const k = waterType.kd;
      const g = Math.exp(k.y * d * 0.9);
      adaptTarget.set(Math.min(9, Math.exp(k.x * d * 0.9) / g), 1, Math.max(0.72, Math.exp(k.z * d * 0.9) / g));
      const g2 = Math.exp(k.y * d * 0.35);
      balanceTarget.set(Math.min(1.8, Math.exp(k.x * d * 0.35) / g2), 1, Math.max(0.88, Math.exp(k.z * d * 0.35) / g2));
    } else {
      adaptTarget.set(1, 1, 1);
      balanceTarget.set(1, 1, 1);
    }
    const adaptRate = under ? Math.min(1, dt * 0.6) : 1;
    whiteBalance.lerp(balanceTarget, adaptRate);
    u.uwAdapt.value.lerp(adaptTarget, adaptRate);
    surfaced = Math.max(0, surfaced - dt * 0.7);
    if (bubbleBurst > 0) {
      seaLife.exhale(camera, 1.6);
      bubbleBurst = 0;
    }
    return under;
  }

  let last = performance.now();
  let elapsed = 0;
  let streamTimer = 0;
  let frame = 0;
  let disposed = false;
  const captures: ((blob: Blob | null) => void)[] = [];

  function tick(now: number) {
    if (disposed) return;
    frame = requestAnimationFrame(tick);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    step(dt);
  }

  function step(dt: number) {
    elapsed += dt;

    if (ride) {
      const px = player.x;
      const pz = player.z;
      ride.update(dt, { scene, camera, terrain, elapsed });
      player.x = camera.position.x;
      player.z = camera.position.z;
      player.y = camera.position.y;
      player.yaw = camera.rotation.y;
      player.speed = dt > 0 ? Math.hypot(player.x - px, player.z - pz) / dt : 0;
    } else {
      movePlayer(dt);
    }
    streamTimer -= dt;
    if (streamTimer <= 0) {
      stream();
      streamTimer = 0.15;
    } else {
      dispatch();
    }
    applyResults(ready ? 4 : 40, ready ? 2 : 1000);

    terrain.sample(player.x, player.z, probe);
    atmosphere.update(dt, camera.position, { temperature: probe.temperature, dry: probe.weights[Biome.Desert] + probe.weights[Biome.Alpine] * 0.3 });
    surface.uTime.value = elapsed;
    surface.uWet.value = atmosphere.wetness;
    surface.uSnow.value = atmosphere.snowCover;
    surface.uWind.value = atmosphere.wind;
    surface.uWindDir.value.copy(atmosphere.windDir);
    surface.uRain.value = atmosphere.snowing ? 0 : atmosphere.precipitation;
    wind.uTime.value = elapsed;
    wind.uWind.value = 0.15 + atmosphere.wind;
    wind.uWindDir.value.copy(atmosphere.windDir);

    sunRadiance.copy(atmosphere.light.color).multiplyScalar(atmosphere.light.intensity);
    const under = updateWater(dt);

    fauna.update(dt, camera.position, player.speed, atmosphere.daylight, elapsed, under);
    seaLife.update(dt, camera, elapsed, under, player.diving ? Math.hypot(player.sx, player.sy, player.sz) : 0, fauna.predators(), pixelScale);
    pipeline.render(
      {
        sunDirection: atmosphere.sunDirection,
        sunRadiance,
        overcast: atmosphere.overcast,
        visibility: atmosphere.visibility,
        daylight: atmosphere.daylight,
        exposure: renderer.toneMappingExposure,
        underwater: under ? 1 : 0,
        surfacing: surfaced,
        whiteBalance,
      },
      dt,
    );
    if (captures.length) {
      const waiting = captures.splice(0);
      canvas.toBlob((blob) => waiting.forEach((resolve) => resolve(blob)), "image/jpeg", 0.9);
    }
    drawMap();

    if (!ready && loading === 0) {
      ready = true;
      options.onReady?.();
    }
    hudTimer -= dt;
    if (hudTimer <= 0) {
      hudTimer = 0.25;
      hud();
    }
  }
  frame = requestAnimationFrame(tick);

  return {
    press(key, down) {
      if (down) keys.add(key);
      else keys.delete(key);
    },
    cycleWeather() {
      atmosphere.cycleWeather();
    },
    advanceTime(hours) {
      atmosphere.setHours(atmosphere.hours + hours);
    },
    toggleFly,
    setMotionLook,
    capture() {
      return new Promise((resolve) => captures.push(resolve));
    },
    dispose() {
      disposed = true;
      window.removeEventListener("deviceorientation", onDeviceOrientation);
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      workers.forEach(({ worker }) => worker.terminate());
      fauna.dispose();
      seaLife.dispose();
      atmosphere.dispose();
      pipeline.dispose();
      renderer.dispose();
    },
  };
}

const UP = new THREE.Vector3(0, 1, 0);
