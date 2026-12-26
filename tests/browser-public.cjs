// Optional live check. Uses an empty, throwaway Electron profile and no model.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');
const { Browser } = require('../desktop/browser.cjs');

// Run with node so profile removal happens after Electron has released its files.
if (!process.versions.electron) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dayscom-public-'));
  try {
    const result = require('node:child_process').spawnSync(require('electron'),
      [__filename, ...process.argv.slice(2)], {stdio:'inherit', timeout:65000,
        env:{...process.env, DAYSCOM_PUBLIC_TEST:folder}});
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(folder, {recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
  return;
}
const home = process.env.DAYSCOM_PUBLIC_TEST;
assert.ok(home && path.dirname(home)===os.tmpdir() && path.basename(home).startsWith('dayscom-public-'));
app.setPath('userData', home);
app.commandLine.appendSwitch('mute-audio');
const deadline = setTimeout(() => app.exit(2), 50000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1320, height: 910 });
  fs.mkdirSync(path.join(home, 'guest'));
  const browser = new Browser(win, home, 'guest', () => {});
  try {
    browser.bounds = {x:0, y:42, width:1320, height:868};
    browser.session.webRequest.onBeforeRequest((info, done) => {
      const url = new URL(info.url);
      const allowed = ['4399.com', '5054399.com'].some(d => url.hostname===d || url.hostname.endsWith('.'+d));
      done({cancel: !allowed || info.resourceType==='media' || /[.](?:mp3|wav|ogg|aac|m4a|mp4|webm|flac|swf)$/i.test(url.pathname) ||
        (info.resourceType==='mainFrame' && !['/flash/4406.htm','/flash/4406_3.htm'].includes(url.pathname))});
    });
    const control = browser.control;
    control.change('start');
    const grant = control.grant();
    const run = (action, target='', value='') => control.run({run_id:'public',grant,args:{action,target,value}});
    await run('chrome_address','','https://www.4399.com/flash/4406.htm');
    const wc = browser.view.webContents;
    const inspect = async () => {
      for (let i=0;i<5;i++) {
        try { return await run('observe'); }
        catch (error) { if (error.code!=='PAGE_LOADING') throw error; }
      }
      throw new Error('Page load timeout');
    };
    let entry, snapshot;
    for (let i=0; i<4 && !entry; i++) {
      const page = snapshot = await inspect();
      entry = page.controls.find(c => c.target.includes('进入游戏'));
      console.log('visible controls',page.controls.length,'image entry',!!entry,'unnamed links',page.controls.filter(c=>c.hint).length);
      if (!entry) { await run('scroll','','down'); await wait(400); }
    }
    assert.ok(entry, 'No public game entry was visible');
    if (process.argv.includes('--visual')) {
      const link = snapshot.controls.find(c => c.hint && Math.abs(c.x-entry.x)<90 && c.y>entry.y);
      assert.ok(link,'Missing unlabeled link below the preview');
      const {vision} = await control.capture(control.captureGrant(grant,'public'),'png','public');
      const x=Math.floor(link.x * vision.width / snapshot.viewport.width);
      const y=Math.floor(link.y * vision.height / snapshot.viewport.height);
      const reply=await run('visual_click',vision.id,x+','+y);
      assert.equal(reply.hit,'control');
    } else {
      await run('click',entry.target);
    }
    for (let i=0; i<60 && !wc.getURL().endsWith('/flash/4406_3.htm'); i++) await wait(150);
    assert.equal(new URL(wc.getURL()).pathname,'/flash/4406_3.htm');
    await inspect();
    console.log('Public entry navigated and re-observed in isolated Chromium.');
  } finally {
    browser.dispose();
    win.destroy();
  }
}).then(()=>app.exit(0), error => {
  console.error(error.code || 'ERROR', error.message.slice(0,130));
  app.exit(1);
}).finally(()=>clearTimeout(deadline));
