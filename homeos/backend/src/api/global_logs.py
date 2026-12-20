"""全局日志接口：查询、导出、清空，以及前端与未登录页面的日志上报。"""

from __future__ import annotations

import base64
import json
import logging
import threading
import time
from collections import OrderedDict, deque
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from ..dependencies import (
    CurrentViewer,
    DatabaseSession,
    OwnerOnlyUser,
    ReadOnlyAdmin,
    authenticated_viewer,
)
from ..domains.logs.global_log import (
    event_context,
    format_log_context,
    request_sample_matches,
    safe_context,
)
from ..domains.logs.log_diagnosis import diagnosis_text
from ..domains.logs.log_dictionary import DICTIONARY, LEVEL_LABELS, SOURCE_NAMES, is_abnormal
from ..platform.core.http.frontend_resources import read_resource_revision
from ..platform.core.runtime.client_metrics import record_client_metric
from ..platform.security.client_address import resolve_client_address_from_request
from ..platform.security.login_limiter import retry_after_headers
from ..platform.security.request_origin import browser_origin_allowed

router = APIRouter(prefix='/logs', tags=['global-logs'])
logger = logging.getLogger(__name__)

STAGE_PAGE = '/api/v1/modules/interaction3d/stage.html'
#: 单次导出的硬上限：超限直接 413，避免无限占用内存/连接。
EXPORT_MAX_EVENTS = 10_000
EXPORT_MAX_BYTES = 50 * 1024 * 1024
_EXPORT_SEPARATOR = '\n\n────────────────────────────────────\n\n'


class ClientLogEvent(BaseModel):

    model_config = ConfigDict(extra='forbid')
    level: str = Field(default='info', pattern='^(info|success|warning|error)$')
    source: str = Field(default='仪表盘编辑器', min_length=1, max_length=64)
    category: str = Field(default='界面', min_length=1, max_length=64)
    message: str = Field(min_length=1, max_length=1000)
    details: str | None = Field(default=None, max_length=8000)
    context: dict[str, Annotated[str, StringConstraints(max_length=512)] | int | float | bool | None] = Field(default_factory=dict, max_length=32)
    clientTimestamp: datetime | None = None


CLIENT_CONTEXT_KEYS = {
    'code',
    'hint',
    'line',
    'page',
    'path',
    'hours',
    'phase',
    'column',
    'method',
    'status',
    'service',
    'entityId',
    'projectId',
    'requestId',
    'userAgent',
    'durationMs',
    'componentId',
    'reason',
    'eventType',
    'operation',
    'modelType',
    'appVersion',
    'entityName',
    'projectName',
    'componentName',
    'componentIds',
    'correlationId',
    'droppedEvents',
    'pageSessionId',
    'clientFrontendRevision',
}
PUBLIC_PAGES = {'/', '/pair', '/login', '/setup', '/display', '/license', '/3d-studio'}


class ClientMetricSample(BaseModel):

    model_config = ConfigDict(extra='forbid')
    page: str = Field(default='/', max_length=128)
    name: str = Field(pattern='^(lcp|fcp|ttfb|inp|longtask|cls|error|ws_reconnect)$')
    value: float = Field(ge=0, le=600000, allow_inf_nan=False)


def report_page(page: str) -> str:
    """归一化客户端上报的页面路径：嵌入会话只保留路径骨架，避免把令牌当页面名。"""
    if page == '/embed/[session]':
        return '/'
    if page.startswith('/embed/[session]/'):
        return '/embed/[session]'
    return page


def _require_same_origin(request: Request) -> None:
    """匿名上报只允许同源页面（判据与写操作共用 :func:`browser_origin_allowed`）。"""
    if not browser_origin_allowed(request, public_report=True):
        raise HTTPException(status_code=403, detail='日志只允许同源页面上报。')


def _matches_request_id(item: dict, request_id: str) -> bool:
    """这条事件是否由该请求产生（含合并计数后的首次 / 最近 / 近期编号）。

    ``context`` 必须是 dict：老记录或外部写入方可能写成字符串/数组，
    此时直接判不匹配，避免 ``AttributeError`` 拖垮整页日志。
    """
    context = item.get('context')
    if not isinstance(context, dict):
        return False
    return request_sample_matches(context, request_id)


