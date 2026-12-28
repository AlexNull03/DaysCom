function pageTitle(title) {
  return /账号|手机号|邮箱|\d{7,}|[\w.+-]+@[\w.-]+\.[a-z]+/i.test(title) ? '' : title.slice(0,80);
}

// Runs in an isolated realm. Only the approved action and public element labels cross the boundary.
function interact(request) {
  const viewState = globalThis.__dayscomView;
  const viewport = () => [innerWidth, innerHeight, scrollX, scrollY, devicePixelRatio].join(',');
  if (request.action==='observation_current') {
    if (viewState?.token!==request.observeId) return false;
    if (viewState.observer.takeRecords().length) viewState.changed=true;
    return !viewState.changed && viewState.viewport===viewport();
  }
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
  const rendered = item => item.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    !item.closest('[hidden],[inert],[aria-hidden="true"]');
  const visible = item => {
    const rect = item.getBoundingClientRect();
    return rendered(item) && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 &&
      rect.top < innerHeight && rect.left < innerWidth;
  };
  // Keep references inside this isolated document. A replaced link is not the same target.
  if (request.action==='freeze') {
    const targets=new Map(), labels=new Map();
    for (const el of document.querySelectorAll('a[href],button,[role=button]')) {
      if (!visible(el) || !safeButton(el)) continue;
      targets.set(el,frozenTarget(el));
      // Compare only public labels occupying the same visible position. Do
      // not retain URLs, form values or hidden text in the change report.
      const box=el.getBoundingClientRect();
      const pos=[box.x+box.width/2,box.y+box.height/2].map(Math.round).join(',');
      const text=label(el);
      if (text && !/https?:|www\./i.test(text)) labels.set(pos,labels.has(pos)?null:text.slice(0,80));
    }
    const last=globalThis.__dayscomShot;
    const changes=[];
    if (last && last.id===request.previousId && last.viewport===viewport()) {
      for (const [pos,after] of labels) {
        const before=last.labels.get(pos);
        if (before && after && before!==after) changes.push({before,after});
      }
    }
    globalThis.__dayscomShot={id:request.observeId,targets,labels,viewport:viewport()};
    return {width:innerWidth,height:innerHeight,x:scrollX,y:scrollY,
      ...(changes.length?{control_changes:{total:changes.length,items:changes.slice(0,16)}}:{})};
  }
  if (request.action==='hit' || request.action==='activate_link_at') {
    const node=document.elementFromPoint(request.x,request.y);
    const el=node?.closest('a[href],button,[role=button]');
    if (!el) return false;
    const shot=globalThis.__dayscomShot;
    if (document.querySelector(privateField) || !safeButton(el) || !visible(el)) return 'blocked';
    if (shot?.id!==request.observeId || shot.targets.get(el)!==frozenTarget(el)) return 'changed';
    if (request.action==='activate_link_at') {
      if (!ordinaryLink(el)) return 'changed';
      el.click();
      return 'dispatched';
    }
    return ordinaryLink(el)?'link':'control';
  }
  if (request.action === 'observe') {
    const pageScope=request.scope==='page';
    const query=request.value?.trim().toLowerCase() || '';
    const pageCursor=pageScope && /^(\d{1,7}):(\d{1,9})$/.exec(request.target || '');
    const controlsCursor=/^controls:(\d{1,9})$/.exec(request.target || '');
    if (request.target && !pageCursor && !controlsCursor) {
      return {error:'请原样使用 next_cursor 或 next_controls，首次观察 target 留空。',code:'INVALID_ARGUMENT'};
    }
    const offset=Number(controlsCursor?.[1] || 0);
    const nodes=Array.from(document.querySelectorAll('a[href],button,select,input[type="search"],input[type="text"],textarea,[role="button"],canvas'))
      .filter(item=>visible(item) && !item.disabled && !sensitiveContext(item) &&
        !sensitive.test(label(item)) && !privateText.test(label(item)));
    // Number the full visible set before filtering. A search never silently renumbers targets.
    const names=new Map();
    const matches=[];
    nodes.forEach((item,index)=>{
      const name=label(item);
      names.set(name,(names.get(name)||0)+1);
      if (!query || name.toLowerCase().includes(query)) matches.push({item,index,name});
    });
    const selected=matches.slice(offset,offset+128);
    const controls=selected.map(({item,index,name})=>{
      const r=item.getBoundingClientRect();
      return {target:`${index+1}:${name}`,...(ordinaryLink(item) && !name?{hint:'无文字站内链接，按截图位置核对'}:{}),
        role:item.getAttribute('role') || item.tagName.toLowerCase(),
        x:Math.round((Math.max(0,r.left)+Math.min(innerWidth,r.right))/2),
        y:Math.round((Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2)};
    });
    const more=offset+controls.length<matches.length;
    viewState?.observer.disconnect();
    const observation = {
      nodes:new Map(controls.map(({target},i)=>{
        const {item,name}=selected[i];
        return [target,{node:item,name,signature:signature(item)}];
      })),names,
      token:request.observeId, viewport:viewport(), changed:false,
    };
    observation.observer = new MutationObserver(() => { observation.changed=true; });
    observation.observer.observe(document, {subtree:true, childList:true, characterData:true, attributes:true});
    globalThis.__dayscomView=observation;
    const start=Number(pageCursor?.[1] ?? 1), startOffset=Number(pageCursor?.[2] ?? 0);
    const budget=controlsCursor ? 0 : pageScope ? 12000 : query ? 1200 : 4000;
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    const onScreen=rect=>rect.width>0 && rect.height>0 && rect.right>0 && rect.bottom>0 &&
      rect.left<innerWidth && rect.top<innerHeight;
    const contained=rect=>rect.left>=0 && rect.top>=0 && rect.right<=innerWidth && rect.bottom<=innerHeight;
    let probes=0;
    function visibleText(node,first,last) {
      if (first>=last || ++probes>800) return '';
      range.setStart(node,first);
      range.setEnd(node,last);
      const rects=[...range.getClientRects()];
      if (!rects.some(onScreen)) return '';
      if (rects.every(contained) || last-first===1) return node.data.slice(first,last);
      const middle=(first+last)>>1;
      return visibleText(node,first,middle)+visibleText(node,middle,last);
    }
    let text='', examined=0, nextCursor=null, textLimited=false;
    while (budget && walker.nextNode() && ++examined<=100000) {
      if (examined<start) continue;
      const node=walker.currentNode, el=node.parentElement;
      if (!el || !node.data.trim() || el.closest('script,style,form,input,textarea,select,[contenteditable]') ||
          !(pageScope ? rendered(el) : visible(el))) continue;
      const part=(pageScope ? node.data : visibleText(node,0,node.length)).trim();
      if (!part || privateText.test(part) || query && !part.toLowerCase().includes(query)) continue;
      const offset=examined===start ? startOffset : 0;
      const room=budget-text.length-(text?1:0);
      if (room>0) text+=(text?'\n':'')+part.slice(offset,offset+room);
      if (room<=0 || part.length-offset>room) {
        textLimited=true;
        if (pageScope) nextCursor=`${examined}:${offset+Math.max(0,room)}`;
        break;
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
    const headings=[...document.querySelectorAll('h1,h2,h3,[role=heading]')]
      .filter(visible).map(item=>item.textContent.trim().slice(0,120)).filter(title=>title && !privateText.test(title)).slice(0,5);
    const surfaces=[...document.querySelectorAll('canvas,iframe')].filter(visible).slice(0,6).map(el=>{
      const rect=el.getBoundingClientRect();
      return {kind:el.localName,x:Math.round(rect.x),y:Math.round(rect.y),
        width:Math.round(rect.width),height:Math.round(rect.height)};
    });
    const maxScrollY=Math.max(0,(document.scrollingElement || document.documentElement).scrollHeight-innerHeight);
    return { title: privateText.test(document.title)?'':document.title.slice(0,160), text, controls, player, headings,surfaces,
      scope:pageScope?'page':'viewport',next_cursor:nextCursor,scan_limited:examined>100000 || probes>800,
      text_limited:textLimited,controls_total:matches.length,controls_limited:more,
      ...(query?{controls_filtered:true}:{}),
      next_controls:more?`controls:${offset+controls.length}`:null,
      playerStatus:player?'available':ambiguous?'ambiguous':'unavailable',
      viewport:{width:innerWidth,height:innerHeight,scrollX,scrollY,maxScrollY,
        at_top:scrollY<=0,at_bottom:scrollY>=maxScrollY-1} };
  }
  const observation=globalThis.__dayscomView;
  // A toolbar resize need not invalidate a live element. The current bounds,
  // identity and hit point are checked again immediately before input.
  if (!observation || observation.token!==request.observeId) {
    return {error:'页面或观察标识已变化，请重新 observe。',code:'STALE_TARGET'};
  }
  let entry=observation.nodes.get(request.target);
  if (!entry) {
    if (!request.target || /^\d+$/.test(request.target)) {
      return {error:'请复制控件的完整 target，不能只填序号。',code:'TARGET_FORMAT'};
    }
    if (observation.names.get(request.target)>1) {
      return {error:'多个控件同名，请使用完整 target。',code:'TARGET_AMBIGUOUS'};
    }
    entry=[...observation.nodes.values()].find(row=>row.name===request.target);
    if (!entry) return {error:'本次观察没有该目标，请按名称筛选或继续读取控件。',code:'TARGET_NOT_FOUND'};
  }
  const element=entry?.node;
  if (!element?.isConnected || entry.signature!==signature(element) || !visible(element) || element.disabled ||
      (label(element)!==entry.name) ||
      (!label(element) && !ordinaryLink(element) && !(request.action==='click_at' && element.matches('canvas')))) return { error: '目标已变化，请重新查看页面。' };
  // Never invoke forms or actions on pages with visible credential fields.
  if ([...document.querySelectorAll(privateField)].some(visible) ||
      sensitive.test([element.id, element.getAttribute('name'), element.getAttribute('autocomplete'), element.getAttribute('href')].join(' '))) {
    return { error: '请由用户在网页内手动完成登录及敏感操作。' };
  }
  if (['click','click_at','activate_link'].includes(request.action)) {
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
      return {point:{x,y},canvas:element.matches('canvas')};
    }
    const box=element.getBoundingClientRect();
    const x=(Math.max(0,box.left)+Math.min(innerWidth,box.right))/2;
    const y=(Math.max(0,box.top)+Math.min(innerHeight,box.bottom))/2;
    if (!element.contains(document.elementFromPoint(x,y))) {
      return {error:'目标被遮挡或已移动，请重新观察。',code:'TARGET_OBSCURED'};
    }
    if (request.action==='activate_link') {
      if (!ordinaryLink(element)) return {error:'链接已经变化。'};
      element.click();
      return {action:'click',target:request.target,verified:false};
    }
    if (ordinaryLink(element)) return {link:true};
    return {point:{x,y},canvas:element.matches('canvas')};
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

// Keep the measured scrolling elements in the isolated world across a trusted wheel event.
function scrollDocument(mode,value) {
  if (mode!=='measure') {
    const x=innerWidth/2,y=innerHeight/2,root=document.scrollingElement || document.documentElement;
    const targets=[];
    for (let el=document.elementFromPoint(x,y);el && el!==root;el=el.parentElement) {
      if (el.scrollHeight>el.clientHeight && /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY)) {
        targets.push(el);
      }
    }
    targets.push(root);
    const distance=Math.max(1,Math.round(targets[0].clientHeight*.75));
    const pixels=value==='up'?-distance:value==='down'?distance:Number(value);
    globalThis.__dayscomScroll={pixels,targets:targets.map(el=>({el,top:el.scrollTop}))};
    if (mode==='wheel') return {x,y,pixels};
    const target=targets.find(el=>pixels<0?el.scrollTop>0:el.scrollTop+el.clientHeight<el.scrollHeight-1);
    target?.scrollBy({top:pixels,behavior:'instant'});
  }
  const saved=globalThis.__dayscomScroll;
  delete globalThis.__dayscomScroll;
  if (!saved) return null;
  const item=saved.targets.find(({el,top})=>el.scrollTop!==top) || saved.targets[0];
  const before=Math.round(item.top),after=Math.round(item.el.scrollTop);
  const max=Math.max(0,item.el.scrollHeight-item.el.clientHeight);
  const boundary=saved.pixels<0 ? after<=0 : after>=max-1;
  return {sent:true,scrolled:after!==before,before,after,delta:after-before,at_top:after<=0,at_bottom:after>=max-1,
    direction:saved.pixels<0?'up':'down',scope:item.el===document.scrollingElement?'page':'container',
    detail:after!==before?'已测得滚动位移。请核对新的可见内容。':
      (boundary?'已到滚动边界。':'未测到滚动位移。')+'请换用当前控件或查看画面，不要重复同向滚动。'};
}

function evaluate(wc, fn, ...args) {
  const serialized=args.map(value=>JSON.stringify(value)).join(',');
  return wc.executeJavaScriptInIsolatedWorld(999,[{code:`(${fn.toString()})(${serialized})`}]);
}

module.exports={pageTitle,interact,canvasHit,childCanvasHit,evaluate,scrollDocument};
