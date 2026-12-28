"""Run the pinned Browser Use AX driver across a private, inherited stdio pipe."""
import json
import re
import sys
from threading import Lock
from urllib.parse import urlsplit, urlunsplit


PRIVATE_FIELD = re.compile(r"password|one-time-code|(?:^|\s)cc-|username|手机号|验证码|登录密码",re.I)
CONTROL_VALUE = re.compile(r'(?m)^(\*?\[\d+\] [^\r\n]*?) = .*$')
URL = re.compile(r"https?://[^\s|]+")


def safe_structure(text):
    def trim_url(match):
        try:
            url=urlsplit(match[0])
            return urlunsplit((url.scheme,url.netloc.rpartition("@")[2],url.path,"",""))
        except ValueError:
            return "[网址]"
    lines=[line for line in text.splitlines() if not PRIVATE_FIELD.search(line)]
    return URL.sub(trim_url,CONTROL_VALUE.sub(r"\1","\n".join(lines)))


def read():
    line = sys.stdin.readline()
    if not line:
        raise EOFError
    return json.loads(line)


def send(message):
    sys.stdout.write(json.dumps(message, ensure_ascii=True, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def run():
    sys.path.insert(0, sys.argv[1])
    from browser_use.ax import AxHelpers

    exchange = Lock()

    def cdp(method, session_id=None, **params):
        with exchange:
            send({"cdp": method, "params": params})
            reply = read()
        if reply.get("error"):
            raise RuntimeError(reply["error"])
        return reply["payload"]

    class HostActions(AxHelpers):
        # Electron owns page lifetime and events. No browser-harness daemon or generated Python is needed.
        def _watch(self):
            pass

        def _pump(self):
            pass

        def _track_network(self):
            return None

    driver = HostActions(cdp, log=lambda _: None)
    send({"ready": True})
    while True:
        request = read()
        try:
            action = request["action"]
            if action == "observe":
                outcome = safe_structure(str(driver.state(max=32000)))
            elif action == "click":
                outcome = driver.click(request["target"])
            elif action == "type":
                element = cdp("DOM.describeNode", backendNodeId=request["target"])["node"]
                attributes = element.get("attributes", [])
                attributes = dict(zip(attributes[::2], attributes[1::2]))
                if PRIVATE_FIELD.search(" ".join(
                    attributes.get(key, "") for key in ("type", "autocomplete")
                ), re.I):
                    raise ValueError("Complete credential fields in the visible browser.")
                driver.type(request["target"], request["value"])
                outcome = "Text input dispatched."
            else:
                raise ValueError("Unknown Browser Use action.")
            send({"result": str(outcome)})
        except Exception as error:
            send({"error": str(error).splitlines()[0][:300] or "Browser Use action failed."})


if __name__ == "__main__":
    try:
        run()
    except EOFError:
        pass
    except Exception:
        send({"error": "Browser Use worker could not start."})
