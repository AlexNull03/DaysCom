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
    const long='长草稿'.repeat(130000)+'保留结尾';
    assert.ok(Buffer.byteLength(long)>1024*1024);
    assert.ok((await bridge.send('conversation.draft',{id:conversation.id,body:long,revision:1},epoch)).ok);
    assert.equal((await bridge.send('conversation.messages',{id:conversation.id},epoch)).data.conversation.draft,long);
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

test('long event and reply fragments cross the Python bridge in order', async()=>{
  const script=[
    'import json,sys',
    'from dayscom import rpc',
    'rpc.MAX_FRAME=4096',
    'request=json.loads(sys.stdin.readline())',
    'body="网页🙂"*20000+"最后一句"',
    'rpc.send({"event":"chat.finished","body":body})',
    'rpc.send({"request_id":request["request_id"],"result":{"body":body}})',
  ].join('\n');
  const events=[];
  const bridge=new Bridge(python,['-c',script],{
    cwd:path.join(root,'service'),env:{...process.env,PYTHONUTF8:'1'},
  },item=>events.push(item),()=>{});
  const exited=once(bridge.child,'close');
  try {
    const result=await bridge.send('long-response');
    const body='网页🙂'.repeat(20000)+'最后一句';
    assert.equal(result.body,body);
    assert.deepEqual(events,[{event:'chat.finished',body}]);
  } finally {
    bridge.close();
    await exited;
  }
});
