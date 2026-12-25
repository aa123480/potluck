// Uses the installed widget the way a person would, against a throwaway encrypted team, and saves screenshots.
//   node widget/scripts/try-app.mjs <path to the app's executable> <folder for screenshots>
// Meant for a machine without your own Claude sessions, such as GitHub's: it opens windows and uses the real settings folder.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, jsonl, laptop, setup } from '../../test/helpers.mjs';

const [exe, shots] = process.argv.slice(2);
const PORT = 9333;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, seconds = 20) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(150)) { const v = await check().catch(() => null); if (v) return v; }
  throw new Error(`Timed out: ${what}`);
}
const step = (text) => console.log(`ok  ${text}`);
const cleanups = [];
mkdirSync(shots, { recursive: true });

const s = await setup({ after: (f) => cleanups.push(f) }, { encrypted: true });
const [a, b] = [laptop(s, 'ana'), laptop(s, 'ben')];
await b.join(s.ben);
writeFileSync(path.join(a.project, 'login.js'), 'old\n');
git(a.project, 'add', '.');
git(a.project, 'commit', '-qm', 'start');
writeFileSync(path.join(a.project, 'login.js'), 'new\n');
const log = path.join(a.root, 'claude', 'projects', a.project.replace(/[^A-Za-z0-9]/g, '-'), 'a.jsonl');
mkdirSync(path.dirname(log), { recursive: true });
const row = (type, content, extra) => ({ type, cwd: a.project, sessionId: 'a', uuid: String(Math.random()), timestamp: new Date().toISOString(), message: { role: type, content }, ...extra });
writeFileSync(log, `${jsonl([
  row('user', 'Build the login page'),
  row('assistant', [{ type: 'text', text: 'Using sessions. key sk-ant-abcdefghijklmnop1234567890' }, { type: 'tool_use', id: 't', name: 'TodoWrite', input: { todos: [{ content: 'Wire the form', status: 'in_progress', activeForm: 'Wiring the form' }] } }]),
])}\n`);

