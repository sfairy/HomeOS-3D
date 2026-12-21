"""容器内 Caddy 反代与应用进程的守护。

**只有主应用**用这套：Caddy 监听 :8803 → 反代同容器 127.0.0.1:${APP_PORT:-8801}。
商店没有 HTTPS 入口，由 ``start_store.py`` 直接 exec。

同容器同 tag 同生命周期，配置随镜像发布；反代失败不拖垮应用（HTTP 直连仍可用），
主进程退出连带停掉 Caddy，由 restart 策略接管容器。
"""
from __future__ import annotations

import ipaddress
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Mapping, MutableMapping, Sequence
from pathlib import Path
from typing import Any, NamedTuple

CADDY_BINARY = 'caddy'
CADDY_CONFIG = Path('/etc/caddy/Caddyfile')

RESTART_DELAY_SECONDS = 1.0
MAX_CADDY_RESTARTS = 5
TERMINATE_GRACE_SECONDS = 10.0
POLL_INTERVAL_SECONDS = 0.5

# 等上游开始监听的上限（start_app 的 wait_for_client_keys 120s + 启动开销，留到 180s）
UPSTREAM_READY_TIMEOUT_SECONDS = 180.0
UPSTREAM_PROBE_INTERVAL_SECONDS = 0.25

# Caddyfile 变量名 → 默认名，必须逐字一致，否则提示就是错的
DEFAULT_SNI_VARIABLE = 'APP_HTTPS_DEFAULT_SNI'
DEFAULT_SNI_FALLBACK = 'homeos.local'

# Caddyfile 的访问日志变量名与合法取值（不带参数的三种 writer）
ACCESS_LOG_VARIABLE = 'HOMEOS_CADDY_ACCESS_LOG'
ACCESS_LOG_WRITERS = ('stdout', 'stderr', 'discard')
ACCESS_LOG_FALLBACK = 'discard'


def _note(message: str) -> None:
    print(f'[proxy] {message}', flush=True)


def _warn(message: str) -> None:
    print(f'[proxy] {message}', file=sys.stderr, flush=True)


def caddy_environment(environment: Mapping[str, str], data_dir: Path) -> dict[str, str]:
    """给 Caddy 补上持久化的 XDG 目录，避免容器重建丢失自签证书。"""
    env = dict(environment)
    home = data_dir / 'caddy'
    env.setdefault('XDG_DATA_HOME', str(home / 'data'))
    env.setdefault('XDG_CONFIG_HOME', str(home / 'config'))
    return env


class DefaultSni(NamedTuple):
    """内置反代证书的默认名字（Caddyfile 的 ``default_sni``）解析结果。"""

    value: str        # 最终生效的名字，证书签给它
    configured: bool  # 是否由环境变量显式指定
    warning: str      # 非空表示取值有问题、已被忽略


def _default_sni_problem(value: str) -> str:
    """取值不像「单个主机名或 IP」时给出原因；正常返回空串。"""
    if '://' in value or '/' in value:
        return '看起来是一个 URL，而 default_sni 只接受主机名或 IP（去掉 https:// 与端口）'
    if ',' in value or any(character.isspace() for character in value):
        return '看起来填了多个名字，而 default_sni 只接受一个（多个地址请只填你最常输入的那个）'
    if ':' in value:
        try:
            ipaddress.IPv6Address(value)
        except ValueError:
            return '带上了端口号，而 default_sni 只接受主机名或 IP（端口由 8803 决定）'
    return ''


