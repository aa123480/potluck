import { createIsland, islandName, islandOf, seatColor } from './island.js';
import { canSeal, newKey, openEvent, openResponse, sealRequest } from './seal.mjs';
import { capacity, splitPlan, whoCanHelp } from './plan.mjs';
import { startDemo } from './demo.js';

const $ = (s) => document.querySelector(s);
const island = createIsland($('#island'), $('#labels'));
const origin = location.origin;
const windows = /Windows/.test(navigator.userAgent);

/** Build DOM without ever parsing room text as HTML. */
function h(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false || v === null) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class' || k.includes('-') || k === 'for' || k === 'role') e.setAttribute(k, v);
    else e[k] = v;
  }
  e.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return e;
}
const store = {
  get(code) { try { return localStorage.getItem(`potluck:${code}`); } catch { return null; } },
  set(code, token) { try { token ? localStorage.setItem(`potluck:${code}`, token) : localStorage.removeItem(`potluck:${code}`); } catch { /* private window */ } },
  key(code) { try { return localStorage.getItem(`potluck-key:${code}`) ?? ''; } catch { return ''; } },
  setKey(code, key) { try { if (key) localStorage.setItem(`potluck-key:${code}`, key); } catch { /* private window */ } },
};
let toastTimer;
function toast(text) { clearTimeout(toastTimer); $('#toast').textContent = text; toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, 5000); }
async function copy(text, done = 'Copied') { try { await navigator.clipboard.writeText(text); toast(done); } catch { showDialog('Copy this', h('textarea', { readOnly: true, rows: 5, value: text, 'aria-label': 'Text to copy' })); } }
const time = (ts) => { const d = new Date(ts); return d.toLocaleString([], { hour: '2-digit', minute: '2-digit', ...(d.toDateString() !== new Date().toDateString() && { month: 'short', day: 'numeric' }) }); };
const size = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

let session = null; // { code, token, key, abort } or, in the demo, { demo, abort }
let state = null;
async function api(method, path, body) {
  let res;
  const used = session;
  if (used?.demo) return used.demo.request(method, path, body);
  const sent = used?.key && body !== undefined ? await sealRequest(used.key, used.code, method, path, body) : body;
  try {
    res = await fetch(path, { method, body: sent && JSON.stringify(sent), headers: { 'Content-Type': 'application/json', ...(used && { Authorization: `Bearer ${used.token}` }) } });
  } catch { throw new Error('Could not reach the server. Check your connection.'); }
  const value = await res.json().catch(() => ({}));
  if (res.status === 401 && used && used === session) leave('You are no longer connected to this island. Join again to continue.');
  if (!res.ok) throw new Error(value.error ?? 'Something went wrong.');
  return used?.key ? openResponse(used.key, used.code, method, path, value) : value;
}
const attempt = (action) => async (...args) => { try { return await action(...args); } catch (e) { toast(e.message); } };

