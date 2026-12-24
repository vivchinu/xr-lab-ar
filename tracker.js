// Image tracking.
// MindAR recognises the poster. From there a finer tracker takes over: every camera frame it flattens the
// poster out of the picture, finds up to 250 known points in it, and solves for the exact viewpoint.
import * as THREE from 'three';
import { mul3, rotation, between, project, poseFromH, fit, lensHint } from './pose.js';

export function preloadTracker() {
  const get = (f, how) => fetch(f).then(r => { if (!r.ok) throw new Error(f + ' ' + r.status); return r[how](); });
  return Promise.all([import('./vendor/mindar-image.prod.js'), get('targets.mind', 'arrayBuffer'), get('tracking.bin', 'arrayBuffer'), get('views.json', 'json')]);
}

export async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) { const e = new Error('no camera api'); e.name = window.isSecureContext ? 'NoCameraApi' : 'Insecure'; throw e; }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
  const track = stream.getVideoTracks()[0]; // keep refocusing as the phone moves in and out, where the phone allows it
  if (track?.getCapabilities?.().focusMode?.includes?.('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.setAttribute('muted', ''); v.srcObject = stream;
  // kept in the page (iOS pauses detached video) but out of sight; the picture is drawn by WebGL
  v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:.01;pointer-events:none;z-index:-1'; v.setAttribute('aria-hidden', 'true');
  document.body.appendChild(v);
  await new Promise((ok, no) => { v.onloadedmetadata = ok; v.onerror = no; setTimeout(() => no(Object.assign(new Error('camera timeout'), { name: 'NotReadableError' })), 12000); });
  await v.play(); return v;
}
export function closeCamera(v) { v?.srcObject?.getTracks().forEach(t => t.stop()); v?.remove(); }

const HALF = 6, SIDE = HALF * 2 + 1; // each point is a 13 x 13 patch
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// One sharpness level of the poster, matched on the GPU
class Level {
  constructor(Base, m, pixels, w, h, reach) {
    Object.assign(this, { w: m.w, h: m.h, reach, n: m.points.length });
    this.pts = m.points.map(([x, y]) => ({ X: (x + .5) / m.w - .5, Y: (.5 - (y + .5) / m.h) * m.h / m.w }));
    this.gpu = new Base([[1, 1]], [[null, { data: pixels, width: m.w, height: m.h, scale: 1, points: m.points.map(([x, y]) => ({ x, y })) }]], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], w, h);
    const S = reach * 2 + 1;
    // lens-correct flattening with smooth sampling: four taps spread over the area one poster pixel covers
    this.kFlat = { variableNames: ['A', 'B', 'pixel'], outputShape: [m.h, m.w], userCode: `
      float m(int r, int c) { return (getA(r, c) + getB(r, c)) * 1000.; }
      float at(vec2 p) { vec2 i = floor(p), f = p - i; int x = int(i.x), y = int(i.y);
        if (x < 0 || y < 0 || x >= ${w - 1} || y >= ${h - 1}) return -1.;
        return mix(mix(getPixel(y, x), getPixel(y, x + 1), f.x), mix(getPixel(y + 1, x), getPixel(y + 1, x + 1), f.x), f.y); }
      void main() { ivec2 c = getOutputCoords(); float sum = 0.; bool off = false;
        vec3 r0 = vec3(m(0,0), m(0,1), m(0,3)), r1 = vec3(m(1,0), m(1,1), m(1,3)), r2 = vec3(m(2,0), m(2,1), m(2,3)) / 1000.;
        for (int i = 0; i < 4; i++) {
          vec2 q = vec2(float(c.y), float(c.x)) + .5 + vec2(i == 0 || i == 2 ? -.25 : .25, i < 2 ? -.25 : .25);
          vec3 v = vec3(q / vec2(${m.w}., ${m.h}.) * 2. - 1., 1.); float z = dot(r2, v);
          float s = z > 0. ? at(vec2(dot(r0, v), dot(r1, v)) / z - .5) : -1.; if (s < 0.) off = true; sum += s; }
        setOutput(off ? -1. : sum * .25); }` };
    this.kSim = { variableNames: ['points', 'poster', 'flat_'], outputShape: [this.n, S * S], userCode: `
      void main() { ivec2 c = getOutputCoords(); int px = int(getPoints(c.x, 0) + .5), py = int(getPoints(c.x, 1) + .5);
        int sx = px + imod(c.y, ${S}) - ${reach}, sy = py + c.y / ${S} - ${reach};
        if (sx < ${HALF} || sy < ${HALF} || sx >= ${m.w - HALF} || sy >= ${m.h - HALF}) { setOutput(-2.); return; }
        float a = 0., aa = 0., b = 0., bb = 0., ab = 0.;
        for (int y = -${HALF}; y <= ${HALF}; y++) for (int x = -${HALF}; x <= ${HALF}; x++) {
          float p = getPoster((py + y) * ${m.w} + px + x) - 128., q = getFlat_(sy + y, sx + x); if (q < 0.) { setOutput(-2.); return; } q -= 128.;
          a += p; aa += p * p; b += q; bb += q * q; ab += p * q; }
        float n = ${SIDE * SIDE}., va = aa - a * a / n, vb = bb - b * b / n; setOutput(vb < 40. ? -3. : (ab - a * b / n) / sqrt(va * vb)); }` };
    // best match, then the true peak between pixels
    this.kPeak = { variableNames: ['sims', 'best'], outputShape: [this.n, 3], userCode: `
      void main() { ivec2 c = getOutputCoords(); int k = int(getBest(c.x) + .5), x = imod(k, ${S}), y = k / ${S}; float s = getSims(c.x, k);
        if (c.y == 2) { setOutput(s); return; }
        bool h = c.y == 0; int at = h ? x : y; float d = 0.;
        if (at == 0 || at == ${S - 1}) { setOutput(99.); return; }
        float l = getSims(c.x, h ? k - 1 : k - ${S}), r = getSims(c.x, h ? k + 1 : k + ${S}), q = l - 2. * s + r; if (l > -1. && r > -1. && q < -1e-6) d = clamp(.5 * (l - r) / q, -.5, .5);
        setOutput(float(at - ${reach}) + d); }` };
  }
  // where are this level's points, starting from a guess of the pose?
  find(frame, P, lens, minSim) {
    const { R, t } = P, A = this.h / this.w, M = [];
    for (let r = 0; r < 3; r++) { // poster picture (-1..1) to camera pixels, scaled to stay precise on phones with 16 bit textures
      const x = R[r * 3] * .5, y = R[r * 3 + 1] * -.5 * A; M.push([x, y, 0, t[r]]);
    }
    const s = 1 / t[2], K = [0, 1].map(r => M[r].map((v, i) => (lens.f * v + (r ? lens.cy : lens.cx) * M[2][i]) * s)); K.push(M[2].map(v => v * s * 1000));
    const hi = K.map(r => r.map(v => Math.fround(Math.round(v * 2) / 2))), lo = K.map((r, i) => r.map((v, j) => v - hi[i][j]));
    const g = this.gpu, a = g._buildAdjustedModelViewTransform(hi), b = g._buildAdjustedModelViewTransform(lo);
    const flat = g._compileAndRun(this.kFlat, [a, b, frame]), sims = g._compileAndRun(this.kSim, [g.featurePointsListT[0], g.imagePixelsListT[0], flat]), best = sims.argMax(1), peak = g._compileAndRun(this.kPeak, [sims, best]);
    const d = peak.dataSync(); for (const q of [a, b, flat, sims, best, peak]) q.dispose();
    const out = [], step = lens.f / t[2] / this.w; let seen = 0;
    for (let i = 0; i < this.n; i++) {
      const s = d[i * 3 + 2]; if (s > -1.5) seen++; if (s < minSim || d[i * 3] > 90 || d[i * 3 + 1] > 90) continue;
      const p = this.pts[i], [u, v] = project(P, lens, p.X + d[i * 3] / this.w, p.Y - d[i * 3 + 1] / this.w);
      out.push({ X: p.X, Y: p.Y, u, v, w: clamp((s - .55) * 2.6, .3, 1) / Math.max(.45, step * .35) });
    }
    return { points: out, seen };
  }
}

