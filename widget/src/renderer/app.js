'use strict';

const $ = (id) => document.getElementById(id);
const api = window.widget;

const state = {
  env: { platform: '', hotkeyLabel: '' },
  data: null, // Claude Code sessions and token counts, from claudeData.js
  limits: { status: 'loading' }, // your plan's real limits, from limits.js
  settings: null,
  expanded: false,
  tab: 'island',
  potluck: { out: null, teams: [] }, // your teams, from harbor.mjs
  selectedId: null, // session picked with ‹ ›; null = follow the most active one
  pickedAt: 0,
};

const FOLLOW_AFTER_MS = 5 * 60e3; // go back to following the active session after 5 min
const TABS = ['island', 'tasks', 'usage'];

// ---------- formatting ----------

function fmtTokens(n) {
  if (!n) return '0';
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'K';
  return String(Math.round(n));
}
function fmtDuration(ms) {
  const m = Math.max(0, Math.round(ms / 60e3));
  const h = Math.floor(m / 60);
  return h ? `${h} hr ${m % 60} min` : `${m} min`;
}
function fmtShortDuration(ms) {
  const m = Math.max(0, Math.round(ms / 60e3));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}
function fmtAgo(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
  return `${Math.round(s / 86400)} d ago`;
}
function fmtClock(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function fmtReset(ts) {
  if (!ts) return '';
  const ms = ts - Date.now();
  if (ms < 24 * 3600e3) return `Resets in ${fmtDuration(ms)}`;
  return `Resets ${new Date(ts).toLocaleDateString([], { weekday: 'short' })} ${fmtClock(ts)}`;
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
function level(pct) {
  return pct >= 1 ? 'crit' : pct >= 0.8 ? 'warn' : '';
}

// ---------- usage numbers ----------

/** A plan limit as { pct 0–1, resetsAt }, reading 0% once its reset time has passed. */
function planLimit(l) {
  if (!l) return null;
  const reset = l.resetsAt && l.resetsAt <= Date.now();
  return { pct: reset ? 0 : l.pct / 100, resetsAt: reset ? null : l.resetsAt };
}

/**
 * The 5-hour number on the ring. Exact when your Claude Code login can be used; otherwise an
 * estimate from Claude Code's files on this computer, which can't see claude.ai chats.
 */
function fiveHour() {
  const L = state.limits;
  if (L && L.fiveHour) return { exact: true, ...planLimit(L.fiveHour) };
  const u = state.data && state.data.usage;
  if (!u || !u.block) return { exact: false, pct: 0, resetsAt: null };
  return { exact: false, pct: u.budgetTokens ? u.block.tokens / u.budgetTokens : 0, resetsAt: u.block.end };
}

// ---------- session selection ----------

function sessions() {
  return (state.data && state.data.sessions) || [];
}
function currentSession() {
  const list = sessions();
  if (!list.length) return null;
  if (state.selectedId && Date.now() - state.pickedAt < FOLLOW_AFTER_MS) {
    const s = list.find((x) => x.id === state.selectedId);
    if (s) return s;
  }
  state.selectedId = null;
  return list[0];
}
function step(delta) {
  const list = sessions();
  if (list.length < 2) return;
  const cur = currentSession();
  const i = Math.max(0, list.findIndex((s) => s.id === cur.id));
  const next = list[(i + delta + list.length) % list.length];
  state.selectedId = next.id;
  state.pickedAt = Date.now();
  render();
}

// ---------- compact card ----------

function renderCard() {
  const d = state.data;
  const s = currentSession();

  const h = fiveHour();
  const pct = h.pct;
  const left = 1 - pct;
  $('art').className = 'gauge ' + level(pct);
  $('art').dataset.puffs = left <= 0 ? 0 : left < 0.2 ? 1 : left < 0.5 ? 2 : 3;
  $('ringPct').textContent = (h.exact ? '' : '~') + Math.round(pct * 100) + '%';
  $('art').title = h.exact
    ? `${Math.round(pct * 100)}% of your 5-hour limit used. ${fmtReset(h.resetsAt)}.`
    : 'An estimate from Claude Code on this computer. See Usage for how to get the exact number.';

  const week = state.limits && planLimit(state.limits.week);
  const parts = [];
  if (h.resetsAt) parts.push(fmtShortDuration(h.resetsAt - Date.now()));
  if (week) parts.push(`week ${Math.round(week.pct * 100)}%`);
  $('usageLine').textContent = parts.join(' · ');
  $('usageLine').title = [
    h.resetsAt ? `5-hour limit ${fmtReset(h.resetsAt).toLowerCase()}` : '',
    week ? `${Math.round(week.pct * 100)}% of your weekly limit used` : '',
  ]
    .filter(Boolean)
    .join('. ');

  if (renderCardNews()) return;
  const dot = $('statusDot');
  if (!d) return;
  if (!d.found) {
    $('title').textContent = 'Claude Code not found';
    $('subtitle').textContent = 'Install Claude Code to see your tasks';
    dot.className = 'dot';
  } else if (!s) {
    $('title').textContent = 'Nothing running';
    $('subtitle').textContent = 'Start a Claude Code task to see it here';
    dot.className = 'dot';
  } else {
    $('title').textContent = s.name;
    $('title').title = s.name;
    dot.className = 'dot ' + s.status;
    let sub;
    if (s.status === 'busy') sub = s.progress.current || s.activity || 'Working';
    else if (s.status === 'idle')
      sub = s.progress.total && s.progress.done === s.progress.total ? `Finished · ${s.project}` : `Waiting for you · ${s.project}`;
    else sub = `Ended ${fmtAgo(s.updatedAt)} · ${s.project}`;
    $('subtitle').textContent = sub;
    $('subtitle').title = sub;
  }

  const total = s ? s.progress.total : 0;
  const done = s ? s.progress.done : 0;
  $('progBar').classList.toggle('indeterminate', !!s && s.status === 'busy' && !total);
  $('progFill').style.width = total ? `${(done / total) * 100}%` : '0%';
  $('progLeft').textContent = total ? `${done} of ${total}` : '';

  const n = sessions().length;
  const idx = s ? sessions().findIndex((x) => x.id === s.id) + 1 : 0;
  $('counter').textContent = n > 1 ? `${idx}/${n}` : '';
  $('btnPrev').style.display = $('btnNext').style.display = n > 1 ? '' : 'none';
}

// ---------- task view ----------

function renderTasks() {
  const el = $('viewTasks');
  const s = currentSession();
  if (!s) {
    el.innerHTML = `<div class="empty">When Claude Code is working on something, its steps show up here.</div>`;
    return;
  }
  const statusLabel = { busy: 'Working', idle: 'Waiting for you', ended: 'Ended' }[s.status];
  const total = s.progress.total;
  const done = s.progress.done;
  let html = `
    <div class="task-head"><h2>${esc(s.name)}</h2></div>
    <div class="task-sub">
      <span class="dot ${s.status}"></span><span>${statusLabel}</span>
      <span class="sep">·</span>
      ${s.cwd ? `<button data-open="${esc(s.cwd)}" title="Open ${esc(s.cwd)}">${esc(s.project)}</button>` : `<span>${esc(s.project)}</span>`}
      <span class="sep">·</span><span>${fmtAgo(s.updatedAt)}</span>
    </div>`;

  if (total) {
    html += `
      <div class="task-progress"><span>${done} of ${total} done</span><span>${Math.round((done / total) * 100)}%</span></div>
      <div class="track"><div class="track-fill" style="width:${(done / total) * 100}%"></div></div>
      <ul class="steps">
        ${s.plan
          .map(
            (t) =>
              `<li class="${t.status}"><span class="step-icon"></span><span>${esc(
                t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content,
              )}</span></li>`,
          )
          .join('')}
      </ul>`;
  } else {
    html += `<div class="empty" style="padding:22px 8px 8px">No step list yet. It appears once Claude plans the work.</div>`;
  }
  if (s.activity && s.status === 'busy') {
    html += `<div class="quote"><span class="label">Now</span>${esc(s.activity)}</div>`;
  }
  if (s.lastPrompt) {
    html += `<div class="quote"><span class="label">Your last message</span>${esc(s.lastPrompt)}</div>`;
  }
  el.innerHTML = html;
}

// ---------- usage view ----------

function limitCard(name, l, { estimate = false } = {}) {
  const lv = level(l.pct);
  const tag = lv === 'crit' ? 'Limit reached' : lv === 'warn' ? 'Running low' : estimate ? 'Estimate' : '';
  return `
    <div class="limit ${lv}">
      <div class="limit-head"><span class="limit-name">${esc(name)}</span><span class="limit-pct">${estimate ? '~' : ''}${Math.round(l.pct * 100)}%</span></div>
      <div class="track"><div class="track-fill" style="width:${Math.min(100, l.pct * 100)}%"></div></div>
      <div class="limit-sub"><span>${l.resetsAt ? fmtReset(l.resetsAt) : 'Not started'}</span><span>${tag}</span></div>
    </div>`;
}

const NOTICES = {
  'signed-out':
    'For your exact plan usage, sign in Claude Code once: run <code>claude auth login</code> in a terminal. Until then this is an estimate.',
  expired:
    "Your Claude Code login expired and couldn't be renewed. Run <code>claude auth login</code> in a terminal, and this updates on its own.",
  error: "Couldn't reach Claude to check your usage. Trying again every minute.",
  off: 'Exact plan usage is off in Settings, so this is an estimate from Claude Code on this computer.',
};

function renderUsage() {
  const el = $('viewUsage');
  const L = state.limits || {};
  const u = state.data && state.data.usage;
  let html = '';

  if (NOTICES[L.status]) html += `<div class="notice">${NOTICES[L.status]}</div>`;

  if (L.fiveHour) {
    html += limitCard('Current session', planLimit(L.fiveHour));
    if (L.week) html += limitCard('This week · all models', planLimit(L.week));
    if (L.weekOpus) html += limitCard('This week · Opus', planLimit(L.weekOpus));
    if (L.weekSonnet) html += limitCard('This week · Sonnet', planLimit(L.weekSonnet));
  } else if (L.status !== 'loading') {
    html += limitCard('Current session', fiveHour(), { estimate: true });
  }

  if (u) {
    // 7-day chart: one series, so the title names it and there's no legend.
    const max = Math.max(1, ...u.days.map((d) => d.tokens));
    const last = u.days.length - 1;
    const dayName = (ts) => new Date(ts).toLocaleDateString([], { weekday: 'short' });
    html += `
      <div class="section-title"><span>Claude Code on this computer</span><span class="aside">${fmtTokens(u.today.tokens)} tokens today</span></div>
      <div class="chart">
        <div class="chart-bars">
          ${u.days
            .map(
              (d, i) =>
                `<div class="chart-col ${i === last ? 'today' : ''}" data-i="${i}"><div class="chart-bar" style="height:${
                  d.tokens ? Math.max(3, (d.tokens / max) * 100) : 0
                }%"></div></div>`,
            )
            .join('')}
        </div>
        <div class="chart-x">${u.days.map((d, i) => `<span class="${i === last ? 'today' : ''}">${i === last ? 'Today' : dayName(d.start)}</span>`).join('')}</div>
      </div>`;
  }
  if (L.fiveHour) {
    html += `<div class="footnote">Limits count everything on your plan: claude.ai, the Claude app and Claude Code. Updated ${fmtAgo(
      L.fetchedAt,
    )}.</div>`;
  }
  el.innerHTML = html;

  if (!u) return;
  el.querySelectorAll('.chart-col').forEach((col) => {
    const d = u.days[+col.dataset.i];
    col.addEventListener('mouseenter', () => {
      const date = new Date(d.start).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
      showTip(col, `${fmtTokens(d.tokens)} tokens<br><span class="muted">${date}</span>`);
    });
    col.addEventListener('mouseleave', hideTip);
  });
}

function showTip(target, html) {
  const tip = $('tooltip');
  tip.innerHTML = html;
  tip.classList.add('show');
  const r = target.getBoundingClientRect();
  const tw = tip.offsetWidth;
  tip.style.left = Math.min(window.innerWidth - tw - 10, Math.max(10, r.left + r.width / 2 - tw / 2)) + 'px';
  tip.style.top = Math.max(8, r.top - tip.offsetHeight - 6) + 'px';
}
function hideTip() {
  $('tooltip').classList.remove('show');
}

// ---------- settings view ----------

function fillSettings() {
  const st = state.settings;
  for (const el of $('settingsForm').elements) {
    if (!el.name || !(el.name in st) || el.name === 'hotkey') continue;
    if (el.type === 'checkbox') el.checked = !!st[el.name];
    else el.value = st[el.name] ?? '';
  }
  $('hotkeyInput').value = state.env.hotkeyLabel || 'None';
}

let savedTimer = null;
function flashSaved(msg = 'Saved') {
  $('savedNote').textContent = msg;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => ($('savedNote').textContent = ''), 1600);
}

async function saveSetting(el) {
  if (!el.name) return;
  let v = el.type === 'checkbox' ? el.checked : el.value;
  if (el.type === 'number') v = Number(v) || 0;
  if (typeof v === 'string') v = v.trim();
  state.settings = await api.setSettings({ [el.name]: v });
  flashSaved();
}

// Shortcut recorder: click the field, press the keys.
function wireHotkeyRecorder() {
  const el = $('hotkeyInput');
  const isMac = () => state.env.platform === 'darwin';
  el.addEventListener('focus', () => (el.value = 'Press a shortcut…'));
  el.addEventListener('blur', () => (el.value = state.env.hotkeyLabel || 'None'));
  el.addEventListener('keydown', async (e) => {
    e.preventDefault();
    if (e.key === 'Escape') return el.blur();
    if (e.key === 'Backspace' || e.key === 'Delete') {
      state.settings = await api.setSettings({ hotkey: '' });
      flashSaved('Shortcut off');
      state.env = await api.getEnv();
      return el.blur();
    }
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    let key = e.code;
    if (/^Key[A-Z]$/.test(key)) key = key.slice(3);
    else if (/^Digit\d$/.test(key)) key = key.slice(5);
    else if (/^F\d{1,2}$/.test(key) || key === 'Space') key = e.code;
    else return; // letters, digits, F-keys and Space only
    const mods = [];
    if (isMac() ? e.metaKey : e.ctrlKey) mods.push('CommandOrControl');
    if (isMac() && e.ctrlKey) mods.push('Control');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (!mods.length && !/^F\d/.test(key)) return; // needs a modifier
    state.settings = await api.setSettings({ hotkey: [...mods, key].join('+') });
    flashSaved('Shortcut saved');
    state.env = await api.getEnv();
    el.blur();
  });
}

// ---------- layout / tabs ----------

function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('[data-view]').forEach((v) => v.classList.toggle('active', v.dataset.view === tab));
  api.setSettings({ tab });
  if (tab === 'settings') fillSettings();
  render();
}

async function setExpanded(on) {
  state.expanded = on;
  applyLayout(await api.setExpanded(on));
}

function applyLayout(layout) {
  state.expanded = layout.expanded;
  document.body.classList.toggle('expanded', layout.expanded);
  document.body.classList.toggle('dir-up', layout.direction === 'up');
  document.body.classList.toggle('dir-down', layout.direction !== 'up');
  $('btnExpand').title = layout.expanded ? 'Collapse' : 'Expand';
  render();
}

function render() {
  renderCard();
  if (!state.expanded) return;
  if (state.tab === 'island') renderIsland();
  else if (state.tab === 'tasks') renderTasks();
  else if (state.tab === 'usage') renderUsage();
}

// ---------- wiring ----------

function wire() {
  $('btnExpand').addEventListener('click', () => setExpanded(!state.expanded));
  $('btnHide').addEventListener('click', () => api.hide());
  $('btnPrev').addEventListener('click', () => step(-1));
  $('btnNext').addEventListener('click', () => step(1));
  $('art').addEventListener('click', async () => {
    if (state.expanded && state.tab === 'usage') return setExpanded(false);
    if (!state.expanded) await setExpanded(true);
    setTab('usage');
  });
  $('card').addEventListener('dblclick', (e) => {
    if (!e.target.closest('button')) setExpanded(!state.expanded);
  });

  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

  $('viewTasks').addEventListener('click', (e) => {
    const b = e.target.closest('[data-open]');
    if (b) api.openFolder(b.dataset.open);
  });

  wireHotkeyRecorder();
  $('settingsForm').addEventListener('change', (e) => {
    if (e.target.id !== 'hotkeyInput') saveSetting(e.target);
  });
  $('settingsForm').addEventListener('submit', (e) => e.preventDefault());
  $('btnQuit').addEventListener('click', () => api.quit());

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.expanded && document.activeElement !== $('hotkeyInput')) setExpanded(false);
  });

  wireIsland();
  api.onEnv((env) => (state.env = env));
  api.onData((d) => {
    state.data = d;
    render();
  });
  api.onLimits((l) => {
    state.limits = l;
    render();
  });
  api.onSettings((st) => (state.settings = st));
  api.onLayout(applyLayout);
}

async function init() {
  wire();
  state.env = await api.getEnv();
  state.settings = await api.getSettings();
  state.expanded = !!state.settings.expanded;
  document.body.classList.toggle('expanded', state.expanded);
  setTab([...TABS, 'settings'].includes(state.settings.tab) ? state.settings.tab : 'island');
  state.data = await api.getData();
  state.limits = await api.getLimits();
  const { state: teams, invite } = await api.getPotluck();
  state.potluck = teams;
  if (invite) await openInvite(invite);
  render();
  setInterval(render, 30e3); // keep countdowns and "min ago" fresh
}

init();
