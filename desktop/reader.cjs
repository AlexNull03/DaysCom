const { randomUUID, createHash } = require('node:crypto');
const { promisify } = require('node:util');
const runLocal = promisify(require('node:child_process').execFile);
const { spawn } = require('node:child_process');
const { constants } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');

const LIMIT = 20 * 1024 * 1024;
const MAX_LAYER = 1_000_000;
const COLOURS = ['#da4644', '#4864c9', '#e5a62b', '#1e8762', '#25283b'];
const TYPES = new Set(['ink','text','image','ocr']);

function validateLayer(layer) {
  if (!Array.isArray(layer) || layer.length > 1500 || Buffer.byteLength(JSON.stringify(layer)) > MAX_LAYER) {
    throw new Error('批注超出存储上限，请分文档保存。');
  }
  const number = (value, min, max) => typeof value === 'number' && value >= min && value <= max;
  const coordinate = value => number(value, 0, 1);
  const ids = new Set();
  for (const item of layer) {
    if (!item || !TYPES.has(item.type) || typeof item.id !== 'string' || !/^[a-z0-9-]{36}$/.test(item.id) ||
        ids.has(item.id) || !COLOURS.includes(item.color) || !Number.isInteger(item.page) || !number(item.page, 1, 2500)) {
      throw new Error('批注包含无效数据。');
    }
    ids.add(item.id);
    if (item.type === 'ink' && (!Array.isArray(item.points) || item.points.length < 2 || item.points.length > 1600 ||
        !number(item.width, 1, 12) || item.points.some(point =>
          !Array.isArray(point) || point.length !== 2 || !point.every(coordinate)))) {
      throw new Error('有笔画超出页面范围。');
    }
    if (item.type === 'ocr' && (!Array.isArray(item.words) || item.words.length>10000 || item.words.some(word =>
        ![word.x,word.y,word.w,word.h].every(coordinate) || typeof word.text!=='string' || word.text.length>512))) {
      throw new Error('识别结果不符合页面范围。');
    }
    if (item.type === 'image' && (!coordinate(item.x) || !coordinate(item.y) || !coordinate(item.w) || !coordinate(item.h) ||
        !/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(item.src))) throw new Error('批注图片无效。');
    if (item.type === 'text'  && (!coordinate(item.x) || !coordinate(item.y) ||
        typeof item.text !== 'string' || !item.text.trim() || item.text.length > 500 || !number(item.size, 9, 32) ||
        ((item.w!==undefined || item.h!==undefined) && (!number(item.w,.01,1)||!number(item.h,.01,1))))) {
      throw new Error('文本批注的位置或大小无效。');
    }
  }
  return layer;
}

async function readPdf(file) {
  const info = await fs.stat(file);
  if (!info.isFile() || info.size < 6 || info.size > LIMIT) throw new Error('请选择 20 MiB 以内的 PDF。');
  const reader = await fs.open(file, 'r');
  try {
    const data = Buffer.alloc(info.size);
    const { bytesRead } = await reader.read({ buffer: data, length: info.size, position: 0 });
    if (bytesRead !== info.size || !(await reader.stat()).size || !data.subarray(0,1024).includes('%PDF-')) {
      throw new Error('文件内容无法识别为 PDF。');
    }
    return data;
  } finally { await reader.close(); }
}

function exportPdf(python, cwd, args, layer, moduleName = 'dayscom.pdf_export') {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, PYTHONUTF8: '1' };
    for (const key of Object.keys(env)) {
      if (/^(?:PYTHONPATH|PYTHONHOME|OPENAI_.*|.*_API_KEY)$/i.test(key)) delete env[key];
    }
    const child = spawn(python, ['-B','-s','-X','utf8','-m', moduleName, ...args], {
      cwd, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], env,
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 45000);
    child.stdin.on('error', () => {});
    child.once('error', () => {
      clearTimeout(timer);
      reject(new Error('无法启动本地 PDF 导出服务。'));
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else if (moduleName === 'dayscom.convert') reject(new Error(code === 4 ? '未找到 LibreOffice，请检查 soffice 安装路径。' :
        code === 5 ? '请选择 UTF-8 编码的文本。' : '转换失败，请检查文件格式、大小和访问权限。'));
      else reject(new Error(timedOut ? 'PDF 导出超时。批注仍保留。' :
        code === 3 ? '原文件已变更，请重新打开。' : 'PDF 或批注无法合成。原件保持原样。'));
    });
    child.stdin.end(JSON.stringify(layer), 'utf8');
  });
}

class Reader {
  constructor(folder, python, serviceDir) {
    this.folder = folder;
    this.python = python;
    this.serviceDir = serviceDir;
    this.item = null;
    this.generation = 0;
    this.busy = false;
  }

