# -*- coding: utf-8 -*-
"""
Zapette for Windows: the local server.

It runs the same Python code as the Android app (app/src/main/python: the emulated
Kodi modules and zapette_kodi) with Catch-up TV & More, and answers the window of the
app (Electron) in JSON on 127.0.0.1. Nothing listens outside the computer.

    python server.py [--port 0] [--home DIR]

On start it prints one line "ZAPETTE_PORT=<port>" (read by the Electron side).

API (all JSON), see ROUTES at the end of the file:
    status, countries, channels, epg, menu, invoke      the add-on, as on Android
    events, answer                                      questions the add-on asks the user
    settings, setting, account/check, choices, choice   the add-on's settings and accounts
    prefs                                               the app's own settings (prefs.json)
    addon/latest, addon/update, addon/revert, cache/clear, app/latest, sniff, journal
    /                                                   the interface (desktop/ui)
"""
from __future__ import print_function, unicode_literals

import argparse
import base64
import collections
import io
import json
import mimetypes
import os
import re
import shutil
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
# Installed app: python/, app/ (the Python code of the Android app) and ui/ sit next to
# this file. In the repository: they are found where they live.
PACKAGED = os.path.isdir(os.path.join(HERE, "app"))
PY_DIR = os.path.join(HERE, "app") if PACKAGED else os.path.join(REPO, "app", "src", "main", "python")
UI_DIR = os.path.join(HERE, "ui") if PACKAGED else os.path.join(REPO, "desktop", "ui")
sys.path.insert(0, PY_DIR)

CATCHUP_ID = "plugin.video.catchuptvandmore"
CODEQUICK_ID = "script.module.codequick"
ADDON_ZIPS = {
    CATCHUP_ID: "https://github.com/Catch-up-TV-and-More/plugin.video.catchuptvandmore/archive/HEAD.zip",
    CODEQUICK_ID: "https://github.com/willforde/script.module.codequick/archive/HEAD.zip",
}


def default_home():
    base = os.environ.get("APPDATA") or os.path.expanduser("~")
    return os.path.join(base, "Zapette", "kodi")


# ------------------------------------------------------------------ journal
class Journal(object):
    """Last lines of what happened, shown to help (same idea as the Android journal)."""

    def __init__(self, size=400):
        self.lines = collections.deque(maxlen=size)
        self.lock = threading.Lock()

    # Query strings carry tokens: only the start of each address is kept (as Journal.kt)
    MASKS = (
        (re.compile(r"(https?://[^\s?#\"']+)\?[^\s\"']*"), r"\1?…"),
        (re.compile(r"(data:[^,\s]*,)\S{16,}"), r"\1…"),
        (re.compile(r"((?:password|passwd|token|signature|authorization|apikey|api_key|secret)\"?'?\s*[=:]\s*\"?'?)"
                    r"[^\"'&\s,}]+", re.I), r"\1***"),
    )

    def add(self, source, text):
        text = "%s" % text
        for pattern, by in self.MASKS:
            text = pattern.sub(by, text)
        stamp = time.strftime("%H:%M:%S")
        with self.lock:
            for line in text.splitlines() or [""]:
                self.lines.append("%s %s %s" % (stamp, source, line))

    def dump(self):
        with self.lock:
            return list(self.lines)


JOURNAL = Journal()


# ------------------------------------------------------------------ secrets
class Secrets(object):
    """Passwords of the add-on's accounts. On Windows they are encrypted for the
    current Windows user (DPAPI), like Android's keystore; elsewhere (tests) they
    only live in memory."""

    def __init__(self, folder):
        self.path = os.path.join(folder, "secrets.json")
        self.memory = {}

    def _load(self):
        try:
            with open(self.path, "r") as f:
                return json.load(f)
        except Exception:
            return {}

    def get(self, name):
        if os.name != "nt":
            return self.memory.get(name, "")
        blob = self._load().get(name)
        if not blob:
            return ""
        try:
            return _dpapi(base64.b64decode(blob), encrypt=False).decode("utf-8")
        except Exception:
            return ""

    def set(self, name, value):
        if os.name != "nt":
            self.memory[name] = value
            return True
        data = self._load()
        if value:
            data[name] = base64.b64encode(_dpapi(value.encode("utf-8"), encrypt=True)).decode("ascii")
        else:
            data.pop(name, None)
        with open(self.path, "w") as f:
            json.dump(data, f)
        return True


