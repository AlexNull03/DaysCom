import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {_electron as electron} from 'playwright';

const root=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
const home=await mkdtemp(path.join(tmpdir(),'dayscom-planner-'));
const evidence=path.join(root,'test-results','desktop');
const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
const today=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const python=path.join(root,'.dayscom-venv','Scripts','python.exe');
const seed=(op,...args)=>promisify(execFile)(python,[path.join(root,'tests','seed_desktop.py'),op,home,...args],
  {env:{...process.env,PYTHONPATH:path.join(root,'service'),PYTHONUTF8:'1'}});
const cases=[
  ['memory_search',{query:'风铃'},result=>result[0]?.summary==='久远的风铃' && result[0].layer==='former2'],
  ['planner_change',{kind:'diary',payload:JSON.stringify({day:today,body:'由主聊天新增'})},result=>result.id],
  ['planner_query',{kind:'diary',day:today,zone},result=>result.entries.length===1 && result.entries[0]?.body==='由主聊天新增'],
  ['planner_change',{kind:'calendar',payload:JSON.stringify({title:'另一个约会',start:today+'T08:00',end:today+'T09:00',zone})},result=>result.id],
  ['calendar_range',{start:today,end:today},result=>result.entries.length===2 && result.entries[1].notes==='会议议题'],
  ['calendar_all',{},result=>result.entries.length===4 && result.entries.at(-1).location==='会议厅'],
];
const errors=[];
let reminders=0,checks=0,proposals=0,readCalls=0,failedReplies=0,app,page;
const fact='我喜欢在清晨散步。';
const proposal='用户喜欢清晨散步';
const amended='用户喜欢天亮后在公园散步';
const remember='请把我刚才说的偏好存入长期记忆';
const decline='请记住我在学习陶艺。';
const offline='请记住我的喜好是周三看书。';
const empty='让记忆秘书查一下虚构的仪器';
const follow='刚才断线后继续聊';
const server=createServer(async(req,res)=>{
  try {
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const data=JSON.parse(Buffer.concat(chunks));
    const prompt=data.messages.findLast(row=>row.role==='user').content;
    if(!data.stream && data.tool_choice?.function?.name==='memory_save') {
      const quote=prompt.includes('陶艺') ? decline : prompt.includes('周三看书') ? offline : fact;
      assert.ok(prompt.includes(quote));
      assert.ok(data.tools.some(t=>t.function.name==='memory_save'));
      proposals++;
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({id:'memory',object:'chat.completion',created:1700000000,model:data.model,
        choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[
          {id:'save-'+proposals,type:'function',function:{name:'memory_save',arguments:JSON.stringify({
            source_quote:quote,summary:quote===decline?'用户在学习陶艺':quote===offline?'周三看书':proposal})}}
        ]}}]}));
      return;
    }
    if(!data.stream && prompt.includes('xyzprobe')) {
      assert.equal(++readCalls,1);
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({id:'empty',object:'chat.completion',created:1700000000,model:data.model,
        choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[
          {id:'empty-search',type:'function',function:{name:'memory_search',arguments:JSON.stringify({query:'xyzprobe'})}}
        ]}}]}));
      return;
    }
    if(!data.stream && prompt.includes('工具状态')) {
      assert.ok(!data.tools?.length);
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({id:'fallback',object:'chat.completion',created:1700000000,model:data.model,
        choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:'可以核对刚才的记录。'}}]}));
      return;
    }
    if(!data.stream) {
      assert.match(prompt,/例会0/);
      assert.match(prompt,/例会3/);
      assert.doesNotMatch(prompt,/例会6|会议议题|风铃|会议厅/);
      reminders++;
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({id:'reminder',object:'chat.completion',created:1700000000,model:data.model,
        choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:'记得提前准备材料。'}}]}));
      return;
    }
    const n=Number(prompt.match(/检查第(\d+)项/)?.[1]);
    const writing=[remember,decline,offline].includes(prompt);
    const [name,args,validate]=writing ? ['memory_writer',{input:prompt===remember?fact+' 用户明确同意保存。':prompt}] :
      prompt===empty ? ['memory_secretary',{input:'xyzprobe'}] : (cases[n] || []);
    if(name) assert.ok(data.tools.some(t=>t.function.name===name));
    const reply=data.messages.findLast(m=>m.role==='tool');
    if(prompt===offline && reply) {
      const receipt=JSON.parse(reply.content);
      assert.ok(receipt.ok && receipt.data.saved && !receipt.data.global_scope);
      failedReplies++;
      res.writeHead(503,{'Content-Type':'application/json'});
      res.end(JSON.stringify({error:{message:'test after receipt'}}));
      return;
    }
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    function send(delta,reason=null) {
      res.write('data: '+JSON.stringify({id:'check',model:data.model,created:1700000000,object:'chat.completion.chunk',
        choices:[{index:0,delta,finish_reason:reason}]})+'\n\n');
    }
    send({role:'assistant'});
    if(prompt===follow) {
      send({content:'可以继续了。'});send({},'stop');
    } else if(prompt===fact) {
      send({content:'要把这条偏好记下来吗？'});send({},'stop');
    } else if(n===1 && !reply) {
      const payload={day:today,body:'由主聊天新增',tags:[7]};
      send({tool_calls:[{index:0,id:'diary-invalid',type:'function',function:{name,
        arguments:JSON.stringify({kind:'diary',payload:JSON.stringify(payload)})}}]});
      send({},'tool_calls');
    } else if(n===1 && reply?.tool_call_id==='diary-invalid') {
      const rejected=JSON.parse(reply.content);
      assert.equal(rejected.error.code,'INVALID_ARGUMENT');
      assert.equal(rejected.error.field,'tags');
      assert.equal(rejected.error.retryable,true);
      const payload={day:today,body:'由主聊天新增',tags:['生活','测试']};
      send({tool_calls:[{index:0,id:'diary-fixed',type:'function',function:{name,
        arguments:JSON.stringify({kind:'diary',payload})}}]});
      send({},'tool_calls');
    } else if(!reply) {
      send({tool_calls:[{index:0,id:'check-'+(writing?proposals:n),type:'function',function:{name,arguments:JSON.stringify(args)}}]});
      send({},'tool_calls');
    } else if(prompt===empty) {
      const result=JSON.parse(reply.content);
      assert.deepEqual(result.data.entries,[]);
      send({content:'没有找到对应的记忆。'});send({},'stop');
    } else if(writing) {
      const receipt=JSON.parse(reply.content);
      assert.equal(JSON.stringify(receipt).includes(amended),false);
      if(prompt===decline) {
        assert.equal(receipt.error.code,'MEMORY_DECLINED');
        send({content:'已取消保存。'});
      } else {
        assert.ok(receipt.ok && receipt.data.saved && receipt.data.global_scope);
        send({content:'已保存这条偏好。'});
      }
      send({},'stop');
    } else {
      const result=JSON.parse(reply.content);
      assert.ok(result.ok,result.error?.code);
      assert.ok(validate(result.data),name);
      checks++;
      send({content:'已核对第'+n+'项。'});
      send({},'stop');
    }
    res.end('data: [DONE]\n\n');
  } catch(error) { errors.push(error.message);res.destroy(); }
});
try {
  await mkdir(evidence,{recursive:true});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  await seed('create','http://127.0.0.1:'+server.address().port+'/v1',home);
  await seed('planner',zone);
  const exe=process.env.DAYSCOM_TEST_EXE;
  const env={...process.env,DAYSCOM_DATA_DIR:home};
  delete env.PYTHONPATH; delete env.DAYSCOM_PYTHON;
  app=await electron.launch({args:exe?[]:[root],cwd:exe?path.dirname(exe):root,executablePath:exe,env});
  page=await app.firstWindow();
  page.setDefaultTimeout(25000);
  page.on('pageerror',e=>errors.push(e.message));
  await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
  const button=(name,exact=true)=>page.getByRole('button',{name,exact}).first();
  async function grant(name) {
    const box=page.getByLabel(name);
    await box.click();
    await box.and(page.locator(':checked')).waitFor();
  }
  const shot=name=>page.screenshot({path:path.join(evidence,'v018-'+name+'.png')});
  await button('选择本机用户').click({timeout:60000});
  await button('桌面验收',false).click();
  await button('日程').click();
  await grant('AI 读取日程');
  await grant('AI 写入日程');
  await button('打开日程对话').click();
  await page.getByRole('dialog',{name:'选择日程会话'}).getByRole('button',{name:'提醒与检索'}).click();
  await button('关闭日程对话').click();
  await button('AI 日程提醒',false).click();
  const days=page.getByLabel('提前天数');
  assert.equal(await days.inputValue(),'3,0');
  await days.fill('3,-1');
  await button('启用计划').click();
  await page.getByText(/请用逗号分隔非负整数/).waitFor();
  await days.fill('0，3,0');
  await page.getByLabel('免打扰开始').fill('0');
  await page.getByLabel('免打扰结束').fill('0');
  await page.getByText(/请用逗号分隔非负整数/).waitFor({state:'hidden'});
  await shot('settings');
  await button('启用计划').click();
  await button('AI 日程提醒 已开启').waitFor();
  await button('打开日程对话').click();
  await page.getByText('记得提前准备材料。',{exact:true}).first().waitFor({timeout:45000});
  const reminder=page.locator('.floating-messages article').last();
  assert.match(await reminder.innerText(),/例会0/);
  assert.match(await reminder.innerText(),/例会3/);
  assert.doesNotMatch(await reminder.innerText(),/例会6/);
  await shot('reminder');
  await button('关闭日程对话').click();
  await button('解除挂载').click();
  await button('AI 日程提醒 已暂停').click();
  assert.equal(await days.inputValue(),'3,0');
  await button('关闭计划').click();
  await button('日记').click();
  await grant('AI 读取日记');
  await grant('AI 写入日记');
  await button('聊天').click();
  await button('记忆整理').click();
  await button('三级记忆').click();
  await button('加载更多记忆').click();
  await page.waitForFunction(()=>document.querySelectorAll('textarea[aria-label="更正记忆"]').length===122);
  assert.equal(await page.getByLabel('更正记忆').last().inputValue(),'久远的风铃');
  await page.getByLabel('更正记忆').last().scrollIntoViewIfNeeded();
  await shot('old-memory');
  await button('关闭').click();
  await button('禁止执行').click();
  await button('自由执行').click();
  for(let i=0;i<cases.length;i++) {
    const input=page.getByRole('textbox',{name:'给 DaysCom 写消息'});
    await input.fill('检查第'+i+'项');
    await button('发送消息').click();
    await page.getByText('已核对第'+i+'项。',{exact:true}).first().waitFor();
    if(i===1) {
      const response=page.getByRole('article',{name:'DaysCom',exact:true}).last();
      const cards=response.locator('details.message-step');
      assert.equal(await cards.count(),2);
      await cards.first().locator('summary').click();
      await cards.first().getByText(/日记标签 tags/).waitFor();
      assert.doesNotMatch(await cards.first().innerText(),/由主聊天新增/);
      await shot('diary-error');
      console.log('Invalid diary tags corrected in the same run. Error identifies tags without retaining body.');
    }
    console.log('Unbound',cases[i][0],cases[i][1].kind||'', 'OK');
  }
  await button('日记').click();
  await page.getByText('由主聊天新增',{exact:true}).first().waitFor();
  await shot('manual-diary');
  await button('聊天').click();
  const ask=async text=>{
    await page.getByRole('textbox',{name:'给 DaysCom 写消息'}).fill(text);
    await button('发送消息').click();
  };
  await ask(fact);
  await page.getByText('要把这条偏好记下来吗？',{exact:true}).waitFor();
  await ask(remember);
  const modal=page.getByRole('dialog',{name:'确认长期记忆'});
  await modal.waitFor();
  await modal.getByText(fact,{exact:true}).waitFor();
  assert.equal(await modal.getByLabel('记忆摘要').inputValue(),proposal);
  assert.equal(await modal.getByRole('checkbox').isChecked(),false);
  await modal.getByLabel('记忆摘要').fill(amended);
  await modal.getByRole('checkbox').check();
  await shot('memory-confirm');
  await button('保存长期记忆').click();
  await page.getByText('已保存这条偏好。',{exact:true}).waitFor();
  await ask(decline);
  await modal.waitFor();
  await page.keyboard.press('Escape');
  await page.getByText('已取消保存。',{exact:true}).waitFor();
  assert.equal(proposals,2);
  await button('记忆整理').click();
  await button('三级记忆').click();
  await page.getByText(/记忆秘书保存/).waitFor();
  assert.equal(await page.getByLabel('更正记忆').first().inputValue(),amended);
  await shot('memory-saved');
  await button('关闭').click();
  await ask(empty);
  await page.getByText('没有找到对应的记忆。',{exact:true}).waitFor();
  assert.equal(readCalls,1);
  await ask(offline);
  await modal.waitFor();
  await button('保存长期记忆').click();
  await page.getByText(/本轮已确认写入长期记忆/).first().waitFor();
  await ask(follow);
  await page.getByText('可以继续了。',{exact:true}).waitFor();
  assert.equal(failedReplies,1);
  assert.equal(proposals,3);
  await shot('write-recovery');
  console.log('Empty search stopped after one read. 503 after approved write did not repeat; next turn OK.');
  await button('创建新会话').click();
  await button('记忆整理').click();
  await button('三级记忆').click();
  await page.getByText(/记忆秘书保存/).waitFor();
  assert.equal(await page.getByLabel('更正记忆').count(),1);
  assert.equal(await page.getByLabel('更正记忆').first().inputValue(),amended);
  console.log('Memory secretary: actual SDK delegation, edited confirmation, cancellation, shared single record OK');
  assert.deepEqual(errors,[]);
  assert.equal(reminders,1);
  assert.equal(checks,cases.length);
  console.log('Automatic reminder once, manual tools and memory page 122 OK');
} catch(error) {
  console.error(errors);
  if(page) await page.screenshot({path:path.join(evidence,'v018-failure.png')}).catch(()=>{});
  throw error;
} finally {
  await app?.close();
  server.close();
  await seed('cleanup');
  if(path.dirname(home)===path.resolve(tmpdir()) && path.basename(home).startsWith('dayscom-planner-'))
    await rm(home,{recursive:true,force:true});
}
