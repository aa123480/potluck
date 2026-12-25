// End-to-end encryption, shared by the web app, the command line, the widget and the server's file name rules.
//
// Each team has one AES-256-GCM key. It is made by whoever starts the team and travels only in the invite link
// (after the #, which browsers never send) and in the "join" command. The server stores what it cannot read.
// Everything sealed is bound to its team and its kind, so the server cannot pass one thing off as another.

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const LIMIT = { packet: 12 * 1024 * 1024, text: 8000, part: 1000, title: 120 };

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
const fromBase64 = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

/** Browsers only offer encryption over https or on localhost. */
export const canSeal = () => Boolean(globalThis.crypto?.subtle);
export const newKey = () => toBase64(crypto.getRandomValues(new Uint8Array(32)));

const imported = new Map();
function cryptoKey(key) {
  if (!imported.has(key)) imported.set(key, crypto.subtle.importKey('raw', fromBase64(key), 'AES-GCM', false, ['encrypt', 'decrypt']));
  return imported.get(key);
}
export async function seal(key, value, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const secret = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(context) }, await cryptoKey(key), encoder.encode(JSON.stringify(value)));
  const all = new Uint8Array(12 + secret.byteLength);
  all.set(iv);
  all.set(new Uint8Array(secret), 12);
  return `e1.${toBase64(all)}`;
}
/** Throws unless this was sealed with this key for this purpose. */
export async function unseal(key, sealed, context) {
  if (typeof sealed !== 'string' || !sealed.startsWith('e1.')) throw new Error('This is not encrypted.');
  const all = fromBase64(sealed.slice(3));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12), additionalData: encoder.encode(context) }, await cryptoKey(key), all.subarray(12));
  return JSON.parse(decoder.decode(plain));
}
const tryUnseal = async (key, sealed, context) => { try { return await unseal(key, sealed, context); } catch { return null; } };

