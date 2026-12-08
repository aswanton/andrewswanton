// Signed distance shapes for organic models (the rider's body, head, hands and shoes), and a
// mesher that turns them into smooth triangle meshes (surface nets with projection to the surface).
// Pure maths: no three.js, so it can be tested in Node.

export type Vec3 = [number, number, number];

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Polynomial smooth minimum: blends two surfaces over a width of about k. */
export function smin(a: number, b: number, k: number) {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
export const smax = (a: number, b: number, k: number) => -smin(-a, -b, k);

/** A frame for a shape: u along the bone, v to the side, w = the third axis. */
export interface Frame {
  u: Vec3;
  v: Vec3;
  w: Vec3;
}

/** Frame with u along `dir` and v as close to `side` as possible. */
export function frameFrom(dir: Vec3, side: Vec3): Frame {
  const u = normalize(dir);
  const v = normalize(sub(side, scale(u, dot(side, u))));
  return { u, v, w: cross(v, u) };
}

export type Shape =
  | { kind: "ellipsoid"; c: Vec3; f: Frame; r: Vec3 }
  | { kind: "cone"; a: Vec3; b: Vec3; ra: number; rb: number }
  | { kind: "box"; c: Vec3; f: Frame; h: Vec3; round: number };

/** Ellipsoid (radii along the frame's u, v, w); iq's bound approximation. */
function sdEllipsoid(p: Vec3, s: { c: Vec3; f: Frame; r: Vec3 }) {
  const dx = p[0] - s.c[0];
  const dy = p[1] - s.c[1];
  const dz = p[2] - s.c[2];
  const { u, v, w } = s.f;
  const [r0, r1, r2] = s.r;
  const x = (dx * u[0] + dy * u[1] + dz * u[2]) / r0;
  const y = (dx * v[0] + dy * v[1] + dz * v[2]) / r1;
  const z = (dx * w[0] + dy * w[1] + dz * w[2]) / r2;
  const k0 = Math.sqrt(x * x + y * y + z * z);
  const k1 = Math.sqrt((x / r0) ** 2 + (y / r1) ** 2 + (z / r2) ** 2);
  return k1 > 1e-9 ? (k0 * (k0 - 1)) / k1 : -Math.min(r0, r1, r2);
}

/** Capsule with different radii at each end (iq's round cone). */
function sdRoundCone(p: Vec3, a: Vec3, b: Vec3, r1: number, r2: number) {
  const bx = b[0] - a[0];
  const by = b[1] - a[1];
  const bz = b[2] - a[2];
  const l2 = bx * bx + by * by + bz * bz;
  const rr = r1 - r2;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  const px = p[0] - a[0];
  const py = p[1] - a[1];
  const pz = p[2] - a[2];
  const y = px * bx + py * by + pz * bz;
  const z = y - l2;
  const qx = px * l2 - bx * y;
  const qy = py * l2 - by * y;
  const qz = pz * l2 - bz * y;
  const x2 = qx * qx + qy * qy + qz * qz;
  const y2 = y * y * l2;
  const z2 = z * z * l2;
  const k = Math.sign(rr) * rr * rr * x2;
  if (Math.sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
  if (Math.sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
  return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
}

function sdBox(p: Vec3, s: { c: Vec3; f: Frame; h: Vec3; round: number }) {
  const dx = p[0] - s.c[0];
  const dy = p[1] - s.c[1];
  const dz = p[2] - s.c[2];
  const { u, v, w } = s.f;
  const qx = Math.abs(dx * u[0] + dy * u[1] + dz * u[2]) - s.h[0] + s.round;
  const qy = Math.abs(dx * v[0] + dy * v[1] + dz * v[2]) - s.h[1] + s.round;
  const qz = Math.abs(dx * w[0] + dy * w[1] + dz * w[2]) - s.h[2] + s.round;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  const oz = Math.max(qz, 0);
  return Math.sqrt(ox * ox + oy * oy + oz * oz) + Math.min(Math.max(qx, qy, qz), 0) - s.round;
}

export function shapeDistance(p: Vec3, s: Shape) {
  if (s.kind === "ellipsoid") return sdEllipsoid(p, s);
  if (s.kind === "cone") return sdRoundCone(p, s.a, s.b, s.ra, s.rb);
  return sdBox(p, s);
}

/** Axis-aligned bounds of a shape, padded. */
export function shapeBounds(s: Shape, pad = 0): [Vec3, Vec3] {
  if (s.kind === "cone") {
    const r = Math.max(s.ra, s.rb) + pad;
    return [
      [Math.min(s.a[0], s.b[0]) - r, Math.min(s.a[1], s.b[1]) - r, Math.min(s.a[2], s.b[2]) - r],
      [Math.max(s.a[0], s.b[0]) + r, Math.max(s.a[1], s.b[1]) + r, Math.max(s.a[2], s.b[2]) + r],
    ];
  }
  const r = (s.kind === "ellipsoid" ? Math.max(...s.r) : Math.hypot(...s.h)) + pad;
  return [
    [s.c[0] - r, s.c[1] - r, s.c[2] - r],
    [s.c[0] + r, s.c[1] + r, s.c[2] + r],
  ];
}

export interface Mesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

/**
 * Mesh the surface f(p) = 0 inside [min, max] with cells of size `h`. A coarse pass (4× the cell
 * size) finds where the surface can be; only those blocks are refined, and the exact field is
 * only evaluated close to the surface.
 */
export function meshSdf(f: (p: Vec3) => number, min: Vec3, max: Vec3, h: number): Mesh {
  const C = 4;
  const H = h * C;
  // Fine grid sized to whole coarse blocks.
  const bx = Math.max(1, Math.ceil((max[0] - min[0]) / H));
  const by = Math.max(1, Math.ceil((max[1] - min[1]) / H));
  const bz = Math.max(1, Math.ceil((max[2] - min[2]) / H));
  const nx = bx * C + 1;
  const ny = by * C + 1;
  const nz = bz * C + 1;
  const cx = bx + 1;
  const cy = by + 1;
  const cz = bz + 1;
  const coarse = new Float32Array(cx * cy * cz);
  for (let k = 0; k < cz; k++)
    for (let j = 0; j < cy; j++)
      for (let i = 0; i < cx; i++) coarse[i + cx * (j + cy * k)] = f([min[0] + i * H, min[1] + j * H, min[2] + k * H]);

  // A block whose corners are all well outside (or inside) can't hold any surface: within a
  // block every point is at most 0.87 H from a corner, and the field changes no faster than distance.
  const band = H * 1.6;
  const grid = new Float32Array(nx * ny * nz).fill(band);
  const active = new Uint8Array(bx * by * bz);
  const c = (a: number, b: number, d: number) => coarse[a + cx * (b + cy * d)];
  for (let K = 0; K < bz; K++)
    for (let J = 0; J < by; J++)
      for (let I = 0; I < bx; I++) {
        const v000 = c(I, J, K);
        const v100 = c(I + 1, J, K);
        const v010 = c(I, J + 1, K);
        const v110 = c(I + 1, J + 1, K);
        const v001 = c(I, J, K + 1);
        const v101 = c(I + 1, J, K + 1);
        const v011 = c(I, J + 1, K + 1);
        const v111 = c(I + 1, J + 1, K + 1);
        const lo = Math.min(v000, v100, v010, v110, v001, v101, v011, v111);
        const hi = Math.max(v000, v100, v010, v110, v001, v101, v011, v111);
        if (lo > band) continue;
        if (hi < -band) {
          for (let k = K * C; k <= K * C + C; k++)
            for (let j = J * C; j <= J * C + C; j++)
              for (let i = I * C; i <= I * C + C; i++) grid[i + nx * (j + ny * k)] = -band;
          continue;
        }
        active[I + bx * (J + by * K)] = 1;
        for (let k = 0; k <= C; k++) {
          const tk = k / C;
          for (let j = 0; j <= C; j++) {
            const tj = j / C;
            for (let i = 0; i <= C; i++) {
              const ti = i / C;
              const v =
                (1 - tk) * ((1 - tj) * ((1 - ti) * v000 + ti * v100) + tj * ((1 - ti) * v010 + ti * v110)) +
                tk * ((1 - tj) * ((1 - ti) * v001 + ti * v101) + tj * ((1 - ti) * v011 + ti * v111));
              const gi = I * C + i;
              const gj = J * C + j;
              const gk = K * C + k;
              grid[gi + nx * (gj + ny * gk)] = Math.abs(v) < band ? f([min[0] + gi * h, min[1] + gj * h, min[2] + gk * h]) : v;
            }
          }
        }
      }

  // One vertex per cell the surface passes through, at the mean of its edge crossings.
  const cellVertex = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const verts: number[] = [];
  const corner = new Float32Array(8);
  const EDGES = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  const tris: number[] = [];
  const cell = (i: number, j: number, k: number) => cellVertex[i + (nx - 1) * (j + (ny - 1) * k)];
  for (let pass = 0; pass < 2; pass++)
    for (let K = 0; K < bz; K++)
      for (let J = 0; J < by; J++)
        for (let I = 0; I < bx; I++) {
          if (!active[I + bx * (J + by * K)]) continue;
          for (let k = K * C; k < K * C + C; k++)
            for (let j = J * C; j < J * C + C; j++)
              for (let i = I * C; i < I * C + C; i++) {
                if (pass === 0) {
                  let mask = 0;
                  for (let q = 0; q < 8; q++) {
                    const v = grid[i + (q & 1) + nx * (j + ((q >> 1) & 1) + ny * (k + ((q >> 2) & 1)))];
                    corner[q] = v;
                    if (v < 0) mask |= 1 << q;
                  }
                  if (mask === 0 || mask === 255) continue;
                  let sx = 0;
                  let sy = 0;
                  let sz = 0;
                  let n = 0;
                  for (const [a, b] of EDGES) {
                    const va = corner[a];
                    const vb = corner[b];
                    if (va < 0 === vb < 0) continue;
                    const t = va / (va - vb);
                    sx += (a & 1) + ((b & 1) - (a & 1)) * t;
                    sy += ((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * t;
                    sz += ((a >> 2) & 1) + (((b >> 2) & 1) - ((a >> 2) & 1)) * t;
                    n++;
                  }
                  cellVertex[i + (nx - 1) * (j + (ny - 1) * k)] = verts.length / 3;
                  verts.push(min[0] + (i + sx / n) * h, min[1] + (j + sy / n) * h, min[2] + (k + sz / n) * h);
                  continue;
                }
                // A quad for every grid edge the surface crosses, joining the four cells around it.
                const v0 = grid[i + nx * (j + ny * k)];
                for (let axis = 0; axis < 3; axis++) {
                  const i1 = i + (axis === 0 ? 1 : 0);
                  const j1 = j + (axis === 1 ? 1 : 0);
                  const k1 = k + (axis === 2 ? 1 : 0);
                  const v1 = grid[i1 + nx * (j1 + ny * k1)];
                  if (v0 < 0 === v1 < 0) continue;
                  let q: number[];
                  if (axis === 0) {
                    if (j < 1 || k < 1) continue;
                    q = [cell(i, j - 1, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i, j - 1, k)];
                  } else if (axis === 1) {
                    if (i < 1 || k < 1) continue;
                    q = [cell(i - 1, j, k - 1), cell(i - 1, j, k), cell(i, j, k), cell(i, j, k - 1)];
                  } else {
                    if (i < 1 || j < 1) continue;
                    q = [cell(i - 1, j - 1, k), cell(i, j - 1, k), cell(i, j, k), cell(i - 1, j, k)];
                  }
                  if (q.some((x) => x < 0)) continue;
                  tris.push(q[0], q[1], q[2], q[0], q[2], q[3]);
                }
              }
        }

  // Snap vertices onto the true surface and take normals from the field's gradient.
  const count = verts.length / 3;
  const positions = new Float32Array(verts);
  const normals = new Float32Array(count * 3);
  const e = h * 0.25;
  for (let v = 0; v < count; v++) {
    let p: Vec3 = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
    let g: Vec3 = [0, 0, 1];
    for (let iter = 0; iter < 2; iter++) {
      // Four samples on a tetrahedron give both the value (their mean) and the gradient.
      const a = f([p[0] + e, p[1] - e, p[2] - e]);
      const b = f([p[0] - e, p[1] - e, p[2] + e]);
      const c = f([p[0] - e, p[1] + e, p[2] - e]);
      const d = f([p[0] + e, p[1] + e, p[2] + e]);
      g = [a - b - c + d, -a - b + c + d, -a + b - c + d];
      const gl = length(g) / (4 * e);
      if (gl < 1e-6) break;
      const step = Math.max(-h, Math.min(h, (a + b + c + d) / 4 / gl));
      p = sub(p, scale(normalize(g), step));
    }
    positions.set(p, v * 3);
    normals.set(normalize(g), v * 3);
  }

  // Wind every triangle so it faces along the field's gradient (outwards).
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t];
    const b = tris[t + 1];
    const c = tris[t + 2];
    const pa: Vec3 = [positions[a * 3], positions[a * 3 + 1], positions[a * 3 + 2]];
    const pb: Vec3 = [positions[b * 3], positions[b * 3 + 1], positions[b * 3 + 2]];
    const pc: Vec3 = [positions[c * 3], positions[c * 3 + 1], positions[c * 3 + 2]];
    const n = cross(sub(pb, pa), sub(pc, pa));
    const avg: Vec3 = [
      normals[a * 3] + normals[b * 3] + normals[c * 3],
      normals[a * 3 + 1] + normals[b * 3 + 1] + normals[c * 3 + 1],
      normals[a * 3 + 2] + normals[b * 3 + 2] + normals[c * 3 + 2],
    ];
    if (dot(n, avg) < 0) {
      tris[t + 1] = c;
      tris[t + 2] = b;
    }
  }
  return { positions, normals, indices: new Uint32Array(tris) };
}

/**
 * Taubin smoothing (alternate shrink and inflate steps of the umbrella operator, so the shape
 * keeps its volume): irons out the small bumps where blended shapes meet without melting the
 * larger forms. `hold` (0..1 per vertex) keeps chosen vertices still. Normals are recomputed.
 */
export function smoothMesh(mesh: Mesh, passes: number, hold?: (v: number) => number): Mesh {
  const P = mesh.positions;
  const I = mesh.indices;
  const n = P.length / 3;
  // Neighbour lists from the triangle edges (CSR layout).
  const degree = new Uint32Array(n);
  for (let t = 0; t < I.length; t++) degree[I[t]] += 2;
  const start = new Uint32Array(n + 1);
  for (let v = 0; v < n; v++) start[v + 1] = start[v] + degree[v];
  const fill = start.slice(0, n);
  const nb = new Uint32Array(start[n]);
  for (let t = 0; t < I.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = I[t + e];
      const b = I[t + ((e + 1) % 3)];
      nb[fill[a]++] = b;
      nb[fill[b]++] = a;
    }
  const keep = new Float32Array(n);
  for (let v = 0; v < n; v++) keep[v] = hold ? 1 - Math.min(1, Math.max(0, hold(v))) : 1;
  const next = new Float32Array(P.length);
  const step = (k: number) => {
    for (let v = 0; v < n; v++) {
      let x = 0, y = 0, z = 0;
      const c = start[v + 1] - start[v];
      for (let j = start[v]; j < start[v + 1]; j++) {
        const u = nb[j];
        x += P[u * 3];
        y += P[u * 3 + 1];
        z += P[u * 3 + 2];
      }
      const w = c ? k * keep[v] : 0;
      next[v * 3] = P[v * 3] + w * (x / c - P[v * 3]);
      next[v * 3 + 1] = P[v * 3 + 1] + w * (y / c - P[v * 3 + 1]);
      next[v * 3 + 2] = P[v * 3 + 2] + w * (z / c - P[v * 3 + 2]);
    }
    P.set(next);
  };
  for (let i = 0; i < passes; i++) {
    step(0.5);
    step(-0.53);
  }
  // Area-weighted face normals, summed at the corners.
  const N = new Float32Array(P.length);
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t], I[t + 1], I[t + 2]];
    const ab: Vec3 = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]];
    const ac: Vec3 = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]];
    const f = cross(ab, ac);
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) N[v * 3 + k] += f[k];
  }
  for (let v = 0; v < n; v++) {
    const l = Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]) || 1;
    for (let k = 0; k < 3; k++) N[v * 3 + k] /= l;
  }
  mesh.normals = N;
  return mesh;
}
