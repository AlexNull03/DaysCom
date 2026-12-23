const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { copyFile, mkdtemp, realpath, rm, stat } = require('node:fs/promises');
const { constants } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');

const FORMATS = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.ogv': 'video/ogg',
};
const ID = /^[a-z0-9-]{36}$/;
const MAX_SIZE = 64 * 1024 ** 3;
const MAX_OUTPUT_BYTES = 32 * 1024 ** 2;

function execute(executable, args, { timeout = 15000, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], signal,
    });
    let text = '', cause;
    const timer = setTimeout(() => { cause = '处理超时。请缩短片段或更换源文件。'; child.kill(); }, timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', data => {
      if (text.length + data.length > 65536) {
        cause = '媒体元数据超过可处理上限。';
        child.kill();
      } else text += data;
    });
    child.once('error', error => {
      cause = error.name === 'AbortError' ? '媒体操作已取消。' : '无法启动随附 FFmpeg，请检查 Git LFS 文件。';
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0 && !cause) resolve(text);
      else reject(new Error(cause || '无法处理此媒体文件，请检查编码以及文件是否损坏。'));
    });
  });
}

const version = info => `${info.dev}/${info.ino}/${info.size}/${info.mtimeMs}/${info.ctimeMs}`;

class VideoSource {
  constructor(tools) {
    this.tools = tools;
    this.current = null;
    this.streams = new Set();
    this.job = null;
    this.generation = 0;
    this.grant = null;
  }

  get(id, epoch) {
    const item = this.current;
    if (!item || item.id !== id || item.epoch !== epoch) throw new Error('视频已关闭或已更换。');
    return item;
  }

  async unchanged(item) {
    const info = await stat(item.file).catch(() => null);
    if (!info || !info.isFile() || version(info) !== item.version) {
      throw new Error('原视频已移动或变更，请重新打开。');
    }
    return info;
  }

  async open(pickedPath, epoch) {
    if (this.job) throw new Error('请先取消正在进行的导出。');
    const generation = ++this.generation;
    const file = await realpath(pickedPath);
    const type = FORMATS[path.extname(file).toLowerCase()];
    if (!type) throw new Error('请选择 MP4、M4V、MOV、WebM、MKV 或 OGV 视频。');
    const info = await stat(file);
    if (!info.isFile() || !info.size || info.size > MAX_SIZE) {
      throw new Error('需要非空的本地视频，文件最大 64 GiB。');
    }
    const body = await execute(this.tools.probe, [
      '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'format=duration:stream=codec_type',
      '-of', 'json', file,
    ]);
    const metadata = JSON.parse(body);
    const duration = Math.floor(Number(metadata.format?.duration) * 1000);
    if (!Number.isSafeInteger(duration) || duration < 1 || !metadata.streams?.some(item => item.codec_type === 'video')) {
      throw new Error('未找到可定位的视频轨道或时长。');
    }
    if (generation !== this.generation) throw new Error('视频选择已过期。');
    this.close();
    const id = randomUUID();
    const item = { id, epoch, file, version: version(info), type, duration, name: path.basename(file) };
    await this.unchanged(item);
    if (generation + 1 !== this.generation) throw new Error('视频选择已过期。');
    this.current = item;
    return { id, name: item.name, duration, url: `dayscom-media://video/${id}` };
  }

  close() {
    this.generation += 1;
    this.job?.abort();
    this.grant = null;
    this.current = null;
    for (const stream of this.streams) stream.destroy();
    this.streams.clear();
  }

