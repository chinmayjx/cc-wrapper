# OpenCode in Otto's Chats

`otto-provider.mjs` is a chat provider for [Otto](https://github.com/chinmayjx/otto). With it, a machine's
[OpenCode](https://opencode.ai) sessions show in Otto's Chats next to its Claude Code and Codex chats. Tapping one opens
it in [OpenChamber](https://github.com/openchamber/openchamber), a web app for OpenCode that works well on a phone.

It's one file, with no dependencies. It needs Node 22.5 or later (for `node:sqlite`), OpenCode v2 and OpenChamber.

## What it does

- **list:** reads the sessions from OpenCode's own database (`~/.local/share/opencode/opencode.db`). Subagent sessions
  and archived ones are left out. This works with nothing running. While OpenCode is running, a session that's working
  shows as busy.
- **open:** starts what the session needs, then gives its link (`<link>/index.html?session=<id>`).
  - OpenCode v2 runs one background service per user. The provider starts it with `opencode service start` if it isn't
    running.
  - OpenChamber is started with `openchamber serve --port 3000 --foreground` if it isn't answering. It logs to
    `~/.local/state/otto-openchamber.log`.
  - On Linux both run under the user's systemd manager, so they keep running when Otto restarts.
- **send:** sends a message into a session.
- **start:** creates a new session in a folder, with a first message.

Calls to OpenCode go through `opencode api`, which finds the service and signs in to it with its password.

## Set it up on a machine

1. Install OpenCode v2 (`curl -fsSL https://opencode.ai/v2/install | bash`). Sign in to a model provider
   (`opencode auth`).
2. Install OpenChamber (`npm i -g @openchamber/web`).
3. Make OpenChamber reachable from your phone. With Otto, run `otto expose 3000 --name openchamber`. Any other way to
   reach port 3000 works too.
4. Add the provider to the machine's Otto config (`~/.config/otto/config.toml`), then restart `otto-device`:

   ```toml
   [providers.opencode]
   label = "OpenCode"
   command = "/path/to/node /path/to/otto-provider.mjs --link https://openchamber.example.com"
   ```

   - `--link` is where your browser reaches OpenChamber; session links are built from it.
   - Use absolute paths in `command`: `otto-device` runs with a minimal `PATH`.
   - The provider finds `opencode` in `~/.opencode/bin` or on `PATH`, and `openchamber` on `PATH` or next to `node`.
     Pass `--opencode PATH` or `--openchamber PATH` if they're elsewhere.
   - `--port` sets OpenChamber's port (3000 by default).

## Try it by hand

```sh
node otto-provider.mjs list
node otto-provider.mjs open ses_…
echo "what's in this folder?" | node otto-provider.mjs start --cwd ~/code/project
```

Each command prints one JSON object. On failure it exits non-zero, with the reason on stderr. The protocol is
described in Otto's `cli/src/providers.ts`.