export class Tracker {
  constructor(video, libs) {
    this.video = video; this.visible = false; this.onFound = this.onLost = this.onPicture = () => {};
    this.pos = new THREE.Vector3(0, 0, 1.4); this.quat = new THREE.Quaternion(); this.fresh = false; this.libs = libs; this.rate = 30;
    if (video) { this._build(video.videoWidth, video.videoHeight); this.running = true; this._loop(); }
  }

  _build(w, h) {
    const [{ Controller }, mind, bin, views] = this.libs; this.w = w; this.h = h; this.views = views;
    const long = Math.max(w, h); this.lens = { f: long / 2 / Math.tan(31 * Math.PI / 180), cx: w / 2, cy: h / 2 }; // phones see about 62 degrees along the long side; refined while tracking
    this.lens0 = this.lens.f; this.lensInfo = 1 / .1 ** 2;
    const c = this.c = new Controller({ inputWidth: w, inputHeight: h, maxTrack: 1 }); this.K0 = c.projectionTransform; c.addImageTargetsFromBuffer(mind);
    // look through a 512 pixel window when searching instead of 256, so close and tilted posters are recognised
    if (Math.min(w, h) > 512 && c.cropDetector.cropSize < 512) { const d = new c.cropDetector.constructor(1024, 1024); d.width = w; d.height = h; c.cropDetector = d; }
    const n = new DataView(bin).getUint32(0, true), meta = JSON.parse(new TextDecoder().decode(new Uint8Array(bin, 4, n))); let at = 4 + n;
    this.levels = meta.levels.map((m, i) => { const px = new Uint8Array(bin, at, m.w * m.h); at += m.w * m.h; return new Level(c.tracker.constructor, m, px, w, h, [16, 8, 6][i]); });
    this.pics = [0, 1].map(() => { const k = document.createElement('canvas'); k.width = w; k.height = h; return k; }); this.pic = 0; this.turn = 0;
    this.pose = this.last = null; this.miss = 0; this.turnRate = [0, 0, 0]; this.moveRate = [0, 0, 0]; this._warm();
  }
  _warm() { const f = this.c.inputLoader.loadInput(this.pics[0]); this.c.cropDetector.detect(f); for (const l of this.levels) l.find(f, { R: [1, 0, 0, 0, -1, 0, 0, 0, -1], t: [0, 0, 2] }, this.lens, 2); f.dispose(); }

