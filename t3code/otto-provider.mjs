#!/usr/bin/env node
// T3 Code as a chat provider for Otto: Otto's device runs this command to list a machine's T3 Code threads, read
// their history, open one in the T3 Code app, send to one, and start one. JSON on stdout; a message's text on stdin.
// In the machine's Otto config (~/.config/otto/config.toml), then restart otto-device:
//
//   [providers.t3code]
//   label = "T3 Code"
//   command = "/usr/bin/node /path/to/t3code/otto-provider.mjs --default-provider claude-aira --model claude-opus-5-5 --option effort=medium"
//
//   list [--since MS]                     {sessions: [{id, title, cwd, lastActive, state, url, wake}]}, newest first
//   messages <id> [--limit N] [--before C | --after C] [--full]
//                                         {state, model?, items, cursor, older, more?, reset?}
//   open <id>                             {url}: T3 Code server started if down, then the thread's deep link
//   send <id>                  (text)     {how, detail}: sends the text as a new turn (or answer) in that thread
//   start --cwd DIR [--name N] (text)     {id, name, cwd, url, detail}: starts a new thread in DIR
//
// Reads T3 Code's SQLite projection directly (`~/.t3/userdata/statev2.sqlite`) for fast, offline-safe `list` and
// `messages`, and uses the local `t3` CLI (`t3 thread start|send`, `t3 project add`, `t3 service restart`) for writes.
// Deep links default to `t3code://threads/<environmentId>/<encodedThreadId>`, which opens the native T3 Code mobile
// or desktop app directly without passing through a browser.
//
// Options:
//   --base-dir PATH          T3 Code home directory (default: $T3CODE_HOME or ~/.t3)
//   --t3 PATH                Path to the `t3` binary (default: auto-detected)
//   --port PORT              Local T3 Code server port for health checks (default: 3773)
//   --default-provider ID    Provider instance ID used when starting a new thread (lists all T3 Code threads)
//   --provider ID            Restrict `list` to this T3 provider instance ID and use it on `start`
//   --model SLUG             Model slug passed alongside `--provider`/`--default-provider` on `start`
//   --option ID=VALUE        Model option on `start`, with --model (Claude: effort=medium); may repeat
//   --link-scheme SCHEME     Custom URL scheme for deep links (default: t3code)
//   --web-url URL            Use an HTTPS base URL instead of a custom scheme (e.g. https://app.t3.codes)
import { spawnSync } from 'node:child_process';
process.removeAllListeners('warning'); // node:sqlite's experimental notice would pollute stderr
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const flag = name => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
};

const home = os.homedir();
const BASE_DIR = path.resolve((opt('base-dir') || process.env.T3CODE_HOME || path.join(home, '.t3')).replace(/^~(?=\/|$)/, home));
const USERDATA = path.join(BASE_DIR, 'userdata');
const DB = path.join(USERDATA, 'statev2.sqlite');
const ENV_ID_FILE = path.join(USERDATA, 'environment-id');
const PORT = Number(opt('port', '3773'));
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const PROVIDER = opt('provider');
const DEFAULT_PROVIDER = opt('default-provider');
const MODEL = opt('model');
// Model options for `start`, as T3 Code takes them (id=value, e.g. effort=medium); the flag may repeat.
const OPTIONS = [];
for (let o; (o = opt('option')) !== null;) OPTIONS.push(o);
const LINK_SCHEME = opt('link-scheme', 't3code');
const WEB_URL = opt('web-url')?.replace(/\/+$/, '') || null;
const T3 = opt('t3') || find('t3');

const SINCE = Number(opt('since', '0'));
const CWD = opt('cwd');
const NAME = opt('name');
const LIMIT = Number(opt('limit', '20'));
const BEFORE = opt('before');
const AFTER = opt('after');
const FULL = flag('full');
const CUT = 300;

