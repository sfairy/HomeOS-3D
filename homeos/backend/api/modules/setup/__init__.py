"""首装向导域导出（对齐 ``modules/system/setup`` 与 ``@homeos/shared/setup``）。

对外只暴露向导服务（bootstrap 注入用）；绑定缺口 / 能源配置等纯函数按职责
分布在本包 ``account_binding`` / ``energy_config`` / ``hazard_config`` /
``binding_gaps`` / ``wizard_service`` 模块中，按需直接从子模块导入。
"""

from __future__ import annotations

from .wizard_service import SetupWizardService

__all__ = [
    "SetupWizardService",
]