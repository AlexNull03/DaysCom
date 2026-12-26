import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import { _electron as electron } from 'playwright';

const root=path.dirname(fileURLToPath(new URL('../package.json',import.meta.url)));
const home=await mkdtemp(path.join(tmpdir(),'dayscom-target-'));
const server=createServer((_req,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end('<title>后台浏览测试</title><body style="background:#244868;color:white">' +
    '<button onclick="if(event.isTrusted){this.textContent=String(Number(this.textContent)+1)}">0</button></body>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url='http://127.0.0.1:'+server.address().port;
let workbench,cover;
try {
  await mkdir(path.join(home,'guest'));
  const runner=path.join(home,'workbench.cjs');
  await writeFile(runner,`
const {app,BrowserWindow}=require('electron');
const {Browser}=require(${JSON.stringify(path.join(root,'desktop/browser.cjs'))});
app.setPath('userData',${JSON.stringify(path.join(home,'shell'))});
app.whenReady().then(async()=>{
  const window=new BrowserWindow({x:80,y:70,width:800,height:620});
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
