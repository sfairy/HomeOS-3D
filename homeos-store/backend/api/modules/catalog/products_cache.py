"""公开商品目录的进程内读缓存 + 强 ETag。

短 TTL + 写入口精确失效：TTL 默认 5s 只吸收同一时刻的重复读，商品增删改在 commit 后立即失效。
缓存的是最终响应字节，ETag 与 body 严格一致；条件请求命中直接返回 304。
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from dataclasses import dataclass
from typing import Any

from sqlalchemy import event, select
from sqlalchemy.orm import Session

from shared_python.http.http_cache import etag_value_matches

from .queries import bundled_map, image_map, product_stats
from ...platform.contracts.serializers import product_payload
from ...platform.database.models import Product

#: 在 Session.info 里标记「本次事务改过商品目录」，提交后统一失效。
_DIRTY_KEY = "store_products_cache_dirty"


@dataclass(frozen=True)
class ProductsPayload:
    """一次 /products 响应的可复用字节与校验器。"""

    payload: dict[str, Any]
    body: bytes
    etag: str


_lock = threading.Lock()
_entry: ProductsPayload | None = None
_entry_expires_at = 0.0
_generation = 0


def _build(session: Session) -> ProductsPayload:
    images = image_map(session)
    bundled = bundled_map(session)
    products = session.scalars(
        select(Product).where(Product.active.is_(True)).order_by(Product.sort_order, Product.created_at)
    ).all()
    stats = product_stats(session, [product.id for product in products])
    payload = {
        "items": [
            product_payload(
                product,
                images.get(product.id),
                bundled=bundled,
                customer_count=int(stats["customer"].get(product.id, 0)),
                purchase_count=int(stats["purchase"].get(product.id, 0)),
            )
            for product in products
        ]
    }
    body = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    # 强 ETag：body 不变则 ETag 不变。只取 32 个 hex（128 bit），足够区分内容。
    etag = '"' + hashlib.sha256(body).hexdigest()[:32] + '"'
    return ProductsPayload(payload=payload, body=body, etag=etag)


def get_products_payload(session: Session, ttl_seconds: float) -> ProductsPayload:
    """取商品目录响应；TTL 内复用同一份字节，过期后重建。

    锁外构建、锁内按世代号提交：慢查询不再占用全局锁，避免商品目录读阻塞并发写入口的缓存失效；
    构建期间若发生失效（世代号变化），本次结果照常返回但不写回缓存。
    """
    global _entry, _entry_expires_at
    ttl = max(0.0, float(ttl_seconds))
    with _lock:
        if _entry is not None and _entry_expires_at > time.monotonic():
            return _entry
        generation = _generation
    entry = _build(session)
    with _lock:
        if generation == _generation:
            if ttl > 0:
                _entry = entry
                _entry_expires_at = time.monotonic() + ttl
            else:
                _entry = None
                _entry_expires_at = 0.0
        return entry


def invalidate_products_cache() -> None:
    """立即让缓存失效；下一次读会重新查库。"""
    global _entry, _entry_expires_at, _generation
    with _lock:
        _generation += 1
        _entry = None
        _entry_expires_at = 0.0


def mark_products_changed(session: Session) -> None:
    """在写事务里标记商品目录已变化；commit 后由监听器失效缓存（必须在 flush 之后调用）。"""
    session.info[_DIRTY_KEY] = True


#: RFC 9110 条件匹配的唯一真源在 ``shared_python.http.http_cache``（主应用与商店共用一份）。这里保留同名导入，调用点仍是 ``etag_matches(if_none_match, etag)``，但实现不再重复。
etag_matches = etag_value_matches


@event.listens_for(Session, "after_commit")
def _invalidate_after_commit(session: Session) -> None:  # pyright: ignore[reportUnusedFunction]
    if session.info.pop(_DIRTY_KEY, False):
        invalidate_products_cache()


@event.listens_for(Session, "after_rollback")
def _discard_marker_after_rollback(session: Session) -> None:  # pyright: ignore[reportUnusedFunction]
    session.info.pop(_DIRTY_KEY, None)
