/* Paramètres: same pages as on Android (SettingsScreen.kt). */
const settings = {
  page: 0, schema: null, addon: {}, choices: 0,
  PICTURE_IDS: ['quality', 'stream_bitrate_limit', 'device_l1'],
  /** "device_l1" needs a certified TV box: on a computer it only stops the protected channels from playing. */
  HIDDEN_IDS: ['device_l1'],
  ACCOUNTS_PAGE: 1,

  async load() {
    [this.schema, this.addon] = await Promise.all([api('settings').catch((e) => { toast('Réglages', e.message, true); return []; }), api('status')]);
    if (state.tab === 'settings') render();
  },
  openAccounts() { this.page = this.ACCOUNTS_PAGE; if (state.tab === 'settings') render(); else selectTab('settings'); },

  // ------------------------------------------------------------- the lines
  head: (label) => ({ head: label }),
  /** On Android the add-on's texts speak of the remote's keys. */
  words: (t) => (t || '').replace(/maintenez OK sur/gi, (m) => (m[0] === 'M' ? 'Clic droit sur' : 'clic droit sur')).replace(/OK maintenu/gi, 'clic droit'),
  option(key, label, text) { return { label, text, toggle: prefs.get(key), run: () => { prefs.set(key, !prefs.get(key)); render(); } }; },

  accountsOf(entries) {
    return entries.filter((e) => e.type === 'text' && e.id.endsWith('.login')).map((login) => {
      const service = login.id.slice(0, -6);
      const password = entries.find((e) => e.id === service + '.password');
      if (!password) return null;
      const name = login.label.replace(/^(Identifiant|Login|Nom d'utilisateur|E-?mail)\s*(de |d')?/i, '').replace(/\s*(login|username|e-?mail)$/i, '').trim() || service;
      return { name, login, password, service };
    }).filter(Boolean);
  },

  /** The add-on's settings sorted into the app's pages; what it adds later shows after them. */
  parts() {
    const schema = (this.schema || []).map((c) => ({ ...c, entries: c.entries.filter((e) => !this.HIDDEN_IDS.includes(e.id)) }));
    const accounts = schema.find((c) => this.accountsOf(c.entries).length);
    const picture = schema.find((c) => c.entries.some((e) => this.PICTURE_IDS.includes(e.id)));
    const menus = schema.find((c) => c.entries.some((e) => e.type === 'action' && /\/(favourites|menu_utils)\//.test(e.action)));
    const rest = picture ? picture.entries.filter((e) => !this.PICTURE_IDS.includes(e.id)) : [];
    return {
      quality: picture ? picture.entries.filter((e) => this.PICTURE_IDS.includes(e.id)) : [],
      versions: rest.filter((e, i) => e.type !== 'section' || (rest[i + 1] && rest[i + 1].type !== 'section')),
      accounts: accounts ? accounts.entries : [],
      menus: menus ? menus.entries.map((e) => (e.type === 'section' && e.label === 'Général' ? { ...e, label: 'Favoris' } : e)) : [],
      others: schema.filter((c) => ![accounts, picture, menus].includes(c)),
    };
  },

  addonLine(e) {
    const text = this.words(e.help);
    if (e.type === 'section') return this.head(e.label);
    if (e.type === 'action') return { label: e.label, text, run: () => browse.action(e.action) };
    if (e.type === 'bool') { const on = /^true$/i.test(e.value); return { label: e.label, text, toggle: on, run: () => this.save(e.id, on ? 'false' : 'true') }; }
    if (['enum', 'labelenum', 'select'].includes(e.type)) {
      const at = e.options.findIndex((o) => o.value === e.value);
      return { label: e.label, text, value: at >= 0 ? e.options[at].label : e.value, run: async () => { const i = await choose(e.label, e.options.map((o) => o.label), at); if (i >= 0) this.save(e.id, e.options[i].value); } };
    }
    const secret = e.hidden || /pass/i.test(e.id);
    return { label: e.label, text, value: !e.value.trim() ? 'Non renseigné' : secret ? '••••••••' : e.value,
      run: async () => { const v = await askText(e.label, secret ? '' : e.value, secret); if (v !== null) this.save(e.id, secret ? v : v.trim()); } };
  },
  async save(id, value) {
    try { await api('setting', { id, value }); } catch (e) { toast('Réglage non enregistré', e.message, true); }
    await this.load();
    // Login or password changed: tested right away
    const account = this.accountsOf((this.schema || []).flatMap((c) => c.entries)).find((a) => a.login.id === id || a.password.id === id);
    if (account && account.login.value.trim() && account.password.value.trim()) this.check(account);
  },
  async check(a) {
    const r = await whileBusy(`Vérification du compte ${a.name}…`, () => api('account/check', { service: a.service })).catch((e) => ({ status: 'network', message: e.message }));
    if (r.status === 'ok') toast(`Compte ${a.name} valide`, 'Identifiant et mot de passe acceptés.');
    else if (r.status === 'invalid') toast(`Compte ${a.name} refusé`, 'Identifiant ou mot de passe incorrect.', true);
    else if (r.status === 'network') toast(`Vérification impossible (${a.name})`, 'Le service ne répond pas : connexion internet, ou accès réservé à la France.', true);
    else toast(`Compte ${a.name} enregistré`, 'La vérification n\'est pas disponible pour ce service.');
  },
  async copyAccount(accounts) {
    const filled = accounts.filter((a) => a.login.value.trim());
    if (!filled.length) { toast('Aucun compte à copier', 'Renseignez d\'abord l\'identifiant et le mot de passe d\'une chaîne.'); return; }
    const i = await choose('Copier le compte de…', filled.map((a) => dots(a.name, a.login.value)));
    if (i < 0) return;
    const source = filled[i];
    const targets = accounts.filter((a) => a !== source);
    const picked = await chooseMany(`Copier « ${source.login.value} » vers…`, targets.map((t) => dots(t.name, t.login.value.trim() && `remplace ${t.login.value}`)));
    if (!picked || !picked.length) return;
    const chosen = picked.map((n) => targets[n]);
    for (const t of chosen) {
      await api('setting', { id: t.login.id, value: source.login.value });
      await api('setting', { id: t.password.id, value: source.password.value });
    }
    toast('Compte copié', `${source.name} → ${chosen.map((t) => t.name).join(', ')}`);
    await this.load();
    for (const t of chosen) await this.check(t);
  },

  // ------------------------------------------------------------- the pages
  pages() {
    const parts = this.parts();
    const lines = (entries) => entries.map((e) => this.addonLine(e));
    return [
      ['Chaînes', () => [...this.channelLines(), ...lines(parts.versions)]],
      ['Comptes', () => this.accountLines(parts.accounts)],
      ['Image et son', () => [this.head('Image'), ...lines(parts.quality), this.head('Sous-titres'),
        { label: 'Sous-titres', toggle: subtitles.on, text: 'Affiche les sous-titres français quand le programme en propose. Pendant la lecture : touche S, ou le bouton Audio et sous-titres.', run: () => { subtitles.save(!subtitles.on); render(); } }]],
      ['Direct', () => this.liveLines()],
      ['Menus et favoris', () => lines(parts.menus)],
      ['Mises à jour', () => this.updateLines()],
      ['À propos', () => this.aboutLines()],
      ...parts.others.map((c) => [c.label, () => lines(c.entries)]),
    ];
  },
  accountLines(entries) {
    const accounts = this.accountsOf(entries);
    const intro = [{ note: 'TF1, M6 et quelques autres chaînes demandent un compte gratuit, créé sur leur site. Les mots de passe restent sur cet ordinateur, chiffrés par Windows.' }];
    const shortcuts = accounts.length < 2 ? [] : [this.head('Raccourci'),
      { label: 'Copier un compte vers d\'autres chaînes', text: 'Reprend l\'identifiant et le mot de passe d\'une chaîne pour les chaînes que vous choisissez.', run: () => this.copyAccount(accounts) },
      { label: 'Vérifier les comptes renseignés', text: 'Teste la connexion de chaque compte et indique si l\'identifiant ou le mot de passe est refusé.', run: async () => {
        const filled = accounts.filter((a) => a.login.value.trim() && a.password.value.trim());
        if (!filled.length) toast('Aucun compte renseigné');
        for (const a of filled) await this.check(a);
      } }];
    return [...intro, ...shortcuts, ...entries.map((e) => this.addonLine(e))];
  },
  channelLines() {
    const name = (id) => { const c = live.countries.find((x) => x.id === id); return c ? c.label : id; };
    const main = prefs.get('country');
    return [this.head('Liste des chaînes'),
      { label: 'Chaînes en direct', value: name(main), text: 'Le pays dont les chaînes gardent leur numéro (1 TF1, 2 France 2…), pour l\'accueil, le guide TV et le replay.', run: async () => {
        const i = await choose('Chaînes en direct', live.countries.map((c) => c.label), live.countries.findIndex((c) => c.id === main));
        if (i < 0 || live.countries[i].id === main) return;
        for (const [k, v] of [['country', live.countries[i].id], ['lastChannel', null], ['previousChannel', null]]) prefs.set(k, v);
        reloadContent();
      } },
      { label: 'Autres pays', value: live.extras().map(name).join(', ') || 'Aucun', text: 'Leurs chaînes s\'ajoutent après celles du pays principal, avec leur guide TV. Les radios ne sont pas incluses. Certaines chaînes ne marchent que depuis leur pays.', run: async () => {
        const others = live.countries.filter((c) => c.id !== main);
        const picked = await chooseMany('Autres pays', others.map((c) => c.label), others.map((c, i) => (prefs.get('extraCountries').includes(c.id) ? i : -1)).filter((i) => i >= 0));
        if (picked) { prefs.set('extraCountries', picked.map((i) => others[i].id)); reloadContent(); }
      } },
      { label: 'Ordre des chaînes', value: prefs.get('channelOrder').length ? 'Personnalisé' : 'Numéros de la TNT', text: 'Dans le guide TV, faites glisser une chaîne pour la déplacer. Cliquez ici pour remettre l\'ordre des numéros.', run: () => { live.resetOrder(); toast('Ordre des numéros remis'); render(); } },
      { label: 'Choix gardés', text: 'Quand une chaîne propose plusieurs directs, Zapette prend le plus probable sans rien demander. Ici, on peut en choisir un autre.', run: () => this.editChoices() },
    ];
  },
  async editChoices() {
    const list = await api('choices').catch(() => []);
    if (!list.length) { toast('Aucun choix gardé', 'Ils apparaissent ici quand une chaîne propose plusieurs directs.'); return; }
    const i = await choose('Choix des chaînes', list.map((c) => dots(c.channel, c.answer)));
    if (i < 0) return;
    const c = list[i];
    const j = await choose(`${c.channel} : ${c.question}`, [...c.options, 'Choix automatique'], c.options.indexOf(c.answer));
    if (j < 0) return;
    const answer = c.options[j] || '';
    await api('choice', { key: c.key, answer });
    toast(c.channel, answer ? `Choix : ${answer}` : 'Zapette choisira de nouveau tout seul.');
  },
  liveLines() {
    const source = prefs.get('guideSource');
    const sources = ['auto', 'official', 'xHookman/xmltv'];
    const names = ['Automatique (recommandé)', 'Guide habituel seulement', 'Copie de secours (xHookman)', 'Autre dépôt GitHub…'];
    const at = sources.indexOf(source);
    return [this.head('Démarrage et sortie'),
      this.option('startOnLive', 'Démarrer sur le direct', 'À l\'ouverture, Zapette reprend la dernière chaîne regardée, comme un téléviseur.'),
      this.option('miniOnBack', 'Mini-lecteur en quittant le direct', 'Retour depuis une chaîne la garde dans un coin pendant que vous parcourez les menus. Un clic dessus : retour en grand. ✕ : la ferme.'),
      this.head('Guide TV'),
      { label: 'Source du guide', value: at < 0 ? source : names[at].replace(/ \(rec.*/, ''), text: 'D\'où viennent les programmes. Quand le guide habituel manque, « Automatique » prend une copie tenue à jour à côté.', run: async () => {
        const i = await choose('Source du guide', names, at < 0 ? 3 : at);
        if (i < 0) return;
        let chosen = sources[i];
        if (i === 3) {
          const typed = await askText('Dépôt GitHub (propriétaire/nom)', at < 0 ? source : '');
          if (typed === null) return;
          chosen = typed.trim().replace(/^https:\/\/github\.com\//, '').replace(/^\/+|\/+$/g, '');
          if (!/^[\w.-]+\/[\w.-]+$/.test(chosen)) { toast('Dépôt non reconnu', 'Écrivez-le comme ceci : propriétaire/nom', true); return; }
        }
        prefs.set('guideSource', chosen);
        render();
        toast('Guide TV', 'Rechargement depuis la nouvelle source…');
        await api('guide/clear', {});
        live.reloadGuide();
      } },
      this.head('Zapping'),
      this.option('bannerOnZap', 'Bandeau d\'information au zapping', 'Affiche la chaîne et le programme en cours à chaque changement de chaîne.'),
      this.option('zapEffect', 'Effet de zapping rétro', 'Neige façon vieux téléviseur pendant le changement de chaîne.'),
      this.option('zapSound', 'Souffle pendant la neige', 'Le souffle discret d\'un téléviseur entre deux chaînes, pendant l\'effet de zapping.')];
  },
  updateLines() {
    const lines = [this.head('Zapette'),
      { label: 'Mettre à jour Zapette', value: updates.found ? `${updates.found.version} disponible` : `Version ${updates.version || 'de développement'}`, text: 'Télécharge et installe la dernière version pour Windows publiée sur GitHub.', run: () => updates.checkApp(true) },
      this.head('Catch-up TV & More'),
      { label: 'Mettre à jour l\'extension', value: this.addon.addon_version || '', text: 'L\'extension qui fournit les chaînes se met à jour sans changer d\'application. À faire quand une chaîne ne marche plus.', run: () => updates.checkAddon() }];
    if (this.addon.previous_version) lines.push({ label: 'Revenir à la version précédente', value: this.addon.previous_version, text: 'En cas de problème après une mise à jour de l\'extension.', run: () => updates.changeAddon(true) });
    lines.push(this.head('Entretien'), { label: 'Vider le cache', text: 'Supprime le cache des pages et le guide TV téléchargé.', run: async () => {
      try { await whileBusy('Un instant…', () => api('cache/clear', {})); } catch (e) { toast('Cache', e.message, true); return; }
      toast('Cache vidé', 'Le guide TV va être rechargé.');
      live.reloadGuide();
    } });
    return lines;
  },
  aboutLines() {
    return [this.head('Zapette'),
      { label: 'Touches du clavier', text: 'Zapping, retour en arrière, sous-titres, volume…', run: showKeys },
      { label: 'Journal pour l\'aide', text: 'Quand une chaîne ne marche pas : affiche ce qui s\'est passé, à copier et envoyer. Mots de passe et jetons sont masqués.', run: showJournal },
      { label: `Zapette pour Windows ${updates.version}`, text: 'Interface pour Catch-up TV & More. Les contenus sont fournis par les chaînes ; certains nécessitent un compte (TF1+, M6+…) à renseigner dans « Comptes ».' }];
  },

  view() {
    if (!this.schema) { setTimeout(() => this.load()); return loadingBox('Chargement des réglages…'); }
    const pages = this.pages();
    const [title, make] = pages[this.page] || pages[0];
    return el('div', { class: 'settings' },
      el('nav', {}, pages.map(([label], i) => el('button', { class: i === this.page ? 'on' : '', onclick: () => { this.page = i; render(); $('#view').scrollTop = 0; } }, label))),
      el('div', { class: 'lines' }, el('h1', {}, title), make().map((l) => {
        if (l.note) return el('p', { class: 'muted note' }, l.note);
        if (l.head) return el('div', { class: 'section' }, l.head);
        const kids = [el('div', { class: 'grow' }, el('div', {}, l.label), l.text ? el('div', { class: 'small muted' }, l.text) : null),
          l.toggle !== undefined ? el('span', { class: 'toggle' + (l.toggle ? ' on' : '') }) : l.value ? el('span', { class: 'value muted' }, l.value) : null];
        return l.run ? clickable('div', { class: 'setting', 'aria-pressed': l.toggle === undefined ? undefined : String(!!l.toggle), onclick: l.run }, kids) : el('div', { class: 'setting flat' }, kids);
      })));
  },
};

// ----------------------------------------------------------------- updates
const updates = {
  version: '', found: null,
  newer(a, b) { const x = a.split('.').map(Number); const y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; },

  async checkApp(manual) {
    if (!window.zapette || !this.version) { if (manual) toast('Zapette', 'Version de développement : pas de mise à jour.'); return; }
    let r;
    try { r = await (manual ? whileBusy('Recherche d\'une mise à jour de Zapette…', () => api('app/latest')) : api('app/latest')); } catch (e) {
      if (manual) toast('Mise à jour', 'GitHub est injoignable pour le moment.', true);
      return;
    }
    if (!r.version || !this.newer(r.version, this.version)) { this.found = null; if (manual) toast('Zapette est à jour', `Version ${this.version}`); return; }
    this.found = r;
    if (state.tab === 'settings') render();
    if (await confirmBox(`Zapette ${r.version} disponible`, `Version installée : ${this.version}. Zapette se ferme pendant l'installation.`, 'Installer maintenant', 'Plus tard')) {
      const error = await whileBusy(`Téléchargement de Zapette ${r.version} (${Math.round(r.size / 1e6)} Mo)…`, () => window.zapette.installUpdate(r));
      if (error) toast('Mise à jour impossible', error, true);
    }
  },
  async checkAddon() {
    let latest = '';
    try { latest = (await whileBusy('Recherche d\'une mise à jour…', () => api('addon/latest'))).version; } catch (e) { toast('Mise à jour', 'GitHub est injoignable pour le moment.', true); return; }
    const current = settings.addon.addon_version;
    const same = latest === current;
    if (await confirmBox(same ? `Catch-up TV & More ${current} est à jour` : `Version ${latest} disponible`, same ? '' : `Version installée : ${current}`, same ? 'Réinstaller depuis GitHub' : 'Mettre à jour maintenant', same ? 'Fermer' : 'Plus tard')) this.changeAddon(false);
  },
  async changeAddon(back) {
    try {
      const r = await whileBusy(back ? 'Retour à la version précédente…' : 'Téléchargement de Catch-up TV & More…', () => api(back ? 'addon/revert' : 'addon/update', {}));
      toast(`Catch-up TV & More ${r.addon_version}`, back ? 'Version précédente remise.' : 'Mise à jour installée.');
      await reloadContent();
    } catch (e) { toast('Échec de la mise à jour', e.message, true); }
    settings.load();
  },
};
