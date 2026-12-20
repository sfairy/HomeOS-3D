"""3D 增量包的配置契约，独立于面板弹窗 schema。

分区校验实现见 ``config_sections_*.py``，上下文与共享原语见 ``config_ctx.py``。
保存路径的**结构化诊断**（按分区回报失败原因）见 ``config_diagnostics.py``。
"""
from .config_diagnostics import configured_validate_config


def validate_config(properties: dict, *, findings: list[dict] | None = None) -> None:
    """校验 3D 增量配置：任一处不合规即抛 422（分区实现见 ``config_sections_*.py``）。

    统一走 ``config_diagnostics.configured_validate_config``：错误码固定为
    ``INTERACTION3D_CONFIG_INVALID``，并把失败分区放进响应头，便于前端定位。
    """
    configured_validate_config(properties, findings=findings)


