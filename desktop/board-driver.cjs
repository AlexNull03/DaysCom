const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {nativeImage}=require('electron');
const {evaluate,canvasHit}=require('./page-document.cjs');
const {failure}=require('./browser-session.cjs');
const {readGrid}=require('./board-grid.cjs');
const {captureViewport}=require('./browser-target.cjs');

function boardRect() {
  const gameLabel = /五子棋|gomoku|five[ -]in[ -]a[ -]row/i;
  if (location.hostname==='gomoku.plyyard.com' && !/^[/](?:zh[/])?board(?:[/]|$)/.test(location.pathname)) return null;
  if (document.querySelector('input[type=password],input[autocomplete=one-time-code],input[autocomplete^=cc-]')) return null;
  const found=new Map();
  for (const node of document.querySelectorAll('canvas')) {
    if (![document.title,node.getAttribute('aria-label'),node.title].some(value=>gameLabel.test(value||''))) continue;
    const box=node.getBoundingClientRect();
    if (box.width<180 || Math.abs(box.width-box.height)>3 ||
        box.left<0 || box.top<0 || box.right>innerWidth+1 || box.bottom>innerHeight+1 ||
        node.closest('form,a,button,[contenteditable]') || !node.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
    const rect={x:box.x,y:box.y,w:box.width,width:innerWidth,height:innerHeight};
    found.set(JSON.stringify(rect),rect);
  }
  return found.size===1 ? [...found.values()][0] : null;
}

function samePosition(a,b) {
  return a && b && ['black','white'].every(side=>a[side].join()===b[side].join());
}

async function scan(wc,guard,signal) {
  for (let attempt=0;attempt<3;attempt++) {
    guard();
    const rect=await evaluate(wc,boardRect);
    if (!rect) return null;
    const png=(await captureViewport(wc,guard,signal)).toPNG();
    if (png?.length>=24 && png.length<=16*1024*1024) {
      const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
      if (width*height>18000000) throw failure('RESOURCE_LIMIT','当前网页尺寸超出棋盘识别范围。');
      const scaleX=width/rect.width,scaleY=height/rect.height;
      const bitmap=nativeImage.createFromBuffer(png).toBitmap();
      const grid=readGrid(bitmap,width,height,{left:Math.round(rect.x*scaleX),top:Math.round(rect.y*scaleY),
        size:Math.round(rect.w*scaleX)});
      if (grid && JSON.stringify(rect)===JSON.stringify(await evaluate(wc,boardRect))) {
        guard();
        return {...grid,scaleX,scaleY,rect};
      }
    }
    if (attempt<2) await delay(160,undefined,{signal});
  }
  return null;
}

function snapshot(grid,turn,page,input) {
  const id=randomUUID();
  turn.board={id,grid,sequence:page.sequence,input,until:Date.now()+45000};
  turn.observedInput=input;
  return {...page,board_id:id,black:grid.black,white:grid.white,next:grid.next,captured_at:new Date().toISOString()};
}

async function boardAction(control,request,turn,page,wc,guard) {
  const {args,signal}=request;
  const read=()=>scan(wc,guard,signal);
  if (args.action==='board_read') {
    turn.board=null;
    const input=control.session.humanInput;
    const grid=await read();
    if (control.session.humanInput!==input) throw failure('BOARD_CHANGED','读取期间用户操作了棋盘。');
    if (!grid) return {...page,available:false};
    control.lastRead=new Date().toISOString();
    control.browser.publish();
    return {...snapshot(grid,turn,page,input),available:true};
  }
  const previous=turn.board;
  turn.board=null;
  if (!previous || args.target!==previous.id || previous.sequence!==page.sequence || previous.until<Date.now()) {
    throw failure('BOARD_CHANGED','棋盘位置已变化，需要重新读取。');
  }
  const cell=args.value.toUpperCase();
  const old=previous.grid;
  if (!/^[A-O](?:[1-9]|1[0-5])$/.test(cell) || old.black.includes(cell) || old.white.includes(cell)) {
    throw failure('INVALID_ARGUMENT','只能选择当前棋盘的空交叉点。');
  }
  const input=previous.input;
  const before=await read();
  if (control.session.humanInput!==input || !samePosition(old,before)) {
    throw failure('BOARD_CHANGED','当前棋子发生变化，尚未发送落点。');
  }
  const point=before.points[cell];
  const x=point.x/before.scaleX,y=point.y/before.scaleY;
  await control.dispatchPoint(wc,{x,y},guard,{turn,canvas:true,beforeSend:async()=>{
    const latest=await evaluate(wc,boardRect);
    if (JSON.stringify(latest)!==JSON.stringify(before.rect) ||
        await evaluate(wc,canvasHit,x,y)!==true || control.session.humanInput!==input) {
      throw failure('BOARD_CHANGED','棋盘被遮挡或用户已操作。');
    }
  }});
  const side=before.next, opponent=side==='black'?'white':'black';
  for (const ms of [180,320,500]) {
    await delay(ms,undefined,{signal});
    const after=await read();
    if (!after || samePosition(before,after)) continue;
    if (after[side].includes(cell) && after[side].length===before[side].length+1 &&
        before[side].every(v=>after[side].includes(v)) &&
        after[opponent].join()===before[opponent].join()) {
      return {...snapshot(after,turn,page,input),action:args.action,cell,side,verified:true};
    }
    throw failure('RESULT_UNKNOWN','棋盘变化与预期落点不同，已停止输入。');
  }
  throw failure('MOVE_UNCONFIRMED','已发出点击，复查未发现目标格新增棋子，已暂停接力。');
}
module.exports={boardAction};
