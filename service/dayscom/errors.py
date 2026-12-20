from uuid import uuid4


class Failure(Exception):
    def __init__(self, code, message, *, retryable=False, stage=None):
        super().__init__(message)
        self.code = code
        self.retryable = retryable
        self.stage = stage


def result(data=None, error=None, trace_id=None):
    return {
        "ok": error is None,
        "data": None if error else data,
        "error": {
            "code": error.code,
            "message": str(error),
            "retryable": error.retryable,
            "stage": error.stage,
        } if error else None,
        "trace_id": trace_id or uuid4().hex,
    }