  async respond(request) {
    const url = new URL(request.url);
    const id = url.pathname.slice(1);
    const item = this.current;
    if (url.hostname !== 'video' || url.search || !ID.test(id) || item?.id !== id ||
        !['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 404 });
    const info = await this.unchanged(item).catch(() => null);
    if (!info || item !== this.current) return new Response(null, { status: 410 });
    let start = 0;
    let end = info.size - 1;
    const range = request.headers.get('range');
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || !match[1] && !match[2]) return this.outOfRange(info.size);
      start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || end < 0) {
        return this.outOfRange(info.size);
      }
    }
    const headers = {
      'Content-Type': item.type, 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1),
      'Cache-Control': 'no-store', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${info.size}` } : {}),
    };
    if (request.method === 'HEAD') return new Response(null, { status: range ? 206 : 200, headers });
    const stream = createReadStream(item.file, { start, end });
    this.streams.add(stream);
    stream.once('close', () => this.streams.delete(stream));
    stream.on('error', () => {});
    return new Response(Readable.toWeb(stream), { status: range ? 206 : 200, headers });
  }

  outOfRange(size) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }

  snapshot(params, epoch) {
    if (!params || typeof params !== 'object') return null;
    const item = this.get(params.id, epoch);
    if (this.grant !== item.id) return null;
    if (typeof params.time_ms !== 'number' || !Number.isSafeInteger(params.time_ms) ||
        params.time_ms < 0 || params.time_ms > item.duration + 150) throw new Error('当前播放时间不可用。');
    return { id: item.id, time_ms: Math.min(params.time_ms, item.duration), duration_ms: item.duration,
      name: item.name, captured_at: new Date().toISOString() };
  }

  async export({ id, kind, start, end, maxBytes }, epoch, destination) {
    if (this.job) throw new Error('请等待当前导出结束。');
    const item = this.get(id, epoch);
    if (kind !== 'frame' && kind !== 'clip') throw new Error('未知媒体操作。');
    if (!Number.isSafeInteger(start) || start < 0 || start >= item.duration ||
        (kind === 'clip' && (!Number.isSafeInteger(end) || end <= start || end > item.duration))) {
      throw new Error('起止时间超出视频范围。');
    }
    const quiet = new AbortController();
    this.job = quiet;
    let temporary;
    try {
      await this.unchanged(item);
      temporary = await mkdtemp(path.join(tmpdir(), 'dayscom-media-'));
      const ext = kind === 'frame' ? '.png' : '.mp4';
      if (path.extname(destination).toLowerCase() !== ext) throw new Error(`请使用 ${ext} 后缀。`);
      const output = path.join(temporary, 'artifact' + ext);
      const budget=Number.isSafeInteger(maxBytes)?Math.min(MAX_OUTPUT_BYTES,maxBytes):MAX_OUTPUT_BYTES;
      const seconds=(end-start)/1000;
      const bitrate=Math.floor(budget*8*.82 / Math.max(1,seconds) / 1000)-48;
      if (kind==='clip' && maxBytes && bitrate<72) {
        throw Object.assign(new Error('所选范围太长，无法压缩到模型接口上限。请改用较短区间，或读取当前帧。'),{code:'RESOURCE_LIMIT'});
      }
      const switches = kind === 'frame'
        ? ['-map', '0:v:0', '-frames:v', '1', '-vf', "scale='min(1920,iw)':-2", '-threads', '2']
        : ['-t', ((end - start) / 1000).toFixed(3), '-map', '0:v:0', '-map', '0:a:0?',
           '-vf', maxBytes?"fps=12,scale='min(640,iw)':-2":"scale='min(1280,iw)':-2", '-c:v', 'libx264', '-preset', 'veryfast',
           ...(maxBytes?['-b:v',Math.min(2600,bitrate)+'k','-maxrate',Math.min(2600,bitrate)+'k','-bufsize',Math.min(5200,bitrate*2)+'k']:['-crf','23']),
           '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', maxBytes?'48k':'128k', '-threads', '2', '-movflags', '+faststart'];
      await execute(this.tools.encode, [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe',
        '-ss', (start / 1000).toFixed(3), '-i', item.file, ...switches, '-fs', String(budget), output,
      ], { timeout: 90000, signal: quiet.signal });
      await this.unchanged(item);
      if (quiet.signal.aborted || item !== this.current) throw new Error('媒体操作已取消。');
      const info = await stat(output);
      if (!info.isFile() || !info.size || info.size >= budget) throw Object.assign(new Error('压缩产物仍超出大小限制，请缩短范围。'),{code:'RESOURCE_LIMIT'});
      let duration = null;
      if (kind === 'clip') {
        const raw = await execute(this.tools.probe, ['-v', 'error', '-show_entries', 'format=duration',
          '-of', 'default=nw=1:nk=1', output], { signal: quiet.signal });
        duration = Math.round(Number(raw.trim()) * 1000);
        if (!Number.isFinite(duration) || Math.abs(duration - (end - start)) > (maxBytes?200:100)) {
          throw Object.assign(new Error('生成的片段未覆盖完整指定区间，请缩短范围或重试。'),{code:'MEDIA_RANGE_MISMATCH'});
        }
      }
      if (quiet.signal.aborted || item !== this.current) throw new Error('媒体操作已取消。');
      await copyFile(output, destination, constants.COPYFILE_EXCL).catch(error => {
        throw new Error(error.code === 'EEXIST' ? '目标文件已存在，请另选文件名。' : '无法写入选择的位置。');
      });
      return { name: path.basename(destination), duration, start };
    } finally {
      if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {});
      if (this.job === quiet) this.job = null;
    }
  }

  cancel(epoch) {
    if (this.current?.epoch === epoch) this.job?.abort();
  }
}

module.exports = { FORMATS, VideoSource };
