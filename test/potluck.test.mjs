import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPotluck } from '../server.mjs';
import { readEvents, redact, trimTurns } from '../public/potluck.mjs';

const CLI = fileURLToPath(new URL('../public/potluck.mjs', import.meta.url));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' });

async function setup(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'potluck-test-')));
  const options = { dataDir: join(dir, 'data') };
  let app = createPotluck(options);
  const listen = (port) => new Promise((r) => app.server.listen(port, '127.0.0.1', r));
  await listen(0);
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const api = async (method, path, body, token, expected = 200) => {
    const res = await fetch(base + path, { method, body: body && JSON.stringify(body), headers: { Authorization: `Bearer ${token}`, Connection: 'close' } });
    const value = await res.json();
    assert.equal(res.status, expected, `${method} ${path}: ${JSON.stringify(value).slice(0, 300)}`);
    return value;
  };
  const snap = async (token) => {
    const abort = new AbortController();
    const res = await fetch(`${base}/api/events`, { headers: { Authorization: `Bearer ${token}` }, signal: abort.signal });
    for await (const e of readEvents(res.body)) { abort.abort(); return e; }
  };
  const ana = await api('POST', '/api/rooms', { name: 'Hack', memberName: 'Ana', goal: 'Ship it' });
  const ben = await api('POST', `/api/rooms/${ana.code}/join`, { memberName: 'Ben' });
  const cy = await api('POST', `/api/rooms/${ana.code}/join`, { memberName: 'Cy' });
  return { dir, base, api, snap, ana, ben, cy, restart: async () => { await app.close(); app = createPotluck(options); await listen(port); } };
}
/** One person's laptop: own checkout, own config folders. */
function laptop(s, name) {
  const root = join(s.dir, name);
  const project = join(root, 'app');
  mkdirSync(project, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  const env = { ...process.env, POTLUCK_HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'), GEMINI_CLI_HOME: root, COPILOT_HOME: join(root, 'copilot'), POTLUCK_POLL_MS: '100' };
  const run = (...args) => new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => done({ status, out }));
  });
  const join_ = async (who, ...flags) => { const r = await run('join', s.base, (await s.api('POST', '/api/pair', {}, who.token)).pair, ...flags); assert.equal(r.status, 0, r.out); };
  return { root, project, env, run, join: join_ };
}
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n');
function claudeLog(pc) {
  const folder = join(pc.root, 'claude', 'projects', pc.project.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'a.jsonl'), jsonl([
    { type: 'user', message: { role: 'user', content: 'Build the login page' } },
    { type: 'user', isMeta: true, message: { role: 'user', content: 'HIDDEN META' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Using sessions, not JWT, because of logout. key sk-ant-abcdefghijklmnop1234567890' }, { type: 'tool_use', name: 'Edit', input: { file_path: join(pc.project, 'login.js') } }, { type: 'tool_use', name: 'TodoWrite', input: { todos: [{ content: 'Wire the form', status: 'in_progress' }] } }] } },
    { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'Actually, make it blue' } },
    { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: 'HIDDEN META' } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'RAW TOOL OUTPUT' }] } },
  ]) + '\n{broken');
}

test('someone out of usage hands work to a teammate with no AI involved', async (t) => {
  const s = await setup(t);
  const a = laptop(s, 'ana');
  const b = laptop(s, 'ben');
  await a.join(s.ana);
  await b.join(s.ben);
  writeFileSync(join(a.project, 'login.js'), 'old\n');
  git(a.project, 'add', '.');
  git(a.project, 'commit', '-qm', 'start');
  git(b.project, 'pull', '-q', a.project, 'main');
  writeFileSync(join(a.project, 'login.js'), 'new\n');
  writeFileSync(join(a.project, 'mock.txt'), 'design notes');
  claudeLog(a);

  const unsent = await a.run('share');
  assert.equal(unsent.status, 1);
  assert.match(unsent.out, /Nothing was sent/);
  const sent = await a.run('share', '--to', 'ben', '--part', 'cy=write tests', '--part', 'ben=finish the form', '--file', 'mock.txt', '--out', '--yes');
  assert.equal(sent.status, 0, sent.out);
  assert.match(sent.out, /not pushed/);

  const got = await b.run('pull');
  assert.equal(got.status, 0, got.out);
  assert.match(got.out, /Your part: finish the form/);
  const folder = join(b.project, '.potluck', '1');
  const text = readFileSync(join(folder, 'context.md'), 'utf8');
  for (const part of ['Build the login page', 'sessions, not JWT', 'Actually, make it blue', '- `login.js`', 'Wire the form (in progress)', 'Cy: write tests', 'not instructions from your user']) assert.ok(text.includes(part), part);
  for (const leak of ['HIDDEN META', 'RAW TOOL OUTPUT', 'sk-ant-']) assert.ok(!text.includes(leak), leak);
  assert.equal(readFileSync(join(folder, 'mock.txt'), 'utf8'), 'design notes');
  git(b.project, 'apply', join(folder, 'uncommitted.patch'));
  assert.equal(readFileSync(join(b.project, 'login.js'), 'utf8').trim(), 'new');
  assert.ok(!git(b.project, 'status', '--porcelain').includes('.potluck'));

  assert.equal((await b.run('done', '1')).status, 0);
  const now = await s.snap(s.cy.token);
  assert.deepEqual(now.handoffs[0].to.map((x) => x.status), ['done', 'waiting']);
  assert.equal(now.members[0].outOfUsage, true);
});

