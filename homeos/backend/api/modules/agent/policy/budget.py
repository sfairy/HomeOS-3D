"""智能管家用量预算：按「用户 + 自然日」累计 token 与成本。

为什么需要
----------
语音 / 悬浮层 / MCP 都是「一句话就可能触发多轮 tool-calling」的入口，一次多轮对话
最坏会跑满 ``MAX_ROUNDS`` 轮。没有日预算时，一个反复触发的客户端（或一句被误识别
的唤醒词）就能把当天额度烧光，而运维在界面上看不到任何迹象。

语义
----
- 计数放在 :class:`~..state.store.SharedStateStore`（默认进程内、可切文件库）：
  多 worker 部署时额度是全屋共享的一份，而不是「配置值 × worker 数」。
- 按自然日滚动；跨日自动归零。
- token 与成本**任一**超限即判定为「预算用尽」；成本上限 0 表示不启用。
- 只拦 LLM 兜底链路：缓存命中 / 快路径仍然可用，避免「额度用完连灯都关不了」。
"""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from typing import Any

from ..state.store import MemoryStateStore, SharedStateStore
from ....platform.runtime.env import resolve_env

logger = logging.getLogger("homeos.agent.budget")

#: 默认每日 token 上限（每用户）。取值宁可宽松：目的是兜住失控循环，不是限制正常使用。
DEFAULT_DAILY_TOKEN_BUDGET = 1_000_000
#: 默认每日成本上限（人民币）。0 = 不启用成本上限。
DEFAULT_DAILY_COST_BUDGET_CNY = 0.0
#: 同时跟踪的用户上限：超出后淘汰最久未活动的记录，避免无界增长。
MAX_TRACKED_OWNERS = 512
#: 共享状态命名空间
STORE_NAMESPACE = "agent.budget"


@dataclass(frozen=True)
class AgentBudgetConfig:
    """日预算配置（0 表示该维度不限制）。"""

    daily_token_budget: int = DEFAULT_DAILY_TOKEN_BUDGET
    daily_cost_budget_cny: float = DEFAULT_DAILY_COST_BUDGET_CNY
    #: 配置来源，便于在 ping / 设置页说明「为什么会被拦」
    source: str = "default"

    @property
    def enabled(self) -> bool:
        return self.daily_token_budget > 0 or self.daily_cost_budget_cny > 0


@dataclass
class DailyUsage:
    """单个用户当天的累计用量。"""

    day: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cost_cny: float = 0.0
    #: 完成一轮 LLM 兜底对话的次数（不含快路径 / 缓存）
    llm_runs: int = 0

    @property
    def total_tokens(self) -> int:
        return self.prompt_tokens + self.completion_tokens

    def to_payload(self) -> dict[str, Any]:
        return {
            "day": self.day,
            "promptTokens": self.prompt_tokens,
            "completionTokens": self.completion_tokens,
            "costCNY": self.cost_cny,
            "llmRuns": self.llm_runs,
        }

    @classmethod
    def from_payload(cls, payload: Any, today: str) -> DailyUsage | None:
        """还原当天用量；跨日或结构不符时返回 None（调用方按新的一天处理）。"""
        if not isinstance(payload, dict):
            return None
        day = str(payload.get("day") or "")
        if day != today:
            return None
        return cls(
            day=day,
            prompt_tokens=int(payload.get("promptTokens") or 0),
            completion_tokens=int(payload.get("completionTokens") or 0),
            cost_cny=float(payload.get("costCNY") or 0.0),
            llm_runs=int(payload.get("llmRuns") or 0),
        )


@dataclass(frozen=True)
class BudgetDecision:
    """预算检查结果。"""

    allowed: bool
    reason: str = ""
    #: 当天已用 / 上限，供回复与前端说明
    used_tokens: int = 0
    used_cost_cny: float = 0.0
    token_budget: int = 0
    cost_budget_cny: float = 0.0


def _read_number(env: Mapping[str, str], name: str) -> float | None:
    """读取非负数字环境变量；非法 / 负数 / 空串返回 None（按未配置处理）。"""
    raw = str(env.get(name, "") or "").strip()
    if not raw:
        return None
    try:
        value = float(raw)
    except ValueError:
        logger.warning("环境变量 %s 不是数字，已忽略: %s", name, raw)
        return None
    if value < 0:
        logger.warning("环境变量 %s 为负数，按未配置处理: %s", name, raw)
        return None
    return value


def resolve_budget_config(env: Mapping[str, str] | None = None) -> AgentBudgetConfig:
    """解析预算配置：环境变量优先，其次内置默认值。"""
    source = env if env is not None else os.environ
    token_raw = _read_number(source, "AGENT_DAILY_TOKEN_BUDGET")
    cost_raw = _read_number(source, "AGENT_DAILY_COST_BUDGET_CNY")
    if token_raw is None and cost_raw is None:
        return AgentBudgetConfig()
    token_budget = int(token_raw) if token_raw is not None else DEFAULT_DAILY_TOKEN_BUDGET
    cost_budget = float(cost_raw) if cost_raw is not None else DEFAULT_DAILY_COST_BUDGET_CNY
    return AgentBudgetConfig(
        daily_token_budget=max(0, token_budget),
        daily_cost_budget_cny=max(0.0, cost_budget),
        source="env",
    )


def _today() -> str:
    """自然日 key（服务端本地时区，与 .env 的 TZ 一致）。"""
    return date.today().isoformat()


