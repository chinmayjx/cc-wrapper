# T3 Code in Otto's Chats

`otto-provider.mjs` is a chat provider for [Otto](https://github.com/chinmayjx/otto). With it, a machine's
[T3 Code](https://github.com/pingdotgg/t3code) threads appear in Otto's Chats alongside Claude Code, Codex, and
OpenCode. Tapping a chat opens it directly in the native T3 Code Android/iOS/desktop app via
`t3code://threads/<environmentId>/<threadId>`.

Single file, zero dependencies. Requires Node 22.5+ (for `node:sqlite`) and the `t3` CLI/background service.

## What it does

- **`list`:** reads active top-level threads directly from T3 Code's SQLite database
  (`~/.t3/userdata/statev2.sqlite`). Fast and works even when the T3 Code server is stopped.
- **`messages`:** returns paged chat history (`user`, `assistant`, `thinking`, `tool_call`, `tool_result`) matching
  Otto's `docs/messages.md` schema.
- **`open`:** ensures the T3 Code background service is up and returns the native deep link
  `t3code://threads/<environmentId>/<encodedThreadId>`.
- **`send`:** queues a message (or answers a pending prompt) via `t3 thread send <id> - --json`.
- **`start`:** adds the directory as a T3 project if needed (`t3 project add`), then starts a new thread via
  `t3 thread start`.

## Set up on a machine

1. Install T3 Code (`curl -fsSL https://t3.codes/install.sh | sh`) and start its background service
   (`t3 up --lan --no-connect --yes`).
2. Expose port `3773` over Tailscale HTTPS (e.g. `sudo tailscale serve --bg --https=8473 http://127.0.0.1:3773`)
   and pair the T3 Code mobile app with `t3 pair`.
3. Add a provider entry to `~/.config/otto/config.toml`, then restart `otto-device`:

   ```toml
   [providers.t3code]
   label = "T3 Code"
   command = "/usr/bin/node /path/to/t3code/otto-provider.mjs --default-provider claude-aira --model claude-sonnet-4-6"
   ```

   Options:
   - `--default-provider ID` — T3 provider instance ID used when starting a new thread from Otto (lists all T3 Code threads).
   - `--provider ID` — restrict `list` to one T3 provider instance ID (and use it on `start`), if you want separate Otto labels per T3 account.
   - `--model SLUG` — model slug passed alongside `--default-provider` / `--provider` on `start`.
   - `--base-dir PATH` — custom T3 Code data directory (default `$T3CODE_HOME` or `~/.t3`).
   - `--t3 PATH` — explicit path to `t3` binary.
   - `--port PORT` — local T3 server port (default `3773`).
   - `--link-scheme SCHEME` — custom URL scheme (default `t3code`), or `--web-url https://app.t3.codes` for web links.

## Try it by hand

```sh
node otto-provider.mjs list
node otto-provider.mjs open <thread-id>
node otto-provider.mjs messages <thread-id>
echo "what's in this folder?" | node otto-provider.mjs start --cwd ~/code/project
```
