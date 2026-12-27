const { BaseWindow, WebContentsView, session, shell, dialog } = require('electron');
const { PageControl } = require('./page-control.cjs');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');

const engines = {
  Bing: 'https://www.bing.com/search?q={q}',
  Google: 'https://www.google.com/search?q={q}',
  百度: 'https://www.baidu.com/s?wd={q}',
};
function safeURL(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && value.length <= 8192;
  } catch { return false; }
}
function address(input, engine) {
  const text = String(input ?? '').trim();
  if (!text || text.length > 4096) throw new Error('请输入网址或搜索词。');
  if (safeURL(text)) return new URL(text).href;
  if (/^[\w+.-]+:/.test(text) && !/^[\w.-]+:\d+/.test(text)) throw new Error('只允许打开 HTTP 或 HTTPS 网页。');
  if (!/\s/.test(text) && /^[^/]+\.[^/]+/.test(text) && safeURL(`https://${text}`)) return `https://${text}`;
  return engine.replace('{q}', encodeURIComponent(text));
}

class Browser {
  constructor(window, dataDir, profile, notify) {
    this.window = window;
    this.notify = notify;
    this.session = session.fromPartition(`persist:dayscom-web-${profile}`);
    this.session.setPermissionCheckHandler(() => false);
    this.session.setPermissionRequestHandler((_wc, _permission, respond) => respond(false));
    this.control = new PageControl(this);
    this.tabs = new Map();
    this.downloads = new Map();
    this.closed = [];
    this.id = null;
    this.view = null;
    this.offscreenWindow = null;
    this.offscreenView = null;
    this.bounds = null;
    this.binding = null;
    this.interaction = 0;
    this.revision = 0;
    this.changes = [];
    this.db = new DatabaseSync(path.join(dataDir, profile, 'browser.db'));
    this.db.exec(`CREATE TABLE IF NOT EXISTS links(id INTEGER PRIMARY KEY,kind TEXT,url TEXT,title TEXT,created INTEGER);
      CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY,value TEXT);`);
    this.settings = { engine: 'Bing', custom: '', home: '', zoom: 100,
      ...Object.fromEntries(this.db.prepare('SELECT name,value FROM settings').all().map(row => [row.name, row.value])) };
    const scope=this.settings.share_scope;
    this.control.shareScope=['none','viewport','page'].includes(scope) ? scope :
      this.settings.ai_read==='on' ? 'viewport' : 'none';
    if (this.settings.ai_control==='on') this.control.state='running';
    delete this.settings.ai_read;
    delete this.settings.ai_control;
    delete this.settings.share_scope;
    this.download = (event, item, sender) => {
      if (![...this.tabs.values()].some(tab => tab.view.webContents === sender) || !safeURL(item.getURL())) {
        event.preventDefault(); return;
      }
      const id = randomUUID();
      const update = state => {
        if (this.disposed) return;
        this.downloads.set(id, { id, state, name: item.getFilename(), file: item.getSavePath(), bytes: item.getReceivedBytes(),
          total: item.getTotalBytes(), url: item.getURL(), item });
        this.publish();
      };
      item.on('updated', (_, state) => update(state));
      item.once('done', (_, state) => update(state));
      update('progressing');
    };
    this.session.on('will-download', this.download);
    if (this.settings.home && safeURL(this.settings.home)) this.create(this.settings.home);
    else this.create();
  }

  publish() {
    this.control.framework.reconcile();
    if (!this.disposed) {
      this.revision++;
      this.notify(this.snapshot());
    }
    this.control.session.changed();
  }

  snapshot() {
    return { revision:this.revision, current: this.id, control: this.control.state, shareScope: this.control.shareScope,
      pageReadable:Boolean(this.control.grant()?.read),
      aiActive: Boolean(this.control.runId), lastRead:this.control.lastRead, settings: this.settings,
      tabs: [...this.tabs.values()].map(({ id, view, error, url }) => {
        const wc = view.webContents;
        return { id, title: wc.getTitle() || url || '新标签页', url, error, loading: wc.isLoading(),
          back: wc.navigationHistory.canGoBack(), forward: wc.navigationHistory.canGoForward() };
      }),
      canRestore: this.closed.length > 0,
      downloads: [...this.downloads.values()].map(({ item, ...row }) => row).reverse(),
    };
  }

