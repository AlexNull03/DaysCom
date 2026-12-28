"""Displayable stream events; only public projections enter the transcript."""

import json
import re
from .tool_records import public_args, public_output, safe_text, tool_detail


class Timeline:
    def __init__(self, *, summaries=False):
        self.blocks = []
        self.calls = {}
        self.summary_size = 0
        self.summaries = summaries

    def append(self, kind, *, text="", name="", key=None, **extra):
        if kind == "summary":
            text = text[:max(0, 8000 - self.summary_size)]
            self.summary_size += len(text)
        last = self.blocks[-1] if self.blocks else None
        if kind in ("text", "summary") and last and last["kind"] == kind and last.get("key") == key:
            last["text"] += text
        elif len(self.blocks) < 160 or kind in ("text","followup"):
            self.blocks.append({"kind": kind, "text": text, "name": name, "key": key, **extra})
        elif kind in ("tool","diagnostic","evidence"):
            index=next((i for i,b in enumerate(self.blocks) if b["kind"] in ("tool","diagnostic","evidence") and b.get("status")!="running"),None)
            if index is None:
                return None
            old=self.blocks.pop(index)
            if self.calls.get(old.get("key")) is old:
                self.calls.pop(old.get("key"),None)
            self.blocks.append({"kind":kind,"text":text,"name":name,"key":key,**extra})
        else:
            return None
        return self.blocks[-1]

    @staticmethod
    def field(item, name):
        return item.get(name) if isinstance(item, dict) else getattr(item, name, None)

    def accept(self, event):
        if event.type == "raw_response_event":
            data = event.data
            # The provider's reasoning-summary channel is displayable. Raw reasoning is not collected.
            if self.summaries and data.type == "response.reasoning_summary_text.delta":
                return self.append("summary", text=data.delta, key=getattr(data, "item_id", None))
            return None
        if event.type != "run_item_stream_event":
            return None
        raw = event.item.raw_item
        call_id = self.field(raw, "call_id") or self.field(raw, "id")
        if event.name == "tool_called":
            name = self.field(raw, "name")
            if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", name):
                return None
            block = self.append("tool", name=name, key=call_id, status="running",
                                inputs=public_args(name,self.field(raw,"arguments")))
            if call_id and block and block.get("key") == call_id:
                self.calls[call_id] = block
            return block
        if event.name == "tool_output" and call_id in self.calls:
            block = self.calls[call_id]
            code = None
            output = getattr(event.item, "output", None)
            if isinstance(output, str) and output.startswith("{"):
                try:
                    error = json.loads(output).get("error") or {}
                    candidate = error.get("code")
                    if isinstance(candidate, str) and re.fullmatch(r"[A-Z_]{2,48}", candidate):
                        code = candidate
                except (ValueError, AttributeError):
                    pass
            public=public_output(block["name"],output)
            partial=(public.get("data") or {}).get("state")=="interrupted"
            block.update(status="interrupted" if partial else "failed" if code else "completed",
                         code=code,detail=tool_detail(public),output=public)
            return block
        return None

    def public_blocks(self):
        return [{**b,"text":safe_text(b["text"],8000)} if b["kind"]=="summary" else b for b in self.blocks]

    def save(self, db, message_id):
        db.execute("INSERT OR REPLACE INTO chat_timeline VALUES(?,?)",
                   (message_id, json.dumps(self.public_blocks(), ensure_ascii=False)))
