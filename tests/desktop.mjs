import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const python = process.env.DAYSCOM_PYTHON || path.join(root, '.dayscom-venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const execute = promisify(execFile);
const env = { ...process.env, PYTHONUTF8: '1', DAYSCOM_PYTHON: python, PYTHONPATH: path.join(root, 'service') };
const home = await mkdtemp(path.join(os.tmpdir(), 'dayscom-desktop-'));
const evidence = path.join(root, 'test-results', 'desktop');
const sandbox = path.join(home, 'sample-workspace');
await mkdir(sandbox);
await mkdir(evidence, { recursive: true });
await writeFile(path.join(sandbox, 'sample.txt'), '回归数据', 'utf8');

const recorded = [];
const mock = createServer(async (req, res) => {
  if (req.url === '/v1/models') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ object: 'list', data: [{ object: 'model', id: 'dayscom-test-model', created: 0, owned_by: 'fixture' }] }));
    return;
  }
  if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer dayscom-test-fixture') {
    res.writeHead(404);
    res.end('{}');
    return;
  }
  const chunks = [];
  for await (const part of req) chunks.push(part);
  const payload = JSON.parse(Buffer.concat(chunks));
  recorded.push(payload);
  const prompt = payload.messages.findLast(item => item.role === 'user')?.content || '';
  if (prompt.includes('模拟限流')) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'fixture rate limit', type: 'fixture' } }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const event = (delta, finish_reason = null, usage) => res.write('data: ' + JSON.stringify({
    id: 'fixture-chat-1', object: 'chat.completion.chunk', created: 1700000000, model: 'dayscom-test-model',
    choices: usage ? [] : [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}),
  }) + '\n\n');
  const end = () => {
    event({}, null, { total_tokens: 22, prompt_tokens: 17, completion_tokens: 5 });
    res.end('data: [DONE]\n\n');
  };
  event({ role: 'assistant' });
  if (prompt.includes('申请写入') && !payload.messages.some(m => m.role === 'tool')) {
    event({ tool_calls: [{
      index: 0, id: 'testcall', type: 'function',
      function: { name: 'workspace_write', arguments: JSON.stringify({ path: 'example.txt', text: '写入成功', overwrite: false }) },
    }] });
    event({}, 'tool_calls');
    end();
    return;
  }
  if (prompt.includes('正在生成')) {
    event({ content: '这段将保留' });
    const deadline = setTimeout(() => { event({}, 'stop'); end(); }, 7000);
    res.on('close', () => clearTimeout(deadline));
    return;
  }
  event({ content: prompt.includes('申请写入') ? '已处理工具返回。' : '已收到。这是桌面联调。' });
  setTimeout(() => { event({}, 'stop'); end(); }, 60);
});

await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${mock.address().port}/v1`;
let app;
let page;
let problems = [];
const get = (name, exact = true) => page.getByRole('button', { name, exact }).first();
async function show(text) {
  await page.getByText(text, { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 });
}
async function start() {
  app = await electron.launch({ args: [root], cwd: root, env: { ...env, DAYSCOM_DATA_DIR: home } });
  page = await app.firstWindow();
  page.on('pageerror', error => problems.push(error.message));
}
async function signIn() {
  await get('选择本机用户').click();
  await get('桌面验收', false).click();
}
async function typeSend(text) {
  const input = page.getByRole('textbox', { name: '给 DaysCom 写消息' });
  await input.fill(text);
  await get('发送消息').waitFor();
  await page.waitForFunction(() => !document.querySelector('button[aria-label="发送消息"]')?.disabled);
  await input.press('Enter');
}

try {
  await execute(python, [path.join(root, 'tests', 'seed_desktop.py'), 'create', home, base, sandbox], { env });
  await start();
  await show('欢迎来到 DaysCom');
  await signIn();
  await get('创建新会话').click();
  const input = page.getByRole('textbox', { name: '给 DaysCom 写消息' });
  await input.fill('输入法候选测试');
  await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true });
  assert.equal(await page.getByRole('article').count(), 0);
  await typeSend('你好，DaysCom');
  await show('已收到。这是桌面联调。');
  await typeSend('正在生成');
  await show('这段将保留');
  await get('停止回复').click();
  await show('已停止回复');
  await typeSend('模拟限流');
  await show('请求达到服务限制，请稍后重试或检查账户额度。');
  await page.screenshot({ path: path.join(evidence, 'rate-limit.png') });
  assert.ok(recorded.some(entry => entry.stream && entry.model === 'dayscom-test-model'));

  await get('提问').click();
  await get('执行 · 可申请写入').click();
  await typeSend('申请写入一号');
  await show('保存文件');
  await get('拒绝').click();
  await show('已处理工具返回。');
  await assert.rejects(readFile(path.join(sandbox, 'example.txt'), 'utf8'), { code: 'ENOENT' });
  await typeSend('申请写入二号');
  await show('保存文件');
  await get('允许本次').click();
  await get('发送消息').waitFor();
  assert.equal(await readFile(path.join(sandbox, 'example.txt'), 'utf8'), '写入成功');

  await get('会话菜单 你好，DaysCom').click();
  await get('重命名').click();
  await page.getByRole('textbox', { name: '会话名称' }).fill('界面和工具联调');
  await get('保存名称').click();
  await show('界面和工具联调');
  await input.fill('保留的草稿');
  await get('桌面验收 切换用户', false).click();
  await page.getByRole('textbox', { name: '新用户名称' }).fill('隔离用户');
  await get('创建用户').click();
  await show('尚无会话');
  assert.equal(await page.getByRole('article').count(), 0);
  await get('隔离用户 切换用户', false).click();
  await get('桌面验收', false).click();
  await input.waitFor();
  assert.equal(await input.inputValue(), '保留的草稿');

  const cdp = await page.context().newCDPSession(page);
  for (const [width, height] of [[1440,900],[1280,720],[1024,768],[768,1024],[390,844]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, mobile: false, deviceScaleFactor: 1 });
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height], { timeout: 4000 });
    await input.scrollIntoViewIfNeeded();
    const visible = await input.boundingBox();
    assert.ok(visible.y >= 0 && visible.y + visible.height <= height, JSON.stringify({ width, height, visible }));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(evidence, `workbench-${width}x${height}.png`) });
  }
  await get('打开会话抽屉').click();
  await get('关闭侧栏').waitFor();
  await get('关闭侧栏').click();
  await get('会话设置').click();
  await show('工具权限');
  await get('关闭会话设置').click();

  await app.close();
  app = null;
  await start();
  await show('欢迎来到 DaysCom');
  await signIn();
  await page.getByRole('textbox', { name: '给 DaysCom 写消息' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '给 DaysCom 写消息' }).inputValue(), '保留的草稿');
  assert.deepEqual(problems, []);
  console.log('Electron + Python + Agents SDK: login, chat stream, stop, rate limit, tool deny/allow, drafts and five layouts.');
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
    console.error((await page.locator('main').innerText().catch(() => '')).slice(-1500));
  }
  throw error;
} finally {
  if (app) await app.close();
  mock.closeAllConnections();
  await new Promise(resolve => mock.close(resolve));
  await execute(python, [path.join(root, 'tests', 'seed_desktop.py'), 'cleanup', home], { env }).catch(() => {});
  await rm(home, { recursive: true, force: true });
}
