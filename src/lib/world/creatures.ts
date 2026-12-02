// Animal bodies, built procedurally as smooth skinned meshes: a lofted torso, neck and head,
// legs with their real joints (shoulder, elbow, knee, fetlock in front; hip, stifle, hock,
// fetlock behind), ears, tails, horns and antlers, all bound to a skeleton and animated with
// proper gaits. Markings are painted per vertex; zebra stripes, giraffe patches and fine fur
// detail are drawn in the shader.
import * as THREE from "three";
import { featherTextures, type FeatherKind } from "./textures";

export type Rgb = [number, number, number];

export function lin(hex: number): Rgb {
  const c = new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
  return [c.r, c.g, c.b];
}

export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.min(1, Math.max(0, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

export function shade(c: Rgb, k: number): Rgb {
  return [c[0] * k, c[1] * k, c[2] * k];
}

export const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Body regions, stored per vertex for painting and patterns. */
export const R = {
  torso: 0,
  neck: 1,
  head: 2,
  frontLeg: 3,
  hindLeg: 4,
  tail: 5,
  ear: 6,
  horn: 7,
  eye: 8,
  mane: 9,
  trunk: 10,
  tusk: 11,
  wing: 12,
  bill: 13,
  fin: 14,
  foot: 15,
} as const;

export type Paint = (p: THREE.Vector3, n: THREE.Vector3, region: number, t: number) => Rgb;

type Weights = [number, number][];

export interface Ring {
  c: THREE.Vector3;
  /** Half-width, and extents above and below the axis (in the ring's own up direction). */
  w: number;
  up: number;
  down: number;
}

/** Collects a skinned mesh: vertices with bone weights, body region and position along the part. */
export class Skin {
  positions: number[] = [];
  parts: number[] = [];
  skinIndex: number[] = [];
  skinWeight: number[] = [];
  uvs: number[] = [];
  groups: number[][] = [[], [], []];
  bones: THREE.Bone[] = [];
  boneAt: THREE.Vector3[] = [];

  get count() {
    return this.positions.length / 3;
  }

  bone(parent: number, at: THREE.Vector3) {
    const b = new THREE.Bone();
    if (parent >= 0) {
      b.position.copy(at).sub(this.boneAt[parent]);
      this.bones[parent].add(b);
    } else b.position.copy(at);
    this.bones.push(b);
    this.boneAt.push(at.clone());
    return this.bones.length - 1;
  }

  vertex(p: THREE.Vector3, weights: Weights, region: number, t: number, u = 0, v = 0) {
    this.positions.push(p.x, p.y, p.z);
    this.parts.push(region, t);
    this.uvs.push(u, v);
    const sorted = weights.filter(([, w]) => w > 0.001).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const total = sorted.reduce((s, [, w]) => s + w, 0) || 1;
    for (let i = 0; i < 4; i++) {
      this.skinIndex.push(sorted[i] ? sorted[i][0] : 0);
      this.skinWeight.push(sorted[i] ? sorted[i][1] / total : 0);
    }
    return this.count - 1;
  }

  tri(a: number, b: number, c: number, group = 0) {
    this.groups[group].push(a, b, c);
  }

  build(materials: THREE.Material[], paint: Paint) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute("part", new THREE.Float32BufferAttribute(this.parts, 2));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2));
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(this.skinIndex, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(this.skinWeight, 4));
    const index: number[] = [];
    this.groups.forEach((list, i) => {
      if (!list.length) return;
      g.addGroup(index.length, list.length, i);
      index.push(...list);
    });
    g.setIndex(index);
    g.computeVertexNormals();
    const colors = new Float32Array(this.count * 3);
    const p = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let i = 0; i < this.count; i++) {
      p.fromBufferAttribute(g.attributes.position, i);
      n.fromBufferAttribute(g.attributes.normal, i);
      const c = paint(p, n, this.parts[i * 2], this.parts[i * 2 + 1]);
      colors[i * 3] = c[0];
      colors[i * 3 + 1] = c[1];
      colors[i * 3 + 2] = c[2];
    }
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    g.computeBoundingSphere();
    const mesh = new THREE.SkinnedMesh(g, materials);
    mesh.add(this.bones[0]);
    mesh.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(this.bones));
    const sphere = g.boundingSphere!.clone();
    sphere.radius *= 1.4;
    mesh.boundingSphere = sphere;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    // Cut-out feathers need three's own per-material depth variants for their shadows.
    if (!materials.some((m) => m.alphaTest > 0)) mesh.customDepthMaterial = creatureDepth;
    return mesh;
  }
}

/**
 * One depth material for every creature's shadow. Three's shared depth material
 * otherwise flips between its skinned and unskinned programs for each object in
 * the shadow pass, which costs far more than drawing the animals.
 */
export const creatureDepth = new THREE.MeshDepthMaterial();

/**
 * Loft a closed surface through a series of elliptical rings. Ring frames follow the path; `refUp`
 * sets which way is "up" on each ring (the back of a torso, the front of a leg).
 */
export function loft(
  skin: Skin,
  rings: Ring[],
  radial: number,
  refUp: THREE.Vector3,
  weigh: (t: number, p: THREE.Vector3) => Weights,
  region: number,
  options: { group?: number; capStart?: boolean; capEnd?: boolean; uv?: (t: number, a: number) => [number, number]; power?: number } = {},
) {
  const e = 2 / (options.power ?? 2);
  const n = rings.length;
  const group = options.group ?? 0;
  const lengths = [0];
  for (let k = 1; k < n; k++) lengths.push(lengths[k - 1] + rings[k].c.distanceTo(rings[k - 1].c));
  const total = lengths[n - 1] || 1;
  const start = skin.count;
  let prevS: THREE.Vector3 | null = null;
  const frames: { T: THREE.Vector3; t: number }[] = [];
  const p = new THREE.Vector3();
  for (let k = 0; k < n; k++) {
    const T = rings[Math.min(k + 1, n - 1)].c.clone().sub(rings[Math.max(k - 1, 0)].c).normalize();
    let S = new THREE.Vector3().crossVectors(refUp, T);
    if (S.lengthSq() < 1e-6) S = new THREE.Vector3(1, 0, 0);
    S.normalize();
    if (prevS && S.dot(prevS) < 0) S.negate();
    prevS = S;
    const U = new THREE.Vector3().crossVectors(T, S).normalize();
    const t = lengths[k] / total;
    frames.push({ T, t });
    const ring = rings[k];
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const sn = Math.sign(Math.sin(a)) * Math.pow(Math.abs(Math.sin(a)), e);
      const cs = Math.sign(Math.cos(a)) * Math.pow(Math.abs(Math.cos(a)), e);
      p.copy(ring.c).addScaledVector(S, sn * ring.w).addScaledVector(U, cs * (cs >= 0 ? ring.up : ring.down));
      const [u, v] = options.uv ? options.uv(t, j / radial) : [0, 0];
      skin.vertex(p, weigh(t, p), region, t, u, v);
    }
  }
  for (let k = 0; k < n - 1; k++) {
    for (let j = 0; j < radial; j++) {
      const a = start + k * radial + j;
      const b = start + k * radial + ((j + 1) % radial);
      skin.tri(a, a + radial, b, group);
      skin.tri(b, a + radial, b + radial, group);
    }
  }
  if (options.capStart !== false) {
    const r0 = rings[0];
    const pole = skin.vertex(r0.c.clone().addScaledVector(frames[0].T, -Math.min(r0.w, r0.up) * 0.5), weigh(0, r0.c), region, 0);
    for (let j = 0; j < radial; j++) skin.tri(pole, start + j, start + ((j + 1) % radial), group);
  }
  if (options.capEnd !== false) {
    const rl = rings[n - 1];
    const base = start + (n - 1) * radial;
    const pole = skin.vertex(rl.c.clone().addScaledVector(frames[n - 1].T, Math.min(rl.w, rl.up) * 0.5), weigh(1, rl.c), region, 1);
    for (let j = 0; j < radial; j++) skin.tri(pole, base + ((j + 1) % radial), base + j, group);
  }
}

/** A round tube along a path (horns, antlers, tails, trunks, legs of birds). */
export function tubeAlong(skin: Skin, points: THREE.Vector3[], radii: number[], radial: number, refUp: THREE.Vector3, weigh: (t: number, p: THREE.Vector3) => Weights, region: number, flat = 1, group = 0) {
  loft(skin, points.map((c, i) => ({ c, w: radii[i] * flat, up: radii[i], down: radii[i] })), radial, refUp, weigh, region, { group });
}

/**
 * Join closed outlines (each with the same number of points, wound like a loft ring: from the
 * ring's "up" towards its side) into a closed surface, for manes and other non-elliptical parts.
 */
export function sweep(skin: Skin, sections: THREE.Vector3[][], weigh: (t: number, p: THREE.Vector3) => Weights, region: number, group = 0) {
  const m = sections[0].length;
  const start = skin.count;
  const last = sections.length - 1;
  sections.forEach((section, k) => section.forEach((p) => skin.vertex(p, weigh(k / last, p), region, k / last)));
  for (let k = 0; k < last; k++) {
    for (let j = 0; j < m; j++) {
      const a = start + k * m + j;
      const b = start + k * m + ((j + 1) % m);
      skin.tri(a, a + m, b, group);
      skin.tri(b, a + m, b + m, group);
    }
  }
  const centroid = (section: THREE.Vector3[]) => section.reduce((c, p) => c.add(p), new THREE.Vector3()).multiplyScalar(1 / section.length);
  const p0 = skin.vertex(centroid(sections[0]), weigh(0, sections[0][0]), region, 0);
  for (let j = 0; j < m; j++) skin.tri(p0, start + j, start + ((j + 1) % m), group);
  const base = start + last * m;
  const p1 = skin.vertex(centroid(sections[last]), weigh(1, sections[last][0]), region, 1);
  for (let j = 0; j < m; j++) skin.tri(p1, base + ((j + 1) % m), base + j, group);
}

/** Blend between consecutive bones at joint positions along a part (0..1), over +-blend. */
export function jointWeights(t: number, joints: number[], bones: number[], blend: number): Weights {
  for (let i = 0; i < joints.length; i++) {
    if (t < joints[i] - blend) return [[bones[i], 1]];
    if (t < joints[i] + blend) {
      const k = smooth(joints[i] - blend, joints[i] + blend, t);
      return [[bones[i], 1 - k], [bones[i + 1], k]];
    }
  }
  return [[bones[bones.length - 1], 1]];
}

export const only = (bone: number) => (): Weights => [[bone, 1]];

