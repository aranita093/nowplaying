const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, shell, dialog, powerMonitor, session, desktopCapturer } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { execFile, spawn } = require('child_process');
const { getRgbCompatibility, getG203Status, refreshG203Connection, applyG203Color, recoverG203Color, recoverG203Palette, applyG203Palette, shutdownRgb, getG203LampDetails, setG203LampColorForIndex, setG203LampArrayUniformColor } = require('./rgb-sync');
const { autoUpdater } = require('electron-updater');

// La compilaciÃ³n MSIX de prueba debe poder convivir con la instalaciÃ³n normal.
// Electron deriva el mutex de instancia Ãºnica de userData; aislarlo evita que
// la copia empaquetada se cierre al detectar el NowPlaying instalado.
const isLampArrayMsixTest = process.execPath.toLowerCase().includes('windowsapps') &&
  process.execPath.toLowerCase().includes('lamparraytest');
if (isLampArrayMsixTest) {
  app.setPath('userData', path.join(app.getPath('appData'), 'NowPlayingOverlay-LampArrayTest'));
}

const gotLock = app.requestSingleInstanceLock();

let cfg = {};
let win = null, linkWin = null, settingsWin = null, rgbTestWin = null, updaterWin = null, xpWin = null, hubWin = null, tray = null, dragTimer = null;
let lastSize = { w: 480, h: 240 };
let lastRgbHex = null;
let lastRgbPalette = null;
let lastRgbPaletteRequestId = 0;
let rgbPaletteQueue = Promise.resolve();
let rgbRecoveryTimer = null;
let rgbRecoveryRunning = false;
let rgbConnectionTimer = null;
let rgbConnectionCheckRunning = false;
let rgbDeviceConnected = null;

const iconPath = path.join(__dirname, 'icon.png');
const preloadPath = path.join(__dirname, 'preload.js');
const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const fromOverlay = e => !!win && !win.isDestroyed() && e.sender === win.webContents;
const fromHub = e => !!hubWin && !hubWin.isDestroyed() && e.sender === hubWin.webContents;


