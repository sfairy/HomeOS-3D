"""图标库查询接口：在 Material Design Icons 的元数据里按关键词搜索。 路由前缀 /api/v1/icons。"""

from __future__ import annotations

import gzip
import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, Response

from ....dependencies import LicensedUser

router = APIRouter(prefix='/icons', tags=['icons'])

MDI_VERSION = '7.4.47'
_SLUG_PATTERN = re.compile(r'^[a-z0-9][a-z0-9-]{0,119}$')


def _load_bundle(path: Path) -> dict[str, Any]:
    """读取构建期生成的 MDI gzip bundle；不存在时返回空结构。"""
    if not path.is_file():
        return {'version': MDI_VERSION, 'icons': []}
    with gzip.open(path, 'rt', encoding='utf-8') as stream:
        payload = json.loads(stream.read())
    return payload if isinstance(payload, dict) else {'version': MDI_VERSION, 'icons': []}


def _source_dir_str() -> str:
    # homeos/backend/api/modules/studio/routers/icons.py 上溯 6 级到仓库根，再进 homeos/frontend 源资产目录
    root = Path(__file__).resolve().parents[6]
    return str(root / 'homeos' / 'frontend' / 'public' / 'static' / 'vendor' / 'mdi' / MDI_VERSION)


def _load_from_source(source_str: str) -> dict[str, Any]:
    """开发期兜底：构建产物尚未生成时直接从源资产目录读，不要求先跑一次前端构建。"""
    source = Path(source_str)
    meta_path = source / 'meta.json'
    if not meta_path.is_file():
        return {'version': MDI_VERSION, 'icons': []}
    raw = json.loads(meta_path.read_text(encoding='utf-8'))
    svg_dir = source / 'svg'
    icons: list[dict[str, Any]] = []
    for item in raw:
        name = str(item.get('name') or '')
        if not name or not _SLUG_PATTERN.match(name):
            continue
        svg_path = svg_dir / f'{name}.svg'
        if not svg_path.is_file():
            continue
        icons.append(
            {
                'name': name,
                'aliases': item.get('aliases') or [],
                'tags': item.get('tags') or [],
                'deprecated': bool(item.get('deprecated')),
                'svg': svg_path.read_text(encoding='utf-8'),
            }
        )
    return {'version': MDI_VERSION, 'icons': icons}


def _bundle_for(path_str: str, source_str: str) -> dict[str, Any]:
    """pack 存在时读 pack；否则（dev）走源目录兜底。缓存判定交给调用方 _bundle_cached。"""
    bundle_path = Path(path_str)
    if bundle_path.is_file():
        return _load_bundle(bundle_path)
    return _load_from_source(source_str)


@lru_cache(maxsize=4)
def _bundle_cached(path: str, source_str: str) -> dict[str, Any]:
    return _bundle_for(path, source_str)


def _bundle(path: str) -> dict[str, Any]:
    # 缓存键固定携带源目录路径：pack 存在与否不影响 key 唯一性，且 dev 兜底也按源目录只读一次。
    return _bundle_cached(path, _source_dir_str())


@lru_cache(maxsize=8)
def _bundle_index(path: str) -> dict[str, dict[str, Any]]:
    """slug→item 索引：图标直出走 O(1) 查找。返回纯读映射，调用方不得就地修改。"""
    index: dict[str, dict[str, Any]] = {}
    for item in _bundle(path).get('icons') or []:
        name = item.get('name')
        if isinstance(name, str) and name not in index:
            index[name] = item
    return index


@lru_cache(maxsize=4)
def _metadata(path: str) -> tuple[dict[str, Any], ...]:
    icons = _bundle(path).get('icons') or []
    return tuple(
        {
            'name': str(item.get('name') or ''),
            'aliases': [str(value) for value in (item.get('aliases') or [])],
            'tags': [str(value) for value in (item.get('tags') or [])],
        }
        for item in icons
        if not item.get('deprecated') and str(item.get('name', '')).replace('-', '').isalnum()
    )


def _bundle_path(request: Request) -> str:
    root = request.app.state.settings.frontend_dir / 'static' / 'vendor' / 'mdi' / MDI_VERSION
    return str(root / 'mdi-bundle.pack')


@router.get('')
def icons(
    request: Request,
    _user: LicensedUser,
    query: str = '',
    limit: int = Query(160, ge=1, le=240),
    offset: int = Query(0, ge=0),
) -> dict:
    normalized = query.strip().lower().removeprefix('mdi:')
    matches = []
    for item in _metadata(_bundle_path(request)):
        haystack = [
            item['name'],
            *[str(value).lower() for value in item['aliases']],
            *[str(value).lower() for value in item['tags']],
        ]
        if not normalized or any(normalized in value for value in haystack):
            matches.append(item)
    matches.sort(
        key=lambda item: (
            0 if item['name'] == normalized else 1 if item['name'].startswith(normalized) else 2,
            item['name'],
        )
    )
    page = matches[offset:offset + limit]
    return {
        'library': 'Material Design Icons',
        'version': MDI_VERSION,
        'total': len(matches),
        'offset': offset,
        'items': [
            {
                'name': f"mdi:{item['name']}",
                'slug': item['name'],
                'previewUrl': f"/api/v1/icons/asset/{item['name']}.svg",
            }
            for item in page
        ],
    }


@router.get('/asset/{slug}.svg')
def icon_asset(request: Request, slug: str, _user: LicensedUser) -> Response:
    """按需直出单个 MDI SVG（前端 mask-image / 图标渲染统一走这里）。"""
    if not _SLUG_PATTERN.match(slug):
        raise HTTPException(status_code=404, detail='图标不存在。')
    item = _bundle_index(_bundle_path(request)).get(slug)
    if item is not None:
        return Response(
            content=str(item.get('svg') or ''),
            media_type='image/svg+xml',
            headers={'Cache-Control': 'private, max-age=86400'},
        )
    raise HTTPException(status_code=404, detail='图标不存在。')