def _dpapi(data, encrypt):
    import ctypes
    from ctypes import wintypes

    class Blob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    src = Blob(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char)))
    out = Blob()
    crypt = ctypes.windll.crypt32
    fn = crypt.CryptProtectData if encrypt else crypt.CryptUnprotectData
    if not fn(ctypes.byref(src), None, None, None, None, 0, ctypes.byref(out)):
        raise OSError("DPAPI")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out.pbData)


# --------------------------------------------------------------------- host
class DesktopHost(object):
    """What the add-on asks of "Kodi" (zapette_kodi.runtime.host), like PythonHost.kt.

    A question blocks the add-on until the window answers it: the window waits on
    /api/events, shows the dialog, and posts the answer to /api/answer. Notifications
    are returned with each result."""

    ANSWER_TIMEOUT = 600   # nobody answers (window closed…): as if cancelled

    def __init__(self, secrets):
        self.secrets = secrets
        self.cond = threading.Condition()
        self.seq = 1
        self.request = None
        self.progress_text = None
        self.answers = {}

    # ---------------------------------------------------- side of the window
    def _changed(self):
        self.seq += 1
        self.cond.notify_all()

    def _state(self):
        return {"seq": self.seq, "request": self.request, "progress": self.progress_text}

    def wait_events(self, since, timeout=25):
        """The current question and progress message, as soon as they differ from [since]."""
        with self.cond:
            self.cond.wait_for(lambda: self.seq != since, timeout)
            return self._state()

    def answer(self, request_id, value):
        with self.cond:
            if self.request is None or self.request["id"] != request_id:
                return False
            self.answers[request_id] = value
            self.cond.notify_all()
            return True

    # ---------------------------------------------------- side of the add-on
    def _ask(self, cancelled, **request):
        with self.cond:
            request["id"] = "q%d" % (self.seq + 1)
            self.request = request
            self._changed()
            answered = self.cond.wait_for(lambda: request["id"] in self.answers, self.ANSWER_TIMEOUT)
            value = self.answers.pop(request["id"], None) if answered else None
            self.request = None
            self._changed()
        return cancelled if value is None else value

    def notify(self, heading, message, kind):
        JOURNAL.add("ext", "message: %s - %s" % (heading, message))

    def select(self, heading, options_json, preselect, multi):
        """The chosen index ("-1": cancelled), or a JSON list when several can be chosen."""
        try:
            options = [{"label": o.get("label", ""), "label2": o.get("label2", "")} for o in json.loads(options_json)]
        except (ValueError, AttributeError):
            options = []
        value = self._ask(None, type="select", heading=heading, options=options,
                          preselect=int(preselect if preselect is not None else -1), multi=bool(multi))
        if multi:
            return json.dumps([int(i) for i in value] if isinstance(value, list) else [])
        return str(int(value)) if value is not None else "-1"

    def yesno(self, heading, message, nolabel, yeslabel):
        return bool(self._ask(False, type="yesno", heading=heading, message=message, no=nolabel, yes=yeslabel))

    def ok(self, heading, message):
        self._ask(True, type="ok", heading=heading, message=message)

    def input(self, heading, default, hidden, kind):
        """The text, or None when cancelled."""
        value = self._ask(None, type="input", heading=heading, default=default or "", hidden=bool(hidden), kind=kind)
        return None if value is None else "%s" % value

    def progress(self, action, heading, message, percent):
        text = None if action == "close" else " · ".join(t for t in (heading, message) if t and t.strip()) or "Chargement…"
        with self.cond:
            if text != self.progress_text:
                self.progress_text = text
                self._changed()
        return False

    def getSecret(self, name):
        return self.secrets.get(name)

    def setSecret(self, name, value):
        return self.secrets.set(name, value)

    def log(self, level, message):
        if level >= 1:
            JOURNAL.add("ext!" if level >= 3 else "ext", message)


# -------------------------------------------------------------------- prefs
class Prefs(object):
    """The app's own settings (last channel, favourites order, resume…). Kept here and
    not in the page: the page's address changes at each start, its storage with it."""

    def __init__(self, folder):
        self.path = os.path.join(folder, "zapette_prefs.json")
        self.lock = threading.Lock()
        try:
            with open(self.path, "r", encoding="utf-8") as f:
                self.data = json.load(f)
        except (OSError, ValueError):
            self.data = {}
        if not isinstance(self.data, dict):
            self.data = {}

    def update(self, changes):
        with self.lock:
            for key, value in changes.items():
                if value is None:
                    self.data.pop(key, None)
                else:
                    self.data[key] = value
            tmp = self.path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(self.data, f, ensure_ascii=False)
            os.replace(tmp, self.path)
            return dict(self.data)


