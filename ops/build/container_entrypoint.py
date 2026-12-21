from __future__ import annotations

import errno
import json
import os
import pwd
import shutil
import sys
from collections.abc import Mapping, MutableMapping, Sequence
from pathlib import Path

RUN_AS_USER = "homeos"

# 镜像内置的默认 UI 素材（种子），只读，随镜像升级更新
DEFAULT_ASSETS_DIR = "/app/assets-seed"

# 实例目录下需要保证有内容的子目录，与 spa_static._mount_replaceable_asset_dirs 一一对应
ASSET_SUBDIRECTORIES = ("backgrounds", "sounds", "logo")


def _path_from(environment: Mapping[str, str], key: str, fallback: str) -> Path:
    value = (environment.get(key) or "").strip()
    return Path(value or fallback)


def sync_license_keys(environment: MutableMapping[str, str]) -> None:
    """容器入口的尽力而为前置步骤：在降权前把商店公钥镜像到主应用目录。

    只有显式配置了 ``STORE_LICENSE_KEYS_DIR`` 才动手；播报一律关掉，留给角色启动器。
    """
    configured = (environment.get("STORE_LICENSE_KEYS_DIR") or "").strip()
    if not configured:
        return
    try:
        from ops.build.license_keys import sync_store_keys
    except Exception as error:
        print(f"授权公钥：未加载同步模块（{error}），跳过。", file=sys.stderr, flush=True)
        return
    try:
        sync_store_keys(store_dir=configured, environment=dict(environment), announce=False)
    except Exception as error:
        print(f"授权公钥：同步失败（{error}），交由主应用启动自检处理。", file=sys.stderr, flush=True)


def _app_data_dir(environment: Mapping[str, str]) -> str | None:
    """主应用数据目录（``HOMEOS_DATA_DIR``）。"""
    value = (environment.get("HOMEOS_DATA_DIR") or "").strip()
    return value or None


def storage_directories(environment: Mapping[str, str]) -> tuple[Path, ...]:
    """需要校正属主的可写目录。"""
    candidates: list[Path] = []

    app_data_dir = _app_data_dir(environment)
    if app_data_dir is not None:
        candidates.append(Path(app_data_dir))
    elif "STORE_DATA_DIR" not in environment:
        candidates.append(Path("/data"))

    # 备份目录必须单独校正属主：bind mount 不继承镜像内 chown，宿主通常是 root 755
    backups_dir = (environment.get("HOMEOS_BACKUPS_DIR") or "").strip()
    if backups_dir:
        candidates.append(Path(backups_dir))

    if "STORE_DATA_DIR" in environment:
        candidates.append(Path(environment["STORE_DATA_DIR"]))
    if "STORE_LICENSE_KEYS_DIR" in environment:
        candidates.append(Path(environment["STORE_LICENSE_KEYS_DIR"]))
    if "APP_CLIENT_KEYS_DIR" in environment:
        candidates.append(Path(environment["APP_CLIENT_KEYS_DIR"]))

    ha_credential_path = Path(environment.get("APP_HA_CREDENTIAL_FILE", "/run/secrets/ha_credentials.key"))
    if app_data_dir is not None or "APP_HA_CREDENTIAL_FILE" in environment:
        candidates.extend(
            (
                ha_credential_path.parent,
                Path(
                    environment.get(
                        "APP_LICENSE_CREDENTIAL_FILE",
                        "/run/secrets/license_credentials.key",
                    )
                ).parent,
            )
        )

    return tuple(dict.fromkeys(path.resolve() for path in candidates))


def seed_default_assets(
    environment: Mapping[str, str],
    user_name: str = RUN_AS_USER,
) -> None:
    """首次启动把镜像内置素材铺进实例目录（宿主 bind mount 为空时补齐默认素材）。

    语义边界：**只补空目录**（某个子目录已有任何内容就视为管理员素材，不动）；
    清空子目录 = 恢复出厂默认；替换/删除单个文件后重启不会复活默认文件。
    """
    target = _path_from(environment, "HOMEOS_ASSETS_DIR", "/app/assets")
    source = _path_from(environment, "HOMEOS_ASSETS_DEFAULT_DIR", DEFAULT_ASSETS_DIR)
    if not source.is_dir():
        return
    try:
        if target.resolve() == source.resolve():
            return
    except OSError:
        return

    seeded: list[Path] = []
    try:
        target.mkdir(parents=True, exist_ok=True)
        for name in ASSET_SUBDIRECTORIES:
            source_dir = source / name
            if not source_dir.is_dir():
                continue
            destination = target / name
            if destination.is_dir() and any(destination.iterdir()):
                continue
            # 先铺到同级临时目录再整体 rename 进位，避免拷贝中途被杀留下半成品
            staging = target / f".{name}.seed-tmp"
            shutil.rmtree(staging, ignore_errors=True)
            shutil.copytree(source_dir, staging)
            if destination.is_dir():
                shutil.rmtree(destination, ignore_errors=True)
            os.replace(staging, destination)
            seeded.append(destination)
    except OSError as error:
        for name in ASSET_SUBDIRECTORIES:
            shutil.rmtree(target / f".{name}.seed-tmp", ignore_errors=True)
        print(
            f"警告：默认素材未能铺到 {target}（{error.strerror or error}）。"
            "该目录若是只读挂载，请清空后重试或改由宿主机自行放置素材。",
            file=sys.stderr,
            flush=True,
        )
        return

    if not seeded:
        return

    print(
        f"默认素材：已铺入 {target}（{', '.join(path.name for path in seeded)}）",
        file=sys.stderr,
        flush=True,
    )
    try:
        account = pwd.getpwnam(user_name)
        os.chown(target, account.pw_uid, account.pw_gid)
        for destination in seeded:
            chown_tree_if_needed(destination, account.pw_uid, account.pw_gid)
    except (KeyError, OSError) as error:
        print(
            f"警告：默认素材已铺好，但属主未能改为 {user_name}（{error}）。"
            "宿主上编辑这些文件可能需要 sudo。",
            file=sys.stderr,
            flush=True,
        )


