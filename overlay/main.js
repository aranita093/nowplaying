const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, shell, session } = require('electron');
const path = require('path');
const fs = require('fs');

const gotLock = app.requestSingleInstanceLock();

let cfg = {};
let win = null, linkWin = null, tray = null, dragTimer = null;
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

ipcMain.on('np:needlink', e => { if (fromOverlay(e)) openLink(); });

ipcMain.handle('np:savelink', async (e, raw) => {
  if (!linkWin || linkWin.isDestroyed() || e.sender !== linkWin.webContents) return { ok: false, error: 'No permitido.' };
  let u;
  try { u = new URL(String(raw).trim()); } catch (err) { return { ok: false, error: 'Eso no parece un link.' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'El link tiene que empezar con https://' };
  if (!u.searchParams.get('cid') || !u.searchParams.get('rt')) {
    return { ok: false, error: 'Ese link no trae la sesión de Spotify. Conectá en la página de ajustes y copiá el link que se genera abajo.' };
  }
  u.searchParams.delete('app'); u.hash = '';
  cfg.url = u.toString(); save();
  await session.defaultSession.clearStorageData();
  setTimeout(() => { if (linkWin && !linkWin.isDestroyed()) linkWin.close(); }, 600);
  createOverlay();
  return { ok: true };
});

/* ---------- Bandeja ---------- */
function buildTray() {
  tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }));
  tray.setToolTip('Now Playing');
  const toggle = () => { if (win) { if (win.isVisible()) win.hide(); else win.showInactive(); } };
  tray.setContextMenu(Menu.buildFromTemplate([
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
    { label: 'Cambiar link de Spotify…', click: openLink },
    {
      label: 'Iniciar con Windows', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: m => app.setLoginItemSettings({ openAtLogin: m.checked })
    },
    { type: 'separator' },
    { label: 'Salir', click: () => app.quit() }
  ]));
  tray.on('click', toggle);
}

/* ---------- Arranque ---------- */
if (!gotLock) {
  app.quit();
} else {
  app.setAppUserModelId('com.elpibearanita.nowplaying');
  app.on('second-instance', () => { if (win && !win.isDestroyed()) win.showInactive(); else openLink(); });
  app.on('window-all-closed', () => { /* sigue vivo en la bandeja */ });
  app.whenReady().then(() => {
    load();
    buildTray();
    if (cfg.url) createOverlay(); else openLink();
  });
}
