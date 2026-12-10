#!/usr/bin/env node
// OpenCode as a chat provider for Otto: Otto's device runs this command to list a machine's OpenCode sessions, open
// one, send to one, and start one. JSON on stdout; a message's text on stdin. In the machine's Otto config:
//
//   [providers.opencode]
//   label = "OpenCode"
//   command = "/path/to/node /path/to/otto-provider.mjs --link https://<where your OpenChamber is reached>"
//
//   list [--since MS]               {sessions: [{id, title, cwd, lastActive, state, url, wake}]}, newest first
//   open <id>                       {url}: OpenCode and OpenChamber started if they aren't running, then the session's link
//   send <id>          (text)       {how, detail}: the text as a new message in that session
//   start --cwd DIR [--name N] (text)  {id, name, cwd, detail}: a new session there, with the text as its first message
//
// For OpenCode v2. Its sessions are served by one background service per user (`opencode service`), which keeps its
// address and password in its own files; this talks to it through `opencode api`, which finds it, signs in, and starts
// it when it isn't running. They open in OpenChamber (a web app for OpenCode that works on a phone), which uses the same
// service: a session's link is `<link>/index.html?session=<id>`, at --link (where your browser reaches OpenChamber, e.g. through
// `otto expose`). Nothing is kept running: list reads OpenCode's own database, so it works with everything down, and
// open, send and start bring up what they need.
//
// Options: --link URL, --port 3000 (OpenChamber's), --opencode PATH and --openchamber PATH (the binaries; else found on
// PATH and the usual places).
import { spawn, spawnSync } from 'node:child_process';
process.removeAllListeners('warning'); // node:sqlite's "experimental" note would end up in Otto's errors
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
const home = os.homedir();
const PORT = Number(opt('port', '3000'));
const CHAMBER = `http://127.0.0.1:${PORT}`;
const LINK = (opt('link') || CHAMBER).replace(/\/+$/, '');
const OPENCODE = opt('opencode') || find('opencode');
const OPENCHAMBER = opt('openchamber') || find('openchamber');
const SINCE = Number(opt('since', '0'));
const CWD = opt('cwd');
const NAME = opt('name');
const DATA = path.join(process.env.XDG_DATA_HOME || path.join(home, '.local/share'), 'opencode');
const STATE = path.join(process.env.XDG_STATE_HOME || path.join(home, '.local/state'), 'opencode');
const LOG = path.join(process.env.XDG_STATE_HOME || path.join(home, '.local/state'), 'otto-openchamber.log');
// What they run with: the folder of each binary first, so OpenChamber finds this OpenCode (and node).
const PATH = [...new Set([path.dirname(OPENCODE), path.dirname(OPENCHAMBER), path.dirname(process.execPath)])].join(':')
  + `:${process.env.PATH || '/usr/local/bin:/usr/bin:/bin'}`;

function find(name) {
  const dirs = [path.join(home, '.opencode/bin'), ...(process.env.PATH || '').split(':'), path.join(home, '.local/bin'),
    path.dirname(process.execPath), path.join(home, '.local/node22/bin'), '/usr/local/bin', '/opt/homebrew/bin'];
  for (const d of dirs) {
    const f = path.join(d, name);
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {}
  }
  return name;
}

// /index.html rather than /: Otto claims a bare / on tailnet names (its hub's front page) and would send the link on to
// the browser, past the app that should open it.
const link = id => `${LINK}/index.html?session=${encodeURIComponent(id)}`;

/** OpenCode's background service is running (its own record of itself, and that process alive). */
function serviceUp() {
  try {
    const { pid } = JSON.parse(fs.readFileSync(path.join(STATE, 'service.json'), 'utf8'));
    process.kill(pid, 0);
    return true;
  } catch { return false; }
}