def chown_tree_if_needed(root: Path, uid: int, gid: int) -> None:
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    root_stat = root.stat()
    if root_stat.st_uid == uid and root_stat.st_gid == gid:
        return

    for current, directory_names, file_names in os.walk(root, followlinks=False):
        current_path = Path(current)
        os.chown(current_path, uid, gid)
        read_only_children: list[str] = []
        for name in (*directory_names, *file_names):
            try:
                os.chown(current_path / name, uid, gid, follow_symlinks=False)
            except OSError as error:
                if error.errno != errno.EROFS:
                    raise
                # 嵌在可写目录里的只读挂载（如同机部署的 :ro 公钥卷），剪掉这棵子树继续走
                read_only_children.append(name)
        if read_only_children:
            directory_names[:] = [name for name in directory_names if name not in read_only_children]


def is_read_only(path: Path) -> bool:
    """判断 path 所在挂载是否只读（目录不存在时上溯到最近的已存在祖先）。"""
    probe = path
    while True:
        try:
            return bool(os.statvfs(probe).f_flag & os.ST_RDONLY)
        except FileNotFoundError:
            parent = probe.parent
            if parent == probe:
                return False
            probe = parent
        except OSError:
            return not os.access(probe, os.W_OK)


def initialize_permissions(
    environment: MutableMapping[str, str],
    user_name: str = RUN_AS_USER,
) -> None:
    if os.geteuid() != 0:
        return

    account = pwd.getpwnam(user_name)
    # 备份目录保持原模式（0755），供宿主管理员账号读取备份包
    backups = (environment.get("HOMEOS_BACKUPS_DIR") or "").strip()
    backups_path = Path(backups).resolve() if backups else None
    for directory in storage_directories(environment):
        if is_read_only(directory):
            continue
        try:
            chown_tree_if_needed(directory, account.pw_uid, account.pw_gid)
            if directory != backups_path:
                os.chmod(directory, 0o700)
        except OSError as error:
            if error.errno == errno.EROFS:
                continue
            if error.errno in {errno.EACCES, errno.EPERM}:
                print(
                    f'警告：无法校正 {directory} 的属主（{error.strerror}）。'
                    f'该目录若是跨机器拷入的，请确认 uid {account.pw_uid} 可读'
                    '（文件 644、目录 755）。',
                    file=sys.stderr,
                    flush=True,
                )
                continue
            raise

    os.initgroups(user_name, account.pw_gid)
    os.setgid(account.pw_gid)
    os.setuid(account.pw_uid)
    environment["HOME"] = account.pw_dir


def initialize_addon_options(environment: MutableMapping[str, str]) -> None:
    """在降权前读取 HA Add-on 的 options.json 里受支持的网络选项（仅 APP_UPDATE_CHANNEL=addon 时）。"""
    path = (environment.get("APP_ADDON_OPTIONS_FILE") or "").strip()
    if not path or environment.get("APP_UPDATE_CHANNEL") != "addon":
        return
    if "APP_ADDITIONAL_PUBLIC_ORIGINS" in environment:
        return  # 显式配置优先
    try:
        options = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return
    except (OSError, ValueError) as error:
        raise SystemExit("HomeOS 无法读取应用配置 options.json。") from error
    origins = options.get("additional_public_origins", []) if isinstance(options, dict) else None
    if not isinstance(origins, list) or any(not isinstance(value, str) or "," in value for value in origins):
        raise SystemExit("additional_public_origins 必须是完整 HTTP/HTTPS 来源地址列表。")
    environment["APP_ADDITIONAL_PUBLIC_ORIGINS"] = ",".join(
        value.strip() for value in origins if value.strip()
    )


def main(arguments: Sequence[str] | None = None) -> None:
    command = list(arguments if arguments is not None else sys.argv[1:])
    if not command:
        raise SystemExit("HomeOS container command is missing.")
    initialize_addon_options(os.environ)
    sync_license_keys(os.environ)
    # 必须在 initialize_permissions 之前：它末尾会 setuid 降权
    seed_default_assets(os.environ)
    initialize_permissions(os.environ)
    os.execvp(command[0], command)


if __name__ == "__main__":
    main()
