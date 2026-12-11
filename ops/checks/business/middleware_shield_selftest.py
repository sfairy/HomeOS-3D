#!/usr/bin/env python3
"""中间件异常出口自检：中间件自己抛的异常也必须落成错误信封。

## 为什么需要它

FastAPI 的 ``@app.exception_handler(Exception)`` 挂在 ``ExceptionMiddleware`` 上，
而 ``add_middleware`` 注册的中间件都在它**外面**。于是授权门禁 / 安全头 / CSRF /
CORS / GZip / 请求体门禁里任何一处抛异常，客户端拿到的都是 Uvicorn 的裸 500：
没有信封、没有 ``X-Request-ID``、连 ``Content-Type: application/json`` 都没有。

前端的 ``await response.json()`` 对这种响应直接抛 ``SyntaxError`` —— 用户看到的是
「网络错误」，而服务端日志里只有一条 traceback，两边对不上号。

``UnhandledExceptionShield`` 是最外层兜底。本自检钉住它的四条边界：

1. 未开始响应 -> 500 + 信封 + ``X-Request-ID``；
2. 生产环境不把异常类型 / 文案泄出来（``RuntimeError: db at /data/x.sqlite`` 这类）；
3. 已经发过响应头 -> 不再写第二份响应（会撕裂报文），原样抛回；
4. HEAD 不带实体；``ClientDisconnect`` 不算服务端故障。

用法：
    node ops/lib/py.mjs ops/checks/business/middleware_shield_selftest.py
"""

from __future__ import annotations

import json
from types import SimpleNamespace

from _selftest_harness import check, ensure_repo_on_path, report

ensure_repo_on_path()

import logging

from starlette.requests import ClientDisconnect

from homeos.backend.src.bootstrap.middleware import UnhandledExceptionShield

# 本自检刻意让中间件抛异常，保持 traceback 会让门禁输出淹没真正的失败信息。
logging.getLogger('homeos.app').setLevel(logging.CRITICAL)

CHECKS: list[str] = []


def _check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)
    check(name, True)


def _scope(method: str = 'GET', path: str = '/api/v1/whatever') -> dict:
    settings = SimpleNamespace(is_production=True)
    app = SimpleNamespace(state=SimpleNamespace(settings=settings))
    return {
        'type': 'http',
        'method': method,
        'path': path,
        'headers': [],
        'query_string': b'',
        'app': app,
        'client': ('127.0.0.1', 1234),
        'server': ('homeos', 8801),
        'scheme': 'http',
        'root_path': '',
    }


class _Recorder:
    def __init__(self) -> None:
        self.messages: list[dict] = []

    async def __call__(self, message: dict) -> None:
        self.messages.append(message)

    @property
    def status(self) -> int | None:
        for message in self.messages:
            if message['type'] == 'http.response.start':
                return int(message['status'])
        return None

    def headers(self) -> dict[str, str]:
        for message in self.messages:
            if message['type'] == 'http.response.start':
                return {k.decode('latin-1').lower(): v.decode('latin-1') for k, v in message['headers']}
        return {}

    def body(self) -> bytes:
        return b''.join(m.get('body', b'') for m in self.messages if m['type'] == 'http.response.body')


class _RaisingApp:
    def __init__(self, error: BaseException, *, start_first: bool = False) -> None:
        self.error = error
        self.start_first = start_first

    async def __call__(self, scope, receive, send) -> None:
        if self.start_first:
            await send({'type': 'http.response.start', 'status': 200, 'headers': []})
            await send({'type': 'http.response.body', 'body': b'partial'})
        raise self.error


def _run(app, scope) -> _Recorder:
    import asyncio

    recorder = _Recorder()

    async def receive() -> dict:
        return {'type': 'http.request', 'body': b'', 'more_body': False}

    asyncio.run(UnhandledExceptionShield(app)(scope, receive, recorder))
    return recorder


def test_middleware_error_becomes_envelope() -> None:
    recorder = _run(_RaisingApp(RuntimeError('db pool exhausted at /data/homeos.sqlite')), _scope())
    _check('中间件异常落成 500', recorder.status == 500)
    headers = recorder.headers()
    _check('响应是 JSON', headers.get('content-type', '').startswith('application/json'))
    _check('带 X-Request-ID', bool(headers.get('x-request-id')))
    payload = json.loads(recorder.body() or b'{}')
    _check('信封有 statusCode', payload.get('statusCode') == 500)
    _check('信封有中文 message', '服务器内部错误' in str(payload.get('message')))
    raw = recorder.body().decode('utf-8', 'replace')
    _check('生产环境不泄异常类型', 'RuntimeError' not in raw)
    _check('生产环境不泄路径', '/data/homeos.sqlite' not in raw)


def test_response_already_started_is_not_rewritten() -> None:
    """已经开始发响应：只能记日志，绝不能补第二份响应头。"""
    recorder = _Recorder()
    import asyncio

    async def receive() -> dict:
        return {'type': 'http.request', 'body': b'', 'more_body': False}

    raised = False
    try:
        asyncio.run(
            UnhandledExceptionShield(_RaisingApp(RuntimeError('late'), start_first=True))(_scope(), receive, recorder)
        )
    except RuntimeError:
        raised = True
    _check('已开始响应时异常继续上抛', raised)
    starts = [m for m in recorder.messages if m['type'] == 'http.response.start']
    _check('只发过一次响应头', len(starts) == 1)
    _check('状态码仍是原先的 200', recorder.status == 200)


def test_head_has_no_body() -> None:
    recorder = _run(_RaisingApp(ValueError('boom')), _scope(method='HEAD'))
    _check('HEAD 仍是 500', recorder.status == 500)
    _check('HEAD 不带实体', recorder.body() == b'')


def test_client_disconnect_not_logged_as_failure() -> None:
    recorder = _Recorder()
    import asyncio

    async def receive() -> dict:
        return {'type': 'http.request', 'body': b'', 'more_body': False}

    raised = False
    try:
        asyncio.run(UnhandledExceptionShield(_RaisingApp(ClientDisconnect()))(_scope(), receive, recorder))
    except ClientDisconnect:
        raised = True
    _check('断连原样上抛（交给上层 499 处理）', raised)
    _check('断连不写信封', recorder.status is None)


def test_non_http_scopes_pass_through() -> None:
    """WebSocket / lifespan 不能套 HTTP 信封，必须原样透传。"""
    seen: list[str] = []

    class _App:
        async def __call__(self, scope, receive, send) -> None:
            seen.append(scope['type'])

    import asyncio

    async def receive() -> dict:
        return {'type': 'websocket.connect'}

    asyncio.run(UnhandledExceptionShield(_App())({'type': 'websocket'}, receive, _Recorder()))
    _check('非 HTTP scope 透传', seen == ['websocket'])


def main() -> int:
    test_middleware_error_becomes_envelope()
    test_response_already_started_is_not_rewritten()
    test_head_has_no_body()
    test_client_disconnect_not_logged_as_failure()
    test_non_http_scopes_pass_through()
    report('中间件异常出口')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
