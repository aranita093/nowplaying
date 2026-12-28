const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nowplayingApp', {
  setSize: (w, h) => ipcRenderer.send('np:size', w, h),
  toggleFullscreen: enabled => ipcRenderer.send('np:fullscreen', !!enabled),
  onFullscreen: callback => {
    if (typeof callback === 'function') ipcRenderer.on('np:fullscreen-state', (_event, enabled) => callback(!!enabled));
  },
  setIgnore: b => ipcRenderer.send('np:ignore', !!b),
  dragStart: () => ipcRenderer.send('np:dragstart'),
  dragEnd: () => ipcRenderer.send('np:dragend'),
  needLink: msg => ipcRenderer.send('np:needlink', String(msg || '')),
  saveLink: url => ipcRenderer.invoke('np:savelink', String(url || '')),
  spotifyLogin: url => ipcRenderer.invoke('np:spotify:login', String(url || '')),
  applySettings: url => ipcRenderer.invoke('np:apply', String(url || '')),
  onSettings: callback => {
    if (typeof callback === 'function') ipcRenderer.on('np:settings', (_event, url) => callback(String(url || '')));
  },
  rgbGetStatus: () => ipcRenderer.invoke('np:rgb:list'),
  rgbTestColor: hex => ipcRenderer.invoke('np:rgb:test', String(hex || '')),
  rgbLampDetails: () => ipcRenderer.invoke('np:rgb:lamp-details'),
  rgbSetLampColor: (index, hex) => ipcRenderer.invoke('np:rgb:lamp-index', Number(index), String(hex || '')),
  rgbSetUniformColor: () => ipcRenderer.invoke('np:rgb:lamp-uniform'),
  rgbSetColor: hex => ipcRenderer.invoke('np:rgb:apply', String(hex || '')),
  rgbSetPalette: (colors, requestId) => ipcRenderer.invoke('np:rgb:palette', Array.isArray(colors) ? colors : [], Number(requestId) || 0),
  colorDiagnostic: data => ipcRenderer.invoke('np:color:diagnostic', data),
  rgbOpenSettings: () => ipcRenderer.invoke('np:rgb:settings'),
  hubAction: (action, value) => ipcRenderer.invoke('np:hub:action', String(action || ''), value),
  windowsAccent: (hex, requestId) => ipcRenderer.invoke('np:windows-accent', String(hex || ''), Number(requestId) || 0)
});