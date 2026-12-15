import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

const TAU = Math.PI * 2, ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const $ = id => document.getElementById(id);
let convo = null, pet, mind, dlg = {}; // convo = live voice chat session

/* ---------- Face geometry (normalised units: height 1, front +z) found from the model ---------- */
const CX = -.03, EYES = [[-.18, .703], [.121, .704]];
const sway = (x, y, z) => Math.max(ss(-.08, -.35, z) * ss(.6, .3, y), ss(.28, .5, Math.abs(x)) * ss(.5, .65, y)); // tail + gills

/* ---------- Emotions are body settings: [breathRate, breathAmp, swayMul, slump, tilt, turnAway, size, eyelid] ---------- */
const EMO = {
  happy: [2.2, .012, 1, 0, 0, 0, 1, 0], excited: [3.4, .02, 1.8, -.04, 0, 0, 1.03, 0], curious: [2, .01, 1, -.02, .16, 0, 1, 0],
  shy: [2.4, .01, .6, .1, -.08, .5, .95, 0], sad: [1.4, .01, .35, .2, 0, 0, .97, .25], sleepy: [1.1, .016, .4, .22, .05, 0, .98, .7],
  surprised: [4, .012, 1.4, -.1, 0, 0, 1.06, 0], grumpy: [1.8, .014, .5, .06, 0, .7, 1.04, .3], proud: [2, .012, 1, -.12, 0, 0, 1.04, 0],
  asleep: [.9, .02, .25, .3, .04, 0, .97, 1]
};
const BOUNCE = {happy: .5, excited: 1, curious: .3, shy: .1, sad: 0, sleepy: 0, surprised: .2, grumpy: 0, proud: .4};
const REACT = { // hop height, squash, pitch, kick (tail/gill swing), wig, squint, spin turns, stretch
  pat: {squash: .12, wig: 1.2, kick: .5, squint: 1.2}, poke: {squash: .3, kick: 1, wig: .5}, flick: {kick: 1.8, wig: 1},
  special: {spin: 1, hop: .3}, hop: {hop: .3, squash: .1}, wiggle: {wig: 2, kick: .8}, wag: {kick: 2}, nod: {pitch: .12}, stretch: {stretch: 1}
};
const ZONE = p => p.y > .62 ? 'pat' : (p.z < -.15 && p.y < .45) ? 'flick' : 'poke';

class Sp {
  constructor(k, c) { this.k = k; this.c = c; this.x = 0; this.v = 0; }
  step(dt, tg = 0) { this.v += (-this.k * (this.x - tg) - this.c * this.v) * dt; this.x += this.v * dt; return this.x; }
}

