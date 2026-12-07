const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { getRgbCompatibility, getG203Status, applyG203Color, shutdownRgb } = require('./rgb-sync');

const gotLock = app.requestSingleInstanceLock();

let cfg = {};
let win = null, linkWin = null, settingsWin = null, rgbTestWin = null, tray = null, dragTimer = null;
let lastSize = { w: 480, h: 240 };

const iconPath = path.join(__dirname, 'icon.png');
const preloadPath = path.join(__dirname, 'preload.js');
const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const fromOverlay = e => !!win && !win.isDestroyed() && e.sender === win.webContents;

function load() { try { cfg = JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch (e) { cfg = {}; } }
function save() {
  try {
    fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
    fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2));
  } catch (e) {}
}

function overlayUrl() {
  const u = new URL(cfg.url);
  u.searchParams.set('app', '1');
  u.hash = '';
  return u.toString();
}

function defaultPos(w) {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width - w - 10, y: wa.y + 10 };
}
function onScreen(x, y) {
  return screen.getAllDisplays().some(d => {
    const b = d.bounds;
    return x >= b.x - 50 && x < b.x + b.width - 50 && y >= b.y - 10 && y < b.y + b.height - 50;
  });
}

function createOverlay() {
  if (win && !win.isDestroyed()) { win.removeAllListeners('closed'); win.close(); }
  const pos = (typeof cfg.x === 'number' && typeof cfg.y === 'number' && onScreen(cfg.x, cfg.y))
    ? { x: cfg.x, y: cfg.y } : defaultPos(lastSize.w);

  win = new BrowserWindow({
    x: pos.x, y: pos.y, width: lastSize.w, height: lastSize.h,
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, show: false, icon: iconPath,
    webPreferences: {
      preload: preloadPath, contextIsolation: true, nodeIntegration: false,
      sandbox: true, backgroundThrottling: false
    }
  });

  win.webContents.setFrameRate(30);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    try { if (new URL(url).origin !== new URL(cfg.url).origin) e.preventDefault(); }
    catch (err) { e.preventDefault(); }
  });
  win.webContents.on('did-fail-load', (e, code, desc, url, isMain) => {
    if (isMain && code !== -3) {
      setTimeout(() => { if (win && !win.isDestroyed()) win.loadURL(overlayUrl()); }, 5000);
    }
  });
  win.on('closed', () => { win = null; });

  win.loadURL(overlayUrl());
  win.showInactive();
}

