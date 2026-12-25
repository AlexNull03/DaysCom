"""One-shot waits over already-authorized local scene events."""
import asyncio
from dataclasses import dataclass, field

from .errors import Failure


@dataclass
class WaitJob:
    seconds: int
    changed: asyncio.Event = field(default_factory=asyncio.Event)
    scope: tuple | None = None


class SceneWaits:
    def __init__(self, service):
        self.service=service
        self.pending={}
        self.counts={}

    def reserve(self, run_id, seconds):
        if run_id in self.pending or self.counts.get(run_id,0)>=3:
            raise Failure("RESOURCE_LIMIT","每轮最多等待三次，已有等待时不能并行注册。")
        job=WaitJob(seconds)
        self.pending[run_id]=job
        self.counts[run_id]=self.counts.get(run_id,0)+1
        return job

    def release(self,run_id,job):
        if self.pending.get(run_id) is job:
            self.pending.pop(run_id)

    def finish(self,run_id):
        job=self.pending.pop(run_id,None)
        if job:
            job.changed.set()
        self.counts.pop(run_id,None)

    def notify(self, key=None):
        for job in self.pending.values():
            if key is None or key==job.scope:
                job.changed.set()

    async def wait_for(self, context, job, source, snapshot, value, active):
        key=(context.conversation,source)
        job.scope=key
        def check():
            if (context.epoch!=self.service.epoch or not active() or
                    self.pending.get(context.run_id) is not job or
                    source=="reader" and self.service.storage.pref("reader.read")!="on"):
                raise Failure("STALE_TARGET","已离开资料或读取授权已变化。")
            data=self.service.scenes.get(key,{}).get("data",{})
            if not data or data.get("asset_id")!=snapshot["id"]:
                raise Failure("STALE_TARGET","当前挂载的资料已改变或尚未报告位置。")
            if source=="reader":
                if data["page"]!=snapshot["page"]:
                    return {"status":"ready","event":"reader_page","page":data["page"]}
            elif data["time_ms"]>=value:
                return {"status":"ready","event":"video_position","time_ms":data["time_ms"]}
            return None
        answer=check()
        if answer:
            return answer
        self.service.emit("scene.wait_activity",conversation_id=context.conversation,
                          run_id=context.run_id,kind=source,active=True)
        try:
            async with asyncio.timeout(job.seconds):
                while True:
                    await job.changed.wait()
                    job.changed.clear()
                    answer=check()
                    if answer:
                        return answer
        except TimeoutError:
            return {"status":"timeout"}
        finally:
            self.service.emit("scene.wait_activity",conversation_id=context.conversation,
                              run_id=context.run_id,kind=source,active=False)
