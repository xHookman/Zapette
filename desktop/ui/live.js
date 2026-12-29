/* Channels, TV guide and what was watched (LiveTv.kt and Store.kt on Android). */
const live = {
  countries: [], channels: [], tvOrder: [], guide: {}, guideMissing: false, todayLoaded: '', tomorrowLoaded: '',

  // -------------------------------------------------------------- channels
  extras() { return prefs.get('extraCountries').filter((c) => c !== prefs.get('country')); },

  async loadChannels() {
    const main = await api('channels?country=' + encodeURIComponent(prefs.get('country')));
    const taken = new Set(main.map((c) => c.id));
    let number = Math.max(0, ...main.map((c) => c.number || 0));
    const list = [...main];
    for (const country of this.extras()) {
      const more = await api('channels?country=' + encodeURIComponent(country)).catch(() => []);
      for (const c of more) {
        if (/radio/i.test(c.group || '') || taken.has(c.id)) continue;
        taken.add(c.id);
        list.push({ ...c, number: ++number });
      }
    }
    this.tvOrder = list;
    this.applyOrder();
  },

  /** The user's order. The numbers do not change (2 stays France 2). */
  applyOrder() {
    const rank = new Map(prefs.get('channelOrder').map((id, i) => [id, i]));
    const place = (c, i) => (rank.has(c.id) ? rank.get(c.id) : rank.size + i);
    this.channels = this.tvOrder.map((c, i) => [place(c, i), c]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  },
  /** Puts the channel [id] just before (or after) [otherId]. */
  moveChannel(id, otherId, after) {
    const moved = this.channel(id);
    if (!moved || id === otherId) return;
    const list = this.channels.filter((c) => c.id !== id);
    list.splice(list.findIndex((c) => c.id === otherId) + (after ? 1 : 0), 0, moved);
    this.channels = list;
    prefs.set('channelOrder', list.map((c) => c.id));
  },
  resetOrder() { prefs.set('channelOrder', []); this.applyOrder(); },

  channel(id) { return this.channels.find((c) => c.id === id); },
  byNumber(n) { return this.channels.find((c) => c.number === n); },
  remember(c) {
    if (prefs.get('lastChannel') === c.id) return;
    prefs.set('previousChannel', prefs.get('lastChannel'));
    prefs.set('lastChannel', c.id);
  },

  // ----------------------------------------------------------------- guide
  async guideOf(day) {
    const source = encodeURIComponent(prefs.get('guideSource'));
    let all = {};
    for (const country of [prefs.get('country'), ...this.extras()]) {
      const g = await api(`epg?country=${encodeURIComponent(country)}&day=${day}&source=${source}`)
        .catch((e) => { log(`guide ${country}: ${e.message}`, 'app'); return {}; });
      all = this.merge(all, g);
    }
    return all;
  },
  merge(a, b) {
    const out = { ...a };
    for (const [id, list] of Object.entries(b)) {
      const byStart = new Map([...(out[id] || []), ...list].map((p) => [p.start, p]));
      out[id] = [...byStart.values()].sort((x, y) => x.start - y.start);
    }
    return out;
  },
  /** Today's guide then tomorrow's; called again every 10 minutes for what is missing. */
  async refreshGuide() {
    const run = this.guideRun = (this.guideRun || 0) + 1;
    const day = new Date().toDateString();
    if (this.todayLoaded !== day) {
      const today = await this.guideOf(0);
      if (run !== this.guideRun) return;
      this.guideMissing = !Object.keys(today).length;
      if (!this.guideMissing) { this.guide = today; this.todayLoaded = day; this.tomorrowLoaded = ''; }
      guideChanged();
    }
    if (this.todayLoaded === day && this.tomorrowLoaded !== day) {
      const tomorrow = await this.guideOf(1);
      if (run !== this.guideRun || !Object.keys(tomorrow).length) return;
      this.guide = this.merge(this.guide, tomorrow);
      this.tomorrowLoaded = day;
      guideChanged();
    }
  },
  reloadGuide() {
    this.todayLoaded = this.tomorrowLoaded = '';
    this.guide = {};
    this.guideMissing = false;
    return this.refreshGuide();
  },

  programmes(c) { return this.guide[c.xmltv_id] || []; },
  nowPlaying(c, at = nowSec()) { return this.programmes(c).find((p) => p.start <= at && at < p.stop); },
  nextUp(c, at = nowSec()) { return this.programmes(c).find((p) => p.start >= at); },
  /** "Ce soir à la télé": what is on at 21:10 on the main channels (1 to 27). */
  tonight() {
    const evening = new Date(); evening.setHours(21, 10, 0, 0);
    const at = evening.getTime() / 1000;
    return this.channels.filter((c) => c.number >= 1 && c.number <= 27)
      .map((c) => [c, this.nowPlaying(c, at)]).filter((x) => x[1]);
  },
};
const progress = (p, at = nowSec()) => (p.stop <= p.start ? 0 : Math.min(1, Math.max(0, (at - p.start) / (p.stop - p.start))));

/** What the add-on sees as "the selected item" when a channel or a programme is opened. */
const channelSelected = (c) => JSON.stringify({ label: c.label, url: c.url, art: { thumb: c.logo, fanart: c.fanart }, info: { title: c.label, plot: '' } });
const itemTitle = (it) => (it.info && it.info.title && it.info.title.trim()) || it.label || '';
const itemSelected = (it) => JSON.stringify({ label: it.label || '', url: it.url, art: it.art || {}, info: { title: itemTitle(it), plot: (it.info && it.info.plot) || '' } });

// ---------------------------------------------------- resume a replay later
const resume = {
  list() { return prefs.get('resume'); },
  of(url) { return this.list().find((e) => e.url === url); },
  /** Positions in seconds. Forgotten in the first 30 s and once nearly finished. */
  save(entry) {
    const { position, duration } = entry;
    const finished = duration > 0 && (position > duration - 90 || position / duration > 0.95);
    const others = this.list().filter((e) => e.url !== entry.url);
    prefs.set('resume', finished || position < 30 ? others : [entry, ...others].slice(0, 40));
  },
  remove(url) { prefs.set('resume', this.list().filter((e) => e.url !== url)); },
};
