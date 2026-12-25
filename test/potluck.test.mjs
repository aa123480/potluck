import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createPotluck } from '../server.mjs';
import { newKey, openEvent, openResponse, seal, sealRequest } from '../public/seal.mjs';
import { readEvents, redact, trimTurns } from '../public/potluck.mjs';
import { CLI, claudeLog, git, jsonl, laptop, setup } from './helpers.mjs';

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

test('new files travel with the handoff, except secrets', async (t) => {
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
  mkdirSync(join(a.project, 'src'));
  writeFileSync(join(a.project, 'src', 'new page [1].js'), 'made by the agent\n');
  writeFileSync(join(a.project, 'logo.bin'), Buffer.from([0, 255, 1, 254, 0, 7]));
  writeFileSync(join(a.project, 'staged.js'), 'staged\n');
  git(a.project, 'add', 'staged.js');
  writeFileSync(join(a.project, '.env'), 'PLAIN=1\n');
  writeFileSync(join(a.project, 'config.js'), 'const key = "sk-ant-abcdefghijklmnop1234567890"\n');
  claudeLog(a);
  const before = git(a.project, 'status', '--porcelain');
  const sent = await a.run('share', '--to', 'ben', '--yes');
  assert.equal(sent.status, 0, sent.out);
  assert.match(sent.out, /seem to hold secrets: \.env, config\.js/);
  assert.doesNotMatch(sent.out, /New files left out/);
  assert.match(readFileSync(join(a.root, 'home', 'last-share.md'), 'utf8'), /Not in the patch:\*\* `\.env`, `config\.js`/);
  assert.equal(git(a.project, 'status', '--porcelain'), before, 'the sender\'s staging area is untouched');

  assert.equal((await b.run('pull')).status, 0);
  const folder = join(b.project, '.potluck', '1');
  assert.match(readFileSync(join(folder, 'context.md'), 'utf8'), /creates these new files: .*new page \[1\]\.js/);
  git(b.project, 'apply', join(folder, 'uncommitted.patch'));
  assert.equal(readFileSync(join(b.project, 'login.js'), 'utf8').trim(), 'new');
  assert.equal(readFileSync(join(b.project, 'src', 'new page [1].js'), 'utf8').trim(), 'made by the agent');
  assert.equal(readFileSync(join(b.project, 'staged.js'), 'utf8').trim(), 'staged');
  assert.deepEqual([...readFileSync(join(b.project, 'logo.bin'))], [0, 255, 1, 254, 0, 7]);
  assert.ok(!existsSync(join(b.project, '.env')) && !existsSync(join(b.project, 'config.js')));
});

