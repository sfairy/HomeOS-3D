"""配置分区与实体属性的取值助手。

三类「取到字典、否则空字典」的读取在多个域里被各写一份，判定相同但名字不同：

- 配置分区：``_section(raw, name)``（``modules/security/config.py`` 与
  ``modules/notifications/config_loader.py`` 各一份，逐字相同）
- 实体属性：``_attributes(entity)``（``modules/water/monitor.py`` 与
  ``modules/environment/iaq/monitor.py`` 各一份）
- 实例上的配置分区：``self._app_config.get("external" | "voice")`` 后同样判定
  （``awareness`` 与 ``environment/weather`` 各写了一份）

统一后「配置里写了非字典」只有一种处理：当成空分区。这比抛错更符合既有行为 ——
配置是用户可编辑的 JSON，写坏一节不应该让整个服务起不来。
"""

from __future__ import annotations

from typing import Any


def config_section(raw: dict[str, Any], name: str) -> dict[str, Any]:
    """取 ``raw[name]`` 且仅当它是字典；缺失或类型不符返回空字典。"""
    value = raw.get(name)
    return value if isinstance(value, dict) else {}


def entity_attributes(entity: dict[str, Any]) -> dict[str, Any]:
    """取 ``entity["attributes"]`` 且仅当它是字典；缺失或类型不符返回空字典。"""
    value = entity.get("attributes")
    return value if isinstance(value, dict) else {}


def pick_section(source: dict[str, Any], name: str) -> dict[str, Any]:
    """``config_section`` 的别名，用于「实例上的配置源」这类读起来不是 ``raw`` 的场合。

    保留独立名字只是为了让调用点读起来是「从这份配置里挑一节」，而不是「解析原始配置」；
    实现与 :func:`config_section` 相同。
    """
    return config_section(source, name)


__all__ = ["config_section", "entity_attributes", "pick_section"]
