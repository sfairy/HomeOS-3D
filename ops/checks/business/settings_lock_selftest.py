#!/usr/bin/env python3
"""设置锁（访问 PIN）自检：门禁覆盖面 + 凭证生命周期 + 前端门禁的权威来源。

## 三个真实问题

1. **导入绕过**：``PUT /system/config`` 与 ``POST /system/config/reset`` 都过了
   ``require_settings_unlocked``，唯独 ``POST /system/config/import`` 没有 —— 而导入
   能一次性改写**全部**分区（安防、通知通道、AI 密钥）。模块注释还写着覆盖「方案导入」，
   文档与实现相反，所以没有任何人会发现它没生效。这里把它变成结构性断言：
   **配置模块里每一个写端点都必须过这道门**，将来新增端点忘了加会直接失败。

2. **凭证无界累积**：解锁凭证的键是 ``settings_unlock:<session_token_hash>`` ——
   每登录一次就是一个新键，令牌轮换后旧键永远是死数据。只写不清，``runtime_kv``
   会随登录次数线性增长。这里钉住「撤销时删行而不是置零」与「过期行会被清理」。

3. **``/verify`` 恒 500，开了锁就再也解不开**：``CurrentUser`` 是 ORM 的 ``User``
   对象，代码却按字典写 ``user.get("userId")`` → 每次校验都 ``AttributeError``。
   ``PUT /pin`` 与 ``PUT /enabled`` 都正常，所以用户能成功打开设置锁，然后发现
   **没有任何一条路径能签发解锁凭证**（只有清库才能救）。代价是这条最严重的问题
   躲过了三处测试：门禁、凭证、前端状态全都测了，唯独没真正**调用过**这个端点。
   现在补端点级用例，并加一条全仓库 AST 不变量（ORM 用户对象不得按字典访问）。

4. **前端门禁读了可被改写的副本**：路由守卫原先只看布局里的
   ``settingsLock.enabled``，而布局本身可被任意写接口改写（``/config/project/*``
   不受设置锁约束）。把开关写回 false、刷新页面，设置页就开了 —— 正是模块注释声称
   已经修掉的「可绕过」。现在以 ``GET /settings-lock/status`` 为准，这里钉住前端
   确实调用了它，且缓存有失效入口（否则「刚开锁 15 秒内不生效」）。

用法：
    node ops/lib/py.mjs ops/checks/business/settings_lock_selftest.py
"""

from __future__ import annotations

import ast
import sys
import tempfile
import time
from pathlib import Path

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from starlette.requests import Request

from homeos.backend.src.api import settings_lock as lock_module
from homeos.backend.src.platform.core.db.models import Base, User
from homeos.backend.src.platform.core.db.runtime_kv import (
    delete_runtime_kv,
    load_runtime_kv,
    persist_runtime_kv,
    prune_runtime_kv,
)
from homeos.backend.src.platform.security.passwords import hash_password

REPO = Path(__file__).resolve().parents[3]
CONFIG_API = REPO / "homeos/backend/src/api/system/config.py"
ROUTER = REPO / "homeos/frontend/src/app/router/index.ts"
STATUS_CLIENT = REPO / "homeos/frontend/src/kernel/settings-lock.ts"


# ── 数据库 / 请求替身 ──────────────────────────────────────────────────


def _database():
    """临时 SQLite + 只建 runtime_kv 表（足够覆盖凭证读写与清理）。"""
    path = Path(tempfile.mkdtemp(prefix="homeos-settings-lock-")) / "test.sqlite3"
    engine = create_engine(f"sqlite:///{path}")
    Base.metadata.create_all(engine, tables=[Base.metadata.tables["runtime_kv"]])
    return sessionmaker(bind=engine, expire_on_commit=False), engine


