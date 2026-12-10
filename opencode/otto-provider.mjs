#!/usr/bin/env node
// OpenCode as a chat provider for Otto: Otto's device runs this command to list a machine's OpenCode sessions, open
// one, send to one, and start one. JSON on stdout; a message's text on stdin. In the machine's Otto config:
//
//   [providers.opencode]
//   label = "OpenCode"
//   command = "/path/to/node /path/to/otto-provider.mjs --link https://<where your OpenCode is reached>"
//
//   list [--since MS]               {sessions: [{id, title, cwd, lastActive, state, url, wake}]}, newest first
//   open <id>                       {url}: the server started if it isn't running, then the session's link
//   send <id>          (text)       {how, detail}: the text as a new message in that session
//   start --cwd DIR [--name N] (text)  {id, name, cwd, detail}: a new session there, with the text as its first message
//
// One OpenCode server serves every folder (each call names its directory). It isn't kept running: open, send and start
// start it when it isn't (`opencode serve` on 127.0.0.1, detached), and list reads OpenCode's own database, so it works
// with the server down. A session's link is the web app's (`<link>/<folder, base64url>/session/<id>`), at --link: where
// your browser reaches this server (e.g. through `otto expose`); without --link, its local address.
//
// Options: --link URL, --port 4096 (the server's), --opencode PATH (the binary; else found on PATH and the usual places).
import { spawn } from 'node:child_process';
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
const PORT = Number(opt('port', '4096'));
const LOCAL = `http://127.0.0.1:${PORT}`;
const LINK = (opt('link') || LOCAL).replace(/\/+$/, '');
const BIN = opt('opencode') || findOpencode();
const SINCE = Number(opt('since', '0'));
const CWD = opt('cwd');
const NAME = opt('name');
const DB = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'opencode/opencode.db');
const LOG = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'), 'otto-opencode-server.log');

function findOpencode() {
  const home = os.homedir();
  const dirs = [...(process.env.PATH || '').split(':'), path.join(home, '.opencode/bin'), path.join(home, '.local/bin'),
    path.join(home, '.local/node22/bin'), path.dirname(process.execPath), '/usr/local/bin', '/opt/homebrew/bin'];
  for (const d of dirs) {
    const f = path.join(d, 'opencode');
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {}
  }
  return 'opencode';
}

const b64url = s => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const link = (dir, id) => `${LINK}/${b64url(dir)}/session/${id}`;

async function up() {
  try { return (await fetch(`${LOCAL}/global/health`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; }
}

/** The server, started if it isn't running; waits until it answers. */
async function ensureServer() {
  if (await up()) return;
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  const log = fs.openSync(LOG, 'a');
  const serve = [BIN, 'serve', '--port', String(PORT), '--hostname', '127.0.0.1'];
  const PATH = `${path.dirname(BIN)}:${path.dirname(process.execPath)}:${process.env.PATH || ''}`;
  // Under systemd (otto-device is a service), a child is in the service's cgroup and dies when Otto restarts: on Linux
  // with a user manager, it runs as a unit of the user's own instead. Else in a session of its own, detached.
  const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`;
  const systemdRun = process.platform === 'linux' && fs.existsSync(`${runtime}/bus`)
    && ['/usr/bin/systemd-run', '/bin/systemd-run'].find(f => fs.existsSync(f));
  const [cmd, ...argv] = systemdRun
    ? [systemdRun, '--user', '--collect', '--quiet', `--unit=opencode-serve-${PORT}-${Date.now()}`, `--setenv=PATH=${PATH}`,
      `--property=StandardOutput=append:${LOG}`, `--property=StandardError=append:${LOG}`, `--working-directory=${os.homedir()}`, ...serve]
    : serve;
  spawn(cmd, argv, {
    cwd: os.homedir(), detached: true, stdio: ['ignore', log, log], env: { ...process.env, PATH, XDG_RUNTIME_DIR: runtime },
  }).unref();
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 500));
    if (await up()) return;
  }
  throw new Error(`OpenCode's server didn't start on ${LOCAL} in 30 s (its log: ${LOG})`);
}

async function api(method, p, body) {
  const r = await fetch(`${LOCAL}${p}`, {
    method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/** Top-level sessions from OpenCode's database (a subagent's have a parent), newest first. */
async function sessions() {
  if (!fs.existsSync(DB)) return [];
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(DB, { readOnly: true });
  try {
    return db.prepare(`SELECT id, title, directory, time_updated FROM session
      WHERE parent_id IS NULL AND time_archived IS NULL AND time_updated >= ? ORDER BY time_updated DESC LIMIT 200`).all(SINCE);
  } finally { db.close(); }
}

async function find(id) {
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
    const running = await up();
    // Busy ones, from the server when it's up; with it down, none answers until it's started (wake).
    const status = running ? await api('GET', '/session/status').catch(() => ({})) : {};
    return {
      sessions: (await sessions()).map(s => ({
        id: s.id, name: null, title: s.title, cwd: s.directory, lastActive: s.time_updated,
        state: !running ? 'not running' : status[s.id]?.type === 'busy' ? 'busy' : 'idle',
        remote: false, url: link(s.directory, s.id), wake: !running,
      })),
    };
  },

  async open(id) {
    const s = await find(id);
    await ensureServer();
    return { url: link(s.directory, s.id) };
  },

  async send(id) {
    const s = await find(id);
    const text = await stdin();
    if (!text.trim()) throw new Error('no text (on stdin)');
    await ensureServer();
    await api('POST', `/session/${id}/prompt_async?directory=${encodeURIComponent(s.directory)}`, { parts: [{ type: 'text', text }] });
    return { how: 'live', detail: `sent to OpenCode session ${s.title || id} (${s.directory})` };
  },

  async start() {
    if (!CWD) throw new Error('start --cwd DIR');
    const dir = path.resolve(CWD.replace(/^~(?=\/|$)/, os.homedir()));
    const text = await stdin();
    await ensureServer();
    const s = await api('POST', `/session?directory=${encodeURIComponent(dir)}`, NAME ? { title: NAME } : {});
    if (text.trim()) await api('POST', `/session/${s.id}/prompt_async?directory=${encodeURIComponent(dir)}`, { parts: [{ type: 'text', text }] });
    return { id: s.id, name: NAME || s.title || s.id, cwd: dir, url: link(dir, s.id), detail: `a new OpenCode session in ${dir}` };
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
