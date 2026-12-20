import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { ChatMessage } from '@dayscom/contracts';
import { applyChatEvent, estimateContextTokens, mergeMessages } from './chatState';

const assistant: ChatMessage = {
  id: 'msg_1', sessionId: 'ses_1', runId: 'run_1', role: 'assistant', sequence: 2,
  contentMarkdown: '', status: 'streaming', errorCode: null, createdAt: '2026-01-01T00:00:00Z',
};

test('stream deltas and completion update one assistant message', () => {
  const streamed = applyChatEvent([assistant], { type: 'message.delta', sessionId: 'ses_1', runId: 'run_1', messageId: 'msg_1', delta: '你好' });
  assert.equal(streamed[0]?.contentMarkdown, '你好');
  const completed = applyChatEvent(streamed, { type: 'message.completed', sessionId: 'ses_1', runId: 'run_1', messageId: 'msg_1', content: '你好，朋友', status: 'complete' });
  assert.equal(completed[0]?.status, 'complete');
  assert.equal(completed[0]?.contentMarkdown, '你好，朋友');
});

test('a delayed database read cannot erase newer deltas', () => {
  const merged = mergeMessages([assistant], [{ ...assistant, contentMarkdown: '已经到达的内容' }]);
  assert.equal(merged[0]?.contentMarkdown, '已经到达的内容');
});

test('context estimate is deterministic', () => {
  assert.equal(estimateContextTokens([{ ...assistant, contentMarkdown: '12345678' }]), 4);
});
