const {setTimeout:delay}=require('node:timers/promises');
const {failure}=require('./browser-session.cjs');

async function captureViewport(contents, guard, signal) {
  for (let attempt=0;attempt<2;attempt++) {
    guard();
    const deadline=new AbortController();
    let image;
    const throttled=contents.getBackgroundThrottling();
    try {
      contents.setBackgroundThrottling(false);
      image=await Promise.race([
        contents.capturePage(undefined,{stayHidden:false}),
        delay(1800,null,{signal:deadline.signal}),
      ]).catch(()=>null);
    } finally {
      deadline.abort();
      if (!contents.isDestroyed()) contents.setBackgroundThrottling(throttled);
    }
    guard();
    if (image && !image.isEmpty()) return image;
    if (!attempt) await delay(60,undefined,{signal});
  }
  throw failure('MEDIA_UNAVAILABLE','当前标签未能生成网页图像，请稍后重试。');
}

// Chromium routes the input to one WebContents without activating its OS window.
async function clickTarget(contents, point, guard) {
  const transport=contents.debugger;
  if (transport.isAttached()) throw failure('BROWSER_TARGET_BUSY','当前网页已有输入任务，请稍后重试。');
  try { transport.attach('1.3'); }
  catch { throw failure('BROWSER_TARGET_BUSY','无法连接当前网页的输入目标。'); }
  try {
    guard();
    const options={x:point.x,y:point.y,button:'left',clickCount:1};
    try {
      await transport.sendCommand('Input.dispatchMouseEvent',{...options,type:'mousePressed',buttons:1});
      guard();
      await transport.sendCommand('Input.dispatchMouseEvent',{...options,type:'mouseReleased',buttons:0});
    } catch {
      throw failure('RESULT_UNKNOWN','网页输入已开始，未能确认完成。请检查原页面后继续。');
    }
  } finally {
    if (transport.isAttached()) transport.detach();
  }
}

module.exports={captureViewport,clickTarget};
