# -*- coding: utf-8 -*-
"""
Fixes applied by Zapette on top of Catch-up TV & More, without modifying it.

A module listed in PATCHES is imported normally, then its patch function runs.
The add-on can be updated from GitHub at any time: the fixes stay active.
A patched callback replaces the original in codequick's routes (same path).
"""
from __future__ import unicode_literals

import importlib.abc
import re
import sys


# --------------------------------------------------------------- LMTV Sarthe
LMTV_CHANNEL = "UCidJ6dBJ7oEfdAVzqaL2nSg"


def _patch_lmtv(module):
    """lmtv.fr now embeds the channel's live (embed/live_stream?channel=...),
    which the add-on read as a video id named "live_stream"."""
    from codequick import Resolver
    import urlquick
    from resources.lib import resolver_proxy, web_utils

    def get_live_url(plugin, item_id, **kwargs):
        channel, video = LMTV_CHANNEL, None
        try:
            html = urlquick.get("https://lmtv.fr/", headers={"User-Agent": web_utils.get_random_ua()},
                                max_age=-1).text
            m = re.search(r"youtube(?:-nocookie)?\.com/embed/live_stream\?channel=([\w-]+)", html)
            if m:
                channel = m.group(1)
            else:
                m = re.search(r"youtube(?:-nocookie)?\.com/embed/([\w-]{11})", html)
                if m:
                    video = m.group(1)
        except Exception:
            pass
        if video:
            return resolver_proxy.get_stream_youtube(plugin, video)
        return resolver_proxy.get_stream_default(plugin, "https://www.youtube.com/channel/%s/live" % channel)

    get_live_url.__module__ = module.__name__
    module.get_live_url = Resolver.register(get_live_url)


def _patch_resolver_proxy(module):
    """Dailymotion (C-Star, CNews…), four fixes:
    - for Kodi before 22, the add-on keeps a single quality of the stream, whose playlist
      can lack the sound (Dailymotion puts it in a separate track): as for Kodi 22, the
      whole playlist is given and the player picks the quality and the sound;
    - the add-on asks for the stream as one random browser and hands it to the player as
      another one: the same browser is now used throughout;
    - the playlist's server (behind Cloudflare) refuses the player now and then (403),
      while it answers here: the playlist is fetched here and handed to the player as a
      data: address (the qualities and sound it lists are on another server, which
      accepts the player); when it cannot be fetched here, the player tries as before;
    - without its list of qualities, the add-on showed its error then crashed with
      KeyError 'qualities': it now stops cleanly.
    Everything is changed inside the add-on's resolver only, for the call only: other
    parts of the add-on running at the same time (the guide) keep the normal cookies."""
    import urllib.parse
    import urllib.request

    import base64

    original = module.get_stream_dailymotion
    web_utils = module.web_utils
    real_http = module.http
    real_jar = real_http.cookiejar.CookieJar

    def log(message):
        from zapette_kodi import runtime
        try:
            runtime.call_host("log", 1, message)
        except Exception:
            pass

    def fetched(video_url, headers, jars):
        """(address for the player, playlist text or None)."""
        jar = jars[0] if jars else real_jar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        request = urllib.request.Request(video_url, headers=dict(headers or {}))
        with opener.open(request, timeout=15) as res:
            return res.geturl(), res.read().decode("utf-8", "replace")

    def as_data(base, text):
        """The playlist with every address made absolute, as a data: address."""
        def absolute(line):
            if line and not line.startswith("#"):
                return urllib.parse.urljoin(base, line)
            return re.sub(r'URI="([^"]+)"', lambda m: 'URI="%s"' % urllib.parse.urljoin(base, m.group(1)), line)
        body = "\n".join(absolute(l.strip()) for l in text.splitlines())
        return "data:application/x-mpegURL;base64," + base64.b64encode(body.encode("utf-8")).decode("ascii")

    def get_stream_dailymotion(plugin, *args, **kwargs):
        jars = []

        class RecordedJar(real_jar):
            def __init__(self, *a, **k):
                real_jar.__init__(self, *a, **k)
                jars.append(self)

        quality, kodi_version, random_ua = (
            module.get_stream_with_quality, module.get_kodi_version, web_utils.get_random_windows_ua)

        def playable(plugin, video_url, *a, **k):
            headers = dict(k.get("headers") or {})
            try:
                final, text = fetched(video_url, headers, jars)
                if final != video_url:
                    log("dailymotion: redirigé vers %s" % urllib.parse.urlsplit(final).netloc)
                    video_url = final
                elif "#EXTM3U" in text:
                    hosts = sorted({urllib.parse.urlsplit(u).netloc for u in re.findall(r"https?://[^\s\"]+", text)})
                    log("dailymotion: liste lue ici (%d lignes, %s)" % (len(text.splitlines()), ", ".join(hosts[:3])))
                    video_url = as_data(final, text)
            except Exception as e:
                log("dailymotion: lecture ici impossible (%s), le lecteur essaie seul" % e)
            cookies = "; ".join("%s=%s" % (c.name, c.value) for jar in jars for c in jar
                                if "dailymotion" in (c.domain or ""))
            if cookies:
                headers["Cookie"] = cookies
            k["headers"] = headers
            return quality(plugin, video_url, *a, **k)

        browser = random_ua()
        module.http = _Overlay(real_http, cookiejar=_Overlay(real_http.cookiejar, CookieJar=RecordedJar))
        module.get_kodi_version = lambda: 22
        module.get_stream_with_quality = playable
        web_utils.get_random_windows_ua = lambda *a, **k: browser
        try:
            return original(plugin, *args, **kwargs)
        except KeyError as e:
            if e.args != ("qualities",):
                raise
            plugin.notify("ERROR", "%s  [Dailymotion, qualités]" % plugin.localize(30716))
            return None
        finally:
            module.http = real_http
            module.get_kodi_version = kodi_version
            module.get_stream_with_quality = quality
            web_utils.get_random_windows_ua = random_ua

    get_stream_dailymotion.__module__ = module.__name__
    module.get_stream_dailymotion = get_stream_dailymotion


class _Overlay(object):
    """A module with a few names replaced, the rest read from the real one."""
    def __init__(self, real, **names):
        self.__dict__.update(names)
        self._real = real

    def __getattr__(self, name):
        return getattr(self._real, name)


PATCHES = {
    "resources.lib.channels.fr.lmtv": _patch_lmtv,
    "resources.lib.resolver_proxy": _patch_resolver_proxy,
}


class _PatchFinder(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path, target=None):
        patch = PATCHES.get(name)
        if patch is None:
            return None
        for finder in sys.meta_path:
            if finder is self or not hasattr(finder, "find_spec"):
                continue
            spec = finder.find_spec(name, path, target)
            if spec is None or spec.loader is None:
                continue
            original = spec.loader.exec_module

            def exec_module(module, _original=original, _patch=patch):
                _original(module)
                try:
                    _patch(module)
                except Exception as e:  # a broken fix must never break the add-on
                    from zapette_kodi import runtime
                    runtime.call_host("log", 3, "patch %s failed: %s" % (name, e))

            spec.loader.exec_module = exec_module
            return spec
        return None


def install():
    if not any(isinstance(f, _PatchFinder) for f in sys.meta_path):
        sys.meta_path.insert(0, _PatchFinder())
