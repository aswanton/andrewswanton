// Everything that makes the pond feel like a real place rather than a floating island:
// rolling ground out to a hazy horizon, a woodland edge, dense meadow grass, reeds and
// cattails along the waterline, and lily pads. All of it is instanced (a handful of draw
// calls) and the plants sway with the wind in the vertex shader.
import * as THREE from "three";
import type { WorldRecipe } from "./recipe";

export interface MeadowContext {
  scene: THREE.Scene;
  lite: boolean;
  worldSpan: number;
  poolWidth: number;
  poolDepth: number;
  poolShapeFactor(angle: number): number;
  shoreShapeFactor(angle: number): number;
  poolPoint(angle: number, factor: number): THREE.Vector3;
  landHeightAt(x: number, z: number): number;
  makeRadialGeometry(
    innerFactor: (angle: number) => number,
    outerFactor: (angle: number) => number,
    radialSegments: number,
    angularSegments: number,
    height: (x: number, z: number) => number,
    fillCenter?: boolean,
  ): THREE.BufferGeometry;
  groundMaterial: THREE.Material;
  /** Horizontal distance from the centre that the camera orbits at; kept clear of trees. */
  cameraRadius: number;
  flora: WorldRecipe["flora"];
}

export interface Meadow {
  update(elapsed: number, wind: number): void;
  resources: Array<THREE.BufferGeometry | THREE.Material | THREE.Texture>;
  /** Ground height anywhere, including the outer meadow. */
  groundHeightAt(x: number, z: number): number;
}


