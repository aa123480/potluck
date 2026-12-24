'use strict';

// Starts the harbor (../harbor.mjs) in its own process and passes calls to it. Also understands the links and
// commands the Potluck web page gives you.

const path = require('path');
const { utilityProcess } = require('electron');

class Potluck {
  constructor({ onChange, getClaudeDir }) {
    this.onChange = onChange;
    this.getClaudeDir = getClaudeDir;
    this.state = { out: null, teams: [] };
    this.waiting = new Map();
    this.nextId = 1;
    this.latest = {}; // the last value of each setter, to repeat after a restart
    this.start();
  }

  start() {
    const env = { ...process.env };
    if (this.getClaudeDir()) env.CLAUDE_CONFIG_DIR = this.getClaudeDir();
    this.child = utilityProcess.fork(path.join(__dirname, '..', 'harbor.mjs'), [], { env, serviceName: 'Potluck harbor' });
    this.child.on('message', ({ state, id, result, error }) => {
      if (state) {
        this.state = state;
        return this.onChange(state);
      }
      const done = this.waiting.get(id);
      this.waiting.delete(id);
      if (done) done({ result, error });
    });
    this.child.on('exit', () => {
      for (const done of this.waiting.values()) done({ error: 'Potluck stopped for a moment. Try again.' });
      this.waiting.clear();
      if (!this.stopped) setTimeout(() => this.start(), 5000);
    });
    for (const [call, value] of Object.entries(this.latest)) this.call(call, value);
  }

  stop() {
    this.stopped = true;
    this.child.kill();
  }

  /** Resolves to { result } or { error }. */
  call(call, ...args) {
    if (call.startsWith('set')) this.latest[call] = args[0];
    return new Promise((resolve) => {
      const id = this.nextId++;
      this.waiting.set(id, resolve);
      this.child.postMessage({ id, call, args });
    });
  }
}

/** Reads a potluck:// link, or the "join" line copied from the web page. */
function parseInvite(text) {
  const s = String(text || '').trim();
  let server, pair, lifeboat;
  if (/^potluck:/i.test(s) && URL.canParse(s)) {
    const q = new URL(s).searchParams;
    [server, pair, lifeboat] = [q.get('server'), q.get('pair'), q.get('lifeboat') === '1'];
  } else {
    [, server, pair] = s.match(/\bjoin\s+(https?:\/\/\S+)\s+([\w.-]+)/i) || [];
    lifeboat = /--lifeboat\b/.test(s);
  }
  if (!server || !URL.canParse(server) || !/^https?:$/.test(new URL(server).protocol) || !/^\w{4,20}(\.[\w-]{43})?$/.test(pair || '')) return null;
  return { server: new URL(server).origin, pair, lifeboat };
}

module.exports = { Potluck, parseInvite };
