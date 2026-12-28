const assert=require('node:assert/strict');
const {test}=require('node:test');
const {BrowserSession}=require('../desktop/browser-session.cjs');
const {maskBitmap}=require('../desktop/evidence.cjs');

function fixture() {
  const view={webContents:{}};
  const browser={view,bounds:{},window:{isVisible:()=>true,isMinimized:()=>false}};
  let current={id:'tab-1',generation:4,interaction:2,read:true,chrome:true,chromeGeneration:1};
  const control={browser,grant:()=>current,foreground:()=>true,state:'running'};
  return {browser,control,session:new BrowserSession(control),current};
}

test('browser session checks current target, permission and pause independently of visibility',()=>{
  const {browser,control,session,current}=fixture();
  const grant={...current}, page={tab_id:'tab-1',sequence:4};
  assert.equal(session.check(grant,{page}),current);
  current.interaction++;
  assert.throws(()=>session.check(grant,{page}),{code:'STALE_TARGET'});
  assert.equal(session.check(grant,{page,interaction:false}),current);
  current.generation++;
  assert.throws(()=>session.check(grant,{page,interaction:false}),{code:'STALE_TARGET'});
  current.chromeGeneration++;
  assert.throws(()=>session.check(grant),{code:'PERMISSION_DENIED'});
  control.state='paused';
  assert.throws(()=>session.check(current),{code:'BROWSER_PAUSED'});
  control.state='running';
  browser.bounds=null;
  assert.equal(session.check(current),current);
});

test('local waits are event driven and clean up after receipt, timeout or cancel',async()=>{
  const {session,browser}=fixture();
  const wait=session.wait(()=>session.humanInput || undefined,500);
  session.input({}, {type:'mouseUp',button:'left'});
  assert.equal(session.humanInput,0);
  session.input(browser.view.webContents,{type:'mouseUp',button:'left'});
  assert.equal(await wait,1);
  assert.equal(await session.wait(()=>undefined,20),undefined);
  const abort=new AbortController();
  const stopped=session.wait(()=>undefined,500,abort.signal);
  abort.abort();
  await assert.rejects(stopped,{code:'CANCELLED'});
  assert.equal(session.events.listenerCount('change'),0);
});

test('successive player events wake old frames, are coalesced and do not consume the next turn',async()=>{
  const {session,browser,current,control}=fixture();
  const emit=()=>session.input(browser.view.webContents,{type:'mouseUp',button:'left'});
  const page=()=>({tab_id:'tab-1',sequence:4,input_sequence:session.humanInput});
  session.dispatching=true;
  emit();
  session.dispatching=false;
  assert.equal(session.humanInput,0);
  for(let i=0;i<4;i++){
    const changed=session.watchInput(current,page());
    emit();
    assert.equal((await changed).event,'user_input');
  }
  const quiet=session.quiet(current,page());
  emit();
  assert.equal((await quiet).event,'settled');
  assert.equal(session.humanInput,5);
  const abort=new AbortController();
  const watching=session.watchInput(current,page(),abort.signal);
  abort.abort();
  await assert.rejects(watching,{code:'CANCELLED'});
  const pause=session.watchInput(current,page());
  control.state='paused';
  session.invalidate();
  await assert.rejects(pause,{code:'BROWSER_PAUSED'});
  assert.equal(session.events.listenerCount('change'),0);
});

test('opaque masks replace pixels and reject out-of-bounds rectangles',()=>{
  const original=Buffer.alloc(4*4*4,200);
  const copy=maskBitmap(Buffer.from(original),4,4,[[1,1,2,1]]);
  assert.deepEqual([...copy.subarray(20,28)],[0,0,0,255,0,0,0,255]);
  assert.deepEqual([...copy.subarray(16,20)],[200,200,200,200]);
  assert.deepEqual([...original.subarray(20,24)],[200,200,200,200]);
  assert.throws(()=>maskBitmap(Buffer.from(original),4,4,[[3,3,2,2]]),/超出/);
});
