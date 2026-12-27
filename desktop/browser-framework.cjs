const {setTimeout:delay}=require('node:timers/promises');
const {failure}=require('./browser-session.cjs');
const {evaluate,scrollDocument}=require('./page-document.cjs');

// Commands used by the pinned Browser Use AX driver. Model output never specifies a CDP method or script.
const commands=new Set([
  'Accessibility.getFullAXTree','Accessibility.getPartialAXTree','DOM.describeNode','DOM.getDocument',
  'DOM.focus','DOM.getNodeForLocation','DOM.querySelectorAll','DOM.resolveNode','DOM.scrollIntoViewIfNeeded',
  'Input.dispatchKeyEvent','Input.dispatchMouseEvent','Input.insertText','Page.getFrameTree',
  'Runtime.callFunctionOn','Runtime.evaluate','Runtime.releaseObject',
]);
const namedKeys={
  ArrowLeft:['ArrowLeft',37],ArrowUp:['ArrowUp',38],ArrowRight:['ArrowRight',39],ArrowDown:['ArrowDown',40],
  Space:[' ',32],Enter:['Enter',13],Escape:['Escape',27],Tab:['Tab',9],Backspace:['Backspace',8],
  PageUp:['PageUp',33],PageDown:['PageDown',34],Home:['Home',36],End:['End',35],
};

function waitForText(key,text,milliseconds) {
  globalThis.__dayscomTextWaits ??= new Map();
  return new Promise(resolve=>{
    const finish=seen=>{
      observer.disconnect();
      window.removeEventListener('scroll',observe,true);
      clearTimeout(timer);
      globalThis.__dayscomTextWaits.delete(key);
      resolve(seen ? performance.timeOrigin+performance.now() : null);
    };
    const observe=()=>{
      if (!document.body?.innerText.includes(text)) return;
      const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
      const range=document.createRange();
      let checked=0;
      while (walker.nextNode() && ++checked<=10000) {
        const node=walker.currentNode,target=node.parentElement;
        const start=node.data.indexOf(text);
        if (start<0 || !target.checkVisibility({opacityProperty:true,visibilityProperty:true}) ||
            target.closest('[hidden],[inert],[aria-hidden="true"],script,style')) continue;
        range.setStart(node,start);
        range.setEnd(node,start+text.length);
        if ([...range.getClientRects()].some(r=>r.width>0 && r.height>0 &&
            r.right>0 && r.bottom>0 && r.left<innerWidth && r.top<innerHeight)) {
          finish(true);
          return;
        }
      }
    };
    const observer=new MutationObserver(observe);
    const timer=setTimeout(()=>finish(false),milliseconds);
    globalThis.__dayscomTextWaits.set(key,()=>finish(false));
    observer.observe(document,{subtree:true,childList:true,characterData:true,attributes:true});
    window.addEventListener('scroll',observe,true);
    observe();
  });
}

class BrowserFramework {
  constructor(control) {
    this.control=control;
  }

