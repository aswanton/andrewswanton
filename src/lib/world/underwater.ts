// The sea as a medium. Light in water fades by colour (red within a few metres, blue last), so
// everything below sea level is lit by sunlight that has crossed the water above it, with the
// rippling caustic pattern the waves focus onto it. Seen from inside the sea, everything fades
// with distance towards the water's own scattered glow: bright cyan towards the surface, deep
// blue below, brightest towards the sun.
//
// This is shared by every lit material: a hook on three's materials adds it to their shaders,
// so terrain, plants, coral, fish and animals all agree without each opting in.
import * as THREE from "three";

export interface WaterUniforms {
  uwTime: { value: number };
  /** 1 while the camera is under the sea. */
  uwOn: { value: number };
  /** Diffuse attenuation of downwelling light, per metre (red, green, blue). */
  uwKd: { value: THREE.Vector3 };
  /** Beam attenuation along a line of sight, per metre. */
  uwSigma: { value: THREE.Vector3 };
  /** Scattered glow of the water just below the surface, looking sideways. */
  uwBase: { value: THREE.Vector3 };
  /** Sunlight scattered forwards, for the bright haze towards the sun. */
  uwSunCol: { value: THREE.Vector3 };
  /** Direction towards the sun after refraction into the water (unit, pointing up). */
  uwSunDir: { value: THREE.Vector3 };
  /** Strength of the caustic pattern (sunlight, clear sky). */
  uwCaustic: { value: number };
  /** The eye's colour constancy: lit surfaces get back some of the colours the water took. */
  uwAdapt: { value: THREE.Vector3 };
}

export function createWaterUniforms(): WaterUniforms {
  return {
    uwTime: { value: 0 },
    uwOn: { value: 0 },
    uwKd: { value: new THREE.Vector3(0.4, 0.065, 0.04) },
    uwSigma: { value: new THREE.Vector3(0.45, 0.1, 0.08) },
    uwBase: { value: new THREE.Vector3(0.02, 0.2, 0.3) },
    uwSunCol: { value: new THREE.Vector3(1, 1, 1) },
    uwSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uwCaustic: { value: 1 },
    uwAdapt: { value: new THREE.Vector3(1, 1, 1) },
  };
}

/** Declarations and helpers, for any shader that has the water uniforms. */
export const WATER_GLSL = /* glsl */ `
  uniform float uwTime;
  uniform float uwOn;
  uniform vec3 uwKd;
  uniform vec3 uwSigma;
  uniform vec3 uwBase;
  uniform vec3 uwSunCol;
  uniform vec3 uwSunDir;
  uniform float uwCaustic;
  uniform vec3 uwAdapt;

  vec2 uwHash2(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }
  // Distance to the nearest edge between moving cells: caustics are the bright seams where
  // the wavy surface focuses sunlight, which this network of thin bright lines resembles.
  float uwEdge(vec2 p, float t) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    float d1 = 9.0;
    float d2 = 9.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 g = vec2(float(x), float(y));
        vec2 o = uwHash2(i + g);
        o = 0.5 + 0.42 * sin(t * (0.55 + 0.5 * o.yx) + 6.2831 * o);
        vec2 r = g + o - f;
        float d = dot(r, r);
        d2 = min(d2, max(d1, d));
        d1 = min(d1, d);
      }
    }
    return sqrt(d2) - sqrt(d1);
  }
  // Caustic brightness at a point on the sea floor (averages about 1). Deeper down the
  // pattern grows softer and wider, as the focus of each wave is passed.
  vec3 uwCausticAt(vec2 p, float depth) {
    float blur = clamp(depth / 22.0, 0.0, 1.0);
    float k = mix(11.0, 3.5, blur);
    float s = mix(0.75, 0.42, blur);
    float t = uwTime * 0.9;
    // Waves are curved, so are their focal lines: bend the network with a slow warp.
    vec2 q = p * s;
    q += vec2(sin(q.y * 1.7 + t * 0.6) + sin(q.y * 0.6 - t * 0.4), cos(q.x * 1.5 - t * 0.5) + cos(q.x * 0.7 + t * 0.3)) * 0.22;
    // A little dispersion: the colours separate slightly at the seams.
    float e1 = uwEdge(q, t);
    float e2 = uwEdge(q * 1.53 + 7.3, t * 1.27 + 3.0);
    float er = uwEdge(q * 1.012 + 0.015, t);
    float c = exp(-e1 * k) + 0.7 * exp(-e2 * k * 1.15);
    float cr = exp(-er * k) + 0.7 * exp(-e2 * k * 1.12);
    vec3 col = vec3(cr, c, c * 1.03);
    return 0.5 + col * mix(1.3, 0.8, blur);
  }
  // The water's own glow seen along a direction, at the camera's depth.
  vec3 uwInscatter(vec3 dir, float camDepth) {
    vec3 down = exp(-uwKd * max(camDepth, 0.0));
    float up = smoothstep(-0.95, 0.95, dir.y);
    vec3 glow = uwBase * down * mix(0.18, 1.25, up * up);
    float g = 0.82;
    float cosT = dot(dir, uwSunDir);
    float hg = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * cosT, 1.5);
    glow += uwSunCol * hg * 0.012 * exp(-uwKd * max(camDepth, 0.0) / max(uwSunDir.y, 0.3));
    return glow;
  }
`;