// ---------- start screens ----------
function showStart(form, lead, error) {
  document.body.dataset.screen = 'start';
  document.title = 'Potluck';
  $('#demo-bar').hidden = true;
  for (const s of ['#hud', '#panel']) $(s).hidden = true;
  $('#start').hidden = false;
  for (const f of ['join', 'create', 'code']) $(`#${f}-form`).hidden = f !== form;
  $('#start-lead').textContent = lead ?? 'Hand your agent’s context to a teammate’s agent, even after your usage runs out.';
  $('#start-error').textContent = error ?? '';
  $('#start-error').hidden = !error;
  $(`#${form}-form input`)?.focus();
  if (form === 'create') askOwner();
}
/** A private server lets only its owner start teams. */
const isPrivate = () => fetch('/api/server').then((r) => (r.ok ? r.json() : {})).then((r) => r.private === true).catch(() => false);
async function askOwner() {
  const owned = await isPrivate();
  $('#owner-key').hidden = !owned;
  $('#owner-key input').disabled = !owned;
}
function leave(error) {
  const { code } = session;
  session.abort.abort();
  store.set(code, null);
  session = state = null;
  $('#dialog').close();
  island.setMembers([]);
  island.setHandoffs([]);
  history.replaceState(null, '', `#join=${code}`);
  route(error);
}
async function route(error) {
  const [, kind, raw, linkKey] = location.hash.match(/^#(join|room)=([A-Za-z0-9]{1,20})(?:\.([\w-]{43}))?$/) ?? [];
  const code = raw?.toUpperCase();
  if (linkKey) store.setKey(code, linkKey);
  const key = linkKey ?? (code ? store.key(code) : '');
  if (session?.code && session.code === code) return;
  if (session?.demo && location.hash === '#demo') return;
  if (session) { session.abort.abort(); session = state = null; island.setMembers([]); island.setHandoffs([]); $('#dialog').close(); }
  if (location.hash === '#demo') return enterDemo();
  if (!code) return (await isPrivate()) ? showStart('code', 'This server is private. Open or paste the invite link you were sent.', error) : showStart('create', undefined, error);
  const token = store.get(code);
  if (token) return enter(code, token, key);
  try {
    const room = await api('GET', `/api/rooms/${code}`);
    if (room.encrypted && !canSeal()) return showStart('code', undefined, 'This team is encrypted. Open its https link to join.');
    if (room.encrypted && !key) return showStart('code', undefined, 'This team is encrypted. Paste the whole invite link, not just the code.');
    showStart('join', `Join ${room.members.join(', ')} on “${room.name}”.`, error);
    Object.assign($('#join-form').dataset, { code, key: room.encrypted ? key : '' });
  } catch (e) { showStart('code', undefined, e.message); }
}
const showRoom = () => {
  $('#start').hidden = true;
  document.body.dataset.screen = 'room';
  for (const s of ['#hud', '#panel']) $(s).hidden = false;
};
function enterDemo() {
  session = { abort: new AbortController() };
  $('#demo-bar').hidden = false;
  $('#offline').hidden = true;
  showRoom();
  session.demo = startDemo(apply, session.abort.signal);
}
function enter(code, token, key = '') {
  session = { code, token, key, abort: new AbortController() };
  store.set(code, token);
  store.setKey(code, key);
  // Replace a link that carries the key, so the key does not stay in the address bar.
  if (location.hash !== `#room=${code}`) history[location.hash.includes('.') ? 'replaceState' : 'pushState'](null, '', `#room=${code}`);
  showRoom();
  stream(session);
}
function onSubmit(form, action) {
  $(form).addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = e.submitter ?? e.target.querySelector('.primary');
    button.disabled = true;
    try { await action(Object.fromEntries(new FormData(e.target)), e.target); } catch (err) { $('#start-error').textContent = err.message; $('#start-error').hidden = false; }
    button.disabled = false;
  });
}
onSubmit('#create-form', async (data) => {
  const key = canSeal() ? newKey() : '';
  const r = await api('POST', '/api/rooms', { ...data, encrypted: Boolean(key) });
  enter(r.code, r.token, key);
});
onSubmit('#join-form', async (data, form) => { const r = await api('POST', `/api/rooms/${form.dataset.code}/join`, data); enter(r.code, r.token, form.dataset.key); });
onSubmit('#code-form', async ({ code }) => {
  const pasted = code.match(/#(?:join|room)=([A-Za-z0-9]+(?:\.[\w-]{43})?)/)?.[1];
  const hash = `#join=${pasted ?? code.trim().toUpperCase()}`;
  if (location.hash === hash) await route(); else location.hash = hash;
});

// ---------- live updates ----------
async function* readEvents(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      let timer;
      const quiet = new Promise((_, no) => { timer = setTimeout(() => no(new Error('quiet')), 45_000); });
      const { value, done } = await Promise.race([reader.read(), quiet]).finally(() => clearTimeout(timer));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split('\n\n');
      buffer = frames.pop();
      for (const f of frames) if (f.startsWith('data: ')) yield JSON.parse(f.slice(6));
    }
  } finally { reader.cancel().catch(() => {}); }
}
async function stream(mine) {
  for (let wait = 500; session === mine;) {
    try {
      const res = await fetch('/api/events', { method: 'POST', headers: { Authorization: `Bearer ${mine.token}` }, signal: mine.abort.signal });
      if (session !== mine) return;
      if (res.status === 401) return leave('You are no longer connected to this island. Join again to continue.');
      if (!res.ok) throw new Error();
      for await (const event of readEvents(res.body)) {
        if (session !== mine) return;
        wait = 500;
        $('#offline').hidden = true;
        if (event.type === 'snapshot' && event.room.encrypted && !mine.key) {
          mine.abort.abort();
          session = null;
          return showStart('code', undefined, 'This team is encrypted. Paste the whole invite link to read it.');
        }
        const readable = mine.key ? await openEvent(mine.key, mine.code, event) : event;
        if (session !== mine) return;
        apply(readable);
      }
    } catch { /* retry below */ }
    if (session !== mine) return;
    $('#offline').hidden = false;
    await new Promise((r) => setTimeout(r, wait));
    wait = Math.min(wait * 2, 10_000);
  }
}
const put = (list, item) => { const i = list.findIndex((x) => x.id === item.id); if (i < 0) list.push(item); else list[i] = item; };
function apply(e) {
  if (e.type === 'snapshot') {
    state = e;
    island.setMembers(e.members, e.you);
    island.setHandoffs(e.handoffs);
    renderRoom(); renderLifeboat(); renderHandoffs(); renderMessages(); renderTeam();
    return;
  }
  if (!state) return;
  if (e.type === 'packed') { packs.get(e.id)?.(e.draft); return; }
  if (e.type === 'room') { state.room = e.room; renderRoom(); }
  if (e.type === 'member') {
    const known = state.members.some((m) => m.id === e.member.id);
    put(state.members, e.member);
    island.setMembers(state.members, state.you);
    renderTeam(); renderRoom(); renderLifeboat();
    if (!known) { renderHandoffs(); renderMessages(); }
  }
  if (e.type === 'message') {
    state.messages.push(e.message);
    if (e.message.from) island.say(e.message.from, e.message.text);
    if ($('#chat').hidden && e.message.from && e.message.from !== state.you) unread++;
    renderMessages();
  }
  if (e.type === 'handoff') {
    const before = state.handoffs.find((x) => x.id === e.handoff.id);
    put(state.handoffs, e.handoff);
    if (!before) {
      island.sent(e.handoff);
      if (e.handoff.to.some((t) => t.member === state.you)) announce(`${nameOf(e.handoff.from)} sent you context: ${e.handoff.title}`);
    } else for (const t of e.handoff.to) {
      const was = before.to.find((x) => x.member === t.member)?.status;
      if (was === t.status) continue;
      if (was === 'waiting') island.picked(e.handoff, t.member);
      if (t.status === 'done') island.done(t.member);
      if (e.handoff.from !== state.you || t.member === state.you) continue;
      if (t.status === 'done') announce(`${nameOf(t.member)} finished their part of “${e.handoff.title}”. ${t.note ?? ''}`);
      if (t.status === 'stuck') announce(`${nameOf(t.member)} is stuck on “${e.handoff.title}”. ${t.note ?? ''}`);
    }
    island.setHandoffs(state.handoffs);
    renderHandoffs();
  }
  if (e.type === 'handoff-deleted') { state.handoffs = state.handoffs.filter((x) => x.id !== e.id); island.setHandoffs(state.handoffs); renderHandoffs(); }
}

