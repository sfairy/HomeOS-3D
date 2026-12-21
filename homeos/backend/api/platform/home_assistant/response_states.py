"""HA 服务调用响应体的实体状态遍历。

``POST /api/services/*`` 对不可用实体同样返回 200，只是把该实体跳过；响应体是「受本次调用
影响的实体」状态列表，元素可能平铺、也可能包在 ``states`` / ``changed_states`` 里（视 HA 版本
与调用形态而定）。判定「这条调用是否真的生效」必须能同时处理这两种形状。

调用成功与否的分界就靠它：找到目标实体 → 看它的 state 是否变成期望值。所以这里的遍历
必须容忍任意深度嵌套，不能只查一层。

放在 ``platform/home_assistant``（HA 协议面）而不是任一领域：``modules/home_assistant/ha`` 的客户端与
``modules/gateway`` 的后置校验都要用它，谁作出处都会让另一侧产生跨域反向依赖 ——
那正是 ``check:import-cycles`` 拦下的新增环。
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

__all__ = ["iter_response_states"]


def iter_response_states(value: Any) -> Iterator[dict[str, Any]]:
    """递归产出响应体里所有「像实体状态」的字典。

    判定「像」的条件是含 ``entity_id`` 或 ``state`` —— HA 的实体状态必然至少带其一，
    而包裹层（``{"states": [...]}``）两者都没有，天然被跳过。
    """
    if isinstance(value, list):
        for item in value:
            yield from iter_response_states(item)
    elif isinstance(value, dict):
        for key in ("states", "changed_states"):
            nested = value.get(key)
            if isinstance(nested, list):
                yield from iter_response_states(nested)
        if "entity_id" in value or "state" in value:
            yield value
