import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

/* ---------- Per-character config: edit this to tune / add characters ----------
   Coordinates passed to weight()/zone() are normalised: height = 1, feet at y=0,
   front faces +z. Reaction keys: hop (height), squash, pitch (+forward/-back),
   kick (secondary-motion impulse), wig (wiggle), spin (turns), bow. */
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const CHARS = {
  axolotl: {
    name: 'Axolotl', file: 'models/axolotl.glb', special: 'Spin-hop',
    pivotY: .22, float: 0, breath: [2.2, .012], look: .5, lookK: 30, swayAmp: .05, talkAmp: 1, voice: {pitch: 1.7, rate: 1.1},
    weight: (x, y, z) => Math.max(ss(-.08, -.35, z) * ss(.6, .3, y), ss(.28, .5, Math.abs(x)) * ss(.5, .65, y)), // tail + gills
    zone: p => p.y > .62 ? 'pat' : (p.z < -.15 && p.y < .45) ? 'flick' : 'poke',
    react: {
      pat: {squash: .12, wig: 1.2, kick: .5}, poke: {squash: .3, kick: 1, wig: .5}, flick: {kick: 1.8, wig: 1},
      special: {spin: 1, hop: .3}, hop: {hop: .3, squash: .1}, wiggle: {wig: 2, kick: .8}},
    idle: ['hop', 'wiggle', 'flick']
  },
  miko: {
    name: 'Miko', file: 'models/miko.glb', special: 'Bow',
    pivotY: .42, float: .02, breath: [1.3, .008], look: .4, lookK: 6, swayAmp: .035, talkAmp: .6, voice: {pitch: 1.15, rate: .92},
    weight: (x, y, z) => ss(.1, .28, Math.hypot(x, z * .8)) * ss(.82, .3, y), // hair, sleeves, hem
    zone: p => p.y > .72 ? 'pat' : ((p.y < .3 && Math.hypot(p.x, p.z) > .15) || (p.z < -.12 && p.y < .6)) ? 'flick' : 'poke',
    react: {
      pat: {pitch: -.2, squash: .05, kick: .3}, poke: {pitch: -.5, kick: .9, squash: .1}, flick: {kick: 1.2},
      special: {bow: 1}, hop: {hop: .07, squash: .05}, wiggle: {wig: .8, kick: .6}},
    idle: ['flick', 'flick', 'wiggle']
  }
};

/* ---------- Damped spring ---------- */
class Sp {
  constructor(k, c) { this.k = k; this.c = c; this.x = 0; this.v = 0; }
  step(dt, tg = 0) { this.v += (-this.k * (this.x - tg) - this.c * this.v) * dt; this.x += this.v * dt; return this.x; }
}

