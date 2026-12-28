const { app, BrowserWindow, dialog, ipcMain, protocol, session, shell, nativeImage } = require('electron');
const { existsSync } = require('node:fs');
const { stat, mkdtemp, rm, writeFile, copyFile, mkdir, realpath } = require('node:fs/promises');
const { constants } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Bridge } = require('./bridge.cjs');
const { FORMATS, VideoSource } = require('./media.cjs');
const { Reader } = require('./reader.cjs');
const evidence = require('./evidence.cjs');
const { Library } = require('./library.cjs');

const root = path.join(__dirname, '..');
const index = path.join(root, 'dist', 'index.html');
const trustedUrl = pathToFileURL(index).href;
let window;
let bridge;
let closeAllowed = false;
let closeRequested = false;
let profileEpoch = 0;
let profileId = null;
let videoShared = false;
let library;
let removingProfile = false;
const browserOperations=new Map();
let reader;
let browser;
let floatingChat;
let floatingState;
let expandedFloatingHeight;
const mediaFiles = new Map();
const activeMedia = new Set();
const mediaErrors = new Set(['RESOURCE_LIMIT','MEDIA_RANGE_MISMATCH','MEDIA_REVOKED','MEDIA_CHANGED',
  'MEDIA_BUSY','PERMISSION_DENIED','STALE_TARGET','VISUAL_TARGET_STALE','PAGE_LOADING','BROWSER_PAUSED','CANCELLED',
  'MEDIA_UNAVAILABLE']);
const video = new VideoSource({
  probe: path.join(root, 'ffmpeg', 'bin', 'ffprobe.exe'),
  encode: path.join(root, 'ffmpeg', 'bin', 'ffmpeg.exe'),
});
protocol.registerSchemesAsPrivileged([{ scheme: 'dayscom-media', privileges: { standard: true, secure: true, stream: true } }]);

if (process.env.DAYSCOM_DATA_DIR) app.setPath('userData', path.resolve(process.env.DAYSCOM_DATA_DIR));
else if (app.isPackaged && existsSync(path.join(path.dirname(app.getPath('exe')),'DaysCom.portable'))) {
  app.setPath('userData',path.join(path.dirname(app.getPath('exe')),'UserData'));
}

