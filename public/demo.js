// The demo: a pretend server inside this page, with made-up teammates who answer. Nothing leaves the browser.
const PLAN = ['Validate the email field', 'Show an error for a wrong password', 'Write tests for signing in', 'Add a "Sign out" button'];
const DRAFT = `## Code

- Branch: \`login\`
- Uncommitted: \`src/login.js\`, \`src/session.js\`

## Plan at the end of the session

- [x] Build the login form
- [x] Store sessions in the database
${PLAN.map((s) => `- [ ] ${s}`).join('\n')}

## First request

**Person:**

Build the login page. Use sessions, not JWT, so that signing out works at once.

## Conversation

**Agent:**

The form is built and signing in works. Next I will validate the email field.`;

export function startDemo(emit, signal) {
  const now = Date.now();
  const git = (branch, ...changed) => ({ branch, commit: 'a1b2c3d Add login form', ahead: 0, changed });
  const person = (id, name, seat, agent, more) => ({ id, name, handle: id, seat, agent, online: true, working: true, linked: true, widget: false, outOfUsage: false, usage: null, git: null, seenAt: now, ...more });
  const members = [
    person('you', 'Alex', 0, 'claude', { usage: { pct: 91, resetsAt: now + 7_200_000 }, git: git('login', 'src/login.js', 'src/session.js') }),
    person('ben', 'Ben', 1, 'claude', { usage: { pct: 20, resetsAt: now + 9_000_000 }, git: git('map', 'src/map.js') }),
    person('cy', 'Cy', 2, 'codex', { git: git('api', 'server/routes.js') }),
    person('dee', 'Dee', 3, 'gemini', { outOfUsage: true, working: false }),
  ];
  const room = { code: 'DEMO', name: 'Demo team', goal: 'A map of quiet places to study', repo: '', encrypted: true };
  const packets = { 1: { body: 'The API is ready:\n\n- `GET /places` returns every place\n- `POST /places` adds one\n\nWhat is left is showing them on the map.', files: [] } };
  const handoffs = [{
    id: 1, ts: now - 240_000, from: 'cy', title: 'Places API', agent: 'codex', branch: 'api', commit: '', auto: false, size: 2100, files: [],
    to: [{ member: 'you', part: 'Show the places on the map', status: 'waiting', ts: now }, { member: 'ben', part: 'Write the empty state', status: 'done', note: 'Done, pushed to main.', ts: now }],
  }];
  const messages = [
    { id: 'a', ts: now - 300_000, from: 'ben', kind: 'chat', via: 'web', text: 'Morning! I have the map, who takes login?' },
    { id: 'b', ts: now - 280_000, from: 'you', kind: 'chat', via: 'web', text: 'Me' },
  ];
  let ids = 1;
  let answered = false;
  const say = (event) => { if (!signal.aborted) emit(structuredClone(event)); };
  const later = (seconds, action) => { const timer = setTimeout(action, seconds * 1000); signal.addEventListener('abort', () => clearTimeout(timer)); };
  const post = (from, text, kind = 'chat') => { const message = { id: `m${ids++}`, ts: Date.now(), from, kind, via: 'web', text }; messages.push(message); say({ type: 'message', message }); };
  const mark = (h, id, status, note = '') => {
    if (!handoffs.includes(h)) return;
    Object.assign(h.to.find((t) => t.member === id), { status, note, ts: Date.now() });
    say({ type: 'handoff', handoff: h });
  };
  const you = members[0];

  function request(method, path, body = {}) {
    const [, id, status] = path.match(/^\/api\/handoffs\/(\d+)(\/status)?$/) ?? [];
    const h = handoffs.find((x) => x.id === Number(id));
    const call = `${method} ${path}`;
    if (call === 'PATCH /api/me') {
      if ('outOfUsage' in body) you.usage = { ...you.usage, pct: body.outOfUsage ? 100 : 3 };
      Object.assign(you, body);
      say({ type: 'member', member: you });
      if ('outOfUsage' in body) post(null, body.outOfUsage ? 'Alex is out of usage.' : 'Alex has usage again.', 'system');
      return you;
    }
    if (call === 'PATCH /api/room') { Object.assign(room, body); say({ type: 'room', room }); return room; }
    if (call === 'POST /api/messages') {
      if (!body.text?.trim()) throw new Error('Write a message first.');
      post('you', body.text.trim());
      if (!answered) { answered = true; later(2.5, () => post('ben', 'I’m only a demo, but your real team would see that straight away.')); }
      return {};
    }
    if (call === 'POST /api/pack') {
      later(0.9, () => say({ type: 'packed', id: 'p', draft: { title: 'Build the login page', body: DRAFT, steps: PLAN, files: [{ name: 'uncommitted.patch', data: btoa('+ const session = await signIn(email);\n') }], warnings: [], agent: 'claude', branch: 'login', commit: 'a1b2c3d Add login form' } }));
      return { id: 'p' };
    }
    if (call === 'POST /api/handoffs') {
      if (!body.to?.length) throw new Error('Choose who this is for.');
      const made = {
        id: Math.max(...handoffs.map((x) => x.id), 1) + 1, ts: Date.now(), from: 'you', title: body.title, agent: body.agent ?? '', branch: body.branch ?? '', commit: body.commit ?? '', auto: false,
        size: body.body.length, files: body.files.map((f) => ({ name: f.name, size: Math.floor(f.data.length * 0.75) })), to: body.to.map((t) => ({ ...t, status: 'waiting', note: '', ts: Date.now() })),
      };
      handoffs.push(made);
      packets[made.id] = { body: body.body, files: body.files };
      say({ type: 'handoff', handoff: made });
      made.to.forEach((t, i) => {
        if (members.find((m) => m.id === t.member).outOfUsage) return;
        later(4 + i * 2, () => mark(made, t.member, 'picked'));
        if (i === 1) later(11, () => mark(made, t.member, 'stuck', 'Should this work on phones too?'));
        later(i === 1 ? 20 : 13, () => mark(made, t.member, 'done', i === 1 ? 'Works on phones too. Tests pass.' : 'Works, and it’s pushed to login.'));
      });
      return made;
    }
    if (h && method === 'GET') return structuredClone({ handoff: h, packet: packets[h.id] });
    if (h && status) { mark(h, 'you', body.status, body.note); return h; }
    if (h && method === 'DELETE') { handoffs.splice(handoffs.indexOf(h), 1); say({ type: 'handoff-deleted', id: h.id }); return {}; }
    throw new Error('The demo can’t do that. Start a real team to try it.');
  }
  say({ type: 'snapshot', you: 'you', room, members, messages, handoffs });
  later(1.5, () => post('ben', 'Press “I’m out of usage”, then pack up your session. I’ll take over.'));
  return { request: async (...args) => structuredClone(request(...args) ?? {}) };
}
