// The ride's road surface: a ribbon along the route, built in pieces around the rider.
// Asphalt with painted lines through most of the world; packed gravel in desert and tundra.
import * as THREE from "three";
import { Biome, newSample, type Terrain } from "../world/terrain";
import { ROAD_HALF_WIDTH, type RouteData } from "./route";

const PIECE = 50; // nodes per mesh piece (500 m at 10 m spacing)
const BEHIND = 400;
const AHEAD = 2400;
/** Metres of road one texture repeat covers. */
const REPEAT = 12;

function asphaltTexture(gravel: boolean) {
  const w = 256;
  const h = 512;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const image = ctx.createImageData(w, h);
  const d = image.data;
  let seed = gravel ? 91 : 17;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w;
      // Worn wheel tracks are smoother and a little darker (asphalt) or packed lighter (gravel).
      const track = Math.exp(-(((u - 0.3) / 0.07) ** 2)) + Math.exp(-(((u - 0.7) / 0.07) ** 2));
      const grain = rand();
      const o = (y * w + x) * 4;
      if (gravel) {
        const v = 0.58 + grain * 0.22 - track * 0.04 + (grain > 0.97 ? -0.2 : 0);
        d[o] = v * 205;
        d[o + 1] = v * 180;
        d[o + 2] = v * 140;
      } else {
        const stone = grain > 0.992 ? 0.06 : 0;
        const v = 0.24 + grain * 0.06 + stone - track * 0.035;
        d[o] = v * 255;
        d[o + 1] = v * 255;
        d[o + 2] = v * 262;
      }
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  if (!gravel) {
    // Solid white edge lines and a dashed centre line (3 m dash, 9 m gap), slightly worn.
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = "#e9e6dc";
    ctx.fillRect(w * 0.035, 0, w * 0.022, h);
    ctx.fillRect(w * (1 - 0.057), 0, w * 0.022, h);
    ctx.fillStyle = "#e8c84a";
    ctx.fillRect(w * 0.492, 0, w * 0.016, h * (3 / REPEAT));
    ctx.globalAlpha = 1;
    for (let k = 0; k < 900; k++) {
      ctx.fillStyle = `rgba(40,40,42,${0.2 + rand() * 0.3})`;
      ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 2, 1 + rand() * 2);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function roadMaterial(gravel: boolean) {
  const material = new THREE.MeshStandardMaterial({ map: asphaltTexture(gravel), roughness: gravel ? 0.97 : 0.88, metalness: 0 });
  // Far-off terrain is coarser than the road's corridor; lift distant road a touch so the
  // ground never pokes through it.
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      "#include <project_vertex>",
      `{
        vec4 roadWorld = modelMatrix * vec4(transformed, 1.0);
        transformed.y += clamp(distance(roadWorld.xyz, cameraPosition) - 50.0, 0.0, 4000.0) * 0.005;
      }
      #include <project_vertex>`,
    );
  };
  return material;
}

export function createRoadMesh(scene: THREE.Scene, route: RouteData, terrain: Terrain) {
  const asphalt = roadMaterial(false);
  const gravel = roadMaterial(true);
  const pieces = new Map<number, THREE.Mesh>();
  const probe = newSample();
  const count = route.xs.length;
  const ACROSS = [-1, -0.5, 0, 0.5, 1];

  function build(piece: number) {
    const start = piece * PIECE;
    const end = Math.min(count - 1, start + PIECE);
    const rows = end - start + 1;
    const positions = new Float32Array(rows * ACROSS.length * 3);
    const uvs = new Float32Array(rows * ACROSS.length * 2);
    const { xs, zs, ys } = route;
    for (let r = 0; r < rows; r++) {
      const i = start + r;
      const a = Math.max(0, i - 1);
      const b = Math.min(count - 1, i + 1);
      const dx = xs[b] - xs[a];
      const dz = zs[b] - zs[a];
      const len = Math.hypot(dx, dz) || 1;
      // Right of forward (fx, fz) is (−fz, fx).
      const rx = -dz / len;
      const rz = dx / len;
      ACROSS.forEach((k, c) => {
        const v = r * ACROSS.length + c;
        positions[v * 3] = xs[i] + rx * k * ROAD_HALF_WIDTH;
        positions[v * 3 + 1] = ys[i] + 0.02;
        positions[v * 3 + 2] = zs[i] + rz * k * ROAD_HALF_WIDTH;
        uvs[v * 2] = (k + 1) / 2;
        uvs[v * 2 + 1] = (i * route.spacing) / REPEAT;
      });
    }
    const indices: number[] = [];
    for (let r = 0; r < rows - 1; r++)
      for (let c = 0; c < ACROSS.length - 1; c++) {
        const p = r * ACROSS.length + c;
        const q = p + ACROSS.length;
        indices.push(p, p + 1, q, p + 1, q + 1, q);
      }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    // Desert and tundra roads are gravel tracks.
    const mid = Math.min(count - 1, start + PIECE / 2);
    terrain.sample(xs[mid], zs[mid], probe);
    const rough = probe.weights[Biome.Desert] + probe.weights[Biome.Tundra] > 0.5;
    const mesh = new THREE.Mesh(geometry, rough ? gravel : asphalt);
    mesh.receiveShadow = true;
    mesh.frustumCulled = true;
    geometry.computeBoundingSphere();
    return mesh;
  }

  function update(dist: number) {
    const first = Math.max(0, Math.floor((dist - BEHIND) / route.spacing / PIECE));
    const last = Math.floor(Math.min(route.length, dist + AHEAD) / route.spacing / PIECE);
    for (const [piece, mesh] of pieces) {
      if (piece < first || piece > last) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        pieces.delete(piece);
      }
    }
    for (let piece = first; piece <= last; piece++) {
      if (pieces.has(piece) || piece * PIECE >= count - 1) continue;
      const mesh = build(piece);
      pieces.set(piece, mesh);
      scene.add(mesh);
    }
  }

  function dispose() {
    for (const mesh of pieces.values()) {
      scene.remove(mesh);
      mesh.geometry.dispose();
    }
    pieces.clear();
    asphalt.map?.dispose();
    gravel.map?.dispose();
    asphalt.dispose();
    gravel.dispose();
  }

  return { update, dispose };
}
