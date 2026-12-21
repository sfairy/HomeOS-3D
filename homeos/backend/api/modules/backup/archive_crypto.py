"""备份归档加解密与解密流。"""
from __future__ import annotations

import logging
import os
from pathlib import Path

logger = logging.getLogger("homeos.backup.archive_crypto")

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

from .backup_format import (
    _INT64_MAX,
    FORMAT_VERSION,
    HA_PRECISION_FIELDS,
    JOB_TTL_SECONDS,
    KIND,
    MAGIC,
    MANIFEST_NAME,
    MAX_ARCHIVE,
    MAX_JSON,
    PAYLOAD_NAME,
    PRODUCT,
    RECOVERY_ASIDE,
    RECOVERY_DIR,
    RECOVERY_JOURNAL,
    RESTORE_COMMIT_KEY,
    REVISION_KEYS,
    ROLLBACK_KEEP,
    BackupError,
    _backups_prefix_in_data_dir,
    _copy_bounded,
    _extract_data_files,
    _hash,
    _now_iso,
    _overlaps_backups_dir,
    _remove_sidecars,
    _report_progress,
    _resolved,
    _safe_relative,
    _sync_directory,
    backup_busy_payload,
)

__all__ = [
    "FORMAT_VERSION",
    "HA_PRECISION_FIELDS",
    "JOB_TTL_SECONDS",
    "KIND",
    "MAGIC",
    "MANIFEST_NAME",
    "MAX_ARCHIVE",
    "MAX_JSON",
    "PAYLOAD_NAME",
    "PRODUCT",
    "RECOVERY_ASIDE",
    "RECOVERY_DIR",
    "RECOVERY_JOURNAL",
    "RESTORE_COMMIT_KEY",
    "REVISION_KEYS",
    "ROLLBACK_KEEP",
    "_INT64_MAX",
    "BackupError",
    "_backups_prefix_in_data_dir",
    "_copy_bounded",
    "_extract_data_files",
    "_hash",
    "_now_iso",
    "_overlaps_backups_dir",
    "_remove_sidecars",
    "_report_progress",
    "_resolved",
    "_safe_relative",
    "_sync_directory",
    "backup_busy_payload",
]


def _key(password: str | bytes, salt: bytes) -> bytes:
    raw = password.encode("utf-8") if isinstance(password, str) else password
    return Scrypt(salt=salt, length=32, n=32768, r=8, p=1).derive(raw)


def encrypt_archive(source: Path, target: Path, password: str) -> None:
    salt = os.urandom(16)
    nonce = os.urandom(12)
    header = MAGIC + salt + nonce
    encryptor = Cipher(algorithms.AES(_key(password, salt)), modes.GCM(nonce)).encryptor()
    # GCM AAD = MAGIC + salt + nonce
    encryptor.authenticate_additional_data(header)
    with source.open("rb") as reader, target.open("wb") as writer:
        writer.write(header)
        while True:
            chunk = reader.read(1024 * 1024)
            if not chunk:
                break
            writer.write(encryptor.update(chunk))
        writer.write(encryptor.finalize())
        writer.write(encryptor.tag)


def decrypt_archive(source: Path, target: Path, password: str) -> None:
    size = source.stat().st_size
    header_size = len(MAGIC) + 28
    if size > MAX_ARCHIVE or size < header_size + 16:
        raise BackupError("备份文件无效或超过 512 MB 上限。")
    with source.open("rb") as reader:
        header = reader.read(header_size)
        if not header.startswith(MAGIC):
            raise BackupError("不是有效的 HomeOS 加密备份文件。")
        salt = header[len(MAGIC) : len(MAGIC) + 16]
        nonce = header[-12:]
        reader.seek(size - 16)
        tag = reader.read(16)
    key = _key(password, salt)
    payload_size = size - header_size - 16
    partial = target.with_name(f"{target.name}.part")
    try:
        try:
            _stream_decrypt(
                source,
                partial,
                key=key,
                header=header,
                nonce=nonce,
                tag=tag,
                payload_size=payload_size,
                payload_offset=header_size,
                with_aad=True,
            )
        except Exception:
            # 早期包没有把 MAGIC+salt+nonce 作为 AAD：认证失败时按旧格式再流式解一次。
            _stream_decrypt(
                source,
                partial,
                key=key,
                header=header,
                nonce=nonce,
                tag=tag,
                payload_size=payload_size,
                payload_offset=header_size,
                with_aad=False,
            )
    except BackupError:
        raise
    except Exception as error:
        raise BackupError("备份密码不正确，或文件已损坏。") from error
    finally:
        if partial.exists():
            try:
                partial.unlink()
            except OSError:  # pragma: no cover - 清理失败不影响错误语义
                logger.debug("清理解密临时文件失败: %s", partial, exc_info=True)


# 数据库快照
def _stream_decrypt(
    source: Path,
    target: Path,
    *,
    key: bytes,
    header: bytes,
    nonce: bytes,
    tag: bytes,
    payload_size: int,
    payload_offset: int,
    with_aad: bool,
) -> None:
    """把 ``payload_size`` 字节密文按 1 MiB 流式解密到 ``target``（GCM 认证通过才落盘）。

    独立成函数是为了让 :func:`decrypt_archive` 只负责「读头 / 选 AAD / 清理临时文件」：
    循环 + 块大小 + finalize 这些细节放在这里，两个分支（新格式 / 旧格式）共用同一份。
    """
    chunk_size = 1024 * 1024
    decryptor = Cipher(algorithms.AES(key), modes.GCM(nonce, tag)).decryptor()
    if with_aad:
        decryptor.authenticate_additional_data(header)
    with source.open("rb") as reader, target.open("wb") as writer:
        reader.seek(payload_offset)
        remaining = payload_size
        while remaining > 0:
            chunk = reader.read(min(chunk_size, remaining))
            if not chunk:
                raise BackupError("备份文件被截断。")
            remaining -= len(chunk)
            writer.write(decryptor.update(chunk))
        writer.write(decryptor.finalize())
    os.replace(target, target.with_name(target.name.removesuffix(".part")))
