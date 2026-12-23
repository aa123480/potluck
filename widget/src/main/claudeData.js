'use strict';

// Reads Claude Code's local data (read-only) and turns it into a snapshot for the widget:
//   ~/.claude/projects/<project>/<sessionId>.jsonl   transcripts: token usage, task lists, activity
//   ~/.claude/projects/<project>/<sessionId>/**.jsonl subagent transcripts: token usage only
//   ~/.claude/sessions/<pid>.json                     live sessions: name and busy/idle status
// Files are read incrementally (byte offsets), so polling every couple of seconds is cheap.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { costOf, prettyModel } = require('./pricing');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const BLOCK_MS = 5 * HOUR; // Claude usage limits reset on rolling 5-hour windows
const KEEP_MS = 8 * DAY; // how far back usage is kept in memory
const SESSION_RECENT_MS = DAY; // ended sessions stay listed this long

class ClaudeData {
  constructor({ claudeDir, ignoreCwds = [] } = {}) {
    this.claudeDir = claudeDir || path.join(os.homedir(), '.claude');
    this.ignoreCwds = ignoreCwds.map(normPath);
    this.files = new Map(); // path -> { offset, leftover, size, mtime, session|null }
    this.usage = new Map(); // dedupe key -> usage record
    this.sessions = new Map(); // sessionId -> session state
  }

  setClaudeDir(dir) {
    const next = dir || path.join(os.homedir(), '.claude');
    if (next === this.claudeDir) return;
    this.claudeDir = next;
    this.files.clear();
    this.usage.clear();
    this.sessions.clear();
  }

  /** Re-scan files and return a fresh snapshot. */
  refresh({ blockTokenBudget = 0 } = {}) {
    const now = Date.now();
    const projectsDir = path.join(this.claudeDir, 'projects');
    for (const file of listJsonl(projectsDir)) this._readFile(file, projectsDir, now);
    this._prune(now);
    const live = this._readLiveSessions();
    return {
      generatedAt: now,
      claudeDir: this.claudeDir,
      found: fs.existsSync(projectsDir),
      usage: this._usageSummary(now, blockTokenBudget),
      sessions: this._sessionList(now, live),
    };
  }

  // ---------- file reading ----------