# ------------------------------------------------------------------ add-ons
def install_addon(home, addon_id, url, stamp):
    """Downloads a GitHub zip and extracts it into addons/<id> (its single top folder removed)."""
    JOURNAL.add("app", "téléchargement de %s" % addon_id)
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Zapette"}), timeout=120) as r:
        payload = r.read()
    target = os.path.join(home, "addons", addon_id)
    tmp = target + ".new"
    shutil.rmtree(tmp, ignore_errors=True)
    with zipfile.ZipFile(io.BytesIO(payload)) as z:
        names = [n for n in z.namelist() if not n.endswith("/")]
        # "<repo>-<branch>/", plus "script.module.codequick/" for codequick: the add-on is
        # the folder that holds its addon.xml
        manifests = sorted((n for n in names if n.endswith("addon.xml")), key=lambda n: n.count("/"))
        top = manifests[0][:-len("addon.xml")] if manifests else ""
        for name in names:
            if not name.startswith(top):
                continue
            rel = name[len(top):]
            dest = os.path.normpath(os.path.join(tmp, rel))
            if not dest.startswith(os.path.normpath(tmp) + os.sep):
                continue  # never outside the folder
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with z.open(name) as src, open(dest, "wb") as out:
                shutil.copyfileobj(src, out)
    if not os.path.isfile(os.path.join(tmp, "addon.xml")):
        shutil.rmtree(tmp, ignore_errors=True)
        raise RuntimeError("Téléchargement incomplet de %s" % addon_id)
    with open(os.path.join(tmp, ".zapette_source"), "w") as f:
        f.write(stamp)
    # The version in place is kept aside, to go back to it if the new one has a problem
    if os.path.isdir(target):
        kept = previous_dir(home, addon_id)
        shutil.rmtree(kept, ignore_errors=True)
        os.makedirs(os.path.dirname(kept), exist_ok=True)
        os.replace(target, kept)
    os.replace(tmp, target)


def previous_dir(home, addon_id):
    return os.path.join(home, "previous", addon_id)


def version_of(folder):
    try:
        with open(os.path.join(folder, "addon.xml"), "r", encoding="utf-8") as f:
            return addon_xml_version(f.read())
    except OSError:
        return ""


def addon_xml_version(text):
    m = re.search(r'<addon\b[^>]*?\sversion="([^"]+)"', text, re.S)
    return m.group(1) if m else ""


def revert_addons(home):
    """Swaps the installed add-ons with the versions kept aside."""
    for addon_id in ADDON_ZIPS:
        kept, target = previous_dir(home, addon_id), os.path.join(home, "addons", addon_id)
        if not os.path.isdir(kept):
            continue
        swap = target + ".swap"
        shutil.rmtree(swap, ignore_errors=True)
        os.replace(target, swap)
        os.replace(kept, target)
        os.replace(swap, kept)


def http_text(url, timeout=15):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Zapette"}), timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


ADDON_XML = "https://raw.githubusercontent.com/Catch-up-TV-and-More/plugin.video.catchuptvandmore/HEAD/addon.xml"
APP_RELEASE = "https://api.github.com/repos/xHookman/Zapette/releases/tags/windows-test"


def app_latest():
    """The Windows installer published on GitHub: {version, url, sha256, size}."""
    for asset in json.loads(http_text(APP_RELEASE)).get("assets", []):
        m = re.match(r"Zapette-Setup-([0-9.]+)\.exe$", asset.get("name", ""))
        if m:
            digest = asset.get("digest") or ""
            return {"version": m.group(1), "url": asset["browser_download_url"], "size": asset.get("size", 0),
                    "sha256": digest[7:] if digest.startswith("sha256:") else ""}
    return {"version": ""}


def sniff(url, headers):
    """What a stream address really returns, when the announced format does not play:
    {manifest: hls|dash|ss|"", code, body} (same as StreamPlayer.sniff on Android)."""
    if not url.startswith(("http://", "https://")):
        return {"manifest": "", "code": 0, "body": ""}
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers or {}), timeout=10) as r:
            code, head = r.status, r.read(4096)
    except urllib.error.HTTPError as e:
        code, head = e.code, e.read(4096)
    head = head.decode("utf-8", "replace")
    low = head.lower()
    manifest = ("hls" if head.lstrip().startswith("#EXTM3U") else "dash" if "<mpd" in low
                else "ss" if "<smoothstreamingmedia" in low else "")
    return {"manifest": manifest, "code": code, "body": re.sub(r"\s+", " ", head).strip()[:200]}


