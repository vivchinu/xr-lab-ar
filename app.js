import * as THREE from 'three';
import { World, loadWorldAssets, ASPECT } from './world.js';
import { Backdrop } from './backdrop.js';
import { preloadTracker, openCamera, closeCamera, Tracker } from './tracker.js';
import { sfx, unlock, setOn } from './sound.js';

const $ = id => document.getElementById(id), body = document.body;
const query = new URLSearchParams(location.search);
const raw = query.get('id') || query.get('uid') || '';               // ?id= from the sticker, ?uid= from an NFC tag that mirrors its chip number
const stickerId = /^[A-Za-z0-9-]{1,24}$/.test(raw) ? raw.toUpperCase() : '';
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const touch = matchMedia('(pointer: coarse)').matches;

if (stickerId) { $('uid').hidden = false; $('uid').textContent = stickerId; }
$('hud-id').textContent = stickerId || 'XR LAB';

const renderer = new THREE.WebGLRenderer({ canvas: $('gl'), antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.toneMapping = THREE.NoToneMapping;
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, 1, .02, 40), backdrop = new Backdrop();
scene.add(backdrop.mesh);

let world, tracker, video, libs, view = 'landing', wake, busy = false;
const setView = v => { view = v; body.dataset.view = v; layout(); hint(); };

// ---------- loading. The scene comes first, the tracker follows in the background
const libsReady = preloadTracker().then(l => libs = l); libsReady.catch(() => {});
loadWorldAssets(p => { $('start').firstChild.textContent = `Loading ${Math.round(p * 100)}%`; }).then(a => {
  world = new World(a, renderer, { calm }); scene.add(world.root); world.on = onWorld; world.unfold();
  $('start').disabled = $('view3d').disabled = false; $('start').firstChild.textContent = 'Start the camera';
  if (query.has('debug')) window.xr = { world, scene, camera, renderer, backdrop, frame, get tracker() { return tracker; }, get view() { return view; } };
}).catch(e => { console.error(e); $('start').firstChild.textContent = 'Could not load. Tap to retry'; $('start').disabled = false; $('start').onclick = () => location.reload(); });

// ---------- camera for the no-poster view: drag, pinch and tilt
const orbit = { yaw: 0, pitch: 0, zoom: 1, tx: 0, ty: 0, gx: 0, gy: 0, base: null };
function onTilt(e) {
  if (e.beta == null) return; const land = innerWidth > innerHeight;
  const x = land ? e.beta : e.gamma, y = land ? -e.gamma : e.beta;
  orbit.base ??= { x, y }; orbit.base.x += (x - orbit.base.x) * .004; orbit.base.y += (y - orbit.base.y) * .004;
  orbit.gx = THREE.MathUtils.clamp((x - orbit.base.x) / 40, -.6, .6); orbit.gy = THREE.MathUtils.clamp((y - orbit.base.y) / 40, -.45, .45);
}
function askTilt() {
  const D = window.DeviceOrientationEvent; if (!D || !touch) return;
  if (D.requestPermission) D.requestPermission().then(r => r === 'granted' && addEventListener('deviceorientation', onTilt)).catch(() => {}); else addEventListener('deviceorientation', onTilt);
}
function orbitCamera(dt, t) {
  const idle = calm ? 0 : 1, k = Math.min(1, dt * 7);
  orbit.yaw += (orbit.tx + orbit.gx + Math.sin(t * .5) * .17 * idle - orbit.yaw) * k; orbit.pitch += (orbit.ty + orbit.gy + Math.sin(t * .37) * .08 * idle - orbit.pitch) * k;
  const half = Math.tan(camera.fov * Math.PI / 360), side = view === 'landing' && innerWidth > innerHeight;
  const d = Math.max(.57 / (half * camera.aspect * (side ? .54 : 1)), .57 / ASPECT / (half * (view === 'landing' ? .62 : .74))) / orbit.zoom;
  camera.position.set(Math.sin(orbit.yaw) * Math.cos(orbit.pitch) * d, Math.sin(orbit.pitch) * d, Math.cos(orbit.yaw) * Math.cos(orbit.pitch) * d); camera.lookAt(0, 0, 0);
}

function layout() {
  const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); camera.clearViewOffset();
  if (tracker) tracker.fit(camera, w, h);
  else {
    camera.fov = 40; camera.aspect = w / h; camera.near = .02; camera.far = 40;
    if (view === 'landing') { const land = w > h; camera.setViewOffset(w, h, land ? w * .22 : 0, land ? 0 : h * .2, w, h); }
    camera.updateProjectionMatrix();
  }
}
addEventListener('resize', layout); screen.orientation?.addEventListener?.('change', () => setTimeout(layout, 300));

