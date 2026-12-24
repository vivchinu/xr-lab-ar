// Small synthesised paper-and-toy sounds. No audio files.
let ctx, out, on = true;
export function unlock() { if (!ctx) { const A = window.AudioContext || window.webkitAudioContext; if (!A) return; ctx = new A(); out = ctx.createGain(); out.gain.value = on ? .5 : 0; out.connect(ctx.destination); } if (ctx.state === 'suspended') ctx.resume(); }
export function setOn(v) { on = v; if (out) out.gain.setTargetAtTime(v ? .5 : 0, ctx.currentTime, .02); }
function tone(f, at = 0, len = .18, type = 'triangle', vol = .4, to = f) {
  if (!ctx) return; const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain(); o.type = type;
  o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(to, t + len); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + .008); g.gain.exponentialRampToValueAtTime(.001, t + len);
  o.connect(g).connect(out); o.start(t); o.stop(t + len + .02);
}
function rustle(at = 0, len = .22, f = 2600, vol = .3) {
  if (!ctx) return; const t = ctx.currentTime + at, n = Math.floor(ctx.sampleRate * len), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 2 * (Math.random() < .35 ? 1 : .3);
  const s = ctx.createBufferSource(), q = ctx.createBiquadFilter(), g = ctx.createGain(); s.buffer = b; q.type = 'bandpass'; q.frequency.value = f; q.Q.value = .8; g.gain.value = vol; s.connect(q).connect(g).connect(out); s.start(t);
}
const N = [392, 440, 523.25, 587.33, 659.25, 783.99, 880, 1046.5];
const letterNote = { X: 0, R: 2, L: 4, A: 5, B: 7 };
export const sfx = {
  unfold() { for (let i = 0; i < 6; i++) rustle(i * .13, .24, 1500 + i * 350, .3); [0, 2, 4, 7].forEach((n, i) => tone(N[n], .75 + i * .09, .3, 'triangle', .25)); },
  letter(l) { rustle(0, .15); tone(N[letterNote[l] ?? 0], 0, .4, 'triangle', .45); },
  pop(n = 1) { tone(320, 0, .12, 'sine', .5, 900); if (n > 1) tone(N[7], .07, .22, 'triangle', .3); },
  pad() { [523, 659, 784, 1047].forEach((f, i) => tone(f, i * .07, .1, 'square', .1)); },
  cube(up) { up ? [0, 2, 4, 5].forEach((n, i) => tone(N[n], i * .06, .2, 'square', .12)) : tone(600, 0, .25, 'sine', .3, 200); },
  visor() { tone(110, 0, .8, 'sawtooth', .16, 880); tone(N[7], .55, .5, 'sine', .25); },
  sun(night) { night ? tone(659, 0, .6, 'sine', .3, 220) : tone(262, 0, .6, 'sine', .3, 784); },
  finale() { [0, 2, 4, 5, 7].forEach((n, i) => tone(N[n], i * .12, .5, 'triangle', .35)); tone(N[7] * 1.5, .7, .8, 'triangle', .3); },
  snap() { rustle(0, .06, 5000, .6); rustle(.09, .08, 3000, .5); },
  swap() { rustle(0, .3, 2200, .4); },
};