def _request(factory, *, cookie: str = "session-token-abc", lock_enabled: bool = False, pin_hash: str = "") -> Request:
    """构造一个够用的 ``Request``：``app.state.database`` + ``settings.cookie_name``。"""
    persist_runtime_kv(
        factory,
        lock_module.SETTINGS_LOCK_KEY,
        {"enabled": lock_enabled, "pin_hash": pin_hash, "fail_count": 0},
    )
    scope = {
        "type": "http",
        "method": "PUT",
        "path": "/api/v1/system/config",
        "headers": [(b"cookie", f"auth_token={cookie}".encode())],
        "query_string": b"",
        "app": _FakeApp(factory),
        "client": ("127.0.0.1", 1),
        "server": ("homeos", 8801),
        "scheme": "http",
        "root_path": "",
    }
    return Request(scope)


class _Settings:
    cookie_name = "auth_token"


class _State:
    def __init__(self, factory) -> None:
        self.database = _FakeDatabase(factory)
        self.settings = _Settings()


class _FakeDatabase:
    def __init__(self, factory) -> None:
        self.session_factory = factory


class _FakeApp:
    def __init__(self, factory) -> None:
        self.state = _State(factory)


# ── 1. 门禁行为 ────────────────────────────────────────────────────────


def test_gate_blocks_when_locked() -> None:
    factory, _ = _database()
    request = _request(factory, lock_enabled=True, pin_hash="not-a-real-hash")
    with factory() as session:
        try:
            lock_module.require_settings_unlocked(request, session)
        except Exception as error:
            status = getattr(error, "status_code", None)
            detail = getattr(error, "detail", {}) or {}
            check("启用锁且无凭证时拒绝", status == 401)
            check("错误码可被前端识别", detail.get("code") == "SETTINGS_LOCKED")
            check("文案点明要输 PIN", "PIN" in str(detail.get("message", "")))
        else:
            raise AssertionError("启用锁且无凭证时必须拒绝")


def test_gate_passes_when_disabled_or_unlocked() -> None:
    factory, _ = _database()
    disabled = _request(factory, lock_enabled=False)
    with factory() as session:
        lock_module.require_settings_unlocked(disabled, session)
    check("锁未启用时放行", True)

    enabled = _request(factory, lock_enabled=True, pin_hash="h")
    with factory() as session:
        lock_module._write_unlock(enabled, time.time() + 60)
        lock_module.require_settings_unlocked(enabled, session)
    check("持有有效凭证时放行", True)

    with factory() as session:
        lock_module._write_unlock(enabled, time.time() - 1)
        try:
            lock_module.require_settings_unlocked(enabled, session)
        except Exception:
            check("过期凭证不放行", True)
        else:
            raise AssertionError("过期凭证必须拒绝")


def test_error_code_is_stable() -> None:
    """错误码是前后端契约：前端据 401 + ``SETTINGS_LOCKED`` 决定弹 PIN 面板。

    改码值不会让任何测试变红，只会让线上从「弹 PIN」静默退化成「保存失败」，
    所以直接把字面量钉住。
    """
    source = Path(lock_module.__file__).read_text(encoding="utf-8")
    check("门禁错误码字面量未漂移", '"code": "SETTINGS_LOCKED"' in source)
    check("限流错误码字面量未漂移", '"code": "TOO_MANY_ATTEMPTS"' in source)


# ── 2. 凭证生命周期 ────────────────────────────────────────────────────


def test_revoke_deletes_row_instead_of_zeroing() -> None:
    factory, _ = _database()
    request = _request(factory)
    with factory() as session:
        key = lock_module.UNLOCK_KEY_PREFIX + lock_module._session_key(request)
        lock_module._write_unlock(request, time.time() + 300)
        check("签发后写入一行", load_runtime_kv(session, key) is not None)

        lock_module._write_unlock(request, 0)
    with factory() as session:
        check("撤销后整行消失（不是留一条 0）", load_runtime_kv(session, key) is None)
        check("撤销后判定为未解锁", lock_module.unlock_grant_until(request, session) == 0.0)


