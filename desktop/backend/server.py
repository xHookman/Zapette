# -*- coding: utf-8 -*-
"""
Zapette for Windows: the local server.

It runs the same Python code as the Android app (app/src/main/python: the emulated
Kodi modules and zapette_kodi) with Catch-up TV & More, and answers the window of the
app (Electron) in JSON on 127.0.0.1. Nothing listens outside the computer.

    python server.py [--port 0] [--home DIR]

On start it prints one line "ZAPETTE_PORT=<port>" (read by the Electron side).

API (all JSON):
    GET  /api/status                      versions, add-on installed or not
    GET  /api/countries                   live countries
    GET  /api/channels?country=fr_live    channels of a country
    GET  /api/epg?country=&day=&source=   TV guide of one day
    POST /api/invoke {url, selected}      runs the add-on (folder, stream…)
    GET  /api/menu?id=fr_replay           plugin:// url of one of the add-on's menus
    GET  /api/journal                     last lines of the journal
    POST /api/addon/update                downloads the latest add-on from GitHub
    GET  /                                the interface (desktop/ui)
"""
from __future__ import print_function, unicode_literals

import argparse
import base64
import collections
import io
import json
import mimetypes
import os
import shutil
import sys
import threading
import time
import traceback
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

    def add(self, source, text):
        stamp = time.strftime("%H:%M:%S")
        with self.lock:
            for line in str(text).splitlines() or [""]:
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
            return self.memory.get(name)
        blob = self._load().get(name)
        if not blob:
            return None
        try:
            return _dpapi(base64.b64decode(blob), encrypt=False).decode("utf-8")
        except Exception:
            return None

    def set(self, name, value):
        if os.name != "nt":
            self.memory[name] = value
            return False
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
    """What the add-on asks of "Kodi" (zapette_kodi.runtime.host).

    Questions are not shown yet: live channels answer theirs through zapette_kodi.choices,
    the others get the first choice. Notifications are returned with each result."""

    def __init__(self, secrets):
        self.secrets = secrets

    def notify(self, heading, message, kind):
        JOURNAL.add("ext", "message: %s - %s" % (heading, message))

    def select(self, heading, options_json, preselect, multi):
        JOURNAL.add("ext", "question sans réponse (premier choix): %s" % heading)
        if multi:
            return "[]"
        return str(max(int(preselect or 0), 0))

    def yesno(self, heading, message, nolabel, yeslabel):
        return False

    def ok(self, heading, message):
        JOURNAL.add("ext", "message: %s - %s" % (heading, message))

    def input(self, heading, default, hidden, kind):
        return None

    def progress(self, action, heading, message, percent):
        return False

    def getSecret(self, name):
        return self.secrets.get(name)

    def setSecret(self, name, value):
        return self.secrets.set(name, value)

    def log(self, level, message):
        if level >= 1:
            JOURNAL.add("ext!" if level >= 3 else "ext", message)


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
    shutil.rmtree(target, ignore_errors=True)
    os.replace(tmp, target)
    with open(os.path.join(target, ".zapette_source"), "w") as f:
        f.write(stamp)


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

    def start(self):
        try:
            os.makedirs(os.path.join(self.home, "addons"), exist_ok=True)
            ensure_addons(self.home)
            from zapette_kodi import bridge
            secrets = Secrets(self.home)
            info = json.loads(bridge.init(self.home, "fr_fr", "Europe/Paris", DesktopHost(secrets)))
            self.bridge = bridge
            self.ready = True
            JOURNAL.add("app", "extension %s, Python %s" % (info.get("addon_version"), info.get("python")))
        except Exception as e:
            self.error = "%s: %s" % (e.__class__.__name__, e)
            JOURNAL.add("app!", traceback.format_exc())

    def call(self, name, *args):
        if not self.ready:
            raise RuntimeError(self.error or "L'extension se prépare, réessayez dans un instant.")
        # The guide has its own lock: it can be slow and must not hold the channels
        lock = self.guide_lock if name == "epg" else self.lock
        with lock:
            return json.loads(getattr(self.bridge, name)(*args))


ENGINE = None


# ------------------------------------------------------------------- server
class Handler(BaseHTTPRequestHandler):
    server_version = "Zapette"

    def log_message(self, fmt, *args):  # quiet console
        pass

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _json_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _local_only(self):
        # A page of another site, opened in a browser of this computer, must not use the server
        origin = self.headers.get("Origin")
        host = (self.headers.get("Host") or "").split(":")[0]
        if host not in ("127.0.0.1", "localhost"):
            return False
        return origin in (None, "null", "file://") or origin.startswith(("http://127.0.0.1:", "http://localhost:"))

    def do_GET(self):
        if not self._local_only():
            return self._send(403, {"error": "refusé"})
        parts = urlsplit(self.path)
        q = {k: v[0] for k, v in parse_qs(parts.query).items()}
        try:
            if parts.path == "/api/status":
                return self._send(200, {
                    "ready": ENGINE.ready, "error": ENGINE.error,
                    "addon_version": ENGINE.bridge.addon_version() if ENGINE.ready else "",
                })
            if parts.path == "/api/countries":
                return self._send(200, ENGINE.call("live_countries"))
            if parts.path == "/api/channels":
                return self._send(200, ENGINE.call("live_channels", q.get("country", "fr_live")))
            if parts.path == "/api/epg":
                return self._send(200, ENGINE.call("epg", q.get("country", "fr_live"),
                                                   int(q.get("day", "0")), q.get("source", "auto")))
            if parts.path == "/api/journal":
                return self._send(200, {"lines": JOURNAL.dump()})
            if parts.path == "/api/menu":
                if not ENGINE.ready:
                    raise RuntimeError(ENGINE.error or "L'extension se prépare.")
                with ENGINE.lock:
                    return self._send(200, {"url": ENGINE.bridge.menu_url(q.get("id", "root"))})
            return self._static(parts.path)
        except Exception as e:
            JOURNAL.add("app!", traceback.format_exc())
            return self._send(500, {"error": "%s: %s" % (e.__class__.__name__, e)})

    def do_POST(self):
        if not self._local_only():
            return self._send(403, {"error": "refusé"})
        parts = urlsplit(self.path)
        try:
            body = self._json_body()
            if parts.path == "/api/invoke":
                selected = body.get("selected") or {}
                return self._send(200, ENGINE.call("invoke", body["url"], json.dumps(selected)))
            if parts.path == "/api/journal":
                JOURNAL.add(body.get("source", "lecteur"), body.get("text", ""))
                return self._send(200, {"ok": True})
            if parts.path == "/api/addon/update":
                with ENGINE.lock:
                    ensure_addons(ENGINE.home, force=True)
                    version = ENGINE.bridge.reload_addon() if ENGINE.ready else ""
                return self._send(200, {"addon_version": version})
            return self._send(404, {"error": "inconnu"})
        except Exception as e:
            JOURNAL.add("app!", traceback.format_exc())
            return self._send(500, {"error": "%s: %s" % (e.__class__.__name__, e)})

    def _static(self, path):
        rel = path.lstrip("/") or "index.html"
        full = os.path.normpath(os.path.join(UI_DIR, rel))
        if not full.startswith(os.path.normpath(UI_DIR)) or not os.path.isfile(full):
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
