// The archipelago in 3D: one island per AI. Everything that moves in a team reflects a real event: crates are carried to
// the post on the same island and shipped to other islands, and a chimney smokes until its owner runs out of usage.
import {
  Color, DirectionalLight, Fog, Group, HemisphereLight, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial,
  BoxGeometry, OrbitControls, PCFShadowMap, PerspectiveCamera, PlaneGeometry, Scene, Vector3, WebGLRenderer,
} from './three.js';
import { CHIMNEY, KINDS, cloud, crate, flag, hut, land as buildLand, longship, mascot, person, tree } from './models.js';

const COLORS = [
  { main: '#2563c9', dark: '#17448f' }, { main: '#35a853', dark: '#1f7a39' }, { main: '#f2b632', dark: '#b9821a' }, { main: '#e8604c', dark: '#ab3b2c' },
  { main: '#17b1b8', dark: '#0d7a80' }, { main: '#8a63d2', dark: '#5e3f9b' }, { main: '#f08bb4', dark: '#b95c84' }, { main: '#6b7f99', dark: '#46566b' },
];
export const seatColor = (seat) => COLORS[seat % COLORS.length];
export const islandOf = (agent) => (Object.hasOwn(KINDS, agent) ? agent : 'other');
export const islandName = (agent) => KINDS[islandOf(agent)].name;

// Angles seen from above: 90 is towards the viewer (the dock), 270 is the back (the mascot).
const HUT_ANGLES = [162, 18, 212, -32, 128, 52, 188, -8];
const TREE_ANGLES = [236, -56, 146, 34, 74, 106, 250, 178, 2];
const LAYOUTS = [[], [[0, 0]], [[-9.4, -2.6], [9.4, 2.6]], [[-9.4, -7], [9.4, -7], [0, 8]], [[-9.4, -9], [9.4, -9], [-9.4, 9], [9.4, 9]], [[-12, -12], [12, -12], [0, 0], [-12, 12], [12, 12]]];
const SEA = -0.62;
const VIEW = new Vector3(0.28, 0.66, 1).normalize();
const PUFFS = 9;
const still = matchMedia('(prefers-reduced-motion: reduce)');
const night = matchMedia('(prefers-color-scheme: dark)');
const polar = (degrees, r) => ({ x: Math.cos(degrees * Math.PI / 180) * r, z: Math.sin(degrees * Math.PI / 180) * r });
const instant = () => still.matches || document.hidden;
const turn = (from, to, by) => { const d = Math.atan2(Math.sin(to - from), Math.cos(to - from)); return from + Math.sign(d) * Math.min(Math.abs(d), by); };

// The start page shows a small team at work; none of it is real.
const DEMO = [['claude', 0], ['claude', 3], ['codex', 1], ['gemini', 2]].map(([agent, seat], i) => ({ id: `demo${i}`, name: '', agent, seat, online: true, working: true, outOfUsage: i === 1 }));

