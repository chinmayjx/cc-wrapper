# Notification hooks

A phone notification when one of your agents' chats finishes, fails or needs you, for Claude Code, Antigravity and
OpenCode. Each agent's own hook runs `notify.py`, which sends the notification with
[Otto](https://github.com/chinmayjx/otto)'s `otto send notify`: titled with the chat's name, the last reply as its
text, and a tap opens the chat's link, which this app takes (claude.ai/code, antigravity.google.com/r, your
OpenChamber). A chat's new notification replaces its last one.

```sh
hooks/install.sh        # on each machine that runs the agents; needs otto on the PATH
```

| Agent | Hooked on | Notifies when |
| --- | --- | --- |
| Claude Code | `Stop`, `Notification` in `~/.claude/settings.json` | a chat on claude.ai (Remote Control) finishes or asks for a permission or an answer |
| T3 Code (Claude) | the same two hooks in the Claude home T3 Code uses: `hooks/install.sh --t3code ~/.claude-aira` | a T3 Code thread finishes; a tap opens it in T3 Code's app |
| Antigravity | `Stop`, and `PreToolUse` on `ask_question\|notify_user`, in `~/.gemini/config/hooks.json` | a chat finishes, stops on an error or asks a question. It has no hook for approval prompts |
| OpenCode 2 | the plugin `opencode-notify.js`, linked into `~/.config/opencode/plugins/` | a session finishes, fails or asks for a permission. Loaded when OpenCode's service starts: `opencode service restart` |

Notifications arrive while Otto's handle is on. Only chats Otto lists with a link notify, so a Claude Code session in
a terminal stays quiet; every Antigravity chat on a machine with Remote Control has a link, scripted `agy -p` runs
included. What was sent, and any failure, is in `~/.local/state/cc-wrapper/notify.log`.

The title, the link and the replacing need an Otto whose `otto send notify` takes `--title`, `--link` and `--tag`;
with an older one the notification is plain text, the chat's name first.
