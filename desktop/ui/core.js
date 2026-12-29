/*
 * Zapette for Windows: what every screen uses.
 * Local server calls, the app's settings, date formats, dialogs and messages.
 */
const $ = (s, root = document) => root.querySelector(s);

/** el('div', {class, onclick, …}, children…) */
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(3)) if (kid !== null && kid !== undefined && kid !== false) e.append(kid.nodeType ? kid : String(kid));
  return e;
}

/** A clickable card or line: also reached with Tab and opened with Enter. */
function clickable(tag, attrs, ...kids) {
  const e = el(tag, { tabindex: 0, role: 'button', ...attrs }, ...kids);
  if (attrs.onclick) e.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target === e) { ev.preventDefault(); attrs.onclick(ev); } });
  return e;
}

// ------------------------------------------------------------- local server
async function api(path, body) {
  const r = await fetch('/api/' + path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw new Error((data && data.error) || `HTTP ${r.status}`);
  return data;
}
const log = (text, source = 'lecteur') => { api('journal', { source, text }).catch(() => {}); };

/** Runs the add-on; an error comes back as {kind: 'error'} like the add-on's own. */
async function invoke(url, selected = '') {
  try {
    return await api('invoke', { url, selected });
  } catch (e) {
    return { kind: 'error', error: e.message, items: [], notifications: [], builtins: [] };
  }
}

// ------------------------------------------------------------ app settings
/** Kept by the server in a file (Store.kt on Android). */
const prefs = {
  data: {},
  defaults: {
    country: 'fr_live', extraCountries: [], guideSource: 'auto', startOnLive: false, miniOnBack: true,
    bannerOnZap: true, zapEffect: true, zapSound: true, channelOrder: [], resume: [], volume: 1, muted: false,
    lastChannel: null, previousChannel: null, accountsOffered: false,
  },
  async load() { this.data = await api('prefs'); },
  get(k) { return k in this.data ? this.data[k] : this.defaults[k]; },
  set(k, v) { this.data[k] = v; api('prefs', { [k]: v }).catch(() => {}); },
};

// ----------------------------------------------------------------- formats
const nowSec = () => Date.now() / 1000;
const two = (n) => String(n).padStart(2, '0');
const Fmt = {
  time: (sec) => { const d = new Date(sec * 1000); return `${two(d.getHours())}:${two(d.getMinutes())}`; },
  range: (a, b) => `${Fmt.time(a)} – ${Fmt.time(b)}`,
  day: (sec) => new Date(sec * 1000).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }),
  remaining: (stop, at) => {
    const m = Math.max(1, Math.round((stop - at) / 60));
    return m >= 60 ? `reste ${Math.floor(m / 60)} h ${two(m % 60)}` : `reste ${m} min`;
  },
  /** Seconds → 1:02:03 or 2:03. */
  clock: (sec) => {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    return h ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
  },
  category: (c) => {
    const t = (c || '').replace(/-/g, ' ').replace('indetermine', 'indéterminé');
    return t.charAt(0).toUpperCase() + t.slice(1);
  },
};
const dots = (...parts) => parts.filter(Boolean).join('  ·  ');
const cssUrl = (u) => `background-image:url("${String(u).replace(/["\\\n]/g, encodeURIComponent)}")`;

// ---------------------------------------------------------------- messages
function toast(title, message = '', error = false) {
  const t = el('div', { class: 'toast' + (error ? ' error' : '') }, el('b', {}, title), message ? el('div', {}, message) : null);
  $('#toasts').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, error ? 7000 : 4500);
}
function showNotifications(list) {
  for (const n of list || []) if (n.message || n.heading) toast(n.message ? n.heading : '', n.message || n.heading, n.kind === 'error');
}

let busyCount = 0;
let addonProgress = null;
let busyText = '';
function drawBusy() {
  const text = busyCount > 0 ? (addonProgress || busyText) : '';
  $('#busy').hidden = !text || dialogs.open;
  $('#busy-text').textContent = text;
}
/** Shows [text] while [work] runs. */
async function whileBusy(text, work) {
  busyCount++; busyText = text; drawBusy();
  try { return await work(); } finally { busyCount--; drawBusy(); }
}

