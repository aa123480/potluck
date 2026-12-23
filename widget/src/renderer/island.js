'use strict';

// The Island tab: what Potluck has stored, what is about to leave, what teammates sent you, and connecting a project.
// Loaded before app.js and uses its helpers ($, esc, api, state) at run time.

let form = null; // the connect form while it is open: { text, invite, dir, lifeboat, error, busy }
let connected = null; // shown once after connecting: { name, agentCommand }

const teams = () => state.potluck.teams;
const names = (list) => (list.length < 3 ? list.join(' and ') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
const kb = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const seconds = (at) => Math.max(0, Math.ceil((at - Date.now()) / 1000));

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').textContent = ''), 4500);
}

const button = (label, act, data = {}, cls = '') =>
  `<button class="btn ${cls}" data-act="${act}" ${Object.entries(data).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ')}>${esc(label)}</button>`;

/** Takes over the small card while a handoff is about to leave or has arrived. Returns true if it did. */
function renderCardNews() {
  const leaving = teams().find((t) => t.departure);
  const arrived = teams().find((t) => t.incoming.some((h) => h.status === 'waiting'));
  $('art').classList.toggle('sailing', Boolean(leaving || arrived));
  const waiting = teams().reduce((n, t) => n + t.incoming.filter((h) => h.status === 'waiting').length, 0);
  $('waiting').textContent = waiting;
  $('waiting').hidden = !waiting;
  const news = leaving || arrived;
  $('controls').hidden = $('progBar').hidden = Boolean(news);
  $('cardActions').hidden = !news;
  if (!news) return false;
  let title, sub, actions;
  if (leaving) {
    const { at, to, error } = leaving.departure;
    title = 'Out of usage';
    sub = error ? `Could not send: ${error}` : at ? `Sailing to ${names(to)} in ${seconds(at)}s` : `Send your session to ${names(to)}?`;
    actions = button('Send now', 'send', { root: leaving.root }, 'primary') + button("Don't send", 'cancel', { root: leaving.root });
  } else {
    const h = arrived.incoming.find((x) => x.status === 'waiting');
    title = `${h.from} sent you context`;
    sub = h.part ? `Your part: ${h.part}` : h.title;
    actions = button('Pick up', 'pickUp', { root: arrived.root, id: h.id }, 'primary') + button('Details', 'details');
  }
  $('title').textContent = title;
  $('subtitle').textContent = $('subtitle').title = sub;
  $('statusDot').className = `dot ${leaving ? 'idle' : 'busy'}`;
  setHtml($('cardActions'), actions);
  return true;
}

/** Redraw only on change, so a click is never lost to a redraw. */
function setHtml(el, html) {
  if (el.__html !== html) el.innerHTML = el.__html = html;
}