/* ---------- Pet: the body. Mouth/blink are baked morph targets; tail/gills sway in the vertex shader ---------- */
class Pet {
  constructor(gltf) {
    const PIV = .22; this.holder = new THREE.Group(); this.root = new THREE.Group(); this.tilt = new THREE.Group();
    this.holder.add(this.root); this.root.add(this.tilt); this.tilt.position.y = PIV;
    const m = this.model = gltf.scene; this.tilt.add(m);
    const box = new THREE.Box3().setFromObject(m), sz = box.getSize(new THREE.Vector3()), ct = box.getCenter(new THREE.Vector3()), sc = 1 / sz.y;
    m.scale.setScalar(sc); m.position.set(-ct.x * sc, -box.min.y * sc - PIV, -ct.z * sc);
    const meshes = this.meshes = []; m.traverse(o => o.isMesh && meshes.push(o));
    const v = new THREE.Vector3(), d = new THREE.Vector3(); let cx = 0, cz = 0, n = 0;
    this.holder.updateMatrixWorld(true);
    meshes.forEach(o => { const p = o.geometry.attributes.position; for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); cx += v.x; cz += v.z; n++; } });
    m.position.x -= cx / n; m.position.z -= cz / n; this.holder.updateMatrixWorld(true);

    const U = this.U = {uTime: {value: 0}, uAmp: {value: .05}, uK: {value: 10}, uKick: {value: new THREE.Vector2()}};
    meshes.forEach(o => {
      const g = o.geometry, p = g.attributes.position, s = o.matrixWorld.getMaxScaleOnAxis(), N = p.count;
      const inv = new THREE.Matrix3().setFromMatrix4(o.matrixWorld.clone().invert());
      const sw = new Float32Array(N), J = new Float32Array(N * 3), W = new Float32Array(N * 3), B = new Float32Array(N * 3);
      const put = (a, i, x, y) => { d.set(x, y, 0).applyMatrix3(inv); a[i * 3] = d.x; a[i * 3 + 1] = d.y; a[i * 3 + 2] = d.z; };
      for (let i = 0; i < N; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); const {x, y, z} = v;
        sw[i] = sway(x, y, z) / s;
        const front = ss(.02, .12, z), mk = front * ss(.24, .15, Math.abs(x - CX)) * ss(.625, .585, y) * ss(.46, .53, y);
        put(J, i, 0, -.045 * mk); put(W, i, .12 * (x - CX) * mk, 0); // jaw open, mouth wide/round
        let by = 0; for (const [ex, ey] of EYES) by -= (y - ey) * .92 * front * ss(.085, .055, Math.hypot(x - ex, (y - ey) * .85));
        put(B, i, 0, by); // blink
      }
      g.setAttribute('aSway', new THREE.BufferAttribute(sw, 1)); U.uK.value = s * 10;
      g.morphAttributes.position = [J, W, B].map(a => new THREE.BufferAttribute(a, 3)); g.morphTargetsRelative = true; o.updateMorphTargets();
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
    this.sq = new Sp(140, 9); this.pitch = new Sp(90, 7); this.roll = new Sp(80, 6); this.kx = new Sp(50, 3.5); this.kz = new Sp(50, 3.5);
    this.yawS = new Sp(30, 9); this.pitS = new Sp(30, 9);
    this.e = EMO.happy.slice(); this.target = EMO.happy;
    Object.assign(this, {y: 0, vy: 0, wig: 0, squint: 0, spinT: -1, spinN: 1, held: false, yawn: 0, bt: 2, blinkT: -1, jaw: 0, wide: 0, wideT: 0,
      speaking: false, attn: false, attnV: 0, lvl: 0, talkT: 0, userYaw: 0, spinVel: 0, dragging: false, releaseT: 0});
  }
  react(name) {
    const r = REACT[name]; if (!r) return;
    if (r.hop) { this.vy = Math.sqrt(18 * r.hop); this.y = Math.max(this.y, 1e-3); this.sq.v -= 2.5; }
    if (r.squash) this.sq.v += r.squash * 12;
    if (r.pitch) this.pitch.v += r.pitch * 14;
    if (r.kick) { this.kx.v += r.kick * 25 * (Math.random() < .5 ? -1 : 1); this.kz.v += r.kick * 15; }
    if (r.wig) this.wig = r.wig;
    if (r.squint) this.squint = r.squint;
    if (r.spin) { this.spinT = 0; this.spinN = r.spin; }
    if (r.stretch) { this.sq.v -= 3.5; this.pitch.v -= 2; }
  }
  update(dt, t, lk) {
    const S = this, U = S.U, k = 1 - Math.exp(-3 * dt);
    S.e.forEach((_, i) => S.e[i] += (S.target[i] - S.e[i]) * k);
    const [brR, brA, swM, slump, tilt, turn, size, lid] = S.e, aw = Math.max(0, 1 - lid * .8);
    // hop / hold physics
    if (S.held) { S.y += (.22 - S.y) * (1 - Math.exp(-10 * dt)); S.vy = 0; }
    else if (S.y > 0 || S.vy > 0) { S.vy -= 9 * dt; S.y += S.vy * dt; if (S.y <= 0) { S.sq.v += Math.min(-S.vy, 4) * 1.6; S.y = 0; S.vy = 0; } }
    // swipe-to-rotate with inertia; eases back to facing you
    if (!S.dragging) {
      S.userYaw += S.spinVel * dt; S.spinVel *= Math.exp(-2.4 * dt);
      if (Math.abs(S.spinVel) < .2 && t - S.releaseT > 2.5) S.userYaw += (Math.round(S.userYaw / TAU) * TAU - S.userYaw) * (1 - Math.exp(-1.6 * dt));
    }
    S.root.rotation.y = S.userYaw;
    // timelines
    let yawOff = 0;
    if (S.spinT >= 0) { S.spinT += dt; const u = Math.min(S.spinT / .8, 1); yawOff = u * u * (3 - 2 * u) * TAU * S.spinN; if (u >= 1) S.spinT = -1; }
    S.wig = Math.max(0, S.wig - dt * .9); S.squint = Math.max(0, S.squint - dt); S.attnV += ((S.attn ? 1 : 0) - S.attnV) * (1 - Math.exp(-6 * dt));
    // mouth: voice loudness opens the jaw; yawn is a slow open
    let jawT = 0; if (S.yawn > 0) { S.yawn -= dt; jawT = Math.sin(Math.PI * Math.min(1, 1 - S.yawn / 1.6)) * .9; }
    if (S.speaking) {
      jawT = Math.max(jawT, Math.min(1, S.lvl * 2.4)) * (.85 + .15 * Math.sin(t * 19));
      S.talkT -= dt; if (S.talkT < 0) { S.talkT = .26 + Math.random() * .12; const A = .4 + S.lvl * 2; S.pitch.v += .8 * A; S.sq.v -= .6 * A; S.kx.v += 2 * A; }
    }
    S.jaw += (jawT - S.jaw) * (1 - Math.exp(-(jawT > S.jaw ? 38 : 16) * dt)); S.wide += (S.wideT - S.wide) * (1 - Math.exp(-14 * dt));
    // blink
    S.bt -= dt; if (S.bt < 0 && lid < .9) { S.blinkT = 0; S.bt = Math.random() < .2 ? .18 : 2 + Math.random() * 4; }
    let bl = 0; if (S.blinkT >= 0) { S.blinkT += dt; const u = S.blinkT / .22; bl = u < .35 ? u / .35 : Math.max(0, 1 - (u - .35) / .65); if (u >= 1) S.blinkT = -1; }
    bl = Math.max(bl, lid, Math.min(1, S.squint) * .7);
    // look + lean springs
    const yaw = S.yawS.step(dt, lk.x * .5 * aw), pit = S.pitch.step(dt) + S.pitS.step(dt, -lk.y * .2 * aw);
    const roll = S.roll.step(dt, Math.sin(t * 20) * .14 * Math.min(S.wig, 1.5) + (S.held ? Math.sin(t * 5) * .12 : 0));
    const sq = S.sq.step(dt), br = Math.sin(t * brR) * brA;
    S.root.position.y = S.y;
    S.root.scale.set(size * (1 + sq * .5 - br * .4), size * (1 - sq + br), size * (1 + sq * .5 - br * .4));
    S.tilt.rotation.set(pit + slump + S.attnV * .07, yaw + turn + yawOff, roll + tilt, 'YXZ');
    U.uTime.value = t; U.uAmp.value = .05 * swM * (S.held ? 1.6 : 1); U.uKick.value.set(S.kx.step(dt) * .02, S.kz.step(dt) * .02);
    for (const o of S.meshes) { const mt = o.morphTargetInfluences; mt[0] = S.jaw; mt[1] = S.wide; mt[2] = bl; }
  }
}

