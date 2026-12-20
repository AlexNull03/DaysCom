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
  makeReaderSearchable: (documentId: string) => invoke('reader:make-searchable', { documentId }),
  getOcrConfig: () => invoke('ocr:get-config'),
  saveOcrConfig: (baseUrl: string, token?: string) => invoke('ocr:save-config', { baseUrl, token }),
  chooseVideos: () => invoke('video:choose'),
  listVideos: () => invoke('video:list'),
  importVideo: (path: string) => invoke('video:import', { path }),
  setVideoState: (videoId: string, positionMs: number, durationMs: number, playbackState: string, volume: number, playbackRate: number) => invoke('video:set-state', { videoId, positionMs, durationMs, playbackState, volume, playbackRate }),
  getMediaUrl: (path: string) => invoke('media:url', { path }),
  browserAction: (action: string, payload: Record<string, unknown> = {}) => invoke('browser:action', { action, ...payload }),
  subscribeBrowser: (listener: (state: unknown) => void) => {
    const wrapped = (_event: unknown, payload: unknown) => listener(payload);
    ipcRenderer.on('browser:state', wrapped);
    return () => ipcRenderer.removeListener('browser:state', wrapped);
  },
  listMemories: (sessionId?: string) => invoke('memory:list', { sessionId }),
  deleteMemory: (memoryId: string) => invoke('memory:delete', { memoryId }),
  exportSession: (sessionId: string, messageIds: string[], format: string) => invoke('session:export', { sessionId, messageIds, format }),
  subscribe: (listener: (event: unknown) => void) => {
    const wrapped = (_event: unknown, payload: unknown) => listener(payload);
    ipcRenderer.on('chat:event', wrapped);
    return () => ipcRenderer.removeListener('chat:event', wrapped);
  },
});
