import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cadenceFrom,
  decodeProto,
  encodeSimulation,
  parseClick,
  parseCsc,
  parseCyclingPower,
  parseHeartRate,
  parseIndoorBikeData,
} from "../src/lib/ride/ble-codec.ts";

const dv = (...bytes: number[]) => new DataView(new Uint8Array(bytes).buffer);

test("heart rate uint8 and uint16", () => {
  assert.equal(parseHeartRate(dv(0x00, 142)).bpm, 142);
  assert.equal(parseHeartRate(dv(0x01, 0x2c, 0x01)).bpm, 300);
});

test("cycling power with crank data", () => {
  // flags 0x0020 (crank revolution data), power 0x00fa = 250, revs 0x0102, time 0x0800
  const r = parseCyclingPower(dv(0x20, 0x00, 0xfa, 0x00, 0x02, 0x01, 0x00, 0x08));
  assert.equal(r.power, 250);
  assert.deepEqual(r.crank, { revs: 0x0102, time: 0x0800 });
});

test("cycling power skips balance and torque fields", () => {
  // flags 0x0025: balance (1 byte), accumulated torque (2 bytes), crank data
  const r = parseCyclingPower(dv(0x25, 0x00, 0x2c, 0x01, 0x64, 0x10, 0x00, 0x05, 0x00, 0x00, 0x04));
  assert.equal(r.power, 300);
  assert.deepEqual(r.crank, { revs: 5, time: 0x0400 });
});

test("CSC crank-only", () => {
  assert.deepEqual(parseCsc(dv(0x02, 0x0a, 0x00, 0x00, 0x04)).crank, { revs: 10, time: 1024 });
});

test("FTMS indoor bike data: speed, cadence, power", () => {
  // flags 0x0044: speed present (bit0 clear), cadence (bit2), power (bit6)
  const r = parseIndoorBikeData(dv(0x44, 0x00, 0xc4, 0x09, 0xb4, 0x00, 0xc8, 0x00));
  assert.equal(r.speed, 25);
  assert.equal(r.cadence, 90);
  assert.equal(r.power, 200);
});

test("FTMS skips distance and resistance before power, reads heart rate", () => {
  // flags 0x0274: speed, cadence (bit2), distance (bit4, 3 bytes), resistance (bit5), power (bit6), hr (bit9)
  const r = parseIndoorBikeData(dv(0x74, 0x02, 0x10, 0x27, 0x5a, 0x00, 1, 2, 3, 0x0a, 0x00, 0x2c, 0x01, 150));
  assert.equal(r.speed, 100);
  assert.equal(r.cadence, 45);
  assert.equal(r.power, 300);
  assert.equal(r.hr, 150);
});

test("cadence from crank revolutions, across rollover", () => {
  assert.equal(cadenceFrom({ revs: 10, time: 0 }, { revs: 11, time: 683 }), 90);
  assert.equal(Math.round(cadenceFrom({ revs: 65535, time: 65000 }, { revs: 1, time: 829 })!), 90);
  assert.equal(cadenceFrom({ revs: 10, time: 500 }, { revs: 10, time: 500 }), null);
});

test("simulation parameters", () => {
  assert.deepEqual([...encodeSimulation(5.25)], [0x11, 0, 0, 0x0d, 0x02, 40, 51]);
  assert.deepEqual([...encodeSimulation(-2)], [0x11, 0, 0, 0x38, 0xff, 40, 51]);
});

test("protobuf varints", () => {
  assert.deepEqual(decodeProto(new Uint8Array([0x08, 0x00, 0x10, 0x01])), new Map([[1, 0], [2, 1]]));
  assert.deepEqual(decodeProto(new Uint8Array([0x08, 0xac, 0x02])), new Map([[1, 300]]));
});

test("Click buttons: 0 means pressed", () => {
  assert.deepEqual(parseClick(new Uint8Array([0x37, 0x08, 0x00, 0x10, 0x01])), { plus: true, minus: false });
  assert.deepEqual(parseClick(new Uint8Array([0x37, 0x08, 0x01, 0x10, 0x00])), { plus: false, minus: true });
  assert.deepEqual(parseClick(new Uint8Array([0x37, 0x08, 0x01, 0x10, 0x01])), { plus: false, minus: false });
  assert.equal(parseClick(new Uint8Array([0x15])), null);
});
