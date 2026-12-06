import { test } from "node:test";
import assert from "node:assert/strict";
import { stepSpeed, gearGrade, GEARS } from "../src/lib/ride/physics.ts";
import { summarize, toGpx, worldToLatLon, type RideSample } from "../src/lib/ride/ridefile.ts";

const rider = { mass: 83, cda: 0.32 };

function settle(power: number, grade: number, v0 = 0) {
  let v = v0;
  for (let i = 0; i < 6000; i++) v = stepSpeed(v, power, grade, rider, 0.05);
  return v;
}

test("250 W on the flat settles near 10.3 m/s", () => {
  const v = settle(250, 0);
  assert.ok(Math.abs(v - 10.3) < 0.3, `got ${v}`);
});

test("no power on a climb stops and never goes negative or NaN", () => {
  let v = 5;
  for (let i = 0; i < 2000; i++) {
    v = stepSpeed(v, 0, 0.05, rider, 0.05);
    assert.ok(Number.isFinite(v) && v >= 0, `bad speed ${v}`);
  }
  assert.equal(v, 0);
});

test("no power downhill speeds up", () => {
  assert.ok(settle(0, -0.06) > 10);
});

test("24 gears, low to high", () => {
  assert.equal(GEARS.length, 24);
  assert.ok(GEARS[0] < 0.8 && GEARS[23] > 4.8);
});

test("a harder gear asks the trainer for more", () => {
  const easy = gearGrade({ cadence: 90, ratio: GEARS[8], roadGrade: 0.03, trainerSpeed: 8, mass: 83, cda: 0.32 });
  const hard = gearGrade({ cadence: 90, ratio: GEARS[16], roadGrade: 0.03, trainerSpeed: 8, mass: 83, cda: 0.32 });
  assert.ok(hard > easy, `${hard} <= ${easy}`);
  assert.ok(Number.isFinite(gearGrade({ cadence: 0, ratio: GEARS[8], roadGrade: 0.03, trainerSpeed: 0, mass: 83, cda: 0.32 })));
});

function samples(n: number, power: number): RideSample[] {
  return Array.from({ length: n }, (_, i) => ({ t: i, x: i * 8, z: -i * 8, y: 10 + i * 0.1, dist: i * 11.3, speed: 11.3, power, cadence: 90, hr: 140 }));
}

test("constant 200 W summary", () => {
  const s = summarize(samples(60, 200));
  assert.equal(Math.round(s.avgPower), 200);
  assert.equal(Math.round(s.normPower), 200);
  assert.equal(Math.round(s.kj), 12);
  assert.equal(s.avgHr, 140);
  assert.ok(s.climb > 5);
});

test("north is -z and GPX carries power, heart rate and cadence", () => {
  const [lat] = worldToLatLon(0, -1000);
  assert.ok(lat > -30);
  const gpx = toGpx(samples(3, 250), { name: "Test ride", start: new Date("2026-12-06T10:00:00Z") });
  assert.match(gpx, /<power>250<\/power>/);
  assert.match(gpx, /<gpxtpx:hr>140<\/gpxtpx:hr>/);
  assert.match(gpx, /<gpxtpx:cad>90<\/gpxtpx:cad>/);
  assert.match(gpx, /<time>2026-12-06T10:00:02.000Z<\/time>/);
  assert.match(gpx, /<type>VirtualRide<\/type>/);
});

test("GPX escapes the ride name", () => {
  assert.match(toGpx(samples(1, 1), { name: "A & <B>", start: new Date(0) }), /A &amp; &lt;B&gt;/);
});
