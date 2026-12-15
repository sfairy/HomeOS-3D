"""容器启动期的授权公钥同步：把授权商店写出的公钥镜像到主应用读取的 keys/。

公钥必须现算 sha256 注入环境变量（商店首次启动随机生成密钥对）。
指纹 / keyId / PEM 完整性 / 原子写的真源在 ``homeos_shared.license_keys``。
"""

from __future__ import annotations

import importlib
import os
import sys
from collections.abc import Mapping
from pathlib import Path

# 源码态 packages/shared-py 不在 sys.path；镜像由 PYTHONPATH 提供
_SHARED_PY = Path(__file__).resolve().parents[1] / "packages" / "shared-py"
if _SHARED_PY.is_dir() and str(_SHARED_PY) not in sys.path:
    sys.path.insert(0, str(_SHARED_PY))

from homeos_shared.license_keys import (
    SIGNING_PUBLIC_KEY_FILENAME,
    TRANSPORT_PUBLIC_KEY_FILENAME,
    derive_key_id,
    keys_ready,
    public_key_sha256,
    write_key_atomically,
)

DEFAULT_STORE_KEYS_DIR = Path(__file__).resolve().parents[1] / "homeos-store" / "keys" / "local"
DEFAULT_CLIENT_KEYS_DIR = Path(__file__).resolve().parents[1] / "keys"


def _mirror_public(sync_dir: Path, source: Path | None, name: str) -> bool:
    """按字节同步一个公钥；返回是否发生了变更。

    **来源缺失时不删镜像**：公钥缺失会让主应用启动期拒绝启动，一次共享目录没挂上
    不该翻译成「把信任锚删掉」。残留旧公钥代价远小于把在跑的部署打挂。
    """
    target = sync_dir / name
    if source is None or not source.is_file():
        return False
    payload = source.read_bytes()
    if target.is_file() and target.read_bytes() == payload:
        return False
    write_key_atomically(target, payload)
    return True


def sync_client_keys(
    sync_dir: Path,
    sources: tuple[tuple[Path, str], ...],
) -> list[str]:
    """把商店公钥镜像到主应用目录；返回发生变更的文件名。"""
    sync_dir.mkdir(parents=True, exist_ok=True)
    sync_dir.chmod(0o755)
    changed: list[str] = []
    for source, name in sources:
        if _mirror_public(sync_dir, source, name):
            changed.append(name)
    return changed


def apply_client_key_env(environment: dict, client_keys_dir: Path) -> dict:
    """按已同步的公钥目录写入主应用的路径与指纹环境变量。

    **不覆盖部署方显式钉死的指纹**：避免把「首次取钥被中间人替换」变成静默通过。
    """
    signing = client_keys_dir / SIGNING_PUBLIC_KEY_FILENAME
    transport = client_keys_dir / TRANSPORT_PUBLIC_KEY_FILENAME
    environment["APP_LICENSE_PUBLIC_KEY_FILE"] = str(signing)
    environment["APP_LICENSE_TRANSPORT_PUBLIC_KEY_FILE"] = str(transport)
    pinned_signing = str(environment.get("APP_LICENSE_PUBLIC_KEY_SHA256") or "").strip()
    pinned_transport = str(environment.get("APP_LICENSE_TRANSPORT_PUBLIC_KEY_SHA256") or "").strip()
    environment["APP_LICENSE_PUBLIC_KEY_SHA256"] = pinned_signing or public_key_sha256(signing)
    environment["APP_LICENSE_TRANSPORT_PUBLIC_KEY_SHA256"] = pinned_transport or public_key_sha256(transport)
    return environment


def _licensing_keys_module():
    """取商店的密钥模块，兼容源码态（src.）与发行态（app.）两种布局。"""
    for name in ("src.licensing.keys", "app.licensing.keys"):
        try:
            return importlib.import_module(name)
        except ImportError:
            continue
    raise ImportError("找不到商店密钥模块（src.licensing.keys / app.licensing.keys）")


def ensure_store_keys(keys_dir: Path) -> None:
    """确保商店私钥存在；这是本模块里唯一会生成密钥的地方。"""
    license_keys = _licensing_keys_module()

    keys_dir.mkdir(parents=True, exist_ok=True, mode=0o700)

    signing = license_keys.generate_ed25519(
        license_keys.KeyPairPaths(
            keys_dir / "license-private.pem",
            keys_dir / SIGNING_PUBLIC_KEY_FILENAME,
        )
    )
    transport = license_keys.generate_x25519(
        license_keys.KeyPairPaths(
            keys_dir / "license-transport-private.pem",
            keys_dir / TRANSPORT_PUBLIC_KEY_FILENAME,
        )
    )
    if signing.created:
        print(f"已生成授权签名密钥：sha256={signing.sha256}", flush=True)
    if transport.created:
        print(f"已生成授权传输密钥：sha256={transport.sha256}", flush=True)