  _readFile(file, projectsDir, now) {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      return;
    }
    let f = this.files.get(file);
    if (!f) {
      if (now - st.mtimeMs > KEEP_MS) return; // too old to matter
      const rel = path.relative(projectsDir, file).split(path.sep);
      // <project>/<sessionId>.jsonl is a main transcript; anything deeper is a subagent
      const isMain = rel.length === 2;
      const sessionId = path.basename(file, '.jsonl');
      f = { offset: 0, leftover: null, size: 0, session: null };
      if (isMain) {
        f.session = this._session(sessionId);
        f.session.project = rel[0];
        f.session.file = file;
      }
      this.files.set(file, f);
    }
    if (st.size < f.offset) {
      // file was rewritten; start over
      f.offset = 0;
      f.leftover = null;
    }
    if (f.session) f.session.mtime = Math.max(f.session.mtime || 0, st.mtimeMs);
    if (st.size === f.offset) return;

    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const len = st.size - f.offset;
      const buf = Buffer.allocUnsafe(len);
      const n = fs.readSync(fd, buf, 0, len, f.offset);
      f.offset += n;
      let data = buf.subarray(0, n);
      if (f.leftover) data = Buffer.concat([f.leftover, data]);
      const lastNl = data.lastIndexOf(0x0a);
      if (lastNl === -1) {
        f.leftover = data;
        return;
      }
      f.leftover = lastNl < data.length - 1 ? Buffer.from(data.subarray(lastNl + 1)) : null;
      const text = data.subarray(0, lastNl).toString('utf8');
      for (const line of text.split('\n')) {
        if (!line) continue;
        let o;
        try {
          o = JSON.parse(line);
        } catch {
          continue;
        }
        this._ingest(o, f.session);
      }
    } catch {
      /* file locked or vanished; try again next tick */
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  _session(id) {
    let s = this.sessions.get(id);
    if (!s) {
      s = {
        id,
        project: '',
        file: '',
        cwd: '',
        title: '',
        firstPrompt: '',
        lastPrompt: '',
        lastActivity: '',
        lastActivityAt: 0,
        lastEventAt: 0,
        mtime: 0,
        model: '',
        plan: [], // [{ content, activeForm, status }]
        planSource: '',
        taskSeq: 0,
        pendingTaskCreates: new Map(),
      };
      this.sessions.set(id, s);
    }
    return s;
  }

  _ingest(o, s) {
    const ts = o.timestamp ? Date.parse(o.timestamp) : 0;

    if (o.type === 'assistant' && o.message) {
      const m = o.message;
      const u = m.usage;
      if (u && m.model && m.model !== '<synthetic>' && ts) {
        const key = `${m.id || o.uuid}:${o.requestId || ''}`;
        const cc = u.cache_creation || {};
        const cw1h = cc.ephemeral_1h_input_tokens || 0;
        const cwTotal = u.cache_creation_input_tokens || 0;
        this.usage.set(key, {
          ts,
          model: m.model,
          input: u.input_tokens || 0,
          output: u.output_tokens || 0,
          cacheRead: u.cache_read_input_tokens || 0,
          cacheWrite1h: cw1h,
          cacheWrite5m: Math.max(0, cwTotal - cw1h),
          webSearches: (u.server_tool_use && u.server_tool_use.web_search_requests) || 0,
          fast: u.speed === 'fast',
        });
      }
      if (!s || o.isSidechain) return;
      if (m.model && m.model !== '<synthetic>') s.model = m.model;
      if (ts) s.lastEventAt = Math.max(s.lastEventAt, ts);
      if (o.cwd) s.cwd = o.cwd;
      for (const c of m.content || []) {
        if (c.type !== 'tool_use') continue;
        this._applyTool(s, c);
        const act = describeTool(c);
        if (act) {
          s.lastActivity = act;
          s.lastActivityAt = ts;
        }
      }
      return;
    }

    if (!s) return;
    switch (o.type) {
      case 'user': {
        if (o.isSidechain) return;
        if (ts) s.lastEventAt = Math.max(s.lastEventAt, ts);
        if (o.cwd) s.cwd = o.cwd;
        const c = o.message && o.message.content;
        if (typeof c === 'string' && !o.isMeta) {
          const txt = cleanPrompt(c);
          if (txt) {
            if (!s.firstPrompt) s.firstPrompt = txt;
            s.lastPrompt = txt;
          }
        } else if (Array.isArray(c)) {
          for (const b of c) {
            if (b.type === 'tool_result' && s.pendingTaskCreates.has(b.tool_use_id)) {
              // TaskCreate result text carries the real id, e.g. "Task #3 created"
              const item = s.pendingTaskCreates.get(b.tool_use_id);
              s.pendingTaskCreates.delete(b.tool_use_id);
              const txt = typeof b.content === 'string' ? b.content : JSON.stringify(b.content || '');
              const mm = txt.match(/#(\d+)/);
              if (mm) item.taskId = mm[1];
            }
          }
        }
        break;
      }
      case 'custom-title':
        if (o.customTitle) s.title = o.customTitle;
        break;
      case 'agent-name':
        if (o.agentName && !s.title) s.title = o.agentName;
        break;
      case 'summary':
        if (o.summary && !s.title) s.title = o.summary;
        break;
      case 'last-prompt':
        if (o.lastPrompt) s.lastPrompt = cleanPrompt(o.lastPrompt) || s.lastPrompt;
        break;
    }
  }

  // Rebuild the task list from the tools Claude uses to track it.
  _applyTool(s, c) {
    const input = c.input || {};
    switch (c.name) {
      case 'TodoWrite': {
        if (!Array.isArray(input.todos)) return;
        s.plan = input.todos.map((t) => ({
          content: String(t.content || ''),
          activeForm: String(t.activeForm || ''),
          status: normStatus(t.status),
        }));
        s.planSource = 'todo';
        return;
      }
      case 'TaskCreate': {
        if (s.planSource !== 'tasks') {
          s.plan = [];
          s.planSource = 'tasks';
          s.taskSeq = 0;
        }
        const item = {
          content: String(input.subject || input.title || input.description || 'Task'),
          activeForm: String(input.activeForm || ''),
          status: 'pending',
          taskId: String(++s.taskSeq),
        };
        s.plan.push(item);
        s.pendingTaskCreates.set(c.id, item);
        return;
      }
      case 'TaskUpdate': {
        const id = String(input.taskId || input.id || '');
        const item = s.plan.find((t) => t.taskId === id);
        if (!item) return;
        if (input.status === 'deleted') {
          s.plan = s.plan.filter((t) => t !== item);
          return;
        }
        if (input.status) item.status = normStatus(input.status);
        if (input.subject) item.content = String(input.subject);
        if (input.activeForm) item.activeForm = String(input.activeForm);
        return;
      }
    }
    // Claude desktop app task list (mcp__ccd_turn__update_plan / wrap_up)
    if (/__update_plan$/.test(c.name)) {
      if (Array.isArray(input.items)) {
        s.plan = input.items.map((t) => ({
          content: String(t.content || ''),
          activeForm: '',
          status: normStatus(t.status),
        }));
        s.planSource = 'plan';
        return;
      }
      if (input.advance) {
        const cur = s.plan.findIndex((t) => t.status === 'in_progress');
        if (cur !== -1) s.plan[cur].status = 'completed';
        const next = s.plan.findIndex((t) => t.status === 'pending');
        if (next !== -1) s.plan[next].status = 'in_progress';
      }
      if (Array.isArray(input.done)) {
        for (const n of input.done) if (s.plan[n - 1]) s.plan[n - 1].status = 'completed';
      }
      if (typeof input.start === 'number' && s.plan[input.start - 1]) {
        for (const t of s.plan) if (t.status === 'in_progress') t.status = 'completed';
        s.plan[input.start - 1].status = 'in_progress';
      }
      return;
    }
    if (/__wrap_up$/.test(c.name)) {
      for (const t of s.plan) if (t.status === 'in_progress') t.status = 'completed';
    }
  }

  _prune(now) {
    for (const [k, r] of this.usage) if (now - r.ts > KEEP_MS) this.usage.delete(k);
  }

  _readLiveSessions() {
    const dir = path.join(this.claudeDir, 'sessions');
    const live = new Map();
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
    } catch {
      return live;
    }
    for (const n of names) {
      try {
        const o = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
        if (!o.sessionId || !isAlive(o.pid)) continue;
        live.set(o.sessionId, {
          name: o.name || '',
          status: o.status || 'idle',
          cwd: o.cwd || '',
          updatedAt: Math.max(o.updatedAt || 0, o.statusUpdatedAt || 0),
          entrypoint: o.entrypoint || '',
        });
      } catch {
        /* partially written; skip this tick */
      }
    }
    return live;
  }

  // ---------- summaries ----------

  _usageSummary(now, budget) {
    const recs = [...this.usage.values()].sort((a, b) => a.ts - b.ts);

    // Group into 5-hour blocks the way Claude's limits do: a block starts at the hour
    // of the first message and lasts 5 hours; a gap of 5h+ also starts a new one.
    const blocks = [];
    let cur = null;
    let lastTs = 0;
    for (const r of recs) {
      if (!cur || r.ts >= cur.start + BLOCK_MS || r.ts - lastTs >= BLOCK_MS) {
        const start = Math.floor(r.ts / HOUR) * HOUR;
        cur = { start, end: start + BLOCK_MS, ...emptyTotals(), first: r.ts, last: r.ts, models: {} };
        blocks.push(cur);
      }
      addTo(cur, r);
      cur.last = r.ts;
      const mk = prettyModel(r.model);
      cur.models[mk] = (cur.models[mk] || 0) + tokensOf(r);
      lastTs = r.ts;
    }
    const lastBlock = blocks[blocks.length - 1];
    const active = lastBlock && now < lastBlock.end ? lastBlock : null;
    const completed = active ? blocks.slice(0, -1) : blocks;
    const peak = completed.reduce((mx, b) => Math.max(mx, b.tokens), 0);

    let budgetTokens = budget > 0 ? budget : peak;
    const budgetMode = budget > 0 ? 'custom' : peak > 0 ? 'peak' : 'none';

    const todayStart = new Date(now).setHours(0, 0, 0, 0);
    const today = emptyTotals();
    const week = emptyTotals();
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d0 = new Date(todayStart);
      d0.setDate(d0.getDate() - i);
      days.push({ start: d0.getTime(), ...emptyTotals() });
    }
    for (const r of recs) {
      if (r.ts >= todayStart) addTo(today, r);
      if (r.ts >= days[0].start) addTo(week, r);
      for (let i = days.length - 1; i >= 0; i--) {
        if (r.ts >= days[i].start) {
          addTo(days[i], r);
          break;
        }
      }
    }

    let block = null;
    if (active) {
      const elapsedMin = Math.max(1, (now - active.first) / 60e3);
      block = {
        start: active.start,
        end: active.end,
        tokens: active.tokens,
        output: active.output,
        cost: active.cost,
        messages: active.messages,
        tokensPerMin: active.tokens / elapsedMin,
        costPerHour: (active.cost / elapsedMin) * 60,
        projectedTokens: active.tokens + (active.tokens / elapsedMin) * Math.max(0, (active.end - now) / 60e3),
        models: Object.entries(active.models)
          .sort((a, b) => b[1] - a[1])
          .map(([name, tokens]) => ({ name, tokens })),
      };
    }

    return {
      block,
      peakBlockTokens: peak,
      budgetTokens,
      budgetMode,
      percent: block && budgetTokens ? block.tokens / budgetTokens : 0,
      today,
      week,
      days: days.map((d) => ({ start: d.start, tokens: d.tokens, cost: d.cost, messages: d.messages })),
    };
  }

  _sessionList(now, live) {
    const out = [];
    for (const s of this.sessions.values()) {
      if (s.cwd && this.ignoreCwds.includes(normPath(s.cwd))) continue;
      const l = live.get(s.id);
      const updatedAt = Math.max(s.lastEventAt, s.mtime || 0, l ? l.updatedAt : 0);
      if (!l && now - updatedAt > SESSION_RECENT_MS) continue;
      if (!s.lastEventAt && !l) continue;
      let status = 'ended';
      if (l) status = l.status === 'busy' ? 'busy' : 'idle';
      const cwd = (l && l.cwd) || s.cwd;
      const projectName = cwd ? path.basename(cwd) : s.project;
      const done = s.plan.filter((t) => t.status === 'completed').length;
      const current = s.plan.find((t) => t.status === 'in_progress');
      out.push({
        id: s.id,
        name: (l && l.name) || s.title || truncate(s.firstPrompt, 60) || projectName || 'Claude session',
        project: projectName,
        cwd,
        status,
        live: !!l,
        updatedAt,
        model: s.model ? prettyModel(s.model) : '',
        lastPrompt: truncate(s.lastPrompt, 200),
        activity: s.lastActivity,
        activityAt: s.lastActivityAt,
        plan: s.plan.map(({ content, activeForm, status: st }) => ({ content, activeForm, status: st })),
        progress: { done, total: s.plan.length, current: current ? current.activeForm || current.content : '' },
      });
    }
    const rank = { busy: 0, idle: 1, ended: 2 };
    out.sort((a, b) => rank[a.status] - rank[b.status] || b.updatedAt - a.updatedAt);
    return out;
  }
}