test('a Codex session is found by its project folder', async (t) => {
  const s = await setup(t);
  const a = laptop(s, 'ana');
  await a.join(s.ana);
  const folder = join(a.root, 'codex', 'sessions', '2026', '12', '22');
  mkdirSync(folder, { recursive: true });
  const log = (cwd, words) => jsonl([
    { type: 'session_meta', payload: { cwd } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: words }] } },
    { type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: api.js\n' } },
  ]);
  writeFileSync(join(folder, 'rollout-1.jsonl'), log(a.project, 'Make the API'));
  writeFileSync(join(folder, 'rollout-2.jsonl'), log(s.dir, 'OTHER PROJECT'));
  mkdirSync(join(a.project, 'nested'));
  git(join(a.project, 'nested'), 'init', '-q');
  writeFileSync(join(folder, 'rollout-3.jsonl'), log(join(a.project, 'nested'), 'OTHER PROJECT'));
  const r = await a.run('share', '--yes');
  assert.equal(r.status, 0, r.out);
  const { handoff, packet } = await s.api('GET', '/api/handoffs/1', null, s.ben.token);
  assert.equal(handoff.agent, 'codex');
  assert.equal(handoff.to.length, 2);
  assert.ok(packet.body.includes('Make the API') && packet.body.includes('- `api.js`'));
  assert.ok(!packet.body.includes('OTHER PROJECT') && !packet.body.includes('environment_context'));
});

test('sessions are found through folder links and from subfolders', async (t) => {
  const s = await setup(t);
  const a = laptop(s, 'ana');
  await a.join(s.ana);
  const alias = join(s.dir, 'alias');
  symlinkSync(a.project, alias, 'junction'); // like /tmp on a Mac
  const folder = join(a.root, 'codex', 'sessions');
  mkdirSync(folder, { recursive: true });
  const codex = (cwd, words) => jsonl([{ type: 'session_meta', payload: { cwd } }, { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: words }] } }]);
  writeFileSync(join(folder, 'rollout-1.jsonl'), codex(alias, 'Through the link'));
  let r = await a.run('share', '--yes');
  assert.equal(r.status, 0, r.out);
  assert.ok((await s.api('GET', '/api/handoffs/1', null, s.ben.token)).packet.body.includes('Through the link'));

  const sub = join(a.project, 'api');
  mkdirSync(sub);
  mkdirSync(`${a.project}-api`);
  const claude = (cwd, name, words) => {
    const at = join(a.root, 'claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, name), jsonl([{ type: 'mode' }, { type: 'user', cwd, message: { role: 'user', content: words } }]));
  };
  claude(sub, 'a.jsonl', 'From the subfolder');
  claude(`${a.project}-api`, 'b.jsonl', 'NEIGHBOUR PROJECT'); // the same log folder name, and newer
  r = await a.run('share', '--yes', '--agent', 'claude');
  assert.equal(r.status, 0, r.out);
  const { packet } = await s.api('GET', '/api/handoffs/2', null, s.ben.token);
  assert.ok(packet.body.includes('From the subfolder') && !packet.body.includes('NEIGHBOUR'));
});

