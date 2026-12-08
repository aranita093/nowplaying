const os = require('os');
const { execFile, spawn } = require('child_process');

const TARGET_VENDOR_ID = 1133;
const TARGET_PRODUCT_ID = 49298; // Logitech G203 LIGHTSYNC: 0xC092
const REGISTRY_ROOT = 'HKCU\\Software\\Microsoft\\Lighting\\Devices';
const REGISTRY_PS_ROOT = 'HKCU:\\Software\\Microsoft\\Lighting\\Devices';

const fs = require('fs');
const path = require('path');

// Diagnóstico persistente (rgb-diagnostic.log en userData, con saltos de línea reales).
// En el MSIX, userData queda virtualizado bajo %LOCALAPPDATA%\\Packages\\<PFN>\\LocalCache\\Roaming\\.
function rgbDiag(stage, data) {
  try {
    let dir;
    try { dir = require('electron').app.getPath('userData'); } catch (e) { dir = os.tmpdir(); }
    fs.appendFileSync(path.join(dir, 'rgb-diagnostic.log'),
      JSON.stringify({ time: new Date().toISOString(), stage, ...data }) + '\n', 'utf8');
  } catch (e) {}
}

let nativeLampArray = null;
const addonEnv = () => ({
  execPath: process.execPath,
  resourcesPath: process.resourcesPath,
  windowsStore: !!process.windowsStore,
  arch: process.arch,
  electron: process.versions.electron,
  napi: process.versions.napi,
  unpackedExists: (() => { try { return fs.existsSync(path.join(process.resourcesPath || '', 'app.asar.unpacked', 'lamp_array.node')); } catch (e) { return null; } })()
});
try {
  nativeLampArray = require('./lamp_array.node');
  rgbDiag('addon-loaded', addonEnv());
  nativeLampArray.getStatus()
    .then(status => rgbDiag('startup-status', { status }))
    .catch(error => rgbDiag('startup-status-error', { error: error?.message || String(error) }));

  // Solo diagnóstico: registra CUÁNDO cambia la disponibilidad de LampArray y si la app tenía foco.
  let lastAvailability = null;
  const availabilityWatcher = setInterval(async () => {
    try {
      const st = await nativeLampArray.getStatus();
      const key = [st.found, st.connected, st.enabled, st.available].join('|');
      if (key === lastAvailability) return;
      lastAvailability = key;
      let appFocused = null, appVisible = null;
      try {
        const { BrowserWindow } = require('electron');
        const wins = BrowserWindow.getAllWindows();
        appFocused = wins.some(w => w.isFocused());
        appVisible = wins.some(w => w.isVisible());
      } catch (e) {}
      rgbDiag('availability-changed', {
        found: st.found, connected: st.connected, enabled: st.enabled, available: st.available,
        lampCount: st.lampCount, reason: st.reason, appFocused, appVisible
      });
    } catch (e) { rgbDiag('availability-poll-error', { error: e?.message || String(e) }); }
  }, 1500);
  if (availabilityWatcher.unref) availabilityWatcher.unref();
} catch (error) {
  console.warn('[RGB] Puente nativo LampArray no disponible:', error?.message || error);
  rgbDiag('addon-load-failed', { code: error?.code, message: error?.message || String(error), stack: error?.stack, ...addonEnv() });
}

let cachedTarget = null;
let targetLookup = null;
let queuedWrite = null;
let drainingWrites = false;
let registryWriter = null;
let writerSequence = 0;
const writerPending = new Map();

function getRgbCompatibility() {
  const release = os.release();
  const match = release.match(/^(\d+)\.(\d+)\.(\d+)/);
  const build = match ? Number(match[3]) : 0;
  return {
    release, build,
    foregroundApi: build >= 17763,
    // Ambient lighting is a Windows 11 capability; actual access is decided at runtime by LampArray.IsAvailable.
    // The native bridge runs in this packaged process so Windows can associate it with the app identity.
    ambientApi: build >= 22000,
    ambientPackageRequired: true,
    nativeLampArray: !!nativeLampArray,
    ambientExtension: 'com.microsoft.windows.lighting',
    readyForStreamSync: true,
    method: 'Windows LampArray API (preferred) + Dynamic Lighting registry (fallback)',
    reason: 'LampArray is used when Windows grants access; otherwise the existing Dynamic Lighting registry route is retained.'
  };
}

