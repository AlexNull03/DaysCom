from keyring import get_password, set_password
from keyring.errors import KeyringError

from .errors import ServiceError


class CredentialStore:
    service_name = "DaysCom"

    def set(self, reference: str, secret: str) -> None:
        try:
            set_password(self.service_name, reference, secret)
        except KeyringError as error:
            raise ServiceError("credential_store_unavailable", f"无法保存到操作系统凭据库：{error}") from error

    def get(self, reference: str) -> str | None:
        try:
            return get_password(self.service_name, reference)
        except KeyringError as error:
            raise ServiceError("credential_store_unavailable", f"无法读取操作系统凭据库：{error}") from error


class MemoryCredentialStore(CredentialStore):
    def __init__(self):
        self.values: dict[str, str] = {}

    def set(self, reference: str, secret: str) -> None:
        self.values[reference] = secret

    def get(self, reference: str) -> str | None:
        return self.values.get(reference)
