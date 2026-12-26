"""Bounded, public projection of a tool call, independent of model history."""
import json
import re

ARG_ENUMS={"action","format","source","kind","service"}
ARG_VALUES={"seconds","start","end","start_ms","end_ms","marks","overwrite","pages","cursor","day","zone"}
OUT_VALUES={"reused","cell","side","next","available","status","event","range","preview","time_ms","duration_ms","start_ms","end_ms","captured_at","page","source","capture_ms","analysis_ms",
            "hit","frame","requests","tokens","model_response_ms","observation_id","sequence","playerStatus","warning","preview_warning","prepared","scrolled","verified","x","y","action","width","height"}
ERROR_KEYS={"code","stage","retryable"}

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
    out={}
    for key,value in data.items():
        if key in ARG_ENUMS and isinstance(value,str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,32}",value):
            out[key]=value
        elif key in ARG_VALUES:
            out[key]=scalar(value)
        elif key=="value" and data.get("action") in ("canvas_click","visual_click","click_at") and isinstance(value,str) and re.fullmatch(r"\d{1,5},\d{1,5}",value):
            out["value"]=value
        elif key in ("target","path","destination","text","value","question","input","query","payload","id"):
            out[key]="[内容未保留]" if value else ""
    return out

def public_output(name, raw):
    data=parse(raw)
    if not data:
        return {"note":"委派返回正文或非结构化结果，原文未保存。"} if raw else {}
    error=data.get("error")
    if isinstance(error,dict):
        return {"ok":False,"error":{key:scalar(error[key]) for key in ERROR_KEYS if key in error}}
    payload=data.get("data")
    if not isinstance(payload,dict):
        return {"ok":True,"count":len(payload)} if isinstance(payload,list) else {"ok":data.get("ok") is True}
    out={key:scalar(payload[key]) for key in OUT_VALUES if key in payload}
    for key in ("controls","tabs","sources","entries","memory","activity","annotations","black","white"):
        if isinstance(payload.get(key),list):
            out[key+"_count"]=len(payload[key])
    if "text" in payload:
        if name in ("video_analyze","document_analyze","scene_capture","reader_pages"):
            out["analysis_excerpt"]=safe_text(payload["text"],320)
        else:
            out["text"]="[原始内容未记录]"
    vision=payload.get("vision")
    if isinstance(vision,dict):
        out["image_size"]=[vision.get("width"),vision.get("height")]
    return {"ok":data.get("ok") is True,"data":out}