def ensure_addons(home, force=False):
    for addon_id, url in ADDON_ZIPS.items():
        if force or not os.path.isfile(os.path.join(home, "addons", addon_id, "addon.xml")):
            install_addon(home, addon_id, url, "github:%d" % int(time.time()))


# ------------------------------------------------------------------- engine
class Engine(object):
    """The add-on, behind one lock (one call at a time, as on Android)."""

    def __init__(self, home):
        self.home = home
        self.ready = False
        self.error = None
        self.bridge = None
        self.lock = threading.Lock()
        self.guide_lock = threading.Lock()
        os.makedirs(os.path.join(home, "addons"), exist_ok=True)
        self.prefs = Prefs(home)
        self.host = DesktopHost(Secrets(home))
        self.guide_dir = os.path.join(home, "zapette_guide")

    def start(self):
        self.error = None
        try:
            ensure_addons(self.home)
            from zapette_kodi import bridge
            info = json.loads(bridge.init(self.home, "fr_fr", "Europe/Paris", self.host))
            self.bridge = bridge
            self.ready = True
            JOURNAL.add("app", "extension %s, Python %s" % (info.get("addon_version"), info.get("python")))
        except Exception as e:
            self.error = "%s: %s" % (e.__class__.__name__, e)
            JOURNAL.add("app!", traceback.format_exc())

    def raw(self, name, *args):
        if not self.ready:
            raise RuntimeError(self.error or "L'extension se prépare, réessayez dans un instant.")
        with self.lock:
            return getattr(self.bridge, name)(*args)

    def call(self, name, *args):
        return json.loads(self.raw(name, *args))

    # -------------------------------------------------------------- TV guide
    def epg(self, country, day, source):
        """One day of the guide. Parsed once per day, then kept on disk. Has its own
        lock: it can be slow and must not hold the channels."""
        if not self.ready:
            raise RuntimeError(self.error or "L'extension se prépare, réessayez dans un instant.")
        stamps = [time.strftime("%Y%m%d", time.localtime(time.time() + d * 86400)) for d in (0, 1)]
        stamp = time.strftime("%Y%m%d", time.localtime(time.time() + day * 86400))
        clean = lambda t: re.sub(r"[^A-Za-z0-9]", "-", t)
        path = os.path.join(self.guide_dir, "%s_%s_%s.json" % (clean(source), clean(country), stamp))
        with self.guide_lock:
            try:
                with open(path, "r", encoding="utf-8") as f:
                    return json.load(f)
            except (OSError, ValueError):
                pass
            text = self.bridge.epg(country, day, source)
            data = json.loads(text)
            if data:
                os.makedirs(self.guide_dir, exist_ok=True)
                for name in os.listdir(self.guide_dir):
                    if not any(s in name for s in stamps):
                        os.remove(os.path.join(self.guide_dir, name))
                with open(path + ".tmp", "w", encoding="utf-8") as f:
                    f.write(text)
                os.replace(path + ".tmp", path)
            return data

    def clear_guide(self):
        with self.guide_lock:
            shutil.rmtree(self.guide_dir, ignore_errors=True)

    # ------------------------------------------------------------- versions
    def change_addon(self, action):
        """Installs (or puts back) the add-on's files, then loads them."""
        with self.lock, self.guide_lock:
            action()
            version = self.bridge.reload_addon() if self.ready else ""
        self.clear_guide()
        if not self.ready:
            self.start()
        return self.info(version)

    def info(self, version=None):
        return {
            "ready": self.ready, "error": self.error,
            "addon_version": version or (self.bridge.addon_version() if self.ready else ""),
            "previous_version": version_of(previous_dir(self.home, CATCHUP_ID)),
        }


ENGINE = None


# ------------------------------------------------------------------- routes
def _restart(_):
    if not ENGINE.ready and ENGINE.error:
        ENGINE.error = None
        threading.Thread(target=ENGINE.start, daemon=True).start()
    return {"ok": True}


def _setting(b):
    ENGINE.raw("set_setting", b["id"], "%s" % b.get("value", ""))
    return {"ok": True}


def _choice(b):
    ENGINE.raw("set_choice", b["key"], b.get("answer", ""))
    return {"ok": True}


def _clear_cache(_):
    ENGINE.raw("clear_cache")
    ENGINE.clear_guide()
    return {"ok": True}


