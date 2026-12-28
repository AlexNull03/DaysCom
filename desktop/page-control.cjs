const { randomUUID }=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {pageTitle,interact,canvasHit,childCanvasHit,evaluate,scrollDocument}=require('./page-document.cjs');
const {BrowserSession,failure}=require('./browser-session.cjs');
const {captureViewport,clickTarget}=require('./browser-target.cjs');
const {BrowserFramework}=require('./browser-framework.cjs');

class PageControl {
  constructor(browser) {
    this.browser = browser;
    this.state = 'idle';
    this.shareScope = 'none';
    this.generation = 0;
    this.chromeGeneration = 0;
    this.runId = null;
    this.task = null;
    this.session = new BrowserSession(this);
    this.framework = new BrowserFramework(this);
    this.lastRead = null;
  }

  change(command, scope) {
    const active = ['running','shared'].includes(this.state);
    if (command === 'share_scope' && this.state === 'idle' && ['none','viewport','page'].includes(scope)) {
      if (this.shareScope === scope) return;
      this.shareScope = scope;
    }
    else if (command === 'stop') { this.state = 'idle'; this.runId = null; }
    else if (command === 'disable') { this.state = 'idle'; this.runId = null; }
    else if (command === 'start' && this.state === 'idle') this.state = 'running';
    else if (command === 'pause' && active) {this.beforePause=this.state;this.state='paused';this.session.invalidate();}
    else if (command === 'resume' && this.state === 'paused') this.state = this.beforePause || 'running';
    else if (command === 'shared' && active) { this.state='shared'; }
    else throw new Error('当前状态无法执行该操作。');
    if (['share_scope','start','stop','disable'].includes(command)) {
      this.invalidatePage();
      this.chromeGeneration++;
    }
    if (['pause','stop','disable'].includes(command)) this.framework.release();
    if (command === 'resume') { this.task?.resolve(); this.task = null; }
    if (command === 'stop' || command==='disable') { this.task?.reject(new Error('浏览器授权已撤销。')); this.task = null; }
  }

  finish(runId) {
    this.session.finish(runId);
    if (this.framework.owner===runId) this.framework.release();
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
    this.session.invalidate();
  }

  publicPage() {
    const tab=this.browser.tabs.get(this.browser.id);
    const wc=tab?.view.webContents;
    return {tab_id:tab?.id ?? null, sequence:this.generation, document_id:tab?.documentId ?? null,
      input_sequence:this.session.humanInput,
      title:wc && !tab.error ? pageTitle(wc.getTitle()) : '',
      origin:tab?.url ? new URL(tab.url).origin : null,
      loading:!!(wc && !tab.ready && wc.isLoadingMainFrame()), blank:!tab?.url, failed:!!tab?.error};
  }

  validate(approved, expected) {
    const current=this.session.check(approved,{page:expected,interaction:!!expected});
    if (expected && !current.read) throw failure('PERMISSION_DENIED','当前页面不可读取。');
    if (expected?.input_sequence!==undefined && expected.input_sequence!==this.session.humanInput) {
      throw failure('STALE_TARGET','网页已收到真人输入，请重新观察。','human_input');
    }
    return current;
  }

  async observationCurrent(runId, approved, expected) {
    const id=expected?.observation_id;
    const observation=this.session.turns.get(runId)?.observation;
    if (!id || observation?.id!==id || observation.humanInput!==this.session.humanInput) return false;
    this.session.check(approved,{page:expected});
    const wc=this.browser.tabs.get(this.browser.id).view.webContents;
    const unchanged=await evaluate(wc,interact,{action:'observation_current',observeId:id});
    this.session.check(approved,{page:expected});
    return unchanged===true && observation===this.session.turns.get(runId)?.observation &&
      observation.humanInput===this.session.humanInput;
  }

  grant() {
    const tab = this.browser.tabs.get(this.browser.id);
    if (this.state === 'paused' || (this.shareScope === 'none' && this.state === 'idle')) return null;
    const chrome = ['running','shared'].includes(this.state);
    return { id: tab?.id, generation: this.generation, origin: tab?.url ? new URL(tab.url).origin : null,
      read: Boolean(tab?.url && !tab.error && (this.shareScope !== 'none' || chrome)),
      write: Boolean(tab?.url && !tab.error && chrome),
      chrome, share_scope:chrome?'task':this.shareScope, chromeGeneration: this.chromeGeneration, interaction:this.browser.interaction };
  }

