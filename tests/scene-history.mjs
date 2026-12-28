import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';

const root=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
const home=await mkdtemp(path.join(tmpdir(),'dayscom-scene-history-'));
const evidence=path.join(root,'test-results','desktop');
const env={...process.env,DAYSCOM_DATA_DIR:home};
const python=process.env.DAYSCOM_PYTHON || path.join(root,'.dayscom-venv','Scripts','python.exe');
const executablePath=process.env.DAYSCOM_TEST_EXE;
const video=path.join(home,'sample.mp4');
const run=promisify(execFile);
let app,page;
try {
  await mkdir(evidence,{recursive:true});
  await run(python,[path.join(root,'tests','seed_desktop.py'),'scene-history',home],
    {env:{...env,PYTHONPATH:path.join(root,'service'),PYTHONUTF8:'1'}});
  await run(path.join(root,'ffmpeg','bin','ffmpeg.exe'),['-v','error','-f','lavfi','-i',
    'testsrc2=size=320x180:rate=24','-t','15','-c:v','libx264','-pix_fmt','yuv420p',video]);
  app=await electron.launch({executablePath,args:executablePath?[]:[root],
    cwd:executablePath?path.dirname(executablePath):root,env});
  page=await app.firstWindow();
  page.setDefaultTimeout(12000);
  const button=name=>page.getByRole('button',{name,exact:true});
  const panel=page.locator('.video-chat'), view=panel.locator('.floating-messages');
  const latest=panel.getByRole('button',{name:'回到最新'});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const openFile=file=>app.evaluate(({dialog},file)=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});
  },file);
  async function openChat(scene,name) {
    await button('打开'+scene+'对话').click();
    await page.getByRole('dialog',{name:'选择'+scene+'会话'}).getByRole('button',{name}).click();
    await view.getByText(name==='短对话样本'?'短会话末行':'浮窗长回复尾部标记').waitFor();
  }
  async function capture(name) {
    const image=await app.evaluate(async({BrowserWindow})=>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    await writeFile(path.join(evidence,name+'.png'),Buffer.from(image,'base64'));
  }

  // A scroller can reach its own bottom even when an ancestor clips the entire
  // lower panel. Check the last rendered line and hit-test the input too.
  async function checkTail(label) {
    await frames();
    const result=await view.evaluate(el=>{
      const bounds=el.getBoundingClientRect(), parent=el.closest('.workbench').getBoundingClientRect();
      const panel=el.closest('.video-chat'), box=panel.getBoundingClientRect();
      const paragraph=el.querySelector('article:last-child .message-text > :last-child');
      const range=document.createRange();
      range.selectNodeContents(paragraph);
      const line=Array.from(range.getClientRects()).at(-1);
      const hit=rect=>document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
      const input=panel.querySelector('form input');
      const controls=[...panel.querySelectorAll('form input,form button,header select,header button')];
      return {
        screen:[innerWidth,innerHeight], panel:[box.left,box.top,box.right,box.bottom], parent:[parent.width,parent.height],
        line:line.bottom, viewport:bounds.bottom,
        gap:el.scrollHeight-el.clientHeight-el.scrollTop,
        inside:box.top>=parent.top-1 && box.bottom<=Math.min(innerHeight,parent.bottom)+1 &&
          box.left>=-1 && box.right<=innerWidth+1 && controls.every(node=>{
            const r=node.getBoundingClientRect();
            return r.left>=box.left && r.right<=box.right+1 && r.bottom<=box.bottom+1;
          }),
        readable:line.top>=bounds.top-1 && line.bottom<=bounds.bottom+1 && paragraph.contains(hit(line)),
        input:hit(input.getBoundingClientRect())===input,
      };
    });
    console.log(label,JSON.stringify(result));
    assert.ok(result.inside && result.readable && result.input && Math.abs(result.gap)<=2,label);
  }
  async function drag(edge,dx,dy) {
    const box=await panel.locator('.edge-'+edge).boundingBox();
    const x=box.x+(edge==='w'?6:box.width/2),y=box.y+(edge==='n'?6:box.height/2);
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:9});
    await page.mouse.up();
    await frames();
  }
  const zoom=async value=>{
    await app.evaluate(({BrowserWindow},factor)=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor),value);
    await frames();
  };

  await button('选择本机用户').click({timeout:60000});
  await page.getByRole('button',{name:'长对话测试'}).click();
  await openFile(video);
  await button('视频').click();
  await button('打开视频').click();
  await button('播放视频').click();
  await page.waitForFunction(()=>document.querySelector('video')?.currentTime>0.2);
  await openChat('视频','短对话样本');
  assert.equal(await view.locator('article').count(),4);
  assert.equal(await view.locator('li').count(),3);
  await checkTail('Short video chat');
  await view.hover();
  await page.mouse.wheel(0,-5000);
  await page.waitForFunction(()=>document.querySelector('.floating-messages').scrollTop===0);
  await latest.waitFor();
  await page.mouse.wheel(0,5000);
  await latest.waitFor({state:'detached'});
  await checkTail('Mouse wheel');
  await drag('n',0,210);
  assert.ok((await panel.boundingBox()).height<230);
  await checkTail('Continuous shrink');
  await drag('n',0,-460);
  assert.ok((await panel.boundingBox()).height>580);
  for(const factor of [1.25,1.5,2,1]) {
    await zoom(factor);
    await checkTail('Tall panel zoom '+factor);
    if(factor===1.5) await capture('scene-video-zoom');
  }
  const initial=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getSize());
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(460,780));
  await page.waitForFunction(()=>innerWidth<innerHeight);
  await zoom(2);
  await checkTail('Portrait zoom 2');
  await capture('scene-video-portrait');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(360,560));
  await page.waitForFunction(()=>innerWidth<190 && innerHeight<290);
  await checkTail('Minimum window zoom 2');
  await view.press('Home');
  await latest.waitFor();
  const buttonBox=await latest.boundingBox(), textBox=await view.boundingBox();
  assert.ok(buttonBox.x>=textBox.x+textBox.width,'The shortcut must not cover the text');
  await latest.click();
  await checkTail('Minimum window after reading');
  await capture('scene-video-minimum');
  await zoom(1);
  await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setSize(...size),initial);
  await page.waitForFunction(()=>innerWidth>1120);
  await button('关闭视频对话').click();
  await button('解除挂载').click();

  for(const scene of ['视频','阅读','日程','日记']) {
    if (scene!=='视频') await button(scene).click();
    if (scene==='阅读') {
      await openFile(path.join(home,'sample.pdf'));
      await button('打开文档').click();
      await page.getByLabel('PDF 第 1 页',{exact:true}).waitFor();
    }
    await openChat(scene,'长对话浮窗测试');
    await checkTail(scene+' initial');
    const earlier=panel.getByRole('button',{name:'加载更早消息'});
    const history=i=>view.getByText('历史消息 '+String(i).padStart(2,'0'),{exact:true});
    for(const [from,to] of [[49,9],[9,1]]) {
      await view.press('Home');
      await page.waitForFunction(()=>document.querySelector('.floating-messages').scrollTop===0);
      await latest.waitFor();
      const y=(await history(from).boundingBox()).y;
      await earlier.click();
      await history(to).waitFor();
      assert.ok(Math.abs((await history(from).boundingBox()).y-y)<3,'Paging moved the previous message');
    }
    assert.equal(await earlier.count(),0);
    assert.equal(await view.locator('article').count(),88);
    await view.press('Home');
    await page.waitForFunction(()=>document.querySelector('.floating-messages').scrollTop===0);
    const input=panel.getByRole('textbox',{name:scene+'对话消息'});
    await input.fill('保留阅读位置');
    await frames();
    assert.ok((await history(1).boundingBox()).y<(await view.boundingBox()).y+70);
    await button('最小化'+scene+'对话').click();
    await button('展开'+scene+'对话').click();
    assert.equal(await input.inputValue(),'保留阅读位置');
    assert.equal(await view.evaluate(el=>el.scrollTop),0);
    await view.press('End');
    await checkTail(scene+' End');
    await view.locator('details summary').click();
    await latest.click();
    await checkTail(scene+' expanded tool');
    if(scene==='视频') {
      await drag('w',220,0);
      await checkTail('Continuous narrowing');
      await drag('n',0,290);
      const size=await panel.boundingBox();
      assert.equal(size.width,225);
      assert.equal(size.height,150);
      await checkTail('Smallest panel');
      await capture('scene-video-small');
      await view.press('Home');
      await page.waitForFunction(()=>document.querySelector('.floating-messages').scrollTop===0);
      await latest.click();
      await checkTail('Smallest panel after reading');
    }
    await button('关闭'+scene+'对话').click();
  }
  await button('聊天').click();
  await page.locator('.transcript').getByText('历史消息 01',{exact:true}).waitFor();
  assert.equal(await page.locator('.transcript article').count(),88);
  await button('长对话浮窗测试').click();
  const main=page.locator('.transcript');
  await main.locator('.earlier').waitFor();
  assert.equal(await main.locator('article').count(),40);
  await main.locator('.earlier').click();
  await main.getByText('历史消息 09',{exact:true}).waitFor();
  await main.locator('.earlier').click();
  await main.getByText('历史消息 01',{exact:true}).waitFor();
  assert.equal(await main.locator('article').count(),88);
  console.log('Video, PDF reader, calendar, diary and main chat reached all 88 messages.');
} catch(error) {
  await page?.screenshot({path:path.join(evidence,'scene-history-error.png')}).catch(()=>{});
  throw error;
} finally {
  await app?.close();
  if(path.dirname(home)===tmpdir() && path.basename(home).startsWith('dayscom-scene-history-')) {
    await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
}
