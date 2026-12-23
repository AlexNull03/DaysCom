"""User-selected data exchange. Only native dialogs supply source and destination paths."""
import csv
import hashlib
import io
import json
import os
import tempfile
from datetime import datetime
from pathlib import Path

import keyring
import xlsxwriter

from .errors import Failure
from .providers import VAULT, PROTOCOLS, EFFORTS, base_url, validate_text, vault_write, vault_delete
from .storage import identifier, now
from .tool_records import safe_text

SCHEMA = '''CREATE TABLE IF NOT EXISTS imported(digest TEXT PRIMARY KEY, stamp TEXT NOT NULL, kind TEXT NOT NULL);'''
LIMIT = 20 * 1024 ** 2
MASK = '********'


def guarded(value):
    return "'" + value if value.lstrip().startswith(('=', '+', '-', '@')) or value.startswith(('\t','\r','\n')) else value


def process_blocks(raw):
    result=[]
    for block in json.loads(raw or '[]'):
        kind=block.get("kind")
        if kind=="summary":
            result.append({"type":"公开思考摘要","text":safe_text(block.get("text",""),8000)})
        elif kind in ("tool","diagnostic"):
            result.append({"type":"工具调用","tool":block.get("name"),"role":block.get("role","主智能体"),
                           "status":block.get("status"),"code":block.get("code"),"detail":block.get("detail"),
                           "parameters":block.get("inputs"),"output":block.get("output")})
    return result


def process_text(message):
    parts=[]
    for item in message.get("process",[]):
        if item["type"]=="公开思考摘要":
            parts.append("公开思考摘要："+item["text"])
        else:
            parts.append("工具调用："+str(item["tool"])+" · "+str(item["role"])+" · "+str(item["status"])+
                         (" · "+item["code"] if item["code"] else "")+
                         "\n参数："+(json.dumps(item["parameters"],ensure_ascii=False) if item["parameters"] is not None else "旧记录未保存")+
                         "\n输出："+(json.dumps(item["output"],ensure_ascii=False) if item["output"] is not None else "旧记录未保存")+
                         ("\n说明："+item["detail"] if item["detail"] else ""))
    return "\n\n".join(parts)

def transcript(rows, fmt):
    if fmt == 'json':
        return json.dumps({'version':1,'kind':'conversations','conversations':rows},ensure_ascii=False,indent=2).encode()
    if fmt in ('md','txt'):
        title, heading = ('# ','## ') if fmt == 'md' else ('','')
        return '\n\n'.join(title+c['title']+'\n\n'+'\n\n'.join(
            f"{heading}{'我' if msg['role']=='user' else 'DaysCom'} · {msg['created']}\n\n{msg['body']}"+
            ("\n\n"+process_text(msg) if msg.get("process") else "")
            for msg in c['messages']) for c in rows).encode('utf8')
    data = [['会话','序号','作者','时间','状态','分段','正文','工具与公开思考摘要']]
    for c in rows:
        for i,m in enumerate(c['messages'],1):
            process=process_text(m)
            for offset in range(0,max(1,len(m['body']),len(process)),16000):
                data.append([c['title'],i,m['role'],m['created'],m['status'],offset//16000+1,m['body'][offset:offset+16000],
                             process[offset:offset+16000]])
    if fmt=='csv':
        output=io.StringIO(newline='')
        writer=csv.writer(output)
        for row in data:
            writer.writerow([guarded(cell) if isinstance(cell,str) else cell for cell in row])
        return output.getvalue().encode('utf-8-sig')
    if fmt=='xlsx':
        output=io.BytesIO()
        with xlsxwriter.Workbook(output,{'in_memory':True,'strings_to_formulas':False,'strings_to_urls':False}) as workbook:
            sheet=workbook.add_worksheet('会话')
            sheet.freeze_panes(1,0)
            sheet.set_column('A:A',24)
            sheet.set_column('B:F',16)
            sheet.set_column('D:D',34)
            sheet.set_column('G:G',78,workbook.add_format({'text_wrap':True,'valign':'top'}))
            sheet.set_column('H:H',76,workbook.add_format({'text_wrap':True,'valign':'top'}))
            style=workbook.add_format({'bold':True,'font_color':'white','bg_color':'#344573'})
            for i,row in enumerate(data):
                sheet.write_row(i,0,row,style if not i else None)
            sheet.autofilter(0,0,len(data)-1,7)
        return output.getvalue()
    raise ValueError()


