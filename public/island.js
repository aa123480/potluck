// The pixel archipelago: one island per AI. Draws at low resolution and lets CSS scale it up. Everything that moves
// reflects a real event: crates are carried to the post on the same island and shipped to other islands.
const COLORS = [
  { main: '#2563c9', dark: '#17448f' }, { main: '#35a853', dark: '#1f7a39' }, { main: '#f2b632', dark: '#b9821a' }, { main: '#e8604c', dark: '#ab3b2c' },
  { main: '#17b1b8', dark: '#0d7a80' }, { main: '#8a63d2', dark: '#5e3f9b' }, { main: '#f08bb4', dark: '#b95c84' }, { main: '#6b7f99', dark: '#46566b' },
];
export const seatColor = (seat) => COLORS[seat % COLORS.length];

// Each AI's island has its own grass and landmark, so it can be told apart without reading its sign.
const KINDS = {
  claude: { name: 'Claude island', grass: ['#5cbc55', '#54b34e', '#3d8f3e', '#2f7836'], landmark: 'mountain' },
  codex: { name: 'ChatGPT island', grass: ['#4bb98a', '#43ae80', '#2f8a63', '#247452'], landmark: 'lighthouse' },
  gemini: { name: 'Gemini island', grass: ['#7fc65a', '#76bc52', '#579a3c', '#46822f'], landmark: 'crystals' },
  copilot: { name: 'Copilot island', grass: ['#4fa565', '#489b5d', '#347a46', '#286538'], landmark: 'windmill' },
  other: { name: 'Open island', grass: ['#93cb62', '#8ac15a', '#6a9e41', '#568634'], landmark: 'palms' },
};
export const islandOf = (agent) => (KINDS[agent] ? agent : 'other');
export const islandName = (agent) => KINDS[islandOf(agent)].name;

const HUT_ANGLES = [120, -30, 165, -75, 80, 10, 142, -52]; // clear of the landmark (225°) and the dock (45°)
const LAYOUTS = [[], [[0, 0]], [[-86, -42], [86, 42]], [[-90, -48], [90, -48], [0, 62]], [[-90, -58], [90, -58], [-90, 58], [90, 58]], [[-96, -92], [96, -92], [0, 0], [-96, 92], [96, 92]]];
const still = matchMedia('(prefers-reduced-motion: reduce)');
const night = matchMedia('(prefers-color-scheme: dark)');
const noise = (x, y) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5; return n - Math.floor(n); };
const polar = (degrees, r) => ({ x: Math.cos(degrees * Math.PI / 180) * r, y: Math.sin(degrees * Math.PI / 180) * r });
const instant = () => still.matches || document.hidden;

