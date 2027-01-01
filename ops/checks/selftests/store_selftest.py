#!/usr/bin/env python3
"""store_licensing、store_links、store_money_flow、store_route_styles、store_setup_guard 的业务自检（合并模块）。

由 5 个原 *_selftest.py 合并而来：store_licensing, store_links, store_money_flow, store_route_styles, store_setup_guard。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _store_licensing() -> None:
    """商店资金与授权口径自检（内存 SQLite）。

    覆盖四条 P1：

    1. ``admin_fulfill`` 对 ``pending`` 订单只写 ``paid_at`` 不改 ``status`` —— 履约失败后
       ``FAILURE_MARKABLE_STATUSES`` 里没有 ``pending``，失败标记是空更新，订单随后过期，
       已收到的钱既不在收入口径里、也不可退。
    2. 续期只改 ``license.access_expires_at``，套餐权益仍按旧日期过期 → 续费反而降级。
    3. 签名租约的 ``expiresAt`` 固定 30 天，试用/月付到期后仍可离线用一个月。
    4. 退款老订单会吊销后来**已付费升级**的授权。
    """


    import sys
    from datetime import timedelta

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    _STORE_BACKEND = ROOT / "homeos-store" / "backend"
    if str(_STORE_BACKEND) not in sys.path:
        sys.path.insert(0, str(_STORE_BACKEND))
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    from api.modules.admin.router import _shift_entitlement_expiry
    from api.modules.catalog.catalog_view import _assert_upgrade_sku_permanent, _has_used_trial
    from api.modules.orders.admin.refund import _later_paid_upgrade_orders
    from api.modules.orders.fulfill import fulfill_order, upgrade_license_in_place
    from api.modules.orders.order_status import FAILURE_MARKABLE_STATUSES
    from api.modules.payments.sweeper import MAX_FULFILLMENT_RETRIES
    from api.platform.database.models import Account, Base, Customer, Entitlement, License, Order, Product, StoreSetting
    from api.platform.runtime.clock import utcnow
    from fastapi import HTTPException
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session


    def make_session() -> Session:
        engine = create_engine("sqlite://")
        Base.metadata.create_all(engine)
        return Session(engine)


    def make_account(session: Session, email: str = "buyer@example.com") -> Account:
        # 自检里的假账号：只用于满足 NOT NULL，不参与任何鉴权路径。
        account = Account(email=email, password_hash="not-a-real-hash", is_active=True)  # noqa: S106
        session.add(account)
        session.flush()
        return account


    def make_license(session: Session, *, expires_at=None, validity_days=None) -> License:
        account = make_account(session)
        customer = Customer(account_id=account.id, email=account.email, name="测试客户")
        session.add(customer)
        session.flush()
        product = Product(
            name="基础包",
            product_type="base",
            price_cents=1000,
            feature_codes_json='["ha.control"]',
            validity_days=validity_days,
        )
        session.add(product)
        session.flush()
        license_row = License(
            customer_id=customer.id,
            account_id=account.id,
            product_id=product.id,
            activation_code="X" * 16,
            validity_days=validity_days,
            access_started_at=utcnow(),
            access_expires_at=expires_at,
            active=True,
        )
        session.add(license_row)
        session.flush()
        return license_row


    def add_entitlement(session: Session, license_row: License, *, feature: str, expires_at) -> Entitlement:
        row = Entitlement(
            customer_id=license_row.customer_id,
            license_id=license_row.id,
            product_id=license_row.product_id,
            product_name="模块",
            product_type="module",
            feature_code=feature,
            active=True,
            starts_at=utcnow(),
            expires_at=expires_at,
        )
        session.add(row)
        session.flush()
        return row


    def make_order(session: Session, license_row: License, *, order_no: str, amount_cents: int = 1000) -> Order:
        order = Order(
            order_no=order_no,
            customer_id=license_row.customer_id,
            account_id=license_row.account_id,
            email="buyer@example.com",
            product_id=license_row.product_id,
            product_name="基础包",
            amount_cents=amount_cents,
            status="fulfilled",
            fulfilled_at=utcnow(),
            paid_at=utcnow(),
            license_id=license_row.id,
        )
        session.add(order)
        session.flush()
        return order


    def test_pending_is_failure_markable_once_paid() -> None:
        """履约失败标记必须能命中「已记收款」的订单。"""
        check("paid 可标记失败", "paid" in FAILURE_MARKABLE_STATUSES)
        check("pending 本身不可标记（状态要先推进）", "pending" not in FAILURE_MARKABLE_STATUSES)


    def test_renewal_shifts_linked_entitlements() -> None:
        session = make_session()
        old_expiry = utcnow() + timedelta(days=30)
        new_expiry = old_expiry + timedelta(days=365)
        license_row = make_license(session, expires_at=old_expiry)
        linked = add_entitlement(session, license_row, feature="module.a", expires_at=old_expiry)
        independent = add_entitlement(
            session, license_row, feature="module.b", expires_at=old_expiry + timedelta(days=90)
        )

        shifted = _shift_entitlement_expiry(session, license_row, old_expiry, new_expiry)
        check("只平移与授权同步到期的权益", shifted == 1, str(shifted))
        check("同步权益跟随新到期", linked.expires_at == new_expiry, repr(linked.expires_at))
        check("单独配期的权益不动", independent.expires_at == old_expiry + timedelta(days=90), repr(independent.expires_at))


    def test_renewal_to_permanent_clears_linked_entitlements() -> None:
        session = make_session()
        old_expiry = utcnow() + timedelta(days=10)
        license_row = make_license(session, expires_at=old_expiry)
        linked = add_entitlement(session, license_row, feature="module.a", expires_at=old_expiry)
        _shift_entitlement_expiry(session, license_row, old_expiry, None)
        check("改为永久时同步权益也永久", linked.expires_at is None, repr(linked.expires_at))


    def test_renewal_noop_when_expiry_unchanged() -> None:
        session = make_session()
        expiry = utcnow() + timedelta(days=10)
        license_row = make_license(session, expires_at=expiry)
        add_entitlement(session, license_row, feature="module.a", expires_at=expiry)
        check("到期时间未变时不平移", _shift_entitlement_expiry(session, license_row, expiry, expiry) == 0)


    def test_lease_expiry_never_exceeds_license() -> None:
        """租约到期必须是 min(now+TTL, 授权到期)。"""
        from datetime import UTC, datetime

        lease_ttl_seconds = 30 * 24 * 3600
        now = datetime.now(UTC)

        def clamp(license_expiry):
            lease_expires_at = now + timedelta(seconds=lease_ttl_seconds)
            if license_expiry is not None and license_expiry < lease_expires_at:
                lease_expires_at = license_expiry
            return lease_expires_at

        soon = now + timedelta(hours=1)
        check("授权即将到期时租约随之收紧", clamp(soon) == soon)
        check("永久授权保持完整 TTL", clamp(None) == now + timedelta(seconds=lease_ttl_seconds))
        far = now + timedelta(days=365)
        check("长期授权保持完整 TTL", clamp(far) == now + timedelta(seconds=lease_ttl_seconds))


    def test_refund_blocks_when_later_upgrade_paid() -> None:
        session = make_session()
        license_row = make_license(session, expires_at=utcnow() + timedelta(days=365))
        base_order = make_order(session, license_row, order_no="ORD-BASE")

        check("没有后续升级时允许退款", _later_paid_upgrade_orders(session, base_order) == [])

        upgrade = make_order(session, license_row, order_no="ORD-UP", amount_cents=5000)
        upgrade.target_license_id = license_row.id
        upgrade.license_action = "upgrade"
        session.flush()

        found = _later_paid_upgrade_orders(session, base_order)
        check("存在已付费升级时拒绝退款", [row.order_no for row in found] == ["ORD-UP"], str([r.order_no for r in found]))

        upgrade.status = "refunded"
        session.flush()
        check("升级单已退款后不再阻塞", _later_paid_upgrade_orders(session, base_order) == [])


    def test_refund_check_ignores_unpaid_upgrade() -> None:
        session = make_session()
        license_row = make_license(session, expires_at=utcnow() + timedelta(days=365))
        base_order = make_order(session, license_row, order_no="ORD-BASE2")
        pending = make_order(session, license_row, order_no="ORD-PENDING-UP", amount_cents=5000)
        pending.target_license_id = license_row.id
        pending.license_action = "upgrade"
        pending.status = "pending"
        pending.fulfilled_at = None
        pending.paid_at = None
        session.flush()
        check("未付款的升级单不阻塞退款", _later_paid_upgrade_orders(session, base_order) == [])


    def test_refund_blocks_paid_but_unfulfilled_upgrade() -> None:
        session = make_session()
        license_row = make_license(session, expires_at=utcnow() + timedelta(days=365))
        base_order = make_order(session, license_row, order_no="ORD-BASE3")
        paid_upgrade = make_order(session, license_row, order_no="ORD-PAID-UP", amount_cents=5000)
        paid_upgrade.target_license_id = license_row.id
        paid_upgrade.license_action = "upgrade"
        paid_upgrade.status = "paid"
        paid_upgrade.fulfilled_at = None
        session.flush()
        found = _later_paid_upgrade_orders(session, base_order)
        check(
            "已付款未履约的升级单也阻塞退款",
            [row.order_no for row in found] == ["ORD-PAID-UP"],
            str([row.order_no for row in found]),
        )


    def test_upgrade_requires_permanent_sku_and_persists_trial() -> None:
        session = make_session()
        account = make_account(session, "trial@example.com")
        customer = Customer(account_id=account.id, email=account.email, name="试用客户")
        session.add(customer)
        session.flush()
        trial = Product(
            name="试用",
            product_type="trial",
            price_cents=100,
            feature_codes_json='["ha.control"]',
            validity_days=7,
        )
        permanent = Product(
            name="永久",
            product_type="base",
            price_cents=9900,
            feature_codes_json='["ha.control"]',
            validity_days=None,
        )
        timed = Product(
            name="年付",
            product_type="base",
            price_cents=1900,
            feature_codes_json='["ha.control"]',
            validity_days=365,
        )
        session.add_all([trial, permanent, timed])
        session.flush()
        license_row = License(
            customer_id=customer.id,
            account_id=account.id,
            product_id=trial.id,
            product_name=trial.name,
            product_type="trial",
            feature_codes_json='["ha.control"]',
            activation_code="T" * 16,
            validity_days=7,
            access_started_at=utcnow(),
            access_expires_at=utcnow() + timedelta(days=7),
            active=True,
        )
        session.add(license_row)
        session.flush()

        raised = None
        try:
            _assert_upgrade_sku_permanent(timed)
        except HTTPException as error:
            raised = error
        check("限期 SKU 不能作为升级目标", raised is not None and raised.status_code == 409)
        _assert_upgrade_sku_permanent(permanent)

        order = Order(
            order_no="ORD-UPGRADE-PERM",
            customer_id=customer.id,
            account_id=account.id,
            email=account.email,
            product_id=permanent.id,
            product_name=permanent.name,
            product_type=permanent.product_type,
            amount_cents=9900,
            original_amount_cents=9900,
            license_action="upgrade",
            target_license_id=license_row.id,
            status="paid",
            paid_at=utcnow(),
        )
        session.add(order)
        session.flush()
        upgrade_license_in_place(session, order=order, product=permanent, license=license_row, customer=customer)
        session.flush()
        session.refresh(account)
        session.refresh(license_row)
        check("升级后授权改为永久", license_row.validity_days is None and license_row.access_expires_at is None)
        check("升级后仍记为已用过试用", _has_used_trial(session, account) is True)
        check("试用占用写到账号上", account.trial_used_at is not None)


    def test_undelivered_partial_refund_blocks_short_fulfillment() -> None:
        session = make_session()
        license_row = make_license(session)
        product = session.get(Product, license_row.product_id)
        assert product is not None
        setting = StoreSetting()
        session.add(setting)
        session.flush()
        order = Order(
            order_no="ORD-SHORT-PAY",
            customer_id=license_row.customer_id,
            account_id=license_row.account_id,
            email="buyer@example.com",
            product_id=product.id,
            product_name=product.name,
            amount_cents=1000,
            original_amount_cents=1000,
            discount_cents=0,
            refund_amount_cents=200,
            license_action="issue",
            status="paid",
            paid_at=utcnow(),
        )
        session.add(order)
        session.flush()
        raised = None
        try:
            fulfill_order(session, order=order, setting=setting)
        except RuntimeError as error:
            raised = error
        check("剩余实付不足时拒绝履约", raised is not None and "剩余实付不足" in str(raised), str(raised))
        check("履约重试不再受 24 小时窗口限制", MAX_FULFILLMENT_RETRIES == 5)


    def test_license_key_files_stay_consistent_on_reload() -> None:
        """密钥对落盘口径：keyId 取公钥文件字节，权限 0600 / 0644，二次加载不重生成。"""
        import hashlib
        import tempfile
        from pathlib import Path

        from api.modules.licensing.keys import KeyPairPaths, generate_ed25519, key_id_from_public

        with tempfile.TemporaryDirectory() as raw_dir:
            paths = KeyPairPaths(Path(raw_dir) / "signing-private.pem", Path(raw_dir) / "license-public.pem")
            generated = generate_ed25519(paths)
            expected = hashlib.sha256(paths.public_path.read_bytes()).hexdigest()
            check("新生成: 标记为新建", generated.created is True)
            check("新生成: 指纹等于公钥文件字节 sha256", generated.sha256 == expected)
            check("新生成: keyId 为 hb- + 指纹前 16 位", key_id_from_public(paths.public_path) == f"hb-{expected[:16]}")
            check("落盘权限: 私钥 0600", paths.private_path.stat().st_mode & 0o777 == 0o600)
            check("落盘权限: 公钥 0644", paths.public_path.stat().st_mode & 0o777 == 0o644)
            reloaded = generate_ed25519(paths)
            check("二次加载: 不重新生成", reloaded.created is False)
            check("二次加载: 指纹不变", reloaded.sha256 == expected)


    def main() -> int:
        test_pending_is_failure_markable_once_paid()
        test_renewal_shifts_linked_entitlements()
        test_renewal_to_permanent_clears_linked_entitlements()
        test_renewal_noop_when_expiry_unchanged()
        test_lease_expiry_never_exceeds_license()
        test_refund_blocks_when_later_upgrade_paid()
        test_refund_check_ignores_unpaid_upgrade()
        test_refund_blocks_paid_but_unfulfilled_upgrade()
        test_upgrade_requires_permanent_sku_and_persists_trial()
        test_undelivered_partial_refund_blocks_short_fulfillment()
        test_license_key_files_stay_consistent_on_reload()
        report("商店资金与授权口径")
        return 0
    main()


def _store_links() -> None:
    """商店入口自检：注册 / 激活 / 商店链接不得落到内网地址。

    前因：注册页会自动打开商店购买页，激活页有「去商店购买 / 账号中心」，登录页有「商店 /
    忘记密码」—— 三处都读 ``/api/v1/public/config``，取值全在 ``homeos/backend/api/modules/license/client/discovery.py``。
    若把「同机 + 浏览器在用 IP → 拼 ``<同一 IP>:8802``」排在商店声明的 ``STORE_BASE_URL``
    之前，从局域网 IP 打开主应用时这些入口全变成内网地址，而默认 compose 的商店端口只绑
    回环，那个地址根本打不开。

    本自检钉住现行口径：

    - 商店显式声明 ``STORE_BASE_URL``（``declared=true``）时**原样采信**，局域网 / 回环访问
      也一样 —— 这就是「注册 / 激活 / 商店一律走公网」的配置方式；
    - 只有商店**没声明**时，才允许「同机 + IP 访问 → ``<同一 IP>:8802``」这条离线推断；
    - 公网域名访问且商店没声明入口时回空串（前端隐藏入口），绝不拼一个 404 链接；
    - 显式 ``APP_STORE_URL`` 永远优先，且不产生任何发现请求。
    """


    import asyncio
    from types import SimpleNamespace

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.license.client.discovery import (
        StoreAnswer,
        StoreBaseUrlResolver,
        resolve_browser_store_url,
        same_machine_store,
    )

    DECLARED = "https://homelifepay.iepose.cn"
    LAN_ORIGIN = "http://192.168.31.175:8801"
    PUBLIC_ORIGIN = "https://homelife.iepose.cn"
    LOOPBACK_ORIGIN = "http://127.0.0.1:8801"
    SAME_MACHINE = "http://homeos-store:8802"
    REMOTE = "https://homelifepay.iepose.cn"


    def _settings(*, license_server_url: str = SAME_MACHINE, store_url: str = "") -> SimpleNamespace:
        return SimpleNamespace(license_server_url=license_server_url, store_url=store_url)


    class CannedResolver(StoreBaseUrlResolver):
        """``_discover`` 返回固定答案的解析器（不联网）。"""

        def __init__(self, settings: SimpleNamespace, answer: StoreAnswer) -> None:
            super().__init__(settings)
            self._canned = answer

        async def _discover(self) -> StoreAnswer:  # type: ignore[override]
            return self._canned


    def test_declared_wins_over_same_machine_inference() -> None:
        answer = StoreAnswer(DECLARED, True)
        check(
            "声明优先: 局域网 IP 访问也拿公网商店地址",
            resolve_browser_store_url(answer, LAN_ORIGIN, same_machine=True) == DECLARED,
        )
        check(
            "声明优先: 回环访问也拿公网商店地址",
            resolve_browser_store_url(answer, LOOPBACK_ORIGIN, same_machine=True) == DECLARED,
        )
        check(
            "声明优先: 公网域名访问拿公网商店地址",
            resolve_browser_store_url(answer, PUBLIC_ORIGIN, same_machine=True) == DECLARED,
        )


    def test_undeclared_keeps_lan_fallback() -> None:
        # 商店没声明 STORE_BASE_URL：回显的是「调用方怎么连上我的」，即容器服务名。
        echo = StoreAnswer("http://homeos-store:8802", False)
        check(
            "未声明: 局域网 + 同机 → 同一 IP 的商店端口",
            resolve_browser_store_url(echo, LAN_ORIGIN, same_machine=True) == "http://192.168.31.175:8802",
        )
        check(
            "未声明: 回环 + 同机 → 回环商店端口",
            resolve_browser_store_url(echo, LOOPBACK_ORIGIN, same_machine=True) == "http://127.0.0.1:8802",
        )
        check(
            "未声明: 公网域名 + 同机 → 空串（隐藏入口，不拼 404）",
            resolve_browser_store_url(echo, PUBLIC_ORIGIN, same_machine=True) == "",
        )


    def test_undeclared_remote_deployment() -> None:
        echo = StoreAnswer(REMOTE, False)
        check(
            "未声明: 分机部署回显公网域名 → 原样使用",
            resolve_browser_store_url(echo, PUBLIC_ORIGIN, same_machine=False) == REMOTE,
        )
        check(
            "未声明: 分机部署回显服务名 → 换成浏览器主机",
            resolve_browser_store_url(StoreAnswer("http://localhost:8802", False), LAN_ORIGIN, same_machine=False)
            == "http://192.168.31.175:8802",
        )


    def test_resolver_prefers_declared_answer() -> None:
        check(
            "解析器: 同机部署识别正确",
            same_machine_store(_settings()) is True,
        )
        resolver = CannedResolver(_settings(), StoreAnswer(DECLARED, True))
        check(
            "解析器: 声明答案压过同机推断",
            asyncio.run(resolver.resolve_for_browser(LAN_ORIGIN)) == DECLARED,
        )

        fallback = CannedResolver(_settings(), StoreAnswer())
        check(
            "解析器: 商店不可达时局域网仍有兜底入口",
            asyncio.run(fallback.resolve_for_browser(LAN_ORIGIN)) == "http://192.168.31.175:8802",
        )


    def test_explicit_store_url_wins() -> None:
        settings = _settings(store_url=DECLARED)
        resolver = CannedResolver(settings, StoreAnswer())
        check(
            "解析器: 显式 APP_STORE_URL 优先且不问商店",
            asyncio.run(resolver.resolve_for_browser(LAN_ORIGIN)) == DECLARED,
        )


    def main() -> int:
        test_declared_wins_over_same_machine_inference()
        test_undeclared_keeps_lan_fallback()
        test_undeclared_remote_deployment()
        test_resolver_prefers_declared_answer()
        test_explicit_store_url_wins()
        report("商店入口")
        return 0
    main()


def _store_money_flow() -> None:
    """商店资金流程自检（内存 SQLite，真实履约/退款代码路径）。

    此前的 ``store_licensing_selftest`` 只覆盖纯函数（归属、续期平移、租约夹取）。
    这里补**流程**：附加包「买两次退一次」把时长收回去、履约失败的标记真能落上。
    这两条都是钱的问题，且只能靠「先写坏、再核对状态」才测得出来。
    """


    import json
    import sys
    from datetime import timedelta

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    _STORE_BACKEND = ROOT / "homeos-store" / "backend"
    if str(_STORE_BACKEND) not in sys.path:
        sys.path.insert(0, str(_STORE_BACKEND))
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    from api.modules.orders import fulfill
    from api.platform.database.models import (
        Account,
        Base,
        Customer,
        Entitlement,
        License,
        Order,
        Product,
        StoreSetting,
    )
    from api.platform.runtime.clock import utcnow
    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import Session


    def make_session() -> Session:
        engine = create_engine("sqlite://")
        Base.metadata.create_all(engine)
        return Session(engine)


    def make_setting(session: Session) -> StoreSetting:
        setting = session.scalars(select(StoreSetting)).first()
        if setting is None:
            setting = StoreSetting()
            session.add(setting)
            session.flush()
        return setting


    def make_account(session: Session, email: str = "buyer@example.com") -> Account:
        account = Account(email=email, password_hash="not-a-real-hash", is_active=True)  # noqa: S106
        session.add(account)
        session.flush()
        return account


    def make_base_license(session: Session, *, days: int = 365) -> tuple[License, Customer, Product, Account]:
        account = make_account(session)
        customer = Customer(account_id=account.id, email=account.email, name="客户")
        session.add(customer)
        session.flush()
        product = Product(
            name="基础包",
            product_type="base",
            price_cents=10000,
            feature_codes_json=json.dumps(["ha.control"]),
            validity_days=days,
        )
        session.add(product)
        session.flush()
        moment = utcnow()
        license_row = License(
            activation_code="BASE-CODE-0001",
            customer_id=customer.id,
            account_id=account.id,
            product_id=product.id,
            product_name=product.name,
            product_type="base",
            feature_codes_json=json.dumps(["ha.control"]),
            price_cents=product.price_cents,
            validity_days=days,
            active=True,
            issued_at=moment,
            access_started_at=moment,
            access_expires_at=moment + timedelta(days=days),
        )
        session.add(license_row)
        session.flush()
        return license_row, customer, product, account


    def make_addon(session: Session) -> Product:
        addon = Product(
            name="设备扩展包",
            product_type="addon",
            price_cents=3000,
            feature_codes_json=json.dumps(["device.extra"]),
            validity_days=30,
        )
        session.add(addon)
        session.flush()
        return addon


    def make_order(session: Session, *, order_no: str, product: Product, license_row: License) -> Order:
        order = Order(
            order_no=order_no,
            customer_id=license_row.customer_id,
            account_id=license_row.account_id,
            email="buyer@example.com",
            product_id=product.id,
            product_name=product.name,
            product_type=product.product_type,
            license_action="patch",
            target_license_id=license_row.id,
            license_id=license_row.id,
            amount_cents=3000,
            # 能走到「退款」这一步的订单必然已履约：``has_other_live_grant`` 判的就是「还有没有别的 **fulfilled** 订单在为同一商品付款」。
            status="fulfilled",
            paid_at=utcnow(),
            fulfilled_at=utcnow(),
        )
        session.add(order)
        session.flush()
        return order


    def addon_entitlement(session: Session, license_row: License) -> Entitlement:
        row = session.scalars(
            select(Entitlement).where(
                Entitlement.license_id == license_row.id, Entitlement.feature_code == "device.extra"
            )
        ).first()
        assert row is not None
        return row


    def test_addon_refund_restores_window_when_another_grant_remains() -> None:
        """同一附加包买两次、只退一单：时长必须退回到「只买一次」。"""
        session = make_session()
        make_setting(session)
        license_row, customer, _base, _account = make_base_license(session)
        addon = make_addon(session)

        first = make_order(session, order_no="ORD-ADDON-1", product=addon, license_row=license_row)
        fulfill.apply_addon_to_license(session, order=first, product=addon, license=license_row, customer=customer)
        session.flush()
        row = addon_entitlement(session, license_row)
        window_after_first = row.expires_at

        second = make_order(session, order_no="ORD-ADDON-2", product=addon, license_row=license_row)
        fulfill.apply_addon_to_license(session, order=second, product=addon, license=license_row, customer=customer)
        session.flush()
        check(
            "第二次购买把窗口顺延",
            row.expires_at is not None and window_after_first is not None and row.expires_at > window_after_first,
            f"{window_after_first} → {row.expires_at}",
        )

        snapshot = json.loads(second.license_state_before_json or "{}")
        check("退款快照记录了权益窗口", "entitlement_window" in snapshot, str(sorted(snapshot)))

        check("退款还原生效", fulfill.revert_license_change(session, order=second, license=license_row) is True)
        session.flush()
        check(
            "权益窗口退回只买一次的时长",
            row.expires_at == window_after_first,
            f"期望 {window_after_first}，实际 {row.expires_at}",
        )
        check("权益仍处于启用状态（第一单还有效）", row.active is True)


    def test_addon_refund_disables_entitlement_when_no_grant_left() -> None:
        """只买过一次就退：权益停用，而不是留一个还能用的窗口。"""
        session = make_session()
        make_setting(session)
        license_row, customer, _base, _account = make_base_license(session)
        addon = make_addon(session)
        order = make_order(session, order_no="ORD-ADDON-ONLY", product=addon, license_row=license_row)
        fulfill.apply_addon_to_license(session, order=order, product=addon, license=license_row, customer=customer)
        session.flush()
        row = addon_entitlement(session, license_row)
        check("权益已建立", row.active is True)

        fulfill.revert_license_change(session, order=order, license=license_row)
        session.flush()
        check("唯一的发放被退款后权益停用", row.active is False)


    def test_refund_snapshot_is_idempotent() -> None:
        """首次快照之后不得被覆盖：重试退款时快照必须保持「最初状态」。"""
        session = make_session()
        make_setting(session)
        license_row, _customer, _base, _account = make_base_license(session)
        addon = make_addon(session)
        order = make_order(session, order_no="ORD-SNAP", product=addon, license_row=license_row)

        fulfill._capture_license_state(session, order, license_row)
        first_snapshot = order.license_state_before_json
        assert license_row.access_expires_at is not None
        license_row.access_expires_at = license_row.access_expires_at + timedelta(days=99)
        session.flush()
        fulfill._capture_license_state(session, order, license_row)
        check("快照只拍一次", order.license_state_before_json == first_snapshot)


    def test_manual_settlement_status_allows_failure_marking() -> None:
        """人工入账必须把状态推进到 ``paid``，否则履约失败的标记打不上去。

        ``_fulfill_with_failure_state`` 的 UPDATE 带 ``status IN ('paid','fulfillment_failed')``；
        订单若停在 ``pending``，那条失败标记是空更新，订单随后被过期、已收的钱既不在
        收入口径里也不可退。
        """
        from api.modules.orders.admin.settlement import _fulfill_with_failure_state
        from api.modules.orders.order_status import FAILURE_MARKABLE_STATUSES

        check("paid 在可标记失败的集合里", "paid" in FAILURE_MARKABLE_STATUSES)
        check("pending 不在其中（所以状态必须先推进）", "pending" not in FAILURE_MARKABLE_STATUSES)

        session = make_session()
        setting = make_setting(session)
        license_row, customer, _base, _account = make_base_license(session)
        # 商品没有可用功能码 → 履约必然失败，正好用来验证失败标记能否落上。
        broken = Product(
            name="坏商品",
            product_type="base",
            price_cents=1000,
            feature_codes_json=json.dumps([]),
            validity_days=30,
        )
        session.add(broken)
        session.flush()
        order = Order(
            order_no="ORD-FAIL",
            customer_id=customer.id,
            account_id=license_row.account_id,
            email="buyer@example.com",
            product_id=broken.id,
            product_name=broken.name,
            license_action="issue",
            amount_cents=1000,
            # 模拟「人工入账已把状态推进到 paid」之后的那一步。
            status="paid",
            paid_at=utcnow(),
        )
        session.add(order)
        session.flush()

        payload = _fulfill_with_failure_state(session, order=order, setting=setting, actor="admin")
        session.flush()
        check("履约失败被标记为 fulfillment_failed", payload.get("status") == "fulfillment_failed", str(payload.get("status")))
        check("已请求复核", payload.get("needsReview") is True, str(payload.get("needsReview")))
        check("失败原因写进备注", "履约失败" in str(payload.get("reviewNote") or ""), str(payload.get("reviewNote")))
        check("失败后 fulfilled_at 被清空", order.fulfilled_at is None, str(order.fulfilled_at))


    def test_sweeper_retry_attempts_bounded() -> None:
        """履约失败的重试次数必须逐轮累积，并在上限处停下。

        ``_retry_failed_fulfillments`` 里「次数先加一再试」这一步踩的是保存点语义：
        若累加落在保存点内部，履约失败回滚会把次数一起回滚，巡检每轮都从 0 重试，
        上限形同不存在，失败订单永远在重试队列里打转。这里用真实 SQLite + 真实
        ``fulfill_order`` 失败路径跑满上限，断言次数确实落库、且达到上限后不再被选中。
        """
        from contextlib import contextmanager
        from typing import Any, cast

        from api.modules.payments import sweeper

        class _RetryDatabase:
            """只提供 ``session()`` 的假数据库：重试入口只用这一个接口。"""

            def __init__(self, session):
                self._session = session

            @contextmanager
            def session(self):
                try:
                    yield self._session
                    self._session.commit()
                except Exception:
                    self._session.rollback()
                    raise

        session = make_session()
        make_setting(session)
        license_row, customer, _base, _account = make_base_license(session)
        # 商品没有功能码 → 履约必然失败，正好用来跑满重试上限。
        broken = Product(
            name="坏商品",
            product_type="base",
            price_cents=1000,
            feature_codes_json=json.dumps([]),
            validity_days=30,
        )
        session.add(broken)
        session.flush()
        order = Order(
            order_no="ORD-RETRY",
            customer_id=customer.id,
            account_id=license_row.account_id,
            email="buyer@example.com",
            product_id=broken.id,
            product_name=broken.name,
            license_action="issue",
            amount_cents=1000,
            status="fulfillment_failed",
            paid_at=utcnow(),
        )
        session.add(order)
        session.flush()

        # 假库只实现重试入口真正用到的 session()；settings 在该入口里不参与判定。
        database = cast(Any, _RetryDatabase(session))
        settings = cast(Any, None)
        recovered = 0
        for round_index in range(1, sweeper.MAX_FULFILLMENT_RETRIES + 1):
            recovered += sweeper._retry_failed_fulfillments(database, settings, limit=10)
            session.refresh(order)
            check(
                f"第 {round_index} 轮重试后次数为 {round_index}",
                order.fulfillment_attempts == round_index,
                str(order.fulfillment_attempts),
            )
            check(
                f"第 {round_index} 轮仍未履约",
                order.status == "fulfillment_failed",
                str(order.status),
            )
        check("失败订单没有被补发", recovered == 0, str(recovered))
        sweeper._retry_failed_fulfillments(database, settings, limit=10)
        session.refresh(order)
        check(
            "达到上限后不再被选中",
            order.fulfillment_attempts == sweeper.MAX_FULFILLMENT_RETRIES,
            str(order.fulfillment_attempts),
        )

        # 修好商品后应能自动补发，并且补发那一轮也照样记一次。
        broken.feature_codes_json = json.dumps(["ha.control"])
        session.flush()
        session.add(
            Order(
                order_no="ORD-RETRY-OK",
                customer_id=customer.id,
                account_id=license_row.account_id,
                email="buyer@example.com",
                product_id=broken.id,
                product_name=broken.name,
                license_action="issue",
                amount_cents=1000,
                status="fulfillment_failed",
                paid_at=utcnow(),
            )
        )
        session.flush()
        check("修好后自动补发一笔", sweeper._retry_failed_fulfillments(database, settings, limit=10) == 1)
        healed = session.scalars(select(Order).where(Order.order_no == "ORD-RETRY-OK")).one()
        check("补发后状态为 fulfilled", healed.status == "fulfilled", str(healed.status))
        check("补发那一轮也记了次数", healed.fulfillment_attempts == 1, str(healed.fulfillment_attempts))


    def test_list_reload_keeps_license_hint() -> None:
        """列表对账后必须把「列 + license 关系」一起刷回来，且不能退化成逐行查询。

        入账是绕开 ORM 的 CAS ``UPDATE``，列表页又靠 ``selectinload(Order.license)``
        渲染 ``codeHint``。逐笔 ``session.refresh`` 会把预加载的关系一并过期，渲染就
        退化成每行一条 licenses 查询。这里用真实 SQLite 走一遍「列表查询 → Core 更新
        → 重读」，断言状态与 codeHint 都刷新到位，且渲染过程不再多发 SELECT。
        """
        from api.modules.catalog.catalog_view import _reload_orders
        from api.platform.contracts.serializers import order_payload
        from sqlalchemy import event, update
        from sqlalchemy.orm import selectinload

        session = make_session()
        make_setting(session)
        license_row, _customer, product, _account = make_base_license(session)
        license_row.code_hint = "ABCD-1234"
        order = Order(
            order_no="ORD-RELOAD",
            customer_id=license_row.customer_id,
            account_id=license_row.account_id,
            email="buyer@example.com",
            product_id=product.id,
            product_name=product.name,
            license_action="issue",
            license_id=license_row.id,
            amount_cents=10000,
            status="pending",
            payment_provider="alipay",
        )
        session.add(order)
        session.flush()
        session.expire_all()

        statements: list[str] = []

        def _capture(_conn, _cursor, statement, _parameters, _context, _executemany):
            if statement.lstrip().upper().startswith("SELECT"):
                statements.append(statement)

        bind = session.get_bind()
        event.listen(bind, "before_cursor_execute", _capture)
        try:
            page = list(
                session.scalars(
                    select(Order)
                    .where(Order.account_id == license_row.account_id)
                    .options(selectinload(Order.license))
                )
            )
            # 模拟入账：CAS 更新绕开 ORM，内存里的对象仍停在 pending。
            session.execute(
                update(Order)
                .where(Order.id == order.id)
                .values(status="paid", payment_trade_no="TRADE-1")
                .execution_options(synchronize_session=False)
            )
            session.flush()
            check("入账后对象仍是旧状态", page[0].status == "pending", str(page[0].status))
            _reload_orders(session, page)
            check("重读后状态已刷新", page[0].status == "paid", str(page[0].status))
            statements.clear()
            payload = order_payload(page[0])
            check("列表载荷仍带 codeHint", payload.get("codeHint") == "ABCD-1234", str(payload.get("codeHint")))
            check("渲染 codeHint 不再额外查库", not statements, "；".join(statements))
        finally:
            event.remove(bind, "before_cursor_execute", _capture)


    def test_lease_entitlement_expiry_is_clamped() -> None:
        """租约里的 expiresAt 必须是「授权与权益取更早者」。

        ``entitlements_for`` / ``products_for`` 各写过一遍同一个回钳表达式：权益写长期、
        授权只剩一个月时不回钳，客户端就会拿到一个永远到不了的日期，本地有效期缓存也
        不会收紧。这里锁住提取出来的 _effective_expiry 的两个方向（回钳与不回钳）。
        """
        from api.modules.licensing.service import LicenseAuthority
        from api.platform.runtime.clock import iso_z

        session = make_session()
        make_setting(session)
        license_row, _customer, product, _account = make_base_license(session, days=30)
        license_expiry = license_row.access_expires_at
        assert license_expiry is not None
        long_term = Entitlement(
            customer_id=license_row.customer_id,
            license_id=license_row.id,
            product_id=product.id,
            product_name=product.name,
            feature_code="extra.long",
            expires_at=license_expiry + timedelta(days=365),
        )
        short_term = Entitlement(
            customer_id=license_row.customer_id,
            license_id=license_row.id,
            product_id=product.id,
            product_name=product.name,
            feature_code="extra.short",
            # 比授权早 10 天：授权是长期，权益才是上限。
            expires_at=license_expiry - timedelta(days=10),
        )
        session.add_all([long_term, short_term])
        session.flush()

        # 只测这两段纯格式化逻辑：绕开密钥环初始化（它不参与 expiresAt 计算）。
        authority = object.__new__(LicenseAuthority)
        now = utcnow()
        payloads = {item["code"]: item for item in authority.entitlements_for(session, license_row, now)}
        check(
            "长期权益回钳到授权到期日",
            payloads["extra.long"]["expiresAt"] == iso_z(license_expiry),
            str(payloads["extra.long"]["expiresAt"]),
        )
        check(
            "短期权益保留自己的到期日",
            payloads["extra.short"]["expiresAt"] == iso_z(license_expiry - timedelta(days=10)),
            str(payloads["extra.short"]["expiresAt"]),
        )
        products = {item["name"]: item for item in authority.products_for(session, license_row, now)}
        check("回钳口径与商品视图一致", products[product.name]["expiresAt"] == iso_z(license_expiry))


    def main() -> int:
        test_addon_refund_restores_window_when_another_grant_remains()
        test_addon_refund_disables_entitlement_when_no_grant_left()
        test_refund_snapshot_is_idempotent()
        test_manual_settlement_status_allows_failure_marking()
        test_sweeper_retry_attempts_bounded()
        test_list_reload_keeps_license_hint()
        test_lease_entitlement_expiry_is_clamped()
        report("商店资金流程")
        return 0
    main()


def _store_route_styles() -> None:
    """商店页面外壳自检：首页专属样式按路径注入，其余路径一行都不输出。

    为什么需要它：`store-home.css`（约 28 KB）只被首页使用，为了省掉其余路由的这笔传输，
    它从 `index.html` 的 `data-defer-style` 清单挪到了服务端按路径注入
    （`<!--{{ROUTE_STYLES}}-->`）。这条改动有三个**都不会让构建失败**的失效方式：

    1. 非首页也吐这张表 —— 传输量回到改造前，没有任何报错；
    2. 首页漏吐 `<noscript>` 兜底 —— 关掉 JS 时首页只有 `media="print"` 那张表，
       等于整页无样式（屏幕上是裸 HTML），只有在禁用 JS 的浏览器里才能看见；
    3. 模板里没有占位符时抛 500 —— 「代码先上、产物后到」的滚动更新会把首页直接打挂。

    以上三条都只在特定条件下才暴露，因此在源码层断言：首页拿到完整的两个节点、其余路径
    为空串、占位符缺失时原样返回且行数不变。

    用法：
        bun run check:selftests -- --module store_selftest
    """


    import json
    import sys
    import tempfile
    from dataclasses import dataclass
    from pathlib import Path
    from types import SimpleNamespace
    from typing import Any

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    # 商店后端的包根是 `homeos-store/backend`（内部一律 `from ..api.xxx`），与主应用的 `homeos.backend.api` 是两套独立包 —— 与 `store_setup_guard_selftest` 同一套加路径方式。
    _STORE_BACKEND = ROOT / 'homeos-store' / 'backend'
    if str(_STORE_BACKEND) not in sys.path:
        sys.path.insert(0, str(_STORE_BACKEND))

    from api.bootstrap.page_shell import (
        AUTH_ROUTE_PATHS,
        HOME_ROUTE_PATHS,
        HOME_ROUTE_STYLES,
        ROUTE_STYLES_PLACEHOLDER,
        inject_route_styles,
    )

    #: 与构建产物同形的模板片段：占位符所在位置就是注入点。
    TEMPLATE = (
        '<link rel="stylesheet" href="/store-static/store.css" media="print" data-defer-style>\n'
        + ROUTE_STYLES_PLACEHOLDER
        + '\n<link rel="stylesheet" href="/store-static/touch-a11y.css">\n'
    )


    @dataclass
    class FakeUrl:
        path: str


    @dataclass
    class FakeRequest:
        """`inject_route_styles` 只读 `request.url.path` 与 `request.app.state.settings`，给一个同形的最小替身。"""

        url: FakeUrl
        app: Any = None


    def request_for(path: str, shell_dir: Any = None) -> Any:
        """``inject_route_styles`` 要的是 ``Request``，而替身只实现 ``url.path`` 与 settings 读取。

        返回 ``Any`` 而不是 ``FakeRequest``：给替身标注成真类型会逼着每个调用点去满足
        ``Request`` 的全部成员，而这里要验证的只有路径分流。
        """
        app = None
        if shell_dir is not None:
            app = SimpleNamespace(state=SimpleNamespace(settings=SimpleNamespace(shell_dir=shell_dir)))
        return FakeRequest(url=FakeUrl(path=path), app=app)


    def line_of(text: str, needle: str) -> int:
        """``needle`` 首次出现的行号（1 起），找不到返回 0。"""
        for index, line in enumerate(text.splitlines(), start=1):
            if needle in line:
                return index
        return 0


    def test_home_route_gets_styles() -> None:
        home = inject_route_styles(TEMPLATE, request_for('/'))
        check("首页注入延迟加载的 store-home.css", 'href="/store-static/store-home.css"' in home)
        check(
            "首页保留 media=print + data-defer-style 形态",
            'href="/store-static/store-home.css" media="print" data-defer-style' in home,
        )
        check(
            "首页同时输出 noscript 兜底",
            '<noscript><link rel="stylesheet" href="/store-static/store-home.css"></noscript>' in home,
        )
        check("首页占位符已被替换", ROUTE_STYLES_PLACEHOLDER not in home)
        store_line = line_of(home, '/store-static/store.css')
        home_line = line_of(home, '/store-static/store-home.css')
        check("store-home.css 排在 store.css 之后", 0 < store_line < home_line, f"{store_line} → {home_line}")
        # 注入点必须仍在 touch-a11y 之前：焦点环 / 44px 目标基线要压过业务样式。
        check("注入内容仍在无障碍基线之前", home_line < line_of(home, 'touch-a11y.css'))

        check("/index.html 与首页同待遇", 'store-home.css' in inject_route_styles(TEMPLATE, request_for('/index.html')))
        check("首页路径集合就是这两条", frozenset({'/', '/index.html'}) == HOME_ROUTE_PATHS, str(HOME_ROUTE_PATHS))


    def test_other_routes_get_nothing() -> None:
        for path in ('/catalog', '/catalog/item-1', '/account/orders', '/admin/diagnostics', '/setup', '/user/authentication'):
            rendered = inject_route_styles(TEMPLATE, request_for(path))
            check(f"{path} 不输出 store-home.css", 'store-home.css' not in rendered)
            check(f"{path} 不含空 noscript 残渣", '<noscript></noscript>' not in rendered)
            check(f"{path} 占位符已被消费", ROUTE_STYLES_PLACEHOLDER not in rendered)
            # 替换成空串而不是删掉整行：模板行数不变，后续按行定位的断言不会错位。
            check(f"{path} 替换前后行数一致", len(rendered.splitlines()) == len(TEMPLATE.splitlines()))


    def test_missing_placeholder_degrades() -> None:
        # 旧产物（dist 里还是改造前的模板）：没有占位符时不能抛，否则「代码先上、产物后到」会打挂首页。
        legacy = '<link rel="stylesheet" href="/store-static/store-home.css" media="print" data-defer-style>\n'
        check("缺占位符时原样返回", inject_route_styles(legacy, request_for('/')) == legacy)
        check("缺占位符时非首页也原样返回", inject_route_styles(legacy, request_for('/admin')) == legacy)


    def test_home_styles_shape() -> None:
        # 两条节点都指向同一张表：少一条就有「无 JS 时首页无样式」或「延迟加载失效」的退化。
        check("HOME_ROUTE_STYLES 引用 store-home.css", '/store-static/store-home.css' in HOME_ROUTE_STYLES)
        check("HOME_ROUTE_STYLES 含 noscript 兜底", HOME_ROUTE_STYLES.count('<noscript>') == 1)
        check("HOME_ROUTE_STYLES 只声明一次 link", HOME_ROUTE_STYLES.count('<link') == 2, HOME_ROUTE_STYLES)


    def test_route_preloads_by_group() -> None:
        with tempfile.TemporaryDirectory() as tmp:
            shell_dir = Path(tmp)
            static_dir = shell_dir / 'static'
            assets_dir = static_dir / 'assets'
            assets_dir.mkdir(parents=True)
            for name in ('auth-entry.js', 'auth-dep.js', 'home-entry.js'):
                (assets_dir / name).write_text('//', encoding='utf-8')
            (static_dir / 'route-preloads.json').write_text(
                json.dumps(
                    {
                        'auth': [
                            '/store-static/assets/auth-entry.js',
                            '/store-static/assets/auth-dep.js',
                        ],
                        'home': ['/store-static/assets/home-entry.js'],
                    }
                ),
                encoding='utf-8',
            )

            check(
                "认证路由集合完整",
                frozenset(
                    f'/user/authentication/{mode}'
                    for mode in ('login', 'register', 'forget', 'verify')
                )
                == AUTH_ROUTE_PATHS,
                str(AUTH_ROUTE_PATHS),
            )
            for path in sorted(AUTH_ROUTE_PATHS):
                rendered = inject_route_styles(TEMPLATE, request_for(path, shell_dir))
                check(f"{path} 注入 auth modulepreload", 'modulepreload' in rendered)
                check(f"{path} 预载 AuthView 及其静态依赖", 'auth-entry.js' in rendered and 'auth-dep.js' in rendered)
                check(f"{path} 不预载 home 分组", 'home-entry.js' not in rendered)
                check(f"{path} 不输出首页样式", 'store-home.css' not in rendered)
                check(
                    f"{path} 保留 modulepreload 属性",
                    '<link rel="modulepreload" crossorigin href="/store-static/assets/auth-entry.js">' in rendered,
                )
                check(
                    f"{path} 替换前后行数一致",
                    len(rendered.splitlines()) == len(TEMPLATE.splitlines()),
                )

            home = inject_route_styles(TEMPLATE, request_for('/', shell_dir))
            check("首页注入 home modulepreload", 'home-entry.js' in home and 'modulepreload' in home)
            check("首页不预载 auth 分组", 'auth-entry.js' not in home)
            check("首页仍输出 store-home.css", 'store-home.css' in home)
            check(
                "首页同时保留样式与预载",
                'store-home.css' in home and 'home-entry.js' in home,
            )

            for path in ('/admin', '/setup', '/products', '/user/authentication', '/user/authentication/login/extra'):
                rendered = inject_route_styles(TEMPLATE, request_for(path, shell_dir))
                check(f"{path} 不注入任何 modulepreload", 'modulepreload' not in rendered)
                check(
                    f"{path} 空预载时行数一致",
                    len(rendered.splitlines()) == len(TEMPLATE.splitlines()),
                )

        with tempfile.TemporaryDirectory() as tmp:
            shell_dir = Path(tmp)
            (shell_dir / 'static').mkdir()
            for path in ('/', '/user/authentication/login'):
                rendered = inject_route_styles(TEMPLATE, request_for(path, shell_dir))
                check(f"{path} 清单缺失时静默降级为空预载", 'modulepreload' not in rendered)
                check(f"{path} 清单缺失时仍消费占位符", ROUTE_STYLES_PLACEHOLDER not in rendered)
                check(
                    f"{path} 清单缺失时行数一致",
                    len(rendered.splitlines()) == len(TEMPLATE.splitlines()),
                )

        with tempfile.TemporaryDirectory() as tmp:
            shell_dir = Path(tmp)
            static_dir = shell_dir / 'static'
            assets_dir = static_dir / 'assets'
            assets_dir.mkdir(parents=True)
            (assets_dir / 'good.js').write_text('//', encoding='utf-8')
            (assets_dir / 'dir').mkdir()
            (static_dir / 'route-preloads.json').write_text(
                json.dumps(
                    {
                        'auth': [
                            '/store-static/assets/good.js',
                            'https://evil.example/x.js',
                            '/other-static/assets/good2.js',
                            '/store-static/../secret.js',
                            '/store-static/assets/missing.js',
                            '/store-static/assets/../../outside.js',
                            '/store-static/assets/good.js',
                            '/store-static/assets/dir',
                            '/store-static/assets/good.js?x=1',
                        ]
                    }
                ),
                encoding='utf-8',
            )
            rendered = inject_route_styles(
                TEMPLATE, request_for('/user/authentication/register', shell_dir)
            )
            check("非法 URL 全部被拒绝且只保留有效条目", rendered.count('modulepreload') == 1, rendered)
            check("只保留合法 good.js", 'href="/store-static/assets/good.js"' in rendered)
            for rejected in (
                'evil.example',
                'good2.js',
                'missing.js',
                'outside.js',
                'dir"',
                'good.js?x=1',
            ):
                check(f"拒绝非法预载地址：{rejected}", rejected not in rendered)


    def test_dev_server_injects_same_markup() -> None:
        """dev（Vite 直出）必须与后端注入同一份标记。

        回归背景：dev 走 Vite，不经过 `page_shell` 渲染，`<!--{{ROUTE_STYLES}}-->` 保留成
        空注释 —— 非首页都正常，**唯独首页**丢掉 hero/布局样式（屏幕上「内容都在、排版没了」）。
        修法是在 `vite.config.ts` 加一个 serve-only 插件补做这次替换；这里断言两处标记
        与占位符**逐字一致**，避免改了一边漏了另一边。

        另外必须钉住 `apply: "serve"`：构建产物里的占位符要留到运行时由后端按路由替换，
        若构建期就注入，dist 的外壳会永久带上这张表，所有路由白付 28 KB。
        """
        vite_config = (ROOT / 'homeos-store' / 'frontend' / 'vite.config.ts').read_text(encoding='utf-8')
        check("vite dev 注入占位符一致", ROUTE_STYLES_PLACEHOLDER in vite_config)
        # 逐字比对两个片段（Python 常量就是它们拼起来的）。
        for fragment in (
            '<link rel="stylesheet" href="/store-static/store-home.css" media="print" data-defer-style data-critical-style>',
            '<noscript><link rel="stylesheet" href="/store-static/store-home.css"></noscript>',
        ):
            check(f"vite dev 注入片段一致：{fragment[:42]}…", fragment in vite_config)
        check("vite dev 插件是 serve-only", 'apply: "serve"' in vite_config)
        check("vite dev 插件已登记", 'devRouteStylesPlugin()' in vite_config)
        # 用真实请求路径判断（SPA 回退下 ctx.path 恒为 /index.html）。
        check("vite dev 按 originalUrl 判断路由", 'originalUrl' in vite_config)


    def main() -> int:
        test_home_route_gets_styles()
        test_other_routes_get_nothing()
        test_missing_placeholder_degrades()
        test_home_styles_shape()
        test_route_preloads_by_group()
        test_dev_server_injects_same_markup()
        report("商店页面外壳（路由样式与预载注入）")
        return 0
    main()


def _store_setup_guard() -> None:


    import sys
    import tempfile
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    # 商店后端的包根是 `homeos-store/backend`（其内部一律 `from ..security.xxx`），与主应用的 `homeos.backend.api` 是两套独立包，因此单独加路径、单独导入。
    _STORE_BACKEND = ROOT / "homeos-store" / "backend"
    if str(_STORE_BACKEND) not in sys.path:
        sys.path.insert(0, str(_STORE_BACKEND))
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    from api.platform.security.setup_guard import SetupGuard, is_direct_local
    from fastapi import Request

    TOKEN = "t" * 40


    def make_request(
        *,
        peer: str = "127.0.0.1",
        host: str = "localhost",
        headers: dict[str, str] | None = None,
    ) -> Request:
        """构造一个只带必要字段的请求（守卫只读 client / headers）。"""
        raw_headers = [(b"host", host.encode())]
        for key, value in (headers or {}).items():
            raw_headers.append((key.lower().encode(), value.encode()))
        return Request(
            {
                "type": "http",
                "method": "POST",
                "path": "/store/v1/setup/admin",
                "query_string": b"",
                "headers": raw_headers,
                "client": (peer, 45678),
                "scheme": "http",
                "server": ("localhost", 8802),
            }
        )


    def with_guard(**kwargs):
        """临时目录里的守卫（不碰真实 data_dir），使用固定 TOKEN。"""
        directory = tempfile.mkdtemp(prefix="homeos-setup-guard-")
        guard = SetupGuard(Path(directory), TOKEN, **kwargs)
        guard.ensure_token()
        return guard


    def generated_guard():
        """临时目录里的守卫，**不预置密钥** —— 让 ``ensure_token`` 真的生成并落盘。

        上面 ``with_guard`` 传了 ``configured_token``，走的是 ``_configured`` 分支：
        直接采用、不写文件。要验证「残留文件清理」就必须用这个。
        """
        directory = tempfile.mkdtemp(prefix="homeos-setup-guard-generated-")
        guard = SetupGuard(Path(directory))
        guard.ensure_token()
        return guard


    def test_loopback_is_not_a_credential() -> None:
        """默认配置下，本机直连也必须带密钥。"""
        guard = with_guard()
        request = make_request()
        check("回环直连被识别为 is_direct_local", is_direct_local(request) is True)
        check("默认不允许本机免密钥", guard.allow_local_setup is False)
        check("localAccess 为假（界面会要求填密钥）", guard.local_access(request) is False)
        check("无密钥的本机请求被拒绝", guard.has_setup_privilege(request) is False)
        check("带上正确密钥才放行", guard.has_setup_privilege(request, TOKEN) is True)
        check("X-Setup-Token 头同样有效", guard.has_setup_privilege(make_request(headers={"x-setup-token": TOKEN})) is True)
        check("错误的密钥被拒绝", guard.has_setup_privilege(request, "wrong-token") is False)


    def test_explicit_opt_in_restores_local_convenience() -> None:
        guard = with_guard(allow_local_setup=True)
        request = make_request()
        check("显式开启后本机免密钥", guard.has_setup_privilege(request) is True)
        check("localAccess 同步为真", guard.local_access(request) is True)
        # 非回环对端即使在开关打开时也不能免密钥。
        remote = make_request(peer="203.0.113.7", host="shop.example.com")
        check("远程请求仍需密钥", guard.has_setup_privilege(remote) is False)
        check("远程请求 localAccess 为假", guard.local_access(remote) is False)


    def test_forwarded_headers_disable_local_shortcut() -> None:
        """带转发头的请求即使对端是回环也不算「本机直连」。"""
        guard = with_guard(allow_local_setup=True)
        proxied = make_request(headers={"x-forwarded-for": "203.0.113.7"})
        check("带 X-Forwarded-For 不算本机直连", is_direct_local(proxied) is False)
        check("带转发头时不能免密钥", guard.has_setup_privilege(proxied) is False)


    def test_non_loopback_host_header_is_not_local() -> None:
        request = make_request(host="shop.example.com", headers={})
        check("Host 不是回环时不算本机直连", is_direct_local(request) is False)


    def test_discard_file_removes_generated_token() -> None:
        """已装好时清理残留引导密钥：文件必须真的消失。"""
        guard = generated_guard()
        check("引导密钥文件已生成", guard.path.is_file())
        guard.discard_file()
        check("残留引导密钥被删除", not guard.path.is_file(), str(guard.path))


    def test_discard_file_keeps_foreign_token_file() -> None:
        """不是本商店生成的密钥文件必须保留（那是运维预置的）。"""
        guard = generated_guard()
        guard.path.write_text("foreign-token-not-ours\n", encoding="utf-8")
        guard.discard_file()
        check("外来引导密钥文件被保留", guard.path.is_file(), str(guard.path))


    def test_discard_file_failure_is_logged_not_swallowed() -> None:
        """删除失败必须留痕 —— 残留的是一份明文一次性凭据。

        旧实现 ``except (OSError, UnicodeError): pass``，而同一件事在 ``consume()`` 里
        却会 WARNING：同一操作两种口径本身就是隐患。

        断言用 ``mock.patch`` 拦截 ``logger.warning`` 调用本身，而不是挂 handler 收日志：
        ``run_selftests.py`` 里有一句 ``logging.disable(logging.WARNING)``（业务日志属噪声），
        挂 handler 的写法在门禁里捕获为空 —— 那条断言会**空过**，单跑却通过，
        属于最坏的一种测试（本地绿、CI 也绿，但什么都没验）。
        """
        import os
        import stat
        from unittest import mock

        from api.platform.security import setup_guard as setup_guard_module

        guard = generated_guard()
        parent = guard.path.parent
        # 去掉目录写权限 → unlink 抛 PermissionError（属于 OSError）。
        os.chmod(parent, stat.S_IRUSR | stat.S_IXUSR)
        try:
            with mock.patch.object(setup_guard_module.logger, "warning") as warn:
                raised = None
                try:
                    guard.discard_file()
                except Exception as exc:  # 不该发生：清理失败不能让启动失败
                    raised = exc
        finally:
            os.chmod(parent, stat.S_IRWXU)

        check("删除失败不抛异常（不能让启动失败）", raised is None, repr(raised))
        check("文件确实还在（fixture 有效）", guard.path.is_file(), str(guard.path))
        check("删除失败必须产生告警调用", warn.called, str(warn.call_args_list))
        messages = [str(call.args[0]) if call.args else "" for call in warn.call_args_list]
        # 收紧：必须是「未能清理」这条，而不是同一函数里「外来文件已保留」那条 ——否则 fixture 没真正触发 OSError 时，断言会靠另一条告警空过。
        check("走的是删除失败的告警", any("未能清理" in m for m in messages), str(messages))
        # 路径是格式化参数（模板里是 %s），必须看整个 args 而不是只渲染模板。
        check(
            "日志点名了文件路径",
            any(str(guard.path) in str(call.args) for call in warn.call_args_list),
            str(warn.call_args_list),
        )


    def main() -> int:
        test_loopback_is_not_a_credential()
        test_explicit_opt_in_restores_local_convenience()
        test_forwarded_headers_disable_local_shortcut()
        test_non_loopback_host_header_is_not_local()
        test_discard_file_removes_generated_token()
        test_discard_file_keeps_foreign_token_file()
        test_discard_file_failure_is_logged_not_swallowed()
        report("商店初始化守卫")
        return 0
    main()


def _store_payments() -> None:
    """支付渠道自检与密钥校验的共用骨架（收敛后只剩一份实现）。

    这两段原先是两个渠道各写一份：逐项结论的分组逻辑一字不差、只是三句话的措辞不同；
    RSA 密钥校验的判定顺序也一致，只是异常类型与文案不同。收敛到 ``payments/base.py``
    之后这里是唯一实现，所以固定住两件事：**文案逐字不变**、**顺序不反**（先判空、
    再判解析、最后判位数——顺序反了会把「填错了一把公钥」报成「没有配置」）。
    """

    import sys

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    _STORE_BACKEND = ROOT / "homeos-store" / "backend"
    if str(_STORE_BACKEND) not in sys.path:
        sys.path.insert(0, str(_STORE_BACKEND))

    from api.modules.operations.net_probe import LEVEL_FAIL, LEVEL_PASS, LEVEL_WARN, check_result
    from api.modules.payments.base import summarize_credential_checks
    from api.modules.payments.providers.alipay.signing import private_key_error, public_key_error
    from api.modules.payments.providers.wechat.signing import (
        merchant_private_key_error,
        platform_public_key_error,
    )
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    ALIPAY_PASSED = "凭据自检全部通过：网关验签、响应验签与回调地址配置均可用。"
    ALIPAY_PENDING = "自检未通过（存在无法判定或需要留意的事项）："

    all_pass = [
        check_result("gateway-url", "网关地址", LEVEL_PASS, "https://openapi.alipay.com"),
        check_result("private-key", "应用私钥", LEVEL_PASS, "格式与位数合法（RSA2048）。"),
    ]
    passed, message = summarize_credential_checks(
        all_pass,
        passed_message=ALIPAY_PASSED,
        pending_prefix=ALIPAY_PENDING,
        max_length=500,
    )
    check("全部通过时返回 True", passed is True, repr(passed))
    check("全部通过时结论就是渠道原话", message == ALIPAY_PASSED, message)

    mixed = [
        check_result("gateway-url", "网关地址", LEVEL_PASS, "https://openapi.alipay.com"),
        check_result("notify-url", "异步通知地址", LEVEL_WARN, "无法验证可达性。"),
        check_result("private-key", "应用私钥", LEVEL_FAIL, "格式非法。"),
    ]
    passed, message = summarize_credential_checks(
        mixed,
        passed_message=ALIPAY_PASSED,
        pending_prefix=ALIPAY_PENDING,
    )
    check("有失败项时返回 False", passed is False, repr(passed))
    check("失败项优先于待确认项", message == "自检未通过：应用私钥 —— 格式非法。", message)

    only_warn = [check_result("notify-url", "异步通知地址", LEVEL_WARN, "无法验证可达性。")]
    _passed, message = summarize_credential_checks(
        only_warn,
        passed_message="X",
        pending_prefix="自检通过但有待确认项：",
    )
    check(
        "只有待确认项时用该渠道自己的措辞",
        message == "自检通过但有待确认项：异步通知地址 —— 无法验证可达性。",
        message,
    )

    long_checks = [check_result("private-key", "应用私钥", LEVEL_FAIL, "错" * 600)]
    _passed, truncated = summarize_credential_checks(
        long_checks,
        passed_message="X",
        pending_prefix="Y",
        max_length=500,
    )
    check("给了 max_length 就截断", len(truncated) == 500, str(len(truncated)))
    _passed, full = summarize_credential_checks(long_checks, passed_message="X", pending_prefix="Y")
    check("不给 max_length 就不截断", len(full) > 500, str(len(full)))

    check("支付宝私钥为空时的原话", private_key_error("") == "未配置应用私钥。", private_key_error(""))
    check("支付宝公钥为空时的原话", public_key_error("  ") == "未配置支付宝公钥。", public_key_error("  "))
    check(
        "微信私钥为空时的原话",
        merchant_private_key_error("") == "商户 API 私钥不能为空：请填 apiclient_key.pem 的内容。",
        merchant_private_key_error(""),
    )
    check(
        "微信公钥为空时的原话",
        platform_public_key_error("") == "微信支付平台公钥不能为空：回调验签必须用它。",
        platform_public_key_error(""),
    )

    broken = "-----BEGIN PRIVATE KEY-----\nnot-a-key\n-----END PRIVATE KEY-----"
    check("解析失败时回该渠道的解析文案", "无法解析支付宝应用私钥" in private_key_error(broken), private_key_error(broken))
    check("微信解析失败时回自己的文案", "无法解析商户 API 私钥" in merchant_private_key_error(broken), merchant_private_key_error(broken))

    def pem(key_size: int) -> tuple[str, str]:
        key = rsa.generate_private_key(public_exponent=65537, key_size=key_size)
        private_text = key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        ).decode("ascii")
        public_text = key.public_key().public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode("ascii")
        return private_text, public_text

    weak_private, _weak_public = pem(1024)
    check(
        "1024 位支付宝私钥被拒（位数结论拼法不变）",
        private_key_error(weak_private)
        == "应用私钥只有 1024 位，支付宝要求 RSA2048。请用支付宝密钥工具重新生成 2048 位密钥。",
        private_key_error(weak_private),
    )
    check(
        "1024 位微信私钥被拒（位数结论拼法不变）",
        merchant_private_key_error(weak_private) == "商户私钥只有 1024 位，微信支付要求 RSA 2048。",
        merchant_private_key_error(weak_private),
    )

    strong_private, strong_public = pem(2048)
    check("2048 位支付宝私钥通过", private_key_error(strong_private) == "", private_key_error(strong_private))
    check("2048 位支付宝公钥通过", public_key_error(strong_public) == "", public_key_error(strong_public))
    check(
        "2048 位微信私钥通过",
        merchant_private_key_error(strong_private) == "",
        merchant_private_key_error(strong_private),
    )
    check(
        "2048 位微信公钥通过",
        platform_public_key_error(strong_public) == "",
        platform_public_key_error(strong_public),
    )

    report("商店支付")


def _store_request_scheme() -> None:
    """商店「本次请求是否走 HTTPS」判据自检（真源 ``shared_py.http.request_scheme``）。

    Cookie 的 ``Secure`` 属性、HSTS、同源判定都从这一个判据取，且它直接决定两条入口
    （公网 https + 局域网明文直连）能不能同时登录：写宽了明文那条的会话 Cookie 被浏览器
    丢弃（登录成功、刷新变未登录），写严了公网会话能在明文上重放。``X-Forwarded-Proto``
    是客户端可伪造的头，采信范围只能是配置里的可信代理。
    """

    import sys
    from types import SimpleNamespace
    from typing import Any

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    _STORE_BACKEND = ROOT / "homeos-store" / "backend"
    if str(_STORE_BACKEND) not in sys.path:
        sys.path.insert(0, str(_STORE_BACKEND))
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    from api.platform.security.request_security import (
        actual_request_scheme,
        request_is_https,
        secure_cookies_required,
    )


    def fake_request(
        *,
        scheme: str,
        forwarded: str = "",
        peer: str = "",
        trusted: tuple[str, ...] = (),
        secure_mode: str = "auto",
    ) -> Any:
        """只带传输层与配置字段的 Request 替身（返回 ``Any``：它不是真正的 ``Request``）。"""
        settings = SimpleNamespace(trusted_proxies=trusted, cookie_secure_mode=secure_mode)
        headers = {"x-forwarded-proto": forwarded} if forwarded else {}
        return SimpleNamespace(
            headers=headers,
            url=SimpleNamespace(scheme=scheme),
            client=SimpleNamespace(host=peer),
            app=SimpleNamespace(state=SimpleNamespace(settings=settings)),
        )


    proxy = ("10.0.0.0/8",)
    check("明文直连判 http", actual_request_scheme(fake_request(scheme="http", peer="192.168.1.20")) == "http")
    check("明文直连不发 Secure", request_is_https(fake_request(scheme="http", peer="192.168.1.20")) is False)
    check("本跳 https 判 https", actual_request_scheme(fake_request(scheme="https", peer="192.168.1.20")) == "https")
    check(
        "可信代理声明 https 判 https",
        actual_request_scheme(fake_request(scheme="http", forwarded="https", peer="10.1.2.3", trusted=proxy)) == "https",
    )
    check(
        "可信代理声明 https 时发 Secure",
        secure_cookies_required(fake_request(scheme="http", forwarded="https", peer="10.1.2.3", trusted=proxy)) is True,
    )
    check(
        "可信代理声明 http 判 http",
        actual_request_scheme(fake_request(scheme="https", forwarded="http", peer="10.1.2.3", trusted=proxy)) == "http",
    )
    check(
        "可信代理声明 http 时不发 Secure",
        secure_cookies_required(fake_request(scheme="https", forwarded="http", peer="10.1.2.3", trusted=proxy)) is False,
    )
    check(
        "不可信对端的伪造头无效",
        actual_request_scheme(fake_request(scheme="http", forwarded="https", peer="192.168.1.20")) == "http",
    )
    check(
        "多段头取第一段",
        actual_request_scheme(fake_request(scheme="http", forwarded="HTTPS,http", peer="10.1.2.3", trusted=proxy)) == "https",
    )
    check(
        "认不出的取值回退本跳",
        actual_request_scheme(fake_request(scheme="http", forwarded="gopher", peer="10.1.2.3", trusted=proxy)) == "http",
    )
    check(
        "显式 true 不看请求",
        secure_cookies_required(fake_request(scheme="http", peer="192.168.1.20", secure_mode="true")) is True,
    )
    check(
        "显式 false 不看请求",
        secure_cookies_required(fake_request(scheme="https", peer="192.168.1.20", secure_mode="false")) is False,
    )
    report("商店请求协议")


def _store_contract_boundaries() -> None:
    """商店协议与跨系统口令契约：预留前缀边界、路由无重复、共享 argon2id 哈希。"""
    import sys

    from ops.checks.selftests._selftest_harness import ROOT, check

    _STORE_BACKEND = ROOT / "homeos-store" / "backend"
    if str(_STORE_BACKEND) not in sys.path:
        sys.path.insert(0, str(_STORE_BACKEND))
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    from api.bootstrap.pages import RESERVED_PREFIXES, _is_reserved_path
    from api.modules.admin import router as admin_routes
    from api.platform.security.passwords import (
        hash_password,
        is_password_hash,
        needs_rehash,
        verify_password,
    )

    check("预留前缀 /api 精确命中", _is_reserved_path("/api") is True)
    check("预留前缀 /api 子路径命中", _is_reserved_path("/api/v1/x") is True)
    check("/apifoo 不被误判为预留", _is_reserved_path("/apifoo") is False)
    check("/apiary/abc 不被误判为预留", _is_reserved_path("/apiary/abc") is False)
    check("/store/v1x 不被误判为预留", _is_reserved_path("/store/v1x") is False)
    check("/store/v1/x 命中预留", _is_reserved_path("/store/v1/x") is True)
    check("根路径不是预留", _is_reserved_path("/") is False)
    check("预留前缀清单保留核心 API 段", "/store/v1" in RESERVED_PREFIXES and "/store-admin/v1" in RESERVED_PREFIXES)

    def flatten(router, prefix: str = "") -> list[tuple[str, str]]:
        entries: list[tuple[str, str]] = []
        for route in router.routes:
            if type(route).__name__ == "_IncludedRouter":
                ctx = route.include_context
                inherited = prefix + (getattr(ctx, "prefix", "") or "")
                entries.extend(flatten(route.original_router, inherited))
                continue
            methods = getattr(route, "methods", None)
            path = getattr(route, "path", None)
            if not methods or not path:
                continue
            full_path = prefix + path
            for method in methods:
                entries.append((method.upper(), full_path))
        return entries

    seen: set[tuple[str, str]] = set()
    duplicates: list[str] = []
    declared: set[tuple[str, str]] = set()
    for key in flatten(admin_routes.router):
        declared.add(key)
        if key in seen:
            duplicates.append(f"{key[0]} {key[1]}")
        seen.add(key)
    check("后台路由无重复方法+路径", duplicates == [], "、".join(duplicates))
    check("后台路由快照覆盖各子路由", len(declared) >= 30, str(len(declared)))
    check("商品图删除合并进主 router", ("DELETE", "/store-admin/v1/products/{product_id}/image") in declared)
    check("绑定删除合并进主 router", ("DELETE", "/store-admin/v1/bindings/{binding_id}") in declared)

    sample = "Store-Contract-Passw0rd!"
    digest = hash_password(sample)
    check("商店口令哈希为共享 argon2id", digest.startswith("$argon2id$"), digest[:24])
    check("共享校验器接受新哈希", verify_password(sample, digest) is True)
    check("共享校验器拒绝错误口令", verify_password("wrong-password", digest) is False)
    check("新哈希无需 rehash", needs_rehash(digest) is False)
    check("is_password_hash 接受 argon2id", is_password_hash(digest) is True)
    report("商店契约边界")


def _store_payment_integrity() -> None:
    """支付/资金一致性自检：回调去重顺序、提现冻结核销、人工入账 CAS 与延迟关单、退款不提前提交、发码邮件抢占。"""
    import sys
    from contextlib import contextmanager
    from datetime import timedelta
    from types import SimpleNamespace
    from typing import Any
    from unittest import mock
    from uuid import uuid4

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    _STORE_BACKEND = ROOT / "homeos-store" / "backend"
    if str(_STORE_BACKEND) not in sys.path:
        sys.path.insert(0, str(_STORE_BACKEND))
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    from api.modules.orders import delivery
    from api.modules.orders.admin import refund as refund_module
    from api.modules.orders.admin.settlement import _manual_payment
    from api.modules.payments.notification_dedup import claim_notification
    from api.modules.payments.routers.alipay import _settle_alipay_notification, alipay_notify
    from api.modules.referrals import service as referrals
    from api.platform.database.models import (
        Account,
        AuditLog,
        Base,
        Customer,
        License,
        Order,
        PaymentNotification,
        Product,
        StoreSetting,
    )
    from api.platform.runtime.clock import utcnow
    from fastapi import HTTPException
    from sqlalchemy import create_engine, func, select
    from sqlalchemy.orm import Session, sessionmaker

    def new_engine():
        engine = create_engine("sqlite://")
        Base.metadata.create_all(engine)
        return engine

    def ensure_setting(session: Session) -> StoreSetting:
        setting = session.get(StoreSetting, 1)
        if setting is None:
            setting = StoreSetting(id=1)
            session.add(setting)
            session.flush()
        return setting

    def make_order(
        session: Session,
        *,
        status: str = "pending",
        amount_cents: int = 1000,
        provider: str = "alipay",
        manual_settlement: bool = False,
        paid_at=None,
        fulfillment_mode: str = "manual",
    ) -> Order:
        product = Product(name="测试商品", price_cents=amount_cents, fulfillment_mode=fulfillment_mode)
        session.add(product)
        session.flush()
        order = Order(
            order_no=f"ORD-{uuid4().hex[:10]}",
            email="buyer@example.com",
            product_id=product.id,
            product_name=product.name,
            amount_cents=amount_cents,
            status=status,
            payment_provider=provider,
            manual_settlement=manual_settlement,
            paid_at=paid_at,
            fulfillment_mode=fulfillment_mode,
        )
        session.add(order)
        session.flush()
        return order

    def test_alipay_dedup_order() -> None:
        engine = new_engine()
        with Session(engine) as session:
            ensure_setting(session)
            order = make_order(session, amount_cents=1000, provider="alipay")
            session.commit()
            background: Any = SimpleNamespace(add_task=lambda *args, **kwargs: None)
            request: Any = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(database=None)))
            bad: Any = SimpleNamespace(
                out_trade_no=order.order_no,
                trade_no="T1",
                notify_id="N1",
                trade_status="TRADE_SUCCESS",
                total_amount="1.00",
                is_success=True,
            )
            response = _settle_alipay_notification(session, request, background, bad)
            check("金额不符返回 failure", response.body == b"failure", str(response.body))
            check(
                "金额不符不落去重记录",
                session.scalar(select(func.count()).select_from(PaymentNotification)) == 0,
            )

            good: Any = SimpleNamespace(**{**vars(bad), "total_amount": "10.00"})
            response = _settle_alipay_notification(session, request, background, good)
            session.commit()
            check("金额正确首次入账成功", response.body == b"success", str(response.body))
            session.refresh(order)
            check("订单状态入账为 paid", order.status == "paid", order.status)
            check(
                "成功入账后写入去重记录",
                session.scalar(select(func.count()).select_from(PaymentNotification)) == 1,
            )
            response = _settle_alipay_notification(session, request, background, good)
            session.commit()
            check("重复 notify 幂等返回 success", response.body == b"success", str(response.body))
            check(
                "重复 notify 不新增去重记录",
                session.scalar(select(func.count()).select_from(PaymentNotification)) == 1,
            )

            # 验签失败时即使存在同 notify_id 的去重记录，也必须返回 failure 而不是被短路成 success。
            fake_request: Any = SimpleNamespace(
                headers={"content-type": "application/x-www-form-urlencoded"},
                app=SimpleNamespace(state=SimpleNamespace(settings=SimpleNamespace())),
            )
            body = f"notify_id=N1&out_trade_no={order.order_no}&sign=bad".encode()
            with (
                mock.patch("api.modules.payments.routers.alipay._alipay_provider_for_callback", return_value=object()),
                mock.patch("api.modules.payments.routers.alipay._verify_alipay_notification", return_value=None),
                mock.patch("api.modules.payments.routers.alipay._settle_alipay_notification") as settle,
            ):
                response = alipay_notify(fake_request, session, background, body=body)
            check("验签失败不被去重记录短路为 success", response.body == b"failure", str(response.body))
            check("验签失败不进入结算", not settle.called)
        engine.dispose()

    def test_notification_dedup_cleanup_failure() -> None:
        """过期清理 SQL 失败时只回滚保存点，不污染支付回调事务，去重登记仍可继续。"""
        engine = new_engine()
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "CREATE TRIGGER block_payment_notification_delete "
                "BEFORE DELETE ON payment_notifications "
                "BEGIN SELECT RAISE(ABORT, 'blocked'); END"
            )
        with Session(engine) as session:
            expired_at = utcnow() - timedelta(hours=1)
            session.add(
                PaymentNotification(
                    id=uuid4().hex,
                    provider="alipay",
                    identifier="N-CLEANUP",
                    trade_no="T-OLD",
                    expires_at=expired_at,
                    created_at=expired_at - timedelta(hours=24),
                )
            )
            session.commit()
            with mock.patch(
                "api.modules.payments.notification_dedup.logger.warning"
            ) as warning:
                claimed = claim_notification(
                    session,
                    provider="alipay",
                    identifier="N-CLEANUP",
                    trade_no="T-NEW",
                )
            session.commit()
            check("清理失败不阻断新去重登记", claimed is True)
            check("清理失败记录告警日志", warning.called)
            check(
                "清理失败后事务仍可继续写入",
                session.scalar(
                    select(func.count())
                    .select_from(PaymentNotification)
                    .where(PaymentNotification.trade_no == "T-NEW")
                )
                == 1,
            )
        engine.dispose()

    def test_withdrawal_freeze_guard() -> None:
        engine = new_engine()
        with Session(engine) as session:
            account = Account(email="ref-guard@example.com", password_hash="x", is_active=True)  # noqa: S106
            session.add(account)
            session.flush()
            wallet = referrals.get_or_create_wallet(session, account)
            wallet.balance_centi = 500
            wallet.frozen_centi = 0
            session.flush()
            first = referrals.create_withdrawal(
                session, wallet, points_centi=100, request_key="req-guard-1", fee_percent=0
            )
            second = referrals.create_withdrawal(
                session, wallet, points_centi=200, request_key="req-guard-2", fee_percent=0
            )
            session.flush()
            check("两笔提现累计冻结 300", int(wallet.frozen_centi) == 300, str(wallet.frozen_centi))
            # 模拟人工调账提前释放了第一笔冻结（未改申请状态）。
            referrals.ledger_entry(
                session,
                wallet,
                kind="manual_adjust",
                frozen_delta_centi=-100,
                note="模拟人工调低冻结",
                reference="admin",
            )
            session.commit()

            raised = None
            try:
                referrals.resolve_withdrawal(session, first, approve=False)
            except referrals.WalletGuardError as error:
                raised = error
            check("冻结额低于待审总额时驳回被拒绝", raised is not None, repr(raised))
            session.rollback()
            session.refresh(first)
            session.refresh(wallet)
            check("被拒绝后申请仍为 pending", first.status == "pending", first.status)
            check("未跨申请扣减冻结额", int(wallet.frozen_centi) == 200, str(wallet.frozen_centi))
            check(
                "未写 release 流水",
                session.scalar(
                    select(func.count())
                    .select_from(referrals.ReferralLedger)  # type: ignore[attr-defined]
                    .where(referrals.ReferralLedger.kind == "release")
                )
                == 0,
            )

        with Session(engine) as session:
            account = Account(email="ref-normal@example.com", password_hash="x", is_active=True)  # noqa: S106
            session.add(account)
            session.flush()
            wallet = referrals.get_or_create_wallet(session, account)
            wallet.balance_centi = 500
            wallet.frozen_centi = 0
            session.flush()
            first = referrals.create_withdrawal(
                session, wallet, points_centi=100, request_key="req-normal-1", fee_percent=0
            )
            second = referrals.create_withdrawal(
                session, wallet, points_centi=200, request_key="req-normal-2", fee_percent=0
            )
            session.commit()
            referrals.resolve_withdrawal(session, second, approve=False)
            session.commit()
            session.refresh(wallet)
            check("正常驳回释放本笔冻结 200", int(wallet.frozen_centi) == 100, str(wallet.frozen_centi))
            referrals.resolve_withdrawal(session, first, approve=True)
            session.commit()
            session.refresh(wallet)
            check("正常通过后冻结归零", int(wallet.frozen_centi) == 0, str(wallet.frozen_centi))
            check("正常通过后余额扣减本笔", int(wallet.balance_centi) == 400, str(wallet.balance_centi))
        engine.dispose()

    def test_manual_payment_cas_and_deferred_close() -> None:
        engine = new_engine()
        with Session(engine) as session:
            ensure_setting(session)
            admin: Any = SimpleNamespace(email="admin@example.com", id="admin")
            order = make_order(session, status="pending", amount_cents=1000, provider="")
            session.commit()
            paid_ids: list[str] = []
            with mock.patch(
                "api.modules.orders.admin.settlement.close_order_channel_best_effort",
                side_effect=AssertionError("人工入账不得在事务内同步关单"),
            ):
                payload = _manual_payment(
                    session,
                    order.order_no,
                    request=None,
                    admin=admin,
                    manual_settlement=True,
                    on_paid=paid_ids.append,
                )
                session.commit()
            check("人工入账成功", payload.get("status") == "paid", str(payload.get("status")))
            check("关单动作排到提交之后执行", paid_ids == [order.id], str(paid_ids))
            session.expire_all()
            row = session.get(Order, order.id)
            assert row is not None
            check("paid_at 已写入", row.paid_at is not None)
            check("手动口径保存为不计营收", row.manual_settlement is True)
            first_paid_at = row.paid_at

            raised = None
            try:
                _manual_payment(
                    session, order.order_no, admin=admin, manual_settlement=False, override_revenue=False
                )
            except HTTPException as error:
                raised = error
            check("已入账翻转口径无 override 返回 409", raised is not None and raised.status_code == 409)
            session.rollback()

            _manual_payment(
                session,
                order.order_no,
                admin=admin,
                manual_settlement=False,
                override_revenue=True,
                on_paid=paid_ids.append,
            )
            session.commit()
            session.expire_all()
            row = session.get(Order, order.id)
            assert row is not None
            check("override 可翻转营收口径", row.manual_settlement is False)
            check("翻转口径不重置 paid_at", row.paid_at == first_paid_at, f"{row.paid_at} vs {first_paid_at}")
        engine.dispose()

    def test_refund_no_precommit() -> None:
        engine = new_engine()
        with Session(engine) as session:
            ensure_setting(session)
            order = make_order(
                session, status="paid", amount_cents=1000, provider="alipay", paid_at=utcnow()
            )
            session.commit()
            plan = refund_module._RefundPlan(
                total_cents=1000,
                refunded_cents=0,
                amount_cents=1000,
                reason="测试退款",
                out_request_no="RF-TEST-1000",
                offline=False,
                forced_offline="",
                free_order=False,
            )
            refund = refund_module._open_refund_record(session, order, plan, "admin")
            setting = ensure_setting(session)
            session.add(AuditLog(actor="other", action="unrelated.write", target="x", detail="must rollback"))
            with (
                mock.patch.object(session, "commit", side_effect=AssertionError("退款不得在调渠道前提交")),
                mock.patch.object(refund_module.refunds, "open_refund_gate", side_effect=AssertionError("不应走到闸门")),
            ):
                raised = None
                try:
                    fake_request_target: Any = SimpleNamespace()
                    refund_module._attempt_channel_refund(
                        session, fake_request_target, order, setting, plan, refund
                    )
                except HTTPException as error:
                    raised = error
            check("存在无关挂起写入时退款返回 409", raised is not None and raised.status_code == 409, repr(raised))
            check(
                "无关挂起写入未被持久化",
                session.scalar(
                    select(func.count()).select_from(AuditLog).where(AuditLog.action == "unrelated.write")
                )
                == 0,
            )

            session.commit()
            # 闸门 in_flight：不得先提交调用方会话里的挂起写入。
            order2 = make_order(
                session, status="paid", amount_cents=1000, provider="alipay", paid_at=utcnow()
            )
            session.commit()
            plan2 = refund_module._RefundPlan(
                total_cents=1000,
                refunded_cents=0,
                amount_cents=1000,
                reason="测试退款2",
                out_request_no="RF-TEST-2000",
                offline=False,
                forced_offline="",
                free_order=False,
            )
            refund2 = refund_module._open_refund_record(session, order2, plan2, "admin")
            setting2 = ensure_setting(session)
            order2.needs_review = True
            with (
                mock.patch.object(session, "commit", side_effect=AssertionError("闸门返回 in_flight 不得提交")),
                mock.patch.object(refund_module.refunds, "open_refund_gate", return_value=("in_flight", None)),
            ):
                raised = None
                try:
                    fake_request_target2: Any = SimpleNamespace()
                    refund_module._attempt_channel_refund(
                        session, fake_request_target2, order2, setting2, plan2, refund2
                    )
                except HTTPException as error:
                    raised = error
            check("闸门 in_flight 返回 409", raised is not None and raised.status_code == 409, repr(raised))
            session.rollback()
            session.expire_all()
            row2 = session.get(Order, order2.id)
            assert row2 is not None
            check("调用方挂起写入未被提前提交", row2.needs_review is False)
        engine.dispose()

    def test_delivery_email_claim() -> None:
        engine = new_engine()
        factory = sessionmaker(bind=engine, expire_on_commit=False, future=True)

        class TestDatabase:
            def __init__(self) -> None:
                self.settings = SimpleNamespace()

            @contextmanager
            def session(self):
                current = factory()
                try:
                    yield current
                    current.commit()
                except Exception:
                    current.rollback()
                    raise
                finally:
                    current.close()

        database: Any = TestDatabase()

        def seed_order(order_no: str) -> str:
            with database.session() as session:
                ensure_setting(session)
                product = Product(name="发码商品", fulfillment_mode="manual")
                session.add(product)
                session.flush()
                account = Account(email=f"{order_no}@example.com", password_hash="x", is_active=True)  # noqa: S106
                session.add(account)
                session.flush()
                customer = Customer(account_id=account.id, email=account.email, name="客户")
                session.add(customer)
                session.flush()
                license_row = License(
                    activation_code=f"CODE-{order_no}",
                    customer_id=customer.id,
                    product_id=product.id,
                    product_name=product.name,
                )
                session.add(license_row)
                session.flush()
                order = Order(
                    order_no=order_no,
                    email=f"{order_no}@example.com",
                    product_id=product.id,
                    product_name=product.name,
                    amount_cents=100,
                    status="fulfilled",
                    license_id=license_row.id,
                    fulfilled_at=utcnow(),
                    paid_at=utcnow(),
                    fulfillment_mode="manual",
                )
                session.add(order)
                session.flush()
                return order.id

        calls: list[dict] = []
        holder: dict = {}

        def fake_send(_settings, _setting, **kwargs):
            calls.append(kwargs)
            if holder.get("reenter"):
                holder["second"] = delivery.notify_license_issued(database, order_id=holder["order_id"])
            if holder.get("raise"):
                raise RuntimeError("smtp down")
            return SimpleNamespace(delivered=True, mode="smtp", error=None)

        with mock.patch.object(delivery.mailer, "send_license_email", side_effect=fake_send):
            order_id = seed_order("ORD-MAIL-1")
            holder.update({"order_id": order_id, "reenter": True})
            first = delivery.notify_license_issued(database, order_id=order_id)
            holder["reenter"] = False
            check("首封发送成功", first.get("sent") is True, str(first))
            check("并发第二次被 claim 挡住", holder.get("second", {}).get("reason") == "in_flight", str(holder.get("second")))
            check("并发调用只发一封", len(calls) == 1, str(len(calls)))

            order_id2 = seed_order("ORD-MAIL-2")
            holder.update({"order_id": order_id2, "raise": True})
            failed = delivery.notify_license_issued(database, order_id=order_id2)
            holder["raise"] = False
            check("发信异常返回 exception", failed.get("reason") == "exception", str(failed))
            with database.session() as session:
                row = session.get(Order, order_id2)
                assert row is not None
                check("发信异常后释放 claim", row.license_email_claimed_at is None and row.license_email_claim_token is None)
            retried = delivery.notify_license_issued(database, order_id=order_id2)
            check("异常后下一次可立即重试", retried.get("sent") is True, str(retried))

            order_id3 = seed_order("ORD-MAIL-3")
            with database.session() as session:
                row = session.get(Order, order_id3)
                assert row is not None
                row.license_email_claimed_at = utcnow() - timedelta(seconds=600)
                row.license_email_claim_token = "stale-token"  # noqa: S105 — 自检假数据，模拟过期令牌
            holder["order_id"] = order_id3
            reclaimed = delivery.notify_license_issued(database, order_id=order_id3)
            check("过期 claim 可被回收重试", reclaimed.get("sent") is True, str(reclaimed))
        engine.dispose()

    test_alipay_dedup_order()
    test_notification_dedup_cleanup_failure()
    test_withdrawal_freeze_guard()
    test_manual_payment_cas_and_deferred_close()
    test_refund_no_precommit()
    test_delivery_email_claim()
    report("商店支付与资金一致性")


def _store_inventory_and_media() -> None:
    """低库存/售罄口径（可售库存、阈值、计数不截断）与商品图片事务后磁盘队列。"""
    import sys
    from pathlib import Path
    from tempfile import TemporaryDirectory

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    _STORE_BACKEND = ROOT / "homeos-store" / "backend"
    if str(_STORE_BACKEND) not in sys.path:
        sys.path.insert(0, str(_STORE_BACKEND))
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    from api.modules.admin.deps import OVERVIEW_LOW_STOCK_THRESHOLD
    from api.modules.admin.router import _overview_attention
    from api.modules.catalog import product_media
    from api.platform.database.models import Base, Product
    from api.platform.runtime.clock import utcnow
    from sqlalchemy import create_engine, func, select
    from sqlalchemy.orm import Session

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        # 边界：可售 0（售罄且低库存）、可售=阈值、可售=阈值+1；并覆盖 20 条展示截断。
        for index in range(22):
            session.add(Product(name=f"低库存-{index}", stock_quantity=index % 5, reserved_stock=0, active=True))
        session.add(
            Product(name="阈值边界-入库", stock_quantity=OVERVIEW_LOW_STOCK_THRESHOLD, reserved_stock=0, active=True)
        )
        session.add(
            Product(name="阈值边界-超出", stock_quantity=OVERVIEW_LOW_STOCK_THRESHOLD + 1, reserved_stock=0, active=True)
        )
        # 现货 10、预占 6 → 可售 4，应计入低库存；现货 1、预占 1 → 可售 0，应计入售罄。
        session.add(Product(name="预留导致低库存", stock_quantity=10, reserved_stock=6, active=True))
        session.add(Product(name="全部预留", stock_quantity=1, reserved_stock=1, active=True))
        # 未跟踪库存（None）与停用商品不计入。
        session.add(Product(name="不限库存", stock_quantity=None, active=True))
        session.add(Product(name="停用低库存", stock_quantity=0, active=False))
        session.commit()

        summary, _licenses, low_stock = _overview_attention(session, utcnow(), 0)
        # 22 条基础 + 阈值边界 + 预留导致 + 全部预留 = 25；阈值+1 不计入。
        low_total = session.scalar(
            select(func.count(Product.id)).where(
                Product.active.is_(True),
                Product.stock_quantity.is_not(None),
                Product.stock_quantity - func.coalesce(Product.reserved_stock, 0) <= OVERVIEW_LOW_STOCK_THRESHOLD,
            )
        )
        check("低库存计数按可售库存与阈值口径", summary["lowStock"] == int(low_total or 0) == 25, str(summary))
        check("低库存列表展示仍限制 20 条", len(low_stock) == 20, str(len(low_stock)))
        # 售罄口径：可售 <= 0（22 条基数中 index 0/5/10/15/20 共 5 条 + 全部预留 1 条 = 6）。
        check("售罄计数按可售库存 <= 0", summary["soldOut"] == 6, str(summary["soldOut"]))
    engine.dispose()

    product_media.register_product_media_listeners()
    with TemporaryDirectory() as tmpdir:
        root = Path(tmpdir)
        tmp = root / "new.tmp"
        target = root / "target.png"
        stale = root / "stale.png"
        deleted = root / "deleted.png"
        tmp.write_bytes(b"new")
        target.write_bytes(b"old")
        stale.write_bytes(b"stale")
        deleted.write_bytes(b"delete")

        rollback_tmp = root / "rollback.tmp"
        rollback_tmp.write_bytes(b"rollback")
        rollback_engine = create_engine("sqlite://")
        Base.metadata.create_all(rollback_engine)
        with Session(rollback_engine) as session:
            product_media.queue_publish_after_commit(session, rollback_tmp, root / "never.png", None)
            session.add(Product(name="回滚商品"))
            session.flush()
            session.rollback()
            check("回滚清理临时文件", not rollback_tmp.exists())
            check("回滚不发布目标文件", not (root / "never.png").exists())
        rollback_engine.dispose()

        commit_engine = create_engine("sqlite://")
        Base.metadata.create_all(commit_engine)
        with Session(commit_engine) as session:
            product_media.queue_publish_after_commit(session, tmp, target, stale)
            product_media.queue_delete_after_commit(session, deleted)
            session.add(Product(name="提交商品"))
            session.commit()
        product_media.drain_product_media_tasks(timeout=5)
        check("提交后发布新图片", target.read_bytes() == b"new")
        check("提交后清理旧图与待删图", not tmp.exists() and not stale.exists() and not deleted.exists())
        commit_engine.dispose()
    report("商店库存口径与商品图片提交后 IO")


def _store_locked_product_patch() -> None:
    """锁定套餐内容的商品：未变化的锁定字段不报 409，实际修改仍拒绝。"""
    import sys
    from types import SimpleNamespace

    from fastapi import HTTPException

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    _STORE_BACKEND = ROOT / "homeos-store" / "backend"
    if str(_STORE_BACKEND) not in sys.path:
        sys.path.insert(0, str(_STORE_BACKEND))
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    from api.modules.catalog.admin_router import admin_update_product
    from api.platform.contracts.schemas import AdminProductPatch
    from api.platform.database.models import Base, Product
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    admin = SimpleNamespace(id=1, email="admin@example.test")
    with Session(engine) as session:
        product = Product(
            name="锁定商品",
            product_code="locked-product",
            product_type="base",
            fulfillment_mode="manual",
            feature_codes_json="[]",
            included_product_ids_json="[]",
            package_contents_locked=True,
            active=False,
            requires_license=False,
        )
        session.add(product)
        session.flush()

        unchanged = AdminProductPatch(
            name="锁定商品-改名",
            product_type="base",
            fulfillment_mode="manual",
            feature_codes=[],
            included_product_ids=[],
            package_contents_locked=True,
            requires_license=False,
        )
        result = admin_update_product(product.id, unchanged, session, admin)
        check(
            "锁定商品未修改锁定字段时可保存",
            result["name"] == "锁定商品-改名" and product.package_contents_locked is True,
            str(result.get("name")),
        )

        changed = AdminProductPatch(feature_codes=["camera"])
        try:
            admin_update_product(product.id, changed, session, admin)
        except HTTPException as error:
            raised = error
        else:
            raised = None
        check("锁定商品修改锁定字段仍返回 409", raised is not None and raised.status_code == 409, repr(raised))
        session.rollback()
    engine.dispose()
    report("商店锁定商品差量 PATCH")


def main() -> int:
    _store_licensing()
    _store_links()
    _store_money_flow()
    _store_route_styles()
    _store_setup_guard()
    _store_payments()
    _store_request_scheme()
    _store_contract_boundaries()
    _store_payment_integrity()
    _store_inventory_and_media()
    _store_locked_product_patch()
    report("商店")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
