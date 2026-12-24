// Image tracking. Turns MindAR's marker matrix into a camera pose around a fixed poster.
import * as THREE from 'three';

export function preloadTracker() {
  return Promise.all([import('./vendor/mindar-image.prod.js'), fetch('targets.mind').then(r => { if (!r.ok) throw new Error('targets.mind ' + r.status); return r.arrayBuffer(); })]);
}

export async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) { const e = new Error('no camera api'); e.name = window.isSecureContext ? 'NoCameraApi' : 'Insecure'; throw e; }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.setAttribute('muted', ''); v.srcObject = stream;
  // kept in the page (iOS pauses detached video) but out of sight; the picture is drawn by WebGL
  v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:.01;pointer-events:none;z-index:-1'; v.setAttribute('aria-hidden', 'true');
  document.body.appendChild(v);
  await new Promise((ok, no) => { v.onloadedmetadata = ok; v.onerror = no; setTimeout(() => no(Object.assign(new Error('camera timeout'), { name: 'NotReadableError' })), 12000); });
  await v.play(); v.width = v.videoWidth; v.height = v.videoHeight;
  return v;
}
export function closeCamera(v) { v?.srcObject?.getTracks().forEach(t => t.stop()); v?.remove(); }

export class Tracker {
  constructor(video, [{ Controller }, buf]) {
    this.video = video; this.visible = false; this.pos = new THREE.Vector3(0, 0, 1.4); this.quat = new THREE.Quaternion(); this.fresh = false;
    this.onFound = this.onLost = () => {};
    this.c = new Controller({ inputWidth: video.videoWidth, inputHeight: video.videoHeight, maxTrack: 1, warmupTolerance: 3, missTolerance: 8, filterMinCF: .001, filterBeta: 600, onUpdate: d => this._update(d) });
    const [mw, mh] = this.c.addImageTargetsFromBuffer(buf).dimensions[0];
    this.mw = mw; this.post = new THREE.Matrix4().makeTranslation(mw / 2, mh / 2, 0).scale(new THREE.Vector3(mw, mw, mw));
    this.c.dummyRun(video); this.c.processVideo(video);
  }
  _update(d) {
    if (d.type !== 'updateMatrix') return;
    if (!d.worldMatrix) { if (this.visible) { this.visible = false; this.onLost(); } return; }
    const m = new THREE.Matrix4().fromArray(d.worldMatrix).multiply(this.post);
    // camera-from-poster, rescaled so the poster is 1 unit wide, then inverted: poster-from-camera
    m.premultiply(new THREE.Matrix4().makeScale(1 / this.mw, 1 / this.mw, 1 / this.mw)).invert();
    m.decompose(this.pos, this.quat, new THREE.Vector3());
    if (!this.visible) { this.visible = true; this.fresh = true; this.onFound(); }
  }
  // match the 3D lens to the camera picture, which is cropped to cover the screen
  fit(camera, w, h) {
    const v = this.video; v.width = v.videoWidth; v.height = v.videoHeight;
    const proj5 = this.c.getProjectionMatrix()[5], turned = v.videoWidth === this.c.inputHeight && v.videoWidth !== this.c.inputWidth;
    const vw = v.videoWidth, vh = v.videoHeight, scale = Math.max(w / vw, h / vh);
    const focal = proj5 * this.c.inputHeight / 2 * (turned ? 1 : vh / this.c.inputHeight); // in video pixels
    camera.fov = 2 * Math.atan(h / 2 / (focal * scale)) * 180 / Math.PI; camera.aspect = w / h; camera.near = .02; camera.far = 40; camera.updateProjectionMatrix();
  }
  stop() { this.c.dispose(); this.visible = false; }
}