/** Points along a quadratic Bezier, for horns, tails and necks. */
export function curve(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, n: number) {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    out.push(new THREE.Vector3().addScaledVector(a, (1 - t) * (1 - t)).addScaledVector(b, 2 * t * (1 - t)).addScaledVector(c, t * t));
  }
  return out;
}

// ---------- Materials ----------

const COAT_GLSL = /* glsl */ `
  varying vec3 vRest;
  varying vec3 vRestN;
  varying vec2 vPart;
  float cHash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float cNoise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(cHash(i), cHash(i + vec3(1, 0, 0)), f.x), mix(cHash(i + vec3(0, 1, 0)), cHash(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(cHash(i + vec3(0, 0, 1)), cHash(i + vec3(1, 0, 1)), f.x), mix(cHash(i + vec3(0, 1, 1)), cHash(i + vec3(1, 1, 1)), f.x), f.y),
      f.z);
  }
  vec3 cVoronoi(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    float f1 = 9.0;
    float f2 = 9.0;
    float id = 0.0;
    for (int k = -1; k <= 1; k++)
    for (int j = -1; j <= 1; j++)
    for (int h = -1; h <= 1; h++) {
      vec3 g = vec3(float(h), float(j), float(k));
      vec3 o = vec3(cHash(i + g), cHash(i + g + 17.3), cHash(i + g + 41.7)) * 0.8 + 0.1;
      float d = length(g + o - f);
      if (d < f1) { f2 = f1; f1 = d; id = cHash(i + g + 7.1); }
      else if (d < f2) { f2 = d; }
    }
    return vec3(f1, f2, id);
  }
`;

export type Pattern = "none" | "zebra" | "giraffe" | "spots" | "pleats";
export type Surface = "fur" | "coat" | "skin" | "scales" | "smooth" | "feather";

const coatCache = new Map<string, THREE.Material>();

/**
 * Sunlit ground throws light back up onto bellies, the undersides of heads and underwings, which
 * the sky map alone leaves black. Added to the diffuse light after the environment map.
 */
const GROUND_BOUNCE = `
#if NUM_DIR_LIGHTS > 0
{
  vec3 upV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
  float below = 0.5 - 0.5 * dot( geometryNormal, upV );
  vec3 sunOnGround = directionalLights[ 0 ].color * saturate( dot( directionalLights[ 0 ].direction, upV ) );
  irradiance += sunOnGround * vec3( 0.19, 0.21, 0.14 ) * below * below;
}
#endif
`;

/** Fur, hide or skin, with optional painted-in pattern. */
export function coatMaterial(pattern: Pattern, surface: Surface) {
  const key = `${pattern}|${surface}`;
  const cached = coatCache.get(key);
  if (cached) return cached;
  const furry = surface === "fur" || surface === "coat";
  const material = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: surface === "smooth" ? 0.38 : surface === "scales" ? 0.4 : surface === "coat" ? 0.6 : furry ? 0.9 : surface === "feather" ? 0.82 : 0.8,
    metalness: 0,
    sheen: surface === "coat" ? 0.14 : furry ? 0.22 : surface === "feather" ? 0.12 : 0,
    sheenRoughness: 0.65,
    sheenColor: new THREE.Color(0.7, 0.66, 0.6),
    clearcoat: surface === "smooth" ? 0.4 : 0,
    clearcoatRoughness: 0.35,
  });
  // The sky lights the shaded side as it does the plants, but hair scatters rather than mirrors:
  // the sky's reflection is cut back separately (below), or dark coats turn grey in sunlight.
  material.envMapIntensity = 0.8;
  const skyReflection = (surface === "smooth" ? 0.6 : 0.35) / 0.8;
  material.specularIntensity = surface === "smooth" ? 0.9 : surface === "scales" ? 0.8 : surface === "coat" ? 0.55 : surface === "skin" ? 0.45 : 0.3;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 part;\nvarying vec3 vRest;\nvarying vec3 vRestN;\nvarying vec2 vPart;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRest = position;\nvRestN = normal;\nvPart = part;");
    let pat = "";
    if (pattern === "zebra") {
      // Plains zebra: broad vertical body stripes turning oblique over the haunch, rings round
      // the legs, narrow stripes on the face, a black muzzle.
      pat = `{
        float region = floor(vPart.x + 0.5);
        float t = vPart.y;
        float phi;
        if (region < 0.5) {
          float body = vRest.z * 9.0 + 0.35 * sin(vRest.y * 6.0) + 0.15 * cNoise(vRest * 4.0);
          float rump = vRest.y * 7.5 - vRest.z * 3.5;
          phi = mix(body, rump, smoothstep(-0.25, -0.5, vRest.z));
        } else if (region < 1.5 || region > 8.5 && region < 9.5) {
          phi = t * 9.0 + 0.2 * cNoise(vRest * 5.0);
        } else if (region < 2.5 || region > 5.5 && region < 6.5) {
          phi = t * 11.0 + vRest.x * 2.0;
        } else if (region < 4.5) {
          phi = vRest.y * 12.0 + 0.1 * cNoise(vRest * 9.0);
        } else {
          phi = t * 7.0;
        }
        float s = sin(phi * 6.2831853);
        float aa = fwidth(s) * 1.2;
        float black = smoothstep(-aa, aa, s + 0.05);
        if (region > 1.5 && region < 2.5) black = max(black, smoothstep(0.84, 0.88, t));
        if (region > 4.5 && region < 5.5) black = max(black, smoothstep(0.6, 0.7, t));
        if ((region > 2.5 && region < 4.5) && vRest.y < 0.09) black = 1.0;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.018, 0.016, 0.015), black);
      }`;
    } else if (pattern === "giraffe") {
      // Giraffe: chestnut patches separated by a net of pale lines, smaller on the neck and
      // head, fading out down the legs.
      pat = `{
        float region = floor(vPart.x + 0.5);
        float scale = region < 0.5 ? 4.2 : region < 1.5 ? 5.5 : region < 2.5 ? 10.0 : 6.5;
        vec3 v = cVoronoi(vRest * scale + vec3(0.0, 0.0, region * 3.1));
        float edge = v.y - v.x;
        float aa = fwidth(edge);
        float blot = smoothstep(0.07, 0.07 + aa * 1.5, edge + 0.04 * (cNoise(vRest * 30.0) - 0.5));
        vec3 brown = mix(vec3(0.16, 0.055, 0.016), vec3(0.3, 0.12, 0.035), v.z);
        float fade = (region > 2.5 && region < 4.5) ? smoothstep(0.7, 1.3, vRest.y) : 1.0;
        if (region > 4.5) fade = 0.0;
        diffuseColor.rgb = mix(diffuseColor.rgb, brown, blot * fade);
      }`;
    } else if (pattern === "spots") {
      // Trout: small round dark spots over the back and upper flanks, thinning out below.
      pat = `{
        vec3 v = cVoronoi(vRest * 70.0);
        float r = 0.17 + 0.12 * v.z;
        float aa = fwidth(v.x);
        float spot = 1.0 - smoothstep(r - aa, r + aa, v.x);
        float upper = smoothstep(-0.012, 0.02, vRest.y);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.12, 0.1, 0.09), spot * upper * step(v.z, 0.75));
      }`;
    } else if (pattern === "pleats") {
      // Rorqual: the long grooves running back from the chin along the throat and belly.
      pat = `{
        float under = smoothstep(-0.25, -0.6, normalize(vRestN).y) * smoothstep(-0.5, 1.0, vRest.z) * (1.0 - smoothstep(5.6, 6.2, vRest.z));
        float groove = smoothstep(0.7, 1.0, abs(sin(vRest.x * 19.0 + vRest.z * 0.12)));
        diffuseColor.rgb *= 1.0 - groove * under * 0.5;
      }`;
    }
    const detail =
      surface === "coat"
        ? "float furN = cNoise(vRest * vec3(140.0, 140.0, 45.0)) * 0.6 + cNoise(vRest * 300.0) * 0.4; diffuseColor.rgb *= 0.93 + 0.14 * furN * detailFade + 0.07 * (1.0 - detailFade);"
        : surface === "fur"
        ? "float furN = cNoise(vRest * vec3(95.0, 95.0, 30.0)) * 0.6 + cNoise(vRest * 210.0) * 0.4; diffuseColor.rgb *= 0.86 + 0.26 * furN * detailFade + 0.13 * (1.0 - detailFade);"
        : surface === "skin"
          ? "float creases = 1.0 - smoothstep(0.0, 0.12, abs(sin(vRest.y * 38.0 + cNoise(vRest * 7.0) * 7.0))); float furN = cNoise(vRest * 60.0) * 0.5 + creases; diffuseColor.rgb *= 1.0 - creases * 0.28 * detailFade;"
          : surface === "scales"
            ? "float furN = cNoise(vRest * 160.0); diffuseColor.rgb *= 0.92 + 0.16 * furN * detailFade;"
            : surface === "feather"
              ? "float furN = cNoise(vRest * vec3(260.0, 260.0, 90.0)) * 0.7; diffuseColor.rgb *= 0.92 + 0.16 * furN * detailFade;"
              : "float furN = cNoise(vRest * 40.0) * 0.3;";
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${COAT_GLSL}`)
      .replace(
        "#include <lights_fragment_maps>",
        THREE.ShaderChunk.lights_fragment_maps
          .replace("radiance += iblRadiance;", `radiance += iblRadiance * ${skyReflection.toFixed(3)};`)
          .replace(
            "clearcoatRadiance += getIBLRadiance( geometryViewDir, geometryClearcoatNormal, material.clearcoatRoughness );",
            `clearcoatRadiance += getIBLRadiance( geometryViewDir, geometryClearcoatNormal, material.clearcoatRoughness ) * ${skyReflection.toFixed(3)};`,
          ) + GROUND_BOUNCE,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float detailFade = 1.0 - smoothstep(6.0, 40.0, length(vViewPosition));
        ${pat}
        ${detail}`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        {
          float bumpH = furN * detailFade;
          vec3 dpdx = dFdx(-vViewPosition);
          vec3 dpdy = dFdy(-vViewPosition);
          float dhdx = dFdx(bumpH);
          float dhdy = dFdy(bumpH);
          vec3 r1 = cross(dpdy, normal);
          vec3 r2 = cross(normal, dpdx);
          float det = dot(dpdx, r1);
          vec3 grad = sign(det) * (dhdx * r1 + dhdy * r2);
          normal = normalize(abs(det) * normal - grad * ${surface === "skin" ? "0.004" : "0.0015"});
        }`,
      );
  };
  material.customProgramCacheKey = () => `coat|${key}`;
  coatCache.set(key, material);
  return material;
}

export const glossMaterial = new THREE.MeshStandardMaterial({ color: 0x0b0806, roughness: 0.12, metalness: 0 });
export const hornMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0 });

const wingCache = new Map<FeatherKind, THREE.Material>();

/** Feathered wings: painted upper and under sides, cut out round the feather tips. */
export function wingMaterial(kind: FeatherKind) {
  const cached = wingCache.get(kind);
  if (cached) return cached;
  const { upper, under } = featherTextures(kind);
  const material = new THREE.MeshStandardMaterial({ map: upper, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.8, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uUnder = { value: under };
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uUnder;")
      .replace(
        "#include <map_fragment>",
        THREE.ShaderChunk.map_fragment.replace("texture2D( map, vMapUv )", "( gl_FrontFacing ? texture2D( map, vMapUv ) : texture2D( uUnder, vMapUv ) )"),
      )
      .replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\nnormal = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);")
      .replace("#include <lights_fragment_maps>", `#include <lights_fragment_maps>\n${GROUND_BOUNCE}`);
  };
  material.customProgramCacheKey = () => "wing";
  wingCache.set(kind, material);
  return material;
}

