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
  /** The lit opaque scene (colour, and distance from the camera in alpha), for the water. */
  tLit: { value: THREE.Texture | null };
  uInvScreen: { value: THREE.Vector2 };
  uProj: { value: THREE.Matrix4 };
}

export function createSurfaceUniforms(): SurfaceUniforms {
  return {
    uTime: { value: 0 },
    uWet: { value: 0 },
    uSnow: { value: 0 },
    uWind: { value: 0.3 },
    uWindDir: { value: new THREE.Vector2(1, 0) },
    uRain: { value: 0 },
    tLit: { value: null },
    uInvScreen: { value: new THREE.Vector2(1, 1) },
    uProj: { value: new THREE.Matrix4() },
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
  // Hills cast shadows from the faces turned away from the sun. Sunlit ground then never tests
  // against its own depth, so it can't shadow itself in stripes (acne), whatever the sun angle.
  material.shadowSide = THREE.BackSide;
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
        // Ground covered by one pixel, in metres. Each noise layer fades out before it gets finer
        // than a pixel; otherwise it aliases into moire bands that crawl as the camera moves.
        vec2 fwXZ = fwidth(vWorldPos.xz);
        float footprint = max(fwXZ.x, fwXZ.y);
        #define TERRAIN_FADE(freq) (1.0 - smoothstep(0.18, 0.45, (freq) * footprint))
        float fine = mix(0.5, vNoise(vWorldPos.xz * 2.3), TERRAIN_FADE(2.3)) * 0.6 + mix(0.5, vNoise(vWorldPos.xz * 7.1), TERRAIN_FADE(7.1)) * 0.4;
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
        float puddle = uWet * smoothstep(0.6, 0.8, broad * 0.5 + mid * 0.5) * smoothstep(0.92, 0.98, vWorldNormal.y);
        // Sea floor: wave-built sand ripples, crests a hand's width apart, square to the swell,
        // fading out where the bottom gets deep and still.
        float seaFloor = smoothstep(-0.4, -1.6, vWorldPos.y) * smoothstep(0.85, 0.97, vWorldNormal.y) * (1.0 - smoothstep(25.0, 45.0, -vWorldPos.y));
        float ripplePhase = dot(vWorldPos.xz, vec2(0.94, 0.34)) * 7.5 + vNoise(vWorldPos.xz * 0.35) * 6.0 + vNoise(vWorldPos.xz * 1.7) * 1.2;
        float ripple = (pow(0.5 + 0.5 * sin(ripplePhase), 1.6) - 0.4) * seaFloor * (1.0 - smoothstep(25.0, 70.0, camDist)) * smoothstep(0.3, 0.6, mid + 0.25);
        diffuseColor.rgb *= 1.0 + ripple * 0.12;`,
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
          float bumpH = (fine + vNoise(vWorldPos.xz * 19.0) * 0.35 * TERRAIN_FADE(19.0) + strata * steep * 1.5) * detailFade * (1.0 - puddle) + ripple * 2.2 * TERRAIN_FADE(1.2);
          vec3 dpdx = dFdx(-vViewPosition);
          vec3 dpdy = dFdy(-vViewPosition);
          float dhdx = dFdx(bumpH);
          float dhdy = dFdy(bumpH);
          vec3 r1 = cross(dpdy, normal);
          vec3 r2 = cross(normal, dpdx);
          float det = dot(dpdx, r1);
          vec3 grad = sign(det) * (dhdx * r1 + dhdy * r2);
          normal = normalize(abs(det) * normal - grad * 0.016);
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

export function createWaterMaterial(uniforms: SurfaceUniforms, ssrSteps = 40) {
  const normalMap = createWaterNormals();
  const material = new THREE.MeshStandardMaterial({
    color: 0x1b4f5c,
    roughness: 0.04,
    metalness: 0,
    transparent: true,
    depthWrite: false,
    normalMap,
    normalScale: new THREE.Vector2(0.6, 0.6),
    // The sea is seen from below too, when diving.
    side: THREE.DoubleSide,
  });
  // One pass for both faces: three draws transparent double-sided materials back faces first in a
  // pass that flips the winding, which would make gl_FrontFacing true from below.
  material.forceSinglePass = true;
  // Water draws after the opaque scene (on layer 1) and clears alpha, which tells the
  // post-processing not to darken it again with ambient occlusion.
  material.blending = THREE.CustomBlending;
  material.blendSrc = THREE.SrcAlphaFactor;
  material.blendDst = THREE.OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = THREE.ZeroFactor;
  material.blendDstAlpha = THREE.ZeroFactor;
  material.defines = { SSR_STEPS: ssrSteps, UW_NO_LIGHT: 1 };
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
        uniform float uRain;
        uniform sampler2D tLit;
        uniform vec2 uInvScreen;
        uniform mat4 uProj;
        #ifndef SSR_STEPS
          #define SSR_STEPS 40
        #endif
        float wIgn(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
        // March a reflected ray through the depth of the lit scene. Returns colour and a hit weight.
        vec4 traceReflection(vec3 P, vec3 R) {
          float maxDist = clamp(-P.z * 1.5, 60.0, 900.0);
          // Keep the end of the ray in front of the camera.
          if (R.z > 0.0) maxDist = min(maxDist, (-P.z - 0.5) / R.z);
          vec3 E = P + R * maxDist;
          vec4 h0 = uProj * vec4(P, 1.0);
          vec4 h1 = uProj * vec4(E, 1.0);
          float k0 = 1.0 / h0.w, k1 = 1.0 / h1.w;
          vec2 s0 = h0.xy * k0 * 0.5 + 0.5;
          vec2 s1 = h1.xy * k1 * 0.5 + 0.5;
          float jitter = wIgn(gl_FragCoord.xy);
          float tPrev = 0.0;
          for (int i = 1; i <= SSR_STEPS; i++) {
            float f = (float(i) - jitter) / float(SSR_STEPS);
            float t = f * f;
            vec2 uv = mix(s0, s1, t);
            if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) break;
            float rayZ = 1.0 / mix(k0, k1, t);
            float sceneZ = texture2D(tLit, uv).a;
            if (rayZ > sceneZ) {
              float stepZ = abs(rayZ - 1.0 / mix(k0, k1, tPrev));
              if (rayZ - sceneZ > max(stepZ * 2.0, 1.5 + rayZ * 0.02) || sceneZ > 50000.0) { tPrev = t; continue; }
              // Refine between the last miss and this hit.
              float lo = tPrev, hi = t;
              for (int j = 0; j < 5; j++) {
                float mid = 0.5 * (lo + hi);
                vec2 muv = mix(s0, s1, mid);
                if (1.0 / mix(k0, k1, mid) > texture2D(tLit, muv).a) hi = mid; else lo = mid;
              }
              vec2 huv = mix(s0, s1, hi);
              vec2 edge = smoothstep(0.0, 0.07, huv) * smoothstep(1.0, 0.93, huv);
              float fade = edge.x * edge.y * smoothstep(1.0, 0.8, hi);
              return vec4(texture2D(tLit, huv).rgb, fade);
            }
            tPrev = t;
          }
          return vec4(0.0);
        }`,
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
          vec3 sc = texture2D(normalMap, uv * 0.11 + vec2(-uWindDir.y, uWindDir.x) * uTime * 0.004 + 0.21).xyz * 2.0 - 1.0;
          vec3 still = normalize(vec3(sa.xy + sb.xy + sc.xy * 1.4, sa.z * sb.z));
          // Patches of calmer and rougher water break up the repeat.
          float patchy = texture2D(normalMap, uv * 0.031 + uTime * 0.0015).a;
          still.xy *= mix(0.45, 1.5, smoothstep(0.25, 0.75, patchy));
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
        `if (!gl_FrontFacing) {
          // From below. Light from above bends as it leaves the water, so the whole sky is
          // squeezed into a bright circle overhead, Snell's window, about 97 degrees across.
          // Outside it the surface is a mirror (total internal reflection) of the water below.
          vec3 P = -vViewPosition;
          vec3 V = normalize(vViewPosition);
          vec3 I = -V;
          // Seen from below, refraction magnifies every ripple: the sky and sun break up and dance.
          vec3 ng = normalize(cross(dFdx(P), dFdy(P)));
          if (dot(ng, V) < 0.0) ng = -ng;
          vec3 n = normalize(ng + (normal - ng) * 2.6);
          if (dot(n, V) < 0.05) n = normalize(n + ng * (0.05 - dot(n, V)));
          vec3 Tr = refract(I, n, 1.333);
          vec3 Rf = reflect(I, n);
          float cosI = clamp(dot(n, V), 0.0, 1.0);
          float F = 1.0;
          if (dot(Tr, Tr) > 1e-4) {
            float cosT = clamp(dot(-n, Tr), 0.0, 1.0);
            float rs = (1.333 * cosI - cosT) / (1.333 * cosI + cosT);
            float rp = (1.333 * cosT - cosI) / (1.333 * cosT + cosI);
            F = clamp(0.5 * (rs * rs + rp * rp), 0.0, 1.0);
          }
          vec3 sky = vec3(0.0);
          #if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_PMREM )
            sky = textureLod(envMap, envMapRotation * transformDirectionByInverseViewMatrix(Tr, viewMatrix), 0.0).rgb;
          #endif
          #if NUM_DIR_LIGHTS > 0
            float sunDot = max(dot(Tr, directionalLights[0].direction), 0.0);
            sky += directionalLights[0].color * (pow(sunDot, 700.0) * 40.0 + pow(sunDot, 60.0) * 1.4 + pow(sunDot, 10.0) * 0.15);
          #endif
          vec3 RfW = transformDirectionByInverseViewMatrix(Rf, viewMatrix);
          vec3 mirror = uwInscatter(RfW, -cameraPosition.y);
          vec4 tracedU = traceReflection(P, Rf);
          mirror = mix(mirror, tracedU.rgb, tracedU.a * 0.8);
          // The window gathers the whole bright hemisphere into a smaller circle, so it is brighter
          // still than the sky looks from above.
          outgoingLight = sky * 1.2 * (1.0 - F) + mirror * F;
          // Foam and whitecaps read as soft bright patches against the light.
          outgoingLight = mix(outgoingLight, vec3(dot(sky, vec3(0.3)) * 0.25 + 0.02), foam * 0.6);
          diffuseColor.a = 1.0;
        } else {
          // Traced water: refraction through the body of water and reflection of the scene.
          vec3 P = -vViewPosition;
          vec3 V = normalize(vViewPosition);
          float ndv = clamp(dot(normal, V), 0.0, 1.0);
          float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
          vec2 suv = gl_FragCoord.xy * uInvScreen;
          float waterDist = -P.z;

          // Refraction: bend the view by the ripples, but never pick up things in front.
          vec2 bend = normal.xy * clamp(8.0 / waterDist, 0.004, 0.05) * (1.0 - foam);
          vec4 behind = texture2D(tLit, suv + bend);
          if (behind.a < waterDist) behind = texture2D(tLit, suv);
          float through = max(behind.a / max(waterDist, 1e-3) - 1.0, 0.0) * length(P);
          through = min(through, max(vDepth, 0.0) * 6.0 + 0.5);
          // Absorption: red goes first, so deep water turns blue-green. Rivers and ponds carry silt.
          vec3 sigma = mix(vec3(0.55, 0.22, 0.24), vec3(0.42, 0.075, 0.05), sea);
          vec3 transmit = exp(-sigma * through);
          vec3 scatter = (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse);
          vec3 body = behind.rgb * transmit + scatter * (1.0 - transmit);

          // Reflection: the traced scene where the ray hits, the sky lighting where it doesn't.
          vec3 R = reflect(-V, normal);
          vec3 env = getIBLRadiance(V, normal, roughnessFactor) / max(envMapIntensity, 1e-3);
          vec4 traced = traceReflection(P, R);
          vec3 reflection = mix(env, traced.rgb, traced.a);

          outgoingLight = mix(body, reflection, fresnel) + reflectedLight.directSpecular;
          outgoingLight = mix(outgoingLight, scatter + reflectedLight.directSpecular * 0.2, foam);
          diffuseColor.a = smoothstep(-0.02, 0.06, vDepth);
        }
        #include <opaque_fragment>`,
      );
  };
  return material;
}