def resolve_default_sni(
    environment: MutableMapping[str, str],
    *,
    variable: str = DEFAULT_SNI_VARIABLE,
    fallback: str = DEFAULT_SNI_FALLBACK,
    hint: str = '',
) -> DefaultSni:
    """读取并校验内置反代证书的默认名字，必要时把变量摘掉。

    浏览器用 IP 访问时不发 SNI，Caddy 拿不到名字就按容器 docker IP 签证书，
    浏览器随即判「证书与地址不匹配」，``default_sni`` 给这类连接兜底。

    空值会让 Caddy 解析失败，不像名字的值（URL/host:port/逗号列表）会让握手失败，
    一律忽略并告警，不退出应用。
    """
    raw = str(environment.get(variable) or '').strip()
    if not raw:
        environment.pop(variable, None)
        return DefaultSni(fallback, configured=False, warning='')
    problem = _default_sni_problem(raw)
    if problem:
        environment.pop(variable, None)
        return DefaultSni(
            fallback,
            configured=False,
            warning=(
                f'{variable}={raw!r} {problem}；已忽略该取值，内置反代改用默认名 {fallback}。{hint}'
            ),
        )
    return DefaultSni(raw, configured=True, warning='')


def resolve_access_log_writer(environment: MutableMapping[str, str]) -> str:
    """读取并校验内置反代的访问日志输出方式；空值与非法值会被摘掉回落到默认。

    Caddyfile ``{$VAR:默认值}`` 只在变量未设置时用默认值 —— 设空串会展开成裸 ``output``
    导致整份配置解析失败，所以必须与 ``resolve_default_sni`` 用同一套兜底。
    """
    raw = str(environment.get(ACCESS_LOG_VARIABLE) or '').strip()
    if not raw:
        environment.pop(ACCESS_LOG_VARIABLE, None)
        return ACCESS_LOG_FALLBACK
    if raw in ACCESS_LOG_WRITERS:
        environment[ACCESS_LOG_VARIABLE] = raw
        return raw
    environment.pop(ACCESS_LOG_VARIABLE, None)
    _warn(
        f'{ACCESS_LOG_VARIABLE}={raw!r} 不是 Caddy 认识的输出方式'
        f'（可选 {" / ".join(ACCESS_LOG_WRITERS)}）；已忽略，访问日志按默认 '
        f'{ACCESS_LOG_FALLBACK}（关闭）处理。'
    )
    return ACCESS_LOG_FALLBACK


def _caddy_command() -> list[str]:
    return [CADDY_BINARY, 'run', '--config', str(CADDY_CONFIG), '--adapter', 'caddyfile']


def _spawn(argv: Sequence[str], environment: Mapping[str, str]) -> subprocess.Popen:
    return subprocess.Popen(list(argv), env=dict(environment), close_fds=True)


def _stop(process: subprocess.Popen | None) -> None:
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=TERMINATE_GRACE_SECONDS)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def _exit_code(returncode: int | None) -> int:
    if returncode is None:
        return 0
    return returncode if returncode >= 0 else 128 - returncode


def _upstream_address(upstream: tuple[str, int]) -> str:
    host, port = upstream
    return f'[{host}]:{port}' if ':' in host else f'{host}:{port}'


def _upstream_accepts(upstream: tuple[str, int]) -> bool:
    """上游是否已在 accept 连接（只探 TCP 握手，不发 HTTP）。"""
    try:
        with socket.create_connection(upstream, timeout=UPSTREAM_PROBE_INTERVAL_SECONDS):
            return True
    except OSError:
        return False


def _wait_for_upstream(
    upstream: tuple[str, int],
    *,
    process: subprocess.Popen,
    stopping: Mapping[str, int],
) -> bool:
    """等上游开始监听；返回是否真的就绪。

    Caddy 比 uvicorn 先起会在公网隧道暴露 8803，产生成串 502（WebSocket 轮询尤其密）。
    只读 TCP 探活既不需要应用能应答，也不会在日志里留假的 401/403。
    """
    deadline = time.monotonic() + UPSTREAM_READY_TIMEOUT_SECONDS
    announced_at: float | None = None
    while not _upstream_accepts(upstream):
        if 'signal' in stopping or process.poll() is not None:
            return False
        now = time.monotonic()
        if now >= deadline:
            _warn(
                f'上游 {_upstream_address(upstream)} 在 {UPSTREAM_READY_TIMEOUT_SECONDS:g}s 内没有开始监听；'
                '仍启动内置反代，此时 8803 的请求会返回 502（排查应用本身为何没起来）'
            )
            return False
        if announced_at is None:
            announced_at = now
            _note(f'上游 {_upstream_address(upstream)} 尚未监听，先不启动内置反代（就绪后自动拉起）')
        time.sleep(UPSTREAM_PROBE_INTERVAL_SECONDS)
    if announced_at is not None:
        waited = time.monotonic() - announced_at
        _note(f'上游 {_upstream_address(upstream)} 已就绪（等待 {waited:.1f}s），启动内置反代')
    return True


