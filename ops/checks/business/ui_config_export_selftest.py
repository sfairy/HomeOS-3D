#!/usr/bin/env python3
"""``/config/all/export`` 必须脱敏。

回归背景：这是任何登录会话都能调用的「备份全部配置」入口。早期实现直接返回
``_record(config)``，未过 ``mask_layout`` —— 与同文件里 ``get_config`` / 保存响应
两条路径口径不一致，等于一次性送出所有方案的 agent ``apiKey`` / SMTP 密码 /
VAPID 私钥 / 企微密钥 / 媒体令牌。

这里用最小替身（假 session + SimpleNamespace 行）验证：
- 默认导出里密钥是占位符（不等于原值）；
- ``mask_secrets=False`` 才给出原值（供内部管理员路径，不对外暴露）。
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from types import SimpleNamespace

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.ui_config.service import UiConfigService

SECRET = 'sk-live-should-never-leak-0123456789'


class _FakeResult:
    def __init__(self, rows):
        self._rows = rows

    def scalars(self):
        return self

    def all(self):
        return self._rows


class _FakeSession:
    def __init__(self, rows):
        self._rows = rows

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False

    def execute(self, *_args, **_kwargs):
        return _FakeResult(self._rows)


def _row(project_id: str, layout: dict) -> SimpleNamespace:
    now = datetime(2026, 1, 1, tzinfo=UTC)
    return SimpleNamespace(
        id='row-' + project_id,
        project_id=project_id,
        layout=json.dumps(layout, ensure_ascii=False),
        created_at=now,
        updated_at=now,
    )


def _service(rows) -> UiConfigService:
    return UiConfigService(lambda: _FakeSession(rows), app_config=None)


def test_export_masks_secrets() -> None:
    rows = [
        _row('default', {'agentConfig': {'apiKey': SECRET}, 'mediaConfig': {'maToken': SECRET}}),
        _row('other', {'agentConfig': {'apiKey': SECRET}}),
    ]
    exported = _service(rows).export_all_configs()
    check('导出包含全部方案', len(exported) == 2)
    leaked = SECRET in json.dumps(exported, ensure_ascii=False)
    check('默认导出不含明文密钥', not leaked)
    agent_key = exported[0]['layout'].get('agentConfig', {}).get('apiKey')
    check('apiKey 被替换为占位符', bool(agent_key) and agent_key != SECRET)


def test_export_unmasked_opt_in() -> None:
    """显式 ``mask_secrets=False`` 仍能拿到原值（供内部管理员路径复用）。"""
    rows = [_row('default', {'agentConfig': {'apiKey': SECRET}})]
    exported = _service(rows).export_all_configs(mask_secrets=False)
    check('显式关闭脱敏才给原值', SECRET in json.dumps(exported, ensure_ascii=False))


def main() -> int:
    test_export_masks_secrets()
    test_export_unmasked_opt_in()
    report('配置导出脱敏')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
