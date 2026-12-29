/* Zapette for Windows: start, tabs, keyboard. */
const TABS = ['home', 'guide', 'replay', 'explore', 'settings'];
const state = { tab: 'home', started: false };
const VIEWS = { home: () => home.view(), guide: () => guide.view(), replay: () => browse.view('replay'), explore: () => browse.view('explore'), settings: () => settings.view() };

// ------------------------------------------------------------------- views
/** Draws the current tab again, where it was scrolled. [side]: 1 / -1 slides in from that side. */
function render(side = 0) {
  if (!state.started) return;
  const view = $('#view');
  const same = view.dataset.tab === state.tab && !side;
  const scroll = same ? view.scrollTop : 0;
  const list = same && $('.guide .list', view);
  const listScroll = list ? list.scrollTop : null;
  const programmes = same && $('.programmes', view);
  const programmesScroll = programmes ? programmes.scrollTop : 0;
  view.dataset.tab = state.tab;
  view.replaceChildren(VIEWS[state.tab]());
  const folder = browse.stacks[state.tab] && browse.top(state.tab);
  view.scrollTop = same ? scroll : folder ? folder.scroll : 0;
  if (state.tab === 'guide') {
    if (programmes) $('.programmes', view).scrollTop = programmesScroll;
    guide.shown(view, listScroll);
  }
  if (side) {
    view.style.setProperty('--from', `${side * 28}px`);
    view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter');
  }
  browse.nearEnd();
}
/** The guide or the minute changed: only the screens that show it. Never under the mouse button. */
function guideChanged() {
  if ((state.tab === 'home' || state.tab === 'guide') && !playback.full && !dialogs.open && !guide.dragged) render();
}
/** Back from the player: what is on air, and the "Reprendre" row, may have changed. */
function screenChanged() { if (state.tab !== 'settings') { browse.keepScroll(state.tab); render(); } }

function selectTab(tab) {
  if (tab === state.tab) {
    // Again on the same tab: back to its first page
    if (browse.stacks[tab] && browse.stacks[tab].length > 1) { browse.stacks[tab].length = 1; render(-1); }
    return;
  }
  browse.keepScroll(state.tab);
  const side = Math.sign(TABS.indexOf(tab) - TABS.indexOf(state.tab));
  state.tab = tab;
  if (tab === 'guide') guide.scrolled = '';
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  render(side);
}

/** Country, extra countries or add-on changed. */
async function reloadContent() {
  await whileBusy('Chargement des chaînes…', async () => {
    try { await live.loadChannels(); } catch (e) { toast('Chaînes indisponibles', e.message, true); }
    live.countries = await api('countries').catch(() => live.countries);
    await browse.setUp();
  });
  home.heroKey = '';
  render();
  live.reloadGuide();
}

// ----------------------------------------------------------- help windows
async function showJournal() {
  const { lines } = await api('journal').catch((e) => ({ lines: [e.message] }));
  const text = `Zapette Windows ${updates.version} · ${navigator.userAgent}\n${lines.join('\n')}`;
  dialogs.show((close) => {
    const area = el('textarea', { readonly: true }, text);
    const copy = el('button', { class: 'primary', 'data-focus': true, onclick: async () => {
      try { await navigator.clipboard.writeText(text); } catch (e) { area.select(); document.execCommand('copy'); }
      copy.textContent = 'Copié ✓';
    } }, 'Copier');
    return el('div', { class: 'wide' }, el('h2', {}, 'Journal pour l\'aide'),
      el('p', { class: 'muted' }, 'Copiez ce texte et envoyez-le tel quel. Les mots de passe et jetons sont masqués.'), area,
      el('div', { class: 'row' }, copy, el('button', { onclick: () => close() }, 'Fermer')));
  });
}
function showKeys() {
  const keys = [['↑  ↓', 'Chaîne précédente, suivante (volume pendant un replay)'], ['0 à 9', 'Numéro de chaîne ; 0 : chaîne précédente'], ['←  →', 'Reculer, avancer de 10 secondes'],
    ['Espace', 'Pause, lecture'], ['Début', 'Reprendre le programme au début'], ['D', 'Revenir au direct'], ['L', 'Liste des chaînes'], ['I', 'Informations sur le programme'],
    ['S', 'Sous-titres'], ['A', 'Audio et sous-titres'], ['+  −  M', 'Volume, muet (ou la molette)'], ['F', 'Plein écran (ou double clic)'], ['Échap', 'Retour'], ['Clic droit', 'Options d\'une chaîne ou d\'une émission (favoris…)']];
  dialogs.show((close) => [el('h2', {}, 'Touches du clavier'), el('div', { class: 'keys' }, keys.map(([k, t]) => [el('kbd', {}, k), el('span', {}, t)])),
    el('div', { class: 'row' }, el('button', { class: 'primary', 'data-focus': true, onclick: () => close() }, 'Fermer'))]);
}

