// Pose maths for a flat poster. No dependencies.
// Poster space: 1 = poster width, origin at the centre, x right, y up, z out of the wall.
// Lens space: x right, y down, z forward. A pose is { R: 9 numbers row by row, t: 3 numbers }.

export const mul3 = (a, b) => { const o = new Array(9); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]; return o; };
const tr = a => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
export function rotation(w) { // axis-angle to matrix
  const a = Math.hypot(...w); if (a < 1e-9) return [1, -w[2], w[1], w[2], 1, -w[0], -w[1], w[0], 1];
  const [x, y, z] = w.map(v => v / a), c = Math.cos(a), s = Math.sin(a), k = 1 - c;
  return [c + x * x * k, x * y * k - z * s, x * z * k + y * s, y * x * k + z * s, c + y * y * k, y * z * k - x * s, z * x * k - y * s, z * y * k + x * s, c + z * z * k];
}
export function rotVec(R) { // matrix to axis-angle, for the small steps between frames
  const c = Math.min(1, Math.max(-1, (R[0] + R[4] + R[8] - 1) / 2)), a = Math.acos(c), k = a < 1e-6 ? .5 : a / (2 * Math.sin(a));
  return [(R[7] - R[5]) * k, (R[2] - R[6]) * k, (R[3] - R[1]) * k];
}
export const between = (a, b) => rotVec(mul3(b.R, tr(a.R))); // turn that takes a to b

export function project(P, lens, X, Y, Z = 0) {
  const { R, t } = P, z = R[6] * X + R[7] * Y + R[8] * Z + t[2];
  return [lens.f * (R[0] * X + R[1] * Y + R[2] * Z + t[0]) / z + lens.cx, lens.f * (R[3] * X + R[4] * Y + R[5] * Z + t[1]) / z + lens.cy, z];
}

export function solveLinear(A, b) { // symmetric, small
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    if (Math.abs(M[p][i]) < 1e-12) return null; [M[i], M[p]] = [M[p], M[i]];
    for (let r = i + 1; r < n; r++) { const k = M[r][i] / M[i][i]; if (k) for (let c = i; c <= n; c++) M[r][c] -= k * M[i][c]; }
  }
  const x = new Array(n); for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let c = i + 1; c < n; c++) s -= M[i][c] * x[c]; x[i] = s / M[i][i]; } return x;
}

// Homography (poster x, y, 1 -> picture pixels) to pose
export function poseFromH(H, lens) {
  const a = [0, 1, 2].map(c => [(H[c] - lens.cx * H[6 + c]) / lens.f, (H[3 + c] - lens.cy * H[6 + c]) / lens.f, H[6 + c]]);
  const n1 = Math.hypot(...a[0]), n2 = Math.hypot(...a[1]); let k = 1 / Math.sqrt(n1 * n2); if (a[2][2] < 0) k = -k; if (!isFinite(k)) return null;
  const u = a[0].map(v => v / n1 * Math.sign(k)), v = a[1].map(q => q / n2 * Math.sign(k));
  // share the leftover skew evenly between both axes
  const s = u.map((q, i) => q + v[i]), d = u.map((q, i) => q - v[i]), ns = Math.hypot(...s), nd = Math.hypot(...d); if (!ns || !nd) return null;
  const r1 = s.map((q, i) => (q / ns + d[i] / nd) * Math.SQRT1_2), r2 = s.map((q, i) => (q / ns - d[i] / nd) * Math.SQRT1_2);
  const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
  return { R: [r1[0], r2[0], r3[0], r1[1], r2[1], r3[1], r1[2], r2[2], r3[2]], t: a[2].map(q => q * k) };
}

const median = v => { const s = Float64Array.from(v).sort(); return s.length ? s[s.length >> 1] : 0; };

