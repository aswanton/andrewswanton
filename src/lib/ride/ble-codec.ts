// Bluetooth fitness messages: parsing what sensors send and encoding what trainers receive.
// Layouts follow the Bluetooth SIG GATT specifications (Heart Rate, Cycling Power, Cycling
// Speed and Cadence, Fitness Machine). The Zwift Click layout is community reverse-engineered.

export const UUIDS = {
  ftms: 0x1826,
  bikeData: 0x2ad2,
  ftmsControl: 0x2ad9,
  power: 0x1818,
  powerMeasurement: 0x2a63,
  csc: 0x1816,
  cscMeasurement: 0x2a5b,
  hr: 0x180d,
  hrMeasurement: 0x2a37,
  battery: 0x180f,
  click: "00000001-19ca-4651-86e5-fa29dcdd09d1",
  clickNotify: "00000002-19ca-4651-86e5-fa29dcdd09d1",
  clickWrite: "00000003-19ca-4651-86e5-fa29dcdd09d1",
  clickIndicate: "00000004-19ca-4651-86e5-fa29dcdd09d1",
} as const;

export interface Crank {
  /** Cumulative crank revolutions (uint16, wraps). */
  revs: number;
  /** Time of the last crank event in 1/1024 s (uint16, wraps). */
  time: number;
}

export function parseHeartRate(dv: DataView) {
  const flags = dv.getUint8(0);
  return { bpm: flags & 1 ? dv.getUint16(1, true) : dv.getUint8(1) };
}

export function parseCyclingPower(dv: DataView): { power: number; crank?: Crank } {
  const flags = dv.getUint16(0, true);
  const power = dv.getInt16(2, true);
  let o = 4;
  if (flags & 0x01) o += 1; // pedal power balance
  if (flags & 0x04) o += 2; // accumulated torque
  if (flags & 0x10) o += 6; // wheel revolutions (uint32) + time (uint16)
  if (flags & 0x20 && dv.byteLength >= o + 4) return { power, crank: { revs: dv.getUint16(o, true), time: dv.getUint16(o + 2, true) } };
  return { power };
}

export function parseCsc(dv: DataView): { crank?: Crank } {
  const flags = dv.getUint8(0);
  let o = 1;
  if (flags & 0x01) o += 6;
  if (flags & 0x02 && dv.byteLength >= o + 4) return { crank: { revs: dv.getUint16(o, true), time: dv.getUint16(o + 2, true) } };
  return {};
}

/** FTMS Indoor Bike Data. Speed in km/h, cadence in rpm. */
export function parseIndoorBikeData(dv: DataView) {
  const flags = dv.getUint16(0, true);
  const out: { speed?: number; cadence?: number; power?: number; hr?: number } = {};
  let o = 2;
  // Bit 0 is "more data": when clear, instantaneous speed is present.
  if (!(flags & 0x0001)) {
    out.speed = dv.getUint16(o, true) / 100;
    o += 2;
  }
  if (flags & 0x0002) o += 2; // average speed
  if (flags & 0x0004) {
    out.cadence = dv.getUint16(o, true) / 2;
    o += 2;
  }
  if (flags & 0x0008) o += 2; // average cadence
  if (flags & 0x0010) o += 3; // total distance
  if (flags & 0x0020) o += 2; // resistance level
  if (flags & 0x0040) {
    out.power = dv.getInt16(o, true);
    o += 2;
  }
  if (flags & 0x0080) o += 2; // average power
  if (flags & 0x0100) o += 5; // expended energy
  if (flags & 0x0200 && dv.byteLength > o) out.hr = dv.getUint8(o);
  return out;
}

/** Cadence (rpm) between two crank readings, or null if no new revolution happened. */
export function cadenceFrom(prev: Crank, cur: Crank): number | null {
  const revs = (cur.revs - prev.revs + 65536) % 65536;
  const ticks = (cur.time - prev.time + 65536) % 65536;
  if (!revs || !ticks) return null;
  return Math.round((revs * 60 * 1024) / ticks);
}

/** FTMS "Set Indoor Bike Simulation Parameters" (op 0x11). */
export function encodeSimulation(gradePct: number, windMs = 0, crr = 0.004, cw = 0.51) {
  const bytes = new Uint8Array(7);
  const dv = new DataView(bytes.buffer);
  bytes[0] = 0x11;
  dv.setInt16(1, Math.round(windMs * 1000), true);
  dv.setInt16(3, Math.round(Math.max(-327, Math.min(327, gradePct)) * 100), true);
  bytes[5] = Math.round(crr / 0.0001);
  bytes[6] = Math.round(cw / 0.01);
  return bytes;
}

export const FTMS_REQUEST_CONTROL = new Uint8Array([0x00]);
export const FTMS_START = new Uint8Array([0x07]);

/** Varint fields of a protobuf message (field number → value). Other wire types are skipped. */
export function decodeProto(bytes: Uint8Array): Map<number, number> {
  const fields = new Map<number, number>();
  let i = 0;
  const varint = () => {
    let value = 0;
    let scale = 1;
    while (i < bytes.length) {
      const b = bytes[i++];
      value += (b & 0x7f) * scale;
      scale *= 128;
      if (!(b & 0x80)) break;
    }
    return value;
  };
  while (i < bytes.length) {
    const key = varint();
    const field = Math.floor(key / 8);
    const wire = key & 7;
    if (wire === 0) fields.set(field, varint());
    else if (wire === 2) i += varint();
    else if (wire === 5) i += 4;
    else if (wire === 1) i += 8;
    else break;
  }
  return fields;
}

/** Zwift Click button message (type 0x37): field 1 is plus, field 2 minus, 0 = pressed. */
export function parseClick(bytes: Uint8Array): { plus: boolean; minus: boolean } | null {
  if (bytes[0] !== 0x37) return null;
  const fields = decodeProto(bytes.subarray(1));
  return { plus: fields.get(1) === 0, minus: fields.get(2) === 0 };
}

export const RIDE_ON = new TextEncoder().encode("RideOn");