function powershellEncodedArgs(script, includeLogo = false) {
  // -EncodedCommand evita que el quoting de Windows/Electron altere $, _, comillas o barras.
  const encoded = Buffer.from(String(script), 'utf16le').toString('base64');
  return [...(includeLogo ? ['-NoLogo'] : []), '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded];
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 45000,
      maxBuffer: 1024 * 1024
    }, (error, stdout, stderr) => {
      if (error) {
        error.message += stderr ? '\n' + stderr : '';
        reject(error);
      } else resolve(stdout || '');
    });
  });
}


function buildLampArrayScript(hex) {
  const clean = hex ? String(hex).replace(/^#/, '') : '';
  const match = clean && /^[0-9a-fA-F]{6}$/.test(clean) ? clean : null;
  const applyLines = match ? [
    "if (-not $result.available) { $result.reason = 'LampArray is not available to this process'; $result | ConvertTo-Json -Compress; exit 0 }",
    "if (-not $result.enabled) { $result.reason = 'LampArray is disabled by Windows'; $result | ConvertTo-Json -Compress; exit 0 }",
    "$r = [Convert]::ToByte('" + (match ? parseInt(match.slice(0,2),16) : 0) + "')",
    "$g = [Convert]::ToByte('" + (match ? parseInt(match.slice(2,4),16) : 0) + "')",
    "$b = [Convert]::ToByte('" + (match ? parseInt(match.slice(4,6),16) : 0) + "')",
    "$color = [Windows.UI.Color]::FromArgb([byte]255, $r, $g, $b)",
    "for ($i = 0; $i -lt $lamp.LampCount; $i++) { $lamp.SetColorForIndex([int]$i, $color) }",
    "$result.applied = $true",
    "$result.color = '#" + match.toUpperCase() + "'"
  ] : [];
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
    "$null = [Windows.Devices.Lights.LampArray,Windows.Devices.Lights,ContentType=WindowsRuntime]",
    "$null = [Windows.Devices.Enumeration.DeviceInformation,Windows.Devices.Enumeration,ContentType=WindowsRuntime]",
    "function Await-WinRT($operation, [Type]$resultType) {",
    "  $method = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 } | Select-Object -First 1",
    "  $task = $method.MakeGenericMethod($resultType).Invoke($null, @($operation))",
    "  $task.GetAwaiter().GetResult()",
    "}",
    "$devices = Await-WinRT ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync([Windows.Devices.Lights.LampArray]::GetDeviceSelector())) ([Windows.Devices.Enumeration.DeviceInformationCollection])",
    "$device = $devices | Where-Object { $_.Name -eq 'G203 LIGHTSYNC' } | Select-Object -First 1",
    "if (-not $device) { [ordered]@{ ok=$false; connected=$false; available=$false; enabled=$false; lampCount=0; reason='G203 LIGHTSYNC was not found by LampArray' } | ConvertTo-Json -Compress; exit 0 }",
    "$lamp = Await-WinRT ([Windows.Devices.Lights.LampArray]::FromIdAsync($device.Id)) ([Windows.Devices.Lights.LampArray])",
    "$result = [ordered]@{ ok=$true; name=$device.Name; connected=[bool]$lamp.IsConnected; available=[bool]$lamp.IsAvailable; enabled=[bool]$lamp.IsEnabled; lampCount=[int]$lamp.LampCount; applied=$false }",
    ...applyLines,
    "$result | ConvertTo-Json -Compress"
  ].join("\n");
}

async function queryLampArrayStatus() {
  if (nativeLampArray) {
    try { return await nativeLampArray.getStatus(); }
    catch (error) { return { ok: false, connected: false, available: false, enabled: false, lampCount: 0, error: error?.message || String(error), method: 'native-in-process' }; }
  }
  try {
    const output = await run('powershell.exe', powershellEncodedArgs(buildLampArrayScript(null)));
    return JSON.parse(output.trim());
  } catch (error) {
    return { ok: false, connected: false, available: false, enabled: false, lampCount: 0, error: error?.message || String(error) };
  }
}

async function applyLampArrayColor(hex) {
  if (nativeLampArray) {
    try { return await nativeLampArray.setColor(hex); }
    catch (error) { return { ok: false, applied: false, available: false, error: error?.message || String(error), method: 'native-in-process' }; }
  }
  try {
    const output = await run('powershell.exe', powershellEncodedArgs(buildLampArrayScript(hex)));
    return JSON.parse(output.trim());
  } catch (error) {
    return { ok: false, applied: false, available: false, error: error?.message || String(error) };
  }
}

