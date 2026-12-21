"""Home Assistant 客户端异常层次（独立模块，避免 ``client`` ↔ ``service_retry`` 循环导入）。"""


class HAClientError(RuntimeError):
    pass


class HAAuthError(HAClientError):
    """凭据层面的失败：令牌无效 / 权限不足（HTTP 401/403、WS auth_invalid）。

    单独成类是为了让重连循环能区分「换令牌才有救」和「网络恢复就好」——两者的提示语
    与用户动作完全不同。继承 ``HAClientError``，既有的捕获点语义不变。
    """


class HAProtocolError(HAClientError):
    """协议层面的失败：对端答非所问（缺 auth_required、单条数据超限）。

    通常意味着地址指向的不是 HA 本体（反代登录页）或版本/配置不匹配，重试无用。
    """
