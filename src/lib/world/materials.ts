// Terrain and water shading on top of three's physically based material, so both take the
// sun, sky lighting, shadows and fog like everything else.
import * as THREE from "three";

export interface SurfaceUniforms {
  uTime: { value: number };
  uWet: { value: number };
  uSnow: { value: number };
  uWind: { value: number };
  uWindDir: { value: THREE.Vector2 };
  uRain: { value: number };
}

export function createSurfaceUniforms(): SurfaceUniforms {
  return {
    uTime: { value: 0 },
    uWet: { value: 0 },
    uSnow: { value: 0 },
    uWind: { value: 0.3 },
    uWindDir: { value: new THREE.Vector2(1, 0) },
    uRain: { value: 0 },
  };
}

const NOISE_GLSL = /* glsl */ `
  float vHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(vHash(i), vHash(i + vec2(1.0, 0.0)), u.x), mix(vHash(i + vec2(0.0, 1.0)), vHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
`;

export function createTerrainMaterial(uniforms: SurfaceUniforms) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWorldPos;\nvarying vec3 vWorldNormal;")
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
        vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        uniform float uWet;
        uniform float uSnow;
        ${NOISE_GLSL}`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float camDist = length(vViewPosition);
        float fine = vNoise(vWorldPos.xz * 2.3) * 0.6 + vNoise(vWorldPos.xz * 7.1) * 0.4;
        float mid = vNoise(vWorldPos.xz * 0.33);
        float broad = vNoise(vWorldPos.xz * 0.045);
        float detailFade = 1.0 - smoothstep(40.0, 160.0, camDist);
        diffuseColor.rgb *= 0.9 + 0.16 * mix(0.5, fine, detailFade) + 0.16 * (mid - 0.5) + 0.14 * (broad - 0.5);
        // Strata on cliffs.
        float steep = smoothstep(0.8, 0.6, vWorldNormal.y);
        float strata = vNoise(vec2(vWorldPos.y * 1.6, (vWorldPos.x + vWorldPos.z) * 0.06));
        diffuseColor.rgb *= mix(1.0, 0.78 + 0.4 * strata, steep);
        // Rain darkens soil; fresh snow settles on flat ground.
        float settled = uSnow * smoothstep(0.55, 0.85, vWorldNormal.y) * smoothstep(0.25, 0.6, uSnow * 0.8 + mid * 0.4);
        diffuseColor.rgb *= 1.0 - uWet * 0.38 * (1.0 - settled);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.89, 0.93), settled);
        float puddle = uWet * smoothstep(0.6, 0.8, broad * 0.5 + mid * 0.5) * smoothstep(0.92, 0.98, vWorldNormal.y);`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.42, uWet * (1.0 - settled));
        roughnessFactor = mix(roughnessFactor, 0.08, puddle);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        // Procedural bump: soil clods and pebbles, fading out with distance.
        {
          float bumpH = (fine + vNoise(vWorldPos.xz * 19.0) * 0.35 + strata * steep * 1.5) * detailFade * (1.0 - puddle);
          vec3 dpdx = dFdx(-vViewPosition);
          vec3 dpdy = dFdy(-vViewPosition);
          float dhdx = dFdx(bumpH);
          float dhdy = dFdy(bumpH);
          vec3 r1 = cross(dpdy, normal);
          vec3 r2 = cross(normal, dpdx);
          float det = dot(dpdx, r1);
          vec3 grad = sign(det) * (dhdx * r1 + dhdy * r2);
          normal = normalize(abs(det) * normal - grad * 0.025);
        }`,
      );
  };
  return material;
}

/** A tiling normal map from a sum of waves with whole-number wave vectors (so it repeats seamlessly). */
function createWaterNormals(size = 256) {
  const data = new Uint8Array(size * size * 4);
  const waves: [number, number, number, number][] = [];
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 28; i++) {
    const k = 1 + Math.floor(random() * (2 + i * 0.6));
    const a = random() * Math.PI * 2;
    const kx = Math.round(Math.cos(a) * k);
    const ky = Math.round(Math.sin(a) * k);
    if (!kx && !ky) continue;
    waves.push([kx, ky, 1 / Math.pow(Math.hypot(kx, ky), 1.1), random() * Math.PI * 2]);
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let dx = 0;
      let dy = 0;
      let h = 0;
      for (const [kx, ky, amp, phase] of waves) {
        const t = ((kx * x + ky * y) / size) * Math.PI * 2 + phase;
        const c = Math.cos(t) * amp;
        dx += c * kx;
        dy += c * ky;
        h += Math.sin(t) * amp;
      }
      const nx = -dx * 0.06;
      const ny = -dy * 0.06;
      const len = Math.hypot(nx, ny, 1);
      const o = (y * size + x) * 4;
      data[o] = ((nx / len) * 0.5 + 0.5) * 255;
      data[o + 1] = ((ny / len) * 0.5 + 0.5) * 255;
      data[o + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      data[o + 3] = (h * 0.12 + 0.5) * 255; // height, used for foam
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

const WAVES_GLSL = /* glsl */ `
  // Open-sea swell: a few long waves travelling roughly downwind.
  vec3 swell(vec2 p, float t, float amp) {
    vec3 sum = vec3(0.0); // height, d/dx, d/dz
    vec4 dirs[4];
    dirs[0] = vec4(0.94, 0.34, 0.045, 0.75);
    dirs[1] = vec4(0.72, -0.69, 0.07, 0.45);
    dirs[2] = vec4(0.99, 0.12, 0.11, 0.28);
    dirs[3] = vec4(0.4, 0.92, 0.16, 0.16);
    for (int i = 0; i < 4; i++) {
      vec2 d = dirs[i].xy;
      float k = dirs[i].z;
      float a = dirs[i].w * amp;
      float w = sqrt(9.81 * k);
      float phase = dot(d, p) * k - w * t;
      sum.x += a * sin(phase);
      sum.y += a * k * d.x * cos(phase);
      sum.z += a * k * d.y * cos(phase);
    }
    return sum;
  }