// Robust least squares. points: { X, Y, u, v, w } with w = 1 / expected pixel error.
// hold = how strongly to resist turning away from the starting pose (steadies head-on views, where tilt is hard to see)
export function fit(start, lens, points, { hold = 0, steps = 7, loose = 1 } = {}) {
  let R = start.R, t = start.t; const n = points.length; if (n < 6) return null;
  const e = new Float64Array(n), turned = [0, 0, 0]; let scale = 1, H;
  for (let it = 0; it <= steps; it++) {
    const P = { R, t }; for (let i = 0; i < n; i++) { const p = points[i], q = project(P, lens, p.X, p.Y); e[i] = q[2] > 0 ? Math.hypot(q[0] - p.u, q[1] - p.v) * p.w : 1e6; }
    scale = Math.max(1, 1.48 * median(e)); if (it === steps) break;
    const cut = (it < 2 ? 6 * loose : 3.5) * scale; H = Array.from({ length: 6 }, () => new Array(6).fill(0)); const g = new Array(6).fill(0);
    for (let i = 0; i < n; i++) {
      if (e[i] >= cut) continue; const p = points[i], k = (1 - (e[i] / cut) ** 2) ** 2 * p.w * p.w;
      const x = R[0] * p.X + R[1] * p.Y, y = R[3] * p.X + R[4] * p.Y, z = R[6] * p.X + R[7] * p.Y, cx = x + t[0], cy = y + t[1], iz = 1 / (z + t[2]), f = lens.f * iz, a = cx * iz, b = cy * iz;
      const J = [[-f * a * y, f * (z + a * x), -f * y, f, 0, -f * a], [-f * (z + b * y), f * b * x, f * x, 0, f, -f * b]], r = [p.u - lens.f * a - lens.cx, p.v - lens.f * b - lens.cy];
      for (let q = 0; q < 2; q++) for (let c = 0; c < 6; c++) { const jk = J[q][c] * k; if (!jk) continue; g[c] += jk * r[q]; for (let d = c; d < 6; d++) H[c][d] += jk * J[q][d]; }
    }
    for (let c = 0; c < 6; c++) for (let d = 0; d < c; d++) H[c][d] = H[d][c];
    for (let c = 0; c < 3; c++) { H[c][c] += hold; g[c] -= hold * turned[c]; }
    for (let c = 0; c < 6; c++) H[c][c] *= 1 + 1e-6;
    const s = solveLinear(H, g); if (!s || s.some(v => !isFinite(v))) return null;
    R = mul3(rotation(s.slice(0, 3)), R); t = [t[0] + s[3], t[1] + s[4], t[2] + s[5]]; for (let c = 0; c < 3; c++) turned[c] += s[c];
    if (t[2] <= .02) return null;
  }
  let good = 0; for (let i = 0; i < n; i++) { points[i].ok = e[i] < 3.5 * scale; if (points[i].ok) good++; }
  // re-square the rotation so tiny rounding never builds up
  const u = R.slice(), a = Math.hypot(u[0], u[3], u[6]); for (const i of [0, 3, 6]) u[i] /= a; const d = u[0] * u[1] + u[3] * u[4] + u[6] * u[7]; for (const i of [0, 3, 6]) u[i + 1] -= d * u[i];
  const b = Math.hypot(u[1], u[4], u[7]); for (const i of [1, 4, 7]) u[i] /= b; u[2] = u[3] * u[7] - u[6] * u[4]; u[5] = u[6] * u[1] - u[0] * u[7]; u[8] = u[0] * u[4] - u[3] * u[1];
  return { R: u, t, good, scale };
}

// How much this view tells us about the lens, and which way it says the zoom is off.
export function lensHint(P, lens, points) {
  const H = Array.from({ length: 6 }, () => new Array(6).fill(0)), c7 = new Array(6).fill(0), g = new Array(6).fill(0); let hh = 0, gf = 0; const { R, t } = P;
  for (const p of points) {
    if (!p.ok) continue; const k = p.w * p.w, x = R[0] * p.X + R[1] * p.Y, y = R[3] * p.X + R[4] * p.Y, z = R[6] * p.X + R[7] * p.Y, iz = 1 / (z + t[2]), f = lens.f * iz, a = (x + t[0]) * iz, b = (y + t[1]) * iz;
    const J = [[-f * a * y, f * (z + a * x), -f * y, f, 0, -f * a, lens.f * a], [-f * (z + b * y), f * b * x, f * x, 0, f, -f * b, lens.f * b]], r = [p.u - lens.f * a - lens.cx, p.v - lens.f * b - lens.cy];
    for (let q = 0; q < 2; q++) { hh += k * J[q][6] ** 2; gf += k * J[q][6] * r[q]; for (let c = 0; c < 6; c++) { c7[c] += k * J[q][c] * J[q][6]; g[c] += k * J[q][c] * r[q]; for (let d = 0; d < 6; d++) H[c][d] += k * J[q][c] * J[q][d]; } }
  }
  const s = solveLinear(H, c7); if (!s) return null; let info = hh, push = gf; for (let c = 0; c < 6; c++) { info -= s[c] * c7[c]; push -= s[c] * g[c]; }
  return { info, push };
}
