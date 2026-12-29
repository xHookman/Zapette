/*
 * The player screen: live channels and replay, full window or in the corner
 * (LivePlayback.kt, LivePlayerScreen.kt and VodPlayerScreen.kt on Android).
 */
const playback = {
  mode: null,              // 'live' | 'vod' | null
  channel: null,           // live: channel shown
  vod: null,               // replay: {url, title, subtitle, image, selected}
  stream: null,
  mini: false,
  error: '',
  run: 0,                  // changes with each channel or programme: late answers are ignored
  retried: false,
  rechecked: false,
  behind: false,           // live: the user went back in time or paused
  startAt: null,           // live: {epoch, title} programme to start from
  settling: null,

  get open() { return this.mode !== null; },
  get full() { return this.mode !== null && !this.mini; },

  // ----------------------------------------------------------------- live
  /** Full window on [channel]; at once when it is the one already playing. */
  watch(channel, startAt = null) {
    if (this.mode === 'live' && this.channel.id === channel.id && !this.error && this.stream) {
      this.expand();
      if (startAt) this.goBackTo(startAt.epoch, startAt.title);
      return;
    }
    this.tune(channel, { startAt });
  },

  tune(channel, { settle = false, isRetry = false, startAt = null } = {}) {
    this.saveResume();
    const run = ++this.run;
    clearTimeout(this.settling);
    Object.assign(this, { mode: 'live', channel, vod: null, stream: null, retried: isRetry, rechecked: false, behind: false, startAt });
    this.setMini(false);
    this.fail('');
    this.status('');
    zapEffect.start(channel);
    ZPlayer.stop();
    playerUi.opened();
    if (prefs.get('bannerOnZap') || !settle) playerUi.wake(); else playerUi.sleep();
    // CH+ pressed several times: only the channel the user stops on is loaded
    this.settling = setTimeout(async () => {
      live.remember(channel);
      this.status('Recherche du flux…');
      const r = await invoke(channel.url, channelSelected(channel));
      if (run !== this.run) return;
      if (r.kind === 'resolved' && r.stream) this.play(r.stream, run);
      else this.fail(r.error || lastMessage(r) || `${channel.label} est indisponible pour le moment.`);
    }, settle ? 450 : 0);
  },

  zap(step) {
    if (this.mode !== 'live' || !live.channels.length) return;
    const list = live.channels;
    const i = Math.max(0, list.findIndex((c) => c.id === this.channel.id));
    this.tune(list[(i + step + list.length) % list.length], { settle: true });
  },
  previous() {
    const c = live.channel(prefs.get('previousChannel'));
    if (c) this.tune(c);
  },

  // --------------------------------------------------------------- replay
  async playVod(vod) {
    this.saveResume();
    const run = ++this.run;
    clearTimeout(this.settling);
    zapEffect.endNow();
    Object.assign(this, { mode: 'vod', channel: null, vod, stream: null, retried: false, rechecked: false, behind: false, startAt: null });
    this.setMini(false);
    this.fail('');
    ZPlayer.stop();
    playerUi.opened();
    playerUi.wake();
    let stream = vod.stream;
    if (!stream) {
      this.status('Recherche du flux…');
      const r = await invoke(vod.url, vod.selected || '');
      if (run !== this.run) return;
      showNotifications(r.notifications);
      if (r.kind !== 'resolved' || !r.stream) { this.fail(r.error || lastMessage(r) || 'Lecture impossible.'); return; }
      stream = r.stream;
      const art = stream.art || {};
      vod.title = vod.title || stream.label;
      vod.image = vod.image || art.fanart || art.thumb || '';
      playerUi.opened();
    }
    const entry = vod.url && resume.of(vod.url);
    if (entry) toast(`Reprise à ${Fmt.clock(entry.position)}`, 'Pour recommencer : la touche Début, ou la barre de lecture.');
    this.play(stream, run, entry ? entry.position : null);
  },

  saveResume() {
    if (this.mode !== 'vod' || !this.vod.url || !this.stream || ZPlayer.isLive()) return;
    const v = $('#video');
    if (!Number.isFinite(v.duration) || v.duration <= 0 || v.readyState === 0) return;
    const { url, title, subtitle, image, selected } = this.vod;
    resume.save({ url, label: title, subtitle: subtitle || '', image: image || '', selected: selected || '', position: v.currentTime, duration: v.duration, updatedAt: Date.now() });
  },

  /** Once the picture is there (before, the player still moves to the live point): the asked programme. */
  applyStartAt() {
    if (this.mode !== 'live' || !this.startAt || !this.stream) return;
    const s = this.startAt;
    this.startAt = null;
    this.goBackTo(s.epoch, s.title);
  },

  // --------------------------------------------------------------- common
  async play(stream, run, startAt = null) {
    this.stream = stream;
    this.status('Chargement…');
    log(`flux ${stream.manifest} ${stream.url}${stream.drm ? ' drm' : ''} en-têtes=${Object.keys(stream.headers || {}).join(',')}`);
    const failed = (err) => { if (run === this.run) this.playerError(err, run); };
    try {
      const ok = await ZPlayer.play(stream, { startAt, subtitlesOn: subtitles.on, onError: failed });
      if (!ok || run !== this.run) return;
      playerUi.update();
    } catch (err) { failed(err); }
  },

  async playerError(err, run) {
    const code = ZPlayer.errorCode(err, this.stream.url);
    log(`erreur ${code}${err && err.message ? ' ' + String(err.message).slice(0, 200) : ''}`);
    // The format announced by the add-on may be wrong: look at what the address returns
    if (err && err.category === 4 && !this.rechecked) {
      this.rechecked = true;
      const seen = await api('sniff', { url: this.stream.url, headers: this.stream.headers }).catch(() => ({}));
      if (run !== this.run) return;
      if (seen.manifest && seen.manifest !== this.stream.manifest) { this.play({ ...this.stream, manifest: seen.manifest }, run); return; }
      log(`réponse du flux : HTTP ${seen.code} ${seen.body || ''}`);
    }
    // A live stream may drop for a moment: one silent retry (new address and tokens)
    if (this.mode === 'live' && err && err.category === 1 && !this.retried) { this.tune(this.channel, { isRetry: true }); return; }
    this.fail(`${ZPlayer.message(err)}  [${code}]`);
  },

  retry() {
    if (this.mode === 'live') this.tune(this.channel);
    else if (this.vod) this.playVod(this.vod);
  },

  fail(message) {
    this.error = message;
    $('#p-error').hidden = !message;
    $('#p-error-text').textContent = message;
    if (message) { this.status(''); zapEffect.endNow(); playerUi.wake(); }
  },
  status(text) { $('#p-status').hidden = !text; $('#p-status-text').textContent = text; },

  // ----------------------------------------------- full window, corner, end
  setMini(on) { this.mini = on; $('#player').classList.toggle('mini', on); playerUi.closePanels(); },
  expand() { this.setMini(false); playerUi.wake(); },

  /** Back: a live channel that plays goes on in the corner, the rest stops. */
  leave() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (this.mode === 'live' && prefs.get('miniOnBack') && !this.error) this.setMini(true);
    else this.stop();
    screenChanged();
  },
  stop() {
    this.saveResume();
    this.run++;
    clearTimeout(this.settling);
    zapEffect.endNow();
    ZPlayer.stop();
    Object.assign(this, { mode: null, channel: null, vod: null, stream: null });
    this.setMini(false);
    this.fail('');
    this.status('');
    $('#player').hidden = true;
    document.title = 'Zapette';
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    screenChanged();
  },

  // ----------------------------------------------------------- time-shift
  canShift() { const r = ZPlayer.range(); return ZPlayer.isLive() && r.end - r.start > 60; },
  /** Seconds behind the live point. */
  delay() { return this.behind ? Math.max(0, ZPlayer.range().end - $('#video').currentTime) : 0; },

  seekBy(sec) {
    if (!this.stream || this.error) return;
    const v = $('#video');
    if (!ZPlayer.isLive()) {
      const { end } = ZPlayer.range();
      if (!end) return;
      v.currentTime = Math.min(Math.max(0, v.currentTime + sec), end);
    } else {
      if (!this.canShift()) { toast('Pas de retour en arrière', 'Cette chaîne ne permet pas de revenir dans le temps.'); return; }
      const { start, end } = ZPlayer.range();
      const target = v.currentTime + sec;
      if (sec > 0 && target >= end - 8) this.backToLive();
      else { v.currentTime = Math.max(start + 3, target); this.behind = true; }
    }
    playerUi.flash(`${sec > 0 ? '+' : '−'}${Math.abs(sec)} s`);
    playerUi.wake();
  },
  /** From the time bar. */
  seekTo(time) {
    if (!this.stream) return;
    if (ZPlayer.isLive() && time >= ZPlayer.range().end - 12) { this.backToLive(); return; }
    this.behind = ZPlayer.isLive();
    $('#video').currentTime = time;
  },
  backToLive() { this.behind = false; ZPlayer.goToLive(); $('#video').play().catch(() => {}); playerUi.update(); },

  goBackTo(epoch, title) {
    if (!this.canShift()) { toast(title, 'Cette chaîne ne permet pas de revenir en arrière : lecture en direct.'); return; }
    const { start, end } = ZPlayer.range();
    const wanted = nowSec() - epoch;
    if (wanted > end - start) toast(title, 'Le début n\'est plus disponible : lecture au plus tôt possible.');
    this.behind = true;
    const v = $('#video');
    v.currentTime = Math.max(start + 5, end - wanted);
    v.play().catch(() => {});
    playerUi.update();
  },

  togglePause() {
    const v = $('#video');
    if (!this.stream || this.error) return;
    if (v.paused) {
      if (ZPlayer.isLive() && !this.canShift()) this.backToLive(); else v.play().catch(() => {});
    } else {
      v.pause();
      if (ZPlayer.isLive()) this.behind = true;
    }
    playerUi.wake();
  },
};

