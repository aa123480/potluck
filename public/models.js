// Everything on the map is built from coloured boxes. This file holds the shapes; island.js places and moves them.
import { BufferAttribute, BufferGeometry, Color, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial } from './three.js';

const solid = new MeshLambertMaterial({ vertexColors: true });
const glowing = new MeshBasicMaterial({ vertexColors: true });
const FACES = [ // normal, then four corners
  [[1, 0, 0], [1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], [[-1, 0, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
  [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], [[0, -1, 0], [0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  [[0, 0, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], [[0, 0, -1], [1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
];
/** Collects boxes and merges them into one mesh. x and z are the centre, y is the bottom. */
export function blocks() {
  const pos = [], nor = [], col = [], idx = [];
  const color = new Color();
  const self = {
    box(x, y, z, w, h, d, c) {
      color.set(c);
      for (const [n, ...corners] of FACES) {
        const i = pos.length / 3;
        for (const [a, b, e] of corners) { pos.push(x + (a - 0.5) * w, y + b * h, z + (e - 0.5) * d); nor.push(...n); col.push(color.r, color.g, color.b); }
        idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
      }
      return self;
    },
    geometry() {
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
      g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
      g.setIndex(idx);
      return g;
    },
    mesh(glow = false) { return meshOf(self.geometry(), glow); },
  };
  return self;
}
function meshOf(geometry, glow = false) {
  const m = new Mesh(geometry, glow ? glowing : solid);
  m.castShadow = !glow;
  m.receiveShadow = !glow;
  return m;
}
const cache = new Map();
/** The same shape is built once and shared. */
function shared(key, build, glow) {
  if (!cache.has(key)) { const b = blocks(); build(b); cache.set(key, b.geometry()); }
  return meshOf(cache.get(key), glow);
}
const mix = (a, b, t) => `#${new Color(a).lerp(new Color(b), Math.min(1, Math.max(0, t))).getHexString()}`;
export const noise = (x, y) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5; return n - Math.floor(n); };
const group = (...children) => { const g = new Group(); g.add(...children); return g; };

// ---------- the AIs ----------
const CLAWD = ['..XXXXXXXXXXXX..', '..XXXXXXXXXXXX..', '..XXoXXXXXXoXX..', '..XXoXXXXXXoXX..', 'XXXXXXXXXXXXXXXX', 'XXXXXXXXXXXXXXXX', '..XXXXXXXXXXXX..', '..XXXXXXXXXXXX..', '...X.X....X.X...', '...X.X....X.X...'];
const CODEX = [
  '.....XXXX.........', '....XXXXXXXXX.....', '...XXXXXXXXXXXX...', '..XXXXXXXXXXXXXX..', '.XXXXXXXXXXXXXXX..', 'XXXXooXXXXXXXXXX..', 'XXXXXooXXXXXXXXX..', 'XXXXXXooXXXXXXXXX.',
  '.XXXXXooXXXXXXXXXX', '..XXXooXXXXXXXXXXX', '..XXooXXX____XXXXX', '..XXXXXXXXXXXXXXX.', '..XXXXXXXXXXXXXXX.', '...XXXXXXXXXXXXX..', '....XXXXXXXXXXX...', '.....XX..XXXXX....',
];
const GEMINI = [1, 1, 1, 2, 2, 3, 4, 5, 7, 10, 10, 7, 5, 4, 3, 2, 2, 1, 1, 1]; // half width of each row
const COPILOT = [
  '.........GGGG.........', '......GGGGGGGGGG......', '.....GGGGGGGGGGGG.....', '....GLLLLGGGGLLLLG....', '...GLLLLLLGGLLLLLLG...', '...GLLLLLLGGLLLLLLG...', '...GLLLLLGGGGLLLLLG...', '...GGLLLGGFFGGLLLGG...',
  '.SSGGGGGFFFFFFGGGGGSS.', 'SSSSFFFFFFFFFFFFFFSSSS', 'SSSSFFFFFFFFFFFFFFSSSS', 'SSSSFFFFEEFFEEFFFFSSSS', 'SSSSFFFFEEFFEEFFFFSSSS', 'SSSSFFFFFFFFFFFFFFSSSS', '.SSSFFFFFFFFFFFFFFSSS.', '...SSSFFFFFFFFFFSSS...', '.....SSSSSSSSSSSS.....',
];
const cells = (map, f) => map.forEach((row, y) => [...row].forEach((c, x) => c !== '.' && f(c, x - row.length / 2 + 0.5, map.length - 1 - y)));
const geminiAt = (x, y) => { // the logo's red top, yellow left, green foot and blue right
  const a = Math.atan2(y, x);
  const near = (at) => Math.max(0, Math.cos(a - at)) ** 3;
  const c = new Color('#3186ff');
  for (const [hue, at] of [['#ff4641', 1.75], ['#fbbc04', Math.PI], ['#08b962', -1.75]]) c.lerp(new Color(hue), near(at) * Math.min(1, Math.hypot(x, y) / 6 + 0.35));
  return `#${c.getHexString()}`;
};

/** Each mascot returns { group, move(t, awake, cheer) }; awake is false when everyone on the island is out of usage. */
const MASCOTS = {
  claude() {
    const c = 0.25;
    const b = blocks();
    b.box(0, 2 * c, 0, 12 * c, 8 * c, 5 * c, '#d97757');
    const legs = blocks();
    for (const x of [-4.5, -2.5, 2.5, 4.5]) for (const z of [-1.5, 1.5]) legs.box(x * c, 0, z * c, c, 2.1 * c, 1.4 * c, '#c4623f');
    const eyes = blocks().box(-3.5 * c, -c, 2.55 * c, c, 2 * c, 0.2 * c, '#1a1210').box(3.5 * c, -c, 2.55 * c, c, 2 * c, 0.2 * c, '#1a1210').mesh();
    eyes.position.y = 7 * c;
    const arms = [-1, 1].map((s) => { const m = blocks().box(s * c, -c, 0, 2 * c, 2 * c, 2.4 * c, '#cf6b4a').mesh(); m.position.set(s * 6 * c, 5 * c, 0); return m; });
    const body = group(b.mesh(), eyes, ...arms);
    return { group: group(body, legs.mesh()), move(t, awake, cheer) {
      body.position.y = awake ? Math.sin(t / 420) * 0.05 : -0.2;
      eyes.scale.y = !awake || t % 4200 < 130 ? 0.12 : 1;
      arms[1].rotation.z = cheer || t % 9000 < 1600 ? 0.55 + Math.sin(t / 90) * 0.35 : 0;
      arms[0].rotation.z = cheer ? -0.55 - Math.sin(t / 90) * 0.35 : 0;
    } };
  },
  codex() {
    const c = 0.235;
    const b = blocks();
    const prompt = blocks();
    const cursor = blocks();
    cells(CODEX, (k, x, y) => {
      const thick = 2.2 + 2.6 * Math.sqrt(Math.max(0, 1 - (x * x + (y - 7.5) ** 2) / 95));
      b.box(x * c, y * c, 0, c, c, thick * c, mix('#4a49ff', '#b3adff', y / 14));
      if (k !== 'X') for (const s of [1, -1]) (k === '_' ? cursor : prompt).box(s * x * c, y * c, s * (thick / 2 + 0.2) * c, c, c, 0.5 * c, '#ffffff');
    });
    const blink = cursor.mesh(true);
    const all = group(b.mesh(), prompt.mesh(true), blink);
    return { group: group(all), move(t, awake, cheer) {
      all.position.y = awake ? 0.55 + Math.sin(t / 800) * 0.14 : 0.05;
      all.rotation.y = awake ? Math.sin(t / 1900) * 0.32 + (cheer ? t / 140 : 0) : 0;
      blink.visible = awake && t % 1100 < 620;
    } };
  },
  gemini() {
    const c = 0.215;
    const b = blocks();
    GEMINI.forEach((half, i) => { const y = 9.5 - i; for (let x = -half + 0.5; x < half; x++) b.box(x * c, (y - 0.5) * c, 0, c, c, Math.max(1, 5 - Math.hypot(x, y) * 0.55) * c, geminiAt(x, y)); });
    const star = b.mesh();
    const spark = blocks();
    for (const [w, h] of [[0.1, 0.5], [0.5, 0.1], [0.2, 0.2]]) spark.box(0, -h / 2, 0, w, h, 0.1, '#ffffff');
    const sparks = [0, 1, 2].map(() => spark.mesh(true));
    return { group: group(star, ...sparks), move(t, awake, cheer) {
      star.position.y = awake ? 2.55 + Math.sin(t / 900) * 0.16 : 2.15;
      star.rotation.y = !awake ? 0 : cheer ? t / 160 : Math.sin(t / 1700) * 0.55;
      sparks.forEach((s, i) => { const a = i * 2.1 + t / 2400; s.position.set(Math.cos(a) * 2, 2.6 + Math.sin(a * 2 + i) * 1.3, Math.sin(a) * 1.4); s.scale.setScalar(awake ? Math.max(0.01, Math.sin(t / 500 + i * 2)) : 0.01); });
    } };
  },
  copilot() {
    const c = 0.18;
    const b = blocks();
    const eyes = blocks();
    const DEPTH = { S: 9, F: 9.6, G: 11.5, L: 10.6, E: 9.6 };
    cells(COPILOT, (k, x, y) => {
      const color = { S: mix('#8250df', '#c297ff', y / 9), F: '#0d1117', G: mix('#a371f7', '#ff9bce', (y - 7) / 9), L: mix('#58a6ff', '#c8e6ff', (y - 9) / 5), E: '#0d1117' }[k];
      b.box(x * c, y * c, 0, c, c, DEPTH[k] * c, color);
      if (k === 'E') eyes.box(x * c, (y - 4.5) * c, (DEPTH.E / 2 + 0.15) * c, c * 0.9, c, 0.3 * c, '#56d364');
    });
    const lids = eyes.mesh(true);
    lids.position.y = 4.5 * c;
    const head = group(b.mesh(), lids);
    return { group: group(head), move(t, awake, cheer) {
      head.position.y = awake ? 0.12 + Math.sin(t / 600) * 0.08 : 0;
      head.rotation.y = awake ? Math.sin(t / 1600) * 0.28 : 0;
      head.rotation.z = cheer ? Math.sin(t / 110) * 0.14 : 0;
      lids.scale.y = !awake || t % 3700 < 130 ? 0.15 : 1;
    } };
  },
  other() {
    const b = blocks().box(0, 0.7, 0, 1.7, 1.3, 1.1, '#dfe9f2').box(0, 2.1, 0, 2.3, 1.5, 1.5, '#f7fbff').box(0, 2.3, 0.72, 1.9, 1.05, 0.12, '#12305a')
      .box(0, 3.6, 0, 0.12, 0.5, 0.12, '#7d93aa').box(-0.45, 0, 0, 0.5, 0.75, 0.7, '#7d93aa').box(0.45, 0, 0, 0.5, 0.75, 0.7, '#7d93aa').box(0, 1.1, 0.56, 0.8, 0.5, 0.06, '#35a853');
    const eyes = blocks().box(-0.45, -0.2, 0.8, 0.28, 0.4, 0.06, '#7dffb0').box(0.45, -0.2, 0.8, 0.28, 0.4, 0.06, '#7dffb0').mesh(true);
    eyes.position.y = 2.85;
    const lamp = blocks().box(0, 4.05, 0, 0.34, 0.34, 0.34, '#ffd34d').mesh(true);
    const arms = [-1, 1].map((s) => { const m = blocks().box(s * 0.2, -0.9, 0, 0.35, 1, 0.45, '#b7c8d8').mesh(); m.position.set(s * 0.95, 1.85, 0); return m; });
    const all = group(b.mesh(), eyes, lamp, ...arms);
    return { group: group(all), move(t, awake, cheer) {
      eyes.scale.y = !awake || t % 3900 < 130 ? 0.15 : 1;
      lamp.visible = awake && t % 1600 < 1100;
      arms[1].rotation.z = cheer || t % 8000 < 1400 ? 2.4 + Math.sin(t / 100) * 0.3 : 0;
      arms[0].rotation.z = cheer ? -2.4 - Math.sin(t / 100) * 0.3 : 0;
    } };
  },
};

export const KINDS = {
  claude: { name: 'Claude island', main: '#d97757', dark: '#a84f32', light: '#fbeedd', ground: ['#e9a988', '#e39f7c', '#efb596'], sand: ['#fbefdc', '#f5e4ca'], rock: '#b8674a', trees: ['#d9643a', '#e98a4b', '#b9472b', '#7f9a57'] },
  codex: { name: 'ChatGPT island', main: '#5a5cff', dark: '#3330b8', light: '#ffffff', ground: ['#bcc5ff', '#b0b9fb', '#cad1ff'], sand: ['#ffffff', '#eef0ff'], rock: '#7f86cf', trees: ['#5a5cff', '#7f86ff', '#3f3fd0', '#9aa6ff'] },
  gemini: { name: 'Gemini island', main: '#3186ff', dark: '#1b56c4', light: '#ffffff', sand: ['#f4f8ff', '#e6eefc'], rock: '#7690c4', trees: ['#3186ff', '#ff5a55', '#fbbc04', '#1fbf73'] },
  copilot: { name: 'Copilot island', main: '#8957e5', dark: '#5a32a3', light: '#f0f6fc', ground: ['#26a641', '#1f8a3c', '#39d353', '#0f6b33'], sand: ['#aab4c0', '#99a4b1'], rock: '#30363d', trees: ['#a371f7', '#8957e5', '#db61a2', '#c297ff'] },
  other: { name: 'Open island', main: '#2a9d5c', dark: '#1b6b3e', light: '#ffffff', ground: ['#8fd065', '#84c65b', '#9ddb72'], sand: ['#fbeebb', '#f1e0a4'], rock: '#a78d55', trees: ['#3faa4d', '#58c45c', '#2f8a43', '#76d06a'] },
};
export const mascot = (kind) => MASCOTS[kind]();

// ---------- land ----------
export function land(kind, isle) {
  const K = KINDS[kind];
  const b = blocks();
  const foam = blocks();
  const s = 0.62;
  const seed = kind.length * 1.7;
  const n = Math.ceil((isle.r + 2.4) / s);
  const paths = [...isle.huts.values(), ...isle.pier ? [isle.pier] : []];
  const onPath = (x, z) => paths.some((p) => { const l = Math.hypot(p.x, p.z); const along = (x * p.x + z * p.z) / l; return along > 0 && along < l && Math.abs(x * p.z - z * p.x) / l < 0.4; });
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    const x = i * s, z = j * s;
    const a = Math.atan2(z, x);
    const d = Math.hypot(x, z) + Math.sin(a * 3 + seed) * 0.35 + Math.sin(a * 5 + seed) * 0.2;
    const v = noise(i + seed, j);
    if (d < isle.r) {
      const grass = d < isle.r - 1;
      const path = grass && onPath(x, z);
      let top = K.sand[v > 0.5 ? 1 : 0];
      if (grass && !path) top = kind === 'gemini' ? mix(geminiAt(x * 1.6, -z * 1.6), '#ffffff', 0.42 + v * 0.1) : K.ground[Math.floor(v * K.ground.length)];
      const y = grass ? path ? -0.05 : 0 : -0.16 - (d > isle.r - 0.5 ? 0.12 : 0);
      const gap = kind === 'copilot' && grass && !path ? 0.07 : 0; // like a contribution graph
      if (gap) b.box(x, -1.4, z, s, 1.34, s, '#0f2a1b');
      else b.box(x, -1.4, z, s, 1.1, s, K.rock);
      b.box(x, gap ? -0.1 : -0.3, z, s - gap, (gap ? 0.1 : 0.3) + y, s - gap, top);
    } else if (d < isle.r + 0.75 + v * 0.8) foam.box(x, 0, z, s, 0.002, s, '#ffffff');
  }
  // the mascot's plinth
  for (const [r, h, c] of [[2.35, 0.18, K.main], [1.95, 0.36, K.light]]) for (let k = -3; k <= 3; k++) { const w = Math.sqrt(Math.max(0, 1 - (k / 3.6) ** 2)) * r * 2; b.box(isle.mark.x, 0, isle.mark.z + k * r / 3.6 * 0.72, w, h, r / 3.6 * 0.72 + 0.001, c); }
  // the post, where context waits
  b.box(0, 0, 0, 2.3, 0.16, 2.3, '#8a97a8').box(0, 0.16, 0, 1.9, 0.16, 1.9, '#c9d3de').box(-1.05, 0, 1, 0.12, 2.4, 0.12, '#6d4526').box(-1.05, 2.4, 1, 0.24, 0.16, 0.24, '#ffd34d');
  if (isle.pier) {
    for (let z = isle.r - 1; z < isle.r + 1.75; z += 0.3) b.box(0, -0.14, z, 1.3, 0.12, 0.26, noise(z, 1) > 0.5 ? '#b27a48' : '#9c683a');
    for (const z of [isle.r + 0.3, isle.r + 1.6]) for (const x of [-0.7, 0.7]) b.box(x, -1.4, z, 0.18, 1.7, 0.18, '#6d4526');
  }
  // small things that belong to each AI
  isle.props.forEach((p, i) => {
    const c = K.trees[i % K.trees.length];
    if (kind === 'codex') b.box(p.x, 0, p.z, 0.1, 0.35, 0.1, '#3a3f66').box(p.x, 0.3, p.z, 0.7, 0.5, 0.12, '#1b1d3a').box(p.x - 0.18, 0.5, p.z + 0.07, 0.12, 0.12, 0.02, '#ffffff').box(p.x + 0.08, 0.43, p.z + 0.07, 0.22, 0.06, 0.02, '#8fa0ff');
    else if (kind === 'gemini') b.box(p.x, 0, p.z, 0.22, 0.5 + noise(i, 2) * 0.5, 0.22, c).box(p.x + 0.22, 0, p.z + 0.08, 0.16, 0.35, 0.16, '#ffffff');
    else if (kind === 'claude') { b.box(p.x, 0, p.z, 0.06, 0.32, 0.06, '#7f9a57'); for (const [dx, dy] of [[0, 0], [0.13, 0], [-0.13, 0], [0, 0.13], [0, -0.13]]) b.box(p.x + dx, 0.32 + dy, p.z, 0.12, 0.12, 0.12, dx || dy ? '#fffaf0' : '#d97757'); }
    else if (kind === 'copilot') b.box(p.x, 0, p.z, 0.4, 0.2, 0.4, '#c297ff').box(p.x, 0.2, p.z, 0.24, 0.16, 0.24, '#f0f6fc');
    else b.box(p.x, 0, p.z, 0.42, 0.28, 0.36, '#a9b7c4').box(p.x + 0.2, 0, p.z + 0.2, 0.24, 0.16, 0.24, '#c6d1db');
  });
  const surf = foam.mesh(true);
  return { ground: b.mesh(), surf };
}
export function tree(kind, i) {
  const c = KINDS[kind].trees[i % 4];
  return shared(`tree:${kind}:${i % 4}`, (b) => {
    if (kind === 'gemini') { // crystals
      b.box(0, 0, 0, 0.62, 1.5 + (i % 3) * 0.35, 0.62, c).box(0, 1.5 + (i % 3) * 0.35, 0, 0.36, 0.34, 0.36, mix(c, '#ffffff', 0.5)).box(0.48, 0, 0.16, 0.4, 0.85, 0.4, mix(c, '#ffffff', 0.35)).box(-0.42, 0, 0.22, 0.34, 0.6, 0.34, mix(c, '#000000', 0.15));
    } else if (kind === 'other') { // palm
      for (let k = 0; k < 7; k++) b.box(k * k * 0.012, k * 0.32, 0, 0.26, 0.33, 0.26, k % 2 ? '#a8713f' : '#8f5d32');
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let k = 0; k < 4; k++) b.box(0.45 + dx * k * 0.3, 2.3 - k * k * 0.07, dz * k * 0.3, dx ? 0.34 : 0.3, 0.14, dz ? 0.34 : 0.3, k % 2 ? c : mix(c, '#ffffff', 0.15));
    } else if (kind === 'codex') { // tidy cones
      b.box(0, 0, 0, 0.24, 0.5, 0.24, '#4a4f86');
      for (let k = 0; k < 4; k++) b.box(0, 0.42 + k * 0.42, 0, 1.24 - k * 0.3, 0.44, 1.24 - k * 0.3, k === 3 ? '#ffffff' : mix(c, '#ffffff', k * 0.12));
    } else { // round crowns
      b.box(0, 0, 0, 0.28, 0.9, 0.28, '#7a4a2c').box(0, 0.75, 0, 1.3, 0.62, 1.3, c).box(0.08, 1.35, -0.05, 0.98, 0.5, 0.98, mix(c, '#ffffff', 0.14)).box(-0.55, 0.95, 0.4, 0.5, 0.42, 0.5, mix(c, '#000000', 0.1)).box(0.05, 1.83, 0, 0.5, 0.24, 0.5, mix(c, '#ffffff', 0.25));
    }
  });
}

// ---------- houses, people, cargo ----------
export const CHIMNEY = { x: 0.62, y: 2.62, z: -0.4 };
export function hut(seat, c) {
  const body = shared(`hut:${seat}`, (b) => {
    b.box(0, 0, 0, 2.05, 0.18, 1.85, '#8a97a8');
    for (let k = 0; k < 5; k++) b.box(0, 0.18 + k * 0.2, 0, 1.76, 0.2, 1.56, k % 2 ? '#a06c40' : '#b57f4e');
    for (const x of [-0.88, 0.88]) for (const z of [-0.78, 0.78]) b.box(x, 0.18, z, 0.18, 1.05, 0.18, '#6d4526');
    for (let k = 0; k < 5; k++) { // stepped roof with a pale gable
      b.box(0, 1.18 + k * 0.23, 0, 2.3 - k * 0.46, 0.24, 1.96, k % 2 ? c.dark : c.main);
      if (k < 4) b.box(0, 1.18 + k * 0.23, 0, 1.78 - k * 0.46, 0.22, 2.0, '#ecd9b4');
    }
    b.box(0, 2.3, 0, 0.2, 0.14, 2.2, '#6d4526');
    for (const z of [-1.08, 1.08]) b.box(0, 2.36, z, 0.16, 0.34, 0.16, '#6d4526').box(0, 2.62, z + Math.sign(z) * 0.1, 0.16, 0.14, 0.32, '#6d4526'); // carved ends
    b.box(0, 0.18, 0.8, 0.52, 0.82, 0.08, c.dark).box(0.14, 0.55, 0.86, 0.08, 0.08, 0.06, '#ffd34d').box(0, 0.05, 1.08, 0.7, 0.1, 0.36, '#c9d3de');
    for (let k = 0; k < 6; k++) b.box(CHIMNEY.x, 1.2 + k * 0.22, CHIMNEY.z, 0.46, 0.22, 0.46, k % 2 ? '#8a8f99' : '#a3a9b3');
    b.box(CHIMNEY.x, 2.5, CHIMNEY.z, 0.6, 0.12, 0.6, '#6b707a').box(CHIMNEY.x, 2.6, CHIMNEY.z, 0.3, 0.03, 0.3, '#17181c');
  });
  const pane = (key, color) => shared(`panes:${key}`, (b) => { for (const z of [-0.8, 0.8]) for (const x of [-0.56, 0.56]) b.box(x, 0.5, z, 0.3, 0.32, 0.06, color); for (const x of [-0.9, 0.9]) b.box(x, 0.5, 0, 0.06, 0.32, 0.42, color); }, key === 'lit');
  const lit = pane('lit', '#ffd96b');
  const dark = pane('dark', '#2b3950');
  const g = group(body, lit, dark);
  g.userData.light = (on) => { lit.visible = on; dark.visible = !on; };
  return g;
}
export const crate = (color) => shared(`crate:${color}`, (b) => {
  b.box(0, 0, 0, 0.52, 0.44, 0.52, '#c08a55').box(0, 0.44, 0, 0.56, 0.08, 0.56, '#8f5d32').box(0, 0, 0, 0.56, 0.54, 0.14, color).box(0, 0, 0, 0.14, 0.54, 0.56, color);
});
export function person(seat, c) {
  const torso = shared(`torso:${seat}`, (b) => b.box(0, 0.34, 0, 0.46, 0.44, 0.3, c.main).box(0, 0.42, 0, 0.48, 0.09, 0.32, '#4a2f1b').box(0, 0.42, 0.16, 0.12, 0.1, 0.03, '#ffd34d'));
  const head = shared(`head:${seat}`, (b) => b.box(0, 0, 0, 0.44, 0.38, 0.4, '#ffd9b0').box(0, 0.28, 0, 0.5, 0.18, 0.46, c.main).box(0, 0.46, 0, 0.34, 0.1, 0.32, '#c9d3de')
    .box(-0.32, 0.3, 0, 0.16, 0.1, 0.12, '#fff6e0').box(0.32, 0.3, 0, 0.16, 0.1, 0.12, '#fff6e0').box(-0.37, 0.38, 0, 0.09, 0.18, 0.1, '#fff6e0').box(0.37, 0.38, 0, 0.09, 0.18, 0.1, '#fff6e0'));
  head.position.y = 0.78;
  const eyes = shared('eyes', (b) => b.box(-0.1, -0.05, 0.205, 0.07, 0.11, 0.02, '#1c2433').box(0.1, -0.05, 0.205, 0.07, 0.11, 0.02, '#1c2433'));
  eyes.position.y = 0.16;
  head.add(eyes);
  const limb = (key, x, y, h, color) => { const m = shared(key, (b) => b.box(0, -h, 0, 0.17, h, 0.2, color)); m.position.set(x, y, 0); return m; };
  const legs = [limb('leg', -0.12, 0.36, 0.36, '#4c4038'), limb('leg', 0.12, 0.36, 0.36, '#4c4038')];
  const arms = [limb(`arm:${seat}`, -0.31, 0.76, 0.38, c.dark), limb(`arm:${seat}`, 0.31, 0.76, 0.38, c.dark)];
  const battery = shared('battery', (b) => b.box(0, 0, 0, 0.62, 0.34, 0.08, '#ffffff').box(0, 0.05, 0.02, 0.52, 0.24, 0.08, '#1c2433').box(-0.19, 0.08, 0.05, 0.1, 0.18, 0.06, '#ff5a45').box(0.35, 0.1, 0, 0.08, 0.14, 0.08, '#ffffff'), true);
  const zed = shared('zed', (b) => b.box(0, 0.32, 0, 0.3, 0.07, 0.06, '#ffffff').box(0.06, 0.2, 0, 0.1, 0.12, 0.06, '#ffffff').box(-0.05, 0.08, 0, 0.1, 0.12, 0.06, '#ffffff').box(0, 0, 0, 0.3, 0.08, 0.06, '#ffffff'), true);
  const hold = new Group();
  hold.position.y = 1.36;
  const body = group(torso, head, ...legs, ...arms, hold);
  return { group: group(body, battery, zed), body, head, eyes, legs, arms, battery, zed, hold };
}
export const flag = (kind) => shared(`flag:${kind}`, (b) => { const K = KINDS[kind]; for (let k = 0; k < 5; k++) b.box(0.18 + k * 0.24, 0, 0, 0.24, 0.72, 0.06, k % 2 ? K.light : K.main); });

// ---------- longships ----------
const EMBLEMS = { // what each AI flies on its sail
  claude: CLAWD.map((r) => r.replaceAll('o', '.')),
  codex: ['XX......', '.XX.....', '..XX....', '.XX.....', 'XX..XXXX'],
  gemini: ['....X....', '....X....', '...XXX...', '.XXXXXXX.', 'XXXXXXXXX', '.XXXXXXX.', '...XXX...', '....X....', '....X....'],
  copilot: ['..XXXXXX..', '.X..XX..X.', '.X..XX..X.', 'XXXX..XXXX', 'X........X', 'X..X..X..X', 'X..X..X..X', '.XXXXXXXX.'],
  other: ['..X.X..', '.XXXXX.', 'XXXXXXX', '.XXXXX.', 'XXXXXXX', '.XXXXX.', '..X.X..'],
};
/** A Viking longship in its AI's colours. The prow points along +x. */
export function longship(kind) {
  const K = KINDS[kind];
  const hull = shared(`hull:${kind}`, (b) => {
    const wood = ['#6d4526', '#8a5a34', '#a8713f'];
    for (let i = -12; i <= 12; i++) {
      const t = i / 12;
      const x = i * 0.2;
      const half = 0.72 * (1 - Math.abs(t) ** 2.6) + 0.07;
      const lift = Math.abs(t) ** 3 * 0.75;
      for (let k = 0; k < 3; k++) { // overlapping planks, wider towards the rail
        const w = half * (0.62 + k * 0.19);
        for (const s of [-1, 1]) b.box(x, -0.3 + lift + k * 0.24, s * (w - 0.05), 0.2, 0.25, 0.12, wood[k]);
        if (!k) b.box(x, -0.3 + lift, 0, 0.2, 0.16, w * 2, wood[0]);
      }
      if (Math.abs(i) < 10) b.box(x, 0.02 + lift, 0, 0.19, 0.06, half * 1.5, i % 2 ? '#c69763' : '#b98851');
      for (const s of [-1, 1]) b.box(x, 0.42 + lift, s * (half - 0.04), 0.2, 0.07, 0.14, K.main);
    }
    // dragon prow
    for (const [x, y, w, h] of [[2.5, 0.35, 0.3, 0.6], [2.62, 0.85, 0.28, 0.4], [2.66, 1.2, 0.26, 0.4], [2.6, 1.55, 0.28, 0.36]]) b.box(x, y, 0, w, h, 0.24, K.main);
    b.box(2.74, 1.82, 0, 0.56, 0.32, 0.36, K.main).box(3.12, 1.84, 0, 0.34, 0.16, 0.28, K.main).box(3.1, 1.68, 0, 0.26, 0.09, 0.22, K.dark).box(3.2, 1.77, 0.09, 0.06, 0.08, 0.05, '#ffffff').box(3.2, 1.77, -0.09, 0.06, 0.08, 0.05, '#ffffff');
    for (const s of [-1, 1]) b.box(2.55, 2.12, s * 0.12, 0.1, 0.26, 0.08, '#fff6e0').box(2.46, 2.32, s * 0.12, 0.12, 0.1, 0.08, '#fff6e0').box(2.86, 1.99, s * 0.19, 0.11, 0.1, 0.03, '#ffd34d');
    for (let k = 0; k < 4; k++) b.box(2.4 - (k === 3 ? 0.04 : 0), 0.75 + k * 0.33, 0, 0.12, 0.18, 0.12, K.light);
    // curled tail
    for (const [x, y, w, h] of [[-2.5, 0.35, 0.28, 0.55], [-2.64, 0.8, 0.26, 0.45], [-2.68, 1.2, 0.24, 0.4], [-2.56, 1.52, 0.36, 0.2], [-2.36, 1.36, 0.18, 0.26]]) b.box(x, y, 0, w, h, 0.2, K.main);
    for (let k = -3; k <= 3; k++) for (const s of [-1, 1]) { // shields along the rail
      const z = s * (0.8 * (1 - Math.abs(k * 0.5 / 2.4) ** 2.6) + 0.06);
      const c = k % 2 ? K.main : K.light;
      b.box(k * 0.5, 0.16, z, 0.26, 0.42, 0.07, c).box(k * 0.5, 0.24, z, 0.42, 0.26, 0.07, c).box(k * 0.5, 0.31, z + s * 0.04, 0.12, 0.12, 0.07, '#ffd34d');
    }
    b.box(0, 0.05, 0, 0.16, 3.1, 0.16, '#6d4526').box(0, 3.15, 0, 0.26, 0.12, 0.26, '#ffd34d');
  });
  const canvas = shared(`sail:${kind}`, (b) => {
    const bulge = (z, y) => 0.12 + 0.3 * (1 - (z / 1.3) ** 2) * (1 - ((y - 0.8) / 1.1) ** 2);
    for (let i = -4; i <= 4; i++) for (let k = 0; k < 6; k++) b.box(bulge(i * 0.27, k * 0.29), k * 0.29, i * 0.27, 0.05, 0.3, 0.275, i % 2 ? K.light : mix(K.main, '#ffffff', 0.12));
    const map = EMBLEMS[kind];
    const c = 1.5 / Math.max(map[0].length, map.length * 1.15);
    cells(map, (k, x, y) => { const v = 0.87 + (y - map.length / 2) * c; for (const s of [-1, 1]) b.box(bulge(x * c, v) + s * 0.05, v, -x * c * s, 0.05, c, c, K.dark); });
    b.box(0.08, 1.74, 0, 0.12, 0.12, 2.7, '#6d4526');
  });
  canvas.position.y = 1.2;
  canvas.rotation.y = -0.95; // turned to catch the light, so the sail shows from the side
  const pennant = shared(`pennant:${kind}`, (b) => { for (let k = 0; k < 4; k++) b.box(-0.12 - k * 0.2, 3.28 + k * 0.03, 0, 0.2, 0.24 - k * 0.05, 0.04, K.main); });
  const oars = [-1, 1].flatMap((s) => [-1.25, -0.75, 0.75, 1.25].map((x) => {
    const m = shared(`oar:${s}`, (b) => b.box(0, 0, s * 0.55, 0.05, 0.05, 1.3, '#d9b27c').box(0, -0.03, s * 1.2, 0.07, 0.12, 0.34, '#f0d9ac'));
    m.position.set(x, 0.5, s * 0.6);
    m.userData.side = s;
    return m;
  }));
  const wake = shared('wake', (b) => { for (const [x, z, w] of [[2.2, 0.5, 0.7], [2.2, -0.5, 0.7], [-3, 0.35, 0.9], [-3.1, -0.4, 0.8], [-3.9, 0.7, 0.6], [-4.1, -0.7, 0.5], [-4.9, 0.1, 0.5]]) b.box(x, -0.04, z, w, 0.05, 0.22, '#ffffff'); }, true);
  const lamp = shared('lamp', (b) => b.box(-2.36, 1.12, 0, 0.18, 0.22, 0.18, '#ffd96b'), true);
  const hold = new Group();
  hold.position.set(-0.95, 0.1, 0);
  return { group: group(hull, canvas, pennant, wake, lamp, hold, ...oars), canvas, oars, wake, hold };
}
export const cloud = (i) => shared(`cloud:${i}`, (b) => { b.box(0, 0, 0, 4.6, 0.9, 2, '#ffffff').box(-0.4, 0.7, 0.1, 2.4, 0.9, 1.5, '#ffffff'); if (i) b.box(1.9, 0.1, 0.6, 1.8, 0.7, 1.6, '#ffffff'); }, true);