// ---------- frame loop
let last = performance.now(), poseT = 0;
function frame(now = performance.now()) {
  const dt = Math.min(.1, (now - last) / 1000), t = now / 1000; last = now;
  if (!world) return;
  let live = true;
  if (tracker) {
    live = tracker.visible;
    if (live) {
      // glide between tracking results so the paper does not jitter
      const k = tracker.fresh ? 1 : 1 - Math.exp(-dt * 26); tracker.fresh = false;
      camera.position.lerp(tracker.pos, k); camera.quaternion.slerp(tracker.quat, k);
    }
  } else orbitCamera(dt, t);
  world.root.visible = live; if (live) { camera.updateMatrixWorld(); world.update(dt, t, camera.position); }
  backdrop.update(dt, t, innerWidth, innerHeight, world.mood.night);
  if (live && now - poseT > 160 && body.dataset.filter === 'future') {
    poseT = now; const p = camera.position, deg = r => Math.round(r * 180 / Math.PI);
    $('hud-pose').textContent = tracker ? `${Math.round(p.length() * 42)} cm away, ${Math.abs(deg(Math.atan2(p.x, p.z)))}° ${p.x < 0 ? 'left' : 'right'}` : `${Math.abs(deg(Math.atan2(p.x, p.z)))}° ${p.x < 0 ? 'left' : 'right'}`;
  }
  if (live && world.lean > .5) learned('lean');
  renderer.render(scene, camera);
}
renderer.setAnimationLoop(frame);

// ---------- starting and leaving
async function startAR() {
  if (busy) return; busy = true; unlock(); const label = $('start').firstChild; $('start').disabled = true; label.textContent = 'Opening camera…';
  try {
    video = await openCamera(); label.textContent = 'Getting ready…'; await libsReady;
    world.fold(true); tracker = new Tracker(video, libs); backdrop.setVideo(video);
    tracker.onFound = found; tracker.onLost = lost; setView('scan'); scanHelp();
    navigator.wakeLock?.request('screen').then(w => wake = w).catch(() => {});
  } catch (e) { console.warn(e); closeCamera(video); video = tracker = null; world.unfold(); cameraProblem(e); }
  $('start').disabled = false; label.textContent = 'Start the camera'; busy = false;
}
let helpTimer;
function scanHelp() {
  clearTimeout(helpTimer); $('scan-text').textContent = world.open > .5 ? 'Find the poster again' : 'Fit the whole poster in the frame';
  helpTimer = setTimeout(() => { $('scan-text').textContent = 'Hold steady, face it, avoid glare'; }, 7000);
}
function found() {
  clearTimeout(helpTimer); if (world.openTarget === 0) { world.unfold(); sfx.unfold(); navigator.vibrate?.([12, 60, 12]); } setView('ar');
}
function lost() { setView('scan'); scanHelp(); }
function start3D() { unlock(); askTilt(); orbit.zoom = 1; orbit.base = null; world.fold(true); world.unfold(); sfx.unfold(); setView('view3d'); }
function leave() {
  clearTimeout(helpTimer); tracker?.stop(); tracker = null; closeCamera(video); video = null; backdrop.setVideo(null); wake?.release(); wake = null;
  world.stopGame(); $('score').hidden = true; setFilter('real'); world.cubeTo = 0; world.moodTo.night = 0; orbit.tx = orbit.ty = 0; orbit.zoom = 1; world.unfold(); setView('landing');
}
function cameraProblem(e) {
  const n = e?.name, says = (a, b) => { $('oops-title').textContent = a; $('oops-text').textContent = b; };
  if (n === 'NotAllowedError' || n === 'SecurityError') says('The camera is blocked', 'Allow camera access for this site in your browser settings, then try again.');
  else if (n === 'NotFoundError' || n === 'OverconstrainedError') says('No camera found', 'Open this page on a phone, or look at the poster in 3D here.');
  else if (n === 'NotReadableError') says('The camera is busy', 'Close other apps that use the camera, then try again.');
  else if (n === 'Insecure') says('This link is not secure', 'Browsers only open the camera on https pages. Use the https link from the sticker.');
  else if (n === 'NoCameraApi') says('Open this in your browser', 'This in-app browser cannot use the camera. Open the link in Safari or Chrome.');
  else says('AR could not start', 'Check your connection and try again.');
  $('oops').showModal();
}
$('start').onclick = startAR; $('view3d').onclick = start3D; $('back').onclick = leave;
$('oops-3d').onclick = () => { $('oops').close(); start3D(); };
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
$('sound').onclick = () => { const v = $('sound').getAttribute('aria-pressed') !== 'true'; $('sound').setAttribute('aria-pressed', v); setOn(v); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) { last = performance.now(); video?.play().catch(() => {}); } });

