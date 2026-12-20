import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import path from 'node:path';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

export class PythonRpc extends EventEmitter {
  private nextId = 1;
  private buffer = '';
  private pending = new Map<string, PendingRequest>();
  private uiHandler: ((method: string, params: any) => Promise<any>) | null = null;

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    super();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.accept(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => console.error(`[python] ${chunk.trimEnd()}`));
    child.on('error', (error) => this.failAll(error));
    child.on('exit', (code) => {
      if (code !== 0) this.failAll(new Error(`Python 后端退出，代码 ${code}`));
    });
  }

  static launch(rootDirectory: string, dataDirectory: string, resourceDirectory?: string): PythonRpc {
    const localPython = path.join(rootDirectory, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const python = process.env.DAYS_COM_PYTHON || (existsSync(localPython) ? localPython : (process.platform === 'win32' ? 'python' : 'python3'));
    const backend = path.join(rootDirectory, 'backend');
    const source = path.join(backend, 'src');
    const bundledBackend = resourceDirectory ? path.join(resourceDirectory, 'backend', 'dayscom-backend.exe') : '';
    const bundledFfmpeg = resourceDirectory ? path.join(resourceDirectory, 'ffmpeg', 'bin', 'ffmpeg.exe') : path.join(rootDirectory, 'ffmpeg', 'bin', 'ffmpeg.exe');
    const environment = {
      ...process.env,
      DAYS_COM_DATA_DIR: dataDirectory,
      ...(existsSync(bundledFfmpeg) ? { DAYS_COM_FFMPEG: bundledFfmpeg } : {}),
    };
    const child = bundledBackend && existsSync(bundledBackend)
      ? spawn(bundledBackend, [], { cwd: path.dirname(bundledBackend), env: environment, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      : spawn(python, ['-u', '-m', 'dayscom.rpc.stdio_server'], {
          cwd: backend,
          env: { ...environment, PYTHONPATH: [source, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
          stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });
    return new PythonRpc(child);
  }

  setUiHandler(handler: (method: string, params: any) => Promise<any>): void {
    this.uiHandler = handler;
  }

  request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = `rpc_${this.nextId++}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (error) => {
        if (error) {
          this.pending.delete(id);
          reject(error);
        }
      });
    });
  }

  close(): void {
    this.child.stdin.end();
    if (!this.child.killed) this.child.kill();
  }

  private accept(chunk: string): void {
    this.buffer += chunk;
    while (true) {
      const end = this.buffer.indexOf('\n');
      if (end < 0) break;
      const line = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end + 1);
      if (!line) continue;
      try {
        const message = JSON.parse(line);
        if (message.method === 'chat.event') this.emit('chat-event', message.params);
        else if (message.method && message.id && this.uiHandler) {
          void this.uiHandler(message.method, message.params).then((result) => {
            this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
          }).catch((error) => {
            this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { message: error.message } })}\n`);
          });
        }
        if (message.id && this.pending.has(message.id)) {
          const request = this.pending.get(message.id)!;
          this.pending.delete(message.id);
          if (message.error) {
            const error = new Error(message.error.message) as Error & { code?: string };
            error.code = message.error.data?.code || 'rpc_error';
            request.reject(error);
          } else request.resolve(message.result);
        }
      } catch (error) {
        console.error('无法解析 Python 响应', error);
      }
    }
  }

  private failAll(error: Error): void {
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }
}
