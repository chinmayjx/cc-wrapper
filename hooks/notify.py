#!/usr/bin/env python3
"""A phone notification when an agent's chat finishes or needs you, sent with `otto send notify`.

    notify.py claude        a Claude Code hook (Stop, Notification): the hook's JSON on stdin
    notify.py t3code        the same hook in the Claude home T3 Code runs its chats with (say ~/.claude-aira)
    notify.py antigravity   an Antigravity hook (Stop, PreToolUse on ask_question|notify_user): its JSON on stdin
    notify.py opencode      from the OpenCode plugin (opencode-notify.js): {"event", "id", "text"} on stdin

The notification is titled with the chat's name, and a tap opens the chat's link, which this app takes: claude.ai/code,
antigravity.google.com/r, your OpenChamber and T3 Code's own app. Only chats Otto lists with a link notify (the ones you can open on the
phone): a Claude Code session that isn't a chat on claude.ai stays quiet, and so do subagents. The work happens in a
child process, so the agent never waits on it; what was sent, and any failure, goes to
~/.local/state/cc-wrapper/notify.log.
"""

import json
import os
import re
import sqlite3
import subprocess
import sys
import time

BODY_MAX = 280
LOG = os.path.join(os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state"), "cc-wrapper", "notify.log")
DONE, ASKS, FAILED = "✅", "🙋", "⚠️"


def plain(text, limit=BODY_MAX):
    """Markdown squeezed onto a notification: no markup, no blank runs, cut at a word."""
    text = re.sub(r"```.*?```", "[code]", text or "", flags=re.S)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"[*_`#>]+", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text if len(text) <= limit else text[:limit].rsplit(" ", 1)[0] + "…"


def otto(*args, stdin=None):
    env = {**os.environ, "PATH": os.environ.get("PATH", "") + os.pathsep + os.path.expanduser("~/.local/bin")}
    r = subprocess.run(["otto", *args], env=env, input=stdin, capture_output=True, text=True, timeout=60)
    if r.returncode:
        raise RuntimeError(f"otto {args[0]}: {(r.stderr or r.stdout).strip()[:300]}")
    return r.stdout


def listed(chat):
    """The chat as Otto lists it on this machine ({title, url, ...}), or None."""
    for s in json.loads(otto("sessions", "list", "--all", "--json", "--limit", "50")):
        if s.get("id") == chat:
            return s
    return None


def last_line(path, pick):
    """The last line of a JSONL transcript that `pick` gives text for."""
    found = ""
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                try:
                    found = pick(json.loads(line)) or found
                except (ValueError, AttributeError, TypeError):
                    pass
    except (OSError, TypeError):
        pass
    return found


def claude_event(p):
    """(mark, text) for a Claude Code hook's event, or None when it isn't one to tell the user about."""
    event = p.get("hook_event_name")
    if event == "Stop" and not p.get("stop_hook_active"):
        def said(e):
            if e.get("type") != "assistant":
                return ""
            return "".join(b.get("text", "") for b in e["message"]["content"] if b.get("type") == "text").strip()
        mark, text = DONE, p.get("last_assistant_message") or last_line(p.get("transcript_path"), said) or "Finished."
    elif event == "Notification" and p.get("notification_type") != "idle_prompt":  # idle: Stop already said so
        mark, text = ASKS, p.get("message") or "Claude needs your input."
    else:
        return None
    return mark, text


def claude(p):
    told = claude_event(p)
    if not told:
        return None
    mark, text = told
    out = p.get("_session") or []
    if not out or not out[0].startswith("session_"):  # not a chat on claude.ai: nothing to open
        return None
    title = (listed(out[0]) or {}).get("title") or (out[1] if len(out) > 1 else "") or "Claude Code"
    return mark, title, text, f"https://claude.ai/code/{out[0]}", out[0]


def t3code(p):
    """A Claude Code session that T3 Code runs: its thread, found by the session's id in T3 Code's own records."""
    told = claude_event(p)
    sid = p.get("session_id") or ""
    if not told or not re.fullmatch(r"[\w-]{8,64}", sid):
        return None
    home = os.environ.get("T3CODE_HOME") or os.path.expanduser("~/.t3")
    db = sqlite3.connect(f"file:{os.path.join(home, 'userdata', 'statev2.sqlite')}?mode=ro", uri=True, timeout=5)
    try:
        row = db.execute("select thread_id from orchestration_v2_projection_provider_threads where payload_json like ? "
                         "order by updated_at desc limit 1", (f'%"nativeId":"{sid}"%',)).fetchone()
    finally:
        db.close()
    s = listed(row[0]) if row else None  # no thread: a session of that Claude home that T3 Code didn't start
    if not s or not s.get("url"):
        return None
    return told[0], s.get("title") or "T3 Code", told[1], s["url"], row[0]


def antigravity(p):
    chat = p.get("conversationId")
    if not chat or p.get("rootConversationId", chat) != chat:  # a subagent's
        return None
    event = p.get("hookEventName")
    if event == "Stop":
        reason = p.get("terminationReason")
        if reason == "USER_CANCELED" or p.get("continuationActive") or not p.get("fullyIdle", True):
            return None
        said = lambda e: e.get("content", "").strip() if e.get("type") == "PLANNER_RESPONSE" else ""
        text = last_line(p.get("transcriptPath"), said) or "Finished."
        mark = FAILED if reason == "ERROR" else DONE
        if reason == "ERROR" and p.get("error"):
            text = p["error"]
    elif event == "PreToolUse":
        args = (p.get("toolCall") or {}).get("args") or {}
        asked = [q.get("question", "") for q in args.get("questions") or [] if isinstance(q, dict)]
        mark, text = ASKS, " ".join(asked) or args.get("Message") or args.get("message") or "Antigravity needs your input."
    else:
        return None
    s = listed(chat)
    if not s or not s.get("url"):
        return None
    return mark, s.get("title") or "Antigravity", text, s["url"], chat


def opencode(p):
    s = listed(p.get("id"))
    if not s or not s.get("url"):
        return None
    mark = {"idle": DONE, "error": FAILED}.get(p.get("event"), ASKS)
    fallback = {"idle": "Finished.", "error": "Stopped on an error."}.get(p.get("event"), "OpenCode needs your input.")
    return mark, s.get("title") or "OpenCode", p.get("text") or fallback, s["url"], p["id"]


def main():
    agent = sys.argv[1] if len(sys.argv) > 1 else ""
    build = {"claude": claude, "t3code": t3code, "antigravity": antigravity, "opencode": opencode}.get(agent)
    raw = sys.stdin.read()
    if agent == "antigravity":
        print("{}")  # its hooks answer in JSON; this one changes nothing
    sys.stdout.flush()
    if not build:
        return 0
    try:
        payload = json.loads(raw)
        if agent == "claude":
            # Which chat on claude.ai this session is: `otto session-id claude` prints its id, then its title. Asked
            # here, not in the child: it finds the session by this process's ancestors.
            payload["_session"] = otto("session-id", "claude").splitlines()
    except Exception:
        return 0
    if os.fork():
        return 0
    # The child: off the agent's pipes and process group, so the hook returns at once.
    os.setsid()
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    log = os.open(LOG, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    null = os.open(os.devnull, os.O_RDONLY)
    os.dup2(null, 0), os.dup2(log, 1), os.dup2(log, 2)
    stamp = time.strftime("%Y-%m-%d %H:%M:%S")
    try:
        message = build(payload)
        if not message:
            return 0
        mark, title, text, link, chat = message
        title, text = f"{mark} {plain(title, 60)}", plain(text)
        # An Otto from before `otto send notify` took a title: it goes in the text.
        if "--link" not in otto("help"):
            text = f"{title}: {text}"
        otto("send", "notify", "--title", title, "--link", link, "--tag", f"chat:{chat}", stdin=text)
        print(f"{stamp} {agent} {chat}: {title}", flush=True)
    except Exception as e:  # a notification that fails must never break the chat
        print(f"{stamp} {agent}: {e}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