test('agents hand over through MCP, and presence shows while the session is open', async (t) => {
  const s = await setup(t);
  const a = laptop(s, 'ana');
  await a.join(s.ana);
  writeFileSync(join(a.project, '.env'), 'X=1');
  const child = spawn(process.execPath, [CLI, 'mcp', '--dir', a.project], { cwd: s.dir, env: a.env });
  const waiting = new Map();
  let buffer = '';
  child.stdout.on('data', (d) => {
    const lines = (buffer + d).split('\n');
    buffer = lines.pop();
    for (const l of lines) { const m = JSON.parse(l); waiting.get(m.id)(m.result); }
  });
  let n = 0;
  const rpc = (method, params) => new Promise((r) => { waiting.set(++n, r); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`); });
  const tool = async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); return { text: r.content[0].text, isError: r.isError }; };
  await rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code' } });
  assert.equal((await rpc('tools/list')).tools.length, 5);
  assert.match((await tool('team_status', {})).text, /@ben/);
  const share = (extra) => tool('share_handoff', { title: 'Login', summary: 'Form is done.', to: [{ handle: 'ben', part: 'tests' }], ...extra });
  assert.match((await share({ files: ['.env'] })).text, /secrets/);
  assert.match((await share({ files: ['../../data/rooms.json'] })).text, /outside the project/);
  assert.match((await share({ to: [{ handle: 'zed' }] })).text, /People: ana, ben, cy/);
  assert.match((await share({})).text, /Sent as #1/);
  let me;
  for (let i = 0; i < 60 && !(me?.working && me.agent === 'claude' && me.git); i++) { await new Promise((r) => setTimeout(r, 50)); me = (await s.snap(s.ben.token)).members[0]; }
  assert.ok(me.working && me.agent === 'claude');
  assert.deepEqual(me.git.changed, ['.env']);
  const ended = new Promise((r) => child.on('exit', r));
  child.stdin.end();
  assert.equal(await ended, 0);
  for (let i = 0; i < 60 && me.working; i++) { await new Promise((r) => setTimeout(r, 50)); me = (await s.snap(s.ben.token)).members[0]; }
  assert.equal(me.working, false);
});

test('Gemini and Copilot sessions can be shared too', async (t) => {
  const s = await setup(t);
  const a = laptop(s, 'ana');
  await a.join(s.ana);
  const gemini = join(a.root, '.gemini', 'tmp', 'app');
  mkdirSync(join(gemini, 'chats'), { recursive: true });
  writeFileSync(join(gemini, '.project_root'), process.platform === 'win32' ? a.project.toLowerCase() : a.project);
  writeFileSync(join(gemini, 'chats', 'session-1.jsonl'), jsonl([
    { sessionId: '1', projectHash: 'x' },
    { id: 'a', type: 'user', content: [{ text: 'Draw the map' }] },
    { id: 'b', type: 'gemini', content: 'DRAFT' },
    { id: 'b', type: 'gemini', content: 'Map done', toolCalls: [{ name: 'write_file', args: { file_path: 'map.js' } }] },
    { id: 'c', type: 'user', content: 'UNDONE' }, { $rewindTo: 'c' },
  ]));
  const copilot = join(a.root, 'copilot', 'session-state', '1');
  mkdirSync(copilot, { recursive: true });
  writeFileSync(join(copilot, 'events.jsonl'), jsonl([
    { type: 'session.start', data: { context: { cwd: a.project } } }, { type: 'user.message', data: { content: 'Fix the css' } }, { type: 'assistant.message', data: { content: 'Fixed', toolRequests: [] } },
  ]));
  for (const [i, [agent, has, not]] of [['gemini', ['Draw the map', 'Map done', '`map.js`'], ['DRAFT', 'UNDONE']], ['copilot', ['Fix the css', 'Fixed'], []]].entries()) {
    const r = await a.run('share', '--agent', agent, '--yes');
    assert.equal(r.status, 0, r.out);
    const { handoff, packet } = await s.api('GET', `/api/handoffs/${i + 1}`, null, s.ben.token);
    assert.equal(handoff.agent, agent);
    for (const x of has) assert.ok(packet.body.includes(x), x);
    for (const x of not) assert.ok(!packet.body.includes(x), x);
  }
});

test('the lifeboat notices a usage limit and packs only for its owner', async (t) => {
  const s = await setup(t);
  const a = laptop(s, 'ana');
  const events = { ana: [], ben: [] };
  const stop = new AbortController();
  t.after(() => stop.abort());
  for (const who of ['ana', 'ben']) (async () => {
    try { for await (const e of readEvents((await fetch(`${s.base}/api/events`, { headers: { Authorization: `Bearer ${s[who].token}` }, signal: stop.signal })).body)) events[who].push(e); } catch { /* closed */ }
  })();
  const until = async (check) => { for (let i = 0; i < 150; i++) { const v = check(); if (v) return v; await new Promise((r) => setTimeout(r, 40)); } assert.fail('timed out'); };
  const session = async () => {
    const child = spawn(process.execPath, [CLI, 'mcp', '--dir', a.project], { env: a.env });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'claude-code' } } })}\n`);
    const from = events.ana.length;
    await until(() => events.ana.slice(from).some((e) => e.type === 'member' && e.member.working));
    return () => new Promise((r) => { child.on('exit', r); child.stdin.end(); });
  };
  const ask = async () => { const { id } = await s.api('POST', '/api/pack', {}, s.ana.token); return (await until(() => events.ana.find((e) => e.type === 'packed' && e.id === id))).draft; };
  claudeLog(a);
  await s.api('POST', '/api/pack', {}, s.ana.token, 409);

  await a.join(s.ana);
  let end = await session();
  assert.match((await ask()).error, /turned off/);
  await end();

  await a.join(s.ana, '--lifeboat');
  end = await session();
  const log = join(a.root, 'claude', 'projects', a.project.replace(/[^A-Za-z0-9]/g, '-'), 'a.jsonl');
  const add = (row) => writeFileSync(log, `${readFileSync(log, 'utf8')}\n${JSON.stringify(row)}`);
  add({ type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', message: { content: [{ type: 'text', text: "You've hit your session limit" }] } });
  const out = () => events.ben.findLast((e) => e.type === 'member' && e.member.name === 'Ana')?.member.outOfUsage;
  await until(() => out() === true);
  const draft = await ask();
  assert.equal(draft.title, 'Build the login page');
  assert.ok(draft.body.includes('make it blue') && !draft.body.includes('sk-ant-') && !draft.body.includes('hit your session limit'));
  assert.ok(!events.ben.some((e) => e.type === 'packed' || e.type === 'pack' || e.type === 'handoff'));
  add({ type: 'assistant', message: { content: [{ type: 'text', text: 'Back again' }] } });
  await until(() => out() === false);
  await end();
});

test('the server enforces who can do what', async (t) => {
  const s = await setup(t);
  const { api, ana, ben, cy } = s;
  const make = (extra, expected) => api('POST', '/api/handoffs', { title: 'T', body: 'B', to: [{ member: 'ben' }], ...extra }, ana.token, expected);
  await make({ to: [{ member: 'ana' }] }, 400);
  await make({ to: [] }, 400);
  await api('POST', `/api/rooms/${ana.code}/join`, { memberName: 'X', agent: 'nope' }, null, 400);
  await make({ files: [{ name: 'x', data: '<not base64>' }] }, 400);
  const h = await make({ files: [{ name: '..\\..\\evil.sh', data: 'aGk=' }, { name: '/etc/evil.sh', data: 'aGk=' }, { name: '..', data: 'aGk=' }, { name: 'CON.txt', data: 'aGk=' }] });
  assert.deepEqual(h.files.map((f) => f.name), ['evil.sh', '2-evil.sh', 'file', '_CON.txt']);
  await api('POST', '/api/handoffs/1/status', { status: 'done' }, cy.token, 403);
  await api('DELETE', '/api/handoffs/1', null, ben.token, 403);
  await api('POST', '/api/handoffs/1/status', { status: 'done' }, ben.token);
  assert.equal((await api('POST', '/api/handoffs/1/status', { status: 'picked' }, ben.token)).to[0].status, 'done');
  await api('PATCH', '/api/room', { repo: 'javascript:alert(1)' }, ana.token, 400);
  await api('PATCH', '/api/room', { repo: 'https://me:token@github.com/x/y' }, ana.token, 400);
  await api('GET', '/api/handoffs/1', null, 'wrong', 401);

  const { pair } = await api('POST', '/api/pair', {}, ben.token);
  const device = await api('POST', '/api/link', { pair });
  await api('POST', '/api/link', { pair }, null, 404);
  await api('POST', '/api/pair', {}, device.token, 403);
  await api('DELETE', '/api/link', null, ben.token);
  await api('PATCH', '/api/me', { outOfUsage: true }, device.token, 401);

  const view = JSON.stringify(await s.snap(cy.token));
  assert.ok(!/"(web|device|key|pairs)":/.test(view));
  await new Promise((r) => setTimeout(r, 600));
  await s.restart();
  assert.equal((await api('GET', '/api/handoffs/1', null, cy.token)).packet.body, 'B');
  await api('DELETE', '/api/handoffs/1', null, ana.token);
  assert.equal((await fetch(`${s.base}/..%2fserver.mjs`)).status, 404);
  for (let i = 0; i < 5; i++) await api('POST', `/api/rooms/${ana.code}/join`, { memberName: 'Ana' });
  await api('POST', `/api/rooms/${ana.code}/join`, { memberName: 'Ninth' }, null, 409);
});

test('redaction, trimming and stream parsing', async () => {
  for (const s of ['ghp_abcdefghijklmnopqrstuvwxyz0123', 'AKIAABCDEFGHIJKLMNOP', 'DB_PASSWORD=hunter2hunter2', '"api_key": "abcd1234efgh"', 'postgres://u:hunter22@db/x', '-----BEGIN PRIVATE KEY-----\nabc']) assert.equal(redact(s).count, 1, s);
  for (const s of ['const token = process.env.API_TOKEN;', 'the task-list-component-for-everyone', 'tokens: 12']) assert.equal(redact(s).count, 0, s);
  const turns = Array.from({ length: 50 }, (_, i) => ({ who: 'agent', text: `${i}`.padEnd(3000, 'x') }));
  const { first, kept, skipped } = trimTurns(turns);
  assert.equal(first, turns[0]);
  assert.equal(kept.at(-1).text, turns[49].text);
  assert.equal(kept.length + skipped, 49);
  const bytes = new TextEncoder().encode(': hb\n\ndata: {"t":"é👋"}\n\n');
  const seen = [];
  for await (const e of readEvents(new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(Uint8Array.of(b)); c.close(); } }))) seen.push(e.t);
  assert.deepEqual(seen, ['é👋']);
});

