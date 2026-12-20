const { app, BrowserWindow, dialog, ipcMain, protocol, session } = require('electron');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Bridge } = require('./bridge.cjs');
const { FORMATS, VideoSource } = require('./media.cjs');
const { Reader } = require('./reader.cjs');

const root = path.join(__dirname, '..');
const index = path.join(root, 'dist', 'index.html');
const trustedUrl = pathToFileURL(index).href;
let window;
let bridge;
let closeAllowed = false;
let closeRequested = false;
let profileEpoch = 0;
let profileId = null;
let removingProfile = false;
let reader;
let browser;
const video = new VideoSource({
  probe: path.join(root, 'ffmpeg', 'bin', 'ffprobe.exe'),
  encode: path.join(root, 'ffmpeg', 'bin', 'ffmpeg.exe'),
});
protocol.registerSchemesAsPrivileged([{ scheme: 'dayscom-media', privileges: { standard: true, secure: true, stream: true } }]);

if (process.env.DAYSCOM_DATA_DIR) app.setPath('userData', path.resolve(process.env.DAYSCOM_DATA_DIR));

const methods = new Set([
  'proactive.list', 'proactive.tick', 'proactive.set',
  'extensions.list','extensions.save',
  'memory.sources', 'memory.commit', 'memory.list', 'memory.edit',
  'exchange.preview', 'planner.permission', 'calendar.query', 'calendar.change', 'calendar.due', 'calendar.dismiss', 'diary.query', 'diary.change',
  'hello', 'profile.list', 'profile.create', 'profile.activate', 'profile.rename', 'profile.delete', 'state',
  'conversation.new', 'conversation.messages', 'conversation.draft', 'conversation.rename',
  'conversation.archive', 'conversation.delete', 'provider.save', 'provider.models', 'provider.delete',
  'model.save', 'model.select', 'model.purpose', 'model.quick', 'chat.send', 'chat.stop', 'chat.retry',
  'tool.decide', 'tool.audit', 'workspace.action', 'workspace.clear',
]);

function verify(event) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== trustedUrl) {
    throw new Error('无权使用此桌面接口。');
  }
}

function notify(value) {
  if (value.event === 'browser.action') {
    const owner = bridge;
    const reply = data => owner.send('browser.complete', { trace: value.trace, ...data }, value.epoch).catch(() => {});
    if (!browser || value.epoch !== profileEpoch) { reply({ failed: true }); return; }
    browser.control.run(value).then(data => reply({ data })).catch(() => reply({ failed: true }));
    return;
  }
  if (window && !window.isDestroyed()) window.webContents.send('dayscom:event', value);
}

function trustedFullscreen(contents, permission, details) {
  return permission === 'fullscreen' && contents === window?.webContents && contents?.getURL() === trustedUrl &&
    details?.isMainFrame !== false && (!details?.requestingUrl || details.requestingUrl === trustedUrl);
}

function connect() {
  profileEpoch = 0;
  profileId = null;
  browser?.dispose();
  browser = null;
  reader?.close();
  video.close();
  const venv = process.platform === 'win32'
    ? path.join(root, '.dayscom-venv', 'Scripts', 'python.exe')
    : path.join(root, '.dayscom-venv', 'bin', 'python');
  const python = app.isPackaged ? path.join(root,'runtime','python.exe') : process.env.DAYSCOM_PYTHON || (existsSync(venv) ? venv : 'python');
  const dataRoot = path.join(app.getPath('userData'), 'profiles-v1');
  reader = new Reader(dataRoot, python, path.join(root, 'service'));
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE:'1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
  for (const key of Object.keys(env)) {
    if (/^(?:PYTHONPATH|PYTHONHOME|OPENAI_.*|.*_API_KEY)$/i.test(key)) delete env[key];
  }
  bridge = new Bridge(python, ['-B','-s','-X','utf8','-m', 'dayscom.rpc', path.join(app.getPath('userData'), 'profiles-v1')],
    { cwd: path.join(root, 'service'), env }, notify, () => notify({ event: 'disconnect' }));
  return bridge.send('hello');
}