// Added after three's lighting: sunlight and skylight below sea level, as they arrive after
// crossing the water above.
const LIGHT_GLSL = /* glsl */ `
  #ifndef UW_NO_LIGHT
  {
    vec3 uwP = cameraPosition + transpose(mat3(viewMatrix)) * (-vViewPosition);
    float uwD = -uwP.y;
    if (uwD > 0.0) {
      float sunPath = uwD / max(uwSunDir.y, 0.3);
      vec3 sunT = exp(-uwKd * sunPath);
      vec3 ambT = exp(-uwKd * uwD * 1.25);
      vec2 cp = uwP.xz - uwSunDir.xz / max(uwSunDir.y, 0.3) * uwD;
      vec3 uwN = transpose(mat3(viewMatrix)) * normal;
      // On steep faces the pattern smears into streaks, and thin swaying blades blur it anyway.
      float flatness = mix(0.2, 1.0, smoothstep(0.15, 0.75, abs(uwN.y)));
      float near = smoothstep(0.0, 0.7, uwD) * (1.0 - smoothstep(60.0, 140.0, length(vViewPosition))) * flatness;
      vec3 caustic = mix(vec3(1.0), uwCausticAt(cp, uwD), uwCaustic * near);
      reflectedLight.directDiffuse *= sunT * caustic;
      reflectedLight.directSpecular *= sunT;
      // Underwater the light comes from above: tops are lit, undersides dim.
      float upness = mix(1.0, 0.35 + 0.65 * clamp(uwN.y * 0.5 + 0.5, 0.0, 1.0), smoothstep(0.0, 2.0, uwD));
      // Light scattered down through water is sun and sky mixed: much more neutral than the blue sky.
      float uwAmbL = dot(reflectedLight.indirectDiffuse, vec3(0.2126, 0.7152, 0.0722));
      reflectedLight.indirectDiffuse = mix(reflectedLight.indirectDiffuse, vec3(uwAmbL), smoothstep(0.0, 1.5, uwD) * 0.75);
      reflectedLight.indirectDiffuse *= ambT * upness;
      reflectedLight.indirectSpecular *= ambT * mix(1.0, 0.3, smoothstep(0.0, 2.0, uwD));
      if (uwOn > 0.5) {
        reflectedLight.directDiffuse *= uwAdapt;
        reflectedLight.directSpecular *= uwAdapt;
        reflectedLight.indirectDiffuse *= uwAdapt;
        reflectedLight.indirectSpecular *= uwAdapt;
      }
    }
  }
  #endif
`;

// Replaces three's fog while the camera is under the sea.
const FOG_GLSL = /* glsl */ `
  if (uwOn > 0.5) {
    vec3 uwP = cameraPosition + transpose(mat3(viewMatrix)) * (-vViewPosition);
    vec3 uwV = uwP - cameraPosition;
    float uwDist = length(uwV);
    vec3 uwDir = uwV / max(uwDist, 1e-4);
    // Only the part of the path that is in the water.
    if (uwDir.y > 0.0 && uwP.y > 0.0) uwDist = min(uwDist, -cameraPosition.y / uwDir.y);
    vec3 uwT = exp(-uwSigma * uwDist);
    gl_FragColor.rgb = gl_FragColor.rgb * uwT + uwInscatter(uwDir, -cameraPosition.y) * (1.0 - uwT);
  } else {
    #include <fog_fragment>
  }
`;

/** The one set of water uniforms every lit material shares. */
export const waterUniforms = createWaterUniforms();

type Hook = (shader: THREE.WebGLProgramParametersWithUniforms, renderer: THREE.WebGLRenderer) => void;

/**
 * Adds the sea to every lit material. Installed when this module loads, which world.ts makes
 * happen before any material is created; materials keep their own onBeforeCompile, and this
 * runs after it.
 */