  // ---- one camera frame in, one viewpoint out
  async step(source, now) {
    const pic = this.pics[this.pic ^= 1]; pic.getContext('2d').drawImage(source, 0, 0, this.w, this.h);
    const frame = this.c.inputLoader.loadInput(pic); let P = null;
    try {
      if (this.pose) P = this._follow(frame, now);
      if (!P && (!this.pose || this.miss >= 1)) P = await this._search(frame);
    } finally { frame.dispose(); }
    if (P) { this._learnLens(P); this._smooth(P, now); this.miss = 0; this.goodAt = now; }
    else if (this.pose) { this.miss++; if (now - this.goodAt > 260) { this.pose = this.last = null; } }
    return { found: !!P, pic };
  }

  _follow(frame, now) {
    // carry on along the current motion, then try from standstill
    const dt = clamp((now - this.last.at) / 1000, 0, .12) * .9, guess = { R: mul3(rotation(this.turnRate.map(v => v * dt)), this.pose.R), t: this.pose.t.map((v, i) => v + this.moveRate[i] * dt) };
    return this._refine(frame, guess) || this._refine(frame, this.raw || this.pose);
  }
  _refine(frame, P, first) {
    if (P.t[2] < .05) return null;
    const across = this.lens.f / P.t[2]; let used, seen; // poster width on screen, in camera pixels
    // coarse to fine; the finest level is only worth it when the camera can resolve it
    for (let i = 0; i < 3; i++) {
      if (i && this.levels[i].w > across * 1.7) break;
      const r = this.levels[i].find(frame, P, this.lens, i ? .72 : .66), enough = i ? 14 : 8;
      const q = r.points.length >= enough && fit(P, this.lens, r.points, { hold: first ? 0 : i ? 30 : 150, loose: first ? 2 : 1 });
      if (!q || q.good < enough || q.scale > (i ? 5 : 7)) { if (!i) return null; break; }
      P = q; used = r; seen = r.seen;
    }
    if (used.points.filter(p => p.ok).length < Math.max(10, seen * (first ? .28 : .16))) return null;
    P.points = used.points; return P;
  }
  async _search(frame) {
    const { featurePoints } = this.c.cropDetector.detectMoving(frame), n = this.views.length, k = 1 + this.turn++ % (n - 1);
    const { targetIndex: i, modelViewTransform: m } = await this.c._workerMatch(featurePoints, [0, k, 1 + k % (n - 1)]); if (i < 0 || !m) return null;
    // picture of view i -> camera, then poster -> picture of view i
    const v = this.views[i], [px, py, pw, ph] = v.part, K = this.K0, A = this.levels[2].w / this.levels[2].h;
    const G = [0, 1, 2].flatMap(r => [0, 1, 3].map(c => K[r][0] * m[0][c] + K[r][1] * m[1][c] + K[r][2] * m[2][c]));
    const C = [v.w / pw, 0, (.5 - px) / pw * v.w, 0, -A * v.h / ph, (.5 - py) / ph * v.h, 0, 0, 1], H = mul3(G, C), f = this.lens.f; let best = null, bestF = f;
    // until this phone's lens is known, a steep first view may only fit with a wider or longer one
    for (const k of this.lensInfo < 1500 ? [1, .83, 1.2] : [1]) {
      this.lens.f = clamp(f * k, this.lens0 * .72, this.lens0 * 1.45); const s = poseFromH(H, this.lens), P = s && this._refine(frame, s, true);
      if (P && (!best || (P.good > best.good * 1.06 && P.scale < best.scale * 1.15) || P.scale < best.scale * .8)) { best = P; bestF = this.lens.f; }
    }
    this.lens.f = bestF; return best;
  }

