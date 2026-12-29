/* Accueil, Guide TV, Replay and Explorer (HomeScreen.kt, GuideScreen.kt, BrowseScreen.kt). */
const bar = (ratio) => el('div', { class: 'bar' }, el('i', { style: `width:${Math.round(ratio * 1000) / 10}%` }));
const logoOf = (c) => (c.logo ? el('img', { class: 'logo', src: c.logo, alt: '', loading: 'lazy' }) : el('span', { class: 'logo' }));
function notice(title, text = '', ...buttons) {
  return el('div', { class: 'notice' }, el('h2', {}, title), text ? el('p', { class: 'muted' }, text) : null, buttons.length ? el('div', { class: 'row center' }, buttons) : null);
}
const loadingBox = (text) => el('div', { class: 'notice muted' }, el('div', { class: 'spinner' }), text);

/** Right click on an element. */
const menuOn = (e, open) => { e.addEventListener('contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); open(); }); return e; };

// ----------------------------------------------------------------- accueil
const home = {
  scroll: {}, wide: false, heroTimer: null, heroKey: '',

  view() {
    if (!live.channels.length) {
      return notice('Aucune chaîne en direct', 'Choisissez un pays dans les paramètres ou vérifiez la connexion internet.',
        el('button', { class: 'primary', onclick: () => location.reload() }, 'Réessayer'));
    }
    const hero = el('div', { id: 'hero' });
    const rows = [];
    rows.push(this.row('live', 'En ce moment', live.channels.map((c) => this.liveCard(c)),
      el('button', { class: 'link', onclick: () => { this.wide = !this.wide; render(); } }, this.wide ? 'Sur une ligne' : 'Tout afficher')));
    const paused = resume.list();
    if (paused.length) rows.push(this.row('resume', 'Reprendre la lecture', paused.map((e) => this.resumeCard(e))));
    const tonight = live.tonight();
    if (tonight.length) rows.push(this.row('tonight', 'Ce soir à la télé', tonight.map(([c, p]) => this.tonightCard(c, p))));
    const replay = browse.roots.replay;
    if (replay && replay.items.length) {
      rows.push(this.row('replay', 'Replay', replay.items.map((it) => this.withHero(clickable('div', { class: 'tile', title: itemTitle(it), onclick: () => { selectTab('replay'); browse.openItem('replay', it, replay); } },
        el('img', { src: (it.art || {}).thumb || '', alt: itemTitle(it), loading: 'lazy' })),
      'r' + it.url, () => ({ kicker: 'Replay', title: itemTitle(it), desc: 'Émissions, séries et documentaires disponibles en rattrapage.', logo: (it.art || {}).thumb, image: (it.art || {}).fanart })))));
    }
    const page = el('div', { class: 'home' }, hero, rows);
    const c = live.channel(prefs.get('lastChannel')) || live.channels[0];
    if (!this.heroMake || !this.heroKey) { this.heroKey = 'l' + c.id; this.heroMake = () => this.liveHero(c); }
    this.drawHero(hero);
    return page;
  },

  row(key, title, cards, action) {
    const grid = key === 'live' && this.wide;
    const strip = el('div', { class: grid ? 'cards' : 'strip' }, cards);
    if (!grid) {
      requestAnimationFrame(() => { strip.scrollLeft = this.scroll[key] || 0; });
      strip.addEventListener('scroll', () => { this.scroll[key] = strip.scrollLeft; }, { passive: true });
    }
    const move = (way) => strip.scrollBy({ left: way * strip.clientWidth * 0.85, behavior: 'smooth' });
    return el('section', { class: 'row-block' },
      el('div', { class: 'row-title' }, el('h2', {}, title), action,
        grid ? null : el('div', { class: 'arrows' }, el('button', { title: 'Précédent', onclick: () => move(-1) }, '‹'), el('button', { title: 'Suivant', onclick: () => move(1) }, '›'))),
      strip);
  },

  /** The card under the mouse is described at the top of the screen, as with the remote's focus. */
  withHero(card, key, make) {
    const show = () => {
      clearTimeout(this.heroTimer);
      this.heroTimer = setTimeout(() => { this.heroKey = key; this.heroMake = make; this.drawHero(); }, 180);
    };
    card.addEventListener('mouseenter', show);
    card.addEventListener('focus', show);
    card.addEventListener('mouseleave', () => clearTimeout(this.heroTimer));
    return card;
  },
  drawHero(box = $('#hero')) {
    if (!box || !this.heroMake) return;
    const h = this.heroMake();
    box.replaceChildren(
      el('div', { class: 'back', style: h.image ? cssUrl(h.image) : '' }),
      el('div', { class: 'text' },
        el('div', { class: 'kicker' }, h.logo ? el('img', { src: h.logo, alt: '' }) : null, h.live ? el('span', { class: 'badge' }, 'DIRECT') : null, el('span', {}, h.kicker)),
        el('h1', { class: 'one' }, h.title),
        h.meta ? el('div', { class: 'muted one' }, h.meta) : null,
        h.progress !== undefined ? bar(h.progress) : null,
        h.desc ? el('p', { class: 'muted' }, h.desc) : null));
  },
  liveHero(c) {
    const p = live.nowPlaying(c);
    return { kicker: c.label, live: true, title: p ? p.title : c.label, logo: c.logo, image: (p && p.icon) || c.fanart, desc: p && p.desc,
      meta: p ? dots(Fmt.category(p.category), Fmt.range(p.start, p.stop), Fmt.remaining(p.stop, nowSec())) : '', progress: p ? progress(p) : undefined };
  },

  liveCard(c) {
    const p = live.nowPlaying(c);
    const card = clickable('div', { class: 'card', onclick: () => playback.watch(c) },
      el('div', { class: 'picture', style: (p && p.icon) || c.fanart ? cssUrl((p && p.icon) || c.fanart) : '' }, logoOf(c), el('span', { class: 'num' }, c.number || '')),
      p ? bar(progress(p)) : el('div', { class: 'bar' }),
      el('div', { class: 'one title' }, p ? p.title : c.label),
      el('div', { class: 'one small muted' }, dots(c.label, p && Fmt.remaining(p.stop, nowSec()))));
    menuOn(card, () => guide.channelMenu(c));
    return this.withHero(card, 'l' + c.id, () => this.liveHero(c));
  },
  resumeCard(e) {
    const ratio = e.duration ? e.position / e.duration : 0;
    const open = () => playback.playVod({ url: e.url, title: e.label, subtitle: e.subtitle, image: e.image, selected: e.selected });
    const card = clickable('div', { class: 'card', onclick: open },
      el('div', { class: 'picture', style: e.image ? cssUrl(e.image) : '' }), bar(ratio),
      el('div', { class: 'one title' }, e.label), el('div', { class: 'one small muted' }, dots(e.subtitle, `${Fmt.clock(e.position)} / ${Fmt.clock(e.duration)}`)));
    menuOn(card, async () => {
      const i = await choose(e.label, ['Reprendre', 'Recommencer depuis le début', 'Retirer de la liste']);
      if (i === 1 || i === 2) resume.remove(e.url);
      if (i === 0 || i === 1) open(); else if (i === 2) render();
    });
    return this.withHero(card, 'e' + e.url, () => ({ kicker: 'Reprendre', title: e.label, meta: e.subtitle, image: e.image, progress: ratio, desc: `${Fmt.clock(e.position)} / ${Fmt.clock(e.duration)}  ·  clic droit : recommencer ou retirer` }));
  },
  tonightCard(c, p) {
    const card = clickable('div', { class: 'card', onclick: () => { if (p.start <= nowSec() && nowSec() < p.stop) playback.watch(c); else toast(p.title, `À ${Fmt.time(p.start)} sur ${c.label}`); } },
      el('div', { class: 'picture', style: p.icon || c.fanart ? cssUrl(p.icon || c.fanart) : '' }, logoOf(c)),
      el('div', { class: 'one title' }, p.title), el('div', { class: 'one small muted' }, dots(Fmt.time(p.start), c.label)));
    return this.withHero(card, 't' + c.id, () => ({ kicker: `Ce soir · ${c.label}`, title: p.title, logo: c.logo, image: p.icon || c.fanart, desc: p.desc, meta: dots(Fmt.category(p.category), Fmt.range(p.start, p.stop)) }));
  },
};

// --------------------------------------------------------------- guide TV
const guide = {
  day: 0, channelId: null, scrolled: '', dragged: null,

  view() {
    if (!live.channels.length) return notice('Guide indisponible', 'Aucune chaîne n\'est configurée.');
    const chosen = live.channel(this.channelId) || live.channel(prefs.get('lastChannel')) || live.channels[0];
    this.channelId = chosen.id;
    const midnight = new Date(); midnight.setHours(0, 0, 0, 0); midnight.setDate(midnight.getDate() + this.day);
    const from = midnight.getTime() / 1000;
    const chip = (label, day) => el('button', { class: 'chip' + (this.day === day ? ' on' : ''), onclick: () => { this.day = day; this.scrolled = ''; render(); } }, label);
    return el('div', { class: 'guide' },
      el('div', { class: 'guide-top' }, el('h1', {}, 'Guide TV'), el('span', { class: 'muted' }, Fmt.day(from + 43200)), el('span', { class: 'grow' }), chip('Aujourd\'hui', 0), chip('Demain', 1)),
      el('div', { class: 'list' }, live.channels.map((c) => this.channelLine(c, c === chosen))),
      el('div', { class: 'schedule' },
        el('div', { class: 'schedule-top' }, logoOf(chosen), el('h2', { class: 'grow' }, chosen.label), el('button', { class: 'primary', onclick: () => playback.watch(chosen) }, '▶ Regarder')),
        el('div', { class: 'programmes' }, this.programmes(chosen, from))));
  },

  /** After the view is on screen: lists placed on the chosen channel and on what is on air. */
  shown(view, before) {
    const list = $('.guide .list', view);
    if (!list) return;
    if (before !== null) list.scrollTop = before; else { const on = $('.line.on', list); if (on) list.scrollTop = on.offsetTop - list.clientHeight / 3; }
    const key = `${this.channelId}/${this.day}/${Object.keys(live.guide).length > 0}`;
    const box = $('.programmes', view);
    const at = $('.programme.now', box);
    if (this.scrolled !== key) { box.scrollTop = at ? at.offsetTop - 90 : 0; this.scrolled = key; }
  },

  channelLine(c, on) {
    const p = live.nowPlaying(c);
    const line = clickable('div', { class: 'line' + (on ? ' on' : ''), draggable: 'true', title: 'Clic : programmes · double clic : regarder · glisser : déplacer', onclick: () => { if (this.channelId !== c.id) { this.channelId = c.id; render(); } }, ondblclick: () => playback.watch(c) },
      el('span', { class: 'num' }, c.number || ''), logoOf(c),
      el('div', { class: 'grow' }, el('div', { class: 'one' }, c.label), el('div', { class: 'one small muted' }, p ? p.title : '—')));
    // Moved with the mouse, where Android uses the arrows
    const below = (e) => { const r = line.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
    const clear = () => line.classList.remove('above', 'below');
    line.addEventListener('dragstart', (e) => { this.dragged = c.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.label); });
    line.addEventListener('dragend', () => { this.dragged = null; });
    line.addEventListener('dragover', (e) => { if (!this.dragged || this.dragged === c.id) return; e.preventDefault(); clear(); line.classList.add(below(e) ? 'below' : 'above'); });
    line.addEventListener('dragleave', clear);
    line.addEventListener('drop', (e) => { e.preventDefault(); if (this.dragged) live.moveChannel(this.dragged, c.id, below(e)); this.dragged = null; render(); });
    return menuOn(line, () => this.channelMenu(c));
  },
  async channelMenu(c) {
    const actions = [['Regarder', () => playback.watch(c)], ['Voir ses programmes', () => { this.channelId = c.id; this.scrolled = ''; if (state.tab === 'guide') render(); else selectTab('guide'); }],
      ['Mettre en premier dans la liste', () => { const first = live.channels[0]; if (first.id !== c.id) live.moveChannel(c.id, first.id, false); render(); }]];
    if (prefs.get('channelOrder').length) actions.push(['Remettre l\'ordre des numéros', () => { live.resetOrder(); render(); }]);
    const i = await choose(c.label, actions.map((a) => a[0]));
    if (i >= 0) actions[i][1]();
  },

  programmes(c, from) {
    const list = live.programmes(c).filter((p) => p.stop > from && p.start < from + 86400);
    if (!list.length) {
      if (!Object.keys(live.guide).length) {
        return live.guideMissing ? notice('Guide TV indisponible pour le moment', 'Zapette réessaie toutes les 10 minutes. Une autre source peut être choisie dans Paramètres › Direct.')
          : loadingBox('Chargement du guide…');
      }
      return notice('', `Pas de programme communiqué pour ${c.label}.`);
    }
    const t = nowSec();
    return list.map((p) => {
      const onAir = p.start <= t && t < p.stop;
      const past = p.stop <= t;
      const act = () => {
        if (onAir) playback.watch(c);
        else if (past) playback.watch(c, { epoch: p.start, title: p.title });
        else toast(p.title, `Diffusion à ${Fmt.time(p.start)} sur ${c.label}`);
      };
      return clickable('div', { class: 'programme' + (onAir ? ' now' : past ? ' past' : ''), onclick: act, title: past ? 'Revoir depuis le début, si la chaîne le permet' : '' },
        el('div', { class: 'time' }, Fmt.time(p.start)),
        el('div', { class: 'grow' }, el('div', { class: 'title' }, p.title), el('div', { class: 'small muted' }, dots(p.subtitle, Fmt.category(p.category), p.episode, Fmt.range(p.start, p.stop))),
          onAir ? bar(progress(p)) : null, p.desc ? el('div', { class: 'small muted desc' }, p.desc) : null),
        p.icon ? el('div', { class: 'picture', style: cssUrl(p.icon) }) : null);
    });
  },
};

// ------------------------------------------------------- replay, explorer
const ROOT_URL = 'plugin://plugin.video.catchuptvandmore/';
const NOTHING = 'Aucun contenu disponible ici pour le moment.';
/** A folder of the add-on: what BrowseState is on Android. */
const newFolder = (url, title, selected = '') => ({ url, title, selected, items: [], next: null, loading: false, more: false, loaded: false, error: '', scroll: 0 });

const browse = {
  roots: { replay: null, explore: null },
  stacks: { replay: [], explore: [] },

  async setUp() {
    const menu = await api('menu?id=' + prefs.get('country').replace('_live', '_replay')).catch(() => null);
    this.roots.replay = menu ? newFolder(menu.url, 'Replay') : null;
    this.roots.explore = newFolder(ROOT_URL, 'Explorer');
    for (const tab of ['replay', 'explore']) this.stacks[tab] = this.roots[tab] ? [this.roots[tab]] : [];
    if (this.roots.replay) this.load('replay', this.roots.replay);
  },
  /** The folder shown in a tab; none in the tabs without folders. */
  top(tab) { const s = this.stacks[tab] || []; return s[s.length - 1]; },
  visible(tab, f) { return state.tab === tab && this.top(tab) === f; },
  redraw(tab, f) { if (this.visible(tab, f) || (state.tab === 'home' && f === this.roots.replay)) render(); },
  keepScroll(tab) { const f = this.top(tab); if (f && state.tab === tab) f.scroll = $('#view').scrollTop; },
  push(tab, f) { this.keepScroll(tab); this.stacks[tab].push(f); if (state.tab === tab) render(1); },
  /** False at the tab's first page. */
  pop(tab) { if (!this.stacks[tab] || this.stacks[tab].length < 2) return false; this.stacks[tab].pop(); if (state.tab === tab) render(-1); return true; },

  /** Loads a folder, or adds its next page. */
  async load(tab, f, more = false) {
    if (more ? !f.next || f.more : f.loading) return;
    const url = more ? f.next.url : f.url;
    if (more) f.more = true; else { f.loading = true; f.error = ''; }
    if (!more) this.redraw(tab, f);
    const r = await invoke(url, more ? '' : f.selected);
    showNotifications(r.notifications);
    f.loading = f.more = false; f.loaded = true;
    const isTop = this.top(tab) === f;
    const items = (r.items || []).filter((i) => i.kind !== 'next_page');
    const next = (r.items || []).find((i) => i.kind === 'next_page') || null;
    if (r.kind === 'directory') {
      const before = f.items.length;
      f.items = more ? [...f.items, ...items] : items;
      f.next = next;
      if (!more && r.category) f.title = r.category;
      if (!f.items.length && !next) f.error = NOTHING;
      if (more && this.visible(tab, f)) { this.append(tab, f, before); return; }
      this.redraw(tab, f);
      this.builtins(r.builtins, tab, f);
    } else if (r.kind === 'resolved' && r.stream) {
      if (isTop) this.pop(tab);
      playback.playVod({ stream: r.stream, title: f.title });
    } else if (r.kind === 'empty') {
      if (more) { f.next = null; return; }
      const message = lastMessage(r);
      // e.g. a search cancelled: just go back
      if (!message && isTop && !f.items.length && this.pop(tab)) return;
      f.error = message || NOTHING;
      this.redraw(tab, f);
    } else if (r.kind === 'error') {
      if (more) { f.next = null; toast('Erreur', r.error, true); return; }
      f.error = r.error || 'Erreur inconnue.';
      this.redraw(tab, f);
    } else if (!this.builtins(r.builtins, tab, f) && !more && isTop) this.pop(tab);
  },

  openItem(tab, it, parent) {
    if (it.kind === 'playable') {
      const art = it.art || {};
      const show = it.info && it.info.tvshowtitle;
      const title = itemTitle(it);
      playback.playVod({ url: it.url, title, subtitle: show && show !== title ? show : parent && parent.title !== title ? parent.title : '', image: art.landscape || art.fanart || art.thumb || art.poster || '', selected: itemSelected(it) });
    } else if (it.kind === 'action') this.action(it.url, itemSelected(it), tab, parent);
    else this.openFolder(tab, newFolder(it.url, itemTitle(it), itemSelected(it)));
  },
  openFolder(tab, f) { this.push(tab, f); this.load(tab, f); },

  /** A script entry of the add-on (favourites, order of the menus…). */
  async action(url, selected = '', tab = state.tab, current = null) {
    const r = await whileBusy('Un instant…', () => invoke(url, selected));
    showNotifications(r.notifications);
    const place = this.stacks[tab] ? tab : 'explore';
    if (r.kind === 'resolved' && r.stream) playback.playVod({ stream: r.stream, title: r.stream.label });
    else if (r.kind === 'directory' && r.items.length) {
      const f = newFolder(url, r.category || 'Résultats');
      Object.assign(f, { items: r.items.filter((i) => i.kind !== 'next_page'), next: r.items.find((i) => i.kind === 'next_page') || null, loaded: true });
      if (state.tab !== place) selectTab(place);
      this.push(place, f);
    } else if (r.kind === 'error') toast('Erreur', r.error, true);
    this.builtins(r.builtins, place, current);
  },

  /** Right click: the add-on's own menu (favourites, hide, move…). */
  async menu(tab, it, f) {
    const extra = it.context || [];
    const first = it.kind === 'playable' ? 'Lire' : it.kind === 'action' ? null : 'Ouvrir';
    const options = [...(first ? [first] : []), ...extra.map((x) => x.label)];
    if (!options.length) return;
    const i = await choose(itemTitle(it), options);
    if (i < 0) return;
    if (first && i === 0) this.openItem(tab, it, f);
    else this.builtins([extra[i - (first ? 1 : 0)].action], tab, f, itemSelected(it));
  },

  /** Kodi commands the add-on asked for. True when one was handled. [selected]: the item they are about. */
  builtins(list, tab, f, selected = '') {
    let handled = false;
    for (const command of list || []) {
      const m = /^\s*([^(]+?)\s*(?:\(([\s\S]*)\))?\s*$/.exec(command);
      if (!m) continue;
      const argument = m[2] || '';
      const first = argument.split(',')[0].trim();
      let known = true;
      switch (m[1].toLowerCase()) {
        case 'container.refresh': if (f) this.load(tab, f); break;
        case 'container.update': case 'activatewindow': {
          const url = argument.split(',').map((x) => x.trim()).find((x) => x.startsWith('plugin://'));
          if (url) { if (/replace/i.test(argument) && this.top(tab) === f) this.pop(tab); this.openFolder(tab, newFolder(url, f ? f.title : '')); }
          break;
        }
        case 'action': if (/^back/i.test(first)) this.pop(tab); break;
        case 'playmedia': playback.playVod({ url: first, title: f ? f.title : '' }); break;
        case 'runplugin': case 'runaddon': this.action(first, selected, tab, f); break;
        case 'addon.opensettings': selectTab('settings'); break;
        default: known = false;
      }
      handled = handled || known;
    }
    return handled;
  },

  // ----------------------------------------------------------------- view
  view(tab) {
    const f = this.top(tab);
    if (!f) return notice('Pas de replay pour ce pays', 'Le pays se choisit dans Paramètres › Chaînes.');
    if (!f.loaded && !f.loading) setTimeout(() => this.load(tab, f));
    const stack = this.stacks[tab];
    const head = el('div', { class: 'crumbs' },
      stack.length > 1 ? el('button', { class: 'round', title: 'Retour (Échap)', onclick: () => this.pop(tab) }, '←') : null,
      el('div', {}, stack.length > 1 ? el('div', { class: 'small path' }, stack.slice(0, -1).map((x) => x.title).join('  ›  ')) : null, el('h1', {}, f.title)),
      el('span', { class: 'grow' }), f.items.length ? el('button', { class: 'round', title: 'Recharger', onclick: () => this.load(tab, f) }, '↻') : null);
    let body;
    if (!f.items.length && f.error) {
      body = notice('Oups', f.error, el('button', { class: 'primary', onclick: () => this.load(tab, f) }, 'Réessayer'),
        stack.length > 1 ? el('button', { onclick: () => this.pop(tab) }, 'Retour') : null, el('button', { onclick: showJournal }, 'Journal pour l\'aide'));
    } else if (!f.items.length) body = loadingBox('Chargement…');
    else {
      const logos = f.items.filter((it) => this.isLogo(it)).length * 2 >= f.items.length;
      body = [el('div', { class: 'items' + (logos ? ' logos' : '') }, f.items.map((it) => this.card(tab, it, f))), f.next ? el('div', { class: 'more muted' }, el('div', { class: 'spinner' }), 'Plus de contenus…') : null];
    }
    return el('div', { class: 'browse' }, head, body);
  },
  append(tab, f, before) {
    $('.items', $('#view')).append(...f.items.slice(before).map((it) => this.card(tab, it, f)));
    const more = $('.more', $('#view'));
    if (more && !f.next) more.remove();
    this.nearEnd();
  },
  isLogo(it) { const a = it.art || {}; return /resource\.images\.catchuptvandmore/.test(a.thumb || a.landscape || a.icon || ''); },
  card(tab, it, f) {
    const art = it.art || {};
    const info = it.info || {};
    const image = art.thumb || art.landscape || art.poster || art.icon || art.fanart || '';
    const title = itemTitle(it);
    const entry = resume.of(it.url);
    const date = info.aired || info.premiered || info.date || '';
    const day = /^\d{4}-\d\d-\d\d/.test(date) ? date.slice(0, 10).split('-').reverse().join('/') : date.slice(0, 10);
    const episode = [info.season > 0 ? `S${info.season}` : '', info.episode > 0 ? `E${info.episode}` : ''].join(' ').trim();
    const length = info.duration > 0 ? (info.duration >= 60 ? `${Math.round(info.duration / 60)} min` : `${info.duration} s`) : '';
    const sub = dots(info.tvshowtitle !== title && info.tvshowtitle, episode, day, length);
    const plot = info.plot && info.plot !== it.label && info.plot !== title ? info.plot : '';
    const card = clickable('div', { class: 'item', title: plot ? `${title}\n\n${plot}` : title, onclick: () => this.openItem(tab, it, f) },
      el('div', { class: 'picture' + (this.isLogo(it) ? ' logo-art' : ''), style: image ? cssUrl(image) : '' }, image ? null : el('span', {}, title), it.kind === 'playable' ? el('span', { class: 'play' }, '▶') : null),
      entry ? bar(entry.position / entry.duration) : null,
      el('div', { class: 'title two' }, title), sub ? el('div', { class: 'small muted one' }, sub) : null, plot ? el('div', { class: 'small muted two' }, plot) : null);
    return menuOn(card, () => this.menu(tab, it, f));
  },
  /** The next page is fetched when the bottom gets near. */
  nearEnd() {
    const f = this.stacks[state.tab] && this.top(state.tab);
    const v = $('#view');
    if (f && f.next && !f.more && f.items.length && v.scrollHeight - v.scrollTop - v.clientHeight < 900) this.load(state.tab, f, true);
  },
};
