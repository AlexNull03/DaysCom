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
  listToolPermissions: () => invoke('tool:permissions'),
  setToolPermission: (permission: string, enabled: boolean) => invoke('tool:set-permission', { permission, enabled }),
  resolveApproval: (approvalId: string, approved: boolean) => invoke('tool:resolve-approval', { approvalId, approved }),
  getWorkspaceConfig: () => invoke('workspace:get-config'),
  setWorkspaceRoot: (path: string) => invoke('workspace:set-root', { path }),
  getScheduleEvent: (eventId: string) => invoke('schedule:get', { eventId }),
  listSchedule: (rangeStart: string, rangeEnd: string, query = '') => invoke('schedule:list', { rangeStart, rangeEnd, query }),
  createScheduleEvent: (event: unknown) => invoke('schedule:create', { event }),
  updateScheduleEvent: (eventId: string, expectedVersion: number, patch: unknown, recurrenceScope = 'series') => invoke('schedule:update', { eventId, expectedVersion, patch, recurrenceScope }),
  deleteScheduleEvent: (eventId: string, expectedVersion: number, recurrenceScope = 'series') => invoke('schedule:delete', { eventId, expectedVersion, recurrenceScope }),
  listDiary: (dateFrom?: string, dateTo?: string, query = '') => invoke('diary:list', { dateFrom, dateTo, query }),
  createDiary: (entry: unknown) => invoke('diary:create', { entry }),
  updateDiary: (entryId: string, expectedVersion: number, patch: unknown) => invoke('diary:update', { entryId, expectedVersion, patch }),
  deleteDiary: (entryId: string, expectedVersion: number) => invoke('diary:delete', { entryId, expectedVersion }),
  getDiaryRevisions: (entryId: string) => invoke('diary:revisions', { entryId }),
  chooseDocuments: () => invoke('reader:choose'),
  listReaderDocuments: () => invoke('reader:list'),
  importReaderDocument: (path: string) => invoke('reader:import', { path }),
  openReaderDocument: (documentId: string) => invoke('reader:open', { documentId }),
  closeReaderDocument: (instanceId: string) => invoke('reader:close', { instanceId }),
  setReaderState: (instanceId: string, currentPage: number, zoom: number, viewMode?: string, visiblePages?: { page: number; visibleRatio: number }[]) => invoke('reader:set-state', { instanceId, currentPage, zoom, viewMode, visiblePages }),
  getReaderPdf: (documentId: string) => invoke('reader:pdf', { documentId }),
  getReaderAnnotations: (documentId: string, pageNumber?: number) => invoke('reader:annotations', { documentId, pageNumber }),
  applyReaderAnnotation: (documentId: string, operation: string, annotation: unknown, expectedVersion: number) => invoke('reader:apply-annotation', { documentId, operation, annotation, expectedVersion }),
  undoReaderAnnotation: (documentId: string) => invoke('reader:undo', { documentId }),
  redoReaderAnnotation: (documentId: string) => invoke('reader:redo', { documentId }),
  renderReaderCombined: (documentId: string) => invoke('reader:render-combined', { documentId }),
  showFileInFolder: (path: string) => invoke('reader:show-file', { path }),
  subscribe: (listener: (event: unknown) => void) => {
    const wrapped = (_event: unknown, payload: unknown) => listener(payload);
    ipcRenderer.on('chat:event', wrapped);
    return () => ipcRenderer.removeListener('chat:event', wrapped);
  },
});
