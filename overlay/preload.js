const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nowplayingApp', {
  setSize: (w, h) => ipcRenderer.send('np:size', w, h),
  setIgnore: b => ipcRenderer.send('np:ignore', !!b),
  dragStart: () => ipcRenderer.send('np:dragstart'),
  dragEnd: () => ipcRenderer.send('np:dragend'),
  needLink: msg => ipcRenderer.send('np:needlink', String(msg || '')),
  saveLink: url => ipcRenderer.invoke('np:savelink', String(url || '')),
  applySettings: url => ipcRenderer.invoke('np:apply', String(url || '')),
  rgbGetStatus: () => ipcRenderer.invoke('np:rgb:list'),
  rgbTestColor: hex => ipcRenderer.invoke('np:rgb:test', String(hex || '')),
  rgbSetColor: hex => ipcRenderer.invoke('np:rgb:apply', String(hex || '')),
  rgbOpenSettings: () => ipcRenderer.invoke('np:rgb:settings')
});

[executed on device: LaMaleducada (42bacefe-17ab-4d76-a394-8d120db4259d)]