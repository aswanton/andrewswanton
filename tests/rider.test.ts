import { test } from "node:test";
import assert from "node:assert/strict";
import { angleBetween, B, BIND_INPUT, fitRider, solvePose, type Body } from "../src/lib/ride/rider-fit.ts";
import { buildBody, buildHand, buildHead, buildHelmet, buildShoe } from "../src/lib/ride/rider-shape.ts";
import { cross, dot, length, sub } from "../src/lib/ride/sdf.ts";

const body = (height: number, posture = 0.5, form: "m" | "f" = "m"): Body => ({ height, build: 1, form, posture, hair: "short", beard: "none" });

test("the bike fits the rider: knee, torso, elbows and feet as a bike fit sets them", () => {
  for (const [h, posture, form] of [[1.62, 0, "f"], [1.78, 0.5, "m"], [1.95, 1, "m"]] as const) {
    const fit = fitRider(body(h, posture, form));
    const at = (crank: number, extra = {}) => solvePose(fit, { ...BIND_INPUT, crank, ...extra });
    const bottom = at(Math.PI).frames;
    const knee = angleBetween(bottom[B.thighR].y, bottom[B.shinR].y);
    assert.ok(knee > 28 && knee < 38, `knee at the bottom ${knee}`);
    const top = at(0).frames;
    assert.ok(angleBetween(top[B.thighR].y, top[B.shinR].y) > 95, "knee well bent at the top");
    const hoods = at(Math.PI / 2).frames;
    const trunk = sub(hoods[B.neck].o, hoods[B.pelvis].o);
    const torso = (Math.atan2(trunk[1], -trunk[2]) * 180) / Math.PI;
    assert.ok(torso > 36 && torso < 56, `torso ${torso}`);
    const elbow = angleBetween(hoods[B.upperR].y, hoods[B.foreR].y);
    assert.ok(elbow > 12 && elbow < 30, `elbow ${elbow}`);
    // Hands stay on the bars: the forearm ends at the wrist.
    assert.ok(length(sub(hoods[B.handR].o, hoods[B.foreR].o)) - fit.fore < 0.002);
    // Foot level at 3 o'clock, toes down at the bottom.
    const pitch = solvePose(fit, { ...BIND_INPUT, crank: Math.PI / 2 }).pedalPitch[1];
    assert.ok(Math.abs(pitch) < 0.03);
    assert.ok(solvePose(fit, { ...BIND_INPUT, crank: Math.PI }).pedalPitch[1] > 0.15);
    // Drops are lower than the hoods; standing brings the hips forward over the cranks.
    assert.ok(at(Math.PI / 2, { drops: 1 }).eye[1] < at(Math.PI / 2).eye[1] - 0.05);
    const standing = at(Math.PI / 2, { stand: 1 }).frames[B.pelvis].o;
    assert.ok(standing[2] < hoods[B.pelvis].o[2] - 0.08 && standing[1] > hoods[B.pelvis].o[1]);
    // Saddle height and bars scale with the rider.
    assert.ok(fit.saddleHeight > 0.39 * h && fit.saddleHeight < 0.43 * h, `saddle ${fit.saddleHeight}`);
    assert.ok(fit.grips.hoods[1] < fit.sit[1]);
  }
});

test("every bone frame is orthonormal and right-handed", () => {
  const fit = fitRider(body(1.8));
  for (const crank of [0, 1, 2, 3, 4, 5, 6]) {
    const { frames } = solvePose(fit, { ...BIND_INPUT, crank, stand: crank / 6, roll: 0.05, lookYaw: 0.3 });
    for (const f of frames) {
      assert.ok(Math.abs(length(f.x) - 1) < 1e-6 && Math.abs(length(f.y) - 1) < 1e-6 && Math.abs(length(f.z) - 1) < 1e-6);
      assert.ok(Math.abs(dot(f.x, f.y)) < 1e-6 && Math.abs(dot(f.y, f.z)) < 1e-6);
      assert.ok(dot(cross(f.x, f.y), f.z) > 0.999);
    }
  }
});

