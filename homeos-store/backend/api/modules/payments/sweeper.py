"""后台支付巡检：定时对账 + 关闭过期交易 + 本地超时单收尾。"""

from __future__ import annotations

import logging
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import and_, func, or_, select

from .reconcile import SweepResult, reconcile_due_orders
from ..operations import incidents
from ..orders import fulfill
from ..settings import service as site_config
from ...config import StoreSettings
from ...platform.database.database import Database, checkpoint_wal
from ...platform.database.models import Account, Order, utcnow
from ...platform.runtime.clock import iso_z

logger = logging.getLogger("api.payments.sweeper")

_MAX_ERROR_CHARS = 300

HEALTH_OK = "ok"
HEALTH_DISABLED = "disabled"
HEALTH_PENDING = "pending"
HEALTH_NEVER = "never"
HEALTH_FAILING = "failing"
HEALTH_STOPPED = "stopped"

SWEEP_HEALTH_LABELS: dict[str, str] = {
    HEALTH_OK: "正常",
    HEALTH_DISABLED: "已关闭",
    HEALTH_PENDING: "尚未启动",
    HEALTH_NEVER: "从未成功",
    HEALTH_FAILING: "连续失败",
    HEALTH_STOPPED: "已停止",
}


@dataclass
class _SweepState:
    generation: int = 0
    configured: bool = False
    enabled: bool = False
    interval_seconds: int = 0
    stopped: bool = False
    rounds: int = 0
    last_started_at: datetime | None = None
    last_success_at: datetime | None = None
    last_error_at: datetime | None = None
    last_error: str = ""
    consecutive_failures: int = 0
    last_result: dict[str, int] | None = None


_state = _SweepState()
_lock = threading.Lock()


def configure_sweep_loop(interval_seconds: int) -> int:
    """由巡检循环启动时调用，声明「要跑、间隔多少」。"""
    with _lock:
        _state.generation += 1
        _state.configured = True
        _state.enabled = int(interval_seconds) > 0
        _state.interval_seconds = int(interval_seconds)
        _state.stopped = False
        _state.rounds = 0
        _state.last_started_at = None
        _state.last_success_at = None
        _state.last_error_at = None
        _state.last_error = ""
        _state.consecutive_failures = 0
        _state.last_result = None
        return _state.generation


def _current_generation() -> int:
    with _lock:
        return _state.generation


def _is_current(generation: int | None) -> bool:
    """这份写入是否属于当前这轮循环。None 表示「不校验」。"""
    if generation is None:
        return True
    with _lock:
        return generation == _state.generation


def mark_sweep_loop_stopped(generation: int | None = None) -> None:
    """循环退出时调用。"""
    with _lock:
        if generation is not None and generation != _state.generation:
            return
        _state.stopped = True


def _record_success(result: SweepResult | None, generation: int | None = None) -> None:
    with _lock:
        if generation is not None and generation != _state.generation:
            return
        _state.last_success_at = utcnow()
        _state.consecutive_failures = 0
        _state.last_error = ""
        _state.last_result = {
            "queried": int(result.queried) if result else 0,
            "settled": int(result.settled) if result else 0,
            "closed": int(result.closed) if result else 0,
            "failed": int(result.failed) if result else 0,
            "expired": int(result.expired) if result else 0,
        }


def _record_failure(error: BaseException, generation: int | None = None) -> None:
    with _lock:
        if generation is not None and generation != _state.generation:
            return
        _state.consecutive_failures += 1
        _state.last_error_at = utcnow()
        _state.last_error = f"{type(error).__name__}: {error}"[:_MAX_ERROR_CHARS]


def sweep_round(
    database: Database,
    settings: StoreSettings,
    generation: int | None = None,
) -> SweepResult | None:
    """跑一轮巡检并登记状态。异常照旧往上抛。"""
    if generation is None:
        generation = _current_generation()
    live = _is_current(generation)
    if live:
        with _lock:
            _state.rounds += 1
            _state.last_started_at = utcnow()
    try:
        result = sweep_once(database, settings)
    except BaseException as error:
        if live:
            _record_failure(error, generation)
        raise
    # 每轮巡检顺手做一次 PASSIVE checkpoint：写入（下单 / 支付回调 / 关单）产生的 WAL 页
    # 及时写回主库并按 journal_size_limit 截断，避免 WAL 长期膨胀（失败只记日志）。
    checkpoint_wal(database)
    if live:
        _record_success(result, generation)
    return result


