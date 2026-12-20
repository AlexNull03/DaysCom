export type ProviderProtocol = 'openai-chat' | 'openai-responses';
export type MessageStatus = 'streaming' | 'complete' | 'interrupted' | 'error';

export interface ModelConfig {
  id: string;
  externalModelId: string;
  displayName: string;
  reasoningOptions: string[];
  defaultReasoning: string;
  favorite: boolean;
  enabled: boolean;
  source: 'manual' | 'discovered';
}

export interface ProviderConfig {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  credentialRef: string;
  apiKeySet: boolean;
  models: ModelConfig[];
  selectedModelId: string | null;
  selectedReasoning: string;
  isActive: boolean;
}

export interface ProviderTemplate {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  experimental: boolean;
}

export interface SaveProviderInput {
  id?: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  apiKey?: string;
  modelId: string;
  reasoningOptions: string[];
  selectedReasoning: string;
  isActive: boolean;
}

export interface SessionView {
  id: string;
  title: string;
  archivedAt: string | null;
  activeRunId: string | null;
  createdAt: string;
  updatedAt: string;
  lastMessage: string;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  runId: string | null;
  role: 'user' | 'assistant';
  sequence: number;
  contentMarkdown: string;
  status: MessageStatus;
  errorCode: string | null;
  createdAt: string;
}

export interface SendMessageResult {
  runId: string;
  assistantMessageId: string;
}

export type ChatEvent =
  | { type: 'message.delta'; sessionId: string; runId: string; messageId: string; delta: string }
  | { type: 'message.completed'; sessionId: string; runId: string; messageId: string; content: string; status: MessageStatus }
  | { type: 'message.error'; sessionId: string; runId: string; messageId: string; code: string; message: string }
  | { type: 'tool.status'; sessionId: string; runId: string; name: string; status: 'running' | 'completed' }
  | ({ type: 'approval.requested' } & ApprovalRequest);

export interface ToolPermission {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
  risk: 'low' | 'medium' | 'high';
}

export interface WorkspaceConfig {
  root: string;
  defaultRoot: string;
}

export interface ScheduleEvent {
  id: string;
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  startAtUtc: string | null;
  endAtUtc: string | null;
  startDate: string | null;
  endDate: string | null;
  timeZone: string;
  recurrenceRule: string;
  recurrenceSeriesId: string | null;
  reminders: number[];
  status: 'pending' | 'completed' | 'cancelled';
  tags: string[];
  color: string;
  version: number;
  occurrenceId: string | null;
}

export type ScheduleEventInput = Partial<ScheduleEvent> & { title: string };