/** Names end up on teammates' disks, so keep them plain on every system. */
export function safeNames(files) {
  const names = new Set();
  return files.map((f) => {
    const clean = String(f.name).replace(/[\s\p{Cc}]+/gu, ' ').trim().split(/[\\/]/).pop().replace(/[<>:"|?*]/g, '_').replace(/^\.+|[. ]+$/g, '').slice(-100) || 'file';
    let name = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? `_${clean}` : clean;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${n}-${clean}`;
    names.add(name.toLowerCase());
    return { name, data: String(f.data) };
  });
}
const STATUS = /^\/api\/handoffs\/(\d+)\/status$/;
const string = (value, max = Infinity) => (typeof value === 'string' ? value.slice(0, max) : '');
const rawSize = (body, files) => encoder.encode(body).length + files.reduce((n, f) => n + Math.floor(f.data.length * 0.75), 0);

// ---------- what goes out ----------
/** The body to send instead of `body` for this API call, with everything private sealed. */
export async function sealRequest(key, code, method, path, body) {
  const call = `${method} ${path}`;
  if (call === 'POST /api/messages') {
    const text = string(body.text).trim();
    if (!text) throw new Error('Write a message first.');
    if (text.length > LIMIT.text) throw new Error(`That message is too long (max ${LIMIT.text} characters).`);
    return { sealed: await seal(key, { text }, `${code}:message`) };
  }
  if (call === 'PATCH /api/me' && body.git) return { ...body, git: { sealed: await seal(key, body.git, `${code}:git`) } };
  if (call === 'POST /api/handoffs') {
    const text = string(body.body);
    const title = string(body.title, LIMIT.title).trim();
    const files = body.files ?? [];
    if (!text.trim()) throw new Error('The handoff has no context in it.');
    if (!title) throw new Error('Title is required.');
    const size = rawSize(text, files);
    if (size > LIMIT.packet) throw new Error('That handoff is over 12 MB. Push large files to the repo instead.');
    const ref = newKey().slice(0, 16); // ties the pieces of one handoff together
    const safe = safeNames(files);
    const head = { ref, title, branch: string(body.branch, 200), commit: string(body.commit, 200), size, files: safe.map((f) => ({ name: f.name, size: Math.floor(f.data.length * 0.75) })) };
    const to = await Promise.all((body.to ?? []).map(async (t) => {
      const part = string(t.part, LIMIT.part).trim();
      return { member: t.member, part: part ? await seal(key, { ref, text: part }, `${code}:part`) : '' };
    }));
    return {
      to, agent: body.agent, auto: body.auto,
      sealed: { head: await seal(key, head, `${code}:handoff`), packet: await seal(key, { ref, body: text, files: safe }, `${code}:packet`) },
    };
  }
  const about = path.match(STATUS);
  if (about && body.note) {
    // Bound to the handoff and the status, so "stuck: …" cannot be shown as "done: …".
    return { ...body, note: await seal(key, { status: body.status, text: string(body.note, LIMIT.part).trim() }, `${code}:note:${about[1]}`) };
  }
  if (method === 'POST' && /^\/api\/pack\/[^/]+$/.test(path)) return { sealed: await seal(key, body, `${code}:draft`) };
  return body;
}

// ---------- what comes back ----------
// A team with a key accepts nothing unsealed from the server, apart from its own system messages.
async function openHandoff(key, code, handoff) {
  const head = await tryUnseal(key, handoff.head, `${code}:handoff`);
  if (!head) return { ...handoff, unreadable: true, title: 'This handoff cannot be decrypted', branch: '', commit: '', files: [], to: handoff.to.map((t) => ({ ...t, part: '', note: '' })) };
  const to = await Promise.all(handoff.to.map(async (t) => {
    const part = t.part ? await tryUnseal(key, t.part, `${code}:part`) : null;
    const note = t.note ? await tryUnseal(key, t.note, `${code}:note:${handoff.id}`) : null;
    return { ...t, part: part?.ref === head.ref ? string(part.text, LIMIT.part) : '', note: note?.status === t.status ? string(note.text, LIMIT.part) : '' };
  }));
  return {
    ...handoff, to, ref: head.ref, title: string(head.title, LIMIT.title), branch: string(head.branch, 200), commit: string(head.commit, 200), size: Number(head.size) || 0,
    files: (Array.isArray(head.files) ? head.files : []).map((f) => ({ name: string(f.name, 100), size: Number(f.size) || 0 })),
  };
}
async function openGit(key, code, git) {
  const state = await tryUnseal(key, git?.sealed, `${code}:git`);
  if (!state) return null;
  return {
    branch: string(state.branch, 200), commit: string(state.commit, 200), ahead: Number(state.ahead) || 0,
    changed: (Array.isArray(state.changed) ? state.changed : []).slice(0, 50).map((f) => string(f, 300)),
  };
}
const openMember = async (key, code, member) => ({ ...member, git: await openGit(key, code, member.git) });
async function openMessage(key, code, message) {
  if (message.kind === 'system' && !message.from) return message;
  const opened = await tryUnseal(key, message.sealed, `${code}:message`);
  return { ...message, text: opened ? string(opened.text, LIMIT.text) : '[a message that cannot be decrypted]' };
}

/** An event from the live stream, made readable. */
export async function openEvent(key, code, e) {
  if (e.type === 'snapshot') {
    return {
      ...e,
      members: await Promise.all(e.members.map((m) => openMember(key, code, m))),
      messages: await Promise.all(e.messages.map((m) => openMessage(key, code, m))),
      handoffs: await Promise.all(e.handoffs.map((h) => openHandoff(key, code, h))),
    };
  }
  if (e.type === 'member') return { ...e, member: await openMember(key, code, e.member) };
  if (e.type === 'message') return { ...e, message: await openMessage(key, code, e.message) };
  if (e.type === 'handoff') return { ...e, handoff: await openHandoff(key, code, e.handoff) };
  if (e.type === 'packed') return { ...e, draft: await tryUnseal(key, e.draft.sealed, `${code}:draft`) ?? { error: 'Your computer’s answer could not be decrypted. Connect it again.' } };
  return e;
}
/** An API answer, made readable. */
export async function openResponse(key, code, method, path, value) {
  if (/^\/api\/handoffs\/\d+$/.test(path) && method === 'GET') {
    const handoff = await openHandoff(key, code, value.handoff);
    const packet = await tryUnseal(key, value.packet.sealed, `${code}:packet`);
    if (handoff.unreadable || packet?.ref !== handoff.ref) throw new Error('This handoff cannot be decrypted with your team’s key.');
    return { handoff, packet: { body: string(packet.body), files: safeNames(packet.files ?? []) } };
  }
  if (path === '/api/handoffs' || STATUS.test(path)) return openHandoff(key, code, value);
  if (path === '/api/me') return openMember(key, code, value);
  if (path === '/api/messages') return openMessage(key, code, value);
  return value;
}
