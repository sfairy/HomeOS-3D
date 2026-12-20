"""能耗报表纯规则：短标签、四舍五入与候选实体筛选（只依赖 platform / contracts）。"""

from __future__ import annotations

from .event_log import normalize_energy_range, round_hundredths


def format_short_label(value: str) -> str:
    """图表短标签（``2026-01-21`` → ``1/21``）。"""
    parts = value.split("-")
    if len(parts) == 3:
        return f"{int(parts[1])}/{int(parts[2])}"
    return value


__all__ = ["format_short_label", "normalize_energy_range", "round_hundredths"]
