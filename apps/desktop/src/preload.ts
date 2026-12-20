import { contextBridge, ipcRenderer } from 'electron';

const invoke = (channel: string, payload?: unknown) => ipcRenderer.invoke(channel, payload);

contextBridge.exposeInMainWorld('daysCom', {
  listProviders: () => invoke('provider:list'),
  listProviderTemplates: () => invoke('provider:templates'),
  saveProvider: (input: unknown) => invoke('provider:save', input),
  setActiveProvider: (providerId: string) => invoke('provider:set-active', { providerId }),
  selectModel: (providerId: string, modelId: string, reasoning: string) => invoke('provider:select-model', { providerId, modelId, reasoning }),
  discoverModels: (providerId: string) => invoke('provider:discover-models', { providerId }),
  listSessions: (includeArchived: boolean) => invoke('session:list', { includeArchived }),
  createSession: (title?: string) => invoke('session:create', { title }),
  renameSession: (sessionId: string, title: string) => invoke('session:rename', { sessionId, title }),
  archiveSession: (sessionId: string, archived: boolean) => invoke('session:archive', { sessionId, archived }),
  deleteSession: (sessionId: string) => invoke('session:delete', { sessionId }),
  getMessages: (sessionId: string) => invoke('session:messages', { sessionId }),
  sendMessage: (sessionId: string, text: string) => invoke('chat:send', { sessionId, text }),
  cancelRun: (sessionId: string) => invoke('chat:cancel', { sessionId }),
  subscribe: (listener: (event: unknown) => void) => {
    const wrapped = (_event: unknown, payload: unknown) => listener(payload);
    ipcRenderer.on('chat:event', wrapped);
    return () => ipcRenderer.removeListener('chat:event', wrapped);
  },
});