def run_with_proxy(
    main_command: Sequence[str],
    *,
    data_dir: Path,
    service_label: str,
    upstream: tuple[str, int] | None = None,
) -> int:
    """常驻运行 main_command，同时守护同容器的 Caddy 反代。

    upstream 给了就先等它 accept 再拉起 Caddy，避免反代先于应用就绪的那段时间对外返回 502。
    返回主进程退出码（收到终止信号时返回 128+signum）。
    """
    environment = dict(os.environ)

    caddy_available = shutil.which(CADDY_BINARY) is not None
    if not CADDY_CONFIG.is_file():
        _warn(f'{service_label}：缺少 {CADDY_CONFIG}，跳过内置反代（HTTP 直连端口仍可用）')
    elif not caddy_available:
        _warn(f'{service_label}：找不到 {CADDY_BINARY}，跳过内置反代（HTTP 直连端口仍可用）')
    proxy_enabled = CADDY_CONFIG.is_file() and caddy_available

    caddy_env = caddy_environment(environment, data_dir)
    if proxy_enabled:
        for key in ('XDG_DATA_HOME', 'XDG_CONFIG_HOME'):
            Path(caddy_env[key]).mkdir(parents=True, exist_ok=True)

    stopping: dict[str, int] = {}

    def _handle_signal(signum: int, _frame: object) -> None:
        stopping.setdefault('signal', signum)

    installed: dict[int, Any] = {}
    for name in ('SIGTERM', 'SIGINT'):
        number = getattr(signal, name, None)
        if number is not None:
            installed[number] = signal.signal(number, _handle_signal)

    # 顺序很关键：先起应用 → 等上游监听 → 再起反代。历史反了导致 8803 先暴露、成串 502
    process = _spawn(main_command, environment)
    exit_code = 0
    caddy: subprocess.Popen | None = None
    restarts = 0
    upstream_ready = (
        not proxy_enabled
        or upstream is None
        or _wait_for_upstream(upstream, process=process, stopping=stopping)
    )
    # 超时也照样起反代：502 是症状，比「8803 根本不存在」容易定位
    if proxy_enabled and 'signal' not in stopping and (upstream_ready or process.poll() is None):
        caddy = _spawn(_caddy_command(), caddy_env)
        _note(f'{service_label}内置反代已启动（{CADDY_CONFIG} → 同容器上游）')

    try:
        while True:
            if 'signal' in stopping:
                _stop(process)
                _stop(caddy)
                exit_code = 128 + stopping['signal']
                break

            if process.poll() is not None:
                exit_code = _exit_code(process.returncode)
                _stop(caddy)
                break

            if caddy is not None and caddy.poll() is not None:
                code = caddy.returncode
                restarts += 1
                if restarts > MAX_CADDY_RESTARTS:
                    _warn(
                        f'{service_label}：内置反代已连续退出 {restarts} 次（最后退出码 {code}），'
                        '不再重启；HTTPS 不可用，HTTP 直连端口仍可用'
                    )
                    caddy = None
                else:
                    _warn(
                        f'{service_label}：内置反代退出（退出码 {code}），'
                        f'{RESTART_DELAY_SECONDS:g}s 后重启（第 {restarts} 次）'
                    )
                    time.sleep(RESTART_DELAY_SECONDS)
                    if 'signal' not in stopping:
                        caddy = _spawn(_caddy_command(), caddy_env)

            time.sleep(POLL_INTERVAL_SECONDS)
    finally:
        _stop(process)
        _stop(caddy)
        for number, handler in installed.items():
            signal.signal(number, handler)
    return exit_code
