#!/usr/bin/env python3
"""app_config_write、config_env、public_config、http_validation 的业务自检（合并模块）。

由 4 个原 *_selftest.py 合并而来：app_config_write, config_env, public_config, http_validation。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _app_config_write() -> None:
    """配置写入面的结构性不变量。

    回归背景：``iaq`` 分区有默认值、有校验器、有真实消费者（环境监测），但漏在
    ``PUT /system/config`` 的顶层白名单里 —— 用户在设置页改空气质量阈值保存必然 400，
    而提示只说「分区不支持」。这种漏配没有任何静态检查能发现，只能靠人肉比对。

    这里把「每个默认分区都必须可写」变成一条断言，顺带确认写路径有并发锁
    （``asyncio.to_thread`` 并发调用同步 ``update`` 时，没有锁会互相覆盖）。
    """


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.settings.app_config.defaults import DEFAULT_APP_CONFIG
    from homeos.backend.api.modules.settings.app_config.service import AppConfigService
    from homeos.backend.api.modules.settings.routers.system_config import _UPDATE_SECTIONS


    def test_every_default_section_is_writable() -> None:
        missing = sorted(section for section in DEFAULT_APP_CONFIG if section not in _UPDATE_SECTIONS)
        check("每个默认分区都在更新白名单里", missing == [], str(missing))
        check("iaq 可写（曾漏配导致保存 400）", "iaq" in _UPDATE_SECTIONS)


    def test_write_path_has_lock() -> None:
        service = AppConfigService(lambda: None)
        lock = getattr(service, "_write_lock", None)
        check("写路径持锁", lock is not None and hasattr(lock, "__enter__"))
        # 断言之后显式收窄：``getattr`` 的返回值是 ``Any | None``，直接 ``with lock`` 会被静态检查判成「可能对 None 用 with」。
        assert lock is not None
        # 可重入：update 内部会再进一次（_update_locked 里调用别的写辅助）
        with lock, lock:
            acquired = True
        check("写锁可重入", acquired)


    def main() -> int:
        test_every_default_section_is_writable()
        test_write_path_has_lock()
        report("配置写入不变量")
        return 0
    main()


def _config_env() -> None:
    """环境变量容错自检：一个拼错的数值变量不能让服务起不来。

    ## 为什么需要它

    ``config.load_settings`` 与 ``platform.security.auth_context`` 都读过数值环境变量。
    直接写 ``int(os.getenv(...))`` / ``float(os.getenv(...))``、又在**模块导入期**求值是危险的：
    把 ``HA_REQUEST_TIMEOUT_SECONDS`` 写成 ``10s`` 之类的笔误，得到的是
    「进程启动失败 + 一条与变量名无关的 ValueError」，现场只能逐行排查。

    本自检钉住三条口径：

    1. 合法值照常生效（修复不能把正常配置也一起吃掉）；
    2. 非法值回落默认值，不抛异常；
    3. 越界值被夹到允许区间内（超时 / 体积上限不允许被配成 0 或天文数字）。
    """


    import os
    from collections.abc import Generator
    from contextlib import contextmanager

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api import config as app_config


    @contextmanager
    def env(**values: str | None) -> Generator[None]:
        """临时设置环境变量（``None`` 表示删除），退出时恢复原值。

        返回注解用 ``Generator`` 而不是 ``Iterator``：``@contextmanager`` 只接受生成器
        函数，标成 ``Iterator`` 是 pyright 眼里的过宽声明（该写法也已弃用）。
        """
        saved = {key: os.environ.get(key) for key in values}
        try:
            for key, value in values.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
            yield
        finally:
            for key, value in saved.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value


    def test_valid_values_apply() -> None:
        with env(HOMEOS_TEST_TIMEOUT="12.5", HOMEOS_TEST_SIZE="2048"):
            check(
                "合法浮点生效",
                app_config._environment_float("HOMEOS_TEST_TIMEOUT", 10.0, minimum=0.5, maximum=300.0) == 12.5,
            )
            check(
                "合法整数生效",
                app_config._environment_int("HOMEOS_TEST_SIZE", 1, minimum=1, maximum=4096) == 2048,
            )


    def test_invalid_values_fall_back() -> None:
        with env(HOMEOS_TEST_TIMEOUT="10s", HOMEOS_TEST_SIZE="2mb"):
            check(
                "非法浮点回落默认值",
                app_config._environment_float("HOMEOS_TEST_TIMEOUT", 10.0, minimum=0.5, maximum=300.0) == 10.0,
            )
            check(
                "非法整数回落默认值",
                app_config._environment_int("HOMEOS_TEST_SIZE", 1, minimum=1, maximum=4096) == 1,
            )


    def test_out_of_range_is_clamped() -> None:
        with env(HOMEOS_TEST_TIMEOUT="0", HOMEOS_TEST_SIZE="999999999"):
            check(
                "浮点低于下界被夹到最小值",
                app_config._environment_float("HOMEOS_TEST_TIMEOUT", 10.0, minimum=0.5, maximum=300.0) == 0.5,
            )
            check(
                "整数超过上界被夹到最大值",
                app_config._environment_int("HOMEOS_TEST_SIZE", 1, minimum=1, maximum=4096) == 4096,
            )


    def test_missing_values_use_default() -> None:
        with env(HOMEOS_TEST_TIMEOUT=None, HOMEOS_TEST_SIZE=None):
            check(
                "缺失浮点用默认值",
                app_config._environment_float("HOMEOS_TEST_TIMEOUT", 7.0, minimum=0.5, maximum=300.0) == 7.0,
            )
            check(
                "缺失整数用默认值",
                app_config._environment_int("HOMEOS_TEST_SIZE", 3, minimum=1, maximum=4096) == 3,
            )


    def test_session_cache_ttl_is_tolerant() -> None:
        """``auth_context`` 的缓存 TTL 在模块导入期求值，读坏值不得抛异常。"""
        from homeos.backend.api.platform.security import auth_context

        with env(HOMEOS_AUTH_CACHE_SECONDS="not-a-number"):
            check("非法 TTL 回落 2 秒", auth_context._session_cache_ttl() == 2.0)
        with env(HOMEOS_AUTH_CACHE_SECONDS="-5"):
            check("负数 TTL 夹到 0", auth_context._session_cache_ttl() == 0.0)
        with env(HOMEOS_AUTH_CACHE_SECONDS="3.5"):
            check("合法 TTL 生效", auth_context._session_cache_ttl() == 3.5)
        with env(HOMEOS_AUTH_CACHE_SECONDS=None):
            check("缺失 TTL 用默认值", auth_context._session_cache_ttl() == 2.0)


    def main() -> int:
        test_valid_values_apply()
        test_invalid_values_fall_back()
        test_out_of_range_is_clamped()
        test_missing_values_use_default()
        test_session_cache_ttl_is_tolerant()
        report("环境变量容错")
        return 0
    main()


def _public_config() -> None:
    """公开配置自检：免鉴权的 ``/api/v1/system/config/public`` 不得下发任何凭据。

    背景：``PUBLIC_CONFIG_SECTIONS`` 把 ``voice`` 当成「可公开」分区，而 ``get_public()``
    直接 ``deepcopy`` 了整段配置 —— ``voice.ttsApiKey``（供应商凭据，可被直接计费）与
    ``voice.ttsApiBase``（内网地址）因此对任何能连到端口的人可见。管理员 GET 走的
    ``get_all()`` 有脱敏，公开接口绕过了它。

    本自检钉住三件事：

    - 公开载荷里不再出现 ``ttsApiKey`` / ``ttsApiBase``，且原文不出现在序列化结果里；
    - 只暴露 ``ttsConfigured`` 布尔值（配置有没有配好），不暴露值本身；
    - 兜底脱敏生效：将来分区的任意 password/token/secret/apiKey/webhook 一类键都会被遮蔽。

    用法：
        node ops/shared/py.mjs ops/checks/selftests/public_config_selftest.py
    """


    import json
    import re

    from ops.checks.selftests._selftest_harness import CHECKS, check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.settings.app_config.constants import CONFIG_MASK_PLACEHOLDER
    from homeos.backend.api.modules.settings.app_config.service import AppConfigService

    SENSITIVE_FIELD_RE = re.compile(r"password|token|secret|apikey|webhook|key$", re.IGNORECASE)

    SECRET_KEY = "sk-live-should-never-leak-9f2a"  # noqa: S105 — 自检假数据，验证脱敏不外泄
    SECRET_BASE = "http://10.9.8.7:8080/v1"  # noqa: S105 — 自检假数据，验证脱敏不外泄
    SECRET_WEBHOOK = "https://hooks.example.invalid/T000/B000/abcdef"  # noqa: S105 — 自检假数据，验证脱敏不外泄


    def _service_with(voice_patch: dict, voice_commands: list | None = None) -> AppConfigService:
        """只构造内存态服务：``get_public`` 不碰 DB。"""
        service = AppConfigService(session_factory=lambda: None)
        voice = service._config.setdefault("voice", {})
        voice.update(voice_patch)
        if voice_commands is not None:
            service._config["voiceCommands"] = voice_commands
        return service


    def test_voice_secrets_not_public() -> None:
        service = _service_with(
            {
                "ttsApiKey": SECRET_KEY,
                "ttsApiBase": SECRET_BASE,
                "ttsWorkspaceId": "llm-workspace-123",
                "ttsEngine": "aliyun",
                "ttsVoice": "anyuqing_v3.1",
            },
            voice_commands=[{"label": "开灯", "webhook": SECRET_WEBHOOK}],
        )
        payload = service.get_public()
        voice = payload.get("voice") or {}
        serialized = json.dumps(payload, ensure_ascii=False)

        check("公开配置: 不含 ttsApiKey 键", "ttsApiKey" not in voice)
        check("公开配置: 不含 ttsApiBase 键", "ttsApiBase" not in voice)
        check("公开配置: 不含 ttsWorkspaceId 键", "ttsWorkspaceId" not in voice)
        check("公开配置: 原文不出现", SECRET_KEY not in serialized and SECRET_BASE not in serialized)
        check("公开配置: 业务空间原文不出现", "llm-workspace-123" not in serialized)
        check("公开配置: webhook 原文不出现", SECRET_WEBHOOK not in serialized)
        check("公开配置: ttsConfigured 为 True", voice.get("ttsConfigured") is True)
        # 公开分区里仍有前端需要的字段（避免为了脱敏把功能删掉）
        check("公开配置: 保留 ttsEngine", voice.get("ttsEngine") == "aliyun")
        check("公开配置: 保留 ttsVoice", voice.get("ttsVoice") == "anyuqing_v3.1")


    def test_empty_key_reports_not_configured() -> None:
        service = _service_with({"ttsApiKey": "", "ttsApiBase": ""})
        voice = service.get_public().get("voice") or {}
        check("公开配置: 空密钥时 ttsConfigured 为 False", voice.get("ttsConfigured") is False)


    def test_mask_fallback_covers_future_keys() -> None:
        service = _service_with({"ttsApiKey": SECRET_KEY})
        # 模拟将来有人在公开分区里加了新的凭据字段
        service._config["frontend"]["futureAccessToken"] = "tok_abc123"
        service._config["ui"]["webhookUrl"] = SECRET_WEBHOOK
        payload = service.get_public()
        frontend = payload.get("frontend") or {}
        ui = payload.get("ui") or {}
        check("兜底脱敏: token 类键被遮蔽", frontend.get("futureAccessToken") == CONFIG_MASK_PLACEHOLDER)
        check("兜底脱敏: webhook 类键被遮蔽", ui.get("webhookUrl") == CONFIG_MASK_PLACEHOLDER)
        check("兜底脱敏: 原文不出现", "tok_abc123" not in json.dumps(payload, ensure_ascii=False))


    def test_no_sensitive_value_survives_anywhere() -> None:
        service = _service_with(
            {"ttsApiKey": SECRET_KEY, "ttsApiBase": SECRET_BASE},
            voice_commands=[{"label": "播报", "secret": "s3cr3t", "apiKey": "k-123"}],
        )
        payload = service.get_public()

        def walk(node, path="") -> None:
            if isinstance(node, dict):
                for key, value in node.items():
                    key_text = str(key)
                    if (
                        SENSITIVE_FIELD_RE.search(key_text)
                        and isinstance(value, str)
                        and value
                        and value != CONFIG_MASK_PLACEHOLDER
                    ):
                        raise AssertionError(f"敏感键未被脱敏：{path}.{key_text}={value!r}")
                    walk(value, f"{path}.{key_text}")
            elif isinstance(node, list):
                for index, item in enumerate(node):
                    walk(item, f"{path}[{index}]")

        walk(payload)
        CHECKS.append("公开配置: 递归扫描无未脱敏敏感值")


    def main() -> int:
        test_voice_secrets_not_public()
        test_empty_key_reports_not_configured()
        test_mask_fallback_covers_future_keys()
        test_no_sensitive_value_survives_anywhere()
        report("公开配置")
        return 0
    main()


def _http_validation() -> None:
    """校验错误文案自检：**用户看到的必须是中文**。

    ## 为什么需要它

    ``RequestValidationError`` 的 ``msg`` 来自 pydantic，天生是英文
    （``String should have at least 1 character``）。前端只读信封里的 ``message``，
    后端原样透出时中文界面就会弹一句英文 —— 实测登录框填了空密码就出现过
    ``password: String should have at least 1 character``。

    ``bootstrap/exception_handlers`` 现在统一走 ``diagnostics.validation_reason`` 收敛文案。
    本自检钉住三条口径：

    1. 任何 pydantic 校验错误都必须落成中文（不允许整句英文透出）；
    2. 字段名用中文标签（``password`` → 密码），不把 ``body`` 这类位置前缀拼进句子；
    3. 长度限制要带上具体数字（「至少需要 8 个字符」），别只写「长度不足」。

    用法：
        node ops/shared/py.mjs ops/checks/selftests/http_validation_selftest.py
    """


    import re

    from pydantic import BaseModel, Field, field_validator, model_validator

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.platform.http.diagnostics import validation_reason

    CJK = re.compile(r"[\u4e00-\u9fff]")
    ASCII_SENTENCE = re.compile(r"[A-Za-z]{4,}(?:\s+[A-Za-z]{4,}){2,}")


    class LoginRequest(BaseModel):
        """与 ``api.schemas.auth.LoginRequest`` 同形（空密码就是这次线上文案的来源）。"""

        username: str = Field(min_length=1, max_length=255)
        password: str = Field(min_length=1, max_length=256)


    class PasswordChange(BaseModel):
        """带模型级校验的请求：验证「无字段位置」的文案不会被拼成「请求参数…」。"""

        new_password: str = Field(min_length=8)
        confirm: str = Field(min_length=8)

        @model_validator(mode="after")
        def validate_change(self) -> PasswordChange:
            if self.new_password != self.confirm:
                raise ValueError("两次输入的新密码不一致。")
            return self


    class PolicyRequest(BaseModel):
        """字段级自定义校验：业务中文不该被字段标签再前缀一次。"""

        password: str = Field(min_length=8)

        @field_validator("password")
        @classmethod
        def validate_policy(cls, value: str) -> str:
            if not re.search(r"\d", value):
                raise ValueError("密码至少 8 位，且须同时包含字母和数字")
            return value


    def message_of(builder) -> str:
        try:
            builder()
        except ValueError as error:  # pydantic.ValidationError 是 ValueError 子类
            errors = getattr(error, "errors", None)
            if callable(errors):
                return validation_reason(errors())
        raise AssertionError("构造的请求体没有触发校验失败，用例本身失效")


    def test_empty_password_is_chinese() -> None:
        """线上复现：空密码必须是中文，且带上具体长度。"""
        message = message_of(lambda: LoginRequest(username="admin", password=""))
        check("空密码错误是中文", bool(CJK.search(message)), message)
        check("不再出现 pydantic 英文原文", "String should have at least" not in message, message)
        check("字段名用中文标签", "密码" in message, message)
        check("不暴露 body 前缀", "body" not in message, message)
        check("带具体长度限制", "1 个字符" in message, message)


    def test_multi_field_joined() -> None:
        message = message_of(lambda: LoginRequest(username="", password=""))
        check("多字段各自给中文", message.count("至少需要") == 2, message)
        check("多字段用分号拼接", "；" in message, message)


    def test_model_level_message_not_prefixed() -> None:
        message = message_of(lambda: PasswordChange(new_password="a" * 8, confirm="b" * 8))
        check("模型级中文原样透出", message == "两次输入的新密码不一致。", message)
        check("不出现「请求参数」前缀", "请求参数" not in message, message)


    def test_field_level_chinese_not_duplicated() -> None:
        weak = "abcdefgh"  # 不含数字：触发口令策略校验
        message = message_of(lambda: PolicyRequest(password=weak))
        check("字段级中文不重复前缀", message.startswith("密码至少 8 位"), message)
        check("不出现「密码密码」", "密码密码" not in message, message)


    def test_length_and_type_reasons() -> None:
        long_username = "a" * 300
        short_password = "x"  # noqa: S105 — 自检假数据，仅测长度校验
        long_message = message_of(lambda: LoginRequest(username=long_username, password=short_password))
        check("超长给出上限", "255 个字符" in long_message, long_message)
        check("超长是中文", bool(CJK.search(long_message)), long_message)
        # 英文整句透出是这次回归的根因：任何一条都不能留下连续英文单词
        blank_password = ""
        for message in (long_message, message_of(lambda: LoginRequest(username="a", password=blank_password))):
            check("没有整句英文残留", not ASCII_SENTENCE.search(message), message)


    def main() -> int:
        test_empty_password_is_chinese()
        test_multi_field_joined()
        test_model_level_message_not_prefixed()
        test_field_level_chinese_not_duplicated()
        test_length_and_type_reasons()
        report("校验文案")
        return 0
    main()


def main() -> int:
    _app_config_write()
    _config_env()
    _public_config()
    _http_validation()
    report("配置与校验")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