test('a project with no commits yet can still be handed over', async (t) => {
  const s = await setup(t);
  const a = laptop(s, 'ana');
  const b = laptop(s, 'ben');
  await a.join(s.ana);
  await b.join(s.ben);
  writeFileSync(join(a.project, 'first.js'), 'hello\n');
  claudeLog(a);
  assert.equal((await a.run('share', '--to', 'ben', '--yes')).status, 0);
  assert.equal((await b.run('pull')).status, 0);
  git(b.project, 'apply', join(b.project, '.potluck', '1', 'uncommitted.patch'));
  assert.equal(readFileSync(join(b.project, 'first.js'), 'utf8').trim(), 'hello');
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
  s.children.push(child);
  const waiting = new Map();
  const refused = [];
  let buffer = '';
  child.stdout.on('data', (d) => {
    const lines = (buffer + d).split('\n');
    buffer = lines.pop();
    for (const l of lines) { const m = JSON.parse(l); if (m.id === null) refused.push(m.error.code); else waiting.get(m.id)(m.result); }
  });
  let n = 0;
  const rpc = (method, params) => new Promise((r) => { waiting.set(++n, r); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`); });
  const tool = async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); return { text: r.content[0].text, isError: r.isError }; };
  await rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code' } });
  assert.equal((await rpc('tools/list')).tools.length, 6);
  assert.match((await tool('team_status', {})).text, /@ben/);
  const share = (extra) => tool('share_handoff', { title: 'Login', summary: 'Form is done.', to: [{ handle: 'ben', part: 'tests' }], ...extra });
  assert.match((await share({ files: ['.env'] })).text, /secrets/);
  writeFileSync(join(a.root, 'private.txt'), 'x');
  for (const file of ['../private.txt', '../does-not-exist.txt', join(a.root, 'private.txt'), join(a.root, 'nope.txt')]) assert.match((await share({ files: [file] })).text, /outside the project/); // the same answer whether it exists or not
  assert.match((await share({ files: ['nope.txt'] })).text, /No such file/);
  assert.match((await share({ to: [{ handle: 'zed' }] })).text, /People: ana, ben, cy/);
  assert.match((await share({})).text, /Sent as #1/);
  child.stdin.write('null\n42\n[]\n{broken\n');
  for (const reason of [undefined, '   ', 5]) assert.match((await tool('report_stuck', { id: 1, reason })).text, /reason is required/);
  assert.match((await tool('post_message', {})).text, /text is required/);
  assert.match((await share({ to: 'ben' })).text, /who this is for/);
  assert.match((await tool('finish_handoff', {})).text, /number of the handoff/);
  assert.deepEqual(refused, [-32600, -32600, -32600, -32700]);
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

test('a plan kept as separate tasks is included', async (t) => {
  const s = await setup(t);
  const a = laptop(s, 'ana');
  await a.join(s.ana);
  claudeLog(a);
  const use = (id, name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const result = (id, content) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
  const log = join(a.root, 'claude', 'projects', a.project.replace(/[^A-Za-z0-9]/g, '-'), 'a.jsonl');
  writeFileSync(log, `${readFileSync(log, 'utf8')}\n${jsonl([
    use('x', 'TaskCreate', { subject: 'Draw logo' }), result('x', 'Task #7 created'), use('y', 'TaskCreate', { subject: 'Add sound' }), result('y', [{ type: 'text', text: 'Task #8 created' }]),
    use('z', 'TaskUpdate', { taskId: '7', status: 'completed' }), use('w', 'TaskUpdate', { taskId: 8, status: 'in_progress' }),
  ])}`);
  assert.equal((await a.run('share', '--yes')).status, 0);
  const { packet } = await s.api('GET', '/api/handoffs/1', null, s.ben.token);
  assert.ok(packet.body.includes('- [x] Draw logo\n- [ ] Add sound (in progress)'), packet.body);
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
    s.children.push(child);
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

test('on a private server only the owner starts teams, and invited people join', async (t) => {
  const app = createPotluck({ ownerKey: 'correct horse battery' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => app.close());
  const call = async (path, body) => { const r = await fetch(`http://127.0.0.1:${app.server.address().port}${path}`, body && { method: 'POST', body: JSON.stringify(body) }); return [r.status, await r.json()]; };
  assert.deepEqual(await call('/api/server'), [200, { private: true }]);
  const team = { name: 'Mine', memberName: 'Ana' };
  const [status, made] = await call('/api/rooms', { ...team, ownerKey: 'correct horse battery' });
  assert.equal(status, 200);
  for (const ownerKey of [undefined, '', 'wrong', null, ['correct horse battery'], { a: 1 }]) assert.equal((await call('/api/rooms', { ...team, ownerKey }))[0], 403);
  assert.equal((await call(`/api/rooms/${made.code}/join`, { memberName: 'Ben' }))[0], 200);
  for (let i = 0; i < 4; i++) await call('/api/rooms', { ...team, ownerKey: `guess ${i}` });
  assert.equal((await call('/api/rooms', { ...team, ownerKey: 'guess' }))[0], 429);
  assert.equal((await call('/api/rooms', { ...team, ownerKey: 'correct horse battery' }))[0], 200);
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

test('an encrypted team: everything works and the server never holds it in the clear', async (t) => {
  const s = await setup(t, { encrypted: true });
  const a = laptop(s, 'ana');
  const b = laptop(s, 'ben');
  await a.join(s.ana);
  await b.join(s.ben);
  writeFileSync(join(a.project, 'login.js'), 'old\n');
  git(a.project, 'add', '.');
  git(a.project, 'commit', '-qm', 'SECRET-COMMIT-SUBJECT');
  git(b.project, 'pull', '-q', a.project, 'main');
  writeFileSync(join(a.project, 'login.js'), 'new\n');
  writeFileSync(join(a.project, 'SECRET-FILE-NAME.txt'), 'SECRET-FILE-BODY');
  claudeLog(a);

  const sent = await a.run('share', '--to', 'ben', '--part', 'ben=SECRET-PART', '--yes');
  assert.equal(sent.status, 0, sent.out);
  assert.equal((await a.run('say', 'SECRET-MESSAGE')).status, 0);
  const status = await b.run('status');
  assert.match(status.out, /SECRET-MESSAGE/);
  assert.match(status.out, /SECRET-PART/);
  assert.match(status.out, /"Build the login page"/);

  const got = await b.run('pull');
  assert.equal(got.status, 0, got.out);
  assert.match(got.out, /Your part: SECRET-PART/);
  const folder = join(b.project, '.potluck', '1');
  assert.match(readFileSync(join(folder, 'context.md'), 'utf8'), /SECRET-COMMIT-SUBJECT/);
  git(b.project, 'apply', join(folder, 'uncommitted.patch'));
  assert.equal(readFileSync(join(b.project, 'SECRET-FILE-NAME.txt'), 'utf8').trim(), 'SECRET-FILE-BODY');

  assert.equal((await b.run('stuck', '1')).status, 1, 'being stuck needs a reason');
  assert.equal((await b.run('stuck', '1', '--note', 'SECRET-REASON')).status, 0);
  assert.match((await a.run('status')).out, /Ben: stuck, "SECRET-REASON"/);
  assert.equal((await b.run('done', '1', '--note', 'SECRET-RESULT')).status, 0);
  assert.match((await a.run('status')).out, /Ben: done, "SECRET-RESULT"/);

  await new Promise((r) => setTimeout(r, 700)); // let the server save
  const data = join(s.dir, 'data');
  const disk = readdirSync(data, { recursive: true }).filter((f) => f.endsWith('.json')).map((f) => readFileSync(join(data, f), 'utf8')).join('');
  assert.ok(disk.includes('"head":"e1.'));
  for (const plain of ['SECRET-', 'login page', 'login.js', 'uncommitted.patch', s.key]) assert.ok(!disk.includes(plain), plain);

  // Nothing unsealed is accepted, so an old or careless client cannot leak into the team.
  await s.api('POST', '/api/messages', { text: 'hi' }, s.ana.token, 400);
  await s.api('POST', '/api/handoffs', { title: 'T', body: 'B', to: [{ member: 'ben' }] }, s.ana.token, 400);
  await s.api('PATCH', '/api/me', { git: { branch: 'main', commit: '', ahead: 0, changed: [] } }, s.ana.token, 400);
  // A computer given the code without the key is turned away.
  const { pair } = await s.api('POST', '/api/pair', {}, s.cy.token);
  const c = laptop(s, 'cy');
  const refused = await c.run('join', s.base, pair);
  assert.equal(refused.status, 1);
  assert.match(refused.out, /no key/);
});

test('sealed things cannot be read with another key, moved, or forged by the server', async () => {
  const key = newKey();
  const message = { id: 'm', from: 'x', kind: 'chat', text: 'INJECTED', ts: 1 };
  const open = async (m) => (await openEvent(key, 'ROOM', { type: 'message', message: m })).message.text;
  const sealed = (await sealRequest(key, 'ROOM', 'POST', '/api/messages', { text: 'hello' })).sealed;
  assert.equal(await open({ ...message, sealed }), 'hello');
  for (const bad of [message, { ...message, sealed: await seal(newKey(), { text: 'x' }, 'ROOM:message') }, { ...message, sealed: await seal(key, { text: 'x' }, 'OTHER:message') }]) {
    assert.match(await open(bad), /cannot be decrypted/);
  }
  // A packet from one handoff cannot be served as another's.
  const make = (body) => sealRequest(key, 'ROOM', 'POST', '/api/handoffs', { title: 'T', body, to: [{ member: 'ben' }] });
  const [one, two] = [await make('one'), await make('two')];
  const answer = (head, packet) => openResponse(key, 'ROOM', 'GET', '/api/handoffs/1', { handoff: { id: 1, head, to: [] }, packet });
  assert.equal((await answer(one.sealed.head, { sealed: one.sealed.packet })).packet.body, 'one');
  await assert.rejects(answer(one.sealed.head, { sealed: two.sealed.packet }), /cannot be decrypted/);
  await assert.rejects(answer(one.sealed.head, { body: 'INJECTED', files: [] }), /cannot be decrypted/);
  // A note cannot be moved to another status or handoff.
  const { note } = await sealRequest(key, 'ROOM', 'POST', '/api/handoffs/1/status', { status: 'stuck', note: 'no key' });
  const shown = async (id, status) => (await openResponse(key, 'ROOM', 'POST', `/api/handoffs/${id}/status`, { id, head: one.sealed.head, to: [{ member: 'x', status, note }] })).to[0].note;
  assert.deepEqual([await shown(1, 'stuck'), await shown(1, 'done'), await shown(2, 'stuck')], ['no key', '', '']);
  // Names chosen by a teammate are made safe on arrival, since the server cannot see them.
  const evil = await sealRequest(key, 'ROOM', 'POST', '/api/handoffs', { title: 'T', body: 'B', to: [], files: [{ name: '..\\..\\evil.sh', data: 'aGk=' }, { name: 'CON.txt', data: 'aGk=' }] });
  const names = (await answer(evil.sealed.head, { sealed: evil.sealed.packet })).packet.files.map((f) => f.name);
  assert.deepEqual(names, ['evil.sh', '_CON.txt']);
});

test('mistakes on the command line are explained before anything is sent', async (t) => {
  const s = await setup(t);
  const a = laptop(s, 'ana');
  await a.join(s.ana);
  for (const [args, says] of [
    [['share', '--to', 'nobody', '--yes', '--note', 'x'], /Nobody here is called "nobody"\. People: ben, cy/], [['share', '--part', 'ana=x', '--yes', '--note', 'x'], /yourself/],
    [['done', 'abc'], /number of the handoff/], [['done', '99'], /no handoff #99/], [['say', '--to', 'ben', 'hi'], /whole team/], [['say'], /Usage/],
  ]) { const r = await a.run(...args); assert.equal(r.status, 1, `${args}: ${r.out}`); assert.match(r.out, says); assert.doesNotMatch(r.out, /Size:|Assertion/); }
  assert.equal((await s.snap(s.ben.token)).handoffs.length, 0);
});

test('doctor finds what is missing and says when all is well', async (t) => {
  const s = await setup(t, { encrypted: true });
  const a = laptop(s, 'ana');
  let r = await a.run('doctor');
  assert.equal(r.status, 1);
  assert.match(r.out, /FIX +This folder is not connected/);
  await a.join(s.ana);
  claudeLog(a);
  r = await a.run('doctor');
  assert.equal(r.status, 0, r.out);
  for (const line of [/ok +Last session: claude/, /live updates work/, /this computer has the key/, /Ready to go/]) assert.match(r.out, line);
  await s.api('DELETE', '/api/link', null, s.ana.token);
  r = await a.run('doctor');
  assert.equal(r.status, 1);
  assert.match(r.out, /disconnected from the team/);
});

test('the npx entry point runs the command line tool and the server', async (t) => {
  const bin = fileURLToPath(new URL('../bin/potluck.mjs', import.meta.url));
  const data = mkdtempSync(join(tmpdir(), 'potluck-serve-'));
  const child = spawn(process.execPath, [bin, 'serve'], { env: { ...process.env, PORT: '0', HOST: '127.0.0.1', POTLUCK_DATA: data } });
  t.after(() => { child.kill(); rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  let out = '';
  await new Promise((done, fail) => { child.stdout.on('data', (d) => { out += d; if (out.includes('http')) done(); }); child.on('exit', () => fail(new Error(out))); });
  const help = spawn(process.execPath, [bin, '--help']);
  let text = '';
  help.stdout.on('data', (d) => { text += d; });
  await new Promise((r) => help.on('close', r));
  assert.match(text, /join <server> <code>/);
});
