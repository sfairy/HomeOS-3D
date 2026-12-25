'''地址发现仅在配置阶段进行；已保存的连接从不执行发现。'''
from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
from collections.abc import Sequence
from urllib.parse import urlparse, urlunparse

import httpx

from .client import HAClient, HAClientError, bypass_environment_proxy, normalize_base_url, websocket_url
from .connection_diagnostics import connection_error_message, is_certificate_error
from .endpoints import HAEndpoint

LOGGER = logging.getLogger("homeos.ha_setup")

HA_ENDPOINT_PROBE_TIMEOUT_SECONDS = 2.5

def _is_local_hostname(host: str) -> bool:
    try:
        address = ipaddress.ip_address(host)
        return address.is_private or address.is_loopback
    except ValueError:
        return host == 'localhost' or '.' not in host or host.endswith(('.local', '.lan'))

def address_candidates(value: str) -> list[str]:
    value = value.strip().rstrip('/')
    if not value or any(c.isspace() for c in value) or '\\' in value:
        raise HAClientError('请填写有效的 Home Assistant IP 或域名，可带端口。')
    if '://' in value:
        return [normalize_base_url(value)]
    try:
        parsed = urlparse('//' + value)
        host, port = parsed.hostname, parsed.port
    except ValueError as error:
        raise HAClientError('地址或端口格式不正确；IPv6 地址请放在方括号内。') from error
    if not host or parsed.username is not None or parsed.password is not None or parsed.query or parsed.fragment or parsed.params:
        raise HAClientError('地址不能包含账号、密码、查询参数或锚点。请填写 HA 服务地址。')
    if port is not None and not 1 <= port <= 65535:
        raise HAClientError('端口应在 1 到 65535 之间。')
    local = _is_local_hostname(host)
    schemes = ['http', 'https'] if local and port not in {443, 8443} else ['https', 'http']
    authorities = [parsed.netloc] if port is not None else [parsed.netloc, parsed.netloc + ':8123']
    return [normalize_base_url(urlunparse((scheme, authority, parsed.path, '', '', ''))) for authority in authorities for scheme in schemes]

def validate_address_input(value: str) -> str:
    candidates = address_candidates(value)
    return candidates[0] if '://' in value else value.strip().rstrip('/')

def guess_endpoint_url(value: str) -> str:
    value = value.strip().rstrip('/')
    if '://' in value:
        return normalize_base_url(value)
    candidates = address_candidates(value)
    parsed = urlparse('//' + value)
    if parsed.port is None and parsed.hostname and _is_local_hostname(parsed.hostname):
        preferred = next((candidate for candidate in candidates if urlparse(candidate).port == 8123), None)
        if preferred:
            return preferred
    return candidates[0]

async def resolve_address(value: str, *, verify_tls: bool, timeout: float) -> str:
    candidates = address_candidates(value)
    if '://' in value:
        return candidates[0]
    failures = []
    for candidate in candidates:
        try:
            async with httpx.AsyncClient(verify=verify_tls, timeout=min(timeout, 2.5), trust_env=not bypass_environment_proxy(candidate), follow_redirects=False) as client:
                response = await client.get(candidate + '/api/')
                possible_ha = response.status_code == 401
                if response.status_code == 200:
                    try:
                        body = response.json()
                    except ValueError:
                        body = None
                    if isinstance(body, dict) and body.get('message') == 'API running.':
                        possible_ha = True
                if possible_ha:
                    if await has_ha_greeting(candidate, verify_tls=verify_tls, timeout=min(timeout, 2.5)):
                        return candidate
                    failures.append(HAClientError('无法确认该服务是 Home Assistant，请填写完整的 HA 服务地址（包含协议和端口）。'))
                elif response.status_code != 200:
                    failures.append(HAClientError(f'Home Assistant 返回 HTTP {response.status_code}。'))
                else:
                    failures.append(HAClientError('该地址未返回 Home Assistant 接口，请确认服务地址、端口及反向代理路径。'))
        except httpx.HTTPError as error:
            message = connection_error_message(error)
            if is_certificate_error(error):
                raise HAClientError(message) from error
            failures.append(error)
    last = next((error for error in failures if isinstance(error, HAClientError)), failures[0])
    LOGGER.info('Home Assistant 地址自动探测未找到可用地址：%s', last)
    raise HAClientError(connection_error_message(last)) from last

async def has_ha_greeting(address: str, *, verify_tls: bool, timeout: float) -> bool:
    # 只在配置阶段的连通性探测里建 WS；websockets 的导入链（约 20 ms）不应算进冷启动。
    import websockets

    client = HAClient(address, '', verify_tls=verify_tls, timeout=timeout)
    try:
        async with asyncio.timeout(timeout):
            connection = websockets.connect(websocket_url(address), ssl=client._ssl_context(), proxy=None if bypass_environment_proxy(address) else True, open_timeout=timeout, close_timeout=timeout, max_size=8192, max_queue=1, ping_interval=None)
            connection.process_redirect = lambda error: error  # pyright: ignore[reportAttributeAccessIssue]
            async with connection as socket:
                greeting = json.loads(await socket.recv())
                return isinstance(greeting, dict) and greeting.get('type') == 'auth_required' and isinstance(greeting.get('ha_version'), str) and bool(greeting['ha_version'].strip())
    except (OSError, TimeoutError, websockets.WebSocketException, ValueError, TypeError, ImportError) as error:
        if is_certificate_error(error):
            raise HAClientError(connection_error_message(error)) from error
        return False

async def probe_endpoints(endpoints: Sequence[HAEndpoint], token: str, timeout: float) -> list[dict]:
    results: list[dict] = []
    for endpoint in endpoints:
        try:
            resolved = await resolve_address(endpoint.base_url, verify_tls=endpoint.verify_tls, timeout=timeout)
            tested = await HAClient(resolved, token, verify_tls=endpoint.verify_tls, timeout=timeout).test_connection()
        except HAClientError as error:
            results.append({
                'kind': endpoint.kind,
                'label': endpoint.label,
                'baseUrl': guess_endpoint_url(endpoint.base_url),
                'ok': False,
                'error': str(error),
            })
            continue
        results.append({
            'kind': endpoint.kind,
            'label': endpoint.label,
            'baseUrl': resolved,
            'ok': True,
            'version': tested.get('version'),
            'locationName': tested.get('locationName'),
        })
    return results

def failed_endpoint_summary(results: list[dict]) -> str:
    return '；'.join(f"{item['label']}（{item['baseUrl']}）：{item['error']}" for item in results if not item['ok'])

def addresses_label(internal_url: str, external_url: str | None) -> str:
    text = f'内网 {internal_url}'
    return f'{text} · 外网 {external_url}' if external_url else text

