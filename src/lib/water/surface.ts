// Physically based pond surface.
//
// The opaque scene is rendered once into an HDR target with depth. The water is then drawn on
// top of a copy of that image and decides, per pixel, what a real interface would show:
//
// - Fresnel: exact dielectric reflectance for air→water (n = 1.333), so the pond is a near
//   mirror at grazing angles and almost transparent straight down (2% reflectance).
// - Reflection: a planar mirror render, perturbed by the surface normal.
// - Refraction: the scene behind the surface, offset by the normal and seen through
//   Beer–Lambert absorption over the true underwater path length (from the depth buffer and
//   Snell's law), plus in-scattered light from suspended matter. Shallows show the silt bed;
//   the middle goes dark olive.
// - Sun: GGX specular glints, which turn into a glitter path when the surface is rough.
// - Normals: dispersive ripples (ripples.ts), drifting wind ripples whose strength wanders
//   in gusts (cat's paws), and a faint swell.

import * as THREE from "three";
import type { RippleField } from "./ripples";
import { UNIT_METRES } from "./ripples";

const GRAVITY_UNITS = 9.81 / UNIT_METRES;

export interface PondSurfaceOptions {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  geometry: THREE.BufferGeometry;
  /** 0–1 per vertex: how freely the surface may move (0 at the shore). */
  edgeFade: Float32Array;
  ripples: RippleField;
  sunDirection: THREE.Vector3;
  sunColor: THREE.Color;
  /** Beer–Lambert absorption per world unit (RGB). */
  absorption?: [number, number, number];
  /** In-scattered radiance from suspended matter (linear RGB). */
  scatter?: [number, number, number];
  lite: boolean;
}

export interface PondSurface {
  mesh: THREE.Mesh;
  heightAt(x: number, z: number): number;
  update(elapsed: number, wind: number): void;
  render(): void;
  setSize(width: number, height: number, pixelRatio: number): void;
  dispose(): void;
}

// Three gentle swell components: wavelength (units), direction offset from the wind (rad), share.
const SWELL = [
  { wavelength: 1.9, angle: 0, share: 0.5, phase: 0.3 },
  { wavelength: 1.25, angle: 0.55, share: 0.3, phase: 2.1 },
  { wavelength: 0.8, angle: -0.4, share: 0.2, phase: 4.4 },
].map((wave) => {
  const k = (2 * Math.PI) / wave.wavelength;
  return { ...wave, k, omega: Math.sqrt(GRAVITY_UNITS * k) };
});

