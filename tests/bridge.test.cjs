const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { Bridge } = require('../desktop/bridge.cjs');

const root = path.resolve(__dirname, '..');
const python = process.env.DAYSCOM_PYTHON || path.join(root, '.dayscom-venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

test('desktop pipe handshake, input validation, persistence and epoch isolation', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dayscom-bridge-'));
  const bridge = new Bridge(python, ['-m', 'dayscom.rpc', home], {
    cwd: path.join(root, 'service'), env: { ...process.env, PYTHONUTF8: '1' },
  }, () => {}, () => {});
  const exited = once(bridge.child, 'close');
  try {
    assert.equal((await bridge.send('hello')).data.version, 1);
    const profile = (await bridge.send('profile.create', { name: '测试用户' })).data;
    const { epoch } = (await bridge.send('profile.activate', { id: profile.id })).data;
    assert.equal((await bridge.send('unknown', {}, epoch)).error.code, 'UNKNOWN_METHOD');
    const conversation = (await bridge.send('conversation.new', {}, epoch)).data;
    assert.equal((await bridge.send('conversation.draft', { id: conversation.id, body: '你好', revision: 0 }, epoch)).ok, true);
    assert.equal((await bridge.send('conversation.messages', { id: conversation.id }, epoch)).data.conversation.draft, '你好');
    assert.equal((await bridge.send('state', {}, epoch - 1)).error.code, 'STALE_PROFILE');
    bridge.close();
    await exited;
    await assert.rejects(() => bridge.send('hello'));
  } finally {
    if (!bridge.closed) {
      bridge.close();
      await exited;
    }
    await rm(home, { recursive: true, force: true });
  }
});
