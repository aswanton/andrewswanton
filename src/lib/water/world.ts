// Interactive water world: a procedurally generated pond with a wave-equation surface,
// fish, a duck, a sailboat and wandering wildlife. Shared by the homepage hero (lite)
// and the full experiment page.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { Water } from "three/addons/objects/Water.js";
import { buildMeadow, createLeafCards } from "./meadow";

export interface WaterWorldOptions {
  canvas: HTMLCanvasElement;
  /** Element whose size the renderer tracks. */
  stage: HTMLElement;
  /** Live-region element for status messages. */
  hint?: HTMLElement;
  /** Element animated where the user clicks the water. */
  rippleImpact?: HTMLElement;
  /** Lite mode skips the ~15 MB of HDR/GLTF assets and only listens for keys while the canvas has focus. */
  lite?: boolean;
  /** Slowly orbit the camera when nobody is dragging. Defaults to `lite`. */
  autoOrbit?: boolean;
  /** Initial wind, 0–1. */
  wind?: number;
  onUnsupported?: () => void;
}

export interface WaterWorld {
  dispose(): void;
  dropStone(): void;
  setWind(value: number): void;
}

export function createWaterWorld(options: WaterWorldOptions): WaterWorld | null {

  const { canvas, stage, lite = false } = options;
  const hint = options.hint ?? document.createElement("p");
  const rippleImpact = options.rippleImpact ?? document.createElement("span");
  const autoOrbit = options.autoOrbit ?? lite;
  const keyTarget: HTMLElement | Window = lite ? canvas : window;

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
    });
  } catch (error) {
    hint.textContent = "This browser couldn't start the 3D water scene. Try a browser with WebGL enabled.";
    console.error("Unable to create the WebGL renderer for the water experiment.", error);
    options.onUnsupported?.();
    return null;
  }

  const scene = new THREE.Scene();
  const poolWidth = THREE.MathUtils.randFloat(15, 21);
  const poolDepth = THREE.MathUtils.randFloat(12, 18);
  const poolBack = -poolDepth / 2;
  const poolFront = poolDepth / 2;
  const poolFloor = -THREE.MathUtils.randFloat(3.1, 4.1);
  const poolTop = THREE.MathUtils.randFloat(0.95, 1.3);
  const shorelineWidths = {
    back: THREE.MathUtils.randFloat(4, 7.5),
    front: THREE.MathUtils.randFloat(4, 7.5),
    left: THREE.MathUtils.randFloat(4, 7.5),
    right: THREE.MathUtils.randFloat(4, 7.5),
  };
  const shorelinePhase = Math.random() * Math.PI * 2;
  const shorelineSecondPhase = Math.random() * Math.PI * 2;
  const poolShapePhase = Math.random() * Math.PI * 2;
  const poolShapeStrength = THREE.MathUtils.randFloat(0.08, 0.17);
  const worldWidth = poolWidth + Math.max(shorelineWidths.left, shorelineWidths.right) * poolWidth / Math.min(poolWidth, poolDepth) * 2 + 4;
  const worldDepth = poolDepth + Math.max(shorelineWidths.back, shorelineWidths.front) * poolDepth / Math.min(poolWidth, poolDepth) * 2 + 4;
  const worldSpan = Math.max(worldWidth, worldDepth);
  function poolShapeFactor(angle: number) {
    return 1 +
      Math.sin(angle * 2 + poolShapePhase) * poolShapeStrength +
      Math.sin(angle * 3 - poolShapePhase * 0.7) * poolShapeStrength * 0.32;
  }
  function shoreShapeFactor(angle: number) {
    const directionalWidth = (Math.abs(Math.cos(angle)) * (Math.cos(angle) > 0 ? shorelineWidths.right : shorelineWidths.left) +
      Math.abs(Math.sin(angle)) * (Math.sin(angle) > 0 ? shorelineWidths.front : shorelineWidths.back));
    const undulation = 0.75 + 0.2 * Math.sin(angle * 3 + shorelinePhase) +
      0.12 * Math.sin(angle * 5 + shorelineSecondPhase);
    return poolShapeFactor(angle) + directionalWidth * undulation / Math.min(poolWidth, poolDepth) * 2;
  }
  function poolPoint(angle: number, factor = poolShapeFactor(angle)) {
    return new THREE.Vector3(
      Math.cos(angle) * poolWidth * 0.5 * factor,
      0,
      Math.sin(angle) * poolDepth * 0.5 * factor,
    );
  }
  function poolBoundaryFactor(angle: number, margin = 0) {
    const radialMargin = margin / Math.min(poolWidth, poolDepth) * 2;
    return Math.max(0, poolShapeFactor(angle) - radialMargin);
  }
  function poolFloorHeight(x: number, z: number) {
    const angle = Math.atan2(z / (poolDepth * 0.5), x / (poolWidth * 0.5));
    const radius = Math.hypot(x / (poolWidth * 0.5), z / (poolDepth * 0.5));
    const slope = THREE.MathUtils.smoothstep(radius / poolShapeFactor(angle), 0.58, 0.965);
    return THREE.MathUtils.lerp(poolFloor, -0.035, slope);
  }
  function poolWaveEdgeFade(x: number, z: number) {
    const angle = Math.atan2(z / (poolDepth * 0.5), x / (poolWidth * 0.5));
    const radius = Math.hypot(x / (poolWidth * 0.5), z / (poolDepth * 0.5));
    return THREE.MathUtils.smoothstep(poolShapeFactor(angle) - radius, -0.015, 0.14);
  }
  function keepInsidePool(position: THREE.Vector3, margin = 0) {
    const angle = Math.atan2(position.z / (poolDepth * 0.5), position.x / (poolWidth * 0.5));
    const limit = poolBoundaryFactor(angle, margin);
    const radial = Math.hypot(position.x / (poolWidth * 0.5), position.z / (poolDepth * 0.5));
    if (radial > limit) {
      const scale = limit / Math.max(radial, 0.001);
      position.x *= scale;
      position.z *= scale;
    }
    return position;
  }
  function makeRadialGeometry(
    innerFactor: (angle: number) => number,
    outerFactor: (angle: number) => number,
    radialSegments: number,
    angularSegments: number,
    height: (x: number, z: number) => number,
    fillCenter = true,
  ) {
    const positions: number[] = [0, height(0, 0), 0];
    const uvs: number[] = [0.5, 0.5];
    const indices: number[] = [];
    const firstRing = fillCenter ? 1 : 0;
    for (let ring = firstRing; ring <= radialSegments; ring++) {
      const progress = ring / radialSegments;
      for (let segment = 0; segment < angularSegments; segment++) {
        const angle = (segment / angularSegments) * Math.PI * 2;
        const radius = THREE.MathUtils.lerp(innerFactor(angle), outerFactor(angle), progress);
        const point = poolPoint(angle, radius);
        positions.push(point.x, height(point.x, point.z), point.z);
        uvs.push(0.5 + point.x / worldWidth, 0.5 + point.z / worldDepth);
      }
    }

    if (fillCenter) {
      for (let segment = 0; segment < angularSegments; segment++) {
        const next = (segment + 1) % angularSegments;
        indices.push(0, 1 + next, 1 + segment);
      }
    }
    for (let ring = firstRing; ring < radialSegments; ring++) {
      const currentStart = 1 + (ring - firstRing) * angularSegments;
      const nextStart = currentStart + angularSegments;
      for (let segment = 0; segment < angularSegments; segment++) {
        const next = (segment + 1) % angularSegments;
        const a = currentStart + segment;
        const b = currentStart + next;
        const c = nextStart + segment;
        const d = nextStart + next;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  }
  scene.fog = new THREE.Fog(0xc2ccca, worldSpan * 1.1, worldSpan * 7);
  const camera = new THREE.PerspectiveCamera(52, 1, 0.1, 600);
  const cameraTarget = new THREE.Vector3(0, -1.2, 0);
  // Stand on the bank, just back from the water's widest reach, at roughly eye height.
  const bankRadius = Math.max(poolWidth, poolDepth) * 0.5 * (1 + poolShapeStrength * 1.3) + 2.2;
  // The homepage hero sits a little higher and further back so the reeds don't fill the frame.
  const cameraOffset = new THREE.Vector3(0.56, 0, 0.83).normalize()
    .multiplyScalar(bankRadius + (lite ? 1.6 : 0))
    .setY(lite ? 5.6 : 3.6);
  camera.position.copy(cameraTarget).add(cameraOffset);
  camera.lookAt(cameraTarget);
  const cameraSpherical = new THREE.Spherical().setFromVector3(camera.position.clone().sub(cameraTarget));
  const waveSize = 128;
  const waveScale = 5;
  const repeatDistance = 103 / waveScale;
  const waveData = new Float32Array(waveSize * waveSize);
  const previousWaveData = new Float32Array(waveSize * waveSize);
  const nextWaveData = new Float32Array(waveSize * waveSize);
  const disposableResources: Array<THREE.BufferGeometry | THREE.Material | THREE.Texture> = [];
  const environmentCanvas = document.createElement("canvas");
  environmentCanvas.width = 512;
  environmentCanvas.height = 256;
  const environmentContext = environmentCanvas.getContext("2d");
  if (!environmentContext) throw new Error("The environment lighting map could not be created.");
  const skyGradient = environmentContext.createLinearGradient(0, 0, 0, environmentCanvas.height);
  skyGradient.addColorStop(0, "#607f99");
  skyGradient.addColorStop(0.38, "#a9c2c8");
  skyGradient.addColorStop(0.52, "#e6d9bb");
  skyGradient.addColorStop(0.62, "#82937a");
  skyGradient.addColorStop(1, "#344b3b");
  environmentContext.fillStyle = skyGradient;
  environmentContext.fillRect(0, 0, environmentCanvas.width, environmentCanvas.height);
  const sunGlow = environmentContext.createRadialGradient(122, 70, 5, 122, 70, 95);
  sunGlow.addColorStop(0, "rgba(255, 242, 210, 0.9)");
  sunGlow.addColorStop(0.18, "rgba(255, 232, 190, 0.32)");
  sunGlow.addColorStop(1, "rgba(255, 232, 190, 0)");
  environmentContext.fillStyle = sunGlow;
  environmentContext.fillRect(20, 0, 204, 180);
  const environmentTexture = new THREE.CanvasTexture(environmentCanvas);
  environmentTexture.mapping = THREE.EquirectangularReflectionMapping;
  environmentTexture.colorSpace = THREE.SRGBColorSpace;
  environmentTexture.needsUpdate = true;
  scene.environment = environmentTexture;
  scene.environmentIntensity = 0.62;
  scene.background = environmentTexture;
  const normalPixels = new Uint8Array(waveSize * waveSize * 4);
  const normalTexture = new THREE.DataTexture(
    normalPixels,
    waveSize,
    waveSize,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  normalTexture.wrapS = THREE.RepeatWrapping;
  normalTexture.wrapT = THREE.RepeatWrapping;
  normalTexture.magFilter = THREE.LinearFilter;
  normalTexture.minFilter = THREE.LinearMipmapLinearFilter;
  normalTexture.generateMipmaps = true;
  normalTexture.colorSpace = THREE.NoColorSpace;
  normalTexture.needsUpdate = true;

  const tileCanvas = document.createElement("canvas");
  tileCanvas.width = 512;
  tileCanvas.height = 512;
  const tileContext = tileCanvas.getContext("2d");
  if (!tileContext) throw new Error("The pool tile texture could not be created.");
  tileContext.fillStyle = "#3d3b2b";
  tileContext.fillRect(0, 0, tileCanvas.width, tileCanvas.height);
  for (let fleck = 0; fleck < 6500; fleck++) {
    const brightness = Math.floor(72 + Math.random() * 70);
    tileContext.fillStyle = `rgba(${brightness}, ${brightness * 0.94}, ${brightness * 0.72}, ${Math.random() * 0.25})`;
    tileContext.fillRect(Math.random() * 512, Math.random() * 512, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
  const tileTexture = new THREE.CanvasTexture(tileCanvas);
  tileTexture.colorSpace = THREE.SRGBColorSpace;
  tileTexture.wrapS = THREE.RepeatWrapping;
  tileTexture.wrapT = THREE.RepeatWrapping;
  tileTexture.repeat.set(4, 4);
  tileTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();

  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.VSMShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  scene.add(new THREE.HemisphereLight(0xcfe0ec, 0x4b4a33, 1.15));
  const poolLight = new THREE.DirectionalLight(0xffe0b5, 3.1);
  poolLight.position.set(-0.46, 0.42, -0.65).normalize().multiplyScalar(32);
  poolLight.castShadow = true;
  poolLight.shadow.mapSize.set(2048, 2048);
  poolLight.shadow.camera.left = -worldSpan * 0.62;
  poolLight.shadow.camera.right = worldSpan * 0.62;
  poolLight.shadow.camera.top = worldSpan * 0.62;
  poolLight.shadow.camera.bottom = -worldSpan * 0.62;
  poolLight.shadow.camera.far = 90;
  poolLight.shadow.bias = -0.00015;
  scene.add(poolLight);

  const tileMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tileTexture,
    roughness: 0.42,
    metalness: 0.03,
    vertexColors: true,
    side: THREE.DoubleSide,
  });
  const floorGeometry = makeRadialGeometry(
    () => 0,
    (angle) => poolShapeFactor(angle) + 0.01,
    36,
    160,
    poolFloorHeight,
  );
  const floorPositions = floorGeometry.attributes.position;
  const floorColors = new Float32Array(floorPositions.count * 3);
  const deepFloorTint = new THREE.Color(0x95a39b);
  const shoreFloorTint = new THREE.Color(0x8f8369);
  const floorTint = new THREE.Color();
  for (let index = 0; index < floorPositions.count; index++) {
    const x = floorPositions.getX(index);
    const z = floorPositions.getZ(index);
    const angle = Math.atan2(z / (poolDepth * 0.5), x / (poolWidth * 0.5));
    const radius = Math.hypot(x / (poolWidth * 0.5), z / (poolDepth * 0.5));
    const shoreBlend = THREE.MathUtils.smoothstep(radius / poolShapeFactor(angle), 0.62, 0.98);
    floorTint.copy(deepFloorTint).lerp(shoreFloorTint, shoreBlend);
    floorTint.toArray(floorColors, index * 3);
  }
  floorGeometry.setAttribute("color", new THREE.Float32BufferAttribute(floorColors, 3));
  const floor = new THREE.Mesh(floorGeometry, tileMaterial);
  floor.receiveShadow = true;
  scene.add(floor);
  disposableResources.push(floorGeometry);

  disposableResources.push(tileMaterial, tileTexture);
  const landSurfaceY = THREE.MathUtils.randFloat(0.14, 0.24);
  const landZones = [
    { angleStart: 0, angleEnd: Math.PI / 2, width: worldWidth / 2, depth: worldDepth / 2 },
    { angleStart: Math.PI / 2, angleEnd: Math.PI, width: worldWidth / 2, depth: worldDepth / 2 },
    { angleStart: Math.PI, angleEnd: Math.PI * 1.5, width: worldWidth / 2, depth: worldDepth / 2 },
    { angleStart: Math.PI * 1.5, angleEnd: Math.PI * 2, width: worldWidth / 2, depth: worldDepth / 2 },
  ];
  const barkCanvas = document.createElement("canvas");
  barkCanvas.width = 256;
  barkCanvas.height = 256;
  const barkContext = barkCanvas.getContext("2d");
  if (!barkContext) throw new Error("The bark texture could not be created.");
  barkContext.fillStyle = "#66503a";
  barkContext.fillRect(0, 0, barkCanvas.width, barkCanvas.height);
  for (let streak = 0; streak < 160; streak++) {
    barkContext.strokeStyle = Math.random() > 0.5
      ? "rgba(25, 19, 13, 0.36)"
      : "rgba(183, 142, 91, 0.23)";
    barkContext.lineWidth = Math.random() * 2 + 0.4;
    barkContext.beginPath();
    barkContext.moveTo(Math.random() * barkCanvas.width, 0);
    barkContext.bezierCurveTo(
      Math.random() * barkCanvas.width,
      barkCanvas.height * 0.32,
      Math.random() * barkCanvas.width,
      barkCanvas.height * 0.68,
      Math.random() * barkCanvas.width,
      barkCanvas.height,
    );
    barkContext.stroke();
  }
  const barkTexture = new THREE.CanvasTexture(barkCanvas);
  barkTexture.colorSpace = THREE.SRGBColorSpace;
  barkTexture.wrapS = THREE.RepeatWrapping;
  barkTexture.wrapT = THREE.RepeatWrapping;
  barkTexture.repeat.set(2, 1);

  const leafCanvas = document.createElement("canvas");
  leafCanvas.width = 256;
  leafCanvas.height = 256;
  const leafContext = leafCanvas.getContext("2d");
  if (!leafContext) throw new Error("The leaf texture could not be created.");
  leafContext.fillStyle = "#486b45";
  leafContext.fillRect(0, 0, leafCanvas.width, leafCanvas.height);
  for (let leaf = 0; leaf < 2400; leaf++) {
    const hue = 82 + Math.random() * 38;
    const lightness = 25 + Math.random() * 28;
    leafContext.fillStyle = `hsla(${hue}, 28%, ${lightness}%, ${0.32 + Math.random() * 0.42})`;
    leafContext.beginPath();
    leafContext.ellipse(
      Math.random() * leafCanvas.width,
      Math.random() * leafCanvas.height,
      1.5 + Math.random() * 3.8,
      0.8 + Math.random() * 1.5,
      Math.random() * Math.PI,
      0,
      Math.PI * 2,
    );
    leafContext.fill();
  }
  const leafTexture = new THREE.CanvasTexture(leafCanvas);
  leafTexture.colorSpace = THREE.SRGBColorSpace;
  leafTexture.wrapS = THREE.RepeatWrapping;
  leafTexture.wrapT = THREE.RepeatWrapping;

  const furCanvas = document.createElement("canvas");
  furCanvas.width = 256;
  furCanvas.height = 256;
  const furContext = furCanvas.getContext("2d");
  if (!furContext) throw new Error("The animal coat texture could not be created.");
  furContext.fillStyle = "#999999";
  furContext.fillRect(0, 0, furCanvas.width, furCanvas.height);
  for (let strand = 0; strand < 3600; strand++) {
    const shade = Math.floor(90 + Math.random() * 100);
    furContext.strokeStyle = `rgba(${shade}, ${shade}, ${shade}, ${0.12 + Math.random() * 0.32})`;
    furContext.lineWidth = Math.random() * 1.2 + 0.3;
    const x = Math.random() * furCanvas.width;
    const y = Math.random() * furCanvas.height;
    furContext.beginPath();
    furContext.moveTo(x, y);
    furContext.lineTo(x + THREE.MathUtils.randFloatSpread(4), y + 3 + Math.random() * 8);
    furContext.stroke();
  }
  const furTexture = new THREE.CanvasTexture(furCanvas);
  furTexture.colorSpace = THREE.SRGBColorSpace;
  furTexture.wrapS = THREE.RepeatWrapping;
  furTexture.wrapT = THREE.RepeatWrapping;

  const grassCanvas = document.createElement("canvas");
  grassCanvas.width = 256;
  grassCanvas.height = 256;
  const grassContext = grassCanvas.getContext("2d");
  if (!grassContext) throw new Error("The shoreline grass texture could not be created.");
  const grassImage = grassContext.createImageData(grassCanvas.width, grassCanvas.height);
  for (let index = 0; index < grassImage.data.length; index += 4) {
    const variation = Math.random() * 30;
    grassImage.data[index] = 52 + variation * 0.7;
    grassImage.data[index + 1] = 74 + variation;
    grassImage.data[index + 2] = 30 + variation * 0.35;
    grassImage.data[index + 3] = 255;
  }
  grassContext.putImageData(grassImage, 0, 0);
  for (let patch = 0; patch < 26; patch++) {
    const x = Math.random() * grassCanvas.width;
    const y = Math.random() * grassCanvas.height;
    const radius = 18 + Math.random() * 46;
    const tint = Math.random() > 0.5 ? "120, 118, 52" : "28, 52, 24";
    for (const [ox, oy] of [[0, 0], [-256, 0], [256, 0], [0, -256], [0, 256]]) {
      const glow = grassContext.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, radius);
      glow.addColorStop(0, `rgba(${tint}, 0.28)`);
      glow.addColorStop(1, `rgba(${tint}, 0)`);
      grassContext.fillStyle = glow;
      grassContext.fillRect(0, 0, 256, 256);
    }
  }
  for (let blade = 0; blade < 1300; blade++) {
    const x = Math.random() * grassCanvas.width;
    const y = Math.random() * grassCanvas.height;
    grassContext.strokeStyle = Math.random() > 0.5
      ? "rgba(151, 165, 91, 0.16)"
      : "rgba(21, 49, 28, 0.2)";
    grassContext.lineWidth = Math.random() * 1.2 + 0.35;
    grassContext.beginPath();
    grassContext.moveTo(x, y);
    grassContext.lineTo(x + THREE.MathUtils.randFloatSpread(3), y - Math.random() * 5);
    grassContext.stroke();
  }
  const grassTexture = new THREE.CanvasTexture(grassCanvas);
  grassTexture.colorSpace = THREE.SRGBColorSpace;
  grassTexture.wrapS = THREE.RepeatWrapping;
  grassTexture.wrapT = THREE.RepeatWrapping;
  grassTexture.repeat.set(2.5, 2.5);
  grassTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const grassMaterials = [
    new THREE.MeshStandardMaterial({ color: 0xffffff, map: grassTexture, roughness: 1 }),
    new THREE.MeshStandardMaterial({ color: 0xc3cf9f, map: grassTexture, roughness: 0.98 }),
    new THREE.MeshStandardMaterial({ color: 0x91a67f, map: grassTexture, roughness: 0.98 }),
  ];
  const shoreCanvas = document.createElement("canvas");
  shoreCanvas.width = 512;
  shoreCanvas.height = 512;
  const shoreContext = shoreCanvas.getContext("2d");
  if (!shoreContext) throw new Error("The shoreline texture could not be created.");
  shoreContext.fillStyle = "#5a5140";
  shoreContext.fillRect(0, 0, shoreCanvas.width, shoreCanvas.height);
  for (let grain = 0; grain < 5200; grain++) {
    const shade = Math.floor(88 + Math.random() * 82);
    shoreContext.fillStyle = `rgba(${shade}, ${shade * 0.9}, ${shade * 0.74}, ${0.06 + Math.random() * 0.16})`;
    shoreContext.beginPath();
    shoreContext.ellipse(
      Math.random() * shoreCanvas.width,
      Math.random() * shoreCanvas.height,
      1 + Math.random() * 3.2,
      0.8 + Math.random() * 2.2,
      Math.random() * Math.PI,
      0,
      Math.PI * 2,
    );
    shoreContext.fill();
  }
  const shoreTexture = new THREE.CanvasTexture(shoreCanvas);
  shoreTexture.colorSpace = THREE.SRGBColorSpace;
  shoreTexture.wrapS = THREE.RepeatWrapping;
  shoreTexture.wrapT = THREE.RepeatWrapping;
  shoreTexture.repeat.set(3, 3);
  const shoreMaterial = new THREE.MeshStandardMaterial({
    color: 0x8a8569,
    map: shoreTexture,
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  const mudWidth = (angle: number) =>
    0.025 + 0.035 * (0.5 + 0.5 * Math.sin(angle * 5 + shorelinePhase)) * (0.5 + 0.5 * Math.sin(angle * 2 - shorelineSecondPhase));
  const beachGeometry = makeRadialGeometry(
    (angle) => poolShapeFactor(angle) - 0.035,
    (angle) => poolShapeFactor(angle) + mudWidth(angle),
    10,
    160,
    (x, z) => {
      const angle = Math.atan2(z / (poolDepth / 2), x / (poolWidth / 2));
      const radius = Math.hypot(x / (poolWidth / 2), z / (poolDepth / 2));
      const slope = THREE.MathUtils.smoothstep(
        (radius - (poolShapeFactor(angle) - 0.035)) / (0.035 + mudWidth(angle)),
        0,
        1,
      );
      const terrainVariation =
        Math.sin(x * 0.38) * 0.035 +
        Math.sin(z * 0.43) * 0.035 +
        Math.sin((x + z) * 0.68) * 0.025;
      return THREE.MathUtils.lerp(-0.035, landSurfaceY + terrainVariation, slope);
    },
    false,
  );
  const beach = new THREE.Mesh(beachGeometry, shoreMaterial);
  beach.receiveShadow = true;
  scene.add(beach);
  const landGeometry = makeRadialGeometry(
    (angle) => poolShapeFactor(angle) + mudWidth(angle),
    shoreShapeFactor,
    14,
    160,
    (x, z) => landSurfaceY +
      Math.sin(x * 0.38) * 0.035 +
      Math.sin(z * 0.43) * 0.035 +
      Math.sin((x + z) * 0.68) * 0.025,
    false,
  );
  const land = new THREE.Mesh(landGeometry, grassMaterials[0]);
  land.receiveShadow = true;
  scene.add(land);

  const treeTrunkGeometry = new THREE.CylinderGeometry(0.13, 0.2, 1.35, 12);
  const treeBranchGeometry = new THREE.CylinderGeometry(0.045, 0.105, 0.78, 10);
  const treeLeafGeometries = [
    new THREE.ConeGeometry(0.94, 1.55, 14),
    new THREE.SphereGeometry(0.78, 18, 14),
    new THREE.ConeGeometry(0.68, 1.25, 12),
  ];
  const treeTrunkMaterial = new THREE.MeshStandardMaterial({
    color: 0xb5a18a,
    map: barkTexture,
    bumpMap: barkTexture,
    bumpScale: 0.055,
    roughness: 0.94,
  });
  const treeLeafMaterials = [
    new THREE.MeshStandardMaterial({ color: 0x6f8350, map: leafTexture, roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ color: 0x84934f, map: leafTexture, roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ color: 0x5a7046, map: leafTexture, roughness: 0.9 }),
  ];
  const foliageGeometry = new THREE.SphereGeometry(1, 10, 8);
  const treeFoliageGeometry = new THREE.ConeGeometry(1, 1, 6);
  const foliageColors = [
    new THREE.Color(0x56703d),
    new THREE.Color(0x6e8245),
    new THREE.Color(0x87904c),
    new THREE.Color(0x46603a),
  ];
  const foliageMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: leafTexture,
    roughness: 0.96,
  });
  const bushGeometry = new THREE.SphereGeometry(0.55, 16, 12);
  const bushMaterials = [
    new THREE.MeshStandardMaterial({ color: 0x5f7546, map: leafTexture, roughness: 0.94 }),
    new THREE.MeshStandardMaterial({ color: 0x75834e, map: leafTexture, roughness: 0.94 }),
    new THREE.MeshStandardMaterial({ color: 0x51683f, map: leafTexture, roughness: 0.94 }),
  ];
  const grassTuftGeometry = new THREE.BufferGeometry();
  const grassTuftPositions: number[] = [];
  for (let blade = 0; blade < 5; blade++) {
    const angle = blade * Math.PI * 0.4;
    const x = Math.cos(angle) * 0.12;
    const z = Math.sin(angle) * 0.12;
    const tipX = Math.cos(angle) * (0.18 + (blade % 2) * 0.07);
    const tipZ = Math.sin(angle) * (0.18 + (blade % 2) * 0.07);
    grassTuftPositions.push(x - 0.035, 0, z, x + 0.035, 0, z, tipX, 0.5 + (blade % 3) * 0.12, tipZ);
  }
  grassTuftGeometry.setAttribute("position", new THREE.Float32BufferAttribute(grassTuftPositions, 3));
  grassTuftGeometry.computeVertexNormals();
  const grassTuftMaterial = new THREE.MeshStandardMaterial({
    color: 0x91a65d,
    roughness: 0.96,
    side: THREE.DoubleSide,
  });
  const groundPlantResources: Array<THREE.BufferGeometry | THREE.Material> = [
    beachGeometry,
    landGeometry,
    ...grassMaterials,
    shoreMaterial,
    shoreTexture,
    grassTexture,
    barkTexture,
    leafTexture,
    furTexture,
    treeTrunkGeometry,
    ...treeLeafGeometries,
    foliageGeometry,
    treeFoliageGeometry,
    treeBranchGeometry,
    treeTrunkMaterial,
    ...treeLeafMaterials,
    foliageMaterial,
    bushGeometry,
    ...bushMaterials,
    grassTuftGeometry,
    grassTuftMaterial,
  ];
  disposableResources.push(...groundPlantResources);
  disposableResources.push(environmentTexture);
  const landObstacles: THREE.Vector3[] = [];
  const shorelineTrees: THREE.Group[] = [];
  const shorelineBushes: THREE.Group[] = [];
  const shorelineGrass: THREE.Mesh[] = [];
  const landArea = landZones.reduce((area, zone) => area + zone.width * zone.depth, 0);
  const landAreaScale = Math.min(1.8, landArea / 330);
  const treeCount = THREE.MathUtils.randInt(Math.round(6 * landAreaScale), Math.round(9 * landAreaScale));
  const bushCount = THREE.MathUtils.randInt(Math.round(28 * landAreaScale), Math.round(36 * landAreaScale));
  const grassTuftCount = 0;

  function randomLandPoint(zoneIndex: number, margin = 0.55) {
    const zone = landZones[zoneIndex];
    const angle = THREE.MathUtils.randFloat(zone.angleStart, zone.angleEnd);
    const radialMargin = margin / Math.min(poolWidth, poolDepth) * 2;
    const inner = poolShapeFactor(angle) + 0.06 + radialMargin;
    const outer = Math.max(inner + 0.08, shoreShapeFactor(angle) - radialMargin);
    const factor = THREE.MathUtils.randFloat(inner, outer);
    const position = poolPoint(angle, factor);
    position.y = 0;
    return position;
  }

  function landHeightAt(x: number, z: number) {
    return landSurfaceY +
      Math.sin(x * 0.38) * 0.035 +
      Math.sin(z * 0.43) * 0.035 +
      Math.sin((x + z) * 0.68) * 0.025;
  }

  function addFoliageClusters(
    parent: THREE.Group,
    count: number,
    height: number,
    spread: number,
    verticalRange: [number, number],
    leafScale: number,
    style: "tree" | "bush",
  ) {
    const clusters = new THREE.InstancedMesh(
      style === "tree" ? treeFoliageGeometry : foliageGeometry,
      foliageMaterial,
      count,
    );
    const transform = new THREE.Object3D();
    for (let cluster = 0; cluster < count; cluster++) {
      const angle = Math.random() * Math.PI * 2;
      const radius = Math.sqrt(Math.random()) * height * spread;
      transform.position.set(
        Math.cos(angle) * radius,
        height * THREE.MathUtils.randFloat(...verticalRange),
        Math.sin(angle) * radius,
      );
      transform.rotation.set(
        THREE.MathUtils.randFloatSpread(0.7),
        Math.random() * Math.PI,
        THREE.MathUtils.randFloatSpread(0.7),
      );
      if (style === "tree") {
        const direction = new THREE.Vector3(
          Math.cos(angle) * 0.8,
          THREE.MathUtils.randFloat(-0.05, 0.65),
          Math.sin(angle) * 0.8,
        ).normalize();
        transform.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
        transform.scale.set(
          height * leafScale * THREE.MathUtils.randFloat(0.75, 1.15),
          height * leafScale * THREE.MathUtils.randFloat(3.2, 5.2),
          height * leafScale * THREE.MathUtils.randFloat(0.75, 1.15),
        );
      } else {
        transform.scale.set(
          height * leafScale * THREE.MathUtils.randFloat(0.75, 1.3),
          height * leafScale * THREE.MathUtils.randFloat(0.65, 1.05),
          height * leafScale * THREE.MathUtils.randFloat(0.75, 1.3),
        );
      }
      transform.updateMatrix();
      clusters.setMatrixAt(cluster, transform.matrix);
      clusters.setColorAt(cluster, foliageColors[Math.floor(Math.random() * foliageColors.length)]);
    }
    clusters.castShadow = true;
    clusters.receiveShadow = true;
    parent.add(clusters);
  }

  const shoreLeafCards = { cards: createLeafCards(), lite };
  disposableResources.push(shoreLeafCards.cards.geometry, shoreLeafCards.cards.material, shoreLeafCards.cards.texture);
  for (let index = 0; index < treeCount; index++) {
    const zoneIndex = index % landZones.length;
    // Keep the bank where you stand clear, so trees frame the pond instead of hiding it.
    let position = randomLandPoint(zoneIndex, 0.8);
    for (let retry = 0; retry < 16 && Math.hypot(position.x, position.z) < bankRadius + 3.5; retry++) {
      position = randomLandPoint(Math.floor(Math.random() * landZones.length), 0.8);
    }
    if (Math.hypot(position.x, position.z) < bankRadius + 3.5) continue;
    const tree = new THREE.Group();
    const scale = THREE.MathUtils.randFloat(1.05, 1.9);
    const trunk = new THREE.Mesh(treeTrunkGeometry, treeTrunkMaterial);
    trunk.position.y = 0.66;
    tree.add(trunk);
    for (let branch = 0; branch < 3; branch++) {
      const limb = new THREE.Mesh(treeBranchGeometry, treeTrunkMaterial);
      const side = branch % 2 === 0 ? -1 : 1;
      limb.position.set(side * (0.18 + branch * 0.045), 1.95 + branch * 0.22, branch === 1 ? 0.12 : -0.1);
      limb.rotation.z = side * 0.92;
      limb.rotation.x = branch * 0.18;
      tree.add(limb);
    }

    trunk.scale.set(1, 1.7, 1);
    trunk.position.y = 1.1;
    const crownCards = shoreLeafCards.lite ? 70 : 110;
    const crown = new THREE.InstancedMesh(shoreLeafCards.cards.geometry, shoreLeafCards.cards.material, crownCards);
    const crownTint = new THREE.Color(foliageColors[Math.floor(Math.random() * foliageColors.length)]).multiplyScalar(1.7);
    shoreLeafCards.cards.fill(crown, 0, crownCards, 0, THREE.MathUtils.randFloat(2.5, 2.9), 0,
      THREE.MathUtils.randFloat(1.1, 1.45), THREE.MathUtils.randFloat(1.9, 2.4), 0.85, crownTint);
    crown.frustumCulled = false;
    tree.add(crown);

    tree.position.copy(position);
    tree.position.y = landHeightAt(position.x, position.z);
    tree.rotation.y = Math.random() * Math.PI * 2;
    tree.scale.setScalar(scale);
    tree.traverse((part) => {
      if (part instanceof THREE.Mesh) {
        part.castShadow = true;
        part.receiveShadow = true;
      }
    });
    scene.add(tree);
    shorelineTrees.push(tree);
    landObstacles.push(position.clone());
  }

  for (let index = 0; index < bushCount; index++) {
    const zoneIndex = index % landZones.length;
    let position = randomLandPoint(zoneIndex);
    for (let retry = 0; retry < 12 && Math.hypot(position.x, position.z) < bankRadius + 0.5; retry++) {
      position = randomLandPoint(Math.floor(Math.random() * landZones.length));
    }
    if (Math.hypot(position.x, position.z) < bankRadius + 0.5) continue;
    const bush = new THREE.Group();
    const material = bushMaterials[Math.floor(Math.random() * bushMaterials.length)];
    for (let cluster = 0; cluster < 5; cluster++) {
      const leaf = new THREE.Mesh(bushGeometry, material);
      leaf.position.set(
        (cluster - 2) * 0.28,
        0.28 + (cluster % 2) * 0.14,
        cluster % 2 === 0 ? 0.12 : -0.14,
      );
      leaf.scale.set(
        THREE.MathUtils.randFloat(0.62, 0.85),
        THREE.MathUtils.randFloat(0.55, 0.76),
        THREE.MathUtils.randFloat(0.62, 0.82),
      );
      bush.add(leaf);
    }
    addFoliageClusters(bush, THREE.MathUtils.randInt(18, 25), 1.4, 0.34, [0.18, 0.68], 0.075, "bush");
    bush.position.copy(position);
    bush.position.y = landHeightAt(position.x, position.z);
    bush.rotation.y = Math.random() * Math.PI * 2;
    bush.traverse((part) => {
      if (part instanceof THREE.Mesh) {
        part.castShadow = true;
        part.receiveShadow = true;
      }
    });
    scene.add(bush);
    shorelineBushes.push(bush);
    landObstacles.push(position.clone());
  }

  for (let index = 0; index < grassTuftCount; index++) {
    const zoneIndex = index % landZones.length;
    const position = randomLandPoint(zoneIndex, 0.25);
    const tuft = new THREE.Mesh(grassTuftGeometry, grassTuftMaterial);
    tuft.position.copy(position);
    tuft.position.y = landHeightAt(position.x, position.z) + 0.015;
    tuft.rotation.y = Math.random() * Math.PI * 2;
    tuft.scale.setScalar(THREE.MathUtils.randFloat(0.55, 1.15));
    tuft.castShadow = true;
    scene.add(tuft);
    shorelineGrass.push(tuft);
  }

  const meadow = buildMeadow({
    scene,
    lite,
    worldSpan,
    poolWidth,
    poolDepth,
    poolShapeFactor,
    shoreShapeFactor,
    poolPoint,
    landHeightAt,
    makeRadialGeometry,
    groundMaterial: grassMaterials[0],
    cameraRadius: bankRadius,
  });
  disposableResources.push(...meadow.resources);

  // The sphere-built land animals read as toys at eye level, so they are no longer shown.
  const showLandAnimals = false;

  type LandAnimalAgent = {
    root: THREE.Group;
    head: THREE.Group;
    tail: THREE.Group;
    species: string;
    zoneIndex: number;
    target: THREE.Vector3;
    legs: THREE.Group[];
    phase: number;
    speed: number;
    currentSpeed: number;
    gaitPhase: number;
    pause: number;
  };
  const landAnimalAgents: LandAnimalAgent[] = [];
  const landAnimalTypes = [
    { name: "rabbit", coat: 0x9b8060, light: 0xd2c29f, ear: 0x9c5e59, scale: 0.76 },
    { name: "fox", coat: 0xb45f32, light: 0xe7bd87, ear: 0x6a3e34, scale: 0.82 },
    { name: "deer", coat: 0x94714c, light: 0xcdb58b, ear: 0x664a36, scale: 0.9 },
    { name: "squirrel", coat: 0x885738, light: 0xd1a66d, ear: 0x794b3a, scale: 0.68 },
  ];
  const animalBodyGeometry = new THREE.SphereGeometry(1, 24, 16);
  const animalHeadGeometry = new THREE.SphereGeometry(1, 20, 14);
  const animalLegGeometry = new THREE.CylinderGeometry(0.055, 0.075, 0.42, 10);
  const animalHoofGeometry = new THREE.CylinderGeometry(0.055, 0.075, 0.09, 8);
  const animalAntlerGeometry = new THREE.CylinderGeometry(0.018, 0.04, 0.42, 8);
  const animalAntlerTipGeometry = new THREE.CylinderGeometry(0.012, 0.027, 0.27, 8);
  const animalEarGeometry = new THREE.SphereGeometry(1, 14, 10);
  const animalTailGeometry = new THREE.SphereGeometry(1, 16, 12);
  const animalNoseGeometry = new THREE.SphereGeometry(0.075, 12, 8);
  const animalEyeGeometry = new THREE.SphereGeometry(0.035, 12, 10);
  const animalHighlightGeometry = new THREE.SphereGeometry(0.012, 8, 8);
  const animalCoatMaterials = landAnimalTypes.map(({ coat }) => new THREE.MeshStandardMaterial({
    color: coat,
    map: furTexture,
    bumpMap: furTexture,
    bumpScale: 0.018,
    roughness: 0.91,
  }));
  const animalLightMaterials = landAnimalTypes.map(({ light }) => new THREE.MeshStandardMaterial({
    color: light,
    map: furTexture,
    bumpMap: furTexture,
    bumpScale: 0.015,
    roughness: 0.88,
  }));
  const animalEarMaterials = landAnimalTypes.map(({ ear }) => new THREE.MeshStandardMaterial({
    color: ear,
    roughness: 0.9,
  }));
  const animalEyeMaterial = new THREE.MeshStandardMaterial({ color: 0x191510, roughness: 0.28 });
  const animalNoseMaterial = new THREE.MeshStandardMaterial({ color: 0x30231c, roughness: 0.42 });
  const animalHoofMaterial = new THREE.MeshStandardMaterial({ color: 0x40342c, roughness: 0.86 });
  const animalEyeHighlightMaterial = new THREE.MeshBasicMaterial({ color: 0xfff4dc });
  const animalResources: Array<THREE.BufferGeometry | THREE.Material> = [
    animalBodyGeometry,
    animalHeadGeometry,
    animalLegGeometry,
    animalHoofGeometry,
    animalAntlerGeometry,
    animalAntlerTipGeometry,
    animalEarGeometry,
    animalTailGeometry,
    animalNoseGeometry,
    animalEyeGeometry,
    animalHighlightGeometry,
    ...animalCoatMaterials,
    ...animalLightMaterials,
    ...animalEarMaterials,
    animalEyeMaterial,
    animalNoseMaterial,
    animalHoofMaterial,
    animalEyeHighlightMaterial,
  ];
  disposableResources.push(...animalResources);

  function randomAnimalPoint(zoneIndex: number) {
    let position = randomLandPoint(zoneIndex, 0.9);
    for (let attempt = 0; attempt < 28; attempt++) {
      position = randomLandPoint(zoneIndex, 0.9);
      if (landObstacles.every((obstacle) => obstacle.distanceTo(position) > 1.2)) break;
    }
    return position;
  }

  function addAnimalPart(
    root: THREE.Group,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    position: [number, number, number],
    scale: [number, number, number],
  ) {
    const part = new THREE.Mesh(geometry, material);
    part.position.set(...position);
    part.scale.set(...scale);
    part.castShadow = true;
    part.receiveShadow = true;
    root.add(part);
    return part;
  }

  for (let zoneIndex = 0; zoneIndex < landZones.length; zoneIndex++) {
    const animalType = landAnimalTypes[Math.floor(Math.random() * landAnimalTypes.length)];
    const typeIndex = landAnimalTypes.indexOf(animalType);
    const root = new THREE.Group();
    const head = new THREE.Group();
    const tail = new THREE.Group();
    const coat = animalCoatMaterials[typeIndex];
    const lightCoat = animalLightMaterials[typeIndex];
    const animalScale = animalType.scale * THREE.MathUtils.randFloat(1.05, 1.2);
    const deer = animalType.name === "deer";
    const rabbit = animalType.name === "rabbit";
    const fox = animalType.name === "fox";
    const squirrel = animalType.name === "squirrel";
    const body = addAnimalPart(
      root,
      animalBodyGeometry,
      coat,
      [0, 0.47, 0.02],
      deer ? [0.38, 0.34, 0.76] : rabbit ? [0.36, 0.31, 0.57] : [0.39, 0.34, 0.68],
    );
    if (deer) {
      addAnimalPart(root, animalBodyGeometry, coat, [0, 0.68, -0.32], [0.17, 0.34, 0.2])
        .rotation.x = -0.27;
      addAnimalPart(root, animalBodyGeometry, lightCoat, [0, 0.34, 0.17], [0.25, 0.19, 0.37]);
    } else if (fox) {
      addAnimalPart(root, animalBodyGeometry, lightCoat, [0, 0.34, -0.06], [0.27, 0.17, 0.49]);
    } else if (rabbit) {
      addAnimalPart(root, animalBodyGeometry, coat, [0, 0.4, 0.35], [0.25, 0.25, 0.29]);
      addAnimalPart(root, animalBodyGeometry, lightCoat, [0, 0.31, 0.04], [0.24, 0.16, 0.38]);
    } else {
      addAnimalPart(root, animalBodyGeometry, lightCoat, [0, 0.33, -0.02], [0.22, 0.14, 0.34]);
    }

    head.position.set(0, deer ? 0.91 : rabbit ? 0.73 : 0.76, deer ? -0.48 : -0.48);
    addAnimalPart(head, animalHeadGeometry, coat, [0, 0, 0], deer ? [0.22, 0.25, 0.25] : [0.25, 0.25, 0.27]);
    addAnimalPart(
      head,
      animalHeadGeometry,
      lightCoat,
      [0, fox ? -0.055 : -0.075, fox ? -0.235 : -0.205],
      fox ? [0.15, 0.12, 0.28] : rabbit ? [0.15, 0.12, 0.2] : [0.14, 0.11, 0.17],
    );
    addAnimalPart(head, animalNoseGeometry, animalNoseMaterial, [0, -0.035, fox ? -0.48 : -0.365], [0.78, 0.62, 0.85]);
    for (const side of [-1, 1]) {
      addAnimalPart(
        head,
        animalEyeGeometry,
        animalEyeMaterial,
        [side * 0.2, 0.075, -0.105],
        [deer ? 0.82 : 1, 0.9, 0.72],
      );
      addAnimalPart(
        head,
        animalHighlightGeometry,
        animalEyeHighlightMaterial,
        [side * 0.205 - side * 0.007, 0.087, -0.127],
        [1, 1, 1],
      );
      addAnimalPart(
        head,
        animalNoseGeometry,
        animalEyeMaterial,
        [side * 0.027, -0.025, fox ? -0.5 : -0.38],
        [0.16, 0.13, 0.18],
      );
    }

    if (rabbit) {
      for (const side of [-1, 1]) {
        addAnimalPart(
          head,
          animalEarGeometry,
          coat,
          [side * 0.12, 0.29, 0.035],
          [0.085, 0.36, 0.105],
        ).rotation.z = side * -0.16;
        addAnimalPart(
          head,
          animalEarGeometry,
          animalEarMaterials[typeIndex],
          [side * 0.12, 0.3, -0.015],
          [0.045, 0.27, 0.065],
        ).rotation.z = side * -0.16;
      }
    } else if (deer) {
      for (const side of [-1, 1]) {
        addAnimalPart(
          head,
          animalEarGeometry,
          lightCoat,
          [side * 0.24, 0.07, 0.035],
          [0.19, 0.065, 0.085],
        ).rotation.z = side * 0.35;
        const antler = new THREE.Group();
        antler.position.set(side * 0.12, 0.2, 0.005);
        antler.rotation.z = -side * 0.24;
        addAnimalPart(antler, animalAntlerGeometry, animalEarMaterials[typeIndex], [side * 0.035, 0.19, 0], [1, 1, 1]);
        for (let tine = 0; tine < 2; tine++) {
          const branch = addAnimalPart(
            antler,
            animalAntlerTipGeometry,
            animalEarMaterials[typeIndex],
            [side * (0.1 + tine * 0.025), 0.26 + tine * 0.12, 0],
            [1, 1, 1],
          );
          branch.rotation.z = -side * 0.62;
        }
        head.add(antler);
      }
    } else if (fox) {
      for (const side of [-1, 1]) {
        addAnimalPart(head, animalEarGeometry, coat, [side * 0.15, 0.24, 0.035], [0.11, 0.19, 0.105])
          .rotation.z = side * -0.2;
        addAnimalPart(head, animalEarGeometry, animalEarMaterials[typeIndex], [side * 0.15, 0.25, 0.01], [0.055, 0.12, 0.065])
          .rotation.z = side * -0.2;
      }
    } else {
      addAnimalPart(head, animalEarGeometry, coat, [-0.17, 0.19, 0.02], [0.09, 0.1, 0.08]);
      addAnimalPart(head, animalEarGeometry, coat, [0.17, 0.19, 0.02], [0.09, 0.1, 0.08]);
    }

    root.add(head);
    tail.position.set(0, squirrel ? 0.53 : 0.48, 0.62);
    if (fox) {
      addAnimalPart(tail, animalTailGeometry, coat, [0, 0.02, 0.12], [0.22, 0.23, 0.43]);
      addAnimalPart(tail, animalTailGeometry, lightCoat, [0, -0.015, 0.41], [0.16, 0.17, 0.21]);
      tail.rotation.x = -0.28;
    } else if (squirrel) {
      addAnimalPart(tail, animalTailGeometry, coat, [0, 0.18, 0.02], [0.21, 0.38, 0.2]);
      addAnimalPart(tail, animalTailGeometry, lightCoat, [0, 0.4, 0.015], [0.15, 0.17, 0.16]);
      tail.rotation.x = -0.35;
    } else if (rabbit) {
      addAnimalPart(tail, animalTailGeometry, lightCoat, [0, 0.015, 0.04], [0.13, 0.13, 0.13]);
    } else {
      addAnimalPart(tail, animalTailGeometry, lightCoat, [0, 0.02, 0.02], [0.09, 0.11, 0.13]);
    }
    root.add(tail);

    const legs: THREE.Group[] = [];
    for (const side of [-1, 1]) {
      for (const along of [-1, 1]) {
        const leg = new THREE.Group();
        const legLength = deer ? 1.35 : rabbit && along > 0 ? 0.95 : 1;
        leg.position.set(side * (deer ? 0.23 : 0.24), deer ? 0.34 : 0.3, along * (deer ? 0.39 : 0.39));
        addAnimalPart(leg, animalLegGeometry, coat, [0, -0.04, 0], [deer ? 0.82 : 1, legLength, deer ? 0.82 : 1]);
        if (deer || fox) {
          addAnimalPart(
            leg,
            animalHoofGeometry,
            animalHoofMaterial,
            [0, -0.25 * legLength, 0],
            [deer ? 0.9 : 0.75, 1, deer ? 0.9 : 0.75],
          );
        } else {
          addAnimalPart(leg, animalBodyGeometry, lightCoat, [0, -0.24, -0.015], [0.09, 0.055, 0.12]);
        }
        root.add(leg);
        legs.push(leg);
      }
    }
    root.scale.setScalar(animalScale);
    const position = randomAnimalPoint(zoneIndex);
    root.position.set(position.x, landHeightAt(position.x, position.z), position.z);
    root.traverse((part) => {
      if (part instanceof THREE.Mesh) {
        part.castShadow = true;
        part.receiveShadow = true;
      }
    });
    if (showLandAnimals) scene.add(root);
    landAnimalAgents.push({
      root,
      head,
      tail,
      species: animalType.name,
      zoneIndex,
      target: randomAnimalPoint(zoneIndex),
      legs,
      phase: Math.random() * Math.PI * 2,
      speed: THREE.MathUtils.randFloat(0.3, 0.55),
      currentSpeed: 0,
      gaitPhase: Math.random() * Math.PI * 2,
      pause: Math.random() * 2,
    });
    body.castShadow = true;
  }

  const sphereGeometry = new THREE.SphereGeometry(1.3, 48, 32);
  const sphereMaterial = new THREE.MeshStandardMaterial({
    color: 0xe9eff0,
    roughness: 0.24,
    metalness: 0.04,
  });
  const sphere = new THREE.Mesh(sphereGeometry, sphereMaterial);
  // The draggable sphere was a toy; it stays defined (physics code references it) but is never shown.
  const sphereEnabled = false;
  sphere.position.set(0, -100, 0);
  sphere.castShadow = true;
  if (sphereEnabled) scene.add(sphere);
  disposableResources.push(sphereGeometry, sphereMaterial);
  const sphereRadius = 1.3;

  const duck = new THREE.Group();
  const duckBodyMaterial = new THREE.MeshStandardMaterial({ color: 0x89877b, roughness: 0.82 });
  const duckBreastMaterial = new THREE.MeshStandardMaterial({ color: 0x75402d, roughness: 0.78 });
  const duckWingMaterial = new THREE.MeshStandardMaterial({ color: 0x5d625f, roughness: 0.84 });
  const duckSpeculumMaterial = new THREE.MeshStandardMaterial({ color: 0x174c64, roughness: 0.52, metalness: 0.12 });
  const duckGreenMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x08734e,
    roughness: 0.28,
    metalness: 0.08,
    iridescence: 0.42,
    iridescenceIOR: 1.3,
    iridescenceThicknessRange: [110, 380],
  });
  const duckCollarMaterial = new THREE.MeshStandardMaterial({ color: 0xe7e2ce, roughness: 0.62 });
  const duckBillMaterial = new THREE.MeshStandardMaterial({ color: 0xe29a31, roughness: 0.48 });
  const duckFeetMaterial = new THREE.MeshStandardMaterial({ color: 0xc7682d, roughness: 0.58 });
  const duckEyeMaterial = new THREE.MeshStandardMaterial({ color: 0x101514, roughness: 0.24 });
  const duckGeometries: THREE.BufferGeometry[] = [];
  const duckHead = new THREE.Group();
  const duckWings: THREE.Mesh[] = [];
  const duckFeet: THREE.Mesh[] = [];
  duck.add(duckHead);

  function addDuckPart(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    position: [number, number, number],
    scale: [number, number, number],
    parent: THREE.Group = duck,
  ) {
    const part = new THREE.Mesh(geometry, material);
    part.position.set(...position);
    part.scale.set(...scale);
    parent.add(part);
    duckGeometries.push(geometry);
  }

  addDuckPart(new THREE.SphereGeometry(0.5, 40, 28), duckBodyMaterial, [0, 0, 0.12], [0.68, 0.57, 1.12]);
  addDuckPart(new THREE.SphereGeometry(0.43, 32, 24), duckBreastMaterial, [0, -0.015, -0.5], [0.64, 0.53, 0.59]);
  duckHead.position.set(0, 0.39, -0.57);
  addDuckPart(new THREE.SphereGeometry(0.28, 28, 18), duckGreenMaterial, [0, 0, 0], [0.43, 0.74, 0.43], duckHead);

  const collarGeometry = new THREE.TorusGeometry(0.285, 0.043, 10, 36);
  collarGeometry.rotateX(Math.PI / 2);
  addDuckPart(collarGeometry, duckCollarMaterial, [0, 0.31, -0.57], [1, 1, 1]);

  addDuckPart(new THREE.SphereGeometry(0.3, 36, 24), duckGreenMaterial, [0, 0.39, -0.16], [0.43, 0.43, 0.45], duckHead);
  addDuckPart(new THREE.SphereGeometry(0.18, 24, 16), duckBillMaterial, [0, 0.29, -0.47], [0.78, 0.27, 1.12], duckHead);
  addDuckPart(new THREE.SphereGeometry(0.32, 20, 14), duckWingMaterial, [-0.43, 0.13, 0.19], [0.32, 0.43, 0.77]);
  addDuckPart(new THREE.SphereGeometry(0.32, 20, 14), duckWingMaterial, [0.43, 0.13, 0.19], [0.32, 0.43, 0.77]);
  const leftWing = duck.children[duck.children.length - 2] as THREE.Mesh;
  const rightWing = duck.children[duck.children.length - 1] as THREE.Mesh;
  duckWings.push(leftWing, rightWing);
  addDuckPart(new THREE.SphereGeometry(0.18, 20, 14), duckSpeculumMaterial, [-0.57, 0.17, 0.2], [0.11, 0.23, 0.4]);
  addDuckPart(new THREE.SphereGeometry(0.18, 20, 14), duckSpeculumMaterial, [0.57, 0.17, 0.2], [0.11, 0.23, 0.4]);
  addDuckPart(new THREE.SphereGeometry(0.18, 20, 14), duckCollarMaterial, [-0.59, 0.17, -0.07], [0.075, 0.24, 0.045]);
  addDuckPart(new THREE.SphereGeometry(0.18, 20, 14), duckCollarMaterial, [0.59, 0.17, -0.07], [0.075, 0.24, 0.045]);
  addDuckPart(new THREE.SphereGeometry(0.15, 20, 14), duckBodyMaterial, [0, 0.24, 1.05], [0.3, 0.33, 0.48]);

  addDuckPart(new THREE.SphereGeometry(0.035, 14, 10), duckEyeMaterial, [-0.285, 0.47, -0.31], [1, 1, 0.8], duckHead);
  addDuckPart(new THREE.SphereGeometry(0.035, 14, 10), duckEyeMaterial, [0.285, 0.47, -0.31], [1, 1, 0.8], duckHead);

  const footGeometry = new THREE.SphereGeometry(0.22, 18, 12);
  const leftFoot = new THREE.Mesh(footGeometry, duckFeetMaterial);
  leftFoot.position.set(-0.25, -0.34, 0.35);
  leftFoot.scale.set(0.55, 0.12, 1.1);
  duck.add(leftFoot);
  duckFeet.push(leftFoot);
  const rightFoot = new THREE.Mesh(footGeometry, duckFeetMaterial);
  rightFoot.position.set(0.25, -0.34, 0.35);
  rightFoot.scale.set(0.55, 0.12, 1.1);
  duck.add(rightFoot);
  duckFeet.push(rightFoot);
  duckGeometries.push(footGeometry);
  duck.position.set(3.1, 0, -4.4);
  duck.traverse((part) => {
    if (part instanceof THREE.Mesh) part.castShadow = true;
  });
  scene.add(duck);
  disposableResources.push(
    ...duckGeometries,
    duckBodyMaterial,
    duckBreastMaterial,
    duckWingMaterial,
    duckSpeculumMaterial,
    duckGreenMaterial,
    duckCollarMaterial,
    duckBillMaterial,
    duckFeetMaterial,
    duckEyeMaterial,
  );
  let duckWakeTimer = 0;
  let duckVelocityX = 0;
  let duckVelocityZ = 0;
  type DuckBehavior = "cruise" | "dabble" | "rest";
  let duckBehavior: DuckBehavior = "cruise";
  let duckBehaviorTimer = 3.5;
  let duckTargetX = 1.7;
  let duckTargetZ = -2.6;
  let duckHeadDip = 0;

  const sailboat = new THREE.Group();
  const hullShape = new THREE.Shape();
  hullShape.moveTo(0, -0.94);
  hullShape.lineTo(0.3, -0.58);
  hullShape.lineTo(0.4, 0.44);
  hullShape.lineTo(0.23, 0.82);
  hullShape.lineTo(0, 0.91);
  hullShape.lineTo(-0.23, 0.82);
  hullShape.lineTo(-0.4, 0.44);
  hullShape.lineTo(-0.3, -0.58);
  hullShape.closePath();
  const hullGeometry = new THREE.ExtrudeGeometry(hullShape, {
    depth: 0.12,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: 0.035,
    bevelThickness: 0.035,
  });
  hullGeometry.rotateX(Math.PI / 2);
  const hullMaterial = new THREE.MeshStandardMaterial({
    color: 0x8b432c,
    roughness: 0.54,
    metalness: 0.04,
  });
  const deckMaterial = new THREE.MeshStandardMaterial({
    color: 0xd8c6a1,
    roughness: 0.84,
  });
  const hull = new THREE.Mesh(hullGeometry, hullMaterial);
  hull.position.y = 0.16;
  sailboat.add(hull);

  const deckGeometry = new THREE.ExtrudeGeometry(hullShape, {
    depth: 0.025,
    bevelEnabled: true,
    bevelSegments: 1,
    steps: 1,
    bevelSize: 0.018,
    bevelThickness: 0.018,
  });
  deckGeometry.rotateX(Math.PI / 2);
  const deck = new THREE.Mesh(deckGeometry, deckMaterial);
  deck.position.y = 0.24;
  sailboat.add(deck);

  const trimGeometry = new THREE.BoxGeometry(0.035, 0.025, 1.5);
  const trimMaterial = new THREE.MeshStandardMaterial({ color: 0xe6c487, roughness: 0.58 });
  const hullTrim = new THREE.Mesh(trimGeometry, trimMaterial);
  hullTrim.position.set(0, 0.17, 0.02);
  sailboat.add(hullTrim);

  const cockpitMaterial = new THREE.MeshStandardMaterial({
    color: 0x382e28,
    roughness: 0.9,
  });
  const cockpitGeometry = new THREE.CylinderGeometry(0.19, 0.16, 0.035, 20);
  const cockpit = new THREE.Mesh(cockpitGeometry, cockpitMaterial);
  cockpit.scale.z = 1.5;
  cockpit.position.set(0, 0.265, 0.38);
  sailboat.add(cockpit);

  const cabinMaterial = new THREE.MeshStandardMaterial({
    color: 0xe2d9c2,
    roughness: 0.75,
  });
  const cabinGeometry = new THREE.BoxGeometry(0.38, 0.22, 0.42);
  const cabin = new THREE.Mesh(cabinGeometry, cabinMaterial);
  cabin.position.set(0, 0.34, 0.06);
  sailboat.add(cabin);
  const windowMaterial = new THREE.MeshStandardMaterial({
    color: 0x557c83,
    roughness: 0.32,
    metalness: 0.08,
  });
  const cabinWindowGeometry = new THREE.BoxGeometry(0.018, 0.095, 0.22);
  for (const side of [-1, 1]) {
    const windowMesh = new THREE.Mesh(cabinWindowGeometry, windowMaterial);
    windowMesh.position.set(side * 0.195, 0.37, 0.06);
    sailboat.add(windowMesh);
  }

  const mastGeometry = new THREE.CylinderGeometry(0.022, 0.032, 1.63, 10);
  const mastMaterial = new THREE.MeshStandardMaterial({ color: 0xd4c09a, roughness: 0.72 });
  const mast = new THREE.Mesh(mastGeometry, mastMaterial);
  mast.position.set(0, 0.98, 0.04);
  sailboat.add(mast);

  const sailGeometry = new THREE.BufferGeometry();
  const sailPositions: number[] = [];
  const sailIndices: number[] = [];
  const sailRows = 10;
  const sailColumns = 6;
  for (let row = 0; row <= sailRows; row++) {
    const heightFraction = row / sailRows;
    for (let column = 0; column <= sailColumns; column++) {
      const widthFraction = column / sailColumns;
      const sailWidth = 0.72 * (1 - heightFraction);
      sailPositions.push(
        sailWidth * widthFraction,
        0.22 + heightFraction * 1.52,
        0.025 + Math.sin(widthFraction * Math.PI) * 0.12 * (1 - heightFraction * 0.35),
      );
    }
  }
  for (let row = 0; row < sailRows; row++) {
    for (let column = 0; column < sailColumns; column++) {
      const a = row * (sailColumns + 1) + column;
      const b = a + 1;
      const c = a + sailColumns + 1;
      const d = c + 1;
      sailIndices.push(a, c, b, b, c, d);
    }
  }
  sailGeometry.setAttribute("position", new THREE.Float32BufferAttribute(sailPositions, 3));
  sailGeometry.setIndex(sailIndices);
  sailGeometry.computeVertexNormals();
  const sailMaterial = new THREE.MeshStandardMaterial({
    color: 0xf3e7c4,
    roughness: 0.86,
    emissive: 0x463d2a,
    emissiveIntensity: 0.16,
    side: THREE.DoubleSide,
  });
  const sail = new THREE.Mesh(sailGeometry, sailMaterial);
  sailboat.add(sail);

  const boomGeometry = new THREE.CylinderGeometry(0.018, 0.018, 0.78, 8);
  boomGeometry.rotateZ(Math.PI / 2);
  const boom = new THREE.Mesh(boomGeometry, mastMaterial);
  boom.position.set(0.36, 0.24, 0.06);
  sailboat.add(boom);

  const jibGeometry = new THREE.BufferGeometry();
  jibGeometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute([
      0, 0.23, -0.12,
      0, 1.7, 0.03,
      0.035, 0.23, -0.8,
      0, 0.23, -0.12,
      0, 1.7, 0.03,
      -0.035, 0.23, -0.8,
    ], 3),
  );
  jibGeometry.computeVertexNormals();
  const jibMaterial = new THREE.MeshStandardMaterial({
    color: 0xd6e0e0,
    roughness: 0.9,
    side: THREE.DoubleSide,
  });
  const jib = new THREE.Mesh(jibGeometry, jibMaterial);
  sailboat.add(jib);

  const rudderGroup = new THREE.Group();
  rudderGroup.position.set(0, 0.13, 0.82);
  const rudderGeometry = new THREE.BoxGeometry(0.055, 0.34, 0.22);
  const rudder = new THREE.Mesh(rudderGeometry, hullMaterial);
  rudder.position.y = -0.13;
  rudderGroup.add(rudder);
  const tillerGeometry = new THREE.BoxGeometry(0.035, 0.025, 0.4);
  const tiller = new THREE.Mesh(tillerGeometry, mastMaterial);
  tiller.position.set(0, 0.12, 0.15);
  rudderGroup.add(tiller);
  sailboat.add(rudderGroup);

  const riggingMaterial = new THREE.MeshStandardMaterial({
    color: 0x645d50,
    roughness: 0.8,
  });
  const riggingGeometry = new THREE.CylinderGeometry(0.006, 0.006, 1, 6);
  for (const side of [-1, 1]) {
    const stay = new THREE.Mesh(riggingGeometry, riggingMaterial);
    stay.position.set(side * 0.17, 0.97, 0.44);
    stay.rotation.x = side * 0.43;
    stay.rotation.z = side * 0.1;
    stay.scale.y = 1.34;
    sailboat.add(stay);
  }
  sailboat.position.set(1.8, 0, 2.2);
  sailboat.scale.setScalar(1.3);
  sailboat.rotation.y = -0.35;
  sailboat.traverse((part) => {
    if (part instanceof THREE.Mesh) part.castShadow = true;
  });
  scene.add(sailboat);
  disposableResources.push(
    hullGeometry,
    hullMaterial,
    deckGeometry,
    deckMaterial,
    trimGeometry,
    trimMaterial,
    cockpitGeometry,
    cockpitMaterial,
    cabinGeometry,
    cabinMaterial,
    cabinWindowGeometry,
    windowMaterial,
    mastGeometry,
    mastMaterial,
    sailGeometry,
    sailMaterial,
    boomGeometry,
    jibGeometry,
    jibMaterial,
    rudderGeometry,
    tillerGeometry,
    riggingGeometry,
    riggingMaterial,
  );

  const sailboatKeys = new Set<string>();
  const sailboatVelocity = new THREE.Vector3();
  const sailboatForward = new THREE.Vector3();
  const sailboatForwardVelocity = new THREE.Vector3();
  const sailboatLateralVelocity = new THREE.Vector3();
  let sailboatTurnRate = 0;
  const duckPlanarVelocity = new THREE.Vector3();
  const collisionNormal = new THREE.Vector3();
  const collisionOffset = new THREE.Vector3();
  let sailboatWakeTimer = 0;

  type FishArchetype = {
    name: string;
    bodyDepth: number;
    bodyLength: number;
    tailFork: number;
    dorsalHeight: number;
    finSpan: number;
  };
  type FishAgent = {
    root: THREE.Group;
    body: THREE.Mesh;
    bodyBasePositions: Float32Array;
    tail: THREE.Group;
    leftFin: THREE.Mesh;
    rightFin: THREE.Mesh;
    position: THREE.Vector3;
    velocity: THREE.Vector3;
    archetype: FishArchetype;
    phase: number;
    maxSpeed: number;
    jumping: boolean;
  };
  const fishArchetypes: FishArchetype[] = [
    { name: "trout", bodyDepth: 0.72, bodyLength: 1.15, tailFork: 0.18, dorsalHeight: 0.28, finSpan: 0.3 },
    { name: "goldfish", bodyDepth: 1.08, bodyLength: 0.86, tailFork: 0.34, dorsalHeight: 0.26, finSpan: 0.48 },
    { name: "koi", bodyDepth: 0.92, bodyLength: 1.08, tailFork: 0.16, dorsalHeight: 0.24, finSpan: 0.34 },
    { name: "salmon", bodyDepth: 0.78, bodyLength: 1.22, tailFork: 0.2, dorsalHeight: 0.28, finSpan: 0.28 },
    { name: "perch", bodyDepth: 1.02, bodyLength: 0.94, tailFork: 0.28, dorsalHeight: 0.48, finSpan: 0.34 },
    { name: "bluegill", bodyDepth: 1.18, bodyLength: 0.82, tailFork: 0.22, dorsalHeight: 0.38, finSpan: 0.4 },
    { name: "angelfish", bodyDepth: 1.48, bodyLength: 0.72, tailFork: 0.18, dorsalHeight: 0.78, finSpan: 0.52 },
    { name: "discus", bodyDepth: 1.42, bodyLength: 0.72, tailFork: 0.16, dorsalHeight: 0.34, finSpan: 0.46 },
    { name: "tuna", bodyDepth: 0.62, bodyLength: 1.32, tailFork: 0.74, dorsalHeight: 0.34, finSpan: 0.24 },
    { name: "mackerel", bodyDepth: 0.68, bodyLength: 1.18, tailFork: 0.62, dorsalHeight: 0.32, finSpan: 0.25 },
    { name: "clownfish", bodyDepth: 1.02, bodyLength: 0.74, tailFork: 0.12, dorsalHeight: 0.25, finSpan: 0.34 },
    { name: "butterflyfish", bodyDepth: 1.22, bodyLength: 0.74, tailFork: 0.18, dorsalHeight: 0.3, finSpan: 0.42 },
    { name: "tang", bodyDepth: 1.1, bodyLength: 0.82, tailFork: 0.46, dorsalHeight: 0.3, finSpan: 0.36 },
    { name: "betta", bodyDepth: 0.84, bodyLength: 0.7, tailFork: 0.88, dorsalHeight: 0.56, finSpan: 0.82 },
    { name: "guppy", bodyDepth: 0.65, bodyLength: 0.62, tailFork: 0.9, dorsalHeight: 0.22, finSpan: 0.54 },
    { name: "sardine", bodyDepth: 0.62, bodyLength: 0.96, tailFork: 0.58, dorsalHeight: 0.22, finSpan: 0.2 },
    { name: "catfish", bodyDepth: 0.76, bodyLength: 0.92, tailFork: 0.18, dorsalHeight: 0.24, finSpan: 0.34 },
    { name: "pufferfish", bodyDepth: 1.22, bodyLength: 0.74, tailFork: 0.12, dorsalHeight: 0.18, finSpan: 0.26 },
    { name: "carp", bodyDepth: 0.94, bodyLength: 1.02, tailFork: 0.22, dorsalHeight: 0.44, finSpan: 0.32 },
    { name: "bass", bodyDepth: 0.88, bodyLength: 1.05, tailFork: 0.26, dorsalHeight: 0.42, finSpan: 0.3 },
  ];
  const fishPalettes = [
    { base: 0x327a68, light: 0xa2c7a2, dark: 0x183f3b },
    { base: 0xd28a36, light: 0xf1d28a, dark: 0x693e2a },
    { base: 0x4f78a2, light: 0xa3c9d8, dark: 0x273b62 },
    { base: 0x9b514b, light: 0xe9b386, dark: 0x4a2d37 },
    { base: 0x777e47, light: 0xd0c986, dark: 0x394135 },
    { base: 0x5c9390, light: 0xb5ded0, dark: 0x294e62 },
    { base: 0xb66e3c, light: 0xf0c685, dark: 0x60343d },
    { base: 0x8c719c, light: 0xd9b7cb, dark: 0x403655 },
    { base: 0xb6a54e, light: 0xe6d890, dark: 0x4c603f },
    { base: 0x677c88, light: 0xc3ced0, dark: 0x344351 },
  ];
  const fishAgents: FishAgent[] = [];
  const fishResourceMaterials: THREE.Material[] = [];
  const fishResourceGeometries: THREE.BufferGeometry[] = [];
  const fishCount = THREE.MathUtils.randInt(7, 11);
  let fishJumpTimer = THREE.MathUtils.randFloat(20, 42);

  function makeFinGeometry(points: Array<[number, number, number]>) {
    const positions = [0, 0, 0, ...points.flat()];
    const indices: number[] = [];
    for (let index = 0; index < points.length; index++) {
      indices.push(0, index + 1, ((index + 1) % points.length) + 1);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    fishResourceGeometries.push(geometry);
    return geometry;
  }

  function createFishBody(archetype: FishArchetype, palette: (typeof fishPalettes)[number], pattern: number) {
    const rings = 20;
    const sides = 16;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const baseColor = new THREE.Color(palette.base);
    const highlightColor = new THREE.Color(palette.light);
    const shadowColor = new THREE.Color(palette.dark);

    for (let ring = 0; ring <= rings; ring++) {
      const progress = ring / rings;
      const alongBody = progress * 2 - 1;
      const fullness = Math.pow(Math.sin(progress * Math.PI), 0.72);
      const headTaper = progress > 0.82 ? 1 - ((progress - 0.82) / 0.18) * 0.48 : 1;
      const tailTaper = progress < 0.14 ? 0.18 + (progress / 0.14) * 0.82 : 1;
      const radius = Math.max(0.018, fullness * headTaper * tailTaper);

      for (let side = 0; side <= sides; side++) {
        const angle = (side / sides) * Math.PI * 2;
        const vertical = Math.sin(angle);
        const horizontal = Math.cos(angle);
        positions.push(
          horizontal * radius * 0.36,
          vertical * radius * archetype.bodyDepth * 0.29,
          -alongBody * archetype.bodyLength * 0.5,
        );

        const band = pattern === 1 && Math.sin(progress * Math.PI * 12) > 0.5;
        const spot = pattern === 2 && Math.sin(progress * Math.PI * 9 + Math.cos(angle * 3) * 2.2) > 0.82;
        const color = vertical > 0.58 || band || spot
          ? shadowColor
          : vertical < -0.62
            ? highlightColor
            : baseColor;
        colors.push(color.r, color.g, color.b);

        if (ring < rings && side < sides) {
          const current = ring * (sides + 1) + side;
          const next = current + sides + 1;
          indices.push(current, next, current + 1, next, next + 1, current + 1);
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    fishResourceGeometries.push(geometry);
    return geometry;
  }

  function createFish(archetype: FishArchetype, index: number) {
    const root = new THREE.Group();
    const tail = new THREE.Group();
    const palette = fishPalettes[THREE.MathUtils.randInt(0, fishPalettes.length - 1)];
    const pattern = THREE.MathUtils.randInt(0, 2);
    const scale = THREE.MathUtils.randFloat(1.25, 1.7);
    const bodyMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.58,
      metalness: 0.03,
      emissive: palette.base,
      emissiveIntensity: 0.06,
      side: THREE.DoubleSide,
    });
    const finMaterial = new THREE.MeshStandardMaterial({
      color: palette.base,
      roughness: 0.62,
      emissive: palette.base,
      emissiveIntensity: 0.04,
      side: THREE.DoubleSide,
    });
    const paleFinMaterial = new THREE.MeshStandardMaterial({
      color: palette.light,
      roughness: 0.58,
      side: THREE.DoubleSide,
    });
    const eyeWhiteMaterial = new THREE.MeshStandardMaterial({ color: 0xe9e5d6, roughness: 0.36 });
    const pupilMaterial = new THREE.MeshStandardMaterial({ color: 0x101719, roughness: 0.22 });
    fishResourceMaterials.push(bodyMaterial, finMaterial, paleFinMaterial, eyeWhiteMaterial, pupilMaterial);

    const body = new THREE.Mesh(createFishBody(archetype, palette, pattern), bodyMaterial);
    root.add(body);
    const bodyBasePositions = new Float32Array(body.geometry.attributes.position.array);

    const tailDepth = archetype.tailFork;
    const tailGeometry = makeFinGeometry([
      [-0.13, 0, 0],
      [-0.32, 0.18 + tailDepth * 0.24, 0.13],
      [0, 0.08 + tailDepth * 0.08, 0.06],
      [0.32, 0.18 + tailDepth * 0.24, 0.13],
      [0.13, 0, 0],
      [0.32, -0.18 - tailDepth * 0.24, 0.13],
      [0, -0.08 - tailDepth * 0.08, 0.06],
      [-0.32, -0.18 - tailDepth * 0.24, 0.13],
    ]);
    const tailFin = new THREE.Mesh(tailGeometry, finMaterial);
    tailFin.position.z = archetype.bodyLength * 0.47;
    tail.add(tailFin);
    root.add(tail);

    const dorsal = new THREE.Mesh(makeFinGeometry([
      [-0.02, 0.02, -0.34],
      [0, archetype.dorsalHeight, -0.08],
      [0, archetype.dorsalHeight * 0.84, 0.12],
      [0, archetype.dorsalHeight * 0.52, 0.33],
      [0, 0.04, 0.42],
    ]), finMaterial);
    dorsal.position.y = archetype.bodyDepth * 0.17;
    root.add(dorsal);

    const analFin = new THREE.Mesh(makeFinGeometry([
      [0, -0.02, 0.08],
      [0, -archetype.dorsalHeight * 0.48, 0.31],
      [0, -archetype.dorsalHeight * 0.3, 0.43],
      [0, -0.03, 0.48],
    ]), finMaterial);
    root.add(analFin);

    const leftFin = new THREE.Mesh(makeFinGeometry([
      [-0.02, 0, 0],
      [-archetype.finSpan, -0.04, -0.08],
      [-archetype.finSpan * 0.72, -0.13, 0.2],
      [-0.03, -0.08, 0.25],
    ]), paleFinMaterial);
    const rightFin = new THREE.Mesh(leftFin.geometry, paleFinMaterial);
    leftFin.position.set(-0.2, -0.03, -0.08);
    rightFin.position.set(0.2, -0.03, -0.08);
    rightFin.scale.x = -1;
    root.add(leftFin, rightFin);

    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 10), eyeWhiteMaterial);
      eye.position.set(side * 0.19, 0.075, -archetype.bodyLength * 0.38);
      eye.scale.set(1, 0.9, 0.72);
      root.add(eye);
      fishResourceGeometries.push(eye.geometry);
      const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.028, 10, 8), pupilMaterial);
      pupil.position.set(side * 0.22, 0.082, -archetype.bodyLength * 0.405);
      root.add(pupil);
      fishResourceGeometries.push(pupil.geometry);
    }

    root.scale.setScalar(scale);
    const position = new THREE.Vector3(
      THREE.MathUtils.randFloat(-poolWidth * 0.39, poolWidth * 0.39),
      THREE.MathUtils.randFloat(-1.35, -0.42),
      THREE.MathUtils.randFloat(poolBack + 1.2, poolFront - 1.2),
    );
    keepInsidePool(position, 0.9);
    const velocity = new THREE.Vector3(
      THREE.MathUtils.randFloatSpread(0.45),
      THREE.MathUtils.randFloatSpread(0.08),
      THREE.MathUtils.randFloatSpread(0.45),
    );
    root.position.copy(position);
    root.rotation.y = Math.atan2(velocity.x, -velocity.z);
    root.userData.fishType = archetype.name;
    root.userData.fishColor = `#${new THREE.Color(palette.base).getHexString()}`;
    scene.add(root);

    return {
      root,
      body,
      bodyBasePositions,
      tail,
      leftFin,
      rightFin,
      position,
      velocity,
      archetype,
      phase: Math.random() * Math.PI * 2 + index,
      maxSpeed: THREE.MathUtils.randFloat(0.42, 0.78),
      jumping: false,
    } satisfies FishAgent;
  }

  const shuffledArchetypes = [...fishArchetypes].sort(() => Math.random() - 0.5);
  for (let index = 0; index < fishCount; index++) {
    fishAgents.push(createFish(shuffledArchetypes[index % shuffledArchetypes.length], index));
  }
  disposableResources.push(...fishResourceGeometries, ...fishResourceMaterials);
  const fishTypeSummary = fishAgents.map((fish) => fish.root.userData.fishType).join(", ");
  let visibleTreeCount = shorelineTrees.length;
  let visibleBushCount = shorelineBushes.length;

  function updateCanvasDescription() {
    canvas.setAttribute(
      "aria-label",
      `A pond at eye level, generated for this visit: a ${poolWidth.toFixed(1)} by ${poolDepth.toFixed(1)} unit basin with reeds, lily pads, ${visibleTreeCount} trees and ${visibleBushCount} bushes, a meadow running out to a wooded horizon, a mallard, ${fishCount} fish (${fishTypeSummary}) and a small sailboat. Use the arrow keys to sail, drag to look around, or click the water to make a ripple.`,
    );
  }

  updateCanvasDescription();

  function trackModelResources(root: THREE.Object3D) {
    root.traverse((part) => {
      if (!(part instanceof THREE.Mesh)) return;
      disposableResources.push(part.geometry);
      part.castShadow = true;
      part.receiveShadow = true;
      const materials = Array.isArray(part.material) ? part.material : [part.material];
      for (const material of materials) {
        disposableResources.push(material);
        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture) disposableResources.push(value);
        }
      }
    });
  }

  function createLandscapeInstance(
    source: THREE.Object3D,
    position: THREE.Vector3,
    targetHeight: number,
    rotation: number,
    foliageType: "tree" | "bush",
  ) {
    const model = source.clone(true);
    model.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(model);
    const size = bounds.getSize(new THREE.Vector3());
    if (size.y <= 0) throw new Error("A downloaded landscape model has no measurable height.");
    const scale = targetHeight / size.y;
    const center = bounds.getCenter(new THREE.Vector3());
    const groundSink = foliageType === "tree" ? 0.045 : 0.02;
    model.scale.setScalar(scale);
    model.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);

    const instance = new THREE.Group();
    instance.add(model);
    if (foliageType === "tree") {
      addFoliageClusters(instance, THREE.MathUtils.randInt(70, 95), targetHeight, 0.13, [0.64, 0.94], 0.035, "tree");
    } else {
      addFoliageClusters(instance, THREE.MathUtils.randInt(18, 26), targetHeight, 0.38, [0.2, 0.76], 0.085, "bush");
    }
    instance.position.set(
      position.x,
      landHeightAt(position.x, position.z) - groundSink,
      position.z,
    );
    instance.rotation.y = rotation;
    return instance;
  }

  async function loadLandscapeAssets() {
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const results = await Promise.allSettled([
      new HDRLoader().loadAsync("/assets/polyhaven/hdri/autumn_field_puresky_1k.hdr"),
      loader.loadAsync("/assets/polyhaven/models/shrub_02.glb"),
      loader.loadAsync("/assets/polyhaven/models/shrub_03.glb"),
      loader.loadAsync("/assets/polyhaven/models/shrub_04.glb"),
    ] as const);
    const failures: unknown[] = [];

    const [environmentResult, ...shrubResults] = results;
    if (environmentResult.status === "fulfilled") {
      const environment = environmentResult.value;
      environment.mapping = THREE.EquirectangularReflectionMapping;
      scene.environment = environment;
      scene.background = environment;
      scene.backgroundBlurriness = 0.03;
      disposableResources.push(environment);
    } else {
      failures.push(environmentResult.reason);
    }

    const shrubModels = shrubResults.flatMap((result) => {
      if (result.status === "rejected") {
        failures.push(result.reason);
        return [];
      }
      trackModelResources(result.value.scene);
      return [result.value.scene];
    });
    if (shrubModels.length > 0) {
      for (const bush of shorelineBushes) scene.remove(bush);
      shorelineBushes.splice(0, shorelineBushes.length);
      for (let index = 0; index < bushCount; index++) {
        let position = randomLandPoint(index % landZones.length);
        for (let retry = 0; retry < 12 && Math.hypot(position.x, position.z) < bankRadius + 0.5; retry++) {
          position = randomLandPoint(Math.floor(Math.random() * landZones.length));
        }
        if (Math.hypot(position.x, position.z) < bankRadius + 0.5) continue;
        const source = shrubModels[Math.floor(Math.random() * shrubModels.length)];
        const bush = createLandscapeInstance(
          source,
          position,
          THREE.MathUtils.randFloat(0.65, 1.35),
          Math.random() * Math.PI * 2,
          "bush",
        );
        scene.add(bush);
        shorelineBushes.push(bush);
      }
      visibleBushCount = shorelineBushes.length;
    }

    visibleTreeCount = shorelineTrees.length;
    updateCanvasDescription();
    if (failures.length > 0) {
      console.error("Some CC0 landscape assets could not be loaded; generated scenery remains as a fallback.", failures);
      hint.textContent = "Some detailed landscape assets couldn't load; generated scenery is still active. " + hint.textContent;
    }
  }

  if (!lite) void loadLandscapeAssets().catch((error: unknown) => {
    console.error("The CC0 landscape assets could not be loaded; generated scenery remains active.", error);
    hint.textContent = "Detailed landscape assets couldn't load; generated scenery is still active. " + hint.textContent;
  });

  const sunDirection = new THREE.Vector3(-0.46, 0.42, -0.65).normalize();
  const waterGeometry = makeRadialGeometry(
    () => 0,
    (angle) => poolShapeFactor(angle) + 0.015,
    36,
    192,
    () => 0,
  );
  disposableResources.push(waterGeometry);
  const baseWaterPositions = new Float32Array(waterGeometry.attributes.position.array);
  const surfaceHeightSamples = new Float32Array(waterGeometry.attributes.position.count);
  let waterLevelOffset = 0;
  const water = new Water(waterGeometry, {
    textureWidth: 768,
    textureHeight: 512,
    waterNormals: normalTexture,
    sunDirection,
    sunColor: 0xffe2b4,
    waterColor: 0x14302b,
    distortionScale: 2.2,
    size: waveScale,
    clipBias: 0.002,
    alpha: 0.9,
  });
  water.material.transparent = true;
  water.material.depthWrite = false;
  water.material.uniforms.size.value = waveScale;
  const scrollingNoise = /vec4 getNoise\( vec2 uv \) \{[\s\S]*?\n\t\t\t\t\}/;
  if (!scrollingNoise.test(water.material.fragmentShader)) {
  throw new Error("The water reflection shader no longer matches the ripple texture mapping.");
  }
  water.material.fragmentShader = water.material.fragmentShader.replace(
  scrollingNoise,
  `vec4 getNoise( vec2 uv ) {
      vec2 surfaceUv = fract( uv / 103.0 );
      return texture2D( normalSampler, surfaceUv ) * 2.0;
    }`,
  );
  const waterColorUniform = "uniform vec3 waterColor;";
  const waterOutput = "gl_FragColor = vec4( outgoingLight, alpha );";
  if (!water.material.fragmentShader.includes(waterColorUniform) ||
      !water.material.fragmentShader.includes(waterOutput)) {
    throw new Error("The water shader no longer matches the shoreline fade mapping.");
  }
  water.material.fragmentShader = water.material.fragmentShader
    .replace(waterColorUniform, `${waterColorUniform}
      uniform vec2 poolHalfSize;
      uniform float poolShapePhase;
      uniform float poolShapeStrength;`)
    .replace(waterOutput, `float basinAngle = atan(worldPosition.z / poolHalfSize.y, worldPosition.x / poolHalfSize.x);
      float basinRadius = length(worldPosition.xz / poolHalfSize);
      float basinEdge = 1.0 +
        sin(basinAngle * 2.0 + poolShapePhase) * poolShapeStrength +
        sin(basinAngle * 3.0 - poolShapePhase * 0.7) * poolShapeStrength * 0.32;
      float shorelineFade = 1.0 - smoothstep(basinEdge - 0.015, basinEdge + 0.015, basinRadius);
      gl_FragColor = vec4( outgoingLight, alpha * shorelineFade );`);
  water.material.uniforms.poolHalfSize = {
    value: new THREE.Vector2(poolWidth * 0.5, poolDepth * 0.5),
  };
  water.material.uniforms.poolShapePhase = { value: poolShapePhase };
  water.material.uniforms.poolShapeStrength = { value: poolShapeStrength };
  water.position.set(0, 0, 0);
  scene.add(water);

  let frame = 0;
  let wind = options.wind ?? 0.38;
  let elapsed = 0;
  let previousFrameTime = 0;
  let animationFrame = 0;
  let rippleCount = 0;
  let rippleImpactTimeout = 0;
  const visualRipples: Array<{
    geometry: THREE.BufferGeometry;
    material: THREE.MeshBasicMaterial;
    mesh: THREE.Mesh;
    x: number;
    z: number;
    startedAt: number;
  }> = [];
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const dragPlane = new THREE.Plane();
  const cameraDirection = new THREE.Vector3();
  const dragIntersection = new THREE.Vector3();
  const dragOffset = new THREE.Vector3();
  const cameraDragStart = new THREE.Vector2();
  const cameraLastPointer = new THREE.Vector2();
  const cameraLookDirection = new THREE.Vector3();
  let cameraDragging = false;
  let cameraPointerId: number | null = null;
  let cameraDragDistance = 0;
  const previousSpherePosition = new THREE.Vector3();
  const sphereVelocity = new THREE.Vector3();
  let sphereDragging = false;
  let activePointerId: number | null = null;
  let lastDragTime = 0;
  let sphereWasInWater = true;
  let sphereWaterDistance = 0;

  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  const wrapUnit = (value: number) => ((value % 1) + 1) % 1;
  function turnToward(current: number, target: number, maxStep: number) {
    const difference = Math.atan2(Math.sin(target - current), Math.cos(target - current));
    return current + clamp(difference, -maxStep, maxStep);
  }
  const rippleRadius = 4;
  const rippleKernel: Array<{ column: number; row: number; positive: number; balancing: number }> = [];
  let positiveRippleWeight = 0;
  let balancingRippleWeight = 0;

  for (let row = -rippleRadius * 3; row <= rippleRadius * 3; row++) {
    for (let column = -rippleRadius * 3; column <= rippleRadius * 3; column++) {
      const distanceSquared = column * column + row * row;
      if (distanceSquared > rippleRadius * rippleRadius * 9) continue;

      const positive = Math.exp(-distanceSquared / (rippleRadius * rippleRadius));
      const balancing = Math.exp(-distanceSquared / (rippleRadius * rippleRadius * 9));
      rippleKernel.push({ column, row, positive, balancing });
      positiveRippleWeight += positive;
      balancingRippleWeight += balancing;
    }
  }
  const rippleBalance = positiveRippleWeight / balancingRippleWeight;

  function sampleWaveHeight(worldX: number, worldZ: number) {
    const textureX = wrapUnit(worldX / repeatDistance) * waveSize;
    const textureY = wrapUnit(worldZ / repeatDistance) * waveSize;
    const x0 = Math.floor(textureX) % waveSize;
    const y0 = Math.floor(textureY) % waveSize;
    const x1 = (x0 + 1) % waveSize;
    const y1 = (y0 + 1) % waveSize;
    const amountX = textureX - Math.floor(textureX);
    const amountY = textureY - Math.floor(textureY);
    const top = THREE.MathUtils.lerp(
      waveData[y0 * waveSize + x0],
      waveData[y0 * waveSize + x1],
      amountX,
    );
    const bottom = THREE.MathUtils.lerp(
      waveData[y1 * waveSize + x0],
      waveData[y1 * waveSize + x1],
      amountX,
    );
    const simulationHeight = THREE.MathUtils.lerp(top, bottom, amountY);
    const phase = elapsed * (0.3 + wind * 0.8);
    const u = textureX / waveSize;
    const v = textureY / waveSize;
    const windSwell =
      Math.sin((u * 3 + v * 2) * Math.PI * 2 + phase) * 0.12 +
      Math.sin((u * 5 - v * 3) * Math.PI * 2 - phase * 0.7) * 0.065;

    return (simulationHeight * 0.42 + windSwell - waterLevelOffset) * poolWaveEdgeFade(worldX, worldZ);
  }

  function setPointerFromClient(clientX: number, clientY: number) {
    const bounds = canvas.getBoundingClientRect();
    pointer.x = ((clientX - bounds.left) / bounds.width) * 2 - 1;
    pointer.y = -((clientY - bounds.top) / bounds.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
  }

  function updateCameraFromDrag(event: PointerEvent) {
    const pointerX = event.clientX;
    const pointerY = event.clientY;
    const deltaX = pointerX - cameraLastPointer.x;
    const deltaY = pointerY - cameraLastPointer.y;
    cameraDragDistance += Math.hypot(deltaX, deltaY);
    cameraLastPointer.set(pointerX, pointerY);

    cameraSpherical.theta -= deltaX * 0.006;
    cameraSpherical.phi = clamp(cameraSpherical.phi - deltaY * 0.006, 0.55, 1.42);
    camera.position.copy(cameraTarget).add(cameraLookDirection.setFromSpherical(cameraSpherical));
    camera.lookAt(cameraTarget);
  }

  function disturbWaterAt(worldX: number, worldZ: number, strength: number) {
    addRipple(
      wrapUnit(worldX / repeatDistance) * waveSize,
      wrapUnit(worldZ / repeatDistance) * waveSize,
      strength,
      false,
    );
  }

  function moveSphereWithPointer(event: PointerEvent) {
    setPointerFromClient(event.clientX, event.clientY);
    if (!raycaster.ray.intersectPlane(dragPlane, dragIntersection)) return;

    const nextPosition = dragIntersection.add(dragOffset);
    nextPosition.x = clamp(nextPosition.x, -poolWidth / 2 + sphereRadius, poolWidth / 2 - sphereRadius);
    nextPosition.y = clamp(
      nextPosition.y,
      poolFloorHeight(nextPosition.x, nextPosition.z) + sphereRadius,
      poolTop + sphereRadius * 3,
    );
    nextPosition.z = clamp(nextPosition.z, poolBack + sphereRadius, poolFront - sphereRadius);
    keepInsidePool(nextPosition, sphereRadius * 0.6);
    nextPosition.y = Math.max(
      nextPosition.y,
      poolFloorHeight(nextPosition.x, nextPosition.z) + sphereRadius,
    );
    const movement = nextPosition.clone().sub(sphere.position);
    const distance = movement.length();
    const deltaTime = Math.max((event.timeStamp - lastDragTime) / 1000, 0.001);

    sphereVelocity.lerp(movement.multiplyScalar(1 / deltaTime), 0.45);
    if (sphereVelocity.length() > 12) sphereVelocity.setLength(12);
    previousSpherePosition.copy(sphere.position);
    sphere.position.copy(nextPosition);
    lastDragTime = event.timeStamp;

    interactWithWater(distance, sphere.position.y < sampleWaveHeight(sphere.position.x, sphere.position.z) + sphereRadius);
  }

  function interactWithWater(distance: number, inWater: boolean) {
    if (inWater) {
      sphereWaterDistance += distance;
      while (sphereWaterDistance >= 0.38) {
        const speed = sphereVelocity.length();
        const speedXZ = Math.hypot(sphereVelocity.x, sphereVelocity.z);
        const trailX = sphere.position.x - (sphereVelocity.x / Math.max(speedXZ, 0.001)) * sphereRadius * 0.72;
        const trailZ = sphere.position.z - (sphereVelocity.z / Math.max(speedXZ, 0.001)) * sphereRadius * 0.72;
        disturbWaterAt(trailX, trailZ, clamp(speed * 0.03, 0.07, 0.32));
        sphereWaterDistance -= 0.38;
      }

      if (!sphereWasInWater) {
        const impactStrength = clamp(Math.abs(sphereVelocity.y) * 0.13, 0.16, 1.1);
        rippleAtWorld(sphere.position.x, sphere.position.z, impactStrength, false);
      }
    } else {
      sphereWaterDistance = 0;
    }

    sphereWasInWater = inWater;
  }

  function updateFloatingSphere(delta: number) {
    if (sphereDragging) return;

    const waterHeight = sampleWaveHeight(sphere.position.x, sphere.position.z);
    const submergedDepth = clamp(waterHeight + sphereRadius - sphere.position.y, 0, sphereRadius * 2);
    const submergedFraction = submergedDepth * submergedDepth * (3 * sphereRadius - submergedDepth) /
      (4 * sphereRadius * sphereRadius * sphereRadius);
    sphereVelocity.y += (-9.8 + submergedFraction * 28) * delta;
    sphereVelocity.y *= Math.exp(
      -(0.3 + submergedFraction * (7.5 + Math.abs(sphereVelocity.y) * 1.1)) * delta,
    );
    const horizontalDrag = Math.exp(-(1.4 + submergedFraction * 3.2) * delta);
    sphereVelocity.x *= horizontalDrag;
    sphereVelocity.z *= horizontalDrag;

    const nextX = sphere.position.x + sphereVelocity.x * delta;
    const nextY = sphere.position.y + sphereVelocity.y * delta;
    const nextZ = sphere.position.z + sphereVelocity.z * delta;
    const minX = -poolWidth / 2 + sphereRadius;
    const maxX = poolWidth / 2 - sphereRadius;
    const minZ = poolBack + sphereRadius;
    const maxZ = poolFront - sphereRadius;

    sphere.position.x = clamp(nextX, minX, maxX);
    sphere.position.y = Math.max(
      nextY,
      poolFloorHeight(sphere.position.x, sphere.position.z) + sphereRadius,
    );
    sphere.position.z = clamp(nextZ, minZ, maxZ);
    keepInsidePool(sphere.position, sphereRadius * 0.6);
    sphere.position.y = Math.max(
      sphere.position.y,
      poolFloorHeight(sphere.position.x, sphere.position.z) + sphereRadius,
    );
    if (nextX < minX || nextX > maxX) sphereVelocity.x *= -0.32;
    if (nextZ < minZ || nextZ > maxZ) sphereVelocity.z *= -0.32;
    if (sphere.position.y <= poolFloorHeight(sphere.position.x, sphere.position.z) + sphereRadius && sphereVelocity.y < 0) {
      sphereVelocity.y = 0;
    }

    const currentWaterHeight = sampleWaveHeight(sphere.position.x, sphere.position.z);
    const inWater = sphere.position.y < currentWaterHeight + sphereRadius;
    interactWithWater(sphere.position.distanceTo(previousSpherePosition), inWater);
    previousSpherePosition.copy(sphere.position);

    sphere.rotation.x += (sphereVelocity.z / sphereRadius) * delta;
    sphere.rotation.z -= (sphereVelocity.x / sphereRadius) * delta;
  }

  function chooseDuckBehavior() {
    const choice = Math.random();
    duckBehavior = choice < 0.26 ? "dabble" : choice < 0.43 ? "rest" : "cruise";
    duckBehaviorTimer = duckBehavior === "dabble"
      ? 2.2 + Math.random() * 2.4
      : duckBehavior === "rest"
        ? 1.2 + Math.random() * 2.1
        : 4.5 + Math.random() * 6;

    if (duckBehavior === "cruise") {
      duckTargetX = THREE.MathUtils.randFloat(-poolWidth * 0.34, poolWidth * 0.34);
      duckTargetZ = THREE.MathUtils.randFloat(poolBack + 2.1, poolFront - 2.1);
    }
  }

  function updateDuck(delta: number) {
    const previousX = duck.position.x;
    const previousZ = duck.position.z;
    duckBehaviorTimer -= delta;
    if (duckBehaviorTimer <= 0) chooseDuckBehavior();

    let desiredX = 0;
    let desiredZ = 0;
    if (duckBehavior === "cruise") {
      let avoidX = 0;
      let avoidZ = 0;
      const sphereDistanceX = duck.position.x - sphere.position.x;
      const sphereDistanceZ = duck.position.z - sphere.position.z;
      const sphereDistance = Math.hypot(sphereDistanceX, sphereDistanceZ);
      const avoidDistance = sphereEnabled ? sphereRadius + 1.2 : 0;
      if (sphereDistance < avoidDistance && sphereDistance > 0.001) {
        const avoidance = (avoidDistance - sphereDistance) / avoidDistance;
        avoidX = (sphereDistanceX / sphereDistance) * avoidance;
        avoidZ = (sphereDistanceZ / sphereDistance) * avoidance;
      }

      const targetX = clamp(duckTargetX + avoidX * 2.5, -poolWidth * 0.38, poolWidth * 0.38);
      const targetZ = clamp(duckTargetZ + avoidZ * 2.5, poolBack + 1.7, poolFront - 1.7);
      const directionX = targetX - duck.position.x;
      const directionZ = targetZ - duck.position.z;
      const distance = Math.hypot(directionX, directionZ);
      const cruiseSpeed = Math.min(0.68, distance * 0.3);
      if (distance < 0.65) {
        duckBehaviorTimer = 0;
      } else {
        desiredX = (directionX / distance) * cruiseSpeed;
        desiredZ = (directionZ / distance) * cruiseSpeed;
      }
    } else if (duckBehavior === "dabble") {
      desiredX = duckVelocityX * 0.24;
      desiredZ = duckVelocityZ * 0.24;
    }

    const currentSpeed = Math.hypot(duckVelocityX, duckVelocityZ);
    if (duckBehavior === "cruise" && currentSpeed > 0.05) {
      const avoidanceSpeed = Math.min(0.34, currentSpeed * 0.7);
      const avoidX = duck.position.x - sphere.position.x;
      const avoidZ = duck.position.z - sphere.position.z;
      const avoidDistance = Math.hypot(avoidX, avoidZ);
      if (sphereEnabled && avoidDistance < sphereRadius + 1.2 && avoidDistance > 0.001) {
        desiredX += (avoidX / avoidDistance) * avoidanceSpeed;
        desiredZ += (avoidZ / avoidDistance) * avoidanceSpeed;
      }
    }

    const desiredSpeed = Math.hypot(desiredX, desiredZ);
    const speedLimit = duckBehavior === "cruise" ? 0.72 : 0.22;
    const targetSpeed = Math.min(desiredSpeed, speedLimit);
    if (desiredSpeed > 0.025) {
      duck.rotation.y = turnToward(duck.rotation.y, Math.atan2(desiredX, -desiredZ), 1.15 * delta);
    }
    const velocity = THREE.MathUtils.damp(currentSpeed, targetSpeed, duckBehavior === "cruise" ? 0.85 : 0.55, delta);
    duckVelocityX = Math.sin(duck.rotation.y) * velocity;
    duckVelocityZ = -Math.cos(duck.rotation.y) * velocity;

    duck.position.x += duckVelocityX * delta;
    duck.position.z += duckVelocityZ * delta;
    keepInsidePool(duck.position, 0.7);
    const minX = -poolWidth / 2 + 1.2;
    const maxX = poolWidth / 2 - 1.2;
    const minZ = poolBack + 1.2;
    const maxZ = poolFront - 1.2;
    if (duck.position.x < minX || duck.position.x > maxX) {
      duck.position.x = clamp(duck.position.x, minX, maxX);
      duckVelocityX = 0;
      duckBehaviorTimer = 0;
    }
    if (duck.position.z < minZ || duck.position.z > maxZ) {
      duck.position.z = clamp(duck.position.z, minZ, maxZ);
      duckVelocityZ = 0;
      duckBehaviorTimer = 0;
    }
    duckHeadDip = THREE.MathUtils.damp(duckHeadDip, duckBehavior === "dabble" ? 1 : 0, 1.7, delta);
    duck.position.y = sampleWaveHeight(duck.position.x, duck.position.z) + 0.035 +
      Math.sin(elapsed * 1.7 + duck.position.x) * 0.022 +
      Math.sin(elapsed * 3.8 + duck.position.z) * 0.008;
    duck.rotation.x = Math.sin(elapsed * 1.5 + duck.position.z) * 0.016;
    duck.rotation.z = THREE.MathUtils.clamp(-duckVelocityX * 0.055, -0.035, 0.035) +
      Math.sin(elapsed * 1.1 + duck.position.x) * 0.012;
    duckHead.position.y = 0.39 - duckHeadDip * 0.32;
    duckHead.rotation.x = -duckHeadDip * 0.85 + Math.sin(elapsed * 1.2) * 0.025;
    duckHead.rotation.z = Math.sin(elapsed * 0.65 + duck.position.x) * 0.028;
    duckWings[0].rotation.z = Math.sin(elapsed * 1.7) * 0.012;
    duckWings[1].rotation.z = -Math.sin(elapsed * 1.7) * 0.012;
    const paddle = Math.sin(elapsed * (duckBehavior === "cruise" ? 5.4 : 2.7)) *
      Math.min(velocity / 0.28, duckBehavior === "dabble" ? 0.45 : 1);
    duckFeet[0].rotation.y = paddle * 0.48;
    duckFeet[1].rotation.y = -paddle * 0.48;

    const distance = Math.hypot(duck.position.x - previousX, duck.position.z - previousZ);
    duckWakeTimer += delta;
    if (duckWakeTimer >= 0.7 && distance > 0.001) {
      const wakeX = duck.position.x + Math.sin(duck.rotation.y) * 0.72;
      const wakeZ = duck.position.z + Math.cos(duck.rotation.y) * 0.72;
      disturbWaterAt(wakeX, wakeZ, clamp(distance * 0.18, 0.035, 0.08));
      duckWakeTimer = 0;
    }
  }

  function updateSailboat(delta: number) {
    const throttle = Number(sailboatKeys.has("ArrowUp")) - Number(sailboatKeys.has("ArrowDown"));
    const steering = Number(sailboatKeys.has("ArrowRight")) - Number(sailboatKeys.has("ArrowLeft"));
    const windPower = 0.3 + wind * 0.7;
    sailboatForward.set(Math.sin(sailboat.rotation.y), 0, -Math.cos(sailboat.rotation.y));
    const forwardSpeed = sailboatVelocity.dot(sailboatForward);
    const steeringAuthority = 0.08 + Math.min(Math.abs(forwardSpeed) / 2, 1) * 1.1;
    const targetTurnRate = steering * steeringAuthority * Math.sign(forwardSpeed || 1);
    sailboatTurnRate = THREE.MathUtils.damp(sailboatTurnRate, targetTurnRate, 4.5, delta);
    sailboat.rotation.y += sailboatTurnRate * delta;
    rudderGroup.rotation.y = -steering * 0.42;

    sailboatForward.set(Math.sin(sailboat.rotation.y), 0, -Math.cos(sailboat.rotation.y));
    sailboatVelocity.addScaledVector(sailboatForward, throttle * 2.2 * windPower * delta);
    sailboatForwardVelocity.copy(sailboatForward).multiplyScalar(sailboatVelocity.dot(sailboatForward));
    sailboatLateralVelocity.copy(sailboatVelocity).sub(sailboatForwardVelocity);
    sailboatVelocity.addScaledVector(sailboatLateralVelocity, -Math.min(delta * 4.5, 1));
    sailboatVelocity.multiplyScalar(Math.exp(-0.34 * delta));

    const currentForwardSpeed = sailboatVelocity.dot(sailboatForward);
    const forwardLimit = 1.15 + wind * 1.9;
    if (currentForwardSpeed > forwardLimit) {
      sailboatVelocity.addScaledVector(sailboatForward, forwardLimit - currentForwardSpeed);
    } else if (currentForwardSpeed < -1.05) {
      sailboatVelocity.addScaledVector(sailboatForward, -1.05 - currentForwardSpeed);
    }

    const nextX = sailboat.position.x + sailboatVelocity.x * delta;
    const nextZ = sailboat.position.z + sailboatVelocity.z * delta;
    const minX = -poolWidth / 2 + 1.1;
    const maxX = poolWidth / 2 - 1.1;
    const minZ = poolBack + 1.1;
    const maxZ = poolFront - 1.1;
    sailboat.position.x = clamp(nextX, minX, maxX);
    sailboat.position.z = clamp(nextZ, minZ, maxZ);
    keepInsidePool(sailboat.position, 0.8);
    if (sailboat.position.x !== nextX) {
      sailboatVelocity.x = 0;
      sailboatVelocity.z *= 0.45;
    }
    if (sailboat.position.z !== nextZ) {
      sailboatVelocity.z = 0;
      sailboatVelocity.x *= 0.45;
    }

    sailboat.position.y = sampleWaveHeight(sailboat.position.x, sailboat.position.z) +
      Math.sin(elapsed * 1.9 + sailboat.position.z) * 0.024;
    sailboat.rotation.x = Math.sin(elapsed * 1.3 + sailboat.position.x) * 0.012;
    sailboat.rotation.z = -sailboatTurnRate * Math.min(Math.abs(forwardSpeed), 1.5) * 0.025 +
      Math.sin(elapsed * 1.1 + sailboat.position.z) * 0.012;

    sailboatWakeTimer += delta;
    const speed = sailboatVelocity.length();
    if (sailboatWakeTimer >= 0.38 && speed > 0.16) {
      const wakeX = sailboat.position.x - sailboatVelocity.x / speed * 0.82;
      const wakeZ = sailboat.position.z - sailboatVelocity.z / speed * 0.82;
      disturbWaterAt(wakeX, wakeZ, clamp(speed * 0.09, 0.04, 0.19));
      sailboatWakeTimer = 0;
    }
  }

  function updateShoreline(delta: number) {
    for (let index = 0; index < shorelineTrees.length; index++) {
      const gust = Math.sin(elapsed * 0.72 + index * 1.7);
      shorelineTrees[index].rotation.z = gust * (0.003 + wind * 0.075);
      shorelineTrees[index].rotation.x = Math.sin(elapsed * 0.54 + index * 2.3) * wind * 0.018;
    }
    for (let index = 0; index < shorelineBushes.length; index++) {
      const gust = Math.sin(elapsed * 1.15 + index * 2.1);
      shorelineBushes[index].rotation.z = gust * (0.006 + wind * 0.12);
      shorelineBushes[index].rotation.x = Math.sin(elapsed * 0.9 + index * 1.4) * wind * 0.035;
    }
    for (let index = 0; index < shorelineGrass.length; index++) {
      shorelineGrass[index].rotation.z =
        Math.sin(elapsed * 2.4 + index * 2.1) * (0.025 + wind * 0.065);
    }

    for (const animal of landAnimalAgents) {
      const { root, head, tail, legs, target, phase, speed } = animal;
      const dx = target.x - root.position.x;
      const dz = target.z - root.position.z;
      const distance = Math.hypot(dx, dz);

      if (distance < 0.2) {
        animal.target.copy(randomAnimalPoint(animal.zoneIndex));
        animal.pause = THREE.MathUtils.randFloat(1.1, 3.8);
      }

      if (animal.pause > 0) {
        animal.pause = Math.max(0, animal.pause - delta);
        animal.currentSpeed = THREE.MathUtils.damp(animal.currentSpeed, 0, 2.2, delta);
        root.position.y = landHeightAt(root.position.x, root.position.z);
        root.rotation.x = Math.sin(elapsed * 1.5 + phase) * 0.01;
        head.rotation.x = Math.sin(elapsed * 1.3 + phase) * 0.025;
        tail.rotation.y = Math.sin(elapsed * 1.8 + phase) * (animal.species === "squirrel" ? 0.15 : 0.07);
        for (const leg of legs) {
          leg.rotation.x = THREE.MathUtils.damp(leg.rotation.x, 0, 5, delta);
        }
        continue;
      }

      const desiredHeading = Math.atan2(-dx, -dz);
      const headingDifference = Math.atan2(
        Math.sin(desiredHeading - root.rotation.y),
        Math.cos(desiredHeading - root.rotation.y),
      );
      root.rotation.y = turnToward(root.rotation.y, desiredHeading, 1.8 * delta);
      const turnFactor = clamp(1 - Math.abs(headingDifference) / Math.PI * 0.55, 0.4, 1);
      const distanceFactor = clamp(distance / 0.65, 0.25, 1);
      animal.currentSpeed = THREE.MathUtils.damp(
        animal.currentSpeed,
        speed * turnFactor * distanceFactor,
        1.6,
        delta,
      );
      const step = Math.min(animal.currentSpeed * delta, distance);
      if (distance > 0.001) {
        root.position.x -= Math.sin(root.rotation.y) * step;
        root.position.z -= Math.cos(root.rotation.y) * step;
      }
      animal.gaitPhase += delta * (7 + animal.currentSpeed * 8);
      const stride = Math.sin(animal.gaitPhase) * clamp(animal.currentSpeed / speed, 0, 1);
      root.position.y = landHeightAt(root.position.x, root.position.z) +
        Math.abs(Math.sin(animal.gaitPhase * 2)) * Math.min(animal.currentSpeed * 0.035, 0.018);
      root.rotation.x = Math.sin(animal.gaitPhase * 2) * Math.min(animal.currentSpeed * 0.025, 0.012);
      head.rotation.x = Math.sin(animal.gaitPhase * 2 + phase) * 0.035;
      tail.rotation.y = Math.sin(animal.gaitPhase + phase) * (animal.species === "squirrel" ? 0.2 : 0.1);
      const gait = stride * Math.min(speed * 1.1, 0.5);
      legs[0].rotation.x = gait;
      legs[1].rotation.x = -gait;
      legs[2].rotation.x = -gait;
      legs[3].rotation.x = gait;
    }
  }

  function resolveWaterCollision(
    firstPosition: THREE.Vector3,
    firstVelocity: THREE.Vector3,
    firstRadius: number,
    firstMass: number,
    secondPosition: THREE.Vector3,
    secondVelocity: THREE.Vector3,
    secondRadius: number,
    secondMass: number,
    restitution: number,
  ) {
    collisionOffset.set(secondPosition.x - firstPosition.x, 0, secondPosition.z - firstPosition.z);
    const distance = collisionOffset.length();
    const overlap = firstRadius + secondRadius - distance;
    if (overlap <= 0) return 0;

    if (distance > 0.0001) {
      collisionNormal.copy(collisionOffset).multiplyScalar(1 / distance);
    } else {
      collisionNormal.set(1, 0, 0);
    }

    const firstInverseMass = 1 / firstMass;
    const secondInverseMass = 1 / secondMass;
    const inverseMassSum = firstInverseMass + secondInverseMass;
    firstPosition.addScaledVector(collisionNormal, -overlap * firstInverseMass / inverseMassSum);
    secondPosition.addScaledVector(collisionNormal, overlap * secondInverseMass / inverseMassSum);

    const closingSpeed =
      (secondVelocity.x - firstVelocity.x) * collisionNormal.x +
      (secondVelocity.z - firstVelocity.z) * collisionNormal.z;
    if (closingSpeed >= 0) return 0;

    const impulse = -(1 + restitution) * closingSpeed / inverseMassSum;
    firstVelocity.addScaledVector(collisionNormal, -impulse * firstInverseMass);
    secondVelocity.addScaledVector(collisionNormal, impulse * secondInverseMass);
    return impulse;
  }

  function sphereRadiusAtHeight(colliderHeight: number) {
    const verticalDistance = Math.abs(sphere.position.y - colliderHeight);
    if (verticalDistance >= sphereRadius) return 0;
    return Math.sqrt(sphereRadius * sphereRadius - verticalDistance * verticalDistance);
  }

  function updateWaterCollisions() {
    duckPlanarVelocity.set(duckVelocityX, 0, duckVelocityZ);
    const boatDuckImpulse = resolveWaterCollision(
      sailboat.position,
      sailboatVelocity,
      0.78,
      1.5,
      duck.position,
      duckPlanarVelocity,
      0.5,
      0.55,
      0.14,
    );
    let collisionImpulse = boatDuckImpulse;
    let impactX = (sailboat.position.x + duck.position.x) * 0.5;
    let impactZ = (sailboat.position.z + duck.position.z) * 0.5;

    let boatBallImpulse = 0;
    let duckBallImpulse = 0;
    if (sphereEnabled && !sphereDragging) {
      const boatBallRadius = sphereRadiusAtHeight(sailboat.position.y + 0.34);
      if (boatBallRadius > 0) {
        boatBallImpulse = resolveWaterCollision(
          sailboat.position,
          sailboatVelocity,
          0.78,
          1.5,
          sphere.position,
          sphereVelocity,
          boatBallRadius,
          3.2,
          0.2,
        );
      }

      if (boatBallImpulse > collisionImpulse) {
        collisionImpulse = boatBallImpulse;
        impactX = (sailboat.position.x + sphere.position.x) * 0.5;
        impactZ = (sailboat.position.z + sphere.position.z) * 0.5;
      }

      const duckBallRadius = sphereRadiusAtHeight(duck.position.y + 0.12);
      if (duckBallRadius > 0) {
        duckBallImpulse = resolveWaterCollision(
          duck.position,
          duckPlanarVelocity,
          0.5,
          0.55,
          sphere.position,
          sphereVelocity,
          duckBallRadius,
          3.2,
          0.12,
        );
      }

      if (duckBallImpulse > collisionImpulse) {
        collisionImpulse = duckBallImpulse;
        impactX = (duck.position.x + sphere.position.x) * 0.5;
        impactZ = (duck.position.z + sphere.position.z) * 0.5;
      }

      sphere.position.x = clamp(sphere.position.x, -poolWidth / 2 + sphereRadius, poolWidth / 2 - sphereRadius);
      sphere.position.z = clamp(sphere.position.z, poolBack + sphereRadius, poolFront - sphereRadius);
    }

    sailboat.position.x = clamp(sailboat.position.x, -poolWidth / 2 + 1.1, poolWidth / 2 - 1.1);
    sailboat.position.z = clamp(sailboat.position.z, poolBack + 1.1, poolFront - 1.1);
    duck.position.x = clamp(duck.position.x, -poolWidth * 0.36, poolWidth * 0.36);
    duck.position.z = clamp(duck.position.z, poolBack + 1.5, poolFront - 1.5);
    keepInsidePool(sailboat.position, 0.8);
    keepInsidePool(duck.position, 0.7);
    if (sphereEnabled) keepInsidePool(sphere.position, sphereRadius * 0.6);
    duckVelocityX = duckPlanarVelocity.x;
    duckVelocityZ = duckPlanarVelocity.z;

    if (collisionImpulse > 0.18) {
      disturbWaterAt(impactX, impactZ, clamp(collisionImpulse * 0.12, 0.08, 0.48));
    }
  }

  const fishDesired = new THREE.Vector3();
  const fishSeparation = new THREE.Vector3();
  const fishAlignment = new THREE.Vector3();
  const fishCohesion = new THREE.Vector3();
  const fishOffset = new THREE.Vector3();
  const fishAvoidance = new THREE.Vector3();

  function updateFish(delta: number) {
    fishJumpTimer -= delta;
    if (fishJumpTimer <= 0 && !fishAgents.some((fish) => fish.jumping)) {
      const candidates = fishAgents.filter((fish) => fish.position.y > -2.1);
      if (candidates.length > 0) {
        const fish = candidates[Math.floor(Math.random() * candidates.length)];
        const waterHeight = sampleWaveHeight(fish.position.x, fish.position.z);
        fish.position.y = Math.min(fish.position.y, waterHeight - 0.08);
        fish.velocity.y = Math.sqrt(2 * 9.8 * (waterHeight + THREE.MathUtils.randFloat(0.4, 0.8) - fish.position.y));
        fish.jumping = true;
        fishJumpTimer = THREE.MathUtils.randFloat(24, 48);
      } else {
        fishJumpTimer = 5;
      }
    }

    for (let index = 0; index < fishAgents.length; index++) {
      const fish = fishAgents[index];
      const { position, velocity, maxSpeed, phase } = fish;
      let horizontalSpeed = Math.hypot(velocity.x, velocity.z);
      if (fish.jumping) {
        velocity.y -= 9.8 * delta;
        position.addScaledVector(velocity, delta);
        position.x = clamp(position.x, -poolWidth / 2 + 0.85, poolWidth / 2 - 0.85);
        position.z = clamp(position.z, poolBack + 0.85, poolFront - 0.85);
        keepInsidePool(position, 0.55);
        const waterHeight = sampleWaveHeight(position.x, position.z);
        if (velocity.y < 0 && position.y <= waterHeight) {
          position.y = waterHeight - 0.18;
          velocity.y = 0;
          fish.jumping = false;
          rippleAtWorld(position.x, position.z, THREE.MathUtils.randFloat(0.38, 0.66), false);
        }
        fish.root.position.copy(position);
        horizontalSpeed = Math.hypot(velocity.x, velocity.z);
        fish.root.rotation.x = Math.atan2(velocity.y, Math.max(horizontalSpeed, 0.01));
      } else {
      fishDesired.set(
        Math.sin(elapsed * 0.23 + phase) * 0.55 + Math.cos(elapsed * 0.11 + phase) * 0.28,
        Math.sin(elapsed * 0.19 + phase * 1.7) * 0.12,
        Math.cos(elapsed * 0.2 + phase) * 0.55 + Math.sin(elapsed * 0.13 + phase * 0.8) * 0.28,
      );
      fishSeparation.set(0, 0, 0);
      fishAlignment.set(0, 0, 0);
      fishCohesion.set(0, 0, 0);
      let schoolmates = 0;

      for (let otherIndex = 0; otherIndex < fishAgents.length; otherIndex++) {
        if (otherIndex === index) continue;
        const other = fishAgents[otherIndex];
        fishOffset.subVectors(position, other.position);
        const distance = fishOffset.length();
        if (distance < 1.35 && distance > 0.001) {
          fishSeparation.addScaledVector(fishOffset, (1.35 - distance) / (1.35 * distance));
        }
        if (distance < 4.2) {
          fishAlignment.add(other.velocity);
          fishCohesion.add(other.position);
          schoolmates++;
        }
      }

      if (schoolmates > 0) {
        fishAlignment.multiplyScalar(1 / schoolmates);
        fishCohesion.multiplyScalar(1 / schoolmates).sub(position);
        fishDesired.addScaledVector(fishAlignment, 0.55);
        fishDesired.addScaledVector(fishCohesion, 0.16);
      }
      fishDesired.addScaledVector(fishSeparation, 1.2);

      for (const obstacle of sphereEnabled ? [sphere.position, duck.position] : [duck.position]) {
        fishAvoidance.subVectors(position, obstacle);
        const distance = fishAvoidance.length();
        const safeDistance = obstacle === sphere.position ? sphereRadius + 0.9 : 1.25;
        if (distance < safeDistance && distance > 0.001) {
          fishDesired.addScaledVector(fishAvoidance, (safeDistance - distance) * 0.9 / distance);
        }
      }

      const minX = -poolWidth / 2 + 0.85;
      const maxX = poolWidth / 2 - 0.85;
      const minY = -2.55;
      const maxY = -0.48;
      const minZ = poolBack + 0.85;
      const maxZ = poolFront - 0.85;
      if (position.x < minX + 1.6) fishDesired.x += (minX + 1.6 - position.x) * 0.55;
      if (position.x > maxX - 1.6) fishDesired.x -= (position.x - (maxX - 1.6)) * 0.55;
      if (position.y < minY + 0.55) fishDesired.y += (minY + 0.55 - position.y) * 0.7;
      if (position.y > maxY - 0.55) fishDesired.y -= (position.y - (maxY - 0.55)) * 0.7;
      if (position.z < minZ + 1.6) fishDesired.z += (minZ + 1.6 - position.z) * 0.55;
      if (position.z > maxZ - 1.6) fishDesired.z -= (position.z - (maxZ - 1.6)) * 0.55;
      if (fishDesired.lengthSq() > 0.001) fishDesired.setLength(maxSpeed);

      const desiredHorizontalSpeed = Math.hypot(fishDesired.x, fishDesired.z);
      if (desiredHorizontalSpeed > 0.001) {
        fish.root.rotation.y = turnToward(
          fish.root.rotation.y,
          Math.atan2(fishDesired.x, -fishDesired.z),
          1.15 * delta,
        );
      }
      const swimSpeed = THREE.MathUtils.damp(
        Math.hypot(velocity.x, velocity.z),
        maxSpeed,
        0.75,
        delta,
      );
      velocity.x = Math.sin(fish.root.rotation.y) * swimSpeed;
      velocity.z = -Math.cos(fish.root.rotation.y) * swimSpeed;
      velocity.y = THREE.MathUtils.damp(velocity.y, clamp(fishDesired.y * 0.14, -0.12, 0.12), 0.75, delta);

      position.addScaledVector(velocity, delta);
      position.x = clamp(position.x, minX, maxX);
      position.y = clamp(position.y, minY, maxY);
      position.z = clamp(position.z, minZ, maxZ);
      keepInsidePool(position, 0.55);
      fish.root.position.copy(position);

      horizontalSpeed = Math.hypot(velocity.x, velocity.z);
      fish.root.rotation.x = THREE.MathUtils.damp(
        fish.root.rotation.x,
        Math.atan2(velocity.y, Math.max(horizontalSpeed, 0.01)),
        1.8,
        delta,
      );
      fish.root.rotation.z = Math.sin(elapsed * 2.4 + phase) * 0.025 +
        THREE.MathUtils.clamp(-velocity.x * 0.08, -0.06, 0.06);
      }

      const swimFactor = Math.min(horizontalSpeed / maxSpeed, 1);
      const stroke = Math.sin(elapsed * (7.5 + maxSpeed * 2) + phase) * (0.12 + swimFactor * 0.42);
      const bodyPositions = fish.body.geometry.attributes.position;
      const bodyLength = fish.archetype.bodyLength;
      const bodyFlex = swimFactor * 0.07;
      for (let vertex = 0; vertex < bodyPositions.count; vertex++) {
        const baseIndex = vertex * 3;
        const z = fish.bodyBasePositions[baseIndex + 2];
        const tailWeight = Math.max(0, z / bodyLength + 0.5) ** 2;
        const wave = Math.sin(elapsed * 7.5 + phase - z * 4) - Math.sin(elapsed * 7.5 + phase);
        bodyPositions.setX(vertex, fish.bodyBasePositions[baseIndex] + wave * bodyFlex * tailWeight);
      }
      bodyPositions.needsUpdate = true;
      fish.body.geometry.computeVertexNormals();
      fish.tail.position.x = stroke * 0.12;
      fish.tail.rotation.y = stroke;
      fish.leftFin.rotation.z = Math.sin(elapsed * 5.4 + phase) * 0.16;
      fish.rightFin.rotation.z = -Math.sin(elapsed * 5.4 + phase) * 0.16;
      fish.leftFin.rotation.x = Math.cos(elapsed * 5.4 + phase) * 0.1;
      fish.rightFin.rotation.x = Math.cos(elapsed * 5.4 + phase + Math.PI) * 0.1;
    }
  }

  function updateWaterSurface() {
    const positions = waterGeometry.attributes.position;
    let heightSum = 0;

    for (let index = 0; index < positions.count; index++) {
      const worldX = baseWaterPositions[index * 3];
      const worldZ = baseWaterPositions[index * 3 + 2] + water.position.z;
      const height = sampleWaveHeight(worldX, worldZ);
      surfaceHeightSamples[index] = height;
      heightSum += height;
    }

    const meanHeight = heightSum / positions.count;
    waterLevelOffset += meanHeight;
    for (let index = 0; index < positions.count; index++) {
      positions.setY(index, surfaceHeightSamples[index] - meanHeight);
    }

    positions.needsUpdate = true;
    waterGeometry.computeVertexNormals();
  }

  function resize() {
    const bounds = stage.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;

    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(bounds.width, bounds.height, false);
    camera.aspect = bounds.width / bounds.height;
    camera.updateProjectionMatrix();
  }

  function addRipple(x: number, y: number, strength: number, announce = true) {
    for (const sample of rippleKernel) {
      const wrappedX = (Math.round(x + sample.column) + waveSize) % waveSize;
      const wrappedY = (Math.round(y + sample.row) + waveSize) % waveSize;
      const index = wrappedY * waveSize + wrappedX;
      waveData[index] += strength * (sample.positive - rippleBalance * sample.balancing);
    }

    if (announce) {
      rippleCount++;
      hint.textContent = `Ripple ${rippleCount} added — tap again or change the wind`;
    }
  }

  function addRippleRing(x: number, z: number) {
    const geometry = new THREE.RingGeometry(0.84, 1, 80);
    const material = new THREE.MeshBasicMaterial({
      color: 0xbaf8ff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.renderOrder = 3;
    scene.add(mesh);
    visualRipples.push({ geometry, material, mesh, x, z, startedAt: elapsed });

    while (visualRipples.length > 24) {
      const oldest = visualRipples.shift();
      if (!oldest) continue;
      scene.remove(oldest.mesh);
      oldest.geometry.dispose();
      oldest.material.dispose();
    }

    disposableResources.push(geometry, material);
  }

  function rippleAtWorld(x: number, z: number, strength: number, announce = true, impactPosition?: { x: number; y: number }) {
    const textureX = Math.floor(wrapUnit(x / repeatDistance) * waveSize);
    const textureY = Math.floor(wrapUnit(z / repeatDistance) * waveSize);
    addRipple(textureX, textureY, strength, announce);
    addRippleRing(x, z);
    if (announce && impactPosition) showRippleImpact(impactPosition.x, impactPosition.y);
  }

  function showRippleImpact(clientX: number, clientY: number) {
    const stageBounds = stage.getBoundingClientRect();

    rippleImpact.style.left = `${clientX - stageBounds.left}px`;
    rippleImpact.style.top = `${clientY - stageBounds.top}px`;
    rippleImpact.classList.remove("active");
    void rippleImpact.offsetWidth;
    rippleImpact.classList.add("active");
    window.clearTimeout(rippleImpactTimeout);
    rippleImpactTimeout = window.setTimeout(() => rippleImpact.classList.remove("active"), 1400);
  }

  function updateRippleRings() {
    for (let index = visualRipples.length - 1; index >= 0; index--) {
      const ripple = visualRipples[index];
      const age = elapsed - ripple.startedAt;
      const lifetime = 1.8;
      if (age >= lifetime) {
        scene.remove(ripple.mesh);
        ripple.geometry.dispose();
        ripple.material.dispose();
        visualRipples.splice(index, 1);
        continue;
      }

      const progress = age / lifetime;
      const radius = 0.24 + progress * 2.7;
      ripple.mesh.position.set(ripple.x, sampleWaveHeight(ripple.x, ripple.z) + 0.13, ripple.z);
      ripple.mesh.scale.setScalar(radius);
      ripple.material.opacity = 0.85 * (1 - progress) ** 1.4;
    }
  }

  function updateWaves() {
    const damping = 0.016 + wind * 0.012;

    for (let y = 0; y < waveSize; y++) {
      const above = ((y - 1 + waveSize) % waveSize) * waveSize;
      const below = ((y + 1) % waveSize) * waveSize;
      const row = y * waveSize;

      for (let x = 0; x < waveSize; x++) {
        const left = row + (x - 1 + waveSize) % waveSize;
        const right = row + (x + 1) % waveSize;
        const index = row + x;
        const current = waveData[index];
        const laplacian =
          waveData[left] +
          waveData[right] +
          waveData[above + x] +
          waveData[below + x] -
          4 * current;

        nextWaveData[index] =
          2 * current -
          previousWaveData[index] +
          0.22 * laplacian -
          damping * (current - previousWaveData[index]);
      }
    }

    const oldPrevious = previousWaveData;
    previousWaveData.set(waveData);
    waveData.set(nextWaveData);
    nextWaveData.set(oldPrevious);

    // Keep the periodic wave field at its baseline so impulses cannot add water volume.
    let currentMean = 0;
    let previousMean = 0;
    for (let index = 0; index < waveData.length; index++) {
      currentMean += waveData[index];
      previousMean += previousWaveData[index];
    }
    currentMean /= waveData.length;
    previousMean /= previousWaveData.length;
    for (let index = 0; index < waveData.length; index++) {
      waveData[index] -= currentMean;
      previousWaveData[index] -= previousMean;
    }
  }

  function updateNormalTexture() {
    const phase = elapsed * (0.3 + wind * 0.8);
    const surfaceHeight = (x: number, y: number) => {
      const sampleX = (x + waveSize) % waveSize;
      const sampleY = (y + waveSize) % waveSize;
      const u = sampleX / waveSize;
      const v = sampleY / waveSize;
      const index = sampleY * waveSize + sampleX;

      return waveData[index] * 0.42 +
        Math.sin((u * 3 + v * 2) * Math.PI * 2 + phase) * 0.12 +
        Math.sin((u * 5 - v * 3) * Math.PI * 2 - phase * 0.7) * 0.065;
    };

    for (let y = 0; y < waveSize; y++) {
      const row = y * waveSize;
      const above = ((y - 1 + waveSize) % waveSize) * waveSize;
      const below = ((y + 1) % waveSize) * waveSize;

      for (let x = 0; x < waveSize; x++) {
        const left = (x - 1 + waveSize) % waveSize;
        const right = (x + 1) % waveSize;
        const index = row + x;
        const slopeX = (surfaceHeight(right, y) - surfaceHeight(left, y)) * 1.15;
        const slopeZ = (surfaceHeight(x, y + 1) - surfaceHeight(x, y - 1)) * 1.15;
        const normalX = clamp(-slopeX, -0.95, 0.95);
        const normalZ = clamp(-slopeZ, -0.95, 0.95);
        const normalY = Math.sqrt(Math.max(0.01, 1 - normalX * normalX - normalZ * normalZ));
        const pixel = index * 4;

        normalPixels[pixel] = Math.round((normalX * 0.5 + 0.5) * 255);
        normalPixels[pixel + 1] = Math.round((normalZ * 0.5 + 0.5) * 255);
        normalPixels[pixel + 2] = Math.round((normalY * 0.5 + 0.5) * 255);
        normalPixels[pixel + 3] = 255;
      }
    }

    normalTexture.needsUpdate = true;
  }

  function makeWindRipple() {
    if (wind > 0 && frame % 15 === 0) {
      addRipple(
        Math.random() * waveSize,
        waveSize * (0.18 + Math.random() * 0.64),
        wind * 0.18,
        false,
      );
    }
  }

  function animate(now: number) {
    const delta = previousFrameTime === 0 ? 0 : Math.min((now - previousFrameTime) / 1000, 0.05);
    previousFrameTime = now;
    elapsed += delta;
    frame++;
    makeWindRipple();
    updateWaves();
    updateWaterSurface();
    updateShoreline(delta);
    meadow.update(elapsed, wind);
    updateSailboat(delta);
    if (sphereEnabled) updateFloatingSphere(delta);
    updateDuck(delta);
    updateWaterCollisions();
    updateFish(delta);
    updateNormalTexture();
    updateRippleRings();
    water.material.uniforms.time.value += delta * (0.2 + wind * 0.8);
    if (autoOrbit && !cameraDragging && !sphereDragging) {
      cameraSpherical.theta += delta * 0.035;
      camera.position.copy(cameraTarget).add(cameraLookDirection.setFromSpherical(cameraSpherical));
      camera.lookAt(cameraTarget);
    }
    renderer.render(scene, camera);
    if (running) animationFrame = window.requestAnimationFrame(animate);
  }

  function dropAt(clientX: number, clientY: number, strength: number) {
    setPointerFromClient(clientX, clientY);
    const intersection = raycaster.intersectObject(water, false)[0];
    if (!intersection) return;

    rippleAtWorld(intersection.point.x, intersection.point.z, strength, true, { x: clientX, y: clientY });
  }

  function handleSailboatKeyDown(event: KeyboardEvent) {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.code)) return;
    if (event.target instanceof HTMLElement &&
        event.target.closest("input, textarea, select, button, [contenteditable='true']")) return;

    event.preventDefault();
    sailboatKeys.add(event.code);
  }

  function handleSailboatKeyUp(event: KeyboardEvent) {
    sailboatKeys.delete(event.code);
  }

  function clearSailboatKeys() {
    sailboatKeys.clear();
  }

  keyTarget.addEventListener("keydown", handleSailboatKeyDown as EventListener);
  keyTarget.addEventListener("keyup", handleSailboatKeyUp as EventListener);
  keyTarget.addEventListener("blur", clearSailboatKeys);

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    setPointerFromClient(event.clientX, event.clientY);

    const sphereHit = sphereEnabled ? raycaster.intersectObject(sphere, false)[0] : undefined;
    if (sphereHit) {
      camera.getWorldDirection(cameraDirection);
      dragPlane.setFromNormalAndCoplanarPoint(cameraDirection, sphereHit.point);
      if (raycaster.ray.intersectPlane(dragPlane, dragIntersection)) {
        sphereDragging = true;
        activePointerId = event.pointerId;
        dragOffset.copy(sphere.position).sub(dragIntersection);
        sphereVelocity.set(0, 0, 0);
        previousSpherePosition.copy(sphere.position);
        lastDragTime = event.timeStamp;
        canvas.setPointerCapture(event.pointerId);
        canvas.style.cursor = "grabbing";
        return;
      }
    }

    cameraDragging = true;
    cameraPointerId = event.pointerId;
    cameraDragStart.set(event.clientX, event.clientY);
    cameraLastPointer.copy(cameraDragStart);
    cameraDragDistance = 0;
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = "grabbing";
  });

  canvas.addEventListener("pointermove", (event) => {
    if (sphereDragging && event.pointerId === activePointerId) {
      moveSphereWithPointer(event);
      return;
    }
    if (cameraDragging && event.pointerId === cameraPointerId) {
      updateCameraFromDrag(event);
      return;
    }

    setPointerFromClient(event.clientX, event.clientY);
    canvas.style.cursor = "grab";
  });

  function releaseSphere(event: PointerEvent) {
    if (!sphereDragging || event.pointerId !== activePointerId) return;

    sphereDragging = false;
    activePointerId = null;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    canvas.style.cursor = "grab";
    sphereVelocity.y = Math.min(sphereVelocity.y, 1.2);
    if (sphereVelocity.length() > 6) sphereVelocity.setLength(6);
    previousSpherePosition.copy(sphere.position);
  }

  canvas.addEventListener("pointerup", releaseSphere);
  canvas.addEventListener("pointercancel", releaseSphere);

  function releaseCamera(event: PointerEvent, allowClickRipple: boolean) {
    if (!cameraDragging || event.pointerId !== cameraPointerId) return;

    cameraDragging = false;
    cameraPointerId = null;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    canvas.style.cursor = "grab";
    if (allowClickRipple && cameraDragDistance < 6) {
      dropAt(cameraDragStart.x, cameraDragStart.y, 1.65);
    }
  }

  canvas.addEventListener("pointerup", (event) => releaseCamera(event, true));
  canvas.addEventListener("pointercancel", (event) => releaseCamera(event, false));

  function dropRandomStone() {
    const bounds = canvas.getBoundingClientRect();
    dropAt(bounds.left + bounds.width * (0.3 + Math.random() * 0.4), bounds.top + bounds.height * (0.3 + Math.random() * 0.4), 1.8);
  }

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(stage);
  resize();
  rippleAtWorld(0, (poolBack + poolFront) / 2, 0.65, false);
  let running = false;
  function start() {
    if (running) return;
    running = true;
    previousFrameTime = 0;
    animationFrame = window.requestAnimationFrame(animate);
  }
  function stop() {
    running = false;
    window.cancelAnimationFrame(animationFrame);
  }
  // Only spend GPU time while the scene is actually on screen.
  const visibilityObserver = new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) start();
    else stop();
  });
  visibilityObserver.observe(stage);

  function dispose() {
    stop();
    window.clearTimeout(rippleImpactTimeout);
    keyTarget.removeEventListener("keydown", handleSailboatKeyDown as EventListener);
    keyTarget.removeEventListener("keyup", handleSailboatKeyUp as EventListener);
    keyTarget.removeEventListener("blur", clearSailboatKeys);
    visibilityObserver.disconnect();
    resizeObserver.disconnect();
    normalTexture.dispose();
    for (const resource of disposableResources) resource.dispose();
    water.material.dispose();
    renderer.dispose();
  }

  return {
    dispose,
    dropStone: dropRandomStone,
    setWind(value: number) {
      wind = clamp(value, 0, 1);
    },
  };
}