function runAccentPowerShell(script) {
  const encoded = Buffer.from(String(script), 'utf16le').toString('base64');
  return new Promise((resolve, reject) => execFile('powershell.exe',
    ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',encoded],
    { encoding:'utf8', windowsHide:true, timeout:12000, maxBuffer:256*1024 },
    (error, stdout, stderr) => error ? reject(new Error((stderr || error.message).trim())) : resolve(String(stdout || '').trim())
  ));
}
async function readWindowsAccent() {
  const script = "$d='HKCU:\\Software\\Microsoft\\Windows\\DWM';$p='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';$e='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Accent';$dv=Get-ItemProperty -LiteralPath $d -ErrorAction SilentlyContinue;$pv=Get-ItemProperty -LiteralPath $p -ErrorAction SilentlyContinue;$ev=Get-ItemProperty -LiteralPath $e -ErrorAction SilentlyContinue;$cv=Get-ItemProperty -LiteralPath 'HKCU:\\Control Panel\\Desktop' -ErrorAction SilentlyContinue;$o=[ordered]@{accent=$null;menu=$null;prevalence=$null;personalizePrevalence=$null;explorerMenu=$null;startMenu=$null;palette=$null;autoColorization=$null};foreach($pair in @(@('accent',$dv,'AccentColor'),@('menu',$dv,'AccentColorMenu'),@('prevalence',$dv,'ColorPrevalence'),@('personalizePrevalence',$pv,'ColorPrevalence'),@('explorerMenu',$ev,'AccentColorMenu'),@('startMenu',$ev,'StartColorMenu'),@('palette',$ev,'AccentPalette'),@('autoColorization',$cv,'AutoColorization'))){$n=$pair[0];$obj=$pair[1];$prop=$pair[2];if($null -ne $obj -and $obj.PSObject.Properties[$prop]){$v=$obj.$prop;if($v -is [byte[]]){$o[$n]=[Convert]::ToBase64String($v)}else{$o[$n]=[string]$v}}};$o|ConvertTo-Json -Compress";
  return JSON.parse(await runAccentPowerShell(script));
}
// Escritor persistente del acento de Windows. El mÃ©todo anterior lanzaba un PowerShell nuevo por canciÃ³n
// y compilaba C# con Add-Type cada vez (lento en un Celeron, con un tiempo mÃ¡ximo de 12 s): si se cortaba,
// el Registro quedaba escrito pero el aviso que repinta la barra de tareas nunca llegaba.
// AcÃ¡ el tipo se compila UNA vez y cada pedido escribe el Registro y avisa a Windows en el acto.
const ACCENT_WORKER_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$d='HKCU:\Software\Microsoft\Windows\DWM'; $p='HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'; $e='HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Accent'; $c='HKCU:\Control Panel\Desktop'
foreach($k in @($d,$p,$e)){ if(!(Test-Path $k)){ New-Item -Path $k -Force | Out-Null } }
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class NpThemeBroadcast{[DllImport("user32.dll",SetLastError=true,CharSet=CharSet.Auto)]public static extern IntPtr SendMessageTimeout(IntPtr hWnd,uint Msg,UIntPtr wParam,string lParam,uint flags,uint timeout,out UIntPtr result);[DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)]public static extern IntPtr FindWindow(string lpClassName,string lpWindowName);}'
# SetUserColorPreference (uxtheme.dll, ordinal 122, API interna): es la que usa Configuración y deja al sistema,
# la barra de tareas y Edge con el mismo color. Si no existe o falla, se usa el Registro como antes.
$npUx = $true
try {
  Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;[StructLayout(LayoutKind.Sequential)]public struct NpPref{public uint crStartColor;public uint crAccentColor;}public static class NpUx{[DllImport("uxtheme.dll",EntryPoint="#122")]public static extern int SetUserColorPreference(ref NpPref p,[MarshalAs(UnmanagedType.Bool)]bool force);}'
} catch { $npUx = $false }
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $req = ConvertFrom-Json -InputObject $line
    $v = [uint32]$req.value
    $ux = 'registry'
    $taskbarSent = [IntPtr]::Zero
    $broadcastSent = [IntPtr]::Zero
    $taskbarError = 0
    $broadcastError = 0
    $taskbarAttempts = 0
    if ($npUx) {
      try {
        New-ItemProperty -LiteralPath $d -Name ColorPrevalence -PropertyType DWord -Force -Value 1 | Out-Null
        New-ItemProperty -LiteralPath $p -Name ColorPrevalence -PropertyType DWord -Force -Value 1 | Out-Null
        if ($req.autoOff) { New-ItemProperty -LiteralPath $c -Name AutoColorization -PropertyType DWord -Force -Value ([uint32]0) | Out-Null }
        $pref = New-Object NpPref
        $pref.crStartColor = $v
        $pref.crAccentColor = $v
        $hr = [NpUx]::SetUserColorPreference([ref]$pref, $true)
        if ($hr -eq 0) { $ux = 'uxtheme' }
      } catch { $ux = 'registry' }
    }
    if ($ux -ne 'uxtheme') {
    New-ItemProperty -LiteralPath $d -Name AccentColor -PropertyType DWord -Force -Value $v | Out-Null
    New-ItemProperty -LiteralPath $d -Name AccentColorMenu -PropertyType DWord -Force -Value $v | Out-Null
    New-ItemProperty -LiteralPath $d -Name ColorPrevalence -PropertyType DWord -Force -Value 1 | Out-Null
    New-ItemProperty -LiteralPath $p -Name ColorPrevalence -PropertyType DWord -Force -Value 1 | Out-Null
    New-ItemProperty -LiteralPath $e -Name AccentColorMenu -PropertyType DWord -Force -Value $v | Out-Null
    New-ItemProperty -LiteralPath $e -Name StartColorMenu -PropertyType DWord -Force -Value $v | Out-Null
    $pal = [Convert]::FromBase64String([string]$req.palette)
    New-ItemProperty -LiteralPath $e -Name AccentPalette -PropertyType Binary -Force -Value $pal | Out-Null
    if ($req.autoOff) { New-ItemProperty -LiteralPath $c -Name AutoColorization -PropertyType DWord -Force -Value ([uint32]0) | Out-Null }
    $r = [UIntPtr]::Zero
    $taskbar = [NpThemeBroadcast]::FindWindow('Shell_TrayWnd', $null)
    $taskbarSent = [IntPtr]::Zero
    $taskbarError = 0
    $taskbarAttempts = 0
    # Reintentar la notificaciÃ³n directa hasta 3 veces si Explorer no responde.
    if ($taskbar -ne [IntPtr]::Zero) {
      for ($attempt = 1; $attempt -le 3; $attempt++) {
        $taskbarAttempts = $attempt
        $r = [UIntPtr]::Zero
        $taskbarSent = [NpThemeBroadcast]::SendMessageTimeout($taskbar, 0x001A, [UIntPtr]::Zero, 'ImmersiveColorSet', 2, 500, [ref]$r)
        if ($taskbarSent -ne [IntPtr]::Zero) { $taskbarError = 0; break }
        $taskbarError = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        if ($attempt -lt 3) { Start-Sleep -Milliseconds 150 }
      }
    } else {
      $taskbarAttempts = 3
      $taskbarError = 1400
    }
    $r = [UIntPtr]::Zero
    $broadcastSent = [NpThemeBroadcast]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'ImmersiveColorSet', 2, 500, [ref]$r)
    $broadcastError = 0
    if ($broadcastSent -eq [IntPtr]::Zero) { $broadcastError = [Runtime.InteropServices.Marshal]::GetLastWin32Error() }
    }
    $sw.Stop()
    [Console]::Out.WriteLine('OK|' + $req.id + '|' + $sw.ElapsedMilliseconds + '|' + $taskbarSent.ToInt64() + '|' + $broadcastSent.ToInt64() + '|' + $taskbarError + '|' + $broadcastError + '|' + $taskbarAttempts + '|' + $ux)
  } catch {
    [Console]::Out.WriteLine('ERR|' + $req.id + '|' + ($_.Exception.Message -replace '[\r\n]+', ' '))
  }
}`;
let accentWorker = null;
let accentSeq = 0;
let accentWarm = false;
const accentPending = new Map();
function stopAccentWorker(error) {
  if (!accentWorker) return;
  const proc = accentWorker;
  accentWorker = null;
  accentWarm = false;
  for (const [id, pending] of accentPending) {
    clearTimeout(pending.timer);
    pending.reject(error || new Error('El escritor del acento de Windows se cerrÃ³.'));
    accentPending.delete(id);
  }
  try { proc.kill(); } catch (e) {}
}
function ensureAccentWorker() {
  if (accentWorker && !accentWorker.killed) return accentWorker;
  const encoded = Buffer.from(ACCENT_WORKER_SCRIPT, 'utf16le').toString('base64');
  const proc = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
  });
  accentWorker = proc;
  let output = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', chunk => {
    output += chunk;
    let index;
    while ((index = output.indexOf('\n')) >= 0) {
      const line = output.slice(0, index).trim();
      output = output.slice(index + 1);
      if (!line) continue;
      const parts = line.split('|');
      const pending = accentPending.get(parts[1]);
      if (!pending) continue;
      clearTimeout(pending.timer);
      accentPending.delete(parts[1]);
      if (parts[0] === 'OK') { accentWarm = true; pending.resolve({ durationMs: Number(parts[2]) || null, taskbarResult: parts[3] || null, broadcastResult: parts[4] || null, taskbarError: parts[5] || null, broadcastError: parts[6] || null, taskbarAttempts: Number(parts[7]) || 1, colorApi: parts[8] || 'registry' }); }
      else pending.reject(new Error(parts.slice(2).join('|') || 'Error escribiendo el acento.'));
    }
  });
  proc.stderr.on('data', () => {});
  proc.stdin.on('error', () => {});
  proc.on('error', error => { if (accentWorker === proc) stopAccentWorker(error); });
  proc.on('close', code => { if (accentWorker === proc) stopAccentWorker(new Error('El escritor del acento terminÃ³ (' + code + ').')); });
  return proc;
}
function writeAccentWithWorker(payload) {
  return new Promise((resolve, reject) => {
    let proc;
    try { proc = ensureAccentWorker(); } catch (error) { reject(error); return; }
    const id = String(++accentSeq);
    // El primer pedido espera ademÃ¡s la compilaciÃ³n inicial del tipo.
    const timer = setTimeout(() => {
      accentPending.delete(id);
      reject(new Error('Windows tardÃ³ demasiado en aplicar el acento.'));
    }, accentWarm ? 15000 : 40000);
    accentPending.set(id, { resolve, reject, timer });
    proc.stdin.write(JSON.stringify({ id, ...payload }) + '\n', error => {
      if (!error) return;
      clearTimeout(timer);
      accentPending.delete(id);
      reject(error);
    });
  });
}
async function applyWindowsAccent(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!match) throw new Error('Color invÃ¡lido.');
  const raw = match[1], r=parseInt(raw.slice(0,2),16), g=parseInt(raw.slice(2,4),16), b=parseInt(raw.slice(4,6),16);
  const abgr = (0xff000000 | (b<<16) | (g<<8) | r) >>> 0;
  const palette = Array.from({ length: 8 }, () => [r, g, b, 255]).flat();
  const paletteLiteral = palette.join(',');
  const script = "$d='HKCU:\\Software\\Microsoft\\Windows\\DWM';$p='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';$e='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Accent';foreach($k in @($d,$p,$e)){if(!(Test-Path $k)){New-Item -Path $k -Force|Out-Null}};$v="+abgr+";New-ItemProperty -LiteralPath $d -Name AccentColor -PropertyType DWord -Force -Value $v|Out-Null;New-ItemProperty -LiteralPath $d -Name AccentColorMenu -PropertyType DWord -Force -Value $v|Out-Null;New-ItemProperty -LiteralPath $d -Name ColorPrevalence -PropertyType DWord -Force -Value 1|Out-Null;New-ItemProperty -LiteralPath $p -Name ColorPrevalence -PropertyType DWord -Force -Value 1|Out-Null;New-ItemProperty -LiteralPath $e -Name AccentColorMenu -PropertyType DWord -Force -Value $v|Out-Null;New-ItemProperty -LiteralPath $e -Name StartColorMenu -PropertyType DWord -Force -Value $v|Out-Null;$palette=[byte[]]@("+paletteLiteral+");New-ItemProperty -LiteralPath $e -Name AccentPalette -PropertyType Binary -Force -Value $palette|Out-Null;Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class NpThemeBroadcast{[DllImport(\"user32.dll\",SetLastError=true,CharSet=CharSet.Auto)]public static extern IntPtr SendMessageTimeout(IntPtr hWnd,uint Msg,UIntPtr wParam,string lParam,uint flags,uint timeout,out UIntPtr result);}';$r=[UIntPtr]::Zero;[NpThemeBroadcast]::SendMessageTimeout([IntPtr]0xffff,0x001A,[UIntPtr]::Zero,'ImmersiveColorSet',2,1500,[ref]$r)|Out-Null";
  // Desactivar "elegir el acento desde el fondo" solo si ya quedÃ³ respaldado el valor original
  // (asÃ­ se puede restaurar). Si no, Windows podrÃ­a reemplazar nuestro color por el del fondo de pantalla.
  const autoOff = !!(cfg.windowsAccentBackup && Object.prototype.hasOwnProperty.call(cfg.windowsAccentBackup, 'autoColorization'));
  const startedAt = Date.now();
  let method = 'persistent-worker';
  let workerResult = null;
  try {
    workerResult = await writeAccentWithWorker({ value: abgr, palette: Buffer.from(palette).toString('base64'), autoOff });
  } catch (workerError) {
    method = 'fallback-powershell';
    console.warn('[Windows Accent] FallÃ³ el escritor persistente; se usa el mÃ©todo de un solo uso:', workerError);
    stopAccentWorker(workerError);
    await runAccentPowerShell(script);
  }
  cfg.windowsAccentLast = '#'+raw.toUpperCase(); save();
  return { method, workerDurationMs: workerResult?.durationMs || null, taskbarResult: workerResult?.taskbarResult || null, broadcastResult: workerResult?.broadcastResult || null, taskbarError: workerResult?.taskbarError || null, broadcastError: workerResult?.broadcastError || null, colorApi: workerResult?.colorApi || null, taskbarAttempts: workerResult?.taskbarAttempts || null, totalMs: Date.now() - startedAt };
}
// Windows puede tardar varios segundos en aplicar el acento. Serializamos los cambios
// y conservamos solamente el mÃ¡s reciente pendiente para que una canciÃ³n vieja
// nunca termine dejando la barra con un color distinto al del G203.
let queuedWindowsAccent = null;
let applyingWindowsAccent = false;
let latestWindowsAccentRequestId = 0;
function queueWindowsAccent(hex, requestId) {
  return new Promise((resolve, reject) => {
    const id = Number(requestId) || 0;
    if (id && id < latestWindowsAccentRequestId) { resolve({ superseded: true }); return; }
    if (id) latestWindowsAccentRequestId = id;
    if (queuedWindowsAccent) queuedWindowsAccent.resolve({ superseded: true });
    queuedWindowsAccent = { hex, requestId: id, resolve, reject };
    drainWindowsAccentQueue();
  });
}
async function drainWindowsAccentQueue() {
  if (applyingWindowsAccent) return;
  applyingWindowsAccent = true;
  try {
    while (queuedWindowsAccent) {
      const current = queuedWindowsAccent;
      queuedWindowsAccent = null;
      try {
        const applied = await applyWindowsAccent(current.hex);
        current.resolve({ ok: true, ...applied });
      } catch (error) {
        current.reject(error);
      }
    }
  } finally {
    applyingWindowsAccent = false;
    if (queuedWindowsAccent) drainWindowsAccentQueue();
  }
}

async function restoreWindowsAccent() {
  const backup = cfg.windowsAccentBackup;
  if (!backup) return;
  const encodedBackup = JSON.stringify(JSON.stringify(backup));
  const script = "$b="+encodedBackup+"|ConvertFrom-Json;$c='HKCU:\\Control Panel\\Desktop';$d=\'HKCU:\\Software\\Microsoft\\Windows\\DWM';$p='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';$e='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Accent';foreach($k in @($d,$p,$e)){if(!(Test-Path $k)){New-Item -Path $k -Force|Out-Null}};foreach($pair in @(@($d,'AccentColor','accent'),@($d,'AccentColorMenu','menu'),@($d,'ColorPrevalence','prevalence'),@($p,'ColorPrevalence','personalizePrevalence'),@($e,'AccentColorMenu','explorerMenu'),@($e,'StartColorMenu','startMenu'),@($c,'AutoColorization','autoColorization'))){$key=[string]$pair[2];if($b.PSObject.Properties[$key]){$v=$b.$key;if($null -eq $v){Remove-ItemProperty -LiteralPath $pair[0] -Name $pair[1] -ErrorAction SilentlyContinue}else{New-ItemProperty -LiteralPath $pair[0] -Name $pair[1] -PropertyType DWord -Force -Value ([uint32]$v)|Out-Null}}};if($b.PSObject.Properties['palette']){if($null -eq $b.palette){Remove-ItemProperty -LiteralPath $e -Name AccentPalette -ErrorAction SilentlyContinue}else{$bytes=[Convert]::FromBase64String([string]$b.palette);New-ItemProperty -LiteralPath $e -Name AccentPalette -PropertyType Binary -Force -Value $bytes|Out-Null}};Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class NpThemeBroadcast{[DllImport(\"user32.dll\",SetLastError=true,CharSet=CharSet.Auto)]public static extern IntPtr SendMessageTimeout(IntPtr hWnd,uint Msg,UIntPtr wParam,string lParam,uint flags,uint timeout,out UIntPtr result);}';$r=[UIntPtr]::Zero;[NpThemeBroadcast]::SendMessageTimeout([IntPtr]0xffff,0x001A,[UIntPtr]::Zero,'ImmersiveColorSet',2,1500,[ref]$r)|Out-Null";
  await runAccentPowerShell(script);
  cfg.windowsAccentEnabled = false; cfg.windowsAccentBackup = null; save();
}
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
  // Evita que Chromium reutilice el HTML anterior al aplicar ajustes desde la otra ventana.
  u.searchParams.set('_npv', String(Date.now()));
  u.hash = '';
  return u.toString();
}

// Spotify OAuth returns to this loopback address after authentication in the system browser.
const SPOTIFY_REDIRECT = 'http://127.0.0.1:43821/callback';
let spotifyAuthPending = false;
function waitForSpotifyCallback(authUrl) {
  return new Promise((resolve, reject) => {
    if (spotifyAuthPending) return reject(new Error('Ya hay un inicio de sesiÃ³n de Spotify en curso.'));
    spotifyAuthPending = true;
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      spotifyAuthPending = false;
      clearTimeout(timeout);
      try { server.close(); } catch (e) {}
      if (err) reject(err); else resolve(value);
    };
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, SPOTIFY_REDIRECT);
      if (url.pathname !== '/callback') { res.writeHead(404); res.end('Not found'); return; }
      const result = { code: url.searchParams.get('code'), state: url.searchParams.get('state'), error: url.searchParams.get('error') };
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('<!doctype html><html><head><meta charset="utf-8"><title>NowPlaying</title></head><body style="font:16px system-ui;text-align:center;padding:48px"><h2>Spotify conectado</h2><p>VolvÃ© a NowPlaying. Ya podÃ©s cerrar esta pestaÃ±a.</p></body></html>');
      finish(null, result);
    });
    const timeout = setTimeout(() => finish(new Error('Se agotÃ³ el tiempo para iniciar sesiÃ³n.')), 5 * 60 * 1000);
    server.on('error', err => finish(new Error('No se pudo iniciar el retorno de Spotify: ' + err.message)));
    server.listen(43821, '127.0.0.1', async () => {
      try { await shell.openExternal(authUrl); }
      catch (err) { finish(new Error('No se pudo abrir el navegador predeterminado: ' + err.message)); }
    });
  });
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

function openXpCenter() {
  if (xpWin && !xpWin.isDestroyed()) { xpWin.show(); xpWin.focus(); return; }
  xpWin = new BrowserWindow({ width: 1120, height: 820, minWidth: 680, minHeight: 600, autoHideMenuBar: true, backgroundColor: '#090b10', title: 'NowPlaying XP â€” Centro musical', show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const base = cfg.url ? new URL('arcade.html', cfg.url).toString() : 'https://aranita093.github.io/nowplaying/arcade.html';
  xpWin.loadURL(base);
  xpWin.once('ready-to-show', () => { if (xpWin && !xpWin.isDestroyed()) xpWin.show(); });
  xpWin.on('closed', () => { xpWin = null; });
}

function openControlCenter(targetTab = 'home') {
  // Los eventos de Electron pueden pasar un objeto como primer argumento.
  if (typeof targetTab !== 'string') targetTab = 'home';
  const restoreOverlayZOrder = () => {
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(true, 'screen-saver');
  };
  const navigate = () => {
    if (hubWin && !hubWin.isDestroyed() && targetTab) {
      hubWin.webContents.send('np:hub:navigate', targetTab);
    }
  };
  if (hubWin && !hubWin.isDestroyed()) {
    hubWin.setAlwaysOnTop(true, 'screen-saver');
    hubWin.show();
    hubWin.focus();
    if (hubWin.webContents.isLoading()) hubWin.webContents.once('did-finish-load', navigate);
    else navigate();
    return;
  }

  // El reproductor flotante usa el nivel screen-saver. Si queda por encima
  // del Centro de control, sus zonas transparentes pueden tragarse los clics
  // en algunas configuraciones de Windows. Bajarlo mientras el hub está abierto
  // garantiza que los controles reciban interacción real.
  if (win && !win.isDestroyed()) win.setAlwaysOnTop(false);

  hubWin = new BrowserWindow({
    width: 1040, height: 760, minWidth: 760, minHeight: 600,
    autoHideMenuBar: true, title: 'NowPlaying â€” Centro de control',
    icon: iconPath, backgroundColor: '#090b0f', show: false,
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  hubWin.loadFile(path.join(__dirname, 'control-center.html'));
  hubWin.webContents.once('did-finish-load', navigate);
  hubWin.once('ready-to-show', () => {
    if (hubWin && !hubWin.isDestroyed()) {
      hubWin.setAlwaysOnTop(true, 'screen-saver');
      hubWin.show();
      hubWin.focus();
    }
  });
  hubWin.on('closed', () => {
    hubWin = null;
    restoreOverlayZOrder();
  });
}

function openRgbTest() {
  if (rgbTestWin && !rgbTestWin.isDestroyed()) { rgbTestWin.show(); rgbTestWin.focus(); return; }
  rgbTestWin = new BrowserWindow({
    width: 470, height: 440, resizable: false, autoHideMenuBar: true,
    title: 'Now Playing â€” RGB Sync', icon: iconPath, show: false,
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

ipcMain.handle('np:spotify:login', async (e, raw) => {
  const allowed = (win && !win.isDestroyed() && e.sender === win.webContents) ||
    (settingsWin && !settingsWin.isDestroyed() && e.sender === settingsWin.webContents);
  if (!allowed) return { ok: false, error: 'Solicitud no permitida.' };
  try {
    const u = new URL(String(raw));
    if (u.origin !== 'https://accounts.spotify.com' || u.pathname !== '/authorize' || u.searchParams.get('redirect_uri') !== SPOTIFY_REDIRECT) {
      return { ok: false, error: 'La direcciÃ³n de inicio de sesiÃ³n no es vÃ¡lida.' };
    }
    const result = await waitForSpotifyCallback(u.toString());
    return { ok: true, ...result };
  } catch (err) { return { ok: false, error: err.message || 'No se pudo iniciar sesiÃ³n.' }; }
});

ipcMain.handle('np:rgb:list', async e => {
  if (!rgbTestWin || rgbTestWin.isDestroyed() || e.sender !== rgbTestWin.webContents) return { ok: false, error: 'Solicitud no permitida.' };
  return getG203Status();
});
ipcMain.handle('np:rgb:test', async (e, hex) => {
  if (!rgbTestWin || rgbTestWin.isDestroyed() || e.sender !== rgbTestWin.webContents) return { ok: false, error: 'Solicitud no permitida.' };
  lastRgbPalette = null;
  const result = await applyG203Color(hex);
  if (result.ok) lastRgbHex = String(hex);
  return result;
});
ipcMain.handle('np:rgb:lamp-details', async e => {
  if (!rgbTestWin || rgbTestWin.isDestroyed() || e.sender !== rgbTestWin.webContents) return { ok: false, error: 'Solicitud no permitida.' };
  return getG203LampDetails();
});
ipcMain.handle('np:rgb:lamp-index', async (e, index, hex) => {
  if (!rgbTestWin || rgbTestWin.isDestroyed() || e.sender !== rgbTestWin.webContents) return { ok: false, error: 'Solicitud no permitida.' };
  return setG203LampColorForIndex(index, hex);
});
ipcMain.handle('np:rgb:lamp-uniform', async e => {
  if (!rgbTestWin || rgbTestWin.isDestroyed() || e.sender !== rgbTestWin.webContents) return { ok: false, error: 'Solicitud no permitida.' };
  lastRgbPalette = null;
  return setG203LampArrayUniformColor(lastRgbHex || '#FFFFFF');
});
ipcMain.handle('np:rgb:palette', async (e, colors, requestId) => {
  if (!fromOverlay(e)) return { ok: false, error: 'Solicitud no permitida.' };
  const id = Number(requestId) || Date.now();
  lastRgbPaletteRequestId = Math.max(lastRgbPaletteRequestId, id);
  const task = rgbPaletteQueue.then(async () => {
    if (id < lastRgbPaletteRequestId) return { ok: true, superseded: true };
    const result = await applyG203Palette(colors);
    if (id < lastRgbPaletteRequestId) return { ok: true, superseded: true };
    if (result.ok) { lastRgbPalette = result.colors; lastRgbHex = result.colors[0]; }
    try {
      fs.appendFileSync(path.join(app.getPath('userData'), 'color-debug.log'), JSON.stringify({
        time: new Date().toISOString(), source: 'main', stage: result.ok ? 'rgb-palette-written' : 'rgb-palette-failed',
        colors: Array.isArray(colors) ? colors : [], assignments: result.assignments || [], error: result.error || ''
      }) + '\\n', 'utf8');
    } catch (error) {}
    return result;
  });
  rgbPaletteQueue = task.catch(() => {});
  return task;
});
ipcMain.handle('np:windows-accent', async (e, hex, requestId) => {
  if (!fromOverlay(e)) return { ok: false, error: 'Solicitud no permitida.' };
  if (!cfg.windowsAccentEnabled) return { ok: true, skipped: true };
  try {
    const accentResult = await queueWindowsAccent(String(hex || ''), requestId);
    if (accentResult && accentResult.superseded) return { ok: true, superseded: true };
    const taskbarFailed = accentResult.colorApi !== 'uxtheme' && accentResult.taskbarResult === '0';
    try { fs.appendFileSync(path.join(app.getPath('userData'), 'color-debug.log'), JSON.stringify({ time: new Date().toISOString(), source: 'main', stage: taskbarFailed ? 'accent-taskbar-failed' : 'accent-written', hex: String(hex || ''), method: accentResult.method, colorApi: accentResult.colorApi, workerDurationMs: accentResult.workerDurationMs, taskbarResult: accentResult.taskbarResult, broadcastResult: accentResult.broadcastResult, taskbarError: accentResult.taskbarError, broadcastError: accentResult.broadcastError, taskbarAttempts: accentResult.taskbarAttempts, totalMs: accentResult.totalMs }) + '\\n', 'utf8'); } catch (error) {}
    if (taskbarFailed) return { ok: false, error: 'La barra de tareas no respondiÃ³ despuÃ©s de 3 intentos.', taskbarAttempts: accentResult.taskbarAttempts, taskbarError: accentResult.taskbarError };
    return { ok: true };
  } catch (error) {
    console.warn('[Windows Accent] No se pudo aplicar el color:', error);
    try { fs.appendFileSync(path.join(app.getPath('userData'), 'color-debug.log'), JSON.stringify({ time: new Date().toISOString(), source: 'main', stage: 'accent-failed', hex: String(hex || ''), error: error?.message || String(error) }) + '\n', 'utf8'); } catch (writeError) {}
    return { ok: false, error: error?.message || String(error) };
  }
});

ipcMain.handle('np:color:diagnostic', (e, data) => {
  if (!fromOverlay(e)) return false;
  try {
    const entry = { time: new Date().toISOString(), source: 'renderer', ...(data && typeof data === 'object' ? data : {}) };
    fs.appendFileSync(path.join(app.getPath('userData'), 'color-debug.log'), JSON.stringify(entry) + '\n', 'utf8');
    return true;
  } catch (error) {
    console.warn('[Color Debug] No se pudo guardar el diagnÃ³stico:', error);
    return false;
  }
});
ipcMain.handle('np:rgb:apply', async (e, hex) => {
  if (!fromOverlay(e)) return { ok: false, error: 'Solicitud no permitida.' };
  const result = await applyG203Color(hex);
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'color-debug.log'), JSON.stringify({ time: new Date().toISOString(), source: 'main', stage: result.ok ? 'rgb-written' : 'rgb-failed', hex: String(hex || ''), result }) + '\\n', 'utf8');
  } catch (error) {}
  if (result.ok) { lastRgbHex = String(hex); lastRgbPalette = null; }
  return result;
});
ipcMain.handle('np:rgb:settings', e => {
  if (!rgbTestWin || rgbTestWin.isDestroyed() || e.sender !== rgbTestWin.webContents) return false;
  shell.openExternal('ms-settings:personalization-dynamiclighting').catch(() => {});
  return true;
});

ipcMain.handle('np:savelink', async (e, raw) => {
  if (!linkWin || linkWin.isDestroyed() || e.sender !== linkWin.webContents) return { ok: false, error: 'No permitido.' };
  let u;
  try { u = new URL(String(raw).trim()); } catch (err) { return { ok: false, error: 'Eso no parece una direcciÃ³n.' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'La direcciÃ³n tiene que empezar con https://' };
  u.searchParams.delete('app'); u.hash = '';
  cfg.url = u.toString(); save();
  setTimeout(() => { if (linkWin && !linkWin.isDestroyed()) linkWin.close(); }, 600);
  if (win && !win.isDestroyed()) win.loadURL(overlayUrl()); else createOverlay();
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close();
  openSettings();
  return { ok: true };
});

// los ajustes de la pÃ¡gina se aplican solos al overlay
ipcMain.handle('np:apply', async (e, raw) => {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) return false;
  try {
    const u = new URL(String(raw)), base = new URL(cfg.url);
    if (u.origin !== base.origin || u.pathname !== base.pathname) return false;
    u.searchParams.delete('app'); u.hash = '';
    cfg.url = u.toString(); save();
    if (win && !win.isDestroyed()) {
      if (!win.webContents.isLoading()) win.webContents.send('np:settings', cfg.url);
      else win.webContents.once('did-finish-load', () => {
        if (win && !win.isDestroyed()) win.webContents.send('np:settings', cfg.url);
      });
    } else createOverlay();
    return true;
  } catch (err) { return false; }
});

/* ---------- Captura local de audio del sistema ---------- */
function configureSystemAudioCapture() {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    // Solo el overlay principal puede solicitar loopback y Ãºnicamente tras un clic explÃ­cito.
    const authorized = !!win && !win.isDestroyed() && !!request.frame &&
      request.frame.top === win.webContents.mainFrame &&
      request.securityOrigin === new URL(cfg.url).origin &&
      request.userGesture === true;
    if (!authorized || !request.audioRequested || !request.videoRequested) {
      callback(null);
      return;
    }
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 16, height: 16 },
        fetchWindowIcons: false
      });
      if (!sources.length) { callback(null); return; }
      callback({ video: sources[0], audio: 'loopback' });
    } catch (error) {
      console.warn('[Visualizer] No se pudo preparar la captura de audio:', error);
      callback(null);
    }
  });
}

/* ---------- Acciones del Centro de control ---------- */
ipcMain.handle('np:hub:action', async (e, action, value) => {
  if (!fromHub(e)) return { ok: false, error: 'Solicitud no permitida.' };
  switch (String(action || '')) {
    case 'pages': {
      let xpUrl = 'https://aranita093.github.io/nowplaying/arcade.html';
      if (cfg.url) { try { xpUrl = new URL('arcade.html', cfg.url).toString(); } catch (err) {} }
      return {
        ok: true, xpUrl, connected: !!cfg.url,
        locked: !!cfg.locked, startup: !!app.getLoginItemSettings().openAtLogin,
        overlayVisible: !!win && !win.isDestroyed() && win.isVisible(),
        version: app.getVersion(), portable: isPortableBuild(), windowsAccentEnabled: !!cfg.windowsAccentEnabled
      };
    }
    case 'windows-accent':
      if (cfg.windowsAccentEnabled) { await applyWindowsAccent(value); }
      return { ok: true };
    case 'accent-toggle':
      if (cfg.windowsAccentEnabled) { await restoreWindowsAccent(); return { ok:true, enabled:false }; }
      cfg.windowsAccentBackup = await readWindowsAccent();
      cfg.windowsAccentEnabled = true; save();
      if (cfg.windowsAccentLast) await applyWindowsAccent(cfg.windowsAccentLast);
      return { ok:true, enabled:true };
    case 'settings': openSettings(); return { ok: true };
    case 'xp': openXpCenter(); return { ok: true };
    case 'rgb': openRgbTest(); return { ok: true };
    case 'updates': checkForAppUpdates(true); return { ok: true };
    case 'toggle-overlay':
      if (win && !win.isDestroyed()) { if (win.isVisible()) win.hide(); else win.showInactive(); }
      return { ok: true, visible: !!win && !win.isDestroyed() && win.isVisible() };
    case 'lock':
      cfg.locked = !cfg.locked; save();
      if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(!!cfg.locked, { forward: true });
      return { ok: true, locked: !!cfg.locked };
    case 'reset-position':
      if (win && !win.isDestroyed()) {
        const p = defaultPos(lastSize.w); win.setPosition(p.x, p.y);
        cfg.x = p.x; cfg.y = p.y; save();
      }
      return { ok: true };
    case 'link': openLink(); return { ok: true };
    case 'startup': {
      const enabled = !app.getLoginItemSettings().openAtLogin;
      app.setLoginItemSettings({ openAtLogin: enabled });
      return { ok: true, enabled };
    }
    case 'compat':
      cfg.nogpu = !cfg.nogpu; save(); app.relaunch(); app.exit(0); return { ok: true };
    case 'quit': app.quit(); return { ok: true };
    default: return { ok: false, error: 'AcciÃ³n desconocida.' };
  }
});

/* ---------- Actualizaciones ---------- */
let updateCheckRunning = false;
let manualUpdateCheck = false;
const RELEASES_URL = 'https://github.com/aranita093/nowplaying/releases/latest';

function isPortableBuild() {
  return !!process.env.PORTABLE_EXECUTABLE_FILE;
}

async function checkForAppUpdates(manual = false) {
  if (!app.isPackaged) {
    if (manual) dialog.showMessageBox({ type: 'info', title: 'Actualizaciones', message: 'El actualizador se activa en la versiÃ³n instalada de NowPlaying.' });
    return;
  }
  if (isPortableBuild()) {
    if (manual) {
      const choice = await dialog.showMessageBox({
        type: 'info',
        title: 'Actualizaciones de NowPlaying',
        message: 'EstÃ¡s usando la versiÃ³n Portable.',
        detail: 'La versiÃ³n Portable no puede reemplazar su propio EXE mientras estÃ¡ abierta. Se abrirÃ¡ la pÃ¡gina oficial para descargar la versiÃ³n nueva y reemplazar el archivo.',
        buttons: ['Abrir descargas', 'Ahora no'], defaultId: 0, cancelId: 1
      });
      if (choice.response === 0) shell.openExternal(RELEASES_URL).catch(() => {});
    }
    return;
  }
  if (updateCheckRunning) {
    if (manual) dialog.showMessageBox({ type: 'info', title: 'Actualizaciones', message: 'Ya estoy buscando actualizaciones. EsperÃ¡ un momento.' });
    return;
  }
  updateCheckRunning = true;
  manualUpdateCheck = !!manual;
  try {
    await autoUpdater.checkForUpdates();
  } catch (error) {
    console.warn('[Updater] No se pudo comprobar si hay actualizaciones:', error);
    if (manual) dialog.showMessageBox({ type: 'warning', title: 'Actualizaciones', message: 'No se pudo comprobar si hay actualizaciones.', detail: error.message });
  } finally {
    updateCheckRunning = false;
    manualUpdateCheck = false;
  }
}

function showUpdaterProgress(percent, status = 'Descargando actualizaciÃ³nâ€¦') {
  if (!updaterWin || updaterWin.isDestroyed()) {
    updaterWin = new BrowserWindow({
      width: 390, height: 178, resizable: false, minimizable: false,
      maximizable: false, frame: true, autoHideMenuBar: true,
      alwaysOnTop: true, skipTaskbar: false, show: false,
      title: 'Actualizando NowPlaying',
      backgroundColor: '#101216',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      *{box-sizing:border-box}body{margin:0;padding:22px;background:#101216;color:#f3f4f6;font:13px Segoe UI,Arial,sans-serif}
      .title{font-size:16px;font-weight:600;margin-bottom:7px}.status{color:#a8adb7;margin-bottom:15px}
      .track{height:10px;background:#292e36;border-radius:8px;overflow:hidden}
      #bar{height:100%;width:0;background:#1ed760;border-radius:8px;transition:width .18s ease}
      .bottom{display:flex;justify-content:space-between;margin-top:9px;color:#a8adb7;font-size:12px}
    </style></head><body><div class="title">Actualizando NowPlaying</div><div class="status" id="status">Preparando descargaâ€¦</div>
      <div class="track"><div id="bar"></div></div><div class="bottom"><span>PodÃ©s seguir usando la aplicaciÃ³n</span><strong id="pct">0%</strong></div>
    </body></html>`;
    updaterWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    updaterWin.once('ready-to-show', () => { if (updaterWin && !updaterWin.isDestroyed()) updaterWin.show(); });
    updaterWin.on('closed', () => { updaterWin = null; });
  }
  const safePercent = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  if (updaterWin && !updaterWin.isDestroyed()) {
    updaterWin.webContents.executeJavaScript(`
      document.getElementById('bar').style.width = '${safePercent}%';
      document.getElementById('pct').textContent = '${safePercent}%';
      document.getElementById('status').textContent = ${JSON.stringify(status)};
    `).catch(() => {});
  }
}

