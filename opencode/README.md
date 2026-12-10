# OpenCode in Otto's Chats

`otto-provider.mjs` is a chat provider for [Otto](https://github.com/chinmayjx/otto): with it, a machine's
[OpenCode](https://opencode.ai) sessions show in Otto's Chats next to its Claude Code and Codex chats, and tapping one
opens it in OpenCode's web app.

It's one file, with no dependencies, and needs Node 22.5 or later (for `node:sqlite`).

## What it does

- **list:** reads the sessions from OpenCode's own database (`~/.local/share/opencode/opencode.db`). Subagent
  sessions and archived ones are left out. This works with OpenCode's server down. When the server is up, a session
  that's working shows as busy.
- **open:** starts OpenCode's server if it isn't running, then gives the session's link. The server is started as
  `opencode serve --port 4096 --hostname 127.0.0.1`, detached, logging to `~/.local/state/otto-opencode-server.log`.
  Nothing else starts or stops it: there's no service to install.
- **send:** sends a message into a session.
- **start:** creates a new session in a folder, with a first message.

One server serves every folder, so there's one port to reach.

## Set it up on a machine

1. Install OpenCode and sign in to a provider (`opencode auth login`).
2. Make the server reachable from your phone. With Otto, run `otto expose 4096 --name opencode`, which gives you
   `https://opencode.<your domain>`. Any other way to reach port 4096 works too.
3. Add the provider to the machine's Otto config (`~/.config/otto/config.toml`), then restart `otto-device`:

   ```toml
   [providers.opencode]
   label = "OpenCode"
   command = "/path/to/node /path/to/otto-provider.mjs --link https://opencode.example.com"
   ```

   - `--link` is where your browser reaches the server; session links are built from it.
   - Use absolute paths in `command`: `otto-device` runs with a minimal `PATH`.
   - The provider finds `opencode` on `PATH`, in `~/.opencode/bin`, `~/.local/bin` or next to `node`. Pass
     `--opencode PATH` if it's elsewhere.
   - `--port` sets the server's port (4096 by default).

## Try it by hand

```sh
node otto-provider.mjs list
node otto-provider.mjs open ses_…
echo "what's in this folder?" | node otto-provider.mjs start --cwd ~/code/project
```

Each command prints one JSON object. On failure it exits non-zero, with the reason on stderr. The protocol is
described in Otto's `cli/src/providers.ts`.
