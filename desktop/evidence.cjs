const { mkdir, readdir, stat, statfs, copyFile, lstat, realpath, rm, readFile } = require('node:fs/promises');
const { constants } = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');

const id = /^[0-9a-f]{32}$/;
const token = /^[0-9a-f]{32}\.(?:pdf|png|mp4|webm)$/;

function evidenceFolder(root, profile, conversation) {
  if (!id.test(profile) || !id.test(conversation)) throw new Error('无效的用户或会话。');
  return path.join(root, profile, 'evidence', conversation);
}

async function validateLocation(root, target) {
  const actual=await realpath(target);
  const home=await realpath(root);
  if (path.relative(home, actual)!==path.relative(root,target)) throw new Error('素材目录已移动。');
}

async function keep(root, profile, conversation, file) {
  const key = randomUUID().replaceAll('-','')+path.extname(file).toLowerCase();
  if (!token.test(key)) throw new Error('此格式不可预览。');
  const folder=evidenceFolder(root,profile,conversation);
  await mkdir(folder, {recursive:true});
  await validateLocation(root,folder);
  const disk=await statfs(folder);
  if (disk.bavail*disk.bsize<256*1024*1024) throw new Error('磁盘可用空间不足，未保存预览。');
  const info=await stat(file);
  if (!info.isFile() || !info.size || info.size>16*1024*1024) throw new Error('素材过大。');
  await copyFile(file,path.join(folder,key),constants.COPYFILE_EXCL);
  return key;
}

async function lookup(root, profile, conversation, key) {
  if (typeof key!=='string' || !token.test(key)) throw new Error('无效的素材编号。');
  const file=path.join(evidenceFolder(root,profile,conversation),key);
  if (!(await lstat(file)).isFile()) throw new Error('素材已不存在。');
  await validateLocation(root,file);
  return file;
}

async function discard(root, profile, conversation) {
  const folder=evidenceFolder(root,profile,conversation);
  await validateLocation(root,folder);
  // Remove only artifacts created by this store, never an arbitrary directory tree.
  for (const key of await readdir(folder)) if (token.test(key)) await rm(path.join(folder,key),{force:true});
}

async function readPng(file) {
  const info=await stat(file);
  if (info.size>16*1024*1024) throw new Error('图片过大。');
  const bytes=await readFile(file);
  if (bytes.length<24 || bytes.length>16*1024*1024 ||
      !bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ||
      bytes.toString('ascii',12,16)!=='IHDR') throw new Error('图片损坏或格式不支持。');
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  if (!width || !height || width*height>18000000) throw new Error('图片尺寸超出限制。');
  return {bytes,width,height};
}

function maskBitmap(bitmap,width,height,boxes) {
  if (!Array.isArray(boxes) || !boxes.length || boxes.length>24 ||
      bitmap.length!==width*height*4) throw new Error('图片或遮盖区域无效。');
  for (const box of boxes) {
    if (!Array.isArray(box) || box.length!==4 || !box.every(Number.isSafeInteger)) throw new Error('坐标无效。');
    const [x,y,w,h]=box;
    if (x<0 || y<0 || w<1 || h<1 || x+w>width || y+h>height) throw new Error('遮盖区域超出原图。');
    const line=Buffer.alloc(w*4);
    for (let p=3;p<line.length;p+=4) line[p]=255;
    for (let row=y;row<y+h;row++) line.copy(bitmap,(row*width+x)*4);
  }
  return bitmap;
}

module.exports={keep,lookup,discard,readPng,maskBitmap};
