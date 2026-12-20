import { BrowserWindow, WebContentsView, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

interface Tab {
  id: string;
  view: WebContentsView;
  url: string;
  title: string;
  loading: boolean;
}

export class BrowserController {
  private tabs = new Map<string, Tab>();
  private activeId = '';
  private visible = false;
  private bounds = { x: 320, y: 150, width: 800, height: 600 };
  private history: { url: string; title: string; visitedAt: string }[] = [];
  private bookmarks: { id: string; url: string; title: string }[] = [];
  private downloads: { path: string; state: string }[] = [];
  private aiState = 'off';

  constructor(private getWindow: () => BrowserWindow | null, private notify: (state: unknown) => void, private dataDirectory: string) {
    void this.restore();
  }

  async handle(action: string, payload: any = {}): Promise<any> {
    switch (action) {
      case 'state': return this.state();
      case 'new': await this.create(payload.url); break;
      case 'select': this.activeId = payload.tabId; this.applyBounds(); break;
      case 'close': await this.close(payload.tabId); break;
      case 'navigate': await this.navigate(payload.url); break;
      case 'back': this.active()?.view.webContents.navigationHistory.goBack(); break;
      case 'forward': this.active()?.view.webContents.navigationHistory.goForward(); break;
      case 'reload': this.active()?.view.webContents.reload(); break;
      case 'bounds': this.bounds = payload; this.applyBounds(); break;
      case 'visible': this.visible = payload.visible; this.applyBounds(); break;
      case 'snapshot': return this.snapshot();
      case 'click': return this.elementAction(payload.ref, 'click', '');
      case 'type': return this.elementAction(payload.ref, 'type', payload.text || '');
      case 'scroll': await this.active()?.view.webContents.executeJavaScript(`window.scrollBy(${Number(payload.x)||0},${Number(payload.y)||500}); true`); break;
      case 'screenshot': {
        const image = await this.required().view.webContents.capturePage();
        return { base64: image.toPNG().toString('base64'), width: image.getSize().width, height: image.getSize().height };
      }
      case 'bookmark': this.bookmarks.push({ id: randomUUID(), url: this.required().url, title: this.required().title }); await this.persist(); break;
      case 'remove-bookmark': this.bookmarks = this.bookmarks.filter((item) => item.id !== payload.id); await this.persist(); break;
      case 'clear-history': this.history = []; await this.persist(); break;
      case 'clear-data': await this.clearData(); break;
      case 'ai': this.aiState = payload.state; break;
      case 'open-download': shell.showItemInFolder(payload.path); break;
      default: throw new Error(`未知浏览器操作：${action}`);
    }
    const state = this.state();
    this.notify(state);
    return state;
  }

  private async create(url?: string): Promise<void> {
    const window = this.getWindow();
    if (!window) throw new Error('桌面窗口不存在');
    const id = randomUUID();
    const view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
    const tab: Tab = { id, view, url: '', title: '新标签页', loading: true };
    this.tabs.set(id, tab);
    window.contentView.addChildView(view);
    view.webContents.setWindowOpenHandler(({ url }) => { void this.create(url); return { action: 'deny' }; });
    const update = () => {
      tab.url = view.webContents.getURL();
      tab.title = view.webContents.getTitle() || tab.url || '新标签页';
      tab.loading = view.webContents.isLoading();
      this.notify(this.state());
    };
    view.webContents.on('did-navigate', () => { update(); this.addHistory(tab); });
    view.webContents.on('did-navigate-in-page', update);
    view.webContents.on('page-title-updated', update);
    view.webContents.on('did-start-loading', update);
    view.webContents.on('did-stop-loading', update);
    view.webContents.session.on('will-download', (_event, item) => {
      const record = { path: item.getSavePath(), state: 'progressing' };
      this.downloads.unshift(record);
      item.once('done', (_event, state) => { record.state = state; this.notify(this.state()); });
    });
    this.activeId = id;
    await view.webContents.loadURL(this.normalize(url || 'about:blank'));
    this.applyBounds();
  }

  private async navigate(url: string): Promise<void> {
    const tab = this.required();
    await tab.view.webContents.loadURL(this.normalize(url));
    tab.url = tab.view.webContents.getURL();
    tab.title = tab.view.webContents.getTitle();
  }

  private async close(id: string): Promise<void> {
    const tab = this.tabs.get(id);
    if (!tab) return;
    this.getWindow()?.contentView.removeChildView(tab.view);
    tab.view.webContents.close();
    this.tabs.delete(id);
    if (this.activeId === id) this.activeId = this.tabs.keys().next().value || '';
    this.applyBounds();
  }

  private async snapshot(): Promise<any> {
    const tab = this.required();
    const page = await tab.view.webContents.executeJavaScript(`(() => {
      const selectors = 'a,button,input,textarea,select,[role="button"]';
      const elements = [...document.querySelectorAll(selectors)].filter((element) => {
        const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && rect.bottom >= 0 && rect.top <= innerHeight;
      }).slice(0,150).map((element,index) => {
        const ref = 'el_' + index; element.setAttribute('data-dayscom-ref',ref);
        return {ref,tag:element.tagName.toLowerCase(),text:(element.innerText||element.value||element.getAttribute('aria-label')||'').slice(0,180),type:element.type||''};
      });
      return {url:location.href,title:document.title,text:(document.body?.innerText||'').slice(0,20000),elements};
    })()`);
    return { ...page, tabId: tab.id, aiState: this.aiState };
  }

  private async elementAction(ref: string, action: string, text: string): Promise<any> {
    if (this.aiState === 'paused') throw new Error('ai_paused');
    const result = await this.required().view.webContents.executeJavaScript(`(() => {
      const element = document.querySelector('[data-dayscom-ref="${ref.replace(/[^a-zA-Z0-9_]/g, '')}"]');
      if (!element) return {ok:false,error:'stale_page'};
      if (${JSON.stringify(action)} === 'click') element.click();
      else { element.focus(); element.value = ${JSON.stringify(text)}; element.dispatchEvent(new Event('input',{bubbles:true})); element.dispatchEvent(new Event('change',{bubbles:true})); }
      return {ok:true};
    })()`);
    return result;
  }

  private state() {
    return {
      activeId: this.activeId, aiState: this.aiState, history: this.history.slice(0, 100), bookmarks: this.bookmarks, downloads: this.downloads,
      tabs: [...this.tabs.values()].map((tab) => ({ id: tab.id, url: tab.url, title: tab.title, loading: tab.loading })),
    };
  }

  private active(): Tab | undefined { return this.tabs.get(this.activeId); }
  private required(): Tab { const tab = this.active(); if (!tab) throw new Error('没有活动浏览器标签'); return tab; }
  private normalize(value: string): string {
    if (value === 'about:blank') return value;
    if (/^https?:\/\//i.test(value)) return value;
    if (/^[\w.-]+\.[a-z]{2,}/i.test(value)) return `https://${value}`;
    return `https://www.bing.com/search?q=${encodeURIComponent(value)}`;
  }
  private applyBounds(): void {
    for (const tab of this.tabs.values()) {
      const active = tab.id === this.activeId && this.visible;
      tab.view.setVisible(active);
      tab.view.setBounds(this.bounds);
    }
  }
  private addHistory(tab: Tab): void {
    if (!tab.url) return;
    this.history = [{ url: tab.url, title: tab.title, visitedAt: new Date().toISOString() }, ...this.history.filter((item) => item.url !== tab.url)].slice(0, 500);
    void this.persist();
  }
  private async clearData(): Promise<void> {
    const tab = this.active();
    if (tab) { await tab.view.webContents.session.clearCache(); await tab.view.webContents.session.clearStorageData(); }
    this.history = [];
    await this.persist();
  }
  private async persist(): Promise<void> {
    await fs.mkdir(this.dataDirectory, { recursive: true });
    await fs.writeFile(path.join(this.dataDirectory, 'browser-state.json'), JSON.stringify({ history: this.history, bookmarks: this.bookmarks }));
  }
  private async restore(): Promise<void> {
    try {
      const value = JSON.parse(await fs.readFile(path.join(this.dataDirectory, 'browser-state.json'), 'utf8'));
      this.history = value.history || []; this.bookmarks = value.bookmarks || [];
    } catch { /* first run */ }
  }
}
