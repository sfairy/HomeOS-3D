#!/usr/bin/env python3
"""主应用容器启动器：准备授权公钥后启动 uvicorn。

授权公钥本地没有时向授权服务器 ``GET /v2/keys`` 取回并落到数据卷；
同机部署把商店写出的公钥卷**只读挂到** ``/data/client-keys``，由
``wait_for_client_keys`` 等待商店写完即可。
"""
from __future__ import annotations

import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from ops.build.docker.bootstrap_keys import (
    FIRST_FETCH_WAIT_SECONDS,
    PUBLIC_KEY_MARKER,
    derive_key_id,
    ensure_client_keys,
)
from ops.build.docker.http_security import forwarded_allow_ips_warning
from ops.build.docker.proxy import (
    ACCESS_LOG_FALLBACK,
    ACCESS_LOG_VARIABLE,
    resolve_access_log_writer,
    resolve_default_sni,
    run_with_proxy,
)
from ops.build.docker.sync_token import apply_store_sync_token
from ops.build.license_keys import apply_client_key_env

DEFAULT_FORWARDED_ALLOW_IPS = '127.0.0.1,::1'


def _inspect_client_key(path: Path) -> tuple[bool, str]:
    try:
        content = path.read_bytes()
    except FileNotFoundError:
        return False, '尚未出现'
    except OSError as error:
        raise SystemExit(
            f'授权公钥 {path} 存在但读不了（{error.strerror or error}）。'
            '目录与两个 PEM 的权限须为 644 且运行时用户（uid 1000 homeos）可读；'
            '手工投放请 chmod 644 <两个 pem>。'
        ) from error
    if not content:
        return False, '内容为空（可能正在写入）'
    if PUBLIC_KEY_MARKER not in content:
        return False, '内容不是 PEM 公钥（缺少 -----BEGIN PUBLIC KEY----- 头）'
    return True, ''


def wait_for_client_keys(client_keys_dir: Path, timeout_seconds: float = 120.0) -> None:
    """等待 APP_CLIENT_KEYS_DIR 里出现可读的授权公钥。
    """
    paths = (
        client_keys_dir / 'license-public.pem',
        client_keys_dir / 'license-transport-public.pem',
    )
    deadline = time.monotonic() + timeout_seconds
    reasons = {path.name: '尚未出现' for path in paths}
    while True:
        pending = False
        for path in paths:
            ready, reason = _inspect_client_key(path)
            if ready:
                reasons.pop(path.name, None)
                continue
            reasons[path.name] = reason
            pending = True
        if not pending:
            return
        if time.monotonic() >= deadline:
            detail = '；'.join(f'{name}：{reason}' for name, reason in reasons.items())
            raise SystemExit(
                f'等待授权公钥超时（{timeout_seconds:.0f}s）：{client_keys_dir}（{detail}）。'
                '分拆部署请确认主应用能访问 APP_LICENSE_SERVER_URL；'
                '同机部署请确认商店已启动且 docker-compose.yml 挂载了共享公钥卷；'
                '目录与 PEM 权限须为 644。'
            )
        time.sleep(0.5)


