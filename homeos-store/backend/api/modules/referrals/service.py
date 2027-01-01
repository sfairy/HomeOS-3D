"""邀请与积分账本。
"""

from __future__ import annotations

import logging

from sqlalchemy import exists, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..payments import money
from ...platform.database.models import (
    Account,
    Order,
    ReferralLedger,
    ReferralWallet,
    ReferralWithdrawal,
    utcnow,
)
from ...platform.runtime.ids import new_referral_code, new_uuid

logger = logging.getLogger("api.commerce.referrals")

LEDGER_KIND_LABELS: dict[str, str] = {
    "reward": "下单奖励",
    "reversal": "奖励退回",
    "freeze": "提现冻结",
    "withdrawal": "提现完成",
    "release": "提现驳回退回",
    "manual_adjust": "人工调账",
}

WITHDRAWAL_STATUS_LABELS: dict[str, str] = {
    "pending": "待审核",
    "paid": "已提现",
    "rejected": "已驳回",
}


def ledger_kind_options() -> list[dict[str, str]]:
    """给后台筛选下拉用的 ``[{value, label}]``，顺序即展示顺序。"""
    return [
        {"value": kind, "label": label}
        for kind, label in LEDGER_KIND_LABELS.items()
    ]


class WalletConflictError(RuntimeError):
    """并发改动同一本钱包时的冲突（调用方应提示重试，而不是当成 500）。
    """


class WalletGuardError(RuntimeError):
    """写入会让钱包违反业务不变式（如余额为负），**不可重试**。
    """


def get_or_create_wallet(session: Session, account: Account) -> ReferralWallet:
    """取（必要时建）该账号的积分钱包。
    """
    wallet = _wallet_for(session, account)
    if wallet is not None:
        return wallet
    for _ in range(8):
        wallet = ReferralWallet(
            account_id=account.id,
            code=account.referral_code or _pick_free_code(session, account),
        )
        try:
            with session.no_autoflush, session.begin_nested():
                session.add(wallet)
                session.flush()
        except IntegrityError:
            if wallet in session:
                session.expunge(wallet)
            existing = _wallet_for(session, account)
            if existing is not None:
                return existing
            continue
        return wallet
    raise RuntimeError("无法创建积分钱包，请稍后重试。")


def _wallet_for(session: Session, account: Account) -> ReferralWallet | None:
    return session.scalars(
        select(ReferralWallet).where(ReferralWallet.account_id == account.id)
    ).first()


def _pick_free_code(session: Session, account: Account) -> str:
    """挑一个当前没人占用的邀请码并写回账号；查不出来就抛。
    """
    for _ in range(32):
        candidate = new_referral_code()
        taken = session.scalar(
            select(
                exists().where(ReferralWallet.code == candidate)
                | exists().where(Account.referral_code == candidate)
            )
        )
        if not taken:
            account.referral_code = candidate
            return candidate
    raise RuntimeError("无法生成唯一邀请码，请稍后重试。")


def available_points_centi(wallet: ReferralWallet | None) -> int:
    """可用积分 = 余额 - 冻结，单位**厘**。
    """
    if wallet is None:
        return 0
    return max(
        0, int(wallet.balance_centi or 0) - int(wallet.frozen_centi or 0)
    )


def is_self_referral(session: Session, referrer: Account | None, account: Account) -> bool:
    """判断「自己邀请自己」。
    """
    if referrer is None or account is None:
        return True
    if referrer.id == account.id:
        return True
    referrer_email = (referrer.email or "").strip().lower()
    account_email = (account.email or "").strip().lower()
    return bool(referrer_email) and referrer_email == account_email