function closeUpdaterProgress() {
  if (updaterWin && !updaterWin.isDestroyed()) updaterWin.close();
  updaterWin = null;
}

function configureAutoUpdater() {
  if (!app.isPackaged || isPortableBuild() || isLampArrayMsixTest) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on('checking-for-update', () => {
    console.info('[Updater] Buscando actualizacionesâ€¦');
    if (manualUpdateCheck) showUpdaterProgress(0, 'Buscando actualizacionesâ€¦');
  });
  autoUpdater.on('update-available', info => {
    console.info('[Updater] Nueva versiÃ³n disponible:', info.version);
    showUpdaterProgress(0, 'Preparando la descarga de la versiÃ³n ' + info.version + 'â€¦');
    dialog.showMessageBox({
      type: 'info',
      title: 'ActualizaciÃ³n disponible',
      message: 'NowPlaying ' + info.version + ' estÃ¡ disponible.',
      detail: 'Se estÃ¡ descargando en segundo plano. PodÃ©s seguir usando la aplicaciÃ³n.',
      buttons: ['Entendido']
    });
  });
  autoUpdater.on('update-not-available', () => {
    console.info('[Updater] Ya tenÃ©s la Ãºltima versiÃ³n.');
    closeUpdaterProgress();
    if (manualUpdateCheck) dialog.showMessageBox({
      type: 'info',
      title: 'NowPlaying estÃ¡ actualizado',
      message: 'Ya tenÃ©s la Ãºltima versiÃ³n de NowPlaying.',
      detail: 'No hace falta descargar ni instalar nada.',
      buttons: ['Genial']
    });
  });
  autoUpdater.on('download-progress', progress => {
    const percent = Math.round(progress.percent);
    console.info('[Updater] Descarga:', percent + '%');
    showUpdaterProgress(percent, 'Descargando actualizaciÃ³nâ€¦');
  });
  autoUpdater.on('update-downloaded', info => {
    console.info('[Updater] ActualizaciÃ³n descargada:', info.version, 'Instalando y reiniciando automÃ¡ticamenteâ€¦');
    showUpdaterProgress(100, 'Descarga completa. Instalando y reiniciando NowPlayingâ€¦');
    // Dejamos un instante para que se alcance a mostrar el estado final antes de cerrar.
    setTimeout(() => {
      closeUpdaterProgress();
      autoUpdater.quitAndInstall(false, true);
    }, 1200);
  });
  autoUpdater.on('error', error => {
    closeUpdaterProgress();
    console.warn('[Updater] Error:', error);
    dialog.showMessageBox({ type: 'warning', title: 'Error al actualizar NowPlaying', message: 'No se pudo descargar la actualizaciÃ³n.', detail: error.message, buttons: ['Aceptar'] });
  });
}

