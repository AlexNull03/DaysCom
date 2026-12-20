import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PythonRpc } from './pythonRpc';
import { BrowserController } from './browserController';

let backend: PythonRpc | null = null;
let mainWindow: BrowserWindow | null = null;
let browserController: BrowserController | null = null;

const rootDirectory = path.resolve(__dirname, '../../..');

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 360,
    minHeight: 640,
    backgroundColor: '#101114',
    title: 'DaysCom',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  const developmentUrl = process.env.DAYS_COM_DEV_URL;
  if (developmentUrl) void mainWindow.loadURL(developmentUrl);
  else void mainWindow.loadFile(path.join(rootDirectory, 'frontend', 'dist', 'index.html'));
}

function registerRpc(channel: string, method: string): void {
  ipcMain.handle(channel, (_event, payload = {}) => {
    if (!backend) throw new Error('Python 后端尚未启动');
    return backend.request(method, payload);
  });
}

app.whenReady().then(() => {
  const portableDirectory = process.env.PORTABLE_EXECUTABLE_DIR;
  const dataDirectory = process.env.DAYS_COM_DATA_DIR || (portableDirectory ? path.join(portableDirectory, 'DaysComData') : app.getPath('userData'));
  backend = PythonRpc.launch(rootDirectory, dataDirectory, app.isPackaged ? process.resourcesPath : undefined);
  browserController = new BrowserController(
    () => mainWindow,
    (state) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('browser:state', state); },
    dataDirectory,
  );
  backend.setUiHandler((method, params) => {
    if (method === 'browser.action' && browserController) return browserController.handle(params.action, params);
    throw new Error(`不支持的 UI 调用：${method}`);
  });
  ipcMain.handle('browser:action', (_event, { action, ...payload }) => browserController?.handle(action, payload));
  backend.on('chat-event', (event) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('chat:event', event);
  });
  registerRpc('app:ping', 'app.ping');
  registerRpc('provider:list', 'provider.list');
  registerRpc('provider:templates', 'provider.templates');
  registerRpc('provider:save', 'provider.save');
  registerRpc('provider:set-active', 'provider.set_active');
  registerRpc('provider:select-model', 'provider.select_model');
  registerRpc('provider:discover-models', 'provider.discover_models');
  registerRpc('session:list', 'session.list');
  registerRpc('session:create', 'session.create');
  registerRpc('session:rename', 'session.rename');
  registerRpc('session:archive', 'session.archive');
  registerRpc('session:delete', 'session.delete');
  registerRpc('session:messages', 'session.messages');
  ipcMain.handle('session:export', async (_event, payload) => {
    if (!mainWindow || !backend) throw new Error('导出服务未启动');
    const extensions: Record<string, string> = { json: 'json', txt: 'txt', markdown: 'md', xlsx: 'xlsx', csv: 'csv' };
    const result = await dialog.showSaveDialog(mainWindow, { defaultPath: `DaysCom-session.${extensions[payload.format] || 'json'}`, filters: [{ name: '会话导出', extensions: [extensions[payload.format] || 'json'] }] });
    if (result.canceled || !result.filePath) return null;
    return backend.request('session.export', { ...payload, path: result.filePath });
  });
  registerRpc('chat:send', 'chat.send');
  registerRpc('chat:cancel', 'chat.cancel');
  registerRpc('tool:definitions', 'tool.definitions');
  registerRpc('tool:permissions', 'tool.permissions');
  registerRpc('tool:set-permission', 'tool.set_permission');
  registerRpc('tool:resolve-approval', 'tool.resolve_approval');
  registerRpc('workspace:get-config', 'workspace.get_config');
  registerRpc('workspace:set-root', 'workspace.set_root');
  registerRpc('schedule:get', 'schedule.get');
  registerRpc('schedule:list', 'schedule.list');
  registerRpc('schedule:create', 'schedule.create');
  registerRpc('schedule:update', 'schedule.update');
  registerRpc('schedule:delete', 'schedule.delete');
  registerRpc('diary:list', 'diary.list');
  registerRpc('diary:read', 'diary.read');
  registerRpc('diary:create', 'diary.create');
  registerRpc('diary:update', 'diary.update');
  registerRpc('diary:delete', 'diary.delete');
  registerRpc('diary:revisions', 'diary.revisions');
  ipcMain.handle('reader:choose', async () => {
    if (!mainWindow) return [];
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '可阅读文档', extensions: ['pdf', 'doc', 'docx', 'ppt', 'pptx', 'odt', 'odp', 'rtf', 'txt', 'md', 'markdown', 'html', 'htm', 'png', 'jpg', 'jpeg', 'bmp', 'gif', 'tif', 'tiff', 'webp'] }],
    });
    return result.canceled ? [] : result.filePaths;
  });
  registerRpc('reader:list', 'reader.list');
  registerRpc('reader:import', 'reader.import');
  registerRpc('reader:open', 'reader.open');
  registerRpc('reader:close', 'reader.close');
  registerRpc('reader:set-state', 'reader.set_state');
  registerRpc('reader:pdf', 'reader.pdf');
  registerRpc('reader:annotations', 'reader.annotations');
  registerRpc('reader:apply-annotation', 'reader.apply_annotation');
  registerRpc('reader:undo', 'reader.undo');
  registerRpc('reader:redo', 'reader.redo');
  registerRpc('reader:render-combined', 'reader.render_combined');
  registerRpc('reader:make-searchable', 'reader.make_searchable');
  registerRpc('ocr:get-config', 'ocr.get_config');
  registerRpc('ocr:save-config', 'ocr.save_config');
  ipcMain.handle('video:choose', async () => {
    if (!mainWindow) return [];
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters: [{ name: '视频', extensions: ['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v'] }] });
    return result.canceled ? [] : result.filePaths;
  });
  registerRpc('video:list', 'video.list');
  registerRpc('video:import', 'video.import');
  registerRpc('video:set-state', 'video.set_state');
  registerRpc('memory:list', 'memory.list');
  registerRpc('memory:delete', 'memory.delete');
  ipcMain.handle('media:url', (_event, { path: filePath }) => pathToFileURL(filePath).href);
  ipcMain.handle('reader:show-file', (_event, { path: filePath }) => shell.showItemInFolder(filePath));
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((error) => console.error('DaysCom 启动失败', error));

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  backend?.close();
  backend = null;
});