/* ---------- Mind: needs, moods, autonomy, memory ---------- */
const tod = () => { const h = new Date().getHours(); return h >= 5 && h < 11 ? 'morning' : h < 17 && h >= 11 ? 'afternoon' : h >= 17 && h < 22 ? 'evening' : 'night'; };
const ago = ms => ms < 36e5 ? `${Math.max(1, Math.round(ms / 6e4))} minutes` : ms < 864e5 ? `${Math.round(ms / 36e5)} hours` : `${Math.round(ms / 864e5)} days`;
const line = k => { const L = dlg.lines && dlg.lines[k]; return L && L.length ? L[Math.random() * L.length | 0] : ''; };
const bubble = $('bubble'); let hideT;
function think(text, ms = 3800) {
  if (!text || convo) return; clearTimeout(hideT); bubble.textContent = text; bubble.classList.add('on');
  hideT = setTimeout(() => bubble.classList.remove('on'), ms);
}
class Mind {
  constructor(p) {
    this.pet = p; this.energy = .8; this.social = .6; this.emo = 'happy'; this.until = 0; this.asleep = false; this.chat = false;
    this.pokes = []; this.pats = []; this.next = 3; this.glance = {x: 0, y: 0}; this.glanceT = 0; this.lonelyT = 0; this.tellT = 0; this.saveT = 0;
    this.lastTouch = performance.now();
    this.m = {visits: 0, touches: 0, last: 0}; try { Object.assign(this.m, JSON.parse(localStorage.getItem('mind'))); } catch {}
    this.away = this.m.last ? Date.now() - this.m.last : 0;
    try { if (!sessionStorage.getItem('v')) { this.m.visits++; sessionStorage.setItem('v', 1); } } catch {}
    addEventListener('pagehide', () => this.save());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { this.hid = Date.now(); this.save(); }
      else if (this.hid && Date.now() - this.hid > 6e4 && !this.asleep) { this.set('excited', 6); p.react('hop'); think("You're back!"); }
    });
  }
  save() { this.m.last = Date.now(); try { localStorage.setItem('mind', JSON.stringify(this.m)); } catch {} }
  set(e, secs = 6) { this.emo = e; this.until = performance.now() + secs * 1e3; }
  greeting() {
    const a = this.away, t = tod();
    return !a ? "Hi hi! I'm so happy you're here!" : a < 3e5 ? 'Hi again!' : a > 864e5 ? "You're back! I missed you so much!" : t === 'night' ? "Shh... it's late, but I'm glad you're here." : t === 'morning' ? 'Good morning! Did you sleep well?' : 'Oh, you came back! Yay!';
  }
  context() {
    const e = this.energy;
    return {mood: this.emo, energy: e > .7 ? 'high' : e > .4 ? 'good' : e > .2 ? 'low' : 'very low', time_of_day: tod(), visits: String(this.m.visits),
      last_seen: this.away ? `the visitor was last here ${ago(this.away)} ago` : 'you just met the visitor', greeting: this.greeting()};
  }
  hello() {
    this.pet.react('hop'); this.set(this.away > 864e5 ? 'excited' : tod() === 'night' ? 'sleepy' : 'happy', 8); think(this.greeting(), 5000);
  }
  tell(t) { const n = performance.now(); if (convo && n - this.tellT > 1500) { this.tellT = n; try { convo.sendContextualUpdate(`[${t}]`); } catch {} } }
  sleep() { this.asleep = true; think('💤', 1e9); }
  wake() {
    this.asleep = false; this.energy = Math.max(this.energy, .5); this.pet.yawn = 1.6; this.pet.react('stretch');
    this.set(tod() === 'night' ? 'sleepy' : 'happy', 6); clearTimeout(hideT); bubble.classList.remove('on'); think(line('wake'));
  }
  express(e, a) { // called by the AI brain through the "express" tool
    if (this.asleep) this.wake(); if (EMO[e]) this.set(e, 30);
    const r = {hop: 'hop', spin: 'special', wiggle: 'wiggle', nod: 'nod', wag: 'wag', stretch: 'stretch'}[a]; if (r) this.pet.react(r);
  }
  touch(kind) {
    const n = performance.now(), p = this.pet; this.lastTouch = n; this.m.touches++; this.social = Math.min(1, this.social + .12);
    if (this.asleep) return this.wake();
    if (kind === 'pat') {
      p.react('pat'); this.pats = this.pats.filter(x => n - x < 8e3).concat(n); this.set(this.pats.length > 3 ? 'excited' : 'happy', 5);
      if (Math.random() < .6) think(line('pat')); this.tell('The visitor gently patted your head');
    } else if (kind === 'poke' || kind === 'flick') {
      this.pokes = this.pokes.filter(x => n - x < 6e3).concat(n);
      if (this.pokes.length >= 4) { this.set('grumpy', 9); p.react('wiggle'); think(line('annoyed')); this.tell('The visitor keeps poking you and you are getting annoyed'); }
      else { p.react(kind); this.set('surprised', 1.2); think(line(kind)); this.tell(kind === 'flick' ? 'The visitor flicked your tail' : 'The visitor poked your belly'); }
    } else if (kind === 'special') { p.react('special'); this.set('excited', 6); this.tell('The visitor double-tapped you and you did a spin-hop'); }
    else if (kind === 'hold') { this.set('surprised', 2); think(line('hold')); this.tell('The visitor picked you up'); }
    else if (kind === 'whee') { this.set('excited', 4); think(line('whee')); this.tell('The visitor spun you around fast'); }
    this.save();
  }
  act(n) {
    const p = this.pet, b = BOUNCE[this.emo] ?? .3, r = Math.random(); this.next = 2.5 + Math.random() * 3.5;
    if (this.social < .3 && n - this.lonelyT > 25e3) { this.lonelyT = n; think(line('lonely')); p.react('wiggle'); this.glance = {x: 0, y: 0}; this.glanceT = 3; return; }
    if (this.energy < .45 && r < .2) { p.yawn = 1.6; p.react('stretch'); if (r < .08) think(line('yawn')); return; }
    if (r < .3) { this.glance = {x: Math.random() * 1.6 - .8, y: Math.random() * 1.2 - .4}; this.glanceT = 1.5 + Math.random() * 2; }
    else if (r < .3 + .2 * b) p.react('hop');
    else if (r < .5 + .15 * b) p.react('wag');
    else if (r < .6 && this.emo === 'excited') p.react('special');
    else if (r < .72) think(line('idle'));
  }
  update(dt) {
    const n = performance.now(), p = this.pet, idle = (n - this.lastTouch) / 1e3, night = tod() === 'night';
    this.glanceT -= dt; if (n - this.saveT > 1e4) { this.saveT = n; this.save(); }
    if (this.asleep) { this.energy = Math.min(1, this.energy + .02 * dt); p.target = EMO.asleep; if (this.energy >= 1 && !night && idle > 30) this.wake(); return; }
    this.energy = Math.max(0, this.energy - (night ? .0025 : .0015) * dt * (this.chat ? .3 : 1));
    this.social = this.chat ? 1 : Math.max(0, this.social - .004 * dt);
    if (n > this.until) this.emo = this.energy < .2 ? 'sleepy' : this.social < .25 ? 'sad' : 'happy';
    p.target = EMO[this.emo];
    if (!this.chat && idle > 20 && (this.energy < .2 || (night && idle > 45) || idle > 150)) return this.sleep();
    if (!this.chat && !p.held && (this.next -= dt) <= 0) this.act(n);
  }
}