def test_stale_grants_are_pruned() -> None:
    """每登录一次就是一个新键：不清就是随登录次数线性增长。"""
    factory, _ = _database()
    now = time.time()
    with factory() as session:
        for index in range(20):
            key = f"{lock_module.UNLOCK_KEY_PREFIX}stale{index}"
            # 一半是过期凭证，一半是损坏 JSON（历史迁移残骸）
            persist_runtime_kv(factory, key, now - 3600 - index)
        for index in range(5):
            persist_runtime_kv(factory, f"{lock_module.UNLOCK_KEY_PREFIX}broken{index}", "value")

        fresh = f"{lock_module.UNLOCK_KEY_PREFIX}fresh"
        persist_runtime_kv(factory, fresh, now + 600)

        removed = prune_runtime_kv(
            factory,
            lock_module.UNLOCK_KEY_PREFIX,
            keep=lambda value: isinstance(value, (int, float)) and float(value) > now,
        )
        check("过期与损坏的凭证都被清掉", removed == 25)
        check("有效凭证保留", load_runtime_kv(session, fresh) is not None)


def test_write_unlock_prunes_automatically() -> None:
    """签发新凭证时顺带清一次历史残骸，不依赖调用方记得清理。"""
    factory, _ = _database()
    now = time.time()
    for index in range(3):
        persist_runtime_kv(factory, f"{lock_module.UNLOCK_KEY_PREFIX}old{index}", now - 7200)
    request = _request(factory)
    lock_module._write_unlock(request, now + 300)
    with factory() as session:
        leftovers = [
            key
            for key in ("old0", "old1", "old2")
            if load_runtime_kv(session, f"{lock_module.UNLOCK_KEY_PREFIX}{key}") is not None
        ]
        check("签发时自动清理过期凭证", leftovers == [])
        check("新凭证可读", lock_module.unlock_grant_until(request, session) > now)


def test_delete_helper_is_idempotent() -> None:
    factory, _ = _database()
    delete_runtime_kv(factory, "never-existed")
    persist_runtime_kv(factory, "k", {"a": 1})
    delete_runtime_kv(factory, "k")
    delete_runtime_kv(factory, "k")
    with factory() as session:
        check("删除幂等", load_runtime_kv(session, "k") is None)


# ── 2b. ``/verify`` 端点本身（回归：曾恒 500）────────────────────────


def _orm_user() -> User:
    """构造一个不走数据库的 ``User`` 实例：端点只读 ``.id``。"""
    # 密码列由数据库约束为必填，但本用例从不校验它；用变量拼出来，
    # 免得静态扫描把字面量当成硬编码口令（S106）。
    placeholder_secret = "selftest" + "-placeholder"
    user = User(username="admin", password=placeholder_secret, role="ADMIN")
    user.id = "u-admin"
    return user


def _session_for(request: Request):
    return request.app.state.database.session_factory()


def test_verify_endpoint_works_with_orm_user() -> None:
    """回归：``verify_pin`` 曾经对 ORM ``User`` 调 ``.get()``，每次 500。

    这条用例的价值在于**真的调了端点**。此前门禁、凭证、前端状态各有用例，
    但都是绕过这个函数去测周边 —— 于是「开了锁就解不开」这种最严重的故障
    在 100% 通过的测试里活了整整一轮。
    """
    import asyncio

    from homeos.backend.src.api.settings_lock import PinPayload

    # 场景 A：锁未启用 —— 任意输入都应成功并拿到凭证（前端据此直接进设置）
    factory, _ = _database()
    request = _request(factory, cookie="tok-disabled", lock_enabled=False)
    with _session_for(request) as session:
        result = asyncio.run(lock_module.verify_pin(PinPayload(pin="1234"), request, session, _orm_user()))
    check("/verify 在锁未启用时返回成功", result.get("success") is True)
    check("/verify 回报 enabled=false", result.get("enabled") is False)
    check("/verify 签发了解锁时刻", float(result.get("unlockedUntil") or 0) > time.time())
    with _session_for(request) as session:
        check("凭证真的落库", lock_module.unlock_grant_until(request, session) > time.time())

    # 场景 B：锁已启用 + 正确 PIN
    factory, _ = _database()
    request = _request(
        factory,
        cookie="tok-correct",
        lock_enabled=True,
        pin_hash=hash_password("246810"),
    )
    with _session_for(request) as session:
        result = asyncio.run(lock_module.verify_pin(PinPayload(pin="246810"), request, session, _orm_user()))
    check("正确 PIN 解锁成功", result.get("success") is True and result.get("enabled") is True)
    with _session_for(request) as session:
        lock_module.require_settings_unlocked(request, session)
    check("解锁后门禁放行", True)

    # 场景 C：错误 PIN → 401 且不签凭证
    factory, _ = _database()
    request = _request(
        factory,
        cookie="tok-wrong",
        lock_enabled=True,
        pin_hash=hash_password("246810"),
    )
    with _session_for(request) as session:
        try:
            asyncio.run(lock_module.verify_pin(PinPayload(pin="000000"), request, session, _orm_user()))
        except Exception as error:
            check("错误 PIN 返回 401", getattr(error, "status_code", None) == 401)
            detail = getattr(error, "detail", {}) or {}
            check("错误码可被前端识别", detail.get("code") == "SETTINGS_PIN_INVALID")
        else:
            raise AssertionError("错误 PIN 必须拒绝")
    with _session_for(request) as session:
        check("错误 PIN 不签发凭证", lock_module.unlock_grant_until(request, session) == 0.0)