const env = { ...a.env, POTLUCK_WIDGET_NO_ACCOUNT: '1', POTLUCK_TICK_MS: '300', POTLUCK_REPACK_MS: '300', POTLUCK_DELAY_MS: '6000' };
let errors = '';
const app = spawn(exe, [`--remote-debugging-port=${PORT}`], { env, stdio: ['ignore', 'ignore', 'pipe'] });
app.stderr.on('data', (d) => { errors += d; });
const ended = new Promise((r) => app.on('exit', r));
let failed = false;
try {
  // ---------- a remote control for the widget's window ----------
  const target = await until('the widget opens a window', async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((x) => x.type === 'page'), 45);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((yes, no) => { ws.onopen = yes; ws.onerror = no; });
  const waiting = new Map();
  let n = 0;
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) waiting.get(m.id)(m); else if (m.method === 'Runtime.exceptionThrown') errors += `\nPAGE ERROR ${JSON.stringify(m.params.exceptionDetails).slice(0, 500)}`; };
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Runtime.enable');
  const js = async (expression) => { const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 400)); return result.result.value; };
  const click = (selector) => until(`a button ${selector}`, () => js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e || e.disabled || !e.offsetParent) return false; e.click(); return true; })()`));
  const text = (selector) => js(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`);
  const shot = async (name) => { await pause(500); writeFileSync(path.join(shots, `${name}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); };

  await until('the card shows', () => js(`document.readyState === 'complete' && document.querySelector('#title').innerText !== 'Loading…'`));
  await shot('1-card');
  step(`opens (${await js('navigator.userAgent.match(/Electron\\/[\\d.]+/)[0]')})`);

  // ---------- "Open in the Potluck widget" on the web page ----------
  const { pair } = await s.api('POST', '/api/pair', {}, s.ana.token);
  const link = `potluck://join?server=${encodeURIComponent(s.base)}&pair=${pair}.${s.key}&lifeboat=1`;
  if (process.platform === 'darwin') execFileSync('open', [link]);
  else if (process.platform === 'win32') execFileSync('powershell', ['-NoProfile', '-Command', `Start-Process '${link}'`]);
  else spawn(exe, [link], { env });
  await until('the link opens the connect form', () => js(`Boolean(document.querySelector('#connectForm'))`));
  await js(`(() => { const d = document.querySelector('#connectForm [name=dir]'); const o = [...d.options].find((o) => o.value.toLowerCase() === ${JSON.stringify(a.project.toLowerCase())}); if (!o) throw new Error('not offered: ' + [...d.options].map((o) => o.value)); d.value = o.value; d.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await shot('2-connect');
  await click('#connectForm .btn.primary');
  await until('connected', async () => /Connected to Hack/.test(await text('#viewIsland')) && /Build the login page/.test(await text('#viewIsland')));
  await click('[data-act=closeConnected]');
  await until('teammates show', async () => /Ben/.test(await text('#viewIsland')));
  await shot('3-island');
  step('a link from the web page connects the project, and the session is stored');

  for (const tab of ['tasks', 'usage', 'settings']) { await click(`[data-tab=${tab}]`); await shot(`4-${tab}`); }
  await click('[data-tab=tasks]');
  await until('the plan shows', async () => /Wir(e|ing) the form/.test(await text('#viewTasks')));
  step('tasks, usage and settings open');

  // ---------- the usage limit ----------
  appendFileSync(log, `${JSON.stringify(row('assistant', [{ type: 'text', text: "You've hit your session limit" }], { isApiErrorMessage: true, error: 'rate_limit' }))}\n`);
  await until('the countdown', async () => /Sailing to/.test(await text('#subtitle')));
  await click('[data-tab=island]');
  await shot('5-leaving');
  await until('it leaves by itself', async () => /Sent #1 to/.test(await text('#viewIsland')));
  const got = await b.run('pull');
  assert.equal(got.status, 0, got.out);
  const context = readFileSync(path.join(b.project, '.potluck', '1', 'context.md'), 'utf8');
  assert.ok(context.includes('Build the login page') && context.includes('Wire the form') && !context.includes('sk-ant-'));
  assert.ok(existsSync(path.join(b.project, '.potluck', '1', 'uncommitted.patch')));
  const data = path.join(s.dir, 'data');
  const onServer = readdirSync(data, { recursive: true }).filter((f) => f.endsWith('.json')).map((f) => readFileSync(path.join(data, f), 'utf8')).join('');
  assert.ok(!onServer.includes('Build the login page'));
  step('at the limit it counts down and sends; the teammate can read it, the server cannot');

  // ---------- a teammate's context ----------
  const back = await b.run('share', '--to', 'ana', '--part', 'ana=check the tests', '--title', 'Form is wired', '--note', 'See login.js', '--no-session', '--yes');
  assert.equal(back.status, 0, back.out);
  await until('the card says so', async () => /Ben sent you context/.test(await text('#title')));
  await shot('6-arrived');
  await click('#cardActions [data-act=pickUp]');
  await until('it is saved', async () => existsSync(path.join(a.project, '.potluck', '2', 'context.md')));
  await click('#viewIsland [data-act=finish]');
  await until('the sender sees it is done', async () => (await s.snap(s.ben.token)).handoffs[1].to[0].status === 'done');
  step('a handoff arrives, is picked up and marked done');

  await js('void widget.quit()').catch(() => {});
  assert.equal(await Promise.race([ended.then(() => 'quit'), pause(15_000).then(() => 'still running')]), 'quit');
  step('quits');
  const bad = errors.split('\n').filter((l) => /PAGE ERROR|Error:|Cannot find|UnhandledPromise/.test(l));
  assert.deepEqual(bad, []);
  step('no errors');
} catch (e) {
  failed = true;
  console.error(`FAIL ${e.stack}\n--- the app said:\n${errors.slice(-3000)}`);
} finally {
  app.kill();
  await Promise.race([ended, pause(5000)]);
  for (const f of cleanups) try { await f(); } catch { /* the folder may still be in use */ }
}
process.exit(failed ? 1 : 0);