/* ---------- Character: normalises the model, bakes sway weights, runs animation layers ---------- */
class Character {
  constructor(cfg, gltf) {
    this.cfg = cfg;
    this.holder = new THREE.Group(); this.root = new THREE.Group(); this.tilt = new THREE.Group();
    this.holder.add(this.root); this.root.add(this.tilt);
    this.tilt.position.y = cfg.pivotY;
    const m = this.model = gltf.scene; this.tilt.add(m);

    // normalise: height 1, feet on y=0, centred on the vertex centroid
    const box = new THREE.Box3().setFromObject(m), sz = box.getSize(new THREE.Vector3()), ct = box.getCenter(new THREE.Vector3());
    const sc = 1 / sz.y;
    m.scale.setScalar(sc); m.position.set(-ct.x * sc, -box.min.y * sc - cfg.pivotY, -ct.z * sc);
    const meshes = []; m.traverse(o => o.isMesh && meshes.push(o));
    const v = new THREE.Vector3(); let cx = 0, cz = 0, n = 0;
    this.holder.updateMatrixWorld(true);
    meshes.forEach(o => { const p = o.geometry.attributes.position; for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); cx += v.x; cz += v.z; n++; } });
    m.position.x -= cx / n; m.position.z -= cz / n;
    this.holder.updateMatrixWorld(true);

    // per-vertex sway weight + vertex-shader secondary motion
    const U = this.U = {uTime: {value: 0}, uAmp: {value: cfg.swayAmp}, uK: {value: 10}, uKick: {value: new THREE.Vector2()}};
    meshes.forEach(o => {
      const g = o.geometry, p = g.attributes.position, s = o.matrixWorld.getMaxScaleOnAxis(), w = new Float32Array(p.count);
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); w[i] = cfg.weight(v.x, v.y, v.z) / s; }
      g.setAttribute('aSway', new THREE.BufferAttribute(w, 1)); U.uK.value = s * 10;
      [].concat(o.material).forEach(mat => {
        mat.onBeforeCompile = sh => {
          Object.assign(sh.uniforms, U);
          sh.vertexShader = sh.vertexShader
            .replace('#include <common>', '#include <common>\nattribute float aSway;\nuniform float uTime,uAmp,uK;\nuniform vec2 uKick;')
            .replace('#include <begin_vertex>', `#include <begin_vertex>
              float ph = uTime*2.3 + (position.y+position.z)*uK;
              transformed.x += aSway*(sin(ph)*uAmp + uKick.x);
              transformed.z += aSway*(cos(ph*.8)*uAmp*.6 + uKick.y);`);
        };
        mat.customProgramCacheKey = () => 'sway';
      });
    });

    // animation state
    this.sq = new Sp(140, 9); this.pitch = new Sp(90, 7); this.roll = new Sp(80, 6);
    this.kx = new Sp(50, 3.5); this.kz = new Sp(50, 3.5); this.yawS = new Sp(cfg.lookK, 1.6 * Math.sqrt(cfg.lookK)); this.pitchL = new Sp(cfg.lookK, 1.6 * Math.sqrt(cfg.lookK));
    Object.assign(this, {y: 0, vy: 0, wig: 0, spinT: -1, spinN: 1, bowT: -1, held: false, sleep: false, sl: 0, idle: 0, varT: 6, talking: false, talkT: 0, dlg: null, onSay: null});
  }
  wake() { if (this.sleep && this.onSay) this.onSay('wake'); this.sleep = false; this.idle = 0; }
  react(name, auto) {
    const r = this.cfg.react[name]; if (!r) return;
    if (!auto) this.wake();
    if (this.onSay) this.onSay(name, auto);
    if (r.hop) { this.vy = Math.sqrt(2 * 9 * r.hop); this.y = Math.max(this.y, 1e-3); this.sq.v -= 2.5; }
    if (r.squash) this.sq.v += r.squash * 12;
    if (r.pitch) this.pitch.v += r.pitch * 14;
    if (r.kick) { this.kx.v += r.kick * 25 * (Math.random() < .5 ? -1 : 1); this.kz.v += r.kick * 15; }
    if (r.wig) this.wig = r.wig;
    if (r.spin) { this.spinT = 0; this.spinN = r.spin; }
    if (r.bow) this.bowT = 0;
  }
  update(dt, t, lk) {
    const S = this, c = S.cfg, U = S.U;
    S.sl += ((S.sleep ? 1 : 0) - S.sl) * (1 - Math.exp(-2 * dt));
    // hop / hold physics
    if (S.held) { S.y += (.22 - S.y) * (1 - Math.exp(-10 * dt)); S.vy = 0; }
    else if (S.y > 0 || S.vy > 0) { S.vy -= 9 * dt; S.y += S.vy * dt; if (S.y <= 0) { S.sq.v += Math.min(-S.vy, 4) * 1.6; S.y = 0; S.vy = 0; } }
    // idle variants, then sleep
    if (!S.sleep && !S.held) {
      S.idle += dt; S.varT -= dt;
      if (S.varT < 0) { S.varT = 6 + Math.random() * 4; if (S.idle > 5) S.react(c.idle[Math.random() * c.idle.length | 0], true); }
      if (S.idle > 30) S.sleep = true;
    }
    // timelines
    let yawOff = 0, bow = 0;
    if (S.spinT >= 0) { S.spinT += dt; const u = Math.min(S.spinT / .8, 1); yawOff = u * u * (3 - 2 * u) * Math.PI * 2 * S.spinN; if (u >= 1) S.spinT = -1; }
    if (S.bowT >= 0) { S.bowT += dt; const u = S.bowT / 2.2; bow = Math.sin(Math.PI * Math.min(u, 1)) * .55; if (u >= 1) S.bowT = -1; }
    S.wig = Math.max(0, S.wig - dt * .9);
    if (S.talking) { S.talkT -= dt; if (S.talkT < 0) { S.talkT = .24 + Math.random() * .12; S.pitch.v += 1.2 * c.talkAmp; S.sq.v -= .9 * c.talkAmp; S.kx.v += 3 * c.talkAmp; } }
    // springs: look-at, lean, squash, kicks
    const aw = 1 - S.sl;
    const yaw = S.yawS.step(dt, lk.x * aw * c.look);
    const pit = S.pitch.step(dt, bow + .22 * S.sl) + S.pitchL.step(dt, -lk.y * aw * c.look * .4);
    const roll = S.roll.step(dt, Math.sin(t * 20) * .14 * Math.min(S.wig, 1.5) + (S.held ? Math.sin(t * 5) * .12 : 0));
    const sq = S.sq.step(dt) + .05 * S.sl, kx = S.kx.step(dt), kz = S.kz.step(dt);
    const br = Math.sin(t * c.breath[0] * (1 - .55 * S.sl)) * c.breath[1] * (1 + S.sl);
    // apply
    S.root.position.y = S.y + c.float * (.5 + .5 * Math.sin(t * 1.7)) * aw;
    S.root.scale.set(1 + sq * .5 - br * .4, 1 - sq + br, 1 + sq * .5 - br * .4);
    S.tilt.rotation.set(pit, yaw + yawOff, roll, 'YXZ');
    U.uTime.value = t; U.uAmp.value = c.swayAmp * (1 - .7 * S.sl) * (S.held ? 1.6 : 1); U.uKick.value.set(kx * .02, kz * .02);
  }
}

