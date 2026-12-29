// Build check: looks into the running app (--remote-debugging-port=9333) and closes it.
const PORT = 9333;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function page() {
  for (let i = 0; i < 90; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const p = list.find((x) => x.type === 'page' && x.url.startsWith('http://127.0.0.1'));
      if (p) return p.webSocketDebuggerUrl;
    } catch (e) { /* not started yet */ }
    await wait(2000);
  }
  throw new Error('La fenêtre ne s\'est pas ouverte.');
}

(async () => {
  const ws = new WebSocket(await page());
  await new Promise((r, no) => { ws.onopen = r; ws.onerror = no; });
  let id = 0;
  const run = (expression) => new Promise((resolve, reject) => {
    const mine = ++id;
    const on = (m) => {
      const d = JSON.parse(m.data);
      if (d.id !== mine) return;
      ws.removeEventListener('message', on);
      const r = d.result || {};
      if (r.exceptionDetails) reject(new Error(JSON.stringify(r.exceptionDetails).slice(0, 500))); else resolve(r.result && r.result.value);
    };
    ws.addEventListener('message', on);
    ws.send(JSON.stringify({ id: mine, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  let cards = 0;
  for (let i = 0; i < 60 && cards < 20; i++) { cards = await run('document.querySelectorAll("#view .card").length'); await wait(2000); }
  console.log('version :', await run('updates.version'), '| cartes :', cards);
  if (cards < 20) throw new Error('Pas de chaînes : ' + await run('document.querySelector("#view").innerText.slice(0, 500)'));
  const drm = await run(`navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.64001f"', robustness: 'SW_SECURE_CRYPTO' }] }])
    .then((a) => a.createMediaKeys()).then(() => 'ok', (e) => String(e))`);
  console.log('Widevine :', drm);
  console.log('mise à jour :', JSON.stringify(await run('api("app/latest").catch((e) => String(e))')));
  if (drm !== 'ok') throw new Error('Widevine absent.');
  const wanted = require('./package.json').version;
  const seen = await run('window.zapette ? window.zapette.version() : "pas de pont"');
  console.log('version attendue :', wanted, '| donnée par la fenêtre :', JSON.stringify(seen), '| dans l\'interface :', JSON.stringify(await run('updates.version')), '|', await run('location.href'));
  if (seen !== wanted) throw new Error('L\'appli ne connaît pas sa version.');
  await run('window.close()').catch(() => {});
  process.exit(0);
})().catch((e) => { console.error(e.message || e); process.exit(1); });
