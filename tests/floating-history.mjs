import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';

const root=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
const home=await mkdtemp(path.join(tmpdir(),'dayscom-floating-history-'));
const env={...process.env,DAYSCOM_DATA_DIR:home};
const python=process.env.DAYSCOM_PYTHON || path.join(root,'.dayscom-venv','Scripts','python.exe');
const executablePath=process.env.DAYSCOM_TEST_EXE;
const site=createServer((_request,response)=>{
  response.setHeader('Content-Type','text/html; charset=utf-8');
  response.end('<title>浮窗取证测试页</title><main>浮窗历史测试</main>');
});
await new Promise(resolve=>site.listen(0,'127.0.0.1',resolve));
let app,main,failed=false;
try {
  await promisify(execFile)(python,[path.join(root,'tests','seed_desktop.py'),'floating-history',home],
    {env:{...env,PYTHONPATH:path.join(root,'service'),PYTHONUTF8:'1'}});
  app=await electron.launch({executablePath,args:executablePath?[]:[root],
    cwd:executablePath?path.dirname(executablePath):root,env});
  main=await app.firstWindow();
  main.setDefaultTimeout(18000);
  await main.getByRole('button',{name:'选择本机用户'}).click();
  await main.getByRole('button',{name:'长对话测试'}).click();
  await main.getByRole('button',{name:'浏览器',exact:true}).click();
  const address=main.getByRole('textbox',{name:'网址或搜索词'});
  await address.fill('http://127.0.0.1:'+site.address().port);
  await address.press('Enter');
  await main.getByRole('button',{name:'浮窗取证测试页'}).waitFor();
  const popupEvent=app.waitForEvent('window',{predicate:page=>page!==main,timeout:10000});
  await main.getByRole('button',{name:'打开网页对话'}).click();
  const chooser=main.getByRole('dialog',{name:'选择浏览器会话'});
  await chooser.getByRole('button',{name:'长对话浮窗测试'}).click();
  const popup=await popupEvent;
  popup.setDefaultTimeout(8000);
  const sharing=main.getByLabel('AI 阅读界面');
  if (await sharing.evaluate(node=>node.tagName==='SELECT')) await sharing.selectOption('viewport');
  else await sharing.click();
  await popup.getByText(/当前网页 · 浮窗取证测试页/).waitFor();
  const transcript=popup.getByRole('region',{name:'网页对话记录'});
  const tail=transcript.getByText('浮窗长回复尾部标记',{exact:true});
  await transcript.getByText('长回复起始标记',{exact:true}).waitFor();
  assert.equal(await tail.count(),1,'The latest reply must include its final paragraph');
  await transcript.getByText('浏览器操作',{exact:false}).waitFor();
  const showTail=async()=> {
    try {
      await popup.waitForFunction(()=>{
        const view=document.querySelector('.floating-messages');
        const content=view?.querySelector('article:last-child .message-text > :last-child');
        if (!content) return false;
        const tail=content.getBoundingClientRect();
        const bounds=view.getBoundingClientRect();
        return tail.top>=bounds.top && tail.bottom<=bounds.bottom+1;
      });
    } catch (error) {
      console.error(await transcript.evaluate(view=>({
        viewport:innerHeight, scrollTop:view.scrollTop, scrollHeight:view.scrollHeight, clientHeight:view.clientHeight,
        view:view.getBoundingClientRect().toJSON(),
        tail:view.querySelector('article:last-child .message-text > :last-child').getBoundingClientRect().toJSON()
      })));
      throw error;
    }
  };
  await showTail();

  async function resize(width,height) {
    await app.evaluate(({BrowserWindow},size)=>{
      const child=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('?floating=1'));
      child.setContentSize(...size);
    },[width,height]);
    await popup.waitForFunction(([w,h])=>Math.abs(innerHeight-h)<=2 && Math.abs(innerWidth-w)<=2,[width,height]);
  }
  await resize(390,401);
  await showTail();
  await resize(342,280);
  await showTail();
  await resize(390,401);
  await transcript.hover();
  await popup.mouse.wheel(0,-320);
  const latest=popup.getByRole('button',{name:'回到最新'});
  await latest.waitFor();
  await popup.mouse.wheel(0,1000);
  await showTail();
  await transcript.locator('details summary').click();
  await latest.click();
  await showTail();
  assert.equal(await transcript.locator('li').count(),3);
  await mkdir(path.join(root,'test-results','desktop'),{recursive:true});
  await popup.screenshot({path:path.join(root,'test-results','desktop','floating-list-tail.png')});
  const previous=await popup.evaluate(()=>window.floating.action('state'));
  const update=async (body,status)=>{
    const prefix='一起看看选项。\n\n- **第一项** 看一下内容\n- **第二项** 试试这个选择';
    const row={id:'increment',ordinal:89,role:'assistant',body:prefix+body,status,
      blocks:[{kind:'tool',name:'browser_task',key:'task',status:'completed'},{kind:'text',text:prefix}]};
    await main.evaluate(snapshot=>window.desktop.floatingChat(snapshot),
      {...previous,rows:[...previous.rows,row],running:status==='streaming'});
  };
  await update('','streaming');
  await transcript.getByText('正在回复…').waitFor();
  await update('\n- **第三项** 最后一项\n\n动态回复结束标记','completed');
  await transcript.getByText('动态回复结束标记',{exact:true}).waitFor();
  await showTail();
  const disclosure=transcript.locator('details summary').last();
  await disclosure.click();
  await latest.waitFor();
  const detailsTop=(await disclosure.boundingBox()).y;
  const viewBox=await transcript.boundingBox();
  assert.ok(detailsTop>=viewBox.y-1 && detailsTop<viewBox.y+viewBox.height,'Opening a card should retain the summary');
  await latest.click();
  await showTail();
  await main.evaluate(snapshot=>window.desktop.floatingChat(snapshot),previous);
  await transcript.getByText('动态回复结束标记',{exact:true}).waitFor({state:'detached'});
  await showTail();
  const earlier=popup.getByRole('button',{name:'加载更早消息'});
  const first=transcript.getByText('历史消息 73',{exact:true});
  await transcript.evaluate(view=>view.scrollTop=0);
  const previousTop=(await first.boundingBox()).y;
  // A rejected cursor must leave the existing page and retry entry intact.
  await main.evaluate(state=>window.desktop.floatingChat({...state,before:-1}),previous);
  await popup.waitForFunction(async()=>(await window.floating.action('state'))?.before===-1);
  await earlier.click();
  await transcript.getByRole('alert').waitFor();
  assert.equal(await transcript.locator('article').count(),16);
  await main.evaluate(state=>window.desktop.floatingChat(state),previous);
  await popup.waitForFunction(async()=>(await window.floating.action('state'))?.before>0);
  await transcript.evaluate(view=>view.scrollTop=0);
  await earlier.click();
  await transcript.getByText('历史消息 33',{exact:true}).waitFor();
  assert.equal(await transcript.getByRole('alert').count(),0);
  const anchoredTop=(await first.boundingBox()).y;
  assert.ok(Math.abs(previousTop-anchoredTop)<8,'Loading earlier messages should keep the previous message in place');
  const draft=popup.getByLabel('网页对话消息');
  await draft.fill('正在阅读旧消息');
  await popup.waitForFunction(async()=>(await window.floating.action('state'))?.draft==='正在阅读旧消息');
  await popup.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.ok(Math.abs((await first.boundingBox()).y-anchoredTop)<8,'Updating the draft should not jump to the latest message');
  await transcript.evaluate(view=>view.scrollTop=0);
  await earlier.click();
  await transcript.getByText('历史消息 01',{exact:true}).waitFor();
  assert.equal(await earlier.count(),0);
  assert.equal(await transcript.locator('article').count(),88);

  await app.evaluate(({BrowserWindow})=>{
    const popup=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('?floating=1'));
    popup.webContents.setZoomFactor(2);
    popup.setSize(340,265);
  });
  await popup.waitForFunction(()=>innerWidth<180);
  await transcript.focus();
  await popup.keyboard.press('End');
  await showTail();
  await popup.getByRole('button',{name:'收成一行'}).click();
  await popup.getByRole('button',{name:'展开网页对话'}).click();
  await showTail();
  assert.equal(await draft.inputValue(),'正在阅读旧消息');
  const evidence=path.join(root,'test-results','desktop');
  await mkdir(evidence,{recursive:true});
  const image=await app.evaluate(async ({BrowserWindow})=>{
    const child=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('?floating=1'));
    return (await child.webContents.capturePage()).toPNG().toString('base64');
  });
  await writeFile(path.join(evidence,'floating-long-history.png'),Buffer.from(image,'base64'));
  await Promise.all([popup.waitForEvent('close',{timeout:8000}),popup.getByRole('button',{name:'回到主聊天'}).click()]);
  console.log('Floating chat shows the last paragraph and 88 messages across history pages, including at 200% zoom.');
} catch (error) {
  failed=true;
  console.error(error);
  throw error;
} finally {
  if (failed && app) app.process().kill();
  else await app?.close();
  site.closeAllConnections();
  await new Promise(resolve=>site.close(resolve));
  if (path.dirname(path.resolve(home))===path.resolve(tmpdir()) && path.basename(home).startsWith('dayscom-floating-history-')) {
    await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:200}).catch(error=>{if(!failed) throw error;});
  }
}