  async open(picked, epoch, profile) {
    if (this.busy) throw new Error('请先等待保存或导出结束。');
    if (!/^[a-f0-9]{32}$/.test(profile)) throw new Error('请先选择本机用户。');
    const generation = ++this.generation;
    const original = await fs.realpath(picked);
    let file = original;
    if (path.extname(original).toLowerCase() !== '.pdf') {
      const info = await fs.stat(original);
      if (!info.isFile() || info.size > LIMIT) throw new Error('原件应在 20 MiB 内。');
      const key = createHash('sha256').update(path.extname(original)).update(await fs.readFile(original)).digest('hex');
      const folder = path.join(this.folder, profile, 'derived');
      await fs.mkdir(folder, { recursive: true });
      file = path.join(folder, key + '.pdf');
      if (!(await fs.stat(file).catch(() => null))) {
        const temp = path.join(folder, randomUUID() + '.pdf');
        try {
          await exportPdf(this.python,this.serviceDir,[original,temp],null,'dayscom.convert');
          await fs.rename(temp,file);
        } finally { await fs.rm(temp,{force:true}).catch(()=>{}); }
      }
    }
    const data = await readPdf(file);
    const digest = createHash('sha256').update(data).digest('hex');
    const id = randomUUID();
    const folder = path.join(this.folder, profile, 'annotations');
    const annotationPath = path.join(folder, digest + '.json');
    let layer = [];
    try {
      const info = await fs.stat(annotationPath);
      if (info.size > MAX_LAYER) throw new Error('批注超过存储上限。');
      layer = validateLayer(JSON.parse(await fs.readFile(annotationPath, 'utf8')));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('已保存的批注无法读取。原文件保持原样。');
    }
    if (generation !== this.generation) throw new Error('打开请求已过期。');
    this.item = { id, epoch, file, digest, folder, annotationPath, original, name:path.basename(original) };
    return { id, name: path.basename(original), bytes: new Uint8Array(data), layer };
  }

  get(id, epoch) {
    if (!this.item || this.item.id !== id || this.item.epoch !== epoch) throw new Error('当前文档已关闭或更换。');
    return this.item;
  }

  async snapshot(item) {
    const sample = await readPdf(item.file);
    if (item !== this.item || createHash('sha256').update(sample).digest('hex') !== item.digest) {
      throw new Error('当前文档已更换，请重新打开后再发送。');
    }
    return sample;
  }

  async saveProject(item, layer, file) {
    if (path.extname(file).toLowerCase()!=='.daysmarks') throw new Error('请选择 .daysmarks 后缀。');
    validateLayer(layer);
    await fs.writeFile(file,JSON.stringify({version:1,source:item.digest,layer}),{flag:'wx',encoding:'utf8'});
    return {name:path.basename(file)};
  }

  async loadProject(item, file) {
    const info=await fs.stat(file);
    if (!info.isFile() || info.size>MAX_LAYER+1024) throw new Error('批注工程文件超出大小限制。');
    const data=JSON.parse(await fs.readFile(file,'utf8'));
    if (data.version!==1 || data.source!==item.digest) throw new Error('批注工程版本不兼容或不属于当前文档。');
    return validateLayer(data.layer);
  }

  pageRange(source, destination, start, end, selected) {
    return exportPdf(this.python,this.serviceDir,[source,destination,String(start),String(end),...(selected?[selected.join(',')]:[])],null,'dayscom.pdf_slice');
  }

  annotated(item, destination) {
    return exportPdf(this.python,this.serviceDir,[item.file,item.digest,destination],item.agentLayer || []);
  }

  async rasterPage(input, output) {
    try {
      const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
      await runLocal(shell,['-NoProfile','-NonInteractive','-File',path.join(__dirname,'pdf-page.ps1'),'-InputPdf',input,'-OutputPng',output],
        {windowsHide:true,timeout:30000,maxBuffer:64000});
    } catch { throw new Error('无法渲染所选 PDF 页，请尝试输出 PDF。'); }
  }

  close() {
    this.generation += 1;
    this.item = null;
  }

  async recognize(item, bytes) {
    if (process.platform !== 'win32') throw new Error('需要 Windows 本机文字识别组件。');
    if (!(bytes instanceof Uint8Array) || bytes.length > 16*1024*1024) throw new Error('页面过大，请缩小后重试。');
    const source = path.join(item.folder, randomUUID()+'.png');
    await fs.mkdir(item.folder,{recursive:true});
    try {
      await fs.writeFile(source,bytes,{flag:'wx'});
      const shell = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
      const {stdout} = await runLocal(shell,['-NoProfile','-NonInteractive','-File',path.join(__dirname,'ocr.ps1'),'-ImagePath',source],
        { windowsHide:true,timeout:30000,maxBuffer:1000000,encoding:'utf8' });
      if (item !== this.item) throw new Error('文档已更换。');
      return JSON.parse(stdout.trim());
    } catch {
      throw new Error('本地识别失败，请检查 Windows 语言包和脚本执行权限。');
    } finally { await fs.rm(source,{force:true}).catch(()=>{}); }
  }

  async save(item, layer) {
    if (this.busy) throw new Error('文件操作正在进行。');
    validateLayer(layer);
    this.busy = true;
    const temp = path.join(item.folder, randomUUID() + '.tmp');
    try {
      await fs.mkdir(item.folder, { recursive: true });
      await fs.writeFile(temp, JSON.stringify(layer), { flag: 'wx', encoding: 'utf8' });
      if (this.item !== item) throw new Error('文档已关闭，未保存。');
      await fs.rename(temp, item.annotationPath);
      return { count: layer.length };
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
      this.busy = false;
    }
  }

  async export(item, layer, destination) {
    if (this.busy) throw new Error('文件操作正在进行。');
    if (path.extname(destination).toLowerCase() !== '.pdf') throw new Error('请选择 PDF 文件名。');
    validateLayer(layer);
    this.busy = true;
    let temporary;
    try {
      temporary = await fs.mkdtemp(path.join(this.folder, 'reader-export-'));
      const output = path.join(temporary, 'composite.pdf');
      await exportPdf(this.python, this.serviceDir, [item.file, item.digest, output], layer);
      if (this.item !== item) throw new Error('文档已关闭，未导出。');
      await fs.copyFile(output, destination, constants.COPYFILE_EXCL).catch(error => {
        throw new Error(error.code === 'EEXIST' ? '目标已存在。请填写新的文件名。' : '无法写入选择的位置。');
      });
      return { name: path.basename(destination) };
    } finally {
      if (temporary) await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
      this.busy = false;
    }
  }
}

module.exports = { Reader, validateLayer };