// Detecta el G203 por VID/PID y relaciona su interfaz LampArray con el HID virtual
// que Windows usa como clave de Dynamic Lighting. No guarda IDs de esta PC.
async function discoverRegistryTarget() {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$root = 'HKCU:\\Software\\Microsoft\\Lighting\\Devices'",
    "$physicalDevices = @(Get-PnpDevice -Class USB -PresentOnly | Where-Object { $_.InstanceId -match '^USB\\\\VID_046D&PID_C092\\\\' })",
    "$vhfDevices = @(Get-PnpDevice -Class HIDClass -PresentOnly | Where-Object { $_.InstanceId -like 'HID\\HID_DEVICE_SYSTEM_VHF\\*' })",
    "$matches = @()",
    "foreach ($physical in $physicalDevices) {",
    "  $serial = ($physical.InstanceId -split '\\\\')[-1]",
    "  foreach ($vhf in $vhfDevices) {",
    "    $vhfParent = (Get-PnpDeviceProperty -InstanceId $vhf.InstanceId -KeyName 'DEVPKEY_Device_Parent' -ErrorAction SilentlyContinue).Data",
    "    if (-not $vhfParent -or $vhfParent.IndexOf($serial, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }",
    "    $fragment = $vhf.InstanceId.Replace('\\', '#')",
    "    $entry = Get-ChildItem -LiteralPath $root | Where-Object { $_.PSChildName.StartsWith($fragment, [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1",
    "    if ($entry) { $matches += [pscustomobject]@{ key = $entry.PSChildName; name = $physical.FriendlyName } }",
    "  }",
    "}",
    "if ($matches.Count -ne 1) { throw \"Se esperaba una entrada Dynamic Lighting para el G203 y se encontraron $($matches.Count).\" }",
    "$matches[0] | ConvertTo-Json -Compress"
  ].join('\n');
  const output = await run('powershell.exe', powershellEncodedArgs(script));
  const result = JSON.parse(output.trim());
  if (!result || !result.key) throw new Error('No se pudo localizar la entrada de Dynamic Lighting del G203.');
  return {
    key: REGISTRY_ROOT + '\\' + result.key,
    psKey: REGISTRY_PS_ROOT + '\\' + result.key,
    name: result.name || 'Logitech G203 LIGHTSYNC'
  };
}

async function getRegistryTarget() {
  if (cachedTarget) return cachedTarget;
  if (!targetLookup) {
    targetLookup = discoverRegistryTarget();
    try {
      cachedTarget = await targetLookup;
    } finally {
      targetLookup = null;
    }
  } else {
    await targetLookup;
  }
  if (!cachedTarget) throw new Error('No se pudo localizar el Logitech G203.');
  return cachedTarget;
}

async function readValues(key) {
  const output = await run('reg.exe', ['query', key]);
  const values = {};
  for (const name of ['Color', 'Color2']) {
    const line = output.split(/\r?\n/).find(row => new RegExp('\\b' + name + '\\s+REG_DWORD\\s+0x([0-9a-f]+)', 'i').test(row));
    if (!line) throw new Error('No se pudo leer el valor ' + name + ' del Registro.');
    const found = line.match(/REG_DWORD\s+0x([0-9a-f]+)/i);
    values[name] = parseInt(found[1], 16) >>> 0;
  }
  return values;
}

function cssHexToWindowsDword(hex) {
  const value = String(hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return null;
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  // Windows Dynamic Lighting usa BGR: CSS rojo #FF0000 -> DWORD 0xFF0000FF.
  // CSS azul #0000FF -> DWORD 0xFFFF0000.
  return (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
}

function stopRegistryWriter(error) {
  if (!registryWriter) return;
  const proc = registryWriter;
  registryWriter = null;
  for (const [id, pending] of writerPending) {
    clearTimeout(pending.timer);
    pending.reject(error || new Error('El controlador del Registro se cerró.'));
    writerPending.delete(id);
  }
  try { proc.kill(); } catch (e) {}
}

function ensureRegistryWriter() {
  if (registryWriter && !registryWriter.killed) return registryWriter;
  const script = String.raw`$ErrorActionPreference = 'Stop'; while ($null -ne ($line = [Console]::In.ReadLine())) { try { $req = ConvertFrom-Json -InputObject $line; $key = [string]$req.key; $value = [uint32]$req.value; Set-ItemProperty -LiteralPath $key -Name Color -Value $value; Set-ItemProperty -LiteralPath $key -Name Color2 -Value $value; [Console]::Out.WriteLine(('OK|' + $req.id)) } catch { [Console]::Out.WriteLine(('ERR|' + $req.id + '|' + $_.Exception.Message)) } }`;
  const proc = spawn('powershell.exe', powershellEncodedArgs(script, true), {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
  });
  registryWriter = proc;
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
      const pending = writerPending.get(parts[1]);
      if (!pending) continue;
      clearTimeout(pending.timer);
      writerPending.delete(parts[1]);
      if (parts[0] === 'OK') pending.resolve();
      else pending.reject(new Error(parts.slice(2).join('|') || 'Error escribiendo el Registro.'));
    }
  });
  proc.on('error', error => stopRegistryWriter(error));
  proc.on('close', code => {
    if (registryWriter === proc) stopRegistryWriter(new Error('El controlador del Registro terminó (' + code + ').'));
  });
  return proc;
}

