// Runs in an isolated realm. Only the approved action and public element labels cross the boundary.
function interact(request) {
  const sensitive = /密码|验证码|登录|付款|支付|转账|删除|购买|pass(?:word|code|key)|credential|sign[ -]?in|log[ -]?in|one.time|checkout|purchase|payment|delete|transfer|confirm order/i;
  const privateField = 'input[type="password"],input[autocomplete*="password"],input[autocomplete="one-time-code"],input[autocomplete^="cc-"],input[autocomplete="username"]';
  const sensitiveContext = item => item.matches(privateField) ||
    !!item.closest('form:has(' + privateField + '),[role="form"]:has(' + privateField + ')');
  const label = item => (item.getAttribute('aria-label') || item.innerText || item.placeholder || item.title || '').trim().slice(0,90);
  const visible = item => {
    const rect = item.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight &&
      rect.left < innerWidth && getComputedStyle(item).visibility === 'visible' && !item.closest('[hidden],[inert],[aria-hidden="true"]');
  };
  const nodes = Array.from(document.querySelectorAll('a[href],button,select,input[type="search"],input[type="text"],textarea,[role="button"]'))
    .filter(item => visible(item) && !item.disabled && !sensitiveContext(item) && !sensitive.test(label(item))).slice(0,80);
  const controls = nodes.map((item,index) => ({ target: `${index + 1}:${label(item)}`, role: item.getAttribute('role') || item.tagName.toLowerCase() }));
  if (request.action === 'observe') {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let text = '', examined = 0;
    while (text.length < 7000 && walker.nextNode() && ++examined < 15000) {
      const el = walker.currentNode.parentElement;
      if (el && !el.closest('script,style,form,input,textarea,select,[contenteditable]') && visible(el)) {
        text += ' ' + walker.currentNode.textContent.trim().slice(0,500);
      }
    }
    return { title: document.title.slice(0,160), text, controls };
  }
  if (request.action === 'scroll') {
    scrollBy(0, (request.value === 'up' ? -1 : 1) * innerHeight * .75);
    return { scrolled: true };
  }
  const element = nodes[controls.findIndex(item => item.target === request.target)];
  if (!element || !label(element)) return { error: '目标已变化，请重新查看页面。' };
  // Never invoke forms or actions on pages with visible credential fields.
  if ([...document.querySelectorAll(privateField)].some(visible) ||
      sensitive.test([element.id, element.getAttribute('name'), element.getAttribute('autocomplete'), element.getAttribute('href')].join(' '))) {
    return { error: '请由用户在网页内手动完成登录及敏感操作。' };
  }
  if (request.action === 'click') {
    if (element.matches('button[type=submit],form button:not([type]),a[download]') ||
        (element.matches('a[href]') && (new URL(element.href).origin !== location.origin || element.target && element.target !== '_self'))) {
      return { error: '表单提交、下载或跨站打开需要用户手动操作。' };
    }
    element.click();
  }
  else if (request.action === 'input' && element.matches('input[type=text],input[type=search],textarea')) {
    element.focus();
    element.value = request.value;
    element.dispatchEvent(new Event('input',{ bubbles: true }));
  } else if (request.action === 'select' && element.tagName === 'SELECT' && [...element.options].some(o => o.value === request.value)) {
    element.value = request.value;
    element.dispatchEvent(new Event('change',{ bubbles: true }));
  } else return { error: '此控件不支持该操作。' };
  return { action: request.action, target: request.target };
}

class PageControl {
  constructor(browser) {
    this.browser = browser;
    this.state = 'idle';
    this.read = false;
    this.generation = 0;
    this.chromeGeneration = 0;
    this.runId = null;
    this.task = null;
    this.viewed = new Map();
  }

  change(command) {
    const active = ['running','shared'].includes(this.state);
    if (command === 'read') this.read = !this.read;
    else if (command === 'stop') { this.state = 'idle'; this.read = false; this.runId = null; }
    else if (command === 'start' && this.state === 'idle') this.state = 'running';
    else if (command === 'pause' && active) this.state = 'paused';
    else if (command === 'resume' && this.state === 'paused') this.state = 'running';
    else if (command === 'shared' && active) this.state = 'shared';
    else throw new Error('当前状态无法执行该操作。');
    if (['read','start','stop'].includes(command)) {
      this.generation++;
      this.chromeGeneration++;
      this.viewed.clear();
    }
    if (command === 'resume') { this.task?.resolve(); this.task = null; }
    if (command === 'stop') { this.task?.reject(new Error('浏览器授权已撤销。')); this.task = null; }
  }

  finish(runId) {
    this.viewed.delete(runId);
    if (this.runId !== runId) return;
    this.runId = null;
    if (this.state === 'paused') this.state = 'running';
    this.task?.reject(new Error('网页任务已结束。'));
    this.task = null;
    this.browser.publish();
  }

  grant() {
    const tab = this.browser.tabs.get(this.browser.id);
    if (this.state === 'paused' || (!this.read && this.state === 'idle')) return null;
    const chrome = ['running','shared'].includes(this.state);
    return { id: tab?.id, generation: this.generation, origin: tab?.url ? new URL(tab.url).origin : null,
      read: Boolean(tab?.url && !tab.error && (this.read || chrome)),
      write: Boolean(tab?.url && !tab.error && chrome),
      chrome, chromeGeneration: this.chromeGeneration };
  }