  // tilted views reveal the real zoom of this phone's lens; average that over many frames
  _learnLens(P) {
    if (P.good < 30) return; const h = lensHint(P, this.lens, P.points); if (!h || !(h.info > 0)) return;
    const info = h.info / 60, step = clamp(h.push / 60 / (this.lensInfo + info), -.03, .03); // neighbouring frames repeat themselves, so trust each one a little
    const old = this.lens.f; this.lens.f = clamp(old * Math.exp(step), this.lens0 * .72, this.lens0 * 1.45); this.lensInfo = Math.min(this.lensInfo + info, 4e4);
  }

  // steady when still, immediate when moving
  _smooth(P, now) {
    this.raw = P; const o = this.pose;
    if (!o) { this.pose = { R: P.R, t: P.t }; this.last = { P, at: now }; this.turnRate = [0, 0, 0]; this.moveRate = [0, 0, 0]; return; }
    const dt = clamp((now - this.last.at) / 1000, .005, .2), turn = between(this.last.P, P).map(v => v / dt), move = P.t.map((v, i) => (v - this.last.P.t[i]) / dt), a = 1 - Math.exp(-dt * 24);
    this.turnRate = this.turnRate.map((v, i) => v + (turn[i] - v) * a); this.moveRate = this.moveRate.map((v, i) => v + (move[i] - v) * a);
    const k = speed => { const r = 2 * Math.PI * dt * (1.6 + speed * 130); return r / (1 + r); }, kr = k(Math.hypot(...this.turnRate)), kt = k(Math.hypot(...this.moveRate) / P.t[2]);
    this.pose = { R: mul3(rotation(between(o, P).map(v => v * kr)), o.R), t: o.t.map((v, i) => v + (P.t[i] - v) * kt) }; this.last = { P, at: now };
  }

  // ---- live
  async _loop() {
    let before = performance.now(), dead = 0;
    while (this.running) {
      await this._nextFrame(); if (!this.running) break; const v = this.video, now = performance.now();
      if (!v.videoWidth || document.hidden) { await new Promise(r => setTimeout(r, 100)); before = performance.now(); continue; }
      if (v.videoWidth !== this.w || v.videoHeight !== this.h) { this.c.dispose(); this._build(v.videoWidth, v.videoHeight); this.onResize?.(); } // phone was turned
      let r; try { r = await this.step(v, now); dead = 0; } catch (e) { console.warn(e); if (++dead > 20) { this.running = false; this.onLost(); break; } continue; }
      if (!this.running) break;
      this.rate += (1000 / Math.max(8, now - before) - this.rate) * .1; before = now;
      if (this.pose) { this._publish(); this.onPicture(this.rate > 17 && r.found ? r.pic : null); if (!this.visible) { this.visible = true; this.fresh = true; this.onFound(); } }
      else { this.onPicture(null); if (this.visible) { this.visible = false; this.onLost(); } }
    }
  }
  _nextFrame() { const v = this.video; return new Promise(r => { const t = setTimeout(r, 120); v.requestVideoFrameCallback ? v.requestVideoFrameCallback(() => { clearTimeout(t); r(); }) : requestAnimationFrame(() => { clearTimeout(t); r(); }); }); }
  _publish() { // lens space to three.js: flip y and z, then invert into a camera placed around the poster
    const { R, t } = this.pose, m = new THREE.Matrix4().set(R[0], R[1], R[2], t[0], -R[3], -R[4], -R[5], -t[1], -R[6], -R[7], -R[8], -t[2], 0, 0, 0, 1).invert();
    m.decompose(this.pos, this.quat, new THREE.Vector3());
  }
  // match the 3D lens to the camera picture, which is cropped to cover the screen
  fit(camera, w, h) {
    const f = this.lens.f * Math.max(w / this.w, h / this.h), fov = 2 * Math.atan(h / 2 / f) * 180 / Math.PI;
    if (Math.abs(camera.fov - fov) < .01 && camera.aspect === w / h && camera.near === .02) return;
    camera.fov = fov; camera.aspect = w / h; camera.near = .02; camera.far = 40; camera.updateProjectionMatrix();
  }
  stop() { this.running = false; this.c.dispose(); this.visible = false; }
}
