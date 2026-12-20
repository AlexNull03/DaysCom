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
  | { type: 'tool.status'; sessionId: string; runId: string; name: string; status: 'running' | 'completed' };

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
  subscribe(listener: (event: ChatEvent) => void): () => void;
}
