// A ride's recording: one sample a second, its summary, and the GPX file Strava reads.

export interface RideSample {
  /** Seconds since the start, not counting pauses. */
  t: number;
  x: number;
  z: number;
  /** Elevation, m. */
  y: number;
  /** Distance ridden, m. */
  dist: number;
  /** m/s */
  speed: number;
  power: number;
  cadence: number;
  hr: number;
}

// The world sits in the open South Pacific, far from real roads (as virtual worlds usually do).
const ORIGIN_LAT = -30;
const ORIGIN_LON = -125;
const METRES_PER_DEGREE = 111320;

/** World metres to latitude and longitude; −z is north. */
export function worldToLatLon(x: number, z: number): [number, number] {
  const lat = ORIGIN_LAT - z / METRES_PER_DEGREE;
  const lon = ORIGIN_LON + x / (METRES_PER_DEGREE * Math.cos((ORIGIN_LAT * Math.PI) / 180));
  return [lat, lon];
}

function escapeXml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function toGpx(samples: RideSample[], meta: { name: string; start: Date }) {
  const start = meta.start.getTime();
  const points = samples.map((s) => {
    const [lat, lon] = worldToLatLon(s.x, s.z);
    const ext: string[] = [];
    if (s.hr > 0) ext.push(`<gpxtpx:hr>${Math.round(s.hr)}</gpxtpx:hr>`);
    if (s.cadence > 0) ext.push(`<gpxtpx:cad>${Math.round(s.cadence)}</gpxtpx:cad>`);
    return (
      `<trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"><ele>${s.y.toFixed(1)}</ele>` +
      `<time>${new Date(start + s.t * 1000).toISOString()}</time>` +
      `<extensions><power>${Math.round(s.power)}</power>` +
      (ext.length ? `<gpxtpx:TrackPointExtension>${ext.join("")}</gpxtpx:TrackPointExtension>` : "") +
      `</extensions></trkpt>`
    );
  });
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="Experiment 004" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">`,
    `<metadata><name>${escapeXml(meta.name)}</name><time>${meta.start.toISOString()}</time></metadata>`,
    `<trk><name>${escapeXml(meta.name)}</name><type>VirtualRide</type><trkseg>`,
    ...points,
    `</trkseg></trk></gpx>`,
  ].join("\n");
}

export interface RideSummary {
  time: number;
  distance: number;
  climb: number;
  avgPower: number;
  normPower: number;
  maxPower: number;
  avgHr: number;
  maxHr: number;
  avgCadence: number;
  avgSpeed: number;
  kj: number;
  kcal: number;
}

export function summarize(samples: RideSample[]): RideSummary {
  const n = samples.length;
  const last = samples[n - 1];
  let power = 0;
  let maxPower = 0;
  let hr = 0;
  let hrCount = 0;
  let maxHr = 0;
  let cadence = 0;
  let cadenceCount = 0;
  let climb = 0;
  // Smooth the elevation a little so noise doesn't count as climbing.
  let smoothY = samples[0]?.y ?? 0;
  for (const s of samples) {
    power += s.power;
    maxPower = Math.max(maxPower, s.power);
    if (s.hr > 0) {
      hr += s.hr;
      hrCount++;
      maxHr = Math.max(maxHr, s.hr);
    }
    if (s.cadence > 0) {
      cadence += s.cadence;
      cadenceCount++;
    }
    const y = smoothY + (s.y - smoothY) * 0.5;
    if (y > smoothY) climb += y - smoothY;
    smoothY = y;
  }
  // Normalized power: 30 s rolling average, raised to the 4th power, averaged, 4th root.
  let normPower = n ? power / n : 0;
  if (n >= 30) {
    let window = 0;
    let sum4 = 0;
    let count = 0;
    for (let i = 0; i < n; i++) {
      window += samples[i].power;
      if (i >= 30) window -= samples[i - 30].power;
      if (i >= 29) {
        sum4 += Math.pow(window / 30, 4);
        count++;
      }
    }
    normPower = Math.pow(sum4 / count, 0.25);
  }
  const kj = power / 1000; // one sample a second: joules = watt-seconds
  const time = last ? last.t + 1 : 0;
  return {
    time,
    distance: last?.dist ?? 0,
    climb,
    avgPower: n ? power / n : 0,
    normPower,
    maxPower,
    avgHr: hrCount ? Math.round(hr / hrCount) : 0,
    maxHr,
    avgCadence: cadenceCount ? Math.round(cadence / cadenceCount) : 0,
    avgSpeed: time ? (last?.dist ?? 0) / time : 0,
    kj,
    // Human efficiency is about 24%, so kilocalories burned come out close to kilojoules of work.
    kcal: kj,
  };
}
