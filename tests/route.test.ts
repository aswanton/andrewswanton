import { test } from "node:test";
import assert from "node:assert/strict";
import { createRoadField, generateRoute, type RoutePoint } from "../src/lib/ride/route.ts";

// Rolling hills with a lake in one corner.
const fake = {
  sample(x: number, z: number, out: any = {}) {
    out.height = 40 + 30 * Math.sin(x / 400) * Math.cos(z / 300) + 8 * Math.sin(z / 90);
    const lake = Math.hypot(x - 1500, z + 1500) < 500;
    out.water = lake ? out.height + 2 : -Infinity;
    return out;
  },
};

for (const profile of ["flat", "hilly"] as const) {
  test(`${profile} route: length, spacing and grades`, () => {
    const route = generateRoute(fake, { seed: 7, start: { x: 0, z: 0 }, heading: 0, length: 12000, profile });
    assert.ok(Math.abs(route.length - 12000) < 120, `length ${route.length}`);
    const n = route.xs.length;
    const limit = profile === "flat" ? 0.04 : 0.125;
    for (let i = 1; i < n; i++) {
      const d = Math.hypot(route.xs[i] - route.xs[i - 1], route.zs[i] - route.zs[i - 1]);
      assert.ok(Math.abs(d - route.spacing) < 0.6, `spacing ${d} at ${i}`);
      const grade = Math.abs(route.ys[i] - route.ys[i - 1]) / route.spacing;
      assert.ok(grade <= limit, `grade ${grade} at ${i}`);
    }
  });
}

test("hilly routes climb more than flat ones", () => {
  const climb = (profile: "flat" | "hilly") => {
    const r = generateRoute(fake, { seed: 3, start: { x: 0, z: 0 }, heading: 0, length: 10000, profile });
    let total = 0;
    for (let i = 1; i < r.ys.length; i++) total += Math.max(0, r.ys[i] - r.ys[i - 1]);
    return total;
  };
  assert.ok(climb("hilly") > climb("flat") * 1.5);
});

test("road field finds the road and its side", () => {
  const route = generateRoute(fake, { seed: 11, start: { x: 0, z: 0 }, heading: 0.5, length: 3000, profile: "hilly" });
  const field = createRoadField(route);
  const p: RoutePoint = { x: 0, z: 0, y: 0, heading: 0, grade: 0, curvature: 0 };
  field.at(1000, p);
  const hit = { dist: 0, offset: 0, y: 0 };
  assert.ok(field.query(p.x, p.z, hit));
  assert.ok(Math.abs(hit.offset) < 0.05 && Math.abs(hit.dist - 1000) < 1 && Math.abs(hit.y - p.y) < 0.05);
  // 3 m to the rider's right: forward is (-sin h, -cos h), right is (cos h, -sin h).
  assert.ok(field.query(p.x + Math.cos(p.heading) * 3, p.z - Math.sin(p.heading) * 3, hit));
  assert.ok(Math.abs(hit.offset - 3) < 0.1, `offset ${hit.offset}`);
  assert.equal(field.query(p.x + 5000, p.z + 5000, hit), false);
});