// ---------- hints: one at a time, only for things not tried yet
const TODO = [['letter', 'Tap a letter'], ['ar', 'Tap the phone'], ['vr', 'Tap the headset'], ['game', 'Tap the gamepad to play'], ['sun', 'Tap the sun'], ['lean', 'Lean in close']];
const tried = new Set(); let hintTimer;
function learned(k) { if (!tried.has(k)) { tried.add(k); hint(); } }
function hint() {
  clearTimeout(hintTimer); $('hint').classList.remove('on'); if (!world || (view !== 'ar' && view !== 'view3d') || world.game) return;
  const n = TODO.find(([k]) => !tried.has(k) && !(k === 'lean' && view === 'view3d')); if (!n) return;
  hintTimer = setTimeout(() => { $('hint').textContent = n[1]; $('hint').classList.add('on'); }, 2600);
}

// ---------- what the world reports back
function onWorld(kind, d) {
  if (kind === 'letter') { sfx.letter(d.part); learned('letter'); }
  else if (kind === 'ar') { sfx.cube(d.cube); learned('ar'); }
  else if (kind === 'vr') { sfx.visor(); learned('vr'); }
  else if (kind === 'worn') setFilter(body.dataset.filter === 'future' ? 'real' : 'future', true);
  else if (kind === 'game') { learned('game'); play(); }
  else if (kind === 'sun') { sfx.sun(d.night); learned('sun'); }
  else if (kind === 'cloud' || kind === 'plane') sfx.pop();
  else if (kind === 'target') { sfx.pop(d.points); $('points').textContent = d.score; }
  else if (kind === 'tick') { $('clock').textContent = d.left; if (d.left <= 5) sfx.tick(); }
  else if (kind === 'finale') sfx.finale();
  else if (kind === 'gameover') gameOver(d.score);
  if (kind !== 'tick' && kind !== 'worn' && kind !== 'gameover') navigator.vibrate?.(10);
}
function play() { if (!world.startGame(20)) return; $('points').textContent = 0; $('clock').textContent = 20; $('score').hidden = false; hint(); }
function gameOver(score) {
  $('score').hidden = true; let best = 0; try { best = +localStorage.getItem('xrlab-best') || 0; localStorage.setItem('xrlab-best', Math.max(best, score)); } catch {}
  $('over-title').textContent = score > best && score ? `${score} points, a new best` : `${score} points`;
  $('over-text').textContent = score > best ? 'Stars are worth three. Beat it?' : `Your best is ${best}. Stars are worth three.`;
  $('over').showModal(); hint();
}
$('again').onclick = () => { $('over').close(); play(); };

// ---------- filters
function setFilter(f, quiet) {
  if (body.dataset.filter === f) return; body.dataset.filter = f; backdrop.setFilter(f); if (world) world.moodTo.future = f === 'future' ? 1 : 0; if (!quiet) sfx.swap();
  document.querySelectorAll('[data-f]').forEach(b => b.setAttribute('aria-checked', b.dataset.f === f));
}
document.querySelectorAll('[data-f]').forEach(b => b.onclick = () => setFilter(b.dataset.f));

