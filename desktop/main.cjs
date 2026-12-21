const { app, BrowserWindow, dialog, ipcMain, protocol, session, shell } = require('electron');
const { existsSync } = require('node:fs');
const { stat, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Bridge } = require('./bridge.cjs');
const { FORMATS, VideoSource } = require('./media.cjs');
const { Reader } = require('./reader.cjs');
const evidence = require('./evidence.cjs');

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
let floatingChat;
let floatingState;
const mediaFiles = new Map();
const activeMedia = new Set();
const video = new VideoSource({
  probe: path.join(root, 'ffmpeg', 'bin', 'ffprobe.exe'),
  encode: path.join(root, 'ffmpeg', 'bin', 'ffmpeg.exe'),
});
protocol.registerSchemesAsPrivileged([{ scheme: 'dayscom-media', privileges: { standard: true, secure: true, stream: true } }]);

if (process.env.DAYSCOM_DATA_DIR) app.setPath('userData', path.resolve(process.env.DAYSCOM_DATA_DIR));

const methods = new Set([
  'proactive.list', 'proactive.tick', 'proactive.set', 'scene.update', 'scene.scan',
  'extensions.list','extensions.save',
  'memory.sources', 'memory.commit', 'memory.list', 'memory.edit',
  'exchange.preview', 'planner.permission', 'calendar.query', 'calendar.change', 'calendar.due', 'calendar.dismiss', 'diary.query', 'diary.change',
  'hello', 'profile.list', 'profile.create', 'profile.activate', 'profile.rename', 'profile.delete', 'state',
  'conversation.new', 'conversation.messages', 'conversation.draft', 'conversation.rename',
  'conversation.archive', 'conversation.delete', 'provider.save', 'provider.models', 'provider.delete',
  'model.save', 'model.select', 'model.purpose', 'model.quick', 'model.delete', 'chat.send', 'chat.stop', 'chat.retry',
  'tool.decide', 'tool.audit', 'workspace.action', 'workspace.clear',
]);

function verify(event) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== trustedUrl) {
    throw new Error('无权使用此桌面接口。');
  }
}

function notify(value) {
  if (value.event === 'media.request') {
    const owner = bridge;
    activeMedia.add(value.trace);
    prepareMedia(value).then(async data => {
      if (!activeMedia.has(value.trace)) return;
      if (data && value.retain && value.epoch === profileEpoch && profileId) {
        data.evidence=await evidence.keep(profileRoot(),profileId,value.conversation,data.path);
      }
      if (activeMedia.has(value.trace)) await owner.send('media.complete', { trace: value.trace, data }, value.epoch);
    }).catch(() => owner.send('media.complete', {
      trace: value.trace, error: '媒体已更换、未授权或超出此接口的大小限制。请缩短片段后重试。',
    }, value.epoch).catch(() => {}));
    return;
  }
  if (value.event === 'media.release') {
    activeMedia.delete(value.trace);
    const folder = mediaFiles.get(value.trace);
    mediaFiles.delete(value.trace);
    if (folder) void rm(folder, { recursive: true, force: true }).catch(() => {});
    return;
  }
  if (value.event === 'chat.finished' && browser && value.epoch === profileEpoch) browser.control.finish(value.run_id);
  if (value.event === 'browser.action') {
    const owner = bridge;
    const reply = data => owner.send('browser.complete', { trace: value.trace, ...data }, value.epoch).catch(() => {});
    if (!browser || value.epoch !== profileEpoch) { reply({ failed: true }); return; }
    browser.control.run(value).then(data => reply({ data })).catch(error => reply({ failed: true, reason: error.message }));
    return;
  }
  if (window && !window.isDestroyed()) window.webContents.send('dayscom:event', value);
}

const profileRoot = () => path.join(app.getPath('userData'),'profiles-v1');