test("rider meshes: skin weights are normalised, kit fields mark jersey, shorts and socks", () => {
  const fit = fitRider(body(1.78));
  const bind = solvePose(fit, BIND_INPUT);
  const started = performance.now();
  const mesh = buildBody(fit, bind);
  const took = performance.now() - started;
  const n = mesh.positions.length / 3;
  assert.ok(n > 15000 && n < 60000, `${n} vertices`);
  assert.ok(took < 4000, `body took ${took} ms`);
  let jersey = 0;
  let shorts = 0;
  let socks = 0;
  for (let v = 0; v < n; v++) {
    const w = mesh.skinWeight.subarray(v * 4, v * 4 + 4);
    assert.ok(Math.abs(w[0] + w[1] + w[2] + w[3] - 1) < 1e-4);
    const [j, s, k] = mesh.kit.subarray(v * 4, v * 4 + 3);
    if (j > 0) jersey++;
    else if (s > 0) shorts++;
    else if (k > 0) socks++;
  }
  assert.ok(jersey > n * 0.25 && shorts > n * 0.12 && socks > n * 0.02, `${jersey} ${shorts} ${socks} of ${n}`);
  for (const m of [buildHead(fit), buildHand(fit, 1), buildShoe(fit, -1), buildHelmet(fit)]) assert.ok(m.indices.length > 3000);
});

test("kit edges are smooth: no field jumps across a triangle, so collars and hems draw as clean lines", () => {
  const fit = fitRider(body(1.78, 0.5, "f"));
  const mesh = buildBody(fit, solvePose(fit, BIND_INPUT));
  const p = mesh.positions;
  const steepest = [0, 0, 0, 0];
  const edge = (a: number, b: number) => {
    const d = Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
    if (d < 1e-4) return;
    for (let c = 0; c < 4; c++) {
      const fa = mesh.kit[a * 4 + c];
      const fb = mesh.kit[b * 4 + c];
      // Only edges near a line matter: that's where a jump shows.
      if (Math.min(Math.abs(fa), Math.abs(fb)) > 0.03 && Math.sign(fa) === Math.sign(fb)) continue;
      steepest[c] = Math.max(steepest[c], Math.abs(fa - fb) / d);
    }
  };
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]];
    edge(a, b);
    edge(b, c);
    edge(c, a);
  }
  // A blend across a joint is steep but smooth (under ~8 per metre); a jump between bones is in the hundreds.
  assert.ok(steepest.every((g) => g < 12), `steepest field slopes ${steepest.map((g) => g.toFixed(1)).join(", ")}`);
});

const athlete: Body = { height: 1.77, build: 0.95, form: "m", posture: 0.6, hair: "short", beard: "stubble" };

test("a lean athlete's girths: arms, waist and legs within about 12% of a 1.77 m, 66 kg rider's", () => {
  const fit = fitRider(athlete);
  const pose = solvePose(fit, BIND_INPUT);
  const mesh = buildBody(fit, pose);
  const P = mesh.positions;
  const I = mesh.indices;
  const vtx = (i: number) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]] as [number, number, number];
  // Slice across a bone and add up the cut through its own surface.
  const girth = (bone: number, along: number, reach: number, bones: number[]) => {
    const f = pose.frames[bone];
    const o = f.o.map((c, a) => c + f.y[a] * along) as [number, number, number];
    let total = 0;
    for (let t = 0; t < I.length; t += 3) {
      const ids = [I[t], I[t + 1], I[t + 2]];
      if (!ids.some((i) => bones.includes(mesh.skinIndex[i * 4]))) continue;
      const ps = ids.map(vtx);
      const d = ps.map((p) => dot(sub(p, o), f.y));
      const cut: [number, number, number][] = [];
      for (let e = 0; e < 3; e++) {
        const [a, b] = [e, (e + 1) % 3];
        if (d[a] < 0 !== d[b] < 0) cut.push(ps[a].map((c, k) => c + (ps[b][k] - c) * (d[a] / (d[a] - d[b]))) as [number, number, number]);
      }
      if (cut.length === 2 && length(sub(cut[0], o)) < reach && length(sub(cut[1], o)) < reach) total += length(sub(cut[0], cut[1]));
    }
    return total * 100;
  };
  const torso = [B.pelvis, B.abdomen, B.chest, B.neck];
  const rows: [string, number, number, number, number[], number][] = [
    ["waist", B.abdomen, 0.06, 0.2, torso, 76],
    ["upper arm", B.upperR, fit.upper * 0.5, 0.08, [B.upperR], 28],
    ["forearm", B.foreR, fit.fore * 0.25, 0.07, [B.foreR], 25.5],
    ["wrist", B.foreR, fit.fore * 0.97, 0.05, [B.foreR], 16.5],
    ["thigh", B.thighR, fit.thigh * 0.3, 0.13, [B.thighR], 54],
    ["calf", B.shinR, fit.shin * 0.28, 0.09, [B.shinR], 36],
  ];
  for (const [name, bone, along, reach, bones, target] of rows) {
    const g = girth(bone, along, reach, bones);
    assert.ok(Math.abs(g / target - 1) < 0.12, `${name} ${g.toFixed(1)} cm, want about ${target}`);
  }
});

