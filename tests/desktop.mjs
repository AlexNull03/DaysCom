import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const python = process.env.DAYSCOM_PYTHON || path.join(root, '.dayscom-venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const execute = promisify(execFile);
const env = { ...process.env, PYTHONUTF8: '1', DAYSCOM_PYTHON: python, PYTHONPATH: path.join(root, 'service') };
const home = await mkdtemp(path.join(os.tmpdir(), 'dayscom-desktop-'));
const evidence = path.join(root, 'test-results', 'desktop');
const sandbox = path.join(home, 'sample-workspace');
const video = path.join(home, '时码样本.mp4');
const frame = path.join(home, 'frame.png');
const clip = path.join(home, 'clip.mp4');
const ffmpeg = path.join(root, 'ffmpeg', 'bin', 'ffmpeg.exe');
const ffprobe = path.join(root, 'ffmpeg', 'bin', 'ffprobe.exe');
await mkdir(sandbox);
await mkdir(evidence, { recursive: true });
await writeFile(path.join(sandbox, 'sample.txt'), '回归数据', 'utf8');

const recorded = [];
let releaseDelayedNavigation;
const gameHTML=`<canvas width="600" height="400" style="position:fixed;left:15%;top:28%;width:70%;height:65%"></canvas>
      <output aria-label="棋局">未落子</output><script>
      const board=document.querySelector('canvas'),ctx=board.getContext('2d');
      ctx.fillStyle='#e4bf83';ctx.fillRect(0,0,600,400);
      for(let i=20;i<600;i+=40){ctx.beginPath();ctx.moveTo(i,0);ctx.lineTo(i,400);ctx.stroke();}
      for(let i=20;i<400;i+=40){ctx.beginPath();ctx.moveTo(0,i);ctx.lineTo(600,i);ctx.stroke();}
      let n=0;
      board.addEventListener('mousedown',e=>{if(e.isTrusted){n++;ctx.fillStyle='black';ctx.fillRect(290,190,20,20);document.querySelector('output').textContent='已落子 '+n;}});
      </script>`;
const iframeGame=createServer((_req,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<title>外来源棋盘</title>'+gameHTML);
});
await new Promise(resolve=>iframeGame.listen(0,'127.0.0.1',resolve));
const gameURL=`http://127.0.0.1:${iframeGame.address().port}/board`;
const mock = createServer(async (req, res) => {
  if (req.url==='/relay') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(`<title>五子棋双人测试</title><canvas width="450" height="450" aria-label="五子棋棋盘"
       style="position:fixed;left:15px;top:4px;width:min(450px,96vh);height:min(450px,96vh)"></canvas><output>0</output>
       <script>
       const c=document.querySelector('canvas'),ctx=c.getContext('2d');
       ctx.fillStyle='#e2b77b';ctx.fillRect(0,0,450,450);
       ctx.strokeStyle='#594c32';ctx.lineWidth=1.5;
       for(let i=0;i<15;i++) {
         const p=22+i*29;
         ctx.beginPath();ctx.moveTo(22,p);ctx.lineTo(428,p);ctx.moveTo(p,22);ctx.lineTo(p,428);ctx.stroke();
       }
       const moves=[];
       c.addEventListener('click',e=>{
         if(!e.isTrusted) return;
         const r=c.getBoundingClientRect();
         const x=Math.round(((e.clientX-r.left)*450/r.width-22)/29);
         const y=Math.round(((e.clientY-r.top)*450/r.height-22)/29);
         if(x<0||y<0||x>=15||y>=15||moves.includes(x+','+y))return;
         ctx.fillStyle=moves.length%2?'#f8f8f8':'#292929';
         ctx.beginPath();ctx.arc(22+x*29,22+y*29,12,0,Math.PI*2);ctx.fill();
         moves.push(x+','+y);document.querySelector('output').textContent=moves.length;
       });
       </script>`);
    return;
  }
  if (req.url==='/fixture.mp4') {
    res.setHeader('Content-Type','video/mp4');
    res.end(await readFile(video));return;
  }
  if (req.url==='/switch-a' || req.url==='/switch-b') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    const media = req.url==='/switch-b' ? '<video controls muted autoplay loop src="/fixture.mp4" style="width:520px;height:300px"></video>' : '';
    const background=req.url==='/switch-b'?'#456688':'#bb4411';
    res.end('<title>同名页面</title><body style="background:'+background+'">'+media+'</body>');return;
  }
  if (req.url==='/portal') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(`<title>本机游戏详情</title><p>账号 123456789</p><a href="/frame-game"><img alt="按此进入游戏" width="80" height="50"></a>
      <button style="position:fixed;left:65%;top:40%;width:20%;height:20%">支付</button>
      <a class="btn" href="/frame-game" target="_self" style="position:fixed;inset:40%;background:orange"></a>`);
    return;
  }
  if (req.url==='/frame-game') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(`<title>跨域棋盘宿主</title><iframe name="dayscom-test-board" src="${gameURL}" style="position:fixed;inset:4%;width:91%;height:91%;border:0"></iframe>`);
    return;
  }
  if (req.url === '/example') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<title>本机试验页面</title><input aria-label="示例表单"><p>真实 Chromium 页面</p><button onclick="this.textContent='已展开详情'">展开详情</button>
      <canvas width="600" height="400" style="position:fixed;left:15%;top:28%;width:70%;height:65%"></canvas>
      <output aria-label="棋局">未落子</output>
      <button onclick="this.textContent='已恢复一次';this.dataset.clicks=String(Number(this.dataset.clicks||0)+1)">恢复按钮</button><script>
      const board=document.querySelector('canvas'), ctx=board.getContext('2d');
      ctx.fillStyle='#e4bf83';ctx.fillRect(0,0,600,400);
      for(let i=20;i<600;i+=40){ctx.beginPath();ctx.moveTo(i,0);ctx.lineTo(i,400);ctx.stroke();}
      for(let i=20;i<400;i+=40){ctx.beginPath();ctx.moveTo(0,i);ctx.lineTo(600,i);ctx.stroke();}
      let n=0;
      board.addEventListener('mousedown',e=>{if(e.isTrusted){n++;ctx.fillStyle='black';ctx.fillRect(290,190,20,20);document.querySelector('output').textContent='已落子 '+n;}});
      </script>`);
    return;
  }
  if (req.url === '/v1/models') {
    if (req.headers.authorization !== 'Bearer dayscom-test-fixture') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'fixture authorization failed' } }));
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ object: 'list', data: ['dayscom-test-model', 'alternate-fixture', 'third-fixture'].map(id =>
      ({ object: 'model', id, created: 0, owned_by: 'fixture' })) }));
    return;
  }
  if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer dayscom-test-fixture') {
    res.writeHead(404);
    res.end('{}');
    return;
  }
  const chunks = [];
  for await (const part of req) chunks.push(part);
  const payload = JSON.parse(Buffer.concat(chunks));
  recorded.push(payload);
  const prompt = payload.messages.findLast(item => item.role === 'user')?.content || '';
  if (Array.isArray(prompt)) {
    assert.equal(payload.model, 'third-fixture');
    const photo=prompt.find(part=>part.type==='image_url');
    const media = prompt.find(part => part.type === 'video_url');
    const forceEmpty=prompt.some(part=>part.type==='text' && part.text.includes('合成空回包'));
    assert.ok(photo?.image_url?.url.startsWith('data:image/png;base64,') || media?.video_url?.url.startsWith('data:video/mp4;base64,'));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'media-fixture', object: 'chat.completion', created: 1700000000,
      model: payload.model, choices: [{index:0, finish_reason:'stop',message:{role:'assistant',content:forceEmpty?'':photo?'棋盘在截图中央。':'已分析测试视频。'}}] }));
    return;
  }
  if (!payload.stream && prompt.includes('读当前页测试素材')) {
    const reply=payload.messages.findLast(m=>m.role==='tool');
    const message=reply ? {role:'assistant',content:JSON.parse(reply.content).ok?'已提取第 2 页':'不可读取'} :
      {role:'assistant',content:null,tool_calls:[{id:'reader-pdf',type:'function',function:{
        name:'scene_capture',arguments:JSON.stringify({source:'reader',format:'pdf',start:2,end:2,question:''}),
      }}]};
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({id:'delegate-fixture',object:'chat.completion',created:1700000000,model:payload.model,
      choices:[{index:0,finish_reason:reply?'stop':'tool_calls',message}]}));
    return;
  }
  if (prompt.includes('模拟限流')) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'fixture rate limit', type: 'fixture' } }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const event = (delta, finish_reason = null, usage) => res.write('data: ' + JSON.stringify({
    id: 'fixture-chat-1', object: 'chat.completion.chunk', created: 1700000000, model: 'dayscom-test-model',
    choices: usage ? [] : [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}),
  }) + '\n\n');
  const end = () => {
    event({}, null, { total_tokens: 22, prompt_tokens: 17, completion_tokens: 5 });
    res.end('data: [DONE]\n\n');
  };
  event({ role: 'assistant' });
  if (prompt==='创建联调日程' || prompt==='创建联调日记') {
    const kind=prompt.endsWith('日记')?'diary':'calendar';
    const finish=payload.messages.findLast(m=>m.role==='tool');
    if (!finish){
      const today=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      const data=kind==='diary'?{day:today,body:'AI 联调日记正文'}:
        {start:today+'T11:00',end:today+'T12:00',title:'AI 联调日程',zone:Intl.DateTimeFormat().resolvedOptions().timeZone};
      event({tool_calls:[{index:0,id:'planner-write',type:'function',function:{name:'planner_change',
        arguments:JSON.stringify({kind,payload:JSON.stringify(data)})}}]});
      event({},'tool_calls');end();return;
    }
    const reply=JSON.parse(finish.content);
    event({content:reply.ok?'场景写入成功。':'场景写入失败 · '+reply.error?.code});
    event({},'stop');end();return;
  }
  if (['轮流等待测试','取消等待测试','等视频位置测试','等翻页测试'].includes(prompt)) {
    const eventKind={'轮流等待测试':'browser_input','取消等待测试':'browser_input','等视频位置测试':'video_position','等翻页测试':'reader_page'}[prompt];
    const call=payload.messages.findLast(m=>m.role==='tool');
    if (!call) {
      event({tool_calls:[{index:0,id:'wait-event',type:'function',function:{name:'scene_wait',
        arguments:JSON.stringify({kind:eventKind,value:eventKind==='video_position'?4200:0,seconds:10})}}]});
      event({},'tool_calls');end();return;
    }
    const outcome=JSON.parse(call.content);
    event({content:outcome.data?.status==='ready'?'本机等待条件已到达 · '+prompt:'等待失败 '+JSON.stringify(outcome.error || outcome.data)});
    event({},'stop');end();return;
  }
  if (prompt==='测试浮窗宽表格') {
    const columns=Array.from({length:40},(_,i)=>'列 '+(i+1));
    const line=cells=>'| '+cells.join(' | ')+' |';
    event({content:[line(columns),line(columns.map(()=>'---')),line(columns.map(()=>'示例'))].join('\n')});
    event({},'stop');end();return;
  }
  if (prompt==='遮盖副本测试') {
    const calls=payload.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
    if (calls.length<2) {
      const name=calls.length?'image_mask':'scene_capture';
      const args=calls.length?{image_id:calls[0].data.image_id,rectangles:'[[0,0,48,48]]'}:
        {source:'browser',format:'png',start:-1,end:-1,question:''};
      event({tool_calls:[{index:0,id:'mask-'+calls.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
      event({},'tool_calls');end();return;
    }
    event({content:calls[1].ok?'遮盖副本已保存。':'遮盖失败 '+JSON.stringify(calls[1].error)});
    event({},'stop');end();return;
  }
  if (prompt==='帮我打开延迟测试') {
    const call=payload.messages.findLast(m=>m.role==='tool');
    if (call) {
      const result=JSON.parse(call.content);
      assert.equal(result.error?.code,'STALE_TARGET');
      event({content:'延迟操作已撤销。'});event({},'stop');end();return;
    }
    await new Promise(resolve=>{releaseDelayedNavigation=resolve;res.once('close',resolve);});
    releaseDelayedNavigation=null;
    if (res.destroyed) return;
    event({tool_calls:[{index:0,id:'delayed-navigation',type:'function',function:{name:'browser_action',
      arguments:JSON.stringify({action:'chrome_address',target:'',value:new URL('/portal',base).href})}}]});
    event({},'tool_calls');end();return;
  }
  if (prompt==='帮我打开测试网站') {
    const calls=payload.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
    if (!calls.length) {
      assert.equal(payload.tool_choice?.function?.name,'browser_action');
      event({tool_calls:[{index:0,id:'open-site',type:'function',function:{name:'browser_action',
        arguments:JSON.stringify({action:'open_observe',target:'',value:new URL('/switch-a',base).href})}}]});
      event({},'tool_calls');end();return;
    }
    assert.equal(calls.length,1);
    assert.equal(calls[0].data?.title,'同名页面');
    assert.ok(calls[0].data?.observation_id);
    event({content:'已打开测试网站。接下来想点开什么？'});event({},'stop');end();return;
  }
  if (prompt==='询问滚动') {
    const calls=payload.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
    if (calls.length<2) {
      const args={action:calls.length?'scroll':'observe',value:calls.length?'down':'',target:''};
      event({tool_calls:[{index:0,id:'scroll-'+calls.length,type:'function',function:{name:'browser_action',
        arguments:JSON.stringify(args)}}]});
      event({},'tool_calls');end();return;
    }
    event({content:calls[1].data?.scrolled?'滚动指令已发送。':calls[1].error?.code});event({},'stop');end();return;
  }
  if (prompt==='请点击入口试试') {
    assert.equal(payload.tool_choice?.function?.name,'browser_action');
    event({content:'点进去了！看清了虚构界面。'});event({},'stop');end();return;
  }
  if (prompt==='当前屏幕情况怎么样？') {
    event({content:'我刚调用了 Browser Use 工具。我看到棋盘显示有六颗棋子。'});event({},'stop');end();return;
  }
  if (prompt==='请点击恢复按钮') {
    const calls=payload.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
    const recover=payload.messages.some(m=>m.role==='system' && m.content.includes('恢复原因 INVALID_ARGUMENT'));
    assert.ok(!payload.messages.some(m=>m.role==='assistant' && m.content?.includes('没有浏览器工具调用记录')));
    const send=(action,target='',value='')=>{
      event({tool_calls:[{index:0,id:'recover-'+recover+'-'+calls.length,type:'function',function:{
        name:'browser_action',arguments:JSON.stringify({action,target,value})}}]});
      event({},'tool_calls');end();
    };
    if (!calls.length) return send('observe');
    const last=calls.at(-1);
    const full=calls.findLast(item=>item.data?.controls);
    const target=full?.data.controls.find(item=>item.target.endsWith(':恢复按钮'))?.target;
    if (!recover) {
      if (last.error) {
        assert.equal(last.error.code,'INVALID_ARGUMENT');
        assert.equal(last.error.retryable,true);
        event({content:'已经点开了。'});event({},'stop');end();return;
      }
      if (last.data.reused) {
        assert.equal(last.data.observation_id,full.data.observation_id);
        assert.equal(last.data.controls,undefined);
        return send('click_at',target,'wrong-coordinates');
      }
      // The first visible tool status may resize the viewport, requiring a new observation.
      assert.ok(calls.length<4,'A stable viewport should reuse a duplicate observation');
      return send('observe');
    }
    if (calls.length===1) return send('click',target);
    if (calls.length===2) return send('observe');
    assert.ok(calls[2].data.controls.some(item=>item.target.endsWith(':已恢复一次')));
    assert.notEqual(calls[2].data.observation_id,calls[0].data.observation_id);
    event({content:'恢复按钮已按下。'});event({},'stop');end();return;
  }
  if (prompt==='校验页面边界') {
    const calls=payload.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
    const v=calls.at(-1)?.data?.vision;
    if (calls.length===4) {
      assert.equal(calls[1].error.code,'PERMISSION_DENIED');
      assert.equal(calls[3].error.code,'VISUAL_TARGET_MISS');
      event({content:'结束'});event({},'stop');end();return;
    }
    const name=v?'browser_action':'scene_capture';
    const args=v?{action:'visual_click',target:v.id,value:`${Math.floor(v.width*(calls.length===1 ? .75 : .25))},${Math.floor(v.height*.5)}`}:
      {source:'browser',format:'png',start:-1,end:-1,question:'测试可见边界'};
    event({tool_calls:[{index:0,id:'limit-'+calls.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
    event({},'tool_calls');end();return;
  }
  if (prompt==='详情入口联调') {
    const calls=payload.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
    const vision=calls[1]?.data?.vision;
    const steps=[{action:'observe',target:'',value:''},
      {source:'browser',format:'png',start:-1,end:-1,question:'定位开始按钮'},
      {action:'visual_click',target:vision?.id,value:`${Math.floor(vision?.width/2)},${Math.floor(vision?.height/2)}`},
      {action:'observe',target:'',value:''}];
    if (calls.length<steps.length && calls.every(x=>x.ok)) {
      const name=calls.length===1?'scene_capture':'browser_action';
      event({tool_calls:[{index:0,id:'portal-'+calls.length,type:'function',function:{
        name,arguments:JSON.stringify(steps[calls.length])}}]});event({},'tool_calls');end();return;
    }
    const entry=calls[0].data;
    const ok=entry?.controls.some(c=>c.target.endsWith(':按此进入游戏')) &&
      entry.controls.some(c=>c.hint) && !entry.text.includes('123456789') &&
      calls[2]?.data?.hit==='control' && calls[3]?.data?.title==='跨域棋盘宿主';
    event({content:ok?'已复核入口跳转。':'入口测试失败'});event({},'stop');end();return;
  }
  if (prompt==='截图落子测试' || prompt==='跨域截图落子测试') {
    const calls=payload.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
    const capture=calls[0],vision=capture?.data?.vision;
    const frameArgs={source:'browser',format:'png',start:-1,end:-1,question:'棋盘落点位置在哪里？'};
    if (calls.length>=3 && calls.length<=7) {
      assert.equal(calls[2].error?.code,'VISUAL_TARGET_STALE');
      assert.equal(calls[1].data.frame,prompt.startsWith('跨域')?'cross_origin':'page');
      if (calls.length>=5) assert.equal(calls[4].error?.code,'USER_TURN_REQUIRED');
      if (calls.length>=6) assert.equal(calls[5].error?.code,'EMPTY_RESPONSE');
      if (calls.length===7) assert.equal(calls[6].error?.code,'VISUAL_TARGET_STALE');
      const fresh=calls[3]?.data?.vision;
      const name=[3,5].includes(calls.length)?'scene_capture':'browser_action';
      const args=calls.length===3?frameArgs:calls.length===5?{...frameArgs,question:'合成空回包'}:[4,6].includes(calls.length)?
        {action:'visual_click',target:fresh.id,value:`${Math.floor(fresh.width/2)},${Math.floor(fresh.height/2)}`}:
        {action:'observe',target:'',value:''};
      event({tool_calls:[{index:0,id:'canvas-verify-'+calls.length,type:'function',function:{name,
        arguments:JSON.stringify(args)}}]});
      event({},'tool_calls');end();return;
    }
    if (!calls.length || (calls.length<3 && vision && (calls[1]?.ok ?? true))) {
      const name=calls.length?'browser_action':'scene_capture';
      const args=vision?{action:'canvas_click',target:vision.id,value:`${Math.floor(vision.width/2)},${Math.floor(vision.height/2)}`}:
        {source:'browser',format:'png',start:-1,end:-1,question:'棋盘落点位置在哪里？'};
      event({tool_calls:[{index:0,id:'canvas-'+calls.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
      event({},'tool_calls');end();return;
    }
    event({content:calls[1]?.ok && calls[2]?.error?.code==='VISUAL_TARGET_STALE'?
      (calls[1].data.frame==='cross_origin'?'跨域画布点击成功，重复落点已阻止。':'画布点击成功，重复落点已阻止。'):
      '画布测试失败 · '+JSON.stringify(calls.find(x=>!x.ok)?.error)});
    event({},'stop');end();return;
  }
  if (prompt.includes('总结刚刚授权共享的场景')) {
    if (!payload.messages.some(m=>m.role==='tool')) {
      assert.equal(payload.tool_choice.function.name,'document_companion');
      event({tool_calls:[{index:0,id:'reader-delegate',type:'function',function:{
        name:'document_companion',arguments:JSON.stringify({input:'读当前页测试素材'}),
      }}]}); event({},'tool_calls'); end(); return;
    }
    event({content:payload.messages.findLast(m=>m.role==='tool').content.includes('已提取第 2 页')?
      '共享总结已完成。':'共享总结没有素材。'});
    event({},'stop'); end(); return;
  }
  if (prompt.includes('读当前页测试素材')) {
    const reply=payload.messages.findLast(m=>m.role==='tool');
    if (!reply) {
      event({tool_calls:[{index:0,id:'reader-pdf',type:'function',function:{
        name:'scene_capture',arguments:JSON.stringify({source:'reader',format:'pdf',start:2,end:2,question:''}),
      }}]}); event({},'tool_calls'); end(); return;
    }
    event({content:JSON.parse(reply.content).ok?'已提取第 2 页':'不可读取'});
    event({},'stop'); end(); return;
  }
  if (prompt.includes('申请写入') && !payload.messages.some(m => m.role === 'tool')) {
    event({ tool_calls: [{
      index: 0, id: 'testcall', type: 'function',
      function: { name: 'workspace_write', arguments: JSON.stringify({ path: 'example.txt', text: '写入成功', overwrite: false }) },
    }] });
    event({}, 'tool_calls');
    end();
    return;
  }
  if (prompt.includes('读取页面测试')) {
    const data = payload.messages.findLast(m => m.role === 'tool');
    if (!data) {
      event({ tool_calls: [{ index: 0, id: 'observe-page', type: 'function', function: { name: 'browser_action', arguments: JSON.stringify({action:'observe',target:'',value:''}) } }] });
      event({}, 'tool_calls'); end(); return;
    }
    const answer = JSON.parse(data.content);
    setTimeout(() => {
      event({ content: answer.ok && answer.data.text.includes('真实 Chromium 页面') ? '真实 Chromium 页面' : answer.error?.code || '网页正文未找到' });
      event({}, 'stop'); end();
    }, 1800);
    return;
  }
  if (prompt.includes('操作页面测试')) {
    const actions = payload.messages.filter(m => m.role === 'tool');
    if (actions.length < 3) {
      const state = actions.length && JSON.parse(actions[0].content);
      const button=state?.data?.controls.find(item=>item.target.endsWith(':展开详情'));
      const action = actions.length!==1 ? {action:'observe',target:'',value:''} :
        {action:'click_at',target:button.target,value:`${button.x},${button.y}`};
      event({ tool_calls: [{ index:0, id:'action-'+actions.length, type:'function',
        function:{name:'browser_action', arguments:JSON.stringify(action)} }] });
      event({},'tool_calls'); end(); return;
    }
    event({ content:JSON.parse(actions[1].content).ok ? '网页普通操作完成。' : '网页操作被阻止。' });
    event({},'stop'); end(); return;
  }
  if (prompt.includes('浏览器标签操作')) {
    const chain=payload.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
    const actions=['chrome_list','chrome_new','chrome_address','chrome_move','chrome_switch'];
    const phase=chain.length;
    if (phase<actions.length && chain.every(r=>r.ok)) {
      const target=phase===3 ? chain[1].data.current : phase===4 ? chain[0].data.current : '';
      const value=phase===2 ? new URL('/example',base).href : phase===3 ? '1' : '';
      event({tool_calls:[{index:0,id:'chrome-'+phase,type:'function',function:{
        name:'browser_action',arguments:JSON.stringify({action:actions[phase],target,value}),
      }}]});
      event({},'tool_calls'); end(); return;
    }
    event({content:chain.every(r=>r.ok)?'浏览器标签操作完成。':chain.find(r=>!r.ok).error.code});
    event({},'stop'); end(); return;
  }
  if (prompt.includes('浏览器截图素材')) {
    const finished=payload.messages.findLast(m=>m.role==='tool');
    if (!finished) {
      event({tool_calls:[{index:0,id:'surface-capture',type:'function',function:{
        name:'scene_capture',arguments:JSON.stringify({source:'browser',format:'png',start:-1,end:-1,question:''}),
      }}]});
      event({},'tool_calls'); end(); return;
    }
    const reply=JSON.parse(finished.content);
    event({content:reply.ok?'已保留网页证据。':reply.error.code});
    event({},'stop'); end(); return;
  }
  if (prompt.includes('播放位置')) {
    const data = payload.messages.findLast(m => m.role === 'tool');
    if (!data) {
      event({ tool_calls: [{
        index: 0, id: 'playback-position', type: 'function', function: { name: 'video_position', arguments: '{}' },
      }] });
      event({}, 'tool_calls');
      end();
      return;
    }
    const answer = JSON.parse(data.content);
    event({ content: answer.ok ? `播放位置 ${answer.data.time_ms} 毫秒` : '没有视频位置授权。' });
    event({}, 'stop');
    end();
    return;
  }
  if (prompt.includes('分析视频片段')) {
    const data = payload.messages.findLast(m => m.role === 'tool');
    if (!data) {
      event({ tool_calls: [{
        index: 0, id: 'native-clip', type: 'function',
        function: { name: 'video_analyze', arguments: JSON.stringify({start_ms:1000,end_ms:3000,question:'说明画面'}) },
      }] });
      event({}, 'tool_calls'); end(); return;
    }
    const answer = JSON.parse(data.content);
    event({content:answer.ok ? answer.data.text : answer.error.code});
    event({}, 'stop'); end(); return;
  }
  if (prompt.includes('正在生成')) {
    event({ content: '这段将保留' });
    const deadline = setTimeout(() => { event({}, 'stop'); end(); }, 7000);
    res.on('close', () => clearTimeout(deadline));
    return;
  }
  event({ content: prompt === '快捷模型请求' ? '已通过快捷模型回复。'
    : prompt.includes('申请写入') ? '已处理工具返回。' : '已收到。这是桌面联调。' });
  setTimeout(() => { event({}, 'stop'); end(); }, 60);
});

await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${mock.address().port}/v1`;
let app;
let page;
let failed=false;
let problems = [];
const get = (name, exact = true) => page.getByRole('button', { name, exact }).first();
async function show(text) {
  await page.getByText(text, { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 });
}
async function start() {
  const packaged = process.env.DAYSCOM_TEST_EXE;
  const runtimeEnv = { ...env, DAYSCOM_DATA_DIR: home };
  if (packaged) { delete runtimeEnv.PYTHONPATH; delete runtimeEnv.DAYSCOM_PYTHON; }
  app = await electron.launch({ args: packaged ? [] : [root], cwd: packaged ? path.dirname(packaged) : root,
    ...(packaged ? { executablePath: packaged } : {}),env:runtimeEnv });
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => problems.push(error.message));
}
async function signIn() {
  await get('选择本机用户').click();
  await get('桌面验收', false).click();
}
async function typeSend(text) {
  const input = page.getByRole('textbox', { name: '给 DaysCom 写消息' });
  await input.fill(text);
  await get('发送消息').waitFor();
  await page.waitForFunction(() => !document.querySelector('button[aria-label="发送消息"]')?.disabled);
  await input.press('Enter');
}

