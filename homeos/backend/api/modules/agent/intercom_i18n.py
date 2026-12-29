"""音箱播报 / 跨房传话的多语言前缀配置（对齐上游 ``getSpeakerAnnounceI18n``）。

独立于 ``runtime.lang_templates`` 放置，避免 ``policy`` / ``tools`` 与 ``runtime`` 之间形成子包导入环；
``runtime.lang_templates`` 仍 re-export 同名符号以保持既有调用路径。
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field


@dataclass(frozen=True)
class SpeakerAnnounceI18n:
    """音箱播报前缀 / TTS 语言配置（对齐上游 ``getSpeakerAnnounceI18n``）。"""

    wire_lang: str
    reminder_prefix: str
    #: 传话前缀构造器：有来源标签时「XX喊话」，否则「家庭广播」
    intercom_prefix: Callable[[str | None], str] = field(repr=False)


def get_speaker_announce_i18n(lang: str | None = None) -> SpeakerAnnounceI18n:
    """按语言返回提醒前缀 / 传话前缀 / wireLang 三套文案。"""
    normalized = (lang or "zh-CN").strip().lower()
    if normalized.startswith("en"):
        return SpeakerAnnounceI18n(
            wire_lang="en",
            reminder_prefix="Reminder",
            intercom_prefix=lambda from_label: (
                f"Message from {from_label}" if from_label else "Household announcement"
            ),
        )
    if normalized in ("zh-tw", "zh-hk") or "hant" in normalized:
        return SpeakerAnnounceI18n(
            wire_lang="zh-TW",
            reminder_prefix="定時提醒",
            intercom_prefix=lambda from_label: (f"{from_label}喊話" if from_label else "家庭廣播"),
        )
    return SpeakerAnnounceI18n(
        wire_lang="zh-CN",
        reminder_prefix="定时提醒",
        intercom_prefix=lambda from_label: (f"{from_label}喊话" if from_label else "家庭广播"),
    )


__all__ = ["SpeakerAnnounceI18n", "get_speaker_announce_i18n"]
