"""支付成功后的发码邮件：领取标记、投递、结果落库。

发送必须在入账事务提交之后进行（由调用方负责），本模块自己开短会话 —— 邮件失败不能让已签发的授权回滚。
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import uuid4

from sqlalchemy import or_, select, update
from sqlalchemy.exc import SQLAlchemyError

from ..operations import incidents
from ..settings import service as site_config
from ...platform.database.database import Database
from ...platform.database.models import Account, License, Order, utcnow
from ...platform.mail import mailer
from ...platform.runtime.timeutil import format_local

logger = logging.getLogger("api.commerce.delivery")

MAX_AUTO_DELIVERY_ATTEMPTS = 3
#: 强制重发的幂等窗口（秒）：同一订单在这个窗口内只有一次强制重发能通过 CAS。
FORCE_RESEND_LOCK_SECONDS = 120
#: 「发送中」抢占标记的过期时长（秒）：进程崩溃遗留的 claim 超时后允许下一次重试回收。
EMAIL_CLAIM_STALE_SECONDS = 300


@dataclass(slots=True)
class _DeliveryCandidate:
    order_id: str
    order_no: str
    recipient: str
    activation_code: str
    product_name: str
    expires_text: str
    license_action: str
    attempts_used: int


def _delivery_claim_conditions(
    *, order_id: str, force: bool, now_moment: datetime, stale_before: datetime
) -> list:
    conditions = [
        Order.id == order_id,
        # 同一时刻只允许一个发送者持有 claim；崩溃遗留的过期 claim 可被下一次重试回收。
        or_(
            Order.license_email_claimed_at.is_(None),
            Order.license_email_claimed_at <= stale_before,
        ),
    ]
    if not force:
        conditions.append(Order.license_email_sent_at.is_(None))
        conditions.append(Order.license_email_attempts < MAX_AUTO_DELIVERY_ATTEMPTS)
    else:
        # 强制重发同样要可抢占：用短暂的「发送中」窗口做 CAS，避免并发发多封。
        window_start = now_moment - timedelta(seconds=FORCE_RESEND_LOCK_SECONDS)
        conditions.append(
            or_(
                Order.license_email_sent_at.is_(None),
                Order.license_email_sent_at <= window_start,
            )
        )
    return conditions


def _release_email_claim(database: Database, *, order_no: str, order_id: str, token: str) -> None:
    """失败/异常路径尽力释放抢占标记：只清除仍属于本次 token 的 claim，避免误释放别人的。"""
    try:
        with database.session() as session:
            session.execute(
                update(Order)
                .where(Order.id == order_id, Order.license_email_claim_token == token)
                .values(license_email_claimed_at=None, license_email_claim_token=None)
                .execution_options(synchronize_session=False)
            )
    except SQLAlchemyError:
        logger.exception("发货邮件抢占标记释放失败 order=%s（等待超时自动回收）", order_no)


def _release_email_claims(database: Database, claims: list[tuple[str, str, str]]) -> None:
    """批量释放本批未完成发送的抢占标记（单 session 提交，语义与单条释放一致）。"""
    if not claims:
        return
    try:
        with database.session() as session:
            for _order_no, order_id, token in claims:
                session.execute(
                    update(Order)
                    .where(Order.id == order_id, Order.license_email_claim_token == token)
                    .values(license_email_claimed_at=None, license_email_claim_token=None)
                    .execution_options(synchronize_session=False)
                )
    except SQLAlchemyError:
        logger.exception("发货邮件批量抢占标记释放失败（等待超时自动回收）")


def _expires_text(license_row: License) -> str:
    """把授权到期时刻渲染成买家看得懂的一句话（北京时间，与支付宝账单同一口径）。"""
    if license_row.access_expires_at is None:
        return "永久有效"
    return format_local(license_row.access_expires_at) + "（北京时间）"


def notify_license_issued(database: Database, *, order_id: str, force: bool = False) -> dict:
    """把某张订单的激活码发到买家邮箱，返回可读结果字典。

    ``force=True`` 供「重发激活码邮件」使用：跳过已发过与重试次数闸门，但仍走同一领取标记保证并发只发一封。
    本函数不抛异常 —— 调用点在订单履约、授权签发之后，投递问题只留 license_email_error 与 incident。
    """
    claimed_token: str | None = None
    order_no = order_id
    try:
        with database.session() as session:
            setting = site_config.get_setting(session)
            delivery_enabled = getattr(setting, "delivery_email_enabled", None)
            if delivery_enabled is not None and not bool(delivery_enabled):
                return {"sent": False, "reason": "disabled"}

            order = session.get(Order, order_id)
            if order is None:
                return {"sent": False, "reason": "order_not_found"}
            order_no = order.order_no
            if order.status != "fulfilled" or not order.license_id:
                return {"sent": False, "reason": "not_fulfilled"}
            license_row = session.get(License, order.license_id)
            if license_row is None:
                return {"sent": False, "reason": "license_not_found"}
            recipient = ""
            if order.account_id:
                account = session.get(Account, order.account_id)
                if account is not None:
                    recipient = (account.email or "").strip()
            if not recipient:
                recipient = (order.email or "").strip()
            if not recipient:
                return {"sent": False, "reason": "no_recipient"}

            already_sent = order.license_email_sent_at is not None
            attempts_used = int(order.license_email_attempts or 0)
            now_moment = utcnow()
            claim_token = uuid4().hex
            stale_before = now_moment - timedelta(seconds=EMAIL_CLAIM_STALE_SECONDS)

            conditions = _delivery_claim_conditions(
                order_id=order.id,
                force=force,
                now_moment=now_moment,
                stale_before=stale_before,
            )
            claimed = session.execute(
                update(Order)
                .where(*conditions)
                .values(
                    license_email_attempts=Order.license_email_attempts + 1,
                    license_email_claimed_at=now_moment,
                    license_email_claim_token=claim_token,
                )
                .execution_options(synchronize_session=False)
            )
            if claimed.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
                session.refresh(order)
                if order.license_email_claimed_at is not None and order.license_email_claimed_at > stale_before:
                    reason = "in_flight"
                elif already_sent:
                    reason = "already_sent"
                else:
                    reason = "attempts_exhausted"
                return {"sent": False, "reason": reason}
            # 发送前先提交抢占：后续发信不持有 SQLite 写事务，且其它并发请求能立即看到 claim。
            activation_code = license_row.activation_code
            product_name = license_row.product_name or order.product_name or "HomeOS 授权"
            expires_text = _expires_text(license_row)
            license_action = order.license_action or "issue"
            session.commit()
            claimed_token = claim_token

            result = mailer.send_license_email(
                database.settings,
                setting,
                email=recipient,
                activation_code=activation_code,
                product_name=product_name,
                order_no=order_no,
                expires_text=expires_text,
                action=license_action,
            )

            delivered = bool(result.delivered)
            error_text = ("" if delivered else (result.error or "未投递"))[:255]
            try:
                with database.session() as result_session:
                    values: dict[str, object] = {
                        "license_email_error": error_text,
                        "license_email_claimed_at": None,
                        "license_email_claim_token": None,
                    }
                    if delivered:
                        values["license_email_sent_at"] = utcnow()
                    written = result_session.execute(
                        update(Order)
                        .where(Order.id == order_id, Order.license_email_claim_token == claim_token)
                        .values(**values)
                        .execution_options(synchronize_session=False)
                    )
                    if written.rowcount == 1:  # pyright: ignore[reportAttributeAccessIssue]
                        claimed_token = None
                    else:
                        logger.warning("发货邮件结果落库时 claim 已不属于本次发送 order=%s", order_no)
            except SQLAlchemyError as error:
                incidents.note("delivery.record", order_no=order_no, error=error)
                logger.exception("发货邮件结果落库失败 order=%s", order_no)

            if delivered:
                logger.info(
                    "激活码已邮件送达 order=%s 收件人=%s 第 %d 次尝试",
                    order_no,
                    recipient,
                    attempts_used + 1,
                )
            else:
                incidents.note("delivery", order_no=order_no, error=result.error or "未投递")
            return {
                "sent": delivered,
                "attempts": attempts_used + 1,
                "mode": result.mode,
                "error": result.error,
            }
    except Exception as error:
        incidents.note("delivery", order_no=order_id, error=error)
        logger.exception("发货邮件流程异常 order=%s", order_id)
        return {"sent": False, "reason": "exception", "error": str(error)[:200]}
    finally:
        if claimed_token is not None:
            _release_email_claim(database, order_no=order_no, order_id=order_id, token=claimed_token)


def sweep_undelivered(
    database: Database,
    *,
    limit: int = 10,
    time_budget_seconds: float = 25.0,
) -> int:
    """巡检兜底：补发已履约但邮件未发的订单，返回本轮真正发出去的封数。

    即时发送可能因进程重启、后台任务丢失、或 SMTP 抖动而没发生；time_budget_seconds 是整轮墙钟上限。
    """
    deadline = time.monotonic() + max(1.0, float(time_budget_seconds))
    with database.session() as session:
        order_ids = list(
            session.scalars(
                select(Order.id)
                .where(Order.status == "fulfilled")
                .where(Order.license_id.isnot(None))
                .where(Order.license_email_sent_at.is_(None))
                .where(Order.license_email_attempts < MAX_AUTO_DELIVERY_ATTEMPTS)
                .order_by(Order.fulfilled_at.desc())
                .limit(max(1, int(limit)))
            )
        )
    sent = 0
    if not order_ids:
        return sent

    # 批量预取订单 / 授权 / 账号 / 站点设置快照，避免按订单循环反复开 session 查询。
    candidates: list[_DeliveryCandidate] = []
    try:
        with database.session() as session:
            setting = site_config.get_setting(session)
            delivery_enabled = getattr(setting, "delivery_email_enabled", None)
            if delivery_enabled is not None and not bool(delivery_enabled):
                return sent
            orders = {
                order.id: order
                for order in session.scalars(select(Order).where(Order.id.in_(order_ids))).all()
            }
            license_ids = sorted({order.license_id for order in orders.values() if order.license_id})
            licenses_by_id = (
                {
                    row.id: row
                    for row in session.scalars(select(License).where(License.id.in_(license_ids))).all()
                }
                if license_ids
                else {}
            )
            account_ids = sorted({order.account_id for order in orders.values() if order.account_id})
            accounts_by_id = (
                {
                    row.id: row
                    for row in session.scalars(select(Account).where(Account.id.in_(account_ids))).all()
                }
                if account_ids
                else {}
            )
            for order_id in order_ids:
                order = orders.get(order_id)
                if order is None or order.status != "fulfilled" or not order.license_id:
                    continue
                license_row = licenses_by_id.get(order.license_id)
                if license_row is None:
                    continue
                recipient = ""
                account_row = accounts_by_id.get(order.account_id) if order.account_id else None
                if account_row is not None:
                    recipient = (account_row.email or "").strip()
                if not recipient:
                    recipient = (order.email or "").strip()
                if not recipient:
                    continue
                candidates.append(
                    _DeliveryCandidate(
                        order_id=order_id,
                        order_no=order.order_no,
                        recipient=recipient,
                        activation_code=license_row.activation_code,
                        product_name=license_row.product_name or order.product_name or "HomeOS 授权",
                        expires_text=_expires_text(license_row),
                        license_action=order.license_action or "issue",
                        attempts_used=int(order.license_email_attempts or 0),
                    )
                )
    except Exception as error:
        incidents.note("delivery.sweep_prefetch", error=error)
        logger.exception("激活码邮件补发预取失败")
        return sent

    if not candidates:
        return sent

    # 阶段 A：单 session 批量抢占 claim 并提交，发信过程不持有数据库写事务。
    now_moment = utcnow()
    stale_before = now_moment - timedelta(seconds=EMAIL_CLAIM_STALE_SECONDS)
    claim_tokens: dict[str, str] = {}
    try:
        with database.session() as session:
            for candidate in candidates:
                token = uuid4().hex
                claimed = session.execute(
                    update(Order)
                    .where(
                        *_delivery_claim_conditions(
                            order_id=candidate.order_id,
                            force=False,
                            now_moment=now_moment,
                            stale_before=stale_before,
                        )
                    )
                    .values(
                        license_email_attempts=Order.license_email_attempts + 1,
                        license_email_claimed_at=now_moment,
                        license_email_claim_token=token,
                    )
                    .execution_options(synchronize_session=False)
                )
                if claimed.rowcount == 1:  # pyright: ignore[reportAttributeAccessIssue]
                    claim_tokens[candidate.order_id] = token
            session.commit()
    except Exception as error:
        incidents.note("delivery.sweep_claim", error=error)
        logger.exception("激活码邮件补发批量抢占失败")
        return sent

    # 阶段 B：串行投递；结果缓存后统一落库，时间预算耗尽时释放未发送订单的 claim。
    delivered_records: list[tuple[_DeliveryCandidate, str, object]] = []
    pending_release: list[tuple[str, str, str]] = []
    for candidate in candidates:
        token = claim_tokens.get(candidate.order_id)
        if not token:
            continue
        if time.monotonic() >= deadline:
            logger.warning("激活码邮件补发达到本轮时间预算（%.0fs），剩余订单留给下一轮", time_budget_seconds)
            pending_release.extend(
                (other.order_no, other.order_id, claim_tokens[other.order_id])
                for other in candidates
                if other.order_id in claim_tokens and other.order_id not in {c.order_id for c, _, _ in delivered_records}
            )
            break
        try:
            result = mailer.send_license_email(
                database.settings,
                setting,
                email=candidate.recipient,
                activation_code=candidate.activation_code,
                product_name=candidate.product_name,
                order_no=candidate.order_no,
                expires_text=candidate.expires_text,
                action=candidate.license_action,
            )
        except Exception as error:
            incidents.note("delivery", order_no=candidate.order_no, error=error)
            logger.exception("激活码邮件补发异常 order=%s", candidate.order_no)
            pending_release.append((candidate.order_no, candidate.order_id, token))
            continue
        delivered_records.append((candidate, token, result))

    # 阶段 C：单 session 统一写回投递结果。
    sent = sum(1 for _candidate, _token, result in delivered_records if bool(getattr(result, "delivered", False)))
    written_ids: set[str] = set()
    if delivered_records:
        try:
            with database.session() as session:
                for candidate, token, result in delivered_records:
                    delivered = bool(getattr(result, "delivered", False))
                    error_text = ("" if delivered else (getattr(result, "error", None) or "未投递"))[:255]
                    values: dict[str, object] = {
                        "license_email_error": error_text,
                        "license_email_claimed_at": None,
                        "license_email_claim_token": None,
                    }
                    if delivered:
                        values["license_email_sent_at"] = utcnow()
                    written = session.execute(
                        update(Order)
                        .where(Order.id == candidate.order_id, Order.license_email_claim_token == token)
                        .values(**values)
                        .execution_options(synchronize_session=False)
                    )
                    if written.rowcount == 1:  # pyright: ignore[reportAttributeAccessIssue]
                        written_ids.add(candidate.order_id)
                    else:
                        logger.warning(
                            "发货邮件结果落库时 claim 已不属于本次发送 order=%s", candidate.order_no
                        )
                    if delivered:
                        logger.info(
                            "激活码已邮件送达 order=%s 收件人=%s 第 %d 次尝试",
                            candidate.order_no,
                            candidate.recipient,
                            candidate.attempts_used + 1,
                        )
                    else:
                        error_value = getattr(result, "error", None)
                        incidents.note("delivery", order_no=candidate.order_no, error=error_value or "未投递")
                session.commit()
        except SQLAlchemyError as error:
            incidents.note("delivery.sweep_record", error=error)
            logger.exception("激活码邮件补发结果落库失败")

    for candidate, token, _result in delivered_records:
        if candidate.order_id not in written_ids:
            pending_release.append((candidate.order_no, candidate.order_id, token))
    _release_email_claims(database, pending_release)
    return sent