function writeColorNow(key, dword) {
  // Un único PowerShell persistente evita iniciar un proceso por cada color del efecto policial.
  return new Promise((resolve, reject) => {
    const proc = ensureRegistryWriter();
    const id = String(++writerSequence);
    const timer = setTimeout(() => {
      writerPending.delete(id);
      reject(new Error('Windows tardó demasiado en aplicar el color.'));
    }, 7000);
    writerPending.set(id, { resolve, reject, timer });
    proc.stdin.write(JSON.stringify({ id, key, value: dword >>> 0 }) + '\n', error => {
      if (!error) return;
      clearTimeout(timer);
      writerPending.delete(id);
      reject(error);
    });
  });
}

async function drainColorWrites() {
  if (drainingWrites) return;
  drainingWrites = true;
  try {
    while (queuedWrite) {
      const current = queuedWrite;
      queuedWrite = null;
      try {
        const result = await writeColorNow(current.key, current.dword);
        current.resolve(result);
      } catch (error) {
        current.reject(error);
      }
    }
  } finally {
    drainingWrites = false;
    if (queuedWrite) drainColorWrites();
  }
}

function writeColor(key, dword) {
  // Si Windows está ocupado, conservar solamente el color más reciente.
  // Así no se reproducen en ráfaga colores de canciones que ya terminaron.
  return new Promise((resolve, reject) => {
    if (queuedWrite) queuedWrite.resolve({ superseded: true });
    queuedWrite = { key, dword, resolve, reject };
    drainColorWrites();
  });
}

// Fuerza una comprobación PnP real, sin confiar en la caché tras un USB unplug/replug.
async function refreshG203Connection() {
  if (targetLookup) {
    try { await targetLookup; } catch (e) {}
  }
  targetLookup = discoverRegistryTarget();
  try {
    cachedTarget = await targetLookup;
    return { connected: true, device: cachedTarget.name };
  } catch (error) {
    cachedTarget = null;
    return { connected: false, error: error?.message || String(error) };
  } finally {
    targetLookup = null;
  }
}

async function getG203Status() {
  try {
    const target = await getRegistryTarget();
    const values = await readValues(target.key);
    const lampArray = await queryLampArrayStatus();
    return {
      ok: true,
      method: 'Windows LampArray API + Dynamic Lighting registry fallback',
      device: {
        name: target.name,
        vendorId: TARGET_VENDOR_ID,
        productId: TARGET_PRODUCT_ID,
        connected: true,
        available: lampArray.available === true
      },
      lampArray,
      registry: { found: true, color: values.Color, color2: values.Color2 },
      compatibility: getRgbCompatibility()
    };
  } catch (error) {
    cachedTarget = null;
    const lampArray = await queryLampArrayStatus();
    return { ok: false, error: error?.message || String(error), lampArray, compatibility: getRgbCompatibility() };
  }
}

