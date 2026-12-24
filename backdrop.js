// Full-screen backdrop: the camera picture (or a plain wall in 3D view) with the live filters.
import * as THREE from 'three';

export const FILTERS = ['real', 'paper', 'future'];

const frag = /* glsl */`
precision highp float;
uniform sampler2D map; uniform float hasVideo, time, wipe, night; uniform vec2 cover, res; uniform int now, prev;
varying vec2 vUv;
float hash(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
vec3 wall(vec2 uv){
  vec2 p = (uv-.5)*vec2(res.x/res.y, 1.);
  vec3 c = mix(vec3(.186,.226,.306), vec3(.115,.15,.225), smoothstep(.35,1.05,length(p-vec2(-.12,.2))));
  return c;
}
vec3 cam(vec2 uv){ return hasVideo > .5 ? texture2D(map, (uv-.5)*cover+.5).rgb : wall(uv); }
float lum(vec3 c){ return dot(c, vec3(.299,.587,.114)); }
float soft(vec2 uv, float r){ // blurred brightness, 9 taps
  vec2 e = r/res; float s = lum(cam(uv))*2.;
  s += lum(cam(uv+e*vec2(1,0)))+lum(cam(uv-e*vec2(1,0)))+lum(cam(uv+e*vec2(0,1)))+lum(cam(uv-e*vec2(0,1)));
  s += lum(cam(uv+e*.7))+lum(cam(uv-e*.7))+lum(cam(uv+e*vec2(.7,-.7)))+lum(cam(uv+e*vec2(-.7,.7)));
  return s/10.;
}
float level(vec2 uv){ return clamp(floor(soft(uv, res.y*.006)*6.2 + (noise(uv*res/res.y*26.)-.5)*.35), 0., 5.); }
vec3 sheet(float l){
  if(l<.5) return vec3(.082,.133,.235); if(l<1.5) return vec3(.09,.235,.36); if(l<2.5) return vec3(.13,.42,.49);
  if(l<3.5) return vec3(.42,.64,.58); if(l<4.5) return vec3(.94,.70,.32); return vec3(.95,.89,.78);
}
vec3 paper(vec2 uv){ // the room, recut from the poster's own paper colours
  float px = res.y/800.; float a = level(uv);
  float up = max(level(uv+vec2(-5.,6.)*px/res), level(uv+vec2(-2.5,3.)*px/res));
  vec3 c = sheet(a); c *= up > a+.5 ? .66 : 1.;
  float dn = level(uv+vec2(1.5,-1.5)*px/res); c += dn < a-.5 ? .06 : 0.;
  return c*(.95+.1*noise(uv*res/px*vec2(.09,.5)));
}
vec3 future(vec2 uv){ // seen through the headset
  float px = res.y/800.; vec2 d = uv-.5; float r2 = dot(d,d);
  vec2 s = d*(.0035+.02*r2);
  vec3 c = vec3(cam(uv+s).r, cam(uv).g, cam(uv-s).b); float l = lum(c);
  vec3 g = mix(vec3(.02,.05,.13), vec3(.10,.55,.68), smoothstep(.0,.75,l)); g = mix(g, vec3(.93,.98,.92), smoothstep(.62,1.,l)); g = mix(g, c, .22);
  vec2 e = 1.6*px/res;
  float ex = lum(cam(uv+vec2(e.x,0)))-lum(cam(uv-vec2(e.x,0))), ey = lum(cam(uv+vec2(0,e.y)))-lum(cam(uv-vec2(0,e.y)));
  g += vec3(1.,.62,.24)*smoothstep(.10,.38,length(vec2(ex,ey)))*.85;
  float sweep = fract(time*.16); float y = uv.y - (1.15-sweep*1.3);
  g += vec3(.25,.85,.9)*exp(-abs(y)*70.)*.35 + vec3(.1,.4,.45)*smoothstep(.16,0.,y)*step(0.,y)*.28;
  if(hasVideo < .5){ vec2 q = abs(fract(uv*res/(px*44.))-.5); g += vec3(.1,.45,.52)*smoothstep(.47,.5,max(q.x,q.y))*.55; }
  g *= .93+.07*sin(uv.y*res.y/px*1.9);
  return g*(1.-1.25*r2);
}
vec3 look(int m, vec2 uv){ vec3 c = vec3(0.); if(m==1) c = paper(uv); else if(m==2) c = future(uv); else { c = cam(uv); if(hasVideo<.5) c *= .985+.03*noise(uv*res*vec2(.07,.4)); } return c; }
void main(){
  vec2 p = (vUv-.5)*vec2(res.x/res.y,1.); float a = atan(p.y,p.x);
  float edge = wipe*1.35 - .1 + .03*sin(a*5.+time*2.) + .018*sin(a*11.-time*3.); float d = length(p) - edge; // torn-paper wipe
  vec3 c = wipe >= 1. ? look(now, vUv) : (d < 0. ? look(now, vUv) : look(prev, vUv)*(1.-.45*smoothstep(.06,0.,d)));
  if(wipe < 1. && d < 0. && d > -.012) c = vec3(.95,.89,.78);
  c *= mix(vec3(1.), vec3(.42,.5,.72), night);
  gl_FragColor = vec4(c, 1.);
}`;

export class Backdrop {
  constructor() {
    this.u = { map: { value: null }, hasVideo: { value: 0 }, time: { value: 0 }, wipe: { value: 1 }, night: { value: 0 }, cover: { value: new THREE.Vector2(1, 1) }, res: { value: new THREE.Vector2(1, 1) }, now: { value: 0 }, prev: { value: 0 } };
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.u, depthTest: false, depthWrite: false, toneMapped: false, fragmentShader: frag,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = position.xy*.5+.5; gl_Position = vec4(position.xy, 1., 1.); }' }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = -100;
  }
  setVideo(video) {
    this.live?.dispose(); this.stills?.forEach(t => t.dispose()); this.stills = new Map(); this.live = this.held = null; this.video = video;
    if (!video) { this.u.hasVideo.value = 0; this.u.map.value = null; return; }
    const t = new THREE.VideoTexture(video); t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter;
    this.live = this.u.map.value = t; this.u.hasVideo.value = 1;
  }
  // show the exact frame that was tracked (null = plain live video)
  hold(canvas) {
    if (!this.video) return; this.held = canvas; if (!canvas) { this.u.map.value = this.live; return; }
    let t = this.stills.get(canvas); if (!t) { t = new THREE.CanvasTexture(canvas); t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter; this.stills.set(canvas, t); }
    t.needsUpdate = true; this.u.map.value = t;
  }
  setFilter(name) { const i = FILTERS.indexOf(name); if (i === this.u.now.value) return; this.u.prev.value = this.u.now.value; this.u.now.value = i; this.u.wipe.value = 0; }
  update(dt, t, w, h, night) {
    const u = this.u; u.time.value = t % 1000; u.res.value.set(w, h); u.night.value = night * .85; u.wipe.value = Math.min(1, u.wipe.value + dt / .8);
    if (this.video?.videoWidth) { const v = this.video.videoWidth / this.video.videoHeight, c = w / h; u.cover.value.set(v > c ? c / v : 1, v > c ? 1 : v / c); }
  }
}
