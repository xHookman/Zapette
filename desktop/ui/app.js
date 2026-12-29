/* Zapette for Windows: the interface. Talks to the local server (desktop/backend). */
const TABS = ['home', 'guide', 'replay', 'explore', 'settings'];
const ROOT_URL = 'plugin://plugin.video.catchuptvandmore/';
const store = {
  get: (k, d) => { try { const v = localStorage.getItem('z.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set: (k, v) => { try { localStorage.setItem('z.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
};
const state = {
  tab: 'home', country: store.get('country', 'fr_live'), countries: [], channels: [], guide: {},
  guideFor: '', guideChannel: null, browse: { replay: [], explore: [] }, playing: null,
};

// ------------------------------------------------------------------ helpers
const $ = (s) => document.querySelector(s);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v;
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) e.append(kid.nodeType ? kid : String(kid));
  return e;
}
async function api(path, body) {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await r.json();
  if (!r.ok || (data && data.error && !data.kind)) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
const log = (text, source = 'lecteur') => api('/api/journal', { source, text }).catch(() => {});
const hm = (sec) => new Date(sec * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const now = () => Date.now() / 1000;
function onAir(channel) {
  const list = state.guide[channel.xmltv_id] || [];
  const t = now();
  const i = list.findIndex((p) => p.start <= t && t < p.stop);
  return i < 0 ? {} : { cur: list[i], next: list[i + 1] };
}
function notice(text, retry) {
  return el('div', { class: 'notice' }, el('div', {}, text), retry ? el('div', { class: 'row', style: 'justify-content:center' }, el('button', { onclick: retry }, 'Réessayer')) : null);
}

// ------------------------------------------------------------------- start
async function waitReady() {
  for (;;) {
    try {
      const s = await api('/api/status');
      if (s.ready) return s;
      if (s.error) throw new Error(s.error);
    } catch (e) {
      if (!/se prépare|fetch/i.test(e.message)) throw e;
    }
    $('#view').replaceChildren(notice('Préparation de l\'extension (premier lancement : téléchargement)…'));
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function loadChannels() {
  state.countries = await api('/api/countries');
  state.channels = await api('/api/channels?country=' + encodeURIComponent(state.country));
  loadGuide();
}

async function loadGuide() {
  const key = state.country + ':' + new Date().toDateString();
  if (state.guideFor === key) return;
  try {
    state.guide = await api(`/api/epg?country=${encodeURIComponent(state.country)}&day=0&source=${encodeURIComponent(store.get('guideSource', 'auto'))}`);
    state.guideFor = key;
    if (state.tab === 'home' || state.tab === 'guide') render(false);
  } catch (e) {
    log('guide: ' + e.message, 'app');
  }
}

// ------------------------------------------------------------------- views
function render(animate = true, from = 0) {
  const view = $('#view');
  const content = { home: viewHome, guide: viewGuide, replay: () => viewBrowse('replay'), explore: () => viewBrowse('explore'), settings: viewSettings }[state.tab]();
  view.replaceChildren(content);
  // Guide: the schedule opens on what is on now (only the schedule scrolls)
  const current = view.querySelector('.prog.now');
  const sched = view.querySelector('.sched');
  if (current && sched) sched.scrollTop = Math.max(0, current.offsetTop - 140);
  if (animate) {
    view.style.setProperty('--from', `${from * 24}px`);
    view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter');
  }
}

function selectTab(tab) {
  if (tab === state.tab) return;
  const from = Math.sign(TABS.indexOf(tab) - TABS.indexOf(state.tab));
  state.tab = tab;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  render(true, from);
  if ((tab === 'replay' || tab === 'explore') && !state.browse[tab].length) openRoot(tab);
}

function countryBar() {
  // A list, not one button per country: there are more than thirty
  return el('div', { class: 'countries' }, el('label', { class: 'muted' }, 'Pays '), el('select', {
    onchange: async (e) => {
      state.country = e.target.value; store.set('country', state.country); state.guideFor = ''; state.guideChannel = null;
      state.browse.replay = [];
      $('#view').replaceChildren(notice('Chargement des chaînes…'));
      try { await loadChannels(); render(false); } catch (err) { $('#view').replaceChildren(notice(err.message, () => location.reload())); }
    },
  }, state.countries.map((c) => el('option', { value: c.id, selected: c.id === state.country }, c.label))));
}

function channelCard(c, onclick) {
  const { cur } = onAir(c);
  const pct = cur ? Math.min(100, ((now() - cur.start) / (cur.stop - cur.start)) * 100) : 0;
  return el('div', { class: 'card', onclick, title: c.label },
    el('div', { class: 'head' }, el('span', { class: 'num' }, c.number || ''), c.logo ? el('img', { class: 'logo', src: c.logo, alt: '' }) : null, el('span', { class: 'name' }, c.label)),
    el('div', { class: 'now' }, cur ? `${hm(cur.start)} · ${cur.title}` : ' '),
    el('div', { class: 'bar' }, el('i', { style: `width:${pct}%` })));
}

function viewHome() {
  if (!state.channels.length) return notice('Aucune chaîne.');
  const favs = store.get('favourites', []);
  const sorted = [...state.channels].sort((a, b) => (favs.includes(b.id) - favs.includes(a.id)));
  return el('div', {}, countryBar(), el('div', { class: 'grid' }, sorted.map((c) => channelCard(c, () => playChannel(c)))));
}

function viewGuide() {
  const chosen = state.guideChannel || state.channels[0];
  if (!chosen) return notice('Aucune chaîne.');
  const list = state.guide[chosen.xmltv_id] || [];
  const t = now();
  const sched = list.length
    ? list.map((p) => el('div', { class: 'prog ' + (p.stop <= t ? 'past' : p.start <= t ? 'now' : '') },
      el('div', { class: 't' }, hm(p.start)),
      el('div', {}, el('div', {}, p.title, p.subtitle ? ` — ${p.subtitle}` : ''), p.desc ? el('div', { class: 'd' }, p.desc) : null)))
    : [notice('Guide TV indisponible pour cette chaîne.')];
  return el('div', {}, countryBar(), el('div', { class: 'guide' },
    el('div', { class: 'list' }, state.channels.map((c) => {
      const card = channelCard(c, () => { if (c === chosen) playChannel(c); else { state.guideChannel = c; render(false); } });
      if (c === chosen) card.classList.add('on');
      return card;
    })),
    el('div', { class: 'sched' }, el('h2', {}, chosen.label, ' ', el('button', { onclick: () => playChannel(chosen) }, '▶ Regarder')), sched)));
}

// -------------------------------------------------------------- browsing
async function openRoot(tab) {
  try {
    const url = tab === 'replay' ? (await api('/api/menu?id=' + state.country.replace('_live', '_replay'))).url : ROOT_URL;
    await openFolder(tab, { url, label: tab === 'replay' ? 'Replay' : 'Explorer' }, true);
  } catch (e) {
    $('#view').replaceChildren(notice(e.message, () => openRoot(tab)));
  }
}

async function openFolder(tab, item, reset = false) {
  if (state.tab === tab) $('#view').replaceChildren(notice('Chargement…'));
  const result = await api('/api/invoke', { url: item.url, selected: selectedOf(item) });
  if (result.kind === 'resolved' && result.stream) return playStream(result.stream, { title: item.label });
  if (result.kind === 'error') throw new Error(result.error);
  const page = { label: result.category || item.label, url: item.url, items: result.items || [] };
  if (reset) state.browse[tab] = [page];
  else state.browse[tab].push(page);
  if (state.tab === tab) render(false);
}

function selectedOf(item) {
  return { label: item.label || '', url: item.url, art: item.art || {}, info: { title: item.label || '', plot: (item.info && item.info.plot) || '' } };
}

function viewBrowse(tab) {
  const stack = state.browse[tab];
  if (!stack.length) return notice('Chargement…');
  const page = stack[stack.length - 1];
  const crumbs = el('div', { class: 'crumbs' },
    stack.length > 1 ? el('button', { onclick: () => { stack.pop(); render(false); } }, '← Retour') : null,
    el('h2', { style: 'margin:0' }, page.label));
  if (!page.items.length) return el('div', {}, crumbs, notice('Rien ici pour le moment.'));
  return el('div', {}, crumbs, el('div', { class: 'items' }, page.items.map((it) => {
    const img = it.art.thumb || it.art.poster || it.art.fanart || '';
    const isLogo = /channels\/|logo/i.test(img);
    return el('div', {
      class: 'item', title: it.label,
      onclick: async () => {
        try {
          if (it.kind === 'playable') {
            $('#view').replaceChildren(notice('Recherche du flux…'));
            const r = await api('/api/invoke', { url: it.url, selected: selectedOf(it) });
            render(false);
            if (r.kind === 'resolved' && r.stream) playStream(r.stream, { title: it.label, sub: (it.info && it.info.plot) || '' });
            else alert(r.error || 'Lecture impossible.');
          } else if (it.kind === 'search') {
            const q = prompt('Rechercher :');
            if (q) await openFolder(tab, { ...it, url: it.url + (it.url.includes('?') ? '&' : '?') + 'search_query=' + encodeURIComponent(q) });
          } else {
            await openFolder(tab, it);
          }
        } catch (e) { render(false); alert(e.message); }
      },
    }, el('div', { class: 'img' + (isLogo ? ' logo' : ''), style: img ? `background-image:url("${img.replace(/"/g, '%22')}")` : '' }),
    el('div', { class: 't' }, it.label),
    (it.info && it.info.plot && it.info.plot !== it.label) ? el('div', { class: 's' }, it.info.plot) : null);
  })));
}

// -------------------------------------------------------------- settings
function viewSettings() {
  const source = store.get('guideSource', 'auto');
  const sel = el('select', { onchange: (e) => { store.set('guideSource', e.target.value); state.guideFor = ''; loadGuide(); } },
    [['auto', 'Automatique (recommandé)'], ['official', 'Guide habituel seulement'], ['xHookman/xmltv', 'Copie de secours (xHookman)']]
      .map(([v, l]) => el('option', { value: v, selected: v === source }, l)));
  const version = el('span', { class: 'muted' }, '…');
  api('/api/status').then((s) => { version.textContent = s.addon_version; }).catch(() => {});
  return el('div', { class: 'settings' },
    el('h2', {}, 'Paramètres'),
    el('div', { class: 'setting' }, el('div', {}, 'Source du guide TV'), sel),
    el('div', { class: 'setting' }, el('div', {}, 'Extension Catch-up TV & More : ', version),
      el('div', { class: 'row' }, el('button', {
        onclick: async (e) => {
          e.target.disabled = true; e.target.textContent = 'Mise à jour…';
          try { const r = await api('/api/addon/update', {}); version.textContent = r.addon_version; e.target.textContent = 'À jour'; } catch (err) { e.target.textContent = 'Échec : ' + err.message; }
        },
      }, 'Mettre à jour l\'extension'))),
    el('div', { class: 'setting' }, el('div', {}, 'Aide'), el('div', { class: 'row' }, el('button', { onclick: showJournal }, 'Journal pour l\'aide'))),
    el('div', { class: 'setting muted' }, 'Zapette pour Windows — version de test. Les comptes (TF1+, etc.) et les questions de l\'extension arrivent dans une prochaine étape.'));
}

// ---------------------------------------------------------------- player
let idleTimer = null;
function wakeOverlay() {
  $('#player').classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => $('#player').classList.add('idle'), 3000);
}

function showStatus(text) { const s = $('#p-status'); s.textContent = text || ''; s.hidden = !text; }
function showError(text) { $('#p-error-text').textContent = text; $('#p-error').hidden = !text; }

async function playChannel(c) {
  state.playing = { channel: c };
  openPlayer(c.label, onAir(c).cur ? `${hm(onAir(c).cur.start)} · ${onAir(c).cur.title}` : '', c.logo);
  showStatus('Recherche du flux…');
  try {
    const r = await api('/api/invoke', { url: c.url, selected: { label: c.label, url: c.url, art: { thumb: c.logo, fanart: c.fanart }, info: { title: c.label, plot: '' } } });
    if (state.playing === null || state.playing.channel !== c) return;   // zapped meanwhile
    if (r.kind !== 'resolved' || !r.stream) throw new Error(r.error || (r.notifications && r.notifications.map((n) => n.message).join(' ')) || 'Aucun flux trouvé.');
    await startStream(r.stream);
  } catch (e) {
    showStatus('');
    showError(e.message);
    log(`erreur ${c.label}: ${e.message}`);
  }
}

async function playStream(stream, { title, sub }) {
  state.playing = { stream };
  openPlayer(title || stream.label, sub || '', '');
  await startStream(stream);
}

async function startStream(stream) {
  showStatus('Chargement…');
  showError('');
  log(`flux ${stream.manifest} ${stream.url.replace(/\?.*$/, '?…')}${stream.drm ? ' drm' : ''}`);
  try {
    await ZPlayer.play(stream, (err) => {
      const code = ZPlayer.errorCode(err, stream.url);
      log('erreur ' + code);
      showStatus('');
      showError(`${ZPlayer.message(err)}  [${code}]`);
    });
    showStatus('');
  } catch (err) {
    const code = ZPlayer.errorCode(err, stream.url);
    log('erreur ' + code + (err && err.message ? ' ' + err.message : ''));
    showStatus('');
    showError(`${ZPlayer.message(err)}  [${code}]`);
  }
  state.playing.stream = stream;
}

function openPlayer(title, sub, logo) {
  $('#player').hidden = false;
  $('#p-title').textContent = title || '';
  $('#p-sub').textContent = sub || '';
  $('#p-logo').src = logo || '';
  $('#p-logo').hidden = !logo;
  const zap = !!(state.playing && state.playing.channel);
  $('#p-prev').hidden = !zap; $('#p-next').hidden = !zap;
  wakeOverlay();
}

async function closePlayer() {
  state.playing = null;
  await ZPlayer.stop();
  showError(''); showStatus('');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  $('#player').hidden = true;
}

function zap(step) {
  if (!state.playing || !state.playing.channel) return;
  const list = state.channels;
  const i = list.indexOf(state.playing.channel);
  playChannel(list[(i + step + list.length) % list.length]);
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen(); else $('#player').requestFullscreen().catch(() => {});
}

// --------------------------------------------------------------- journal
async function showJournal() {
  const { lines } = await api('/api/journal');
  $('#journal-text').value = `Zapette Windows · ${navigator.userAgent}\n` + lines.join('\n');
  $('#journal').hidden = false;
}

// ------------------------------------------------------------------ wiring
function wire() {
  document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)));
  $('#p-back').onclick = closePlayer;
  $('#p-prev').onclick = () => zap(-1);
  $('#p-next').onclick = () => zap(1);
  $('#p-full').onclick = toggleFullscreen;
  $('#p-retry').onclick = () => { if (state.playing && state.playing.channel) playChannel(state.playing.channel); else if (state.playing && state.playing.stream) startStream(state.playing.stream); };
  $('#p-journal').onclick = showJournal;
  $('#journal-close').onclick = () => { $('#journal').hidden = true; };
  $('#journal-copy').onclick = () => { navigator.clipboard.writeText($('#journal-text').value); $('#journal-copy').textContent = 'Copié'; };
  $('#player').addEventListener('mousemove', wakeOverlay);
  $('#video').addEventListener('dblclick', toggleFullscreen);
  document.addEventListener('keydown', (e) => {
    if (!$('#journal').hidden) { if (e.key === 'Escape') $('#journal').hidden = true; return; }
    if ($('#player').hidden) {
      if (e.ctrlKey && (e.key === 'Tab' || e.key === 'PageDown')) { e.preventDefault(); selectTab(TABS[(TABS.indexOf(state.tab) + 1) % TABS.length]); }
      return;
    }
    wakeOverlay();
    if (e.key === 'Escape' && !document.fullscreenElement) closePlayer();
    else if (e.key === 'ArrowUp' || e.key === 'PageUp') zap(-1);
    else if (e.key === 'ArrowDown' || e.key === 'PageDown') zap(1);
    else if (e.key === 'f' || e.key === 'F') toggleFullscreen();
    else if (e.key === ' ') { const v = $('#video'); if (v.paused) v.play(); else v.pause(); e.preventDefault(); }
  });
  setInterval(() => { $('#clock').textContent = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); }, 1000);
  setInterval(() => { if (state.tab === 'home' && $('#player').hidden) render(false); }, 60000);
}

(async () => {
  wire();
  try {
    await waitReady();
    await loadChannels();
    render();
  } catch (e) {
    $('#view').replaceChildren(notice('Zapette n\'a pas pu démarrer : ' + e.message, () => location.reload()));
  }
})();
