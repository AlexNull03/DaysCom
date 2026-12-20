const { app, BrowserWindow, dialog, ipcMain, session } = require('electron');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Bridge } = require('./bridge.cjs');

const root = path.join(__dirname, '..');
const index = path.join(root, 'dist', 'index.html');
const trustedUrl = pathToFileURL(index).href;
let window;
let bridge;
let closeAllowed = false;
let closeRequested = false;

if (process.env.DAYSCOM_DATA_DIR) app.setPath('userData', path.resolve(process.env.DAYSCOM_DATA_DIR));

const methods = new Set([
  'hello', 'profile.list', 'profile.create', 'profile.activate', 'state',
  'conversation.new', 'conversation.messages', 'conversation.draft', 'conversation.rename',
  'conversation.archive', 'conversation.delete', 'provider.save', 'provider.models',
  'model.save', 'model.select', 'chat.send', 'chat.stop', 'chat.retry',
  'tool.decide', 'tool.audit', 'workspace.action', 'workspace.clear',
]);

function verify(event) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== trustedUrl) {
    throw new Error('无权使用此桌面接口。');
  }
}

function notify(value) {
  if (window && !window.isDestroyed()) window.webContents.send('dayscom:event', value);
}

function connect() {
  const venv = process.platform === 'win32'
    ? path.join(root, '.dayscom-venv', 'Scripts', 'python.exe')
    : path.join(root, '.dayscom-venv', 'bin', 'python');
  const python = process.env.DAYSCOM_PYTHON || (existsSync(venv) ? venv : 'python');
  const env = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
  for (const key of Object.keys(env)) {
    if (/^(?:PYTHONPATH|PYTHONHOME|OPENAI_.*|.*_API_KEY)$/i.test(key)) delete env[key];
  }
  bridge = new Bridge(python, ['-m', 'dayscom.rpc', path.join(app.getPath('userData'), 'profiles-v1')],
    { cwd: path.join(root, 'service'), env }, notify, () => notify({ event: 'disconnect' }));
  return bridge.send('hello');
}

async function openWindow() {
  window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 360, minHeight: 560, backgroundColor: '#101219',
    title: 'DaysCom', autoHideMenuBar: true,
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
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);

    ipcMain.handle('dayscom:request', async (event, method, params, epoch) => {
      verify(event);
      if (!methods.has(method)) throw new Error('未知桌面操作。');
      if (method === 'hello' && (!bridge || bridge.closed)) return connect();
      return bridge.send(method, params, epoch);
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

  app.on('will-quit', () => bridge?.close());
  app.on('window-all-closed', () => app.quit());
}