`;

export function createWaterMaterial(uniforms: SurfaceUniforms) {
  const normalMap = createWaterNormals();
  const material = new THREE.MeshStandardMaterial({
    color: 0x1b4f5c,
    roughness: 0.04,
    metalness: 0,
    transparent: true,
    depthWrite: false,
    normalMap,
    normalScale: new THREE.Vector2(0.6, 0.6),
  });
  // Without true reflections of the banks, the full sky makes still water look milky.
  material.envMapIntensity = 0.7;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        attribute float depth;
        attribute vec3 flow;
        varying float vDepth;
        varying vec3 vFlow;
        varying vec2 vWorldXZ;
        uniform float uTime;
        uniform float uWind;
        ${WAVES_GLSL}`,
      )
      .replace(
        "#include <beginnormal_vertex>",
        `vec3 objectNormal = vec3(0.0, 1.0, 0.0);
        float seaAmp = flow.z * smoothstep(0.3, 7.0, depth) * (0.25 + uWind * 1.1);
        vec3 sw = swell(position.xz, uTime, seaAmp);
        objectNormal = normalize(vec3(-sw.y, 1.0, -sw.z));
        #ifdef USE_TANGENT
          vec3 objectTangent = vec3( tangent.xyz );
        #endif`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        transformed.y += sw.x;
        vDepth = depth + sw.x;
        vFlow = flow;
        vWorldXZ = position.xz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying float vDepth;
        varying vec3 vFlow;
        varying vec2 vWorldXZ;
        uniform float uTime;
        uniform float uWind;
        uniform vec2 uWindDir;
        uniform float uRain;`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float sea = vFlow.z;
        vec3 shallowColor = mix(vec3(0.06, 0.16, 0.11), vec3(0.06, 0.34, 0.33), sea);
        vec3 deepColor = mix(vec3(0.012, 0.045, 0.04), vec3(0.004, 0.035, 0.07), sea);
        diffuseColor.rgb = mix(shallowColor, deepColor, smoothstep(0.0, mix(3.0, 14.0, sea), vDepth));
        float foamTex = texture2D(normalMap, vWorldXZ * 0.21 + uWindDir * uTime * 0.05).a;
        float shoreFoam = (1.0 - smoothstep(0.0, mix(0.15, 0.9, sea), vDepth)) * smoothstep(0.45, 0.7, foamTex + 0.25 * sin(uTime * 1.3 - vDepth * 6.0));
        float rapids = (1.0 - sea) * smoothstep(1.2, 1.6, length(vFlow.xy)) * smoothstep(0.55, 0.75, foamTex);
        float whitecaps = sea * smoothstep(0.6, 1.0, uWind) * smoothstep(0.72, 0.9, foamTex) * smoothstep(2.0, 6.0, vDepth);
        float foam = clamp(shoreFoam * 0.85 + rapids * 0.6 + whitecaps * 0.7, 0.0, 1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82, 0.86, 0.88), foam);`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor + uRain * 0.12 + uWind * 0.05, 0.7, foam);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `{
          // Rivers: the normal map is dragged along the current, cross-fading two phases so it
          // never stretches. Still water and sea: two layers drifting with the wind.
          vec2 uv = vNormalMapUv;
          vec2 current = vFlow.xy;
          float moving = step(0.05, length(current));
          float p0 = fract(uTime * 0.22);
          float p1 = fract(uTime * 0.22 + 0.5);
          float wgt = abs(1.0 - 2.0 * p0);
          vec3 fa = texture2D(normalMap, uv - current * p0 * 0.9).xyz * 2.0 - 1.0;
          vec3 fb = texture2D(normalMap, uv - current * p1 * 0.9 + 0.37).xyz * 2.0 - 1.0;
          vec3 flowing = mix(fb, fa, wgt);
          vec3 sa = texture2D(normalMap, uv + uWindDir * uTime * 0.018).xyz * 2.0 - 1.0;
          vec3 sb = texture2D(normalMap, uv * 0.47 - vec2(uWindDir.y, -uWindDir.x) * uTime * 0.011 + 0.5).xyz * 2.0 - 1.0;
          vec3 still = normalize(vec3(sa.xy + sb.xy, sa.z * sb.z));
          vec3 mapN = normalize(mix(still, flowing, moving));
          // Rain stipples the surface.
          float drops = uRain * (texture2D(normalMap, uv * 5.3 + vec2(uTime * 0.7, -uTime * 0.5)).x - 0.5);
          mapN.xy += drops * 0.8;
          mapN.xy *= normalScale * (0.35 + uWind * 1.1 + moving * 0.4);
          normal = normalize(tbn * mapN);
        }`,
      )
      .replace(
        "#include <opaque_fragment>",
        `{
          vec3 viewDir = normalize(vViewPosition);
          float ndv = clamp(dot(normal, viewDir), 0.0, 1.0);
          float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
          float clarity = mix(0.85, 0.32, sea);
          float body = 1.0 - exp(-max(vDepth, 0.0) * clarity);
          diffuseColor.a = clamp(max(max(body * 0.95, fresnel), foam), 0.0, 1.0) * smoothstep(-0.02, 0.06, vDepth);
          // Rivers and ponds reflect their banks and trees at low angles, not open sky.
          // Without real reflections, darken those glancing reflections instead.
          float banks = mix(0.45, 0.9, sea);
          outgoingLight *= mix(banks, 1.0, smoothstep(0.04, 0.45, ndv));
        }
        #include <opaque_fragment>`,
      );
  };
  return material;
}