function teamCard(t) {
  const data = { root: t.root };
  const mate = (m) => {
    const what = m.outOfUsage ? 'out of usage' : m.usage ? `${m.usage.pct}% used` : m.working ? 'agent open' : m.online ? 'online' : 'away';
    return `<li class="${m.outOfUsage ? 'cold' : ''}"><b>${esc(m.name)}</b><span>${what}</span></li>`;
  };
  const incoming = t.incoming.map((h) => `
    <div class="crate mine">
      <h3>#${h.id} ${esc(h.title)}</h3>
      <p>From ${esc(h.from)}${h.part ? `. Your part: ${esc(h.part)}` : ''}</p>
      <div class="actions">${button(h.status === 'waiting' ? 'Pick up' : 'Copy prompt again', 'pickUp', { ...data, id: h.id }, h.status === 'waiting' ? 'primary' : '')}${button('Mark done', 'finish', { ...data, id: h.id })}</div>
    </div>`).join('');

  let hold;
  if (t.departure) {
    const { at, to, error } = t.departure;
    hold = `<div class="crate leaving"><h3>Out of usage</h3><p>${error ? `Could not send: ${esc(error)}` : at ? `“${esc(t.pack.title)}” sails to ${esc(names(to))} in ${seconds(at)}s.` : `Send “${esc(t.pack.title)}” to ${esc(names(to))}?`}</p>
      <div class="actions">${button('Send now', 'send', data, 'primary')}${button("Don't send", 'cancel', data)}${button('Read it', 'read', data, 'plain')}</div></div>`;
  } else if (t.pack) {
    hold = `<div class="crate"><h3>${esc(t.pack.title)}</h3>
      <p>Stored ${fmtAgo(t.pack.at)} · ${kb(t.pack.size)}${t.pack.files.length ? ' with your uncommitted changes' : ''}</p>
      ${t.pack.warnings.map((w) => `<p class="warn">${esc(w)}</p>`).join('')}
      <div class="actions">${t.mates.length ? button('Send to my team', 'send', data) : ''}${button('Read it', 'read', data, 'plain')}</div></div>`;
  } else hold = `<p class="quiet">${esc(t.packError || 'Your session is stored here once you use Claude Code in this folder.')}</p>`;

  return `<section class="team">
    <h2><button data-act="web" data-url="${esc(`${t.server}/#room=${t.code}`)}" title="Open the island in your browser">${esc(t.name)}</button><span>${t.connected ? esc(t.project) : 'Reconnecting…'}</span></h2>
    ${incoming}${hold}
    ${t.sent ? `<p class="quiet">Sent #${t.sent.id} to ${esc(names(t.sent.to))} ${fmtAgo(t.sent.at)}.</p>` : ''}
    ${t.mates.length ? `<ul class="mates">${t.mates.map(mate).join('')}</ul>` : '<p class="quiet">Nobody else is here yet. Invite your team from the island page.</p>'}
  </section>`;
}

function connectForm() {
  const seen = [...new Set(sessions().map((s) => s.cwd).filter(Boolean))].slice(0, 8);
  const dirs = form.dir && !seen.includes(form.dir) ? [form.dir, ...seen] : seen;
  return `<form class="connect" id="connectForm">
    <h2><span>Connect a project</span></h2>
    ${form.invite ? `<p>Joining <b>${esc(form.invite.server)}</b>. Only continue if you trust this Potluck server.</p>`
      : `<label>On the island page choose <b>Connect my computer</b>, then paste the “join” line here.<input type="text" name="text" value="${esc(form.text)}" placeholder="node … join https://… CODE" /></label>`}
    <label>Project folder<select name="dir"><option value="">Choose…</option>${dirs.map((d) => `<option ${d === form.dir ? 'selected' : ''} title="${esc(d)}" value="${esc(d)}">${esc(d.split(/[\\/]/).slice(-2).join('/'))}</option>`).join('')}<option value="?">Another folder…</option></select></label>
    <label class="tick"><input type="checkbox" name="lifeboat" ${form.lifeboat ? 'checked' : ''} /> Let me pack up my session from the island page</label>
    <p class="quiet">At your Claude limit, your last session in this folder goes to your team after a one-minute countdown. Change that in Settings.</p>
    ${form.error ? `<p class="warn">${esc(form.error)}</p>` : ''}
    <div class="actions"><button class="btn primary" ${form.busy ? 'disabled' : ''}>${form.busy ? 'Connecting…' : 'Connect'}</button>${button('Cancel', 'closeForm', {}, 'plain')}</div>
  </form>`;
}

function renderIsland() {
  let html = '';
  if (connected) {
    html += `<div class="crate mine"><h3>Connected to ${esc(connected.name)}</h3><p>So Claude Code can pick up handoffs itself, run this line once in a terminal.</p>
      <div class="actions">${button('Copy the line', 'copyCommand', {}, 'primary')}${button('Close', 'closeConnected', {}, 'plain')}</div></div>`;
  }
  if (form) html += connectForm();
  else {
    html += teams().map(teamCard).join('');
    if (!teams().length) html += `<div class="empty"><p>Connect a project to a Potluck team. Your last session is then kept packed, and goes to your teammates when your Claude usage runs out.</p></div>`;
    html += `<div class="actions end">${button(teams().length ? 'Connect another project' : 'Connect a project', 'openForm', {}, teams().length ? 'plain' : 'primary')}</div>`;
  }
  setHtml($('viewIsland'), html);
}

async function openInvite(invite) {
  form = { text: '', invite, dir: '', lifeboat: invite.lifeboat, error: '', busy: false };
  if (!state.expanded) await setExpanded(true);
  setTab('island');
}

const islandActions = {
  openForm: () => (form = { text: '', invite: null, dir: '', lifeboat: true, error: '', busy: false }),
  closeForm: () => (form = null),
  closeConnected: () => (connected = null),
  copyCommand: async () => { await api.copy(connected.agentCommand); toast('Copied. Paste it into a terminal.'); },
  web: ({ url }) => api.openExternal(url),
  details: async () => { await setExpanded(true); setTab('island'); },
  read: async ({ root }) => { const error = await api.readPack(root); if (error) toast(error); },
  send: async ({ root }) => { const { error } = await api.potluck('send', root); toast(error || 'Sent. Your teammates can pick it up now.'); },
  cancel: async ({ root }) => { const { error } = await api.potluck('cancel', root); toast(error || 'Kept. You can still send it from the Island tab.'); },
  pickUp: async ({ root, id }) => { const { error } = await api.potluck('pickUp', root, Number(id)); toast(error || 'Saved in your project. The prompt for your agent is copied.'); },
  finish: async ({ root, id }) => { const { error } = await api.potluck('finish', root, Number(id)); if (error) toast(error); },
};

function wireIsland() {
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    e.preventDefault();
    b.disabled = true;
    try { await islandActions[b.dataset.act](b.dataset); } finally { b.disabled = false; }
    render();
  });
  const view = $('viewIsland');
  view.addEventListener('input', (e) => { if (e.target.name === 'text') form.text = e.target.value; });
  view.addEventListener('change', async (e) => {
    if (e.target.name === 'lifeboat') form.lifeboat = e.target.checked;
    if (e.target.name !== 'dir') return;
    form.dir = e.target.value === '?' ? (await api.chooseFolder()) || form.dir : e.target.value;
    view.__html = null;
    render();
  });
  view.addEventListener('submit', async (e) => {
    e.preventDefault();
    const invite = form.invite || (await api.parseInvite(form.text));
    form.error = !invite ? 'That is not a join line. Copy the second line from the island page.' : !form.dir ? 'Choose the project folder.' : '';
    if (form.error) return render();
    form.busy = true;
    render();
    const { result, error } = await api.potluck('join', { ...invite, dir: form.dir, lifeboat: form.lifeboat });
    if (error) Object.assign(form, { error, busy: false });
    else { connected = result; form = null; }
    render();
  });
  api.onPotluck((next) => { state.potluck = next; render(); });
  api.onInvite(openInvite);
  setInterval(() => { if (teams().some((t) => t.departure && t.departure.at)) render(); }, 1000);
}
