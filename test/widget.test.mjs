import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSteps, splitPlan, whoCanHelp } from '../public/plan.mjs';
import { openResponse, sealRequest } from '../public/seal.mjs';
import { claudeLog, git, laptop, setup } from './helpers.mjs';

const HARBOR = fileURLToPath(new URL('../widget/src/harbor.mjs', import.meta.url));
const until = async (check, what = 'timed out') => { for (let i = 0; i < 200; i++) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 40)); } assert.fail(what); };

/** The widget's background process on one person's laptop. */
function widget(t, pc, extra) {
  const child = fork(HARBOR, { env: { ...pc.env, POTLUCK_TICK_MS: '80', POTLUCK_REPACK_MS: '100', POTLUCK_DELAY_MS: '400', ...extra } });
  const w = { state: null, seen: [] };
  const waiting = new Map();
  let n = 0;
  child.on('message', (m) => { if (m.state) { w.state = m.state; w.seen.push(m.state); } else waiting.get(m.id)?.(m); });
  w.call = (call, ...args) => new Promise((yes, no) => { waiting.set(++n, (m) => (m.error ? no(new Error(m.error)) : yes(m.result))); child.send({ id: n, call, args }); });
  w.limits = (pct, week = 10) => w.call('setLimits', { status: 'ok', fetchedAt: Date.now(), fiveHour: { pct, resetsAt: Date.now() + 3600_000 }, week: { pct: week, resetsAt: Date.now() + 86_400_000 } });
  w.stop = () => new Promise((r) => { child.on('exit', r); child.kill(); });
  t.after(() => child.kill());
  return w;
}
const team = (w) => w.state?.teams[0];
async function start(t, extra, options) {
  const s = await setup(t, options);
  const a = laptop(s, 'ana');
  writeFileSync(join(a.project, 'login.js'), 'old\n');
  git(a.project, 'add', '.');
  git(a.project, 'commit', '-qm', 'start');
  writeFileSync(join(a.project, 'login.js'), 'new\n');
  claudeLog(a);
  const w = widget(t, a, extra);
  const { pair } = await s.api('POST', '/api/pair', {}, s.ana.token);
  const joined = await w.call('join', { server: s.base, pair: s.key ? `${pair}.${s.key}` : pair, dir: a.project, lifeboat: true });
  assert.match(joined.agentCommand, /^claude mcp add potluck/);
  await until(() => team(w)?.pack && team(w).connected);
  const member = async (name) => (await s.snap(s.cy.token)).members.find((m) => m.name === name);
  return { s, a, w, member };
}