function swayMaterial(
  material: THREE.MeshStandardMaterial,
  uniforms: { uTime: { value: number }; uWind: { value: number } },
  strength: number,
) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWind = uniforms.uWind;
    shader.uniforms.uSway = { value: strength };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform float uTime;\nuniform float uWind;\nuniform float uSway;",
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        float swayHeight = max(transformed.y, 0.0);
        #ifdef USE_INSTANCING
          vec2 swayBase = instanceMatrix[3].xz;
        #else
          vec2 swayBase = vec2(0.0);
        #endif
        float gust = sin(uTime * 1.3 + swayBase.x * 0.21 + swayBase.y * 0.17) * 0.7 + 0.3;
        float flutter = sin(uTime * 3.4 + swayBase.x * 1.7 + swayBase.y * 1.3) * 0.25;
        float bend = (gust + flutter) * swayHeight * swayHeight * uSway * (0.2 + uWind * 1.4);
        transformed.x += bend;
        transformed.z += bend * 0.55;`,
      );
  };
  material.customProgramCacheKey = () => `sway-${strength}`;
  return material;
}

/** A clump of curved, tapering blades with a dark base and lighter tips. */
function bladeClumpGeometry(blades: number, radius: number, height: number, lean: number) {
  const positions: number[] = [];
  const colors: number[] = [];
  const base = new THREE.Color(0x2f3f1f);
  const tip = new THREE.Color(0xb6b46a);
  const segments = 3;
  for (let blade = 0; blade < blades; blade++) {
    const angle = (blade / blades) * Math.PI * 2 + Math.random() * 0.6;
    const r = radius * (0.3 + Math.random() * 0.7);
    const bx = Math.cos(angle) * r;
    const bz = Math.sin(angle) * r;
    const h = height * (0.65 + Math.random() * 0.45);
    const width = 0.035 * height + 0.012;
    const dx = Math.cos(angle) * lean * h;
    const dz = Math.sin(angle) * lean * h;
    const side = new THREE.Vector2(-Math.sin(angle), Math.cos(angle));
    for (let s = 0; s < segments; s++) {
      const t0 = s / segments;
      const t1 = (s + 1) / segments;
      const w0 = width * (1 - t0);
      const w1 = width * (1 - t1);
      const p = (t: number) => [bx + dx * t * t, h * t, bz + dz * t * t];
      const [x0, y0, z0] = p(t0);
      const [x1, y1, z1] = p(t1);
      const quad = [
        [x0 - side.x * w0, y0, z0 - side.y * w0, t0],
        [x0 + side.x * w0, y0, z0 + side.y * w0, t0],
        [x1 + side.x * w1, y1, z1 + side.y * w1, t1],
        [x1 - side.x * w1, y1, z1 - side.y * w1, t1],
      ];
      for (const index of [0, 1, 2, 0, 2, 3]) {
        const [x, y, z, t] = quad[index];
        positions.push(x, y, z);
        const c = base.clone().lerp(tip, Math.pow(t, 0.8));
        colors.push(c.r, c.g, c.b);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  // Blades are lit like the ground they grow from, which avoids flicker on thin geometry.
  const normals = geometry.getAttribute("normal");
  for (let i = 0; i < normals.count; i++) normals.setXYZ(i, 0, 1, 0);
  return geometry;
}

/**
 * Alpha-tested "leaf cards": small planes carrying a painted cluster of leaves. Scattered
 * through a crown volume they give trees a ragged, see-through silhouette instead of the
 * smooth blobs of sphere crowns.
 */
export function createLeafCards(hue: [number, number] = [78, 108]) {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("The leaf card texture could not be created.");
  for (let leaf = 0; leaf < 420; leaf++) {
    const angle = Math.random() * Math.PI * 2;
    const r = Math.pow(Math.random(), 0.7) * size * 0.42;
    const x = size / 2 + Math.cos(angle) * r;
    const y = size / 2 + Math.sin(angle) * r;
    const len = 9 + Math.random() * 11;
    const depth = 1 - r / (size * 0.42);
    const light = 22 + Math.random() * 22 + (1 - depth) * 10;
    g.fillStyle = `hsl(${hue[0] + Math.random() * (hue[1] - hue[0])}, ${32 + Math.random() * 18}%, ${light}%)`;
    g.save();
    g.translate(x, y);
    g.rotate(Math.random() * Math.PI * 2);
    g.beginPath();
    g.moveTo(-len, 0);
    g.quadraticCurveTo(0, -len * 0.42, len, 0);
    g.quadraticCurveTo(0, len * 0.42, -len, 0);
    g.fill();
    g.restore();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const material = new THREE.MeshStandardMaterial({
    map: texture,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
    roughness: 0.85,
  });
  const geometry = new THREE.PlaneGeometry(1, 1);
  const transform = new THREE.Object3D();
  const color = new THREE.Color();

  /** Fill an ellipsoid crown centred at (cx, cy, cz) with `count` cards. */
  function fill(
    mesh: THREE.InstancedMesh,
    start: number,
    count: number,
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    height: number,
    cardSize: number,
    tint: THREE.Color,
  ) {
    for (let i = 0; i < count; i++) {
      // Bias toward the surface of the crown, where leaves actually are.
      const u = Math.random() * Math.PI * 2;
      const v = Math.acos(THREE.MathUtils.randFloat(-0.7, 1));
      const r = Math.pow(Math.random(), 0.35);
      transform.position.set(
        cx + Math.sin(v) * Math.cos(u) * radius * r,
        cy + Math.cos(v) * height * 0.5 * r,
        cz + Math.sin(v) * Math.sin(u) * radius * r,
      );
      transform.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
      transform.scale.setScalar(cardSize * THREE.MathUtils.randFloat(0.75, 1.25));
      transform.updateMatrix();
      mesh.setMatrixAt(start + i, transform.matrix);
      // Inner cards are darker: cheap self-shadowing.
      color.copy(tint).multiplyScalar(THREE.MathUtils.lerp(0.55, 1.15, r));
      mesh.setColorAt(start + i, color);
    }
  }

  return { geometry, material, texture, fill };
}

export function buildMeadow(ctx: MeadowContext): Meadow {
  const { scene, lite, worldSpan, poolWidth, poolDepth } = ctx;
  const resources: Array<THREE.BufferGeometry | THREE.Material | THREE.Texture> = [];
  const uniforms = { uTime: { value: 0 }, uWind: { value: 0.4 } };
  const transform = new THREE.Object3D();
  const color = new THREE.Color();
  const minHalf = Math.min(poolWidth, poolDepth) / 2;
  const farFactor = (worldSpan * 5) / minHalf;
  const hillPhase = Math.random() * Math.PI * 2;

  const polar = (x: number, z: number) => {
    const angle = Math.atan2(z / (poolDepth * 0.5), x / (poolWidth * 0.5));
    const radius = Math.hypot(x / (poolWidth * 0.5), z / (poolDepth * 0.5));
    return { angle, radius };
  };

  function groundHeightAt(x: number, z: number) {
    const base = ctx.landHeightAt(x, z);
    const { angle, radius } = polar(x, z);
    const beyondShore = radius - ctx.shoreShapeFactor(angle);
    if (beyondShore <= 0) return base;
    const distance = Math.hypot(x, z);
    // Gentle undulation near the pond, real hills only well behind the camera.
    const near = THREE.MathUtils.smoothstep(beyondShore, 0, 0.6);
    const far = THREE.MathUtils.smoothstep(distance, ctx.cameraRadius * 1.3, worldSpan * 3);
    const undulation =
      Math.sin(x * 0.11 + hillPhase) * Math.cos(z * 0.09 - hillPhase) * 0.35 +
      Math.sin((x - z) * 0.05 + hillPhase * 2) * 0.25;
    const hills =
      (Math.sin(Math.atan2(z, x) * 3 + hillPhase) * 0.5 + 0.5) * 9 +
      (Math.sin(Math.atan2(z, x) * 7 - hillPhase) * 0.5 + 0.5) * 4;
    return base + undulation * near + hills * far;
  }

  // ---------- Ground out to the horizon ----------
  const outerGeometry = ctx.makeRadialGeometry(
    ctx.shoreShapeFactor,
    () => farFactor,
    lite ? 40 : 64,
    160,
    groundHeightAt,
    false,
  );
  // Rings get exponentially wider so detail stays close to the pond.
  const position = outerGeometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const z = position.getZ(i);
    const { angle, radius } = polar(x, z);
    const inner = ctx.shoreShapeFactor(angle);
    const t = THREE.MathUtils.clamp((radius - inner) / (farFactor - inner), 0, 1);
    const eased = inner + (farFactor - inner) * Math.pow(t, 2.4);
    const scale = eased / Math.max(radius, 0.0001);
    const nx = x * scale;
    const nz = z * scale;
    position.setXYZ(i, nx, groundHeightAt(nx, nz), nz);
  }
  outerGeometry.computeVertexNormals();
  const outerGround = new THREE.Mesh(outerGeometry, ctx.groundMaterial);
  outerGround.receiveShadow = true;
  scene.add(outerGround);
  resources.push(outerGeometry);

  // ---------- Woodland edge ----------
  const { flora } = ctx;
  const treeCount = Math.round((lite ? 220 : 340) * flora.woodland);
  const trunkGeometry = new THREE.CylinderGeometry(0.12, 0.2, 1, 6);
  trunkGeometry.translate(0, 0.5, 0);
  const broadleafGeometry = new THREE.IcosahedronGeometry(1, 2);
  const coniferGeometry = new THREE.ConeGeometry(1, 1, 14, 4);
  const leafCards = createLeafCards(flora.leafHue);
  // Conifers keep their needles (and their colour) whatever the season.
  const needleCards = createLeafCards([92, 125]);
  const cardsPerTree = lite ? 20 : 28;
  const woodCards = new THREE.InstancedMesh(leafCards.geometry, leafCards.material, Math.max(1, treeCount * cardsPerTree));
  const needleWood = new THREE.InstancedMesh(needleCards.geometry, needleCards.material, Math.max(1, treeCount * cardsPerTree));
  let cardIndex = 0;
  let needleIndex = 0;
  coniferGeometry.translate(0, 0.5, 0);
  const barkMaterial = new THREE.MeshStandardMaterial({ color: 0x4a3f33, roughness: 1 });
  const crownMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  const trunks = new THREE.InstancedMesh(trunkGeometry, barkMaterial, Math.max(1, treeCount));
  const broadleaves = new THREE.InstancedMesh(broadleafGeometry, crownMaterial, Math.max(1, treeCount));
  const conifers = new THREE.InstancedMesh(coniferGeometry, crownMaterial, Math.max(1, treeCount));
  let broadleafIndex = 0;
  let coniferIndex = 0;
  const crownGreens = flora.crownGreens;
  const needleGreens = [0x2f4a2a, 0x3a5230, 0x33472c, 0x405a34];
  const minWoodRadius = Math.max(ctx.cameraRadius * 1.45, worldSpan * 0.5);
  for (let i = 0; i < treeCount; i++) {
    const angle = Math.random() * Math.PI * 2;
    // Denser further out: the closest trees are a scattered fringe.
    const distance = minWoodRadius + Math.pow(Math.random(), 0.7) * worldSpan * 2.2;
    const x = Math.cos(angle) * distance;
    const z = Math.sin(angle) * distance;
    const y = groundHeightAt(x, z) - 0.1;
    const height = THREE.MathUtils.randFloat(5, 11) * (0.8 + distance / (worldSpan * 4));
    const conifer = Math.random() < flora.conifers;
    const trunkHeight = height * (conifer ? 0.25 : 0.45);
    transform.position.set(x, y, z);
    transform.rotation.set(0, Math.random() * Math.PI * 2, 0);
    transform.scale.set(height * 0.05, trunkHeight, height * 0.05);
    transform.updateMatrix();
    trunks.setMatrixAt(i, transform.matrix);
    const palette = conifer ? needleGreens : crownGreens;
    color.set(palette[Math.floor(Math.random() * palette.length)]).multiplyScalar(THREE.MathUtils.randFloat(0.8, 1.1));
    if (conifer) {
      // Narrow dark core plus a tall, thin cloud of needle cards.
      transform.position.set(x, y + trunkHeight * 0.6, z);
      transform.scale.set(height * 0.12, height * 0.85, height * 0.12);
      transform.updateMatrix();
      conifers.setMatrixAt(coniferIndex, transform.matrix);
      conifers.setColorAt(coniferIndex, color.clone().multiplyScalar(0.4));
      coniferIndex++;
      needleCards.fill(needleWood, needleIndex, cardsPerTree, x, y + trunkHeight + height * 0.32, z,
        height * 0.17, height * 0.8, height * 0.2, color.clone().multiplyScalar(1.2));
      needleIndex += cardsPerTree;
    } else {
      const crownRadius = height * THREE.MathUtils.randFloat(0.28, 0.38);
      const crownHeight = height * THREE.MathUtils.randFloat(0.5, 0.65);
      const crownY = y + trunkHeight + crownHeight * 0.35;
      // A dark core fills the gaps between cards when seen from far away.
      transform.position.set(x, crownY, z);
      transform.rotation.set(0, Math.random() * Math.PI, 0);
      transform.scale.set(crownRadius * 0.55, crownHeight * 0.3, crownRadius * 0.55);
      transform.updateMatrix();
      broadleaves.setMatrixAt(broadleafIndex, transform.matrix);
      broadleaves.setColorAt(broadleafIndex, color.clone().multiplyScalar(0.32));
      broadleafIndex++;
      leafCards.fill(woodCards, cardIndex, cardsPerTree, x, crownY, z, crownRadius, crownHeight, height * 0.36, color.clone().multiplyScalar(1.7));
      cardIndex += cardsPerTree;
    }
  }
  broadleaves.count = broadleafIndex;
  woodCards.count = cardIndex;
  needleWood.count = needleIndex;
  conifers.count = coniferIndex;
  for (const mesh of [trunks, broadleaves, conifers, woodCards, needleWood]) {
    mesh.castShadow = !lite;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
  resources.push(trunkGeometry, broadleafGeometry, coniferGeometry, barkMaterial, crownMaterial, leafCards.geometry, leafCards.material, leafCards.texture, needleCards.geometry, needleCards.material, needleCards.texture);

  // ---------- Meadow grass ----------
  const grassGeometry = bladeClumpGeometry(9, 0.2, 0.42, 0.3);
  const grassMaterial = swayMaterial(
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide }),
    uniforms,
    0.55,
  );
  const grassCount = lite ? 6000 : 10000;
  const grass = new THREE.InstancedMesh(grassGeometry, grassMaterial, Math.max(1, grassCount));
  const grassReach = Math.max(ctx.cameraRadius * 1.7, worldSpan * 0.55);
  let placed = 0;
  for (let attempt = 0; attempt < grassCount * 4 && placed < grassCount; attempt++) {
    // Sample the disc out to just past the camera, skipping the water and the muddy bank.
    const angle = Math.random() * Math.PI * 2;
    const distance = Math.sqrt(Math.random()) * grassReach;
    const x = Math.cos(angle) * distance;
    const z = Math.sin(angle) * distance;
    const p = polar(x, z);
    if (p.radius < ctx.poolShapeFactor(p.angle) + 0.02) continue;
    // Patchy: thinner in places, like a real meadow.
    const patch = Math.sin(x * 0.45 + hillPhase) * Math.cos(z * 0.38) + Math.sin((x + z) * 0.2);
    if (patch < -0.9 && Math.random() < 0.7) continue;
    transform.position.set(x, groundHeightAt(x, z) - 0.02, z);
    transform.rotation.set(0, Math.random() * Math.PI * 2, 0);
    const s = THREE.MathUtils.randFloat(0.55, 1.15) * (patch > 0.8 ? 1.4 : 1);
    transform.scale.set(s, s * THREE.MathUtils.randFloat(0.8, 1.3), s);
    transform.updateMatrix();
    grass.setMatrixAt(placed, transform.matrix);
    color.setHSL(THREE.MathUtils.randFloat(...flora.grassHue), THREE.MathUtils.randFloat(0.3, 0.5), THREE.MathUtils.randFloat(...flora.grassLightness));
    grass.setColorAt(placed, color);
    placed++;
  }
  grass.count = placed;
  grass.receiveShadow = true;
  scene.add(grass);
  resources.push(grassGeometry, grassMaterial);

  // ---------- Wildflowers ----------
  const flowerHeadGeometry = new THREE.IcosahedronGeometry(0.03, 0);
  const flowerHeadMaterial = swayMaterial(new THREE.MeshStandardMaterial({ roughness: 0.7 }), uniforms, 0.5);
  const wildflowerCount = Math.round((lite ? 350 : 600) * flora.flowers);
  const wildflowers = new THREE.InstancedMesh(flowerHeadGeometry, flowerHeadMaterial, Math.max(1, wildflowerCount));
  const petals = flora.petals;
  let wildflowerIndex = 0;
  for (let attempt = 0; attempt < wildflowerCount * 4 && wildflowerIndex < wildflowerCount; attempt++) {
    const angle = Math.random() * Math.PI * 2;
    const distance = Math.sqrt(Math.random()) * grassReach;
    const x = Math.cos(angle) * distance;
    const z = Math.sin(angle) * distance;
    const p = polar(x, z);
    if (p.radius < ctx.poolShapeFactor(p.angle) + 0.14) continue;
    // Flowers grow in drifts.
    if (Math.sin(x * 0.3 + hillPhase * 3) * Math.sin(z * 0.27) < 0.25) continue;
    transform.position.set(x, groundHeightAt(x, z) + THREE.MathUtils.randFloat(0.25, 0.5), z);
    transform.rotation.set(0, 0, 0);
    transform.scale.setScalar(THREE.MathUtils.randFloat(0.7, 1.4));
    transform.updateMatrix();
    wildflowers.setMatrixAt(wildflowerIndex, transform.matrix);
    wildflowers.setColorAt(wildflowerIndex, color.set(petals[Math.floor(Math.random() * petals.length)]));
    wildflowerIndex++;
  }
  wildflowers.count = wildflowerIndex;
  scene.add(wildflowers);
  resources.push(flowerHeadGeometry, flowerHeadMaterial);

  // ---------- Reeds and cattails along the waterline ----------
  const reedGeometry = bladeClumpGeometry(11, 0.22, 1.25, 0.12);
  const reedMaterial = swayMaterial(
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }),
    uniforms,
    0.09,
  );
  const reedCount = Math.round((lite ? 120 : 170) * flora.reeds);
  const reeds = new THREE.InstancedMesh(reedGeometry, reedMaterial, Math.max(1, reedCount));
  const stemGeometry = new THREE.CylinderGeometry(0.012, 0.016, 1, 4);
  stemGeometry.translate(0, 0.5, 0);
  const headGeometry = new THREE.CapsuleGeometry(0.05, 0.22, 2, 6);
  const stemMaterial = swayMaterial(new THREE.MeshStandardMaterial({ color: 0x5c6a37, roughness: 0.9 }), uniforms, 0.04);
  const headMaterial = new THREE.MeshStandardMaterial({ color: 0x5a3a22, roughness: 0.95 });
  const cattailCount = Math.round((lite ? 50 : 90) * flora.reeds);
  const stems = new THREE.InstancedMesh(stemGeometry, stemMaterial, Math.max(1, cattailCount));
  const heads = new THREE.InstancedMesh(headGeometry, headMaterial, Math.max(1, cattailCount));
  const reedPhase = Math.random() * Math.PI * 2;
  const reedBanks = (angle: number) => Math.sin(angle * 3 + reedPhase) + Math.sin(angle * 7 - reedPhase) * 0.6;
  let reedIndex = 0;
  let cattailIndex = 0;
  for (let attempt = 0; attempt < reedCount * 10 && reedIndex < reedCount; attempt++) {
    const angle = Math.random() * Math.PI * 2;
    // Sparse reeds cluster in a few beds; lush banks are reedy almost all round.
    if (reedBanks(angle) < 1.1 - flora.reeds * 0.9) continue;
    const factor = ctx.poolShapeFactor(angle) + THREE.MathUtils.randFloat(-0.045, 0.05);
    const point = ctx.poolPoint(angle, factor);
    const y = Math.max(-0.25, groundHeightAt(point.x, point.z) - 0.05);
    transform.position.set(point.x, y, point.z);
    transform.rotation.set(0, Math.random() * Math.PI * 2, 0);
    const s = THREE.MathUtils.randFloat(0.7, 1.25);
    transform.scale.set(s, s * THREE.MathUtils.randFloat(0.85, 1.25), s);
    transform.updateMatrix();
    reeds.setMatrixAt(reedIndex, transform.matrix);
    color.setHSL(THREE.MathUtils.randFloat(0.16, 0.22), 0.35, THREE.MathUtils.randFloat(0.55, 0.8));
    reeds.setColorAt(reedIndex, color);
    reedIndex++;

    if (cattailIndex < cattailCount && Math.random() < flora.cattails) {
      const stemHeight = THREE.MathUtils.randFloat(1.1, 1.6) * s;
      const ox = point.x + THREE.MathUtils.randFloatSpread(0.25);
      const oz = point.z + THREE.MathUtils.randFloatSpread(0.25);
      transform.position.set(ox, y, oz);
      transform.rotation.set(THREE.MathUtils.randFloatSpread(0.08), 0, THREE.MathUtils.randFloatSpread(0.08));
      transform.scale.set(1, stemHeight, 1);
      transform.updateMatrix();
      stems.setMatrixAt(cattailIndex, transform.matrix);
      transform.position.set(ox, y + stemHeight * 0.86, oz);
      transform.scale.set(1, 1, 1);
      transform.updateMatrix();
      heads.setMatrixAt(cattailIndex, transform.matrix);
      cattailIndex++;
    }
  }
  reeds.count = reedIndex;
  stems.count = cattailIndex;
  heads.count = cattailIndex;
  for (const mesh of [reeds, stems, heads]) {
    mesh.castShadow = !lite;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
  resources.push(reedGeometry, reedMaterial, stemGeometry, headGeometry, stemMaterial, headMaterial);

  // ---------- Lily pads ----------
  const padGeometry = new THREE.CircleGeometry(0.34, 18, 0.25, Math.PI * 2 - 0.5);
  padGeometry.rotateX(-Math.PI / 2);
  const padMaterial = new THREE.MeshStandardMaterial({ color: 0x3f5e26, roughness: 0.62, side: THREE.DoubleSide });
  const flowerGeometry = new THREE.ConeGeometry(0.09, 0.1, 7, 1, true);
  const flowerMaterial = new THREE.MeshStandardMaterial({ color: 0xf2e4e8, roughness: 0.6, side: THREE.DoubleSide });
  const padCount = Math.round((lite ? 50 : 80) * flora.lilies);
  const pads = new THREE.InstancedMesh(padGeometry, padMaterial, Math.max(1, padCount));
  const flowers = new THREE.InstancedMesh(flowerGeometry, flowerMaterial, Math.max(1, 12));
  const colonies = Array.from({ length: THREE.MathUtils.randInt(2, 4) }, () => ({
    angle: Math.random() * Math.PI * 2,
    factor: THREE.MathUtils.randFloat(0.62, 0.84),
  }));
  let flowerIndex = 0;
  for (let i = 0; i < padCount; i++) {
    const colony = colonies[i % colonies.length];
    const angle = colony.angle + THREE.MathUtils.randFloatSpread(0.35);
    const factor = Math.min(colony.factor + THREE.MathUtils.randFloatSpread(0.14), ctx.poolShapeFactor(angle) - 0.06);
    const point = ctx.poolPoint(angle, factor);
    transform.position.set(point.x, 0.025 + Math.random() * 0.006, point.z);
    transform.rotation.set(0, Math.random() * Math.PI * 2, 0);
    transform.scale.setScalar(THREE.MathUtils.randFloat(0.6, 1.3));
    transform.updateMatrix();
    pads.setMatrixAt(i, transform.matrix);
    color.setHSL(THREE.MathUtils.randFloat(...flora.lilyHue), 0.4, THREE.MathUtils.randFloat(0.4, 0.62));
    pads.setColorAt(i, color);
    if (flowerIndex < 12 && Math.random() < flora.lilyFlowers) {
      transform.position.y += 0.06;
      transform.rotation.set(Math.PI, 0, 0);
      transform.scale.setScalar(1);
      transform.updateMatrix();
      flowers.setMatrixAt(flowerIndex, transform.matrix);
      flowerIndex++;
    }
  }
  flowers.count = flowerIndex;
  pads.count = padCount;
  pads.receiveShadow = true;
  scene.add(pads, flowers);
  resources.push(padGeometry, padMaterial, flowerGeometry, flowerMaterial);

  // Keep the instanced meshes from being culled by their (tiny) source geometry bounds.
  for (const mesh of [trunks, broadleaves, conifers, woodCards, needleWood, grass, wildflowers, reeds, stems, heads, pads, flowers]) {
    mesh.frustumCulled = false;
  }

  return {
    resources,
    groundHeightAt,
    update(elapsed, wind) {
      uniforms.uTime.value = elapsed;
      uniforms.uWind.value = wind;
    },
  };
}