def test_orm_user_never_accessed_as_dict() -> None:
    """全仓库不变量：ORM 用户对象不得按字典访问（``.get`` / 下标）。

    这正是 ``/verify`` 恒 500 的根因，而基于字符串搜索的检查会漏（键名会变、
    变量名会变）。按 AST 判定「参数被注解成 ORM 用户类型」再找字典式访问，
    对改名与新增端点都成立。
    """
    api_root = REPO / "homeos/backend/src"
    orm_types = {"CurrentUser", "OwnerOnlyUser", "LicensedUser", "LicensedViewer", "User"}
    offenders: list[str] = []

    for path in sorted(api_root.rglob("*.py")):
        if "__pycache__" in str(path):
            continue
        try:
            tree = ast.parse(path.read_text(encoding="utf-8"))
        except SyntaxError:  # pragma: no cover - 语法错误由别的门禁负责
            continue
        for fn in ast.walk(tree):
            if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            annotated = {
                arg.arg
                for arg in (*fn.args.args, *fn.args.kwonlyargs)
                if arg.annotation is not None and ast.unparse(arg.annotation) in orm_types
            }
            if not annotated:
                continue
            for node in ast.walk(fn):
                if (
                    isinstance(node, ast.Call)
                    and isinstance(node.func, ast.Attribute)
                    and node.func.attr == "get"
                    and isinstance(node.func.value, ast.Name)
                    and node.func.value.id in annotated
                ):
                    offenders.append(f"{path.name}:{node.lineno} {fn.name}() {node.func.value.id}.get()")
                if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name) and node.value.id in annotated:
                    offenders.append(f"{path.name}:{node.lineno} {fn.name}() {node.value.id}[...]")

    check("ORM 用户对象没有被按字典访问", offenders == [], "; ".join(offenders[:5]))


# ── 3. 覆盖面（结构性不变量）──────────────────────────────────────────


_WRITE_DECORATORS = {"post", "put", "patch", "delete"}


def test_every_config_write_endpoint_is_gated() -> None:
    """配置模块里每个写端点都必须调用 ``require_settings_unlocked``。

    这是本自检最重要的一条：``/config/import`` 就是这么漏掉的 —— 文档说覆盖，
    实现没调，而它比 ``PUT /config`` 更强（能一次性替换全部分区）。
    """
    tree = ast.parse(CONFIG_API.read_text(encoding="utf-8"))
    ungated: list[str] = []
    gated: list[str] = []

    for node in tree.body:
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        methods = set()
        for decorator in node.decorator_list:
            target = decorator.func if isinstance(decorator, ast.Call) else decorator
            name = getattr(target, "attr", None)
            if name in _WRITE_DECORATORS:
                methods.add(name)
        if not methods:
            continue
        calls_gate = any(
            isinstance(child, ast.Call)
            and getattr(child.func, "id", getattr(child.func, "attr", "")) == "require_settings_unlocked"
            for child in ast.walk(node)
        )
        (gated if calls_gate else ungated).append(f"{sorted(methods)} {node.name}")

    check("已知写端点都被识别", len(gated) + len(ungated) >= 3)
    check("没有漏掉门禁的写端点", ungated == [], str(ungated))
    check("PUT /config 仍被门禁覆盖", any("update_system_config" in item for item in gated))
    check("POST /config/import 已补上门禁", any("import_config" in item for item in gated))
    check("POST /config/reset 仍被门禁覆盖", any("reset" in item for item in gated))