  async run(request) {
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
    const {args,grant,run_id:runId,signal}=request;
    const command=args.action;
    if (signal?.aborted) throw failure('CANCELLED','操作已停止。');
    const pageAction=!command.startsWith('chrome_');
    const writes=!['observe','chrome_list'].includes(command);
    const current=this.session.check(grant,{write:writes});
    if (command==='open_observe') {
      this.activate(runId);
      const tabId=current.id;
      await this.browser.chrome({...args,action:'chrome_address'},
        ()=>!signal?.aborted && !!this.session.check(grant,{write:true}));
      try {
        return await this.run({...request,requiredTab:tabId,args:{action:'observe',target:'',value:''}});
      } catch (error) {
        if (signal?.aborted || error.code==='CANCELLED') throw error;
        throw failure('NAVIGATION_UNCONFIRMED','已发出导航，未能确认同一标签的页面内容。');
      }
    }
    if (!pageAction) {
      if (!grant.chrome || !current.chrome) throw failure('PERMISSION_DENIED','Browser Use 未启用。');
      this.activate(runId);
      return this.browser.chrome(args,()=>!signal?.aborted && !!this.session.check(grant,{write:true}));
    }
    if (!['observe','scroll','click','click_at','canvas_click','visual_click','input','select','game_key'].includes(command)) {
      throw failure('INVALID_ARGUMENT','未知网页操作。');
    }
    if (command==='observe' && !this.browser.tabs.get(this.browser.id)?.url && current.chrome) {
      return {...this.publicPage(),text:'',controls:[],player:null,playerStatus:'unavailable',
        observation_id:randomUUID(),captured_at:new Date().toISOString()};
    }
    const page=await this.readyPage(grant,signal);
    if (request.requiredTab && page.tab_id!==request.requiredTab) {
      throw failure('STALE_TARGET','打开网页后活动标签发生变化。');
    }
    const turn=this.session.turn(runId);
    this.activate(runId);
    const guard=()=>{
      if (signal?.aborted || this.runId!==runId) throw failure('CANCELLED','操作已停止。');
      return this.session.check(grant,{page,write:writes});
    };
    const wc=this.browser.tabs.get(this.browser.id).view.webContents;
    if (['canvas_click','visual_click'].includes(command)) return this.clickVisual(wc,page,request,turn,guard);
    if (command!=='observe') {
      turn.frame=null;
      if (command!=='scroll' && (turn.observation?.sequence!==page.sequence || turn.observation.humanInput!==this.session.humanInput)) throw failure('STALE_TARGET','请先观察活动页面。');
    }
    if (command==='scroll') {
      if (!['up','down'].includes(args.value) && !(/^[+-]?[0-9]{1,8}$/.test(args.value) &&
          Math.abs(Number(args.value))>=1 && Math.abs(Number(args.value))<=99999999)) {
        throw failure('INVALID_ARGUMENT','滚动请用 up、down 或正负 1–99999999 像素。');
      }
      guard();
      const motion=await evaluate(wc,scrollDocument,'direct',args.value);
      guard();
      return motion;
    }
    if (command==='game_key') {
      const active=await evaluate(wc,()=>Boolean(document.activeElement?.matches('canvas') &&
        !document.querySelector('input[type=password],input[autocomplete=one-time-code],input[autocomplete^=cc-]')));
      guard();
      if (!active || this.state!=='shared' || !this.foreground() || !['Up','Down','Left','Right','Space'].includes(args.value)) {
        throw failure('PERMISSION_DENIED','共同使用时，请在前台手动聚焦当前游戏画布。');
      }
      wc.sendInputEvent({type:'keyDown',keyCode:args.value});
      wc.sendInputEvent({type:'keyUp',keyCode:args.value});
      return {action:command,key:args.value,verified:false};
    }
    const observeId=command==='observe'?randomUUID():turn.observation.id;
    const humanInput=this.session.humanInput;
    const result=await evaluate(wc,interact,{...args,observeId,scope:current.share_scope});
    if (!result) throw failure('STALE_TARGET','网页已变化，未取得操作结果。');
    if (result.error) throw failure(result.code || 'STALE_TARGET',result.error);
    if (result.link) {
      guard();
      const activated=await evaluate(wc,interact,{...args,action:'activate_link',observeId});
      if (!activated || activated.error) throw failure('STALE_TARGET','链接已改变，未发送点击。');
      return activated;
    }
    if (result.point) {
      guard();
      await this.dispatchPoint(wc,result.point,guard,{turn,canvas:result.canvas,beforeSend:async()=>{
        const again=await evaluate(wc,interact,{...args,observeId});
        if (!again?.point || Math.abs(again.point.x-result.point.x)>1 ||
            Math.abs(again.point.y-result.point.y)>1) throw failure('STALE_TARGET','目标移动或被遮挡，请重新观察。');
      }});
      return {action:command,target:args.target,verified:false,hit:result.canvas?'canvas':'control'};
    }
    if (command==='observe') {
      guard();
      turn.observation={sequence:page.sequence,id:observeId,humanInput};
      turn.observedInput=humanInput;
      this.lastRead=new Date().toISOString();
      this.browser.publish();
      return {...this.publicPage(),...result,observation_id:observeId,captured_at:this.lastRead};
    }
    return result;
  }