try {
  await execute(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=600:sample_rate=48000', '-t', '9', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', video], { env });
  await execute(python, [path.join(root, 'tests', 'seed_desktop.py'), 'create', home, base, sandbox], { env });
  await start();
  await show('欢迎来到 DaysCom');
  await signIn();
  await get('设置').click();
  await get('获取列表').click();
  await show('服务返回 3 个模型。原有选择已保留。');
  await get('重命名供应商').click();
  await page.getByLabel('供应商名称').fill('本机联调服务');
  await get('保存供应商').click();
  await get('本机联调服务', false).waitFor();
  for (const [code, name] of [['dayscom-test-model', '对话默认'], ['alternate-fixture', '快速模型'], ['third-fixture', '备用模型']]) {
    await page.getByLabel('选择已有模型').selectOption({ label: `${code} · ${code === 'dayscom-test-model' ? '手工' : 'API'}` });
    await page.getByLabel('模型展示名').fill(name);
    await page.getByLabel('加入对话快捷候选').check();
    await get('保存模型').click();
    await page.waitForFunction(value => document.querySelector('select').ownerDocument.body.textContent.includes(value), '模型已保存。');
  }
  await get('添加供应商').click();
  await page.getByLabel('供应商名称').fill('待删供应商');
  await page.getByLabel('服务地址', { exact: true }).fill('https://example.com/v1');
  await get('保存供应商').click();
  await get('删除供应商').waitFor();
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
  await get('删除供应商').click();
  await get('待删供应商', false).waitFor();
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  await get('删除供应商').click();
  await show('供应商已删除。');
  await get('模型与用途').click();
  await page.getByLabel('视频理解默认模型').selectOption({ label: '备用模型 · 本机联调服务 · API · 待确认能力' });
  await show('已保存视频理解默认模型。');
  await page.getByLabel('图片理解默认模型').selectOption({ label: '备用模型 · 本机联调服务 · API · 待确认能力' });
  await show('已保存图片理解默认模型。');
  await get('高级').click();
  await page.getByLabel('浏览器工具轮数上限').fill('2000');
  await get('保存高级设置').click();
  await show('已保存浏览器轮数上限。');
  await get('关闭').click();
  await get('关闭侧栏').click();
  assert.equal(await page.locator('.sidebar').isVisible(), false);
  await get('展开左侧栏').click();
  const divider=page.getByRole('separator',{name:'调整左栏宽度'});
  if (await divider.isVisible()) {
    const initial=Number(await divider.getAttribute('aria-valuenow'));
    await divider.focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(Number(await divider.getAttribute('aria-valuenow')),initial+10);
    await page.keyboard.press('ArrowLeft');
  }
  await page.keyboard.press('Control+k');
  await page.getByRole('textbox', { name: '搜索关键词' }).fill('视频');
  await page.keyboard.press('Enter');
  await show('播放本地视频');
  await get('后退').click();
  await show('今天想聊点什么？');
  await get('前进').click();
  await show('播放本地视频');
  await get('上一级').click();
  await show('桌面验收的工作台');
  await get('刷新').click();
  await show('已刷新');
  await get('创建新会话').click();
  const input = page.getByRole('textbox', { name: '给 DaysCom 写消息' });
  await input.fill('输入法候选测试');
  await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true });
  assert.equal(await page.getByRole('article').count(), 0);
  await typeSend('你好，DaysCom');
  await show('已收到。这是桌面联调。');
  await get('模型 · 对话默认').click();
  await get('快速模型 本机联调服务').click();
  await get('模型 · 快速模型').waitFor();
  await typeSend('快捷模型请求');
  await show('已通过快捷模型回复。');
  assert.ok(recorded.some(entry => entry.model === 'alternate-fixture' && JSON.stringify(entry.messages).includes('快捷模型请求')));
  await get('模型 · 快速模型').click();
  await get('对话默认 本机联调服务').click();
  await get('模型 · 对话默认').waitFor();
  await typeSend('正在生成');
  await show('这段将保留');
  await get('停止回复').click();
  await show('已停止回复');
  await typeSend('模拟限流');
  await show('请求达到服务限制，请稍后重试或检查账户额度。');
  await page.screenshot({ path: path.join(evidence, 'rate-limit.png') });
  assert.ok(recorded.some(entry => entry.stream && entry.model === 'dayscom-test-model'));

  await get('禁止执行').click();
  await get('询问执行').click();
  await typeSend('申请写入一号');
  await show('保存文件');
  await get('拒绝').click();
  await show('已处理工具返回。');
  await assert.rejects(readFile(path.join(sandbox, 'example.txt'), 'utf8'), { code: 'ENOENT' });
  await typeSend('申请写入二号');
  await show('保存文件');
  await get('允许本次').click();
  await get('发送消息').waitFor();
  assert.equal(await readFile(path.join(sandbox, 'example.txt'), 'utf8'), '写入成功');

  await get('会话菜单 你好，DaysCom').click();
  await get('重命名').click();
  await page.getByRole('textbox', { name: '会话名称' }).fill('界面和工具联调');
  await get('保存名称').click();
  await show('界面和工具联调');
  await input.fill('保留的草稿');
  await get('桌面验收 切换用户', false).click();
  await page.getByRole('textbox', { name: '新用户名称' }).fill('隔离用户');
  await get('创建用户').click();
  await show('尚无会话');
  assert.equal(await page.getByRole('article').count(), 0);
  await get('隔离用户 切换用户', false).click();
  await get('桌面验收', false).click();
  await input.waitFor();
  assert.equal(await input.inputValue(), '保留的草稿');

  await app.evaluate(({ dialog }, [video, frame, clip]) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [video] });
    dialog.showSaveDialog = async (_window, options) => ({ canceled: false,
      filePath: options.filters[0].extensions[0] === 'png' ? frame : clip });
  }, [video, frame, clip]);
  await get('视频').click();
  await get('打开视频').click();
  await show('时码样本.mp4');
  await get('播放视频').click();
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0.2);
  await get('暂停视频').click();
  const progress = page.getByRole('slider', { name: '播放进度' });
  await progress.fill('3200');
  await page.waitForFunction(() => Math.abs(document.querySelector('video').currentTime - 3.2) < 0.08);
  await page.getByRole('combobox', { name: '播放倍速' }).selectOption('1.5');
  assert.equal(await page.locator('video').evaluate(node => node.playbackRate), 1.5);
  await get('静音').click();
  assert.equal(await page.locator('video').evaluate(node => node.muted), true);
  await get('恢复声音').click();
  await get('视频全屏').click();
  await get('退出全屏').click();
  await get('保存当前画面').click();
  await get('选择保存位置').click();
  await show('已保存 frame.png（00:03）');
  assert.deepEqual((await readFile(frame)).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const checksum = async (file, filters = []) => {
    const { stdout } = await execute(ffmpeg, ['-v', 'error', '-i', file, ...filters,
      '-an', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'md5', '-'], { env });
    return stdout.trim();
  };
  assert.equal(await checksum(frame), await checksum(video, ['-vf', 'select=eq(n\\,80)']));
  await get('导出片段').click();
  await page.getByRole('spinbutton', { name: '开始（秒）' }).fill('1.000');
  await page.getByRole('spinbutton', { name: '结束（秒）' }).fill('3.000');
  await get('选择保存位置').click();
  await show('已保存 clip.mp4（2.00 秒）');
  const duration = await execute(ffprobe, ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=nw=1:nk=1', clip], { env });
  assert.ok(Math.abs(Number(duration.stdout) - 2) < 0.1);
  await get('打开视频对话').click();
  await page.getByRole('dialog', { name: '选择视频会话' }).getByRole('button', { name: '界面和工具联调' }).click();
  await page.getByRole('checkbox', { name: '允许读取提问时的播放位置' }).click();
  await page.waitForFunction(() => document.querySelector('.inspector input:first-of-type')?.checked);
  assert.equal(await page.locator('.binding-label').innerText(), '视频');
  await page.getByRole('textbox', { name: '视频对话消息' }).fill('请给我播放位置');
  await get('发送视频消息').click();
  await show('播放位置 3200 毫秒');
  await page.getByRole('textbox',{name:'视频对话消息'}).fill('等视频位置测试');
  await get('发送视频消息').click();
  await page.getByText('等待场景变化',{exact:false}).last().waitFor();
  await page.locator('video').evaluate(v=>{v.currentTime=4.5;});
  await show('本机等待条件已到达 · 等视频位置测试');
  await page.locator('video').evaluate(v=>{v.currentTime=3.2;});
  const draggable=page.locator('.video-chat-grip');
  const initialChat=await page.locator('.video-chat').boundingBox();
  const grip=await draggable.boundingBox();
  await page.mouse.move(grip.x+15,grip.y+grip.height/2);
  await page.mouse.down();
  await page.mouse.move(grip.x-62,grip.y+grip.height/2,{steps:7});
  await page.mouse.up();
  assert.ok((await page.locator('.video-chat').boundingBox()).x<initialChat.x-40);
  const currentFloat=await page.locator('.video-chat').boundingBox();
  const mainBounds=await page.locator('.main-pane').boundingBox();
  const grip2=await draggable.boundingBox();
  await page.mouse.move(grip2.x+15,grip2.y+grip2.height/2);
  await page.mouse.down();
  await page.mouse.move(grip2.x+mainBounds.x-currentFloat.x-36,grip2.y+grip2.height/2,{steps:8});
  await page.mouse.up();
  assert.ok((await page.locator('.video-chat').boundingBox()).x<mainBounds.x-8);
  const videoFloat=page.getByRole('region',{name:'视频对话'});
  const dragEdge=async (edge,delta)=>{
    const handle=await videoFloat.locator('.edge-'+edge).boundingBox();
    const x=handle.x+(edge==='e'?2:6);
    const y=handle.y+handle.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+delta,y,{steps:6});
    await page.mouse.up();
  };
  const checkVideoControls=async ()=>{
    const clipped=await videoFloat.evaluate(node=>{
      const bounds=node.getBoundingClientRect();
      return [...node.querySelectorAll('header button,header select,form input,form button')].filter(element=>{
        const rect=element.getBoundingClientRect();
        return rect.left<bounds.left || rect.right>bounds.right || rect.bottom>bounds.bottom;
      }).map(element=>element.getAttribute('aria-label'));
    });
    assert.deepEqual(clipped,[]);
  };
  await dragEdge('e',-220);
  await page.waitForFunction(()=>document.querySelector('.video-chat').getBoundingClientRect().width===225);
  await checkVideoControls();
  await dragEdge('e',155);
  const eastEdge=(await videoFloat.boundingBox()).x+(await videoFloat.boundingBox()).width;
  await dragEdge('w',220);
  await page.waitForFunction(()=>document.querySelector('.video-chat').getBoundingClientRect().width===225);
  const narrowVideo=await videoFloat.boundingBox();
  assert.ok(Math.abs(narrowVideo.x+narrowVideo.width-eastEdge)<=2);
  await checkVideoControls();
  await get('最小化视频对话').click();
  await get('展开视频回复').click();
  await page.screenshot({ path: path.join(evidence, 'video-playback.png') });
  await get('回到主聊天').click();
  await typeSend('分析视频片段');
  await show('发送视频素材');
  await show('时码样本.mp4 · 1–3 秒');
  await get('允许本次').click();
  await show('已分析测试视频。');
  await get('视频').click();
  await get('打开视频对话').click();
  await page.getByRole('checkbox', { name: '允许读取提问时的播放位置' }).click();
  await page.waitForFunction(() => !document.querySelector('.inspector input:first-of-type')?.checked);
  await page.getByRole('textbox', { name: '视频对话消息' }).fill('再问一次播放位置');
  await get('发送视频消息').click();
  await show('没有视频位置授权。');
  await get('回到主聊天').click();
  assert.equal(await page.locator('.binding-label').innerText(), '视频');
  await get('视频').click();
  assert.ok(Math.abs(await page.locator('video').evaluate(node => node.currentTime) - 3.2) < 0.08);
  await get('关闭视频').click();
  await show('播放本地视频');
  assert.equal(await page.locator('.binding-label').count(), 0);

  const pdf = path.join(home, 'two-pages.pdf');
  const annotated = path.join(home, 'composite.pdf');
  const originalPdf = await readFile(pdf);
  await app.evaluate(({ dialog }, [pdf, annotated]) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [pdf] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: annotated });
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  }, [pdf, annotated]);
  await get('阅读').click();
  await page.waitForFunction(() => document.querySelector('.title-crumb strong')?.textContent === '阅读');
  await get('打开文档').click();
  await page.getByLabel('PDF 第 1 页', { exact: true }).waitFor();
  await get('下一页').click();
  await page.getByLabel('PDF 第 2 页', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('canvas[aria-label="PDF 第 2 页"]')?.height > 400);
  await get('手写').click();
  const pdfLayer = page.getByLabel('第 2 页批注图层');
  await pdfLayer.scrollIntoViewIfNeeded();
  await pdfLayer.hover({position:{x:70,y:130}});
  await page.mouse.down();
  await pdfLayer.hover({position:{x:161,y:158}});
  await page.mouse.up();
  await page.locator('svg polyline[data-mark]').waitFor();
  await get('撤回').click();
  assert.equal(await page.locator('svg polyline[data-mark]').count(), 0);
  await get('反撤回').click();
  await get('擦除笔画或文本').click();
  const stroke = page.locator('svg polyline[data-mark]');
  await stroke.dispatchEvent('pointerdown', { button: 0 });
  assert.equal(await stroke.count(), 0);
  await get('撤回').click();
  await get('放大 PDF').click();
  await show('115%');
  await get('文本批注').click();
  await pdfLayer.click({ position: { x: 60, y: 200 } });
  await page.getByRole('textbox', { name: '批注内容' }).fill('Export annotation');
  await page.getByRole('textbox', { name: '批注内容' }).press('Control+Enter');
  assert.equal(await page.locator('.annotation-handle').count(),8);
  await get('折叠批注工具').click();
  await show('当前模式 · 文本批注');
  assert.equal(await page.getByLabel('批注控件').count(),0);
  await get('展开批注工具').click();
  const resizeHandle=page.locator('.annotation-handle.handle-se');
  const handle=await resizeHandle.boundingBox();
  const oldBox=await page.locator('.annotation-border').getAttribute('width');
  await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
  await page.mouse.down();
  await page.mouse.move(handle.x+handle.width/2+25,handle.y+handle.height/2+14,{steps:5});
  await page.mouse.up();
  assert.ok(Number(await page.locator('.annotation-border').getAttribute('width'))>Number(oldBox));
  await show('Export annotation');
  await page.locator('.reader-tools input[type=file]').setInputFiles(frame);
  await get('放大对象').click();
  await get('缩小对象').click();
  await page.locator('.pdf-layer image').waitFor();
  await get('保存批注').click();
  await show('批注已保存。');
  await get('导出带批注的 PDF').click();
  await show('已导出 composite.pdf');
  await execute(python, [path.join(root, 'tests', 'seed_desktop.py'), 'read-pdf', home], { env });
  assert.deepEqual(await readFile(pdf), originalPdf);
  await page.screenshot({ path: path.join(evidence, 'reader.png') });
  await get('关闭文档').click();
  await get('阅读历史').click();
  await page.getByRole('dialog',{name:'阅读历史'}).getByRole('button',{name:/two-pages.pdf 第 2 页/}).click();
  await page.getByLabel('PDF 第 2 页',{exact:true}).waitFor();
  await show('Export annotation');
  await page.locator('.pdf-layer image').waitFor();
  await get('打开阅读对话').click();
  await page.getByRole('dialog', { name:'选择阅读会话' }).getByRole('button', {name:'界面和工具联调'}).click();
  assert.equal(await page.locator('.binding-label').innerText(),'阅读');
  await get('共享并总结').click();
  await show('提取本地素材');
  await get('允许本次').click();
  await show('共享总结已完成。');
  const pdfCapture = get('查看素材 · PDF · 第 2–2 页');
  await app.evaluate(({shell})=>{ shell.openPath=async path=>{global.openedEvidence=path;return '';}; });
  await pdfCapture.click();
  const evidencePdf=await app.evaluate(()=>global.openedEvidence);
  assert.equal((await readFile(evidencePdf)).subarray(0,5).toString(),'%PDF-');
  await page.getByRole('textbox',{name:'阅读对话消息'}).fill('等翻页测试');
  await get('发送阅读消息').click();
  await page.getByText('等待场景变化',{exact:false}).last().waitFor();
  await get('上一页').click();
  await show('本机等待条件已到达 · 等翻页测试');
  await get('关闭阅读对话').click();
  await get('关闭文档').click();
  await show('阅读文档与图片');
  assert.equal(await page.locator('.sidebar .binding-label').count(),0);
  await app.evaluate(({dialog},file) => { dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]}); },path.join(sandbox,'sample.txt'));
  await get('打开文档').click();
  await page.getByLabel('PDF 第 1 页',{exact:true}).waitFor();
  await get('关闭文档').click();
  await show('阅读文档与图片');
  await app.evaluate(({dialog},[file,out])=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});
    dialog.showSaveDialog=async()=>({canceled:false,filePath:out});
  },[path.join(home,'scan.png'),path.join(home,'ocr.pdf')]);
  await get('打开文档').click();
  await get('识别本页文字').click();
  await show('已生成本页文字层，导出 PDF 后可搜索和复制。');
  await get('导出带批注的 PDF').click();
  await show('已导出 ocr.pdf');
  await execute(python,[path.join(root,'tests','seed_desktop.py'),'read-ocr',home],{env});
  await get('关闭文档').click();
  await show('阅读文档与图片');

  await get('聊天').click();
  await input.fill('保留的草稿');

  await get('浏览器').click();
  const address = page.getByRole('textbox', { name: '网址或搜索词' });
  await address.fill(new URL('/example', base).href);
  await address.press('Enter');
  await show('本机试验页面');
  let web;
  for (let i = 0; i < 40 && !web; i++) {
    web = app.context().pages().find(p => p.url().endsWith('/example'));
    if (!web) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(web);
  assert.equal(await web.evaluate(() => typeof window.desktop), 'undefined');
  await web.getByLabel('示例表单').fill('浏览器输入');
  await get('打开网页对话').click();
  await page.getByRole('dialog', { name:'选择浏览器会话' }).getByRole('button', { name: '界面和工具联调' }).click();
  await page.getByLabel('AI 阅读界面').click();
  await app.evaluate(({dialog})=>{global.approvalTitles=[];dialog.showMessageBox=async(_owner,details)=>{
    global.approvalTitles.push(details.title || details.message);return {response:1};};});
  await page.getByLabel('Browser Use · 操作网页').click();
  assert.equal(await get('暂停 AI 使用').count(), 0);
  let popup = app.windows().find(candidate => candidate.url().endsWith('?floating=1')) ||
    await app.waitForEvent('window', { predicate: candidate => candidate !== page });
  await popup.waitForURL(/floating=1/);
  assert.ok(popup);
  const popupId = await app.evaluate(({BrowserWindow}) =>
    BrowserWindow.getAllWindows().find(child => child.webContents.getURL().includes('floating=1')).id);
  assert.equal(await app.evaluate(({BrowserWindow}, id) => {
    const w = BrowserWindow.fromId(id);
    w.setSize(540, 440);
    return w.isResizable() && w.getSize().join() === '540,440' && !!w.getParentWindow();
  }, popupId), true);
  assert.equal(await popup.evaluate(() => typeof window.desktop), 'undefined');
  await popup.getByRole('button',{name:'收成一行'}).click();
  await popup.getByRole('button',{name:'展开网页对话'}).waitFor();
  assert.equal(await popup.getByLabel('执行权限').count(),1);
  await popup.getByRole('button',{name:'展开网页对话'}).click();
  const popupDraft=popup.getByRole('textbox',{name:'网页对话消息'});
  const popupSendButton=popup.getByRole('button',{name:'发送网页消息'});
  await popupDraft.fill('测试浮窗宽表格');
  await popupSendButton.click();
  await popup.getByRole('table').waitFor();
  const resizePopup=async (width,height,zoom)=>{
    const [contentWidth,contentHeight]=await app.evaluate(({BrowserWindow},{id,width,height,zoom})=>{
      const window=BrowserWindow.fromId(id);
      window.webContents.setZoomFactor(zoom);
      window.setSize(width,height);
      return window.getContentSize();
    },{id:popupId,width,height,zoom});
    await popup.waitForFunction(([width,height,zoom])=>
      Math.abs(innerWidth-width/zoom)<=2 && Math.abs(innerHeight-height/zoom)<=2,[contentWidth,contentHeight,zoom]);
  };
  const checkPopupControls=async ()=>{
    const clipped=await popup.evaluate(()=>[...document.querySelectorAll('main header button,main select,main form textarea,main form button')]
      .filter(element=>{
        const rect=element.getBoundingClientRect();
        return rect.width<=1 || rect.left<0 || rect.right>innerWidth+1 || rect.bottom>innerHeight+1;
      }).map(element=>element.getAttribute('aria-label')));
    assert.deepEqual(clipped,[]);
  };
  await popupDraft.fill('缩放时保留的草稿');
  for (const zoom of [1,1.25,1.5,2]) {
    for (const width of [475,340]) {
      await resizePopup(width,265,zoom);
      await checkPopupControls();
      assert.equal(await popup.evaluate(()=>document.querySelector('.floating-chat').scrollWidth<=innerWidth+1),true);
      assert.equal(await popup.getByRole('table').evaluate(node=>node.scrollWidth>node.clientWidth),true);
    }
  }
  await popup.getByRole('button',{name:'收成一行'}).click();
  await popup.getByRole('button',{name:'展开网页对话'}).waitFor();
  await checkPopupControls();
  const compactHeight=await app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id).getSize()[1],popupId);
  await resizePopup(390,compactHeight,2);
  await checkPopupControls();
  await popup.getByRole('button',{name:'展开网页对话'}).click();
  await popup.getByRole('button',{name:'收成一行'}).waitFor();
  assert.equal(await app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id).getSize()[0],popupId),390);
  assert.equal(await popupDraft.inputValue(),'缩放时保留的草稿');
  await resizePopup(340,440,1);
  await popup.screenshot({path:path.join(evidence,'floating-narrow.png')});
  await resizePopup(540,440,1);
  await popupDraft.fill('读取页面测试');
  await popup.getByRole('button', { name: '发送网页消息' }).click();
  await show('Agent 正在使用浏览器');
  await get('暂停 AI 使用').click();
  await get('继续 AI 使用').click();
  await popup.getByText('真实 Chromium 页面', { exact:true }).waitFor();
  assert.equal(await page.getByText('发送可见网页文字和控件').count(), 0);
  await page.locator('.web-control').waitFor({state:'hidden'});
  const tool = popup.locator('details').filter({hasText:'浏览器操作'}).first();
  assert.equal(await tool.getAttribute('open'), null);
  await tool.locator('summary').click();
  await tool.getByText('执行状态 · 已完成').waitFor();
  await popup.screenshot({path:path.join(evidence,'browser-chat.png')});
  await popup.getByLabel('执行权限').selectOption('free');
  await popup.waitForFunction(()=>document.querySelector('.permission-select').value==='free');
  await popup.getByRole('textbox',{name:'网页对话消息'}).fill('请点击入口试试');
  await popup.getByRole('button',{name:'发送网页消息'}).click();
  await popup.getByText(/这轮没有可核实的点击记录/).waitFor();
  assert.equal(await popup.getByText(/虚构界面/).count(),0);
  const sendTestMessage=async message=>{
    await popup.getByRole('textbox',{name:'网页对话消息'}).fill(message);
    await popup.getByRole('button',{name:'发送网页消息'}).click();
  };
  await sendTestMessage('当前屏幕情况怎么样？');
  await popup.getByText(/这轮没有浏览器工具调用记录/).waitFor();
  assert.equal(await popup.getByText(/六颗棋子/).count(),0);
  await sendTestMessage('请点击恢复按钮');
  await popup.getByText('恢复按钮已按下。',{exact:true}).waitFor();
  assert.equal(await web.getByRole('button',{name:'已恢复一次'}).getAttribute('data-clicks'),'1');
  await popup.screenshot({path:path.join(evidence,'browser-recovery.png')});
  await popup.getByRole('textbox', { name:'网页对话消息' }).fill('操作页面测试');
  await popup.getByRole('button', { name:'发送网页消息' }).click();
  await web.getByRole('button',{name:'已展开详情'}).waitFor();
  await popup.getByText('网页普通操作完成。',{exact:true}).waitFor();
  await popup.getByRole('textbox',{name:'网页对话消息'}).fill('轮流等待测试');
  await popup.getByRole('button',{name:'发送网页消息'}).click();
  await popup.getByText(/等待你操作网页/).waitFor();
  const browserWaitRequests=()=>recorded.filter(entry=>entry.messages.findLast(m=>m.role==='user')?.content==='轮流等待测试').length;
  const requestsWhileWaiting=browserWaitRequests();
  await new Promise(resolve=>setTimeout(resolve,300));
  assert.equal(browserWaitRequests(),requestsWhileWaiting);
  await app.evaluate(async ({BrowserWindow,webContents})=>{
    const owner=BrowserWindow.getAllWindows().find(w=>!w.getParentWindow());
    owner.focus();
    const wc=webContents.getAllWebContents().find(c=>c.getURL().endsWith('/example'));
    wc.focus();
    for (const type of ['mouseDown','mouseUp']) wc.sendInputEvent({type,x:30,y:105,button:'left',clickCount:1});
  });
  await popup.getByText('本机等待条件已到达 · 轮流等待测试',{exact:true}).last().waitFor();
  await popup.getByRole('textbox',{name:'网页对话消息'}).fill('取消等待测试');
  await popup.getByRole('button',{name:'发送网页消息'}).click();
  await popup.getByText(/等待你操作网页/).waitFor();
  await popup.getByRole('button',{name:'停止网页对话回复'}).click();
  await popup.getByText(/等待你操作网页/).waitFor({state:'hidden'});
  assert.equal(recorded.filter(entry=>entry.messages.findLast(m=>m.role==='user')?.content==='取消等待测试').length,1);
  await popup.getByRole('textbox',{name:'网页对话消息'}).fill('遮盖副本测试');
  await popup.getByRole('button',{name:'发送网页消息'}).click();
  await popup.getByText('遮盖副本已保存。',{exact:true}).waitFor();
  await popup.getByRole('button',{name:'查看素材 · 已遮盖 · 本机图片'}).click();
  const maskedImage=popup.locator('.evidence-image img').last();
  await maskedImage.waitFor();
  const maskedData=await maskedImage.getAttribute('src');
  const black=await app.evaluate(({nativeImage},url)=>
    [...nativeImage.createFromDataURL(url).crop({x:5,y:5,width:1,height:1}).toBitmap()],maskedData);
  assert.deepEqual(black,[0,0,0,255]);
  assert.ok(!recorded.filter(entry=>entry.messages.at(-1)?.content==='遮盖副本测试')
    .some(entry=>JSON.stringify(entry.messages).includes('image_url')));
  await popup.getByRole('button',{name:'收起图片 · 已遮盖 · 本机图片'}).click();
  await popup.getByRole('textbox',{name:'网页对话消息'}).fill('截图落子测试');
  await popup.getByRole('button',{name:'发送网页消息'}).click();
  await popup.getByText(/先前已发送点击，但最后一次点击未完成/).first().waitFor();
  await web.getByText('已落子 1',{exact:true}).waitFor();
  const addressInput=page.getByRole('textbox',{name:'网址或搜索词'});
  await addressInput.fill(new URL('/portal',base).href);
  await addressInput.press('Enter');
  await show('本机游戏详情');
  await popup.getByRole('textbox',{name:'网页对话消息'}).fill('校验页面边界');
  await popup.getByRole('button',{name:'发送网页消息'}).click();
  await popup.getByText(/这轮网页操作没有完成。未命中/).waitFor();
  assert.equal(new URL(web.url()).pathname,'/portal');
  await popup.getByRole('textbox',{name:'网页对话消息'}).fill('详情入口联调');
  await popup.getByRole('button',{name:'发送网页消息'}).click();
  await popup.getByText('已复核入口跳转。',{exact:true}).waitFor();
  await show('跨域棋盘宿主');
  await web.frameLocator('iframe').getByText('未落子',{exact:true}).waitFor();
  assert.equal(await web.locator('iframe').evaluate(node=>node.contentDocument===null),true);
  await popup.getByRole('textbox',{name:'网页对话消息'}).fill('跨域截图落子测试');
  await popup.getByRole('button',{name:'发送网页消息'}).click();
  await popup.getByText(/先前已发送点击，但最后一次点击未完成/).nth(1).waitFor();
  await web.frameLocator('iframe').getByText('已落子 1',{exact:true}).waitFor();
  await addressInput.fill(new URL('/example',base).href);
  await addressInput.press('Enter');
  await show('本机试验页面');
  await popup.getByLabel('执行权限').selectOption('execute');
  await popup.waitForFunction(()=>document.querySelector('.permission-select').value==='execute');
  await popup.getByRole('textbox',{name:'网页对话消息'}).fill('询问滚动');
  await popup.getByRole('button',{name:'发送网页消息'}).click();
  await show('操作当前浏览器');
  await get('允许本次').click();
  await page.getByRole('dialog',{name:'确认工具操作'}).waitFor({state:'hidden'});
  popup=app.windows().find(w=>!w.isClosed() && w.url().endsWith('?floating=1')) ||
    await app.waitForEvent('window',{predicate:w=>w!==page});
  await popup.getByText('滚动指令已发送。',{exact:true}).waitFor();
  await popup.getByRole('textbox', {name:'网页对话消息'}).fill('浏览器截图素材');
  await popup.getByRole('button', {name:'发送网页消息'}).click();
  await show('提取本地素材');
  await get('允许本次').click();
  for (let i=0;i<50;i++) {
    const candidate=app.windows().find(item=>!item.isClosed() && item.url().endsWith('?floating=1'));
    if (candidate) { popup=candidate; break; }
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  await popup.getByText('已保留网页证据。',{exact:true}).waitFor();
  const capture=popup.getByRole('button',{name:'查看素材 · 网页 · 可见截图'}).last();
  await capture.waitFor();
  await app.evaluate(({shell})=>{ global.unexpectedViewer=0; shell.openPath=async()=>{global.unexpectedViewer++;return '';}; });
  await capture.click();
  const inline=popup.locator('.evidence-image img').last();
  await inline.waitFor();
  assert.match(await inline.getAttribute('src'),/^data:image\/png;base64,/);
  assert.equal(await app.evaluate(()=>global.unexpectedViewer),0);
  await popup.getByRole('button',{name:/收起图片 · 网页/}).click();
  await popup.getByLabel('执行权限').selectOption('free');
  await popup.waitForFunction(()=>document.querySelector('.permission-select').value==='free');
  await popup.getByRole('textbox', {name:'网页对话消息'}).fill('浏览器标签操作');
  await popup.getByRole('button', {name:'发送网页消息'}).click();
  await popup.getByText('浏览器标签操作完成。',{exact:true}).waitFor();
  assert.equal(await page.locator('.web-tab').count(),2);
  assert.equal(await page.getByLabel('Browser Use · 操作网页').isChecked(),true);
  const confirmations=await app.evaluate(()=>global.approvalTitles);
  assert.equal(confirmations.filter(t=>t==='自由执行授权').length,2);
  assert.ok(!confirmations.includes('启用 Browser Use'));
  assert.ok(!confirmations.some(t=>t?.includes('请求通过地址栏')));
  await Promise.all([popup.waitForEvent('close'),
    app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith('?floating=1')).close())]);
  await get('打开网页对话').click();
  popup=app.windows().find(w=>!w.isClosed() && w.url().endsWith('?floating=1')) ||
    await app.waitForEvent('window',{predicate:w=>w!==page});
  await popup.getByLabel('执行权限').selectOption('free');
  await popup.waitForFunction(()=>document.querySelector('.permission-select').value==='free');
  const popupSend=async text=>{
    await popup.getByRole('textbox',{name:'网页对话消息'}).fill(text);
    await popup.getByRole('button',{name:'发送网页消息'}).click();
  };
  await get('新建标签页').click();
  await popupSend('帮我打开测试网站');
  await popup.getByText('已打开测试网站。接下来想点开什么？',{exact:true}).waitFor();
  await popupSend('你再看看');
  await popup.getByText(/还没有读到可见播放器/).waitFor();
  await get('新建标签页').click();
  await page.locator('.web-tab.selected button[title="新标签页"]').waitFor();
  await addressInput.fill(new URL('/switch-b',base).href);
  await addressInput.press('Enter');
  await show('同名页面');
  await page.waitForFunction(()=>document.querySelectorAll('.web-tab').length>=3);
  let episode;
  for (let i=0;i<50 && !episode;i++) {
    episode=app.context().pages().find(w=>w.url().endsWith('/switch-b'));
    if (!episode) await new Promise(r=>setTimeout(r,100));
  }
  assert.ok(episode,'Expected the active test player tab');
  await episode.waitForFunction(()=>document.querySelector('video')?.readyState>=2);
  await popupSend('你知道我在看什么电影嘛');
  await popup.getByText(/可见播放器正在播放/).waitFor();
  await popupSend('你现在截屏');
  await popup.getByText('已保存当前网页截图。可点击本条消息里的素材查看。',{exact:true}).waitFor();
  await popup.getByRole('button',{name:/查看素材 · 网页 · 可见截图 · 同名页面/}).click();
  const preview=popup.locator('.evidence-image img').last();
  await preview.waitFor();
  const currentImage=await preview.getAttribute('src');
  const pixel=await app.evaluate(({nativeImage},url)=>{
    const shot=nativeImage.createFromDataURL(url), size=shot.getSize();
    return [...shot.crop({x:size.width-10,y:size.height-10,width:1,height:1}).toBitmap().subarray(0,3)];
  },currentImage);
  assert.deepEqual(pixel,[136,102,69]);
  assert.equal(await app.evaluate(()=>global.unexpectedViewer),0);
  assert.ok(!recorded.some(({messages})=>messages.at(-1)?.content==='你现在截屏' ||
    messages.at(-1)?.content==='你知道我在看什么电影嘛'));
  await popupSend('帮我打开延迟测试');
  for (let i=0;i<60 && !releaseDelayedNavigation;i++) await new Promise(r=>setTimeout(r,50));
  assert.ok(releaseDelayedNavigation);
  await page.locator('.web-tab button[title="同名页面"]').first().click();
  await page.waitForFunction(()=>document.querySelector('.web-tab.selected button')?.title==='同名页面' &&
    document.querySelector('input[aria-label="网址或搜索词"]')?.value.endsWith('/switch-a'));
  releaseDelayedNavigation();
  await popup.getByText(/这轮网页操作没有完成。页面/).waitFor();
  assert.match(await addressInput.inputValue(),/\/switch-a$/);
  await addressInput.fill(new URL('/relay',base).href);
  await addressInput.press('Enter');
  await show('五子棋双人测试');
  const board=app.context().pages().find(w=>w.url().endsWith('/relay'));
  await board.locator('canvas').waitFor();
  const count=recorded.length;
  await popupSend('我自己找了一个网站，你跟我一起玩吧，你先下');
  const moves=board.locator('output');
  const waitCount=async n=>board.waitForFunction(n=>document.querySelector('output').textContent===String(n),n,{timeout:10000});
  await waitCount(1);
  for (let i=0;i<3;i++) {
    await popup.getByText(/等待你操作网页/).waitFor({timeout:5000});
    await new Promise(r=>setTimeout(r,220));
    const box=await board.locator('canvas').boundingBox();
    await board.mouse.click(box.x+box.width*(22+i*29)/450,box.y+box.height*(22+29)/450);
    await waitCount(3+i*2);
  }
  await popup.getByText(/四手上限/).waitFor({timeout:5000});
  assert.equal(await moves.textContent(),'7');
  assert.equal(recorded.length,count);
  await popupSend('你没有调用工具啊');
  await popup.getByText(/当前棋盘有 4 枚黑子、3 枚白子/).waitFor();
  assert.equal(await moves.textContent(),'7');
  await popup.screenshot({path:path.join(evidence,'board-handoff.png')});
  await popupSend('你继续');
  await popup.getByText(/等待你操作网页/).waitFor({timeout:5000});
  assert.equal(await moves.textContent(),'7');
  await popup.getByRole('button',{name:'停止网页对话回复'}).click();
  await popup.getByText(/等待你操作网页/).waitFor({state:'hidden'});
  await popup.getByText(/本轮已停止/).waitFor();
  // A tab switch changes the browser generation without replacing the game document.
  await page.locator('.web-tab button[title="同名页面"]').first().click();
  await page.locator('.web-tab button[title="五子棋双人测试"]').click();
  const box=await board.locator('canvas').boundingBox();
  await board.mouse.click(box.x+box.width*(22+4*29)/450,box.y+box.height*(22+29)/450);
  await waitCount(8);
  await popupSend('我点完啦');
  await waitCount(9);
  await popup.getByText(/棋盘上已出现连五/).waitFor({timeout:5000});
  assert.equal(recorded.length,count);
  await Promise.all([popup.waitForEvent('close'),
    app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith('?floating=1')).close())]);
  await addressInput.fill(new URL('/example',base).href);
  await addressInput.press('Enter');
  await show('本机试验页面');
  await get('加入书签').click();
  await show('已加入书签。');
  await get('新建标签页').click();
  await get('书签').click();
  await page.locator('.web-record').first().waitFor();
  await page.getByLabel('书签名称').first().fill('已重命名的书签');
  await get('改名').click();
  await page.locator('.web-record button.list-choice').filter({hasText:'已重命名的书签'}).waitFor();
  await get('移除记录').click();
  await show('暂无匹配记录');
  await get('返回网页').click();
  await get('历史记录').click();
  await page.locator('.web-record').first().waitFor();
  await get('返回网页').click();
  await get('关闭标签').click();
  await get('恢复关闭的标签页').click();
  await show('本机试验页面');
  await get('聊天').click();
  await input.waitFor();
  await input.fill('保留的草稿');
  await get('日程').click();
  await get('新建日程').click();
  await page.getByLabel('日程标题').fill('散步一小时');
  await page.getByLabel('重复', { exact:true }).selectOption('week');
  await get('保存日程').click();
  await show('散步一小时');
  await get('周').click();
  await get('标记完成').click();
  await get('恢复待办').waitFor();
  await get('月').click();
  await page.getByLabel('AI 写入日程').click();
  await page.getByLabel('AI 写入日程').and(page.locator(':checked')).waitFor();
  await get('打开日程对话').click();
  await page.getByRole('dialog',{name:'选择日程会话'}).getByRole('button',{name:'界面和工具联调'}).click();
  await page.getByLabel('执行权限').selectOption('free');
  await page.getByRole('textbox',{name:'日程对话消息'}).fill('创建联调日程');
  await get('发送日程消息').click();
  await show('场景写入成功。');
  assert.equal(await page.getByRole('dialog',{name:'确认工具操作'}).count(),0);
  await get('关闭日程对话').click();
  await page.locator('.date-group .event-title').filter({hasText:'AI 联调日程'}).waitFor();
  await page.screenshot({path:path.join(evidence,'calendar.png')});
  await get('日记').click();
  await get('写日记').click();
  await page.getByLabel('日记正文').fill('## 城市散步\n\n沿着河岸慢慢走。');
  await page.getByLabel('标签',{exact:true}).fill('生活, 散步');
  await get('预览 Markdown').click();
  await show('城市散步');
  await get('保存日记').click();
  await get('编辑日记').click();
  await page.getByLabel('日记正文').fill('第二次编辑');
  await get('保存日记').click();
  await get('编辑历史').click();
  await get('恢复为新版本').click();
  await show('城市散步');
  await page.getByLabel('AI 写入日记').click();
  await page.getByLabel('AI 写入日记').and(page.locator(':checked')).waitFor();
  await get('打开日记对话').click();
  await page.getByRole('dialog',{name:'选择日记会话'}).getByRole('button',{name:'界面和工具联调'}).click();
  await get('回到主聊天').click();
  await typeSend('创建联调日记');
  await show('场景写入成功。');
  await get('日记').click();
  await show('AI 联调日记正文');
  await page.screenshot({path:path.join(evidence,'diary.png')});
  await get('聊天').click();
  await input.fill('保留的草稿');
  await get('AI 主动聊天',false).click();
  await get('启用计划').click();
  await get('AI 主动聊天 已开启').click();
  await get('关闭计划').click();
  await get('记忆整理').click();
  await page.locator('.memory-row input').first().check();
  await get('确认整理本批（1 条）').click();
  await page.getByLabel('更正记忆').fill('喜欢散步');
  await get('保存更正').click();
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  await get('记忆整理').click();
  await get('三级记忆').click();
  await page.getByLabel('更正记忆').waitFor();
  assert.equal(await page.getByLabel('更正记忆').inputValue(),'喜欢散步');
  await get('关闭').click();
  await get('设置').click();
  await get('解析与搜索').click();
  await show('MinerU · 待配置');
  await show('OXR · 待确认');
  await page.screenshot({path: path.join(evidence, 'settings-services.png')});
  await get('关闭').click();
  await get('操作').click();
  await get('文件、图片与语音').click();
  await page.getByLabel('媒体任务').selectOption('video');
  await page.getByRole('button',{name:'选择本地文件（最多 16 MiB）',exact:true}).waitFor();
  await get('打开模型用途设置').click();
  await page.getByLabel('视频理解默认模型').waitFor();
  await get('关闭').click();
  const exportPath = path.join(home,'selection.json');
  await app.evaluate(({dialog},file) => {
    dialog.showSaveDialog = async () => ({canceled:false,filePath:file});
    dialog.showOpenDialog = async () => ({canceled:false,filePaths:[file]});
  }, exportPath);
  await get('会话菜单 界面和工具联调').click();
  await get('导出').click();
  await get('清空本会话').click();
  await page.locator('.exchange-list input').first().check();
  await get('导出所选消息').click();
  await show('已导出 selection.json');
  const selection = JSON.parse(await readFile(exportPath,'utf8'));
  assert.equal(selection.conversations[0].messages.length,1);
  await get('导入').click();
  await get('选择 DaysCom JSON').click();
  await get('确认导入').click();
  await show('已导入 1 项。');
  await get('选择 DaysCom JSON').click();
  await show('已导入过这份文件。');
  await get('关闭').click();
  const cdp = await page.context().newCDPSession(page);
  for (const [width, height] of [[1440,900],[1280,720],[1024,768],[768,1024],[390,844]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, mobile: false, deviceScaleFactor: 1 });
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height], { timeout: 4000 });
    await input.scrollIntoViewIfNeeded();
    const visible = await input.boundingBox();
    assert.ok(visible.y >= 0 && visible.y + visible.height <= height, JSON.stringify({ width, height, visible }));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(evidence, `workbench-${width}x${height}.png`) });
  }
  await get('打开会话抽屉').click();
  await get('关闭侧栏').waitFor();
  await get('关闭侧栏').click();
  await get('会话设置').click();
  await show('工作区权限');
  await get('关闭会话设置').click();

  await app.close();
  app = null;
  await start();
  await show('欢迎来到 DaysCom');
  await signIn();
  await page.getByRole('textbox', { name: '给 DaysCom 写消息' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '给 DaysCom 写消息' }).inputValue(), '保留的草稿');
  await get('桌面验收 切换用户', false).click();
  await get('重命名用户 桌面验收').click();
  await page.getByLabel('新的用户名称').fill('已改名的用户');
  await get('保存名称').click();
  await get('重命名用户 已改名的用户').waitFor();
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
  await get('删除用户 已改名的用户').click();
  await get('重命名用户 已改名的用户').waitFor();
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  await get('删除用户 已改名的用户').click();
  await page.getByRole('dialog', { name: '本机用户' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('button[aria-label="删除用户 已改名的用户"]'));
  await get('隔离用户', false).click();
  await show('今天想聊点什么？');
  assert.deepEqual(problems, []);
  console.log('Electron + Python + Agents SDK: chat, permissions, layouts, video, PDF annotation and export.');
} catch (error) {
  failed=true;
  console.error(error);
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
    console.error((await page.locator('main').innerText().catch(() => '')).slice(-1500));
    console.error('Renderer exceptions:', problems);
    console.error('PDF controls:', await page.locator('.reader-pane').textContent({ timeout: 1000 }).catch(() => 'missing'));
  }
  throw error;
} finally {
  if (app && failed) {
    try { app.process().kill(); } catch {}
  } else if (app) await app.close();
  mock.closeAllConnections();
  await new Promise(resolve => mock.close(resolve));
  iframeGame.closeAllConnections();
  await new Promise(resolve => iframeGame.close(resolve));
  await execute(python, [path.join(root, 'tests', 'seed_desktop.py'), 'cleanup', home], { env }).catch(() => {});
  await rm(home, { recursive: true, force: true, maxRetries:8, retryDelay:150 }).catch(e=>{if(!failed)throw e;});
}
