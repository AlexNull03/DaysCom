const { test }=require('node:test');
const assert=require('node:assert/strict');
const { mkdtemp, stat, rm }=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const { execFile }=require('node:child_process');
const run=require('node:util').promisify(execFile);
const { VideoSource }=require('../desktop/media.cjs');

test('prepare exact duration under the configured provider byte ceiling',async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'dayscom-media-budget-'));
  const root=path.join(__dirname,'..','ffmpeg','bin');
  const encode=path.join(root,'ffmpeg.exe'),probe=path.join(root,'ffprobe.exe');
  const source=new VideoSource({encode,probe});
  try {
    const input=path.join(folder,'original.mp4'),output=path.join(folder,'short.mp4');
    await run(encode,['-v','error','-f','lavfi','-i','testsrc2=size=1280x720:rate=24','-t','6',
      '-c:v','libx264','-crf','12','-threads','2',input],{windowsHide:true});
    const opened=await source.open(input,1),limit=380000;
    assert.ok((await stat(input)).size>limit);
    const r=await source.export({id:opened.id,kind:'clip',start:1000,end:5000,maxBytes:limit},1,output);
    assert.ok(Math.abs(r.duration-4000)<=200);
    assert.ok((await stat(output)).size<limit);
    const {keep,lookup}=require('../desktop/evidence.cjs');
    const store=[folder,'a'.repeat(32),'b'.repeat(32)];
    const previews=[];
    for(let i=0;i<26;i++) previews.push(await keep(...store,output));
    assert.equal(new Set(previews).size,26);
    for(const id of [previews[0],previews.at(-1)]){
      assert.equal((await stat(await lookup(...store,id))).size,(await stat(output)).size);
    }
    await assert.rejects(source.export({id:opened.id,kind:'clip',start:0,end:5000,maxBytes:30000},1,path.join(folder,'refused.mp4')),
      {code:'RESOURCE_LIMIT'});
  } finally {
    source.close();
    await rm(folder,{recursive:true,force:true});
  }
});