async function applyG203Color(hex) {
  const dword = cssHexToWindowsDword(hex);
  if (dword === null) return { ok: false, error: 'Color hexadecimal inválido.' };
  const lampArray = await applyLampArrayColor(hex);
  if (lampArray?.applied) {
    rgbDiag('lamparray-applied', { hex: String(hex), lampArray });
    return {
      ok: true,
      method: 'LampArray',
      device: lampArray.name || 'Logitech G203 LIGHTSYNC',
      color: '#' + String(hex).replace(/^#/, '').toUpperCase(),
      lampsUpdated: lampArray.lampCount
    };
  }
  rgbDiag('lamparray-not-applied', { nativeLoaded: !!nativeLampArray, hex: String(hex), lampArray });
  if (nativeLampArray) {
    return {
      ok: false,
      method: 'LampArray',
      device: lampArray?.name || 'Logitech G203 LIGHTSYNC',
      error: lampArray?.reason || lampArray?.error || 'Windows no concedió el control LampArray a NowPlaying.',
      lampArray
    };
  }
  try {
    const target = await getRegistryTarget();
    const writeResult = await writeColor(target.psKey, dword);
    if (writeResult && writeResult.superseded) return { ok: true, superseded: true, device: target.name, lampArray };
    return {
      ok: true,
      method: 'registry',
      device: target.name,
      color: '#' + String(hex).replace(/^#/, '').toUpperCase(),
      storedDword: '0x' + dword.toString(16).padStart(8, '0').toUpperCase(),
      lampArray
    };
  } catch (error) {
    cachedTarget = null;
    return { ok: false, error: error?.message || String(error), lampArray };
  }
}

// Windows puede conservar la entrada PnP después de suspenderse, pero dejar
// Dynamic Lighting sin volver a tomar el control del periférico. Actualizamos
// únicamente el interruptor de ESTE dispositivo (nunca el global del usuario)
// para provocar la misma reactivación que desde Configuración.
let lastDynamicLightingRefreshAt = 0;
async function refreshDynamicLightingControl(target) {
  if (!target?.psKey) return { refreshed: false, reason: 'No se encontró la clave del dispositivo.' };
  if (Date.now() - lastDynamicLightingRefreshAt < 20000) {
    return { refreshed: false, reason: 'La iluminación ya se reactivó recientemente.' };
  }
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$globalKey = 'HKCU:\\Software\\Microsoft\\Lighting'",
    "$deviceKey = '" + target.psKey.replace(/'/g, "''") + "'",
    "$globalValue = (Get-ItemProperty -LiteralPath $globalKey -Name AmbientLightingEnabled -ErrorAction SilentlyContinue).AmbientLightingEnabled",
    "$deviceValue = (Get-ItemProperty -LiteralPath $deviceKey -Name AmbientLightingEnabled -ErrorAction SilentlyContinue).AmbientLightingEnabled",
    "if (($null -ne $globalValue -and [int]$globalValue -eq 0) -or ($null -ne $deviceValue -and [int]$deviceValue -eq 0)) { Write-Output 'SKIPPED_USER_DISABLED'; exit 0 }",
    "Set-ItemProperty -LiteralPath $deviceKey -Name AmbientLightingEnabled -Value 0",
    "Start-Sleep -Milliseconds 350",
    "Set-ItemProperty -LiteralPath $deviceKey -Name AmbientLightingEnabled -Value 1",
    "Write-Output 'DEVICE_REACTIVATED'"
  ].join('\n');
  const output = (await run('powershell.exe', powershellEncodedArgs(script))).trim();
  if (output !== 'DEVICE_REACTIVATED') {
    return { refreshed: false, reason: output || 'Windows no confirmó la reactivación.' };
  }
  lastDynamicLightingRefreshAt = Date.now();
  return { refreshed: true };
}

// No se abre ni se reserva LampArray. Los colores quedan como última preferencia de Windows.
async function recoverG203Color(hex) {
  // Tras suspensión, Windows puede conservar la entrada PnP/Registro pero dejar
  // el controlador persistente en un estado viejo. Redescubrimos el G203,
  // reactivamos solo su control Dynamic Lighting y recreamos el escritor.
  cachedTarget = null;
  stopRegistryWriter(new Error('Reiniciando el controlador RGB tras reanudar Windows.'));
  try {
    const target = await getRegistryTarget();
    const refresh = await refreshDynamicLightingControl(target);
    if (refresh.refreshed) console.info('[RGB] Control Dynamic Lighting del G203 reactivado.');
    else if (refresh.reason === 'SKIPPED_USER_DISABLED') console.info('[RGB] Se respetó la configuración de iluminación desactivada por el usuario.');
  } catch (error) {
    console.warn('[RGB] No se pudo reactivar Dynamic Lighting; se intentará aplicar el color igualmente:', error);
  }
  return applyG203Color(hex);
}

function shutdownRgb() {
  cachedTarget = null;
  if (registryWriter) {
    const proc = registryWriter;
    registryWriter = null;
    try { proc.stdin.end(); } catch (e) { try { proc.kill(); } catch (err) {} }
  }
}

module.exports = { getRgbCompatibility, getG203Status, refreshG203Connection, applyG203Color, recoverG203Color, shutdownRgb };
// LampArray diagnostic v3: availability transitions are recorded only when state changes.
