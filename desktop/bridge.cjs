const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');

const MAX_FRAME = 32 * 1024 * 1024;

class Bridge {
  constructor(executable, args, options, event, disconnect) {
    this.pending = new Map();
    this.child = spawn(executable, args, {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], ...options,
    });
    this.child.once('error', () => this.end(disconnect));
    this.child.once('exit', () => this.end(disconnect));
    this.child.stdin.on('error', () => this.end(disconnect));
    const lines = createInterface({ input: this.child.stdout });
    const fragments=[];
    lines.on('line', (line) => {
      if (this.closed) return;
      try {
        if (Buffer.byteLength(line) > MAX_FRAME) throw new Error();
        let value = JSON.parse(line);
        if (typeof value.fragment==='string') {
          fragments.push(value.fragment);
          if (!value.last) return;
          value=JSON.parse(fragments.join(''));
          fragments.length=0;
        }
        if (value.event) {
          event(value);
          return;
        }
        const waiter = this.pending.get(value.request_id);
        if (waiter) {
          this.pending.delete(value.request_id);
          clearTimeout(waiter.timer);
          waiter.resolve(value.result);
        }
      } catch {
        this.child.kill();
        this.end(disconnect);
      }
    });
  }

  send(method, params = {}, epoch = 0) {
    if (this.closed) return Promise.reject(new Error('本地服务连接已关闭。'));
    if (this.pending.size >= 64) return Promise.reject(new Error('本地请求过多，请稍后重试。'));
    const request_id = randomUUID();
    const line = JSON.stringify({ version: 1, method, params, epoch, request_id }) + '\n';
    if (Buffer.byteLength(line) > MAX_FRAME) return Promise.reject(new Error('请求过大。'));
    return new Promise((resolve, reject) => {
      const providerCall=['provider.models','extensions.media'].includes(method);
      const timer = providerCall ? null : setTimeout(() => {
        this.pending.delete(request_id);
        reject(new Error('本地服务响应超时。'));
      }, 360000);
      this.pending.set(request_id, { resolve, reject, timer });
      this.child.stdin.write(line, 'utf8');
    });
  }

  end(onEnd) {
    if (this.closed) return;
    this.closed = true;
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error('本地服务连接中断。'));
    }
    this.pending.clear();
    onEnd();
  }

  close() {
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill(), 3000);
    timer.unref();
  }
}

module.exports = { Bridge };