const PATH = [...new Set([path.dirname(T3), path.join(home, '.local/bin'), path.dirname(process.execPath)])].join(':')
  + `:${process.env.PATH || '/usr/local/bin:/usr/bin:/bin'}`;
const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`;
const env = { ...process.env, PATH, T3CODE_HOME: BASE_DIR, XDG_RUNTIME_DIR: runtime };

function find(name) {
  const dirs = [
    path.join(home, '.local/bin'),
    path.join(home, '.t3/bin'),
    ...(process.env.PATH || '').split(':'),
    path.dirname(process.execPath),
    '/usr/local/bin',
    '/opt/homebrew/bin',
  ];
  for (const d of dirs) {
    if (!d) continue;
    const f = path.join(d, name);
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {}
  }
  return name;
}

function environmentId() {
  try { return fs.readFileSync(ENV_ID_FILE, 'utf8').trim(); } catch { return ''; }
}

function link(threadId) {
  const envId = environmentId();
  const encId = encodeURIComponent(threadId);
  if (WEB_URL) return `${WEB_URL}/threads/${encodeURIComponent(envId)}/${encId}`;
  return `${LINK_SCHEME}://threads/${encodeURIComponent(envId)}/${encId}`;
}

async function serverUp() {
  try {
    const r = await fetch(SERVER_URL, { signal: AbortSignal.timeout(1500) });
    return r.status > 0 && r.status < 500;
  } catch { return false; }
}

function t3(argv, { input, timeout = 60_000 } = {}) {
  const fullArgs = BASE_DIR !== path.join(home, '.t3') ? [...argv, '--base-dir', BASE_DIR] : argv;
  const r = spawnSync(T3, fullArgs, {
    cwd: home,
    env,
    encoding: 'utf8',
    timeout,
    input,
    stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  });
  return {
    ok: r.status === 0,
    status: r.status,
    out: (r.stdout || '').trim(),
    err: (r.stderr || r.error?.message || '').trim(),
  };
}

function parseJsonLine(text) {
  const lines = String(text || '').trim().split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch {}
  }
  try { return JSON.parse(text); } catch { return null; }
}

async function ensureServer() {
  if (await serverUp()) return;
  const r = t3(['service', 'restart'], { timeout: 30_000 });
  if (!r.ok) throw new Error(`T3 Code server is down and could not restart: ${(r.err || r.out).split('\n')[0]}`);
  for (let i = 0; i < 40; i++) {
    await new Promise(res => setTimeout(res, 500));
    if (await serverUp()) return;
  }
  throw new Error(`T3 Code server did not answer on ${SERVER_URL} within 20 s`);
}

async function openDb() {
  if (!fs.existsSync(DB)) return null;
  const { DatabaseSync } = await import('node:sqlite');
  return new DatabaseSync(DB, { readOnly: true });
}

const ACTIVE_RUN_STATUSES = new Set(['starting', 'running', 'queued', 'pending', 'in_progress']);
const WAITING_RUN_STATUSES = new Set(['waiting', 'waiting_for_input', 'needs_input', 'awaiting_approval']);

function parseJson(s, fallback = {}) {
  if (!s) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}

async function loadThreads() {
  const d = await openDb();
  if (!d) return [];
  try {
    const rows = d.prepare(`
      SELECT
        t.thread_id,
        t.project_id,
        t.title,
        t.provider_instance_id,
        t.default_provider,
        t.updated_at,
        t.payload_json,
        p.workspace_root
      FROM orchestration_v2_projection_threads t
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
      ORDER BY t.updated_at DESC
      LIMIT 200
    `).all();

    const activeRuns = d.prepare(`
      SELECT thread_id, status
      FROM orchestration_v2_projection_runs
      WHERE completed_at IS NULL
    `).all();
    const runStatusByThread = new Map();
    for (const r of activeRuns) runStatusByThread.set(r.thread_id, String(r.status || ''));

    return rows
      .filter(r => !PROVIDER || r.provider_instance_id === PROVIDER || r.default_provider === PROVIDER)
      .map(r => {
        const payload = parseJson(r.payload_json);
        if (payload.lineage?.parentThreadId) return null; // skip subagent child threads
        const lastActive = Date.parse(r.updated_at) || 0;
        return {
          id: r.thread_id,
          title: r.title || null,
          cwd: payload.worktreePath || r.workspace_root || null,
          lastActive,
          model: payload.modelSelection?.model || null,
          runStatus: runStatusByThread.get(r.thread_id) || null,
        };
      })
      .filter(Boolean);
  } finally {
    d.close();
  }
}