/* ---------- Scene ---------- */
const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.toneMapping = THREE.ACESFilmicToneMapping; document.body.prepend(renderer.domElement);
const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(35, 1, .1, 50); let dist = 3.2;
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), .04).texture;
const sun = new THREE.DirectionalLight(0xffffff, 1.6); scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x99a3b8, .7));
function rs() {
  const a = innerWidth / innerHeight; renderer.setSize(innerWidth, innerHeight); cam.aspect = a;
  cam.fov = a < .8 ? 2 * Math.atan(Math.tan(35 * Math.PI / 360) * .8 / a) * 180 / Math.PI : 35; cam.updateProjectionMatrix();
}
addEventListener('resize', rs); rs();
addEventListener('wheel', e => { dist = Math.min(5, Math.max(1.6, dist * Math.exp(e.deltaY * .001))); }, {passive: true});

/* ---------- Input: swipe = turn the pet, tap = play, hold = pick up, double-tap = spin-hop ---------- */
const look = {x: 0, y: 0, t: -1e9}, lk = {x: 0, y: 0}, ray = new THREE.Raycaster(), ndc = new THREE.Vector2(); let g = null, lastTap = 0;
const hit = e => {
  const r = renderer.domElement.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, cam); return ray.intersectObject(pet.model, true)[0];
};
renderer.domElement.addEventListener('pointerdown', e => {
  if (!pet || !e.isPrimary) return;
  const h = hit(e); g = {id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, lt: performance.now(), moved: false, held: false, zone: h ? ZONE(pet.root.worldToLocal(h.point.clone())) : null};
  if (h) g.timer = setTimeout(() => { if (g && !g.moved) { g.held = true; pet.held = true; mind.touch('hold'); } }, 450);
});
addEventListener('pointermove', e => {
  look.x = e.clientX / innerWidth * 2 - 1; look.y = -(e.clientY / innerHeight * 2 - 1); look.t = performance.now(); if (mind) mind.lastTouch = look.t;
  if (!g || e.pointerId !== g.id) return;
  const dx = e.clientX - g.lx, n = performance.now(), dtm = Math.max(8, n - g.lt) / 1e3; g.lx = e.clientX; g.lt = n;
  if (!g.moved && !g.held && Math.hypot(e.clientX - g.x, e.clientY - g.y) > 8) { g.moved = true; clearTimeout(g.timer); pet.dragging = true; if (mind.asleep) mind.wake(); }
  if (g.held) pet.kx.v += dx * 1.2;
  else if (g.moved) { pet.userYaw += dx * .011; pet.spinVel = Math.max(-14, Math.min(14, pet.spinVel * .6 + (dx * .011 / dtm) * .4)); }
});
const up = e => {
  if (!g || e.pointerId !== g.id) return; clearTimeout(g.timer);
  if (g.held) pet.held = false;
  else if (g.moved) { pet.dragging = false; pet.releaseT = clock.elapsedTime; if (Math.abs(pet.spinVel) > 9) mind.touch('whee'); }
  else if (g.zone && e.type === 'pointerup') { const n = performance.now(); mind.touch(n - lastTap < 320 ? 'special' : g.zone); lastTap = n; }
  g = null;
};
addEventListener('pointerup', up); addEventListener('pointercancel', up);

