#!/usr/bin/env python3
"""构建编排：把两个项目的产物统一收敛到工作区根 ``dist/``。

与 ``ops/dev/dev.mjs``（本地联调）互补，本脚本负责**分发级构建**：

  dist/
    homeos/
      frontend/
      backend/linux-<arch>/
    homeos-store/
      frontend/
      backend/linux-<arch>/
    packages/shared/          # @homeos/shared 的 ESM / CJS 压缩哈希产物（不含声明与 map，不进镜像）

子命令：

  backend [--arch ARCH] [--project app|store|all]
      用 Docker ``backend-export`` 阶段把 Cython 加密后端导出到 dist。
      必须在 Linux 容器内按目标架构编译。

  image [--arch ARCH] [--project app|store|all] [--tag TAG] [--push]
      从 dist/ 组装运行镜像，后端 .so 与前端产物直接 COPY 自 dist。

  clean [--project app|store|all]
      删除 dist/ 下对应项目的产物。

前端由宿主机 ``bun run build:frontend`` 产出；本脚本只管后端与镜像。
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

ROOT = Path(__file__).resolve().parents[2]
DIST_ROOT = ROOT / 'dist'
DOCKERFILE = ROOT / 'Dockerfile'

PINS_FILE = ROOT / 'ops' / 'build' / 'pins.json'
BASE_MIRROR_ENV = 'HOMEOS_BASE_MIRROR'
PIP_INDEX_ENV = 'HOMEOS_PIP_INDEX'
APT_MIRROR_ENV = 'HOMEOS_APT_MIRROR'


def base_image(key: str) -> str:
    """基础镜像的官方引用（``<tag>@sha256:<digest>``），真源在 ``ops/build/pins.json``。

    刻意不在本文件重写一遍 tag 与摘要，避免第二个漂移点。
    ``digest`` 为空表示该镜像刻意浮动（目前只有 caddy），此时只返回 tag。
    """
    pins = json.loads(PINS_FILE.read_text(encoding='utf-8'))['images']
    pin = pins[key]
    digest = str(pin.get('digest') or '').strip()
    tag = pin['upstream_tag']
    return f'{tag}@{digest}' if digest else tag


def load_env_file(path: Path) -> None:
    """把仓库根 ``.env`` 读进 ``os.environ``（真实环境变量优先）。"""
    try:
        lines = path.read_text(encoding='utf-8').splitlines()
    except OSError:
        return
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, _, value = line.partition('=')
        key = key.strip()
        if not key:
            continue
        os.environ.setdefault(key, value.strip().strip('"').strip("'"))


class Project(NamedTuple):
    key: str
    name: str
    backend_pkg: str
    #: 仓库内的项目目录名，Dockerfile ``--build-arg PROJECT`` 取值，与 name 同值
    source: str
    export_target: str
    image_target: str


PROJECTS: dict[str, Project] = {
    'app': Project('app', 'homeos', 'api', 'homeos', 'backend-export', 'app'),
    'store': Project('store', 'homeos-store', 'api', 'homeos-store', 'backend-export', 'store'),
}

ARCH_ALIASES = {
    'x86_64': 'amd64',
    'amd64': 'amd64',
    'aarch64': 'arm64',
    'arm64': 'arm64',
}


def docker_bin() -> str:
    resolved = shutil.which('docker')
    if not resolved:
        raise SystemExit('找不到 docker 可执行文件，请先安装并确保它在 PATH 中')
    return resolved


def repo_version() -> str:
    payload = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))
    version = payload.get('version') if isinstance(payload, dict) else None
    if not isinstance(version, str) or not version.strip():
        raise SystemExit('仓库根 package.json 缺少 version，无法确定产物版本')
    return version.strip()


def normalize_arch(value: str) -> str:
    arch = ARCH_ALIASES.get(value.strip().lower())
    if arch is None:
        raise SystemExit(f'不支持的架构 {value!r}（可用 amd64 / arm64）')
    return arch


def host_arch() -> str:
    """默认目标架构：优先跟随 Docker 守护进程，取不到再退回本机机器架构。"""
    try:
        output = subprocess.check_output(
            [docker_bin(), 'version', '--format', '{{.Server.Arch}}'],
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()
    except (OSError, subprocess.CalledProcessError):
        output = ''
    return normalize_arch(output or platform.machine())


def selected_projects(value: str) -> list[Project]:
    if value == 'all':
        return list(PROJECTS.values())
    return [PROJECTS[value]]


def run(command: list[str]) -> None:
    print('+ ' + ' '.join(command), flush=True)
    subprocess.check_call(command)


def buildx_cache_args(args: argparse.Namespace) -> list[str]:
    extra: list[str] = []
    for dest in ('cache_from', 'cache_to'):
        for value in getattr(args, dest) or []:
            extra += [f'--{dest.replace("_", "-")}', value]
    return extra


def _mirrored(mirror: str, official_image: str) -> str:
    """把官方镜像换成镜像站引用；镜像站摘要与上游不同，必须显式去掉摘要并打印警告。"""
    host = mirror.strip().rstrip('/')
    if not host:
        return official_image
    name, _, tag = official_image.partition(':')
    digestless = tag.split('@', 1)[0]
    if digestless != tag:
        print(
            f'[build] 警告：--base-mirror 生效，{name} 的基础镜像摘要被丢弃'
            f'（{tag.split("@", 1)[1][:19]}…）—— 镜像站摘要与上游不同，无法复用。'
            ' 只有在完全信任镜像站时才这样构建。',
            file=sys.stderr,
        )
    return f'{host}/library/{name}:{digestless}' if digestless else f'{host}/library/{name}'


def base_image_args(args: argparse.Namespace, *, with_build_mirrors: bool = False) -> list[str]:
    mirror = (getattr(args, 'base_mirror', None) or os.getenv(BASE_MIRROR_ENV, '')).strip()
    python_image = args.python_image or (_mirrored(mirror, base_image('python')) if mirror else '')
    caddy_image = args.caddy_image or (_mirrored(mirror, base_image('caddy')) if mirror else '')
    extra: list[str] = []
    if python_image:
        extra += ['--build-arg', f'PYTHON_IMAGE={python_image}']
    if caddy_image:
        extra += ['--build-arg', f'CADDY_IMAGE={caddy_image}']
    # pip / apt 源只在编译阶段有用，构建容器可能连不上 pypi.org / deb.debian.org
    if with_build_mirrors:
        pip_index = (getattr(args, 'pip_index', None) or os.getenv(PIP_INDEX_ENV, '')).strip()
        if pip_index:
            extra += ['--build-arg', f'PIP_INDEX_URL={pip_index}']
        apt_mirror = (getattr(args, 'apt_mirror', None) or os.getenv(APT_MIRROR_ENV, '')).strip()
        if apt_mirror:
            extra += ['--build-arg', f'APT_MIRROR={apt_mirror}']
    return extra


def _validate_backend_export(directory: Path, project: Project, *, cleanup: bool = True) -> None:
    """导出的后端产物必须是完整的加密后端树（buildx 中断会留下半残目录）。

    判据：后端包目录存在且非空；至少有一个 .so（不应剩 .py）。
    不能用 project.source 判目录——那是仓库目录名，产物目录用包名。
    """
    app_package = directory / project.backend_pkg
    so_count = sum(1 for _ in directory.rglob("*.so"))
    problems: list[str] = []
    if not app_package.is_dir() or not any(app_package.iterdir()):
        problems.append(f"缺少 {project.backend_pkg}/ 包目录（或其为空）")
    if so_count == 0:
        problems.append("没有任何 .so（加密编译产物缺失）")
    if not problems:
        return
    if cleanup:
        shutil.rmtree(directory, ignore_errors=True)
    try:
        shown = directory.relative_to(ROOT)
    except ValueError:
        shown = directory
    raise SystemExit(
        f'后端导出产物不完整（{shown}）：{"；".join(problems)}。'
        '常见原因是导出途中磁盘写满 / buildkit 被中断；请重跑 backend 导出。'
    )


def export_backend(args: argparse.Namespace) -> None:
    arch = normalize_arch(args.arch) if args.arch else host_arch()
    version = repo_version()
    for project in selected_projects(args.project):
        dest = DIST_ROOT / project.name / 'backend' / f'linux-{arch}'
        # 先导到临时目录、校验完整后再替换，避免中断后旧产物被删掉、新产物又不完整
        staging = dest.with_name(f'{dest.name}.tmp-{os.getpid()}')
        shutil.rmtree(staging, ignore_errors=True)
        dest.parent.mkdir(parents=True, exist_ok=True)
        print(f'导出加密后端 {project.name}（linux-{arch}）→ {dest.relative_to(ROOT)}', flush=True)
        try:
            run([
                docker_bin(), 'buildx', 'build',
                '--file', str(DOCKERFILE),
                '--target', project.export_target,
                '--build-arg', f'PROJECT={project.source}',
                '--build-arg', f'BACKEND_PKG={project.backend_pkg}',
                '--output', f'type=local,dest={staging}',
                '--build-arg', f'HOMEOS_VERSION={version}',
                *base_image_args(args, with_build_mirrors=True),
                *buildx_cache_args(args),
                str(ROOT),
            ])
            _validate_backend_export(staging, project)
        except BaseException:
            shutil.rmtree(staging, ignore_errors=True)
            raise
        shutil.rmtree(dest, ignore_errors=True)
        shutil.move(str(staging), str(dest))


def build_image(args: argparse.Namespace) -> None:
    arch = normalize_arch(args.arch) if args.arch else host_arch()
    version = repo_version()
    for project in selected_projects(args.project):
        backend = DIST_ROOT / project.name / 'backend' / f'linux-{arch}'
        frontend = DIST_ROOT / project.name / 'frontend'
        if not backend.is_dir():
            raise SystemExit(
                f'缺少后端产物 {backend.relative_to(ROOT)}；'
                f'先执行 python3 ops/build/build.py backend --project {project.key} --arch {arch}'
            )
        _validate_backend_export(backend, project, cleanup=False)
        if not frontend.is_dir():
            raise SystemExit(
                f'缺少前端产物 {frontend.relative_to(ROOT)}；先执行 bun run build:frontend'
            )
        tag = args.tag or f'{project.name}:{version}'
        output = ['--push'] if args.push else ['--load']
        print(f'组装运行镜像 {project.name}（linux-{arch}，tag {tag}）', flush=True)
        run([
            docker_bin(), 'buildx', 'build',
            '--file', str(DOCKERFILE),
            '--target', project.image_target,
            '--build-arg', f'HOMEOS_VERSION={version}',
            '--build-arg', f'BACKEND_PLATFORM=linux-{arch}',
            *base_image_args(args),
            '--tag', tag,
            *output,
            *buildx_cache_args(args),
            str(ROOT),
        ])


def clean(args: argparse.Namespace) -> None:
    for project in selected_projects(args.project):
        target = DIST_ROOT / project.name
        if target.is_dir():
            shutil.rmtree(target)
            print(f'已删除 {target.relative_to(ROOT)}', flush=True)


def _add_common_options(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        '--project',
        choices=['app', 'store', 'all'],
        default='all',
        help='目标项目（默认 all）；app 即主应用',
    )


def _add_cache_options(parser: argparse.ArgumentParser) -> None:
    parser.add_argument('--cache-from', action='append', default=[], metavar='SPEC', help='透传 buildx --cache-from（可重复）')
    parser.add_argument('--cache-to', action='append', default=[], metavar='SPEC', help='透传 buildx --cache-to（可重复）')


def _add_base_image_options(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        '--base-mirror',
        metavar='REGISTRY',
        default=None,
        help=f'基础镜像镜像站，如 docker.m.daocloud.io；也可用环境变量 {BASE_MIRROR_ENV}。'
        'Docker Hub 拉不动时用它把 python / caddy 基础镜像整体切到镜像站',
    )
    parser.add_argument('--python-image', metavar='REF', help=f'直接指定 Python 基础镜像（默认 {base_image("python")}）')
    parser.add_argument('--caddy-image', metavar='REF', help=f'直接指定 Caddy 基础镜像（默认 {base_image("caddy")}）')
    parser.add_argument(
        '--pip-index',
        metavar='URL',
        default=None,
        help=f'安装后端依赖用的 PyPI 索引，如 https://pypi.tuna.tsinghua.edu.cn/simple；'
        f'也可用环境变量 {PIP_INDEX_ENV}。构建容器连不上 pypi.org 时（表现为卡在下载不动）用它',
    )
    parser.add_argument(
        '--apt-mirror',
        metavar='HOST',
        default=None,
        help=f'构建期替换 deb.debian.org 的镜像主机名，如 mirrors.tuna.tsinghua.edu.cn；'
        f'也可用环境变量 {APT_MIRROR_ENV}。apt 直连 deb.debian.org 时单个包常等 30–80 秒',
    )


def main() -> None:
    load_env_file(ROOT / '.env')
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    subparsers = parser.add_subparsers(dest='command', required=True)

    backend = subparsers.add_parser('backend', help='导出 Cython 编译后的加密后端到根 dist/')
    _add_common_options(backend)
    backend.add_argument('--arch', help='目标架构 amd64 / arm64（默认跟随宿主 Docker）')
    _add_base_image_options(backend)
    _add_cache_options(backend)
    backend.set_defaults(func=export_backend)

    image = subparsers.add_parser('image', help='从根 dist/ 组装运行镜像')
    _add_common_options(image)
    image.add_argument('--arch', help='目标架构 amd64 / arm64（默认跟随宿主 Docker）')
    image.add_argument('--tag', help='镜像标签（默认 <项目名>:<版本号>）')
    image.add_argument('--push', action='store_true', help='构建后推送（默认 --load 到本地 Docker）')
    _add_base_image_options(image)
    _add_cache_options(image)
    image.set_defaults(func=build_image)

    clean_parser = subparsers.add_parser('clean', help='删除根 dist/ 下对应项目的产物')
    _add_common_options(clean_parser)
    clean_parser.set_defaults(func=clean)

    args = parser.parse_args()
    args.func(args)
    sys.exit(0)


if __name__ == '__main__':
    main()