  create(url = '', fromAgent = false) {
    if (this.tabs.size >= 24) throw new Error('标签页已达到 24 个，请关闭一部分。');
    const id = randomUUID();
    const view = new WebContentsView({ webPreferences: { session: this.session, sandbox: true, nodeIntegration: false,
      contextIsolation: true, webSecurity: true, webviewTag: false, navigateOnDragDrop: false, devTools: false } });
    const wc = view.webContents;
    view.setBounds({x:0,y:0,width:1024,height:720});
    const tab = { id, view, url: '', error: null, ready:false, documentId:randomUUID() };
    this.tabs.set(id, tab);
    const active = () => !this.disposed && this.tabs.has(id);
    wc.setWindowOpenHandler(({ url: next }) => {
      if (safeURL(next) && active() && this.id===id && this.tabs.size < 24) this.create(next);
      return { action: 'deny' };
    });
    const guard = (event, next) => { if (!safeURL(next)) event.preventDefault(); };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.on('did-start-navigation', (_event, _url, inPlace, main) => {
      if (!active() || !main || inPlace) return;
      tab.ready=false;
      tab.documentId=randomUUID();
      if (this.id===id) this.resetGrant();
    });
    wc.on('did-start-loading', () => { if (active()) this.publish(); });
    wc.on('dom-ready', () => {
      if (!active()) return;
      tab.ready=true;
      this.publish();
    });
    wc.on('did-stop-loading', () => { if (active()) this.publish(); });
    wc.on('before-mouse-event',(_,event)=>this.control.session.input(wc,event));
    wc.on('did-fail-load', (_, code, _reason, _url, main) => {
      if (!active() || !main || code === -3) return;
      tab.error = `无法载入网页（${code}），请检查网址或网络后刷新。`;
      this.layout(); this.publish();
    });
    wc.on('render-process-gone', () => {
      if (!active()) return;
      tab.error = '网页进程已退出，点击刷新重试。'; tab.ready=false; this.layout(); this.publish();
    });
    const visited = url => {
      if (!active() || !safeURL(url)) return;
      if (this.id === id) this.resetGrant('navigation',id);
      tab.error = null; tab.url = url;
      wc.setZoomFactor(Number(this.settings.zoom) / 100);
      this.db.prepare("INSERT INTO links(kind,url,title,created) VALUES('history',?,?,?)").run(url, wc.getTitle().slice(0, 256), Date.now());
      this.layout(); this.publish();
    };
    wc.on('did-navigate', (_event, url) => visited(url));
    wc.on('did-navigate-in-page', (_event, url, main) => { if (main) visited(url); });
    wc.on('page-title-updated', (_, title) => {
      if (!active()) return;
      this.db.prepare("UPDATE links SET title=? WHERE id=(SELECT MAX(id) FROM links WHERE kind='history' AND url=?)").run(title.slice(0, 256), tab.url);
      this.publish();
    });
    wc.on('before-input-event', (event, input) => {
      this.control.session.input(wc,input);
      if (input.type !== 'keyDown' || !input.control || !['l','k','t','w'].includes(input.key.toLowerCase())) return;
      event.preventDefault();
      this.window.webContents.focus();
      this.window.webContents.send('dayscom:event', { event: 'browser.shortcut', key: input.key.toLowerCase() });
    });
    this.id = id;
    this.resetGrant('tab_opened',id);
    if (url) this.navigate(tab, url, fromAgent);
    this.layout(); this.publish();
  }

  resetGrant(type = 'navigation', id = this.id) {
    this.control.invalidatePage();
    this.changes.push({type,tab_id:id,sequence:this.control.generation});
    if (this.changes.length>24) this.changes.shift();
  }

  navigate(tab, url, fromAgent = false) {
    if (!safeURL(url)) throw new Error('网址格式无效。');
    if (this.id===tab.id) this.resetGrant();
    tab.url = url; tab.error = null; tab.ready=false;
    tab.view.webContents.loadURL(url).catch(() => {});
    this.layout();
  }