const lastMessage = (r) => { const n = (r.notifications || []).filter((x) => x.message && x.message.trim()).pop(); return n ? n.message : ''; };

// -------------------------------------------------------------- subtitles
/** On/off, shared with the add-on's "active_subtitle" setting as on Android. */
const subtitles = {
  on: false,
  async load() { this.on = (await api('setting?id=active_subtitle').catch(() => ({ value: '' }))).value === 'true'; },
  save(on) { this.on = on; api('setting', { id: 'active_subtitle', value: on ? 'true' : 'false' }).catch(() => {}); playerUi.update(); },
  toggle() {
    this.save(!this.on);
    const found = ZPlayer.showSubtitles(this.on);
    toast(this.on ? 'Sous-titres activés' : 'Sous-titres désactivés', this.on && playback.stream && !found ? 'Ce programme n\'en propose pas pour le moment.' : '');
  },
  async menu() {
    const tracks = ZPlayer.tracks();
    const labels = [`Sous-titres : ${this.on ? 'activés  ·  désactiver' : 'désactivés  ·  activer'}`,
      ...tracks.map((t) => `${t.kind === 'audio' ? 'Audio' : 'Sous-titres'} · ${t.label}${t.active && (t.kind === 'audio' || this.on) ? '  ✓' : ''}`)];
    const i = await choose('Audio et sous-titres', labels);
    if (i === 0) this.toggle();
    else if (i > 0) { const t = tracks[i - 1]; t.select(); if (t.kind === 'text' && !this.on) this.save(true); }
  },
};