/* ---------- Bandeja ---------- */
function buildTray() {
  tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }));
  tray.setToolTip('NowPlaying');
  const toggleOverlay = () => {
    if (!win || win.isDestroyed()) return;
    if (win.isVisible()) win.hide(); else win.showInactive();
  };
  tray.on('click', () => openControlCenter('home'));
  tray.on('right-click', () => {
    const menu = Menu.buildFromTemplate([
      { label: 'Inicio', click: () => openControlCenter('home') },
      { label: 'Opciones', click: openSettings },
      { label: 'Personalización', click: () => openControlCenter('personal') },
      { type: 'separator' },
      { label: win && !win.isDestroyed() && win.isVisible() ? 'Ocultar reproductor' : 'Mostrar reproductor', click: toggleOverlay },
      { type: 'separator' },
      { label: 'Salir', click: () => app.quit() }
    ]);
    menu.popup({ tray });
  });
  tray.on('double-click', toggleOverlay);
}

/* ---------- RecuperaciÃ³n RGB al reanudar Windows ---------- */
async function recoverLastRgbAppearance() {
  return Array.isArray(lastRgbPalette) && lastRgbPalette.length ? recoverG203Palette(lastRgbPalette) : recoverG203Color(lastRgbHex || '#FFFFFF');
}
async function recoverRgbAfterResume() {
  if (rgbRecoveryRunning || (!lastRgbHex && !lastRgbPalette)) return;
  rgbRecoveryRunning = true;
  try {
    // Reintenta pronto y durante mÃ¡s tiempo: en equipos lentos Windows puede tardar
    // varios segundos en reconstruir PnP/Dynamic Lighting despuÃ©s de suspensiÃ³n.
    await new Promise(resolve => setTimeout(resolve, 700));
    let result;
    for (let attempt = 1; attempt <= 9; attempt++) {
      result = await recoverLastRgbAppearance();
      if (result.ok) break;
      if (attempt < 9) await new Promise(resolve => setTimeout(resolve, 1500));
    }
    if (!result?.ok) console.warn('[RGB] No se pudo recuperar la iluminaciÃ³n tras reanudar:', result?.error);
    else console.info('[RGB] IluminaciÃ³n recuperada tras reanudar Windows.');
  } catch (error) {
    console.warn('[RGB] Error recuperando iluminaciÃ³n tras reanudar:', error);
  } finally {
    rgbRecoveryRunning = false;
  }
}