// ---------- Creatures ----------

export interface Anim {
  dt: number;
  time: number;
  /** Ground speed, m/s. */
  speed: number;
  /** 0 walking .. 1 full gallop. */
  run: number;
  /** 0 head up .. 1 head down feeding. */
  graze: number;
  /** Per-animal random offset. */
  seed: number;
  /** Instance scale (strides scale with it). */
  scale: number;
  /** Birds: 0 gliding .. 1 flapping; -1 wings folded. */
  flap?: number;
}

/**
 * A species body, built once. `rig` attaches an animator to a clone's own bones (the clone shares
 * the geometry and materials), so a herd of twenty costs one build.
 */
export interface Template {
  mesh: THREE.SkinnedMesh;
  rig(bones: THREE.Bone[]): (a: Anim) => void;
}

const UP = new THREE.Vector3(0, 1, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);

type Foot = "hoof" | "paw" | "pad" | "column" | "plantigrade" | "hare";

export interface QuadSpec {
  /** Height at the withers and the croup, body length (shoulder to buttock), chest depth, half-width. */
  withers: number;
  croup: number;
  length: number;
  depth: number;
  width: number;
  /** Belly tuck-up (1 normal, more for slim runners). */
  tuck?: number;
  neck: { length: number; angle: number; angleEnd: number; thick: number; width: number; top: number; crest?: number };
  head: { length: number; width: number; height: number; angle: number; muzzle: number; jowl?: number; drop?: number; brow?: number; eye?: number };
  ears?: { length: number; width: number; out: number; back: number; round?: boolean };
  legs: { thigh: number; arm: number; cannon: number; knee: number; hock: number; fetlock: number; foot: Foot; spread: number };
  tail: { length: number; base: number; tip: number; hang: number; bushy?: boolean };
  hump?: { z: number; height: number; length: number };
  /** Cross-section of the barrel: 2 is an ellipse, higher is squarer. */
  roundness?: number;
  gait: "walk" | "pace" | "hop";
  /** Neck base, mid-neck and head angles when feeding; worked out to reach the ground if not given. */
  graze?: [number, number, number];
  surface: Surface;
  pattern?: Pattern;
  paint: Paint;
  extras?: (q: QuadBuild) => void;
}

/** What extras (horns, antlers, manes, trunks) need to attach to. */
export interface QuadBuild {
  skin: Skin;
  spec: QuadSpec;
  bones: Record<string, number>;
  /** Poll (top of the head behind the ears), head axis, head's dorsal direction and side. */
  poll: THREE.Vector3;
  headDir: THREE.Vector3;
  headUp: THREE.Vector3;
  /** Points along the neck's dorsal line, base to poll, and the neck's rings. */
  neckTop: THREE.Vector3[];
  neckRings: Ring[];
  /** Point on the head axis at fraction s of its length. */
  headAt(s: number): THREE.Vector3;
  /** Extra per-frame animation. */
  onAnimate?: (a: Anim, bones: THREE.Bone[]) => void;
}