  activate(runId) {
    if (this.runId===runId) return;
    this.runId=runId;
    this.startedAt=performance.now();
    this.browser.publish();
  }

  async readyPage(grant,signal) {
    const page=await this.session.wait(()=>{
      const current=this.session.check(grant);
      const tab=this.browser.tabs.get(current.id);
      if (tab?.error) throw failure('PAGE_LOAD_FAILED','网页加载失败，请检查标签页。');
      if (current.read && tab?.ready && tab.view.webContents.getURL()===tab.url) return this.publicPage();
    },60000,signal);
    if (!page) throw failure('PAGE_LOADING','活动标签尚未达到可观察状态，请检查是否仍在加载。');
    return page;
  }

  async waitForInput(grant,runId,seconds,signal) {
    const page=await this.readyPage(grant,signal);
    this.activate(runId);
    const turn=this.session.turn(runId);
    turn.frame=null;
    const start=Math.max(turn.observedInput ?? this.session.humanInput,turn.consumedInput ?? -1);
    const input=await this.session.wait(()=>{
      this.session.check(grant,{page});
      if (this.session.humanInput>start) return this.session.humanInput;
    },seconds*1000,signal);
    if (input===undefined) return {status:'timeout'};
    turn.consumedInput=input;
    this.session.check(grant,{page});
    return {status:'ready',event:'user_input',detail:'检测到真人网页输入。请重新观察当前局面。'};
  }

  async dispatchPoint(wc,point,guard,{beforeSend}={}) {
    if (beforeSend) await beforeSend();
    guard();
    if (this.session.dispatching) throw failure('BROWSER_TARGET_BUSY','已有网页输入正在执行。');
    this.session.dispatching=true;
    try {
      await clickTarget(wc,point,guard);
    } finally {
      this.session.dispatching=false;
    }
  }

  foreground() {
    return this.browser.window.isFocused() || this.browser.window.getChildWindows().some(w=>w.isFocused());
  }

