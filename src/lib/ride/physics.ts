// Cycling physics: how fast a rider goes for a given power, and the virtual gears that turn a
// single-speed trainer (such as one with a Zwift Cog) into a geared bike.

const G = 9.81;
const DRIVETRAIN = 0.976;
const CRR = 0.004;
const RHO = 1.2;
/** Wheel and tyre: 700×28c, metres per revolution. */
export const WHEEL = 2.1;

export interface Body {
  /** Rider plus bike, kg. */
  mass: number;
  /** Drag area, m². */
  cda: number;
  crr?: number;
  rho?: number;
}

/** Resisting force at speed `v` on `grade` (rise over run). */
function resistance(v: number, grade: number, body: Body) {
  const angle = Math.atan(grade);
  const crr = body.crr ?? CRR;
  return body.mass * G * (crr * Math.cos(angle) + Math.sin(angle)) + 0.5 * (body.rho ?? RHO) * body.cda * v * v;
}

/** Power needed to hold `v` on `grade`, at the pedals. */
export function powerFor(v: number, grade: number, body: Body) {
  return Math.max(0, (resistance(v, grade, body) * v) / DRIVETRAIN);
}

/**
 * One time step of riding. Drive force is P/v, capped near standstill so a rider can start
 * from rest; rolling resistance can't push a stopped bike backwards.
 */
export function stepSpeed(v: number, power: number, grade: number, body: Body, dt: number) {
  const drive = (Math.max(0, power) * DRIVETRAIN) / Math.max(v, 1);
  let force = drive - resistance(v, grade, body);
  // At rest, friction holds the bike unless gravity or pedalling beats it.
  if (v <= 0 && force < 0) return 0;
  const inertia = body.mass + 1; // the wheels' spin adds about a kilogram
  const next = v + (force / inertia) * dt;
  return Number.isFinite(next) ? Math.max(0, next) : 0;
}

/** 24 virtual gears from a 34×34 (1.0) climbing gear down to below it and up past 53×11. */
export const GEARS: number[] = Array.from({ length: 24 }, (_, i) => 0.75 * Math.pow(4.9 / 0.75, i / 23));

export interface GearInput {
  cadence: number;
  /** Virtual gear ratio (chainring ÷ sprocket). */
  ratio: number;
  /** Road grade as a fraction, already scaled by trainer difficulty. */
  roadGrade: number;
  /** Speed the trainer itself measures, m/s. */
  trainerSpeed: number;
  mass: number;
  cda: number;
}

/**
 * The grade (percent) to send a single-speed trainer so it asks for the power the chosen
 * virtual gear would need: the speed that gear gives at this cadence, on this road. Sent
 * with wind drag 0 and Crr 0.004, the trainer resists with m·g·(Crr + grade) at its own speed.
 */
export function gearGrade(input: GearInput) {
  const { cadence, ratio, roadGrade, trainerSpeed, mass, cda } = input;
  if (cadence < 15 || trainerSpeed < 0.8) return Math.max(-10, Math.min(20, roadGrade * 100));
  const virtualSpeed = (cadence / 60) * ratio * WHEEL;
  const need = powerFor(virtualSpeed, roadGrade, { mass, cda }) * DRIVETRAIN;
  const grade = need / (mass * G * trainerSpeed) - CRR;
  return Math.max(-10, Math.min(25, grade * 100));
}