  async chrome({ action, target, value }, check) {
    const tab = this.tabs.get(this.id);
    const wc = tab?.view.webContents;
    const next = this.tabs.get(target);
    const tabs = () => ({ current: this.id, tabs: [...this.tabs.values()].map(item => ({
      id: item.id, title: item.view.webContents.getTitle().slice(0,120) || '新标签页',
      origin: item.url ? new URL(item.url).origin : null,
    })) });
    if (!check()) throw new Error('浏览器操作已停止。');
    switch (action) {
      case 'chrome_list': return tabs();
      case 'chrome_new': this.create('', true); break;
      case 'chrome_close':
        if (!next) throw new Error('标签页已关闭。');
        if (this.tabs.size < 2) throw new Error('最后一个标签请由用户关闭。');
        this.close(next.id); break;
      case 'chrome_switch':
        if (!next) throw new Error('标签页已关闭。');
        this.id = next.id; this.resetGrant('tab_switched'); break;
      case 'chrome_move': {
        if (!next || !/^\d{1,2}$/.test(value)) throw new Error('请提供标签编号及目标顺序。');
        const order=[...this.tabs.keys()].filter(id=>id!==target);
        const position=Number(value)-1;
        if (position < 0 || position > order.length) throw new Error('目标顺序超出标签范围。');
        order.splice(position,0,target);
        this.tabs=new Map(order.map(id=>[id,this.tabs.get(id)]));
        break;
      }
      case 'chrome_address': {
        if (!tab) throw new Error('请先创建标签页。');
        const url=address(value,engines[this.settings.engine] ?? this.settings.custom);
        if (!safeURL(url)) throw new Error('只允许 HTTP(S) 网页。');
        if (!check() || this.tabs.get(this.id)!==tab) throw new Error('目标已变化。');
        this.navigate(tab,url,true);
        break;
      }
      case 'chrome_refresh': if (tab?.url) { this.resetGrant(); wc.reload(); } break;
      case 'chrome_back':
      case 'chrome_forward': {
        const history=wc?.navigationHistory;
        const offset=action==='chrome_back' ? -1 : 1;
        const targetEntry=history?.getEntryAtIndex(history.getActiveIndex()+offset);
        if (!targetEntry || !tab.url || new URL(targetEntry.url).origin!==new URL(tab.url).origin) {
          throw new Error('只能在当前站点内前进或后退。');
        }
        this.resetGrant(); history.goToOffset(offset); break;
      }
      default: throw new Error('未知浏览器控件操作。');
    }
    this.layout(); this.publish(); return {...tabs(),active:this.control.publicPage()};
  }

  layout() {
    const tab = this.tabs.get(this.id);
    const rendered = !this.disposed && tab?.url && !tab.error ? tab.view : null;
    const next = this.bounds?.width>0 && this.bounds?.height>0 ? rendered : null;
    const offscreen = next ? null : rendered;
    if (this.view && this.view !== next && !this.window.isDestroyed()) this.window.contentView.removeChildView(this.view);
    if (this.offscreenView && this.offscreenView !== offscreen && !this.offscreenWindow.isDestroyed()) {
      this.offscreenWindow.contentView.removeChildView(this.offscreenView);
    }
    if (offscreen && this.offscreenView !== offscreen) {
      this.offscreenWindow ??= new BaseWindow({show:false,focusable:false,skipTaskbar:true,width:1024,height:720});
      this.offscreenWindow.contentView.addChildView(offscreen);
      const {width,height}=offscreen.getBounds();
      offscreen.setBounds({x:0,y:0,width:width||1024,height:height||720});
    }
    if (next && this.view !== next) this.window.contentView.addChildView(next);
    this.view = next;
    this.offscreenView = offscreen;
    if (!next) return;
    const { x, y, width, height } = this.bounds;
    const [w, h] = this.window.getContentSize();
    const scale = this.window.webContents.getZoomFactor();
    const left = Math.max(0, Math.round(x * scale)), top = Math.max(42, Math.round(y * scale));
    next.setBounds({ x: left, y: top, width: Math.max(0, Math.min(w - left, Math.floor(width * scale))),
      height: Math.max(0, Math.min(h - top, Math.floor(height * scale))) });
  }

  close(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    if (tab.url) this.closed = [...this.closed, tab.url].slice(-20);
    if (id === this.id) this.resetGrant('tab_closed',id);
    this.tabs.delete(id);
    if (this.id === id) this.id = [...this.tabs.keys()].at(-1) ?? null;
    this.layout();
    tab.view.webContents.close({ waitForBeforeUnload: false });
  }

