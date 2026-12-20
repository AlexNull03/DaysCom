const { ipcMain, dialog } = require('electron');
const { randomUUID } = require('node:crypto');

function registerExchange(window, verify, service, activeEpoch) {
  let pending;
  ipcMain.handle('dayscom:exchange', async (event, method, params, epoch) => {
    verify(event);
    const valid = () => epoch && epoch === activeEpoch();
    const cancel = { ok:true, data:null };
    if (!valid()) return cancel;
    if (method === 'inspect') {
      pending = null;
      const file = await dialog.showOpenDialog(window,{ properties:['openFile'],filters:[{name:'DaysCom JSON',extensions:['json']}] });
      if (file.canceled || !valid()) return cancel;
      const path = file.filePaths[0];
      const response = await service().send('exchange.inspect',{path},epoch);
      if (response.ok && valid()) {
        const id = randomUUID();
        pending = { id, path, digest:response.data.digest, epoch };
        response.data.id = id;
      }
      return response;
    }
    if (method === 'import' && pending?.id === params.id && pending?.epoch === epoch) {
      const record = pending;
      pending = null;
      return service().send('exchange.import',record,epoch);
    }
    if (method === 'save') {
      const settings = params.kind === 'settings';
      const fmt = settings ? 'json' : params.format;
      if (!['json','md','csv','xlsx','txt'].includes(fmt)) return cancel;
      if (settings && params.include_keys === true) {
        const approved = await dialog.showMessageBox(window,{ type:'warning', buttons:['取消','包含真实 API Key'],defaultId:0,cancelId:0,
          message:'导出明文 API Key？',detail:'任何能打开此文件的人都可以使用这些凭据。请妥善保存导出的文件。' });
        if (approved.response !== 1 || !valid()) return cancel;
      }
      const out = await dialog.showSaveDialog(window,{ defaultPath:`DaysCom-${settings?'配置':'会话'}.${fmt}`,filters:[{name:fmt.toUpperCase(),extensions:[fmt]}] });
      if (out.canceled || !valid()) return cancel;
      return service().send('exchange.save',{...params,format:fmt,path:out.filePath},epoch);
    }
    return {ok:false,error:{message:'导入预览已过期，请重新选择文件。'}};
  });
}
module.exports = { registerExchange };