export function createIsland(canvas, labels) {
  const g = canvas.getContext('2d');
  const ground = document.createElement('canvas');
  const actors = new Map();
  const signs = new Map();
  let islands = new Map();
  let ships = [];
  let members = [];
  let handoffs = [];
  let layoutKey = null;
  let hidden = new Set(); // crates still on their way: "handoff:member"
  const onLanding = new Map(); // what to do once such a crate lands
  let ox = 0;
  let oy = 0;
  let scale = 2;
  let last = 0;

  const rect = (c, color, x, y, w, h) => { c.fillStyle = color; c.fillRect(x, y, w, h); };
  const at = (isle, x, y, z = 0) => [Math.round(ox + isle.x + (x - y) * 8), Math.round(oy + isle.y + (x + y) * 4 - z * 6)];
  /** An isometric box: (cx, cy) is the back corner of the top face, hw its half width. */
  function box(c, cx, cy, hw, h, top, left, right) {
    for (let i = 0; i < hw; i++) {
      rect(c, left, cx - hw + i, cy + (hw >> 1) + (i >> 1), 1, h);
      rect(c, right, cx + i, cy + hw - 1 - (i >> 1), 1, h);
      const w = i < hw / 2 ? (i + 1) * 2 : (hw - i) * 2;
      rect(c, top, cx - w, cy + i, w * 2, 1);
    }
  }

  // ---------- layout ----------
  function layout() {
    const groups = new Map();
    for (const m of members) { const k = islandOf(m.agent); groups.set(k, [...groups.get(k) ?? [], m]); }
    if (!groups.size) groups.set('claude', []); // the start screen
    const order = Object.keys(KINDS).filter((k) => groups.has(k));
    const key = order.map((k) => `${k}:${groups.get(k).map((m) => m.id)}`).join('|');
    if (key === layoutKey) return false;
    settle();
    layoutKey = key;
    const radii = order.map((k) => { const n = groups.get(k).length; return n <= 3 ? 5.4 : n <= 5 ? 6.6 : 8.2; });
    const spread = Math.max(...radii) / 5.4;
    islands = new Map(order.map((k, i) => {
      const [x, y] = LAYOUTS[order.length][i];
      const people = groups.get(k);
      return [k, { key: k, kind: KINDS[k], x: x * spread, y: y * spread, r: radii[i], huts: new Map(people.map((m, n) => [m.id, polar(HUT_ANGLES[n], radii[i] * 0.72)])) }];
    }));
    for (const [k, sign] of signs) if (!islands.has(k)) { sign.remove(); signs.delete(k); }
    for (const isle of islands.values()) if (!signs.has(isle.key) && members.length) { const s = el('sign'); s.textContent = isle.kind.name; signs.set(isle.key, s); }
    for (const a of actors.values()) if (home(a)) { Object.assign(a, door(a)); a.isle = home(a).key; }
    resize();
    return true;
  }
  const home = (a) => islands.get(islandOf(a.m.agent));
  const hutOf = (a) => home(a).huts.get(a.m.id);
  const door = (a) => { const h = hutOf(a); const k = 1 - 1.7 / Math.hypot(h.x, h.y); return { x: h.x * k, y: h.y * k }; };
  const byPost = (a) => { const h = hutOf(a); const k = 1.5 / Math.hypot(h.x, h.y); return { x: h.x * k, y: h.y * k }; };
  const pier = (isle) => polar(45, isle.r + 0.2);
  /** Where a ship ties up, in world pixels. */
  const mooring = (isle) => ({ x: isle.x, y: isle.y + isle.r * 5.66 + 17 });

  function resize() {
    const { width, height } = canvas.parentElement.getBoundingClientRect();
    if (!width || !height) return;
    const edge = { l: 0, r: 0, t: 0, b: 0 };
    for (const i of islands.values()) {
      edge.l = Math.min(edge.l, i.x - i.r * 11.5 - 16); edge.r = Math.max(edge.r, i.x + i.r * 11.5 + 16);
      edge.t = Math.min(edge.t, i.y - i.r * 5.7 - 40); edge.b = Math.max(edge.b, i.y + i.r * 5.7 + 36);
    }
    const top = !members.length ? 0 : width < 700 ? 88 : 48; // the buttons float over the sea up here
    scale = Math.max(0.75, Math.floor(Math.min(width / (edge.r - edge.l), (height - top) / (edge.b - edge.t), 5) * 8) / 8);
    canvas.width = ground.width = Math.ceil(width / scale);
    canvas.height = ground.height = Math.ceil(height / scale);
    canvas.style.width = `${canvas.width * scale}px`;
    canvas.style.height = `${canvas.height * scale}px`;
    ox = Math.round(canvas.width / 2 - (edge.l + edge.r) / 2);
    oy = Math.round((canvas.height + top / scale) / 2 - (edge.t + edge.b) / 2);
    paintGround();
    draw(performance.now());
  }

  function paintGround() {
    const c = ground.getContext('2d');
    c.clearRect(0, 0, ground.width, ground.height);
    for (const isle of [...islands.values()].sort((a, b) => a.y - b.y)) {
      const n = Math.ceil(isle.r) + 2;
      const seed = isle.key.length * 1.7;
      const dist = (x, y) => { const a = Math.atan2(y, x); return Math.hypot(x, y) + Math.sin(a * 3 + seed) * 0.35 + Math.sin(a * 5 + seed) * 0.2; };
      const tiles = [];
      for (let x = -n; x <= n; x++) for (let y = -n; y <= n; y++) tiles.push([x, y, dist(x, y)]);
      tiles.sort((a, b) => a[0] + a[1] - b[0] - b[1]);
      for (const [x, y, d] of tiles) if (d < isle.r + 1.2) { const [sx, sy] = at(isle, x, y, -1); box(c, sx, sy - 4, 8, 0, '#6cc3ee', '', ''); }
      const [g1, g2, gl, gr] = isle.kind.grass;
      for (const [x, y, d] of tiles) {
        if (d >= isle.r) continue;
        const grass = d < isle.r - 0.9;
        const v = noise(x + seed, y);
        const [sx, sy] = at(isle, x, y);
        box(c, sx, sy - 4, 8, 5, ...(grass ? [v > 0.6 ? g1 : g2, gl, gr] : [v > 0.5 ? '#f7ebc0' : '#f1e2ae', '#d9c386', '#c2aa6c']));
        if (grass && v > 0.86) rect(c, '#ffffff', sx - 1, sy, 2, 1);
        if (grass && v < 0.16) { rect(c, gl, sx - 2, sy - 1, 1, 2); rect(c, gl, sx + 1, sy, 1, 2); }
      }
      const path = (to) => {
        for (let t = 0.1; t < 0.95; t += 0.2 / Math.hypot(to.x, to.y)) { const [sx, sy] = at(isle, to.x * t, to.y * t); rect(c, '#e9d9a2', sx - 2, sy - 1, 5, 2); rect(c, '#d9c386', sx - 1, sy + 1, 3, 1); }
      };
      for (const h of isle.huts.values()) path(h);
      if (islands.size > 1) {
        path(pier(isle));
        const [sx, sy] = at(isle, pier(isle).x, pier(isle).y); // planks from the beach to the ship
        rect(c, '#6d4526', sx - 5, sy + 3, 2, 12); rect(c, '#6d4526', sx + 4, sy + 3, 2, 12);
        for (let i = 0; i < 6; i++) rect(c, i % 2 ? '#b27a48' : '#9c683a', sx - 6, sy - 2 + i * 2, 13, 2);
      }
    }
  }

  // ---------- things ----------
  const shade = (sx, sy, w) => rect(g, '#1f5a3355', sx - w, sy, w * 2, 3);
  function tree(isle, p, t) {
    const [sx, sy] = at(isle, p.x, p.y);
    const sway = still.matches ? 0 : Math.round(Math.sin(t / 900 + p.x * 3) * 0.7);
    shade(sx, sy, 5);
    rect(g, '#8a5a34', sx - 1, sy - 8, 3, 9);
    box(g, sx + sway, sy - 15, 7, 4, '#4bab4a', '#2f8238', '#256d31');
    box(g, sx + sway, sy - 20, 5, 4, '#64c45c', '#3a943f', '#2d7c36');
    box(g, sx + sway, sy - 23, 2, 2, '#ffffff', '#c9def0', '#a9c8e4');
  }
  const LANDMARKS = {
    mountain(sx, sy) {
      shade(sx, sy + 4, 22);
      box(g, sx, sy - 16, 22, 8, '#8fa9bf', '#7f9bb4', '#64819c');
      box(g, sx, sy - 22, 17, 8, '#a8bfd2', '#8fa9bf', '#7391ab');
      box(g, sx, sy - 28, 11, 8, '#ffffff', '#dbe9f5', '#b8cfe4');
      box(g, sx, sy - 33, 6, 6, '#ffffff', '#dbe9f5', '#b8cfe4');
      rect(g, '#8fd4f5', sx - 2, sy - 13, 4, 18); rect(g, '#ffffff', sx - 1, sy - 11, 1, 13);
    },
    lighthouse(sx, sy, t) {
      box(g, sx, sy - 10, 12, 6, '#a8bfd2', '#8fa9bf', '#7391ab');
      for (let i = 0; i < 5; i++) box(g, sx, sy - 13 - i * 6, 7 - (i >> 1), 6, '#ffffff', ...(i % 2 ? ['#2563c9', '#17448f'] : ['#ffffff', '#c3d9ec']));
      const lit = still.matches || Math.floor(t / 900) % 3;
      box(g, sx, sy - 43, 4, 5, '#17448f', lit ? '#ffe27a' : '#8fd4f5', lit ? '#f2b632' : '#56aae8');
      box(g, sx, sy - 45, 5, 2, '#2563c9', '#2563c9', '#17448f');
    },
    crystals(sx, sy, t) {
      shade(sx, sy, 14);
      for (const [dx, dy, h] of [[-7, 0, 24], [7, -2, 32], [1, 5, 12]]) {
        const y = sy + dy - h;
        box(g, sx + dx, y, 6, h - 2, '#dff3ff', '#8cc9f7', '#4c93dc');
        box(g, sx + dx, y - 3, 3, 4, '#ffffff', '#c9e8ff', '#8cc9f7');
        if (!still.matches && Math.floor(t / 500 + dx) % 5 === 0) { rect(g, '#ffffff', sx + dx - 3, y + 6, 1, 3); rect(g, '#ffffff', sx + dx - 4, y + 7, 3, 1); }
      }
    },
    windmill(sx, sy, t) {
      shade(sx, sy, 11);
      for (let i = 0; i < 4; i++) box(g, sx, sy - 9 - i * 7, 9 - i, 7, '#ffffff', '#e4f0fa', '#c3d9ec');
      box(g, sx, sy - 34, 7, 4, '#2563c9', '#2563c9', '#17448f');
      const a = still.matches ? 0.4 : t / 1100;
      for (let k = 0; k < 4; k++) for (let i = 2; i < 15; i++) {
        const x = Math.round(sx - 4 + Math.cos(a + k * Math.PI / 2) * i);
        const y = Math.round(sy - 27 + Math.sin(a + k * Math.PI / 2) * i);
        rect(g, i > 5 ? '#ffffff' : '#8a5a34', x, y, 2, 2);
        if (i > 5) rect(g, '#9dbdd9', x, y + 2, 2, 1);
      }
      rect(g, '#12305a', sx - 5, sy - 28, 3, 3);
    },
    palms(sx, sy, t) {
      for (const [dx, dy, h] of [[-8, 0, 20], [7, 2, 26]]) {
        const sway = still.matches ? 0 : Math.round(Math.sin(t / 1000 + dx));
        shade(sx + dx, sy + dy, 5);
        for (let i = 0; i < h; i++) rect(g, i % 4 ? '#a8713f' : '#8a5a34', sx + dx + Math.round(i / 8) + (i > h / 2 ? sway : 0), sy + dy - i, 3, 1);
        const x = sx + dx + Math.round(h / 8) + 1 + sway;
        const y = sy + dy - h;
        for (const s of [-1, 1]) for (let i = 0; i < 10; i++) { rect(g, '#3a943f', x + s * i, y + (i * i >> 4), 2, 3); rect(g, '#64c45c', x + s * i, y - 2 - (i >> 2) + (i * i >> 4), 2, 2); }
        rect(g, '#8a5a34', x - 1, y + 2, 3, 3);
      }
    },
  };
  function hut(isle, h, m, t) {
    const [sx, sy] = at(isle, h.x, h.y);
    const c = seatColor(m.seat);
    shade(sx, sy + 1, 12);
    box(g, sx, sy - 12, 10, 10, '#ffffff', '#e4f0fa', '#c3d9ec');
    rect(g, c.dark, sx + 3, sy - 1, 4, 7);
    rect(g, m.working ? '#ffe27a' : '#5b87b3', sx - 7, sy - 3, 4, 4);
    for (const [y, w] of [[16, 12], [18, 8], [20, 4]]) box(g, sx, sy - y, w, 3, c.main, c.main, c.dark);
    if (m.working) for (let i = 0; i < 3; i++) { // chimney smoke while an agent session is open
      const p = still.matches ? i / 3 : (t / 1600 + i / 3) % 1;
      rect(g, `rgba(255,255,255,${1 - p})`, sx + 5 + Math.round(p * 5), sy - 22 - Math.round(p * 12), 3, 3);
    }
  }
  function crate(sx, sy, color) {
    box(g, sx, sy, 6, 6, '#ffffff', '#dbe9f5', '#b8cfe4');
    rect(g, color, sx - 5, sy + 6, 5, 2); rect(g, color, sx, sy + 7, 5, 2);
  }
  const colorOf = (id) => seatColor(members.find((m) => m.id === id)?.seat ?? 7).main;
  function post(isle, t) {
    const [sx, sy] = at(isle, 0, 0);
    box(g, sx, sy - 8, 14, 4, '#d6e6f4', '#9dbdd9', '#7ea4c6');
    rect(g, '#5d7f9f', sx, sy - 28, 2, 24);
    const wave = still.matches ? 0 : Math.round(Math.sin(t / 300));
    rect(g, '#2563c9', sx + 2, sy - 28, 5, 6); rect(g, '#ffffff', sx + 7, sy - 28 + wave, 5, 6);
    const spots = [[-7, -5], [6, -5], [0, -1], [-7, -11], [6, -11], [0, -7]];
    let i = 0;
    for (const h of handoffs) for (const to of h.to) {
      if (to.status === 'waiting' && isle.huts.has(to.member) && !hidden.has(`${h.id}:${to.member}`) && i < spots.length) { crate(sx + spots[i][0], sy + spots[i][1] - 2, colorOf(h.from)); i++; }
    }
  }
  function person(a, t) {
    const { m } = a;
    const [sx, ground0] = at(home(a), a.x, a.y);
    const c = seatColor(m.seat);
    const moving = a.path.length > 0;
    const asleep = !m.online && !moving;
    const seated = (m.outOfUsage || asleep) && !moving;
    const step = moving && !still.matches ? Math.floor(t / 90) % 4 : 0;
    const hop = a.jump > 0 ? Math.round(Math.abs(Math.sin(a.jump * 6)) * 7) : moving && step % 2 ? 1 : 0;
    const sy = ground0 + 1 - hop + (seated ? 3 : 0);
    rect(g, '#1b4f2a66', sx - 4, ground0 + 1, 9, 2);
    if (seated) rect(g, '#1d3557', sx - 4, sy - 3, 8, 2);
    else { rect(g, '#1d3557', sx - 3, sy - 4, 2, step === 1 ? 3 : 5); rect(g, '#1d3557', sx + 1, sy - 4, 2, step === 3 ? 3 : 5); }
    rect(g, c.main, sx - 4, sy - 10, 8, 7);
    rect(g, c.dark, sx + (a.left ? 2 : -4), sy - 10, 2, 7);
    const nod = asleep ? 1 : 0;
    rect(g, '#ffe0bd', sx - 4, sy - 17 + nod, 8, 7);
    rect(g, c.main, sx - 5, sy - 19 + nod, 10, 3);
    rect(g, '#ffffff', sx - 3, sy - 20 + nod, 6, 1);
    const eye = a.left ? -3 : 0;
    const shut = seated || (!still.matches && (t + m.seat * 700) % 3400 < 120);
    for (const e of [eye, eye + 3]) rect(g, '#12305a', sx + e, sy - 14 + nod, 1 + shut, shut ? 1 : 2);
    if (a.carry) { rect(g, '#ffe0bd', sx - 5, sy - 21, 2, 9); rect(g, '#ffe0bd', sx + 3, sy - 21, 2, 9); crate(sx, sy - 31, a.carry); }
    if (m.outOfUsage && !moving) { // an empty battery
      rect(g, '#ffffff', sx - 6, sy - 28, 12, 6); rect(g, '#12305a', sx - 5, sy - 27, 10, 4);
      rect(g, '#ffffff', sx + 6, sy - 26, 1, 2); rect(g, '#e8604c', sx - 4, sy - 26, 2, 2);
    } else if (asleep) {
      const p = still.matches ? 0.4 : (t / 2200) % 1;
      const zx = sx + 6 + Math.round(p * 3);
      const zy = sy - 20 - Math.round(p * 7);
      rect(g, '#ffffff', zx, zy, 4, 1); rect(g, '#ffffff', zx + 2, zy + 1, 1, 1); rect(g, '#ffffff', zx + 1, zy + 2, 1, 1); rect(g, '#ffffff', zx, zy + 3, 4, 1);
    }
  }
  function ship(x, y, t, { left = false, color = null, sailing = false }) {
    const sx = Math.round(ox + x);
    const sy = Math.round(oy + y) + (still.matches ? 0 : Math.round(Math.sin(t / (sailing ? 260 : 800) + x)));
    const f = left ? -1 : 1;
    const part = (c, dx, dy, w, h) => rect(g, c, f > 0 ? sx + dx : sx - dx - w, sy + dy, w, h);
    part('#bfe4fa', -16, 5, 32, 1);
    if (sailing) { part('#ffffff', -24, 4, 7, 1); part('#ffffff', -21, 6, 9, 1); part('#ffffff', 13, 3, 5, 2); }
    part('#1c4f9c', -13, -1, 28, 3); part('#17407f', -11, 2, 23, 3); part('#ffffff', -13, -2, 29, 1); part('#1c4f9c', -14, -5, 5, 4);
    part('#8a5a34', 1, -27, 2, 25);
    for (let i = 0; i < 9; i++) part(color && i > 2 && i < 6 ? color : i % 2 ? '#e4f0fa' : '#ffffff', 3, -26 + i * 2, 4 + Math.round(i * 0.9), 2);
    part(color ?? '#54b34e', -3, -29, 4, 3);
    if (color) crate(sx - f * 5, sy - 13, color);
  }

  function draw(t) {
    if (!canvas.width || !islands.size) return;
    rect(g, '#2f8fdc', 0, 0, canvas.width, canvas.height);
    const drift = still.matches ? 0 : t / 700;
    for (let y = 5; y < canvas.height; y += 11) for (let x = 0; x < canvas.width; x += 34) {
      const n = noise(x, y);
      rect(g, n > 0.7 ? '#bfe4fa' : '#56aae8', Math.round((x + n * 30 + drift * (1 + n)) % (canvas.width + 12) - 10), y + Math.round(n * 6), 4 + Math.round((Math.sin(drift + n * 9) + 1) * 3), 1);
    }
    g.drawImage(ground, 0, 0);
    const things = [];
    const add = (y, f) => things.push([y, f]);
    for (const isle of islands.values()) {
      const y = (p) => isle.y + (p.x + p.y) * 4;
      const mark = polar(225, isle.r * 0.55);
      add(y(mark) + 6, () => LANDMARKS[isle.kind.landmark](...at(isle, mark.x, mark.y), t));
      add(isle.y, () => post(isle, t));
      for (const a of [-105, -10, 28, 62, 100, 185, -98]) { const p = polar(a, isle.r * 0.84); if ([...isle.huts.values()].every((h) => Math.hypot(h.x - p.x, h.y - p.y) > 1.9)) add(y(p), () => tree(isle, p, t)); }
      for (const m of members) { const h = isle.huts.get(m.id); if (h) add(y(h), () => hut(isle, h, m, t)); }
      if (islands.size > 1 && !ships.some((s) => s.from === isle)) { const m = mooring(isle); add(m.y, () => ship(m.x, m.y, t, {})); }
    }
    for (const a of actors.values()) add(home(a).y + (a.x + a.y) * 4 + 2, () => person(a, t));
    for (const s of ships) add(s.y, () => ship(s.x, s.y, t, { left: s.left, color: s.loaded ? s.color : null, sailing: true }));
    things.sort((a, b) => a[0] - b[0]).forEach(([, f]) => f());
    for (let i = 0; i < 4; i++) {
      const x = Math.round(((i * 0.29 + (still.matches ? 0.1 : t / 160000)) % 1) * (canvas.width + 80) - 50);
      const y = [4, canvas.height - 18, 20, canvas.height - 34][i];
      rect(g, '#ffffffe6', x, y + 4, 34, 6); rect(g, '#ffffffe6', x + 6, y, 16, 4); rect(g, '#d6eaf8cc', x + 3, y + 10, 28, 2);
    }
    if (night.matches) {
      rect(g, 'rgba(8,24,68,.5)', 0, 0, canvas.width, canvas.height);
      for (const a of actors.values()) if (a.m.working) { const h = hutOf(a); const [sx, sy] = at(home(a), h.x, h.y); rect(g, '#ffe27a33', sx - 10, sy - 6, 10, 10); rect(g, '#ffe27a', sx - 7, sy - 3, 4, 4); }
    }
    const width = canvas.width * scale;
    const place = (e, x, y, shift) => { e.style.transform = `translate(${Math.min(Math.max(x * scale, 50), width - 50)}px, ${y * scale}px) translate(-50%, ${shift})`; };
    for (const a of actors.values()) {
      const [sx, sy] = at(home(a), a.x, a.y);
      place(a.label, sx, sy + 6, '0');
      place(a.bubble, sx, sy - (a.carry ? 34 : 24), '-100%');
      a.label.style.zIndex = a.bubble.style.zIndex = String(Math.max(1, sy));
    }
    for (const [k, s] of signs) { const i = islands.get(k); place(s, ox + i.x + (islands.size > 1 ? i.r * 6.5 : 0), oy + i.y + i.r * 5 + 8, '0'); }
  }

  // ---------- movement ----------
  function go(a, to, then) {
    if (instant()) { Object.assign(a, to); then?.(); return; }
    a.path.push({ ...to, then });
  }
  /** A route across the water, around every island. */
  function route(from, to) {
    const blocked = (x, y) => [...islands.values()].some((i) => ((x - i.x) / (i.r * 11.4 + 14)) ** 2 + ((y - i.y - 2) / (i.r * 5.7 + 11)) ** 2 < 1);
    const size = 8;
    const key = (cx, cy) => `${cx},${cy}`;
    const start = [Math.round(from.x / size), Math.round(from.y / size)];
    const goal = [Math.round(to.x / size), Math.round(to.y / size)];
    const free = (cx, cy) => Math.abs(cx) < 60 && Math.abs(cy) < 60 && (!blocked(cx * size, cy * size) || Math.hypot(cx - start[0], cy - start[1]) < 2 || Math.hypot(cx - goal[0], cy - goal[1]) < 2);
    const came = new Map([[key(...start), null]]);
    const queue = [start];
    for (let i = 0; i < queue.length && !came.has(key(...goal)); i++) {
      const [cx, cy] = queue[i];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        const next = [cx + dx, cy + dy];
        if (!came.has(key(...next)) && free(...next)) { came.set(key(...next), [cx, cy]); queue.push(next); }
      }
    }
    if (!came.has(key(...goal))) return [to];
    const cells = [];
    for (let c = goal; c; c = came.get(key(...c))) cells.unshift({ x: c[0] * size, y: c[1] * size });
    cells[0] = from;
    cells[cells.length - 1] = to;
    const clear = (a, b) => { const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4); for (let i = 1; i < n; i++) if (blocked(a.x + (b.x - a.x) * i / n, a.y + (b.y - a.y) * i / n)) return false; return true; };
    const path = [];
    for (let i = 0; i < cells.length - 1;) { let j = cells.length - 1; while (j > i + 1 && !clear(cells[i], cells[j])) j--; path.push(cells[j]); i = j; }
    return path;
  }
  function sail(from, to, color, then) {
    if (instant()) return then();
    const a = mooring(from);
    const b = mooring(to);
    const dock = { x: b.x + (ships.filter((s) => s.to === to).length % 3) * 16, y: b.y + 5 };
    ships.push({ ...a, from, to, color, loaded: true, left: false, path: route(a, dock), then: () => { then(); return route(dock, a); } });
  }
  function land(key) { hidden.delete(key); const next = onLanding.get(key); onLanding.delete(key); next?.(); }
  function moveTo(o, next, by) {
    const dx = next.x - o.x;
    const dy = next.y - o.y;
    const d = Math.hypot(dx, dy);
    if (d <= by) { o.x = next.x; o.y = next.y; return true; }
    o.x += dx / d * by; o.y += dy / d * by;
    return false;
  }
  function tick(t) {
    const dt = Math.min((t - last) / 1000, 0.1);
    last = t;
    for (const a of actors.values()) {
      a.jump = Math.max(0, a.jump - dt);
      const next = a.path[0];
      if (next) {
        const across = (next.x - a.x) - (next.y - a.y);
        if (Math.abs(across) > 0.05) a.left = across < 0;
        if (moveTo(a, next, dt * (next.slow ? 1.4 : a.carry ? 1.9 : 2.8))) { a.path.shift(); next.then?.(); }
      } else if (a.m.online && !a.m.outOfUsage && t > a.wanderAt) { // stretch their legs near home
        a.wanderAt = t + 5000 + Math.random() * 9000;
        const d = door(a);
        a.path.push({ x: d.x + (Math.random() - 0.5) * 1.2, y: d.y + (Math.random() - 0.5) * 1.2, slow: true });
      }
    }
    for (const s of [...ships]) {
      const next = s.path[0];
      if (Math.abs(next.x - s.x) > 1) s.left = next.x < s.x;
      if (!moveTo(s, next, dt * 42)) continue;
      s.path.shift();
      if (s.path.length) continue;
      if (s.loaded) { s.loaded = false; s.path = s.then(); } else ships = ships.filter((x) => x !== s);
    }
    draw(t);
  }
  /** Finish everything in motion at once, for example when the tab is hidden or the islands are rearranged. */
  function settle() {
    for (let round = 0; round < 6; round++) {
      for (const a of actors.values()) while (a.path.length) { const p = a.path.shift(); a.x = p.x; a.y = p.y; p.then?.(); }
      for (const s of ships) if (s.loaded) { s.loaded = false; s.then(); }
      ships = [];
    }
  }
  let frame = 0;
  const loop = (t) => { frame = requestAnimationFrame(loop); if (t - last > 30) tick(t); };
  const run = () => { cancelAnimationFrame(frame); if (instant()) { settle(); draw(performance.now()); } else frame = requestAnimationFrame(loop); };
  still.addEventListener('change', run);
  night.addEventListener('change', () => draw(performance.now()));
  document.addEventListener('visibilitychange', run);

  function el(className) { const e = document.createElement('div'); e.className = className; labels.append(e); return e; }
  const redraw = () => { if (instant()) draw(performance.now()); };
  layout();
  new ResizeObserver(resize).observe(canvas.parentElement);
  run();

  return {
    setMembers(next, you) {
      members = [...next];
      for (const [id, a] of actors) if (!next.some((m) => m.id === id)) { a.label.remove(); a.bubble.remove(); actors.delete(id); }
      for (const m of next) {
        let a = actors.get(m.id);
        if (!a) {
          a = { m, x: 0, y: 0, path: [], jump: 0, carry: null, left: false, wanderAt: 0, label: el('name'), bubble: el('bubble') };
          a.bubble.hidden = true;
          a.label.append(document.createElement('b'), document.createElement('span'));
          actors.set(m.id, a);
        }
        // Finish old journeys before someone changes island, while their old home still exists.
        if (islandOf(m.agent) !== islandOf(a.m.agent)) settle();
      }
      for (const m of next) {
        const a = actors.get(m.id);
        a.m = m;
        a.label.firstChild.textContent = m.id === you ? `${m.name} (you)` : m.name;
        a.label.lastChild.textContent = m.outOfUsage ? 'out of usage' : m.working ? 'agent open' : m.online ? '' : 'away';
      }
      layout();
      redraw();
    },
    setHandoffs(next) { handoffs = next; redraw(); },
    /** The sender carries a crate to the post for neighbours, and to the dock for everyone else. */
    sent(h) {
      const a = actors.get(h.from);
      if (!a) return;
      const from = home(a);
      const color = seatColor(a.m.seat).main;
      const near = [];
      const far = new Map();
      for (const { member } of h.to) {
        const key = `${h.id}:${member}`;
        const isle = [...islands.values()].find((i) => i.huts.has(member));
        hidden.add(key);
        if (!isle || isle === from) near.push(key); else far.set(isle, [...far.get(isle) ?? [], key]);
      }
      const lift = () => { a.carry = color; };
      if (near.length) { go(a, door(a), lift); go(a, byPost(a), () => { a.carry = null; near.forEach(land); }); }
      if (far.size) {
        go(a, door(a), lift);
        go(a, polar(100, 1.8));
        go(a, polar(45, from.r - 0.6), () => { a.carry = null; for (const [isle, keys] of far) sail(from, isle, color, () => keys.forEach(land)); });
        go(a, polar(100, 1.8));
      }
      go(a, door(a));
      redraw();
    },
    /** The recipient runs to their island's post and brings the crate home, once it has arrived. */
    picked(h, memberId) {
      const fetch = () => {
        const a = actors.get(memberId);
        if (!a) return;
        go(a, byPost(a), () => { a.carry = colorOf(h.from); });
        go(a, door(a), () => { a.carry = null; if (!still.matches) a.jump = 0.5; });
        redraw();
      };
      const key = `${h.id}:${memberId}`;
      if (hidden.has(key)) onLanding.set(key, fetch); else fetch();
    },
    done(memberId) { const a = actors.get(memberId); if (a && !still.matches) a.jump = 1.6; },
    say(memberId, text) {
      const a = actors.get(memberId);
      if (!a) return;
      clearTimeout(a.timer);
      a.bubble.textContent = text.length > 90 ? `${text.slice(0, 88)}…` : text;
      a.bubble.hidden = false;
      a.timer = setTimeout(() => { a.bubble.hidden = true; }, 7000);
      redraw();
    },
  };
}