export function quadruped(spec: QuadSpec): Template {
  const skin = new Skin();
  const { withers: W, croup: H, length: L, depth: D, width: B } = spec;
  const tuck = spec.tuck ?? 1;

  // ----- Skeleton -----
  const bodyY = (W + H) / 2 - D * 0.45;
  const root = skin.bone(-1, new THREE.Vector3(0, 0, 0));
  const body = skin.bone(root, new THREE.Vector3(0, bodyY, 0));
  const pelvis = skin.bone(body, new THREE.Vector3(0, H - D * 0.35, -0.3 * L));
  const chest = skin.bone(body, new THREE.Vector3(0, W - D * 0.45, 0.28 * L));

  // Neck path: an arc from the base (inside the shoulders) to the poll.
  const neckBase = new THREE.Vector3(0, W - D * 0.32, 0.4 * L);
  const neckPts: THREE.Vector3[] = [neckBase.clone()];
  {
    const steps = 8;
    const p = neckBase.clone();
    for (let i = 1; i <= steps; i++) {
      const a = THREE.MathUtils.lerp(spec.neck.angle, spec.neck.angleEnd, (i - 0.5) / steps);
      p.add(new THREE.Vector3(0, Math.sin(a), Math.cos(a)).multiplyScalar(spec.neck.length / steps));
      neckPts.push(p.clone());
    }
  }
  const poll = neckPts[neckPts.length - 1].clone();
  const neck1 = skin.bone(chest, neckBase);
  const neck2 = skin.bone(neck1, neckPts[4]);
  const head = skin.bone(neck2, poll);
  const tailRoot = new THREE.Vector3(0, H - D * 0.2, -0.52 * L);
  const tail1 = skin.bone(pelvis, tailRoot);
  const tailDir = new THREE.Vector3(0, -Math.sin(spec.tail.hang), -Math.cos(spec.tail.hang));
  const tail2 = skin.bone(tail1, tailRoot.clone().addScaledVector(tailDir, spec.tail.length * 0.45));

  // ----- Torso -----
  const back = (f: number) => {
    // f: 0 at the buttock, 1 at the point of the shoulder.
    let y = THREE.MathUtils.lerp(H, W, smooth(0.15, 0.85, f));
    y -= Math.sin(Math.PI * f) * D * 0.04;
    if (spec.hump) {
      const z = (f - 0.5) * L;
      y += spec.hump.height * Math.exp(-Math.pow((z - spec.hump.z) / (spec.hump.length * 0.45), 2));
    }
    return y;
  };
  const belly = (f: number) => {
    const chestLow = W - D;
    const flank = H - D * (0.78 - 0.12 * (tuck - 1));
    return THREE.MathUtils.lerp(flank, chestLow, smooth(0.2, 0.7, f)) - Math.sin(Math.PI * f) * D * 0.05;
  };
  const torsoStations: [number, number, number][] = [
    // f, width factor, depth factor (how much of back..belly the section spans)
    [-0.05, 0.42, 0.5],
    [0.0, 0.72, 0.84],
    [0.06, 0.88, 0.95],
    [0.15, 0.96, 1],
    [0.3, 1, 1],
    [0.5, 1, 1],
    [0.68, 0.98, 1],
    [0.82, 0.92, 1],
    [0.92, 0.78, 0.94],
    [1.0, 0.58, 0.8],
    [1.05, 0.38, 0.55],
  ];
  const torsoRings: Ring[] = torsoStations.map(([f, wf, df]) => {
    const top = back(Math.min(1, Math.max(0, f)));
    const bottom = belly(Math.min(1, Math.max(0, f)));
    const h = (top - bottom) * df;
    const cy = top - h * 0.47 - (top - bottom) * (1 - df) * 0.25;
    return { c: new THREE.Vector3(0, cy, (f - 0.5) * L), w: B * wf, up: h * 0.47, down: h * 0.53 };
  });
  const torsoWeights = (_t: number, p: THREE.Vector3): Weights => {
    const z = p.z / L;
    if (z < -0.3) return [[pelvis, 1]];
    if (z < 0) {
      const k = smooth(-0.3, 0, z);
      return [[pelvis, 1 - k], [body, k]];
    }
    if (z < 0.28) {
      const k = smooth(0, 0.28, z);
      return [[body, 1 - k], [chest, k]];
    }
    return [[chest, 1]];
  };
  const TORSO_POWER = spec.roundness ?? 2.3;
  loft(skin, torsoRings, 20, UP, torsoWeights, R.torso, { power: TORSO_POWER });

  // ----- Neck -----
  const neckRings: Ring[] = [];
  const neckTop: THREE.Vector3[] = [];
  const nk = spec.neck;
  for (let i = 0; i < neckPts.length; i++) {
    const s = i / (neckPts.length - 1);
    const depth = THREE.MathUtils.lerp(nk.thick, nk.top, Math.pow(s, 0.8));
    const crest = (nk.crest ?? 0) * Math.sin(Math.PI * Math.min(1, s * 1.1)) * nk.thick;
    neckRings.push({ c: neckPts[i], w: THREE.MathUtils.lerp(nk.width, nk.width * 0.78, s), up: depth * 0.85 + crest, down: depth });
  }
  // Start the neck deep inside the chest.
  neckRings.unshift({ c: neckBase.clone().add(new THREE.Vector3(0, -D * 0.12, -L * 0.1)), w: nk.width * 0.9, up: nk.thick * 0.8, down: nk.thick * 0.9 });
  const neckWeights = (t: number): Weights => jointWeights(t, [0.12, 0.55, 0.97], [chest, neck1, neck2, head], 0.12);
  loft(skin, neckRings, 14, UP, neckWeights, R.neck, { capStart: false });
  for (const r of neckRings.slice(1)) {
    // Dorsal line, for manes.
    const i = neckRings.indexOf(r);
    const prev = neckRings[Math.max(0, i - 1)].c;
    const next = neckRings[Math.min(neckRings.length - 1, i + 1)].c;
    const T = next.clone().sub(prev).normalize();
    const S = new THREE.Vector3().crossVectors(UP, T).normalize();
    const U = new THREE.Vector3().crossVectors(T, S).normalize();
    neckTop.push(r.c.clone().addScaledVector(U, r.up));
  }

  // ----- Head -----
  const hd = spec.head;
  const headDir = new THREE.Vector3(0, -Math.sin(hd.angle), Math.cos(hd.angle));
  const headSide = new THREE.Vector3(1, 0, 0);
  const headUp = new THREE.Vector3().crossVectors(headDir, headSide).normalize().negate();
  if (headUp.y < 0) headUp.negate();
  const headStart = poll.clone().addScaledVector(headDir, -hd.length * 0.08).addScaledVector(headUp, -hd.height * 0.25);
  const headAt = (s: number) => headStart.clone().addScaledVector(headDir, s * hd.length);
  const jowl = hd.jowl ?? 1;
  const mz = hd.muzzle;
  // Muzzles narrow more than they flatten: depth follows the square root of the width ratio.
  const mh = Math.sqrt(mz);
  const headStations: [number, number, number, number][] = [
    // s, half-width, up, down
    [-0.04, hd.width * 0.55, hd.height * 0.45, hd.height * 0.45],
    [0.06, hd.width * 0.9, hd.height * 0.7, hd.height * 0.8 * jowl],
    [0.22, hd.width, hd.height * 0.78 * (hd.brow ?? 1), hd.height * 0.85 * jowl],
    [0.4, hd.width * 0.92, hd.height * 0.72 * (hd.brow ?? 1), hd.height * 0.66],
    [0.6, THREE.MathUtils.lerp(hd.width, hd.width * mz, 0.55) * 0.88, hd.height * THREE.MathUtils.lerp(0.64, 0.55 * mh, 0.5), hd.height * THREE.MathUtils.lerp(0.58, 0.55 * mh, 0.5)],
    [0.8, hd.width * mz * 0.78, hd.height * 0.52 * mh, hd.height * 0.55 * mh],
    [0.94, hd.width * mz * 0.74, hd.height * 0.5 * mh, hd.height * 0.55 * mh],
    [1.0, hd.width * mz * 0.55, hd.height * 0.36 * mh, hd.height * 0.42 * mh],
  ];
  const headRings: Ring[] = headStations.map(([s, w, up, down]) => {
    const c = headAt(s);
    if (hd.drop && s > 0.6) c.addScaledVector(headUp, -hd.drop * (s - 0.6) / 0.4);
    return { c, w, up, down };
  });
  loft(skin, headRings, 14, headUp.clone().add(new THREE.Vector3(0, 0.001, 0)), only(head), R.head);
  // Eyes: dark and glossy, set at the sides of the skull.
  for (const side of [-1, 1]) {
    const c = headAt(0.36).addScaledVector(headSide, side * hd.width * 0.86).addScaledVector(headUp, hd.height * 0.32);
    const r = Math.max(0.006, hd.height * 0.13) * (hd.eye ?? 1);
    const eye: Ring[] = [
      { c: c.clone().addScaledVector(headSide, -side * r * 0.6), w: r, up: r, down: r },
      { c: c.clone(), w: r * 1.05, up: r * 1.05, down: r * 1.05 },
      { c: c.clone().addScaledVector(headSide, side * r * 0.55), w: r * 0.6, up: r * 0.6, down: r * 0.6 },
    ];
    loft(skin, eye, 8, UP, only(head), R.eye, { group: 1 });
  }
  // Ears.
  if (spec.ears) {
    const e = spec.ears;
    for (const side of [-1, 1]) {
      const base = headAt(0.1).addScaledVector(headUp, hd.height * 0.6).addScaledVector(headSide, side * hd.width * 0.6);
      const dir = headUp.clone().multiplyScalar(Math.cos(e.out)).addScaledVector(headSide, side * Math.sin(e.out)).addScaledVector(headDir, -e.back).normalize();
      const rings: Ring[] = [];
      const steps = 5;
      for (let i = 0; i <= steps; i++) {
        const s = i / steps;
        // Round ears (bears, zebras) bulge in the middle; pointed ears (dogs, deer) taper from the base.
        const width = e.width * (e.round ? Math.sqrt(Math.max(0.05, Math.sin(Math.PI * Math.min(0.999, s * 0.9 + 0.08)))) : (0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, s * 1.6 + 0.2))) * Math.pow(1 - s * 0.97, 0.8));
        rings.push({ c: base.clone().addScaledVector(dir, s * e.length), w: Math.max(0.003, width), up: Math.max(0.003, e.width * 0.22 * (1 - s * 0.7)), down: Math.max(0.002, e.width * 0.12) });
      }
      // The ear's flat face looks forward-out.
      loft(skin, rings, 8, headDir.clone().multiplyScalar(-1).addScaledVector(headSide, side * 0.4).normalize(), only(head), R.ear);
    }
  }

  // ----- Legs -----
  // Each leg is lofted along its visible centre line (the outline you see from the side: the
  // quarter running down from croup and buttock to the hock, the forearm under the chest), and
  // skinned to bones at the real joints by height.
  const lg = { ...spec.legs, thigh: spec.legs.thigh * 1.1, arm: spec.legs.arm * 1.15, cannon: spec.legs.cannon * 1.15 };
  const legBones: number[][] = [];
  type Station = [THREE.Vector3, number, number, number]; // centre, front extent, back extent, half-width
  const feet = (x: number, z: number, fetY: number, c: number, out: Station[], height: number) => {
    // Everything below the fetlock (or wrist/ankle), down to the ground.
    const S = (y: number, dz: number, f: number, b: number, w: number) => out.push([new THREE.Vector3(x, y, z + dz), c * f, c * b, c * w]);
    switch (lg.foot) {
      case "paw":
      case "hare":
        S(fetY * 0.55, 0.02 * height, 1.15, 1.1, 1.05);
        S(c * 1.1, 0.045 * height, 1.55, 1.3, 1.3);
        S(c * 0.35, 0.06 * height, 1.45, 1.15, 1.25);
        S(0.0, 0.065 * height, 0.8, 0.7, 1.0);
        break;
      case "pad":
        S(fetY * 0.55, 0.02 * height, 1.1, 1.1, 1.1);
        S(c * 1.2, 0.05 * height, 2.1, 1.7, 2.0);
        S(c * 0.25, 0.055 * height, 2.0, 1.6, 1.85);
        S(0.0, 0.055 * height, 1.6, 1.3, 1.5);
        break;
      case "column":
        S(c * 0.9, 0.01 * height, 1.08, 1.08, 1.06);
        S(c * 0.25, 0.015 * height, 1.2, 1.12, 1.18);
        S(0.0, 0.015 * height, 1.12, 1.05, 1.1);
        break;
      default:
        // Hoof: pastern, coronet, and the hoof wall flaring to the ground.
        S(fetY * 0.5, 0.012 * height, 0.95, 0.9, 0.85);
        S(fetY * 0.28, 0.02 * height, 1.12, 1.0, 1.0);
        S(0.0, 0.026 * height, 1.38, 1.1, 1.18);
    }
  };
  const front = (x: number): { pts: Station[]; joints: THREE.Vector3[] } => {
    const a = lg.arm;
    const c = lg.cannon;
    const zc = 0.34 * L;
    const elbowY = W - D;
    const kneeY = lg.knee * W;
    const fetY = lg.fetlock * W;
    const pts: Station[] = [];
    const S = (y: number, z: number, f: number, b: number, w: number) => pts.push([new THREE.Vector3(x, y, z), f, b, w]);
    pts.push([new THREE.Vector3(x * 0.6, W - 0.15 * D, 0.31 * L), a * 1.3, a * 1.3, a * 0.7]);
    pts.push([new THREE.Vector3(x * 0.8, W - 0.5 * D, 0.37 * L), a * 1.6, a * 1.4, a * 0.8]);
    S(W - 0.8 * D, zc + 0.01 * L, a * 1.45, a * 1.5, a * 0.88);
    S(elbowY - a * 0.4, zc, a * 1.15, a * 1.05, a * 0.82);
    if (lg.foot === "plantigrade") {
      // Bears: a thick forearm down to the wrist, then the whole paw on the ground, reaching forward.
      S(THREE.MathUtils.lerp(elbowY, kneeY, 0.5), zc, a * 0.95, a * 0.85, a * 0.85);
      S(kneeY, zc, c * 1.25, c * 1.2, c * 1.15);
      S(c * 1.1, zc + 0.05 * W, c * 1.3, c * 1.2, c * 1.28);
      S(c * 0.4, zc + 0.11 * W, c * 1.35, c * 1.45, c * 1.3);
      S(0.0, zc + 0.12 * W, c * 1.0, c * 1.1, c * 1.15);
      return { pts, joints: [new THREE.Vector3(x, W - 0.45 * D, 0.42 * L), new THREE.Vector3(x, elbowY, zc - 0.05 * L), new THREE.Vector3(x, kneeY, zc), new THREE.Vector3(x, c * 1.1, zc + 0.05 * W)] };
    }
    S(THREE.MathUtils.lerp(elbowY, kneeY, 0.45), zc, a * 0.88, a * 0.78, a * 0.72);
    S(kneeY + c * 2.6, zc, THREE.MathUtils.lerp(a * 0.62, c * 1.3, 0.6), THREE.MathUtils.lerp(a * 0.55, c * 1.15, 0.6), THREE.MathUtils.lerp(a * 0.55, c * 1.05, 0.6));
    if (lg.foot === "column") {
      S(kneeY, zc, c * 1.08, c * 1.08, c * 1.05);
      S((kneeY + fetY) / 2, zc, c, c, c);
      S(fetY, zc, c * 1.03, c * 1.03, c * 1.03);
    } else {
      S(kneeY, zc, c * 1.45, c * 1.25, c * 1.15);
      S(kneeY - c * 2.4, zc, c * 1.05, c * 1.0, c * 0.82);
      S((kneeY + fetY) / 2, zc, c * 1.0, c * 1.08, c * 0.78);
      S(fetY, zc + 0.004 * L, c * 1.25, c * 1.45, c * 1.0);
    }
    feet(x, zc + 0.004 * L, fetY, c, pts, W);
    return { pts, joints: [new THREE.Vector3(x, W - 0.45 * D, 0.42 * L), new THREE.Vector3(x, elbowY, zc - 0.03 * L), new THREE.Vector3(x, kneeY, zc), new THREE.Vector3(x, fetY, zc)] };
  };
  const hind = (x: number): { pts: Station[]; joints: THREE.Vector3[] } => {
    const th = lg.thigh;
    const c = lg.cannon;
    const stifleY = H - 0.9 * D;
    const hockY = lg.hock * H;
    const fetY = lg.fetlock * H;
    const zh = -0.445 * L;
    const pts: Station[] = [];
    const S = (y: number, z: number, f: number, b: number, w: number) => pts.push([new THREE.Vector3(x, y, z), f, b, w]);
    pts.push([new THREE.Vector3(x * 0.55, H - 0.1 * D, -0.33 * L), th * 1.2, th * 1.2, th * 0.6]);
    pts.push([new THREE.Vector3(x * 0.8, H - 0.35 * D, -0.34 * L), th * 1.5, th * 1.45, th * 0.72]);
    S(H - 0.62 * D, -0.355 * L, th * 1.45, th * 1.5, th * 0.8);
    S(stifleY, -0.375 * L, th * 1.12, th * 1.32, th * 0.74);
    if (lg.foot === "hare") {
      // Rabbits sit on their heels: the shank folds up inside a big round haunch, and the long
      // hind foot lies flat along the ground under the body.
      const long = 0.5;
      S(THREE.MathUtils.lerp(stifleY, hockY, 0.5), -0.43 * L, th * 1.05, th * 1.2, th * 0.68);
      S(hockY, zh, c * 2.4, c * 2.8, c * 1.5);
      S(c * 1.2, zh + long * 0.3 * H, c * 1.6, c * 1.5, c * 1.4);
      S(c * 0.45, zh + long * 0.8 * H, c * 1.4, c * 1.4, c * 1.3);
      S(0.0, zh + long * H, c * 1.0, c * 1.1, c * 1.1);
      return { pts, joints: [new THREE.Vector3(x, H - 0.3 * D, -0.3 * L), new THREE.Vector3(x, stifleY, -0.27 * L), new THREE.Vector3(x, hockY, zh), new THREE.Vector3(x, c * 1.2, zh + long * 0.3 * H)] };
    }
    if (lg.foot === "plantigrade") {
      // The whole sole down on the ground, heel at the hock.
      const long = 0.24;
      S(THREE.MathUtils.lerp(stifleY, hockY, 0.5), -0.42 * L, th * 0.75, th * 0.85, th * 0.6);
      S(hockY, zh, c * 1.3, c * 1.5, c * 1.15);
      S(c * 1.0, zh + long * 0.35 * H, c * 1.15, c * 1.15, c * 1.15);
      S(c * 0.4, zh + long * 0.8 * H, c * 1.2, c * 1.3, c * 1.2);
      S(0.0, zh + long * H, c * 0.9, c * 1.0, c * 1.05);
      return { pts, joints: [new THREE.Vector3(x, H - 0.3 * D, -0.3 * L), new THREE.Vector3(x, stifleY, -0.27 * L), new THREE.Vector3(x, hockY, zh), new THREE.Vector3(x, c * 1.0, zh + long * 0.35 * H)] };
    }
    S(THREE.MathUtils.lerp(stifleY, hockY, 0.45), -0.41 * L, th * 0.6, th * 0.85, th * 0.5);
    if (lg.foot === "column") {
      S(hockY, -0.4 * L, c * 1.15, c * 1.2, c * 1.1);
      S((hockY + fetY) / 2, -0.4 * L, c, c, c);
      S(fetY, -0.4 * L, c * 1.03, c * 1.03, c * 1.03);
      feet(x, -0.4 * L, fetY, c, pts, H);
      return { pts, joints: [new THREE.Vector3(x, H - 0.3 * D, -0.3 * L), new THREE.Vector3(x, stifleY, -0.3 * L), new THREE.Vector3(x, hockY, -0.4 * L), new THREE.Vector3(x, fetY, -0.4 * L)] };
    }
    S(hockY + c * 2.2, zh + 0.005 * L, c * 1.4, c * 1.6, c * 1.05);
    S(hockY, zh, c * 1.3, c * 1.9, c * 1.15);
    S(hockY - c * 2.5, zh + 0.005 * L, c * 1.05, c * 1.2, c * 0.85);
    S((hockY + fetY) / 2, zh + 0.01 * L, c * 1.0, c * 1.1, c * 0.8);
    S(fetY, zh + 0.015 * L, c * 1.25, c * 1.45, c * 1.0);
    feet(x, zh + 0.015 * L, fetY, c, pts, H);
    return { pts, joints: [new THREE.Vector3(x, H - 0.3 * D, -0.3 * L), new THREE.Vector3(x, stifleY, -0.28 * L), new THREE.Vector3(x, hockY, zh), new THREE.Vector3(x, fetY, zh + 0.015 * L)] };
  };
  const legOrder: [number, boolean][] = [[1, true], [-1, true], [1, false], [-1, false]];
  for (const [side, isFront] of legOrder) {
    const x = side * lg.spread;
    const { pts, joints } = isFront ? front(x) : hind(x);
    const parent = isFront ? chest : pelvis;
    const b0 = skin.bone(parent, joints[0]);
    const b1 = skin.bone(b0, joints[1]);
    const b2 = skin.bone(b1, joints[2]);
    const b3 = skin.bone(b2, joints[3]);
    legBones.push([b0, b1, b2, b3]);
    // Weights by height: the body above the shoulder or hip, then upper leg, forearm or gaskin,
    // cannon, and pastern and foot below the fetlock.
    const top = isFront ? W - 0.5 * D : H - 0.38 * D;
    const levels = [top, joints[1].y, joints[2].y, joints[3].y];
    const chain = [parent, b0, b1, b2, b3];
    const blend = 0.045 * W;
    const weights = (_t: number, p: THREE.Vector3): Weights => {
      for (let i = 0; i < 4; i++) {
        const band = i === 0 ? blend * 2.5 : blend;
        if (p.y > levels[i] + band) return [[chain[i], 1]];
        if (p.y > levels[i] - band) {
          const k = smooth(levels[i] + band, levels[i] - band, p.y);
          return [[chain[i], 1 - k], [chain[i + 1], k]];
        }
      }
      return [[b3, 1]];
    };
    loft(skin, pts.map(([c, fwd, bwd, w]) => ({ c, w, up: fwd, down: bwd })), 12, FORWARD, weights, isFront ? R.frontLeg : R.hindLeg, { capStart: false });
  }

  // ----- Tail -----
  {
    const t = spec.tail;
    const pts: THREE.Vector3[] = [];
    const radii: number[] = [];
    const steps = 7;
    const curl = new THREE.Vector3(0, -t.length * 0.15, -t.length * 0.05);
    for (let i = 0; i <= steps; i++) {
      const s = i / steps;
      pts.push(tailRoot.clone().addScaledVector(tailDir, s * t.length).addScaledVector(curl, s * s));
      const bush = t.bushy ? Math.sin(Math.PI * Math.min(1, s * 0.85 + 0.15)) * 1.4 : 1;
      radii.push(Math.max(0.004, THREE.MathUtils.lerp(t.base, t.tip, s) * bush * (i === steps ? 0.4 : 1)));
    }
    pts.unshift(tailRoot.clone().add(new THREE.Vector3(0, -t.base * 0.5, t.base * 1.5)));
    radii.unshift(t.base * 0.8);
    tubeAlong(skin, pts, radii, 8, UP, (s) => jointWeights(s, [0.15, 0.5], [pelvis, tail1, tail2], 0.1), R.tail);
  }

  const build: QuadBuild = {
    skin,
    spec,
    bones: { root, body, pelvis, chest, neck1, neck2, head, tail1, tail2 },
    poll,
    headDir,
    headUp,
    neckTop,
    neckRings,
    headAt,
  };
  spec.extras?.(build);

  const mesh = skin.build([coatMaterial(spec.pattern ?? "none", spec.surface), glossMaterial, hornMaterial], spec.paint);

  // Where legs and neck grow out of the barrel, turn their normals towards the barrel's own, so
  // the joins shade as one smooth surface rather than as two shapes pushed together.
  {
    const g = mesh.geometry;
    const pos = g.attributes.position as THREE.BufferAttribute;
    const nor = g.attributes.normal as THREE.BufferAttribute;
    const part = g.attributes.part as THREE.BufferAttribute;
    const P = TORSO_POWER;
    const n = new THREE.Vector3();
    const tn = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      const region = part.getX(i);
      if (region !== R.frontLeg && region !== R.hindLeg && region !== R.neck && region !== R.tail) continue;
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      let k = 1;
      while (k < torsoRings.length - 1 && torsoRings[k].c.z < z) k++;
      const r0 = torsoRings[k - 1];
      const r1 = torsoRings[k];
      const f = THREE.MathUtils.clamp((z - r0.c.z) / (r1.c.z - r0.c.z || 1), 0, 1);
      const cy = THREE.MathUtils.lerp(r0.c.y, r1.c.y, f);
      const w = THREE.MathUtils.lerp(r0.w, r1.w, f);
      const dy = y - cy;
      const h = dy >= 0 ? THREE.MathUtils.lerp(r0.up, r1.up, f) : THREE.MathUtils.lerp(r0.down, r1.down, f);
      const ax = Math.abs(x) / w;
      const ay = Math.abs(dy) / h;
      const r = Math.pow(Math.pow(ax, P) + Math.pow(ay, P), 1 / P);
      tn.set((Math.sign(x) * Math.pow(ax, P - 1)) / w, (Math.sign(dy) * Math.pow(ay, P - 1)) / h, 0).normalize();
      // Only on the flanks: under the belly the leg really does leave the body at an angle.
      const blend = smooth(1.3, 1.0, r) * smooth(0.35, 0.75, Math.abs(tn.x)) * (z < torsoRings[0].c.z || z > torsoRings[torsoRings.length - 1].c.z ? 0.4 : 1);
      if (blend <= 0) continue;
      n.fromBufferAttribute(nor, i).lerp(tn, blend).normalize();
      nor.setXYZ(i, n.x, n.y, n.z);
    }
  }

  // Feeding pose: bend the neck down until the muzzle reaches the grass, with the face held
  // near vertical (rotations about x; positive is head down).
  let graze = spec.graze;
  if (!graze) {
    const n1 = neckBase;
    const n2 = neckPts[4];
    const nose = headAt(1);
    const rot = (v: THREE.Vector3, a: number) => new THREE.Vector3(0, v.y * Math.cos(a) - v.z * Math.sin(a), v.y * Math.sin(a) + v.z * Math.cos(a));
    const reach = (g0: number): [number, [number, number, number]] => {
      const g1 = g0 * 0.25;
      const g2 = Math.min(0.4, 1.45 - hd.angle - g0 - g1);
      const local = nose.clone().sub(poll);
      const p = rot(poll.clone().sub(n2).add(rot(local, g2)), g1).add(n2).sub(n1);
      return [n1.y + rot(p, g0).y - hd.height * 0.5, [g0, g1, g2]];
    };
    let lo = 0;
    let hi = 2.2;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (reach(mid)[0] > 0.02 * W) lo = mid;
      else hi = mid;
    }
    graze = reach(lo)[1];
  }
  const grazeAngles = graze;

  // ----- Animation -----
  const legLength = W * 0.88;
  // Leg phase offsets, LF, RF, LH, RH. Walk: a four-beat lateral sequence. Pace (giraffe, camel):
  // both legs on a side together. Gallop: a rotary four-beat with the hinds close together.
  const offsetsWalk = spec.gait === "pace" ? [0.52, 0.02, 0.5, 0.0] : [0.25, 0.75, 0.0, 0.5];
  const offsetsGallop = [0.55, 0.65, 0.0, 0.1];
  return { mesh, rig: (bones) => {
    const rest = bones.map((b) => b.position.clone());
    let phase = Math.random();
    return (a: Anim) => {
      const moving = smooth(0.05, 0.45, a.speed);
      const run = spec.gait === "hop" ? 1 : a.run;
      const stride = L * THREE.MathUtils.lerp(1.15, 3.0, run) * a.scale;
      phase = (phase + (a.dt * a.speed) / Math.max(0.05, stride)) % 1;
      const duty = THREE.MathUtils.lerp(0.64, 0.4, run);
      const amp = Math.asin(Math.min(0.85, (duty * stride) / a.scale / (2 * legLength))) * moving;
      const flexAmount = THREE.MathUtils.lerp(0.75, 1.1, run) * moving;
      legBones.forEach((leg, i) => {
        const isFront = i < 2;
        const offset = spec.gait === "hop" ? (isFront ? 0.5 : 0) : THREE.MathUtils.lerp(offsetsWalk[i], offsetsGallop[i], run);
        const psi = (((phase + offset) % 1) + 1) % 1;
        let swing: number;
        let flex = 0;
        if (psi < duty) swing = THREE.MathUtils.lerp(-amp, amp, psi / duty);
        else {
          const s = (psi - duty) / (1 - duty);
          swing = THREE.MathUtils.lerp(amp, -amp, s * s * (3 - 2 * s));
          flex = Math.sin(Math.PI * s) * flexAmount;
        }
        const [b0, b1, b2, b3] = leg.map((k) => bones[k]);
        if (isFront) {
          b0.rotation.x = swing - flex * 0.25;
          b1.rotation.x = -flex * 0.2;
          b2.rotation.x = flex * (spec.legs.foot === "column" ? 0.5 : 1.35);
          b3.rotation.x = flex * 0.45;
        } else {
          b0.rotation.x = swing - flex * 0.3;
          b1.rotation.x = flex * 0.75;
          b2.rotation.x = -flex * (spec.legs.foot === "column" ? 0.4 : 0.85);
          b3.rotation.x = flex * 0.45;
        }
      });
      // Body: bob twice a stride at the walk, rock fore and aft at the gallop.
      const bodyBone = bones[body];
      const bob = moving * ((1 - run) * 0.012 * W * Math.cos(phase * Math.PI * 4) + run * 0.035 * W * Math.sin(phase * Math.PI * 2));
      bodyBone.position.y = rest[body].y + bob;
      bodyBone.rotation.x = run * moving * 0.06 * Math.sin(phase * Math.PI * 2 + 0.6);
      if (spec.gait === "hop") {
        const hop = Math.max(0, Math.sin(phase * Math.PI * 2));
        bodyBone.position.y = rest[body].y + hop * 0.5 * W * moving;
        bodyBone.rotation.x = -Math.cos(phase * Math.PI * 2) * 0.25 * moving;
      }
      // Neck and head: down to feed, nodding with the stride, glancing about when idle.
      const g = a.graze;
      const nod = moving * (1 - run) * 0.05 * Math.sin(phase * Math.PI * 4);
      const look = (1 - moving) * (1 - g) * 0.35 * Math.sin(a.time * 0.23 + a.seed * 7) * Math.sin(a.time * 0.11 + a.seed * 3);
      bones[neck1].rotation.set(grazeAngles[0] * g + nod - run * 0.12, look * 0.6, 0);
      bones[neck2].rotation.set(grazeAngles[1] * g + nod * 0.5, look * 0.4, 0);
      bones[head].rotation.set(grazeAngles[2] * g - nod * 0.6 + run * 0.1, look * 0.3, 0);
      // Tail: swishes at rest, streams out at speed.
      bones[tail1].rotation.set(-run * 0.5 * moving, Math.sin(a.time * 2.1 + a.seed * 5) * 0.25 * (1 - run), 0);
      bones[tail2].rotation.set(-run * 0.3 * moving, Math.sin(a.time * 2.1 + a.seed * 5 - 0.8) * 0.3 * (1 - run), 0);
      build.onAnimate?.(a, bones);
    };
  } };
}