// ---------- alerts ----------
// Only live events are announced, so reconnecting never repeats old news.
const alerts = {
  get(name) { try { return localStorage.getItem(`potluck-${name}`) === '1'; } catch { return false; } },
  set(name, on) { try { localStorage.setItem(`potluck-${name}`, on ? '1' : '0'); } catch { /* private window */ } },
};
/** Only a voice that works offline: the others send the text to a company, which would undo the encryption. */
const offlineVoice = () => {
  const voices = (globalThis.speechSynthesis?.getVoices() ?? []).filter((v) => v.localService);
  return voices.find((v) => v.lang.startsWith(navigator.language.slice(0, 2))) ?? voices[0];
};
function announce(text) {
  text = text.trim();
  toast(text);
  if (alerts.get('notify') && document.hidden && globalThis.Notification?.permission === 'granted') {
    try { new Notification('Potluck', { body: text, icon: 'icon.svg', tag: text }).onclick = () => focus(); } catch { /* phones do not allow this */ }
  }
  const voice = alerts.get('speak') && offlineVoice();
  if (voice) speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(text), { voice, lang: voice.lang }));
}
async function setAlert(name, box) {
  let problem = '';
  if (box.checked && name === 'notify' && await Notification.requestPermission() !== 'granted') problem = 'Your browser is blocking notifications for this page.';
  if (box.checked && name === 'speak') {
    for (let i = 0; i < 10 && !offlineVoice(); i++) await new Promise((r) => setTimeout(r, 100)); // voices load late
    if (offlineVoice()) speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance('Updates will be read aloud.'), { voice: offlineVoice() }));
    else problem = 'This browser has no offline voice, so the text would leave your computer. Left off.';
  }
  if (problem) { box.checked = false; toast(problem); }
  alerts.set(name, box.checked);
}