// ---------- helpers ----------

function listJsonl(dir, out = [], depth = 0) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < 4 && e.name !== 'memory') listJsonl(p, out, depth + 1);
    } else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

function emptyTotals() {
  return { tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, messages: 0 };
}

function tokensOf(r) {
  return r.input + r.output + r.cacheRead + r.cacheWrite5m + r.cacheWrite1h;
}

function addTo(t, r) {
  t.tokens += tokensOf(r);
  t.input += r.input;
  t.output += r.output;
  t.cacheRead += r.cacheRead;
  t.cacheWrite += r.cacheWrite5m + r.cacheWrite1h;
  t.cost += costOf(r);
  t.messages += 1;
}

function normStatus(st) {
  if (st === 'completed' || st === 'done') return 'completed';
  if (st === 'in_progress' || st === 'active') return 'in_progress';
  return 'pending';
}

function cleanPrompt(t) {
  const s = String(t).trim();
  if (!s || s.startsWith('<') || s.startsWith('[Request interrupted')) return '';
  return s.replace(/\s+/g, ' ');
}

function truncate(s, n) {
  if (!s) return '';
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function normPath(p) {
  return path.resolve(p).toLowerCase();
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function base(p) {
  return p ? path.basename(String(p)) : '';
}

function describeTool(c) {
  const i = c.input || {};
  const name = c.name || '';
  switch (name) {
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `Editing ${base(i.file_path || i.notebook_path)}`;
    case 'Write':
      return `Writing ${base(i.file_path)}`;
    case 'Read':
      return `Reading ${base(i.file_path)}`;
    case 'Bash':
    case 'PowerShell':
      return i.description ? String(i.description) : 'Running a command';
    case 'Grep':
    case 'Glob':
      return 'Searching the code';
    case 'WebSearch':
      return 'Searching the web';
    case 'WebFetch':
      return 'Reading a web page';
    case 'Task':
    case 'Agent':
      return i.description ? `Agent: ${i.description}` : 'Running an agent';
    case 'AskUserQuestion':
      return 'Waiting for your answer';
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
    case 'ToolSearch':
    case 'Skill':
      return '';
  }
  if (/__update_plan$|__wrap_up$|__mark_chapter$/.test(name)) return '';
  if (/Browser|chrome/i.test(name)) return 'Using the browser';
  const short = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '').replace(/_/g, ' ');
  return short ? `Using ${short}` : '';
}

module.exports = { ClaudeData };
