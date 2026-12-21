const { readFile, writeFile, rename, mkdir } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const path = require('node:path');

class Library {
  constructor(folder) { this.folder=folder; this.queue=Promise.resolve(); }
  handle(kind, method, data={}) {
    if (!['reader','video'].includes(kind)) throw new Error('未知资料类型。');
    const job=this.queue.then(async()=>{
      const file=path.join(this.folder,'recent-'+kind+'.json');
      let rows;
      try { rows=JSON.parse(await readFile(file,'utf8')); }
      catch (error) { if (error.code!=='ENOENT') throw error; rows=[]; }
      const row=rows.find(item=>item.id===data.id);
      if (method==='list') return rows.map(({file,...item})=>item);
      if (method==='get') {
        if (!row) throw new Error('该条记录不存在。');
        return row;
      }
      if (method==='remove') rows=rows.filter(item=>item!==row);
      else if (method==='remember') {
        const previous=rows.find(item=>item.file===data.file);
        const next={ id:previous?.id || randomUUID(), file:data.file, name:path.basename(data.file),
          position:previous?.position ?? (kind==='reader'?1:0), updated:new Date().toISOString() };
        rows=[next,...rows.filter(item=>item!==previous)].slice(0,50);
        data=next;
      } else if (method==='position') {
        if (!row || !Number.isSafeInteger(data.position) || data.position<0) return null;
        if (row.position===data.position) return null;
        row.position=data.position;
      } else throw new Error('未知历史操作。');
      await mkdir(this.folder,{recursive:true});
      const temporary=file+'.tmp';
      await writeFile(temporary, JSON.stringify(rows),'utf8');
      await rename(temporary,file);
      return method==='remember'?data:null;
    });
    this.queue=job.catch(()=>{});
    return job;
  }
}
module.exports={Library};
