"""Claude Code chats: Anthropic's sessions API (what claude.ai and the phone app read), and an optional sessions
server on this machine, or the Otto CLI (KINDLE_SESSIONS=otto), that starts Remote Control chats and brings stopped
ones back.

The API is called as the signed-in Claude Code CLI, with its OAuth token (CLAUDE_DIR/.credentials.json; on a Mac,
where the CLI keeps it in the login Keychain, from there) and organization (~/.claude.json), read fresh for each
call so a refreshed token is picked up.

The sessions server (KINDLE_SESSIONS_URL, e.g. devbox-hub's) speaks:
    GET  /api/sessions/<id>           {"session", "cwd", "running", ...} of a chat of this machine's folders; 404: not one
    GET  /api/sessions/folders        {"folders": [...]}: the folders it has run chats in
    POST /api/sessions                {"cwd"}: a new chat there -> {"session", ...}; 403 a folder it won't use
    POST /api/sessions/<id>/connect   bring a stopped chat back

With Otto: `otto servers list` (its folders), `otto sessions start --empty` (a new chat), `otto sessions open`
(bring one back; it says when the chat isn't this machine's).
"""

import json
import subprocess
import sys
import urllib.error
import urllib.request

from ink import config

API = "https://api.anthropic.com"


class Refused(Exception):
    pass


def _credentials():
    """The CLI's sign-in: its credentials file, or on a Mac the Keychain item the CLI writes (read with the same
    `security` tool the CLI uses, so the item's access list already lets it in)."""
    file = config.CLAUDE_DIR / ".credentials.json"
    if sys.platform == "darwin" and not file.exists():
        try:
            out = subprocess.run(["/usr/bin/security", "find-generic-password", "-s", "Claude Code-credentials", "-w"],
                                 capture_output=True, text=True, timeout=10)
        except (OSError, subprocess.TimeoutExpired) as e:
            raise RuntimeError(f"can't read Claude's sign-in from the Keychain: {e}")
        if out.returncode != 0:
            raise RuntimeError("Claude Code isn't signed in on this Mac (no Keychain item)")
        return out.stdout
    return file.read_text()


def api(method, path, body=None, *, headers=None):
    """Anthropic's sessions API, as the signed-in CLI. RuntimeError when it's unreachable or refuses."""
    token = json.loads(_credentials())["claudeAiOauth"]["accessToken"]
    org = json.loads(config.CLAUDE_JSON.read_text())["oauthAccount"]["organizationUuid"]
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={
        "Authorization": "Bearer " + token, "anthropic-version": "2023-06-01", "content-type": "application/json",
        "anthropic-beta": "ccr-byoc-2025-07-29,environments-2025-11-01", "x-organization-uuid": org,
        **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"claude.ai said {e.code}: {e.read()[:200].decode(errors='replace')}")
    except OSError as e:
        raise RuntimeError(f"claude.ai unreachable: {e}")


# ---- The sessions server ------------------------------------------------------------------------------------

def _local(method, path, body=None, timeout=20):
    """The sessions server: its JSON, or None for a 404. Refused for a 403, RuntimeError otherwise."""
    if not config.SESSIONS_URL:
        raise RuntimeError("no sessions server (KINDLE_SESSIONS_URL)")
    req = urllib.request.Request(config.SESSIONS_URL + path, method=method,
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        if e.code == 403:
            raise Refused(path)
        try:
            why = json.loads(e.read()).get("error")
        except ValueError:
            why = None
        raise RuntimeError(why or f"the sessions server said {e.code}")
    except OSError as e:
        raise RuntimeError(f"the sessions server is unreachable: {e}")


def _otto(*args, timeout=120):
    """The Otto CLI's JSON answer. RuntimeError with what it said when it fails."""
    try:
        out = subprocess.run([config.OTTO, *args, "--json"], capture_output=True, text=True, timeout=timeout,
                             stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise RuntimeError(f"otto: {e}")
    if out.returncode != 0:
        said = (out.stderr.strip() or out.stdout.strip() or f"exit {out.returncode}").splitlines()[-1]
        raise RuntimeError(said.removeprefix("otto: "))
    return json.loads(out.stdout or "null")


def _mode():
    """What starts chats: "otto", "server" (KINDLE_SESSIONS_URL) or "" (nothing)."""
    return "otto" if config.SESSIONS == "otto" else "server" if config.SESSIONS_URL else ""


def can_start():
    """Whether this panel can start chats (and bring stopped ones back)."""
    return bool(_mode())


def wake(session):
    """Bring a chat of this machine's that stopped back, so a message has a Claude to go to. Quietly nothing for a
    chat of another machine's, a running one, or with nothing to start chats."""
    try:
        if _mode() == "otto":
            _otto("sessions", "open", session)
        elif _mode():
            found = lookup(session)
            if found and not found["running"]:
                connect(session)
    except (KeyError, Refused, RuntimeError):
        pass


def lookup(session):
    """The chat as the sessions server knows it ({"running", ...}), or None (not one of its chats, or no server)."""
    if not config.SESSIONS_URL:
        return None
    return _local("GET", f"/api/sessions/{session}")


def connect(session):
    """Bring a stopped chat back (starting its folder's Remote Control server). Seconds."""
    found = _local("POST", f"/api/sessions/{session}/connect", {}, timeout=120)
    if found is None:
        raise KeyError(session)
    return found


def start(cwd):
    """A new chat in that folder: {"session", ...}. Seconds."""
    if _mode() == "otto":
        made = _otto("sessions", "start", "--cwd", cwd, "--empty", "--trust")  # the user picked the folder: that is the trust
        return {"session": made["id"], "cwd": made.get("cwd", cwd), "url": made.get("url")}
    made = _local("POST", "/api/sessions", {"cwd": cwd}, timeout=120)
    if made is None:
        raise RuntimeError("the sessions server can't start chats")
    return made


def folders():
    """Folders to offer for a new chat: KINDLE_FOLDERS, then those the sessions server has run chats in."""
    out = list(config.FOLDERS)
    if _mode() == "otto":
        try:
            for server in _otto("servers", "list", timeout=20) or []:
                for f in [server.get("cwd"), *(server.get("folders") or [])]:
                    if f and f not in out:
                        out.append(f)
        except RuntimeError:
            pass
    elif config.SESSIONS_URL:
        try:
            out += [f for f in (_local("GET", "/api/sessions/folders") or {}).get("folders") or [] if f not in out]
        except (RuntimeError, Refused):
            pass
    return out
