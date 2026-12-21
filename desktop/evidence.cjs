const { mkdir, readdir, stat, copyFile, lstat, realpath, rm } = require('node:fs/promises');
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
  if ((await readdir(folder)).length>=24) throw new Error('本会话已达 24 份素材上限。');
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

module.exports={keep,lookup,discard};
