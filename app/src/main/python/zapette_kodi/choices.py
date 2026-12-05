# -*- coding: utf-8 -*-
"""
Questions the add-on asks when a live channel starts ("MyCanal or Dailymotion?"):
answered once, then remembered for that channel. Settings > "Choix des chaînes"
changes or forgets the answer.
"""
from __future__ import unicode_literals

import io
import json
import os

try:
    from urllib.parse import urlsplit
except ImportError:  # pragma: no cover
    from urlparse import urlsplit

from zapette_kodi import runtime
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


def _default(options):
    """Answers that need no question. MyCanal or Dailymotion (C-Star, CNews…): MyCanal's
    lives are protected (DRM) and never play here, so Dailymotion."""
    if "Dailymotion" in options and any("canal" in o.lower() for o in options):
        return options.index("Dailymotion")
    return None


def recall(heading, options):
    """The remembered answer's index, or None to ask."""
    channel = _live_channel()
    if channel is None:
        return None
    default = _default(options)
    if default is not None:
        return default
    entry = _load().get(_key(channel[0], heading, options))
    if entry and entry.get("answer") in options:
        return options.index(entry["answer"])
    return None


def remember(heading, options, index):
    channel = _live_channel()
    if channel is None or not 0 <= index < len(options):
        return
    data = _load()
    data[_key(channel[0], heading, options)] = {
        "channel": channel[1], "question": heading, "options": list(options), "answer": options[index],
    }
    _save(data)


def all_choices():
    """The answers kept, for the settings (the questions answered by default are not listed)."""
    kept = [dict(entry, key=key) for key, entry in _load().items() if _default(entry.get("options", [])) is None]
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