function scheduleRgbRecovery() {
  clearTimeout(rgbRecoveryTimer);
  rgbRecoveryTimer = setTimeout(recoverRgbAfterResume, 1200);
}

async function checkRgbUsbConnection() {
  if (rgbConnectionCheckRunning || (!lastRgbHex && !lastRgbPalette)) return;
  rgbConnectionCheckRunning = true;
  try {
    const status = await refreshG203Connection();
    if (!status.connected) {
      if (rgbDeviceConnected !== false) console.info('[RGB] G203 desconectado; esperando reconexiÃ³n.');
      rgbDeviceConnected = false;
      return;
    }
    if (rgbDeviceConnected !== true) {
      rgbDeviceConnected = true;
      console.info('[RGB] G203 detectado nuevamente; restaurando el Ãºltimo color.');
      const result = await recoverLastRgbAppearance();
      if (!result.ok) {
        console.warn('[RGB] No se pudo restaurar el color tras reconectar:', result.error);
        rgbDeviceConnected = false;
      }
    }
  } catch (error) {
    console.warn('[RGB] Error comprobando la conexiÃ³n USB:', error);
  } finally {
    rgbConnectionCheckRunning = false;
  }
}

function startRgbConnectionMonitor() {
  if (rgbConnectionTimer) clearInterval(rgbConnectionTimer);
  // Sondeo liviano y espaciado: evita consultas constantes en equipos de bajo consumo.
  rgbConnectionTimer = setInterval(checkRgbUsbConnection, 20000);
  if (rgbConnectionTimer.unref) rgbConnectionTimer.unref();
}