/** Points along a cubic Bezier. */
export function cubic(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, n: number) {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push(new THREE.Vector3().addScaledVector(a, u * u * u).addScaledVector(b, 3 * u * u * t).addScaledVector(c, 3 * u * t * t).addScaledVector(d, t * t * t));
  }
  return out;
}

/**
 * A fin or flipper: a thin lens-section surface from a root along `span`, with the chord, its
 * offset along the chord direction (sweep) and its half-thickness given at stations along the span.
 */
export function finSurface(
  skin: Skin,
  root: THREE.Vector3,
  span: THREE.Vector3,
  chordDir: THREE.Vector3,
  stations: [number, number, number, number][],
  weigh: (t: number, p: THREE.Vector3) => Weights,
  region: number,
  group = 0,
) {
  const T = span.clone().normalize();
  const C = chordDir.clone().addScaledVector(T, -chordDir.dot(T)).normalize();
  const N = new THREE.Vector3().crossVectors(C, T).normalize();
  const rings: Ring[] = stations.map(([s, chord, offset, thick]) => ({
    c: root.clone().addScaledVector(span, s).addScaledVector(C, offset),
    w: Math.max(0.002, chord / 2),
    up: Math.max(0.001, thick),
    down: Math.max(0.001, thick),
  }));
  loft(skin, rings, 10, N, weigh, region, { group });
}