export interface DiaryEntry {
  id: string;
  entryDate: string;
  title: string;
  contentMarkdown: string;
  authorType: 'user' | 'ai';
  tags: string[];
  agentAccess: 'inherit' | 'allow' | 'deny';
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalRequest {
  approvalId: string;
  sessionId: string;
  runId: string;
  toolName: string;
  arguments: Record<string, unknown>;
}

export interface ReaderDocument {
  id: string;
  name: string;
  originPath: string;
  sourcePath: string;
  normalizedPdfPath: string;
  originalHash: string;
  sourceFormat: string;
  converter: string;
  converterVersion: string;
  pageCount: number;
  currentPage: number;
  zoom: number;
  viewMode: 'single' | 'continuous';
  ocrStatus: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReaderOpenResult {
  instanceId: string;
  document: ReaderDocument;
}

export interface ReaderAnnotation {
  id: string;
  documentId: string;
  pageNumber: number;
  type: 'ink' | 'text' | 'image';
  data: {
    points?: [number, number][];
    color?: string;
    width?: number;
    opacity?: number;
    x?: number;
    y?: number;
    height?: number;
    text?: string;
    fontSize?: number;
    background?: string;
    base64?: string;
    dataUrl?: string;
    rotation?: number;
  };
}

export interface AnnotationState {
  annotations: ReaderAnnotation[];
  version: number;
  cursor: number;
  canUndo: boolean;
  canRedo: boolean;
}

export interface VideoRecord {
  id: string;
  name: string;
  sourcePath: string;
  durationMs: number;
  positionMs: number;
  playbackState: string;
  volume: number;
  playbackRate: number;
  updatedAt: string;
}

export interface BrowserState {
  activeId: string;
  aiState: 'off' | 'active' | 'paused' | 'collaborative';
  tabs: { id: string; url: string; title: string; loading: boolean }[];
  history: { url: string; title: string; visitedAt: string }[];
  bookmarks: { id: string; url: string; title: string }[];
  downloads: { path: string; state: string }[];
}

export interface DaysComApi {
  listProviders(): Promise<ProviderConfig[]>;
  listProviderTemplates(): Promise<ProviderTemplate[]>;
  saveProvider(input: SaveProviderInput): Promise<ProviderConfig[]>;
  setActiveProvider(providerId: string): Promise<ProviderConfig[]>;
  selectModel(providerId: string, modelId: string, reasoning: string): Promise<ProviderConfig[]>;
  discoverModels(providerId: string): Promise<ProviderConfig[]>;
  listSessions(includeArchived: boolean): Promise<SessionView[]>;
  createSession(title?: string): Promise<SessionView>;
  renameSession(sessionId: string, title: string): Promise<void>;
  archiveSession(sessionId: string, archived: boolean): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  getMessages(sessionId: string): Promise<ChatMessage[]>;
  sendMessage(sessionId: string, text: string): Promise<SendMessageResult>;
  cancelRun(sessionId: string): Promise<void>;
  listToolPermissions(): Promise<ToolPermission[]>;
  setToolPermission(permission: string, enabled: boolean): Promise<ToolPermission[]>;
  resolveApproval(approvalId: string, approved: boolean): Promise<void>;
  getWorkspaceConfig(): Promise<WorkspaceConfig>;
  setWorkspaceRoot(path: string): Promise<WorkspaceConfig>;
  getScheduleEvent(eventId: string): Promise<ScheduleEvent>;
  listSchedule(rangeStart: string, rangeEnd: string, query?: string): Promise<ScheduleEvent[]>;
  createScheduleEvent(event: ScheduleEventInput): Promise<ScheduleEvent>;
  updateScheduleEvent(eventId: string, expectedVersion: number, patch: Partial<ScheduleEvent>, recurrenceScope?: 'series'): Promise<ScheduleEvent>;
  deleteScheduleEvent(eventId: string, expectedVersion: number, recurrenceScope?: 'series'): Promise<void>;
  listDiary(dateFrom?: string, dateTo?: string, query?: string): Promise<DiaryEntry[]>;
  createDiary(entry: Partial<DiaryEntry>): Promise<DiaryEntry>;
  updateDiary(entryId: string, expectedVersion: number, patch: Partial<DiaryEntry>): Promise<DiaryEntry>;
  deleteDiary(entryId: string, expectedVersion: number): Promise<void>;
  getDiaryRevisions(entryId: string): Promise<DiaryEntry[]>;
  chooseDocuments(): Promise<string[]>;
  listReaderDocuments(): Promise<ReaderDocument[]>;
  importReaderDocument(path: string): Promise<ReaderDocument>;
  openReaderDocument(documentId: string): Promise<ReaderOpenResult>;
  closeReaderDocument(instanceId: string): Promise<void>;
  setReaderState(instanceId: string, currentPage: number, zoom: number, viewMode?: 'single' | 'continuous', visiblePages?: { page: number; visibleRatio: number }[]): Promise<ReaderDocument>;
  getReaderPdf(documentId: string): Promise<{ base64: string; bytes: number }>;
  getReaderAnnotations(documentId: string, pageNumber?: number): Promise<AnnotationState>;
  applyReaderAnnotation(documentId: string, operation: 'upsert' | 'delete', annotation: ReaderAnnotation, expectedVersion: number): Promise<AnnotationState>;
  undoReaderAnnotation(documentId: string): Promise<AnnotationState>;
  redoReaderAnnotation(documentId: string): Promise<AnnotationState>;
  renderReaderCombined(documentId: string): Promise<{ path: string; pageCount: number; version: number; warnings: string[] }>;
  showFileInFolder(path: string): Promise<void>;
  makeReaderSearchable(documentId: string): Promise<{ path: string; textBlocks: number; document: ReaderDocument }>;
  getOcrConfig(): Promise<{ baseUrl: string; tokenSet: boolean }>;
  saveOcrConfig(baseUrl: string, token?: string): Promise<{ baseUrl: string; tokenSet: boolean }>;
  chooseVideos(): Promise<string[]>;
  listVideos(): Promise<VideoRecord[]>;
  importVideo(path: string): Promise<VideoRecord>;
  setVideoState(videoId: string, positionMs: number, durationMs: number, playbackState: string, volume: number, playbackRate: number): Promise<VideoRecord>;
  getMediaUrl(path: string): Promise<string>;
  browserAction(action: string, payload?: Record<string, unknown>): Promise<any>;
  subscribeBrowser(listener: (state: BrowserState) => void): () => void;
  listMemories(sessionId?: string): Promise<any[]>;
  deleteMemory(memoryId: string): Promise<void>;
  exportSession(sessionId: string, messageIds: string[], format: 'json' | 'txt' | 'markdown' | 'xlsx' | 'csv'): Promise<{ path: string; count: number } | null>;
  subscribe(listener: (event: ChatEvent) => void): () => void;
}