const methods = new Set([
  'proactive.list', 'proactive.tick', 'proactive.set', 'scene.update', 'scene.scan', 'advanced.save',
  'extensions.list','extensions.save',
  'memory.sources', 'memory.commit', 'memory.list', 'memory.edit',
  'exchange.preview', 'planner.permission', 'planner.bind', 'calendar.query', 'calendar.change', 'calendar.due', 'calendar.dismiss', 'diary.query', 'diary.change',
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
      if (data?.page) browser.control.validate(value.grant,data.page);
      if (data && value.retain && value.epoch === profileEpoch && profileId) {
        try { data.evidence=await evidence.keep(profileRoot(),profileId,value.conversation,data.path); }
        catch { data.preview_warning='本地素材预览未保存，分析仍可继续。'; }
      }
      if (data?.page) browser.control.validate(value.grant,data.page);
      if (activeMedia.has(value.trace)) await owner.send('media.complete', { trace: value.trace, data }, value.epoch);
    }).catch(error => owner.send('media.complete', {
      trace: value.trace, change:error.change, code: mediaErrors.has(error.code)?error.code:'MEDIA_UNAVAILABLE',
      error: /[\u3400-\u9fff]/.test(error.message) && (!error.code || mediaErrors.has(error.code))
        ? error.message.slice(0,180) : '媒体已更换、未授权或超出接口大小限制。请检查原文件及范围。',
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
  if (value.event === 'browser.cancel') {
    browserOperations.get(value.trace)?.abort();
    return;
  }
  if (value.event === 'browser.action') {
    const owner = bridge;
    const reply = data => owner.send('browser.complete', { trace: value.trace, ...data }, value.epoch).catch(() => {});
    if (!browser || value.epoch !== profileEpoch) { reply({ failed: true }); return; }
    if (value.check_only) {
      const control=browser.control;
      (async () => {
        const grant=control.validate(value.grant,value.expected);
        if (value.accept_image) await control.acceptImage(value.run_id,value.accept_image,value.grant,value.expected,value.sample);
        const unchanged=value.check_observation ?
          await control.observationCurrent(value.run_id,value.grant,value.expected) : undefined;
        return {grant,page:control.publicPage(),unchanged};
      })().then(data=>reply({data}),error=>reply({failed:true,code:error.code,reason:error.message,change:error.change}));
      return;
    }
    const controller=new AbortController();
    browserOperations.set(value.trace,controller);
    const operation=value.watch_input ? browser.control.session.watchInput(value.grant,value.expected,controller.signal)
      : value.driver ? browser.control.framework.handle({...value,signal:controller.signal})
      : value.wait_seconds ? browser.control.waitForInput(value.grant,value.run_id,value.wait_seconds,controller.signal)
      : browser.control.run({...value,signal:controller.signal});
    operation.then(data => reply({ data })).catch(error => reply({ failed: true, code:error.code, change:error.change,
      reason:/[\u3400-\u9fff]/.test(error.message)?error.message.slice(0,160):'网页操作失败，请重新观察当前页面。' })).finally(()=>browserOperations.delete(value.trace));
    return;
  }
  if (window && !window.isDestroyed()) window.webContents.send('dayscom:event', value);
}

const profileRoot = () => path.join(app.getPath('userData'),'profiles-v1');

async function prepareMedia({ trace, epoch, source, id, start, end, format, grant, selected, marks, run_id, visual, max_bytes, conversation, boxes }) {
  if (epoch !== profileEpoch) throw new Error('Profile changed');
  if (source==='browser_image') {
    const owner=browser, profile=profileId;
    const check=()=>{
      if (!activeMedia.has(trace) || epoch!==profileEpoch || profile!==profileId ||
          !owner || owner!==browser || !grant || !owner.control.validate(grant).read) {
        throw new Error('网页图片分析的授权已经结束。');
      }
    };
    check();
    const file=await evidence.lookup(profileRoot(),profile,conversation,id);
    const {bytes}=await evidence.readPng(file);
    check();
    return {path:file,digest:createHash('sha256').update(bytes).digest('hex')};
  }
  if (source==='image_mask') {
    const profile=profileId;
    const file=await evidence.lookup(profileRoot(),profile,conversation,id);
    if (!file.endsWith('.png')) throw new Error('只能遮盖本会话已保存的 PNG。');
    const {bytes,width,height}=await evidence.readPng(file);
    const image=nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) throw new Error('图片无法解码。');
    const masked=evidence.maskBitmap(image.toBitmap({scaleFactor:1}),width,height,boxes);
    const output=nativeImage.createFromBitmap(masked,{width,height,scaleFactor:1}).toPNG();
    const folder=await mkdtemp(path.join(tmpdir(),'dayscom-mask-'));
    try {
      const target=path.join(folder,'masked.png');
      await writeFile(target,output,{flag:'wx'});
      if (!activeMedia.has(trace) || epoch!==profileEpoch || profile!==profileId) throw new Error('素材任务已经结束。');
      mediaFiles.set(trace,folder);
      return {path:target,width,height};
    } catch (error) {
      await rm(folder,{recursive:true,force:true}).catch(()=>{});
      throw error;
    }
  }
  if (source === 'browser') {
    if (!['pdf','png'].includes(format) || !browser || !grant) throw new Error('浏览器未授权。');
    const owner=browser;
    const target=owner.control.captureGrant(grant,run_id);
    const started=performance.now();
    const sample=await owner.control.capture(target,format,visual?run_id:null,{provisional:true});
    const captureMs=Math.round(performance.now()-started);
    const folder=await mkdtemp(path.join(tmpdir(),'dayscom-agent-web-'));
    try {
      const file=path.join(folder,'page.'+format);
      await writeFile(file,sample.bytes,{flag:'wx'});
      if (!activeMedia.has(trace) || browser!==owner || epoch!==profileEpoch ||
          owner.control.grant()?.generation!==target.generation) throw new Error('网页已变更。');
      mediaFiles.set(trace,folder);
      return {path:file,name:'网页'+(format==='pdf'?'打印 PDF':'可见截图'),vision:sample.vision,page:sample.page,
        capture_ms:captureMs,digest:format==='png'?createHash('sha256').update(sample.bytes).digest('hex'):undefined};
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
      if (marks) await reader.annotated(item,file);
      else await writeFile(file, sample, { flag: 'wx' });
      if (selected || start!==null && start!==undefined) {
        const output=path.join(folder,'pages.pdf');
        await reader.pageRange(file,output,start ?? -1,end ?? -1,selected);
        file=output;
      }
      if (format==='png') {
        const output=path.join(folder,'page.png');
        await reader.rasterPage(file,output);
        file=output;
      }
      if ((await stat(file)).size>16*1024*1024) throw new Error('导出文件超过 16 MiB，请减少页面。');
      if (!activeMedia.has(trace) || epoch !== profileEpoch || reader.get(id, epoch) !== item) throw new Error('Document changed');
      mediaFiles.set(trace, folder);
      return { path: file, name: item.name, ...(start>0?{first_page:start,last_page:end}:{}) };
    } catch (error) {
      await rm(folder, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }
  if (source === 'video') {
    if (video.grant !== id) throw Object.assign(new Error('视频读取授权已经关闭，请检查已挂载的视频。'),{code:'MEDIA_REVOKED'});
    if (video.job) throw Object.assign(new Error('视频正在导出，请等本次处理结束后重试。'),{code:'MEDIA_BUSY'});
    const limit=Number.isSafeInteger(max_bytes)?Math.min(max_bytes,16*1024*1024):16*1024*1024;
    const canUseOriginal=['.mp4','.webm'].includes(path.extname(item.file).toLowerCase()) && (await stat(item.file)).size<limit;
    if (start !== null || !canUseOriginal) {
      const folder = await mkdtemp(path.join(tmpdir(), 'dayscom-agent-video-'));
      if (!activeMedia.has(trace)) { await rm(folder, { recursive: true, force: true }); return null; }
      // FFmpeg may still have a handle during cancellation.
      try {
        const frame=format==='png';
        const destination = path.join(folder, frame?'frame.png':'clip.mp4');
        const from=start ?? 0,to=end ?? item.duration;
        const info = await video.export({id,kind:frame?'frame':'clip',start:from,end:to,
          maxBytes:frame?undefined:limit},epoch,destination);
        if (!activeMedia.has(trace) || video.grant !== id || epoch !== profileEpoch) {
          throw Object.assign(new Error('视频已更换，或本次分析已取消。'),{code:'MEDIA_CHANGED'});
        }
        if ((await stat(destination)).size>=limit) {
          throw Object.assign(new Error('处理后的素材仍超过接口上限。'),{code:'RESOURCE_LIMIT'});
        }
        mediaFiles.set(trace, folder);
        return { path:destination,name:item.name,start_ms:from,end_ms:from+(info.duration || 0),prepared:true };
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
    expandedFloatingHeight = null;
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
    if (file.endsWith('.png')) {
      const {bytes,width,height}=await evidence.readPng(file);
      if (profile!==profileId) throw new Error();
      return {ok:true,image:'data:image/png;base64,'+bytes.toString('base64'),width,height};
    }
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
  library=null;
  videoShared=false;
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
  let recovered=false;
  window.webContents.on('render-process-gone', async () => {
    if (window.isDestroyed() || closeAllowed) return;
    updateFloatingChat(null);
    if (browser) { browser.dispose(); browser=null; }
    if (!recovered) {
      recovered=true;
      await dialog.showMessageBox(window,{type:'warning',message:'界面进程已退出，将重新载入。',detail:'已保存的数据仍保留，未保存的修改可能丢失。'}).catch(()=>{});
      if (!window.isDestroyed()) window.loadFile(index).catch(()=>{});
    } else dialog.showErrorBox('DaysCom','界面反复退出，请关闭窗口后重新启动。');
  });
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
    if (input.type!=='keyDown' || !input.control || input.alt || input.meta) return;
    const key=input.key.toLowerCase();
    if (key==='r') event.preventDefault();
    if (['0','-','_','=','+'].includes(key) || ['NumpadAdd','NumpadSubtract','Numpad0'].includes(input.code)) {
      event.preventDefault();
      const gw=window.webContents;
      const factor=key==='0' || input.code==='Numpad0' ? 1 : Math.min(2,Math.max(.75,
        Math.round((gw.getZoomFactor()+(key==='-' || key==='_' || input.code==='NumpadSubtract' ? -.1 : .1))*100)/100));
      gw.setZoomFactor(factor);
      browser?.layout();
    }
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
    ipcMain.handle('dayscom:floating', async (event, action, data) => {
      if (action === 'update') {
        verify(event);
        if (data === null || (profileEpoch && data.epoch === profileEpoch)) updateFloatingChat(data);
        return null;
      }
      if (!floatingChat || event.sender !== floatingChat.webContents ||
          event.senderFrame !== floatingChat.webContents.mainFrame || event.senderFrame.url !== trustedUrl + '?floating=1') return null;
      if (action === 'state') return floatingState;
      if (action==='older' && floatingState && Number.isSafeInteger(data) && data>0) {
        const owner=floatingChat;
        const {epoch,conversationId}=floatingState;
        if (epoch!==profileEpoch) return null;
        const result=await bridge.send('conversation.messages',{id:conversationId,before:data},epoch);
        if (floatingChat!==owner || profileEpoch!==epoch || floatingState?.conversationId!==conversationId) return null;
        if (!result.ok) return result;
        const {messages,before}=result.data;
        return {ok:true,data:{messages,before}};
      }
      if (action==='compact') {
        const [width,height]=floatingChat.getSize();
        if (!expandedFloatingHeight) {
          expandedFloatingHeight=height;
          const frameHeight=height-floatingChat.getContentSize()[1];
          const compactHeight=Math.max(90,frameHeight+Math.ceil(64*floatingChat.webContents.getZoomFactor()));
          floatingChat.setMinimumSize(340,compactHeight);
          floatingChat.setSize(width,compactHeight);
        } else {
          floatingChat.setMinimumSize(340,265);
          floatingChat.setSize(width,expandedFloatingHeight);
          expandedFloatingHeight=null;
        }
        return Boolean(expandedFloatingHeight);
      }
      if (action === 'evidence' && floatingState) return openEvidence(floatingState.conversationId,data);
      if (['draft','send','stop','main','close','online','mode'].includes(action) && floatingState) {
        notify({ event: 'floating.action', epoch: profileEpoch, action,
          body: typeof data === 'string' ? data : undefined, conversation_id: floatingState.conversationId });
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
          const grant=browser?.binding===params.id && browser.control.grant();
          params = grant ? {...params,event:browser.control.publicPage()} : {...params,clear:true};
        }
      }
      if (method==='proactive.tick' && params.observations && epoch===profileEpoch) {
        const reported=params.observations;
        const observations={};
        try { if (reported.video) observations.video=video.snapshot(reported.video,epoch); } catch {}
        try { if (reported.reader) observations.reader={...reported.reader,name:reader.get(reported.reader.id,epoch).name}; } catch {}
        if (reported.browser && browser?.view && browser.binding===params.contexts?.browser) observations.browser=browser.control.grant();
        params={...params,observations};
      }
      if (method === 'chat.send' || method === 'chat.retry' || method==='scene.scan') {
        if (epoch!==profileEpoch) return {ok:false,error:{code:'STALE_PROFILE',message:'会话已切换。'}};
        const context = params.video ? video.snapshot(params.video, epoch) : null;
        const reading = params.reading ? {...params.reading, name: reader.get(params.reading.id,epoch).name} : null;
        const web = params.web && browser?.binding===params.id ? browser.control.grant() : null;
        if (web) {
          web.page=browser.control.publicPage();
          web.changes=browser.changes.slice(-12);
        }
        if (method==='scene.scan' && params.source==='browser' && !web?.read) {
          return {ok:false,error:{code:'CONTEXT_REQUIRED',message:'请先显示已挂载的网页并打开 AI 阅读共享。'}};
        }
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
        videoShared = result.data.rights?.['video.read'] === true;
        library = profileId ? new Library(path.join(profileRoot(),profileId)) : null;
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
    ipcMain.handle('dayscom:attachment', async (event, epoch) => {
      verify(event);
      if (!epoch || epoch!==profileEpoch || !profileId) return {ok:false,error:{message:'会话已切换。'}};
      try {
        const grant=await bridge.send('workspace.root',{},epoch);
        if (!grant.ok) return grant;
        const selected=await dialog.showOpenDialog(window,{title:'复制附件到工作区',properties:['openFile']});
        if (selected.canceled || epoch!==profileEpoch) return {ok:true,data:null};
        const current=await bridge.send('workspace.root',{},epoch);
        if (!current.ok || current.data.path!==grant.data.path) throw new Error('工作区授权已变化。');
        const source=await realpath(selected.filePaths[0]), info=await stat(source);
        if (!info.isFile() || !info.size || info.size>512*1024*1024) throw new Error('请选择 512 MiB 内的普通文件。');
        const folder=path.join(grant.data.path,'附件-'+randomUUID().slice(0,12)), name=path.basename(source);
        if (epoch!==profileEpoch) throw new Error('会话已切换。');
        await mkdir(folder);
        const destination=path.join(folder,name);
        try { await copyFile(source,destination,constants.COPYFILE_EXCL); }
        catch (error) { await rm(destination,{force:true}).catch(()=>{}); throw error; }
        return {ok:true,data:{name,relative:path.relative(grant.data.path,destination),size:info.size}};
      } catch (error) { return {ok:false,error:{message:error.code?'无法复制附件。':error.message}}; }
    });

    ipcMain.handle('dayscom:reader', async (event, operation, params, epoch) => {
      verify(event);
      if (!profileId || epoch !== profileEpoch) return { ok: false, error: { message: '请先选择本机用户。' } };
      try {
        let data = null;
        if (['history','remove-history','position'].includes(operation)) {
          data=await library.handle('reader',{'history':'list','remove-history':'remove','position':'position'}[operation],params);
        } else if (operation === 'open' || operation==='reopen') {
          const selected = operation==='reopen' ? {canceled:false,filePaths:[(await library.handle('reader','get',params)).file]} : await dialog.showOpenDialog(window, {
            title: '打开阅读文件', properties: ['openFile'], filters: [{ name: '文档与图片', extensions: ['pdf','doc','docx','ppt','pptx','txt','md','markdown','html','htm','png','jpg','jpeg','webp','tif','tiff','bmp'] }],
          });
          if (!selected.canceled && epoch === profileEpoch) {
            const previous = reader.item?.id;
            data = await reader.open(selected.filePaths[0], epoch, profileId);
            const history=await library.handle('reader','remember',{file:reader.item.original}).catch(()=>null);
            if (history) { data.historyId=history.id; data.position=history.position; }
            if (previous) await bridge.send('reader.revoke',{id:previous},epoch);
          }
        } else {
          const item = reader.get(params.id, epoch);
          if (operation === 'close') { reader.close(); await bridge.send('reader.revoke',{id:item.id},epoch); }
          else if (operation === 'ocr') data = await reader.recognize(item,params.bytes);
          else if (operation === 'save') data = await reader.save(item, params.layer);
          else if (operation==='share-marks') {
            require('./reader.cjs').validateLayer(params.layer);
            item.agentLayer=params.layer;
          }
          else if (operation==='save-project') {
            const target=await dialog.showSaveDialog(window,{title:'导出可编辑批注工程',
              defaultPath:path.parse(item.name).name+'.daysmarks',filters:[{name:'DaysCom 批注工程',extensions:['daysmarks']}]});
            if (!target.canceled && epoch===profileEpoch && reader.get(params.id,epoch)===item) data=await reader.saveProject(item,params.layer,target.filePath);
          } else if (operation==='load-project') {
            const target=await dialog.showOpenDialog(window,{title:'导入可编辑批注工程',
              properties:['openFile'],filters:[{name:'DaysCom 批注工程',extensions:['daysmarks']}]});
            if (!target.canceled && epoch===profileEpoch && reader.get(params.id,epoch)===item) data=await reader.loadProject(item,target.filePaths[0]);
          }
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
        if (['history','remove-history','position'].includes(operation)) {
          data=await library.handle('video',{'history':'list','remove-history':'remove','position':'position'}[operation],params);
        } else if (operation === 'open' || operation==='reopen') {
          const previous = video.current?.id;
          const selected = operation==='reopen' ? {canceled:false,filePaths:[(await library.handle('video','get',params)).file]} : await dialog.showOpenDialog(window, {
            title: '打开本地视频', properties: ['openFile'],
            filters: [{ name: '视频', extensions: Object.keys(FORMATS).map(extension => extension.slice(1)) }],
          });
          if (!selected.canceled && epoch === profileEpoch) {
            data = await video.open(selected.filePaths[0], epoch);
            if (videoShared) video.grant=data.id;
            const history=await library.handle('video','remember',{file:video.current.file}).catch(()=>null);
            if (history) { data.historyId=history.id; data.position=history.position; }
            if (previous) await bridge.send('video.revoke', { id: previous }, epoch);
          }
        } else if (operation === 'close') {
          video.get(params.id, epoch);
          video.close();
          await bridge.send('video.revoke', { id: params.id }, epoch);
        } else if (operation === 'permission') {
          const source = video.get(params.id, epoch);
          const reply=await bridge.send('planner.permission',{key:'video.read',enabled:params.enabled},epoch);
          if (!reply.ok || epoch!==profileEpoch) return reply;
          videoShared=reply.data.enabled;
          video.grant = videoShared ? source.id : null;
          if (!video.grant) await bridge.send('video.revoke', { id: source.id }, epoch);
        } else if (operation === 'export') {
          const source = video.get(params.id, epoch);
          const ext = params.kind === 'frame' ? 'png' : 'mp4';
          const target = params.save===false ? {canceled:true} : await dialog.showSaveDialog(window, {
            title: params.kind === 'frame' ? '保存视频截图' : '保存视频片段',
            defaultPath: `${path.basename(source.name, path.extname(source.name))}-${params.start}.${ext}`,
            filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
          });
          if (epoch!==profileEpoch || video.current!==source) throw new Error('视频已更换。');
          if (!target.canceled) data = await video.export(params, epoch, target.filePath);
          if (params.send===true) {
            const profile=profileId;
            const folder=await mkdtemp(path.join(tmpdir(),'dayscom-user-video-'));
            try {
              const file=target.canceled?path.join(folder,'video.'+ext):target.filePath;
              if (target.canceled) await video.export(params,epoch,file);
              if (epoch!==profileEpoch || profile!==profileId || video.current!==source) throw new Error('视频已更换。');
              const config=await bridge.send('media.target',{kind:ext==='png'?'image':'video'},epoch);
              if (!config.ok) return {ok:true,data:{...data,sendError:config.error.message}};
              const decision=await dialog.showMessageBox(window,{type:'question',buttons:['取消','发送'],defaultId:0,cancelId:0,
                message:'将所选视频素材发给模型理解？',detail:config.data.endpoint});
              if (decision.response===1 && epoch===profileEpoch && video.current===source) {
                const reply=await bridge.send('extensions.media',{...config.data,path:file,question:'简要描述这个素材中实际可见的内容，说明不确定之处。'},epoch);
                data={...data,...(reply.ok?{analysis:reply.data.text}:{sendError:reply.error.message})};
              }
            } finally { await rm(folder,{recursive:true,force:true}).catch(()=>{}); }
          }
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
