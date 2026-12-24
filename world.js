// The paper world: every sheet of the poster as a real 3D piece.
// Units: 1 = poster width. Origin = poster centre, +z = out of the wall towards the viewer.
import * as THREE from 'three';

const PW = 2481, PH = 1754, S = 1 / PW;
const PX = x => (x - PW / 2) * S, PY = y => (PH / 2 - y) * S;
export const ASPECT = PW / PH;
const EYE = 1.35; // distance at which the unfolded scene lines up exactly with the print

// name: [texture, front face z, paper thickness, casts shadow, receives shadow]
const SHEETS = {
  wall: ['wall', 0, .008, 0, 1],
  ring1: ['ring1', -.035, .007, 0, 0], ring2: ['ring2', -.07, .007, 0, 0], ring3: ['ring3', -.105, .007, 0, 0],
  ring4: ['ring4', -.14, .007, 0, 0], ring5: ['ring5', -.175, .007, 0, 0],
  grove: ['grove', -.2, .007, 1, 1], meadow: ['meadow', -.214, .007, 1, 1], coral: ['coral', -.229, .007, 1, 1],
  ember: ['ember', -.243, .007, 1, 1], dune: ['dune', -.258, .007, 1, 1],
  cloud2: ['front', -.262, .006, 1, 0], cloud1: ['front', -.236, .006, 1, 0], cloud3: ['front', -.222, .006, 1, 0],
  core: ['core', -.276, .007, 1, 0], sun: ['sun', -.29, .007, 1, 1], sky: ['sky', -.32, .004, 0, 1],
  tan: ['tan', .03, .008, 1, 1], cream: ['cream', .045, .008, 1, 1],
  X: ['front', .105, .034, 1, 1], R: ['front', .115, .034, 1, 1], L: ['front', .105, .034, 1, 1], A: ['front', .118, .034, 1, 1], B: ['front', .108, .034, 1, 1],
  phone: ['front', .06, .02, 1, 1], headset: ['front', .07, .028, 1, 1], gamepad: ['front', .064, .024, 1, 1],
  label_ar: ['front', .05, .007, 1, 1], label_vr: ['front', .056, .007, 1, 1], label_game: ['front', .072, .007, 1, 1],
};
const LETTERS = ['X', 'R', 'L', 'A', 'B'];
const GADGET = { phone: 'ar', label_ar: 'ar', headset: 'vr', label_vr: 'vr', gamepad: 'game', label_game: 'game' };
const CONFETTI = [0xd9403a, 0xf0a830, 0xeadfc8, 0x2f7f93, 0x5fb66a, 0xff7a55];
const clamp = THREE.MathUtils.clamp, lerp = THREE.MathUtils.lerp;
const ease = t => 1 - Math.pow(1 - t, 3);
const backOut = t => { const c = 1.9; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };

const loadImage = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('Could not load ' + src)); i.src = src; });

export async function loadWorldAssets(onProgress = () => {}) {
  const files = [...new Set(Object.values(SHEETS).map(s => s[0]))];
  let n = 0; const tick = v => (onProgress(++n / (files.length + 1)), v);
  const [json, ...imgs] = await Promise.all([
    fetch('layers/layers.json').then(r => { if (!r.ok) throw new Error('layers.json ' + r.status); return r.json(); }).then(tick),
    ...files.map(f => loadImage(`layers/${f}.webp`).then(tick))]);
  return { json, imgs: Object.fromEntries(files.map((f, i) => [f, imgs[i]])) };
}

export class World {
  constructor({ json, imgs }, renderer, { calm = false } = {}) {
    this.calm = calm;
    this.root = new THREE.Group();
    this.parts = {}; this.pick = []; this.anims = new Set(); this.done = new Set();
    this.open = 0; this.openTarget = 0; this.lean = 0; this.mood = { night: 0, future: 0 }; this.moodTo = { night: 0, future: 0 };
    this.on = () => {};
    const aniso = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const tex = {};
    for (const [k, im] of Object.entries(imgs)) {
      const t = tex[k] = new THREE.Texture(im);
      t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; t.needsUpdate = true;
    }
    this._lights();
    Object.entries(SHEETS).forEach(([name, cfg], i) => this._sheet(name, cfg, i, json.layers[name], tex));
    this.parts.core.mat.emissiveMap = null;
    this._skirt(); this._cube(); this._plane(); this._confetti(); this._stars(); this._game();
  }