  async handle({driver, grant, run_id:runId, signal}) {
    const {command, expected}=driver;
    if (command==='close') {
      if (this.owner===runId) this.release();
      return {closed:true};
    }
    const guard=(page=expected)=>{
      if (signal.aborted) throw failure('CANCELLED','网页任务已停止。');
      const current=this.control.session.check(grant,{page,write:true});
      if (this.control.state!=='shared' && this.baselineInput!==undefined &&
          this.control.session.humanInput!==this.baselineInput) {
        this.release();
        throw failure('STALE_TARGET','你已接手网页，剩余操作已停止。');
      }
      return current;
    };
    const current=guard();
    const browser=this.control.browser;
    if (this.owner && this.owner!==runId) throw failure('BROWSER_TARGET_BUSY','已有网页任务在使用浏览器。');
    if (this.control.runId && this.control.runId!==runId) {
      throw failure('BROWSER_TARGET_BUSY','另一个会话正在使用浏览器。');
    }
    this.owner=runId;
    this.approved=grant;
    this.baselineInput ??= this.control.session.humanInput;
    this.control.activate(runId);
    const tab=browser.tabs.get(current.id);
    if (command==='page') {
      const page=tab?.url ? await this.control.readyPage(grant,signal) : this.control.publicPage();
      guard();
      return {page};
    }
    if (command==='workspace') {
      const {action,target,value}=driver;
      if (!['chrome_list','chrome_new','chrome_switch','chrome_address','chrome_close',
        'chrome_refresh','chrome_back','chrome_forward'].includes(action)) {
        throw failure('INVALID_ARGUMENT','未知标签操作。');
      }
      if (action!=='chrome_list') this.detach();
      const data=await browser.chrome({action,target,value},()=>!!guard());
      return {...data,page:this.control.publicPage()};
    }
    if (!tab?.url || !expected) throw failure('STALE_TARGET','请先打开并观察活动标签。');
    const wc=tab.view.webContents;
    const inputGuard=()=>{
      guard();
      if (expected.input_sequence!==this.control.session.humanInput) {
        throw failure('STALE_TARGET','网页已收到真人输入，请重新观察。');
      }
    };
    if (command==='wait_text') {
      const cancel=new AbortController();
      this.waitCancel=cancel;
      const waiting=AbortSignal.any([signal,cancel.signal]);
      try {
        const observed=await Promise.race([
          evaluate(wc,waitForText,runId,driver.text,driver.milliseconds),
          delay(driver.milliseconds,null,{signal:waiting}),
        ]);
        guard();
        return {status:observed===null?'timeout':'ready',event_at_ms:observed};
      } catch (error) {
        guard();
        throw error;
      } finally {
        cancel.abort();
        if (this.waitCancel===cancel) this.waitCancel=null;
        if (!wc.isDestroyed()) void evaluate(wc,key=>globalThis.__dayscomTextWaits?.get(key)?.(),runId).catch(()=>{});
      }
    }
    const link=this.connection(wc);
    if (command==='cdp' && commands.has(driver.method)) {
      guard();
      const params=driver.params ?? {};
      if (driver.method.startsWith('Input.')) {
        await this.input(link,driver.method,params,inputGuard);
        return {payload:{}};
      }
      let payload;
      try { payload=await link.sendCommand(driver.method,params); }
      catch {
        guard();
        throw failure('BROWSER_DRIVER_ERROR','Chrome 未返回该网页目标。请重新观察。');
      }
      guard();
      if (driver.method.startsWith('Accessibility.')) {
        if (Buffer.byteLength(JSON.stringify(payload))>720*1024) {
          throw failure('RESOURCE_LIMIT','网页结构过大，请先读取当前界面或局部截图。');
        }
      }
      if (Buffer.byteLength(JSON.stringify(payload))>850*1024) {
        throw failure('RESOURCE_LIMIT','网页返回内容过大。');
      }
      return {payload};
    }
    if (command==='key') {
      const key=driver.key;
      const printable=/^[a-z0-9]$/i.test(key);
      const known=Object.hasOwn(namedKeys,key) ? namedKeys[key] : null;
      if (!printable && !known) throw failure('INVALID_ARGUMENT','请使用字母、数字、方向键或普通网页控制键。');
      const [name,number]=known ?? [key,key.toUpperCase().charCodeAt(0)];
      const code=printable ? (/^[a-z]$/i.test(key)?'Key'+key.toUpperCase():'Digit'+key) : key;
      const params={key:name,code,windowsVirtualKeyCode:number};
      const inputAt=performance.timeOrigin+performance.now();
      try {
        await this.input(link,'Input.dispatchKeyEvent',{...params,type:printable?'keyDown':'rawKeyDown',
          ...(printable?{text:key}:{} )},inputGuard);
        if (driver.hold_ms) await delay(driver.hold_ms,undefined,{signal});
        await this.input(link,'Input.dispatchKeyEvent',{...params,type:'keyUp'},inputGuard);
      } finally {
        this.releaseInput(link);
      }
      return {sent:true,page:this.control.publicPage(),input_at_ms:inputAt};
    }
    if (command==='scroll') {
      if (!['up','down'].includes(driver.pixels) && !(Number.isInteger(driver.pixels) &&
          Math.abs(driver.pixels)>=1 && Math.abs(driver.pixels)<=1800)) {
        throw failure('INVALID_ARGUMENT','滚动请用 up、down 或正负 1–1800 像素。');
      }
      const {x,y,pixels}=await evaluate(wc,scrollDocument,'wheel',driver.pixels);
      await this.input(link,'Input.dispatchMouseEvent',{x,y,type:'mouseWheel',deltaX:0,deltaY:pixels},inputGuard);
      await delay(100);
      inputGuard();
      const motion=await evaluate(wc,scrollDocument,'measure').catch(()=>null);
      if (!motion) throw failure('RESULT_UNKNOWN','已发出滚动，请先观察当前页面。');
      return {...motion,page:this.control.publicPage()};
    }
    throw failure('INVALID_ARGUMENT','未知网页驱动指令。');
  }

