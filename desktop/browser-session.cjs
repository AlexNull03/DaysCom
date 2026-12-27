const {EventEmitter}=require('node:events');
const {performance}=require('node:perf_hooks');


function failure(code,message) {
  return Object.assign(new Error(message),{code});
}

class BrowserSession {
  constructor(control) {
    this.control=control;
    this.turns=new Map();
    this.events=new EventEmitter();
    this.humanInput=0;
  }

  turn(id) {
    if (!this.turns.has(id)) this.turns.set(id,{frame:null,observation:null});
    return this.turns.get(id);
  }

  finish(id) {
    this.turns.delete(id);
    this.changed();
  }

  invalidate() {
    for (const turn of this.turns.values()) {
      turn.frame=null;
      turn.observation=null;
    }
    this.changed();
  }

  changed() { this.events.emit('change'); }

  input(contents, event) {
    const pointer=event.type==='mouseUp' && event.button==='left';
    const key=event.type==='keyUp' && !event.control && !event.meta && !event.alt &&
      !['Shift','Control','Meta','Alt'].includes(event.key);
    if (!(pointer || key) || this.dispatching ||
        !this.control.foreground() || contents!==this.control.browser.view?.webContents) return;
    this.humanInput++;
    this.changed();
  }

  check(approved, {page,write=false,interaction=true}={}) {
    const control=this.control, browser=control.browser, current=control.grant();
    if (this.control.state==='paused') throw failure('BROWSER_PAUSED','网页操作已暂停。');
    if (!current || browser.disposed || approved.chromeGeneration!==current.chromeGeneration ||
        write && (!approved.chrome || !current.chrome)) throw failure('PERMISSION_DENIED','网页授权已改变。');
    if (interaction && approved.interaction!==undefined && current.interaction!==approved.interaction) {
      throw failure('STALE_TARGET','你已切换或更改页面，本轮没有继续操作。');
    }
    if (page && (current.id!==page.tab_id || current.generation!==page.sequence)) {
      throw failure('STALE_TARGET','活动标签或文档已变化，请重新观察。');
    }
    return current;
  }

  async wait(read, milliseconds, signal) {
    const deadline=performance.now()+milliseconds;
    while (true) {
      if (signal?.aborted) throw failure('CANCELLED','操作已停止。');
      const value=read();
      if (value!==undefined) return value;
      const remaining=deadline-performance.now();
      if (remaining<=0) return undefined;
      await new Promise(resolve=>{
        const done=()=>{
          clearTimeout(timer);
          this.events.off('change',done);
          signal?.removeEventListener('abort',done);
          resolve();
        };
        const timer=setTimeout(done,remaining);
        this.events.once('change',done);
        signal?.addEventListener('abort',done,{once:true});
      });
    }
  }


}

module.exports={BrowserSession,failure};
