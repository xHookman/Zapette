# -*- coding: utf-8 -*-
"""
Questions the add-on asks when a live channel starts ("MyCanal or Dailymotion?",
"which region?"): Zapette answers them itself, with the most likely choice, so that
a channel just starts. Settings > Chaînes > "Choix gardés" changes an answer.
Only the question of the video quality is still asked, when the user chose
"Demander à chaque fois".
"""
from __future__ import unicode_literals

import io
import json
import os
import unicodedata

try:
    from urllib.parse import urlsplit
except ImportError:  # pragma: no cover
    from urlparse import urlsplit

from zapette_kodi import runtime, addoninfo
from zapette_kodi.convert import decode_params


def _file():
    return os.path.join(runtime.addon_profile(runtime.ADDON_ID), "zapette_choices.json")


def _load():
    try:
        with io.open(_file(), "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (IOError, OSError, ValueError):
        return {}


def _save(data):
    folder = os.path.dirname(_file())
    if not os.path.isdir(folder):
        os.makedirs(folder)
    tmp = _file() + ".tmp"
    with io.open(tmp, "w", encoding="utf-8") as f:
        f.write(json.dumps(data, ensure_ascii=False, indent=1))
    os.replace(tmp, _file())


def _live_channel():
    """(item_id, channel name) when the current call starts a live channel, else None.
    Only live channels: in the replay, a question may be about the content itself."""
    url = runtime.current.url
    if "live" not in urlsplit(url).path.lower():
        return None
    item_id = decode_params(url).get("item_id")
    if not item_id:
        return None
    return item_id, runtime.selected_item.get("label") or item_id


def _key(item_id, heading, options):
    return "|".join([item_id, heading] + list(options))


def _text(string_id):
    return addoninfo.localize(runtime.ADDON_ID, string_id)


def _plain(text):
    """Lower case, no accents, no spaces or dashes: "Paris Île-de-France" -> "parisiledefrance"."""
    text = unicodedata.normalize("NFKD", "%s" % text).encode("ascii", "ignore").decode("ascii").lower()
    return "".join(c for c in text if c.isalnum()).replace("france3", "")


def _matching(options, wanted):
    wanted = _plain(wanted)
    if not wanted:
        return None
    for i, option in enumerate(options):
        option = _plain(option)
        if option and (wanted in option or option in wanted):
            return i
    return None


def _asks_quality(heading):
    """The quality is asked only when the user chose "Demander à chaque fois": keep asking."""
    return heading in (_text(30709), _text(30180))


def _default(heading, options):
    """Answers given by Zapette itself, None when nothing says which one."""
    # MyCanal or Dailymotion (C-Star, CNews…): MyCanal's lives are protected (DRM)
    # and never play here
    if "Dailymotion" in options and any("canal" in o.lower() for o in options):
        return options.index("Dailymotion")
    # France 3 Régions asks the region although its setting gives it
    if heading in (_text(30158), _text(30182)):
        return _matching(options, addoninfo.get_setting(runtime.ADDON_ID, "france3regions.language"))
    return None


def recall(heading, options):
    """The answer's index, or None to let the user answer."""
    channel = _live_channel()
    if channel is None or not options or _asks_quality(heading):
        return None
    default = _default(heading, options)
    if default is not None:
        return default
    entry = _load().get(_key(channel[0], heading, options))
    if entry and entry.get("answer") in options:
        return options.index(entry["answer"])
    # The first choice, usually the channel's main stream; kept so it can be changed
    _keep(channel, heading, options, 0)
    return 0


def remember(heading, options, index):
    channel = _live_channel()
    if channel is None or _asks_quality(heading):
        return
    _keep(channel, heading, options, index)


def _keep(channel, heading, options, index):
    if not 0 <= index < len(options):
        return
    data = _load()
    data[_key(channel[0], heading, options)] = {
        "channel": channel[1], "question": heading, "options": list(options), "answer": options[index],
    }
    _save(data)


def all_choices():
    """The answers kept, for the settings (the questions answered by default are not listed)."""
    kept = [dict(entry, key=key) for key, entry in _load().items()
            if _default(entry.get("question", ""), entry.get("options", [])) is None]
    return sorted(kept, key=lambda e: e.get("channel", ""))


def set_answer(key, answer):
    """A new answer for a remembered question; an empty answer forgets it (asked again)."""
    data = _load()
    if key not in data:
        return
    if answer and answer in data[key].get("options", []):
        data[key]["answer"] = answer
    else:
        del data[key]
    _save(data)