function eyes(skin: Skin, at: (side: number) => THREE.Vector3, r: number, bone: number) {
  for (const side of [-1, 1]) {
    const c = at(side);
    loft(
      skin,
      [
        { c: c.clone().add(new THREE.Vector3(-side * r * 0.6, 0, 0)), w: r, up: r, down: r },
        { c, w: r, up: r, down: r },
        { c: c.clone().add(new THREE.Vector3(side * r * 0.5, 0, 0)), w: r * 0.55, up: r * 0.55, down: r * 0.55 },
      ],
      6,
      new THREE.Vector3(0, 0, 1),
      only(bone),
      R.eye,
      { group: 1 },
    );
  }
}

// ---------- Birds ----------

export interface BirdSpec {
  /** Body length (without bill and tail), half-width, half-height. */
  body: number;
  width: number;
  height: number;
  neck: number;
  /** Neck angle above horizontal, and how far it kinks into an S (herons). */
  neckAngle: number;
  sneck?: number;
  headSize: number;
  crest?: number;
  bill: { length: number; depth: number; flat?: number; hook?: boolean; down?: number };
  tail: { length: number; width: number; fork?: number };
  /** Half wingspan (shoulder to tip), chord at the root, wing shape. */
  span: number;
  chord: number;
  shape: "pointed" | "broad" | "rounded";
  legs?: number;
  feathers: FeatherKind;
  /** Wingbeats per second. */
  beat: number;
  /** Herons fly with the neck drawn back into an S. */
  retract?: boolean;
  paint: Paint;
}

