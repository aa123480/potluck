// Potluck relay: hosts rooms, passes context between teammates, serves the web app. See PROTOCOL.md.
import http from 'node:http';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { gzipSync } from 'node:zlib';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeNames } from './public/seal.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENTS = ['', 'claude', 'codex', 'gemini', 'copilot', 'cursor', 'other'];
const agentOf = (value) => (AGENTS.includes(value) ? value : fail(400, 'Unknown AI.'));
const MB = 1024 * 1024;
const LIMIT = {
  rooms: 500, seats: 8, messages: 300, text: 8000, body: 23 * MB, smallBody: 64 * 1024, packet: 12 * MB, roomBytes: 100 * MB,
  sealedPacket: 22 * MB, sealedSmall: 60_000, // encrypted 12 MB of attachments grows to about 22 MB
  files: 20, handoffs: 200, pairMs: 15 * 60_000, idleMs: 14 * 86_400_000,
};
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
};

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new HttpError(status, message); };
const hash = (s) => createHash('sha256').update(s).digest('hex');
const newId = () => randomBytes(9).toString('base64url');
const code = () => Array.from({ length: 10 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[randomInt(31)]).join('');

function line(value, max, label, required = true) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') fail(400, `${label} must be text.`);
  value = value.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (required && !value) fail(400, `${label} is required.`);
  if (value.length > max) fail(400, `${label} is too long (max ${max} characters).`);
  return value;
}
function repoUrl(value) {
  value = line(value, 300, 'Repo URL', false);
  if (!value) return '';
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol)) fail(400, 'Repo URL must start with https://.');
  if (url.username || url.password) fail(400, 'Remove the username or token from the repo URL; everyone in the room can see it.');
  return value;
}
/** Something encrypted by a team member. The server only checks its shape and size. */
function sealed(value, max, label) {
  if (typeof value !== 'string' || !/^e1\.[\w-]+$/.test(value)) fail(400, `This team is encrypted, so ${label} must be too. Connect your computer again from the web app to update Potluck.`);
  if (value.length > max) fail(413, `${label} is too large.`);
  return value;
}
function gitState(value) {
  if (value === null) return null;
  if (typeof value !== 'object' || !Array.isArray(value.changed)) fail(400, 'git is malformed.');
  return {
    branch: line(value.branch, 200, 'Branch', false), commit: line(value.commit, 200, 'Commit', false),
    ahead: Number.isInteger(value.ahead) && value.ahead > 0 ? value.ahead : 0,
    changed: value.changed.slice(0, 50).map((f) => line(f, 300, 'Path', false)),
  };
}

function usageLevel(value) {
  if (value === null) return null;
  const { pct, resetsAt = null } = value ?? {};
  if (!Number.isFinite(pct) || pct < 0 || !(resetsAt === null || Number.isSafeInteger(resetsAt))) fail(400, 'usage is malformed.');
  return { pct: Math.min(100, Math.round(pct)), resetsAt };
}