/* ---------- Scene ---------- */
const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(35, 1, .1, 50);
cam.position.set(0, .65, 3.2);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), .04).texture;
scene.environmentIntensity = 1;
const sun = new THREE.DirectionalLight(0xffffff, 1.6); scene.add(sun); // follows the camera, so no side is ever dark
scene.add(new THREE.HemisphereLight(0xffffff, 0x99a3b8, .7));
function rs() {
  const a = innerWidth / innerHeight; renderer.setSize(innerWidth, innerHeight); cam.aspect = a;
  cam.fov = a < .8 ? 2 * Math.atan(Math.tan(35 * Math.PI / 360) * .8 / a) * 180 / Math.PI : 35; cam.updateProjectionMatrix();
}
addEventListener('resize', rs); rs();

/* ---------- Input (my pointerdown is registered BEFORE OrbitControls so it can claim character gestures) ---------- */
const look = {x: 0, y: 0, t: -1e9}, lk = {x: 0, y: 0};
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
let cur, g = null, lastTap = 0, bgTap = 0;
const hit = e => {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, cam); return cur && ray.intersectObject(cur.model, true)[0];
};
renderer.domElement.addEventListener('pointerdown', e => {
  if (!cur || !e.isPrimary) return;
  const h = hit(e);
  if (!h) { const n = performance.now(); if (n - bgTap < 300) controls.reset(); bgTap = n; return; } // double-tap background = reset camera
  e.stopImmediatePropagation(); cur.wake();
  g = {id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, zone: cur.cfg.zone(cur.root.worldToLocal(h.point.clone())), stroke: false, held: false, pet: 0};
  g.timer = setTimeout(() => { if (g && !g.stroke) { g.held = true; cur.held = true; } }, 450); // long-press = lift
});
addEventListener('pointermove', e => {
  look.x = e.clientX / innerWidth * 2 - 1; look.y = -(e.clientY / innerHeight * 2 - 1); look.t = performance.now();
  if (!g || e.pointerId !== g.id) return;
  const dx = e.clientX - g.lx; g.lx = e.clientX;
  if (!g.stroke && !g.held && Math.hypot(e.clientX - g.x, e.clientY - g.y) > 10) { g.stroke = true; clearTimeout(g.timer); }
  if (g.stroke || g.held) cur.kx.v += dx * 1.2;
  if (g.stroke && performance.now() - g.pet > 900) { g.pet = performance.now(); cur.react('pat'); } // stroking = petting
});
const up = e => {
  if (!g || e.pointerId !== g.id) return;
  clearTimeout(g.timer);
  if (g.held) cur.held = false; // release = drop with squash
  else if (!g.stroke && e.type === 'pointerup') { const n = performance.now(); cur.react(n - lastTap < 320 ? 'special' : g.zone); lastTap = n; }
  g = null;
};
addEventListener('pointerup', up); addEventListener('pointercancel', up);