// ---------------------------------------------------------------- keyboard
function onKey(e) {
  if (dialogs.open) {
    if (e.key === 'Escape') { e.preventDefault(); dialogs.cancel(); }
    else if (/^Arrow(Up|Down)$/.test(e.key) && document.activeElement && document.activeElement.closest('.options')) {
      const items = [...document.querySelectorAll('#dialog .options button, #dialog .options input')];
      const to = items[items.indexOf(document.activeElement) + (e.key === 'ArrowUp' ? -1 : 1)];
      if (to) { e.preventDefault(); to.focus(); }
    }
    return;
  }
  if (/^(TEXTAREA|SELECT)$/.test(e.target.tagName) || (e.target.tagName === 'INPUT' && e.target.type !== 'range')) return;
  if (e.key === 'F11') { e.preventDefault(); playerUi.fullscreen(); return; }
  if (e.altKey || e.metaKey) return;
  if (e.ctrlKey) {
    if (e.key === 'Tab') { e.preventDefault(); if (!playback.full) selectTab(TABS[(TABS.indexOf(state.tab) + (e.shiftKey ? TABS.length - 1 : 1)) % TABS.length]); }
    return;
  }
  if (playback.full) { if (playerUi.key(e)) e.preventDefault(); return; }
  if (e.key === 'Escape' || e.key === 'Backspace') {
    e.preventDefault();
    if (browse.pop(state.tab)) return;
    if (playback.mini) playback.stop();
    else if (document.fullscreenElement) document.exitFullscreen();
    else selectTab('home');
  }
}

// ------------------------------------------------------------------- start
async function waitReady() {
  for (;;) {
    let s = null;
    try { s = await api('status'); } catch (e) { /* not listening yet */ }
    if (s && s.ready) return;
    if (s && s.error) throw new Error(s.error);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function start() {
  const view = $('#view');
  view.replaceChildren(loadingBox('Préparation de Catch-up TV & More… (au premier lancement, téléchargement de l\'extension)'));
  try {
    await waitReady();
    view.replaceChildren(loadingBox('Chargement des chaînes…'));
    await Promise.all([live.loadChannels(), subtitles.load()]);
  } catch (e) {
    view.replaceChildren(notice('Zapette n\'a pas pu démarrer', e.message,
      el('button', { class: 'primary', onclick: async () => { await api('restart', {}).catch(() => {}); start(); } }, 'Réessayer'), el('button', { onclick: showJournal }, 'Journal pour l\'aide')));
    return;
  }
  state.started = true;
  render();
  const last = prefs.get('startOnLive') && live.channel(prefs.get('lastChannel'));
  if (last) playback.watch(last);
  browse.setUp();
  api('countries').then((c) => { live.countries = c; }).catch(() => {});
  live.refreshGuide();
  setInterval(() => live.refreshGuide(), 10 * 60000);
  // On every minute: progress bars and programmes on air
  const minute = () => { guideChanged(); setTimeout(minute, 60050 - (Date.now() % 60000)); };
  setTimeout(minute, 60050 - (Date.now() % 60000));

  // First start: without their account, TF1, M6… do not play
  if (!prefs.get('accountsOffered')) {
    prefs.set('accountsOffered', true);
    if (await confirmBox('Vos comptes', 'TF1, M6 et quelques autres chaînes demandent un compte gratuit. Le renseigner maintenant ?', 'Renseigner mes comptes', 'Plus tard')) settings.openAccounts();
  }
  updates.checkApp(false);
}

(async () => {
  document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)));
  document.addEventListener('keydown', onKey);
  $('#view').addEventListener('scroll', () => browse.nearEnd(), { passive: true });
  $('#dialog').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) dialogs.cancel(); });
  const clock = () => { $('#clock').textContent = $('#p-clock').textContent = Fmt.time(nowSec()); };
  clock();
  setInterval(clock, 1000);
  try { await prefs.load(); } catch (e) { /* defaults */ }
  if (window.zapette && window.zapette.version) updates.version = await window.zapette.version();
  playerUi.wire();
  listenToAddon();
  start();
})();