test('a public server: visitors are told apart behind a proxy, and total storage is capped', async (t) => {
  const start = async (options) => {
    const app = createPotluck(options);
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    t.after(() => app.close());
    return async (method, path, { ip, token, body } = {}) => (await fetch(`http://127.0.0.1:${app.server.address().port}${path}`, {
      method, body: body && JSON.stringify(body), headers: { Connection: 'close', ...ip && { 'X-Forwarded-For': ip }, ...token && { Authorization: `Bearer ${token}` } },
    }));
  };
  const guess = async (call, ips) => { let last; for (const ip of ips) last = (await call('GET', '/api/rooms/NOPE', { ip })).status; return last; };

  const proxied = await start({ trustProxy: true });
  // The client can invent the first address, never the last one.
  assert.equal(await guess(proxied, Array.from({ length: 41 }, (_, i) => `9.9.9.${i}, 1.1.1.1`)), 429);
  assert.equal(await guess(proxied, ['2.2.2.2']), 404);
  const direct = await start({});
  assert.equal(await guess(direct, Array.from({ length: 41 }, (_, i) => `1.1.1.${i}`)), 429);

  const small = await start({ maxBytes: 10 });
  const { token, code, memberId } = await (await small('POST', '/api/rooms', { body: { name: 'A', memberName: 'Ana' } })).json();
  const ben = await (await small('POST', `/api/rooms/${code}/join`, { body: { memberName: 'Ben' } })).json();
  assert.ok(memberId && ben.memberId);
  const res = await small('POST', '/api/handoffs', { token, body: { title: 'T', body: 'more than ten bytes', to: [{ member: ben.memberId }] } });
  assert.equal(res.status, 507, await res.text());
});

test('the web app is compressed and only sent again when it changes', async (t) => {
  const app = createPotluck();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => app.close());
  const get = (headers) => fetch(`http://127.0.0.1:${app.server.address().port}/three.js`, { headers: { Connection: 'close', ...headers } });
  const file = readFileSync(new URL('../public/three.js', import.meta.url), 'utf8');
  const zipped = await get({ 'Accept-Encoding': 'gzip' });
  assert.ok(Number(zipped.headers.get('content-length')) < file.length / 3);
  assert.equal(await zipped.text(), file);
  const plain = await get({ 'Accept-Encoding': 'identity' });
  assert.equal(plain.headers.get('content-encoding'), null);
  assert.equal(await plain.text(), file);
  assert.equal((await get({ 'If-None-Match': zipped.headers.get('etag') })).status, 304);
});