const controls = new OrbitControls(cam, renderer.domElement);
controls.target.set(0, .5, 0); controls.enablePan = false; controls.enableDamping = true;
controls.minDistance = 1.3; controls.maxDistance = 5; controls.maxPolarAngle = 1.55; controls.update(); controls.saveState();

/* ---------- GitHub API: repo is auto-detected on GitHub Pages; override with ?owner=&repo=&ref= for local testing ---------- */
const DEFAULT_REPO = {owner: '', repo: ''}; // optional: set if you use a custom domain
const qs = new URLSearchParams(location.search), host = location.hostname, seg = location.pathname.split('/')[1] || '', onPages = host.endsWith('github.io');
const GH = {
  owner: qs.get('owner') || DEFAULT_REPO.owner || (onPages ? host.split('.')[0] : ''),
  repo: qs.get('repo') || DEFAULT_REPO.repo || (onPages ? (seg && !seg.includes('.') ? seg : host) : ''),
  ref: qs.get('ref') || ''
};
async function gh(path, raw) { // GitHub Contents API, cached 2 min per session (unauthenticated limit: 60 requests/hour)
  if (!GH.owner || !GH.repo) throw Error('repo not detected');
  const url = `https://api.github.com/repos/${GH.owner}/${GH.repo}/contents/${path}${GH.ref ? '?ref=' + GH.ref : ''}`, key = 'gh:' + url;
  try { const c = JSON.parse(sessionStorage.getItem(key)); if (c && Date.now() - c.t < 12e4) return c.d; } catch {}
  const r = await fetch(url, {headers: {Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json'}});
  if (!r.ok) throw Error('GitHub ' + r.status);
  const d = await r.json();
  try { sessionStorage.setItem(key, JSON.stringify({t: Date.now(), d})); } catch {}
  return d;
}
async function loadDialogue(k) { // dialogue/<character>.json from your repo; falls back to the bundled copy
  const p = `dialogue/${k}.json`;
  try { return await gh(p, true); } catch { try { return await (await fetch(p)).json(); } catch { return {}; } }
}

/* ---------- Talking: browser text-to-speech + speech bubble; body nods while speaking ---------- */
const bubble = document.getElementById('bubble'), mute = document.getElementById('mute');
let muted = false, hideT, sayId = 0;
function say(text, silent) {
  if (!text || !cur) return;
  const ch = cur, id = ++sayId; clearTimeout(hideT);
  bubble.textContent = text; bubble.classList.add('on');
  const done = () => { if (id !== sayId) return; ch.talking = false; hideT = setTimeout(() => bubble.classList.remove('on'), 1800); };
  if (silent || muted || !('speechSynthesis' in window)) { ch.talking = true; setTimeout(done, 900 + text.length * 55); return; }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text), v = {...ch.cfg.voice, ...(ch.dlg && ch.dlg.voice)};
  u.pitch = v.pitch ?? 1; u.rate = v.rate ?? 1; if (v.lang) u.lang = v.lang;
  const vo = v.name && speechSynthesis.getVoices().find(x => x.name.includes(v.name)); if (vo) u.voice = vo;
  u.onstart = () => { if (id === sayId) ch.talking = true; }; u.onend = u.onerror = done;
  speechSynthesis.speak(u);
}
const line = name => { const L = cur && cur.dlg && cur.dlg.lines && cur.dlg.lines[name]; return L && L.length ? L[Math.random() * L.length | 0] : ''; };
mute.onclick = () => { muted = !muted; mute.textContent = muted ? '🔇' : '🔊'; if (muted && 'speechSynthesis' in window) speechSynthesis.cancel(); };

/* ---------- Backgrounds: images in the repo's /backgrounds folder ---------- */
const bgs = document.getElementById('bgs'), bgbtn = document.getElementById('bgbtn');
function setBg(url) {
  document.body.style.background = url ? `url("${url}") center/cover no-repeat fixed` : '';
  try { url ? localStorage.setItem('bg', url) : localStorage.removeItem('bg'); } catch {}
  bgs.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.u === (url || '')));
}
gh('backgrounds').then(list => {
  const imgs = list.filter(f => f.type === 'file' && /\.(png|jpe?g|webp|gif|avif)$/i.test(f.name));
  if (!imgs.length) return;
  [{name: 'Default', download_url: ''}, ...imgs].forEach(f => {
    const b = document.createElement('button'); b.textContent = f.name.replace(/\.\w+$/, ''); b.dataset.u = f.download_url; b.onclick = () => setBg(f.download_url); bgs.append(b);
  });
  bgbtn.style.display = '';
  try { const s = localStorage.getItem('bg'); if (s && imgs.some(f => f.download_url === s)) setBg(s); } catch {}
}).catch(e => console.warn('Backgrounds unavailable:', e.message));
bgbtn.onclick = () => bgs.classList.toggle('open');

