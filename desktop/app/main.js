/*
 * Zapette for Windows: the window.
 *
 * - starts the local server (desktop/backend), which runs Catch-up TV & More;
 * - opens the interface it serves, in Electron for Content Security (castlabs):
 *   Chromium with Widevine, needed by the protected channels (M6, TF1…);
 * - adds to the video requests the headers a web page may not set itself
 *   (User-Agent, Referer, Cookie…), given by the add-on with each stream.
 */
const { app, BrowserWindow, components, ipcMain, session, shell } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const readline = require('readline');

let backend = null;
let backendUrl = '';
let win = null;

// Headers of the stream being played: { headers, licenceUrl, licenceHeaders }
let streamRules = { headers: {}, licenceUrl: '', licenceHeaders: {} };

function backendCommand() {
  if (app.isPackaged) {
    // Installed: a private Python (python.org's embeddable build) and the server's files
    const dir = path.join(process.resourcesPath, 'backend');
    return { cmd: path.join(dir, 'python', 'python.exe'), args: ['-X', 'utf8', '-u', path.join(dir, 'server.py')] };
  }
  // Development: the Python server of the repository
  const py = process.env.ZAPETTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  return { cmd: py, args: [path.join(__dirname, '..', 'backend', 'server.py')] };
}

function startBackend() {
  return new Promise((resolve, reject) => {
    const { cmd, args } = backendCommand();
    backend = spawn(cmd, [...args, '--port', '0'], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
    const timer = setTimeout(() => reject(new Error('Le moteur de Zapette ne répond pas.')), 60000);
    readline.createInterface({ input: backend.stdout }).on('line', (line) => {
      const m = /^ZAPETTE_PORT=(\d+)/.exec(line);
      if (m) { clearTimeout(timer); resolve(`http://127.0.0.1:${m[1]}`); }
    });
    backend.stderr.on('data', (d) => process.stderr.write(d));
    backend.on('error', (e) => { clearTimeout(timer); reject(e); });
    backend.on('exit', (code) => { if (code && !app.isQuitting) console.error('backend exited', code); });
  });
}

// A browser-like User-Agent is kept as Chromium's own (it matches the connection);
// others (apps, "Kodi"…) are what the channel expects and are sent.
function wantedUserAgent(ua) {
  return ua && !/^Mozilla\//.test(ua) ? ua : null;
}

function installHeaderRules() {
  const ses = session.defaultSession;
  ses.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    const headers = details.requestHeaders;
    if (backendUrl && details.url.startsWith(backendUrl)) return callback({ requestHeaders: headers });
    const isLicence = streamRules.licenceUrl && details.url.split('?')[0] === streamRules.licenceUrl.split('?')[0];
    const extra = isLicence ? { ...streamRules.headers, ...streamRules.licenceHeaders } : streamRules.headers;
    for (const [k, v] of Object.entries(extra || {})) {
      if (/^user-agent$/i.test(k)) {
        const ua = wantedUserAgent(v);
        if (ua) headers['User-Agent'] = ua;
      } else if (/^(referer|cookie|origin)$/i.test(k)) {
        for (const h of Object.keys(headers)) if (h.toLowerCase() === k.toLowerCase()) delete headers[h];
        if (v) headers[k] = v;
      } else if (!/^(host|content-length|connection)$/i.test(k) && !(k in headers)) {
        headers[k] = v;
      }
    }
    callback({ requestHeaders: headers });
  });
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 860, minWidth: 900, minHeight: 560,
    backgroundColor: '#0b0d12', title: 'Zapette', autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The channels' servers do not allow other sites to read their streams (CORS):
      // this window only shows Zapette's own interface, served by 127.0.0.1
      webSecurity: false,
    },
  });
  // Links to other sites open in the usual browser, never inside Zapette
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(backendUrl)) { e.preventDefault(); shell.openExternal(url); } });
  await win.loadURL(backendUrl + '/');
}

ipcMain.handle('zapette:set-stream-headers', (_e, rules) => {
  streamRules = {
    headers: (rules && rules.headers) || {},
    licenceUrl: (rules && rules.licenceUrl) || '',
    licenceHeaders: (rules && rules.licenceHeaders) || {},
  };
  return true;
});

// One Zapette at a time
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

  // Chromium's own User-Agent, without "Electron/…" or "zapette/…" (some sites refuse them)
  app.userAgentFallback = app.userAgentFallback.replace(/\s(Electron|zapette)\/\S+/gi, '');

  app.whenReady().then(async () => {
    try {
      await components.whenReady();   // Widevine (castlabs)
    } catch (e) {
      console.error('Widevine indisponible', e);
    }
    try {
      backendUrl = await startBackend();
    } catch (e) {
      const { dialog } = require('electron');
      dialog.showErrorBox('Zapette', 'Zapette n\'a pas pu démarrer son moteur : ' + e.message);
      app.quit();
      return;
    }
    installHeaderRules();
    await createWindow();
  });
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  app.isQuitting = true;
  if (backend) backend.kill();
});
