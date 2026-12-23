"""Conservative signals of a broken text layer; not a language detector."""
import re


def suspect_text(text):
    if not text.strip():
        return True
    points=len(re.findall(r"[\ufffd\ue000-\uf8ff\x00-\x08\x0e-\x1f]",text))
    return points>=max(2,len(text)//20) or len(re.findall(r"\(cid:\d+\)",text))>=2
