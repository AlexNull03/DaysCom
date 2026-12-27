import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';

const home=await mkdtemp(join(tmpdir(),'dayscom-layout-'));
const evidence=resolve('test-results/desktop');
await mkdir(evidence,{recursive:true});
const executablePath=process.env.DAYSCOM_TEST_EXE;
const app=await electron.launch({executablePath,args:executablePath?[]:[resolve('.')],env:{...process.env,DAYSCOM_DATA_DIR:home}});
const page=await app.firstWindow();
page.setDefaultTimeout(12000);
const button=name=>page.getByRole('button',{name,exact:true}).first();
const times=[];
try {
  // Wait for the bundled Python service separately from the layout interactions.
  const started=Date.now();
  await page.getByText('欢迎来到 DaysCom',{exact:true}).waitFor({timeout:executablePath?85000:12000});
  console.log('Workbench ready in ms',Date.now()-started);
  await button('选择本机用户').click();
  await page.getByLabel('新用户名称').fill('布局检查');
  await button('创建用户').click();
  await button('创建新会话').click();
  const input=page.getByLabel('给 DaysCom 写消息');
  await input.waitFor();
  await page.evaluate(async()=>{
    const {data}=await window.desktop.request('hello',{},0);
    const call=async (method,args)=>{
      const result=await window.desktop.request(method,args,data.epoch);
      if(!result.ok)throw new Error(result.error.message);
      return result.data;
    };
    for(let i=0;i<199;i++) {
      const row=await call('conversation.new',{});
      await call('conversation.rename',{id:row.id,title:`测试会话 ${i} ${'长'.repeat(90)}`});
    }
  });
  await button('刷新').click();
  await page.waitForFunction(()=>document.querySelectorAll('.session-choice').length===200);
  await input.fill('输入多行草稿\n'.repeat(20));
  for(let i=0;i<20;i++) {
    const ms=await page.evaluate(async index=>{
      const row=document.querySelectorAll('.session-choice')[index];
      const start=performance.now();
      row.click();
      while(row.getAttribute('aria-current')!=='page') {
        if(performance.now()-start>2000) throw Error('会话切换超时');
        await new Promise(resolve=>requestAnimationFrame(resolve));
      }
      return Math.round(performance.now()-start);
    },i);
    times.push(ms);
  }
  assert.ok(times.filter(ms=>ms<=200).length>=19,times.join(','));
  await page.evaluate(()=>document.querySelector('.session-choice[aria-current="page"]').scrollIntoView({block:'center'}));
  await page.locator('.session-row.active .session-popup button').first().click();
  await button('重命名').waitFor();
  await page.keyboard.press('Escape');
  await input.fill('输入多行草稿\n'.repeat(20));
  for (const scale of [1.25,1.5,2]) {
    await app.evaluate(({BrowserWindow},zoom)=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(zoom),scale);
    await page.waitForFunction(()=>[...document.querySelectorAll('.window-title button')].every(el=>el.getBoundingClientRect().right<=innerWidth+1));
    const positions=await page.evaluate(()=>{
      const targets=['.send-button','.window-title button','.composer textarea'];
      return targets.map(s=>{
        const r=document.querySelector(s).getBoundingClientRect();
        return r.top>=0 && r.bottom<=innerHeight+1 && r.left>=0 && r.right<=innerWidth+1;
      });
    });
    assert.ok(positions.every(Boolean),`${scale} ${positions}`);
    await page.keyboard.press('Control+k');
    await page.getByLabel('搜索关键词').fill('测试会话 90');
    await page.getByRole('dialog').getByRole('button',{name:/测试会话 90/}).waitFor();
    await page.keyboard.press('Escape');
    const screenshot = await app.evaluate(async ({BrowserWindow}) => {
      const window=BrowserWindow.getAllWindows()[0];
      return (await window.webContents.capturePage()).toPNG().toString('base64');
    });
    await writeFile(join(evidence,`zoom-${scale}.png`), Buffer.from(screenshot,'base64'));
  }
  await writeFile(join(evidence,'navigation-timings.json'),JSON.stringify(times));
  console.log('200 conversations; 20 switches in ms',times,'zoom 125/150/200% passed');
} catch(error) {
  await page.screenshot({path:join(evidence,'layout-error.png')});
  throw error;
} finally {
  await app.close();
  await rm(home,{recursive:true,force:true});
}