def sweep_status() -> dict:
    """巡检状态快照，供后台概览与 /healthz 读取。"""
    with _lock:
        configured = _state.configured
        enabled = _state.enabled
        stopped = _state.stopped
        rounds = _state.rounds
        last_started_at = _state.last_started_at
        last_success_at = _state.last_success_at
        last_error_at = _state.last_error_at
        last_error = _state.last_error
        consecutive_failures = _state.consecutive_failures
        last_result = dict(_state.last_result) if _state.last_result else None
        interval_seconds = _state.interval_seconds

    if not configured:
        health = HEALTH_PENDING
    elif not enabled:
        health = HEALTH_DISABLED
    elif stopped:
        health = HEALTH_STOPPED
    elif last_success_at is None:
        health = HEALTH_PENDING if rounds == 0 else HEALTH_NEVER
    elif consecutive_failures:
        health = HEALTH_FAILING
    else:
        health = HEALTH_OK

    moment = utcnow()
    return {
        "health": health,
        "healthLabel": SWEEP_HEALTH_LABELS.get(health, health),
        "enabled": enabled,
        "intervalSeconds": interval_seconds,
        "rounds": rounds,
        "lastStartedAt": iso_z(last_started_at),
        "lastSuccessAt": iso_z(last_success_at),
        "lastErrorAt": iso_z(last_error_at),
        "lastError": last_error,
        "consecutiveFailures": consecutive_failures,
        "lastResult": last_result,
        "secondsSinceSuccess": (
            None if last_success_at is None else max(0, int((moment - last_success_at).total_seconds()))
        ),
    }


MAX_FULFILLMENT_RETRIES = 5

#: 邀请奖励暂时不满足资格时的退避重试参数：避免每轮巡检重复撞同一批订单，恢复资格后仍可补发。
REFERRAL_REWARD_BASE_BACKOFF_SECONDS = 60
REFERRAL_REWARD_MAX_BACKOFF_SECONDS = 6 * 60 * 60


def _referral_retry_backoff_seconds(attempts: int) -> int:
    exponent = max(0, min(10, int(attempts) - 1))
    return min(REFERRAL_REWARD_MAX_BACKOFF_SECONDS, REFERRAL_REWARD_BASE_BACKOFF_SECONDS * (2**exponent))


def _retry_failed_fulfillments(database: Database, settings: StoreSettings, *, limit: int = 10) -> int:
    """自动重试「已收款但发码失败」的订单，返回本轮成功的笔数。

    履约失败是死胡同：入账时异常被刻意吞掉（支付宝会无限重推），订单推到 fulfillment_failed 后没人会再碰它 —— 钱收了、码没发、买家只在页面上看到「已支付，正在人工处理」。

    手工履约订单在 SQL 中直接排除，并用 (paid_at, id) keyset 分页推进，
    避免大量不可处理的历史订单长期占满前 N 条、饿死后面的自动履约失败订单。
    """
    recovered = 0
    quota = max(1, int(limit))
    processed = 0
    cursor_paid: datetime | None = None
    cursor_id: str | None = None
    with database.session() as session:
        setting = site_config.get_setting(session)
        while processed < quota:
            stmt = (
                select(Order)
                .where(Order.status == "fulfillment_failed")
                .where(Order.fulfillment_attempts < MAX_FULFILLMENT_RETRIES)
                .where(func.coalesce(Order.fulfillment_mode, "automatic") != "manual")
            )
            if cursor_paid is not None:
                stmt = stmt.where(
                    or_(
                        Order.paid_at > cursor_paid,
                        and_(Order.paid_at == cursor_paid, Order.id > cursor_id),
                    )
                )
            elif cursor_id is not None:
                stmt = stmt.where(and_(Order.paid_at.is_(None), Order.id > cursor_id))
            orders = list(
                session.scalars(
                    stmt.order_by(Order.paid_at.asc(), Order.id.asc()).limit(quota - processed)
                )
            )
            if not orders:
                break
            for order in orders:
                if processed >= quota:
                    break
                cursor_paid = order.paid_at
                cursor_id = order.id
                if order.fulfillment_mode == "manual":
                    # SQL 已过滤；这里只防御历史脏值，跳过的订单不计入本轮配额，keyset 继续向后推进。
                    continue
                processed += 1
                # 次数在 ORM 对象上累加并在起保存点之前落库：begin_nested 的自动 flush 发生在保存点内部，履约失败回滚时次数会一起回滚。
                order.fulfillment_attempts = int(order.fulfillment_attempts or 0) + 1
                session.flush()
                try:
                    with session.begin_nested():
                        fulfill.fulfill_order(session, order=order, setting=setting)
                except Exception as error:
                    incidents.note("fulfillment.retry", order_no=order.order_no, error=error)
                    logger.warning("履约重试仍失败 order=%s：%s", order.order_no, error)
                    session.refresh(order)
                    continue
                session.refresh(order)
                recovered += 1
                logger.warning("履约失败订单已自动补发 order=%s status=%s", order.order_no, order.status)
    return recovered