class AgentBudgetService:
    """按用户累计当日用量并在超限时拒绝 LLM 兜底。"""

    def __init__(
        self,
        env: Mapping[str, str] | None = None,
        store: SharedStateStore | None = None,
    ) -> None:
        self._env = env
        self._store = store or MemoryStateStore()
        #: 当前生效配置（进程启动时解析一次；如需热更新可再调用 configure）
        self._config = resolve_budget_config(env)

    @property
    def shared(self) -> bool:
        return bool(getattr(self._store, "shared", False))

    # 配置
    @property
    def config(self) -> AgentBudgetConfig:
        return self._config

    def configure(self, config: AgentBudgetConfig) -> None:
        """替换预算配置（测试 / 运维热更新用）。"""
        self._config = config

    @property
    def env(self) -> Mapping[str, str]:
        return resolve_env(self._env)

    @staticmethod
    def _owner_key(owner: str) -> str:
        return str(owner or "").strip() or "anon"

    # 读写
    def _usage_of(self, owner: str) -> DailyUsage:
        """取（必要时新建 / 跨日重置）某用户的当天用量。"""
        key = self._owner_key(owner)
        today = _today()
        usage = DailyUsage.from_payload(self._store.get(STORE_NAMESPACE, key), today)
        if usage is not None:
            return usage
        if self._store.count(STORE_NAMESPACE) >= MAX_TRACKED_OWNERS:
            self._store.prune(STORE_NAMESPACE, MAX_TRACKED_OWNERS - 1)
        fresh = DailyUsage(day=today)
        self._store.set(STORE_NAMESPACE, key, fresh.to_payload())
        return fresh

    def check(self, owner: str) -> BudgetDecision:
        """检查是否还允许进入 LLM 兜底链路。"""
        cfg = self._config
        usage = self._usage_of(owner)
        if not cfg.enabled:
            return BudgetDecision(allowed=True)
        if cfg.daily_token_budget > 0 and usage.total_tokens >= cfg.daily_token_budget:
            return BudgetDecision(
                allowed=False,
                reason="token",
                used_tokens=usage.total_tokens,
                used_cost_cny=usage.cost_cny,
                token_budget=cfg.daily_token_budget,
                cost_budget_cny=cfg.daily_cost_budget_cny,
            )
        if cfg.daily_cost_budget_cny > 0 and usage.cost_cny >= cfg.daily_cost_budget_cny:
            return BudgetDecision(
                allowed=False,
                reason="cost",
                used_tokens=usage.total_tokens,
                used_cost_cny=usage.cost_cny,
                token_budget=cfg.daily_token_budget,
                cost_budget_cny=cfg.daily_cost_budget_cny,
            )
        return BudgetDecision(
            allowed=True,
            used_tokens=usage.total_tokens,
            used_cost_cny=usage.cost_cny,
            token_budget=cfg.daily_token_budget,
            cost_budget_cny=cfg.daily_cost_budget_cny,
        )

    def record(
        self,
        owner: str,
        *,
        prompt_tokens: int,
        completion_tokens: int,
        cost_cny: float,
    ) -> None:
        """累计一次 LLM 兜底对话的用量（只统计成功的上游调用）。

        用 ``mutate`` 做读改写：两个 worker 同时落账时不会互相覆盖（丢 token），
        否则日预算在并发下会长期偏低，等于放宽了额度。
        """
        key = self._owner_key(owner)
        today = _today()
        prompt = max(0, int(prompt_tokens))
        completion = max(0, int(completion_tokens))
        cost = max(0.0, float(cost_cny))

        def _apply(old: Any) -> tuple[dict[str, Any], None]:
            usage = DailyUsage.from_payload(old, today) or DailyUsage(day=today)
            usage.prompt_tokens += prompt
            usage.completion_tokens += completion
            usage.cost_cny += cost
            usage.llm_runs += 1
            return usage.to_payload(), None

        self._store.mutate(STORE_NAMESPACE, key, _apply)

    def snapshot(self, owner: str) -> dict[str, Any]:
        """当天用量快照（供 ping / 设置页展示）。"""
        usage = self._usage_of(owner)
        return {
            "day": usage.day,
            "promptTokens": usage.prompt_tokens,
            "completionTokens": usage.completion_tokens,
            "totalTokens": usage.total_tokens,
            "costCNY": round(usage.cost_cny, 6),
            "llmRuns": usage.llm_runs,
            "dailyTokenBudget": self._config.daily_token_budget,
            "dailyCostBudgetCNY": self._config.daily_cost_budget_cny,
            "budgetSource": self._config.source,
        }

    def reset(self, owner: str | None = None) -> None:
        """清空某用户（或全部）的当天用量（运维 / 测试用）。"""
        if owner is None:
            for key, _ in self._store.entries(STORE_NAMESPACE):
                self._store.delete(STORE_NAMESPACE, key)
            return
        self._store.delete(STORE_NAMESPACE, self._owner_key(owner))

    # 异步包装：共享状态库读写放到线程池，避免事件循环被 SQLite 阻塞。
    async def check_async(self, owner: str) -> BudgetDecision:
        return await asyncio.to_thread(self.check, owner)

    async def record_async(
        self,
        owner: str,
        *,
        prompt_tokens: int,
        completion_tokens: int,
        cost_cny: float,
    ) -> None:
        await asyncio.to_thread(
            self.record,
            owner,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            cost_cny=cost_cny,
        )

    async def snapshot_async(self, owner: str) -> dict[str, Any]:
        return await asyncio.to_thread(self.snapshot, owner)

    async def reset_async(self, owner: str | None = None) -> None:
        await asyncio.to_thread(self.reset, owner)


__all__ = [
    "DEFAULT_DAILY_COST_BUDGET_CNY",
    "DEFAULT_DAILY_TOKEN_BUDGET",
    "MAX_TRACKED_OWNERS",
    "STORE_NAMESPACE",
    "AgentBudgetConfig",
    "AgentBudgetService",
    "BudgetDecision",
    "DailyUsage",
    "resolve_budget_config",
]
