// The world's lighting pipeline. The scene renders in high dynamic range, then screen-space
// passes add what a ray tracer would: ambient occlusion and one bounce of coloured light from
// nearby surfaces, light shafts from the sun, sunlit haze, bloom, and a filmic tone map and grade.
// The opaque scene is also handed to the water, which traces its reflections and refractions
// through it (see materials.ts).
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import type { SurfaceUniforms } from "./materials";

export interface PipelineOptions {
  /** Ambient occlusion and bounce light. */
  ao: boolean;
  /** MSAA samples for the scene. */
  samples: number;
  /** Bloom mip levels. */
  bloomLevels: number;
}

export interface FrameLighting {
  sunDirection: THREE.Vector3;
  /** The sun's (or moon's) colour times intensity. */
  sunRadiance: THREE.Color;
  /** 0 (clear) – 1 (overcast). */
  overcast: number;
  /** Fraction of the view distance that stays clear. */
  visibility: number;
  daylight: number;
  exposure: number;
}

const COMMON = /* glsl */ `
  uniform mat4 uInvProj;
  float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
  bool isSky(float depth) {
    #if REVERSED
      return depth <= 0.0;
    #else
      return depth >= 1.0;
    #endif
  }
  vec3 viewPosition(vec2 uv, float depth) {
    #if REVERSED
      float z = depth;
    #else
      float z = depth * 2.0 - 1.0;
    #endif
    vec4 p = uInvProj * vec4(uv * 2.0 - 1.0, z, 1.0);
    return p.xyz / p.w;
  }
  float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

function pass(fragmentShader: string, uniforms: Record<string, THREE.IUniform>, defines: Record<string, number | string> = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader,
    uniforms,
    defines,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

export function createPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  surface: SurfaceUniforms,
  options: PipelineOptions,
) {
  const reversed = renderer.capabilities.reversedDepthBuffer ? 1 : 0;
  const defines = { REVERSED: reversed };
  const half = { type: THREE.HalfFloatType, depthBuffer: false } as const;

  // ---------- Targets ----------
  const depthTexture = new THREE.DepthTexture(1, 1, THREE.FloatType);
  const hdr = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: options.samples, depthTexture });
  const lit = new THREE.WebGLRenderTarget(1, 1, { ...half });
  const aoA = new THREE.WebGLRenderTarget(1, 1, { ...half });
  const aoB = new THREE.WebGLRenderTarget(1, 1, { ...half });
  const raysA = new THREE.WebGLRenderTarget(1, 1, { ...half });
  const raysB = new THREE.WebGLRenderTarget(1, 1, { ...half });
  const comp = new THREE.WebGLRenderTarget(1, 1, { ...half });
  const mips: THREE.WebGLRenderTarget[] = [];
  for (let i = 0; i < options.bloomLevels; i++) mips.push(new THREE.WebGLRenderTarget(1, 1, { ...half }));
  // Eye adaptation: a 1×1 exposure that eases towards the scene's average brightness.
  const exposureTargets = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { ...half }));
  let exposureIndex = 0;
  const size = new THREE.Vector2();
  /** Live tuning (exposed on window.__world in development). */
  const settings = { enabled: true, ao: options.ao, gi: 0.3, haze: 1, rays: 1, bloom: 1, debug: 0, adapt: true };
  const invProj = { value: new THREE.Matrix4() };

  // ---------- Ambient occlusion and bounce light (half resolution) ----------
  const aoMaterial = pass(
    /* glsl */ `
    ${COMMON}
    uniform sampler2D tDepth;
    uniform sampler2D tColor;
    uniform mat4 uProj;
    uniform vec2 uTexel;
    uniform float uMaxLum;
    varying vec2 vUv;
    const int N = 14;
    vec3 at(vec2 uv) { return viewPosition(uv, texture2D(tDepth, uv).r); }
    void main() {
      float d = texture2D(tDepth, vUv).r;
      if (isSky(d)) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
      vec3 P = viewPosition(vUv, d);
      // Normal from the depth buffer, taking the flatter side at each edge.
      vec3 l = at(vUv - vec2(uTexel.x, 0.0)), r = at(vUv + vec2(uTexel.x, 0.0));
      vec3 b = at(vUv - vec2(0.0, uTexel.y)), t = at(vUv + vec2(0.0, uTexel.y));
      vec3 dx = abs(r.z - P.z) < abs(P.z - l.z) ? r - P : P - l;
      vec3 dy = abs(t.z - P.z) < abs(P.z - b.z) ? t - P : P - b;
      vec3 n = normalize(cross(dx, dy));
      if (dot(n, P) > 0.0) n = -n;
      float dist = -P.z;
      float radius = mix(1.6, 6.0, smoothstep(30.0, 250.0, dist));
      float noise = ign(gl_FragCoord.xy);
      vec3 helper = abs(n.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
      vec3 tx = normalize(cross(helper, n));
      vec3 ty = cross(n, tx);
      float occlusion = 0.0;
      vec3 bounce = vec3(0.0);
      for (int i = 0; i < N; i++) {
        float fi = (float(i) + noise) / float(N);
        float a = float(i) * 2.39996 + noise * 6.2831;
        float cosT = sqrt(1.0 - fi);
        float sinT = sqrt(fi);
        vec3 h = vec3(cos(a) * sinT, sin(a) * sinT, cosT);
        float s = mix(0.08, 1.0, fi * fi);
        vec3 Q = P + (tx * h.x + ty * h.y + n * h.z) * radius * s;
        vec4 clip = uProj * vec4(Q, 1.0);
        vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
        if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) continue;
        float sd = texture2D(tDepth, uv).r;
        if (isSky(sd)) continue;
        vec3 S = viewPosition(uv, sd);
        float range = smoothstep(0.0, 1.0, radius / max(abs(P.z - S.z), 1e-3));
        float blocked = step(Q.z + 0.03 * radius, S.z) * range;
        occlusion += blocked;
        // Light that leaves the blocker and lands here: one bounce of indirect light.
        vec3 toS = S - P;
        float cosR = max(dot(n, normalize(toS)), 0.0);
        vec3 c = texture2D(tColor, uv).rgb;
        c *= min(1.0, uMaxLum / max(lum(c), 1e-4));
        bounce += c * cosR * range;
      }
      float ao = pow(clamp(1.0 - occlusion / float(N) * 1.3, 0.0, 1.0), 1.6);
      ao = mix(1.0, ao, 1.0 - smoothstep(180.0, 420.0, dist));
      gl_FragColor = vec4(bounce / float(N), ao);
    }`,
    { tDepth: { value: depthTexture }, tColor: { value: hdr.texture }, uProj: { value: camera.projectionMatrix }, uInvProj: invProj, uTexel: { value: new THREE.Vector2() }, uMaxLum: { value: 10 } },
    defines,
  );

  // Depth-aware blur so the occlusion stays inside the edges of things.
  const blurMaterial = pass(
    /* glsl */ `
    ${COMMON}
    uniform sampler2D tSrc;
    uniform sampler2D tDepth;
    uniform vec2 uStep;
    varying vec2 vUv;
    void main() {
      float d0 = -viewPosition(vUv, texture2D(tDepth, vUv).r).z;
      vec4 sum = vec4(0.0);
      float wsum = 0.0;
      for (int i = -4; i <= 4; i++) {
        vec2 uv = vUv + uStep * float(i);
        float d = -viewPosition(uv, texture2D(tDepth, uv).r).z;
        float w = exp(-float(i * i) / 10.0) * exp(-abs(d - d0) / (0.02 * d0 + 0.05) );
        sum += texture2D(tSrc, uv) * w;
        wsum += w;
      }
      gl_FragColor = sum / max(wsum, 1e-4);
    }`,
    { tSrc: { value: null }, tDepth: { value: depthTexture }, uStep: { value: new THREE.Vector2() }, uInvProj: invProj },
    defines,
  );

  // ---------- The lit opaque scene for the water (colour, and distance in alpha) ----------
  const litMaterial = pass(
    /* glsl */ `
    ${COMMON}
    uniform sampler2D tColor;
    uniform sampler2D tDepth;
    uniform sampler2D tAO;
    uniform float uAO;
    uniform float uGI;
    varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tColor, vUv).rgb;
      float d = texture2D(tDepth, vUv).r;
      if (uAO > 0.5 && !isSky(d)) {
        vec4 ao = texture2D(tAO, vUv);
        float albedo = 0.6 / max(max(c.r, max(c.g, c.b)), 1e-4);
        c = c * ao.a + ao.rgb * c * albedo * uGI;
      }
      gl_FragColor = vec4(c, isSky(d) ? 60000.0 : -viewPosition(vUv, d).z);
    }`,
    { tColor: { value: hdr.texture }, tDepth: { value: depthTexture }, tAO: { value: aoA.texture }, uAO: { value: options.ao ? 1 : 0 }, uGI: { value: 0.3 }, uInvProj: invProj },
    defines,
  );

  // ---------- Light shafts (quarter resolution) ----------
  const raysMaskMaterial = pass(
    /* glsl */ `
    ${COMMON}
    uniform sampler2D tColor;
    uniform sampler2D tDepth;
    uniform vec3 uSunView;
    uniform float uExposure;
    varying vec2 vUv;
    void main() {
      float d = texture2D(tDepth, vUv).r;
      if (!isSky(d)) { gl_FragColor = vec4(0.0); return; }
      vec3 dir = normalize(viewPosition(vUv, 0.5));
      float glow = pow(max(dot(dir, uSunView), 0.0), 24.0);
      // Clouds in front of the sun dim the sky there; the brightness carries that through.
      float bright = clamp(lum(texture2D(tColor, vUv).rgb) * uExposure, 0.0, 3.0);
      gl_FragColor = vec4(vec3(glow * bright), 1.0);
    }`,
    { tColor: { value: hdr.texture }, tDepth: { value: depthTexture }, uSunView: { value: new THREE.Vector3() }, uExposure: { value: 1 }, uInvProj: invProj },
    defines,
  );
  const raysBlurMaterial = pass(
    /* glsl */ `
    uniform sampler2D tSrc;
    uniform vec2 uSun;
    uniform float uLength;
    varying vec2 vUv;
    float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
    void main() {
      vec2 delta = (uSun - vUv) * uLength / 40.0;
      vec2 uv = vUv + delta * ign(gl_FragCoord.xy);
      vec3 sum = vec3(0.0);
      float weight = 1.0;
      for (int i = 0; i < 40; i++) {
        sum += texture2D(tSrc, uv).rgb * weight;
        weight *= 0.965;
        uv += delta;
      }
      gl_FragColor = vec4(sum / 16.0, 1.0);
    }`,
    { tSrc: { value: null }, uSun: { value: new THREE.Vector2() }, uLength: { value: 1 } },
  );

  // ---------- Composite: occlusion, bounce light, sunlit haze and light shafts ----------
  const compositeMaterial = pass(
    /* glsl */ `
    ${COMMON}
    uniform sampler2D tColor;
    uniform sampler2D tDepth;
    uniform sampler2D tAO;
    uniform sampler2D tRays;
    uniform float uAO;
    uniform vec3 uSunView;
    uniform vec3 uSunRadiance;
    uniform float uHaze;
    uniform float uRays;
    uniform float uDebug;
    uniform float uGI;
    varying vec2 vUv;
    void main() {
      vec4 src = texture2D(tColor, vUv);
      vec3 c = src.rgb;
      float d = texture2D(tDepth, vUv).r;
      // Water and what's drawn after it clear alpha: they already carry their own lighting.
      float opaque = step(0.3, src.a);
      if (!isSky(d)) {
        vec3 P = viewPosition(vUv, d);
        if (uAO > 0.5 && opaque > 0.5) {
          vec4 ao = texture2D(tAO, vUv);
          float albedo = 0.6 / max(max(c.r, max(c.g, c.b)), 1e-4);
          if (uDebug > 0.5) { gl_FragColor = vec4(uDebug < 1.5 ? vec3(ao.a) : ao.rgb * 0.3, 1.0); return; }
          c = c * ao.a + ao.rgb * c * albedo * uGI;
        }
        // Sunlit haze: forward scattering makes distance glow towards the sun.
        float dist = length(P);
        float cosT = dot(normalize(P), uSunView);
        float g = 0.76;
        float phase = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * cosT, 1.5) * 0.08;
        float amount = 1.0 - exp(-dist * 0.0007 * uHaze);
        c += uSunRadiance * phase * amount * 0.06;
      }
      c += texture2D(tRays, vUv).rgb * uSunRadiance * uRays;
      gl_FragColor = vec4(c, 1.0);
    }`,
    {
      tColor: { value: hdr.texture },
      tDepth: { value: depthTexture },
      tAO: { value: aoA.texture },
      tRays: { value: raysA.texture },
      uAO: { value: options.ao ? 1 : 0 },
      uSunView: { value: new THREE.Vector3() },
      uSunRadiance: { value: new THREE.Color() },
      uHaze: { value: 1 },
      uRays: { value: 0 },
      uDebug: { value: 0 },
      uGI: { value: 0.3 },
      uInvProj: invProj,
    },
    defines,
  );

  // ---------- Bloom: a mip chain, down with a 13-tap filter and back up with a tent ----------
  const downMaterial = pass(
    /* glsl */ `
    uniform sampler2D tSrc;
    uniform vec2 uTexel;
    uniform float uFirst;
    varying vec2 vUv;
    vec3 s(vec2 o) { return texture2D(tSrc, vUv + o * uTexel).rgb; }
    float w(vec3 c) { return uFirst > 0.5 ? 1.0 / (1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722)) * 0.25) : 1.0; }
    void main() {
      vec3 a = s(vec2(-2.0, 2.0)), b = s(vec2(0.0, 2.0)), c = s(vec2(2.0, 2.0));
      vec3 d = s(vec2(-2.0, 0.0)), e = s(vec2(0.0)), f = s(vec2(2.0, 0.0));
      vec3 g = s(vec2(-2.0, -2.0)), h = s(vec2(0.0, -2.0)), i = s(vec2(2.0, -2.0));
      vec3 j = s(vec2(-1.0, 1.0)), k = s(vec2(1.0, 1.0)), l = s(vec2(-1.0, -1.0)), m = s(vec2(1.0, -1.0));
      // Karis average on the first level keeps single bright pixels from flickering.
      vec3 g0 = (j + k + l + m) * 0.25, g1 = (a + b + d + e) * 0.25, g2 = (b + c + e + f) * 0.25, g3 = (d + e + g + h) * 0.25, g4 = (e + f + h + i) * 0.25;
      float w0 = w(g0) * 0.5, w1 = w(g1) * 0.125, w2 = w(g2) * 0.125, w3 = w(g3) * 0.125, w4 = w(g4) * 0.125;
      gl_FragColor = vec4((g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4), 1.0);
    }`,
    { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 } },
  );
  const upMaterial = pass(
    /* glsl */ `
    uniform sampler2D tSrc;
    uniform vec2 uTexel;
    varying vec2 vUv;
    vec3 s(vec2 o) { return texture2D(tSrc, vUv + o * uTexel).rgb; }
    void main() {
      vec3 sum = s(vec2(0.0)) * 4.0;
      sum += (s(vec2(-1.0, 0.0)) + s(vec2(1.0, 0.0)) + s(vec2(0.0, -1.0)) + s(vec2(0.0, 1.0))) * 2.0;
      sum += s(vec2(-1.0, -1.0)) + s(vec2(1.0, -1.0)) + s(vec2(-1.0, 1.0)) + s(vec2(1.0, 1.0));
      gl_FragColor = vec4(sum / 16.0, 1.0);
    }`,
    { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } },
  );
  upMaterial.blending = THREE.CustomBlending;
  upMaterial.blendSrc = THREE.OneFactor;
  upMaterial.blendDst = THREE.OneFactor;

  const adaptMaterial = pass(
    /* glsl */ `
    uniform sampler2D tLum;
    uniform sampler2D tPrev;
    uniform float uBase;
    uniform float uRate;
    uniform float uMaxUp;
    varying vec2 vUv;
    void main() {
      if (uBase <= 0.0) { gl_FragColor = vec4(1.0); return; }
      // Log-average of the scene's exposed brightness, weighted to the middle of the view.
      float sum = 0.0;
      float wsum = 0.0;
      for (int y = 0; y < 8; y++) {
        for (int x = 0; x < 8; x++) {
          vec2 uv = (vec2(float(x), float(y)) + 0.5) / 8.0;
          float w = 1.0 - 0.7 * length(uv - 0.5);
          float l = dot(texture2D(tLum, uv).rgb, vec3(0.2126, 0.7152, 0.0722)) * uBase;
          sum += log(max(l, 1e-4)) * w;
          wsum += w;
        }
      }
      float average = exp(sum / wsum);
      // Adapt only part of the way, as an eye does: shade still reads darker than sunlight.
      float target = clamp(pow(0.2 / max(average, 1e-4), 0.55), 0.6, uMaxUp);
      float prev = texture2D(tPrev, vec2(0.5)).r;
      float next = prev <= 0.0 ? target : mix(prev, target, uRate);
      gl_FragColor = vec4(next, 0.0, 0.0, 1.0);
    }`,
    { tLum: { value: null }, tPrev: { value: null }, uBase: { value: 1 }, uRate: { value: 0.05 }, uMaxUp: { value: 2 } },
  );

  // ---------- Output: bloom, filmic tone map, grade, vignette and grain ----------
  const outputMaterial = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: /* glsl */ `
    uniform sampler2D tColor;
    uniform sampler2D tBloom;
    uniform float uBloom;
    uniform float uTime;
    uniform vec2 uAspect;
    uniform float uWarmth;
    uniform sampler2D tExposure;
    varying vec2 vUv;
    float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
    void main() {
      vec3 c = texture2D(tColor, vUv).rgb;
      vec3 bloom = texture2D(tBloom, vUv).rgb;
      c = mix(c, bloom, uBloom);
      c *= texture2D(tExposure, vec2(0.5)).r;
      gl_FragColor = vec4(c, 1.0);
      #include <tonemapping_fragment>
      vec3 g = gl_FragColor.rgb;
      // Grade: a touch more saturation, warm highlights and cool shadows, gentle contrast.
      float l = dot(g, vec3(0.2126, 0.7152, 0.0722));
      g = mix(vec3(l), g, 1.1);
      g *= mix(vec3(0.97, 0.99, 1.04), vec3(1.03, 1.0, 0.95), smoothstep(0.1, 0.8, l) * uWarmth);
      g = clamp(g, 0.0, 1.0);
      g = mix(g, g * g * (3.0 - 2.0 * g), 0.18);
      // Lens vignette.
      vec2 q = (vUv - 0.5) * uAspect;
      g *= 1.0 - 0.32 * smoothstep(0.35, 1.15, length(q));
      // Fine film grain, strongest in the shadows; it also hides banding.
      float n = hash(gl_FragCoord.xy + fract(uTime) * 517.0) - 0.5;
      g += n * mix(0.022, 0.006, l);
      gl_FragColor.rgb = max(g, 0.0);
      #include <colorspace_fragment>
    }`,
    uniforms: {
      tColor: { value: comp.texture },
      tBloom: { value: null },
      uBloom: { value: 0.045 },
      uTime: { value: 0 },
      uAspect: { value: new THREE.Vector2(1, 1) },
      uWarmth: { value: 1 },
      tExposure: { value: null },
    },
    depthTest: false,
    depthWrite: false,
  });

  const quad = new FullScreenQuad();
  function draw(material: THREE.Material, target: THREE.WebGLRenderTarget | null) {
    quad.material = material;
    renderer.setRenderTarget(target);
    quad.render(renderer);
  }

  // Lights must be on the water's layer or the water would render unlit.
  scene.traverse((object) => {
    if ((object as THREE.Light).isLight) object.layers.enable(1);
  });
  renderer.shadowMap.autoUpdate = false;

  surface.tLit.value = lit.texture;
  surface.uProj.value = camera.projectionMatrix;

  function setSize(width: number, height: number) {
    size.set(width, height);
    hdr.setSize(width, height);
    lit.setSize(width, height);
    comp.setSize(width, height);
    const hw = Math.max(1, Math.round(width / 2));
    const hh = Math.max(1, Math.round(height / 2));
    aoA.setSize(hw, hh);
    aoB.setSize(hw, hh);
    const qw = Math.max(1, Math.round(width / 4));
    const qh = Math.max(1, Math.round(height / 4));
    raysA.setSize(qw, qh);
    raysB.setSize(qw, qh);
    let w = hw;
    let h = hh;
    for (const mip of mips) {
      mip.setSize(w, h);
      w = Math.max(1, Math.round(w / 2));
      h = Math.max(1, Math.round(h / 2));
    }
    surface.uInvScreen.value.set(1 / width, 1 / height);
    (aoMaterial.uniforms.uTexel.value as THREE.Vector2).set(1 / width, 1 / height);
    (outputMaterial.uniforms.uAspect.value as THREE.Vector2).set(width / Math.max(width, height) * 1.4, height / Math.max(width, height) * 1.4);
  }

  const sunView = new THREE.Vector3();
  const sunClip = new THREE.Vector4();
  let time = 0;

  function render(lighting: FrameLighting, dt: number) {
    time += dt;
    if (!settings.enabled) {
      camera.layers.enableAll();
      renderer.shadowMap.needsUpdate = true;
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      camera.layers.set(0);
      return;
    }
    invProj.value.copy(camera.projectionMatrixInverse);
    const clear = renderer.getClearAlpha();

    // 1. The opaque world, with fresh shadows.
    renderer.shadowMap.needsUpdate = true;
    camera.layers.set(0);
    renderer.setClearAlpha(1);
    renderer.setRenderTarget(hdr);
    renderer.clear();
    renderer.render(scene, camera);
    // The projection only gets its reversed-depth form during the first render.
    invProj.value.copy(camera.projectionMatrixInverse);

    // 2. Occlusion and bounce light.
    compositeMaterial.uniforms.uAO.value = litMaterial.uniforms.uAO.value = settings.ao ? 1 : 0;
    compositeMaterial.uniforms.uGI.value = litMaterial.uniforms.uGI.value = settings.gi;
    compositeMaterial.uniforms.uDebug.value = settings.debug;
    if (settings.ao) {
      aoMaterial.uniforms.uMaxLum.value = 2.5 / Math.max(lighting.exposure, 1e-4);
      draw(aoMaterial, aoA);
      blurMaterial.uniforms.tSrc.value = aoA.texture;
      (blurMaterial.uniforms.uStep.value as THREE.Vector2).set(1 / aoA.width, 0);
      draw(blurMaterial, aoB);
      blurMaterial.uniforms.tSrc.value = aoB.texture;
      (blurMaterial.uniforms.uStep.value as THREE.Vector2).set(0, 1 / aoA.height);
      draw(blurMaterial, aoA);
    }

    // 3. Hand the lit scene to the water, then draw water, rain and snow over it.
    draw(litMaterial, lit);
    camera.layers.set(1);
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(hdr);
    renderer.render(scene, camera);
    renderer.autoClear = autoClear;
    camera.layers.set(0);

    // 4. Light shafts, when the sun is in front of the camera.
    sunView.copy(lighting.sunDirection).transformDirection(camera.matrixWorldInverse);
    sunClip.set(sunView.x, sunView.y, sunView.z, 0).applyMatrix4(camera.projectionMatrix);
    const facing = THREE.MathUtils.smoothstep(-sunView.z, 0.05, 0.45);
    const sunUp = THREE.MathUtils.smoothstep(lighting.sunDirection.y, -0.02, 0.08);
    const rays = facing * sunUp * (1 - lighting.overcast * 0.85) * lighting.daylight;
    if (rays > 0.001 && sunClip.w > 0) {
      raysMaskMaterial.uniforms.uSunView.value.copy(sunView);
      raysMaskMaterial.uniforms.uExposure.value = lighting.exposure;
      draw(raysMaskMaterial, raysB);
      raysBlurMaterial.uniforms.tSrc.value = raysB.texture;
      (raysBlurMaterial.uniforms.uSun.value as THREE.Vector2).set(sunClip.x / sunClip.w * 0.5 + 0.5, sunClip.y / sunClip.w * 0.5 + 0.5);
      raysBlurMaterial.uniforms.uLength.value = 0.9;
      draw(raysBlurMaterial, raysA);
      compositeMaterial.uniforms.uRays.value = rays * 0.012 * settings.rays;
    } else {
      compositeMaterial.uniforms.uRays.value = 0;
    }

    // 5. Composite.
    compositeMaterial.uniforms.uSunView.value.copy(sunView);
    compositeMaterial.uniforms.uSunRadiance.value.copy(lighting.sunRadiance);
    compositeMaterial.uniforms.uHaze.value = (0.6 + (1 - lighting.visibility) * 2.5) * settings.haze;
    draw(compositeMaterial, comp);

    // 6. Bloom.
    let source = comp.texture;
    let sw = comp.width;
    let sh = comp.height;
    mips.forEach((mip, i) => {
      downMaterial.uniforms.tSrc.value = source;
      (downMaterial.uniforms.uTexel.value as THREE.Vector2).set(1 / sw, 1 / sh);
      downMaterial.uniforms.uFirst.value = i === 0 ? 1 : 0;
      draw(downMaterial, mip);
      source = mip.texture;
      sw = mip.width;
      sh = mip.height;
    });
    // Eye adaptation from the smallest mip (before the upsampling adds to the larger ones).
    const prev = exposureTargets[exposureIndex];
    exposureIndex = 1 - exposureIndex;
    const next = exposureTargets[exposureIndex];
    adaptMaterial.uniforms.tLum.value = mips[mips.length - 1].texture;
    adaptMaterial.uniforms.tPrev.value = prev.texture;
    adaptMaterial.uniforms.uBase.value = settings.adapt ? lighting.exposure : 0;
    adaptMaterial.uniforms.uRate.value = 1 - Math.exp(-dt * 1.6);
    // Night stays dark: the sky's own exposure already opens up for it.
    adaptMaterial.uniforms.uMaxUp.value = THREE.MathUtils.lerp(1.15, 2.2, lighting.daylight);
    draw(adaptMaterial, next);
    outputMaterial.uniforms.tExposure.value = next.texture;

    for (let i = mips.length - 1; i > 0; i--) {
      upMaterial.uniforms.tSrc.value = mips[i].texture;
      (upMaterial.uniforms.uTexel.value as THREE.Vector2).set(1 / mips[i].width, 1 / mips[i].height);
      draw(upMaterial, mips[i - 1]);
    }

    // 7. To the screen.
    outputMaterial.uniforms.tBloom.value = mips[0].texture;
    outputMaterial.uniforms.uBloom.value = (0.04 + lighting.overcast * 0.02 + (1 - lighting.visibility) * 0.04) * settings.bloom;
    outputMaterial.uniforms.uTime.value = time;
    outputMaterial.uniforms.uWarmth.value = lighting.daylight * (1 - lighting.overcast * 0.7);
    draw(outputMaterial, null);
    renderer.setClearAlpha(clear);
  }

  return {
    settings,
    /** The current eye-adaptation factor (for debugging; reads back from the GPU). */
    readExposure() {
      const out = new Uint16Array(4);
      renderer.readRenderTargetPixels(exposureTargets[exposureIndex], 0, 0, 1, 1, out);
      return THREE.DataUtils.fromHalfFloat(out[0]);
    },
    setSize,
    render,
    dispose() {
      for (const target of [...exposureTargets, hdr, lit, aoA, aoB, raysA, raysB, comp, ...mips]) target.dispose();
      depthTexture.dispose();
      for (const material of [aoMaterial, blurMaterial, litMaterial, raysMaskMaterial, raysBlurMaterial, compositeMaterial, adaptMaterial, downMaterial, upMaterial, outputMaterial]) material.dispose();
      quad.dispose();
    },
  };
}