def _clear_guide(_):
    ENGINE.clear_guide()
    return {"ok": True}


def _journal(b):
    JOURNAL.add(b.get("source", "lecteur"), b.get("text", ""))
    return {"ok": True}


GET = {
    "status": lambda q: ENGINE.info(),
    "countries": lambda q: ENGINE.call("live_countries"),
    "channels": lambda q: ENGINE.call("live_channels", q.get("country", "fr_live")),
    "epg": lambda q: ENGINE.epg(q.get("country", "fr_live"), int(q.get("day", "0")), q.get("source", "auto")),
    "menu": lambda q: {"url": ENGINE.raw("menu_url", q.get("id", "root"))},
    "events": lambda q: ENGINE.host.wait_events(int(q.get("since", "0"))),
    "settings": lambda q: ENGINE.call("settings_schema"),
    "setting": lambda q: {"value": ENGINE.raw("get_setting", q["id"])},
    "choices": lambda q: ENGINE.call("remembered_choices"),
    "prefs": lambda q: ENGINE.prefs.data,
    "journal": lambda q: {"lines": JOURNAL.dump()},
    "addon/latest": lambda q: {"version": addon_xml_version(http_text(ADDON_XML))},
    "app/latest": lambda q: app_latest(),
}

POST = {
    "invoke": lambda b: ENGINE.call("invoke", b["url"], b["selected"] if isinstance(b.get("selected"), str)
                                    else json.dumps(b.get("selected") or {})),
    "answer": lambda b: {"ok": ENGINE.host.answer(b.get("id"), b.get("value"))},
    "setting": _setting,
    "choice": _choice,
    "account/check": lambda b: ENGINE.call("check_account", b["service"]),
    "prefs": lambda b: ENGINE.prefs.update(b),
    "cache/clear": _clear_cache,
    "guide/clear": _clear_guide,
    "addon/update": lambda b: ENGINE.change_addon(lambda: ensure_addons(ENGINE.home, force=True)),
    "addon/revert": lambda b: ENGINE.change_addon(lambda: revert_addons(ENGINE.home)),
    "sniff": lambda b: sniff(b["url"], b.get("headers")),
    "journal": _journal,
    "restart": _restart,
}


# ------------------------------------------------------------------- server
class Handler(BaseHTTPRequestHandler):
    server_version = "Zapette"

    def log_message(self, fmt, *args):  # quiet console
        pass

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        except (ConnectionError, OSError):
            pass   # the page went away meanwhile

    def _json_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _local_only(self):
        # A page of another site, opened in a browser of this computer, must not use the server
        host = (self.headers.get("Host") or "").split(":")[0]
        if host not in ("127.0.0.1", "localhost"):
            return False
        origin = self.headers.get("Origin")
        return origin is None or origin == "http://" + self.headers.get("Host", "")

    def _run(self, routes, path, argument):
        action = routes.get(path[len("/api/"):])
        if action is None:
            return self._send(404, {"error": "inconnu"})
        try:
            return self._send(200, action(argument()))
        except Exception as e:
            JOURNAL.add("app!", traceback.format_exc())
            return self._send(500, {"error": "%s" % e or e.__class__.__name__})

    def do_GET(self):
        if not self._local_only():
            return self._send(403, {"error": "refusé"})
        parts = urlsplit(self.path)
        if not parts.path.startswith("/api/"):
            return self._static(parts.path)
        return self._run(GET, parts.path, lambda: {k: v[0] for k, v in parse_qs(parts.query).items()})

    def do_POST(self):
        if not self._local_only():
            return self._send(403, {"error": "refusé"})
        return self._run(POST, urlsplit(self.path).path, self._json_body)

    def _static(self, path):
        rel = path.lstrip("/") or "index.html"
        full = os.path.normpath(os.path.join(UI_DIR, rel))
        if not full.startswith(os.path.normpath(UI_DIR) + os.sep) or not os.path.isfile(full):
            return self._send(404, {"error": "introuvable"})
        with open(full, "rb") as f:
            data = f.read()
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        return self._send(200, data, ctype)


def main():
    global ENGINE
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--home", default=default_home())
    args = parser.parse_args()

    mimetypes.add_type("application/javascript", ".js")
    ENGINE = Engine(args.home)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print("ZAPETTE_PORT=%d" % server.server_address[1], flush=True)
    # The add-on is prepared in the background: the window can show "préparation…"
    threading.Thread(target=ENGINE.start, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