async function prepareMedia({ trace, epoch, source, id, start, end, format, grant }) {
  if (epoch !== profileEpoch) throw new Error('Profile changed');
  if (source === 'browser') {
    if (!['pdf','png'].includes(format) || !browser || !grant) throw new Error('浏览器未授权。');
    const owner=browser;
    const sample=await owner.control.capture(grant,format);
    const folder=await mkdtemp(path.join(tmpdir(),'dayscom-agent-web-'));
    try {
      const file=path.join(folder,'page.'+format);
      await writeFile(file,sample,{flag:'wx'});
      if (!activeMedia.has(trace) || browser!==owner || epoch!==profileEpoch ||
          owner.control.grant()?.generation!==grant.generation) throw new Error('网页已变更。');
      mediaFiles.set(trace,folder);
      return {path:file,name:'网页'+(format==='pdf'?'打印 PDF':'可见截图')};
    } catch (error) {
      await rm(folder,{recursive:true,force:true}).catch(()=>{});
      throw error;
    }
  }
  const item = source === 'video' ? video.get(id, epoch) : reader.get(id, epoch);
  if (source === 'reader') {
    const sample = await reader.snapshot(item);
    if (sample.length > 16 * 1024 * 1024) throw new Error('PDF too large');
    const folder = await mkdtemp(path.join(tmpdir(), 'dayscom-agent-pdf-'));
    try {
      let file = path.join(folder, 'document.pdf');
      await writeFile(file, sample, { flag: 'wx' });
      if (start!==null && start!==undefined) {
        const output=path.join(folder,'pages.pdf');
        await reader.pageRange(file,output,start,end);
        file=output;
      }
      if (!activeMedia.has(trace) || epoch !== profileEpoch || reader.get(id, epoch) !== item) throw new Error('Document changed');
      mediaFiles.set(trace, folder);
      return { path: file, name: item.name, ...(start>0?{first_page:start,last_page:end}:{}) };
    } catch (error) {
      await rm(folder, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }
  if (source === 'video') {
    if (video.grant !== id) throw new Error('Video grant expired');
    if (start !== null) {
      const folder = await mkdtemp(path.join(tmpdir(), 'dayscom-agent-video-'));
      if (!activeMedia.has(trace)) { await rm(folder, { recursive: true, force: true }); return null; }
      // FFmpeg may still have a handle during cancellation.
      try {
        const frame=format==='png';
        const destination = path.join(folder, frame?'frame.png':'clip.mp4');
        const info = await video.export({ id, kind: frame?'frame':'clip', start, end }, epoch, destination);
        if (!activeMedia.has(trace) || video.grant !== id || epoch !== profileEpoch ||
            (await stat(destination)).size > 16 * 1024 * 1024) throw new Error('Clip unavailable');
        mediaFiles.set(trace, folder);
        return { path: destination, name: item.name, start_ms: start, end_ms: start + (info.duration || 0) };
      } catch (error) {
        await rm(folder, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    }
    await video.unchanged(item);
    if (!['.mp4', '.webm'].includes(path.extname(item.file).toLowerCase())) throw new Error('Clip required');
  }
  if ((await stat(item.file)).size > 16 * 1024 * 1024) throw new Error('File too large');
  return { path: item.file, name: item.name,
    ...(source === 'video' ? { start_ms: 0, end_ms: item.duration } : {}) };
}

function updateFloatingChat(data) {
  floatingState = data;
  if (!data) {
    if (floatingChat && !floatingChat.isDestroyed()) floatingChat.destroy();
    floatingChat = null;
    return;
  }
  if (!floatingChat || floatingChat.isDestroyed()) {
    const child = new BrowserWindow({
      parent: window, width: 475, height: 490, minWidth: 340, minHeight: 265, show: false,
      title: 'DaysCom 网页对话', autoHideMenuBar: true, backgroundColor: '#171b29',
      webPreferences: { preload: path.join(__dirname, 'floating-preload.cjs'), nodeIntegration: false,
        contextIsolation: true, sandbox: true, webSecurity: true },
    });
    child.removeMenu();
    floatingChat = child;
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', event => event.preventDefault());
    child.once('ready-to-show', () => { if (floatingChat === child) child.show(); });
    child.on('close', event => {
      if (closeAllowed || floatingChat !== child) return;
      event.preventDefault();
      notify({ event: 'floating.action', action: 'close', epoch: profileEpoch });
    });
    child.loadFile(index, { query: { floating: '1' } }).catch(() => child.destroy());
  } else {
    floatingChat.webContents.send('dayscom:floating-state', floatingState);
  }
}

async function openEvidence(conversation, key) {
  try {
    const profile=profileId;
    const file=await evidence.lookup(profileRoot(),profile,conversation,key);
    if (profile!==profileId) throw new Error();
    const error=await shell.openPath(file);
    return {ok:!error, message:error?'无法打开本地素材，请检查系统默认应用。':''};
  } catch {
    return {ok:false,message:'素材已失效或不属于当前会话。'};
  }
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
    ipcMain.handle('dayscom:floating', (event, action, data) => {
      if (action === 'update') {
        verify(event);
        if (data === null || (profileEpoch && data.epoch === profileEpoch)) updateFloatingChat(data);
        return null;
      }
      if (!floatingChat || event.sender !== floatingChat.webContents ||
          event.senderFrame !== floatingChat.webContents.mainFrame || event.senderFrame.url !== trustedUrl + '?floating=1') return null;
      if (action === 'state') return floatingState;
      if (action === 'evidence' && floatingState) return openEvidence(floatingState.conversationId,data);
      if (['draft','send','stop','main','close','online'].includes(action) && floatingState) {
        notify({ event: 'floating.action', epoch: profileEpoch, action,
          body: typeof data === 'string' ? data.slice(0, 20000) : undefined, conversation_id: floatingState.conversationId });
      }
      return null;
    });
    ipcMain.handle('dayscom:evidence', (event, conversation, key) => {
      verify(event);
      return openEvidence(conversation,key);
    });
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
      if (method === 'scene.update' && !params.clear) {
        if (params.kind === 'video') {
          const snapshot = video.snapshot(params.event, epoch);
          if (!snapshot) return { ok:true, data:false };
          params = { ...params, event:snapshot };
        } else if (params.kind === 'reader') {
          params = { ...params, event:{ ...params.event, name:reader.get(params.event.id,epoch).name } };
        } else if (params.kind === 'browser') {
          const tab=browser?.tabs.get(browser.id);
          if (!tab || !browser.control.grant()?.read || tab.view.webContents.isLoading()) return {ok:true,data:false};
          params = { ...params, event:{title:tab.view.webContents.getTitle()} };
        }
      }
      if (method==='proactive.tick' && params.observations && epoch===profileEpoch) {
        const reported=params.observations;
        const observations={};
        try { if (reported.video) observations.video=video.snapshot(reported.video,epoch); } catch {}
        try { if (reported.reader) observations.reader={...reported.reader,name:reader.get(reported.reader.id,epoch).name}; } catch {}
        if (reported.browser && browser?.view) observations.browser=browser.control.grant();
        params={...params,observations};
      }
      if (method === 'chat.send' || method === 'chat.retry' || method==='scene.scan') {
        const context = params.video ? video.snapshot(params.video, epoch) : null;
        const reading = params.reading ? {...params.reading, name: reader.get(params.reading.id,epoch).name} : null;
        const web = params.web && browser?.bounds ? browser.control.grant() : null;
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
        updateFloatingChat(null);
        profileEpoch = result.data.epoch;
        profileId = result.data.profile;
        browser?.dispose();
        browser = null;
      }
      if (method==='conversation.delete' && result.ok && epoch===profileEpoch) {
        await evidence.discard(profileRoot(),profileId,params.id).catch(()=>{});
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
      const formats = {image:['png','jpg','jpeg','webp'],video:['mp4','webm'],file:['pdf']};
      if (!profileEpoch || profileEpoch !== epoch || !Object.hasOwn(formats,params.kind)) return {ok:true,data:null};
      const filters=[{name:'媒体文件',extensions:formats[params.kind]}];
      const choice = await dialog.showOpenDialog(window,{filters,properties:['openFile']});
      if (choice.canceled || epoch !== profileEpoch) return {ok:true,data:null};
      const file = choice.filePaths[0];
      const answer = await dialog.showMessageBox(window,{type:'question', buttons:['取消','同意发送'],defaultId:0,cancelId:0,
        message:`发送完整文件「${path.basename(file)}」？`,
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
    activeMedia.clear();
    for (const folder of mediaFiles.values()) void rm(folder, { recursive: true, force: true }).catch(() => {});
    mediaFiles.clear();
    video.close();
    reader?.close();
    bridge?.close();
  });
  app.on('window-all-closed', () => app.quit());
}
