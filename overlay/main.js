const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, shell, dialog, powerMonitor, session, desktopCapturer } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { execFile, spawn } = require('child_process');
const { getRgbCompatibility, getG203Status, refreshG203Connection, applyG203Color, recoverG203Color, shutdownRgb } = require('./rgb-sync');
const { autoUpdater } = require('electron-updater');

// La compilación MSIX de prueba debe poder convivir con la instalación normal.
// Electron deriva el mutex de instancia única de userData; aislarlo evita que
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
// Escritor persistente del acento de Windows. El método anterior lanzaba un PowerShell nuevo por canción
// y compilaba C# con Add-Type cada vez (lento en un Celeron, con un tiempo máximo de 12 s): si se cortaba,
// el Registro quedaba escrito pero el aviso que repinta la barra de tareas nunca llegaba.
// Acá el tipo se compila UNA vez y cada pedido escribe el Registro y avisa a Windows en el acto.
const ACCENT_WORKER_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$d='HKCU:\Software\Microsoft\Windows\DWM'; $p='HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'; $e='HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Accent'; $c='HKCU:\Control Panel\Desktop'
foreach($k in @($d,$p,$e)){ if(!(Test-Path $k)){ New-Item -Path $k -Force | Out-Null } }
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class NpThemeBroadcast{[DllImport("user32.dll",SetLastError=true,CharSet=CharSet.Auto)]public static extern IntPtr SendMessageTimeout(IntPtr hWnd,uint Msg,UIntPtr wParam,string lParam,uint flags,uint timeout,out UIntPtr result);[DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)]public static extern IntPtr FindWindow(string lpClassName,string lpWindowName);}'
# --- Muestreo de diagnóstico (solo lectura; se activa con $req.diag) ---
function Get-NpDword($path, $name) {
  try {
    $raw = (Get-ItemProperty -LiteralPath $path -Name $name -ErrorAction Stop).$name
    if ($null -eq $raw) { return $null }
    $u = [uint64]([int64]$raw -band 0xFFFFFFFFL)
    $cr = [int]($u -band 255); $cg = [int](($u -shr 8) -band 255); $cb = [int](($u -shr 16) -band 255)
    return ('0x{0:X8}(#{1:x2}{2:x2}{3:x2})' -f [uint32]$u, $cr, $cg, $cb)
  } catch { return 'ERR' }
}
function Get-NpPalette() {
  try {
    $bytes = (Get-ItemProperty -LiteralPath $e -Name AccentPalette -ErrorAction Stop).AccentPalette
    $list = @()
    for ($i = 0; $i -lt [Math]::Min(8, [int]($bytes.Length / 4)); $i++) { $list += ('#{0:x2}{1:x2}{2:x2}' -f $bytes[4*$i], $bytes[4*$i+1], $bytes[4*$i+2]) }
    return ($list -join ',')
  } catch { return 'ERR' }
}
$script:npDiagReady = $false
function Get-NpSample($label, $req) {
  $o = [ordered]@{ label = $label; reqHex = [string]$req.hex }
  $o.dwmAccentColor = Get-NpDword $d 'AccentColor'
  $o.dwmAccentColorMenu = Get-NpDword $d 'AccentColorMenu'
  $o.dwmColorPrevalence = Get-NpDword $d 'ColorPrevalence'
  $o.explorerAccentColorMenu = Get-NpDword $e 'AccentColorMenu'
  $o.explorerStartColorMenu = Get-NpDword $e 'StartColorMenu'
  $o.palette = Get-NpPalette
  $o.autoColorization = Get-NpDword $c 'AutoColorization'
  try {
    [void][Windows.UI.ViewManagement.UIColorType,Windows.UI.ViewManagement,ContentType=WindowsRuntime]
    $ui = New-Object Windows.UI.ViewManagement.UISettings
    $ac = $ui.GetColorValue([Windows.UI.ViewManagement.UIColorType]::Accent)
    $o.uiSettingsAccent = ('#{0:x2}{1:x2}{2:x2}' -f $ac.R, $ac.G, $ac.B)
  } catch { $o.uiSettingsAccent = 'ERR:' + ($_.Exception.Message -replace '[\r\n]+', ' ') }
  try {
    if (-not $script:npDiagReady) { Add-Type -AssemblyName System.Drawing, System.Windows.Forms; $script:npDiagReady = $true }
    $scr = [System.Windows.Forms.Screen]::PrimaryScreen
    $sb = $scr.Bounds; $sw2 = $scr.WorkingArea
    if ($sb.Bottom -gt $sw2.Bottom) {
      $px = [int]($sb.Left + $sb.Width * 0.25)
      $py = [int]($sw2.Bottom + ($sb.Bottom - $sw2.Bottom) / 2)
      $bmp = New-Object System.Drawing.Bitmap 1, 1
      $gfx = [System.Drawing.Graphics]::FromImage($bmp)
      $gfx.CopyFromScreen($px, $py, 0, 0, (New-Object System.Drawing.Size 1, 1))
      $pix = $bmp.GetPixel(0, 0)
      $gfx.Dispose(); $bmp.Dispose()
      $o.taskbarPixel = ('#{0:x2}{1:x2}{2:x2}' -f $pix.R, $pix.G, $pix.B)
      $o.taskbarPixelAt = ('' + $px + ',' + $py)
    } else { $o.taskbarPixel = 'taskbar-not-at-bottom' }
  } catch { $o.taskbarPixel = 'ERR:' + ($_.Exception.Message -replace '[\r\n]+', ' ') }
  return $o
}
function Write-NpSample($label, $req) {
  try { [Console]::Out.WriteLine('DIAG|' + $req.id + '|' + (ConvertTo-Json -Compress -InputObject (Get-NpSample $label $req))) } catch {}
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $req = ConvertFrom-Json -InputObject $line
    if ($req.diag) { Write-NpSample 'pre-write' $req; $sw.Restart() }
    $v = [uint32]$req.value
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
    # Reintentar la notificación directa hasta 3 veces si Explorer no responde.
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
    $sw.Stop()
    [Console]::Out.WriteLine('OK|' + $req.id + '|' + $sw.ElapsedMilliseconds + '|' + $taskbarSent.ToInt64() + '|' + $broadcastSent.ToInt64() + '|' + $taskbarError + '|' + $broadcastError + '|' + $taskbarAttempts)
    if ($req.diag) {
      Write-NpSample 'after-notify' $req
      Start-Sleep -Milliseconds 300
      Write-NpSample 'plus-300ms' $req
      Start-Sleep -Milliseconds 2700
      Write-NpSample 'plus-3000ms' $req
    }
  } catch {
    [Console]::Out.WriteLine('ERR|' + $req.id + '|' + ($_.Exception.Message -replace '[\r\n]+', ' '))
  }
}`;
// ---- Instrumentación del acento (solo diagnóstico: no cambia lo que se escribe en Windows) ----
// Escribe accent-diagnostic.log en userData, con saltos de línea reales. Poner ACCENT_DIAG = false para apagarla.
const ACCENT_DIAG = true;
function accentTrace(stage, data) {
  if (!ACCENT_DIAG) return;
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'accent-diagnostic.log'),
      JSON.stringify({ time: new Date().toISOString(), stage, ...data }) + '\n', 'utf8');
  } catch (e) {}
}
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
    pending.reject(error || new Error('El escritor del acento de Windows se cerró.'));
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
      if (line.startsWith('DIAG|')) {
        const first = line.indexOf('|'), second = line.indexOf('|', first + 1);
        let sample = null;
        try { sample = JSON.parse(line.slice(second + 1)); } catch (e) { sample = { raw: line.slice(second + 1) }; }
        accentTrace('worker-sample', { id: line.slice(first + 1, second), ...sample });
        continue;
      }
      const parts = line.split('|');
      const pending = accentPending.get(parts[1]);
      if (!pending) continue;
      clearTimeout(pending.timer);
      accentPending.delete(parts[1]);
      if (parts[0] === 'OK') { accentWarm = true; accentTrace('worker-ok', { id: parts[1], durationMs: Number(parts[2]) || null, taskbarResult: parts[3], broadcastResult: parts[4], taskbarError: parts[5], broadcastError: parts[6], taskbarAttempts: parts[7] }); pending.resolve({ durationMs: Number(parts[2]) || null, taskbarResult: parts[3] || null, broadcastResult: parts[4] || null, taskbarError: parts[5] || null, broadcastError: parts[6] || null, taskbarAttempts: Number(parts[7]) || 1 }); }
      else pending.reject(new Error(parts.slice(2).join('|') || 'Error escribiendo el acento.'));
    }
  });
  proc.stderr.on('data', () => {});
  proc.stdin.on('error', () => {});
  proc.on('error', error => { if (accentWorker === proc) stopAccentWorker(error); });
  proc.on('close', code => { if (accentWorker === proc) stopAccentWorker(new Error('El escritor del acento terminó (' + code + ').')); });
  return proc;
}
function writeAccentWithWorker(payload) {
  return new Promise((resolve, reject) => {
    let proc;
    try { proc = ensureAccentWorker(); } catch (error) { reject(error); return; }
    const id = String(++accentSeq);
    accentTrace('worker-send', { id, hex: payload.hex || null, pendingBefore: accentPending.size });
    // El primer pedido espera además la compilación inicial del tipo.
    const timer = setTimeout(() => {
      accentPending.delete(id);
      reject(new Error('Windows tardó demasiado en aplicar el acento.'));
    }, accentWarm ? 15000 : 40000);
    accentPending.set(id, { resolve, reject, timer });
    proc.stdin.write(JSON.stringify({ id, diag: ACCENT_DIAG, ...payload }) + '\n', error => {
      if (!error) return;
      clearTimeout(timer);
      accentPending.delete(id);
      reject(error);
    });
  });
}
async function applyWindowsAccent(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!match) throw new Error('Color inválido.');
  const raw = match[1], r=parseInt(raw.slice(0,2),16), g=parseInt(raw.slice(2,4),16), b=parseInt(raw.slice(4,6),16);
  const abgr = (0xff000000 | (b<<16) | (g<<8) | r) >>> 0;
  const palette = Array.from({ length: 8 }, () => [r, g, b, 255]).flat();
  const paletteLiteral = palette.join(',');
  const script = "$d='HKCU:\\Software\\Microsoft\\Windows\\DWM';$p='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';$e='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Accent';foreach($k in @($d,$p,$e)){if(!(Test-Path $k)){New-Item -Path $k -Force|Out-Null}};$v="+abgr+";New-ItemProperty -LiteralPath $d -Name AccentColor -PropertyType DWord -Force -Value $v|Out-Null;New-ItemProperty -LiteralPath $d -Name AccentColorMenu -PropertyType DWord -Force -Value $v|Out-Null;New-ItemProperty -LiteralPath $d -Name ColorPrevalence -PropertyType DWord -Force -Value 1|Out-Null;New-ItemProperty -LiteralPath $p -Name ColorPrevalence -PropertyType DWord -Force -Value 1|Out-Null;New-ItemProperty -LiteralPath $e -Name AccentColorMenu -PropertyType DWord -Force -Value $v|Out-Null;New-ItemProperty -LiteralPath $e -Name StartColorMenu -PropertyType DWord -Force -Value $v|Out-Null;$palette=[byte[]]@("+paletteLiteral+");New-ItemProperty -LiteralPath $e -Name AccentPalette -PropertyType Binary -Force -Value $palette|Out-Null;Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class NpThemeBroadcast{[DllImport(\"user32.dll\",SetLastError=true,CharSet=CharSet.Auto)]public static extern IntPtr SendMessageTimeout(IntPtr hWnd,uint Msg,UIntPtr wParam,string lParam,uint flags,uint timeout,out UIntPtr result);}';$r=[UIntPtr]::Zero;[NpThemeBroadcast]::SendMessageTimeout([IntPtr]0xffff,0x001A,[UIntPtr]::Zero,'ImmersiveColorSet',2,1500,[ref]$r)|Out-Null";
  // Desactivar "elegir el acento desde el fondo" solo si ya quedó respaldado el valor original
  // (así se puede restaurar). Si no, Windows podría reemplazar nuestro color por el del fondo de pantalla.
  const autoOff = !!(cfg.windowsAccentBackup && Object.prototype.hasOwnProperty.call(cfg.windowsAccentBackup, 'autoColorization'));
  const startedAt = Date.now();
  let method = 'persistent-worker';
  let workerResult = null;
  try {
    workerResult = await writeAccentWithWorker({ value: abgr, palette: Buffer.from(palette).toString('base64'), autoOff, hex: '#' + raw.toLowerCase() });
  } catch (workerError) {
    method = 'fallback-powershell';
    console.warn('[Windows Accent] Falló el escritor persistente; se usa el método de un solo uso:', workerError);
    stopAccentWorker(workerError);
    await runAccentPowerShell(script);
  }
  cfg.windowsAccentLast = '#'+raw.toUpperCase(); save();
  return { method, workerDurationMs: workerResult?.durationMs || null, taskbarResult: workerResult?.taskbarResult || null, broadcastResult: workerResult?.broadcastResult || null, taskbarError: workerResult?.taskbarError || null, broadcastError: workerResult?.broadcastError || null, taskbarAttempts: workerResult?.taskbarAttempts || null, totalMs: Date.now() - startedAt };
}
// Windows puede tardar varios segundos en aplicar el acento. Serializamos los cambios
// y conservamos solamente el más reciente pendiente para que una canción vieja
// nunca termine dejando la barra con un color distinto al del G203.
let queuedWindowsAccent = null;
let applyingWindowsAccent = false;
let latestWindowsAccentRequestId = 0;
function queueWindowsAccent(hex, requestId) {
  return new Promise((resolve, reject) => {
    const id = Number(requestId) || 0;
    accentTrace('queue-enter', { hex, requestId: id, latestId: latestWindowsAccentRequestId, applying: applyingWindowsAccent, queuedHex: queuedWindowsAccent ? queuedWindowsAccent.hex : null });
    if (id && id < latestWindowsAccentRequestId) { accentTrace('queue-dropped-older', { hex, requestId: id }); resolve({ superseded: true }); return; }
    if (id) latestWindowsAccentRequestId = id;
    if (queuedWindowsAccent) {
      accentTrace('queue-superseded-pending', { droppedHex: queuedWindowsAccent.hex, droppedRequestId: queuedWindowsAccent.requestId, byHex: hex, byRequestId: id });
      queuedWindowsAccent.resolve({ superseded: true });
    }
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
      accentTrace('apply-start', { hex: current.hex, requestId: current.requestId });
      try {
        const applied = await applyWindowsAccent(current.hex);
        accentTrace('apply-end', { hex: current.hex, requestId: current.requestId, method: applied.method, totalMs: applied.totalMs });
        current.resolve({ ok: true, ...applied });
      } catch (error) {
        accentTrace('apply-error', { hex: current.hex, requestId: current.requestId, error: error?.message || String(error) });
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
    if (spotifyAuthPending) return reject(new Error('Ya hay un inicio de sesión de Spotify en curso.'));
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
      res.end('<!doctype html><html><head><meta charset="utf-8"><title>NowPlaying</title></head><body style="font:16px system-ui;text-align:center;padding:48px"><h2>Spotify conectado</h2><p>Volvé a NowPlaying. Ya podés cerrar esta pestaña.</p></body></html>');
      finish(null, result);
    });
    const timeout = setTimeout(() => finish(new Error('Se agotó el tiempo para iniciar sesión.')), 5 * 60 * 1000);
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
  xpWin = new BrowserWindow({ width: 1120, height: 820, minWidth: 680, minHeight: 600, autoHideMenuBar: true, backgroundColor: '#090b10', title: 'NowPlaying XP — Centro musical', show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const base = cfg.url ? new URL('arcade.html', cfg.url).toString() : 'https://aranita093.github.io/nowplaying/arcade.html';
  xpWin.loadURL(base);
  xpWin.once('ready-to-show', () => { if (xpWin && !xpWin.isDestroyed()) xpWin.show(); });
  xpWin.on('closed', () => { xpWin = null; });
}

function openControlCenter() {
  if (hubWin && !hubWin.isDestroyed()) { hubWin.show(); hubWin.focus(); return; }
  hubWin = new BrowserWindow({
    width: 1040, height: 760, minWidth: 760, minHeight: 600,
    autoHideMenuBar: true, title: 'NowPlaying — Centro de control',
    icon: iconPath, backgroundColor: '#090b0f', show: false,
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  hubWin.loadFile(path.join(__dirname, 'control-center.html'));
  hubWin.once('ready-to-show', () => { if (hubWin && !hubWin.isDestroyed()) hubWin.show(); });
  hubWin.on('closed', () => { hubWin = null; });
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
      return { ok: false, error: 'La dirección de inicio de sesión no es válida.' };
    }
    const result = await waitForSpotifyCallback(u.toString());
    return { ok: true, ...result };
  } catch (err) { return { ok: false, error: err.message || 'No se pudo iniciar sesión.' }; }
});

ipcMain.handle('np:rgb:list', async e => {
  if (!rgbTestWin || rgbTestWin.isDestroyed() || e.sender !== rgbTestWin.webContents) return { ok: false, error: 'Solicitud no permitida.' };
  return getG203Status();
});
ipcMain.handle('np:rgb:test', async (e, hex) => {
  if (!rgbTestWin || rgbTestWin.isDestroyed() || e.sender !== rgbTestWin.webContents) return { ok: false, error: 'Solicitud no permitida.' };
  return applyG203Color(hex);
});
ipcMain.handle('np:windows-accent', async (e, hex, requestId) => {
  if (!fromOverlay(e)) return { ok: false, error: 'Solicitud no permitida.' };
  if (!cfg.windowsAccentEnabled) return { ok: true, skipped: true };
  try {
    const accentResult = await queueWindowsAccent(String(hex || ''), requestId);
    if (accentResult && accentResult.superseded) return { ok: true, superseded: true };
    const taskbarFailed = accentResult.taskbarResult === '0';
    try { fs.appendFileSync(path.join(app.getPath('userData'), 'color-debug.log'), JSON.stringify({ time: new Date().toISOString(), source: 'main', stage: taskbarFailed ? 'accent-taskbar-failed' : 'accent-written', hex: String(hex || ''), method: accentResult.method, workerDurationMs: accentResult.workerDurationMs, taskbarResult: accentResult.taskbarResult, broadcastResult: accentResult.broadcastResult, taskbarError: accentResult.taskbarError, broadcastError: accentResult.broadcastError, taskbarAttempts: accentResult.taskbarAttempts, totalMs: accentResult.totalMs }) + '\\n', 'utf8'); } catch (error) {}
    if (taskbarFailed) return { ok: false, error: 'La barra de tareas no respondió después de 3 intentos.', taskbarAttempts: accentResult.taskbarAttempts, taskbarError: accentResult.taskbarError };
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
    console.warn('[Color Debug] No se pudo guardar el diagnóstico:', error);
    return false;
  }
});
ipcMain.handle('np:rgb:apply', async (e, hex) => {
  if (!fromOverlay(e)) return { ok: false, error: 'Solicitud no permitida.' };
  const result = await applyG203Color(hex);
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'color-debug.log'), JSON.stringify({ time: new Date().toISOString(), source: 'main', stage: result.ok ? 'rgb-written' : 'rgb-failed', hex: String(hex || ''), result }) + '\\n', 'utf8');
  } catch (error) {}
  if (result.ok) lastRgbHex = String(hex);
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
    // Solo el overlay principal puede solicitar loopback y únicamente tras un clic explícito.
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
    default: return { ok: false, error: 'Acción desconocida.' };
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
    if (manual) dialog.showMessageBox({ type: 'info', title: 'Actualizaciones', message: 'El actualizador se activa en la versión instalada de NowPlaying.' });
    return;
  }
  if (isPortableBuild()) {
    if (manual) {
      const choice = await dialog.showMessageBox({
        type: 'info',
        title: 'Actualizaciones de NowPlaying',
        message: 'Estás usando la versión Portable.',
        detail: 'La versión Portable no puede reemplazar su propio EXE mientras está abierta. Se abrirá la página oficial para descargar la versión nueva y reemplazar el archivo.',
        buttons: ['Abrir descargas', 'Ahora no'], defaultId: 0, cancelId: 1
      });
      if (choice.response === 0) shell.openExternal(RELEASES_URL).catch(() => {});
    }
    return;
  }
  if (updateCheckRunning) {
    if (manual) dialog.showMessageBox({ type: 'info', title: 'Actualizaciones', message: 'Ya estoy buscando actualizaciones. Esperá un momento.' });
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

function showUpdaterProgress(percent, status = 'Descargando actualización…') {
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
    </style></head><body><div class="title">Actualizando NowPlaying</div><div class="status" id="status">Preparando descarga…</div>
      <div class="track"><div id="bar"></div></div><div class="bottom"><span>Podés seguir usando la aplicación</span><strong id="pct">0%</strong></div>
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
  if (!app.isPackaged || isPortableBuild()) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on('checking-for-update', () => {
    console.info('[Updater] Buscando actualizaciones…');
    if (manualUpdateCheck) showUpdaterProgress(0, 'Buscando actualizaciones…');
  });
  autoUpdater.on('update-available', info => {
    console.info('[Updater] Nueva versión disponible:', info.version);
    showUpdaterProgress(0, 'Preparando la descarga de la versión ' + info.version + '…');
    dialog.showMessageBox({
      type: 'info',
      title: 'Actualización disponible',
      message: 'NowPlaying ' + info.version + ' está disponible.',
      detail: 'Se está descargando en segundo plano. Podés seguir usando la aplicación.',
      buttons: ['Entendido']
    });
  });
  autoUpdater.on('update-not-available', () => {
    console.info('[Updater] Ya tenés la última versión.');
    closeUpdaterProgress();
    if (manualUpdateCheck) dialog.showMessageBox({
      type: 'info',
      title: 'NowPlaying está actualizado',
      message: 'Ya tenés la última versión de NowPlaying.',
      detail: 'No hace falta descargar ni instalar nada.',
      buttons: ['Genial']
    });
  });
  autoUpdater.on('download-progress', progress => {
    const percent = Math.round(progress.percent);
    console.info('[Updater] Descarga:', percent + '%');
    showUpdaterProgress(percent, 'Descargando actualización…');
  });
  autoUpdater.on('update-downloaded', info => {
    console.info('[Updater] Actualización descargada:', info.version, 'Instalando y reiniciando automáticamente…');
    showUpdaterProgress(100, 'Descarga completa. Instalando y reiniciando NowPlaying…');
    // Dejamos un instante para que se alcance a mostrar el estado final antes de cerrar.
    setTimeout(() => {
      closeUpdaterProgress();
      autoUpdater.quitAndInstall(false, true);
    }, 1200);
  });
  autoUpdater.on('error', error => {
    closeUpdaterProgress();
    console.warn('[Updater] Error:', error);
    dialog.showMessageBox({ type: 'warning', title: 'Error al actualizar NowPlaying', message: 'No se pudo descargar la actualización.', detail: error.message, buttons: ['Aceptar'] });
  });
}

/* ---------- Bandeja ---------- */
function buildTray() {
  tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }));
  tray.setToolTip('NowPlaying');
  const toggle = () => { if (win) { if (win.isVisible()) win.hide(); else win.showInactive(); } };
  // Tanto el clic normal como el derecho llevan al Centro de control.
  // El doble clic conserva el acceso rápido para mostrar/ocultar el overlay.
  tray.on('click', openControlCenter);
  tray.on('right-click', openControlCenter);
  tray.on('double-click', toggle);
}

/* ---------- Recuperación RGB al reanudar Windows ---------- */
async function recoverRgbAfterResume() {
  if (rgbRecoveryRunning || !lastRgbHex) return;
  rgbRecoveryRunning = true;
  try {
    // Reintenta pronto y durante más tiempo: en equipos lentos Windows puede tardar
    // varios segundos en reconstruir PnP/Dynamic Lighting después de suspensión.
    await new Promise(resolve => setTimeout(resolve, 700));
    let result;
    for (let attempt = 1; attempt <= 9; attempt++) {
      result = await recoverG203Color(lastRgbHex);
      if (result.ok) break;
      if (attempt < 9) await new Promise(resolve => setTimeout(resolve, 1500));
    }
    if (!result?.ok) console.warn('[RGB] No se pudo recuperar la iluminación tras reanudar:', result?.error);
    else console.info('[RGB] Iluminación recuperada tras reanudar Windows.');
  } catch (error) {
    console.warn('[RGB] Error recuperando iluminación tras reanudar:', error);
  } finally {
    rgbRecoveryRunning = false;
  }
}

function scheduleRgbRecovery() {
  clearTimeout(rgbRecoveryTimer);
  rgbRecoveryTimer = setTimeout(recoverRgbAfterResume, 1200);
}

async function checkRgbUsbConnection() {
  if (rgbConnectionCheckRunning || !lastRgbHex) return;
  rgbConnectionCheckRunning = true;
  try {
    const status = await refreshG203Connection();
    if (!status.connected) {
      if (rgbDeviceConnected !== false) console.info('[RGB] G203 desconectado; esperando reconexión.');
      rgbDeviceConnected = false;
      return;
    }
    if (rgbDeviceConnected !== true) {
      rgbDeviceConnected = true;
      console.info('[RGB] G203 detectado nuevamente; restaurando el último color.');
      const result = await recoverG203Color(lastRgbHex);
      if (!result.ok) {
        console.warn('[RGB] No se pudo restaurar el color tras reconectar:', result.error);
        rgbDeviceConnected = false;
      }
    }
  } catch (error) {
    console.warn('[RGB] Error comprobando la conexión USB:', error);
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
    // Reintenta también al desbloquear la sesión: algunos equipos reanudan
    // USB/Dynamic Lighting unos instantes después del evento resume.
    powerMonitor.on('resume', scheduleRgbRecovery);
    powerMonitor.on('unlock-screen', scheduleRgbRecovery);
    startRgbConnectionMonitor();
    // Precalienta PowerShell mientras la app inicia para que el primer cambio de canción no espere la compilación inicial.
    if (cfg.windowsAccentEnabled) { try { ensureAccentWorker(); } catch (error) {} }
    if (cfg.url) createOverlay(); else openLink();
    if (process.argv.includes('--rgb-test')) openRgbTest();
    // Espera a que la ventana y la bandeja estén listas antes de consultar GitHub.
    if (app.isPackaged && !isPortableBuild()) setTimeout(() => checkForAppUpdates(false), 12000);
  });
}

[executed on device: LaMaleducada (42bacefe-17ab-4d76-a394-8d120db4259d)]