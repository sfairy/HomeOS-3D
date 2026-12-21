"""支付渠道抽象。"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from ..operations.net_probe import LEVEL_FAIL, LEVEL_PASS, LEVEL_WARN
from ...config import StoreSettings
from ...platform.database.models import Order, StoreSetting


@dataclass(frozen=True)
class PaymentIntent:
    """一次支付发起的结果。``payload`` 会被原样写进订单并回给前端。"""

    provider: str
    payload: dict = field(default_factory=dict)
    pay_url: str | None = None
    qr_code: str | None = None


class PaymentProvider(Protocol):
    name: str

    def is_configured(self, settings: StoreSettings) -> bool: ...

    def create_payment(
        self,
        *,
        order: Order,
        settings: StoreSettings,
        setting: StoreSetting,
        base_url: str,
    ) -> PaymentIntent: ...

    def refund_payment(
        self,
        *,
        order: Order,
        amount_cents: int,
        reason: str,
        out_request_no: str,
        settings: StoreSettings,
        setting: StoreSetting,
    ) -> RefundResult: ...

    def query_payment(self, settings: StoreSettings, order: Order) -> dict[str, Any] | None: ...

    def is_success_node(self, node: dict) -> bool: ...

    def trade_state_of(self, node: dict) -> str: ...

    def trade_no_of(self, node: dict) -> str: ...

    def paid_cents_of(self, node: dict) -> int | None: ...

    def close_payment(self, settings: StoreSettings, order: Order) -> CloseResult: ...


@dataclass(frozen=True)
class CloseResult:
    """关单结果。两个渠道共用一套语义：

    * ``closed`` —— 这笔渠道交易现在肯定不可能再被支付了；
    * ``already_paid`` —— 关单时发现**钱已经进来了**，这不是关单失败：
      调用方必须立刻去查单入账，而不是把订单当过期处理。
    """

    closed: bool
    already_paid: bool = False
    reason: str = ""


@dataclass(frozen=True)
class RefundResult:
    """一次退款的执行结果。
    """

    ok: bool
    trade_no: str | None = None
    unrefunded_cents: int = 0
    detail: str = ""
    processing: bool = False


class PaymentError(RuntimeError):
    pass


def resolve_provider_settings(
    stored: StoreSettings | None, settings: StoreSettings
) -> StoreSettings:
    """渠道实例构造时注入的配置优先，否则使用本次调用传入的配置。"""
    return stored or settings


MIN_RSA_BITS = 2048


def rsa_key_problem(
    text: str,
    *,
    empty_message: str,
    loader: Callable[[str], Any],
    error_type: type[BaseException],
    too_small_message: Callable[[int], str] | None = None,
) -> str:
    """RSA 密钥校验的统一骨架：为空 → 解析失败 → 位数不足，返回错误文案（空串表示合法）。

    两个渠道的措辞、异常类型、是否要求位数都不同（支付宝两把钥匙都要 2048 位，
    微信只有商户私钥查位数），所以每一句文案与探测方式都由调用方给出，这里只负责
    判定顺序与返回形态 —— 顺序反了会把「填错了一把公钥」报成「没有配置」。
    """
    if not (text or "").strip():
        return empty_message
    try:
        key = loader(text)
    except error_type as error:
        return str(error)
    if too_small_message is not None:
        bits = int(getattr(key, "key_size", 0) or 0)
        if bits < MIN_RSA_BITS:
            return too_small_message(bits)
    return ""


def summarize_credential_checks(
    checks: list[dict],
    *,
    passed_message: str,
    pending_prefix: str,
    max_length: int | None = None,
) -> tuple[bool, str]:
    """把逐项自检结论收成 ``(是否全部通过, 一句话结论)``。

    两个渠道的检查项结构相同（``check_result`` 造的 dict，带 level/label/detail），
    差别只在三句话的措辞与结论长度上限上，所以文案由调用方传入。
    ``max_length`` 是渠道自己的上限（支付宝的结论要进一条响应，限 500 字）。
    """
    if all(item["level"] == LEVEL_PASS for item in checks):
        return True, passed_message
    failures = [item for item in checks if item["level"] == LEVEL_FAIL]
    if failures:
        message = "自检未通过：" + "；".join(
            f"{item['label']} —— {item['detail']}" for item in failures
        )
    else:
        message = pending_prefix + "；".join(
            f"{item['label']} —— {item['detail']}"
            for item in checks
            if item["level"] == LEVEL_WARN
        )
    return False, message[:max_length] if max_length else message
