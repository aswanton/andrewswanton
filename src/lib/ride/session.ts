// One ride: moves the cyclist along the road from measured (or keyboard) power, steers the
// camera, drives the trainer's resistance from the road grade and virtual gear, and records.
import * as THREE from "three";
import type { RideHook } from "../world/world";
import { Biome, BIOME_NAMES, newSample, type Terrain } from "../world/terrain";
import type { Cyclist } from "./cyclist";
import { gearGrade, GEARS, stepSpeed } from "./physics";
import { createRoadMesh } from "./road-mesh";
import type { RideSample } from "./ridefile";
import { createRoadField, type RouteData, type RoutePoint } from "./route";
import type { Sensors } from "./sensors";

export type CameraMode = "chase" | "close" | "side" | "first" | "preview";

export interface RideSettings {
  weight: number;
  ftp: number;
  /** 0…1: how much of the road grade the trainer feels. */
  difficulty: number;
  virtualShifting: boolean;
}

export interface RideState {
  time: number;
  dist: number;
  /** m/s */
  speed: number;
  power: number;
  power3s: number;
  cadence: number;
  hr: number;
  grade: number;
  climb: number;
  elevation: number;
  gear: number;
  biome: string;
  paused: boolean;
  finished: boolean;
  virtualPower: boolean;
}

const SAVE_KEY = "ride-004";
/** Seconds a ride needs before it is worth recovering (or overwriting a saved one). */
const MIN_SAVED = 30;

export interface SavedRide {
  start: number;
  samples: RideSample[];
  profile: string;
  look?: unknown;
}

