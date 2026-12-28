import ipaddress
import json
from urllib.parse import urlsplit, urlunsplit

import httpx2 as httpx
import keyring
from openai import APIConnectionError, APIStatusError, APITimeoutError, AsyncOpenAI

from .errors import Failure
from .storage import identifier

VAULT = "DaysCom.Desktop.v1"
EFFORTS = ("none", "minimal", "low", "medium", "high", "xhigh", "max")
PROTOCOLS = ("responses", "chat_completions")
TEMPLATES = [
    {"name": "OpenAI", "protocol": "responses", "base_url": "https://api.openai.com/v1", "region": "global"},
    {"name": "阿里云百炼", "protocol": "chat_completions",
     "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1", "region": "中国内地"},
    {"name": "硅基流动", "protocol": "chat_completions", "base_url": "https://api.siliconflow.cn/v1", "region": "中国内地"},
    {"name": "OpenRouter", "protocol": "chat_completions", "base_url": "https://openrouter.ai/api/v1", "region": "global"},
]


def base_url(value):
    try:
        parts = urlsplit(value.strip())
        host = parts.hostname
        loopback = host == "localhost" or (host is not None and _is_loopback(host))
        if not host or parts.username or parts.password or parts.query or parts.fragment:
            raise ValueError()
        if parts.scheme != "https" and not (parts.scheme == "http" and loopback):
            raise ValueError()
        if any(ch in parts.netloc + parts.path for ch in " \\%"):
            raise ValueError()
        if any(x in (".", "..") for x in parts.path.split("/")) or "//" in parts.path:
            raise ValueError()
        _ = parts.port
        return urlunsplit((parts.scheme, parts.netloc.lower(), parts.path.rstrip("/"), "", ""))
    except ValueError:
        raise Failure("INVALID_BASE_URL", "请输入 HTTPS 服务地址。HTTP 仅用于本机测试。") from None


def _is_loopback(host):
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def validate_text(value, name, size, allow_empty=False):
    if not isinstance(value, str) or len(value) > size or "\x00" in value or (not allow_empty and not value.strip()):
        raise Failure("INVALID_ARGUMENT", f"{name}无效，最多 {size} 个字符。")
    return value


def vault_write(profile, provider, value):
    value = normalize_api_key(value)
    credential = f"{profile}/{provider}/{identifier()}"
    try:
        keyring.set_password(VAULT, credential, value)
    except keyring.errors.KeyringError:
        raise Failure("VAULT_UNAVAILABLE", "系统凭据库无法写入。") from None
    return credential


def vault_delete(credential):
    if not credential:
        return True
    try:
        if keyring.get_password(VAULT, credential) is not None:
            keyring.delete_password(VAULT, credential)
    except keyring.errors.KeyringError:
        return False
    return True


def normalize_api_key(value):
    """Remove copy/paste padding and reject values that cannot be bearer credentials."""
    token = value.strip()
    if not token or any(not 33 <= ord(char) <= 126 for char in token):
        raise Failure("INVALID_API_KEY_FORMAT", "API Key 含空白或无效字符。请只粘贴密钥本身。")
    return token


def vault_read(credential):
    try:
        value = keyring.get_password(VAULT, credential) if credential else None
    except keyring.errors.KeyringError:
        raise Failure("VAULT_UNAVAILABLE", "无法读取系统凭据库。") from None
    return normalize_api_key(value) if value is not None else None


def model_code(endpoint, code):
    """Accept the product name spelling for this one documented Bailian model."""
    host = urlsplit(endpoint).hostname or ""
    official = host in {"dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com"} or host.endswith(".maas.aliyuncs.com")
    if official and code.casefold() == "qwen4-max":
        return "qwen4-max"
    return code


def client_for(provider, idle_seconds=300):
    token = vault_read(provider["credential_id"])
    if not token:
        raise Failure("CONFIG_REQUIRED", "请在配置中为该供应商保存 API Key。")
    return AsyncOpenAI(
        base_url=provider["base_url"],
        api_key=token,
        max_retries=0,
        timeout=httpx.Timeout(idle_seconds, connect=30),
        http_client=httpx.AsyncClient(follow_redirects=False, trust_env=False),
    )


def remote_error(error):
    if isinstance(error, APITimeoutError):
        return Failure("TIMEOUT", "模型服务响应超时，可以检查网络后重试。", retryable=True)
    if isinstance(error, APIConnectionError):
        cause = error.__cause__
        while cause:
            if isinstance(cause, (httpx.LocalProtocolError, UnicodeEncodeError)):
                return Failure("REQUEST_FORMAT", "请求格式无法发送。请检查 API Key 与供应商设置。")
            cause = cause.__cause__
        return Failure("OFFLINE", "无法连接模型服务，请检查服务地址和网络。", retryable=True)
    if isinstance(error, APIStatusError):
        status = error.status_code
        if status in (401, 403):
            return Failure("AUTH_FAILED", "服务拒绝了请求，请检查凭据和账户权限。")
        if status == 429:
            return Failure("RATE_LIMITED", "请求达到服务限制，请稍后重试或检查账户额度。", retryable=True)
        if status in (400, 404, 422):
            return Failure("MODEL_REQUEST_REJECTED", "服务不接受所选模型、参数或上下文。请检查配置。")
        return Failure("SERVICE_ERROR", "模型服务返回错误。", retryable=status >= 500)
    return Failure("RUN_FAILED", "任务中断，已生成的内容仍保留。")


def model_view(row):
    return {**row, "efforts": json.loads(row["efforts"]), "favorite": bool(row["favorite"]),
            "temperature_supported": bool(row["temperature_supported"]),
            "evidence": "用户声明" if row["efforts"] != "[]" or row["context_limit"] or row["temperature_supported"] else "未验证"}

def status_thinking_settings(provider, model):
    endpoint = urlsplit(provider.get("base_url",""))
    if (endpoint.hostname == "dashscope.aliyuncs.com" and endpoint.path.rstrip("/") == "/compatible-mode/v1"
            and provider.get("protocol") == "chat_completions" and model == "qwen4-35b-a3b"):
        return {"enable_thinking": False}
    return None