// ---------- touch: tap things, drag to look around in 3D view
const ray = new THREE.Raycaster(), ptr = new Map(); let downAt = null, pinch = 0;
const canvas = $('gl');
function hitTest(x, y) {
  for (const [dx, dy] of [[0, 0], [14, 0], [-14, 0], [0, 14], [0, -14]]) {
    ray.setFromCamera(new THREE.Vector2((x + dx) / innerWidth * 2 - 1, 1 - (y + dy) / innerHeight * 2), camera);
    const all = ray.intersectObjects(world.pick.filter(m => m.visible && (m !== world.bigCube || world.cube.visible)), false);
    const h = all.find(a => a.object.userData.kind === 'target') || all[0]; // while playing, targets always win
    if (h) return h;
  }
}
canvas.addEventListener('pointerdown', e => { try { canvas.setPointerCapture(e.pointerId); } catch {} ptr.set(e.pointerId, e); downAt = ptr.size === 1 ? { x: e.clientX, y: e.clientY, t: e.timeStamp } : null; pinch = 0; });
canvas.addEventListener('pointermove', e => {
  const o = ptr.get(e.pointerId); if (!o) return;
  if (ptr.size === 1 && !tracker) { orbit.tx = THREE.MathUtils.clamp(orbit.tx - (e.clientX - o.clientX) * .005, -.95, .95); orbit.ty = THREE.MathUtils.clamp(orbit.ty + (e.clientY - o.clientY) * .005, -.7, .7); }
  ptr.set(e.pointerId, e);
  if (ptr.size === 2 && !tracker) { const [a, b] = [...ptr.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); if (pinch) orbit.zoom = THREE.MathUtils.clamp(orbit.zoom * d / pinch, .8, 2.6); pinch = d; }
});
const up = e => {
  ptr.delete(e.pointerId); pinch = 0;
  if (e.type === 'pointerup' && downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 12 && e.timeStamp - downAt.t < 600 && world?.root.visible && view !== 'scan') {
    if (view === 'landing') unlock(); const h = hitTest(e.clientX, e.clientY);
    if (h && !(view === 'landing' && ['vr', 'game'].includes(h.object.userData.kind))) world.tap(h);
  }
  downAt = null;
};
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
canvas.addEventListener('wheel', e => { if (!tracker && view === 'view3d') orbit.zoom = THREE.MathUtils.clamp(orbit.zoom * Math.exp(-e.deltaY * .001), .8, 2.6); }, { passive: true });

// ---------- photo
let shotFile, shotUrl;
$('shutter').onclick = async () => {
  frame(); // draw now so the canvas still holds its pixels when we copy it
  const w = canvas.width, h = canvas.height, u = w / innerWidth, bar = Math.round(Math.min(w, h) * .15), c = document.createElement('canvas'); c.width = w; c.height = h + bar;
  const g = c.getContext('2d'); g.drawImage(canvas, 0, 0); sfx.snap();
  const font = (s, wt = 800) => { g.font = `${wt} ${s}px Bricolage, sans-serif`; };
  if (body.dataset.filter === 'future') {
    const s = Math.min(w, h) * .105; font(s); g.textBaseline = 'top'; const x = w * .07, y = h * .06;
    [['#ff5a3c', 2 * u], ['#27e0f5', -2 * u], ['#eaffff', 0]].forEach(([col, dx], i) => { g.fillStyle = col; g.globalAlpha = i < 2 ? .6 : 1; g.fillText('WE ARE IN', x + dx, y); g.fillText('THE FUTURE', x + dx, y + s * .94); }); g.globalAlpha = 1;
    g.strokeStyle = '#ff9e3d'; g.lineWidth = 3 * u; const m = w * .035, n = 44 * u;
    [[m, m, 1, 1], [w - m, m, -1, 1], [m, h - m, 1, -1], [w - m, h - m, -1, -1]].forEach(([a, b, p, q]) => { g.beginPath(); g.moveTo(a + n * p, b); g.lineTo(a, b); g.lineTo(a, b + n * q); g.stroke(); });
  }
  g.fillStyle = '#f1e6cf'; g.fillRect(0, h, w, bar); g.textBaseline = 'middle'; const y = h + bar * .54, pad = bar * .35;
  font(bar * .5); g.fillStyle = '#d9403a'; g.fillText('XR', pad, y); const xw = g.measureText('XR ').width; g.fillStyle = '#e0951f'; g.fillText('LAB', pad + xw, y);
  font(bar * .23, 700); g.fillStyle = '#16203a'; g.textAlign = 'right'; g.fillText([stickerId, new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })].filter(Boolean).join('   '), w - pad, y);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .9)); URL.revokeObjectURL(shotUrl); shotUrl = URL.createObjectURL(blob);
  shotFile = new File([blob], 'xr-lab.jpg', { type: 'image/jpeg' }); $('shot-img').src = $('save').href = shotUrl;
  $('share').hidden = !navigator.canShare?.({ files: [shotFile] }); $('shot').showModal();
};
$('share').onclick = () => navigator.share({ files: [shotFile] }).catch(() => {});

layout();