export function createRideSession(opts: {
  route: RouteData;
  sensors: Sensors;
  cyclist: Cyclist;
  settings: RideSettings;
  capture: () => Promise<Blob | null>;
  onScreenshot: (blob: Blob, label: string) => void;
  onFinish: () => void;
}) {
  const { route, sensors, settings } = opts;
  let cyclist = opts.cyclist;
  const field = createRoadField(route);
  const point: RoutePoint = { x: 0, z: 0, y: 0, heading: 0, grade: 0, curvature: 0 };
  const ahead: RoutePoint = { ...point };
  const probe = newSample();
  const start = Date.now();

  const state: RideState = {
    time: 0,
    dist: 0,
    speed: 0,
    power: 0,
    power3s: 0,
    cadence: 0,
    hr: 0,
    grade: 0,
    climb: 0,
    elevation: route.ys[0],
    gear: 11,
    biome: "",
    paused: false,
    finished: false,
    virtualPower: true,
  };
  let keyboardPower = 150;
  let lane = 0.9;
  let laneTarget = 0.9;
  let cameraMode: CameraMode = "chase";
  const powerWindow: number[] = [];
  let powerWindowTime = 0;

  // Recording.
  const samples: RideSample[] = [];
  let second = 0;
  let acc = { power: 0, cadence: 0, hr: 0, n: 0 };
  let lastY = route.ys[0];
  let saveTimer = 0;

  // Screenshots.
  let shots = 0;
  let lastShot = -999;
  let biomeHeld = "";
  let biomeSince = 0;
  const biomesShot = new Set<string>();
  let peak = route.ys[0];
  let valley = route.ys[0];
  let firstShotTaken = false;

  function screenshot(label: string) {
    lastShot = state.time;
    opts.capture().then((blob) => blob && opts.onScreenshot(blob, label));
  }

  let road: ReturnType<typeof createRoadMesh> | null = null;
  let lastFrame = 0;
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const lookTarget = new THREE.Vector3();
  const posTarget = new THREE.Vector3();
  let cameraReady = false;

  function save() {
    // The setup screen's paused preview has no samples; saving it would wipe an unfinished ride.
    if (samples.length <= MIN_SAVED) return;
    try {
      const saved: SavedRide = { start, samples, profile: route.profile, look: cyclist.look };
      localStorage.setItem(SAVE_KEY, JSON.stringify(saved));
    } catch {
      // Storage full or blocked: the ride still records in memory.
    }
  }

  function placeCamera(dt: number, camera: THREE.PerspectiveCamera, terrain: Terrain, rx: number, rz: number) {
    const fx = -Math.sin(point.heading);
    const fz = -Math.cos(point.heading);
    const g = cyclist.group.position;
    cyclist.setFirstPerson(cameraMode === "first");
    if (cameraMode === "first") {
      // From the rider's eyes (their head is hidden in this view).
      cyclist.group.updateMatrixWorld();
      posTarget.copy(cyclist.eye);
      cyclist.group.localToWorld(posTarget);
      field.at(state.dist + 25, ahead);
      lookTarget.set(ahead.x + rx * lane, ahead.y + 1.4, ahead.z + rz * lane);
    } else {
      const [back, up, side] = cameraMode === "chase" ? [4.6, 1.9, 0] : cameraMode === "close" ? [2.6, 1.35, 0.7] : [0.6, 1.2, 3.6];
      // Follow the road behind the rider so the camera swings round bends with it.
      field.at(Math.max(0, state.dist - back), ahead);
      posTarget.set(ahead.x + rx * (lane + side), Math.max(ahead.y, g.y) + up, ahead.z + rz * (lane + side));
      if (cameraMode === "side") posTarget.set(g.x + rx * side - fx * back, g.y + up, g.z + rz * side - fz * back);
      if (cameraMode === "preview") {
        // A portrait from the rider's right, framed to the right of the setup panel.
        posTarget.set(g.x + rx * 2.9 + fx * 0.9, g.y + 1.25, g.z + rz * 2.9 + fz * 0.9);
        lookTarget.set(g.x - fx * 0.75 + rx * 0.2, g.y + 0.85, g.z - fz * 0.75 + rz * 0.2);
      }
      else lookTarget.set(g.x + fx * (cameraMode === "side" ? 0.5 : 5), g.y + (cameraMode === "chase" ? 1.15 : 1.0), g.z + fz * (cameraMode === "side" ? 0.5 : 5));
    }
    const ground = terrain.sample(posTarget.x, posTarget.z, probe).height + 0.6;
    if (posTarget.y < ground) posTarget.y = ground;
    const k = cameraReady ? 1 - Math.exp(-dt * (cameraMode === "first" ? 20 : 6)) : 1;
    camPos.lerp(posTarget, k);
    camLook.lerp(lookTarget, cameraReady ? 1 - Math.exp(-dt * 10) : 1);
    cameraReady = true;
    camera.position.copy(camPos);
    camera.rotation.order = "YXZ";
    camera.lookAt(camLook);
  }

  function updateResistance() {
    if (!sensors.trainerControl) return;
    // The trainer feels the grade a few metres ahead, smoothed, scaled by difficulty.
    field.at(state.dist + Math.max(3, state.speed * 0.8), ahead);
    const roadGrade = ahead.grade * (ahead.grade < 0 ? settings.difficulty * 0.5 : settings.difficulty);
    if (settings.virtualShifting) {
      const readings = sensors.read();
      const grade = gearGrade({
        cadence: readings.cadence ?? 0,
        ratio: GEARS[state.gear],
        roadGrade,
        trainerSpeed: readings.trainerSpeed ?? 0,
        mass: settings.weight + 8,
        cda: 0.32,
      });
      sensors.setGrade(grade, 0);
    } else {
      sensors.setGrade(roadGrade * 100);
    }
  }

  const hook: RideHook = {
    route,
    update(frameDt, ctx) {
      const { scene, camera, terrain } = ctx;
      // The world caps a frame at 0.1 s; the ride keeps real time even if frames drop.
      const now = performance.now();
      const real = lastFrame ? (now - lastFrame) / 1000 : frameDt;
      lastFrame = now;
      const dt = Math.max(frameDt, Math.min(1, real));
      if (!road) {
        road = createRoadMesh(scene, route, terrain);
        scene.add(cyclist.group);
      }
      const readings = sensors.read();
      state.virtualPower = readings.power === null;
      const power = readings.power ?? keyboardPower;
      const cadence = readings.cadence ?? (state.virtualPower && power > 0 && state.speed > 0.5 ? 82 + Math.min(12, power / 40) : 0);
      state.hr = readings.hr ?? 0;
      const moving = !state.paused && !state.finished;
      state.power = moving ? power : 0;
      state.cadence = moving ? cadence : 0;

      field.at(state.dist, point);
      state.grade = point.grade;
      if (moving) {
        const descending = point.grade < -0.035 && state.speed > 13;
        for (let left = dt; left > 1e-6; ) {
          const h = Math.min(0.05, left);
          left -= h;
          field.at(state.dist, point);
          state.speed = stepSpeed(state.speed, power, point.grade, { mass: settings.weight + 8, cda: descending ? 0.27 : 0.32 }, h);
          state.dist += state.speed * h;
        }
        state.time += dt;
        if (state.dist >= route.length - 1) {
          state.dist = route.length - 1;
          state.finished = true;
          save();
          opts.onFinish();
        }
        updateResistance();
      } else {
        state.speed = Math.max(0, state.speed - dt * 3);
      }

      // 3 s power average.
      powerWindowTime += dt;
      if (powerWindowTime >= 0.25) {
        powerWindowTime = 0;
        powerWindow.push(state.power);
        if (powerWindow.length > 12) powerWindow.shift();
        state.power3s = powerWindow.reduce((a, b) => a + b, 0) / powerWindow.length;
      }

      // Rider on the road.
      field.at(state.dist, point);
      lane += (laneTarget - lane) * Math.min(1, dt * 1.5);
      const rx = Math.cos(point.heading);
      const rz = -Math.sin(point.heading);
      const g = cyclist.group;
      g.position.set(point.x + rx * lane, point.y + 0.02, point.z + rz * lane);
      const leanTarget = Math.atan((state.speed * state.speed * point.curvature) / 9.81);
      g.rotation.order = "YXZ";
      g.rotation.y = point.heading;
      g.rotation.x += (Math.atan(point.grade) - g.rotation.x) * Math.min(1, dt * 4);
      g.rotation.z += (Math.max(-0.6, Math.min(0.6, leanTarget)) - g.rotation.z) * Math.min(1, dt * 3);
      cyclist.update(dt, { cadence: state.cadence, speed: state.speed, grade: point.grade, power: state.power });
      road!.update(state.dist);
      state.elevation = point.y;

      placeCamera(dt, camera, terrain, rx, rz);

      if (!moving) return;
      // Climbing total (from the road profile, which is what the rider actually rides).
      if (point.y > lastY) state.climb += point.y - lastY;
      lastY = point.y;

      // One sample a second.
      acc.power += state.power * dt;
      acc.cadence += state.cadence * dt;
      acc.hr += state.hr * dt;
      acc.n += dt;
      second += dt;
      if (second >= 1) {
        samples.push({
          t: samples.length,
          x: g.position.x,
          z: g.position.z,
          y: point.y,
          dist: state.dist,
          speed: state.speed,
          power: Math.round(acc.power / acc.n),
          cadence: Math.round(acc.cadence / acc.n),
          hr: Math.round(acc.hr / acc.n),
        });
        second -= 1;
        acc = { power: 0, cadence: 0, hr: 0, n: 0 };
      }
      saveTimer += dt;
      if (saveTimer > 30) {
        saveTimer = 0;
        save();
      }

      // Scenic moments: a new biome, a summit after a real climb, and one early on.
      terrain.sample(point.x, point.z, probe);
      let best = 0;
      for (let i = 0; i < probe.weights.length; i++) if (probe.weights[i] > probe.weights[best]) best = i;
      const biome = BIOME_NAMES[best];
      state.biome = biome;
      if (biome !== biomeHeld) {
        biomeHeld = biome;
        biomeSince = state.time;
      }
      const canShoot = shots < 12 && state.time - lastShot > 45;
      if (!firstShotTaken && state.time > 25) {
        firstShotTaken = true;
        shots++;
        screenshot("Rolling out");
      } else if (canShoot && state.time - biomeSince > 12 && !biomesShot.has(biome) && best !== Biome.Ocean) {
        biomesShot.add(biome);
        shots++;
        screenshot(biome);
      }
      peak = Math.max(peak, point.y);
      if (point.y < valley) {
        valley = point.y;
        peak = point.y;
      }
      if (peak - valley >= 30 && point.y < peak - 2) {
        if (canShoot) {
          shots++;
          screenshot(`Summit, ${Math.round(peak)} m`);
        }
        valley = point.y;
        peak = point.y;
      }
    },
  };

  return {
    hook,
    state,
    samples,
    start: new Date(start),
    get cameraMode() {
      return cameraMode;
    },
    /** Swap in a different rider and bike (before the ride starts). */
    setCyclist(next: Cyclist) {
      const parent = cyclist.group.parent;
      next.group.position.copy(cyclist.group.position);
      next.group.rotation.copy(cyclist.group.rotation);
      cyclist.dispose();
      cyclist = next;
      parent?.add(next.group);
    },
    setCamera(mode: CameraMode) {
      cameraMode = mode;
    },
    cycleCamera() {
      const modes: CameraMode[] = ["chase", "close", "side", "first"];
      cameraMode = modes[(modes.indexOf(cameraMode) + 1) % modes.length];
      cyclist.group.visible = true;
    },
    nudgePower(delta: number) {
      keyboardPower = Math.max(0, Math.min(1500, keyboardPower + delta));
    },
    get keyboardPower() {
      return keyboardPower;
    },
    shift(step: number) {
      state.gear = Math.max(0, Math.min(GEARS.length - 1, state.gear + step));
    },
    steer(direction: number) {
      laneTarget = Math.max(-2.6, Math.min(2.6, laneTarget + direction * 1.2));
    },
    pause(on: boolean) {
      state.paused = on;
      if (on) save();
    },
    screenshot() {
      screenshot("Snapshot");
    },
    finish() {
      state.finished = true;
      save();
    },
    dispose() {
      road?.dispose();
    },
  };
}

export type RideSession = ReturnType<typeof createRideSession>;

export function loadSavedRide(): SavedRide | null {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVE_KEY) ?? "null") as SavedRide | null;
    return saved && saved.samples?.length > MIN_SAVED ? saved : null;
  } catch {
    return null;
  }
}

export function clearSavedRide() {
  localStorage.removeItem(SAVE_KEY);
}