export function createPotluck({ dataDir = null, heartbeatMs = 15_000, trustProxy = false, maxBytes = 2048 * MB, ownerKey = '' } = {}) {
  // The nearest proxy appends the address it saw; anything before that was written by the client.
  const ipOf = (req) => (trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;
  const rooms = new Map();
  const sessions = new Map(); // token hash -> { room, member, device }
  const streams = new Map(); // member id -> Map<response, 'web' | 'agent' | 'widget'>
  const usage = new Map(); // member id -> { pct, resetsAt }, for as long as their widget is connected
  const buckets = new Map();
  const memoryPackets = new Map();
  const packing = new Map(); // request id -> { memberId, expiresAt }
  let timer = null;

  // ---------- storage: rooms in one file, each packet in its own ----------
  const roomsFile = dataDir && join(dataDir, 'rooms.json');
  const packetFile = (key) => join(dataDir, 'packets', `${key}.json`);
  function putPacket(key, packet) {
    if (!dataDir) return memoryPackets.set(key, packet);
    mkdirSync(join(dataDir, 'packets'), { recursive: true });
    writeFileSync(packetFile(key), JSON.stringify(packet), { mode: 0o600 });
  }
  async function getPacket(key) {
    if (!dataDir) return memoryPackets.get(key);
    return JSON.parse(await readFile(packetFile(key), 'utf8'));
  }
  function dropPacket(key) {
    memoryPackets.delete(key);
    if (dataDir) rmSync(packetFile(key), { force: true });
  }
  function dropRoom(room) {
    for (const h of room.handoffs) dropPacket(h.key);
    for (const m of room.members) for (const t of [m.web, m.device]) sessions.delete(t);
    rooms.delete(room.code);
  }
  function register(room, member) {
    sessions.set(member.web, { room, member, device: false });
    if (member.device) sessions.set(member.device, { room, member, device: true });
  }
  function load() {
    let raw;
    try { raw = readFileSync(roomsFile, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    for (const room of JSON.parse(raw).rooms) {
      room.pairs = [];
      rooms.set(room.code, room);
      for (const m of room.members) register(room, m);
      if (Date.now() - room.activeAt > LIMIT.idleMs) dropRoom(room);
    }
  }
  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!dataDir) return;
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(`${roomsFile}.tmp`, JSON.stringify({ rooms: [...rooms.values()].map(({ pairs, ...r }) => r) }), { mode: 0o600 });
    renameSync(`${roomsFile}.tmp`, roomsFile);
  }
  function save(room) {
    room.activeAt = Date.now();
    if (dataDir && !timer) timer = setTimeout(() => { try { flush(); } catch (e) { console.error(`Could not save: ${e.message}`); } }, 500);
  }

  // ---------- views and events ----------
  const viewRoom = ({ code, name, goal, repo, encrypted }) => ({ code, name, goal, repo, encrypted: Boolean(encrypted) });
  const viewHandoff = ({ key, ...h }) => h;
  function viewMember({ web, device, ...m }) {
    const open = [...streams.get(m.id)?.values() ?? []];
    // The widget runs all day, so on its own it does not mean that someone is here.
    return {
      ...m, linked: Boolean(device), online: open.some((kind) => kind !== 'widget'), working: open.includes('agent'),
      widget: open.includes('widget'), usage: usage.get(m.id) ?? null,
    };
  }
  function write(res, event) {
    if (res.writableLength > 16 * MB) return res.destroy(); // stuck reader; it will reconnect
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }
  const broadcast = (room, event) => { for (const m of room.members) for (const res of streams.get(m.id)?.keys() ?? []) write(res, event); };
  /** Send to one member's browser tabs, or to one stream of another kind. */
  const direct = (memberId, kind, event) => {
    const targets = [...streams.get(memberId) ?? []].filter(([, k]) => k === kind).map(([res]) => res);
    for (const res of kind === 'web' ? targets : targets.slice(-1)) write(res, event);
    return targets.length > 0;
  };
  const emitMember = (room, m) => broadcast(room, { type: 'member', member: viewMember(m) });
  const heartbeat = setInterval(() => {
    for (const open of streams.values()) for (const res of open.keys()) res.write(': hb\n\n');
    for (const [key, b] of buckets) if (b.reset < Date.now()) buckets.delete(key);
    for (const [key, p] of packing) if (p.expiresAt < Date.now()) packing.delete(key);
  }, heartbeatMs);
  heartbeat.unref();

  function limit(key, max) {
    let b = buckets.get(key);
    if (!b || b.reset < Date.now()) buckets.set(key, (b = { count: 0, reset: Date.now() + 60_000 }));
    if (++b.count > max) fail(429, 'Too many requests. Wait a minute and try again.');
  }
  function post(room, from, text, kind = 'chat', via = 'web', secret) {
    const message = { id: newId(), ts: Date.now(), from: from?.id ?? null, kind, via, text, ...secret && { sealed: secret } };
    room.messages.push(message);
    if (room.messages.length > LIMIT.messages) room.messages.shift();
    broadcast(room, { type: 'message', message });
    save(room);
    return message;
  }
  const system = (room, text) => post(room, null, text, 'system');

  function addMember(room, rawName, agent = '') {
    const name = line(rawName, 30, 'Your name');
    if (room.members.length >= LIMIT.seats) fail(409, `This team is full (${LIMIT.seats} people).`);
    const base = name.normalize('NFKD').replace(/['’\p{M}]/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'guest';
    let handle = base;
    for (let n = 2; room.members.some((m) => m.handle === handle); n++) handle = `${base}-${n}`;
    const token = randomBytes(32).toString('base64url');
    const member = {
      id: newId(), name, handle, seat: room.members.length, agent: agentOf(agent), outOfUsage: false, git: null, seenAt: Date.now(),
      web: hash(token), device: null,
    };
    room.members.push(member);
    register(room, member);
    emitMember(room, member);
    system(room, `${name} landed.`);
    return { code: room.code, token, memberId: member.id };
  }
  function unlink(member) {
    if (!member.device) return;
    sessions.delete(member.device);
    member.device = null;
    for (const [res, kind] of streams.get(member.id) ?? []) if (kind !== 'web') res.destroy();
  }

  // ---------- routes ----------
  const findRoom = (req, raw) => rooms.get(raw.toUpperCase())
    ?? (limit(`miss:${ipOf(req)}`, 40), fail(404, 'No team has that code. Check the invite link.'));
  const findHandoff = (room, raw) => room.handoffs.find((h) => h.id === Number(raw)) ?? fail(404, `There is no handoff #${raw}.`);
  const webOnly = (device) => { if (device) fail(403, 'Do this in the web app.'); };

  function readFiles(value = []) {
    if (!Array.isArray(value) || value.length > LIMIT.files) fail(400, `Attach at most ${LIMIT.files} files.`);
    return safeNames(value.map((f) => {
      if (typeof f?.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(f.data)) fail(400, 'An attached file is malformed.');
      return { name: line(f.name, 300, 'File name'), data: f.data };
    }));
  }

  /** On a private server only its owner starts teams. Teammates still join with the invite link. */
  function ownerOnly(req, given) {
    if (!ownerKey) return;
    const right = typeof given === 'string' && timingSafeEqual(Buffer.from(hash(given.trim())), Buffer.from(hash(ownerKey)));
    if (right) return;
    limit(`owner:${ipOf(req)}`, 10);
    fail(403, 'This server is private. Only its owner can start a team; the owner password is missing or wrong.');
  }

  const open = {
    'GET /api/server': () => ({ private: Boolean(ownerKey) }),
    'POST /api/rooms': ({ req, body }) => {
      limit(`create:${ipOf(req)}`, 20);
      ownerOnly(req, body.ownerKey);
      const room = {
        code: code(), name: line(body.name, 60, 'Team name'), goal: line(body.goal, 500, 'Goal', false), repo: repoUrl(body.repo),
        activeAt: Date.now(), nextHandoff: 1, members: [], messages: [], handoffs: [], pairs: [], encrypted: body.encrypted === true,
      };
      line(body.memberName, 30, 'Your name');
      agentOf(body.agent ?? '');
      for (const r of rooms.values()) if (Date.now() - r.activeAt > LIMIT.idleMs) dropRoom(r);
      if (rooms.size >= LIMIT.rooms) fail(503, 'This server is full.');
      rooms.set(room.code, room);
      return addMember(room, body.memberName, body.agent);
    },
    'GET /api/rooms/:id': ({ req, param }) => {
      const room = findRoom(req, param);
      return { name: room.name, goal: room.goal, members: room.members.map((m) => m.name), encrypted: Boolean(room.encrypted) };
    },
    'POST /api/rooms/:id/join': ({ req, param, body }) => addMember(findRoom(req, param), body.memberName, body.agent),
    'POST /api/link': ({ req, body }) => {
      const wanted = hash(String(body.pair ?? '').trim().toUpperCase());
      for (const room of rooms.values()) {
        const i = room.pairs.findIndex((p) => p.hash === wanted && p.expiresAt > Date.now());
        if (i < 0) continue;
        const [{ memberId }] = room.pairs.splice(i, 1);
        const member = room.members.find((m) => m.id === memberId);
        unlink(member);
        const token = randomBytes(32).toString('base64url');
        member.device = hash(token);
        register(room, member);
        emitMember(room, member);
        system(room, `${member.name} connected their computer.`);
        return { token, memberId, handle: member.handle, roomName: room.name, code: room.code, encrypted: Boolean(room.encrypted) };
      }
      limit(`miss:${ipOf(req)}`, 40);
      fail(404, 'That code is wrong, used or expired. Get a new one from the web app.');
    },
  };

  const authed = {
    'PATCH /api/room': ({ room, me, body }) => {
      const next = {};
      if ('name' in body) next.name = line(body.name, 60, 'Team name');
      if ('goal' in body) next.goal = line(body.goal, 500, 'Goal', false);
      if ('repo' in body) next.repo = repoUrl(body.repo);
      Object.assign(room, next);
      broadcast(room, { type: 'room', room: viewRoom(room) });
      system(room, `${me.name} updated the team details.`);
      return viewRoom(room);
    },
    'POST /api/pair': ({ room, me, device }) => {
      webOnly(device);
      limit(`pair:${me.id}`, 20);
      const pair = code();
      const expiresAt = Date.now() + LIMIT.pairMs;
      room.pairs = [...room.pairs.filter((p) => p.expiresAt > Date.now() && p.memberId !== me.id), { hash: hash(pair), memberId: me.id, expiresAt }];
      return { pair, expiresAt };
    },
    'DELETE /api/link': ({ room, me, device }) => {
      webOnly(device);
      unlink(me);
      Object.assign(me, { git: null });
      emitMember(room, me);
      save(room);
      return { ok: true };
    },
    'PATCH /api/me': ({ room, me, body, device }) => {
      const wasOut = me.outOfUsage;
      const next = {};
      if ('agent' in body) next.agent = agentOf(body.agent);
      if ('outOfUsage' in body) next.outOfUsage = typeof body.outOfUsage === 'boolean' ? body.outOfUsage : fail(400, 'outOfUsage must be true or false.');
      if ('git' in body) next.git = room.encrypted && body.git ? { sealed: sealed(body.git.sealed, LIMIT.sealedSmall, 'your git state') } : gitState(body.git);
      if ('usage' in body) {
        const level = usageLevel(body.usage);
        if (!device) fail(403, 'Usage comes from the widget.');
        if (level && [...streams.get(me.id)?.values() ?? []].includes('widget')) usage.set(me.id, level); else usage.delete(me.id);
      }
      Object.assign(me, next);
      emitMember(room, me);
      if (wasOut !== me.outOfUsage) system(room, me.outOfUsage ? `${me.name} is out of usage.` : `${me.name} has usage again.`);
      save(room);
      return viewMember(me);
    },
    // The lifeboat: a person asks their own computer to pack up their last session. Nothing is stored or shown to
    // anyone else; the result goes back to that person's browser for review.
    'POST /api/pack': ({ me, device }) => {
      webOnly(device);
      limit(`pack:${me.id}`, 10);
      const id = newId();
      if (!direct(me.id, 'agent', { type: 'pack', id }) && !direct(me.id, 'widget', { type: 'pack', id })) fail(409, 'Your computer is not reachable. Open the Potluck widget or your agent in the project folder, or run the share command.');
      packing.set(id, { memberId: me.id, expiresAt: Date.now() + 60_000 });
      return { id };
    },
    'POST /api/pack/:id': ({ room, me, device, param, body }) => {
      if (!device || packing.get(param)?.memberId !== me.id) fail(404, 'That request has expired.');
      packing.delete(param);
      const draft = room.encrypted ? { sealed: sealed(body.sealed, LIMIT.sealedPacket, 'the packed session') } : body.error ? { error: line(body.error, 1000, 'Error') } : {
        title: line(body.title, 120, 'Title'), body: typeof body.body === 'string' ? body.body : '', files: readFiles(body.files),
        agent: agentOf(body.agent ?? ''), branch: line(body.branch, 200, 'Branch', false), commit: line(body.commit, 200, 'Commit', false),
        warnings: (Array.isArray(body.warnings) ? body.warnings : []).slice(0, 10).map((w) => line(w, 300, 'Warning', false)),
        steps: (Array.isArray(body.steps) ? body.steps : []).slice(0, 50).map((s) => line(String(s).slice(0, 500), 500, 'Step', false)),
      };
      direct(me.id, 'web', { type: 'packed', id: param, draft });
      return { ok: true };
    },
    'POST /api/messages': ({ room, me, body, device }) => {
      limit(`msg:${me.id}`, 60);
      const via = device ? 'agent' : 'web';
      if (room.encrypted) return post(room, me, '', 'chat', via, sealed(body.sealed, LIMIT.sealedSmall, 'a message'));
      if (typeof body.text !== 'string' || !body.text.trim()) fail(400, 'Write a message first.');
      if (body.text.length > LIMIT.text) fail(400, `That message is too long (max ${LIMIT.text} characters).`);
      return post(room, me, body.text.trim(), 'chat', via);
    },
    'POST /api/handoffs': ({ room, me, body }) => {
      limit(`handoff:${me.id}`, 20);
      const secret = room.encrypted && {
        head: sealed(body.sealed?.head, LIMIT.sealedSmall, 'a handoff'), packet: sealed(body.sealed?.packet, LIMIT.sealedPacket, 'a handoff'),
      };
      if (!secret && (typeof body.body !== 'string' || !body.body.trim())) fail(400, 'The handoff has no context in it.');
      if (!Array.isArray(body.to) || !body.to.length) fail(400, 'Choose who this is for.');
      const to = new Map();
      for (const t of body.to) {
        const wanted = String(t?.member ?? '').replace(/^@/, '');
        const member = room.members.find((m) => m.id === wanted || m.handle === wanted.toLowerCase());
        if (!member) fail(400, `Nobody here is called "${line(wanted, 40, 'Recipient', false)}". People: ${room.members.map((m) => m.handle).join(', ')}.`);
        if (member === me) fail(400, 'You cannot send a handoff to yourself.');
        const part = secret ? (t.part ? sealed(t.part, 9000, 'a part') : '') : typeof t.part === 'string' ? t.part.trim().slice(0, 1000) : '';
        to.set(member.id, { member: member.id, part, status: 'waiting', ts: Date.now() });
      }
      const files = secret ? [] : readFiles(body.files);
      const listed = files.map((f) => ({ name: f.name, size: Math.floor(f.data.length * 3 / 4) }));
      const size = secret ? secret.head.length + secret.packet.length : Buffer.byteLength(body.body) + listed.reduce((n, f) => n + f.size, 0);
      if (!secret && size > LIMIT.packet) fail(413, 'That handoff is over 12 MB. Push large files to the repo instead.');
      const stored = [...rooms.values()].reduce((n, r) => n + r.handoffs.reduce((m, h) => m + h.size, 0), 0);
      if (stored + size > maxBytes) fail(507, 'This Potluck server is out of space. Delete old handoffs or tell whoever runs it.');
      if (room.handoffs.length >= LIMIT.handoffs || size + room.handoffs.reduce((n, h) => n + h.size, 0) > LIMIT.roomBytes) {
        fail(413, 'This team is out of storage. Delete some old handoffs first.');
      }
      const handoff = {
        id: room.nextHandoff, key: newId(), ts: Date.now(), from: me.id, title: secret ? '' : line(body.title, 120, 'Title'),
        agent: AGENTS.includes(body.agent) ? body.agent : '', branch: secret ? '' : line(body.branch, 200, 'Branch', false),
        commit: secret ? '' : line(body.commit, 200, 'Commit', false), auto: body.auto === true, size, files: listed, to: [...to.values()],
        ...secret && { head: secret.head },
      };
      putPacket(handoff.key, secret ? { sealed: secret.packet } : { body: body.body, files });
      room.nextHandoff++;
      room.handoffs.push(handoff);
      broadcast(room, { type: 'handoff', handoff: viewHandoff(handoff) });
      save(room);
      return viewHandoff(handoff);
    },
    'GET /api/handoffs/:id': async ({ room, param }) => {
      const handoff = findHandoff(room, param);
      return { handoff: viewHandoff(handoff), packet: await getPacket(handoff.key) };
    },
    'POST /api/handoffs/:id/status': ({ room, me, param, body }) => {
      const handoff = findHandoff(room, param);
      const mine = handoff.to.find((t) => t.member === me.id) ?? fail(403, 'That handoff is not addressed to you.');
      if (!['picked', 'stuck', 'done'].includes(body.status)) fail(400, 'status must be picked, stuck or done.');
      const note = !body.note ? '' : room.encrypted ? sealed(body.note, 9000, 'a note') : typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : fail(400, 'note must be text.');
      if (body.status === 'stuck' && !note) fail(400, 'Say what is in the way.');
      // Opening finished work again must not mark it unfinished.
      if ((mine.status !== body.status || note) && !(mine.status === 'done' && body.status === 'picked')) {
        Object.assign(mine, { status: body.status, note, ts: Date.now() });
        broadcast(room, { type: 'handoff', handoff: viewHandoff(handoff) });
        save(room);
      }
      return viewHandoff(handoff);
    },
    'DELETE /api/handoffs/:id': ({ room, me, param }) => {
      const handoff = findHandoff(room, param);
      if (handoff.from !== me.id) fail(403, 'Only the person who sent it can delete it.');
      room.handoffs.splice(room.handoffs.indexOf(handoff), 1);
      dropPacket(handoff.key);
      broadcast(room, { type: 'handoff-deleted', id: handoff.id });
      save(room);
      return { ok: true };
    },
  };

  function match(table, method, path) {
    const direct = table[`${method} ${path}`];
    if (direct) return { handler: direct };
    const parts = path.match(/^(\/api\/\w+\/)([\w-]{1,64})(\/\w+)?$/);
    const handler = parts && table[`${method} ${parts[1]}:id${parts[3] ?? ''}`];
    return handler && { handler, param: parts[2] };
  }

  function subscribe(req, res, { room, member, device }, kind) {
    let set = streams.get(member.id);
    if (!set) streams.set(member.id, (set = new Map()));
    if (set.size >= 12) { const oldest = set.keys().next().value; set.delete(oldest); oldest.destroy(); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    set.set(res, device ? kind : 'web');
    res.on('close', () => {
      set.delete(res);
      if (kind !== 'widget') member.seenAt = Date.now();
      if (![...set.values()].includes('widget')) usage.delete(member.id);
      if (!set.size) streams.delete(member.id);
      if (rooms.has(room.code)) emitMember(room, member);
    });
    write(res, {
      type: 'snapshot', you: member.id, room: viewRoom(room), members: room.members.map(viewMember),
      messages: room.messages, handoffs: room.handoffs.map(viewHandoff),
    });
    emitMember(room, member);
  }

  async function readBody(req, max) {
    const chunks = [];
    let size = 0;
    if (req.method !== 'GET') for await (const chunk of req) {
      if ((size += chunk.length) > max) fail(413, 'That is too large.');
      chunks.push(chunk);
    }
    if (!size) return {};
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail(400, 'The request body is not valid JSON.'); }
    return body && typeof body === 'object' && !Array.isArray(body) ? body : fail(400, 'The request body must be a JSON object.');
  }

  const assets = new Map(); // file name -> { data, tag, zipped }
  async function serveFile(req, res, path) {
    if (!['GET', 'HEAD'].includes(req.method)) fail(405, 'Method not allowed.');
    const name = path === '/' ? 'index.html' : path.slice(1);
    const type = TYPES[extname(name)];
    if (!/^[\w-]+(\.[\w-]+)+$/.test(name) || !type) fail(404, 'Not found.'); // flat folder, so no traversal
    let data;
    try { data = await readFile(join(HERE, 'public', name)); } catch { fail(404, 'Not found.'); }
    let asset = assets.get(name);
    if (!asset?.data.equals(data)) assets.set(name, (asset = { data, tag: `"${hash(data).slice(0, 20)}"`, zipped: gzipSync(data) }));
    const head = { 'Content-Type': type, 'Cache-Control': 'no-cache', ETag: asset.tag, Vary: 'Accept-Encoding' };
    if (req.headers['if-none-match']?.replace(/^W\//, '') === asset.tag) { res.writeHead(304, head); return res.end(); }
    if (/\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) { data = asset.zipped; head['Content-Encoding'] = 'gzip'; }
    res.writeHead(200, { ...head, 'Content-Length': data.length });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    try {
      const [path, query] = req.url.split('?');
      if (!path.startsWith('/api/')) return await serveFile(req, res, path);
      const route = match(open, req.method, path);
      if (route) return json(200, await route.handler({ req, param: route.param, body: await readBody(req, LIMIT.smallBody) }));
      const session = () => sessions.get(hash((req.headers.authorization ?? '').replace(/^Bearer /, ''))) ?? fail(401, 'You are no longer connected to this team.');
      // POST too, because Cloudflare's free tunnels hold back a stream that was asked for with GET.
      if (['GET', 'POST'].includes(req.method) && path === '/api/events') return subscribe(req, res, session(), { 'agent=1': 'agent', 'widget=1': 'widget' }[query] ?? 'web');
      const action = match(authed, req.method, path) ?? fail(404, 'Not found.');
      session(); // before reading a large body
      const body = await readBody(req, /^\/api\/(handoffs$|pack\/)/.test(path) ? LIMIT.body : LIMIT.smallBody);
      const { room, member: me, device } = session(); // again: access may have been revoked meanwhile
      json(200, await action.handler({ room, me, device, param: action.param, body }));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      if (res.headersSent) return res.destroy();
      if (e.status === 413) res.setHeader('Connection', 'close');
      json(e.status ?? 500, { error: e instanceof HttpError ? e.message : 'The server hit an unexpected error.' });
    }
  });

  if (dataDir) load();
  return {
    server,
    async close() {
      clearInterval(heartbeat);
      for (const set of streams.values()) for (const res of set.keys()) res.destroy();
      if (timer) flush();
      await new Promise((done) => { server.close(done); server.closeAllConnections(); });
    },
  };
}

export function start(ready) {
  const port = Number(process.env.PORT ?? 4321);
  const host = process.env.HOST ?? '0.0.0.0';
  const maxMb = Number(process.env.POTLUCK_MAX_MB ?? 2048);
  if (!(maxMb > 0)) { console.error('POTLUCK_MAX_MB must be a number above 0.'); process.exit(1); }
  const ownerKey = (process.env.POTLUCK_OWNER_KEY ?? '').trim();
  if (ownerKey && ownerKey.length < 12) { console.error('POTLUCK_OWNER_KEY must be at least 12 characters.'); process.exit(1); }
  const app = createPotluck({
    dataDir: process.env.POTLUCK_DATA ?? join(HERE, 'data'), trustProxy: process.env.TRUST_PROXY === '1', maxBytes: maxMb * MB,
    ownerKey,
  });
  app.server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use. Set PORT to another number.` : e.message);
    process.exit(1);
  });
  app.server.listen(port, host, () => {
    console.log(`Potluck is running.\n  This computer:  http://localhost:${port}`);
    if (host === '0.0.0.0') for (const n of Object.values(networkInterfaces()).flat()) {
      if (n.family === 'IPv4' && !n.internal) console.log(`  Same network:   http://${n.address}:${port}`);
    }
    ready?.(app.server.address().port);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0); });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) start();
