// Small dense linear algebra: real LU with partial pivoting, and complex solves for
// frequency responses. Circuits here have a few dozen unknowns at most.

export interface LU {
  n: number;
  a: Float64Array;
  piv: Int32Array;
  singular: boolean;
}

/** Factor a row-major n×n matrix in place (the array is copied). */
export function luFactor(m: Float64Array, n: number): LU {
  const a = Float64Array.from(m);
  const piv = new Int32Array(n);
  let singular = false;
  for (let k = 0; k < n; k++) {
    let p = k;
    let best = Math.abs(a[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(a[i * n + k]);
      if (v > best) {
        best = v;
        p = i;
      }
    }
    piv[k] = p;
    if (best < 1e-300) {
      singular = true;
      a[k * n + k] = 1e-300;
    }
    if (p !== k) {
      for (let j = 0; j < n; j++) {
        const t = a[k * n + j];
        a[k * n + j] = a[p * n + j];
        a[p * n + j] = t;
      }
    }
    const pivot = a[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = (a[i * n + k] /= pivot);
      if (f === 0) continue;
      for (let j = k + 1; j < n; j++) a[i * n + j] -= f * a[k * n + j];
    }
  }
  return { n, a, piv, singular };
}

/** Solve LU x = b, overwriting b with x. */
export function luSolve(lu: LU, b: Float64Array) {
  const { n, a, piv } = lu;
  for (let k = 0; k < n; k++) {
    const p = piv[k];
    if (p !== k) {
      const t = b[k];
      b[k] = b[p];
      b[p] = t;
    }
  }
  for (let i = 1; i < n; i++) {
    let s = b[i];
    for (let j = 0; j < i; j++) s -= a[i * n + j] * b[j];
    b[i] = s;
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let j = i + 1; j < n; j++) s -= a[i * n + j] * b[j];
    b[i] = s / a[i * n + i];
  }
}

/** Solve a real system once. */
export function solveReal(m: Float64Array, n: number, b: Float64Array): Float64Array {
  const x = Float64Array.from(b);
  luSolve(luFactor(m, n), x);
  return x;
}

/**
 * Solve (s·I − A) x = b for complex s = jω, A real n×n (row-major), b real.
 * Returns [re, im] arrays.
 */
export function solveShifted(A: Float64Array, n: number, w: number, b: ArrayLike<number>): [Float64Array, Float64Array] {
  // Complex matrix M = jωI − A stored as separate re/im, augmented with b.
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) re[i] = -A[i];
  for (let i = 0; i < n; i++) im[i * n + i] = w;
  const xr = Float64Array.from(b);
  const xi = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let p = k;
    let best = -1;
    for (let i = k; i < n; i++) {
      const v = re[i * n + k] ** 2 + im[i * n + k] ** 2;
      if (v > best) {
        best = v;
        p = i;
      }
    }
    if (p !== k) {
      for (let j = 0; j < n; j++) {
        let t = re[k * n + j];
        re[k * n + j] = re[p * n + j];
        re[p * n + j] = t;
        t = im[k * n + j];
        im[k * n + j] = im[p * n + j];
        im[p * n + j] = t;
      }
      let t = xr[k];
      xr[k] = xr[p];
      xr[p] = t;
      t = xi[k];
      xi[k] = xi[p];
      xi[p] = t;
    }
    const pr = re[k * n + k];
    const pi = im[k * n + k];
    const d = pr * pr + pi * pi || 1e-300;
    for (let i = k + 1; i < n; i++) {
      const ar = re[i * n + k];
      const ai = im[i * n + k];
      if (ar === 0 && ai === 0) continue;
      // f = a / pivot
      const fr = (ar * pr + ai * pi) / d;
      const fi = (ai * pr - ar * pi) / d;
      for (let j = k; j < n; j++) {
        const br = re[k * n + j];
        const bi = im[k * n + j];
        re[i * n + j] -= fr * br - fi * bi;
        im[i * n + j] -= fr * bi + fi * br;
      }
      const br = xr[k];
      const bi = xi[k];
      xr[i] -= fr * br - fi * bi;
      xi[i] -= fr * bi + fi * br;
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    let sr = xr[i];
    let si = xi[i];
    for (let j = i + 1; j < n; j++) {
      const ar = re[i * n + j];
      const ai = im[i * n + j];
      sr -= ar * xr[j] - ai * xi[j];
      si -= ar * xi[j] + ai * xr[j];
    }
    const pr = re[i * n + i];
    const pi = im[i * n + i];
    const d = pr * pr + pi * pi || 1e-300;
    xr[i] = (sr * pr + si * pi) / d;
    xi[i] = (si * pr - sr * pi) / d;
  }
  return [xr, xi];
}

export interface Complex {
  re: number;
  im: number;
}

export const cx = (re: number, im = 0): Complex => ({ re, im });
export const cmul = (a: Complex, b: Complex): Complex => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re });
export const cdiv = (a: Complex, b: Complex): Complex => {
  const d = b.re * b.re + b.im * b.im || 1e-300;
  return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
};
export const cadd = (a: Complex, b: Complex): Complex => ({ re: a.re + b.re, im: a.im + b.im });
export const csub = (a: Complex, b: Complex): Complex => ({ re: a.re - b.re, im: a.im - b.im });
export const cabs = (a: Complex) => Math.hypot(a.re, a.im);
export const carg = (a: Complex) => Math.atan2(a.im, a.re);
export const cscale = (a: Complex, k: number): Complex => ({ re: a.re * k, im: a.im * k });