  async run(request) {
    const started = Date.now();
    if (this.state === 'paused' && this.runId === request.run_id) {
      let timer;
      let pending;
      try {
        await new Promise((resolve, reject) => {
          if (this.task) { reject(new Error('已有暂停的操作。')); return; }
          pending = this.task = { resolve, reject };
          timer = setTimeout(() => reject(new Error('暂停时间过长，请重发操作。')), 100000);
        });
      } finally {
        clearTimeout(timer);
        if (this.task === pending) this.task = null;
      }
    }
    // Allow the trusted renderer to restore the visible native view during layout changes.
    for (let attempt = 0; !this.browser.view && attempt < 20 && !this.browser.disposed; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const current = this.grant();
    const tab = this.browser.tabs.get(this.browser.id);
    const approved = request.grant;
    if (request.args.action.startsWith('chrome_')) {
      const check = () => Date.now() - started <= 105000 && !this.browser.disposed && this.browser.bounds &&
        this.grant()?.chrome && this.chromeGeneration === approved.chromeGeneration &&
        !this.browser.window.isMinimized() && this.browser.window.isVisible();
      if (!approved.chrome || !check()) throw new Error('浏览器未显示或 Browser Use 已撤销。');
      this.runId = request.run_id;
      this.browser.publish();
      return this.browser.chrome(request.args, () => check() && this.runId === request.run_id);
    }
    if (Date.now() - started > 105000 || !this.browser.view || !tab || !current ||
        current.chromeGeneration !== approved.chromeGeneration || this.browser.window.isMinimized() || !this.browser.window.isVisible()) {
      throw new Error('网页未显示，或用户已关闭／更改共享授权。');
    }
    const args = request.args;
    if (!['observe','scroll','click','input','select','game_key'].includes(args.action)) throw new Error('未知操作。');
    if (args.action === 'observe' ? !(approved.read || approved.chrome) || !current.read : !approved.chrome || !current.write) throw new Error('请检查网页读取和操作权限。');
    if (args.action !== 'observe' && this.viewed.get(request.run_id)!==current.generation) throw new Error('标签或页面已变，请先用 observe 重新观察，再操作。');
    const wc = tab.view.webContents;
    if (wc.isLoading() || wc.getURL() !== tab.url) throw new Error('请等待网页加载完成。');
    this.runId = request.run_id;
    this.browser.publish();
    if (args.action==='game_key') {
      if (this.state!=='shared' || !['Up','Down','Left','Right','Space'].includes(args.value)) {
        throw new Error('共同使用中才可发送单个方向键或空格。');
      }
      const target=await wc.executeJavaScriptInIsolatedWorld(999,[{code:`Boolean(document.activeElement?.matches('canvas') &&
        !document.querySelector('input[type=password],input[autocomplete=one-time-code],input[autocomplete^=cc-]'))`}]);
      if (!target || this.state!=='shared' || this.grant()?.generation!==current.generation ||
          this.runId!==request.run_id || !this.browser.view) throw new Error('请先手动聚焦当前网页的游戏画布。');
      wc.sendInputEvent({type:'keyDown',keyCode:args.value});
      wc.sendInputEvent({type:'keyUp',keyCode:args.value});
      return {action:args.action,key:args.value};
    }
    const code = `(${interact.toString()})(${JSON.stringify(args)})`;
    const result = await wc.executeJavaScriptInIsolatedWorld(999, [{ code }]);
    if (result.error) throw new Error(result.error);
    if (args.action === 'observe') {
      if (this.grant()?.generation !== current.generation) throw new Error('读取中页面已变，请重新观察。');
      this.viewed.set(request.run_id,current.generation);
    }
    return result;
  }

  async capture(approved, format) {
    for (let i=0; !this.browser.view && i<20 && !this.browser.disposed; i++) {
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    const check = () => {
      const current=this.grant(), tab=this.browser.tabs.get(this.browser.id), wc=tab?.view.webContents;
      if (!current?.read || current.id!==approved.id || current.generation!==approved.generation ||
          current.origin!==approved.origin || wc?.isLoading() || wc?.getURL()!==tab?.url ||
          this.browser.window.isMinimized() || !this.browser.window.isVisible()) throw new Error('网页已变化或读取授权已撤销。');
      return wc;
    };
    const wc=check();
    if (!this.browser.view) throw new Error('请先显示网页。');
    const url=wc.getURL();
    const locked=await wc.executeJavaScriptInIsolatedWorld(999,[{code:
      '!!document.querySelector("input[type=password],input[autocomplete=one-time-code],input[autocomplete^=cc-]")'}]);
    if (locked || wc!==check() || wc.getURL()!==url) throw new Error('此网页含敏感字段或已经切换。');
    const bytes=format==='pdf'
      ? await wc.printToPDF({printBackground:true,preferCSSPageSize:false})
      : (await wc.capturePage()).toPNG();
    if (wc!==check() || wc.getURL()!==url || !bytes.length || bytes.length>16*1024*1024) throw new Error('网页捕获失败。');
    return bytes;
  }

  captureGrant(approved, runId) {
    const current=this.grant();
    if (!current?.read || approved.chromeGeneration!==current.chromeGeneration ||
        current.generation!==approved.generation && this.viewed.get(runId)!==current.generation) {
      throw new Error('网页已变化，请重新观察后再提取。');
    }
    return current;
  }
}
module.exports = { PageControl };