test("the face: nose out in front, eyes set back under the brow, the crown about 12 cm above the eyes", () => {
  const fit = fitRider(athlete);
  const head = buildHead(fit);
  const P = head.positions;
  const n = P.length / 3;
  let nose = Infinity;
  let noseY = 0;
  let top = -Infinity;
  let brow = Infinity;
  let eye = Infinity;
  for (let v = 0; v < n; v++) {
    const [x, y, z] = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
    if (z < nose) [nose, noseY] = [z, y];
    top = Math.max(top, y);
    if (Math.abs(x) > 0.025 && Math.abs(x) < 0.037 && y > 0.034 && y < 0.042) brow = Math.min(brow, z);
    if (head.kit[v * 4] > 0) eye = Math.min(eye, z);
  }
  assert.ok(noseY < 0 && noseY > -0.03, `nose tip at y ${noseY}`);
  assert.ok(eye > brow + 0.002, `eyes ${eye} sit behind the brow ${brow}`);
  assert.ok(nose < eye - 0.025, `the nose stands ${(eye - nose) * 100} cm in front of the eyes`);
  assert.ok(top - 0.0205 > 0.11 && top - 0.0205 < 0.13, `crown ${top} m`);
  for (let v = 0; v < n; v++) assert.ok(head.ao[v] >= 0.15 && head.ao[v] <= 1);
});

test("the helmet sits on the head: a small gap at the crown, clear of the ears", () => {
  const fit = fitRider(athlete);
  const head = buildHead(fit);
  const helmet = buildHelmet(fit);
  const near = (P: Float32Array, keep: (x: number, y: number, z: number) => boolean, pick: (a: number, b: number) => number, start: number) => {
    let best = start;
    for (let v = 0; v < P.length / 3; v++) if (keep(P[v * 3], P[v * 3 + 1], P[v * 3 + 2])) best = pick(best, P[v * 3 + 1]);
    return best;
  };
  const crown = near(head.positions, (x, _y, z) => Math.abs(x) < 0.01 && Math.abs(z - 0.01) < 0.02, Math.max, -Infinity);
  const shell = near(helmet.positions, (x, y, z) => Math.abs(x) < 0.01 && Math.abs(z - 0.01) < 0.02 && y > crown - 0.01, Math.min, Infinity);
  assert.ok(shell - crown > 0.003 && shell - crown < 0.025, `crown gap ${((shell - crown) * 100).toFixed(1)} cm`);
  // The ear stands out past the side of the skull.
  const earTop = near(head.positions, (x, y, z) => Math.abs(x) > 0.076 && Math.abs(z - 0.016) < 0.025 && y < 0.05, Math.max, -Infinity);
  const rim = near(helmet.positions, (x, _y, z) => Math.abs(x) > 0.06 && Math.abs(z - 0.016) < 0.02, Math.min, Infinity);
  assert.ok(rim > earTop + 0.005, `helmet rim ${rim} above the ear ${earTop}`);
});