function createDetailTexture() {
  // Tileable slope map of wind ripples: a sum of plane waves with integer wavevectors (so it
  // wraps), spread around the wind direction (+x) with a cos² distribution. Stored as slopes.
  const size = 256;
  const waves: Array<{ kx: number; kz: number; amplitude: number; phase: number }> = [];
  for (let i = 0; i < 220; i++) {
    // Log-uniform in wavenumber so no single long wave dominates the pattern.
    const magnitude = 4 * Math.pow(40 / 4, Math.random());
    const angle = THREE.MathUtils.randFloatSpread(Math.PI * 0.9);
    const kx = Math.round(Math.cos(angle) * magnitude);
    const kz = Math.round(Math.sin(angle) * magnitude);
    if (kx === 0 && kz === 0) continue;
    const k = Math.hypot(kx, kz);
    // Slope spectrum falls off gently; directional spreading cos².
    const amplitude = (0.35 + 0.65 * Math.cos(angle) ** 2) * k ** -0.6 * THREE.MathUtils.randFloat(0.5, 1);
    waves.push({ kx, kz, amplitude, phase: Math.random() * Math.PI * 2 });
  }
  const slopes = new Float32Array(size * size * 2);
  let maxSlope = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sx = 0;
      let sz = 0;
      for (const wave of waves) {
        const theta = ((wave.kx * x + wave.kz * y) / size) * Math.PI * 2 + wave.phase;
        const c = Math.cos(theta) * wave.amplitude;
        sx += c * wave.kx;
        sz += c * wave.kz;
      }
      const index = (y * size + x) * 2;
      slopes[index] = sx;
      slopes[index + 1] = sz;
      maxSlope = Math.max(maxSlope, Math.abs(sx), Math.abs(sz));
    }
  }
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = Math.round((slopes[i * 2] / maxSlope) * 127.5 + 127.5);
    data[i * 4 + 1] = Math.round((slopes[i * 2 + 1] / maxSlope) * 127.5 + 127.5);
    data[i * 4 + 2] = 128;
    data[i * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function createPondSurface(options: PondSurfaceOptions): PondSurface {
  const { renderer, scene, camera, geometry, ripples, lite } = options;
  const isWebGL2 = renderer.capabilities.isWebGL2 !== false;

  geometry.setAttribute("aEdge", new THREE.Float32BufferAttribute(options.edgeFade, 1));

  // ---------- Render targets ----------
  const sceneTarget = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    samples: isWebGL2 ? (lite ? 2 : 4) : 0,
    depthTexture: new THREE.DepthTexture(1, 1),
  });
  const reflectionTarget = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    samples: 0,
  });
  const reflectionScale = lite ? 0.4 : 0.5;

  const detailTexture = createDetailTexture();

  // ---------- Mirror camera (planar reflection about y = 0) ----------
  const mirrorCamera = new THREE.PerspectiveCamera();
  const mirrorMatrix = new THREE.Matrix4();
  const planeNormal = new THREE.Vector3(0, 1, 0);
  const planePoint = new THREE.Vector3(0, 0, 0);
  const cameraWorldPosition = new THREE.Vector3();
  const rotationMatrix = new THREE.Matrix4();
  const lookAtPosition = new THREE.Vector3();
  const view = new THREE.Vector3();
  const target = new THREE.Vector3();
  const reflectorPlane = new THREE.Plane();
  const clipPlane = new THREE.Vector4();
  const q = new THREE.Vector4();

  function updateMirrorCamera() {
    cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld);
    view.subVectors(planePoint, cameraWorldPosition);
    if (view.dot(planeNormal) > 0) return false;
    view.reflect(planeNormal).negate().add(planePoint);
    rotationMatrix.extractRotation(camera.matrixWorld);
    lookAtPosition.set(0, 0, -1).applyMatrix4(rotationMatrix).add(cameraWorldPosition);
    target.subVectors(planePoint, lookAtPosition).reflect(planeNormal).negate().add(planePoint);
    mirrorCamera.position.copy(view);
    mirrorCamera.up.set(0, 1, 0).applyMatrix4(rotationMatrix).reflect(planeNormal);
    mirrorCamera.lookAt(target);
    mirrorCamera.near = camera.near;
    mirrorCamera.far = camera.far;
    mirrorCamera.updateMatrixWorld();
    mirrorCamera.projectionMatrix.copy(camera.projectionMatrix);

    mirrorMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    mirrorMatrix.multiply(mirrorCamera.projectionMatrix).multiply(mirrorCamera.matrixWorldInverse);

    // Oblique near plane so nothing below the water ends up in the reflection.
    reflectorPlane.setFromNormalAndCoplanarPoint(planeNormal, planePoint).applyMatrix4(mirrorCamera.matrixWorldInverse);
    clipPlane.set(reflectorPlane.normal.x, reflectorPlane.normal.y, reflectorPlane.normal.z, reflectorPlane.constant);
    const projection = mirrorCamera.projectionMatrix.elements;
    q.x = (Math.sign(clipPlane.x) + projection[8]) / projection[0];
    q.y = (Math.sign(clipPlane.y) + projection[9]) / projection[5];
    q.z = -1;
    q.w = (1 + projection[10]) / projection[14];
    clipPlane.multiplyScalar(2 / clipPlane.dot(q));
    projection[2] = clipPlane.x;
    projection[6] = clipPlane.y;
    projection[10] = clipPlane.z + 1 - 0.003;
    projection[14] = clipPlane.w;
    mirrorCamera.projectionMatrixInverse.copy(mirrorCamera.projectionMatrix).invert();
    return true;
  }

  // ---------- Composite: copy the scene (colour + depth) to the screen ----------
  const copyMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tColor: { value: sceneTarget.texture },
      tDepth: { value: sceneTarget.depthTexture },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tColor;
      uniform sampler2D tDepth;
      varying vec2 vUv;
      void main() {
        gl_FragColor = texture2D(tColor, vUv);
        gl_FragDepth = texture2D(tDepth, vUv).r;
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    depthTest: true,
    depthWrite: true,
    depthFunc: THREE.AlwaysDepth,
    toneMapped: true,
  });
  const copyGeometry = new THREE.PlaneGeometry(2, 2);
  const copyQuad = new THREE.Mesh(copyGeometry, copyMaterial);
  copyQuad.frustumCulled = false;
  copyQuad.renderOrder = -1000;

  // ---------- Water ----------
  const swellUniform = SWELL.map((wave) => new THREE.Vector4(wave.k, wave.omega, wave.share, wave.angle));
  const uniforms = {
    tReflection: { value: reflectionTarget.texture },
    tScene: { value: sceneTarget.texture },
    tDepth: { value: sceneTarget.depthTexture },
    tRipple: { value: ripples.texture },
    tDetail: { value: detailTexture },
    uMirrorMatrix: { value: mirrorMatrix },
    uRippleBounds: { value: ripples.boundsUniform },
    uRippleTexel: { value: ripples.texelUniform },
    uRippleTexelWorld: { value: ripples.texelWorld },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uNear: { value: camera.near },
    uFar: { value: camera.far },
    uTime: { value: 0 },
    uWind: { value: 0.4 },
    uWindDirection: { value: new THREE.Vector2(0.82, -0.57) },
    uSwell: { value: swellUniform },
    uSwellAmplitude: { value: 0.004 },
    uSunDirection: { value: options.sunDirection.clone().normalize() },
    uSunColor: { value: options.sunColor.clone() },
    // Per world unit (0.5 m). Pond water: humic stain and algae absorb blue and red, pass green.
    uAbsorption: { value: new THREE.Vector3(...(options.absorption ?? [2.1, 1.05, 1.6])) },
    // Light scattered back out by suspended silt and algae (linear radiance).
    uScatter: { value: new THREE.Vector3(...(options.scatter ?? [0.022, 0.045, 0.03])) },
  };

  const waterMaterial = new THREE.ShaderMaterial({
    uniforms,
    toneMapped: true,
    vertexShader: /* glsl */ `
      attribute float aEdge;
      uniform float uTime;
      uniform vec2 uWindDirection;
      uniform vec4 uSwell[3];
      uniform float uSwellAmplitude;
      varying vec3 vWorld;
      varying vec3 vView;
      varying float vEdge;

      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        float height = 0.0;
        for (int i = 0; i < 3; i++) {
          float a = atan(uWindDirection.y, uWindDirection.x) + uSwell[i].w;
          vec2 d = vec2(cos(a), sin(a));
          height += sin(dot(d, world.xz) * uSwell[i].x - uSwell[i].y * uTime + float(i) * 2.1) * uSwell[i].z;
        }
        world.y += height * uSwellAmplitude * aEdge;
        vWorld = world.xyz;
        vEdge = aEdge;
        vec4 mv = viewMatrix * world;
        vView = mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tReflection;
      uniform sampler2D tScene;
      uniform sampler2D tDepth;
      uniform sampler2D tRipple;
      uniform sampler2D tDetail;
      uniform mat4 uMirrorMatrix;
      uniform vec4 uRippleBounds;
      uniform vec2 uRippleTexel;
      uniform vec2 uRippleTexelWorld;
      uniform vec2 uResolution;
      uniform float uNear;
      uniform float uFar;
      uniform float uTime;
      uniform float uWind;
      uniform vec2 uWindDirection;
      uniform vec4 uSwell[3];
      uniform float uSwellAmplitude;
      uniform vec3 uSunDirection;
      uniform vec3 uSunColor;
      uniform vec3 uAbsorption;
      uniform vec3 uScatter;
      varying vec3 vWorld;
      varying vec3 vView;
      varying float vEdge;

      const float IOR = 1.333;
      const float PI = 3.14159265;

      float eyeDepth(float depth) {
        return (uNear * uFar) / (uFar - depth * (uFar - uNear));
      }

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                   mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
      }
      float fbm(vec2 p) {
        float value = 0.0;
        float amplitude = 0.55;
        for (int i = 0; i < 4; i++) {
          value += noise(p) * amplitude;
          p = p * 2.03 + vec2(1.7, 9.2);
          amplitude *= 0.5;
        }
        return value;
      }

      // Unpolarised Fresnel reflectance, air to water.
      float fresnel(float cosI) {
        float sinT2 = (1.0 - cosI * cosI) / (IOR * IOR);
        float cosT = sqrt(max(0.0, 1.0 - sinT2));
        float rs = (cosI - IOR * cosT) / (cosI + IOR * cosT);
        float rp = (IOR * cosI - cosT) / (IOR * cosI + cosT);
        return 0.5 * (rs * rs + rp * rp);
      }

      vec2 rippleSlope(vec2 p) {
        vec2 uv = (p - uRippleBounds.xy) * uRippleBounds.zw;
        if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec2(0.0);
        float l = texture2D(tRipple, uv - vec2(uRippleTexel.x, 0.0)).r;
        float r = texture2D(tRipple, uv + vec2(uRippleTexel.x, 0.0)).r;
        float d = texture2D(tRipple, uv - vec2(0.0, uRippleTexel.y)).r;
        float u = texture2D(tRipple, uv + vec2(0.0, uRippleTexel.y)).r;
        return vec2(r - l, u - d) / (2.0 * uRippleTexelWorld);
      }

      vec2 windSlope(vec2 p, float distance) {
        vec2 w = uWindDirection;
        mat2 toWind = mat2(w.x, -w.y, w.y, w.x);   // world -> wind frame (+x downwind)
        mat2 fromWind = mat2(w.x, w.y, -w.y, w.x);
        vec2 q = toWind * p;
        // Wavelets drift downwind at roughly their phase speed.
        vec2 a = texture2D(tDetail, q / 2.6 - vec2(uTime * 0.16, 0.0)).rg * 2.0 - 1.0;
        mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
        vec2 b = texture2D(tDetail, (turn * q) / 0.95 - vec2(uTime * 0.11, uTime * 0.05)).rg * 2.0 - 1.0;
        b = transpose(turn) * b;
        vec2 c = texture2D(tDetail, q / 0.37 - vec2(uTime * 0.07, -uTime * 0.02)).rg * 2.0 - 1.0;
        vec2 slope = fromWind * (a * 0.55 + b * 0.35 + c * 0.22);
        // Gusts wander across the pond, leaving glassy patches between them.
        float gust = smoothstep(0.38, 0.72, fbm(p * 0.075 - w * uTime * 0.45));
        float strength = 0.012 + uWind * mix(0.035, 0.24, gust);
        // Fine ripples average out with distance; keep the far surface from shimmering.
        strength *= 1.0 / (1.0 + distance * 0.035);
        return slope * strength;
      }

      vec2 swellSlope(vec2 p) {
        vec2 slope = vec2(0.0);
        for (int i = 0; i < 3; i++) {
          float a = atan(uWindDirection.y, uWindDirection.x) + uSwell[i].w;
          vec2 d = vec2(cos(a), sin(a));
          slope += d * uSwell[i].x * cos(dot(d, p) * uSwell[i].x - uSwell[i].y * uTime + float(i) * 2.1) * uSwell[i].z;
        }
        return slope * uSwellAmplitude;
      }

      void main() {
        vec3 toCamera = cameraPosition - vWorld;
        float distance = length(toCamera);
        vec3 V = toCamera / distance;

        vec2 slope = (rippleSlope(vWorld.xz) + windSlope(vWorld.xz, distance) + swellSlope(vWorld.xz)) * mix(0.35, 1.0, vEdge);
        vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
        float cosI = clamp(dot(N, V), 0.0, 1.0);
        float F = fresnel(cosI);

        // Screen-space direction the tilted normal pushes reflections and refractions.
        vec3 tilt = (viewMatrix * vec4(N - vec3(0.0, 1.0, 0.0), 0.0)).xyz;
        vec2 screenUv = gl_FragCoord.xy / uResolution;

        // ---- Reflection ----
        vec4 mirrorCoord = uMirrorMatrix * vec4(vWorld.x, 0.0, vWorld.z, 1.0);
        vec2 reflectionUv = mirrorCoord.xy / mirrorCoord.w + tilt.xy * 0.42;
        vec3 reflection = texture2D(tReflection, clamp(reflectionUv, 0.001, 0.999)).rgb;

        // ---- Refraction ----
        float surfaceDepth = -vView.z;
        float sceneDepth = eyeDepth(texture2D(tDepth, screenUv).r);
        float thickness = max(sceneDepth - surfaceDepth, 0.0);
        vec2 refractionUv = screenUv - tilt.xy * 0.11 * clamp(thickness * 0.6, 0.0, 1.0);
        float refractedDepth = eyeDepth(texture2D(tDepth, refractionUv).r);
        if (refractedDepth < surfaceDepth) {
          // Offset landed on something in front of the water; don't smear it in.
          refractionUv = screenUv;
          refractedDepth = sceneDepth;
        }
        vec3 below = texture2D(tScene, refractionUv).rgb;

        // Vertical water depth at what we see, then the refracted (steeper) path through it.
        vec3 rayDirection = -V;
        vec3 bed = cameraPosition + rayDirection * (refractedDepth / surfaceDepth) * distance;
        float verticalDepth = max(vWorld.y - bed.y, 0.0);
        float sinT2 = (1.0 - cosI * cosI) / (IOR * IOR);
        float cosT = sqrt(max(0.05, 1.0 - sinT2));
        float pathLength = verticalDepth / cosT + verticalDepth;   // down to the bed and back up
        vec3 transmittance = exp(-uAbsorption * pathLength);
        float sunLight = max(uSunDirection.y, 0.0);
        vec3 inScatter = uScatter * (0.6 + 1.4 * sunLight);
        vec3 water = below * transmittance + inScatter * (1.0 - transmittance);

        // ---- Sun glints (GGX) ----
        vec3 L = normalize(uSunDirection);
        vec3 H = normalize(L + V);
        float NdotL = max(dot(N, L), 0.0);
        float NdotV = max(cosI, 1e-3);
        float NdotH = max(dot(N, H), 0.0);
        float alpha = 0.012 + 0.04 * uWind;
        float alpha2 = alpha * alpha;
        float denom = NdotH * NdotH * (alpha2 - 1.0) + 1.0;
        float D = alpha2 / (PI * denom * denom);
        float k = alpha * 0.5;
        float G = (NdotL / (NdotL * (1.0 - k) + k)) * (NdotV / (NdotV * (1.0 - k) + k));
        float Fh = fresnel(max(dot(H, V), 0.0));
        vec3 specular = uSunColor * min(D * G * Fh / (4.0 * NdotV), 60.0);

        vec3 colour = mix(water, reflection, F) + specular * NdotL;

        // At the very edge the surface is a film over wet silt: let it fade into the bank.
        float shoreline = smoothstep(0.0, 0.05, verticalDepth);
        colour = mix(texture2D(tScene, screenUv).rgb, colour, shoreline);

        gl_FragColor = vec4(colour, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, waterMaterial);
  mesh.frustumCulled = false;
  mesh.updateMatrixWorld();

  const screenScene = new THREE.Scene();
  screenScene.add(copyQuad, mesh);

  const windDirection = uniforms.uWindDirection.value;
  let time = 0;
  let windValue = 0.4;

  function swellHeight(x: number, z: number) {
    const base = Math.atan2(windDirection.y, windDirection.x);
    let height = 0;
    SWELL.forEach((wave, i) => {
      const a = base + wave.angle;
      height += Math.sin((Math.cos(a) * x + Math.sin(a) * z) * wave.k - wave.omega * time + i * 2.1) * wave.share;
    });
    return height * uniforms.uSwellAmplitude.value;
  }

  const drawingBuffer = new THREE.Vector2();

  return {
    mesh,
    heightAt(x, z) {
      return swellHeight(x, z) + ripples.heightAt(x, z);
    },
    update(elapsed, wind) {
      time = elapsed;
      windValue = wind;
      uniforms.uTime.value = elapsed;
      uniforms.uWind.value = wind;
      // A pond only gets a few centimetres of swell even in a stiff breeze.
      uniforms.uSwellAmplitude.value = 0.003 + windValue * 0.022;
      // Let the wind veer slowly.
      const angle = -0.6 + Math.sin(elapsed * 0.013) * 0.35;
      windDirection.set(Math.cos(angle), Math.sin(angle));
    },
    render() {
      ripples.render();

      const previousAutoUpdate = renderer.shadowMap.autoUpdate;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = true;
      renderer.setRenderTarget(sceneTarget);
      renderer.render(scene, camera);

      if (updateMirrorCamera()) {
        renderer.setRenderTarget(reflectionTarget);
        renderer.render(scene, mirrorCamera);
      }
      renderer.shadowMap.autoUpdate = previousAutoUpdate;

      renderer.setRenderTarget(null);
      uniforms.uNear.value = camera.near;
      uniforms.uFar.value = camera.far;
      renderer.render(screenScene, camera);
    },
    setSize(width, height, pixelRatio) {
      renderer.getDrawingBufferSize(drawingBuffer);
      const w = Math.max(1, drawingBuffer.x || Math.round(width * pixelRatio));
      const h = Math.max(1, drawingBuffer.y || Math.round(height * pixelRatio));
      sceneTarget.setSize(w, h);
      reflectionTarget.setSize(Math.max(1, Math.round(w * reflectionScale)), Math.max(1, Math.round(h * reflectionScale)));
      uniforms.uResolution.value.set(w, h);
    },
    dispose() {
      sceneTarget.depthTexture?.dispose();
      sceneTarget.dispose();
      reflectionTarget.dispose();
      detailTexture.dispose();
      copyGeometry.dispose();
      copyMaterial.dispose();
      waterMaterial.dispose();
    },
  };
}