def _matches_correlation(item: dict, correlation_id: str) -> bool:
    if item.get('id') == correlation_id:
        return True
    context = item.get('context')
    return isinstance(context, dict) and context.get('correlationId') == correlation_id


def _is_related(item: dict, request_id: str | None, correlation_id: str | None) -> bool:
    """这条事件是否属于同一次故障：请求编号或关联编号任一命中。"""
    return bool(
        (request_id and _matches_request_id(item, request_id))
        or (correlation_id and _matches_correlation(item, correlation_id))
    )


def event_filter(
    kind: str | None = None,
    source: str | None = None,
    hours: int | None = None,
    page_session: str | None = None,
    request_id: str | None = None,
    correlation_id: str | None = None,
    abnormal_only: bool = False,
):
    """组合查询谓词：异常分类 / 事件类型 / 来源 / 时间窗 / 页面会话 / 请求与关联编号。"""
    cutoff = datetime.now(UTC) - timedelta(hours=hours) if hours else None
    canonical_source = SOURCE_NAMES.get(source, source) if source else None

    def matches(item: dict) -> bool:
        if abnormal_only:
            if not is_abnormal(item):
                return False
        elif is_abnormal(item):
            return False
        if kind and item.get('eventType') != kind:
            return False
        if canonical_source and item.get('source') != canonical_source:
            return False
        if page_session:
            raw_context = item.get('context')
            context = raw_context if isinstance(raw_context, dict) else {}
            if context.get('pageSessionId') != page_session:
                return False
        if cutoff is not None:
            raw_timestamp = item.get('lastTimestamp') or item.get('timestamp')
            try:
                timestamp = datetime.fromisoformat(str(raw_timestamp))
            except (TypeError, ValueError):
                return False
            if timestamp.tzinfo is None:
                timestamp = timestamp.replace(tzinfo=UTC)
            if timestamp < cutoff:
                return False
        if request_id or correlation_id:
            return _is_related(item, request_id, correlation_id)
        return True

    return matches if any((kind, source, hours, page_session, request_id, correlation_id, abnormal_only)) else None


def _export_heading(store, *, version: str, revision: str | None, count: int) -> str:
    """导出文件头：版本与保留策略写清楚，避免「日志看起来少」被误解为「没发生」。"""
    storage = store.storage_status()
    return (
        'HomeOS 全局诊断日志\n'
        f'导出时程序版本：{version or "未知"}\n'
        f'导出时前端修订：{revision or "未知"}\n'
        f'本次筛选事件：{count} 条；保留最近 {store.retention_days} 天，上限 {store.max_bytes // 1048576} MB\n'
        f'存储待写：{storage.get("pendingEvents", 0)} 条；存储累计丢弃：{storage.get("droppedEvents", 0)} 条\n'
        '同一故障可能合并计数；关联事件编号连接完整故障组，首次/最近及近期请求编号保留具体请求线索。\n'
        '旧记录缺少的字段表示当时未采集；未记录不代表未发生。\n\n'
    )


