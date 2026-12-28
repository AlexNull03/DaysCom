import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import { _electron as electron } from 'playwright';

const root=path.dirname(fileURLToPath(new URL('../package.json',import.meta.url)));
const home=await mkdtemp(path.join(tmpdir(),'dayscom-target-'));
const server=createServer((_req,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end('<title>后台浏览测试</title><style>html{scrollbar-width:none}</style><body style="background:#244868;color:white">' +
    '<button onclick="if(event.isTrusted){this.textContent=String(Number(this.textContent)+1)}">0</button>' +
    '<p>VISIBLE-SHARE-MARKER</p><p style="margin-top:2200px">PAGE-SHARE-MARKER</p>' +
    '<script>globalThis.keys=[];for(const kind of ["keydown","keyup"])document.addEventListener(kind,e=>{if(e.isTrusted)keys.push(kind+":"+e.code)});</script></body>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url='http://127.0.0.1:'+server.address().port;
let workbench,cover;
try {
  await mkdir(path.join(home,'guest'));
  const runner=path.join(home,'workbench.cjs');
  await writeFile(runner,`
const {app,BrowserWindow}=require('electron');
const {DatabaseSync}=require('node:sqlite');
const {Browser}=require(${JSON.stringify(path.join(root,'desktop/browser.cjs'))});
app.setPath('userData',${JSON.stringify(path.join(home,'shell'))});
app.whenReady().then(async()=>{
  const window=new BrowserWindow({x:80,y:70,width:800,height:620});
  const preferences=new DatabaseSync(${JSON.stringify(path.join(home,'guest','browser.db'))});
  preferences.exec("CREATE TABLE settings(name TEXT PRIMARY KEY,value TEXT); INSERT INTO settings VALUES('ai_read','on')");
  preferences.close();
  const browser=new Browser(window,${JSON.stringify(home)},'guest',()=>{});
  app.on('before-quit',()=>browser.dispose());
  await browser.action('bounds',{bounds:{x:0,y:55,width:770,height:510}});
  await browser.action('go',{text:${JSON.stringify(url)}});
  browser.control.change('start');
  global.windowUnderTest=window;
  global.browserUnderTest=browser;
  await window.loadURL('data:text/html,DaysCom test shell');
});
`);
  workbench=await electron.launch({args:[runner]});
  for (let n=0;n<50;n++) {
    if (await workbench.evaluate(()=>Boolean(global.browserUnderTest))) break;
    await new Promise(resolve=>setTimeout(resolve,80));
  }
  assert.ok(await workbench.evaluate(()=>Boolean(global.browserUnderTest)));
  const evaluate=async mode=>workbench.evaluate(async ({nativeImage},mode)=>{
    const browser=global.browserUnderTest;
    const window=global.windowUnderTest;
    const control=browser.control;
    const runId='hidden-'+mode;
    const grant=control.grant();
    const invoke=(action,target='',value='')=>control.run({run_id:runId,grant,args:{action,target,value}});
    if (mode==='detached') await browser.action('bounds',{bounds:null});
    if (mode==='minimized') window.minimize();
    const started=performance.now();
    const image=await control.capture(grant,'png',null);
    const captureMs=Math.round(performance.now()-started);
    const png=nativeImage.createFromBuffer(image.bytes);
    const {width,height}=png.getSize();
    const pixel=[...png.crop({x:width-10,y:height-10,width:1,height:1}).toBitmap().subarray(0,3)];
    const before=await invoke('observe');
    const target=before.controls.find(item=>item.role==='button');
    await invoke('click',target.target);
    const after=await invoke('observe');
    control.finish(runId);
    return {pixel,captureMs,focused:window.isFocused(),attached:!!browser.view,button:after.controls.find(item=>item.role==='button').target};
  },mode);
  const rejected=await workbench.evaluate(async()=>{
    const browser=global.browserUnderTest;
    const control=browser.control,wc=browser.view.webContents,run_id='stale-controls',grant=control.grant();
    const invoke=(action,target='')=>control.run({run_id,grant,args:{action,target,value:''}});
    const first=(await invoke('observe')).controls[0].target;
    await wc.executeJavaScript("document.querySelector('button').replaceWith(document.querySelector('button').cloneNode(true))");
    const replaced=await invoke('click',first).catch(error=>error.code);
    const second=(await invoke('observe')).controls[0].target;
    await wc.executeJavaScript("document.body.insertAdjacentHTML('beforeend','<div id=cover style=position:fixed;inset:0></div>')");
    const obscured=await invoke('click',second).catch(error=>error.code);
    await wc.executeJavaScript("document.querySelector('#cover').remove()");
    control.finish(run_id);
    return {replaced,obscured};
  });
  assert.deepEqual(rejected,{replaced:'STALE_TARGET',obscured:'TARGET_OBSCURED'});
  const visible=await evaluate('visible');
  assert.deepEqual(visible.pixel,[104,72,36]);
  assert.match(visible.button,/:1$/);

  const coverEntry=path.join(home,'cover.cjs');
  await writeFile(coverEntry,`
const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(home,'cover-profile'))});
app.whenReady().then(async()=>{
  global.cover=new BrowserWindow({x:0,y:0,width:940,height:720,alwaysOnTop:true});
  await global.cover.loadURL('data:text/html,<body style="background:%23ff00ff">Cover</body>');
  global.cover.show();
  global.cover.focus();
});
`);
  cover=await electron.launch({args:[coverEntry]});
  await cover.firstWindow();
  for (let n=0;n<25;n++) {
    if (await cover.evaluate(()=>global.cover.isFocused())) break;
    await new Promise(resolve=>setTimeout(resolve,80));
  }
  assert.ok(await cover.evaluate(()=>global.cover.isFocused()));
  const covered=await evaluate('covered');
  assert.deepEqual(covered.pixel,visible.pixel);
  assert.match(covered.button,/:2$/);
  assert.equal(covered.focused,false);
  const minimized=await evaluate('minimized');
  assert.deepEqual(minimized.pixel,visible.pixel);
  assert.match(minimized.button,/:3$/);
  assert.equal(minimized.focused,false);
  const detached=await evaluate('detached');
  assert.deepEqual(detached.pixel,visible.pixel);
  assert.match(detached.button,/:4$/);
  assert.equal(detached.attached,false);
  assert.equal(detached.focused,false);
  assert.ok(await cover.evaluate(()=>global.cover.isFocused()));
  const frameworkRun=await workbench.evaluate(async()=>{
    const control=global.browserUnderTest.control;
    const grant=control.grant(),runId='browser-use-real';
    global.browserFrameworkRequest=driver=>control.framework.handle({driver,grant,run_id:runId,signal:new AbortController().signal});
    return global.browserFrameworkRequest({command:'page'});
  });
  const python=process.env.DAYSCOM_PYTHON || path.join(root,'.dayscom-venv','Scripts','python.exe');
  const worker=spawn(python,['-I','-S','-B','-u','-X','utf8',path.join(root,'service/dayscom/browser_use_worker.py'),
    path.join(root,'artifacts/browser-use/runtime')],{cwd:home,env:{...process.env,BH_HOME:path.join(home,'harness')},
    windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:worker.stdout})[Symbol.asyncIterator]();
  const write=data=>worker.stdin.write(JSON.stringify(data)+'\n');
  const next=async()=>JSON.parse((await lines.next()).value);
  try {
    assert.deepEqual(await next(),{ready:true});
    const run=async(action,target=null,expected=frameworkRun.page)=>{
      write({action,target,value:''});
      for (;;) {
        const message=await next();
        if (!message.cdp) {
          assert.ifError(message.error);
          return message.result;
        }
        const reply=await workbench.evaluate(async (_electron,driver)=>{
          try { return await global.browserFrameworkRequest(driver); }
          catch (error) { return {error:error.message}; }
        },{command:'cdp',expected,method:message.cdp,params:message.params});
        write(reply);
      }
    };
    const largeBytes=await workbench.evaluate(async(_electron,expected)=>{
      const browser=global.browserUnderTest;
      const wc=browser.tabs.get(browser.id).view.webContents;
      await wc.executeJavaScript(`{
        const sample=document.createElement('section');
        sample.id='large-sample';
        for (let i=0;i<850;i++) {
          const button=document.createElement('button');
          button.textContent='Sample item '+i;
          sample.append(button);
        }
        document.body.append(sample);
      }`);
      try {
        const {payload}=await global.browserFrameworkRequest({command:'cdp',expected,
          method:'Accessibility.getFullAXTree',params:{}});
        return Buffer.byteLength(JSON.stringify(payload));
      } finally {
        await wc.executeJavaScript("document.querySelector('#large-sample').remove()");
      }
    },frameworkRun.page);
    assert.ok(largeBytes>850*1024);
    console.log('Browser Use accessibility response bytes:',largeBytes);
    const state=await run('observe');
    const node=/\[(\d+)\] button[^\n]*4/.exec(state);
    assert.ok(node,state);
    await run('click',Number(node[1]));
    assert.match(await run('observe'),/button[^\n]*5/);
    const scaled=await workbench.evaluate(async()=>{
      const browser=global.browserUnderTest,control=browser.control,runId='browser-use-real';
      const grant=control.grant();
      await global.browserFrameworkRequest({command:'close'});
      const wc=browser.tabs.get(browser.id).view.webContents;
      const shot=await control.capture(grant,'png',runId,{provisional:true});
      const {id,width,height}=shot.vision;
      const sample={id,width:Math.floor(width/2),height:Math.floor(height/2)};
      await control.acceptImage(runId,id,grant,shot.page,sample);
      const point=await wc.executeJavaScript(`(()=>{
        const rect=document.querySelector('button').getBoundingClientRect();
        return [(rect.left+rect.width/2)/innerWidth,(rect.top+rect.height/2)/innerHeight];
      })()`);
      const value=`${Math.round(point[0]*sample.width)},${Math.round(point[1]*sample.height)}`;
      const request={run_id:runId,grant,args:{action:'visual_click',target:id,value}};
      await control.run(request);
      let reused,stale;
      try { await control.run(request); }
      catch (error) { reused=error.code; }
      const next=await control.capture(grant,'png',runId,{provisional:true});
      await wc.executeJavaScript('scrollTo(0,400)');
      try { await control.acceptImage(runId,next.vision.id,grant,next.page); }
      catch (error) { stale=error.code; }
      await wc.executeJavaScript('scrollTo(0,0)');
      return {reused,stale,button:await wc.executeJavaScript("document.querySelector('button').textContent")};
    });
    assert.deepEqual(scaled,{reused:'VISUAL_TARGET_STALE',stale:'VISUAL_TARGET_STALE',button:'6'});
    const final=await workbench.evaluate(async()=>{
      const browser=global.browserUnderTest,control=browser.control;
      const old=browser.id;
      await global.browserFrameworkRequest({command:'workspace',action:'chrome_new',target:'',value:''});
      const created=browser.id!==old && browser.tabs.size===2;
      await global.browserFrameworkRequest({command:'workspace',action:'chrome_switch',target:old,value:''});
      const web=browser.tabs.get(old).view.webContents;
      const key=global.browserFrameworkRequest({command:'key',expected:control.publicPage(),key:'ArrowLeft',hold_ms:350})
        .catch(error=>error.code);
      for (let i=0;i<25 && !(await web.executeJavaScript('keys.length'));i++) {
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      control.change('pause');
      await key;
      for (let i=0;i<20 && (await web.executeJavaScript('keys.length'))<2;i++) {
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      const keys=await web.executeJavaScript('keys');
      let denied;
      try { await global.browserFrameworkRequest({command:'key',expected:control.publicPage(),key:'Space'}); }
      catch (error) { denied=error.code; }
      control.change('resume');
      control.finish('browser-use-real');
      control.change('disable');
      const scope=browser.snapshot().shareScope;
      const observe=runId=>control.run({run_id:runId,grant:control.grant(),args:{action:'observe',target:'',value:''}});
      const visible=await observe('viewport-scope');
      control.finish('viewport-scope');
      await browser.action('control',{command:'share_scope',scope:'page'});
      const page=await observe('page-scope');
      control.finish('page-scope');
      await browser.action('control',{command:'share_scope',scope:'none'});
      return {created,denied,scope,keys,visible:visible.text,page:page.text,none:control.grant()===null};
    });
    assert.equal(final.created,true);
    assert.equal(final.denied,'BROWSER_PAUSED');
    assert.deepEqual(final.keys,['keydown:ArrowLeft','keyup:ArrowLeft']);
    assert.equal(final.scope,'viewport');
    assert.match(final.visible,/VISIBLE-SHARE-MARKER/);
    assert.doesNotMatch(final.visible,/PAGE-SHARE-MARKER/);
    assert.match(final.page,/PAGE-SHARE-MARKER/);
    assert.equal(final.none,true);
    assert.ok(await cover.evaluate(()=>global.cover.isFocused()));
    console.log('Browser Use AX observed and clicked the same detached tab, switched tabs, and honored pause and share scope.');
    if (process.argv.includes('--public')) {
      await workbench.evaluate(()=>{
        const browser=global.browserUnderTest,control=browser.control;
        const videoHost='interactive-examples.mdn.mozilla.net';
        const allowed=['standardebooks.org','www.chiark.greenend.org.uk',videoHost];
        browser.session.webRequest.onBeforeRequest((details,respond)=>{
          const url=new URL(details.url);
          const video=url.hostname===videoHost && /\/media\/cc0-videos\/flower\.mp4$/.test(url.pathname);
          respond({cancel:!allowed.includes(url.hostname) || (details.resourceType==='media' && !video)});
        });
        control.change('start');
        const grant=control.grant(),runId='browser-use-public';
        global.browserFrameworkRequest=driver=>control.framework.handle({driver,grant,run_id:runId,signal:new AbortController().signal});
        global.browserPublicObserve=()=>control.run({run_id:runId,grant,args:{action:'observe',target:'',value:''}});
      });
      const open=value=>workbench.evaluate(async (_electron,value)=>{
        const request=global.browserFrameworkRequest;
        await request({command:'workspace',action:'chrome_address',target:'',value});
        return (await request({command:'page'})).page;
      },value);
      let failures=0;
      const publicCheck=async(name,check)=>{
        try {
          await check();
          console.log(name+': passed');
        } catch (error) {
          failures++;
          const page=await workbench.evaluate(()=>global.browserUnderTest.control.publicPage());
          console.error(name+': '+error.message.split('\n')[0],{loading:page.loading,failed:page.failed});
        }
      };
      await publicCheck('Standard Ebooks public novel chapter',async()=>{
        const novel=await open('https://standardebooks.org/ebooks/lewis-carroll/alices-adventures-in-wonderland/john-tenniel/text/chapter-1');
        assert.match(await run('observe',null,novel),/Alice/i);
      });
      await publicCheck('Fifteen public puzzle and generic key input',async()=>{
        const game=await open('https://www.chiark.greenend.org.uk/~sgtatham/puzzles/js/fifteen.html');
        assert.match(await run('observe',null,game),/Fifteen/i);
        const changed=await workbench.evaluate(async (_electron,expected)=>{
          const wc=global.browserUnderTest.tabs.get(expected.tab_id).view.webContents;
          const getState=()=>wc.executeJavaScript(`(()=>{
            const canvas=[...document.querySelectorAll('canvas')].find(c=>c.offsetWidth && c.offsetHeight);
            return {width:canvas?.width,height:canvas?.height,count:document.querySelectorAll('canvas').length,
              content:canvas?.toDataURL(),ready:document.readyState,inputs:window.testInputEvents};
          })()`);
          let frame=await getState();
          for(let attempt=0;attempt<100 && (!frame.content || frame.ready!=='complete');attempt++) {
            await new Promise(resolve=>setTimeout(resolve,100));
            frame=await getState();
          }
          const {content,...diagnostic}=frame;
          if(!content) return {...diagnostic,changed:false};
          await wc.executeJavaScript(`window.testInputEvents=0;
            window.addEventListener('keydown',event=>{if (event.isTrusted) window.testInputEvents++;},true);
            [...document.querySelectorAll('canvas')].find(c=>c.offsetWidth && c.offsetHeight)?.focus();`);
          for (const key of ['ArrowLeft','ArrowUp','ArrowRight','ArrowDown']) {
            const initial=await getState();
            await global.browserFrameworkRequest({command:'key',expected,key});
            for(let attempt=0;attempt<10;attempt++){
              await new Promise(resolve=>setTimeout(resolve,100));
              const state=await getState();
              if (state.inputs>initial.inputs && state.content && initial.content!==state.content) {
                return {...diagnostic,inputs:state.inputs,changed:true};
              }
            }
          }
          return {...diagnostic,inputs:(await getState()).inputs,changed:false};
        },game);
        console.log('Puzzle input and visible canvas:',changed);
        assert.equal(changed.changed,true);
      });
      await publicCheck('MDN public CC0 video player',async()=>{
        await open('https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4');
        let observed;
        for (let attempt=0;attempt<15;attempt++) {
          observed=await workbench.evaluate(()=>global.browserPublicObserve());
          if (observed.player?.duration>0) break;
          await new Promise(resolve=>setTimeout(resolve,180));
        }
        assert.ok(observed.player?.duration>0);
      });
      assert.equal(failures,0,'A public page could not be verified.');
    }
  } finally {
    if (worker.exitCode===null) {
      const exited=once(worker,'exit');
      worker.stdin.end();
      await exited;
    }
  }
  console.log('Chromium capture ms (visible, covered, minimized, detached):',
    visible.captureMs,covered.captureMs,minimized.captureMs,detached.captureMs);
} finally {
  await cover?.close();
  await workbench?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  const resolved=path.resolve(home);
  if (path.dirname(resolved)===path.resolve(tmpdir()) && path.basename(resolved).startsWith('dayscom-target-')) {
    await rm(resolved,{recursive:true,force:true,maxRetries:6,retryDelay:200});
  }
}