  // ---- building
  _lights() {
    this.amb = new THREE.AmbientLight(0xffffff, .64 * Math.PI);
    const d = this.sunlight = new THREE.DirectionalLight(0xffffff, 1);
    d.position.set(-.5, .42, 1.15); this.dirBase = .36 * Math.PI / d.position.clone().normalize().z;
    d.intensity = this.dirBase; d.castShadow = true;
    d.shadow.mapSize.set(1024, 1024); d.shadow.radius = 3.5; d.shadow.bias = -.0006; d.shadow.normalBias = .001;
    Object.assign(d.shadow.camera, { left: -.72, right: .72, top: .62, bottom: -.62, near: .1, far: 2.6 });
    this.root.add(this.amb, d, d.target);
  }

  _sheet(name, [tk, z, thick, cast, recv], order, shapes, tex) {
    const toV = p => new THREE.Vector2(PX(p[0]), PY(p[1]));
    const sh = shapes.map(s => { const a = new THREE.Shape(s.outer.map(toV)); a.holes = s.holes.map(h => new THREE.Path(h.map(toV))); return a; });
    const geo = new THREE.ExtrudeGeometry(sh, { depth: thick, bevelEnabled: false, curveSegments: 1 });
    geo.translate(0, 0, -thick);
    const p = geo.attributes.position, uv = geo.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) + .5, p.getY(i) * ASPECT + .5);
    geo.computeBoundingBox();
    const c = geo.boundingBox.getCenter(new THREE.Vector3());
    if (name === 'phone' || name === 'headset' || name === 'gamepad' || LETTERS.includes(name) || name.startsWith('label') || name.startsWith('cloud') || name === 'sun' || name === 'core') geo.translate(-c.x, -c.y, 0); else c.set(0, 0, 0);
    geo.computeBoundingSphere();
    const mat = new THREE.MeshLambertMaterial({ map: tex[tk], emissiveMap: tex[tk], emissive: 0x000000 });
    const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = !!cast; mesh.receiveShadow = !!recv; mesh.name = name;
    const slot = new THREE.Group(); mesh.position.set(c.x, c.y, 0); slot.add(mesh); this.root.add(slot);
    const flat = z >= 0 ? z * .02 : z * .01;                       // folded shut, keeps paint order
    const kind = LETTERS.includes(name) ? 'letter' : GADGET[name] || (name === 'core' || name === 'sun' ? 'sun' : name.startsWith('cloud') ? 'cloud' : null);
    const wave = z < 0 ? (.32 + z) * 1.1 : .32 + z * 2.4;            // deepest sheets sink first so order holds, then the front pieces pop
    this.parts[name] = { name, mesh, mat, slot, z, flat, kind, delay: wave, home: mesh.position.clone(), lift: 0, spin: 0, tilt: 0, scale: 1, seed: order * 1.7 };
    if (kind) { mesh.userData.kind = kind; mesh.userData.part = name; this.pick.push(mesh); }
  }

  // invisible collar around the poster so the recessed layers are only seen through the hole
  _skirt() {
    const h = .5 / ASPECT, s = new THREE.Shape([[-4, -4], [4, -4], [4, 4], [-4, 4]].map(p => new THREE.Vector2(...p)));
    s.holes = [new THREE.Path([[-.5, -h], [-.5, h], [.5, h], [.5, -h]].map(p => new THREE.Vector2(...p)))];
    const m = new THREE.Mesh(new THREE.ShapeGeometry(s), new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }));
    m.position.z = -.0001; m.renderOrder = -5; this.root.add(m); this.skirt = m;
  }

  _paper(hex) { return new THREE.MeshLambertMaterial({ color: hex, side: THREE.DoubleSide }); }

  _cube() {
    const c = [0xdd4a40, 0xb8332f, 0xf5b84a, 0xe09a2a, 0xd9403a, 0xc23a34].map(h => this._paper(h));
    this.cubeGeo = new THREE.BoxGeometry(1, 1, 1); this.cubeMats = c;
    const g = this.cube = new THREE.Group();
    this.bigCube = new THREE.Mesh(this.cubeGeo, c); this.bigCube.castShadow = true; g.add(this.bigCube);
    this.moons = [0x5fb66a, 0x8ccbe6, 0xeadfc8, 0xf0a830].map((h, i) => {
      const m = new THREE.Mesh(this.cubeGeo, this._paper(h)); m.castShadow = true; m.scale.setScalar(.3); m.userData.i = i; g.add(m); return m;
    });
    g.visible = false; this.root.add(g); this.cubeOn = 0; this.cubeTo = 0;
    this.bigCube.userData.kind = 'ar'; this.pick.push(this.bigCube);
  }

  _plane() {
    const v = [0,0,1, -.55,.12,-.7, -.08,.12,-.7,  0,0,1, -.08,.12,-.7, 0,-.2,-.7,  0,0,1, 0,-.2,-.7, .08,.12,-.7,  0,0,1, .08,.12,-.7, .55,.12,-.7];
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.computeVertexNormals();
    const m = this.plane = new THREE.Mesh(g, this._paper(0xf4ead4)); m.scale.setScalar(.05); m.castShadow = true;
    const P = (...a) => new THREE.Vector3(...a);
    // out through the window, around the lettering, and back in
    this.path = new THREE.CatmullRomCurve3([P(-.05, .1, -.21), P(.02, .15, -.02), P(.2, .24, .16), P(.42, .16, .26), P(.46, -.06, .27), P(.28, -.24, .27), P(-.02, -.12, .3), P(-.3, -.22, .27),
      P(-.47, -.04, .26), P(-.4, .2, .2), P(-.2, .23, .1), P(-.12, .17, -.05)], true);
    this.root.add(m); this.planeT = 0;
    m.userData.kind = 'plane'; this.pick.push(m);
  }

  _confetti() {
    const n = 220, g = new THREE.PlaneGeometry(.011, .017);
    const m = this.conf = new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }), n);
    m.frustumCulled = false; this.bits = []; this.bitI = 0;
    const o = new THREE.Matrix4().makeScale(0, 0, 0), c = new THREE.Color();
    for (let i = 0; i < n; i++) { m.setMatrixAt(i, o); m.setColorAt(i, c.setHex(CONFETTI[i % 6])); this.bits.push({ life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3() }); }
    this.root.add(m); this._o = new THREE.Object3D();
  }
  burst(pos, n = 28, power = 1) {
    if (this.calm) n = Math.ceil(n / 4);
    for (let i = 0; i < n; i++) {
      const b = this.bits[this.bitI++ % this.bits.length]; b.life = 1.5 + Math.random() * .7; b.p.copy(pos);
      const a = Math.random() * 6.28, s = (.12 + Math.random() * .4) * power;
      b.v.set(Math.cos(a) * s, Math.sin(a) * s + .18, (.15 + Math.random() * .45) * power);
      b.w.set(Math.random() * 12 - 6, Math.random() * 12 - 6, Math.random() * 12 - 6); b.r.set(Math.random() * 6, Math.random() * 6, 0);
    }
  }

  _stars() {
    const v = [];
    for (let i = 0; i < 70; i++) v.push((Math.random() - .5) * .8, .02 + Math.random() * .3, -.316);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    this.stars = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xfff3cf, size: .009, transparent: true, opacity: 0, depthWrite: false }));
    this.root.add(this.stars);
  }

  // ---- mini game: things fly out of the window, tap them
  _game() {
    const star = new THREE.Shape();
    for (let i = 0; i < 10; i++) { const r = i % 2 ? .45 : 1, a = i * Math.PI / 5 + Math.PI / 2; star[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r); }
    this.starGeo = new THREE.ExtrudeGeometry(star, { depth: .35, bevelEnabled: false }); this.starGeo.translate(0, 0, -.17);
    this.starMat = this._paper(0xffc247); this.targets = []; this.game = null;
  }
  startGame(seconds = 20) {
    if (this.game) return false;
    this.game = { left: seconds, next: .5, score: 0, whole: seconds }; return true;
  }
  _spawn() {
    const gold = Math.random() < .22, m = new THREE.Mesh(gold ? this.starGeo : this.cubeGeo, gold ? this.starMat : this.cubeMats);
    m.castShadow = true; m.scale.setScalar(0); m.userData = { kind: 'target', points: gold ? 3 : 1 };
    const side = Math.random() * 2 - 1;
    const t = { m, age: 0, life: gold ? 2.3 : 3.1, from: new THREE.Vector3(side * .16, .12, -.2), to: new THREE.Vector3(side * .4 + (Math.random() - .5) * .16, -.16 + Math.random() * .42, .3 + Math.random() * .22), size: gold ? .043 : .068, w: 1.5 + Math.random() * 2 };
    m.position.copy(t.from); this.root.add(m); this.pick.push(m); this.targets.push(t);
  }
  _drop(t) { this.root.remove(t.m); this.targets.splice(this.targets.indexOf(t), 1); this.pick.splice(this.pick.indexOf(t.m), 1); }
  stopGame() { while (this.targets.length) this._drop(this.targets[0]); this.game = null; }

  // ---- interactions
  anim(dur, fn, end) { const a = { t: 0, dur, fn, end }; this.anims.add(a); return a; }
  unfold() { this.openTarget = 1; }
  fold(now) { this.openTarget = 0; if (now) this.open = 0; }

  tap(hit) {
    const { kind, part, points } = hit.object.userData, at = this.root.worldToLocal(hit.point.clone());
    if (kind === 'letter') this.popLetter(part, at);
    else if (kind === 'ar') this.toggleCube(at);
    else if (kind === 'vr') this.wearHeadset();
    else if (kind === 'game') this.nudge('gamepad');
    else if (kind === 'sun') { this.moodTo.night = this.moodTo.night ? 0 : 1; this.nudge('core'); }
    else if (kind === 'cloud') { this.nudge(part); this.burst(at, 8, .4); }
    else if (kind === 'plane') { this.burst(at, 14, .6); this.planeBoost = 1; }
    else if (kind === 'target') {
      const t = this.targets.find(q => q.m === hit.object); if (!t) return null;
      this._drop(t); this.burst(at, points > 1 ? 26 : 14, .7); if (this.game) this.game.score += points;
    }
    this.on(kind, { part, points, night: this.moodTo.night, cube: this.cubeTo, score: this.game?.score });
    return kind;
  }
  popLetter(name, at) {
    const p = this.parts[name]; if (p.busy) return; p.busy = true; this.burst(at, 24);
    this.anim(1.15, t => { p.lift = Math.sin(Math.PI * t) * .2; p.spin = ease(t) * Math.PI * 2; p.scale = 1 + Math.sin(Math.PI * t) * .12; }, () => { p.lift = p.spin = 0; p.scale = 1; p.busy = false; });
    this.done.add(name);
    if (LETTERS.every(l => this.done.has(l))) { LETTERS.forEach(l => this.done.delete(l)); this.anim(.75, () => {}, () => this.finale()); }
  }
  finale() {
    LETTERS.forEach((l, i) => { const p = this.parts[l]; this.anim(.9 + i * .12, t => { const u = clamp((t * (.9 + i * .12) - i * .12) / .9, 0, 1); p.lift = Math.sin(Math.PI * u) * .24; p.tilt = Math.sin(Math.PI * 2 * u) * .35; }, () => { p.lift = p.tilt = 0; }); this.anim(.2 + i * .13, () => {}, () => this.burst(p.home.clone().setZ(.2), 40, 1.3)); });
    this.on('finale', {});
  }
  nudge(name) { const p = this.parts[name]; this.anim(.6, t => { p.lift = Math.sin(Math.PI * t) * .06; p.tilt = Math.sin(t * 18) * .16 * (1 - t); }, () => { p.lift = p.tilt = 0; }); }
  toggleCube(at) { this.cubeTo = this.cubeTo ? 0 : 1; this.nudge('phone'); if (at) this.burst(at, 12, .6); }
  wearHeadset() {
    const p = this.parts.headset; if (p.busy) return; p.busy = true;
    this.anim(1.1, t => {
      const u = t < .6 ? ease(t / .6) : 1 - ease((t - .6) / .4);
      p.lift = u * .5; p.scale = 1 + u * 1.3; p.dx = -p.home.x * u; p.dy = -p.home.y * u; p.tilt = Math.sin(u * Math.PI) * .1;
      if (t > .55 && !p.flip) { p.flip = true; this.on('worn', {}); }
    }, () => { p.lift = p.dx = p.dy = p.tilt = 0; p.scale = 1; p.busy = p.flip = false; });
  }

  // ---- per frame. camPos is the viewer in poster space
  update(dt, t, camPos) {
    dt = Math.min(dt, .05);
    this.open += clamp(this.openTarget - this.open, -dt / .7, dt / 1.9);
    for (const a of [...this.anims]) { a.t += dt; a.fn(Math.min(1, a.t / a.dur)); if (a.t >= a.dur) { this.anims.delete(a); a.end?.(); } }
    // lean in and the box gets deeper
    const near = camPos ? clamp((1.15 - camPos.length()) / .75, 0, 1) : 0; this.lean += (near - this.lean) * Math.min(1, dt * 4);
    const deep = 1 + this.lean * .7, idle = this.calm ? 0 : 1;
    const hintBeat = Math.max(0, Math.sin(t * .9)) ** 24;

    for (const p of Object.values(this.parts)) {
      const u = clamp((this.open * 1.75 - p.delay) / .62, 0, 1), o = p.z >= 0 ? backOut(u) : ease(u), k = u === 0 ? 0 : o;
      const under = p.kind === 'letter' ? 'cream' : p.name === 'cream' ? 'tan' : null; // never sink into the sheet below
      const z = lerp(under ? this.parts[under].slot.position.z + .0012 : p.flat, p.z * (p.z < 0 ? deep : 1 + this.lean * .35), k);
      p.slot.position.z = z; const s = (EYE - z) / EYE; p.slot.scale.set(s, s, 1);
      const m = p.mesh, bob = p.kind && p.z > 0 ? Math.sin(t * 1.4 + p.seed) * .005 * k * idle : 0;
      m.position.set(p.home.x + (p.dx || 0), p.home.y + (p.dy || 0), p.lift + bob);
      m.rotation.set(0, p.spin, p.tilt); m.scale.set(p.scale, p.scale, 1);
      if (p.kind === 'letter') m.rotation.x = Math.sin(t * 1.1 + p.seed) * .025 * k * idle;
      if (p.kind === 'cloud') m.position.x += Math.sin(t * .35 + p.seed) * .012 * k * idle;
      if (p.name === 'sun') { const q = 1 + Math.sin(t * 1.6) * .018 * k * idle; m.scale.set(q, q, 1); }
      if ((p.name === 'phone' && !this.cubeTo) || p.name === 'headset' || (p.name === 'gamepad' && !this.game)) m.rotation.z += Math.sin(t * 22) * .035 * hintBeat * k * idle;
    }

    // AR cube
    this.cubeOn += clamp(this.cubeTo - this.cubeOn, -dt / .45, dt / .8);
    this.cube.visible = this.cubeOn > 0;
    if (this.cube.visible) {
      const u = ease(this.cubeOn), h = this.parts.phone.home;
      this.cube.position.set(lerp(h.x, 0, u), lerp(h.y, .1, u) + Math.sin(Math.PI * u) * .08, lerp(.07, .34, u) + Math.sin(t * 1.5) * .012);
      this.cube.scale.setScalar(Math.max(.001, .15 * (this.cubeTo ? backOut(this.cubeOn) : u)));
      this.bigCube.rotation.set(.55 + Math.sin(t * .6) * .2, t * .9, 0);
      this.moons.forEach((m, i) => { const a = t * 1.3 + i * Math.PI / 2; m.position.set(Math.cos(a) * 1.35, Math.sin(a * 2) * .35, Math.sin(a) * 1.35); m.rotation.set(t + i, t * 1.4, 0); });
    }

    // paper plane
    this.planeBoost = Math.max(0, (this.planeBoost || 0) - dt * .6);
    this.plane.visible = this.open > .98;
    if (this.plane.visible) {
      this.planeT = (this.planeT + dt * (this.calm ? .02 : .055) * (1 + this.planeBoost * 3)) % 1;
      const a = this.path.getPointAt(this.planeT), b = this.path.getPointAt((this.planeT + .012) % 1), c = this.path.getPointAt((this.planeT + .04) % 1);
      this.plane.position.copy(a); this.plane.up.set(0, .35, 1); this.plane.lookAt(this.root.localToWorld(b.clone()));
      this.plane.rotateZ(clamp((c.x - 2 * b.x + a.x) * 9, -.7, .7));
    }

    // confetti
    const o = this._o; let live = false;
    this.bits.forEach((b, i) => {
      if (b.life <= 0) return; live = true; b.life -= dt;
      b.v.multiplyScalar(1 - dt * 1.7); b.v.y -= dt * .42; b.p.addScaledVector(b.v, dt);
      o.position.copy(b.p); o.rotation.set(b.r.x += b.w.x * dt, b.r.y += b.w.y * dt, b.r.z += b.w.z * dt); o.scale.setScalar(clamp(b.life * 2, 0, 1)); o.updateMatrix(); this.conf.setMatrixAt(i, o.matrix);
    });
    this.conf.visible = live; if (live) this.conf.instanceMatrix.needsUpdate = true;

    // game
    const g = this.game;
    if (g) {
      g.left -= dt; g.next -= dt;
      if (g.next <= 0 && g.left > 1.5) { this._spawn(); g.next = lerp(.42, .85, g.left / 20); }
      if (Math.ceil(g.left) !== g.whole) { g.whole = Math.max(0, Math.ceil(g.left)); this.on('tick', { left: g.whole }); }
      if (g.left <= 0) { const score = g.score; this.stopGame(); this.on('gameover', { score }); }
    }
    for (const q of [...this.targets]) {
      q.age += dt; const u = q.age / q.life; if (u >= 1) { this._drop(q); continue; }
      const e = ease(Math.min(1, u * 1.5)); q.m.position.lerpVectors(q.from, q.to, e); q.m.position.y += Math.sin(Math.PI * e) * .06;
      q.m.scale.setScalar(q.size * Math.min(1, u * 6) * Math.min(1, (1 - u) * 7)); q.m.rotation.set(q.age * q.w, q.age * q.w * 1.3, 0);
    }

    // light mood
    const M = this.mood, k = Math.min(1, dt * 3.2); M.night += (this.moodTo.night - M.night) * k; M.future += (this.moodTo.future - M.future) * k;
    const dark = Math.max(M.night, M.future * .6);
    this.amb.intensity = Math.PI * lerp(.64, .3, dark); this.amb.color.setRGB(lerp(1, .62, dark), lerp(1, .78, dark), lerp(1, 1.25, dark));
    this.sunlight.intensity = this.dirBase * lerp(1, .55, dark); this.sunlight.color.setRGB(lerp(1, .55, M.future), lerp(1, .85, dark), 1);
    for (const p of Object.values(this.parts)) {
      let e = 0; if (p.kind === 'letter') e = .62; else if (p.kind === 'sun') e = .75; else if (GADGET[p.name]) e = .45; else if (p.name === 'cloud2') e = .2;
      p.mat.emissive.setScalar(e * dark);
    }
    for (const m of [...this.cubeMats, ...this.moons.map(q => q.material), this.plane.material, this.starMat]) m.emissive.copy(m.color).multiplyScalar(.4 * dark);
    const { core, sky } = this.parts, n = M.night; // the red sun turns into a pale moon in a blue sky
    core.mat.color.setRGB(lerp(1, .35, n), 1, 1); core.mat.emissive.setRGB(.62 * n, .74 * n, .62 * n); sky.mat.color.setRGB(lerp(1, .22, n), lerp(1, .34, n), lerp(1, .95, n));
    this.stars.material.opacity = M.night * this.open * (.75 + .25 * Math.sin(t * 3)); this.stars.visible = M.night > .02;
  }
}