async function chamberUp() {
  try { return (await fetch(`${CHAMBER}/health`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; }
}

// Under systemd (otto-device is a service), what this starts is in the service's cgroup and dies when Otto restarts: on
// Linux with a user manager, it goes under the user's own instead.
const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`;
const systemdRun = process.platform === 'linux' && fs.existsSync(`${runtime}/bus`)
  && ['/usr/bin/systemd-run', '/bin/systemd-run'].find(f => fs.existsSync(f));
const env = { ...process.env, PATH, XDG_RUNTIME_DIR: runtime };

/** OpenCode's service, started if it isn't running. `service start` leaves it running and returns: in a scope of its own. */
function ensureService() {
  if (serviceUp()) return;
  const [cmd, ...argv] = systemdRun
    ? [systemdRun, '--user', '--scope', '--quiet', '--collect', `--unit=opencode-service-${Date.now()}`, OPENCODE, 'service', 'start']
    : [OPENCODE, 'service', 'start'];
  const r = spawnSync(cmd, argv, { cwd: home, env, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (!serviceUp()) throw new Error(`OpenCode's service didn't start: ${(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').pop()}`);
}

/** OpenChamber, started if it isn't running (in the foreground of a unit of its own); waits until it answers. */
async function ensureChamber() {
  if (await chamberUp()) return;
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  const log = fs.openSync(LOG, 'a');
  const serve = [OPENCHAMBER, 'serve', '--port', String(PORT), '--foreground'];
  const [cmd, ...argv] = systemdRun
    ? [systemdRun, '--user', '--collect', '--quiet', `--unit=openchamber-${PORT}-${Date.now()}`, `--setenv=PATH=${PATH}`,
      `--property=StandardOutput=append:${LOG}`, `--property=StandardError=append:${LOG}`, `--working-directory=${home}`, ...serve]
    : serve;
  spawn(cmd, argv, { cwd: home, detached: true, stdio: ['ignore', log, log], env }).unref();
  for (let i = 0; i < 90; i++) {
    await new Promise(r => setTimeout(r, 500));
    if (await chamberUp()) return;
  }
  throw new Error(`OpenChamber didn't start on ${CHAMBER} in 45 s (its log: ${LOG})`);
}

/** A call to OpenCode's API through its own CLI, which finds the service and signs in: the answer's data. */
function api(method, p, body) {
  const r = spawnSync(OPENCODE, ['api', method, p, ...(body ? ['--data', JSON.stringify(body)] : [])],
    { cwd: home, env, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = (r.stdout || '').trim();
  let json = null;
  try { json = JSON.parse(out); } catch {}
  if (r.status !== 0 || !json) throw new Error(`${method} ${p}: ${(out || r.stderr || r.error?.message || '').trim().split('\n')[0].slice(0, 200)}`);
  return json.data ?? json;
}

/** Top-level sessions from OpenCode's database (a subagent's have a parent), newest first. */
async function sessions() {
  const db = path.join(DATA, 'opencode.db');
  if (!fs.existsSync(db)) return [];
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(db, { readOnly: true });
  try {
    // v2 keeps them in session_v2 (v1's, migrated, too); a database v2 hasn't opened yet has only v1's session.
    const table = d.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_v2'`).get() ? 'session_v2' : 'session';
    return d.prepare(`SELECT id, title, directory, time_updated FROM ${table}
      WHERE parent_id IS NULL AND time_archived IS NULL AND time_updated >= ? ORDER BY time_updated DESC LIMIT 200`).all(SINCE);
  } finally { d.close(); }
}

async function session(id) {
  const s = (await sessions()).find(x => x.id === id);
  if (!s) throw new Error(`no OpenCode session ${id}`);
  return s;
}

const stdin = () => new Promise(resolve => {
  let t = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => t += d);
  process.stdin.on('end', () => resolve(t));
});

const commands = {
  async list() {
    const service = serviceUp();
    const ready = service && await chamberUp();
    // Working ones, from the service when it's up (it's never started just to list).
    const active = service ? (() => { try { return api('GET', '/api/session/active'); } catch { return {}; } })() : {};
    return {
      sessions: (await sessions()).map(s => ({
        id: s.id, name: null, title: s.title, cwd: s.directory, lastActive: s.time_updated,
        state: active[s.id] ? 'busy' : ready ? 'idle' : 'not running',
        remote: false, url: link(s.id), wake: !ready,
      })),
    };
  },

  async open(id) {
    await session(id);
    ensureService();
    await ensureChamber();
    return { url: link(id) };
  },

  async send(id) {
    const s = await session(id);
    const text = await stdin();
    if (!text.trim()) throw new Error('no text (on stdin)');
    ensureService();
    api('POST', `/api/session/${encodeURIComponent(id)}/prompt`, { text });
    return { how: 'live', detail: `sent to OpenCode session ${s.title || id} (${s.directory})` };
  },

  async start() {
    if (!CWD) throw new Error('start --cwd DIR');
    const dir = path.resolve(CWD.replace(/^~(?=\/|$)/, home));
    const text = await stdin();
    ensureService();
    const s = api('POST', '/api/session', { ...(NAME ? { title: NAME } : {}), location: { directory: dir } });
    if (text.trim()) api('POST', `/api/session/${encodeURIComponent(s.id)}/prompt`, { text });
    return { id: s.id, name: NAME || s.title || s.id, cwd: dir, url: link(s.id), detail: `a new OpenCode session in ${dir}` };
  },
};

const [cmd, id] = args;
try {
  if (!commands[cmd]) throw new Error(`usage: otto-provider.mjs list|open <id>|send <id>|start --cwd DIR [--name N] [--link URL]`);
  if ((cmd === 'open' || cmd === 'send') && !id) throw new Error(`${cmd} <id>`);
  process.stdout.write(JSON.stringify(await commands[cmd](id)) + '\n');
} catch (e) {
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
}
