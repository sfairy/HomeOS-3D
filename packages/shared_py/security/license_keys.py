"""授权公钥的文件口径：指纹、keyId、完整性判定与原子落盘。

为什么单独成模块：同一份口径原先在四处各写一遍 ——

* ``ops/build/license_keys.py``（容器启动期把商店公钥镜像到主应用目录）；
* ``ops/build/docker/bootstrap_keys.py``（主应用启动期向授权服务器取公钥）；
* ``homeos-store/backend/api/modules/licensing/keys.py``（商店生成密钥对、对外声明 keyId）；
* ``homeos/backend/api/config.py``（主应用兜底按公钥文件算 keyId）。

四份都写「公钥**文件字节**的 sha256」，这一点不是随意的：商店把 PEM 原样下发，客户端按
收到的字节校验；任何一处改成「解析后重新序列化再算」，同一对密钥就会出现两个 keyId，
表现为租约验签通过而 keyId 对不上。判据与截断位数（前 16 位）也一样不能各写一份。

本模块只放**无第三方依赖**的口径与文件操作；密钥生成留在商店侧（需要 ``cryptography``）。
"""

from __future__ import annotations

import contextlib
import hashlib
import os
from pathlib import Path

#: 签名公钥文件名（商店生成、ops 同步、主应用读取三边共用）。
SIGNING_PUBLIC_KEY_FILENAME = "license-public.pem"

#: 传输公钥文件名（X25519，供授权请求体加密）。
TRANSPORT_PUBLIC_KEY_FILENAME = "license-transport-public.pem"

#: PEM 公钥的起始标记：判断「已完整写入」的最低要求（半截文件没有这一行）。
PUBLIC_KEY_MARKER = b"-----BEGIN PUBLIC KEY-----"

#: keyId 前缀；后面接公钥文件字节 sha256 的**前 16 位**。
KEY_ID_PREFIX = "hb-"


def public_key_sha256(path: Path) -> str:
    """公钥**文件字节**的 sha256（十六进制小写）。

    口径是文件里的原始字节，不是解析后重新序列化的公钥：商店把同一份 PEM 原样下发，
    客户端按收到的字节校验。
    """
    return hashlib.sha256(path.read_bytes()).hexdigest()


def derive_key_id(public_key_path: Path) -> str:
    """由公钥文件派生 keyId（``hb-<sha256 前 16 位>``）。"""
    return f"{KEY_ID_PREFIX}{public_key_sha256(public_key_path)[:16]}"


def is_pem_public_key(path: Path) -> bool:
    """文件是否已是完整 PEM 公钥（读不到 / 空文件 / 无 PEM 头都算否）。"""
    try:
        payload = path.read_bytes()
    except OSError:
        return False
    return bool(payload) and PUBLIC_KEY_MARKER in payload


def keys_ready(directory: Path) -> bool:
    """目录里签名 / 传输两个公钥是否都已是完整 PEM。"""
    return all(
        is_pem_public_key(directory / name)
        for name in (SIGNING_PUBLIC_KEY_FILENAME, TRANSPORT_PUBLIC_KEY_FILENAME)
    )


def write_key_atomically(path: Path, payload: bytes, *, mode: int = 0o644) -> None:
    """原子写 PEM：同目录临时文件 + ``fsync`` + ``os.replace``。

    公钥不是秘密，但**半截 PEM** 会被下一次启动当成「已存在」直接采用，于是把残缺字节的
    sha256 当成信任锚：服务端签发正常、客户端全部验签失败，日志里只有成功的激活记录。
    所以写入必须一次成型；``mode`` 用于私钥（0600）与公钥（0644）两种落盘。
    """
    temporary = path.with_name(f"{path.name}.tmp-{os.getpid()}-{os.urandom(4).hex()}")
    try:
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        if temporary.exists():
            with contextlib.suppress(OSError):
                temporary.unlink()


__all__ = [
    "KEY_ID_PREFIX",
    "PUBLIC_KEY_MARKER",
    "SIGNING_PUBLIC_KEY_FILENAME",
    "TRANSPORT_PUBLIC_KEY_FILENAME",
    "derive_key_id",
    "is_pem_public_key",
    "keys_ready",
    "public_key_sha256",
    "write_key_atomically",
]