  connection(contents) {
    if (this.contents===contents && contents.debugger.isAttached()) return contents.debugger;
    this.detach();
    const link=contents.debugger;
    if (link.isAttached()) throw failure('BROWSER_TARGET_BUSY','当前网页已有输入任务。');
    try { link.attach('1.3'); }
    catch { throw failure('BROWSER_TARGET_BUSY','无法连接当前活动网页。'); }
    this.contents=contents;
    return link;
  }

  async input(link,method,params,guard) {
    guard();
    const session=this.control.session;
    session.dispatching=true;
    try {
      if (method==='Input.dispatchKeyEvent') {
        if (['rawKeyDown','keyDown'].includes(params.type)) {
          const {key,code,windowsVirtualKeyCode}=params;
          this.keyUp={type:'keyUp',key,code,windowsVirtualKeyCode};
        }
      }
      if (method==='Input.dispatchMouseEvent') {
        if (params.type==='mousePressed') this.mouseUp={...params,type:'mouseReleased',buttons:0};
      }
      try { await link.sendCommand(method,params); }
      catch {
        throw failure('RESULT_UNKNOWN','已尝试派发输入，未获 Chrome 确认，请先查看网页。');
      }
      if (method==='Input.dispatchKeyEvent' && params.type==='keyUp') this.keyUp=null;
      if (method==='Input.dispatchMouseEvent' && params.type==='mouseReleased') this.mouseUp=null;
    } finally {
      session.dispatching=false;
    }
  }

  releaseInput(link) {
    const key=this.keyUp,mouse=this.mouseUp;
    this.keyUp=this.mouseUp=null;
    if (key) void link.sendCommand('Input.dispatchKeyEvent',key).catch(()=>{});
    if (mouse) void link.sendCommand('Input.dispatchMouseEvent',mouse).catch(()=>{});
    return Boolean(key || mouse);
  }

  detach() {
    if (!this.contents) return;
    const wc=this.contents;
    this.contents=null;
    if (wc.isDestroyed() || !wc.debugger.isAttached()) return;
    const link=wc.debugger;
    if (this.releaseInput(link)) {
      // A release goes to the original target before detaching; do not reactivate the OS window.
      void link.sendCommand('Runtime.releaseObjectGroup',{objectGroup:'dayscom-task'}).catch(()=>{}).finally(()=>{
        if (!wc.isDestroyed() && this.contents!==wc && link.isAttached()) link.detach();
      });
    } else link.detach();
  }

  release() {
    this.owner=null;
    this.approved=null;
    this.baselineInput=undefined;
    this.waitCancel?.abort();
    this.detach();
  }

  reconcile() {
    if (!this.approved) return;
    try { this.control.session.check(this.approved,{write:true}); }
    catch { this.release(); }
  }
}

module.exports={BrowserFramework};
