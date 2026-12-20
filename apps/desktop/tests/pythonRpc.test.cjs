const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { PythonRpc } = require('../dist/pythonRpc.js');

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = () => {};
  child.stdin = new EventEmitter();
  child.stdin.write = (line, callback) => {
    child.lastRequest = JSON.parse(line);
    callback();
  };
  child.stdin.end = () => {};
  child.killed = false;
  child.kill = () => { child.killed = true; };
  return child;
}

test('JSON-RPC handles split responses and structured errors', async () => {
  const child = fakeChild();
  const rpc = new PythonRpc(child);
  const success = rpc.request('app.ping');
  const request = child.lastRequest;
  const response = `${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { status: 'ok' } })}\n`;
  child.stdout.emit('data', response.slice(0, 15));
  child.stdout.emit('data', response.slice(15));
  assert.deepEqual(await success, { status: 'ok' });

  const failure = rpc.request('bad.method');
  const failedId = child.lastRequest.id;
  child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: failedId, error: { message: '拒绝', data: { code: 'permission_denied' } } })}\n`);
  await assert.rejects(failure, (error) => error.code === 'permission_denied');
  rpc.close();
});

test('chat notifications reach subscribers', async () => {
  const child = fakeChild();
  const rpc = new PythonRpc(child);
  const event = new Promise((resolve) => rpc.once('chat-event', resolve));
  child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', method: 'chat.event', params: { type: 'message.delta', delta: '你好' } })}\n`);
  assert.equal((await event).delta, '你好');
  rpc.close();
});
