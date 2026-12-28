"""Bounded, public projection of a tool call, independent of model history."""
import json
import re
from .browser_tasks import ACTIONS, CORRECTIONS, KEY_NAMES
from .tool_diagnostics import hint

ARG_ENUMS={"action","format","source","kind","service"}
ARG_VALUES={"seconds","start","end","start_ms","end_ms","marks","overwrite","settle_ms","wait_for_user","pages","cursor","day","zone"}
OUT_VALUES={"saved","global_scope","ordinal","wait_status","reused","cell","side","next","available","status","event","range","preview","time_ms","duration_ms","start_ms","end_ms","captured_at","page","source","capture_ms","analysis_ms",
            "hit","frame","requests","tokens","model_response_ms","observation_id","sequence","playerStatus","warning","preview_warning","prepared","scrolled","verified","x","y","action","width","height",
            "vision_route","prepare_ms","model_ms","sample_width","sample_height","original_width","original_height","image_requests","unchanged","controls_total","controls_limited","controls_filtered","sent_inputs","structure_limited","sent","observation_failed","truncated","next_cursor"}
MOTION_KEYS={"scrolled","direction","before","after","delta","at_top","at_bottom","sent"}
ERROR_KEYS={"code","stage","retryable","step","field"}


def tool_detail(projected):
    error=projected.get("error") or {}
    data=projected.get("data") or {}
    if data.get("sent") and data.get("observation_failed"):
        return "输入已发，后续观察失败。只需重新观察，不要重发输入。"+hint(error.get("code"))
    if error.get("stage") in ("role","diary","permission"):
        return hint(error.get("code"),error.get("stage"),error.get("field"))
    if data.get("saved") is True:
        return "已确认保存长期记忆，可在记忆整理中核对。"
    if error.get("advice"):
        return error["advice"]
    if data.get("state")=="interrupted":
        return f"第 {data.get('failed_step')} 步未完成。保留此前步骤，先核对现状，不要重放整组。"+hint(error.get("code"))
    if error.get("code"):
        return hint(error["code"])
    for row in reversed(data.get("steps") or [data]):
        if row.get("scrolled") is False:
            return "没有测到滚动位移。请核对页面边界，改用当前控件或查看画面。"
    return None

def safe_text(value, limit=400):
    if not isinstance(value,str):
        return ""
    # Limit before matching; report truncation and never preserve headers or local paths.
    text=value[:limit+512]
    text=re.sub(r"(?im)^.*(?:authorization|api[_ -]?key|bearer|password|cookie|token|密码|密钥|令牌|验证码|credential).*$","[敏感行已隐藏]",text)
    text=re.sub(r"(?i)\b(?:sk-|gh[pousr]_|sk_|AKIA)[A-Za-z0-9_-]{10,}","[凭据已隐藏]",text)
    text=re.sub(r"(?i)\b(?:[a-z]:[\\/]|file://)[^\s]+","[路径已隐藏]",text)
    text=re.sub(r"https?://[^\s<>]+","[网址已隐藏]",text)
    return text[:limit]+("…" if len(text)>limit or len(value)>limit+512 else "")

def parse(raw):
    if isinstance(raw,dict):
        return raw
    if isinstance(raw,str) and len(raw)<=200_000:
        try:
            parsed=json.loads(raw)
            return parsed if isinstance(parsed,dict) else {}
        except ValueError:
            pass
    return {}

def scalar(value):
    return safe_text(value,100) if isinstance(value,str) else value if type(value) in (bool,int) else None

def public_args(name, raw):
    data=parse(raw)
    if name=="browser_task" and isinstance(data.get("steps"),list):
        steps=[]
        for step in data["steps"]:
            if not isinstance(step,dict):
                continue
            action=step.get("action")
            row={"action":action if action in ACTIONS else "unknown"}
            if action=="scroll":
                row["value"]=public_args("browser_action",{"action":"scroll","value":step.get("value")}).get("value")
            if action=="key":
                target=step.get("target")
                row["target"]=KEY_NAMES.get(target.lower(),"[未保留]") if isinstance(target,str) else None
            steps.append(row)
        return {"steps":steps}
    out={}
    for key,value in data.items():
        if key in ARG_ENUMS and isinstance(value,str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,32}",value):
            out[key]=value
        elif key in ARG_VALUES:
            out[key]=scalar(value)
        elif key=="value" and data.get("action")=="scroll" and isinstance(value,str) and re.fullmatch(r"up|down|[+-]?[0-9]{1,8}",value):
            out[key]=value
        elif key=="value" and data.get("action") in ("canvas_click","visual_click","click_at") and isinstance(value,str) and re.fullmatch(r"\d{1,5},\d{1,5}",value):
            out["value"]=value
        elif key in ("target","path","destination","text","value","question","input","query","payload","id","image_id","source_quote","summary"):
            out[key]="[内容未保留]" if value else ""
    return out

def public_output(name, raw):
    data=parse(raw)
    if not data:
        return {"note":"委派返回正文或非结构化结果，原文未保存。"} if raw else {}
    error=data.get("error")
    projected_error={"error":{key:scalar(error[key]) for key in ERROR_KEYS if key in error}} if isinstance(error,dict) else {}
    if projected_error and name in ("browser_action","browser_task","browser_act_view"):
        step,field,rule=error.get("step"),error.get("field"),error.get("rule")
        if type(step) is int and step>=1 and field in ("steps","value","target","settle_ms") and isinstance(rule,str) and rule in CORRECTIONS:
            projected_error["error"]["advice"]=f"第 {step} 步 {field} 有误。"+CORRECTIONS[rule]
    payload=data.get("data")
    if not isinstance(payload,dict):
        return {"ok":True,"count":len(payload)} if isinstance(payload,list) else {"ok":data.get("ok") is True,**projected_error}
    out={key:scalar(payload[key]) for key in OUT_VALUES if key in payload}
    if name in ("browser_action","browser_act_view") and "scrolled" in payload:
        out.update({key:scalar(payload[key]) for key in MOTION_KEYS if key in payload})
    if name=="browser_task":
        out.update({key:scalar(payload[key]) for key in ("state","reason","failed_step") if key in payload})
        out["steps"]=[{key:scalar(step[key]) for key in MOTION_KEYS|{"action","observed","status","structure_limited"} if key in step}
                      for step in payload.get("steps",[]) if isinstance(step,dict)]
    for key in ("controls","tabs","sources","entries","memory","activity","annotations","black","white"):
        if isinstance(payload.get(key),list):
            out[key+"_count"]=len(payload[key])
    if "text" in payload:
        if name in ("video_analyze","document_analyze","scene_capture","reader_pages","browser_analyze_image"):
            out["analysis_excerpt"]=safe_text(payload["text"],320)
        else:
            out["text"]="[原始内容未记录]"
    vision=payload.get("vision")
    if isinstance(vision,dict):
        out["image_size"]=[vision.get("width"),vision.get("height")]
    return {"ok":data.get("ok") is True,"data":out,**projected_error}
