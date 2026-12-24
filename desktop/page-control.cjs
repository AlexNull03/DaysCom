function pageTitle(title) {
  return /账号|手机号|邮箱|\d{7,}|[\w.+-]+@[\w.-]+\.[a-z]+/i.test(title) ? '' : title.slice(0,160);
}

// Runs in an isolated realm. Only the approved action and public element labels cross the boundary.
function interact(request) {
  const sensitive = /密码|验证码|登录|付款|支付|转账|删除|购买|pass(?:word|code|key)|credential|sign[ -]?in|log[ -]?in|one.time|checkout|purchase|payment|delete|transfer|confirm order/i;
  const privateField = 'input[type="password"],input[autocomplete*="password"],input[autocomplete="one-time-code"],input[autocomplete^="cc-"],input[autocomplete="username"]';
  const sensitiveContext = item => item.matches(privateField) ||
    !!item.closest('form:has(' + privateField + '),[role="form"]:has(' + privateField + ')');
  const privateText = /(?:账号|帳號|帐号|用户[名号]|手机号|邮箱|我的账户|我玩过的)|\d{7,}|[\w.+-]+@[\w.-]+\.[a-z]+/i;
  const label = item => [item.getAttribute('aria-label'),item.innerText,item.placeholder,item.title,
    item.querySelector('img[alt]')?.alt].find(s=>s?.trim())?.trim().slice(0,90) || '';
  const link = item => item.matches('a[href]') ? item.href : '';
  const ordinaryLink = item => {
    if (!item.matches('a[href]') || !item.getAttribute('href')?.trim() || item.hasAttribute('download')) return false;
    try {
      const url=new URL(item.href);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password &&
        !sensitive.test(decodeURIComponent(url.href)) && (!item.target || ['_self','_blank'].includes(item.target)) &&
        (label(item) || (url.origin===location.origin && !url.search && !url.hash && url.pathname!==location.pathname));
    } catch { return false; }
  };
  const safeButton = el => !el.closest('form,[contenteditable],a[download]') &&
    !el.matches(':disabled,[aria-disabled=true],button[type=submit]') &&
    !sensitive.test([el.id,el.getAttribute('name'),label(el),link(el)].join(' ')) &&
    !privateText.test(label(el)) && (ordinaryLink(el) || (el.matches('button,[role=button]') && !el.closest('a') && !!label(el)));
  const signature = el => JSON.stringify([link(el),el.target,label(el),el.id]);
  const frozenTarget = el => {
    const box=el.getBoundingClientRect();
    return JSON.stringify([signature(el),box.x,box.y,box.width,box.height]);
  };
  const visible = item => {
    const rect = item.getBoundingClientRect();
    return item.checkVisibility({opacityProperty:true,visibilityProperty:true}) && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight &&
      rect.left < innerWidth && getComputedStyle(item).visibility === 'visible' && !item.closest('[hidden],[inert],[aria-hidden="true"]');
  };
  // Keep references inside this isolated document. A replaced link is not the same target.
  if (request.action==='freeze') {
    const targets=new Map();
    for (const el of document.querySelectorAll('a[href],button,[role=button]')) {
      if (visible(el) && safeButton(el)) targets.set(el,frozenTarget(el));
      if (targets.size>=500) break;
    }
    globalThis.__dayscomShot={id:request.observeId,targets};
    return {width:innerWidth,height:innerHeight,x:scrollX,y:scrollY};
  }
  if (request.action==='hit') {
    const node=document.elementFromPoint(request.x,request.y);
    const el=node?.closest('a[href],button,[role=button]');
    if (!el) return false;
    const shot=globalThis.__dayscomShot;
    if (document.querySelector(privateField) || !safeButton(el) || !visible(el)) return 'blocked';
    if (shot?.id!==request.observeId || shot.targets.get(el)!==frozenTarget(el)) return 'changed';
    return 'control';
  }
  const nodes = Array.from(document.querySelectorAll('a[href],button,select,input[type="search"],input[type="text"],textarea,[role="button"],canvas'))
    .filter(item => visible(item) && !item.disabled && !sensitiveContext(item) && !sensitive.test(label(item)) && !privateText.test(label(item)))
    .filter(item=>request.action!=='observe' || !request.value || label(item).toLowerCase().includes(request.value.toLowerCase()))
    .slice(0,160);
  const controls = nodes.map((item,index) => {
    const r=item.getBoundingClientRect();
    return {target:`${index+1}:${label(item)}`,...(ordinaryLink(item) && !label(item)?{hint:'无文字站内链接，按截图位置核对'}:{}),role:item.getAttribute('role') || item.tagName.toLowerCase(),
      x:Math.round((Math.max(0,r.left)+Math.min(innerWidth,r.right))/2),
      y:Math.round((Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2)};
  });
  if (request.action === 'observe') {
    // Kept in the isolated world, never on a page-owned DOM node.
    globalThis.__dayscomView={nodes:new Map(controls.map((item,i)=>[item.target,{node:nodes[i],signature:signature(nodes[i])}])),token:request.observeId};
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let text = '', examined = 0;
    while (text.length < 7000 && walker.nextNode() && ++examined < 15000) {
      const el = walker.currentNode.parentElement;
      if (el && !el.closest('script,style,form,input,textarea,select,[contenteditable]') && visible(el)) {
        const part=walker.currentNode.textContent.trim().slice(0,500);
        if (!privateText.test(part)) text += ' ' + part;
      }
    }
    const players=[...document.querySelectorAll('video')].filter(video=>visible(video) && video.readyState>0)
      .map(video=>{
        const r=video.getBoundingClientRect(), x=(Math.max(0,r.left)+Math.min(innerWidth,r.right))/2,
          y=(Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2;
        const hit=document.elementFromPoint(x,y);
        if (!hit || !(hit===video || video.parentElement?.contains(hit))) return null;
        return {area:Math.max(0,Math.min(innerWidth,r.right)-Math.max(0,r.left))*
          Math.max(0,Math.min(innerHeight,r.bottom)-Math.max(0,r.top)),
          paused:video.paused, currentTime:Number.isFinite(video.currentTime)?Math.round(video.currentTime*10)/10:null,
          duration:Number.isFinite(video.duration)?Math.round(video.duration*10)/10:null,readyState:video.readyState};
      }).filter(p=>p && p.area>=10000).sort((a,b)=>b.area-a.area);
    const [first,second]=players;
    const ambiguous=first && second && second.area>=first.area*.6;
    const player=first && !ambiguous ? {paused:first.paused,currentTime:first.currentTime,
      duration:first.duration,readyState:first.readyState} : null;
    return { title: privateText.test(document.title)?'':document.title.slice(0,160), text, controls, player,
      playerStatus:player?'available':ambiguous?'ambiguous':'unavailable',
      viewport:{width:innerWidth,height:innerHeight,scrollX,scrollY} };
  }
  if (request.action === 'scroll') {
    scrollBy(0, (request.value === 'up' ? -1 : 1) * innerHeight * .75);
    return { scrolled: true };
  }
  const observation=globalThis.__dayscomView;
  const entry=observation?.token===request.observeId?observation.nodes.get(request.target):null;
  const element=entry?.node;
  if (!element?.isConnected || entry.signature!==signature(element) || !visible(element) || element.disabled ||
      (label(element)!==request.target.slice(request.target.indexOf(':')+1)) ||
      (!label(element) && !ordinaryLink(element) && !(request.action==='click_at' && element.matches('canvas')))) return { error: '目标已变化，请重新查看页面。' };
  // Never invoke forms or actions on pages with visible credential fields.
  if ([...document.querySelectorAll(privateField)].some(visible) ||
      sensitive.test([element.id, element.getAttribute('name'), element.getAttribute('autocomplete'), element.getAttribute('href')].join(' '))) {
    return { error: '请由用户在网页内手动完成登录及敏感操作。' };
  }
  if (request.action === 'click' || request.action==='click_at') {
    if (element.matches('button[type=submit],form button:not([type]),a[download]') ||
        (element.matches('a[href]') && !ordinaryLink(element)) || element.matches('[aria-disabled=true]')) {
      return { error: '敏感表单、下载或外部应用须手动操作。',code:'PERMISSION_DENIED' };
    }
    if (request.action==='click_at') {
      const coords=/^(\d{1,5}),(\d{1,5})$/.exec(request.value);
      if (!coords) return {error:'坐标须为 x,y。',code:'INVALID_ARGUMENT'};
      const [x,y]=coords.slice(1).map(Number);
      if (x>=innerWidth || y>=innerHeight || !element.contains(document.elementFromPoint(x,y))) {
        return {error:'坐标没有命中所选控件，请重新观察。'};
      }
      return {point:{x,y}};
    }
    const box=element.getBoundingClientRect();
    const x=(Math.max(0,box.left)+Math.min(innerWidth,box.right))/2;
    const y=(Math.max(0,box.top)+Math.min(innerHeight,box.bottom))/2;
    if (!element.contains(document.elementFromPoint(x,y))) {
      return {error:'目标被遮挡或已移动，请重新观察。'};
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
  return { action: request.action, target: request.target, verified:false, detail:'操作已发送，请重新观察结果。' };
}

// Coordinates are in the current page, not in Windows desktop space.
function canvasHit(x,y) {
  const sensitive='input[type=password],input[autocomplete=one-time-code],input[autocomplete^=cc-],input[autocomplete*="password"]';
  if (!Number.isFinite(x) || !Number.isFinite(y) || x<0 || y<0 || x>=innerWidth || y>=innerHeight ||
      document.querySelector(sensitive)) return false;
  let node=document.elementFromPoint(x,y);
  for (let depth=0;node?.tagName==='IFRAME' && depth<2;depth++) {
    const rect=node.getBoundingClientRect(), doc=node.contentDocument;
    if (Math.abs(rect.width-node.offsetWidth)>1 || Math.abs(rect.height-node.offsetHeight)>1 ||
        getComputedStyle(node).transform!=='none') return false;
    if (!doc) {
      // Identify an unambiguous direct child; never use a model-provided URL or frame ID.
      if (depth!==0 || !/^https?:/.test(node.src) || node.srcdoc ||
          [...document.querySelectorAll('iframe')].filter(frame=>frame.src===node.src && frame.name===node.name).length!==1) return false;
      const childX=x-rect.left-node.clientLeft,childY=y-rect.top-node.clientTop;
      return childX>=0 && childY>=0 && childX<node.clientWidth && childY<node.clientHeight
        ? {src:node.src,name:node.name,x:childX,y:childY} : false;
    }
    if (doc.querySelector(sensitive)) return false;
    x-=rect.left+node.clientLeft;y-=rect.top+node.clientTop;
    node=doc.elementFromPoint(x,y);
  }
  return node?.tagName==='CANVAS' && !node.closest('a,button,form,[role=button],[contenteditable]') &&
    getComputedStyle(node).visibility==='visible';
}

function childCanvasHit(x,y) {
  // Executed as a fixed, read-only probe. No content or model-provided script is returned.
  if (x<0 || y<0 || x>=innerWidth || y>=innerHeight ||
      document.querySelector('input[type=password],input[autocomplete=one-time-code],input[autocomplete^=cc-]')) return false;
  const node=document.elementFromPoint(x,y);
  return node?.tagName==='CANVAS' && !node.closest('form,a,button,[role=button],[contenteditable]') &&
    getComputedStyle(node).visibility==='visible';
}

const { randomUUID }=require('node:crypto');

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
    this.visual = new Map();
    this.lastRead = null;
  }

  change(command) {
    const active = ['running','shared'].includes(this.state);
    if (command === 'read') this.read = !this.read;
    else if (command === 'stop') { this.state = 'idle'; this.read = false; this.runId = null; }
    else if (command === 'disable') { this.state = 'idle'; this.runId = null; }
    else if (command === 'start' && this.state === 'idle') this.state = 'running';
    else if (command === 'pause' && active) {this.beforePause=this.state;this.state='paused';this.visual.clear();}
    else if (command === 'resume' && this.state === 'paused') this.state = this.beforePause || 'running';
    else if (command === 'shared' && active) { this.state='shared'; }
    else throw new Error('当前状态无法执行该操作。');
    if (['read','start','stop','disable'].includes(command)) {
      this.invalidatePage();
      this.chromeGeneration++;
    }
    if (command === 'resume') { this.task?.resolve(); this.task = null; }
    if (command === 'stop' || command==='disable') { this.task?.reject(new Error('浏览器授权已撤销。')); this.task = null; }
  }

  finish(runId) {
    this.viewed.delete(runId);
    this.visual.delete(runId);
    if (this.runId !== runId) return;
    this.runId = null;
    if (this.state === 'paused') this.state = this.beforePause || 'running';
    this.task?.reject(new Error('网页任务已结束。'));
    this.task = null;
    this.browser.publish();
  }

  invalidatePage() {
    this.generation++;
    this.lastRead=null;
    this.viewed.clear();
    this.visual.clear();
  }

  publicPage() {
    const tab=this.browser.tabs.get(this.browser.id);
    const wc=tab?.view.webContents;
    return {tab_id:tab?.id ?? null, sequence:this.generation,
      title:wc && !tab.error ? pageTitle(wc.getTitle()) : '',
      origin:tab?.url ? new URL(tab.url).origin : null,
      loading:!!wc?.isLoadingMainFrame(), blank:!tab?.url, failed:!!tab?.error};
  }

  validate(approved, expected) {
    const current=this.grant();
    if (!current || current.chromeGeneration!==approved.chromeGeneration) {
      throw Object.assign(new Error('网页授权已改变。'),{code:'PERMISSION_DENIED'});
    }
    if (expected && (current.id!==expected.tab_id || current.generation!==expected.sequence ||
        this.browser.tabs.get(current.id)?.view.webContents.isLoadingMainFrame())) {
      throw Object.assign(new Error('当前标签或页面已改变，请重新查看。'),{code:'STALE_TARGET'});
    }
    return current;
  }

  grant() {
    const tab = this.browser.tabs.get(this.browser.id);
    if (this.state === 'paused' || (!this.read && this.state === 'idle')) return null;
    const chrome = ['running','shared'].includes(this.state);
    return { id: tab?.id, generation: this.generation, origin: tab?.url ? new URL(tab.url).origin : null,
      read: Boolean(tab?.url && !tab.error && (this.read || chrome)),
      write: Boolean(tab?.url && !tab.error && chrome),
      chrome, chromeGeneration: this.chromeGeneration, interaction:this.browser.interaction };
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
    if (!this.browser.bounds && this.state!=='paused') {
      throw Object.assign(new Error('请返回 DaysCom 浏览器并关闭遮挡网页的应用面板，再尝试。'),{code:'BROWSER_NOT_VISIBLE'});
    }
    if (request.args.action==='observe') {
      const loading=this.browser.tabs.get(this.browser.id)?.view.webContents;
      for (let i=0;i<50 && loading && !loading.isDestroyed() && loading.isLoadingMainFrame();i++) {
        if (this.browser.disposed || this.chromeGeneration!==request.grant.chromeGeneration || this.state==='paused') break;
        await new Promise(resolve=>setTimeout(resolve,60));
      }
    }
    const current = this.grant();
    const tab = this.browser.tabs.get(this.browser.id);
    const approved = request.grant;
    if (approved.interaction!==undefined && approved.interaction!==this.browser.interaction) {
      throw Object.assign(new Error('你已切换或更改页面，本轮没有继续操作。'),{code:'STALE_TARGET'});
    }
    if (request.args.action.startsWith('chrome_')) {
      const check = () => Date.now() - started <= 105000 && !this.browser.disposed && this.browser.bounds &&
        this.grant()?.chrome && this.chromeGeneration === approved.chromeGeneration &&
        !this.browser.window.isMinimized() && this.browser.window.isVisible();
      if (!approved.chrome || !check()) throw new Error('浏览器未显示或 Browser Use 已撤销。');
      this.runId = request.run_id;
      this.browser.publish();
      return this.browser.chrome(request.args, () => check() && this.runId === request.run_id);
    }
    if (request.args.action==='observe' && !tab?.url && current?.chrome &&
        current.chromeGeneration===approved.chromeGeneration) {
      return {...this.publicPage(),text:'',controls:[],player:null,playerStatus:'unavailable',
        observation_id:randomUUID(),captured_at:new Date().toISOString()};
    }
    if (Date.now() - started > 105000 || !this.browser.view || !tab || !current ||
        current.chromeGeneration !== approved.chromeGeneration || this.browser.window.isMinimized() || !this.browser.window.isVisible()) {
      throw new Error('网页未显示，或用户已关闭／更改共享授权。');
    }
    const args = request.args;
    if (!['observe','scroll','click','click_at','canvas_click','visual_click','input','select','game_key'].includes(args.action)) throw new Error('未知操作。');
    if (args.action === 'observe' ? !(approved.read || approved.chrome) || !current.read : !approved.chrome || !current.write) throw new Error('请检查网页读取和操作权限。');
    const observation=this.viewed.get(request.run_id);
    if (!['observe','canvas_click','visual_click'].includes(args.action) && observation?.generation!==current.generation) throw new Error('标签或页面已变，请先用 observe 重新观察，再操作。');
    const wc = tab.view.webContents;
    if (wc.isLoadingMainFrame() || wc.getURL() !== tab.url) {
      const error=new Error('网页尚未加载完成。请等当前页面稳定后重新观察。');
      error.code='PAGE_LOADING';
      throw error;
    }
    if (this.runId!==request.run_id) {
      this.runId=request.run_id;
      this.browser.publish();
    }
    if (['canvas_click','visual_click'].includes(args.action)) return this.clickVisual(wc,current,request);
    if (args.action!=='observe') this.visual.delete(request.run_id);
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
    const observeId=args.action==='observe'?randomUUID():observation.id;
    const code = `(${interact.toString()})(${JSON.stringify({...args,observeId})})`;
    const result = await wc.executeJavaScriptInIsolatedWorld(999, [{ code }]);
    if (result.error) throw Object.assign(new Error(result.error),{code:result.code || 'STALE_TARGET'});
    if (args.action==='click_at') {
      const latest=this.grant();
      if (!latest?.write || latest.generation!==current.generation || latest.chromeGeneration!==current.chromeGeneration ||
          this.browser.view?.webContents!==wc || this.runId!==request.run_id) throw new Error('页面已经切换，不执行点击。');
      if (!this.browser.window.isFocused() && !this.browser.window.getChildWindows().some(w=>w.isFocused())) {
        throw Object.assign(new Error('请激活 DaysCom 或其对话浮窗后再点击。'),{code:'BROWSER_NOT_VISIBLE'});
      }
      const scale=wc.getZoomFactor();
      const at={x:Math.round(result.point.x*scale),y:Math.round(result.point.y*scale),button:'left',clickCount:1};
      wc.sendInputEvent({type:'mouseDown',...at});
      wc.sendInputEvent({type:'mouseUp',...at});
      return {action:'click_at',target:args.target,verified:false,detail:'点击已发送，请重新观察结果。'};
    }
    if (args.action === 'observe') {
      if (this.grant()?.generation !== current.generation || this.chromeGeneration!==current.chromeGeneration || this.runId!==request.run_id) throw new Error('读取中页面已变，请重新观察。');
      this.viewed.set(request.run_id,{generation:current.generation,id:observeId});
      this.lastRead=new Date().toISOString();
      this.browser.publish();
      return {...this.publicPage(),...result,observation_id:observeId,captured_at:this.lastRead};
    }
    return result;
  }

  foreground() {
    return this.browser.window.isFocused() || this.browser.window.getChildWindows().some(w=>w.isFocused());
  }

  async clickVisual(wc,current,request) {
    const shot=this.visual.get(request.run_id), args=request.args;
    const coords=/^(\d{1,5}),(\d{1,5})$/.exec(args.value.trim().replace(/\s*[,，]\s*/,','));
    if (!coords) throw Object.assign(new Error('请提供截图像素坐标 x,y。'),{code:'INVALID_ARGUMENT'});
    const [x,y]=coords.slice(1).map(Number);
    const check=()=>['running','shared'].includes(this.state) && this.foreground() && wc===this.browser.view?.webContents
      && this.grant()?.write && this.grant()?.generation===current.generation && this.chromeGeneration===current.chromeGeneration
      && this.runId===request.run_id && !wc.isLoadingMainFrame();
    if (!shot || shot.id!==args.target || shot.wc!==wc || shot.generation!==current.generation ||
        shot.until<Date.now() || x>=shot.width || y>=shot.height) {
      throw Object.assign(new Error('需要打开 Browser Use，并使用同一轮最新截图标识。'),{code:'VISUAL_TARGET_STALE'});
    }
    if (!check()) throw Object.assign(new Error('请将 DaysCom 带到前台并保持 Browser Use 开启，未发送点击。'),{code:'BROWSER_NOT_VISIBLE'});
    const px=x*shot.viewport.width/shot.width,py=y*shot.viewport.height/shot.height;
    const probe=()=>wc.executeJavaScriptInIsolatedWorld(999,[{code:`
      scrollX===${shot.viewport.x} && scrollY===${shot.viewport.y} && innerWidth===${shot.viewport.width} &&
      innerHeight===${shot.viewport.height} ? (${canvasHit.toString()})(${px},${py}) : 'viewport_changed'
    `}]);
    const hit=await probe();
    if (hit==='viewport_changed') throw Object.assign(new Error('视口或滚动位置已改变，请重新截图。'),{code:'VISUAL_TARGET_STALE'});
    let control=false;
    if (!hit && check()) {
      const input=JSON.stringify({action:'hit',x:px,y:py,observeId:shot.id});
      const match=await wc.executeJavaScriptInIsolatedWorld(999,[{code:`
        scrollX===${shot.viewport.x} && scrollY===${shot.viewport.y} && innerWidth===${shot.viewport.width} &&
        innerHeight===${shot.viewport.height} && (${interact.toString()})(${input})
      `}]);
      if (match==='blocked') throw Object.assign(new Error('该控件不允许截图点击，请手动操作。'),{code:'PERMISSION_DENIED'});
      if (match==='changed') throw Object.assign(new Error('截图后网页控件已改变。'),{code:'VISUAL_TARGET_STALE'});
      control=match==='control';
    }
    let routed=hit===true || control;
    let verifiedFrame;
    if (hit && typeof hit==='object' && check()) {
      const parent=wc.mainFrame;
      const matches=()=>parent.frames.filter(frame=>!frame.detached && frame.url===hit.src && frame.name===hit.name);
      const frames=matches();
      const frame=frames.length===1?frames[0]:null;
      if (frame && Number.isFinite(hit.x) && Number.isFinite(hit.y)) {
        try {
          const found=await frame.executeJavaScript(`(${childCanvasHit.toString()})(${hit.x},${hit.y})`);
          const latest=await probe(), still=matches();
          routed=found===true && wc.mainFrame===parent && still.length===1 && still[0]===frame &&
            JSON.stringify(latest)===JSON.stringify(hit);
          if(routed) verifiedFrame=frame;
        } catch { routed=false; }
      }
    }
    if (!routed && check() && this.visual.get(request.run_id)===shot) {
      this.visual.delete(request.run_id);
      throw Object.assign(new Error('未命中可操作的链接、按钮或画布。先用 observe 查找入口，不能推断游戏不可用。'),{code:'VISUAL_TARGET_MISS'});
    }
    if (!routed || this.visual.get(request.run_id)!==shot || !check()) {
      throw Object.assign(new Error('该点没有命中可操作的游戏画布，或画面已变化；请重新截图。'),{code:'VISUAL_TARGET_STALE'});
    }
    this.visual.delete(request.run_id);
    const zoom=wc.getZoomFactor(), input={x:Math.round(px*zoom),y:Math.round(py*zoom),button:'left',clickCount:1};
    // Electron requires a focused owning window. Only transfer focus within DaysCom.
    if (!this.browser.window.isFocused()) this.browser.window.focus();
    wc.focus();
    if (!this.browser.window.isFocused() || !check() || verifiedFrame &&
        (verifiedFrame.detached || verifiedFrame.url!==hit.src)) {
      throw Object.assign(new Error('DaysCom 未获得网页输入焦点，未发送点击。'),{code:'BROWSER_NOT_VISIBLE'});
    }
    wc.sendInputEvent({type:'mouseDown',...input});
    wc.sendInputEvent({type:'mouseUp',...input});
    return {action:args.action,x,y,hit:control?'control':'canvas',verified:false,frame:verifiedFrame?'cross_origin':'page',
      detail:'已发送点击。先 observe 检查页面，画布变化需重新截图验证。'};
  }

  async capture(approved, format, visualRun) {
    for (let i=0; !this.browser.view && i<20 && !this.browser.disposed; i++) {
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    const check = () => {
      const current=this.grant(), tab=this.browser.tabs.get(this.browser.id), wc=tab?.view.webContents;
      if (!current?.read || current.id!==approved.id || current.generation!==approved.generation ||
          current.origin!==approved.origin || wc?.isLoadingMainFrame() || wc?.getURL()!==tab?.url ||
          this.browser.window.isMinimized() || !this.browser.window.isVisible()) throw new Error('网页已变化或读取授权已撤销。');
      return wc;
    };
    let wc=check();
    if (!this.browser.view) throw new Error('请先显示网页。');
    if (visualRun && this.runId!==visualRun) {
      this.runId=visualRun;
      this.browser.publish();
      // The active toolbar reserves space above WebContentsView. Wait for its bounds
      // to settle before freezing the screenshot's coordinate frame.
      let last='',same=0;
      for(let i=0;i<16 && same<3;i++){
        await new Promise(resolve=>setTimeout(resolve,30));
        const key=JSON.stringify(this.browser.view?.getBounds());
        same=key && key===last?same+1:0;last=key;
      }
      if (!this.browser.view || this.runId!==visualRun) throw new Error('截图前页面已切换。');
      wc=check();
    }
    const url=wc.getURL();
    const locked=await wc.executeJavaScriptInIsolatedWorld(999,[{code:
      '!!document.querySelector("input[type=password],input[autocomplete=one-time-code],input[autocomplete^=cc-]")'}]);
    if (locked || wc!==check() || wc.getURL()!==url) throw new Error('此网页含敏感字段或已经切换。');
    const id=randomUUID();
    const viewport=visualRun && await wc.executeJavaScriptInIsolatedWorld(999,[{code:
      `(${interact.toString()})(${JSON.stringify({action:'freeze',observeId:id})})`}]);
    const image=format==='png'?await wc.capturePage():null;
    const bytes=image?image.toPNG():await wc.printToPDF({printBackground:true,preferCSSPageSize:false});
    if (wc!==check() || wc.getURL()!==url || visualRun && this.runId!==visualRun || !bytes.length || bytes.length>16*1024*1024) throw new Error('网页捕获失败。');
    let vision;
    if (viewport && image && ['running','shared'].includes(this.state)) {
      const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
      const shot={id,wc,generation:approved.generation,viewport,width,height,until:Date.now()+75000};
      this.visual.set(visualRun,shot);
      vision={id:shot.id,width,height};
    }
    this.lastRead=new Date().toISOString();
    this.browser.publish();
    return {bytes,vision,page:{...this.publicPage(),captured_at:this.lastRead}};
  }

  captureGrant(approved, runId) {
    const current=this.grant();
    if (!current?.read || approved.chromeGeneration!==current.chromeGeneration ||
        (approved.interaction!==undefined && approved.interaction!==this.browser.interaction) ||
        current.generation!==approved.generation && this.viewed.get(runId)?.generation!==current.generation) {
      throw new Error('网页已变化，请重新观察后再提取。');
    }
    return current;
  }
}
module.exports = { PageControl };