  async clickVisual(wc,page,request,turn,guard) {
    const shot=turn.frame, args=request.args;
    const coords=/^(\d{1,5}),(\d{1,5})$/.exec(args.value.trim().replace(/\s*[,，]\s*/,','));
    if (!coords) throw Object.assign(new Error('请提供截图像素坐标 x,y。'),{code:'INVALID_ARGUMENT'});
    const [x,y]=coords.slice(1).map(Number);
    if (!shot?.approved || shot.id!==args.target || shot.wc!==wc || shot.sequence!==page.sequence ||
        shot.humanInput!==this.session.humanInput || shot.zoom!==wc.getZoomFactor() ||
        x>=shot.inputWidth || y>=shot.inputHeight) {
      throw failure('VISUAL_TARGET_STALE','截图标识无效或已使用，请重新 browser_view，使用新 vision.id。');
    }
    guard();
    const px=x*shot.viewport.width/shot.inputWidth,py=y*shot.viewport.height/shot.inputHeight;
    const probe=()=>wc.executeJavaScriptInIsolatedWorld(999,[{code:`
      scrollX===${shot.viewport.x} && scrollY===${shot.viewport.y} && innerWidth===${shot.viewport.width} &&
      innerHeight===${shot.viewport.height} ? (${canvasHit.toString()})(${px},${py}) : 'viewport_changed'
    `}]);
    const hit=await probe();
    if (hit==='viewport_changed') throw Object.assign(new Error('视口或滚动位置已改变，请重新截图。'),{code:'VISUAL_TARGET_STALE'});
    let control=false,link=false;
    const input=JSON.stringify({action:'hit',x:px,y:py,observeId:shot.id});
    const controlProbe=(params=input)=>wc.executeJavaScriptInIsolatedWorld(999,[{code:`
        scrollX===${shot.viewport.x} && scrollY===${shot.viewport.y} && innerWidth===${shot.viewport.width} &&
        innerHeight===${shot.viewport.height} && (${interact.toString()})(${params})
      `}]);
    if (!hit) {
      const match=await controlProbe();
      if (match==='blocked') throw Object.assign(new Error('该控件不允许截图点击，请手动操作。'),{code:'PERMISSION_DENIED'});
      if (match==='changed') throw Object.assign(new Error('截图后网页控件已改变。'),{code:'VISUAL_TARGET_STALE'});
      control=match==='control' || match==='link';
      link=match==='link';
    }
    let routed=hit===true || control;
    let verifiedFrame;
    if (hit && typeof hit==='object') {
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
    guard();
    if (!routed || turn.frame!==shot) {
      turn.frame=null;
      throw failure('VISUAL_TARGET_MISS','未命中可操作的链接、按钮或画布。请重新观察。');
    }
    if (link) {
      if (shot.humanInput!==this.session.humanInput) {
        throw failure('VISUAL_TARGET_STALE','用户已操作，请重新观察。');
      }
      turn.frame=null;
      const sent=await controlProbe(JSON.stringify({action:'activate_link_at',x:px,y:py,observeId:shot.id}));
      if (sent!=='dispatched') throw failure('VISUAL_TARGET_STALE','链接已变化，未发送点击。');
      return {action:args.action,x,y,hit:'control',verified:false,frame:'page'};
    }
    await this.dispatchPoint(wc,{x:px,y:py},guard,{turn,canvas:!control,beforeSend:async()=>{
      if (turn.frame!==shot || verifiedFrame && (verifiedFrame.detached || verifiedFrame.url!==hit.src)) {
        throw failure('VISUAL_TARGET_STALE','截图对应的页面或子框架已变化。');
      }
      const latest=await (control?controlProbe():probe());
      if (control ? latest!=='control' : JSON.stringify(latest)!==JSON.stringify(hit)) {
        throw failure('VISUAL_TARGET_STALE','点击前视口或目标已变化。');
      }
      if (verifiedFrame && !await verifiedFrame.executeJavaScript(
          `(${childCanvasHit.toString()})(${hit.x},${hit.y})`)) {
        throw failure('VISUAL_TARGET_STALE','子框架画布已经变化。');
      }
      if (shot.humanInput!==this.session.humanInput) throw failure('VISUAL_TARGET_STALE','用户已操作，请重新截图。');
      turn.frame=null;
    }});
    return {action:args.action,x,y,hit:control?'control':'canvas',verified:false,frame:verifiedFrame?'cross_origin':'page',
      detail:'点击已发送，vision.id 已消耗。核对新画面或控件后再决定下一步。'};
  }

  async capture(approved, format, visualRun, {provisional=false,signal}={}) {
    const current=this.session.check(approved);
    if (format==='pdf' && current.share_scope==='viewport') {
      throw failure('PERMISSION_DENIED','当前共享范围为可见界面，请使用截图。');
    }
    const turn=visualRun ? this.session.turn(visualRun) : null;
    if (turn) {
      turn.frame=null;
      this.activate(visualRun);
    }
    const page=await this.readyPage(approved,signal);
    if (turn) await this.session.quiet(approved,page,signal);
    const guard=()=>{
      if (signal?.aborted || turn && this.runId!==visualRun) throw failure('CANCELLED','截图已停止。');
      this.session.check(approved,{page});
    };
    const wc=this.browser.tabs.get(this.browser.id).view.webContents;
    // Only the first frame waits for the task controls to settle the displayed view.
    const settling=turn && this.browser.bounds ? 120-(performance.now()-this.startedAt) : 0;
    if (settling>0) await delay(settling,undefined,{signal});
    const locked=await evaluate(wc,()=>!!document.querySelector(
      'input[type=password],input[autocomplete=one-time-code],input[autocomplete^=cc-]'));
    guard();
    if (locked) throw failure('PERMISSION_DENIED','含凭据输入字段的页面无法提取。');
    const id=randomUUID();
    const viewport=turn && format==='png' && await evaluate(wc,interact,{action:'freeze',observeId:id,previousId:turn.lastAccepted});
    const zoom=wc.getZoomFactor(), humanInput=this.session.humanInput;
    const bytes=format==='png' ? (await captureViewport(wc,guard,signal)).toPNG() :
      await wc.printToPDF({printBackground:true});
    const sameViewport=!viewport || await evaluate(wc,({x,y,width,height})=>
      scrollX===x && scrollY===y && innerWidth===width && innerHeight===height,viewport);
    guard();
    if (!sameViewport || visualRun && humanInput!==this.session.humanInput) {
      throw failure('VISUAL_TARGET_STALE','截图期间视口或用户输入发生变化，请重新观察。',
        humanInput!==this.session.humanInput?'human_input':'viewport');
    }
    if (!bytes?.length || bytes.length>16*1024*1024) throw failure('RESOURCE_LIMIT','网页素材为空或过大。');
    let vision;
    if (viewport && format==='png' && ['running','shared'].includes(this.state)) {
      const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
      turn.frame={id,wc,sequence:page.sequence,viewport,width,height,inputWidth:width,inputHeight:height,zoom,
        approved:!provisional,humanInput:this.session.humanInput};
      vision={id,width,height};
    }
    this.lastRead=new Date().toISOString();
    this.browser.publish();
    return {bytes,vision,page:{...this.publicPage(),captured_at:this.lastRead,
      ...(viewport?.control_changes?{control_changes:viewport.control_changes}:{})}};
  }

  async acceptImage(runId, id, approved, page, sample) {
    this.validate(approved,page);
    const turn=this.session.turn(runId);
    const frame=turn.frame;
    const fresh=()=>frame && frame===turn.frame && frame.id===id && frame.humanInput===this.session.humanInput &&
      frame.zoom===frame.wc.getZoomFactor();
    if (!fresh()) {
      throw failure('VISUAL_TARGET_STALE','画面分析返回时截图已过期，请重新观察。','frame');
    }
    const sameViewport=await evaluate(frame.wc,({x,y,width,height})=>
      scrollX===x && scrollY===y && innerWidth===width && innerHeight===height,frame.viewport);
    this.validate(approved,page);
    if (!sameViewport || !fresh()) throw failure('VISUAL_TARGET_STALE','网页视口已变化，请重新观察。','viewport');
    if (sample) {
      if (!Number.isSafeInteger(sample.width) || !Number.isSafeInteger(sample.height) ||
          sample.width<1 || sample.height<1 || sample.width>frame.width || sample.height>frame.height) {
        throw failure('INVALID_ARGUMENT','图片取样尺寸超出当前截图。');
      }
      frame.inputWidth=sample.width;
      frame.inputHeight=sample.height;
    }
    frame.approved=true;
    turn.lastAccepted=id;
    turn.observedInput=frame.humanInput;
  }

  captureGrant(approved, runId) {
    const current=this.session.check(approved);
    if (current.generation!==approved.generation &&
        this.session.turn(runId).observation?.sequence!==current.generation) {
      throw failure('STALE_TARGET','页面已变化，请重新观察后再提取。');
    }
    return current;
  }
}
module.exports = { PageControl };
