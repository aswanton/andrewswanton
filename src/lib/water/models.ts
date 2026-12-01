// Procedural models for the pond: a classic wooden pond yacht and a mallard drake.
// Both are lofted from cross-sections rather than assembled from primitives, so their
// silhouettes follow real lines. Local space: forward is −z, waterline at y = 0.

import * as THREE from "three";

type Ring = THREE.Vector3[];

/** Skin a sequence of rings (equal point counts) into a mesh. */
function loft(
  rings: Ring[],
  options: { closeRing?: boolean; capStart?: boolean; capEnd?: boolean; colour?: (point: THREE.Vector3, along: number, around: number) => THREE.Color } = {},
) {
  const { closeRing = true, capStart = false, capEnd = false, colour } = options;
  const perRing = rings[0].length;
  const columns = closeRing ? perRing + 1 : perRing;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colours: number[] = [];
  const indices: number[] = [];
  rings.forEach((ring, r) => {
    for (let c = 0; c < columns; c++) {
      const point = ring[c % perRing];
      positions.push(point.x, point.y, point.z);
      const along = r / (rings.length - 1);
      const around = c / (columns - 1);
      uvs.push(around, along);
      if (colour) {
        const value = colour(point, along, around);
        colours.push(value.r, value.g, value.b);
      }
    }
  });
  for (let r = 0; r < rings.length - 1; r++) {
    for (let c = 0; c < columns - 1; c++) {
      const a = r * columns + c;
      const b = a + 1;
      const d = a + columns;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }
  const addCap = (ringIndex: number, flip: boolean) => {
    const ring = rings[ringIndex];
    const centre = new THREE.Vector3();
    ring.forEach((point) => centre.add(point));
    centre.divideScalar(ring.length);
    const centreIndex = positions.length / 3;
    positions.push(centre.x, centre.y, centre.z);
    uvs.push(0.5, ringIndex === 0 ? 0 : 1);
    if (colour) {
      const value = colour(centre, ringIndex === 0 ? 0 : 1, 0.5);
      colours.push(value.r, value.g, value.b);
    }
    const start = ringIndex * columns;
    for (let c = 0; c < perRing; c++) {
      const a = start + c;
      const b = start + ((c + 1) % perRing);
      if (flip) indices.push(centreIndex, b, a);
      else indices.push(centreIndex, a, b);
    }
  };
  if (capStart) addCap(0, false);
  if (capEnd) addCap(rings.length - 1, true);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  if (colour) geometry.setAttribute("color", new THREE.Float32BufferAttribute(colours, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

const SIDE_X = new THREE.Vector3(1, 0, 0);

/**
 * A superellipse ring centred on `centre`, perpendicular to `tangent`. Pass `sideHint` (e.g. +x
 * for necks that curve in the y–z plane) to keep the frame from flipping along a bending path.
 */
function ellipseRing(centre: THREE.Vector3, tangent: THREE.Vector3, halfWidth: number, halfHeight: number, count: number, exponent = 2, bottomScale = 1, sideHint?: THREE.Vector3) {
  const forward = tangent.clone().normalize();
  const reference = Math.abs(forward.y) > 0.95 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  const side = sideHint
    ? sideHint.clone().addScaledVector(forward, -sideHint.dot(forward)).normalize()
    : new THREE.Vector3().crossVectors(reference, forward).normalize();
  const upward = new THREE.Vector3().crossVectors(forward, side).normalize();
  const ring: Ring = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const x = Math.sign(c) * Math.abs(c) ** (2 / exponent) * halfWidth;
    const y = Math.sign(s) * Math.abs(s) ** (2 / exponent) * halfHeight * (s < 0 ? bottomScale : 1);
    ring.push(centre.clone().addScaledVector(side, x).addScaledVector(upward, y));
  }
  return ring;
}

function rod(from: THREE.Vector3, to: THREE.Vector3, radius: number, material: THREE.Material, radialSegments = 6) {
  const length = from.distanceTo(to);
  const geometry = new THREE.CylinderGeometry(radius, radius, length, radialSegments, 1, true);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.copy(from).add(to).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
  return mesh;
}

function canvasTexture(size: number, draw: (context: CanvasRenderingContext2D, size: number) => void, srgb = true) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D context unavailable.");
  draw(context, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

export interface ModelHandle {
  group: THREE.Group;
  resources: Array<THREE.BufferGeometry | THREE.Material | THREE.Texture>;
}

// =====================================================================================
// Pond yacht
// =====================================================================================

export interface PondYacht extends ModelHandle {
  rudder: THREE.Object3D;
  boom: THREE.Object3D;
  update(elapsed: number, wind: number, heel: number): void;
}

export function createPondYacht(): PondYacht {
  const group = new THREE.Group();
  const resources: ModelHandle["resources"] = [];
  const keep = <T extends THREE.BufferGeometry | THREE.Material | THREE.Texture>(resource: T) => {
    resources.push(resource);
    return resource;
  };

  const length = 1.9;
  const beam = 0.4;
  const bowZ = -length / 2;

  const halfBeam = (u: number) => {
    if (u < 0.58) return (beam / 2) * Math.sin((u / 0.58) * Math.PI * 0.5) ** 0.72;
    return (beam / 2) * (1 - 0.36 * ((u - 0.58) / 0.42) ** 1.7);
  };
  const sheer = (u: number) => 0.105 + 0.055 * (1 - u) ** 2.4 + 0.012 * u ** 3;
  // Canoe body: overhangs lift the ends clear of the water.
  const bottom = (u: number) => {
    const bell = Math.sin(Math.PI * THREE.MathUtils.clamp((u - 0.03) / 0.94, 0, 1)) ** 0.8;
    return THREE.MathUtils.lerp(0.06, -0.075, bell);
  };

  // ---- Hull shell ----
  const stations = 46;
  const sectionPoints = 14;
  const hullRings: Ring[] = [];
  for (let s = 0; s <= stations; s++) {
    const u = s / stations;
    const z = bowZ + u * length;
    const hb = Math.max(halfBeam(u), 0.002);
    const top = sheer(u);
    const keel = Math.min(bottom(u), top - 0.01);
    const ring: Ring = [];
    // Starboard: sheer → keel, then port: keel → sheer (no duplicate keel point).
    for (let i = 0; i <= sectionPoints; i++) {
      const phi = (i / sectionPoints) * Math.PI * 0.5;
      const x = hb * Math.cos(phi) ** (2 / 2.6) * (1 + 0.04 * Math.sin(phi * 2));
      const y = top + (keel - top) * Math.sin(phi) ** (2 / 2.6);
      ring.push(new THREE.Vector3(x, y, z));
    }
    for (let i = sectionPoints - 1; i >= 0; i--) {
      const p = ring[i];
      ring.push(new THREE.Vector3(-p.x, p.y, p.z));
    }
    hullRings.push(ring);
  }
  const hullGeometry = keep(loft(hullRings, { closeRing: false }));
  // Paint scheme by height in the shader: antifouling, boot-top, topsides, gold cove line.
  const hullMaterial = keep(new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.32,
    clearcoat: 0.8,
    clearcoatRoughness: 0.12,
  }));
  hullMaterial.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vHullPosition;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvHullPosition = position;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vHullPosition;")
      .replace(
        "vec4 diffuseColor = vec4( diffuse, opacity );",
        `vec3 hullPaint = vec3(0.05, 0.085, 0.14);                     // navy topsides
         float h = vHullPosition.y;
         float sheerY = 0.105 + 0.055 * pow(clamp(1.0 - (vHullPosition.z + 0.95) / 1.9, 0.0, 1.0), 2.4);
         hullPaint = mix(hullPaint, vec3(0.55, 0.4, 0.12), step(abs(h - (sheerY - 0.03)), 0.0035)); // cove line
         hullPaint = mix(vec3(0.85, 0.84, 0.8), hullPaint, step(0.024, h));   // boot-top
         hullPaint = mix(vec3(0.33, 0.06, 0.04), hullPaint, step(0.012, h));  // antifouling
         vec4 diffuseColor = vec4( hullPaint, opacity );`,
      );
  };
  const hull = new THREE.Mesh(hullGeometry, hullMaterial);
  group.add(hull);

  // ---- Transom ----
  const transomRing = hullRings[hullRings.length - 1];
  const transomShape = new THREE.Shape(transomRing.map((p) => new THREE.Vector2(p.x, p.y)));
  const transomGeometry = keep(new THREE.ShapeGeometry(transomShape));
  transomGeometry.translate(0, 0, transomRing[0].z);
  const transom = new THREE.Mesh(transomGeometry, hullMaterial);
  group.add(transom);

  // ---- Laid teak deck with caulked seams ----
  const deckTexture = keep(canvasTexture(512, (context, size) => {
    const planks = 14;
    for (let i = 0; i < planks; i++) {
      const tone = 150 + Math.random() * 40;
      context.fillStyle = `rgb(${tone}, ${tone * 0.68}, ${tone * 0.38})`;
      context.fillRect((i / planks) * size, 0, size / planks, size);
      for (let g = 0; g < 18; g++) {
        context.strokeStyle = `rgba(80, 45, 20, ${Math.random() * 0.25})`;
        context.lineWidth = Math.random() * 1.5;
        const x = (i / planks) * size + Math.random() * (size / planks);
        context.beginPath();
        context.moveTo(x, 0);
        context.bezierCurveTo(x + 3, size * 0.3, x - 3, size * 0.7, x + 1, size);
        context.stroke();
      }
    }
    context.fillStyle = "#1d1611";
    for (let i = 0; i <= planks; i++) context.fillRect((i / planks) * size - 1, 0, 2, size);
  }));
  const deckRings: Ring[] = [];
  const deckColumns = 9;
  for (let s = 0; s <= stations; s++) {
    const ring = hullRings[s];
    const starboard = ring[0];
    const ringPoints: Ring = [];
    for (let c = 0; c < deckColumns; c++) {
      const t = c / (deckColumns - 1);
      const x = THREE.MathUtils.lerp(starboard.x, -starboard.x, t);
      const camber = 0.012 * (1 - (2 * t - 1) ** 2) * Math.min(1, Math.abs(starboard.x) * 8);
      ringPoints.push(new THREE.Vector3(x, starboard.y + camber, starboard.z));
    }
    deckRings.push(ringPoints);
  }
  const deckGeometry = keep(loft(deckRings, { closeRing: false }));
  {
    // Planks run fore and aft: u across the beam, v along the length.
    const uv = deckGeometry.getAttribute("uv");
    const position = deckGeometry.getAttribute("position");
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, position.getX(i) / beam + 0.5, (position.getZ(i) - bowZ) / length * 2);
    }
    // Facing up: the loft winds downward for this ordering.
    const index = deckGeometry.getIndex()!;
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i + 1);
      index.setX(i + 1, index.getX(i + 2));
      index.setX(i + 2, a);
    }
    deckGeometry.computeVertexNormals();
  }
  const deckMaterial = keep(new THREE.MeshPhysicalMaterial({
    map: deckTexture,
    roughness: 0.42,
    clearcoat: 0.6,
    clearcoatRoughness: 0.2,
  }));
  group.add(new THREE.Mesh(deckGeometry, deckMaterial));

  // Varnished covering board along the sheer.
  const varnish = keep(new THREE.MeshPhysicalMaterial({ color: 0x8a4f22, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 }));
  for (const side of [1, -1]) {
    const rail = hullRings.map((ring) => {
      const p = ring[side === 1 ? 0 : ring.length - 1];
      return new THREE.Vector3(p.x, p.y + 0.004, p.z);
    });
    const curve = new THREE.CatmullRomCurve3(rail);
    const railGeometry = keep(new THREE.TubeGeometry(curve, 60, 0.007, 5, false));
    group.add(new THREE.Mesh(railGeometry, varnish));
  }

  // Hatch.
  const hatchGeometry = keep(new THREE.BoxGeometry(0.13, 0.025, 0.2));
  const hatch = new THREE.Mesh(hatchGeometry, varnish);
  hatch.position.set(0, sheer(0.55) + 0.02, bowZ + 0.55 * length);
  group.add(hatch);

  // ---- Fin keel with lead bulb, and rudder ----
  const foil = (chordRoot: number, chordTip: number, span: number, sweep: number, thickness: number) => {
    const rings: Ring[] = [];
    const steps = 8;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const chord = THREE.MathUtils.lerp(chordRoot, chordTip, t);
      const y = -t * span;
      const z0 = t * sweep;
      const ring: Ring = [];
      const points = 14;
      for (let p = 0; p < points; p++) {
        const a = (p / points) * Math.PI * 2;
        // NACA-like: blunt leading edge, sharp trailing edge.
        const x = (1 - Math.cos(a)) / 2;
        const half = 5 * thickness * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
        ring.push(new THREE.Vector3(Math.sign(Math.sin(a)) * half * chord, y, z0 + x * chord));
      }
      rings.push(ring);
    }
    return loft(rings, { capEnd: true });
  };
  const keelMaterial = keep(new THREE.MeshStandardMaterial({ color: 0x5a1209, roughness: 0.6 }));
  const keelGeometry = keep(foil(0.24, 0.15, 0.36, 0.07, 0.1));
  const keel = new THREE.Mesh(keelGeometry, keelMaterial);
  keel.position.set(0, bottom(0.47) + 0.015, bowZ + 0.4 * length);
  group.add(keel);
  const bulbGeometry = keep(new THREE.SphereGeometry(1, 24, 12));
  bulbGeometry.scale(0.038, 0.034, 0.19);
  const leadMaterial = keep(new THREE.MeshStandardMaterial({ color: 0x3b3c3f, roughness: 0.55, metalness: 0.4 }));
  const bulb = new THREE.Mesh(bulbGeometry, leadMaterial);
  bulb.position.set(0, keel.position.y - 0.36, keel.position.z + 0.07 + 0.08);
  group.add(bulb);

  const rudder = new THREE.Group();
  rudder.position.set(0, bottom(0.88) + 0.01, bowZ + 0.86 * length);
  const rudderGeometry = keep(foil(0.1, 0.07, 0.18, 0.02, 0.1));
  rudder.add(new THREE.Mesh(rudderGeometry, keelMaterial));
  group.add(rudder);

  // ---- Rig ----
  const sparMaterial = keep(new THREE.MeshPhysicalMaterial({ color: 0xc08a4a, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1 }));
  const mastZ = bowZ + 0.35 * length;
  const deckAtMast = sheer(0.35) + 0.01;
  const mastHeight = 2.05;
  const mastGeometry = keep(new THREE.CylinderGeometry(0.009, 0.015, mastHeight, 10));
  const mast = new THREE.Mesh(mastGeometry, sparMaterial);
  mast.position.set(0, deckAtMast + mastHeight / 2, mastZ);
  group.add(mast);

  const boom = new THREE.Group();
  const boomHeight = deckAtMast + 0.11;
  boom.position.set(0, boomHeight, mastZ);
  const boomLength = 0.82;
  const boomGeometry = keep(new THREE.CylinderGeometry(0.008, 0.01, boomLength, 8));
  boomGeometry.rotateX(Math.PI / 2);
  boomGeometry.translate(0, 0, boomLength / 2);
  boom.add(new THREE.Mesh(boomGeometry, sparMaterial));
  group.add(boom);

  // Dacron sails: off-white with horizontal panel seams and batten pockets.
  const sailTexture = keep(canvasTexture(512, (context, size) => {
    context.fillStyle = "#efe9dc";
    context.fillRect(0, 0, size, size);
    for (let i = 0; i < 4000; i++) {
      context.fillStyle = `rgba(${Math.random() < 0.5 ? "255,255,255" : "120,110,90"}, 0.04)`;
      context.fillRect(Math.random() * size, Math.random() * size, 2, 2);
    }
    context.strokeStyle = "rgba(120, 108, 86, 0.38)";
    context.lineWidth = 2;
    for (let i = 1; i < 9; i++) {
      const y = (i / 9) * size;
      context.beginPath();
      context.moveTo(0, y);
      context.lineTo(size, y + 6);
      context.stroke();
    }
    context.strokeStyle = "rgba(90, 80, 64, 0.3)";
    context.lineWidth = 5;
    for (let i = 1; i < 4; i++) {
      const y = (i / 4) * size;
      context.beginPath();
      context.moveTo(size * 0.72, y);
      context.lineTo(size, y);
      context.stroke();
    }
  }));
  const sailUniforms = { uTime: { value: 0 }, uWind: { value: 0.4 } };
  const sailMaterial = keep(new THREE.MeshStandardMaterial({
    map: sailTexture,
    roughness: 0.85,
    side: THREE.DoubleSide,
  }));
  sailMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sailUniforms.uTime;
    shader.uniforms.uWind = sailUniforms.uWind;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;\nuniform float uWind;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
         // The leech flutters a little; more in a breeze.
         float leech = smoothstep(0.55, 1.0, uv.x);
         transformed.x += sin(uTime * 13.0 + uv.y * 9.0) * leech * 0.006 * (0.3 + uWind);`,
      );
  };

  const buildSail = (luffBottom: THREE.Vector3, luffTop: THREE.Vector3, clew: THREE.Vector3, camber: number, roach: number) => {
    const rows = 14;
    const columns = 8;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let r = 0; r <= rows; r++) {
      const v = r / rows;
      const luff = luffBottom.clone().lerp(luffTop, v);
      // Leech runs from clew to head, bowed out by the roach.
      const leech = clew.clone().lerp(luffTop, v);
      leech.z += Math.sin(v * Math.PI) * roach;
      const chord = leech.clone().sub(luff);
      for (let c = 0; c <= columns; c++) {
        const u = c / columns;
        const point = luff.clone().addScaledVector(chord, u);
        // Camber: deepest at ~40% chord, a bit flatter and more twisted aloft.
        const depth = camber * chord.length() * Math.sin(Math.PI * u ** 0.85) * (1 - v * 0.35);
        point.x += depth;
        positions.push(point.x, point.y, point.z);
        uvs.push(u, v);
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const a = r * (columns + 1) + c;
        const b = a + 1;
        const d = a + columns + 1;
        const e = d + 1;
        indices.push(a, d, b, b, d, e);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return keep(geometry);
  };

  // Mainsail lives on the boom group so it swings with it.
  const mainGeometry = buildSail(
    new THREE.Vector3(0, 0.012, 0.012),
    new THREE.Vector3(0, mastHeight - 0.13, 0.012),
    new THREE.Vector3(0, 0.012, boomLength - 0.03),
    0.075,
    0.06,
  );
  const mainsail = new THREE.Mesh(mainGeometry, sailMaterial);
  boom.add(mainsail);

  const forestayTop = new THREE.Vector3(0, deckAtMast + mastHeight * 0.8, mastZ);
  const stemHead = new THREE.Vector3(0, sheer(0.02) + 0.01, bowZ + 0.04);
  const jibTack = stemHead.clone().add(new THREE.Vector3(0, 0.03, 0.02));
  const jibClew = new THREE.Vector3(0.09, deckAtMast + 0.06, mastZ - 0.04);
  const jibGeometry = buildSail(jibTack, forestayTop.clone().lerp(stemHead, 0.04), jibClew, 0.07, 0);
  const jib = new THREE.Mesh(jibGeometry, sailMaterial);
  group.add(jib);

  // Standing rigging.
  const wireMaterial = keep(new THREE.MeshStandardMaterial({ color: 0x9aa0a3, roughness: 0.3, metalness: 0.8 }));
  const mastHead = new THREE.Vector3(0, deckAtMast + mastHeight - 0.02, mastZ);
  const rigging = [
    rod(forestayTop, stemHead, 0.0025, wireMaterial),
    rod(mastHead, new THREE.Vector3(0, sheer(0.99) + 0.01, bowZ + length - 0.02), 0.0025, wireMaterial),
  ];
  for (const side of [1, -1]) {
    const chainplate = new THREE.Vector3(side * halfBeam(0.37) * 0.95, sheer(0.37), mastZ + 0.03);
    rigging.push(rod(new THREE.Vector3(0, deckAtMast + mastHeight * 0.82, mastZ), chainplate, 0.002, wireMaterial));
  }
  for (const wire of rigging) {
    keep(wire.geometry);
    group.add(wire);
  }

  group.traverse((part) => {
    if (part instanceof THREE.Mesh) {
      part.castShadow = true;
      part.receiveShadow = true;
    }
  });

  return {
    group,
    resources,
    rudder,
    boom,
    update(elapsed, wind, heel) {
      sailUniforms.uTime.value = elapsed;
      sailUniforms.uWind.value = wind;
      // Boom eased out to leeward; heel pushes it further.
      boom.rotation.y = 0.32 + wind * 0.12 + heel * 0.6 + Math.sin(elapsed * 0.9) * 0.015;
      jib.rotation.y = 0;
    },
  };
}

// =====================================================================================
// Waterfowl: mallard drake, hen and duckling; mute swan
// =====================================================================================

export interface Waterfowl extends ModelHandle {
  /** Pitches the whole bird (for upending while dabbling). */
  body: THREE.Group;
  head: THREE.Group;
  feet: [THREE.Object3D, THREE.Object3D];
  wings: [THREE.Object3D, THREE.Object3D];
  /** Rest angle of each folded wing about z. */
  wingRest: number;
}

export type MallardVariant = "drake" | "hen" | "duckling";

interface MallardPalette {
  breast: number;
  flank: number;
  back: number;
  rump: number;
  tail: number;
  head: number;
  crown: number;
  iridescentHead: boolean;
  collar: boolean;
  curl: boolean;
  speculum: boolean;
  bill: number;
  billTip: number;
  texture: "vermiculated" | "scalloped" | "down";
}

const MALLARD_PALETTES: Record<MallardVariant, MallardPalette> = {
  drake: {
    breast: 0x4a2316, flank: 0x9d9a90, back: 0x6a604f, rump: 0x111213, tail: 0xd9d6cd,
    head: 0x0b4a2c, crown: 0x0b4a2c, iridescentHead: true, collar: true, curl: true, speculum: true,
    bill: 0xc9b53a, billTip: 0x2b2a1c, texture: "vermiculated",
  },
  hen: {
    breast: 0x7a5a38, flank: 0x86683f, back: 0x4f3b26, rump: 0x5c4630, tail: 0x8f7a5a,
    head: 0x7c6141, crown: 0x3b2b1b, iridescentHead: false, collar: false, curl: false, speculum: true,
    bill: 0xc47a30, billTip: 0x3b2c1e, texture: "scalloped",
  },
  duckling: {
    breast: 0xbfa553, flank: 0x6a5631, back: 0x3a2d1b, rump: 0x3a2d1b, tail: 0x3a2d1b,
    head: 0xc4ab58, crown: 0x3a2d1b, iridescentHead: false, collar: false, curl: false, speculum: false,
    bill: 0x3d362a, billTip: 0x2a241b, texture: "down",
  },
};

function featherTextureFor(kind: MallardPalette["texture"]) {
  return canvasTexture(256, (context, size) => {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, size, size);
    if (kind === "vermiculated") {
      // Fine wavy grey lines, as on a drake's flanks.
      for (let row = 0; row < 90; row++) {
        context.strokeStyle = `rgba(40, 38, 34, ${0.12 + Math.random() * 0.12})`;
        context.lineWidth = 0.8;
        const y = (row / 90) * size;
        context.beginPath();
        for (let x = 0; x <= size; x += 4) {
          const yy = y + Math.sin(x * 0.18 + row) * 1.2 + Math.random() * 0.6;
          if (x === 0) context.moveTo(x, yy);
          else context.lineTo(x, yy);
        }
        context.stroke();
      }
    } else if (kind === "scalloped") {
      // Dark feather centres with pale buff edges: the hen's camouflage.
      for (let i = 0; i < 420; i++) {
        const x = Math.random() * size;
        const y = Math.random() * size;
        const r = 5 + Math.random() * 6;
        context.fillStyle = `rgba(35, 24, 14, ${0.35 + Math.random() * 0.3})`;
        context.beginPath();
        context.ellipse(x, y, r * 0.55, r, 0, 0, Math.PI * 2);
        context.fill();
        context.strokeStyle = "rgba(255, 236, 200, 0.45)";
        context.lineWidth = 1.4;
        context.beginPath();
        context.arc(x, y + r * 0.2, r, Math.PI * 0.15, Math.PI * 0.85);
        context.stroke();
      }
    } else {
      for (let i = 0; i < 3000; i++) {
        context.fillStyle = `rgba(${Math.random() < 0.5 ? "255,255,255" : "60,50,30"}, 0.12)`;
        context.fillRect(Math.random() * size, Math.random() * size, 2, 3);
      }
    }
    if (kind !== "down") {
      for (let i = 0; i < 160; i++) {
        context.strokeStyle = "rgba(255, 255, 255, 0.3)";
        context.lineWidth = 1;
        context.beginPath();
        context.arc(Math.random() * size, Math.random() * size, 6 + Math.random() * 6, Math.PI * 0.15, Math.PI * 0.85);
        context.stroke();
      }
    }
  });
}

function addWebbedFeet(body: THREE.Group, keep: <T extends THREE.BufferGeometry | THREE.Material | THREE.Texture>(r: T) => T, options: { spread: number; z: number; y: number; scale: number; colour: number }) {
  const footShape = new THREE.Shape();
  footShape.moveTo(0, 0);
  footShape.lineTo(-0.035, -0.07);
  footShape.quadraticCurveTo(-0.02, -0.062, -0.012, -0.075);
  footShape.quadraticCurveTo(0, -0.068, 0.012, -0.075);
  footShape.quadraticCurveTo(0.02, -0.062, 0.035, -0.07);
  footShape.closePath();
  const footGeometry = keep(new THREE.ShapeGeometry(footShape));
  footGeometry.rotateX(-Math.PI / 2);
  const footMaterial = keep(new THREE.MeshStandardMaterial({ color: options.colour, roughness: 0.6, side: THREE.DoubleSide }));
  const legGeometry = keep(new THREE.CylinderGeometry(0.006, 0.008, 0.07, 6));
  const feet: THREE.Object3D[] = [];
  for (const side of [1, -1]) {
    const leg = new THREE.Group();
    leg.position.set(side * options.spread, options.y, options.z);
    leg.scale.setScalar(options.scale);
    const shank = new THREE.Mesh(legGeometry, footMaterial);
    shank.position.y = -0.035;
    leg.add(shank);
    const foot = new THREE.Mesh(footGeometry, footMaterial);
    foot.position.y = -0.07;
    leg.add(foot);
    body.add(leg);
    feet.push(leg);
  }
  return feet as [THREE.Object3D, THREE.Object3D];
}

export function createMallard(variant: MallardVariant = "drake"): Waterfowl {
  const palette = MALLARD_PALETTES[variant];
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const resources: ModelHandle["resources"] = [];
  const keep = <T extends THREE.BufferGeometry | THREE.Material | THREE.Texture>(resource: T) => {
    resources.push(resource);
    return resource;
  };

  const breast = new THREE.Color(palette.breast);
  const flank = new THREE.Color(palette.flank);
  const back = new THREE.Color(palette.back);
  const rump = new THREE.Color(palette.rump);
  const white = new THREE.Color(0xe9e6dc);
  const scratch = new THREE.Color();
  const duckling = variant === "duckling";

  const featherTexture = keep(featherTextureFor(palette.texture));
  featherTexture.repeat.set(5, 3);

  // ---- Body: lofted from breast (front) to tail ----
  const front = -0.3;
  const tail = duckling ? 0.36 : 0.5;
  const bodyRings: Ring[] = [];
  const bodyStations = 30;
  const profile = (t: number) => {
    // Plan-view half width, back line, keel line (waterline at 0). Ducklings are rounder.
    const width = (duckling ? 0.18 : 0.165) * Math.sin(Math.PI * Math.min(1, 0.06 + t * 0.94) ** 0.82) ** 0.7 + 0.008;
    const top = (duckling ? 0.13 : 0.1) + 0.05 * Math.sin(Math.PI * Math.min(1, t * 1.35)) - 0.03 * Math.max(0, t - 0.75) / 0.25 + (duckling ? 0 : 0.05 * Math.max(0, t - 0.88) / 0.12);
    const keel = -0.085 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.95)) ** 0.6 + 0.1 * Math.max(0, t - 0.82) / 0.18;
    return { width, top, keel };
  };
  for (let s = 0; s <= bodyStations; s++) {
    const t = s / bodyStations;
    const z = THREE.MathUtils.lerp(front, tail, t);
    const { width, top, keel } = profile(t);
    const centre = new THREE.Vector3(0, (top + keel) / 2, z);
    bodyRings.push(ellipseRing(centre, new THREE.Vector3(0, 0, 1), width, (top - keel) / 2, 28, 2.3, 1.05));
  }
  const bodyGeometry = keep(loft(bodyRings, {
    capStart: true,
    capEnd: true,
    colour: (point, along) => {
      if (along > 0.86) return scratch.copy(rump);
      if (along < 0.26) return scratch.copy(breast).lerp(flank, THREE.MathUtils.smoothstep(along, 0.2, 0.3));
      return scratch.copy(flank).lerp(back, THREE.MathUtils.smoothstep(point.y, duckling ? 0.1 : 0.09, duckling ? 0.15 : 0.14));
    },
  }));
  const plumage = keep(new THREE.MeshStandardMaterial({ vertexColors: true, map: featherTexture, roughness: 0.88 }));
  body.add(new THREE.Mesh(bodyGeometry, plumage));

  // ---- Tail ----
  if (!duckling) {
    const tailGeometry = keep(new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2));
    tailGeometry.scale(0.075, 0.018, 0.12);
    const tailMaterial = keep(new THREE.MeshStandardMaterial({ color: palette.tail, roughness: 0.85 }));
    const tailFan = new THREE.Mesh(tailGeometry, tailMaterial);
    tailFan.position.set(0, profile(1).top - 0.02, tail - 0.02);
    tailFan.rotation.x = -0.35;
    body.add(tailFan);
  }
  if (palette.curl) {
    const curlCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0.035, 0.015),
      new THREE.Vector3(0, 0.05, -0.012),
      new THREE.Vector3(0, 0.03, -0.022),
    ]);
    const curlGeometry = keep(new THREE.TubeGeometry(curlCurve, 12, 0.006, 5, false));
    const blackMaterial = keep(new THREE.MeshStandardMaterial({ color: 0x0d0e0f, roughness: 0.5 }));
    for (const offset of [-0.008, 0.008]) {
      const curl = new THREE.Mesh(curlGeometry, blackMaterial);
      curl.position.set(offset, profile(0.92).top, tail - 0.07);
      body.add(curl);
    }
  }

  // ---- Folded wings ----
  const wingMaterial = keep(new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.7,
    iridescence: palette.speculum ? 0.5 : 0,
    iridescenceIOR: 1.4,
    iridescenceThicknessRange: [300, 500],
  }));
  const wingRings: Ring[] = [];
  const wingLength = duckling ? 0.22 : 0.58;
  for (let s = 0; s <= 16; s++) {
    const t = s / 16;
    const z = -0.06 + t * wingLength;
    const halfWidth = (duckling ? 0.04 : 0.055) * Math.sin(Math.PI * Math.min(1, 0.1 + t * 0.95)) ** 0.6 + 0.004;
    wingRings.push(ellipseRing(new THREE.Vector3(0, 0.005 * t, z), new THREE.Vector3(0, 0, 1), halfWidth, 0.012, 12, 2));
  }
  const speculum = new THREE.Color(0x24399a);
  const primaries = new THREE.Color(variant === "hen" ? 0x3a2c1e : 0x3c3832);
  const wingBase = new THREE.Color(variant === "hen" ? 0x5e4730 : duckling ? palette.back : 0x766c5c);
  const wingGeometry = keep(loft(wingRings, {
    capStart: true,
    capEnd: true,
    colour: (_point, along) => {
      if (!palette.speculum) return scratch.copy(wingBase);
      if (along > 0.7) return scratch.copy(primaries);
      if (along > 0.5 && along < 0.66) {
        if (along < 0.53 || along > 0.63) return scratch.copy(white);
        return scratch.copy(speculum);
      }
      return scratch.copy(wingBase);
    },
  }));
  const wingRest = duckling ? 0.75 : 0.55;
  const wings: THREE.Object3D[] = [];
  for (const side of [1, -1]) {
    const wing = new THREE.Mesh(wingGeometry, wingMaterial);
    wing.position.set(side * (duckling ? 0.13 : 0.118), duckling ? 0.14 : 0.115, -0.02);
    wing.rotation.set(-0.08, side * 0.06, side * -wingRest);
    body.add(wing);
    wings.push(wing);
  }

  // ---- Neck and head ----
  const head = new THREE.Group();
  head.position.set(0, 0.14, -0.235);
  // Ducklings: big head, almost no neck, sitting low on the body.
  if (duckling) {
    head.scale.set(1.3, 0.85, 1.3);
    head.position.set(0, 0.07, -0.2);
  }
  body.add(head);
  const neckRings: Ring[] = [];
  const neckPath = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.04, 0.03),
    new THREE.Vector3(0, 0.05, -0.0),
    new THREE.Vector3(0, 0.13, -0.025),
    new THREE.Vector3(0, 0.2, -0.04),
  ]);
  for (let s = 0; s <= 12; s++) {
    const t = s / 12;
    const radius = THREE.MathUtils.lerp(0.075, 0.048, t) * (duckling ? 1.2 : 1);
    neckRings.push(ellipseRing(neckPath.getPointAt(t), neckPath.getTangentAt(t), radius * 0.9, radius, 18, 2, 1, SIDE_X));
  }
  const headColour = new THREE.Color(palette.head);
  const crownColour = new THREE.Color(palette.crown);
  const headMaterial = palette.iridescentHead
    ? keep(new THREE.MeshPhysicalMaterial({
      color: palette.head,
      roughness: 0.42,
      iridescence: 1,
      iridescenceIOR: 1.6,
      iridescenceThicknessRange: [250, 600],
      sheen: 0.5,
      sheenColor: new THREE.Color(0x2c8a5e),
    }))
    : keep(new THREE.MeshStandardMaterial({ vertexColors: true, map: featherTexture, roughness: 0.85 }));
  const neckGeometry = keep(loft(neckRings, {
    colour: (_point, along) => {
      if (palette.iridescentHead) {
        if (along < 0.22) return scratch.copy(breast);
        if (along < 0.32) return scratch.copy(white);
        return scratch.setRGB(1, 1, 1);
      }
      return scratch.copy(breast).lerp(headColour, THREE.MathUtils.smoothstep(along, 0.1, 0.6));
    },
  }));
  const neckMaterial = keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 }));
  head.add(new THREE.Mesh(neckGeometry, neckMaterial));
  if (palette.iridescentHead) {
    const upperNeckRings = neckRings.slice(4).map((ring) => {
      const centre = ring.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(ring.length);
      return ring.map((p) => p.clone().sub(centre).multiplyScalar(1.03).add(centre));
    });
    head.add(new THREE.Mesh(keep(loft(upperNeckRings)), headMaterial));
  }

  const skullRings: Ring[] = [];
  for (let s = 0; s <= 16; s++) {
    const t = s / 16;
    const z = THREE.MathUtils.lerp(0.06, -0.12, t);
    const bulge = Math.sin(Math.PI * Math.min(1, 0.05 + t * 1.0)) ** 0.75;
    const centreY = 0.24 - 0.025 * t * t;
    skullRings.push(ellipseRing(new THREE.Vector3(0, centreY, z - 0.02), new THREE.Vector3(0, 0, -1), 0.048 * bulge + 0.006, 0.058 * bulge + 0.006, 20, 2.2));
  }
  const skullGeometry = keep(loft(skullRings, {
    capStart: true,
    capEnd: true,
    colour: (point) => {
      // Dark crown and a dark stripe through the eye on hens and ducklings.
      const crown = THREE.MathUtils.smoothstep(point.y, 0.262, 0.28);
      const stripe = 1 - THREE.MathUtils.smoothstep(Math.abs(point.y - 0.252), 0.005, 0.011);
      return scratch.copy(headColour).lerp(crownColour, Math.max(crown, stripe * 0.85));
    },
  }));
  head.add(new THREE.Mesh(skullGeometry, headMaterial));

  const billRings: Ring[] = [];
  for (let s = 0; s <= 10; s++) {
    const t = s / 10;
    const z = -0.115 - t * (duckling ? 0.07 : 0.105);
    const halfWidth = 0.024 + 0.006 * Math.sin(t * Math.PI * 0.8);
    const halfHeight = THREE.MathUtils.lerp(0.02, 0.007, t ** 0.8);
    const y = 0.215 - 0.03 * t - 0.01 * t * t;
    billRings.push(ellipseRing(new THREE.Vector3(0, y, z), new THREE.Vector3(0, -0.25, -1), halfWidth, halfHeight, 16, 3, 0.7));
  }
  const billColour = new THREE.Color(palette.bill);
  const billTip = new THREE.Color(palette.billTip);
  const billGeometry = keep(loft(billRings, {
    capEnd: true,
    colour: (point, along) => {
      if (along > 0.88) return scratch.copy(billTip);
      // Hens carry a dark saddle on the upper mandible.
      if (variant === "hen" && point.y > 0.205 - 0.03 * along && along > 0.2 && along < 0.75) return scratch.copy(billTip);
      return scratch.copy(billColour);
    },
  }));
  head.add(new THREE.Mesh(billGeometry, keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45 }))));

  const eyeGeometry = keep(new THREE.SphereGeometry(0.0095, 12, 8));
  const eyeMaterial = keep(new THREE.MeshPhysicalMaterial({ color: 0x1a0f08, roughness: 0.05, clearcoat: 1 }));
  for (const side of [1, -1]) {
    const eye = new THREE.Mesh(eyeGeometry, eyeMaterial);
    eye.position.set(side * 0.043, 0.252, -0.07);
    head.add(eye);
  }

  const feet = addWebbedFeet(body, keep, { spread: 0.06, z: 0.12, y: -0.06, scale: 1, colour: duckling ? 0x6b5a3a : 0xd9692a });

  group.traverse((part) => {
    if (part instanceof THREE.Mesh) part.castShadow = true;
  });

  return { group, body, head, resources, feet, wings: wings as [THREE.Object3D, THREE.Object3D], wingRest };
}

/** Mute swan: white, long S-curved neck, orange bill with a black knob. Waterline at y = 0. */
export function createSwan(): Waterfowl {
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const resources: ModelHandle["resources"] = [];
  const keep = <T extends THREE.BufferGeometry | THREE.Material | THREE.Texture>(resource: T) => {
    resources.push(resource);
    return resource;
  };
  const featherTexture = keep(featherTextureFor("down"));
  featherTexture.repeat.set(4, 2);
  const plumage = keep(new THREE.MeshStandardMaterial({ color: 0xf1efe8, map: featherTexture, roughness: 0.78 }));

  // Body: about 0.9 m long and riding high, with the tail swept up.
  const rings: Ring[] = [];
  const front = -0.75;
  const tail = 1.0;
  for (let s = 0; s <= 34; s++) {
    const t = s / 34;
    const z = THREE.MathUtils.lerp(front, tail, t);
    const width = 0.36 * Math.sin(Math.PI * Math.min(1, 0.05 + t * 0.95) ** 0.8) ** 0.65 + 0.01;
    const top = 0.24 + 0.1 * Math.sin(Math.PI * Math.min(1, t * 1.2)) + 0.14 * Math.max(0, t - 0.8) / 0.2;
    const keel = -0.16 * Math.sin(Math.PI * Math.min(1, 0.1 + t * 0.95)) ** 0.55 + 0.22 * Math.max(0, t - 0.78) / 0.22;
    rings.push(ellipseRing(new THREE.Vector3(0, (top + keel) / 2, z), new THREE.Vector3(0, 0, 1), width, (top - keel) / 2, 30, 2.2));
  }
  body.add(new THREE.Mesh(keep(loft(rings, { capStart: true, capEnd: true })), plumage));

  // Folded wings: raised slightly ("busking" a little), as swans often carry them.
  const wingRings: Ring[] = [];
  for (let s = 0; s <= 16; s++) {
    const t = s / 16;
    const z = -0.35 + t * 1.3;
    const halfWidth = 0.13 * Math.sin(Math.PI * Math.min(1, 0.1 + t * 0.95)) ** 0.6 + 0.006;
    wingRings.push(ellipseRing(new THREE.Vector3(0, 0.02 * t, z), new THREE.Vector3(0, 0, 1), halfWidth, 0.035, 12, 2));
  }
  const wingGeometry = keep(loft(wingRings, { capStart: true, capEnd: true }));
  const wingRest = 0.62;
  const wings: THREE.Object3D[] = [];
  for (const side of [1, -1]) {
    const wing = new THREE.Mesh(wingGeometry, plumage);
    wing.position.set(side * 0.25, 0.27, 0.02);
    wing.rotation.set(0.0, side * 0.03, side * -wingRest);
    body.add(wing);
    wings.push(wing);
  }

  // Neck: the S-curve rises from the breast, bends back, then forward into the head.
  const head = new THREE.Group();
  head.position.set(0, 0.22, -0.62);
  body.add(head);
  const neckPath = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.05, 0.12),
    new THREE.Vector3(0, 0.25, -0.12),
    new THREE.Vector3(0, 0.6, -0.06),
    new THREE.Vector3(0, 0.88, 0.06),
    new THREE.Vector3(0, 1.05, 0.0),
    new THREE.Vector3(0, 1.12, -0.08),
  ]);
  const neckRings: Ring[] = [];
  for (let s = 0; s <= 30; s++) {
    const t = s / 30;
    const radius = THREE.MathUtils.lerp(0.13, 0.055, t ** 0.6);
    neckRings.push(ellipseRing(neckPath.getPointAt(t), neckPath.getTangentAt(t), radius * 0.85, radius, 16, 2, 1, SIDE_X));
  }
  head.add(new THREE.Mesh(keep(loft(neckRings)), plumage));
  const skullRings: Ring[] = [];
  for (let s = 0; s <= 14; s++) {
    const t = s / 14;
    const bulge = Math.sin(Math.PI * Math.min(1, 0.05 + t)) ** 0.7;
    skullRings.push(ellipseRing(new THREE.Vector3(0, 1.13 - 0.03 * t, -0.04 - t * 0.17), new THREE.Vector3(0, -0.15, -1), 0.06 * bulge + 0.008, 0.065 * bulge + 0.008, 18, 2.2));
  }
  head.add(new THREE.Mesh(keep(loft(skullRings, { capStart: true, capEnd: true })), plumage));
  // Orange bill with the black knob at its base and a black face patch.
  const billRings: Ring[] = [];
  for (let s = 0; s <= 10; s++) {
    const t = s / 10;
    const y = 1.1 - 0.06 * t;
    billRings.push(ellipseRing(new THREE.Vector3(0, y, -0.2 - t * 0.16), new THREE.Vector3(0, -0.35, -1), 0.032 - 0.008 * t, THREE.MathUtils.lerp(0.04, 0.012, t), 14, 2.6, 0.8));
  }
  const billMaterial = keep(new THREE.MeshStandardMaterial({ color: 0xd8641f, roughness: 0.45 }));
  head.add(new THREE.Mesh(keep(loft(billRings, { capEnd: true })), billMaterial));
  const black = keep(new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.55 }));
  const knobGeometry = keep(new THREE.SphereGeometry(0.035, 12, 8));
  const knob = new THREE.Mesh(knobGeometry, black);
  knob.position.set(0, 1.15, -0.2);
  knob.scale.set(0.8, 1, 1.1);
  head.add(knob);
  const eyeGeometry = keep(new THREE.SphereGeometry(0.012, 10, 8));
  for (const side of [1, -1]) {
    const eye = new THREE.Mesh(eyeGeometry, black);
    eye.position.set(side * 0.055, 1.14, -0.13);
    head.add(eye);
  }

  const feet = addWebbedFeet(body, keep, { spread: 0.14, z: 0.25, y: -0.12, scale: 2.4, colour: 0x2a2a2a });
  group.traverse((part) => {
    if (part instanceof THREE.Mesh) part.castShadow = true;
  });
  return { group, body, head, resources, feet, wings: wings as [THREE.Object3D, THREE.Object3D], wingRest };
}

// =====================================================================================
// Grey heron, standing in the shallows
// =====================================================================================

export interface Heron extends ModelHandle {
  /** Pivot at the base of the neck: rotate x to strike. */
  neck: THREE.Group;
  head: THREE.Group;
  /** Where the bill tip sits in neck-local space at rest. */
  billTip: THREE.Vector3;
}

export function createHeron(): Heron {
  const group = new THREE.Group();
  const resources: ModelHandle["resources"] = [];
  const keep = <T extends THREE.BufferGeometry | THREE.Material | THREE.Texture>(resource: T) => {
    resources.push(resource);
    return resource;
  };
  const grey = keep(new THREE.MeshStandardMaterial({ color: 0x6f777c, roughness: 0.9 }));
  const pale = keep(new THREE.MeshStandardMaterial({ color: 0xc9c9c2, roughness: 0.9 }));
  const dark = keep(new THREE.MeshStandardMaterial({ color: 0x1d1e20, roughness: 0.7 }));
  const yellow = keep(new THREE.MeshStandardMaterial({ color: 0xc9a43a, roughness: 0.5 }));
  const legMaterial = keep(new THREE.MeshStandardMaterial({ color: 0x6f6046, roughness: 0.7 }));

  // ~1 m tall: legs 0.9 units, body tilted forward, neck folded into an S.
  const legHeight = 0.95;
  const legGeometry = keep(new THREE.CylinderGeometry(0.0085, 0.012, legHeight, 6));
  for (const side of [1, -1]) {
    const leg = new THREE.Mesh(legGeometry, legMaterial);
    leg.position.set(side * 0.06, legHeight / 2, 0.02);
    leg.rotation.x = side * 0.03;
    group.add(leg);
  }

  const bodyRings: Ring[] = [];
  for (let s = 0; s <= 20; s++) {
    const t = s / 20;
    const radius = 0.12 * Math.sin(Math.PI * Math.min(1, 0.06 + t * 0.94)) ** 0.6 + 0.008;
    const z = THREE.MathUtils.lerp(-0.34, 0.5, t);
    const y = legHeight + 0.16 + (z * -0.45);
    bodyRings.push(ellipseRing(new THREE.Vector3(0, y, z), new THREE.Vector3(0, 0.45, 1), radius * 0.8, radius, 20, 2));
  }
  group.add(new THREE.Mesh(keep(loft(bodyRings, { capStart: true, capEnd: true })), grey));
  // Folded wings with darker flight feathers, drooping over the tail.
  const wingRings: Ring[] = [];
  for (let s = 0; s <= 12; s++) {
    const t = s / 12;
    const halfWidth = 0.1 * Math.sin(Math.PI * Math.min(1, 0.1 + t * 0.95)) ** 0.6 + 0.005;
    const z = THREE.MathUtils.lerp(-0.2, 0.62, t);
    wingRings.push(ellipseRing(new THREE.Vector3(0, -z * 0.42, z), new THREE.Vector3(0, -0.42, 1), halfWidth, 0.02, 10, 2));
  }
  const wingGeometry = keep(loft(wingRings, { capStart: true, capEnd: true }));
  for (const side of [1, -1]) {
    const wing = new THREE.Mesh(wingGeometry, grey);
    wing.position.set(side * 0.12, legHeight + 0.3, 0);
    wing.rotation.z = side * -0.4;
    group.add(wing);
    const primaries = new THREE.Mesh(wingGeometry, dark);
    primaries.position.set(side * 0.1, legHeight + 0.2, 0.22);
    primaries.scale.set(0.8, 0.8, 0.55);
    primaries.rotation.z = side * -0.4;
    group.add(primaries);
  }

  const neck = new THREE.Group();
  neck.position.set(0, legHeight + 0.26, -0.3);
  group.add(neck);
  const neckPath = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.04, 0.05),
    new THREE.Vector3(0, 0.14, -0.09),
    new THREE.Vector3(0, 0.32, 0.0),
    new THREE.Vector3(0, 0.48, -0.06),
    new THREE.Vector3(0, 0.56, -0.15),
  ]);
  const neckRings: Ring[] = [];
  for (let s = 0; s <= 18; s++) {
    const t = s / 18;
    const radius = THREE.MathUtils.lerp(0.05, 0.03, t);
    neckRings.push(ellipseRing(neckPath.getPointAt(t), neckPath.getTangentAt(t), radius * 0.8, radius, 12, 2, 1, SIDE_X));
  }
  neck.add(new THREE.Mesh(keep(loft(neckRings, {
    colour: (point) => {
      // A broken black streak runs down the front of the neck.
      const centre = neckPath.getPointAt(THREE.MathUtils.clamp((point.y + 0.04) / 0.6, 0, 1));
      const front = point.z < centre.z - 0.02 && Math.abs(point.x) < 0.012;
      return new THREE.Color(front ? 0x2a2a2a : 0xd8d8d2);
    },
  })), keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }))));
  const head = new THREE.Group();
  head.position.set(0, 0.56, -0.15);
  neck.add(head);
  const skullGeometry = keep(new THREE.SphereGeometry(0.045, 14, 10));
  skullGeometry.scale(0.8, 0.85, 1.3);
  head.add(new THREE.Mesh(skullGeometry, pale));
  // Black crest stripe and plume.
  const crestGeometry = keep(new THREE.CylinderGeometry(0.004, 0.012, 0.18, 5));
  crestGeometry.rotateX(Math.PI / 2 + 0.25);
  const crest = new THREE.Mesh(crestGeometry, dark);
  crest.position.set(0, 0.03, 0.08);
  head.add(crest);
  // Dagger bill.
  const billGeometry = keep(new THREE.ConeGeometry(0.018, 0.2, 8));
  billGeometry.rotateX(-Math.PI / 2);
  const bill = new THREE.Mesh(billGeometry, yellow);
  bill.position.set(0, -0.008, -0.14);
  head.add(bill);
  const eyeGeometry = keep(new THREE.SphereGeometry(0.008, 8, 6));
  for (const side of [1, -1]) {
    const eye = new THREE.Mesh(eyeGeometry, yellow);
    eye.position.set(side * 0.03, 0.01, -0.03);
    head.add(eye);
  }

  group.traverse((part) => {
    if (part instanceof THREE.Mesh) part.castShadow = true;
  });
  return { group, resources, neck, head, billTip: new THREE.Vector3(0, 0.55, -0.39) };
}

// =====================================================================================
// Dragonfly
// =====================================================================================

export interface Dragonfly extends ModelHandle {
  wings: THREE.Object3D[];
}

const DRAGONFLY_COLOURS = [0x2f6fc0, 0xb3362b, 0x3f8a46, 0x2b8fa3];

export function createDragonfly(): Dragonfly {
  const group = new THREE.Group();
  const resources: ModelHandle["resources"] = [];
  const keep = <T extends THREE.BufferGeometry | THREE.Material | THREE.Texture>(resource: T) => {
    resources.push(resource);
    return resource;
  };
  const colour = DRAGONFLY_COLOURS[Math.floor(Math.random() * DRAGONFLY_COLOURS.length)];
  const bodyMaterial = keep(new THREE.MeshPhysicalMaterial({ color: colour, roughness: 0.3, clearcoat: 1, iridescence: 0.6 }));
  const thoraxMaterial = keep(new THREE.MeshStandardMaterial({ color: 0x3b3a2a, roughness: 0.5 }));
  // ~7 cm long: abdomen, thorax, head with big eyes.
  const abdomenGeometry = keep(new THREE.CylinderGeometry(0.0045, 0.006, 0.1, 6));
  abdomenGeometry.rotateX(Math.PI / 2);
  const abdomen = new THREE.Mesh(abdomenGeometry, bodyMaterial);
  abdomen.position.z = 0.06;
  group.add(abdomen);
  const thoraxGeometry = keep(new THREE.SphereGeometry(0.011, 8, 6));
  thoraxGeometry.scale(1, 1, 1.5);
  group.add(new THREE.Mesh(thoraxGeometry, thoraxMaterial));
  const eyeGeometry = keep(new THREE.SphereGeometry(0.008, 8, 6));
  for (const side of [1, -1]) {
    const eye = new THREE.Mesh(eyeGeometry, bodyMaterial);
    eye.position.set(side * 0.006, 0.002, -0.018);
    group.add(eye);
  }
  const wingMaterial = keep(new THREE.MeshPhysicalMaterial({
    color: 0xe8f0f0,
    roughness: 0.1,
    transparent: true,
    opacity: 0.32,
    side: THREE.DoubleSide,
    iridescence: 1,
    depthWrite: false,
  }));
  const wingGeometry = keep(new THREE.PlaneGeometry(0.06, 0.012));
  wingGeometry.translate(0.032, 0, 0);
  wingGeometry.rotateX(-Math.PI / 2);
  const wings: THREE.Object3D[] = [];
  for (const z of [-0.004, 0.01]) {
    for (const side of [1, -1]) {
      const pivot = new THREE.Group();
      pivot.position.set(0, 0.006, z);
      pivot.scale.x = side;
      pivot.add(new THREE.Mesh(wingGeometry, wingMaterial));
      group.add(pivot);
      wings.push(pivot);
    }
  }
  return { group, resources, wings };
}