/* ---------- Arranque ---------- */
if (!gotLock) {
  app.quit();
} else {
  app.setAppUserModelId('com.elpibearanita.nowplaying');
  app.on('second-instance', () => { if (win && !win.isDestroyed()) win.showInactive(); else openSettings(); });
  app.on('window-all-closed', () => { /* sigue vivo en la bandeja */ });
  app.on('before-quit', () => { shutdownRgb(); stopAccentWorker(); });
  load();
  if (cfg.nogpu) app.disableHardwareAcceleration();
  app.whenReady().then(() => {
    load();
    configureSystemAudioCapture();
    configureAutoUpdater();
    buildTray();
    // Reintenta tambiÃ©n al desbloquear la sesiÃ³n: algunos equipos reanudan
    // USB/Dynamic Lighting unos instantes despuÃ©s del evento resume.
    powerMonitor.on('resume', scheduleRgbRecovery);
    powerMonitor.on('unlock-screen', scheduleRgbRecovery);
    startRgbConnectionMonitor();
    // Precalienta PowerShell mientras la app inicia para que el primer cambio de canciÃ³n no espere la compilaciÃ³n inicial.
    if (cfg.windowsAccentEnabled) { try { ensureAccentWorker(); } catch (error) {} }
    if (cfg.url) createOverlay(); else openLink();
    if (process.argv.includes('--rgb-test')) openRgbTest();
    // Espera a que la ventana y la bandeja estÃ©n listas antes de consultar GitHub.
    if (app.isPackaged && !isPortableBuild()) setTimeout(() => checkForAppUpdates(false), 12000);
  });
}