function installUnderwaterShading() {
  const store = new WeakMap<THREE.Material, Hook>();
  const noop: Hook = () => {};
  noop.toString = () => "";
  const wrap = (material: THREE.Material, fn: Hook): Hook => {
    const wrapped: Hook = (shader, renderer) => {
      fn.call(material, shader, renderer);
      inject(shader, waterUniforms);
    };
    // three caches programs by this text when there's no customProgramCacheKey.
    wrapped.toString = () => fn.toString();
    return wrapped;
  };
  Object.defineProperty(THREE.Material.prototype, "onBeforeCompile", {
    configurable: true,
    get(this: THREE.Material) {
      let fn = store.get(this);
      if (!fn) {
        fn = wrap(this, noop);
        store.set(this, fn);
      }
      return fn;
    },
    set(this: THREE.Material, fn: Hook) {
      store.set(this, wrap(this, fn));
    },
  });
}
installUnderwaterShading();

function inject(shader: THREE.WebGLProgramParametersWithUniforms, uniforms: WaterUniforms) {
  const fs = shader.fragmentShader;
  if (!fs.includes("#include <lights_fragment_end>") || !fs.includes("vViewPosition")) return;
  if (fs.includes("uwCausticAt")) return;
  Object.assign(shader.uniforms, uniforms);
  shader.fragmentShader = fs
    .replace("#include <common>", `#include <common>\n${WATER_GLSL}`)
    .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>\n${LIGHT_GLSL}`)
    .replace("#include <fog_fragment>", FOG_GLSL);
}

// ---------- Water types ----------

const TROPICAL = {
  kd: new THREE.Vector3(0.3, 0.055, 0.032),
  sigma: new THREE.Vector3(0.34, 0.08, 0.065),
  albedo: new THREE.Vector3(0.006, 0.075, 0.13),
};
const TEMPERATE = {
  kd: new THREE.Vector3(0.42, 0.1, 0.16),
  sigma: new THREE.Vector3(0.46, 0.15, 0.2),
  albedo: new THREE.Vector3(0.01, 0.085, 0.075),
};
const POLAR = {
  kd: new THREE.Vector3(0.4, 0.085, 0.09),
  sigma: new THREE.Vector3(0.44, 0.12, 0.12),
  albedo: new THREE.Vector3(0.008, 0.08, 0.1),
};

export interface WaterType {
  kd: THREE.Vector3;
  sigma: THREE.Vector3;
  albedo: THREE.Vector3;
}

/** Clear blue in the tropics, greener and murkier in temperate seas. */
export function waterTypeFor(temperature: number, out: WaterType) {
  const warm = THREE.MathUtils.smoothstep(temperature, 0.5, 0.66);
  const cold = THREE.MathUtils.smoothstep(temperature, 0.3, 0.12);
  for (const key of ["kd", "sigma", "albedo"] as const) {
    out[key].copy(TEMPERATE[key]).lerp(TROPICAL[key], warm).lerp(POLAR[key], cold);
  }
  return out;
}

export function newWaterType(): WaterType {
  return { kd: new THREE.Vector3(), sigma: new THREE.Vector3(), albedo: new THREE.Vector3() };
}

// ---------- Waves (the same swell the water shader draws) ----------

const SWELL: [number, number, number, number][] = [
  [0.94, 0.34, 0.045, 0.75],
  [0.72, -0.69, 0.07, 0.45],
  [0.99, 0.12, 0.11, 0.28],
  [0.4, 0.92, 0.16, 0.16],
];

/** Swell amplitude for water of this depth in this wind (open sea only). */
export function swellAmplitude(depth: number, wind: number) {
  return THREE.MathUtils.smoothstep(depth, 0.3, 7) * (0.25 + wind * 1.1);
}

export interface SwellSample {
  height: number;
  dx: number;
  dz: number;
  /** Orbital motion of the water at a depth: horizontal x, z and vertical displacement. */
  ox: number;
  oy: number;
  oz: number;
}

/**
 * Surface height and slope of the swell at a point, and the orbital displacement of the
 * water `below` metres under the surface (it dies away as e^(−k·depth) for each wave).
 */
export function swellAt(x: number, z: number, t: number, amp: number, below: number, out: SwellSample) {
  out.height = out.dx = out.dz = out.ox = out.oy = out.oz = 0;
  for (const [dx, dz, k, a0] of SWELL) {
    const a = a0 * amp;
    const w = Math.sqrt(9.81 * k);
    const phase = (dx * x + dz * z) * k - w * t;
    const s = Math.sin(phase);
    const c = Math.cos(phase);
    out.height += a * s;
    out.dx += a * k * dx * c;
    out.dz += a * k * dz * c;
    const decay = a * Math.exp(-k * Math.max(0, below));
    out.ox += decay * dx * c;
    out.oz += decay * dz * c;
    out.oy += decay * s;
  }
  return out;
}
