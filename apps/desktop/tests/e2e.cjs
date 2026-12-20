const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('@playwright/test');
const { spawnSync } = require('node:child_process');

const desktopDirectory = path.resolve(__dirname, '..');
const rootDirectory = path.resolve(desktopDirectory, '../..');
const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'dayscom-e2e-'));
const sampleDocument = path.join(dataDirectory, 'reader-sample.pdf');
const python = path.join(rootDirectory, '.venv', 'Scripts', 'python.exe');
const generated = spawnSync(python, ['-c', "import pymupdf,sys; d=pymupdf.open(); p=d.new_page(); p.insert_text((72,100),'M3 Reader Sample page 1'); p=d.new_page(); p.insert_text((72,100),'M3 Reader Sample page 2'); d.save(sys.argv[1]); d.close()", sampleDocument]);
assert.equal(generated.status, 0);
const requests = [];
let server;
let application;
let page;

function chunk(model, delta, finishReason) {
  return `data: ${JSON.stringify({ id: 'chatcmpl-e2e', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
}

async function startStub() {
  server = http.createServer((request, response) => {
    if (request.method === 'GET' && request.url.endsWith('/models')) {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ object: 'list', data: [{ id: 'test-model', object: 'model', created: 1, owned_by: 'test' }] }));
      return;
    }
    if (request.method !== 'POST' || !request.url.endsWith('/chat/completions')) {
      response.writeHead(404).end();
      return;
    }
    let raw = '';
    request.on('data', (data) => { raw += data; });
    request.on('end', () => {
      const body = JSON.parse(raw);
      requests.push(body);
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const hasTool = body.messages.some((message) => message.role === 'tool');
      if (hasTool) {
        response.write(chunk(body.model, { role: 'assistant', content: '时间工具已执行。' }, 'stop'));
      } else {
        response.write(chunk(body.model, {
          role: 'assistant',
          tool_calls: [{ index: 0, id: 'call_e2e', type: 'function', function: { name: 'get_current_time', arguments: '{}' } }],
        }, 'tool_calls'));
      }
      response.end('data: [DONE]\n\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}/v1`;
}

async function launch() {
  return electron.launch({
    args: ['.'],
    cwd: desktopDirectory,
    env: {
      ...process.env,
      DAYS_COM_DATA_DIR: dataDirectory,
      DAYS_COM_CREDENTIAL_STORE: 'memory',
    },
    timeout: 30_000,
  });
}

(async () => {
  const baseUrl = await startStub();
  try {
    application = await launch();
    page = await application.firstWindow();
    page.on('console', (message) => console.log(`[renderer:${message.type()}] ${message.text()}`));
    page.on('pageerror', (error) => console.error('[renderer:error]', error));
    await page.getByLabel('给 DaysCom 写消息').waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: '模型设置' }).click();
    await page.getByLabel('Base URL').fill(baseUrl);
    await page.getByLabel('API Key').fill('e2e-local-key');
    await page.getByLabel('模型 ID').fill('test-model');
    await page.getByRole('button', { name: '保存配置并从 API 获取模型' }).click();
    await page.getByRole('status').filter({ hasText: '已获取模型列表' }).waitFor();
    await page.getByRole('button', { name: '关闭设置' }).click();
    await page.getByLabel('给 DaysCom 写消息').fill('现在几点？');
    await page.getByRole('button', { name: '发送消息' }).click();
    await page.locator('.message.assistant .message-content').filter({ hasText: '时间工具已执行。' }).waitFor({ timeout: 20_000 });
    assert.equal(requests.length, 2);
    assert.ok(requests[1].messages.some((message) => message.role === 'tool' && message.content.includes('Asia/Shanghai')));
    if (process.env.DAYS_COM_SCREENSHOT) await page.screenshot({ path: process.env.DAYS_COM_SCREENSHOT, fullPage: true });
    await application.close();
    application = null;

    application = await launch();
    page = await application.firstWindow();
    await page.locator('.message.assistant .message-content').filter({ hasText: '时间工具已执行。' }).waitFor({ timeout: 20_000 });
    await application.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
    }, sampleDocument);
    await page.getByRole('button', { name: '阅读', exact: true }).click();
    await page.getByRole('button', { name: '＋ 导入文档' }).click();
    await page.locator('.react-pdf__Page').waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: '下一页' }).click();
    await page.locator('.reader-status').filter({ hasText: '第 2 页，共 2 页' }).waitFor();
    await page.waitForTimeout(350);
    assert.equal(await page.getByLabel('当前页码').inputValue(), '2');
    if (process.env.DAYS_COM_SCREENSHOT) await page.screenshot({ path: process.env.DAYS_COM_SCREENSHOT, fullPage: true });
    await page.getByRole('button', { name: '日程', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建日程' }).click();
    await page.getByLabel('日程标题').fill('M2 验收日程');
    await page.getByRole('button', { name: '保存日程' }).click();
    await page.locator('.event-chip').filter({ hasText: 'M2 验收日程' }).waitFor();
    await page.getByRole('button', { name: '日记', exact: true }).click();
    await page.getByRole('button', { name: '＋ 写日记' }).click();
    await page.getByLabel('日记标题').fill('M2 验收日记');
    await page.getByLabel('日记正文').fill('今天完成了工具总线和日程日记。');
    await page.getByRole('button', { name: '保存日记' }).click();
    await page.locator('.diary-list-item').filter({ hasText: 'M2 验收日记' }).waitFor();
    await application.close();
    application = null;

    application = await launch();
    page = await application.firstWindow();
    await page.getByRole('button', { name: '阅读', exact: true }).click();
    await page.locator('.document-card').filter({ hasText: 'reader-sample.pdf' }).click();
    await page.locator('.react-pdf__Page').waitFor({ timeout: 20_000 });
    assert.equal(await page.getByLabel('当前页码').inputValue(), '2');
    await page.getByRole('button', { name: '日程', exact: true }).click();
    await page.locator('.event-chip').filter({ hasText: 'M2 验收日程' }).waitFor();
    await page.getByRole('button', { name: '日记', exact: true }).click();
    await page.locator('.diary-list-item').filter({ hasText: 'M2 验收日记' }).waitFor();
    await application.close();
    application = null;
    console.log('Electron E2E passed: M1 chat, M2 schedule/diary and M3 PDF reader creation and restart persistence');
  } catch (error) {
    if (page) {
      console.error('Failed Electron page:', page.url(), await page.locator('body').innerText());
      if (process.env.DAYS_COM_SCREENSHOT) await page.screenshot({ path: process.env.DAYS_COM_SCREENSHOT, fullPage: true });
    }
    throw error;
  } finally {
    if (application) await application.close();
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