def _configured_value(environment: Mapping[str, str] | None, key: str) -> str:
    """读配置：给了 environment 就用它，否则读进程环境；路径解析统一走同一个 dict。"""
    if environment is not None:
        return str(environment.get(key) or "").strip()
    return os.getenv(key, "").strip()


def store_keys_dir(
    explicit: str | Path | None = None,
    environment: Mapping[str, str] | None = None,
) -> Path:
    """商店公钥来源目录：显式参数 > STORE_LICENSE_KEYS_DIR > 同机默认位置。"""
    if explicit:
        return Path(explicit).expanduser()
    configured = _configured_value(environment, "STORE_LICENSE_KEYS_DIR")
    return Path(configured).expanduser() if configured else DEFAULT_STORE_KEYS_DIR


def client_keys_dir(
    explicit: str | Path | None = None,
    environment: Mapping[str, str] | None = None,
) -> Path:
    """主应用读取公钥的目录：显式参数 > APP_CLIENT_KEYS_DIR > 项目内 keys/。"""
    if explicit:
        return Path(explicit).expanduser()
    configured = _configured_value(environment, "APP_CLIENT_KEYS_DIR")
    return Path(configured).expanduser() if configured else DEFAULT_CLIENT_KEYS_DIR


def sync_store_keys(
    *,
    store_dir: str | Path | None = None,
    target_dir: str | Path | None = None,
    environment: dict | None = None,
    log=None,
    announce: bool = True,
) -> dict[str, str]:
    """同机部署：把商店公钥同步到主应用目录，并把指纹写进环境变量。

    返回写入的覆盖项；空字典表示商店公钥还没就位（不抛异常，让信任锚自检给出精确报错）。
    announce=False 用于容器入口的「尽力而为」层，播报留给角色启动器。
    """

    def _log(message: str) -> None:
        if not announce:
            return
        if log is not None:
            log(message)
        else:
            print(f"授权公钥：{message}", flush=True)

    source_dir = store_keys_dir(store_dir, environment)
    target = client_keys_dir(target_dir, environment)

    signing = source_dir / SIGNING_PUBLIC_KEY_FILENAME
    transport = source_dir / TRANSPORT_PUBLIC_KEY_FILENAME
    if not signing.is_file() or not transport.is_file():
        if keys_ready(target):
            _log(f"未找到商店公钥（{source_dir}），沿用已有目录 {target}。")
            if environment is not None:
                apply_client_key_env(environment, target)
            return _env_overrides(target)
        _log(f"警告：未找到商店公钥（{source_dir}），且 {target} 也没有可用公钥。")
        return {}

    changed = sync_client_keys(
        target,
        (
            (signing, SIGNING_PUBLIC_KEY_FILENAME),
            (transport, TRANSPORT_PUBLIC_KEY_FILENAME),
        ),
    )
    if changed:
        _log(f"已同步商店授权公钥到 {target}：{'、'.join(changed)}")
    if environment is not None:
        apply_client_key_env(environment, target)
    _log(f"就绪目录 {target}（签名 keyId={derive_key_id(target / SIGNING_PUBLIC_KEY_FILENAME)}）")
    return _env_overrides(target)


def _env_overrides(target: Path) -> dict[str, str]:
    """供调用方直接注入子进程的环境变量覆盖项。"""
    return {
        "APP_LICENSE_PUBLIC_KEY_FILE": str(target / SIGNING_PUBLIC_KEY_FILENAME),
        "APP_LICENSE_TRANSPORT_PUBLIC_KEY_FILE": str(target / TRANSPORT_PUBLIC_KEY_FILENAME),
        "APP_LICENSE_PUBLIC_KEY_SHA256": public_key_sha256(target / SIGNING_PUBLIC_KEY_FILENAME),
        "APP_LICENSE_TRANSPORT_PUBLIC_KEY_SHA256": public_key_sha256(target / TRANSPORT_PUBLIC_KEY_FILENAME),
    }


def _cli_dev_env() -> int:
    """dev-env 子命令（ops/dev.mjs 调用）：生成/镜像公钥，把环境变量覆盖项以单行 JSON 打到 stdout。"""
    import json
    import sys

    root = Path(__file__).resolve().parents[1]
    for candidate in (str(root / "homeos-store" / "backend"), str(root)):
        if candidate not in sys.path:
            sys.path.insert(0, candidate)

    keys_dir = root / "homeos-store" / "keys" / "local"
    target = root / "keys"
    ensure_store_keys(keys_dir)
    overrides = sync_store_keys(
        store_dir=keys_dir,
        target_dir=target,
        log=lambda message: print(f"授权公钥：{message}", file=sys.stderr, flush=True),
    )
    print(json.dumps(overrides, ensure_ascii=False), flush=True)
    return 0


def main(arguments: list[str] | None = None) -> int:
    """模块级 CLI：目前只服务本地开发启动器。"""
    import sys

    argv = list(arguments if arguments is not None else sys.argv[1:])
    if argv[:1] == ["dev-env"]:
        return _cli_dev_env()
    print("用法：python -m ops.license_keys dev-env", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