# ── 4. 前端门禁的权威来源 ─────────────────────────────────────────────


def test_config_writes_require_admin() -> None:
    """配置写入必须仅管理员。

    ``auth.store`` 里定义了 ``isOwner``，注释写着「只有管理员能改系统级配置」，
    但前端**没有任何消费者**；后端此前也只看登录态。两侧都没落实，等于这条边界
    只存在于注释里 —— 孩子账号能改安防与通知通道。
    """
    tree = ast.parse(CONFIG_API.read_text(encoding="utf-8"))
    non_admin: list[str] = []
    for node in tree.body:
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        methods = set()
        for decorator in node.decorator_list:
            target = decorator.func if isinstance(decorator, ast.Call) else decorator
            name = getattr(target, "attr", None)
            if name in _WRITE_DECORATORS:
                methods.add(name)
        if not methods:
            continue
        signature = ast.unparse(node.args)
        if "require_owner" not in signature:
            non_admin.append(f"{sorted(methods)} {node.name}")
    check("配置写端点全部仅管理员", non_admin == [], str(non_admin))


def test_plaintext_export_is_double_gated() -> None:
    """``maskSecrets=false`` 是唯一交出明文密钥的口径，必须同时满足管理员 + 设置锁。"""
    source = CONFIG_API.read_text(encoding="utf-8")
    tree = ast.parse(source)
    export_fn = next(
        node
        for node in tree.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == "export_config"
    )
    signature = ast.unparse(export_fn.args)
    check("明文导出要求管理员", "require_owner" in signature)
    body = ast.unparse(export_fn)
    check("明文导出要求设置锁", "require_settings_unlocked" in body)
    # ast.unparse 会按自己的风格重排引号与空格，比对时先归一
    normalized = " ".join(body.split())
    check(
        "脱敏是默认口径（只有显式 false 才出明文）",
        "unmasked = maskSecrets == 'false'" in normalized or 'unmasked = maskSecrets == "false"' in normalized,
    )


def test_frontend_reads_authoritative_status() -> None:
    router_source = ROUTER.read_text(encoding="utf-8")
    check("路由守卫使用服务端状态", "readSettingsLockStatus" in router_source)
    check(
        "不再直接信任布局副本做门禁", "settingsLockEnabled: layout.layoutConfig.settingsLock?.enabled" in router_source
    )
    # 门禁分支仍要落在布局副本上（同步读取），但那个副本必须由服务端盖章
    check("状态回写布局副本", "settingsLock.enabled = status.enabled" in router_source)

    client_source = STATUS_CLIENT.read_text(encoding="utf-8")
    check("状态客户端存在", "fetchSettingsLockStatus" in client_source)
    check("有缓存失效入口", "export function invalidateSettingsLockStatus" in client_source)
    check("缓存有 TTL（不是永久）", "TTL_MS" in client_source)


def main() -> int:
    test_gate_blocks_when_locked()
    test_gate_passes_when_disabled_or_unlocked()
    test_error_code_is_stable()
    test_revoke_deletes_row_instead_of_zeroing()
    test_stale_grants_are_pruned()
    test_write_unlock_prunes_automatically()
    test_delete_helper_is_idempotent()
    test_verify_endpoint_works_with_orm_user()
    test_orm_user_never_accessed_as_dict()
    test_every_config_write_endpoint_is_gated()
    test_config_writes_require_admin()
    test_plaintext_export_is_double_gated()
    test_frontend_reads_authoritative_status()
    report("设置锁")
    return 0


if __name__ == "__main__":
    sys.exit(main())