export function bird(spec: BirdSpec): Template {
  const skin = new Skin();
  const L = spec.body;
  const root = skin.bone(-1, new THREE.Vector3());
  const body = skin.bone(root, new THREE.Vector3(0, 0, 0));
  const neckBase = new THREE.Vector3(0, spec.height * 0.45, L * 0.36);
  const neckDir = new THREE.Vector3(0, Math.sin(spec.neckAngle), Math.cos(spec.neckAngle));
  const headPos = neckBase.clone().addScaledVector(neckDir, spec.neck);
  const neck = skin.bone(body, neckBase);
  const head = skin.bone(neck, headPos);
  const tailBase = new THREE.Vector3(0, spec.height * 0.2, -L * 0.46);
  const tail = skin.bone(body, tailBase);

  // Body: a teardrop, deepest at the breast, tapering to the tail.
  const stations: [number, number, number, number][] = [
    [-0.54, 0.22, 0.2, 0.15],
    [-0.42, 0.55, 0.5, 0.42],
    [-0.22, 0.86, 0.78, 0.8],
    [0.02, 1, 0.92, 1],
    [0.22, 0.97, 0.92, 1],
    [0.38, 0.78, 0.82, 0.78],
    [0.5, 0.5, 0.56, 0.48],
  ];
  loft(
    skin,
    stations.map(([z, w, up, down]) => ({ c: new THREE.Vector3(0, (up - down) * spec.height * 0.2, z * L), w: w * spec.width, up: up * spec.height, down: down * spec.height })),
    14,
    UP,
    only(body),
    R.torso,
  );

  // Neck: thick where it leaves the body, slender below the head; herons kink into an S.
  const hs = spec.headSize;
  const forward = new THREE.Vector3(0, 0, 1);
  const sn = spec.sneck ?? 0;
  const neckPts = cubic(
    neckBase.clone().addScaledVector(neckDir, -spec.neck * 0.1).add(new THREE.Vector3(0, -spec.height * 0.25, -L * 0.05)),
    neckBase.clone().addScaledVector(neckDir, spec.neck * 0.35).addScaledVector(forward, spec.neck * sn * 0.5),
    neckBase.clone().addScaledVector(neckDir, spec.neck * 0.7).addScaledVector(forward, -spec.neck * sn * 0.45),
    headPos.clone().add(new THREE.Vector3(0, -hs * 0.2, -hs * 0.5)),
    8,
  );
  tubeAlong(
    skin,
    neckPts,
    neckPts.map((_, i) => THREE.MathUtils.lerp(Math.min(spec.width, spec.height) * 0.62, hs * 0.55, Math.pow(i / 8, 0.6))),
    10,
    forward,
    (t) => jointWeights(t, [0.12, 0.88], [body, neck, head], 0.1),
    R.neck,
  );
  loft(
    skin,
    [
      { c: headPos.clone().add(new THREE.Vector3(0, -hs * 0.05, -hs * 0.95)), w: hs * 0.45, up: hs * 0.45, down: hs * 0.5 },
      { c: headPos.clone().add(new THREE.Vector3(0, 0, -hs * 0.5)), w: hs * 0.8, up: hs * 0.85, down: hs * 0.75 },
      { c: headPos.clone().add(new THREE.Vector3(0, 0, hs * 0.1)), w: hs * 0.85, up: hs * 0.85, down: hs * 0.72 },
      { c: headPos.clone().add(new THREE.Vector3(0, -hs * 0.08, hs * 0.65)), w: hs * 0.55, up: hs * 0.5, down: hs * 0.5 },
      { c: headPos.clone().add(new THREE.Vector3(0, -hs * 0.1, hs * 0.9)), w: hs * 0.3, up: hs * 0.3, down: hs * 0.3 },
    ],
    12,
    UP,
    only(head),
    R.head,
  );
  eyes(skin, (side) => headPos.clone().add(new THREE.Vector3(side * hs * 0.7, hs * 0.22, hs * 0.18)), hs * 0.17, head);
  if (spec.crest) {
    // A drooping plume from the back of the crown (heron).
    const start = headPos.clone().add(new THREE.Vector3(0, hs * 0.5, -hs * 0.6));
    const pts = curve(start, start.clone().add(new THREE.Vector3(0, hs * 0.1, -spec.crest * 0.6)), start.clone().add(new THREE.Vector3(0, -spec.crest * 0.25, -spec.crest)), 5);
    tubeAlong(skin, pts, pts.map((_, i) => hs * 0.12 * (1 - i / 6) + 0.001), 5, UP, only(head), R.mane);
  }
  // Bill: a tapering cone from the face; flat for ducks, hooked for raptors.
  {
    const b = spec.bill;
    const start = headPos.clone().add(new THREE.Vector3(0, -hs * 0.1, hs * 0.55));
    const dir = new THREE.Vector3(0, -(b.down ?? 0.12), 1).normalize();
    const tip = start.clone().addScaledVector(dir, b.length);
    const pts = b.hook
      ? cubic(start, start.clone().addScaledVector(dir, b.length * 0.5).add(new THREE.Vector3(0, b.depth * 0.25, 0)), tip.clone().add(new THREE.Vector3(0, b.depth * 0.3, 0)), tip.clone().add(new THREE.Vector3(0, -b.depth * 0.9, -b.length * 0.1)), 6)
      : curve(start, start.clone().addScaledVector(dir, b.length * 0.5), tip, 6);
    const flat = b.flat ?? 0.8;
    tubeAlong(skin, pts, pts.map((_, i) => Math.max(0.0008, b.depth * Math.pow(1 - i / 6.4, flat > 1.2 ? 0.25 : 0.8))), 8, UP, only(head), R.bill, flat);
  }
  // Tail: a flat fan of feathers.
  {
    const t = spec.tail;
    const rings: Ring[] = [];
    for (let i = 0; i <= 5; i++) {
      const s = i / 5;
      const fork = t.fork ? 1 - t.fork * Math.sin(Math.PI * s * 0.5) : 1;
      rings.push({
        c: tailBase.clone().add(new THREE.Vector3(0, -s * t.length * 0.08, -s * t.length * fork)),
        w: THREE.MathUtils.lerp(spec.width * 0.45, t.width, Math.sqrt(s)),
        up: spec.height * 0.16 * (1 - s) + 0.0015,
        down: spec.height * 0.1 * (1 - s) + 0.0015,
      });
    }
    loft(skin, rings, 8, UP, only(tail), R.tail);
  }
  // Legs and toes.
  const legBones: number[] = [];
  if (spec.legs) {
    const len = spec.legs;
    for (const side of [-1, 1]) {
      const hip = new THREE.Vector3(side * spec.width * 0.4, -spec.height * 0.55, -L * 0.04);
      const b = skin.bone(body, hip);
      legBones.push(b);
      const knee = hip.clone().add(new THREE.Vector3(0, -len * 0.45, -len * 0.08));
      const foot = hip.clone().add(new THREE.Vector3(0, -len, 0.0));
      tubeAlong(skin, [hip.clone().add(new THREE.Vector3(0, spec.height * 0.3, 0)), hip, knee, foot], [spec.width * 0.25, spec.width * 0.14, len * 0.022, len * 0.016], 6, forward, only(b), R.foot);
      for (const a of [-0.45, 0, 0.45, Math.PI]) {
        const toe = foot.clone().add(new THREE.Vector3(Math.sin(a) * len * 0.13, -len * 0.01, Math.cos(a) * len * (a === Math.PI ? 0.08 : 0.15)));
        tubeAlong(skin, [foot, toe], [len * 0.012, len * 0.006], 4, UP, only(b), R.foot);
      }
    }
  }
  // Wings: a cambered, feathered planform in two parts (arm and hand) on shoulder and wrist bones.
  const wings: { shoulder: number; wrist: number; side: number }[] = [];
  for (const side of [-1, 1]) {
    const shoulderAt = new THREE.Vector3(side * spec.width * 0.6, spec.height * 0.5, L * 0.16);
    const shoulder = skin.bone(body, shoulderAt);
    const wristAt = shoulderAt.clone().add(new THREE.Vector3(side * spec.span * 0.42, 0, 0));
    const wrist = skin.bone(shoulder, wristAt);
    wings.push({ shoulder, wrist, side });
    const n = 12;
    const start = skin.count;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      let chord: number;
      let lead: number;
      if (spec.shape === "pointed") {
        chord = spec.chord * (u < 0.42 ? 1 - u * 0.2 : (1 - 0.42 * 0.2) * Math.pow(Math.max(0, 1 - (u - 0.42) / 0.58), 0.7) + 0.05);
        lead = u < 0.42 ? u * 0.15 * spec.chord : 0.063 * spec.chord - Math.pow((u - 0.42) / 0.58, 1.5) * spec.chord * 0.55;
      } else if (spec.shape === "broad") {
        chord = spec.chord * (u < 0.75 ? 1 - u * 0.1 : (1 - 0.75 * 0.1) * Math.sqrt(Math.max(0.2, 1 - (u - 0.75) / 0.25)));
        lead = u < 0.45 ? u * 0.12 * spec.chord : 0.054 * spec.chord - (u - 0.45) * 0.22 * spec.chord;
      } else {
        chord = spec.chord * (u < 0.55 ? 1 : Math.sqrt(Math.max(0.15, 1 - (u - 0.55) / 0.45)));
        lead = u < 0.45 ? u * 0.1 * spec.chord : 0.045 * spec.chord - (u - 0.45) * 0.35 * spec.chord;
      }
      const x = shoulderAt.x + side * u * spec.span;
      const camber = spec.chord * 0.07 * (1 - u * 0.7);
      const weights = jointWeights(u, [0.42], [shoulder, wrist], 0.07);
      skin.vertex(new THREE.Vector3(x, shoulderAt.y - camber * 0.3, shoulderAt.z + lead), weights, R.wing, u, u, 1);
      skin.vertex(new THREE.Vector3(x, shoulderAt.y + camber, shoulderAt.z + lead - chord * 0.3), weights, R.wing, u, u, 0.7);
      skin.vertex(new THREE.Vector3(x, shoulderAt.y, shoulderAt.z + lead - chord), weights, R.wing, u, u, 0);
    }
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 2; k++) {
        const a = start + i * 3 + k;
        const b = a + 3;
        // The upper surface faces +y on both wings.
        if (side > 0) {
          skin.tri(a, b, a + 1, 2);
          skin.tri(b, b + 1, a + 1, 2);
        } else {
          skin.tri(a, a + 1, b, 2);
          skin.tri(b, a + 1, b + 1, 2);
        }
      }
    }
  }
  const mesh = skin.build([coatMaterial("none", "feather"), glossMaterial, wingMaterial(spec.feathers)], spec.paint);
  // The wing is a single sheet: give it the sheet's own normal rather than an average.
  const g = mesh.geometry;
  const normals = g.attributes.normal as THREE.BufferAttribute;
  const parts = g.attributes.part as THREE.BufferAttribute;
  for (let i = 0; i < normals.count; i++) if (parts.getX(i) === R.wing) normals.setXYZ(i, 0, 1, 0);

  return {
    mesh,
    rig: (bones) => {
      let open = 1;
      let wingPhase = Math.random() * 6;
      let legPhase = 0;
      return (a: Anim) => {
        const flap = Math.max(0, a.flap ?? 1);
        const want = (a.flap ?? 1) < 0 ? 0 : 1;
        open += (want - open) * Math.min(1, a.dt * 5);
        wingPhase += a.dt * spec.beat * Math.PI * 2 * (0.35 + 0.65 * flap);
        const beat = Math.sin(wingPhase);
        for (const w of wings) {
          const s = bones[w.shoulder];
          const r = bones[w.wrist];
          // Folded wings are drawn into the body; the flanks are painted with them.
          s.scale.setScalar(Math.max(0.001, open));
          const dihedral = (1 - flap) * (spec.shape === "broad" ? 0.14 : 0.06);
          s.rotation.set(0, w.side * (1 - open) * 1.2, w.side * (flap * 0.85 * beat + dihedral));
          // Hand: lags the arm, sweeps back and flexes on the upstroke, tips curl up when gliding.
          r.rotation.set(0, w.side * flap * 0.35 * Math.max(0, Math.cos(wingPhase)), w.side * (flap * 0.45 * Math.sin(wingPhase - 0.9) + (1 - flap) * (spec.shape === "broad" ? 0.1 : -0.06)));
        }
        const flying = open > 0.5;
        // Herons fly with the neck folded into a tight S, the head drawn back onto the shoulders
        // over a bulging throat, and the legs trailing. The neck bone squashes along its length
        // (equally in y and z, so the head's counter-scale cancels without shearing).
        const retract = spec.retract ? open : 0;
        const squash = 1 - 0.62 * retract;
        const thick = 1 + 0.45 * retract;
        bones[neck].rotation.set(retract * 0.5 + (flying ? 0 : 0.08 * Math.sin(a.time * 0.5 + a.seed)), 0, 0);
        bones[neck].scale.set(thick, squash, squash);
        bones[head].scale.set(1 / thick, 1 / squash, 1 / squash);
        bones[head].rotation.set(-retract * 0.5, flying ? 0 : Math.sin(a.time * 0.7 + a.seed * 4) * 0.5 * Math.sin(a.time * 0.31 + a.seed), 0);
        bones[tail].rotation.x = flying ? Math.sin(wingPhase + 1) * 0.05 * flap : 0.05;
        legPhase += a.dt * a.speed * 4;
        for (let i = 0; i < legBones.length; i++) {
          const walk = Math.sin(legPhase + i * Math.PI) * Math.min(0.4, a.speed * 0.8);
          bones[legBones[i]].rotation.x = open * 1.45 + (1 - open) * walk;
        }
      };
    },
  };
}

// ---------- Swimmers ----------