// ---------- room ----------
let unread = 0;
const me = () => state.members.find((m) => m.id === state.you);
const member = (id) => state.members.find((m) => m.id === id);
const nameOf = (id) => member(id)?.name ?? 'Someone';
const AGENT = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', copilot: 'Copilot', cursor: 'Cursor', other: 'An agent' };
function chip(id) {
  const m = member(id);
  const swatch = h('i', { 'aria-hidden': 'true' });
  swatch.style.background = seatColor(m?.seat ?? 7).main;
  return h('span', { class: 'chip' }, swatch, nameOf(id));
}
function renderRoom() {
  const { room } = state;
  document.title = `${room.name} · Potluck`;
  $('#room-name').textContent = room.name;
  $('#room-goal').replaceChildren(room.goal, room.goal && room.repo ? ' · ' : '', room.repo ? h('a', { href: room.repo, target: '_blank', rel: 'noopener noreferrer' }, room.repo.replace(/^https?:\/\/(www\.)?/, '')) : '');
  $('#out-button').setAttribute('aria-pressed', me().outOfUsage);
  $('#out-button').textContent = me().outOfUsage ? 'I have usage again' : 'I’m out of usage';
  $('#connect-button').textContent = me().linked ? 'My computer' : 'Connect my computer';
}
/** Offered to its owner when their usage has run out. */
function renderLifeboat() {
  const { outOfUsage, linked, working, widget } = me();
  const reachable = working || widget;
  $('#lifeboat').replaceChildren(...(outOfUsage && state.members.length > 1 ? [h('div', { class: 'lifeboat' }, h('h2', {}, 'You’re out of usage'),
    h('p', {}, reachable ? 'Pack up your last session and hand it over. This uses no AI.' : linked ? 'Open the Potluck widget, or your agent in the project folder, to pack up from here, or run the share command.' : 'Connect your computer to hand over your last session without any AI.'),
    reachable ? h('button', { class: 'primary', onclick: attempt(packUp) }, 'Pack up my session') : h('button', { onclick: () => actions.connect() }, linked ? 'Show the command' : 'Connect my computer'))] : []));
}
const packs = new Map(); // request id -> resolve
async function packUp(e) {
  const button = e.currentTarget;
  button.disabled = true;
  button.textContent = 'Packing…';
  try {
    const { id } = await api('POST', '/api/pack');
    const draft = await new Promise((yes, no) => { packs.set(id, yes); setTimeout(() => no(new Error('Your computer did not answer. Run the share command instead.')), 40_000); }).finally(() => packs.delete(id));
    if (draft.error) throw new Error(draft.error);
    sendDialog(draft);
  } finally { button.disabled = false; button.textContent = 'Pack up my session'; }
}
/** "By ship from Claude island to Gemini island", when a handoff crosses the water. */
function voyage(x) {
  const isle = (id) => islandOf(member(id)?.agent);
  const from = isle(x.from);
  const to = [...new Set(x.to.map((t) => isle(t.member)))].filter((k) => k !== from);
  return to.length ? `Shipped from ${islandName(from)} to ${to.map(islandName).join(' and ')}` : '';
}
const STATUS = { waiting: 'Waiting', picked: 'Picked up', stuck: 'Stuck', done: 'Done' };
function renderHandoffs() {
  const list = [...state.handoffs].reverse();
  const waiting = list.filter((x) => x.to.some((t) => t.member === state.you && t.status === 'waiting')).length;
  $('#waiting-count').textContent = waiting;
  $('#waiting-count').hidden = !waiting;
  $('#handoff-list').replaceChildren(...(list.length ? list.map(handoffCard) : [h('div', { class: 'empty' },
    h('p', {}, state.members.length < 2 ? 'You’re the only one here. Invite your team first.' : 'No context has been shared yet.'),
    h('p', {}, me().linked ? 'In your project folder, run the share command or ask your agent to share with Potluck.' : 'Connect your computer so Potluck can pack up your session and code changes for you.'))]));
}
function handoffCard(x) {
  const mine = x.to.find((t) => t.member === state.you);
  const prompt = `Use Potluck to get handoff #${x.id} from ${nameOf(x.from)}, read it, then continue with my part.`;
  return h('article', { class: `handoff${mine && mine.status !== 'done' ? ' mine' : ''}` },
    h('header', {}, h('h2', {}, `#${x.id} ${x.title}`), h('p', {}, chip(x.from), x.agent ? ` using ${AGENT[x.agent]}` : '', ' · ', h('time', { dateTime: new Date(x.ts).toISOString() }, time(x.ts)))),
    h('ul', { class: 'parts' }, x.to.map((t) => h('li', {}, chip(t.member), h('span', { class: `status ${t.status}` }, STATUS[t.status]), t.part && h('p', {}, t.part), t.note && h('p', { class: `note ${t.status}` }, linked(t.note))))),
    voyage(x) && h('p', { class: 'meta' }, voyage(x)),
    h('p', { class: 'meta' }, [x.branch, x.files.length ? `${x.files.length} file${x.files.length > 1 ? 's' : ''}` : '', size(x.size)].filter(Boolean).join(' · ')),
    h('div', { class: 'actions' },
      mine && mine.status !== 'done' && (me().linked ? h('button', { class: 'primary', onclick: () => copy(prompt, 'Copied. Paste it into your agent.') }, 'Copy prompt for my agent') : h('button', { class: 'primary', onclick: attempt(() => read(x, true)) }, 'Open my context')),
      h('button', { onclick: attempt(() => read(x)) }, 'Read'),
      mine && mine.status !== 'done' && h('button', { onclick: () => statusDialog(x, 'done') }, 'Mark done'),
      mine && mine.status !== 'done' && mine.status !== 'stuck' && h('button', { onclick: () => statusDialog(x, 'stuck') }, 'I’m stuck'),
      x.from === state.you && h('button', { class: 'plain', onclick: () => confirmDialog(`Delete #${x.id}?`, 'The context and its files will be removed for everyone.', 'Delete', () => api('DELETE', `/api/handoffs/${x.id}`)) }, 'Delete')));
}
function statusDialog(x, status) {
  const done = status === 'done';
  showDialog(done ? `Finish #${x.id}` : `Stuck on #${x.id}`, h('form', { onsubmit: attempt(async (e) => {
    e.preventDefault();
    await api('POST', `/api/handoffs/${x.id}/status`, { status, note: e.target.elements.note.value });
    $('#dialog').close();
  }) },
  h('label', {}, done ? 'What did you do? (optional)' : `What does ${nameOf(x.from)} need to know?`, h('textarea', { name: 'note', rows: 3, maxLength: 1000, required: !done, placeholder: done ? 'Where it is, and anything left out' : 'What is in the way, and what would help' })),
  h('button', { class: 'primary' }, done ? 'Mark done' : 'Tell the team')));
}
async function read(x, pick) {
  const { packet } = await api('GET', `/api/handoffs/${x.id}`);
  if (pick) await api('POST', `/api/handoffs/${x.id}/status`, { status: 'picked' });
  const part = x.to.find((t) => t.member === state.you)?.part;
  const full = `Context from ${nameOf(x.from)}: ${x.title}\n${part ? `\nMy part: ${part}\n` : ''}\n${packet.body}`;
  const save = (name, blob) => { const a = h('a', { href: URL.createObjectURL(blob), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000); };
  showDialog(`#${x.id} ${x.title}`,
    h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => copy(full, 'Copied. Paste it into your agent.') }, 'Copy all'),
      packet.files.map((f) => h('button', { onclick: () => save(f.name, new Blob([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))])) }, `Download ${f.name}`))),
    h('pre', { class: 'packet', tabIndex: 0 }, packet.body));
}
/** Text with http(s) links made clickable. */
const linked = (text) => text.split(/(https?:\/\/[^\s<>"')\]]+)/).map((s, i) => (i % 2 ? h('a', { href: s, target: '_blank', rel: 'noopener noreferrer' }, s) : s));
function renderMessages() {
  if (!$('#chat').hidden) unread = 0;
  $('#chat-count').textContent = unread;
  $('#chat-count').hidden = !unread;
  const list = $('#messages');
  const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  list.replaceChildren(...state.messages.map((m) => h('li', { class: m.kind },
    h('p', { class: 'by' }, m.from ? chip(m.from) : 'Potluck', m.via === 'agent' && ' · from their computer', ' · ', h('time', { dateTime: new Date(m.ts).toISOString() }, time(m.ts))), h('p', {}, linked(m.text)))));
  if (atEnd) list.scrollTop = list.scrollHeight;
}
function renderTeam() {
  $('#team').replaceChildren(...state.members.map((m) => h('article', { class: 'mate' }, h('h2', {}, chip(m.id)),
    h('p', {}, m.outOfUsage ? 'Out of usage' : m.working ? `${AGENT[m.agent] ?? 'Agent'} session open` : m.online ? 'Online' : `Away since ${time(m.seenAt)}`, m.linked ? '' : ' · computer not connected'),
    m.usage && h('p', {}, `${m.usage.pct}% of their 5-hour Claude limit used${m.usage.resetsAt ? `, resets ${time(m.usage.resetsAt)}` : ''}`.replace('their', m.id === state.you ? 'your' : 'their')),
    m.id === state.you ? h('label', {}, 'Your island', h('select', { onchange: attempt((e) => api('PATCH', '/api/me', { agent: e.target.value })) },
      ['claude', 'codex', 'gemini', 'copilot', 'other'].map((k) => h('option', { value: k, selected: k === islandOf(m.agent) }, islandName(k))))) : h('p', {}, islandName(m.agent)),
    m.git && h('p', {}, `On ${m.git.branch || 'a detached commit'}${m.git.ahead ? `, ${m.git.ahead} commit${m.git.ahead > 1 ? 's' : ''} not pushed` : ''}`),
    m.git?.changed.length > 0 && h('ul', { class: 'files' }, m.git.changed.slice(0, 8).map((f) => h('li', {}, f)), m.git.changed.length > 8 && h('li', {}, `and ${m.git.changed.length - 8} more`)))),
  h('p', { class: state.room.encrypted ? 'meta' : 'warn' }, state.room.encrypted ? 'Encrypted: the server cannot read handoffs, messages or file names.' : 'Not encrypted: whoever runs this server can read what you share.'),
  h('fieldset', { class: 'alerts' }, h('legend', {}, 'When context arrives, or someone finishes or gets stuck on yours'),
    globalThis.Notification && h('label', { class: 'tick' }, h('input', { type: 'checkbox', checked: alerts.get('notify'), onchange: (e) => setAlert('notify', e.target) }), 'Notify me while I’m in another tab'),
    globalThis.speechSynthesis && h('label', { class: 'tick' }, h('input', { type: 'checkbox', checked: alerts.get('speak'), onchange: (e) => setAlert('speak', e.target) }), 'Read it aloud')),
  h('button', { onclick: editRoom }, 'Edit team details'));
}
const tabs = [...document.querySelectorAll('[role=tab]')];
function select(tab, focus) {
  for (const t of tabs) { const on = t === tab; t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1; $(`#${t.getAttribute('aria-controls')}`).hidden = !on; }
  if (focus) tab.focus();
  if (tab.id === 'tab-chat' && state) { renderMessages(); $('#messages').scrollTop = $('#messages').scrollHeight; }
}
for (const [i, t] of tabs.entries()) {
  t.addEventListener('click', () => select(t));
  t.addEventListener('keydown', (e) => { const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (by) select(tabs[(i + by + tabs.length) % tabs.length], true); });
}
$('#message-form').addEventListener('submit', attempt(async (e) => {
  e.preventDefault();
  const text = $('#message').value;
  if (!text.trim()) return;
  await api('POST', '/api/messages', { text });
  if ($('#message').value === text) $('#message').value = ''; // keep the draft if sending failed or typing continued
}));
$('#message').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#message-form').requestSubmit(); } });

// ---------- dialogs ----------
function showDialog(title, ...content) {
  const d = $('#dialog');
  d.replaceChildren(h('header', {}, h('h2', { id: 'dialog-title' }, title), h('button', { class: 'plain', onclick: () => d.close() }, 'Close')), ...content.flat().filter(Boolean));
  if (!d.open) d.showModal();
  d.scrollTop = 0;
}
const confirmDialog = (title, text, label, action) => showDialog(title, h('p', {}, text), h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: attempt(async () => { await action(); $('#dialog').close(); }) }, label)));
const command = (text) => h('div', { class: 'command' }, h('code', {}, text), h('button', { onclick: () => copy(text) }, 'Copy'));
function editRoom() {
  const { name, goal, repo } = state.room;
  showDialog('Team details', h('form', { onsubmit: attempt(async (e) => { e.preventDefault(); await api('PATCH', '/api/room', Object.fromEntries(new FormData(e.target))); $('#dialog').close(); }) },
    h('label', {}, 'Team name', h('input', { name: 'name', value: name, maxLength: 60, required: true })), h('label', {}, 'What are you building?', h('input', { name: 'goal', value: goal, maxLength: 500 })),
    h('label', {}, 'GitHub repo', h('input', { name: 'repo', type: 'url', value: repo, maxLength: 300 })), h('button', { class: 'primary' }, 'Save')));
}
const SHARE = 'node "$HOME/.potluck/potluck.mjs" share --out';
const actions = {
  'to-create': () => { history.replaceState(null, '', location.pathname); showStart('create'); },
  'to-code': () => showStart('code'),
  demo() { location.hash = 'demo'; },
  'leave-demo'() { history.replaceState(null, '', location.pathname); route(); },
  invite() {
    if (session.demo) return realTeam();
    const link = `${origin}/#join=${session.code}${session.key ? `.${session.key}` : ''}`;
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    showDialog('Invite your team', local && h('p', { class: 'warn' }, 'This link only works on this computer. Open Potluck through the network address printed where you started it, or an HTTPS tunnel, then invite from there.'),
      h('p', {}, 'Anyone with this link can join and read everything shared here. There is room for 8.'),
      session.key ? h('p', {}, 'Send all of it: the end of the link is your team’s key.') : h('p', { class: 'warn' }, 'This team is not encrypted. Start a new one from an https address to encrypt it.'), command(link));
  },
  connect: attempt(async () => {
    if (session.demo) return realTeam();
    if (me().linked) {
      showDialog('My computer', h('p', {}, 'Connected. In your project folder, hand over your last session with:'), command(SHARE),
        h('p', {}, 'Name people and their parts by adding, for example:'), command(`--part "${state.members.find((m) => m.id !== state.you)?.handle ?? 'ben'}=finish the login page"`),
        h('p', {}, 'You’ll see what will be sent before it goes.'),
        h('div', { class: 'actions' }, h('button', { onclick: attempt(() => link()) }, 'Connect a different one'), h('button', { class: 'plain', onclick: () => confirmDialog('Disconnect your computer?', 'Your agent will stop seeing the team until you connect again.', 'Disconnect', () => api('DELETE', '/api/link')) }, 'Disconnect')));
    } else await link();
  }),
  'toggle-out': attempt(async () => {
    const out = !me().outOfUsage;
    await api('PATCH', '/api/me', { outOfUsage: out });
  }),
  send: () => sendDialog(),
};
const realTeam = () => showDialog('This is the demo', h('p', {}, 'Your teammates here are made up. Start a real team to invite people and connect your computer.'),
  h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: actions['leave-demo'] }, 'Start a real team')));