// ------------------------------------------------- controls over the picture
const playerUi = {
  idle: null, flashTimer: null, typed: '', typing: null, dragging: false,

  /** A channel or a programme takes the player: titles and buttons. */
  opened() {
    $('#player').hidden = false;
    const { channel: c, vod } = playback;
    const isChannel = playback.mode === 'live';
    $('#p-logo').hidden = !(c && c.logo);
    if (c && c.logo) $('#p-logo').src = c.logo;
    for (const id of ['p-prev', 'p-next', 'p-list', 'p-info']) $('#' + id).hidden = !isChannel;
    if (vod) { $('#p-title').textContent = vod.title || ''; $('#p-sub').textContent = vod.subtitle || ''; $('#p-upcoming').textContent = ''; }
    this.closePanels();
    this.update();
  },

  /** Everything that moves with time. Called twice a second and after each action. */
  update() {
    if (!playback.open) return;
    const v = $('#video');
    const c = playback.channel;
    const isLive = playback.mode === 'live' || ZPlayer.isLive();
    const delay = isLive ? playback.delay() : 0;
    if (c) {
      const at = nowSec() - delay;
      const p = live.nowPlaying(c, at);
      const next = live.nextUp(c, at);
      $('#p-title').textContent = p ? p.title : c.label;
      $('#p-sub').textContent = dots(`${c.number}  ${c.label}`, p && p.subtitle, p && Fmt.category(p.category), p && Fmt.range(p.start, p.stop), p && Fmt.remaining(p.stop, at));
      $('#p-upcoming').textContent = next ? `À suivre  ${Fmt.time(next.start)}  ${next.title}` : '';
      $('#p-restart').hidden = !(p && playback.stream && playback.canShift());
      document.title = `${c.label} – Zapette`;
      $('#mini-label').textContent = `${c.number}  ${c.label}`;
    } else {
      $('#p-restart').hidden = isLive || !playback.stream;
      document.title = `${playback.vod.title} – Zapette`;
      $('#mini-label').textContent = playback.vod.title;
    }
    $('#p-play').textContent = v.paused ? '▶' : '❚❚';
    $('#p-play').title = v.paused ? 'Lecture (Espace)' : 'Pause (Espace)';
    $('#p-subs').classList.toggle('on', subtitles.on);

    const { start, end } = playback.stream ? ZPlayer.range() : { start: 0, end: 0 };
    const seekable = playback.stream && !playback.error && (isLive ? end - start > 60 : end > 0);
    $('#p-seek').hidden = !seekable;
    if (seekable && !this.dragging) {
      const bar = $('#p-seek');
      bar.min = start; bar.max = end;
      bar.value = isLive && !playback.behind ? end : v.currentTime;
      bar.style.setProperty('--done', `${end > start ? ((bar.value - start) / (end - start)) * 100 : 0}%`);
    }
    $('#p-direct').hidden = !isLive;
    $('#p-direct').classList.toggle('late', playback.behind);
    $('#p-direct').textContent = !playback.behind ? '● Direct' : (v.paused ? 'En pause' : 'Différé') + (delay > 1 ? ` −${Fmt.clock(delay)}` : '') + '  · revenir au direct';
    $('#p-time').textContent = seekable && !isLive ? `${Fmt.clock(v.currentTime)} / ${Fmt.clock(end)}` : '';
    $('#p-mute').textContent = v.muted || v.volume === 0 ? '🔇' : '🔊';
  },

  wake() {
    $('#player').classList.remove('idle');
    clearTimeout(this.idle);
    this.idle = setTimeout(() => { if (this.canHide()) this.sleep(); else this.wake(); }, 3500);
  },
  canHide() { return !$('#video').paused && !playback.error && !this.panel && !this.dragging && !dialogs.open; },
  sleep() { clearTimeout(this.idle); $('#player').classList.add('idle'); },

  flash(text) {
    $('#p-flash').textContent = text;
    $('#p-flash').hidden = false;
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => { $('#p-flash').hidden = true; }, 900);
  },

  // --------------------------------------------------------------- panels
  panel: '',
  closePanels() { this.panel = ''; $('#p-channels').hidden = true; $('#p-sheet').hidden = true; },
  toggle(name) {
    const was = this.panel;
    this.closePanels();
    if (was === name || playback.mode !== 'live') { this.wake(); return; }
    this.panel = name;
    if (name === 'channels') this.drawChannels(); else this.drawSheet();
    this.wake();
  },
  drawChannels() {
    const box = $('#p-channels');
    box.replaceChildren(el('h2', {}, 'Chaînes'), el('div', { class: 'list' }, live.channels.map((c) => {
      const p = live.nowPlaying(c);
      return clickable('div', { class: 'line' + (c.id === playback.channel.id ? ' on' : ''), onclick: () => { this.closePanels(); playback.watch(c); } },
        el('span', { class: 'num' }, c.number || ''), logoOf(c), el('div', { class: 'grow' }, el('div', { class: 'one' }, p ? p.title : c.label),
          el('div', { class: 'one small muted' }, c.label), p ? bar(progress(p)) : null));
    })));
    box.hidden = false;
    const on = $('.line.on', box);
    if (on) { on.scrollIntoView({ block: 'center' }); on.focus({ preventScroll: true }); }
  },
  drawSheet() {
    const c = playback.channel;
    const at = nowSec() - playback.delay();
    const p = live.nowPlaying(c, at);
    const next = live.programmes(c).filter((x) => x.start >= (p ? p.stop : at)).slice(0, 5);
    $('#p-sheet').replaceChildren(el('div', { class: 'sheet' },
      p && (p.icon || c.fanart) ? el('div', { class: 'picture', style: cssUrl(p.icon || c.fanart) }) : null,
      el('h2', {}, p ? p.title : c.label),
      p ? el('div', { class: 'small muted' }, dots(Fmt.category(p.category), p.episode, p.rating, Fmt.range(p.start, p.stop))) : null,
      el('p', { class: 'muted' }, p ? p.desc || 'Pas de résumé.' : 'Programme non communiqué'),
      next.length ? el('div', { class: 'section' }, 'Ensuite') : null,
      next.map((x) => el('div', { class: 'after' }, el('b', {}, Fmt.time(x.start)), el('span', { class: 'muted' }, x.title))),
    ));
    $('#p-sheet').hidden = false;
  },

  // ------------------------------------------------- channel number typed
  digit(d) {
    this.typed = (this.typed + d).slice(-3);
    const match = live.byNumber(Number(this.typed));
    $('#p-number').textContent = this.typed + (match ? `  ${match.label}` : '');
    $('#p-number').hidden = false;
    clearTimeout(this.typing);
    this.typing = setTimeout(() => {
      const n = Number(this.typed);
      this.typed = '';
      $('#p-number').hidden = true;
      if (n === 0) { playback.previous(); return; }
      const c = live.byNumber(n);
      if (c) playback.watch(c); else toast(`Aucune chaîne n°${n}`);
    }, 1500);
  },

  setVolume(value, muted = false) {
    const v = $('#video');
    v.volume = Math.min(1, Math.max(0, value));
    v.muted = muted;
    $('#p-volume').value = muted ? 0 : v.volume;
    $('#p-volume').style.setProperty('--done', `${muted ? 0 : v.volume * 100}%`);
    clearTimeout(this.volumeSave);
    this.volumeSave = setTimeout(() => { prefs.set('volume', v.volume); prefs.set('muted', v.muted); }, 500);
    this.update();
  },
  fullscreen() {
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {});
  },

  restart() {
    if (playback.mode === 'live') {
      const p = live.nowPlaying(playback.channel, nowSec() - playback.delay());
      if (p) playback.goBackTo(p.start, p.title);
    } else playback.seekTo(0);
  },

  /** Escape: closes what is open, then leaves. */
  back() {
    if (this.panel) this.closePanels();
    else if (document.fullscreenElement) document.exitFullscreen();
    else playback.leave();
  },

  // ------------------------------------------------------------- keyboard
  /** True when the key was for the player (full window only). */
  key(e) {
    const v = $('#video');
    const digit = /^(?:Digit|Numpad)([0-9])$/.exec(e.code);   // e.code: figures without Shift on French keyboards
    const isChannel = playback.mode === 'live';
    if (e.key === 'Escape' || e.key === 'Backspace') this.back();
    else if (this.panel === 'channels' && /^(Arrow(Up|Down)|Enter)$/.test(e.key)) {
      if (e.key === 'Enter') return false;
      const line = document.activeElement && document.activeElement.closest('#p-channels .line');
      const to = line && (e.key === 'ArrowUp' ? line.previousElementSibling : line.nextElementSibling);
      if (to) to.focus();
    } else if (digit && isChannel) this.digit(digit[1]);
    else if (e.key === 'PageUp' || (isChannel && e.key === 'ArrowUp')) playback.zap(-1);
    else if (e.key === 'PageDown' || (isChannel && e.key === 'ArrowDown')) playback.zap(1);
    else if (e.key === 'ArrowLeft') playback.seekBy(e.repeat ? -30 : -10);
    else if (e.key === 'ArrowRight') playback.seekBy(e.repeat ? 30 : 10);
    else if (e.key === 'ArrowUp' || e.key === '+') { this.setVolume(v.volume + 0.05); this.flash(`Volume ${Math.round(v.volume * 100)} %`); }
    else if (e.key === 'ArrowDown' || e.key === '-') { this.setVolume(v.volume - 0.05); this.flash(`Volume ${Math.round(v.volume * 100)} %`); }
    else if (e.key === 'Home') this.restart();
    else if (e.key === 'End') { if (ZPlayer.isLive()) playback.backToLive(); }
    else if (e.key === ' ') playback.togglePause();
    else {
      switch (e.key.toLowerCase()) {
        case 'f': this.fullscreen(); break;
        case 'm': this.setVolume(v.volume, !v.muted); break;
        case 's': subtitles.toggle(); break;
        case 'a': subtitles.menu(); break;
        case 'l': this.toggle('channels'); break;
        case 'i': this.toggle('sheet'); break;
        case 'd': if (ZPlayer.isLive()) playback.backToLive(); break;
        default: return false;
      }
    }
    return true;
  },

  wire() {
    const v = $('#video');
    const on = (id, f) => $('#' + id).addEventListener('click', (e) => { e.stopPropagation(); f(); this.wake(); e.currentTarget.blur(); });
    on('p-back', () => playback.leave());
    on('p-close', () => playback.stop());
    on('p-play', () => playback.togglePause());
    on('p-rewind', () => playback.seekBy(-10));
    on('p-forward', () => playback.seekBy(10));
    on('p-direct', () => { if (playback.behind) playback.backToLive(); });
    on('p-restart', () => this.restart());
    on('p-prev', () => playback.zap(-1));
    on('p-next', () => playback.zap(1));
    on('p-list', () => this.toggle('channels'));
    on('p-info', () => this.toggle('sheet'));
    on('p-subs', () => subtitles.menu());
    on('p-mute', () => this.setVolume(v.volume || 0.5, !v.muted));
    on('p-full', () => this.fullscreen());
    on('p-retry', () => playback.retry());
    on('p-journal', () => showJournal());
    on('mini-close', () => playback.stop());
    $('#p-volume').addEventListener('input', (e) => this.setVolume(Number(e.target.value)));
    const seek = $('#p-seek');
    seek.addEventListener('input', () => {
      this.dragging = true;
      const { start, end } = ZPlayer.range();
      seek.style.setProperty('--done', `${((seek.value - start) / (end - start)) * 100}%`);
      this.flash(ZPlayer.isLive() ? `−${Fmt.clock(end - seek.value)}` : Fmt.clock(seek.value));
    });
    seek.addEventListener('change', () => { this.dragging = false; playback.seekTo(Number(seek.value)); seek.blur(); });

    const box = $('#player');
    box.addEventListener('mousemove', () => { if (!playback.mini) this.wake(); });
    // Click on the picture: pause, or back to full window from the corner. Double click: full screen
    let single = null;
    $('#video-box').addEventListener('click', () => {
      if (playback.mini) { playback.expand(); return; }
      if (this.panel) { this.closePanels(); return; }
      clearTimeout(single);
      single = setTimeout(() => playback.togglePause(), 250);
    });
    $('#video-box').addEventListener('dblclick', () => { clearTimeout(single); if (!playback.mini) this.fullscreen(); });
    $('#video-box').addEventListener('wheel', (e) => { if (!playback.mini) { this.setVolume(v.volume - Math.sign(e.deltaY) * 0.05); this.flash(`Volume ${Math.round(v.volume * 100)} %`); } }, { passive: true });

    v.addEventListener('waiting', () => { if (playback.stream && !playback.error) playback.status('Chargement…'); });
    v.addEventListener('playing', () => { playback.status(''); zapEffect.end(); playback.applyStartAt(); this.wake(); this.update(); });
    v.addEventListener('pause', () => this.update());
    v.addEventListener('ended', () => { if (playback.mode === 'vod') { if (playback.vod.url) resume.remove(playback.vod.url); playback.stream = null; playback.stop(); } });

    v.volume = prefs.get('volume'); v.muted = prefs.get('muted');
    $('#p-volume').value = v.muted ? 0 : v.volume;
    $('#p-volume').style.setProperty('--done', `${v.muted ? 0 : v.volume * 100}%`);
    let ticks = 0;
    setInterval(() => { this.update(); if (++ticks % 30 === 0) playback.saveResume(); }, 500);
    window.addEventListener('beforeunload', () => {
      playback.saveResume();
      navigator.sendBeacon('/api/prefs', JSON.stringify({ resume: prefs.get('resume') }));
    });
    // Media keys of the keyboard
    const media = { play: () => playback.togglePause(), pause: () => playback.togglePause(), stop: () => playback.stop(), previoustrack: () => playback.zap(-1), nexttrack: () => playback.zap(1) };
    for (const [k, f] of Object.entries(media)) { try { navigator.mediaSession.setActionHandler(k, f); } catch (e) { /* not known */ } }
  },
};