export interface SwimSpec {
  length: number;
  /** Stations from the tail (0) to the nose (1): half-width, half-height above and below, as fractions of length. */
  profile: [number, number, number, number][];
  /** Cetaceans beat their flukes up and down; fish sweep their tails side to side. */
  vertical: boolean;
  /** Eye position: station, height above the axis, distance out from the axis (fractions of length). */
  eye: [number, number, number];
  fins: (kit: FinKit) => void;
  surface: Surface;
  pattern?: Pattern;
  /** Tail beats per second when cruising. */
  beat: number;
  paint: Paint;
}

export interface FinKit {
  skin: Skin;
  L: number;
  /** Body, then three tail bones from front to back. */
  bones: number[];
  /** Point on the body axis at station s (0 tail .. 1 nose). */
  at(s: number): THREE.Vector3;
  /** Half-width and half-heights of the body at station s. */
  size(s: number): [number, number, number];
  weigh(t: number, p: THREE.Vector3): Weights;
}

export function swimmer(spec: SwimSpec): Template {
  const skin = new Skin();
  const L = spec.length;
  const z = (s: number) => (s - 0.5) * L;
  const root = skin.bone(-1, new THREE.Vector3());
  const body = skin.bone(root, new THREE.Vector3(0, 0, z(0.62)));
  const t1 = skin.bone(body, new THREE.Vector3(0, 0, z(0.42)));
  const t2 = skin.bone(t1, new THREE.Vector3(0, 0, z(0.24)));
  const t3 = skin.bone(t2, new THREE.Vector3(0, 0, z(0.1)));
  const chain = [body, t1, t2, t3];
  const knots = [z(0.62), z(0.42), z(0.24), z(0.1)];
  const weigh = (_t: number, p: THREE.Vector3): Weights => {
    if (p.z >= knots[0]) return [[body, 1]];
    for (let i = 0; i < 3; i++) {
      if (p.z >= knots[i + 1]) {
        const k = smooth(knots[i], knots[i + 1], p.z);
        return [[chain[i], 1 - k], [chain[i + 1], k]];
      }
    }
    return [[t3, 1]];
  };
  const size = (s: number): [number, number, number] => {
    const pr = spec.profile;
    for (let i = 1; i < pr.length; i++) {
      if (s <= pr[i][0]) {
        const k = (s - pr[i - 1][0]) / (pr[i][0] - pr[i - 1][0]);
        return [THREE.MathUtils.lerp(pr[i - 1][1], pr[i][1], k) * L, THREE.MathUtils.lerp(pr[i - 1][2], pr[i][2], k) * L, THREE.MathUtils.lerp(pr[i - 1][3], pr[i][3], k) * L];
      }
    }
    const last = pr[pr.length - 1];
    return [last[1] * L, last[2] * L, last[3] * L];
  };
  const rings: Ring[] = spec.profile.map(([s, w, up, down]) => ({ c: new THREE.Vector3(0, (up - down) * L * 0.15, z(s)), w: w * L, up: up * L, down: down * L }));
  loft(skin, rings, 18, UP, weigh, R.torso);
  const [es, ey, ex] = spec.eye;
  eyes(skin, (side) => new THREE.Vector3(side * ex * L, ey * L, z(es)), L * 0.009, body);
  spec.fins({ skin, L, bones: chain, at: (s) => new THREE.Vector3(0, 0, z(s)), size, weigh });
  const mesh = skin.build([coatMaterial(spec.pattern ?? "none", spec.surface), glossMaterial, hornMaterial], spec.paint);
  return {
    mesh,
    rig: (bones) => {
      let phase = Math.random() * 6;
      return (a: Anim) => {
        phase += a.dt * spec.beat * Math.PI * 2 * (0.6 + Math.min(1.5, a.speed / Math.max(0.5, L)));
        const amp = spec.vertical ? 0.16 : 0.26;
        [t1, t2, t3].forEach((bone, i) => {
          const angle = Math.sin(phase - (i + 1) * 0.85) * amp * (0.45 + i * 0.35);
          if (spec.vertical) bones[bone].rotation.x = angle;
          else bones[bone].rotation.y = angle;
        });
        // The front of the body yaws a little against the tail.
        if (spec.vertical) bones[body].rotation.x = -Math.sin(phase) * 0.03;
        else bones[body].rotation.y = -Math.sin(phase) * 0.06;
      };
    },
  };
}

// ---------- Insects ----------

export interface Insect {
  root: THREE.Object3D;
  animate(time: number, dt: number): void;
}

const insectBody = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.1 });

function insectSegments(parts: [number, number, number, number, number][], radial = 7) {
  // parts: [z, half-width, half-height, colour] chain, as a loft without bones.
  const positions: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  for (let k = 0; k < parts.length; k++) {
    const [z, w, h, color, y] = parts[k];
    const c = new THREE.Color().setHex(color, THREE.SRGBColorSpace);
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      positions.push(Math.sin(a) * w, y + Math.cos(a) * h, z);
      colors.push(c.r, c.g, c.b);
    }
  }
  for (let k = 0; k < parts.length - 1; k++) {
    for (let j = 0; j < radial; j++) {
      const a = k * radial + j;
      const b = k * radial + ((j + 1) % radial);
      index.push(a, a + radial, b, b, a + radial, b + radial);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

const butterflyCache = new Map<number, { wing: THREE.BufferGeometry; body: THREE.BufferGeometry }>();
let butterflyWingMaterial: THREE.Material | null = null;

/** A butterfly: one textured pair of wings each side, a furry dark body, antennae. */
export function butterfly(row: number, rows: number, size: number, texture: THREE.Texture): Insect {
  if (!butterflyWingMaterial) {
    butterflyWingMaterial = new THREE.MeshStandardMaterial({ map: texture, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.7 });
  }
  let cached = butterflyCache.get(row);
  if (!cached) {
    const v0 = 1 - (row + 1) / rows;
    const v1 = 1 - row / rows;
    // The texture's row: body at u=0, forewing at the top (front), hindwing below (back).
    const wing = new THREE.BufferGeometry();
    const s = size;
    wing.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, s * 0.5, s, 0, s * 0.5, s, 0, -s * 0.5, 0, 0, -s * 0.5], 3));
    wing.setAttribute("uv", new THREE.Float32BufferAttribute([0, v1, 1, v1, 1, v0, 0, v0], 2));
    wing.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    wing.setIndex([0, 1, 2, 0, 2, 3]);
    const body = insectSegments([
      [-s * 0.55, s * 0.01, s * 0.01, 0x1a1612, 0],
      [-s * 0.4, s * 0.045, s * 0.045, 0x2a241c, 0],
      [-s * 0.05, s * 0.05, s * 0.05, 0x2a241c, 0],
      [s * 0.12, s * 0.065, s * 0.06, 0x332a20, 0],
      [s * 0.26, s * 0.055, s * 0.05, 0x1a1612, 0],
      [s * 0.32, s * 0.01, s * 0.01, 0x1a1612, 0],
      // Antennae, as a thin continuation.
      [s * 0.36, s * 0.006, s * 0.006, 0x111111, s * 0.04],
      [s * 0.7, s * 0.006, s * 0.006, 0x111111, s * 0.2],
      [s * 0.74, s * 0.016, s * 0.016, 0x111111, s * 0.22],
    ]);
    cached = { wing, body };
    butterflyCache.set(row, cached);
  }
  const root = new THREE.Group();
  root.add(new THREE.Mesh(cached.body, insectBody));
  const pivots: THREE.Object3D[] = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    const w = new THREE.Mesh(cached.wing, butterflyWingMaterial);
    w.scale.x = side;
    pivot.add(w);
    root.add(pivot);
    pivots.push(pivot);
  }
  const seed = Math.random() * 10;
  return {
    root,
    animate(time) {
      // Wings sweep from nearly closed above the back to a little below level.
      const beat = Math.sin(time * 15 + seed);
      const open = 0.55 + 0.85 * beat;
      pivots[0].rotation.z = -open;
      pivots[1].rotation.z = open;
      root.children[0].position.y = -beat * size * 0.04;
    },
  };
}

let dragonflyParts: { wing: THREE.BufferGeometry; body: THREE.BufferGeometry; material: THREE.Material } | null = null;

/** A dragonfly: four veined glassy wings held flat, a long blue abdomen, big eyes. */
export function dragonfly(texture: THREE.Texture): Insect {
  if (!dragonflyParts) {
    const span = 0.042;
    const chord = 0.011;
    const wing = new THREE.BufferGeometry();
    wing.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, chord * 0.5, span, 0, chord * 0.5, span, 0, -chord * 0.5, 0, 0, -chord * 0.5], 3));
    wing.setAttribute("uv", new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0], 2));
    wing.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    wing.setIndex([0, 1, 2, 0, 2, 3]);
    const body = insectSegments(
      [
        [-0.05, 0.0012, 0.0012, 0x1c2c3c, 0],
        [-0.048, 0.0024, 0.0024, 0x2a5a9a, 0],
        [-0.03, 0.0022, 0.0022, 0x2f6fb4, 0],
        [-0.012, 0.0025, 0.0025, 0x2f6fb4, 0],
        [-0.004, 0.004, 0.0045, 0x2a4a5a, 0],
        [0.006, 0.0045, 0.005, 0x3a5a4a, 0],
        [0.012, 0.0055, 0.005, 0x1f4a7a, 0.0005],
        [0.016, 0.0055, 0.0045, 0x1f4a7a, 0.0005],
        [0.019, 0.002, 0.002, 0x1f4a7a, 0],
      ],
      8,
    );
    dragonflyParts = {
      wing,
      body,
      material: new THREE.MeshStandardMaterial({ map: texture, transparent: true, depthWrite: false, side: THREE.DoubleSide, roughness: 0.15, metalness: 0 }),
    };
  }
  const parts = dragonflyParts;
  const root = new THREE.Group();
  root.add(new THREE.Mesh(parts.body, insectBody));
  const pivots: THREE.Object3D[] = [];
  for (const [z, sweep] of [[0.006, -0.08], [-0.002, 0.12]]) {
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(0, 0.003, z);
      const w = new THREE.Mesh(parts.wing, parts.material);
      w.scale.x = side;
      w.rotation.y = side * sweep;
      w.renderOrder = 2;
      pivot.add(w);
      root.add(pivot);
      pivots.push(pivot);
    }
  }
  const seed = Math.random() * 10;
  return {
    root,
    animate(time) {
      // A fast shimmer: fore and hind pairs beat out of phase.
      pivots.forEach((p, i) => {
        const pair = i < 2 ? 0 : Math.PI * 0.7;
        p.rotation.z = (i % 2 ? 1 : -1) * Math.sin(time * 70 + seed + pair) * 0.35;
      });
    },
  };
}