def main() -> None:
    environment = os.environ.copy()
    environment["PYTHONPATH"] = str(ROOT)
    environment.setdefault("HOMEOS_DATA_DIR", "/data")
    environment.setdefault("APP_CLIENT_KEYS_DIR", "/data/client-keys")
    environment.setdefault("HOMEOS_IMAGE_DIR", "/app/image")
    if not (environment.get("APP_LICENSE_SERVER_URL") or "").strip():
        raise SystemExit(
            '未设置 APP_LICENSE_SERVER_URL。'
            '客户机请用 docker-compose.app.yml；同机部署用 docker-compose.yml。'
        )

    license_url = environment['APP_LICENSE_SERVER_URL'].strip().rstrip('/')
    # 商店无 HTTPS 入口：公网由隧道/反代终止 TLS，历史 8804 端口已随内置反代移除
    if license_url.lower().startswith('https://') and license_url.rsplit(':', 1)[-1] == '8804':
        print(
            f'警告：APP_LICENSE_SERVER_URL={license_url} 指向 8804，该端口已随商店内置反代一起移除'
            '（现在会连接被拒）。请改成公网真实证书域名；仅两台机器同处可信局域网时才用'
            ' http://<商店IP>:8802。',
            file=sys.stderr,
            flush=True,
        )

    app_port = environment.get("APP_PORT", "8801").strip() or "8801"
    client_keys_dir = Path(environment["APP_CLIENT_KEYS_DIR"]).expanduser()
    Path(environment["HOMEOS_DATA_DIR"]).mkdir(parents=True, exist_ok=True)

    def log(message: str) -> None:
        print(f'授权公钥：{message}', flush=True)

    ensure_client_keys(
        client_keys_dir,
        license_server_url=environment["APP_LICENSE_SERVER_URL"],
        environment=environment,
        retry_seconds=FIRST_FETCH_WAIT_SECONDS,
        log=log,
    )
    wait_for_client_keys(client_keys_dir)
    environment = apply_client_key_env(environment, client_keys_dir)
    apply_store_sync_token(environment, client_keys_dir)
    log(f'就绪目录 {client_keys_dir}（签名 keyId={derive_key_id(client_keys_dir / "license-public.pem")}）')

    forwarded_allow_ips = (
        environment.get('UVICORN_FORWARDED_ALLOW_IPS', '').strip() or DEFAULT_FORWARDED_ALLOW_IPS
    )
    environment['UVICORN_FORWARDED_ALLOW_IPS'] = forwarded_allow_ips
    forwarded_warning = forwarded_allow_ips_warning(forwarded_allow_ips)
    if forwarded_warning:
        print(f'警告：{forwarded_warning}', file=sys.stderr, flush=True)

    # 内置反代证书签给谁：浏览器用 IP 访问时不发 SNI，靠 default_sni 兜底
    default_sni = resolve_default_sni(
        environment,
        hint='要用 https://<局域网IP>:8803 打开，请把它设成那个 IP（例如 192.168.1.10）。',
    )
    if default_sni.warning:
        print(f'警告：{default_sni.warning}', file=sys.stderr, flush=True)

    # 内置反代访问日志默认关闭（长驻轮询刷满容器日志）；排查用 HOMEOS_CADDY_ACCESS_LOG=stdout 打开
    access_log_writer = resolve_access_log_writer(environment)
    if access_log_writer != ACCESS_LOG_FALLBACK:
        print(
            f'内置反代访问日志  {access_log_writer}（{ACCESS_LOG_VARIABLE}，排查反代层问题时才需要）',
            flush=True,
        )

    print(f"HomeOS 主应用  http://0.0.0.0:{app_port}/login", flush=True)
    if default_sni.configured:
        print(
            f"主应用 HTTPS    https://{default_sni.value}:8803/login"
            "（镜像内置反代，自签证书首次需放行）",
            flush=True,
        )
    else:
        print(
            "主应用 HTTPS    https://<本机局域网IP>:8803/login"
            "（镜像内置反代，自签证书首次需放行）",
            flush=True,
        )
        print(
            f"  提示：证书默认签给 {default_sni.value}，用 https://<局域网IP>:8803 打开会报"
            "「证书与地址不匹配」。要避免就设 APP_HTTPS_DEFAULT_SNI=<你输入的那个IP>。",
            flush=True,
        )
    print(
        "首次部署：打开上面的地址会落到登录页，点「创建本机唯一账号」注册；"
        "注册成功会自动打开商店购买授权，再回激活页填激活码。",
        flush=True,
    )
    print("已有账号：直接在那张登录页登录。", flush=True)

    # uvicorn 访问日志默认关闭；排查时 HOMEOS_UVICORN_ACCESS_LOG=1 打开；日志级别默认 warning
    access_log = (environment.get('HOMEOS_UVICORN_ACCESS_LOG') or '').strip().lower() in {
        '1', 'true', 'yes', 'on',
    }
    log_level = (environment.get('HOMEOS_UVICORN_LOG_LEVEL') or 'warning').strip() or 'warning'
    keep_alive = (environment.get('HOMEOS_KEEP_ALIVE_SECONDS') or '30').strip() or '30'

    os.environ.clear()
    os.environ.update(environment)
    uvicorn_args = [
        sys.executable,
        '-m',
        'uvicorn',
        'api.main:create_asgi_app',
        '--factory',
        '--host',
        '0.0.0.0',
        '--port',
        app_port,
        '--proxy-headers',
        '--forwarded-allow-ips',
        forwarded_allow_ips,
        '--log-level',
        log_level,
        '--timeout-keep-alive',
        keep_alive,
    ]
    if not access_log:
        uvicorn_args.append('--no-access-log')
    raise SystemExit(
        run_with_proxy(
            uvicorn_args,
            data_dir=Path(environment["HOMEOS_DATA_DIR"]),
            service_label="主应用",
            upstream=("127.0.0.1", int(app_port)),
        )
    )


if __name__ == "__main__":
    main()