def _apply_wallet_delta(
    session: Session,
    wallet: ReferralWallet,
    *,
    delta_centi: int,
    frozen_delta_centi: int,
    earned_delta_centi: int = 0,
    withdrawn_delta_centi: int = 0,
    min_balance_centi: int | None = None,
    min_frozen_centi: int | None = None,
) -> tuple[int, int]:
    values: dict[str, object] = {}
    if delta_centi:
        values["balance_centi"] = func.coalesce(ReferralWallet.balance_centi, 0) + int(
            delta_centi
        )
    if frozen_delta_centi:
        values["frozen_centi"] = func.coalesce(ReferralWallet.frozen_centi, 0) + int(
            frozen_delta_centi
        )
    if earned_delta_centi:
        values["earned_centi"] = func.max(
            0,
            func.coalesce(ReferralWallet.earned_centi, 0) + int(earned_delta_centi),
        )
    if withdrawn_delta_centi:
        values["withdrawn_centi"] = func.coalesce(
            ReferralWallet.withdrawn_centi, 0
        ) + int(withdrawn_delta_centi)
    if not values:
        return int(wallet.balance_centi or 0), int(wallet.frozen_centi or 0)

    conditions = [ReferralWallet.id == wallet.id]
    if delta_centi and min_balance_centi is not None:
        conditions.append(
            func.coalesce(ReferralWallet.balance_centi, 0) + int(delta_centi)
            >= int(min_balance_centi)
        )
    if frozen_delta_centi and min_frozen_centi is not None:
        conditions.append(
            func.coalesce(ReferralWallet.frozen_centi, 0) + int(frozen_delta_centi)
            >= int(min_frozen_centi)
        )
    result = session.execute(
        update(ReferralWallet)
        .where(*conditions)
        .values(**values)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
        raise WalletGuardError(
            "这次记账会让钱包余额或冻结额变成负数，已拒绝写入。"
        )
    session.refresh(wallet)
    return int(wallet.balance_centi or 0), int(wallet.frozen_centi or 0)


def _write_ledger_entry(
    session: Session,
    wallet: ReferralWallet,
    *,
    kind: str,
    delta_centi: int,
    frozen_delta_centi: int,
    balance_after_centi: int,
    frozen_after_centi: int,
    note: str = "",
    reference: str | None = None,
    order_id: str | None = None,
) -> ReferralLedger:
    """写一条流水行（**不动钱包**）。调用方负责保证 delta 与 after 值自洽。"""
    entry = ReferralLedger(
        wallet_id=wallet.id,
        account_id=wallet.account_id,
        kind=kind,
        delta_centi=int(delta_centi),
        frozen_delta_centi=int(frozen_delta_centi),
        balance_after_centi=int(balance_after_centi),
        frozen_after_centi=int(frozen_after_centi),
        note=note,
        reference=reference,
        order_id=order_id,
    )
    session.add(entry)
    session.flush()
    return entry


def ledger_entry(
    session: Session,
    wallet: ReferralWallet,
    *,
    kind: str,
    delta_centi: int = 0,
    frozen_delta_centi: int = 0,
    earned_delta_centi: int = 0,
    withdrawn_delta_centi: int = 0,
    note: str = "",
    reference: str | None = None,
    order_id: str | None = None,
    min_balance_centi: int | None = None,
    min_frozen_centi: int | None = None,
) -> ReferralLedger:
    """记一条流水并原子更新钱包。
    """
    balance, frozen = _apply_wallet_delta(
        session,
        wallet,
        delta_centi=delta_centi,
        frozen_delta_centi=frozen_delta_centi,
        earned_delta_centi=earned_delta_centi,
        withdrawn_delta_centi=withdrawn_delta_centi,
        min_balance_centi=min_balance_centi,
        min_frozen_centi=min_frozen_centi,
    )
    return _write_ledger_entry(
        session,
        wallet,
        kind=kind,
        delta_centi=delta_centi,
        frozen_delta_centi=frozen_delta_centi,
        balance_after_centi=balance,
        frozen_after_centi=frozen,
        note=note,
        reference=reference,
        order_id=order_id,
    )


def record_applied_freeze(
    session: Session,
    wallet: ReferralWallet,
    *,
    frozen_delta_centi: int,
    kind: str = "freeze",
    note: str = "",
    reference: str | None = None,
) -> ReferralLedger:
    """补写一条「冻结已由带条件 UPDATE 原子落库」的流水（不再重复应用增量）。

    提现冻结先占额度再补流水，这里不能走 ledger_entry（会冻两次），也不能不传 delta（frozen_after_centi 跳升但 delta 为 0，sum 对不上余额链）。
    """
    return _write_ledger_entry(
        session,
        wallet,
        kind=kind,
        delta_centi=0,
        frozen_delta_centi=int(frozen_delta_centi),
        balance_after_centi=int(wallet.balance_centi or 0),
        frozen_after_centi=int(wallet.frozen_centi or 0),
        note=note,
        reference=reference,
    )


def reward_points_for(order: Order, rate_percent: float) -> int:
    """按净实付金额计算奖励积分，返回**厘**。免费订单不参与奖励。"""
    net_cents = max(0, int(order.amount_cents or 0) - int(order.refund_amount_cents or 0))
    if net_cents <= 0:
        return 0
    return money.apply_rate_floor_cents(net_cents, rate_percent)


def referral_reward_ineligibility(
    session: Session,
    *,
    order: Order,
    rate_percent: float,
    enabled: bool,
) -> tuple[str, bool] | None:
    """判断订单邀请奖励是否当前不可发。

    返回 ``(reason, retryable)``；可发放时返回 ``None``。
    ``retryable=False`` 表示永久不满足资格（缺账号/缺推荐人/自邀），
    调用方应标记终态，后续巡检不再重复查询；
    ``retryable=True`` 表示暂时不满足（推荐人停用、奖励为 0），按退避窗口重试。
    """
    if not enabled:
        return ("referral_disabled", True)
    if not order.account_id:
        return ("buyer_missing", False)
    buyer = session.get(Account, order.account_id)
    if buyer is None:
        return ("buyer_missing", False)
    if not buyer.referred_by_account_id:
        return ("no_referrer", False)
    referrer = session.get(Account, buyer.referred_by_account_id)
    if referrer is None:
        return ("referrer_missing", False)
    if is_self_referral(session, referrer, buyer):
        return ("self_referral", False)
    if not referrer.is_active:
        return ("referrer_inactive", True)
    if reward_points_for(order, rate_percent) <= 0:
        return ("zero_reward", True)
    return None


def grant_order_reward(
    session: Session,
    *,
    order: Order,
    rate_percent: float,
    enabled: bool,
) -> int:
    """订单履约成功后给邀请人记奖励。返回**实际发放的积分（厘）**。"""
    if order.referral_reward_points_centi:
        return int(order.referral_reward_points_centi)
    ineligibility = referral_reward_ineligibility(
        session,
        order=order,
        rate_percent=rate_percent,
        enabled=enabled,
    )
    if ineligibility is not None:
        reason, _retryable = ineligibility
        if reason == "self_referral" and order.account_id:
            buyer = session.get(Account, order.account_id)
            referrer = session.get(Account, buyer.referred_by_account_id) if buyer else None
            logger.warning(
                "检测到自邀并跳过奖励 buyer=%s referrer=%s order=%s",
                buyer.email if buyer else "?",
                referrer.email if referrer else "?",
                order.order_no,
            )
        return 0

    buyer = session.get(Account, order.account_id)
    assert buyer is not None
    referrer = session.get(Account, buyer.referred_by_account_id)
    assert referrer is not None
    points_centi = reward_points_for(order, rate_percent)
    if points_centi <= 0:
        return 0

    wallet = get_or_create_wallet(session, referrer)
    ledger_entry(
        session,
        wallet,
        kind="reward",
        delta_centi=points_centi,
        earned_delta_centi=points_centi,
        note=f"好友订单 {order.order_no} 实付奖励",
        reference=order.order_no,
        order_id=order.id,
    )
    order.referral_reward_points_centi = points_centi
    session.flush()
    return points_centi


def _shrink_pending_withdrawals(session: Session, wallet: ReferralWallet, *, need_centi: int) -> None:
    """奖励扣回时优先收缩进行中的提现冻结，避免冻结额把可扣余额挡住。"""
    remaining = max(0, int(need_centi))
    if remaining <= 0:
        return
    pending = list(
        session.scalars(
            select(ReferralWithdrawal)
            .where(ReferralWithdrawal.wallet_id == wallet.id)
            .where(ReferralWithdrawal.status == "pending")
            .order_by(ReferralWithdrawal.created_at.desc())
        )
    )
    for withdrawal in pending:
        if remaining <= 0:
            break
        frozen = int(withdrawal.points_centi or 0)
        if frozen <= 0:
            continue
        take = min(frozen, remaining)
        withdrawal.points_centi = frozen - take
        fee = int(withdrawal.fee_points_centi or 0)
        withdrawal.net_points_centi = max(0, int(withdrawal.points_centi) - fee)
        if withdrawal.points_centi <= 0:
            withdrawal.status = "rejected"
            withdrawal.resolved_at = utcnow()
            withdrawal.note = ((withdrawal.note or "") + "；退款扣回后提现已取消")[:255]
        ledger_entry(
            session,
            wallet,
            kind="release",
            frozen_delta_centi=-take,
            note="退款扣回，收缩进行中的提现冻结",
            reference=withdrawal.request_key,
            min_frozen_centi=0,
        )
        remaining -= take
    session.flush()


def reverse_order_reward(
    session: Session,
    *,
    order: Order,
    note: str = "订单退款，奖励退回",
    fraction: float = 1.0,
) -> tuple[int, int]:
    """退款时把已发放的奖励扣回。

    ``fraction`` ∈ (0, 1]：部分退款按比例扣回；多次部分退款以订单上尚未冲销的奖励为基数。
    返回 ``(deductible, shortfall)``：实际扣回的积分与余额不足无法扣回的短差。短差记台账明细并返回给调用方登记运营事件。
    referrer_reward_points_centi 只表示尚未冲销的奖励，不含短差；若把短差累加回该字段，下次部分退款会当成未冲销的奖励再扣一遍。
    """
    if not order.referral_reward_points_centi or order.referral_reward_points_centi <= 0:
        return 0, 0
    if not order.account_id:
        return 0, 0
    ratio = min(1.0, max(0.0, float(fraction)))
    if ratio <= 0:
        return 0, 0
    buyer = session.get(Account, order.account_id)
    if buyer is None or not buyer.referred_by_account_id:
        return 0, 0
    referrer = session.get(Account, buyer.referred_by_account_id)
    if referrer is None:
        return 0, 0
    wallet = get_or_create_wallet(session, referrer)
    remaining = int(order.referral_reward_points_centi)
    if ratio >= 1.0:
        points_centi = remaining
    else:
        # 部分退款：按比例向下取整到厘，不足 1 厘就不动账，避免反复退 1 分被无限扣。
        points_centi = int(remaining * ratio)
    if points_centi <= 0:
        return 0, 0
    available = available_points_centi(wallet)
    if points_centi > available:
        _shrink_pending_withdrawals(session, wallet, need_centi=points_centi - available)
        session.refresh(wallet)
    balance = int(wallet.balance_centi or 0)
    deductible = min(points_centi, max(0, balance))
    shortfall = points_centi - deductible
    detail = note if not shortfall else (
        f"{note}；余额不足，另有 {money.format_centi(shortfall)} 积分无法扣回，请人工追偿"
    )
    ledger_entry(
        session,
        wallet,
        kind="reversal",
        delta_centi=-deductible,
        earned_delta_centi=-points_centi,
        note=detail,
        reference=order.order_no,
        order_id=order.id,
        min_balance_centi=0,
    )
    session.refresh(wallet)
    if int(wallet.frozen_centi or 0) > int(wallet.balance_centi or 0):
        overflow = int(wallet.frozen_centi or 0) - int(wallet.balance_centi or 0)
        _shrink_pending_withdrawals(session, wallet, need_centi=overflow + deductible)
    # 只扣减尚未冲销的奖励；短差已通过返回值 + 台账明细 + 运营事件暴露。
    order.referral_reward_points_centi = remaining - points_centi
    session.flush()
    return deductible, shortfall


def withdraw_fee(points_centi: int, fee_percent: float) -> tuple[int, int]:
    """返回 ``(手续费厘, 实际到账厘)``。手续费不足 0.01 部分舍去。"""
    return money.withdraw_fee_centi(int(points_centi), fee_percent)


def create_withdrawal(
    session: Session,
    wallet: ReferralWallet,
    *,
    points_centi: int,
    request_key: str,
    fee_percent: float,
) -> ReferralWithdrawal:
    """新建提现申请，并把对应积分**原子地**冻结。
    """
    existing = session.scalars(
        select(ReferralWithdrawal).where(ReferralWithdrawal.request_key == request_key)
    ).first()
    if existing is not None:
        return existing

    frozen_before = int(wallet.frozen_centi or 0)
    claimed = session.execute(
        update(ReferralWallet)
        .where(
            ReferralWallet.id == wallet.id,
            func.coalesce(ReferralWallet.frozen_centi, 0) == frozen_before,
            (
                func.coalesce(ReferralWallet.balance_centi, 0)
                - func.coalesce(ReferralWallet.frozen_centi, 0)
            )
            >= int(points_centi),
        )
        .values(
            frozen_centi=func.coalesce(ReferralWallet.frozen_centi, 0) + int(points_centi)
        )
        .execution_options(synchronize_session=False)
    )
    if claimed.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
        raise WalletConflictError("可用余额不足，或钱包刚刚被其它操作改过，请重试。")

    fee_centi, net_centi = withdraw_fee(points_centi, fee_percent)
    withdrawal = ReferralWithdrawal(
        id=new_uuid(),
        wallet_id=wallet.id,
        account_id=wallet.account_id,
        request_key=request_key,
        points_centi=int(points_centi),
        fee_bps=money.percent_to_bps(fee_percent),
        fee_points_centi=fee_centi,
        net_points_centi=net_centi,
        status="pending",
    )
    session.add(withdrawal)
    session.flush()

    session.refresh(wallet)
    record_applied_freeze(
        session,
        wallet,
        frozen_delta_centi=points_centi,
        note="提现申请冻结",
        reference=withdrawal.id,
    )
    return withdrawal


def _withdrawal_frozen_remaining(session: Session, wallet_id: str, withdrawal_id: str) -> int:
    """该笔提现在账本引用上的剩余冻结额：只统计与本申请 reference 绑定的冻结/核销流水。"""
    total = session.scalar(
        select(func.coalesce(func.sum(ReferralLedger.frozen_delta_centi), 0)).where(
            ReferralLedger.wallet_id == wallet_id,
            ReferralLedger.reference == withdrawal_id,
            ReferralLedger.kind.in_(("freeze", "release", "withdrawal")),
        )
    )
    return int(total or 0)


def _pending_withdrawal_frozen(session: Session, wallet_id: str) -> int:
    """钱包上所有待审核提现的冻结总额。"""
    total = session.scalar(
        select(func.coalesce(func.sum(ReferralWithdrawal.points_centi), 0)).where(
            ReferralWithdrawal.wallet_id == wallet_id,
            ReferralWithdrawal.status == "pending",
        )
    )
    return int(total or 0)


def resolve_withdrawal(
    session: Session,
    withdrawal: ReferralWithdrawal,
    *,
    approve: bool,
    note: str = "",
) -> ReferralWithdrawal:
    """审批一笔待处理提现。抢单式：只有把状态从 pending 改走的那一次才动钱包。"""
    if withdrawal.status != "pending":
        return withdrawal
    wallet = session.get(ReferralWallet, withdrawal.wallet_id)
    if wallet is None:
        return withdrawal

    points_centi = int(withdrawal.points_centi or 0)
    # 每笔提现的冻结必须能与本申请的流水引用对上，且钱包冻结额仍覆盖全部待审申请：
    # 人工调账/历史重复核销可能已提前释放本笔冻结，此时直接扣减会挪用其它申请（或余额）的冻结额。
    remaining_freeze = _withdrawal_frozen_remaining(session, wallet.id, withdrawal.id)
    if remaining_freeze != points_centi:
        raise WalletGuardError(
            "这笔提现的冻结流水与申请金额不一致（可能已被人工调账或重复核销），已拒绝扣减，请先核对账本。"
        )
    pending_before = _pending_withdrawal_frozen(session, wallet.id)
    if int(wallet.frozen_centi or 0) < pending_before:
        raise WalletGuardError(
            "钱包冻结额低于待审核提现总额（可能已被人工调账），已拒绝本次审批，请先核对账本。"
        )

    target_status = "paid" if approve else "rejected"
    claimed = session.execute(
        update(ReferralWithdrawal)
        .where(
            ReferralWithdrawal.id == withdrawal.id,
            ReferralWithdrawal.status == "pending",
        )
        .values(status=target_status, note=note, resolved_at=utcnow())
        .execution_options(synchronize_session=False)
    )
    if claimed.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
        session.refresh(withdrawal)
        return withdrawal

    # CAS 之后仍留在 pending 的其它申请：本次核销后钱包冻结额不得低于它们，杜绝跨申请扣减。
    other_pending_frozen = _pending_withdrawal_frozen(session, wallet.id)
    if approve:
        ledger_entry(
            session,
            wallet,
            kind="withdrawal",
            delta_centi=-points_centi,
            frozen_delta_centi=-points_centi,
            withdrawn_delta_centi=points_centi,
            note=note or "提现完成",
            reference=withdrawal.id,
            min_balance_centi=0,
            # 冻结额必须保留其它待审核申请的份额，不能只满足「结果非负」。
            min_frozen_centi=other_pending_frozen,
        )
    else:
        ledger_entry(
            session,
            wallet,
            kind="release",
            frozen_delta_centi=-points_centi,
            note=note or "提现未通过，积分退回",
            reference=withdrawal.id,
            min_frozen_centi=other_pending_frozen,
        )

    session.refresh(withdrawal)
    session.flush()
    return withdrawal