describe('widget', { concurrency: 4 }, () => {
test('the widget stores context, then hands it over once when the limit is reached', async (t) => {
  const { s, a, w, member } = await start(t);
  const packs = join(a.env.POTLUCK_HOME, 'packs');
  const stored = readFileSync(join(packs, readdirSync(packs)[0], 'context.txt'), 'utf8');
  assert.ok(stored.includes('Build the login page') && !stored.includes('sk-ant-'));
  assert.ok(existsSync(join(packs, readdirSync(packs)[0], 'uncommitted.patch')));

  await w.limits(72);
  await until(async () => (await member('Ana')).usage?.pct === 72);
  assert.equal((await member('Ana')).online, false, 'a widget alone does not mean someone is here');
  assert.equal((await member('Ana')).widget, true);
  assert.equal((await s.snap(s.cy.token)).handoffs.length, 0);

  await s.api('PATCH', '/api/me', { outOfUsage: true }, s.cy.token); // Cy cannot take over
  await w.limits(100);
  await until(() => team(w).departure?.at);
  assert.deepEqual(team(w).departure.to, ['Ben']);
  await until(() => team(w).sent);
  const now = await s.snap(s.ben.token);
  assert.equal(now.handoffs.length, 1);
  assert.deepEqual(now.handoffs[0].to.map((x) => [x.member, x.part]), [[s.ben.memberId, 'Wire the form']]);
  assert.equal(now.members[0].outOfUsage, true);

  // Same limit: nothing more leaves, even after the widget restarts.
  await w.stop();
  const again = widget(t, a);
  await until(() => team(again)?.pack);
  await again.limits(100);
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(team(again).departure, null);
  assert.equal((await s.snap(s.ben.token)).handoffs.length, 1);

  await again.limits(3);
  await until(async () => (await member('Ana')).outOfUsage === false);
  await again.stop();
  await until(async () => (await member('Ana')).usage === null);
});

test('the person can stop, delay or turn off the automatic handoff', async (t) => {
  const { s, w } = await start(t);
  const count = async () => (await s.snap(s.ben.token)).handoffs.length;
  await w.limits(100);
  await until(() => team(w).departure);
  await w.call('cancel', team(w).root);
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(await count(), 0);

  await w.limits(5);
  await until(() => !w.state.out);
  await w.call('setSettings', { atLimit: 'ask', shareUsage: false });
  await until(async () => (await s.snap(s.ben.token)).members[0].usage === null);
  await w.limits(20, 100); // the weekly limit counts too; it ends later than the one already dealt with
  await new Promise((r) => setTimeout(r, 300));
  await w.call('send', team(w).root); // sending by hand always works
  assert.equal(await count(), 1);
});

test('asking first waits for an answer', async (t) => {
  const { s, w } = await start(t);
  await w.call('setSettings', { atLimit: 'ask', shareUsage: true });
  await w.limits(100);
  await until(() => team(w).departure);
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(team(w).departure.at, null);
  assert.equal((await s.snap(s.ben.token)).handoffs.length, 0);
  await w.call('setSettings', { atLimit: 'off', shareUsage: true });
  await until(() => !team(w).departure);
});

test('an old session is left alone', async (t) => {
  const { s, a, w } = await start(t);
  const hourAgo = Date.now() / 1000 - 3600;
  utimesSync(join(a.root, 'claude', 'projects', a.project.replace(/[^A-Za-z0-9]/g, '-'), 'a.jsonl'), hourAgo, hourAgo);
  await new Promise((r) => setTimeout(r, 400));
  await w.limits(100);
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(team(w).departure, null);
  assert.equal((await s.snap(s.ben.token)).handoffs.length, 0);
});

test('an estimate never sends, but Claude Code saying so does', async (t) => {
  const { s, a, w } = await start(t);
  await w.call('setLimits', { status: 'signed-out' });
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(w.state.out, null);
  const log = join(a.root, 'claude', 'projects', a.project.replace(/[^A-Za-z0-9]/g, '-'), 'a.jsonl');
  writeFileSync(log, `${readFileSync(log, 'utf8')}\n${JSON.stringify({ type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', message: { content: [{ type: 'text', text: 'Limit reached' }] } })}`);
  await until(() => team(w).sent);
  assert.equal((await s.snap(s.ben.token)).handoffs.length, 1);
});

test('the lifeboat works through the widget, and incoming context can be picked up', async (t) => {
  const { s, a, w } = await start(t);
  const { id } = await s.api('POST', '/api/pack', {}, s.ana.token);
  assert.ok(id);
  await s.api('POST', '/api/handoffs', { title: 'API', body: 'Routes are ready', to: [{ member: 'ana', part: 'add auth' }] }, s.ben.token);
  const [h] = await until(() => team(w).incoming.length && team(w).incoming);
  assert.deepEqual([h.from, h.part, h.status], ['Ben', 'add auth', 'waiting']);
  const got = await w.call('pickUp', team(w).root, h.id);
  assert.match(got.prompt, /my part: add auth/);
  assert.ok(readFileSync(join(a.project, got.file), 'utf8').includes('Routes are ready'));
  await until(() => team(w).incoming[0].status === 'picked');
  await w.call('finish', team(w).root, h.id);
  await until(() => !team(w).incoming.length);
  await s.api('PATCH', '/api/me', { usage: { pct: 5 } }, s.ben.token, 403);
  await s.api('DELETE', '/api/link', null, s.ana.token);
  await until(() => !w.state.teams.length);
});

test('in an encrypted team the widget sends and receives, and the server sees neither', async (t) => {
  const { s, a, w } = await start(t, undefined, { encrypted: true });
  await w.limits(100);
  await until(() => team(w).sent);
  const raw = await s.api('GET', '/api/handoffs/1', null, s.ben.token);
  assert.ok(!JSON.stringify(raw).includes('login page'));
  const opened = await openResponse(s.key, s.ana.code, 'GET', '/api/handoffs/1', raw);
  assert.equal(opened.handoff.title, 'Build the login page');
  assert.equal(opened.handoff.to[0].part, 'Wire the form');

  const sent = await sealRequest(s.key, s.ana.code, 'POST', '/api/handoffs', { title: 'API', body: 'Routes are ready', to: [{ member: 'ana', part: 'add auth' }] });
  await s.api('POST', '/api/handoffs', sent, s.ben.token);
  const [h] = await until(() => team(w).incoming.length && team(w).incoming);
  assert.deepEqual([h.title, h.part], ['API', 'add auth']);
  const got = await w.call('pickUp', team(w).root, h.id);
  assert.ok(readFileSync(join(a.project, got.file), 'utf8').includes('Routes are ready'));
});

test('open steps are shared out in order', () => {
  const todo = (content, status = 'pending') => ({ content, status });
  const steps = openSteps([todo('a', 'completed'), todo('b'), todo('c'), todo('d')]);
  const parts = (...people) => splitPlan(steps, people).map((p) => p.part);
  const x = { id: 'x' };
  assert.deepEqual(splitPlan(steps, [x, { id: 'y' }]), [{ member: 'x', part: 'b; c' }, { member: 'y', part: 'd' }]);
  assert.deepEqual(splitPlan(openSteps(null), [x]), [{ member: 'x', part: '' }]);
  assert.deepEqual(parts({ id: 'x', usage: { pct: 90 } }, { id: 'y', usage: { pct: 10 } }), ['b', 'c; d'], 'more usage left, more steps');
  assert.deepEqual(parts({ id: 'x', outOfUsage: true }, { id: 'y', outOfUsage: true }), ['b; c', 'd'], 'no step is lost when nobody has usage');
  assert.deepEqual(whoCanHelp([{ id: 'x', outOfUsage: true }, { id: 'y' }]).map((m) => m.id), ['y']);
});
});
