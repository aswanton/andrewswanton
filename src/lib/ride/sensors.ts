// Bluetooth devices for the ride: a smart trainer (FTMS), power meter, heart-rate strap, cadence
// sensor and Zwift Click shifters. Web Bluetooth works in Chrome and Edge (not Safari or iOS).
import {
  cadenceFrom,
  encodeSimulation,
  FTMS_REQUEST_CONTROL,
  FTMS_START,
  parseClick,
  parseCsc,
  parseCyclingPower,
  parseHeartRate,
  parseIndoorBikeData,
  RIDE_ON,
  UUIDS,
  type Crank,
} from "./ble-codec";

export type DeviceKind = "trainer" | "power" | "hr" | "cadence" | "click";
export type DeviceState = "none" | "connecting" | "connected" | "reconnecting";
export type Metric = "power" | "cadence";

// Minimal Web Bluetooth types (not in TypeScript's DOM library).
type Characteristic = {
  value: DataView | null;
  startNotifications(): Promise<Characteristic>;
  writeValueWithResponse(value: BufferSource): Promise<void>;
  addEventListener(type: "characteristicvaluechanged", listener: (event: Event) => void): void;
};
type Service = { getCharacteristic(uuid: number | string): Promise<Characteristic> };
type Server = { connected: boolean; connect(): Promise<Server>; disconnect(): void; getPrimaryService(uuid: number | string): Promise<Service> };
type Device = { id: string; name?: string; gatt?: Server; addEventListener(type: "gattserverdisconnected", listener: () => void): void };
type Bluetooth = { requestDevice(options: object): Promise<Device> };

interface Slot {
  device: Device | null;
  state: DeviceState;
  /** Last time each reading arrived (ms). */
  seen: { power: number; cadence: number; hr: number; speed: number; crank: number };
  power: number;
  cadence: number;
  hr: number;
  /** Trainer flywheel speed, km/h. */
  speed: number;
  crank: Crank | null;
  retry: number;
  control: Characteristic | null;
}

export interface Readings {
  power: number | null;
  cadence: number | null;
  hr: number | null;
  /** Speed the trainer measures, m/s (null without a trainer). */
  trainerSpeed: number | null;
}

/** Which message bit a Click button sets, learned when the standard layout doesn't match. */
interface ClickMapping {
  type: number;
  index: number;
  pressed: number;
}

const FILTERS: Record<DeviceKind, object> = {
  trainer: { filters: [{ services: [UUIDS.ftms] }], optionalServices: [UUIDS.power, UUIDS.battery] },
  power: { filters: [{ services: [UUIDS.power] }], optionalServices: [UUIDS.battery] },
  hr: { filters: [{ services: [UUIDS.hr] }], optionalServices: [UUIDS.battery] },
  cadence: { filters: [{ services: [UUIDS.csc] }], optionalServices: [UUIDS.battery] },
  click: { filters: [{ namePrefix: "Zwift Click" }, { namePrefix: "Zwift" }, { services: [UUIDS.click] }], optionalServices: [UUIDS.click, UUIDS.battery] },
};

const STALE = 3000;

