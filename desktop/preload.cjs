const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  request: (method, params, epoch) => ipcRenderer.invoke('dayscom:request', method, params, epoch),
  chooseWorkspace: (epoch) => ipcRenderer.invoke('dayscom:workspace', epoch),
  confirm: (title, message, detail) => ipcRenderer.invoke('dayscom:confirm', title, message, detail),
  browser: (method, params, epoch) => ipcRenderer.invoke('dayscom:browser', method, params, epoch),
  exchange: (method, params, epoch) => ipcRenderer.invoke('dayscom:exchange', method, params, epoch),
  mediaTask: (params, epoch) => ipcRenderer.invoke('dayscom:media-task', params, epoch),
  windowAction: action => ipcRenderer.invoke('dayscom:window', action),
  closeReady: (ready) => ipcRenderer.invoke('dayscom:close-ready', ready),
  floatingChat: data => ipcRenderer.invoke('dayscom:floating', 'update', data),
  evidence: (id,key) => ipcRenderer.invoke('dayscom:evidence',id,key),
  attachment: epoch => ipcRenderer.invoke('dayscom:attachment',epoch),
  video: (operation, params, epoch) => ipcRenderer.invoke('dayscom:video', operation, params, epoch),
  reader: (operation, params, epoch) => ipcRenderer.invoke('dayscom:reader', operation, params, epoch),
  subscribe: (listener) => {
    const forward = (_event, data) => listener(data);
    ipcRenderer.on('dayscom:event', forward);
    return () => ipcRenderer.removeListener('dayscom:event', forward);
  },
});