function sendDialog(draft) {
    const others = state.members.filter((m) => m.id !== state.you);
    const steps = draft?.steps ?? [];
    const helpers = whoCanHelp(others);
    const box = (form, kind, m) => form.elements[`${kind}-${m.id}`];
    /** Share the open steps of the plan among whoever is ticked, until someone edits a part by hand. */
    const share = (form) => {
      if (!steps.length || form.dataset.edited) return;
      const parts = new Map(splitPlan(steps, others.filter((m) => box(form, 'to', m).checked)).map((p) => [p.member, p.part]));
      for (const m of others) box(form, 'part', m).value = parts.get(m.id) ?? '';
    };
    if (!others.length) return actions.invite();
    showDialog(draft ? 'Check and send' : 'Send context',
      draft && h('p', {}, 'This is exactly what your team will be able to read. Edit anything you don’t want to share.'),
      draft?.warnings.map((w) => h('p', { class: 'warn' }, w)),
      me().linked && !draft && h('details', {}, h('summary', {}, 'Send my last session instead'), h('p', {}, 'Run this in your project folder. It works even when you’re out of usage.'), command(SHARE)),
      h('form', { onsubmit: attempt(async (e) => {
        e.preventDefault();
        const form = e.target;
        const to = others.filter((m) => form.elements[`to-${m.id}`].checked).map((m) => ({ member: m.id, part: form.elements[`part-${m.id}`].value }));
        const files = [...form.elements.files.files];
        const packed = (draft?.files ?? []).filter((_, i) => form.elements[`packed-${i}`].checked);
        if (files.reduce((n, f) => n + f.size, 0) > 12 * 1024 * 1024) throw new Error('Those files are over 12 MB together. Push large files to the repo instead.');
        const encode = (f) => new Promise((yes, no) => { const r = new FileReader(); r.onload = () => yes(r.result.split(',')[1] ?? ''); r.onerror = () => no(new Error(`Could not read ${f.name}.`)); r.readAsDataURL(f); });
        const button = form.querySelector('.primary');
        button.disabled = true;
        try {
          await api('POST', '/api/handoffs', { title: form.elements.title.value, body: form.elements.body.value, to,
            files: [...packed, ...await Promise.all(files.map(async (f) => ({ name: f.name, data: await encode(f) })))],
            ...(draft && { agent: draft.agent, branch: draft.branch, commit: draft.commit, auto: true }) });
        } finally { button.disabled = false; }
        $('#dialog').close();
      }) },
      h('label', {}, 'Title', h('input', { name: 'title', maxLength: 120, required: true, value: draft?.title ?? '' })),
      h('label', {}, 'Context', h('textarea', { name: 'body', rows: draft ? 12 : 6, required: true, value: draft?.body ?? '', placeholder: 'What is done, what is left, and anything they need to know' })),
      h('fieldset', {}, h('legend', {}, 'Who finishes what'), steps.length > 0 && h('p', { class: 'meta' }, 'The open steps of your plan are shared out. People with more usage left get more. Change anything you like.'),
        others.map((m) => h('div', { class: 'who' }, h('label', {}, h('input', { type: 'checkbox', name: `to-${m.id}`, checked: helpers.includes(m), onchange: (e) => share(e.target.form) }), h('span', { class: 'mate-why' }, chip(m.id), h('small', {}, capacity(m).why))),
          h('input', { name: `part-${m.id}`, maxLength: 1000, placeholder: 'Their part', 'aria-label': `Part for ${m.name}`, oninput: (e) => { e.target.form.dataset.edited = '1'; } })))),
      draft?.files.map((f, i) => h('label', { class: 'tick' }, h('input', { type: 'checkbox', name: `packed-${i}`, checked: true }), `Include ${f.name} (${size(f.data.length * 0.75)})`)),
      h('label', {}, draft?.files.length ? 'More files' : 'Files', h('input', { name: 'files', type: 'file', multiple: true })),
      h('button', { class: 'primary' }, 'Send')));
    share($('#dialog form'));
}
async function link() {
  const { pair } = await api('POST', '/api/pair');
  const invite = `${pair}${session.key ? `.${session.key}` : ''}`;
  const join = (boat) => `node "$HOME/.potluck/potluck.mjs" join ${origin} ${invite}${boat ? ' --lifeboat' : ''}`;
  const file = (name) => `-o "$HOME/.potluck/${name}" ${origin}/${name}`;
  const second = h('div', {}, command(join(true)));
  let boat = true;
  const inWidget = () => { location.href = `potluck://join?server=${encodeURIComponent(origin)}&pair=${invite}${boat ? '&lifeboat=1' : ''}`; };
  showDialog('Connect my computer',
    h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: inWidget }, 'Open in the Potluck widget')),
    h('p', {}, 'The widget shows your Claude usage on your desktop and hands your session over when it runs out. No widget? Run both lines in your project folder. You need Node 22 or newer.'),
    command(`${windows ? 'curl.exe' : 'curl'} -fsSL --create-dirs ${file('potluck.mjs')} ${file('seal.mjs')}`), second,
    h('label', { class: 'tick' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { boat = e.target.checked; second.replaceChildren(command(join(boat))); } }), 'Let me pack up my session from this page when my usage runs out'),
    h('p', {}, session.key ? 'The packed session is encrypted on its way to you. The join line holds your team’s key, so don’t post it anywhere.' : 'Leave that off if you don’t trust whoever runs this Potluck server: the packed session passes through it for you to review.'),
    h('details', {}, h('summary', {}, 'Get Potluck from GitHub instead of this server'), command(`npx -y github:aa123480/potluck join ${origin} ${invite}`)),
    h('p', {}, 'The second line prints how to add Potluck to Claude Code, Codex, Gemini or Copilot. The code works once, for 15 minutes.'),
    h('p', {}, 'Your AI login stays on your computer. While your agent is open, teammates can see your branch and the names of files you’re changing.'));
}
document.addEventListener('click', (e) => { const name = e.target.closest?.('[data-do]')?.dataset.do; if (name) actions[name](); });
addEventListener('hashchange', () => route());
route();