/* ---------- Characters + UI ---------- */
const loader = new GLTFLoader(), chars = {}, msg = document.getElementById('msg'), bar = document.getElementById('chars');
async function select(k, first) {
  try {
    if (!chars[k]) {
      msg.textContent = `Loading ${CHARS[k].name}…`;
      const ch = chars[k] = new Character(CHARS[k], await loader.loadAsync(CHARS[k].file)); scene.add(ch.holder); msg.textContent = '';
      ch.onSay = (name, auto) => { if (ch !== cur) return; if (auto) { if (Math.random() < .5) say(line('idle')); } else say(line(name)); };
      ch.dlgP = loadDialogue(k).then(d => ch.dlg = d);
    }
  } catch (err) { msg.textContent = 'Could not load model (serve over http, not file://)'; console.error(err); return; }
  sayId++; if ('speechSynthesis' in window) speechSynthesis.cancel(); bubble.classList.remove('on');
  for (const o in chars) { chars[o].holder.visible = o === k; chars[o].talking = false; }
  cur = chars[k]; cur.wake();
  bar.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.k === k));
  document.querySelector('[data-e=special]').textContent = '✨ ' + cur.cfg.special;
  const c = cur; c.dlgP.then(() => { if (c === cur) say(line('greet'), first); }); // first load is silent (browsers block speech before a tap)
}
Object.entries(CHARS).forEach(([k, c]) => { const b = document.createElement('button'); b.textContent = c.name; b.dataset.k = k; b.onclick = () => select(k); bar.append(b); });
document.querySelectorAll('[data-e]').forEach(b => b.onclick = () => {
  if (!cur) return; const e = b.dataset.e;
  if (e === 'talk') { cur.wake(); say(line('talk')); }
  else if (e === 'sleep') cur.sleep ? cur.wake() : (cur.sleep = true);
  else cur.react(e);
});
select(Object.keys(CHARS)[0], true);

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), .05), t = clock.elapsedTime, a = performance.now() - look.t < 3000 ? 1 : 0;
  lk.x = look.x * a; lk.y = look.y * a;
  if (cur) cur.update(dt, t, lk);
  sun.position.set(cam.position.x, cam.position.y + 1.5, cam.position.z);
  controls.update(); renderer.render(scene, cam);
});
