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
  browser.session.webRequest.onBeforeRequest(({url, resourceType}, callback) => {
    const {origin, pathname} = new URL(url);
    callback({cancel: origin !== 'https://gomoku.plyyard.com' ||
      resourceType === 'media' || /\.(?:mp3|wav|ogg|aac|m4a|mp4|webm|flac)(?:$|\/)/i.test(pathname)});
  });
  try {
    browser.bounds = {x:0, y:42, width:1320, height:868};
    const control=browser.control;
    control.change('start');
    const grant=control.grant();
    const run=(action,target='',value='')=>control.run({run_id:'public',grant,args:{action,target,value}});
    await run('chrome_address','','https://gomoku.plyyard.com/zh/board/');
    const wc=browser.view.webContents;
    const info=await run('observe');
    assert.match(info.title,/五子棋/);
    const start=await run('board_read');
    assert.ok(start.available && !start.black.length && !start.white.length);
    const black=await run('board_play',start.board_id,'H8');
    assert.deepEqual(black.black,['H8']);
    console.log('Local board opening verified',black.cell);
    const {readGrid}=require('../desktop/board-grid.cjs');
    const {nativeImage}=require('electron');
    for (const [white,next] of [['I9','H7'],['I10','H9'],['I11','H10']]) {
      await wait(350);
      const rect=await wc.executeJavaScriptInIsolatedWorld(999,[{code:`(()=>{
        const box=document.querySelector('canvas').getBoundingClientRect();
        return {left:box.left,top:box.top,size:box.width,viewWidth:innerWidth};
      })()`}]);
      const png=(await wc.capturePage()).toPNG();
      const w=png.readUInt32BE(16),h=png.readUInt32BE(20),scale=w/rect.viewWidth;
      const grid=readGrid(nativeImage.createFromBuffer(png).toBitmap(),w,h,{
        left:Math.round(rect.left*scale),top:Math.round(rect.top*scale),size:Math.round(rect.size*scale)});
      assert.ok(grid);
      const pending=control.waitForInput(grant,'public',8);
      await wait(200);
      const point=grid.points[white];
      for (const type of ['mouseDown','mouseUp']) {
        wc.sendInputEvent({type,x:Math.round(point.x/scale),y:Math.round(point.y/scale),button:'left',clickCount:1});
      }
      assert.equal((await pending).status,'ready');
      const fresh=await run('board_read');
      assert.ok(fresh.white.includes(white));
      const reply=await run('board_play',fresh.board_id,next);
      assert.ok(reply.verified && reply.black.includes(next) && reply.white.includes(white));
      console.log('Observed both moves',white,next);
    }
  } finally {
    browser.dispose();
    win.destroy();
  }
}).then(()=>app.exit(0), error => {
  console.error(error.code || 'ERROR', error.message.slice(0,130));
  app.exit(1);
}).finally(()=>clearTimeout(deadline));