/* ---------- GitHub API: repo auto-detected on GitHub Pages; override with ?owner=&repo=&ref= ---------- */
const DEFAULT_REPO = {owner: '', repo: ''};
const qs = new URLSearchParams(location.search), host = location.hostname, seg = location.pathname.split('/')[1] || '', onPages = host.endsWith('github.io');
const GH = {owner: qs.get('owner') || DEFAULT_REPO.owner || (onPages ? host.split('.')[0] : ''),
  repo: qs.get('repo') || DEFAULT_REPO.repo || (onPages ? (seg && !seg.includes('.') ? seg : host) : ''), ref: qs.get('ref') || ''};
async function gh(path, raw) { // cached 2 min per session (unauthenticated limit: 60 requests/hour)
  if (!GH.owner || !GH.repo) throw Error('repo not detected');
  const url = `https://api.github.com/repos/${GH.owner}/${GH.repo}/contents/${path}${GH.ref ? '?ref=' + GH.ref : ''}`, key = 'gh:' + url;
  try { const c = JSON.parse(sessionStorage.getItem(key)); if (c && Date.now() - c.t < 12e4) return c.d; } catch {}
  const r = await fetch(url, {headers: {Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json'}});
  if (!r.ok) throw Error('GitHub ' + r.status); const d = await r.json();
  try { sessionStorage.setItem(key, JSON.stringify({t: Date.now(), d})); } catch {}
  return d;
}
const loadDialogue = async () => { const p = 'dialogue/axolotl.json'; try { return await gh(p, true); } catch { try { return await (await fetch(p)).json(); } catch { return {}; } } };

const bgs = $('bgs'), bgbtn = $('bgbtn');
function setBg(url) {
  document.body.style.background = url ? `url("${url}") center/cover no-repeat fixed` : '';
  try { url ? localStorage.setItem('bg', url) : localStorage.removeItem('bg'); } catch {}
  bgs.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.u === (url || '')));
}
gh('backgrounds').then(list => {
  const imgs = list.filter(f => f.type === 'file' && /\.(png|jpe?g|webp|gif|avif)$/i.test(f.name)); if (!imgs.length) return;
  [{name: 'Default', download_url: ''}, ...imgs].forEach(f => { const b = document.createElement('button'); b.textContent = f.name.replace(/\.\w+$/, ''); b.dataset.u = f.download_url; b.onclick = () => setBg(f.download_url); bgs.append(b); });
  bgbtn.style.display = '';
  try { const s = localStorage.getItem('bg'); if (s && imgs.some(f => f.download_url === s)) setBg(s); } catch {}
}).catch(e => console.warn('Backgrounds unavailable:', e.message));
bgbtn.onclick = () => bgs.classList.toggle('open');

/* ---------- Voice chat: ElevenLabs agent = the brain; it sees the mind's state and drives the body via the express tool ---------- */
let vcfg = {voices: [], characters: {}}, muted = false, restartT, lastNod = 0;
const mic = $('mic'), vp = $('vp'), vsel = $('vsel'), vspd = $('vspd'), vstb = $('vstb'), msg = $('msg');
const flash = t => { msg.textContent = t; setTimeout(() => msg.textContent = '', 3500); };
const saved = () => { try { return JSON.parse(localStorage.getItem('vc')); } catch { return null; } };
function loadVoiceUI() { const d = vcfg.characters.axolotl || {}, s = saved() || {}; vsel.value = s.voiceId || d.voiceId || ''; vspd.value = s.speed ?? 1; vstb.value = s.stability ?? .5; }
fetch('voice.json', {cache: 'no-cache'}).then(r => r.json()).then(j => { vcfg = j; vsel.innerHTML = j.voices.map(v => `<option value="${v.id}">${v.name}</option>`).join(''); loadVoiceUI(); }).catch(() => {});
function stopChat() {
  const c = convo; convo = null; if (c) Promise.resolve(c.endSession()).catch(() => {});
  if (pet) Object.assign(pet, {speaking: false, attn: false, lvl: 0, wideT: 0});
  if (mind && mind.chat) { mind.chat = false; mind.set('happy', 6); }
  mic.textContent = '🎙'; mic.classList.remove('live');
}
async function startChat() {
  const c = vcfg.characters.axolotl, s = saved();
  if (!c || !c.agentId) return flash('Voice chat is not set up (see voice.json)');
  mic.textContent = '…'; let conv; mind.chat = true; if (mind.asleep) mind.wake(); clearTimeout(hideT); bubble.classList.remove('on');
  try {
    const {Conversation} = await import('@elevenlabs/client');
    conv = await Conversation.startSession({
      agentId: c.agentId, connectionType: 'webrtc', dynamicVariables: mind.context(),
      overrides: s ? {tts: {voiceId: s.voiceId || undefined, speed: s.speed, stability: s.stability}} : undefined,
      clientTools: {express: ({emotion, action}) => { mind.express(emotion, action); return 'ok'; }},
      onConnect: () => { mic.textContent = '⏹'; mic.classList.add('live'); pet.attn = true; mind.set('curious', 20); },
      onDisconnect: () => { if (convo === conv) stopChat(); },
      onModeChange: ({mode}) => { pet.speaking = mode === 'speaking'; pet.attn = mode === 'listening'; },
      onMessage: m => { clearTimeout(hideT); bubble.textContent = ((m.role || m.source) === 'user' ? '🎙 ' : '') + m.message; bubble.classList.add('on'); hideT = setTimeout(() => bubble.classList.remove('on'), 6000); },
      onError: e => { console.error(e); flash('Voice chat error'); stopChat(); }
    });
    convo = conv; if (muted) conv.setVolume({volume: 0});
  } catch (e) { console.error(e); flash('Could not start voice chat. Is the microphone allowed?'); stopChat(); }
}
mic.onclick = () => convo ? stopChat() : startChat();
$('mute').onclick = () => { muted = !muted; $('mute').textContent = muted ? '🔇' : '🔊'; if (convo) convo.setVolume({volume: muted ? 0 : 1}); };
vp.oninput = () => {
  try { localStorage.setItem('vc', JSON.stringify({voiceId: vsel.value, speed: +vspd.value, stability: +vstb.value})); } catch {}
  if (convo) { clearTimeout(restartT); restartT = setTimeout(() => { stopChat(); startChat(); }, 900); } // apply live
};
$('vreset').onclick = () => { try { localStorage.removeItem('vc'); } catch {} loadVoiceUI(); if (convo) { stopChat(); startChat(); } };
$('vbtn').onclick = () => vp.classList.toggle('open');

/* ---------- Boot + loop ---------- */
const clock = new THREE.Clock();
msg.textContent = 'Waking up the axolotl…';
Promise.all([new GLTFLoader().loadAsync('models/axolotl.glb'), loadDialogue()]).then(([gltf, d]) => {
  dlg = d; pet = new Pet(gltf); scene.add(pet.holder); mind = new Mind(pet); msg.textContent = ''; mind.hello();
}).catch(err => { msg.textContent = 'Could not load the model (serve over http, not file://)'; console.error(err); });

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), .05), t = clock.elapsedTime, n = performance.now();
  if (pet) {
    if (convo) {
      pet.lvl = pet.speaking && convo.getOutputVolume ? convo.getOutputVolume() : 0;
      const f = pet.speaking && convo.getOutputByteFrequencyData ? convo.getOutputByteFrequencyData() : null;
      if (f && f.length > 30) { let lo = 0, hi = 0; for (let i = 1; i < 9; i++) lo += f[i]; for (let i = 9; i < 28; i++) hi += f[i]; pet.wideT = Math.max(-1, Math.min(1, (hi / 19 - lo / 8) / 90)); } else pet.wideT = 0;
      if (pet.attn && convo.getInputVolume && convo.getInputVolume() > .2 && n - lastNod > 900) { lastNod = n; pet.react('nod'); } // nods along while you talk
    }
    mind.update(dt);
    const near = n - look.t < 4000; let lx = near ? look.x : 0, ly = near ? look.y : 0;
    if (mind.glanceT > 0) { lx = mind.glance.x; ly = mind.glance.y; } if (convo) { lx *= .3; ly *= .3; }
    lk.x = lx; lk.y = ly; pet.update(dt, t, lk);
  }
  cam.position.set(0, .62, dist); cam.lookAt(0, .5, 0); sun.position.set(cam.position.x, cam.position.y + 1.5, cam.position.z);
  renderer.render(scene, cam);
});