async function openWindow() {
  window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 360, minHeight: 560, backgroundColor: '#101219',
    title: 'DaysCom', frame: false, autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.on('close', (event) => {
    if (closeAllowed || window.webContents.isLoading() || window.webContents.isCrashed()) return;
    event.preventDefault();
    if (closeRequested) return;
    closeRequested = true;
    notify({ event: 'before-close' });
  });
  const update = () => notify({ event: 'window', maximized: window.isMaximized() });
  window.on('maximize', update);
  window.on('unmaximize', update);
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.control && input.key.toLowerCase() === 'r') event.preventDefault();
  });
  require('./exchange.cjs').registerExchange(window, verify, () => bridge, () => profileEpoch);
  await window.loadFile(index);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });

  app.whenReady().then(async () => {
    ipcMain.handle('dayscom:window', (event, action) => {
      verify(event);
      if (action === 'minimize') window.minimize();
      if (action === 'maximize') window.isMaximized() ? window.unmaximize() : window.maximize();
      if (action === 'close') { window.close(); return false; }
      return window.isMaximized();
    });
    protocol.handle('dayscom-media', request => video.respond(request));
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
      callback(trustedFullscreen(contents, permission, details)));
    session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
      trustedFullscreen(contents, permission, details));

    ipcMain.handle('dayscom:request', async (event, method, params, epoch) => {
      verify(event);
      if (!methods.has(method)) throw new Error('未知桌面操作。');
      if (removingProfile && (method === 'profile.activate' || method === 'profile.delete')) {
        return { ok: false, error: { message: '正在清理当前用户，请稍候。' } };
      }
      if (method === 'hello' && (!bridge || bridge.closed)) return connect();
      if (method === 'chat.send' || method === 'chat.retry') {
        const context = method === 'chat.send' && params.video ? video.snapshot(params.video, epoch) : null;
        const reading = method === 'chat.send' && params.reading ? {...params.reading, name: reader.get(params.reading.id,epoch).name} : null;
        const web = method === 'chat.send' && params.web && browser?.view ? browser.control.grant() : null;
        return bridge.send(method, { ...params, video: context, web, reading }, epoch);
      }
      const deletingActive = method === 'profile.delete' && params.id === profileId && epoch === profileEpoch && params.confirmed === true;
      let result;
      try {
        if (deletingActive) {
          removingProfile = true;
          browser?.dispose();
          browser = null;
        }
        result = await bridge.send(method, params, epoch);
      } finally {
        if (deletingActive) removingProfile = false;
      }
      if ((method === 'profile.activate' || method === 'profile.delete') && result.ok && result.data.epoch !== profileEpoch) {
        video.close();
        reader.close();
        profileEpoch = result.data.epoch;
        profileId = result.data.profile;
        browser?.dispose();
        browser = null;
      }
      if (method === 'profile.delete' && result.ok) {
        const partition = session.fromPartition(`persist:dayscom-web-${result.data.deleted}`);
        try {
          await Promise.all([partition.clearStorageData(), partition.clearCache()]);
          partition.flushStorageData();
        } catch {
          result.data.cleanup_pending = true;
        }
      }
      return result;
    });

    ipcMain.handle('dayscom:media-task', async (event, params, epoch) => {
      verify(event);
      const formats = {image:['png','jpg','jpeg','webp'],video:['mp4','webm'],file:['pdf'],speech:['mp3'],
        audio:['mp3','wav'],transcribe:['mp3','wav','m4a','ogg','webm']};
      if (!profileEpoch || profileEpoch !== epoch || !Object.hasOwn(formats,params.kind)) return {ok:true,data:null};
      const output = params.kind === 'speech';
      const filters=[{name:'媒体文件',extensions:formats[params.kind]}];
      const choice = output ? await dialog.showSaveDialog(window,{filters,defaultPath:'DaysCom.mp3'}) :
        await dialog.showOpenDialog(window,{filters,properties:['openFile']});
      if (choice.canceled || epoch !== profileEpoch) return {ok:true,data:null};
      const file = output ? choice.filePath : choice.filePaths[0];
      const answer = await dialog.showMessageBox(window,{type:'question', buttons:['取消','同意发送'],defaultId:0,cancelId:0,
        message:output ? '把文字发送给语音合成服务？' : `发送完整文件「${path.basename(file)}」？`,
        detail:`目标服务 ${params.endpoint}\n可能产生供应商费用。`});
      if (answer.response !== 1 || epoch !== profileEpoch) return {ok:true,data:null};
      return bridge.send('extensions.media',{...params,path:file},epoch);
    });
    ipcMain.handle('dayscom:browser', async (event, method, args, epoch) => {
      verify(event);
      if (removingProfile || !profileId || epoch !== profileEpoch) return { ok: false, error: { message: '浏览会话已结束。' } };
      try {
        if (!browser) {
          const { Browser } = require('./browser.cjs');
          browser = new Browser(window, path.join(app.getPath('userData'), 'profiles-v1'), profileId,
            data => notify({ event: 'browser', epoch, data }));
        }
        const data = await browser.action(method, args);
        if (epoch !== profileEpoch) throw new Error('本机用户已切换。');
        return { ok: true, data };
      } catch (error) {
        return { ok: false, error: { message: error.code ? '当前浏览器操作无法完成。' : error.message } };
      }
    });
    ipcMain.handle('dayscom:reader', async (event, operation, params, epoch) => {
      verify(event);
      if (!profileId || epoch !== profileEpoch) return { ok: false, error: { message: '请先选择本机用户。' } };
      try {
        let data = null;
        if (operation === 'open') {
          const selected = await dialog.showOpenDialog(window, {
            title: '打开阅读文件', properties: ['openFile'], filters: [{ name: '文档与图片', extensions: ['pdf','doc','docx','ppt','pptx','txt','md','markdown','html','htm','png','jpg','jpeg','webp','tif','tiff','bmp'] }],
          });
          if (!selected.canceled && epoch === profileEpoch) {
            const previous = reader.item?.id;
            data = await reader.open(selected.filePaths[0], epoch, profileId);
            if (previous) await bridge.send('reader.revoke',{id:previous},epoch);
          }
        } else {
          const item = reader.get(params.id, epoch);
          if (operation === 'close') { reader.close(); await bridge.send('reader.revoke',{id:item.id},epoch); }
          else if (operation === 'ocr') data = await reader.recognize(item,params.bytes);
          else if (operation === 'save') data = await reader.save(item, params.layer);
          else if (operation === 'export') {
            const target = await dialog.showSaveDialog(window, {
              title: '导出带批注的 PDF', defaultPath: path.parse(item.name).name + '-批注.pdf',
              filters: [{ name: 'PDF', extensions: ['pdf'] }],
            });
            if (!target.canceled && epoch === profileEpoch && reader.get(params.id, epoch) === item) {
              data = await reader.export(item, params.layer, target.filePath);
            }
          } else throw new Error('未知阅读操作。');
        }
        return { ok: true, data };
      } catch (error) {
        return { ok: false, error: { message: error.code ? '无法访问所选文件。' : error.message } };
      }
    });

    ipcMain.handle('dayscom:video', async (event, operation, params, epoch) => {
      verify(event);
      if (!epoch || epoch !== profileEpoch) return {
        ok: false, error: { message: '请先选择本机用户。' },
      };
      try {
        let data = null;
        if (operation === 'open') {
          const previous = video.current?.id;
          const selected = await dialog.showOpenDialog(window, {
            title: '打开本地视频', properties: ['openFile'],
            filters: [{ name: '视频', extensions: Object.keys(FORMATS).map(extension => extension.slice(1)) }],
          });
          if (!selected.canceled && epoch === profileEpoch) {
            data = await video.open(selected.filePaths[0], epoch);
            if (previous) await bridge.send('video.revoke', { id: previous }, epoch);
          }
        } else if (operation === 'close') {
          video.get(params.id, epoch);
          video.close();
          await bridge.send('video.revoke', { id: params.id }, epoch);
        } else if (operation === 'permission') {
          const source = video.get(params.id, epoch);
          video.grant = params.enabled === true ? source.id : null;
          if (!video.grant) await bridge.send('video.revoke', { id: source.id }, epoch);
        } else if (operation === 'export') {
          const source = video.get(params.id, epoch);
          const ext = params.kind === 'frame' ? 'png' : 'mp4';
          const target = await dialog.showSaveDialog(window, {
            title: params.kind === 'frame' ? '保存视频截图' : '保存视频片段',
            defaultPath: `${path.basename(source.name, path.extname(source.name))}-${params.start}.${ext}`,
            filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
          });
          if (!target.canceled && epoch === profileEpoch) data = await video.export(params, epoch, target.filePath);
        } else if (operation === 'cancel') {
          video.cancel(epoch);
        } else throw new Error('未知视频操作。');
        return { ok: true, data };
      } catch (error) {
        const message = error.code ? '无法访问选择的视频或保存位置。' : error.message;
        return { ok: false, error: { message } };
      }
    });

    ipcMain.handle('dayscom:workspace', async (event, epoch) => {
      verify(event);
      const choice = await dialog.showOpenDialog(window, {
        title: '选择专用于 DaysCom 的工作目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (choice.canceled || choice.filePaths.length !== 1) return { ok: true, data: null };
      return bridge.send('workspace.select', { root: choice.filePaths[0] }, epoch);
    });

    ipcMain.handle('dayscom:confirm', async (event, title, message, detail) => {
      verify(event);
      const choice = await dialog.showMessageBox(window, {
        type: 'warning', title: String(title).slice(0, 100), message: String(message).slice(0, 300),
        detail: String(detail ?? '').slice(0, 1500), buttons: ['取消', '确认'],
        defaultId: 0, cancelId: 0, noLink: true,
      });
      return choice.response === 1;
    });

    ipcMain.handle('dayscom:close-ready', (event, ready) => {
      verify(event);
      if (!closeRequested) return;
      closeRequested = false;
      if (ready === true) {
        browser?.dispose();
        browser = null;
        closeAllowed = true;
        app.quit();
      }
    });

    if (!existsSync(index)) {
      dialog.showErrorBox('DaysCom', '请先执行 npm run build 生成桌面界面。');
      app.quit();
      return;
    }
    void connect().catch(() => {});
    await openWindow();
  }).catch(() => {
    dialog.showErrorBox('DaysCom', '桌面窗口打开失败，请检查应用目录和构建结果。');
    app.quit();
  });

  app.on('will-quit', () => {
    video.close();
    reader?.close();
    bridge?.close();
  });
  app.on('window-all-closed', () => app.quit());
}
