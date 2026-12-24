// The widget's link to Potluck. Runs as its own process, so reading large session logs never freezes the window.
//
// For every project folder connected to a team it keeps the last Claude Code session packed on this computer, and
// when your Claude limit is reached it hands that pack to your teammates. It uses the same code as the Potluck CLI,
// and no AI. Plain Node, so the tests can run it without Electron.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const bundled = existsSync(fileURLToPath(new URL('./shared/potluck.mjs', import.meta.url)));
const core = await import(bundled ? './shared/potluck.mjs' : '../../public/potluck.mjs');

const ms = (name, fallback) => Number(process.env[name]) || fallback;
const TICK_MS = ms('POTLUCK_TICK_MS', 10_000);
const REPACK_MS = ms('POTLUCK_REPACK_MS', 3 * 60_000); // while you work, refresh the pack this often
const DELAY_MS = ms('POTLUCK_DELAY_MS', 60_000); // time to say no before an automatic handoff leaves
const RECENT_MS = 30 * 60_000; // only a session in use when the limit hit is handed over
const FRESH_MS = 10 * 60_000; // older plan numbers are not trusted
const WINDOW_MS = 5 * 3600_000;

/** Give each person a run of neighbouring open steps, so related steps stay together. */
export function splitPlan(todos, people) {
  const open = (todos ?? []).filter((t) => t.status !== 'completed').map((t) => t.content);
  const each = Math.ceil(open.length / people.length);
  return people.map((member, i) => ({ member, part: open.slice(i * each, (i + 1) * each).join('; ').slice(0, 1000) }));
}

