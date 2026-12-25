"""全量对账的「变更追踪」数据结构：快照窗口内并发到达的实时变更合并容器。

从 ``service_sync.py`` 拆出：``CatalogFetchChanges`` 是纯数据结构（不含任何
SQL / 网络行为），被 ``service_sync``（抓取窗口）与 ``service_live``
（实时事件回填快照）两侧共同引用，独立成文件后两侧共享同一个定义。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class CatalogFetchChanges:
    """一次目录/状态抓取窗口内并发到达的实时变更。

    全量快照可能持续数秒，期间的注册表事件、状态属性变更（名称/图标）和实体出现
    都必须合并进这次抓取的结果，否则快照会把更新后的目录回退成旧值。
    """

    present_entities: set[str] | None = None
    entities: set[str] = field(default_factory=set)
    devices: set[str] = field(default_factory=set)
    areas: set[str] = field(default_factory=set)
    state_metadata: dict[str, dict[str, Any]] = field(default_factory=dict)
    applying_full_snapshot: bool = False
    snapshot_ids: set[str] = field(default_factory=set)