async function ensureProject(dir) {
  const d = await openDb();
  if (d) {
    try {
      const projects = d.prepare(`SELECT workspace_root FROM projection_projects WHERE deleted_at IS NULL`).all();
      const matched = projects.some(p => {
        const root = path.resolve(p.workspace_root || '');
        return dir === root || dir.startsWith(root + path.sep);
      });
      if (matched) return;
    } finally {
      d.close();
    }
  }
  const r = t3(['project', 'add', dir], { timeout: 30_000 });
  if (!r.ok && !/already/i.test(`${r.err}\n${r.out}`)) {
    throw new Error(`t3 project add ${dir}: ${(r.err || r.out).split('\n')[0].slice(0, 200)}`);
  }
}

function cutText(s, full) {
  const str = String(s ?? '');
  if (full || str.length <= CUT) return { text: str };
  return { text: str.slice(0, CUT), cut: str.length };
}

function passedOn(text) {
  const m = /^\[(?:From|Reply from) ([^\n]*?) via Otto(?:[.,][^\n]*)?\]\s*/.exec(text);
  if (!m) return null;
  const own = /^the user \(typed on their (.+)\)$/.exec(m[1]);
  if (own) return { from: 'user', via: own[1], text: text.slice(m[0].length) };
  return { from: 'chat', by: m[1].replace(/^session /, ''), text: text.slice(m[0].length) };
}

function buildItems(messages, turnItems, full) {
  // Merge messages and non-message turn items chronologically.
  const entries = [];
  for (const m of messages) {
    const p = parseJson(m.payload_json);
    const text = String(p.text ?? '');
    if (!text.trim()) continue;
    const at = Date.parse(m.created_at) || 0;
    if (m.role === 'user') {
      const forwarded = passedOn(text);
      entries.push({
        sortAt: at,
        sortOrder: 0,
        item: forwarded
          ? { id: m.message_id, at, type: 'user', ...forwarded }
          : /^\[From Otto: /.test(text)
            ? { id: m.message_id, at, type: 'user', from: 'otto', text }
            : { id: m.message_id, at, type: 'user', from: 'user', text },
      });
    } else if (m.role === 'assistant') {
      entries.push({
        sortAt: at,
        sortOrder: 2,
        item: { id: m.message_id, at, type: 'assistant', text, ...(!m.streaming ? { final: true } : {}) },
      });
    }
  }

  for (const ti of turnItems) {
    const p = parseJson(ti.payload_json);
    const type = String(ti.type || p.type || '');
    if (type === 'user_message' || type === 'assistant_message' || type === 'checkpoint') continue;
    if (p.title === 'Workspace ready' && p.input === 'Preparing workspace') continue;
    const at = Date.parse(p.startedAt || ti.updated_at) || 0;
    if (type === 'reasoning' || type === 'thinking') {
      const text = String(p.text || p.summary || '').trim();
      if (text) entries.push({ sortAt: at, sortOrder: 1, item: { id: ti.turn_item_id, at, type: 'thinking', text } });
      continue;
    }
    const call = ti.turn_item_id;
    const name = p.toolName || p.title || type || 'Tool';
    const rawInput = p.input ?? p.arguments ?? p.command ?? {};
    const inputObj = typeof rawInput === 'string'
      ? { command: cutText(rawInput, full).text }
      : rawInput;
    entries.push({
      sortAt: at,
      sortOrder: 1,
      item: {
        id: `${call}.call`,
        at,
        type: 'tool_call',
        call,
        name,
        ...(p.title ? { summary: String(p.title) } : {}),
        input: inputObj,
      },
    });
    if (p.output != null || p.error != null || ti.status === 'completed' || ti.status === 'failed') {
      const outRaw = p.error ?? p.output ?? '';
      const cut = cutText(typeof outRaw === 'string' ? outRaw : JSON.stringify(outRaw), full);
      entries.push({
        sortAt: Date.parse(p.completedAt || ti.updated_at) || at,
        sortOrder: 1,
        item: {
          id: `${call}.res`,
          at: Date.parse(p.completedAt || ti.updated_at) || at,
          type: 'tool_result',
          call,
          output: cut.text,
          ...(cut.cut ? { cut: cut.cut } : {}),
          ...(ti.status === 'failed' || p.error ? { error: true } : {}),
        },
      });
    }
  }

  entries.sort((a, b) => a.sortAt - b.sortAt || a.sortOrder - b.sortOrder);
  return entries.map(e => e.item);
}

const keyOf = id => crypto.createHash('sha1').update(String(id)).digest('hex').slice(0, 8);
const cursorOf = (id, idx) => `${keyOf(id)}-${idx.toString(36)}`;
function indexOfCursor(id, cursor, len) {
  const m = /^([0-9a-f]{8})-([0-9a-z]+)$/.exec(String(cursor ?? ''));
  if (!m || m[1] !== keyOf(id)) return null;
  const n = parseInt(m[2], 36);
  return Number.isSafeInteger(n) && n >= 0 && n <= len ? n : null;
}

const stdin = () => new Promise(resolve => {
  let t = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => t += d);
  process.stdin.on('end', () => resolve(t));
});