export function createSensors() {
  const bluetooth = (navigator as Navigator & { bluetooth?: Bluetooth }).bluetooth;
  const supported = !!bluetooth;
  const slots = {} as Record<DeviceKind, Slot>;
  for (const kind of ["trainer", "power", "hr", "cadence", "click"] as DeviceKind[]) {
    slots[kind] = { device: null, state: "none", seen: { power: 0, cadence: 0, hr: 0, speed: 0, crank: 0 }, power: 0, cadence: 0, hr: 0, speed: 0, crank: null, retry: 0, control: null };
  }
  const sources: Record<Metric, DeviceKind | "auto"> = { power: "auto", cadence: "auto" };
  const listeners = new Set<() => void>();
  const shiftListeners = new Set<(step: 1 | -1) => void>();
  const changed = () => listeners.forEach((cb) => cb());

  // ---------- Click ----------
  const clickState = { plus: false, minus: false };
  let learning: "plus" | "minus" | null = null;
  let learnResolve: ((ok: boolean) => void) | null = null;
  /** The latest message of each type: the "nothing pressed" state when learning starts. */
  const lastByType = new Map<number, Uint8Array>();
  let baseline = new Map<number, Uint8Array>();
  /** When learning had no idle message to compare with, the first message is the press. */
  let pendingPress: Uint8Array | null = null;
  const learned: Partial<Record<"plus" | "minus", ClickMapping>> = JSON.parse(localStorage.getItem("ride-click-map") ?? "{}");
  let lastClickMessage = "";

  function onClick(bytes: Uint8Array) {
    lastClickMessage = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const type = bytes[0];
    if (type === 0x15 || type === 0x19) return; // idle and battery
    lastByType.set(type, bytes.slice());
    if (learning) {
      const base = baseline.get(type) ?? (pendingPress && pendingPress[0] === type ? pendingPress : null);
      if (!base) {
        pendingPress = bytes.slice();
        return;
      }
      const pressMessage = base === pendingPress ? base : bytes;
      for (let i = 1; i < Math.min(base.length, bytes.length); i++) {
        if (base[i] !== bytes[i]) {
          learned[learning] = { type, index: i, pressed: pressMessage[i] };
          pendingPress = null;
          localStorage.setItem("ride-click-map", JSON.stringify(learned));
          learning = null;
          learnResolve?.(true);
          learnResolve = null;
          return;
        }
      }
      return;
    }
    let plus = false;
    let minus = false;
    const standard = parseClick(bytes);
    if (standard && !learned.plus) {
      plus = standard.plus;
      minus = standard.minus;
    } else {
      const match = (m?: ClickMapping) => !!m && m.type === type && bytes[m.index] === m.pressed;
      if (learned.plus?.type !== type && learned.minus?.type !== type) return;
      plus = match(learned.plus);
      minus = match(learned.minus);
    }
    // Shift on the press, once.
    if (plus && !clickState.plus) shiftListeners.forEach((cb) => cb(1));
    if (minus && !clickState.minus) shiftListeners.forEach((cb) => cb(-1));
    clickState.plus = plus;
    clickState.minus = minus;
  }

  // ---------- Connecting ----------
  async function setup(kind: DeviceKind, server: Server) {
    const slot = slots[kind];
    const listen = async (service: number | string, characteristic: number | string, handler: (dv: DataView) => void) => {
      const c = await (await server.getPrimaryService(service)).getCharacteristic(characteristic);
      c.addEventListener("characteristicvaluechanged", (event) => {
        const value = (event.target as unknown as Characteristic).value;
        if (value) handler(value);
      });
      await c.startNotifications();
      return c;
    };
    const now = () => performance.now();
    const crankUpdate = (crank?: Crank) => {
      if (!crank) return;
      if (slot.crank) {
        const rpm = cadenceFrom(slot.crank, crank);
        if (rpm !== null && rpm < 220) {
          slot.cadence = rpm;
          slot.seen.cadence = slot.seen.crank = now();
        } else if (now() - slot.seen.crank > 2500) {
          slot.cadence = 0;
          slot.seen.cadence = now();
        }
      }
      slot.crank = crank;
    };
    if (kind === "trainer") {
      await listen(UUIDS.ftms, UUIDS.bikeData, (dv) => {
        const data = parseIndoorBikeData(dv);
        const t = now();
        if (data.power !== undefined) (slot.power = data.power), (slot.seen.power = t);
        if (data.cadence !== undefined) (slot.cadence = data.cadence), (slot.seen.cadence = t);
        if (data.speed !== undefined) (slot.speed = data.speed), (slot.seen.speed = t);
        if (data.hr) (slot.hr = data.hr), (slot.seen.hr = t);
      });
      try {
        slot.control = await listen(UUIDS.ftms, UUIDS.ftmsControl, () => {});
        await write(slot, FTMS_REQUEST_CONTROL);
        await write(slot, FTMS_START);
      } catch (error) {
        console.warn("Trainer control unavailable", error);
        slot.control = null;
      }
    } else if (kind === "power") {
      await listen(UUIDS.power, UUIDS.powerMeasurement, (dv) => {
        const data = parseCyclingPower(dv);
        slot.power = data.power;
        slot.seen.power = now();
        crankUpdate(data.crank);
      });
    } else if (kind === "hr") {
      await listen(UUIDS.hr, UUIDS.hrMeasurement, (dv) => {
        slot.hr = parseHeartRate(dv).bpm;
        slot.seen.hr = now();
      });
    } else if (kind === "cadence") {
      await listen(UUIDS.csc, UUIDS.cscMeasurement, (dv) => crankUpdate(parseCsc(dv).crank));
    } else {
      const service = await server.getPrimaryService(UUIDS.click);
      await listen(UUIDS.click, UUIDS.clickNotify, (dv) => onClick(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength)));
      try {
        await listen(UUIDS.click, UUIDS.clickIndicate, () => {});
      } catch {
        // Not every firmware has it.
      }
      await (await service.getCharacteristic(UUIDS.clickWrite)).writeValueWithResponse(RIDE_ON);
    }
  }

  // GATT allows one operation at a time; queue control-point writes.
  let writing: Promise<unknown> = Promise.resolve();
  function write(slot: Slot, bytes: Uint8Array) {
    const control = slot.control;
    if (!control) return Promise.resolve();
    writing = writing.then(() => control.writeValueWithResponse(bytes)).catch((error) => console.warn("Trainer write failed", error));
    return writing;
  }

  async function connect(kind: DeviceKind) {
    const slot = slots[kind];
    const device = slot.device;
    if (!device?.gatt) return;
    const server = await device.gatt.connect();
    await setup(kind, server);
    slot.state = "connected";
    slot.retry = 0;
    changed();
  }

  async function pair(kind: DeviceKind) {
    if (!bluetooth) throw new Error("Bluetooth isn't available in this browser");
    const slot = slots[kind];
    const device = await bluetooth.requestDevice(FILTERS[kind]);
    if (slot.device && slot.device !== device) forget(kind);
    slot.device = device;
    slot.state = "connecting";
    changed();
    device.addEventListener("gattserverdisconnected", () => {
      if (slot.device !== device) return;
      slot.state = "reconnecting";
      slot.control = null;
      changed();
      reconnect(kind, device);
    });
    try {
      await connect(kind);
    } catch (error) {
      slot.state = "none";
      slot.device = null;
      changed();
      throw error;
    }
  }

  function reconnect(kind: DeviceKind, device: Device) {
    const slot = slots[kind];
    const delay = Math.min(30, 2 ** slot.retry) * 1000;
    slot.retry++;
    setTimeout(async () => {
      if (slot.device !== device || slot.state !== "reconnecting") return;
      try {
        await connect(kind);
      } catch {
        reconnect(kind, device);
      }
    }, delay);
  }

  function forget(kind: DeviceKind) {
    const slot = slots[kind];
    const device = slot.device;
    slot.device = null;
    slot.state = "none";
    slot.control = null;
    device?.gatt?.disconnect();
    changed();
  }

  function fresh(slot: Slot, key: keyof Slot["seen"]) {
    return slot.state === "connected" && performance.now() - slot.seen[key] < STALE;
  }

  function pick(metric: Metric): Slot | null {
    const order: DeviceKind[] =
      sources[metric] !== "auto"
        ? [sources[metric] as DeviceKind]
        : metric === "power"
          ? ["power", "trainer"]
          : ["cadence", "power", "trainer"];
    for (const kind of order) if (slots[kind].state !== "none") return slots[kind];
    return null;
  }

  function read(): Readings {
    const p = pick("power");
    const c = pick("cadence");
    const trainer = slots.trainer;
    const hrSlot = slots.hr.state !== "none" ? slots.hr : slots.trainer.state !== "none" ? slots.trainer : null;
    return {
      power: p ? (fresh(p, "power") ? p.power : 0) : null,
      cadence: c ? (fresh(c, "cadence") ? c.cadence : 0) : null,
      hr: hrSlot && fresh(hrSlot, "hr") ? hrSlot.hr : null,
      trainerSpeed: trainer.state !== "none" ? (fresh(trainer, "speed") ? trainer.speed / 3.6 : 0) : null,
    };
  }

  let lastGrade = Infinity;
  let lastSent = 0;
  /** Ask the trainer for this grade (percent). Throttled to twice a second. */
  function setGrade(gradePct: number, windResistance = 0.51) {
    const slot = slots.trainer;
    if (!slot.control || slot.state !== "connected") return;
    const t = performance.now();
    if (t - lastSent < 500 || Math.abs(gradePct - lastGrade) < 0.1) return;
    lastSent = t;
    lastGrade = gradePct;
    write(slot, encodeSimulation(gradePct, 0, 0.004, windResistance));
  }

  return {
    supported,
    pair,
    forget,
    read,
    setGrade,
    state: (kind: DeviceKind) => slots[kind].state,
    name: (kind: DeviceKind) => slots[kind].device?.name ?? "",
    /** Which kinds can supply a metric right now. */
    providers(metric: Metric): DeviceKind[] {
      const kinds: DeviceKind[] = metric === "power" ? ["power", "trainer"] : ["cadence", "power", "trainer"];
      return kinds.filter((k) => slots[k].state !== "none");
    },
    source: (metric: Metric) => sources[metric],
    setSource(metric: Metric, kind: DeviceKind | "auto") {
      sources[metric] = kind;
      changed();
    },
    onChange(cb: () => void) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    onShift(cb: (step: 1 | -1) => void) {
      shiftListeners.add(cb);
      return () => shiftListeners.delete(cb);
    },
    /** Learn which message a Click button sends (for firmware that doesn't match the usual layout). */
    learnClick(button: "plus" | "minus"): Promise<boolean> {
      learning = button;
      baseline = new Map(lastByType);
      pendingPress = null;
      return new Promise((resolve) => {
        learnResolve = resolve;
        setTimeout(() => {
          if (learning === button) {
            learning = null;
            learnResolve = null;
            resolve(false);
          }
        }, 15000);
      });
    },
    resetClick() {
      delete learned.plus;
      delete learned.minus;
      localStorage.removeItem("ride-click-map");
    },
    get clickMessage() {
      return lastClickMessage;
    },
    get trainerControl() {
      return !!slots.trainer.control;
    },
  };
}

export type Sensors = ReturnType<typeof createSensors>;
