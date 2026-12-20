const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('floating', {
  action: (action, data) => ipcRenderer.invoke('dayscom:floating', action, data),
  subscribe: listener => {
    const forward = (_event, data) => listener(data);
    ipcRenderer.on('dayscom:floating-state', forward);
    return () => ipcRenderer.removeListener('dayscom:floating-state', forward);
  },
});