export function createIsland(canvas, labels) {
  let renderer;
  try { renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' }); } catch {
    // No 3D graphics here. The panel holds the same information.
    canvas.hidden = true;
    return Object.fromEntries(['setMembers', 'setHandoffs', 'sent', 'picked', 'done', 'say'].map((k) => [k, () => {}]));
  }
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const scene = new Scene();
  const camera = new PerspectiveCamera(32, 1, 1, 600);
  const controls = new OrbitControls(camera, canvas);
  Object.assign(controls, { enablePan: false, enableDamping: true, minPolarAngle: 0.25, maxPolarAngle: 1.38, rotateSpeed: 0.6 });
  const sky = new HemisphereLight();
  const sun = new DirectionalLight();
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.normalBias = 0.05;
  scene.add(sky, sun, sun.target);
  scene.fog = new Fog('#fff', 100, 300);

  const waterShape = new PlaneGeometry(330, 330, 110, 110).rotateX(-Math.PI / 2);
  const swell = waterShape.attributes.position;
  const calm = new Float32Array(swell.count); // the sea lies flatter near the shore
  const water = new Mesh(waterShape, new MeshLambertMaterial({ flatShading: true }));
  water.receiveShadow = true;
  scene.add(water);
  const foam = new MeshBasicMaterial({ transparent: true, opacity: 0.5 });
  const smoke = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshLambertMaterial({ transparent: true, opacity: 0.86 }), 8 * PUFFS);
  smoke.frustumCulled = false;
  scene.add(smoke);
  const clouds = [0, 1, 0, 1].map((k) => { const c = cloud(k); scene.add(c); return c; });

  const actors = new Map();
  const signs = new Map();
  let islands = new Map();
  let ships = [];
  let members = [];
  let handoffs = [];
  let demo = false;
  let layoutKey = null;
  const hidden = new Set(); // crates still on their way: "handoff:member"
  const onLanding = new Map(); // what to do once such a crate lands
  let last = 0;
  let touched = 0; // when the viewer last moved the camera
  let size = { width: 0, height: 0 };

  function daylight() {
    const dark = night.matches;
    const horizon = dark ? '#132a52' : '#9fd6f5';
    scene.background = new Color(horizon);
    scene.fog.color.set(horizon);
    sky.color.set(dark ? '#5b7fc4' : '#ffffff'); sky.groundColor.set(dark ? '#1a2a55' : '#8fb7d6'); sky.intensity = dark ? 1.7 : 1.9;
    sun.color.set(dark ? '#b9cdff' : '#fff1d6'); sun.intensity = dark ? 1.1 : 2.5;
    water.material.color.set(dark ? '#1b4c8c' : '#2c93dd');
    foam.color.set(dark ? '#7fb0e6' : '#ffffff');
    for (const c of clouds) c.visible = !dark;
    smoke.material.color.set(dark ? '#c3cde0' : '#ffffff');
  }

  // ---------- layout ----------
  function layout() {
    const groups = new Map();
    for (const m of members) { const k = islandOf(m.agent); groups.set(k, [...groups.get(k) ?? [], m]); }
    const order = Object.keys(KINDS).filter((k) => groups.has(k));
    const key = order.map((k) => `${k}:${groups.get(k).map((m) => m.id)}`).join('|');
    if (key === layoutKey) return;
    settle();
    layoutKey = key;
    for (const isle of islands.values()) { // people outlive their island
      for (const a of actors.values()) isle.group.remove(a.body.group);
      isle.ground.geometry.dispose(); isle.surf.geometry.dispose();
      isle.mascot.group.traverse((o) => o.geometry?.dispose());
      scene.remove(isle.group);
      if (isle.ship) scene.remove(isle.ship.group);
    }
    const radii = order.map((k) => { const n = groups.get(k).length; return n <= 3 ? 5.9 : n <= 5 ? 6.8 : 8.6; });
    const spread = Math.max(0, ...radii) / 5.9;
    islands = new Map(order.map((k, i) => {
      const r = radii[i];
      const isle = {
        key: k, kind: KINDS[k], x: LAYOUTS[order.length][i][0] * spread, z: LAYOUTS[order.length][i][1] * spread, r, group: new Group(),
        huts: new Map(groups.get(k).map((m, n) => [m.id, polar(HUT_ANGLES[n], r * 0.68)])), houses: new Map(),
        mark: { x: 0, z: -r * 0.52 }, pier: order.length > 1 ? { x: 0, z: r } : null,
      };
      const free = (p, gap) => [...isle.huts.values()].every((h) => Math.hypot(h.x - p.x, h.z - p.z) > gap) && Math.hypot(isle.mark.x - p.x, isle.mark.z - p.z) > gap + 1.35;
      isle.props = [20, 66, 114, 160, 200, 300, 330, 240, 48, 132].map((a, n) => polar(a, r * (n % 2 ? 0.5 : 0.8))).filter((p) => free(p, 1.6) && Math.hypot(p.x, p.z) > 1.9);
      Object.assign(isle, buildLand(k, isle));
      isle.surf.material = foam;
      isle.surf.position.y = SEA + 0.12;
      isle.mascot = mascot(k);
      isle.mascot.group.position.set(isle.mark.x, 0.36, isle.mark.z);
      isle.flag = flag(k);
      isle.flag.position.set(-1.05, 1.55, 1);
      isle.cargo = new Group();
      isle.group.position.set(isle.x, 0, isle.z);
      isle.group.add(isle.ground, isle.surf, isle.mascot.group, isle.flag, isle.cargo);
      TREE_ANGLES.forEach((a, n) => { const p = polar(a, r * 0.83); if (!free(p, 1.75)) return; const t = tree(k, n); t.position.set(p.x, 0, p.z); t.rotation.y = n * 1.3; t.scale.setScalar(0.9 + (n % 3) * 0.12); isle.group.add(t); });
      for (const m of groups.get(k)) {
        const h = isle.huts.get(m.id);
        const house = hut(m.seat, seatColor(m.seat));
        house.position.set(h.x, 0, h.z);
        house.rotation.y = Math.atan2(-h.x, -h.z); // the door looks at the post
        isle.houses.set(m.id, house);
        isle.group.add(house);
      }
      if (order.length > 1) { isle.ship = longship(k); Object.assign(isle.ship.group.position, mooring(isle)); isle.ship.wake.visible = false; scene.add(isle.ship.group); }
      scene.add(isle.group);
      return [k, isle];
    }));
    for (const [k, sign] of signs) if (!islands.has(k) || demo) { sign.remove(); signs.delete(k); }
    if (!demo) for (const isle of islands.values()) if (!signs.has(isle.key)) { const s = el('sign'); s.textContent = isle.kind.name; s.style.borderColor = isle.kind.main; signs.set(isle.key, s); }
    for (const a of actors.values()) { Object.assign(a, door(a)); home(a).group.add(a.body.group); }
    for (let i = 0; i < swell.count; i++) calm[i] = Math.min(1, Math.max(0.12, Math.min(...[...islands.values()].map((n) => Math.hypot(swell.getX(i) - n.x, swell.getZ(i) - n.z) - n.r - 3)) / 6));
    stack();
    fit();
  }
  const home = (a) => islands.get(islandOf(a.m.agent));
  const hutOf = (a) => home(a).huts.get(a.m.id);
  const door = (a) => { const h = hutOf(a); const k = 1 - 1.75 / Math.hypot(h.x, h.z); return { x: h.x * k, z: h.z * k }; };
  const byPost = (a) => { const h = hutOf(a); const k = 1.55 / Math.hypot(h.x, h.z); return { x: h.x * k, z: h.z * k }; };
  const mooring = (isle) => ({ x: isle.x, z: isle.z + isle.r + 2.75 });

  /** Moves the camera until every island fits in the part of the page that nothing covers. */
  function fit(direction = VIEW) {
    const { width, height } = size;
    if (!width || !height || !islands.size) return;
    const points = [];
    for (const i of islands.values()) {
      for (let a = 0; a < 360; a += 45) { const p = polar(a, i.r + 0.9); points.push(new Vector3(i.x + p.x, 0, i.z + p.z)); }
      points.push(new Vector3(i.x, 5, i.z - i.r * 0.52));
      if (islands.size > 1) for (const s of [-3, 3]) points.push(new Vector3(i.x + s, 0, i.z + i.r + 3.8));
    }
    const top = demo ? 0 : width < 700 ? 96 : 60; // the buttons float over the sea up here
    const left = demo && width > 860 ? 490 : 0; // and the start form covers this side
    const centre = 0.02 - top / height;
    const target = new Vector3();
    let distance = 60;
    const right = new Vector3().crossVectors(new Vector3(0, 1, 0), direction).normalize();
    const ahead = new Vector3(-direction.x, 0, -direction.z).normalize();
    for (let round = 0; round < 14; round++) {
      camera.position.copy(target).addScaledVector(direction, distance);
      camera.lookAt(target);
      camera.updateMatrixWorld();
      const seen = points.map((p) => p.clone().project(camera));
      const [l, r, b, t] = [Math.min(...seen.map((p) => p.x)), Math.max(...seen.map((p) => p.x)), Math.min(...seen.map((p) => p.y)), Math.max(...seen.map((p) => p.y))];
      const reach = distance * Math.tan(camera.fov * Math.PI / 360);
      target.addScaledVector(right, ((l + r) / 2 - left / width) * reach * camera.aspect).addScaledVector(ahead, ((b + t) / 2 - centre) * reach / direction.y);
      distance *= Math.min(3, Math.max((r - l) / (1.93 - 2 * left / width), (t - b) / (1.9 - 2 * top / height)));
    }
    camera.position.copy(target).addScaledVector(direction, distance);
    controls.target.copy(target);
    controls.minDistance = distance * 0.3;
    controls.maxDistance = distance * 1.5;
    controls.update();
    scene.fog.near = distance * 1.25;
    scene.fog.far = distance * 3.2;
    const reach = Math.max(...[...islands.values()].map((i) => Math.hypot(i.x, i.z) + i.r + 5));
    sun.position.set(-reach * 0.6, reach * 1.25, reach);
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: reach * 4 });
    sun.shadow.camera.updateProjectionMatrix();
    draw(performance.now());
  }
  function resize() {
    const { width, height } = canvas.parentElement.getBoundingClientRect();
    if (!width || !height) return;
    size = { width, height };
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
    renderer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    fit();
  }

  const colorOf = (id) => seatColor(members.find((m) => m.id === id)?.seat ?? 7).main;
  /** Puts the waiting crates on each island's post. */
  function stack() {
    const spots = [[-0.6, 0.45], [0, 0.55], [0.6, 0.45], [-0.62, -0.2], [0.62, -0.2]];
    for (const isle of islands.values()) {
      isle.cargo.clear();
      let i = 0;
      for (const h of handoffs) for (const to of h.to) {
        if (to.status !== 'waiting' || !isle.huts.has(to.member) || hidden.has(`${h.id}:${to.member}`) || i >= 10) continue;
        const c = crate(colorOf(h.from));
        c.position.set(spots[i % 5][0], 0.32 + Math.floor(i / 5) * 0.54, spots[i % 5][1]);
        c.rotation.y = i * 0.35;
        isle.cargo.add(c);
        i++;
      }
    }
  }

  // ---------- drawing ----------
  const spot = new Matrix4();
  const point = new Vector3();
  function waves(t) {
    for (let i = 0; i < swell.count; i++) {
      const x = swell.getX(i), z = swell.getZ(i);
      swell.setY(i, SEA + calm[i] * (Math.sin(x * 0.52 + t / 1300) * 0.2 + Math.sin(z * 0.61 - t / 1700 + x * 0.23) * 0.24 + Math.sin(x * 1.9 + z * 2.3 + t / 900) * 0.1));
    }
    swell.needsUpdate = true;
  }
  function puff(t, dt) {
    let n = 0;
    for (const a of actors.values()) {
      const h = hutOf(a);
      const isle = home(a);
      const turned = isle.houses.get(a.m.id).rotation.y;
      const cx = isle.x + h.x + Math.cos(turned) * CHIMNEY.x + Math.sin(turned) * CHIMNEY.z;
      const cz = isle.z + h.z - Math.sin(turned) * CHIMNEY.x + Math.cos(turned) * CHIMNEY.z;
      const burning = !a.m.outOfUsage;
      const busy = a.m.working;
      a.puffs.forEach((p, i) => {
        if (still.matches) p.at = burning && i < 5 ? i / 5 : 1;
        else if (p.at < 1) p.at += dt / 4.2; // smoke already in the air drifts away even when the fire is out
        else if (burning && t > a.puffAt) { p.at = 0; p.big = busy ? 1.25 : 0.85; p.lean = Math.random() - 0.5; a.puffAt = t + (busy ? 420 : 700) * (1 + (a.m.usage?.pct ?? 0) / 40); } // a low fire smokes less
        const s = p.at < 1 ? (0.34 + p.at * 0.55) * p.big * Math.min(1, (1 - p.at) * 2.4) : 0;
        spot.makeScale(s, s, s);
        spot.setPosition(cx + p.at * p.at * 1.5 + p.lean * p.at * 0.6, CHIMNEY.y + p.at * 3, cz + p.lean * p.at);
        smoke.setMatrixAt(n++, spot);
      });
    }
    smoke.count = n;
    smoke.instanceMatrix.needsUpdate = true;
  }
  function pose(a, t) {
    const { m, body: b } = a;
    const moving = a.path.length > 0;
    const asleep = !m.online && !moving;
    const seated = (m.outOfUsage || asleep) && !moving;
    const swing = moving && !still.matches ? Math.sin(t / 75) : 0;
    b.group.position.set(a.x, a.jump > 0 ? Math.abs(Math.sin(a.jump * 6)) * 0.6 : Math.abs(swing) * 0.06, a.z);
    b.body.rotation.y = a.facing;
    b.body.position.y = seated ? -0.22 : 0;
    b.legs.forEach((l, i) => { l.rotation.x = seated ? -1.45 : swing * (i ? 0.8 : -0.8); });
    b.arms.forEach((l, i) => { l.rotation.x = a.carry ? -2.9 : a.jump > 0 ? -2.7 : swing * (i ? -0.7 : 0.7); });
    b.head.rotation.x = asleep ? 0.35 : m.outOfUsage && !moving ? 0.2 : 0;
    b.eyes.scale.y = asleep || (!still.matches && (t + m.seat * 700) % 3400 < 120) ? 0.2 : 1;
    b.battery.visible = m.outOfUsage && !moving;
    b.battery.position.y = 1.5;
    b.zed.visible = asleep && !m.outOfUsage;
    const p = still.matches ? 0.4 : (t / 2400) % 1;
    b.zed.position.set(0.3 + p * 0.2, 1.2 + p * 0.7, 0);
    b.zed.scale.setScalar(0.5 + p * 0.5);
    for (const s of [b.battery, b.zed]) s.quaternion.copy(camera.quaternion);
    if (b.held !== a.carry) { b.held = a.carry; b.hold.clear(); if (a.carry) b.hold.add(crate(a.carry)); }
  }
  function rock(ship, t, seed, sailing) {
    ship.group.position.y = SEA + 0.12 + (still.matches ? 0 : Math.sin(t / (sailing ? 420 : 900) + seed) * 0.07);
    ship.group.rotation.x = still.matches ? 0 : Math.sin(t / 1100 + seed) * 0.035;
    ship.group.rotation.z = still.matches || !sailing ? 0 : Math.sin(t / 520 + seed) * 0.035;
    ship.canvas.scale.x = still.matches ? 1 : (sailing ? 1.25 : 0.8) + Math.sin(t / 700 + seed) * 0.15;
    ship.wake.scale.z = 1 + Math.sin(t / 180) * 0.2;
    for (const o of ship.oars) { // rowing at sea, shipped at the dock
      const s = o.userData.side;
      o.rotation.x = s * (sailing ? 0.42 + Math.max(0, Math.sin(t / 260)) * -0.3 : -0.25);
      o.rotation.y = sailing ? s * Math.cos(t / 260) * 0.45 : 0;
    }
  }
  function draw(t, dt = 0) {
    if (!size.width || !islands.size) return;
    if (still.matches) t = 5000; // one calm moment
    waves(t);
    puff(t, dt);
    for (const isle of islands.values()) {
      const people = [...isle.huts.keys()].map((id) => actors.get(id));
      isle.mascot.group.rotation.y = Math.max(-1.3, Math.min(1.3, controls.getAzimuthalAngle())); // looks at the viewer
      isle.mascot.move(t + isle.key.length * 800, people.some((a) => !a.m.outOfUsage), people.some((a) => a.jump > 0));
      isle.flag.rotation.y = -0.3 + Math.sin(t / 600 + isle.x) * 0.22;
      isle.surf.scale.setScalar(1 + Math.sin(t / 1100 + isle.x) * 0.012);
      for (const a of people) { pose(a, t); isle.houses.get(a.m.id).userData.light(!a.m.outOfUsage); }
      if (isle.ship) { isle.ship.group.visible = !ships.some((s) => s.from === isle); rock(isle.ship, t, isle.x, false); }
    }
    for (const s of ships) { s.model.group.position.x = s.x; s.model.group.position.z = s.z; s.model.group.rotation.y = s.heading; rock(s.model, t, s.from.x, true); }
    clouds.forEach((c, i) => c.position.set(((i * 47 + t / 900) % 150) - 75, 7 + i % 2 * 2, [-34, -42, 34, -30][i]));
    renderer.render(scene, camera);

    const place = (e, x, y, z, shift) => {
      point.set(x, y, z).project(camera);
      e.hidden = point.z > 1 || Math.abs(point.x) > 1.06 || Math.abs(point.y) > 1.1 || e.dataset.off === '1';
      const half = e.className === 'sign' ? 68 : 50;
      const left = Math.min(Math.max((point.x + 1) / 2 * size.width, half), size.width - half);
      e.style.transform = `translate(${left.toFixed(1)}px, ${((1 - point.y) / 2 * size.height).toFixed(1)}px) translate(-50%, ${shift})`;
      e.style.zIndex = String(Math.max(1, Math.round((1 - point.z) * 5000)));
    };
    for (const a of actors.values()) {
      const i = home(a);
      place(a.label, i.x + a.x, -0.1, i.z + a.z, '6px');
      place(a.bubble, i.x + a.x, a.carry ? 2.3 : 1.7, i.z + a.z, '-100%');
    }
    for (const [k, s] of signs) { const i = islands.get(k); place(s, i.x + i.r * 0.68, -0.3, i.z + i.r * 0.86, '0'); }
  }

  // ---------- movement ----------
  function go(a, to, then) {
    if (instant()) { Object.assign(a, to); then?.(); return; }
    a.path.push({ ...to, then });
  }
  /** A route across the water, around every island. */
  function route(from, to) {
    const blocked = (x, z) => [...islands.values()].some((i) => Math.hypot(x - i.x, z - i.z) < i.r + 2.4);
    const key = (cx, cz) => `${cx},${cz}`;
    const start = [Math.round(from.x), Math.round(from.z)];
    const goal = [Math.round(to.x), Math.round(to.z)];
    const free = (cx, cz) => Math.abs(cx) < 60 && Math.abs(cz) < 60 && (!blocked(cx, cz) || Math.hypot(cx - start[0], cz - start[1]) < 2 || Math.hypot(cx - goal[0], cz - goal[1]) < 2);
    const came = new Map([[key(...start), null]]);
    const queue = [start];
    for (let i = 0; i < queue.length && !came.has(key(...goal)); i++) {
      const [cx, cz] = queue[i];
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        const next = [cx + dx, cz + dz];
        if (!came.has(key(...next)) && free(...next)) { came.set(key(...next), [cx, cz]); queue.push(next); }
      }
    }
    if (!came.has(key(...goal))) return [to];
    const cells = [];
    for (let c = goal; c; c = came.get(key(...c))) cells.unshift({ x: c[0], z: c[1] });
    cells[0] = from;
    cells[cells.length - 1] = to;
    const clear = (a, b) => { const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) * 2); for (let i = 1; i < n; i++) if (blocked(a.x + (b.x - a.x) * i / n, a.z + (b.z - a.z) * i / n)) return false; return true; };
    const path = [];
    for (let i = 0; i < cells.length - 1;) { let j = cells.length - 1; while (j > i + 1 && !clear(cells[i], cells[j])) j--; path.push(cells[j]); i = j; }
    return path;
  }
  function sail(from, to, color, then) {
    if (instant()) return then();
    const a = mooring(from);
    const b = mooring(to);
    const dock = { x: b.x + [0, 5, -5][ships.filter((s) => s.to === to).length % 3], z: b.z + 2 }; // ties up beside their ship
    const model = longship(from.key);
    model.hold.add(crate(color));
    scene.add(model.group);
    ships.push({ ...a, from, to, model, heading: 0, loaded: true, path: route(a, dock), then: () => { then(); return route(dock, a); } });
  }
  const unload = (s) => { s.loaded = false; s.model.hold.clear(); };
  function land(key) { hidden.delete(key); stack(); const next = onLanding.get(key); onLanding.delete(key); next?.(); }
  function moveTo(o, next, by) {
    const dx = next.x - o.x;
    const dz = next.z - o.z;
    const d = Math.hypot(dx, dz);
    if (d <= by) { o.x = next.x; o.z = next.z; return true; }
    o.x += dx / d * by; o.z += dz / d * by;
    return false;
  }
  function tick(t) {
    const dt = Math.min((t - last) / 1000, 0.1);
    last = t;
    for (const a of actors.values()) {
      a.jump = Math.max(0, a.jump - dt);
      const next = a.path[0];
      if (next) {
        if (Math.hypot(next.x - a.x, next.z - a.z) > 0.05) a.facing = turn(a.facing, Math.atan2(next.x - a.x, next.z - a.z), dt * 9);
        if (moveTo(a, next, dt * (next.slow ? 1.2 : a.carry ? 2.2 : 3.2))) { a.path.shift(); next.then?.(); }
      } else {
        a.facing = turn(a.facing, 0.25, dt * 4);
        if (a.m.online && !a.m.outOfUsage && t > a.wanderAt) { // stretch their legs near home
          a.wanderAt = t + 5000 + Math.random() * 9000;
          const d = door(a);
          a.path.push({ x: d.x + (Math.random() - 0.5) * 1.1, z: d.z + (Math.random() - 0.5) * 1.1, slow: true });
        }
      }
    }
    for (const s of [...ships]) {
      const next = s.path[0];
      if (Math.hypot(next.x - s.x, next.z - s.z) > 0.3) s.heading = turn(s.heading, Math.atan2(s.z - next.z, next.x - s.x), dt * 1.9);
      if (!moveTo(s, next, dt * 4.6)) continue;
      s.path.shift();
      if (s.path.length) continue;
      if (s.loaded) { unload(s); s.path = s.then(); } else { scene.remove(s.model.group); ships = ships.filter((x) => x !== s); }
    }
    if (demo && !ships.length && t > demoAt) rehearse(t);
    controls.update();
    draw(t, dt);
  }
  let demoAt = 0;
  let turnOf = 0;
  function rehearse(t) {
    demoAt = t + 9000;
    const [from, to] = [['demo0', 'demo2'], ['demo2', 'demo3'], ['demo3', 'demo0']][turnOf++ % 3];
    const h = { id: `demo${turnOf}`, from, to: [{ member: to, status: 'waiting' }] };
    handoffs = [h];
    api.sent(h);
    onLanding.set(`${h.id}:${to}`, () => { handoffs = []; api.picked(h, to); stack(); });
  }
  /** Finish everything in motion at once, for example when the tab is hidden or the islands are rearranged. */
  function settle() {
    for (let round = 0; round < 6; round++) {
      for (const a of actors.values()) while (a.path.length) { const p = a.path.shift(); a.x = p.x; a.z = p.z; p.then?.(); }
      for (const s of ships) { if (s.loaded) { unload(s); s.then(); } scene.remove(s.model.group); }
      ships = [];
    }
  }
  const busy = (t) => t - touched < 1500 || ships.length > 0 || [...actors.values()].some((a) => a.path.length || a.jump > 0);
  const loop = (t) => { frame = requestAnimationFrame(loop); if (t - last > (busy(t) ? 14 : 30)) tick(t); }; // half speed when calm, to spare the battery
  let frame = 0;
  const run = () => { cancelAnimationFrame(frame); if (instant()) { settle(); draw(performance.now()); } else frame = requestAnimationFrame(loop); };
  controls.addEventListener('change', () => { touched = performance.now(); if (still.matches) draw(touched); });
  controls.addEventListener('start', () => { controls.enableDamping = !still.matches; });
  canvas.addEventListener('dblclick', () => fit());
  still.addEventListener('change', run);
  night.addEventListener('change', () => { daylight(); draw(performance.now()); });
  document.addEventListener('visibilitychange', run);

  function el(className) { const e = document.createElement('div'); e.className = className; labels.append(e); return e; }
  const redraw = () => { if (instant()) draw(performance.now()); };

  const api = {
    setMembers(next, you) {
      const was = demo;
      demo = !next.length;
      if (demo) next = DEMO;
      if (was !== demo) { settle(); handoffs = []; hidden.clear(); onLanding.clear(); demoAt = performance.now() + 1500; }
      members = [...next];
      for (const [id, a] of actors) if (!next.some((m) => m.id === id)) { a.label.remove(); a.bubble.remove(); a.body.group.removeFromParent(); actors.delete(id); }
      for (const m of next) {
        let a = actors.get(m.id);
        if (!a) {
          a = {
            m, x: 0, z: 0, path: [], jump: 0, carry: null, facing: 0.25, wanderAt: 0, body: person(m.seat, seatColor(m.seat)), label: el('name'), bubble: el('bubble'),
            puffAt: 0, puffs: Array.from({ length: PUFFS }, () => ({ at: 1, big: 1, lean: 0 })),
          };
          a.bubble.dataset.off = '1';
          a.bubble.hidden = true;
          if (demo) a.label.dataset.off = '1';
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
        a.label.lastChild.textContent = m.outOfUsage ? 'out of usage' : m.usage ? `${m.usage.pct}% used` : m.working ? 'agent open' : m.online ? '' : 'away';
      }
      layout();
      stack();
      redraw();
    },
    setHandoffs(next) { if (demo) return; handoffs = next; stack(); redraw(); },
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
        go(a, polar(125, 1.9));
        go(a, { x: 0, z: from.r + 1.2 }, () => { a.carry = null; for (const [isle, keys] of far) sail(from, isle, color, () => keys.forEach(land)); });
        go(a, polar(125, 1.9));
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
      a.bubble.dataset.off = '0';
      a.timer = setTimeout(() => { a.bubble.dataset.off = '1'; a.bubble.hidden = true; }, 7000);
      redraw();
    },
  };
  daylight();
  api.setMembers([]);
  resize();
  new ResizeObserver(resize).observe(canvas.parentElement);
  run();
  return api;
}