export class Harbor {
  constructor(onChange) {
    this.onChange = onChange;
    this.limits = null;
    this.settings = { atLimit: 'auto', shareUsage: true };
    this.seats = new Map(); // project folder -> seat
    this.out = null; // { since, until } while Claude usage is used up
    this.file = path.join(core.HOME, 'widget.json');
    // Per project, until when a limit has been dealt with, so one limit never causes two handoffs.
    this.saved = { handled: {}, marked: {} };
    try { Object.assign(this.saved, JSON.parse(readFileSync(this.file, 'utf8'))); } catch { /* first run */ }
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  close() {
    clearInterval(this.timer);
    for (const seat of this.seats.values()) this.drop(seat);
  }
  save() {
    mkdirSync(core.HOME, { recursive: true, mode: 0o700 });
    writeFileSync(this.file, JSON.stringify(this.saved), { mode: 0o600 });
  }
  emit() {
    const state = { out: this.out, teams: [...this.seats.values()].filter((s) => s.snap && !s.revoked).map((s) => this.view(s)) };
    const json = JSON.stringify(state);
    if (json !== this.last) { this.last = json; this.onChange(state); }
  }
  view(seat) {
    const { snap, pack } = seat;
    const names = new Map(snap.members.map((m) => [m.id, m.name]));
    return {
      root: seat.root, project: path.basename(seat.root), server: seat.room.server, name: snap.room.name, code: snap.room.code, connected: seat.connected,
      mates: this.mates(seat).map(({ id, name, agent, online, working, outOfUsage, usage }) => ({ id, name, agent, online, working, outOfUsage, usage: usage ?? null })),
      incoming: snap.handoffs.flatMap((h) => {
        const mine = h.to.find((t) => t.member === snap.you);
        return mine && mine.status !== 'done' ? [{ id: h.id, title: h.title, from: names.get(h.from) ?? 'Someone', part: mine.part, status: mine.status }] : [];
      }).reverse(),
      pack: pack && { title: pack.title, at: pack.at, size: pack.size, files: pack.files.map((f) => f.name), warnings: pack.warnings },
      packError: seat.packError, departure: seat.departure && { ...seat.departure, to: this.recipients(seat).map((m) => m.name) }, sent: seat.sent,
    };
  }
  mates = (seat) => seat.snap?.members.filter((m) => m.id !== seat.snap.you) ?? [];
  /** Teammates who can still work; everyone if nobody can. */
  recipients(seat) {
    const ready = this.mates(seat).filter((m) => !m.outOfUsage);
    return ready.length ? ready : this.mates(seat);
  }

  // ---------- connections ----------
  sync() {
    const config = core.readConfig();
    for (const [root, seat] of this.seats) if (config[root]?.token !== seat.room.token) this.drop(seat);
    for (const root of Object.keys(config)) {
      if (this.seats.has(root) || !existsSync(root)) continue;
      const seat = { root, room: core.connect(root), snap: null, connected: false, abort: new AbortController(), pack: null, packError: '', departure: null, sent: null };
      this.seats.set(root, seat);
      this.listen(seat);
    }
  }
  drop(seat) {
    seat.abort.abort();
    clearTimeout(seat.timer);
    this.seats.delete(seat.root);
  }
  async listen(seat) {
    const { signal } = seat.abort;
    for (let wait = 1000; !signal.aborted; wait = Math.min(wait * 2, 30_000)) {
      try {
        const res = await fetch(`${seat.room.server}/api/events?widget=1`, { headers: { Authorization: `Bearer ${seat.room.token}` }, signal });
        if (res.status === 401) { seat.revoked = true; clearTimeout(seat.timer); seat.departure = null; return this.emit(); }
        if (res.ok) for await (const event of core.readEvents(res.body)) {
          wait = 1000;
          seat.connected = true;
          this.receive(seat, await seat.room.open(event));
        }
      } catch { /* reconnect below */ }
      if (signal.aborted) return;
      seat.connected = false;
      this.emit();
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  receive(seat, e) {
    const put = (list, item) => { const i = list.findIndex((x) => x.id === item.id); if (i < 0) list.push(item); else list[i] = item; };
    if (e.type === 'snapshot') { seat.snap = e; seat.usageSent = undefined; this.tell(seat); }
    if (e.type === 'room') seat.snap.room = e.room;
    if (e.type === 'member') put(seat.snap.members, e.member);
    if (e.type === 'handoff') put(seat.snap.handoffs, e.handoff);
    if (e.type === 'handoff-deleted') seat.snap.handoffs = seat.snap.handoffs.filter((h) => h.id !== e.id);
    if (e.type === 'pack') seat.room.call('POST', `/api/pack/${encodeURIComponent(e.id)}`, core.pack(seat.room)).catch(() => {});
    this.emit();
  }

  // ---------- the pack kept on this computer ----------
  pack(seat) {
    const { root } = seat;
    const session = core.findSession(root, root, 'claude');
    const p = core.buildPacket({ root, dir: root, title: core.redact(core.titleOf(session)).text, session });
    if (!session) throw new Error('No Claude Code session in this folder yet.');
    const folder = path.join(core.HOME, 'packs', `${path.basename(root).replace(/[^\w-]+/g, '-')}-${createHash('sha256').update(root).digest('hex').slice(0, 8)}`);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(folder, 'context.txt'), p.body, { mode: 0o600 });
    for (const f of p.files) writeFileSync(path.join(folder, f.name), Buffer.from(f.data, 'base64'), { mode: 0o600 });
    const size = Buffer.byteLength(p.body) + p.files.reduce((n, f) => n + Math.floor(f.data.length * 0.75), 0);
    seat.pack = { ...p, folder, size, at: Date.now(), logAt: session.at, todos: session.todos };
    seat.packError = '';
    return seat.pack;
  }

  // ---------- limits ----------
  /** When Claude's limit ends, or null while there is usage left. */
  limitEnds() {
    const now = Date.now();
    const l = this.limits;
    if (l?.status === 'ok' && l.fiveHour && now - l.fetchedAt < FRESH_MS) {
      const full = [l.fiveHour, l.week].filter((x) => x && x.pct >= 100 && !(x.resetsAt <= now && x.resetsAt));
      return full.length ? Math.max(...full.map((x) => x.resetsAt ?? now + WINDOW_MS)) : null;
    }
    // Without exact numbers, believe Claude Code's own "limit reached" message. Never the widget's estimate.
    const hit = [...this.seats.values()].filter((s) => s.limited && now - s.logAt < WINDOW_MS);
    return hit.length ? Math.max(...hit.map((s) => s.logAt)) + WINDOW_MS : null;
  }

  tick() {
    try { this.sync(); } catch (e) { console.error(`Potluck: ${e.message}`); }
    for (const seat of this.seats.values()) try {
      const [log] = core.sessionLogs(seat.root, seat.root, 'claude');
      if (!log) continue;
      if (log.at !== seat.logAt) { seat.limited = core.isLimited(log); seat.logAt = log.at; }
      if (seat.pack?.logAt !== log.at && Date.now() - (seat.packTried ?? 0) >= REPACK_MS) { seat.packTried = Date.now(); this.pack(seat); }
    } catch (e) { seat.packError = e.message; }
    const until = this.limitEnds();
    this.out = until ? { since: this.out?.since ?? Date.now(), until } : null;
    for (const seat of this.seats.values()) { this.tell(seat); this.prepare(seat); }
    this.emit();
  }
  /** Keep the island up to date: your usage, and whether you have run out. */
  tell(seat) {
    if (!seat.connected && !seat.snap) return;
    const patch = (body, undo) => seat.room.call('PATCH', '/api/me', body).catch(undo);
    const l = this.limits;
    const known = this.settings.shareUsage && l?.status === 'ok' && l.fiveHour;
    const usage = known ? { pct: Math.min(100, Math.round(l.fiveHour.pct)), resetsAt: l.fiveHour.resetsAt ?? null } : null;
    // The reset time wobbles by a second between answers; that is not news.
    const key = usage && `${usage.pct}:${Math.round((usage.resetsAt ?? 0) / 60_000)}`;
    if (key !== seat.usageSent && !(usage === null && seat.usageSent === undefined)) { seat.usageSent = key; patch({ usage }, () => { seat.usageSent = undefined; }); }
    const { marked } = this.saved;
    if (this.out && !(marked[seat.root] > Date.now())) {
      marked[seat.root] = this.out.until;
      this.save();
      patch({ outOfUsage: true }, () => { delete marked[seat.root]; });
    } else if (!this.out && marked[seat.root] && (this.limits?.status === 'ok' || marked[seat.root] <= Date.now())) {
      const was = marked[seat.root];
      delete marked[seat.root];
      this.save();
      patch({ outOfUsage: false }, () => { marked[seat.root] = was; });
    }
  }
  /** Line up a handoff once the limit is reached. It leaves by itself only after a countdown. */
  prepare(seat) {
    if (!this.out || this.settings.atLimit === 'off') { clearTimeout(seat.timer); seat.departure = null; return; }
    if (seat.departure || seat.sending || !this.mates(seat).length) return;
    if (this.saved.handled[seat.root] > Date.now() || !(seat.logAt > this.out.since - RECENT_MS)) return;
    try { this.pack(seat); } catch (e) { seat.packError = e.message; return; }
    seat.departure = { at: null, error: '' };
    if (this.settings.atLimit === 'auto') this.countdown(seat);
  }
  countdown(seat) {
    clearTimeout(seat.timer);
    seat.departure.at = Date.now() + DELAY_MS;
    seat.timer = setTimeout(() => {
      // After sleep the time is long past; give the person their minute again.
      if (Date.now() - seat.departure.at > DELAY_MS) { this.countdown(seat); return this.emit(); }
      this.send(seat.root).catch(() => {});
    }, DELAY_MS);
  }
  handle(seat) {
    clearTimeout(seat.timer);
    seat.departure = null;
    if (this.out) { this.saved.handled[seat.root] = this.out.until; this.save(); }
  }

  // ---------- what the person can do ----------
  seat(root) { return this.seats.get(root) ?? (() => { throw new Error('This project is no longer connected.'); })(); }
  async send(root) {
    const seat = this.seat(root);
    if (seat.sending) return;
    const to = this.recipients(seat);
    if (!to.length) throw new Error('Nobody else is on this island yet.');
    seat.sending = true;
    clearTimeout(seat.timer);
    try {
      const p = this.pack(seat);
      const { id } = await seat.room.call('POST', '/api/handoffs', {
        title: p.title, body: p.body, files: p.files, agent: p.agent, branch: p.branch, commit: p.commit, auto: true, to: splitPlan(p.todos, to.map((m) => m.id)),
      });
      seat.sent = { id, at: Date.now(), to: to.map((m) => m.name) };
      this.handle(seat);
    } catch (e) {
      if (seat.departure) {
        seat.departure.error = e.message;
        if (this.settings.atLimit === 'auto') this.countdown(seat); // try again
      }
      throw e;
    } finally { seat.sending = false; this.emit(); }
  }
  cancel(root) { this.handle(this.seat(root)); this.emit(); }
  async pickUp(root, id) {
    const { file, part } = await core.pull(this.seat(root).room, id);
    return { file, prompt: `Read ${file} and continue with ${part ? `my part: ${part}` : 'the work'}.` };
  }
  async finish(root, id) { await this.seat(root).room.call('POST', `/api/handoffs/${Number(id)}/status`, { status: 'done' }); }
  packFile(root) { return path.join(this.seat(root).pack?.folder ?? '', 'context.txt'); }
  async join({ server, pair, dir, lifeboat }) {
    if (!dir || !existsSync(dir)) throw new Error('Choose the project folder first.');
    const r = await core.joinTeam(server, pair, dir, { lifeboat: lifeboat === true });
    this.tick();
    return { root: r.root, name: r.roomName, agentCommand: `claude mcp add potluck -- node "${r.self}" mcp --dir "${r.root}"` };
  }
  setLimits(limits) { this.limits = limits; this.tick(); }
  setSettings(settings) {
    const before = this.settings.atLimit;
    this.settings = settings;
    if (before !== settings.atLimit) for (const seat of this.seats.values()) { clearTimeout(seat.timer); seat.departure = null; }
    this.tick();
  }
}

// ---------- the other side of this is potluck.js in the widget's main process ----------
const port = process.parentPort ?? (process.send && { on: (_, f) => process.on('message', (data) => f({ data })), postMessage: (m) => process.send(m) });
if (port) {
  const harbor = new Harbor((state) => port.postMessage({ state }));
  const CALLS = ['send', 'cancel', 'pickUp', 'finish', 'packFile', 'join', 'setLimits', 'setSettings'];
  port.on('message', async ({ data: { id, call, args } }) => {
    if (!CALLS.includes(call)) return;
    try { port.postMessage({ id, result: await harbor[call](...args) }); } catch (e) { port.postMessage({ id, error: e.message }); }
  });
  process.on('disconnect', () => process.exit(0));
}
