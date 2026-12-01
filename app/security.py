"""Server-side security helpers: the data-folder secret key, encryption of stored API keys,
the real client IP behind nginx, and the outbound-address check (no requests to internal hosts).

Rules followed here (see the intranet security standard):
- secrets are generated on the server, kept in the data folder, never in code or in the browser;
- a secret that is missing is generated, one that is too short refuses to start;
- the program trusts only the X-Real-IP header written by nginx, never X-Forwarded-For from the visitor;
- addresses the program calls on its own must be HTTPS and must not point at localhost or internal networks.
"""
import base64
import contextvars
import hashlib
import hmac
import ipaddress
import os
import secrets
import socket
from urllib.parse import urlparse

from . import db

KEY_PATH = db.DATA_DIR / "secret.key"
MIN_KEY_BYTES = 32

# The deployment says whether a reverse proxy (nginx) sits in front: CMS_TRUST_PROXY=1 in docker-compose and the
# systemd unit. Without it (start.bat / start_lan.bat on a PC) visitor-supplied headers are ignored.
TRUST_PROXY = os.environ.get("CMS_TRUST_PROXY", "").strip() in ("1", "true", "yes")

# client IP of the request being handled, so audit entries can record it without passing it everywhere
current_ip = contextvars.ContextVar("current_ip", default=None)


# ---------------------------------------------------------------- secret key
_key = None


def load_key() -> bytes:
    """The installation's secret (random, 32 bytes, data/secret.key). Created on first start."""
    global _key
    if _key is not None:
        return _key
    db.DATA_DIR.mkdir(exist_ok=True)
    if not KEY_PATH.exists():
        raw = secrets.token_bytes(MIN_KEY_BYTES)
        fd = os.open(KEY_PATH, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(raw)
    raw = KEY_PATH.read_bytes()
    if len(raw) < MIN_KEY_BYTES or raw == b"\0" * len(raw):
        raise RuntimeError(f"{KEY_PATH} 无效（至少 {MIN_KEY_BYTES} 字节随机数）。请恢复备份中的密钥文件，"
                           f"或删除它让程序重新生成（重新生成后需要重新填写 API Key）/ invalid secret key file")
    _key = raw
    return _key


def _subkey(label: bytes) -> bytes:
    return hmac.new(load_key(), label, hashlib.sha256).digest()


# ---------------------------------------------------------------- encryption of stored secrets
# Encrypt-then-MAC with HMAC-SHA256 as the pseudo-random function (counter-mode keystream + tag).
# Standard library only, so the Windows version needs no extra packages.
_PREFIX = "enc1:"


def _stream(key: bytes, nonce: bytes, n: int) -> bytes:
    out, counter = bytearray(), 0
    while len(out) < n:
        out += hmac.new(key, nonce + counter.to_bytes(8, "big"), hashlib.sha256).digest()
        counter += 1
    return bytes(out[:n])


def encrypt(text: str) -> str:
    if not text:
        return ""
    data = text.encode("utf-8")
    nonce = secrets.token_bytes(16)
    ct = bytes(a ^ b for a, b in zip(data, _stream(_subkey(b"enc"), nonce, len(data))))
    tag = hmac.new(_subkey(b"mac"), nonce + ct, hashlib.sha256).digest()
    return _PREFIX + base64.urlsafe_b64encode(nonce + ct + tag).decode()


def decrypt(value: str) -> str:
    if not value:
        return ""
    if not value.startswith(_PREFIX):
        raise ValueError("not an encrypted value")
    raw = base64.urlsafe_b64decode(value[len(_PREFIX):].encode())
    nonce, ct, tag = raw[:16], raw[16:-32], raw[-32:]
    if not hmac.compare_digest(tag, hmac.new(_subkey(b"mac"), nonce + ct, hashlib.sha256).digest()):
        raise ValueError("密钥文件与加密数据不匹配 / secret key does not match the stored value")
    return bytes(a ^ b for a, b in zip(ct, _stream(_subkey(b"enc"), nonce, len(ct)))).decode("utf-8")


def is_encrypted(value) -> bool:
    return isinstance(value, str) and value.startswith(_PREFIX)


# ---------------------------------------------------------------- requests
def client_ip(request) -> str:
    if TRUST_PROXY:
        ip = (request.headers.get("x-real-ip") or "").strip()
        if ip:
            return ip[:64]
    return request.client.host if request.client else "?"


def is_https(request) -> bool:
    if request.url.scheme == "https":
        return True
    return TRUST_PROXY and request.headers.get("x-forwarded-proto", "").lower() == "https"


# ---------------------------------------------------------------- outbound addresses (SSRF)
def _public(ip) -> bool:
    ip = ipaddress.ip_address(ip)
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast
                or ip.is_reserved or ip.is_unspecified or (ip.version == 4 and ip in ipaddress.ip_network("100.64.0.0/10")))


def check_outbound_url(url: str, resolve: bool = True) -> str:
    """Raise ValueError unless url is https:// to a public host. With resolve=True the host name is looked up and every
    address it resolves to must be public (stops names that point at internal machines)."""
    u = urlparse((url or "").strip())
    if u.scheme != "https":
        raise ValueError("接口地址必须以 https:// 开头 / The API address must start with https://")
    host = (u.hostname or "").strip().rstrip(".").lower()
    if not host or host == "localhost" or host.endswith(".localhost") or host.endswith(".local") \
            or host.endswith(".internal") or u.username or u.password:
        raise ValueError("不允许访问本机或内网地址 / Local and internal addresses are not allowed")
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None:
        if not _public(literal):
            raise ValueError("不允许访问本机或内网地址 / Local and internal addresses are not allowed")
        return url
    if "." not in host:
        raise ValueError("不允许访问本机或内网地址 / Local and internal addresses are not allowed")
    if resolve:
        try:
            infos = socket.getaddrinfo(host, u.port or 443, proto=socket.IPPROTO_TCP)
        except OSError:
            if os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy"):
                return url   # name resolved by the outbound proxy, which enforces the whitelist
            raise ValueError(f"无法解析接口地址 {host} / Cannot resolve {host}")
        if not infos or not all(_public(i[4][0]) for i in infos):
            raise ValueError("接口地址指向内网，已拒绝 / The API address points to an internal network")
    return url
