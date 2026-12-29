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

  async function stop() {
    if (shakaPlayer) {
      try { await shakaPlayer.destroy(); } catch (e) { /* already gone */ }
      shakaPlayer = null;
    }
    const v = video();
    v.removeAttribute('src');
    v.load();
  }

  async function play(stream, onError) {
    await stop();
    const drm = stream.drm && stream.drm.license_url ? stream.drm : (stream.drm && stream.drm.type ? stream.drm : null);
    if (window.zapette) {
      await window.zapette.setStreamHeaders({
        headers: stream.headers || {},
        licenceUrl: drm ? drm.license_url : '',
        licenceHeaders: drm ? drm.license_headers || {} : {},
      });
    }
    shaka.polyfill.installAll();
    if (!shaka.Player.isBrowserSupported()) throw new Error('Lecteur non pris en charge par ce système.');
    shakaPlayer = new shaka.Player();
    await shakaPlayer.attach(video());
    shakaPlayer.addEventListener('error', (ev) => onError(ev.detail));

    const config = {
      streaming: { bufferingGoal: 20, rebufferingGoal: 2, retryParameters: { maxAttempts: 3 } },
      manifest: { retryParameters: { maxAttempts: 3 } },
    };
    if (drm) {
      const keySystem = (drm.type || 'com.widevine.alpha').toLowerCase().includes('playready')
        ? 'com.microsoft.playready' : 'com.widevine.alpha';
      config.drm = { servers: { [keySystem]: drm.license_url } };
    }
    shakaPlayer.configure(config);

    const net = shakaPlayer.getNetworkingEngine();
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
    await shakaPlayer.load(stream.url, null, mime || undefined);
    video().play().catch(() => {});
  }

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

  return { play, stop, errorCode, message };
})();
