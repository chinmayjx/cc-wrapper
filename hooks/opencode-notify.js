// OpenCode plugin (OpenCode 2): a phone notification when a session finishes, fails or asks for a
// permission. It hands the event to notify.py (next to this file's real path), which sends it with `otto send notify`.
// Installed by install.sh as a link in ~/.config/opencode/plugins/; OpenCode loads it when its service starts.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NOTIFY = path.join(path.dirname(realpathSync(fileURLToPath(import.meta.url))), 'notify.py');
const EVENTS = {
  'session.execution.succeeded': 'idle', 'session.execution.failed': 'error',
  'permission.asked': 'asks',
};

export default {
  id: 'otto-notify',
  setup: async ctx => {
    if (!ctx.event?.subscribe) return;
    /** The session's last reply, for a finished one's notification. */
    const lastReply = async id => {
      const said = (await ctx.session.context({ sessionID: id })).filter(m => m.type === 'assistant');
      return (said.at(-1)?.content ?? []).filter(p => p.type === 'text').map(p => p.text).join('').trim();
    };
    const follow = async events => {
      for await (const event of events) {
        try {
          const kind = EVENTS[event.type], d = event.data ?? {}, id = d.sessionID;
          if (!kind || !id) continue;
          const got = await ctx.session.get({ sessionID: id }).catch(() => null);
          if ((got?.data ?? got)?.parentID) continue; // a subagent's
          const text = kind === 'error' ? String(d.error?.data?.message ?? d.error?.message ?? d.error?.name ?? '')
            : kind === 'asks' ? String(d.message ?? d.title ?? (d.permission ? `Allow ${d.permission}?` : ''))
            : await lastReply(id).catch(() => '');
          const child = spawn('python3', [NOTIFY, 'opencode'], { stdio: ['pipe', 'ignore', 'ignore'] });
          child.on('error', () => {});
          child.stdin.end(JSON.stringify({ event: kind, id, text }));
        } catch {} // a notification that fails must never break the session
      }
    };
    follow(ctx.event.subscribe({ types: Object.keys(EVENTS) })).catch(() => {});
  },
};