const commands = {
  async list() {
    const up = await serverUp();
    const threads = (await loadThreads()).filter(t => !SINCE || t.lastActive >= SINCE);
    return {
      sessions: threads.map(t => ({
        id: t.id,
        name: null,
        title: t.title,
        cwd: t.cwd,
        lastActive: t.lastActive,
        state: !up ? 'not running' : (ACTIVE_RUN_STATUSES.has(t.runStatus) || WAITING_RUN_STATUSES.has(t.runStatus)) ? 'busy' : 'idle',
        remote: false,
        url: link(t.id),
        wake: !up,
      })),
    };
  },

  async open(id) {
    const threads = await loadThreads();
    if (!threads.some(t => t.id === id)) throw new Error(`no T3 Code thread ${id}`);
    await ensureServer();
    return { url: link(id) };
  },

  async send(id) {
    const threads = await loadThreads();
    const t = threads.find(x => x.id === id);
    if (!t) throw new Error(`no T3 Code thread ${id}`);
    const text = await stdin();
    if (!text.trim()) throw new Error('no text (on stdin)');
    await ensureServer();
    const r = t3(['thread', 'send', id, '-', '--json'], { input: text, timeout: 60_000 });
    const json = parseJsonLine(r.out);
    if (!r.ok || !json?.threadId) {
      throw new Error(`t3 thread send failed: ${(r.err || r.out).split('\n')[0].slice(0, 200)}`);
    }
    return { how: 'live', detail: `sent to T3 Code thread ${t.title || id}` };
  },

  async start() {
    if (!CWD) throw new Error('start --cwd DIR');
    const dir = path.resolve(CWD.replace(/^~(?=\/|$)/, home));
    const text = await stdin();
    if (!text.trim()) throw new Error('no text (on stdin)');
    await ensureServer();
    await ensureProject(dir);
    const argv = ['thread', 'start', dir, '-', '--json'];
    if (NAME) argv.push('--title', NAME);
    else argv.push('--generate-title');
    const startProvider = PROVIDER || DEFAULT_PROVIDER;
    if (startProvider) {
      argv.push('--provider', startProvider);
      if (MODEL) {
        argv.push('--model', MODEL);
        for (const o of OPTIONS) argv.push('--option', o);
      }
    }
    const r = t3(argv, { input: text, timeout: 60_000 });
    const json = parseJsonLine(r.out);
    if (!r.ok || !json?.threadId) {
      throw new Error(`t3 thread start failed: ${(r.err || r.out).split('\n')[0].slice(0, 200)}`);
    }
    const id = String(json.threadId);
    const title = NAME || text.trim().split('\n')[0].slice(0, 80) || id;
    return {
      id,
      name: title,
      cwd: dir,
      url: link(id),
      detail: `a new T3 Code thread in ${dir}`,
    };
  },

  async messages(id) {
    const up = await serverUp();
    const d = await openDb();
    if (!d) throw new Error(`T3 Code database not found at ${DB}`);
    let thread, messages, turnItems, activeRun;
    try {
      thread = d.prepare(`
        SELECT thread_id, title, payload_json
        FROM orchestration_v2_projection_threads
        WHERE thread_id = ? AND deleted_at IS NULL
      `).get(id);
      if (!thread) throw new Error(`no T3 Code thread ${id}`);
      messages = d.prepare(`
        SELECT message_id, role, streaming, created_at, payload_json
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ?
        ORDER BY created_at ASC
      `).all(id);
      turnItems = d.prepare(`
        SELECT turn_item_id, type, status, updated_at, payload_json
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ?
        ORDER BY ordinal ASC
      `).all(id);
      activeRun = d.prepare(`
        SELECT status
        FROM orchestration_v2_projection_runs
        WHERE thread_id = ? AND completed_at IS NULL
        ORDER BY ordinal DESC
        LIMIT 1
      `).get(id);
    } finally {
      d.close();
    }

    const payload = parseJson(thread.payload_json);
    const runStatus = String(activeRun?.status || '');
    const state = !up
      ? 'not running'
      : WAITING_RUN_STATUSES.has(runStatus)
        ? 'waiting'
        : ACTIVE_RUN_STATUSES.has(runStatus)
          ? 'working'
          : 'idle';
    const model = payload.modelSelection?.model || undefined;
    const all = buildItems(messages, turnItems, FULL);
    const max = Math.max(1, Math.min(LIMIT || 20, 500));

    if (AFTER != null) {
      const from = indexOfCursor(id, AFTER, all.length);
      if (from != null) {
        const slice = all.slice(from, from + max);
        const end = from + slice.length;
        return {
          state,
          ...(model ? { model } : {}),
          items: slice,
          cursor: cursorOf(id, end),
          ...(end < all.length ? { more: true } : {}),
        };
      }
      // Cursor invalid for this thread: fall through with reset: true
      const start = Math.max(0, all.length - max);
      return {
        state,
        ...(model ? { model } : {}),
        items: all.slice(start),
        cursor: cursorOf(id, all.length),
        older: start > 0 ? cursorOf(id, start) : null,
        reset: true,
      };
    }

    let end = all.length;
    let reset = false;
    if (BEFORE != null) {
      const b = indexOfCursor(id, BEFORE, all.length);
      if (b == null) reset = true;
      else end = b;
    }
    const start = Math.max(0, end - max);
    return {
      state,
      ...(model ? { model } : {}),
      items: all.slice(start, end),
      ...(BEFORE == null || reset ? { cursor: cursorOf(id, end) } : {}),
      older: start > 0 ? cursorOf(id, start) : null,
      ...(reset ? { reset: true } : {}),
    };
  },
};

const [cmd, id] = args;
try {
  if (!commands[cmd]) {
    throw new Error('usage: otto-provider.mjs list|messages <id>|open <id>|send <id>|start --cwd DIR [--name N]');
  }
  if ((cmd === 'open' || cmd === 'send' || cmd === 'messages') && !id) throw new Error(`${cmd} <id>`);
  process.stdout.write(JSON.stringify(await commands[cmd](id)) + '\n');
} catch (e) {
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
}
