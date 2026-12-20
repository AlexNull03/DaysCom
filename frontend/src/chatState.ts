import type { ChatEvent, ChatMessage } from '@dayscom/contracts';

export function applyChatEvent(messages: ChatMessage[], event: ChatEvent): ChatMessage[] {
  if (event.type === 'tool.status' || event.type === 'approval.requested') return messages;
  const index = messages.findIndex((message) => message.id === event.messageId);
  if (index < 0) {
    if (event.type !== 'message.delta') return messages;
    return [...messages, {
      id: event.messageId,
      sessionId: event.sessionId,
      runId: event.runId,
      role: 'assistant',
      sequence: (messages.at(-1)?.sequence ?? 0) + 1,
      contentMarkdown: event.delta,
      status: 'streaming',
      errorCode: null,
      createdAt: new Date().toISOString(),
    }];
  }
  return messages.map((message, messageIndex) => {
    if (messageIndex !== index) return message;
    if (event.type === 'message.delta') return { ...message, contentMarkdown: message.contentMarkdown + event.delta, status: 'streaming' };
    if (event.type === 'message.completed') return { ...message, contentMarkdown: event.content, status: event.status };
    return { ...message, contentMarkdown: event.message, status: 'error', errorCode: event.code };
  });
}

export function mergeMessages(fetched: ChatMessage[], current: ChatMessage[]): ChatMessage[] {
  const live = new Map(current.map((message) => [message.id, message]));
  return fetched.map((message) => {
    const existing = live.get(message.id);
    if (existing && existing.contentMarkdown.length > message.contentMarkdown.length) return existing;
    return message;
  });
}

export function estimateContextTokens(messages: ChatMessage[]): number {
  return Math.ceil(messages.reduce((total, message) => total + message.contentMarkdown.length, 0) / 2);
}