// ----------------------------------------------------------------- dialogs
/** One window at a time, the others wait their turn. */
const dialogs = {
  open: false,
  queue: [],
  current: null,
  show(build, cancelled) {
    return new Promise((resolve) => { this.queue.push({ build, cancelled, resolve }); this.next(); });
  },
  next() {
    if (this.open || !this.queue.length) return;
    const d = this.queue.shift();
    this.open = true;
    const focused = document.activeElement;
    const close = (value) => {
      if (this.current !== d) return;
      this.current = null; this.open = false;
      $('#dialog').hidden = true; $('#dialog').replaceChildren();
      if (focused && focused.isConnected) focused.focus({ preventScroll: true });
      drawBusy();
      d.resolve(value);
      this.next();
    };
    d.cancel = () => close(d.cancelled);
    this.current = d;
    const panel = el('div', { class: 'panel', role: 'dialog' }, d.build(close));
    $('#dialog').replaceChildren(panel);
    $('#dialog').hidden = false;
    drawBusy();
    const first = $('[data-focus]', panel) || $('input, button', panel);
    if (first) { first.focus(); first.scrollIntoView({ block: 'nearest' }); }
  },
  /** Escape or a click outside. False when nothing was open. */
  cancel() { if (!this.current) return false; this.current.cancel(); return true; },
};

/** Index of the chosen line, or -1. */
function choose(title, options, selected = -1) {
  return dialogs.show((close) => [
    el('h2', {}, title),
    el('div', { class: 'options' }, options.map((o, i) => el('button', {
      class: 'option' + (i === selected ? ' on' : ''), 'data-focus': i === Math.max(selected, 0), onclick: () => close(i),
    }, el('span', {}, o), i === selected ? '✓' : null))),
    el('div', { class: 'row' }, el('button', { onclick: () => close(-1) }, 'Annuler')),
  ], -1);
}

/** Indexes of the ticked lines, or null when cancelled. */
function chooseMany(title, options, ticked = []) {
  return dialogs.show((close) => {
    const on = new Set(ticked);
    const ok = el('button', { class: 'primary', onclick: () => close([...on].sort((a, b) => a - b)) });
    const label = () => { ok.textContent = on.size ? `Valider (${on.size})` : 'Valider'; };
    label();
    return [
      el('h2', {}, title), el('p', { class: 'muted' }, 'Cochez ce que vous voulez, puis Valider.'),
      el('div', { class: 'options' }, options.map((o, i) => el('label', { class: 'option' },
        el('span', {}, o), el('input', { type: 'checkbox', checked: on.has(i), onchange: (e) => { if (e.target.checked) on.add(i); else on.delete(i); label(); } })))),
      el('div', { class: 'row' }, ok, el('button', { onclick: () => close(null) }, 'Annuler')),
    ];
  }, null);
}

/** The text typed, or null when cancelled. */
function askText(title, value = '', secret = false) {
  return dialogs.show((close) => {
    const input = el('input', { type: secret ? 'password' : 'text', value, 'data-focus': true, spellcheck: 'false', autocomplete: 'off' });
    return el('form', { onsubmit: (e) => { e.preventDefault(); close(input.value); } },
      el('h2', {}, title), input,
      secret ? el('label', { class: 'show' }, el('input', { type: 'checkbox', onchange: (e) => { input.type = e.target.checked ? 'text' : 'password'; } }), ' Afficher') : null,
      el('div', { class: 'row' }, el('button', { class: 'primary', type: 'submit' }, 'Valider'), el('button', { type: 'button', onclick: () => close(null) }, 'Annuler')));
  }, null);
}

function confirmBox(title, message, yes = 'Oui', no = 'Non') {
  return dialogs.show((close) => [
    el('h2', {}, title), message ? el('p', { class: 'text' }, message) : null,
    el('div', { class: 'row' }, el('button', { class: 'primary', 'data-focus': true, onclick: () => close(true) }, yes), no ? el('button', { onclick: () => close(false) }, no) : null),
  ], no ? false : true);
}

// ------------------------------------------- questions asked by the add-on
async function answerAddon(q) {
  if (q.type === 'select') {
    const labels = q.options.map((o) => dots(o.label, o.label2));
    if (q.multi) return chooseMany(q.heading, labels);
    const i = await choose(q.heading, labels, q.preselect);
    return i < 0 ? null : i;
  }
  if (q.type === 'yesno') return confirmBox(q.heading, q.message, q.yes || 'Oui', q.no || 'Non');
  if (q.type === 'input') return askText(q.heading || 'Rechercher', q.default, q.hidden);
  await confirmBox(q.heading, q.message, 'OK', '');
  return true;
}

/** Waits for the add-on's questions and progress messages, as long as the app runs. */
async function listenToAddon() {
  let since = 0;
  let asked = '';
  for (;;) {
    try {
      const s = await api('events?since=' + since);
      since = s.seq;
      addonProgress = s.progress;
      drawBusy();
      if (s.request && s.request.id !== asked) {
        const q = s.request;
        asked = q.id;
        answerAddon(q).then((value) => api('answer', { id: q.id, value })).catch(() => {});
      }
    } catch (e) {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}
