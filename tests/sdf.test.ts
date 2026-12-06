import { test } from "node:test";
import assert from "node:assert/strict";
import { cross, dot, frameFrom, meshSdf, normalize, shapeDistance, smin, sub, type Vec3 } from "../src/lib/ride/sdf.ts";

test("a meshed sphere sits on its surface with outward normals and faces", () => {
  // Off the grid's points, as real shapes are (a surface exactly through a grid point leaves slivers).
  const r = 0.1013;
  const mesh = meshSdf((p) => Math.hypot(...p) - r, [-0.15, -0.15, -0.15], [0.15, 0.15, 0.15], 0.01);
  const n = mesh.positions.length / 3;
  assert.ok(n > 300, `only ${n} vertices`);
  for (let i = 0; i < n; i++) {
    const p: Vec3 = [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
    assert.ok(Math.abs(Math.hypot(...p) - r) < 0.002, `vertex off surface: ${Math.hypot(...p)}`);
    const nn: Vec3 = [mesh.normals[i * 3], mesh.normals[i * 3 + 1], mesh.normals[i * 3 + 2]];
    assert.ok(dot(nn, normalize(p)) > 0.95);
  }
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]];
    const pa: Vec3 = [mesh.positions[a * 3], mesh.positions[a * 3 + 1], mesh.positions[a * 3 + 2]];
    const pb: Vec3 = [mesh.positions[b * 3], mesh.positions[b * 3 + 1], mesh.positions[b * 3 + 2]];
    const pc: Vec3 = [mesh.positions[c * 3], mesh.positions[c * 3 + 1], mesh.positions[c * 3 + 2]];
    assert.ok(dot(cross(sub(pb, pa), sub(pc, pa)), pa) > 0, "face points inwards");
  }
  // Closed: every edge is shared by exactly two triangles.
  const edges = new Map<string, number>();
  for (let t = 0; t < mesh.indices.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = mesh.indices[t + e];
      const b = mesh.indices[t + ((e + 1) % 3)];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  assert.ok([...edges.values()].every((c) => c === 2));
});

test("shapes: ellipsoid, round cone and box distances", () => {
  const f = frameFrom([0, 1, 0], [1, 0, 0]);
  const e = { kind: "ellipsoid" as const, c: [0, 0, 0] as Vec3, f, r: [0.2, 0.1, 0.05] as Vec3 };
  assert.ok(Math.abs(shapeDistance([0, 0.3, 0], e) - 0.1) < 0.01);
  assert.ok(shapeDistance([0, 0, 0], e) < 0);
  const cone = { kind: "cone" as const, a: [0, 0, 0] as Vec3, b: [0, 1, 0] as Vec3, ra: 0.1, rb: 0.05 };
  assert.ok(Math.abs(shapeDistance([0.2, 0, 0], cone) - 0.1) < 1e-6);
  assert.ok(Math.abs(shapeDistance([0, 1.2, 0], cone) - 0.15) < 1e-6);
  const box = { kind: "box" as const, c: [0, 0, 0] as Vec3, f, h: [0.1, 0.2, 0.3] as Vec3, round: 0.01 };
  assert.ok(Math.abs(shapeDistance([0, 0.5, 0], box) - 0.4) < 1e-6);
  assert.ok(smin(0.1, 0.1, 0.05) < 0.1);
});