function openLink() {
  if (linkWin && !linkWin.isDestroyed()) { linkWin.focus(); return; }
  linkWin = new BrowserWindow({
    width: 580, height: 380, resizable: false, autoHideMenuBar: true,
    title: 'Now Playing - conectar', icon: iconPath,
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  linkWin.loadFile(path.join(__dirname, 'link.html'));
  linkWin.on('closed', () => { linkWin = null; });
}

function openRgbTest() {
  if (rgbTestWin && !rgbTestWin.isDestroyed()) { rgbTestWin.show(); rgbTestWin.focus(); return; }
  rgbTestWin = new BrowserWindow({
    width: 470, height: 440, resizable: false, autoHideMenuBar: true,
    title: 'Now Playing — RGB Sync', icon: iconPath, show: false,
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  rgbTestWin.loadFile(path.join(__dirname, 'rgb-test.html'));
  rgbTestWin.once('ready-to-show', () => { if (rgbTestWin && !rgbTestWin.isDestroyed()) { rgbTestWin.show(); rgbTestWin.focus(); } });
  rgbTestWin.on('closed', () => { rgbTestWin = null; });
}

function openSettings() {
  if (!cfg.url) { openLink(); return; }
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 860, height: 900, autoHideMenuBar: true,
    title: 'Now Playing - ajustes', icon: iconPath,
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  const u = new URL(cfg.url);
  u.searchParams.delete('app');
  u.hash = 'ajustes';
  settingsWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  settingsWin.loadURL(u.toString());
  settingsWin.on('closed', () => { settingsWin = null; });
}

/* ---------- IPC ---------- */
ipcMain.on('np:size', (e, w, h) => {
  if (!fromOverlay(e)) return;
  w = clamp(Math.round(+w) || 480, 200, 1800);
  h = clamp(Math.round(+h) || 240, 80, 900);
  lastSize = { w, h };
  const b = win.getBounds();
  win.setBounds({ x: b.x, y: b.y, width: w, height: h });
});

ipcMain.on('np:ignore', (e, ignore) => {
  if (!fromOverlay(e)) return;
  win.setIgnoreMouseEvents(cfg.locked ? true : !!ignore, { forward: true });
});

ipcMain.on('np:dragstart', e => {
  if (!fromOverlay(e) || cfg.locked) return;
  const c = screen.getCursorScreenPoint();
  const b = win.getBounds();
  const dx = c.x - b.x, dy = c.y - b.y;
  clearInterval(dragTimer);
  dragTimer = setInterval(() => {
    if (!win || win.isDestroyed()) { clearInterval(dragTimer); return; }
    const p = screen.getCursorScreenPoint();
    win.setBounds({ x: p.x - dx, y: p.y - dy, width: b.width, height: b.height });
  }, 16);
});

ipcMain.on('np:dragend', e => {
  if (!fromOverlay(e)) return;
  clearInterval(dragTimer); dragTimer = null;
  const [x, y] = win.getPosition();
  cfg.x = x; cfg.y = y; save();
});

ipcMain.on('np:needlink', e => { if (fromOverlay(e)) openSettings(); });

ipcMain.handle('np:rgb:list', async e => {
  if (!rgbTestWin || rgbTestWin.isDestroyed() || e.sender !== rgbTestWin.webContents) return { ok: false, error: 'Solicitud no permitida.' };
  return getG203Status();
});
ipcMain.handle('np:rgb:test', async (e, hex) => {
  if (!rgbTestWin || rgbTestWin.isDestroyed() || e.sender !== rgbTestWin.webContents) return { ok: false, error: 'Solicitud no permitida.' };
  return applyG203Color(hex);
});
ipcMain.handle('np:rgb:apply', async (e, hex) => {
  if (!fromOverlay(e)) return { ok: false, error: 'Solicitud no permitida.' };
  return applyG203Color(hex);
});
ipcMain.handle('np:rgb:settings', e => {
  if (!rgbTestWin || rgbTestWin.isDestroyed() || e.sender !== rgbTestWin.webContents) return false;
  shell.openExternal('ms-settings:personalization-dynamiclighting').catch(() => {});
  return true;
});

ipcMain.handle('np:savelink', async (e, raw) => {
  if (!linkWin || linkWin.isDestroyed() || e.sender !== linkWin.webContents) return { ok: false, error: 'No permitido.' };
  let u;
  try { u = new URL(String(raw).trim()); } catch (err) { return { ok: false, error: 'Eso no parece una dirección.' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'La dirección tiene que empezar con https://' };
  u.searchParams.delete('app'); u.hash = '';
  cfg.url = u.toString(); save();
  setTimeout(() => { if (linkWin && !linkWin.isDestroyed()) linkWin.close(); }, 600);
  if (win && !win.isDestroyed()) win.loadURL(overlayUrl()); else createOverlay();
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close();
  openSettings();
  return { ok: true };
});

// los ajustes de la página se aplican solos al overlay
ipcMain.handle('np:apply', async (e, raw) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) return false;
  try {
    const u = new URL(String(raw)), base = new URL(cfg.url);
    if (u.origin !== base.origin || u.pathname !== base.pathname) return false;
    u.searchParams.delete('app'); u.hash = '';
    cfg.url = u.toString(); save();
    if (win && !win.isDestroyed()) win.loadURL(overlayUrl()); else createOverlay();
    return true;
  } catch (err) { return false; }
});

/* ---------- Bandeja ---------- */
function buildTray() {
  tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }));
  tray.setToolTip('Now Playing');
  const toggle = () => { if (win) { if (win.isVisible()) win.hide(); else win.showInactive(); } };
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'RGB Sync — prueba de color', click: openRgbTest },
    {
      label: 'RGB Sync — diagnóstico',
      click: async () => {
        const status = getRgbCompatibility();
        const result = await dialog.showMessageBox({
          type: 'warning', title: 'Now Playing — RGB Sync',
          message: 'RGB Sync usa los valores locales de Windows Dynamic Lighting para controlar el G203, sin depender de que Now Playing esté en primer plano.',
          detail: 'Windows ' + status.release + ' (build ' + status.build + ')\n\n' + status.reason + '\n\nLa prueba de color está disponible desde el menú RGB Sync — prueba de color.',
          buttons: ['Abrir configuración de iluminación', 'Cerrar'], defaultId: 1, cancelId: 1
        });
        if (result.response === 0) shell.openExternal('ms-settings:personalization-dynamiclighting').catch(() => {});
      }
    },
    { label: 'Ajustes…', click: openSettings },
    { label: 'Mostrar / ocultar overlay', click: toggle },
    {
      label: 'Bloquear (los clics pasan de largo)', type: 'checkbox', checked: !!cfg.locked,
      click: m => { cfg.locked = m.checked; save(); if (win) win.setIgnoreMouseEvents(true, { forward: true }); }
    },
    {
      label: 'Restablecer posición',
      click: () => {
        if (!win) return;
        const p = defaultPos(lastSize.w);
        win.setPosition(p.x, p.y); cfg.x = p.x; cfg.y = p.y; save();
      }
    },
    { label: 'Cambiar la dirección de la página…', click: openLink },
    {
      label: 'Modo compatibilidad (sin aceleración GPU, reinicia)', type: 'checkbox', checked: !!cfg.nogpu,
      click: m => { cfg.nogpu = m.checked; save(); app.relaunch(); app.exit(0); }
    },
    {
      label: 'Iniciar con Windows', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: m => app.setLoginItemSettings({ openAtLogin: m.checked })
    },
    { type: 'separator' },
    { label: 'Salir', click: () => app.quit() }
  ]));
  tray.on('click', toggle);
  tray.on('double-click', openSettings);
}

/* ---------- Arranque ---------- */
if (!gotLock) {
  app.quit();
} else {
  app.setAppUserModelId('com.elpibearanita.nowplaying');
  app.on('second-instance', () => { if (win && !win.isDestroyed()) win.showInactive(); else openSettings(); });
  app.on('window-all-closed', () => { /* sigue vivo en la bandeja */ });
  app.on('before-quit', shutdownRgb);
  load();
  if (cfg.nogpu) app.disableHardwareAcceleration();
  app.whenReady().then(() => {
    load();
    buildTray();
    if (cfg.url) createOverlay(); else openLink();
    if (process.argv.includes('--rgb-test')) openRgbTest();
  });
}