  async action(method, args) {
    const tab = this.tabs.get(this.id);
    const wc = tab?.view.webContents;
    if (method==='bind') {
      if (args.id!==null && (typeof args.id!=='string' || !/^[0-9a-f]{32}$/.test(args.id))) throw new Error('无效会话。');
      if (this.binding!==args.id) {
        this.binding=args.id;this.resetGrant();this.control.chromeGeneration++;
      }
      return this.snapshot();
    }
    if (method === 'bounds') {
      const b = args.bounds;
      if (b && !['x','y','width','height'].every(key => Number.isFinite(b[key]))) throw new Error('页面大小无效。');
      this.bounds = b; this.layout(); this.control.session.changed(); return null;
    }
    if (method === 'list') {
      const kind = args.kind === 'history' ? 'history' : 'bookmark';
      return this.db.prepare('SELECT * FROM links WHERE kind=? AND (instr(lower(title),lower(?)) OR instr(lower(url),lower(?))) ORDER BY id DESC LIMIT 500').all(kind, args.query, args.query);
    }
    if (['new','restore','select','close','go','back','forward','refresh','stop','settings','settings.save'].includes(method)) {
      this.interaction++;
    }
    switch (method) {
      case 'state': break;
      case 'new': this.create(); break;
      case 'restore': if (this.closed.length) this.create(this.closed.pop()); break;
      case 'close': this.close(args.id); break;
      case 'select': if (this.tabs.has(args.id) && args.id !== this.id) { this.id = args.id; this.resetGrant('tab_switched'); } break;
      case 'control': {
        this.control.change(args.command,args.scope);
        if (['start','stop','share_scope','disable'].includes(args.command)) {
          const save=this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)');
          save.run('share_scope',this.control.shareScope);
          save.run('ai_control',this.control.state==='idle'?'off':'on');
        }
        break;
      }
      case 'go': {
        const url = address(args.text, engines[this.settings.engine] ?? this.settings.custom);
        if (tab) this.navigate(tab, url); else this.create(url);
        break;
      }
      case 'back': if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
      case 'forward': if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); break;
      case 'stop': wc?.stop(); break;
      case 'refresh': if (tab?.url) { if (tab.error) this.navigate(tab, tab.url); else wc.reload(); } break;
      case 'star':
        if (!tab?.url || tab.error) throw new Error('请先打开网页。');
        if (!this.db.prepare("SELECT 1 FROM links WHERE kind='bookmark' AND url=?").get(tab.url)) {
          this.db.prepare("INSERT INTO links(kind,url,title,created) VALUES('bookmark',?,?,?)").run(tab.url, (wc.getTitle() || tab.url).slice(0,256), Date.now());
        }
        break;
      case 'remove': this.db.prepare('DELETE FROM links WHERE id=?').run(args.id); break;
      case 'rename':
        if (!args.title?.trim()) throw new Error('书签名不能为空。');
        this.db.prepare("UPDATE links SET title=? WHERE id=? AND kind='bookmark'").run(args.title.trim().slice(0, 256), args.id); break;
      case 'clear': {
        const categories = ['history','cache','sites'].filter(key => args[key] === true);
        if (!categories.length) throw new Error('请先选择要清理的数据。');
        const confirm = await dialog.showMessageBox(this.window, { type: 'warning', buttons: ['取消','清理'], defaultId: 0, cancelId: 0,
          message: '清理所选浏览数据？', detail: args.sites ? '清理站点数据会使网站退出登录。' : '清理后无法撤回。' });
        if (confirm.response !== 1 || this.disposed) return null;
        if (args.history) { this.db.exec("DELETE FROM links WHERE kind='history'"); this.closed = []; }
        if (args.cache) await this.session.clearCache();
        if (args.sites) await this.session.clearStorageData();
        break;
      }
      case 'settings': {
        const {engine, custom, home, zoom} = args;
        if (!Object.hasOwn(engines, engine) && !(engine === 'custom' && safeURL(custom) && custom.includes('{q}'))) throw new Error('请填写带 {q} 的搜索网址。');
        if (home && !safeURL(home)) throw new Error('主页需要完整的 HTTP 或 HTTPS 网址。');
        if (![75,90,100,110,125,150,175,200].includes(Number(zoom))) throw new Error('缩放比例无效。');
        this.settings = { engine, custom, home, zoom };
        for (const [key,value] of Object.entries(this.settings)) this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key, String(value));
        for (const t of this.tabs.values()) t.view.webContents.setZoomFactor(Number(zoom)/100);
        break;
      }
      case 'download': {
        const record = this.downloads.get(args.id);
        if (record?.state === 'completed' && args.action === 'show') shell.showItemInFolder(record.file);
        if (record?.state === 'progressing' && args.action === 'cancel') record.item.cancel();
        if (record && args.action === 'retry' && safeURL(record.url)) wc?.downloadURL(record.url);
        break;
      }
      default: throw new Error('未知的浏览器操作。');
    }
    this.layout(); this.publish(); return this.snapshot();
  }

  dispose() {
    this.disposed = true;
    this.session.removeListener('will-download', this.download);
    for (const row of this.downloads.values()) if (row.state === 'progressing') row.item.cancel();
    this.bounds = null;
    for (const id of this.tabs.keys()) this.close(id);
    this.control.framework.release();
    if (this.offscreenWindow && !this.offscreenWindow.isDestroyed()) this.offscreenWindow.destroy();
    this.db.close();
  }
}
module.exports = { Browser, address };
