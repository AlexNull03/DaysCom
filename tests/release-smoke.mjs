import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const [executable,expected]=process.argv.slice(2);
const {version}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
if (!executable || !expected) throw new Error('Usage: node tests/release-smoke.mjs executable expected-data-directory');
const app=await electron.launch({executablePath:path.resolve(executable),args:[],env:process.env});
try {
  const main=await app.firstWindow();
  main.setDefaultTimeout(85000);
  const actual=await app.evaluate(({app})=>({version:app.getVersion(),userData:app.getPath('userData')}));
  assert.equal(actual.version,version);
  assert.equal(path.normalize(actual.userData).toLowerCase(),path.resolve(expected).toLowerCase());
  await main.getByText('欢迎来到 DaysCom',{exact:true}).waitFor();
  await main.getByRole('button',{name:'选择本机用户'}).click();
  await main.getByRole('textbox',{name:'新用户名称'}).fill('发布烟雾测试');
  await main.getByRole('button',{name:'创建用户'}).click();
  await main.getByText('今天想聊点什么？',{exact:true}).waitFor();
  assert.ok((await stat(path.join(actual.userData,'profiles-v1','profiles.sqlite3'))).isFile());
  console.log(version,'launched, created isolated test profile, and used expected data path');
} finally {
  await app.close();
}
