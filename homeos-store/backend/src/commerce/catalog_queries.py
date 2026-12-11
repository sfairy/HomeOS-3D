"""商品 / 授权目录的只读查询助手。

为什么单独一个模块：这些查询既是 ``/store/v1`` 路由的读模型，也被后台
（``api/admin``）复用。放进 ``api/store/catalog.py`` 会让 ``api/admin`` 反向
依赖另一组路由的私有符号；放到 ``commerce`` 后两组路由都只依赖中立的口径层，
``api/admin`` 不再触碰 ``api/store`` 的实现细节。
"""

from __future__ import annotations

from sqlalchemy import func, select

from ..core.models import (
    Customer,
    DeviceBinding,
    DeviceReleaseEvent,
    License,
    Order,
    Product,
    ProductImage,
)


def product_stats(session, product_ids=None) -> dict[str, dict]:
    """商品的「已售份数 / 拥有客户数」，只在商品卡片展示、不参与任何判定。

    ``product_ids`` 为 ``None`` 时统计全部；传入空集合直接返回空桶，避免
    退化成全表聚合。
    """
    purchase_query = select(Order.product_id, func.count(Order.id)).where(
        Order.status == "fulfilled"
    )
    customer_query = select(
        License.product_id, func.count(func.distinct(License.customer_id))
    ).where(License.active.is_(True))
    if product_ids is not None:
        wanted = {item for item in product_ids if item}
        if not wanted:
            return {"purchase": {}, "customer": {}}
        purchase_query = purchase_query.where(Order.product_id.in_(wanted))
        customer_query = customer_query.where(License.product_id.in_(wanted))
    purchase_counts = dict(
        session.execute(purchase_query.group_by(Order.product_id)).all()
    )
    customer_counts = dict(
        session.execute(customer_query.group_by(License.product_id)).all()
    )
    return {
        "purchase": purchase_counts,
        "customer": customer_counts,
    }


def image_map(session) -> dict[str, ProductImage]:
    """商品 id → 首选商品图（一个商品只展示一张）。"""
    return {image.product_id: image for image in session.scalars(select(ProductImage))}


def bundled_map(session) -> dict[str, Product]:
    """商品 id → 商品本身，用于解析套餐里内嵌的子商品。"""
    return {product.id: product for product in session.scalars(select(Product))}


def license_meta(session, licenses: list[License]) -> dict[str, dict]:
    """授权的展示元信息：所属客户、当前活跃绑定、最近一次解绑时间。"""
    meta: dict[str, dict] = {}
    if not licenses:
        return meta
    license_ids = [item.id for item in licenses]
    customer_ids = {item.customer_id for item in licenses if item.customer_id}
    customers = {
        customer.id: customer
        for customer in session.scalars(
            select(Customer).where(Customer.id.in_(customer_ids))
        )
    }
    bindings: dict[str, DeviceBinding] = {}
    for binding in session.scalars(
        select(DeviceBinding)
        .where(DeviceBinding.license_id.in_(license_ids))
        .order_by(*DeviceBinding.liveness_order())
    ):
        if binding.is_live:
            bindings.setdefault(binding.license_id, binding)
    releases: dict[str, object] = {}
    for license_id, created_at in session.execute(
        select(DeviceReleaseEvent.license_id, func.max(DeviceReleaseEvent.created_at))
        .where(DeviceReleaseEvent.license_id.in_(license_ids))
        .group_by(DeviceReleaseEvent.license_id)
    ).all():
        releases[license_id] = created_at

    for license in licenses:
        meta[license.id] = {
            "customer": customers.get(license.customer_id),
            "binding": bindings.get(license.id),
            "last_released_at": releases.get(license.id),
        }
    return meta