class ClientLogLimiter:
    """限制客户端上报，避免为每个任意 IP 各增长一条记录。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._clients = OrderedDict()
        self._all = deque()

    def allow(self, peer: str, *, anonymous: bool, per_client_limit: int = 30) -> bool:
        now = time.monotonic()
        with self._lock:
            bucket = self._clients.pop(peer, deque())
            self._clients[peer] = bucket
            while len(self._clients) > 512:
                self._clients.popitem(last=False)
            for queue in (bucket, self._all):
                while queue and queue[0] <= now - 60:
                    queue.popleft()
            # 预算：已登录上报 120 条/分钟（后端或 HA 重启会成批冒出断连日志），匿名上报 30 条/分钟，Web Vitals 每 10s 最多一批 8 项同样 120 条/分钟；全局 600 条/分钟兜底。
            if len(bucket) >= per_client_limit or len(self._all) >= 600:
                return False
            bucket.append(now)
            self._all.append(now)
            return True


def _limit_client_log(request: Request, *, anonymous: bool, per_client_limit: int = 30) -> None:
    store = request.app.state.global_log
    with store._lock:
        if not hasattr(store, 'client_limiter'):
            store.client_limiter = ClientLogLimiter()
        limiter = store.client_limiter
    # 按可信代理解析后的真实客户端分桶；无法判定时退化为全局桶，避免反代部署下所有客户端共享同一预算。
    address = resolve_client_address_from_request(request)
    peer = address.ip if address.per_client and address.ip else 'unknown'
    if not limiter.allow(peer, anonymous=anonymous, per_client_limit=per_client_limit):
        raise HTTPException(status_code=429, detail='日志上报过于频繁，请稍后重试。', headers=retry_after_headers(60))


def _append_client_event(payload: ClientLogEvent, request: Request, viewer=None) -> None:
    context = safe_context({
        key: value
        for key, value in payload.context.items()
        if key in CLIENT_CONTEXT_KEYS
    })
    context['userAgent'] = request.headers.get('user-agent', '')[:384]
    context['peer'] = request.client.host if request.client else 'unknown'
    if viewer is not None:
        source = payload.source
        context['actor'] = viewer.user.username
    else:
        source = '未登录页面'
        context['actor'] = '未登录'
    page = report_page(str(context.get('page') or ''))
    if page:
        context['page'] = page
    if page == STAGE_PAGE:
        source = '3D 展示舞台'
    elif page.startswith(('/display/', '/habridge/')):
        source = '展示设备'
    token = event_context.set({})
    try:
        request.app.state.global_log.append(
            payload.level,
            source,
            payload.category,
            payload.message,
            context=context,
            details=payload.details,
            client_timestamp=payload.clientTimestamp.isoformat() if payload.clientTimestamp else None,
        )
    finally:
        event_context.reset(token)


@router.get('/diagnosis')
def get_log_diagnosis(
    request: Request,
    _user: ReadOnlyAdmin,
    eventId: str = Query(..., max_length=128),
    requestId: str | None = Query(None, max_length=128),
) -> dict:
    """可分享的脱敏故障摘要：仅异常事件可生成，不返回整条事件与异常正文。"""
    store = request.app.state.global_log
    selected = store.list_events(limit=1, request_id=requestId, related=lambda row: row.get('id') == eventId)
    if not selected or not is_abnormal(selected[0]):
        raise HTTPException(404, detail='故障记录已不可用，请刷新日志。')
    anchor = selected[0]
    context = anchor.get('context') or {}
    if requestId and context.get('requestId') != requestId:
        raise HTTPException(404, detail='本次请求的记录已不可用，请刷新日志。')
    rid = context.get('requestId')
    group = context.get('correlationId') or anchor['id']
    linked = (
        store.list_events(
            limit=48,
            request_id=rid,
            related=lambda item: item.get('id') == group or bool(rid and _matches_request_id(item, rid)),
        )
        if rid or group != eventId
        else []
    )
    return {'eventId': eventId, 'text': diagnosis_text(anchor, linked, store.storage_status())}


def _encode_log_cursor(item: dict) -> str:
    effective = item.get('lastTimestamp') or item.get('timestamp')
    payload = json.dumps(
        {'i': str(item.get('id') or ''), 't': str(effective or '')},
        ensure_ascii=False,
        separators=(',', ':'),
    ).encode('utf-8')
    return base64.urlsafe_b64encode(payload).decode('ascii').rstrip('=')


def _decode_log_cursor(raw: str) -> tuple[str, str]:
    try:
        padding = '=' * (-len(raw) % 4)
        value = json.loads(base64.urlsafe_b64decode((raw + padding).encode('ascii')))
        if (
            not isinstance(value, dict)
            or not isinstance(value.get('i'), str)
            or not isinstance(value.get('t'), str)
            or not value['t']
        ):
            raise ValueError('invalid cursor payload')
        return value['i'], value['t']
    except (ValueError, TypeError, UnicodeError, json.JSONDecodeError) as error:
        raise HTTPException(status_code=422, detail='分页游标无效。') from error


def _format_export_item(item: dict) -> str:
    return ' | '.join(
        (
            str(item.get('timestamp') or ''),
            LEVEL_LABELS.get(str(item.get('level') or ''), '信息'),
            str(item.get('source') or '系统后台'),
            str(item.get('category') or '系统'),
            str(item.get('message') or ''),
            f"次数={item.get('repeatCount', 1)}",
            f"最近发生={item.get('lastTimestamp') or item.get('timestamp') or ''}",
            f"客户端发生时间={item.get('clientTimestamp') or ''}",
            f"客户端最近发生={item.get('lastClientTimestamp') or item.get('clientTimestamp') or ''}",
            format_log_context(item.get('context') if isinstance(item.get('context'), dict) else {}),  # pyright: ignore[reportArgumentType]
            str(item.get('details') or ''),
        )
    )


@router.get('/export', response_class=StreamingResponse)
def export_global_logs(
    request: Request,
    _user: ReadOnlyAdmin,
    level: str | None = Query(None, pattern='^(info|success|warning|error)$'),
    category: str | None = Query(None, max_length=64),
    search: str | None = Query(None, max_length=128),
    requestId: str | None = Query(None, max_length=128),
    correlationId: str | None = Query(None, max_length=128),
    eventType: str | None = Query(None, max_length=64, pattern='^(fault|operation|security|telemetry)$'),
    source: str | None = Query(None, max_length=64),
    hours: int | None = Query(None, ge=1, le=168),
    pageSessionId: str | None = Query(None, max_length=128),
    format: str = Query('txt', pattern='^(txt|jsonl)$'),
    abnormalOnly: bool = Query(False),
) -> StreamingResponse:
    store = request.app.state.global_log
    matches = event_filter(
        kind=eventType,
        source=source,
        hours=hours,
        page_session=pageSessionId,
        request_id=requestId,
        correlation_id=correlationId,
        abnormal_only=abnormalOnly,
    )

    def stream_events():
        yield from store.iter_events_chronological(
            level=level,
            category=category,
            search=search,
            related=matches,
            request_id=requestId,
        )

    # 先轻量预检条数与序列化体积，超限在发送响应头之前返回 413；正文仍按条流式写出。
    count = 0
    body_bytes = 0
    separator_bytes = len(_EXPORT_SEPARATOR.encode('utf-8'))
    for item in stream_events():
        count += 1
        if count > EXPORT_MAX_EVENTS:
            raise HTTPException(
                status_code=413,
                detail=f'导出事件超过上限（{EXPORT_MAX_EVENTS} 条），请缩小时间范围或增加筛选条件后重试。',
            )
        if format == 'jsonl':
            body_bytes += len((json.dumps(item, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8'))
        else:
            body_bytes += len(_format_export_item(item).encode('utf-8')) + (separator_bytes if count > 1 else 0)
        if body_bytes > EXPORT_MAX_BYTES:
            raise HTTPException(
                status_code=413,
                detail=f'导出内容超过上限（{EXPORT_MAX_BYTES // 1048576} MB），请缩小时间范围或增加筛选条件后重试。',
            )

    if format == 'jsonl':

        def jsonl_chunks():
            for item in stream_events():
                yield json.dumps(item, ensure_ascii=False, separators=(',', ':')) + '\n'

        return StreamingResponse(
            jsonl_chunks(),
            media_type='application/x-ndjson',
            headers={'Content-Disposition': 'attachment; filename="homeos-global-log.jsonl"'},
        )

    settings = request.app.state.settings
    heading = _export_heading(
        store,
        version=getattr(settings, 'version', ''),
        revision=_frontend_revision(settings),
        count=count,
    )

    def text_chunks():
        yield heading
        first = True
        for item in stream_events():
            block = _format_export_item(item)
            yield block if first else _EXPORT_SEPARATOR + block
            first = False

    return StreamingResponse(
        text_chunks(),
        media_type='text/plain; charset=utf-8',
        headers={'Content-Disposition': 'attachment; filename="homeos-global-log.txt"'},
    )


def _frontend_revision(settings) -> str | None:
    """读取构建期资源修订；读不到（源码态未构建）时只记 debug，不阻塞导出。"""
    try:
        return read_resource_revision(settings.frontend_dir)
    except (OSError, ValueError, KeyError):
        logger.debug('读取前端资源修订失败，导出头回落到「未知」', exc_info=True)
        return None


@router.get('')
def list_global_logs(
    request: Request,
    _user: ReadOnlyAdmin,
    level: str | None = Query(None, pattern='^(info|success|warning|error)$'),
    category: str | None = Query(None, max_length=64),
    search: str | None = Query(None, max_length=128),
    limit: int = Query(500, ge=1, le=2000),
    offset: int = Query(0, ge=0, le=1000000),
    cursor: str | None = Query(None, max_length=512),
    requestId: str | None = Query(None, max_length=128),
    correlationId: str | None = Query(None, max_length=128),
    eventType: str | None = Query(None, max_length=64, pattern='^(fault|operation|security|telemetry)$'),
    source: str | None = Query(None, max_length=64),
    hours: int | None = Query(None, ge=1, le=168),
    pageSessionId: str | None = Query(None, max_length=128),
    abnormalOnly: bool = Query(False),
) -> dict:
    store = request.app.state.global_log
    cursor_value = _decode_log_cursor(cursor) if cursor else None
    effective_offset = 0 if cursor_value is not None else offset
    items, total, categories = store.event_page(
        level=level,
        category=category,
        search=search,
        limit=limit,
        offset=effective_offset,
        related=event_filter(
            kind=eventType,
            source=source,
            hours=hours,
            page_session=pageSessionId,
            request_id=requestId,
            correlation_id=correlationId,
            abnormal_only=abnormalOnly,
        ),
        request_id=requestId,
        cursor=cursor_value,
    )
    has_more = effective_offset + len(items) < total
    next_cursor = _encode_log_cursor(items[-1]) if items and has_more else None
    return {
        'items': items,
        'categories': categories,
        'retentionDays': store.retention_days,
        'diagnosisVersion': 1,
        'abnormalIds': [item['id'] for item in items if item.get('id') and is_abnormal(item)],
        'dictionary': DICTIONARY,
        'total': total,
        'offset': effective_offset,
        'hasMore': has_more,
        'nextOffset': effective_offset + len(items),
        'nextCursor': next_cursor,
        'storage': store.storage_status(),
        'related': bool(requestId or correlationId),
    }


@router.post('/events', status_code=status.HTTP_204_NO_CONTENT)
def create_client_log_event(payload: ClientLogEvent, request: Request, viewer: CurrentViewer) -> Response:
    # 已登录页面使用 120 条/分钟预算：启动风暴可能在一个窗口内产生 40+ 条上报。
    _limit_client_log(request, anonymous=False, per_client_limit=120)
    _append_client_event(payload, request, viewer)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post('/public-events', status_code=status.HTTP_204_NO_CONTENT)
def create_public_client_log_event(payload: ClientLogEvent, request: Request, response: Response, database: DatabaseSession) -> Response:
    _require_same_origin(request)
    if payload.level not in {'error', 'warning'}:
        raise HTTPException(status_code=422, detail='未登录页面只能上报异常。')
    page = str(payload.context.get('page') or '').split('?', 1)[0].split('#', 1)[0].rstrip('/') or '/'
    page = report_page(page)
    if page not in PUBLIC_PAGES and page != STAGE_PAGE and not page.startswith(('/display/', '/habridge/', '/3d-studio/')):
        raise HTTPException(status_code=422, detail='不支持的页面。')
    _limit_client_log(request, anonymous=True)
    try:
        viewer = authenticated_viewer(request, response, database)
    except HTTPException as error:
        if error.status_code != 401:
            raise
        viewer = None
    _append_client_event(payload, request, viewer)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post('/public-metrics', status_code=status.HTTP_204_NO_CONTENT)
def create_public_client_metric(payload: ClientMetricSample, request: Request) -> Response:
    """匿名 Web Vitals / 错误 / 重连上报；同源 + 限流，聚合进 `/metrics`。"""
    _require_same_origin(request)
    _limit_client_log(request, anonymous=True, per_client_limit=120)
    record_client_metric(payload.name, payload.page, payload.value)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete('', status_code=status.HTTP_204_NO_CONTENT)
def clear_global_logs(request: Request, user: OwnerOnlyUser) -> Response:
    """清空全局日志。仅管理员：等于销毁审计证据。"""
    request.app.state.global_log.clear()
    request.app.state.global_log.append('info', '系统后台', '系统', f'全局日志已由 {user.username} 清空')
    return Response(status_code=status.HTTP_204_NO_CONTENT)