def _retry_failed_referral_rewards(database: Database, *, limit: int = 10) -> int:
    """履约成功但邀请奖励未发放的订单再试一次。

    永久不满足资格（缺推荐人 / 自邀）的订单记录 skip_reason 后退出重试集；
    暂时不满足（推荐人停用 / 奖励为 0）或异常订单按退避时间重试，不再每轮重复撞同一批前 N 条。
    """
    recovered = 0
    quota = max(1, int(limit))
    processed = 0
    cursor_fulfilled: datetime | None = None
    cursor_id: str | None = None
    now = utcnow()
    with database.session() as session:
        setting = site_config.get_setting(session)
        if not setting.referral_enabled:
            return 0
        while processed < quota:
            stmt = (
                select(Order)
                .join(Account, Account.id == Order.account_id)
                .where(Order.status.in_(("fulfilled", "partially_refunded")))
                .where(Order.referral_reward_points_centi == 0)
                .where(Order.amount_cents > Order.refund_amount_cents)
                .where(Account.referred_by_account_id.is_not(None))
                .where(Order.referral_reward_skip_reason == "")
                .where(
                    or_(
                        Order.referral_reward_next_retry_at.is_(None),
                        Order.referral_reward_next_retry_at <= now,
                    )
                )
            )
            if cursor_fulfilled is not None:
                stmt = stmt.where(
                    or_(
                        Order.fulfilled_at > cursor_fulfilled,
                        and_(Order.fulfilled_at == cursor_fulfilled, Order.id > cursor_id),
                    )
                )
            elif cursor_id is not None:
                stmt = stmt.where(and_(Order.fulfilled_at.is_(None), Order.id > cursor_id))
            orders = list(
                session.scalars(
                    stmt.order_by(Order.fulfilled_at.asc(), Order.id.asc()).limit(max(1, quota - processed))
                )
            )
            if not orders:
                break
            for order in orders:
                if processed >= quota:
                    break
                cursor_fulfilled = order.fulfilled_at
                cursor_id = order.id
                rate = order.referral_rate_percent
                if rate is None:
                    rate = float(setting.referral_rate_percent or 0.0)
                ineligibility = fulfill.referrals.referral_reward_ineligibility(
                    session,
                    order=order,
                    rate_percent=float(rate or 0.0),
                    enabled=True,
                )
                if ineligibility is not None:
                    reason, retryable = ineligibility
                    attempts = int(order.referral_reward_attempts or 0) + 1
                    order.referral_reward_attempts = attempts
                    if retryable:
                        order.referral_reward_next_retry_at = now + timedelta(
                            seconds=_referral_retry_backoff_seconds(attempts)
                        )
                        processed += 1
                    else:
                        order.referral_reward_skip_reason = reason[:64]
                        order.referral_reward_next_retry_at = None
                    session.flush()
                    continue
                processed += 1
                attempts = int(order.referral_reward_attempts or 0) + 1
                order.referral_reward_attempts = attempts
                session.flush()
                try:
                    with session.begin_nested():
                        granted = fulfill.referrals.grant_order_reward(
                            session,
                            order=order,
                            rate_percent=float(rate or 0.0),
                            enabled=True,
                        )
                except Exception as error:
                    incidents.note("referral.reward.retry", order_no=order.order_no, error=error)
                    session.refresh(order)
                    order.referral_reward_next_retry_at = now + timedelta(
                        seconds=_referral_retry_backoff_seconds(attempts)
                    )
                    session.flush()
                    continue
                if granted:
                    recovered += 1
                else:
                    session.refresh(order)
                    order.referral_reward_next_retry_at = now + timedelta(
                        seconds=_referral_retry_backoff_seconds(attempts)
                    )
                    session.flush()
    return recovered

def sweep_once(database: Database, settings: StoreSettings) -> SweepResult | None:
    with database.session() as session:
        setting = site_config.get_setting(session)
        result = reconcile_due_orders(
            session,
            settings=settings,
            setting=setting,
            limit=max(1, int(settings.payment_sweep_batch or 25)),
        )
    recovered = _retry_failed_fulfillments(database, settings, limit=max(1, int(settings.payment_sweep_batch or 25)))
    if recovered:
        logger.warning("支付巡检：履约失败订单已自动补发 %d 笔", recovered)
    rewarded = _retry_failed_referral_rewards(database, limit=max(1, int(settings.payment_sweep_batch or 25)))
    if rewarded:
        logger.warning("支付巡检：补发邀请奖励 %d 笔", rewarded)

    from ..orders import delivery

    delivered = delivery.sweep_undelivered(
        database,
        limit=min(10, max(1, int(settings.payment_sweep_batch or 25))),
        time_budget_seconds=25.0,
    )
    if delivered:
        logger.info("支付巡检：补发激活码邮件 %d 封", delivered)
    if result.queried or result.expired or result.stale_refunds:
        logger.info(
            "支付巡检：查单 %d 笔，入账 %d 笔，关单 %d 笔，本地过期 %d 笔，失败 %d 笔，退款占位需核对 %d 笔",
            result.queried,
            result.settled,
            result.closed,
            result.expired,
            result.failed,
            result.stale_refunds,
        )
    return result if result.changed else None