def publish(path, content):
    if len(content)>LIMIT:
        raise Failure('OUTPUT_LIMIT','导出超过 20 MiB，请分批选择。')
    with tempfile.NamedTemporaryFile(dir=path.parent,prefix='.dayscom-',delete=False) as tmp:
        name=Path(tmp.name)
    try:
        name.write_bytes(content)
        os.link(name,path)
    except FileExistsError:
        raise Failure('TARGET_EXISTS','文件已存在，请使用新文件名。') from None
    except OSError:
        raise Failure('FILE_IO','无法写入所选位置，请改用本机可写目录。') from None
    finally:
        name.unlink(missing_ok=True)


def parse_file(path):
    if path.suffix.lower()!='.json' or not path.is_file() or path.stat().st_size>LIMIT:
        raise Failure('IMPORT_FORMAT','请选择 20 MiB 以内的 DaysCom JSON。')
    body=path.read_bytes()
    value=json.loads(body.decode('utf-8-sig'))
    if not isinstance(value,dict) or value.get('version')!=1 or value.get('kind') not in ('conversations','settings'):
        raise Failure('IMPORT_FORMAT','文件版本或类型不受支持。')
    return value,hashlib.sha256(body).hexdigest()


class Exchange:
    def exchange_preview(self,params):
        self.conversation(params)
        offset=int(params.get('offset',0))
        if offset<0:
            raise ValueError()
        items=self.storage.rows('''SELECT id,role,created,substr(body,1,120) AS preview FROM message
          WHERE conversation_id=? ORDER BY ordinal LIMIT 101 OFFSET ?''',params['id'],offset)
        return {'items':items[:100], 'more':len(items)>100}

    def exchange_save(self,params):
        path=Path(params['path'])
        fmt=params['format']
        if path.suffix.lower()!='.'+fmt:
            raise Failure('INVALID_FORMAT','文件扩展名与选择的格式不符。')
        if params.get('kind')=='settings':
            providers=[]
            for record in self.storage.rows('SELECT * FROM provider'):
                models=self.storage.rows('SELECT remote_id,display_name,efforts,effort,favorite,context_limit,temperature_supported FROM model WHERE provider_id=?',record['id'])
                ref=record.pop('credential_id')
                record.pop('id')
                token=MASK
                if params.get('include_keys') is True and ref:
                    token=keyring.get_password(VAULT,ref)
                    if not token:
                        raise Failure('VAULT_UNAVAILABLE','无法获取其中一个凭据。')
                providers.append({**record,'models':models,'api_key':token})
            content=json.dumps({'version':1,'kind':'settings','providers':providers},ensure_ascii=False,indent=2).encode()
        else:
            rows=[]
            for cid,selection in params['selection'].items():
                conv=self.conversation({'id':cid})
                chosen=set(selection) if isinstance(selection,list) else None
                if chosen is None and selection!='all':
                    raise ValueError()
                messages=[]
                for row in self.storage.rows('''SELECT m.id,m.role,m.created,m.status,m.body,t.blocks FROM message m
                        LEFT JOIN chat_timeline t ON t.message_id=m.id WHERE m.conversation_id=? ORDER BY m.ordinal''',cid):
                    if chosen is not None and row['id'] not in chosen:
                        continue
                    row.pop('id')
                    steps=process_blocks(row.pop("blocks"))
                    if steps:
                        row["process"]=steps
                    if row['status']=='streaming':
                        raise Failure('RUN_BUSY','请先等待回复结束，或取消选择生成中的消息。')
                    messages.append(row)
                if chosen is not None and len(chosen)!=len(messages):
                    raise Failure('CONFLICT','所选消息已经变化，请重新选择。')
                if messages:
                    title=conv['title']
                    if chosen is not None:
                        first=self.storage.rows("SELECT id,body FROM message WHERE conversation_id=? AND role='user' ORDER BY ordinal LIMIT 1",cid)
                        if first and first[0]['id'] not in chosen and title==' '.join(first[0]['body'].split())[:24]:
                            title='已选消息'
                    rows.append({'title':title,'messages':messages})
            if not rows:
                raise Failure('EMPTY_SELECTION','请至少选择一条消息。')
            content=transcript(rows,fmt)
        publish(path,content)
        return {'name':path.name,'size':len(content)}

    def exchange_inspect(self,params):
        data,digest=parse_file(Path(params['path']))
        repeated=bool(self.storage.rows('SELECT digest FROM imported WHERE digest=?',digest))
        entries=data.get('conversations' if data['kind']=='conversations' else 'providers')
        if not isinstance(entries,list) or not 1<=len(entries)<=1000:
            raise Failure('IMPORT_FORMAT','没有可导入的记录或条数超过限制。')
        if data['kind']=='settings':
            names=[base_url(validate_text(item['base_url'],'服务地址',300)) for item in entries]
        else:
            names=[validate_text(item['title'],'会话标题',120) for item in entries]
        return {'digest':digest,'kind':data['kind'],'duplicate':repeated,'names':names[:30], 'count':len(names),
                'messages':sum(len(row.get('messages',[])) for row in entries)}

    def exchange_import(self,params):
        data,digest=parse_file(Path(params['path']))
        if digest!=params['digest']:
            raise Failure('STALE_TARGET','源文件已经变化，请重新预览。')
        if self.storage.rows('SELECT digest FROM imported WHERE digest=?',digest):
            raise Failure('DUPLICATE','这个文件已导入过。')
        ids=[]
        created_refs=[]
        try:
            with self.storage.db as db:
                if data['kind']=='conversations':
                    if len(data['conversations'])+self.storage.one('SELECT count(*) AS n FROM conversation')['n']>2000:
                        raise Failure('RESOURCE_LIMIT','导入后会话总数超过 2000。')
                    for conv in data['conversations']:
                        cid=identifier()
                        title=validate_text(conv['title'],'会话标题',120)
                        db.execute('INSERT INTO conversation(id,title,updated) VALUES(?,?,?)',(cid,title,now()))
                        ids.append(cid)
                        for i,msg in enumerate(conv['messages'],1):
                            if msg['role'] not in ('user','assistant') or msg['status'] not in ('completed','failed','cancelled','interrupted'):
                                raise ValueError()
                            body=validate_text(msg['body'],'消息',65000,True)
                            stamp=datetime.fromisoformat(msg['created']).isoformat()
                            db.execute('INSERT INTO message VALUES(?,?,?,?,?,?,?)',(identifier(),cid,i,msg['role'],body,msg['status'],stamp))
                else:
                    for row in data['providers']:
                        url=base_url(validate_text(row['base_url'],'服务地址',300))
                        name=validate_text(row['name'],'名称',48)
                        if row['protocol'] not in PROTOCOLS:
                            raise ValueError()
                        if self.storage.rows('SELECT id FROM provider WHERE base_url=? AND name=? AND protocol=? AND region=?',url,name,row['protocol'],row['region']):
                            continue
                        key=identifier()
                        ref=None
                        token=row.get('api_key')
                        if token and token!=MASK:
                            ref=vault_write(self.storage.current,key,validate_text(token,'凭据',1024))
                            created_refs.append(ref)
                        db.execute('INSERT INTO provider VALUES(?,?,?,?,?,?,0)',(key,name,row['protocol'],url,validate_text(row['region'],'地区',48,True),ref))
                        ids.append(key)
                        for model in row.get('models',[]):
                            efforts=json.loads(model['efforts'])
                            if not isinstance(efforts,list) or not all(e in EFFORTS for e in efforts) or model['effort'] and model['effort'] not in efforts:
                                raise ValueError()
                            db.execute("""INSERT INTO model(id,provider_id,remote_id,source,favorite,efforts,effort,
                                       context_limit,temperature_supported,display_name) VALUES(?,?,?,?,?,?,?,?,?,?)""",
                                       (identifier(),key,validate_text(model['remote_id'],'模型',200),'导入',
                                        bool(model['favorite']),json.dumps(efforts),model['effort'],model['context_limit'],
                                        bool(model['temperature_supported']),validate_text(model.get('display_name',''),'展示名',80,True)))
                db.execute('INSERT INTO imported VALUES(?,?,?)',(digest,now(),data['kind']))
        except Exception:
            for ref in created_refs:
                vault_delete(ref)
            raise
        return {'kind':data['kind'],'ids':ids}
