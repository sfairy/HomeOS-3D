"""客服邮箱配置常量（契约层，供数据库模型与站点配置读取）。"""

from __future__ import annotations

import os

#: 新建站点写入的默认客服邮箱。默认值只是占位，商用前务必替换。
DEFAULT_SUPPORT_EMAIL = (os.getenv("STORE_SUPPORT_EMAIL") or "").strip() or "156120718@qq.com"