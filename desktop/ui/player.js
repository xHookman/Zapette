/*
 * Plays what the add-on resolved ({url, headers, manifest, drm}) with Shaka Player,
 * the way Kodi's inputstream.adaptive does on Android:
 *  - headers the browser forbids to set (User-Agent, Referer, Cookie…) are added by
 *    the Electron side (window.zapette.setStreamHeaders);
 *  - DRM licences follow the add-on's "license_key":
 *      body:     R{SSM} raw challenge, B{SSM} base64, b{SSM} url-encoded base64
 *      response: "" raw, B base64, J<path> json field, JB<path> json field + base64
 */
const ZPlayer = (() => {
  let shakaPlayer = null;
  const video = () => document.getElementById('video');

  function b64(bytes) {
    let s = '';
    const a = new Uint8Array(bytes);
    for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
    return btoa(s);
  }
  function unb64(text) {
    const s = atob(text.trim());
    const a = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return a.buffer;
  }
  function latin1(text) {
    const a = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) a[i] = text.charCodeAt(i) & 0xff;
    return a.buffer;
  }

  function findField(obj, path) {
    let cur = obj;
    for (const part of path.split(/[./]/)) cur = cur && typeof cur === 'object' ? cur[part] : undefined;
    if (typeof cur === 'string') return cur;
    const name = path.split(/[./]/).pop();
    const deep = (o) => {
      if (!o || typeof o !== 'object') return undefined;
      if (typeof o[name] === 'string') return o[name];
      for (const v of Object.values(o)) { const r = deep(v); if (r !== undefined) return r; }
      return undefined;
    };
    return deep(obj);
  }

  function licenceBody(template, challenge) {
    template = template || 'R{SSM}';
    if (template === 'R{SSM}') return challenge;
    const enc = b64(challenge);
    let raw = '';
    new Uint8Array(challenge).forEach((c) => { raw += String.fromCharCode(c); });
    return latin1(template.replace('B{SSM}', enc).replace('b{SSM}', encodeURIComponent(enc)).replace('R{SSM}', raw));
  }

  function licenceResponse(format, data) {
    if (!format || format === 'R') return data;
    if (format === 'B') return unb64(new TextDecoder().decode(data));
    if (format.startsWith('J')) {
      let path = format.slice(1);
      const base64 = path.startsWith('B');
      if (base64) path = path.slice(1);
      const value = findField(JSON.parse(new TextDecoder().decode(data)), path);
      if (value === undefined) throw new Error(`Champ '${path}' absent de la licence`);
      return base64 ? unb64(value) : latin1(value);
    }
    if (format.startsWith('B')) return unb64(new TextDecoder().decode(data));
    return data;
  }

  // Headers JavaScript may set itself; the others go through Electron
  const FORBIDDEN = /^(user-agent|referer|cookie|origin|host|connection|content-length|accept-encoding)$/i;

  /** Changes with each play / stop: what a former stream still reports is ignored. */
  let generation = 0;
  // One change at a time: two players must never be on the same <video>
  let turn = Promise.resolve();
  const inTurn = (work) => { const r = turn.then(work); turn = r.catch(() => {}); return r; };

  async function release() {
    if (shakaPlayer) {
      const old = shakaPlayer;
      shakaPlayer = null;
      try { await old.destroy(); } catch (e) { /* already gone */ }
    }
    const v = video();
    v.removeAttribute('src');
    v.load();
  }

  function stop() {
    generation++;
    return inTurn(release);
  }

  /** Resolves to false when another stream was asked for meanwhile. [onError]: errors while playing. */
  function play(stream, { startAt = null, subtitlesOn = false, onError }) {
    const mine = ++generation;
    return inTurn(async () => {
      if (mine !== generation) return false;
      try {
        await load(stream, startAt, subtitlesOn, (err) => { if (mine === generation) onError(err); }, () => mine === generation);
      } catch (err) {
        if (mine !== generation) return false;
        throw err;
      }
      return mine === generation;
    });
  }

  async function load(stream, startAt, subtitlesOn, onError, current) {
    await release();
    const drm = stream.drm && (stream.drm.license_url || stream.drm.type) ? stream.drm : null;
    if (window.zapette) {
      await window.zapette.setStreamHeaders({
        headers: stream.headers || {},
        licenceUrl: drm ? drm.license_url : '',
        licenceHeaders: drm ? drm.license_headers || {} : {},
      });
    }
    shaka.polyfill.installAll();
    if (!shaka.Player.isBrowserSupported()) throw new Error('Lecteur non pris en charge par ce système.');
    const player = new shaka.Player();
    shakaPlayer = player;
    await player.attach(video());
    player.addEventListener('error', (ev) => {
      // Recoverable: Shaka goes on by itself
      if (ev.detail && ev.detail.severity === shaka.util.Error.Severity.RECOVERABLE) return;
      onError(ev.detail);
    });

    const config = {
      preferredAudio: [{ language: 'fr' }],
      streaming: { bufferingGoal: 20, rebufferingGoal: 2, bufferBehind: 60, retryParameters: { maxAttempts: 3 } },
      manifest: { retryParameters: { maxAttempts: 3 } },
    };
    if (drm && drm.license_url) {
      const keySystem = (drm.type || 'com.widevine.alpha').toLowerCase().includes('playready')
        ? 'com.microsoft.playready' : 'com.widevine.alpha';
      config.drm = { servers: { [keySystem]: drm.license_url } };
    }
    player.configure(config);

    const net = player.getNetworkingEngine();
    net.registerRequestFilter((type, request) => {
      const isLicence = type === shaka.net.NetworkingEngine.RequestType.LICENSE;
      const headers = isLicence && drm ? drm.license_headers || {} : stream.headers || {};
      for (const [k, v] of Object.entries(headers)) {
        if (!FORBIDDEN.test(k) && !(isLicence && /^content-type$/i.test(k) && !v)) request.headers[k] = v;
      }
      if (isLicence && drm) {
        request.body = licenceBody(drm.challenge, request.body);
        if (!Object.keys(request.headers).some((k) => /^content-type$/i.test(k))) {
          request.headers['Content-Type'] = 'application/octet-stream';
        }
      }
    });
    net.registerResponseFilter((type, response) => {
      if (type === shaka.net.NetworkingEngine.RequestType.LICENSE && drm) {
        response.data = licenceResponse(drm.response, response.data);
      }
    });

    const mime = { hls: 'application/x-mpegurl', dash: 'application/dash+xml', ss: 'application/vnd.ms-sstr+xml' }[stream.manifest];
    await player.load(stream.url, startAt, mime || undefined);
    if (!current()) return;
    for (const url of stream.subtitles || []) {
      const ext = url.split('?')[0].toLowerCase();
      const type = ext.endsWith('.srt') ? 'text/srt' : /\.(ttml|xml|dfxp)$/.test(ext) ? 'application/ttml+xml' : 'text/vtt';
      await player.addTextTrackAsync(url, 'fr', 'subtitles', type).catch(() => {});
    }
    showSubtitles(subtitlesOn);
    video().play().catch(() => {});
  }

  // ---------------------------------------------------------------- tracks
  function textTracks() { return shakaPlayer ? shakaPlayer.getTextTracks() : []; }

  /** Shows the French subtitles (or the first ones), or hides them. False when there are none. */
  function showSubtitles(on) {
    const tracks = textTracks();
    if (!shakaPlayer || !tracks.length) return false;
    const usable = tracks.filter((t) => !t.forced);
    const track = (usable.length ? usable : tracks).find((t) => /^fr/i.test(t.language)) || usable[0] || tracks[0];
    shakaPlayer.selectTextTrack(on ? track : null);
    return true;
  }

  /** [{kind: 'audio' | 'text', label, active, select}] for the "Audio et sous-titres" menu. */
  function tracks() {
    if (!shakaPlayer) return [];
    const described = (t) => (t.roles || []).some((r) => /descri/i.test(r)) || (t.accessibilityPurpose && /visually/i.test(t.accessibilityPurpose));
    const name = (t) => (t.label || languageName(t.language)) + (described(t) && !/descri/i.test(t.label || '') ? ' (audiodescription)' : '');
    const player = shakaPlayer;
    const audio = player.getAudioTracks().map((t) => ({ kind: 'audio', label: name(t), active: t.active, select: () => player.selectAudioTrack(t) }));
    const text = textTracks().map((t) => ({ kind: 'text', label: name(t), active: t.active, select: () => player.selectTextTrack(t) }));
    return [...audio, ...text];
  }

  function languageName(code) {
    if (!code || code === 'und') return 'Par défaut';
    if (/^qa[ad]/.test(code)) return 'Audiodescription';
    try {
      const n = new Intl.DisplayNames(['fr'], { type: 'language' }).of(code);
      return n.charAt(0).toUpperCase() + n.slice(1);
    } catch (e) { return code.toUpperCase(); }
  }

  // ------------------------------------------------------------ time-shift
  const isLive = () => !!shakaPlayer && shakaPlayer.isLive();
  /** {start, end} the user can move in, in seconds of the video. */
  function range() {
    if (!shakaPlayer) return { start: 0, end: 0 };
    if (!isLive()) { const d = video().duration; return { start: 0, end: Number.isFinite(d) ? d : 0 }; }
    return shakaPlayer.seekRange();
  }
  const goToLive = () => { if (shakaPlayer) shakaPlayer.goToLive(); };

  /** Short code for the journal and the error box, like on Android. */
  function errorCode(err, url) {
    let host = '?';
    try { host = new URL((err && err.data && err.data[0]) || url).host || '?'; } catch (e) { /* keep ? */ }
    if (!err || !err.code) return `LECTEUR ${host}`;
    const status = err.data && typeof err.data[1] === 'number' ? err.data[1] : '';
    const cat = { 1: 'RÉSEAU', 2: 'TEXTE', 3: 'MÉDIA', 4: 'FORMAT', 5: 'STREAMING', 6: 'DRM', 7: 'LECTEUR', 9: 'STOCKAGE' }[err.category] || 'LECTEUR';
    return `${cat} ${err.code}${status ? ' HTTP ' + status : ''} ${host}`;
  }

  function message(err) {
    const cat = err && err.category;
    if (cat === 6) return 'La protection de cette chaîne a refusé la lecture.';
    if (cat === 1) return 'Le serveur de la chaîne a refusé ou n\'a pas répondu.';
    if (cat === 4) return 'Le flux envoyé par la chaîne n\'est pas lisible.';
    return 'La lecture a échoué.';
  }

  return { play, stop, errorCode, message, tracks, showSubtitles, isLive, range, goToLive };
})();
