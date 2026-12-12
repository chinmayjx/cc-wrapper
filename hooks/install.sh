#!/bin/bash
# Sets up the notification hooks on this machine, for the agents it has: Claude Code (~/.claude/settings.json: Stop and
# Notification), Antigravity (~/.gemini/config/hooks.json: Stop, and before it asks a question) and OpenCode
# (~/.config/opencode/plugins/). Each runs notify.py from this folder, so keep the checkout where it is. Safe to run
# again. Needs `otto` on the PATH. OpenCode loads its plugin when its service next starts.
set -e
here=$(cd "$(dirname "$0")" && pwd)
python3 - "$here/notify.py" <<'PY'
import json, os, sys
notify = sys.argv[1]

def edit(path, change):
    try:
        data = json.load(open(path))
    except FileNotFoundError:
        data = {}
    change(data)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + ".tmp", "w") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    os.replace(path + ".tmp", path)
    print("set up", path)

def claude(settings):
    hooks = settings.setdefault("hooks", {})
    ours = {"type": "command", "command": f"python3 {notify} claude"}
    for event in ("Stop", "Notification"):
        groups = [g for g in hooks.get(event, []) if not any("notify.py claude" in h.get("command", "") for h in g.get("hooks", []))]
        hooks[event] = groups + [{"hooks": [ours]}]

def antigravity(hooks):
    ours = {"type": "command", "command": f"python3 {notify} antigravity", "timeout": 10}
    hooks["phone-notify"] = {"Stop": [ours], "PreToolUse": [{"matcher": "ask_question|notify_user", "hooks": [ours]}]}

home = os.path.expanduser("~")
if os.path.isdir(f"{home}/.claude"):
    edit(f"{home}/.claude/settings.json", claude)
if os.path.isdir(f"{home}/.gemini/config"):
    edit(f"{home}/.gemini/config/hooks.json", antigravity)
PY
if [ -d ~/.config/opencode ]; then
  mkdir -p ~/.config/opencode/plugins
  ln -sfn "$here/opencode-notify.js" ~/.config/opencode/plugins/otto-notify.js
  echo "set up ~/.config/opencode/plugins/otto-notify.js"
fi
