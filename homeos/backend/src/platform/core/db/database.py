"""数据库连接与 ORM 基类（SQLite / WAL）。

对齐 homeos-3d 的 ``Database`` 约定，但针对 HomeOS 的并发特征（HA 状态管道高频写入 +
Socket.IO 多连接读）补齐连接级 PRAGMA：

- ``journal_mode=WAL``：读写不互相阻塞（单写多读）；
- ``busy_timeout``：写锁竞争时等待而非立即 ``database is locked``；
- ``foreign_keys=ON``：SQLite 默认关闭外键约束，必须显式打开以维持引用完整性；
- ``synchronous=NORMAL``：WAL 下的推荐值，兼顾耐久与吞吐。

同步 SQLAlchemy 由 FastAPI 的线程池承载（见 ``src.core.deps``）。
"""

from __future__ import annotations

import math
import os
import time
from collections.abc import Callable, Iterator
from typing import TypeVar
from uuid import uuid4

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from ..runtime.db_metrics import record_db_query

#: 写锁等待毫秒数（HA 状态批量写入与业务写入并发时的削峰阈值）。
SQLITE_BUSY_TIMEOUT_MS = 5000

#: 每条连接的页缓存上限（KiB）。负值表示「按 KiB 计」而不是页数。
#: 默认 -2000 太小，热读端点（HA 实体、项目草稿、事件日志）会反复回盘。
#: 内存受限设备（768MB 容器的墙屏主机）可用 HOMEOS_DB_CACHE_KIB 下调。
SQLITE_CACHE_SIZE_KIB = 16384

#: 只读映射窗口。小于库文件时按窗口滑读；映射失败会静默退回普通 I/O。
#: 注意这是**每条连接**的虚拟映射：业务库 + 日志库各一个连接池，按池上限算，
#: 128MB × 多连接会逼近容器的 RSS 软上限。默认降到 64MB，可用 HOMEOS_DB_MMAP_BYTES 覆盖。
SQLITE_MMAP_SIZE_BYTES = 67108864

#: WAL 文件上限（字节）。超过后下一次 checkpoint 把它截断回该尺寸，
#: 避免大删除（清空事件日志 / 保留策略）把 WAL 长期撑在数 MB～数十 MB。
SQLITE_WAL_SIZE_LIMIT_BYTES = 67108864

#: 连接池默认值（可用 HOMEOS_DB_POOL_SIZE / HOMEOS_DB_MAX_OVERFLOW /
#: HOMEOS_DB_POOL_TIMEOUT_SECONDS 覆盖）。SQLite 是单文件写，池开得过大只会放大
#: 写锁竞争；8 + 4 覆盖状态管道写入与 HTTP 读线程，并给突发留出余量。
DEFAULT_POOL_SIZE = 8
DEFAULT_MAX_OVERFLOW = 4
DEFAULT_POOL_TIMEOUT_SECONDS = 5.0

#: 数值环境变量的类型参数。刻意不用 PEP 695 的 ``def f[T](...)``：Cython 3.2 无法解析
#: 方括号形式，构建加密后端时会以 CompileError 中断（改用传统 TypeVar，同 ``pagination.py``）。
_NumberT = TypeVar("_NumberT", int, float)


def _environment_number(
    name: str, default: _NumberT, *, cast: Callable[[str], _NumberT], minimum: float = 0
) -> _NumberT:
    """读数值环境变量；缺省 / 非法 / 过小一律回落到 default。"""
    value = os.getenv(name)
    if value is None or not value.strip():
        return default
    try:
        parsed = cast(value)
    except ValueError:
        return default
    # NaN 能通过 float() 但 ">= minimum" 为 False，会静默落回默认；inf 则直接放行到
    # 连接池 / httpx 超时里。两者都按非法处理，避免配置错误以「无法解释的超时」出现。
    if not math.isfinite(parsed):  # type: ignore[arg-type]
        return default
    return parsed if parsed >= minimum else default


def _environment_int(name: str, default: int, *, minimum: int = 0) -> int:
    """读整型环境变量；缺省 / 非法 / 过小一律回落到 default。"""
    return _environment_number(name, default, cast=int, minimum=minimum)


def _environment_float(name: str, default: float, *, minimum: float = 0.0) -> float:
    """读浮点环境变量；缺省 / 非法 / 过小一律回落到 default。"""
    return _environment_number(name, default, cast=float, minimum=minimum)


def _sqlite_cache_size_kib() -> int:
    """页缓存上限（KiB），可被 HOMEOS_DB_CACHE_KIB 覆盖。"""
    return _environment_int("HOMEOS_DB_CACHE_KIB", SQLITE_CACHE_SIZE_KIB, minimum=512)


def _sqlite_mmap_bytes() -> int:
    """只读映射窗口（字节），可被 HOMEOS_DB_MMAP_BYTES 覆盖；0 表示关闭映射。"""
    return _environment_int("HOMEOS_DB_MMAP_BYTES", SQLITE_MMAP_SIZE_BYTES, minimum=0)


def new_uuid() -> str:
    """36 位 UUID 字符串（各模型的 ``id`` 默认值都用它）。

    放在 ``database`` 而不是 ``models``：两个独立模型模块（``device_timer_model`` /
    ``water_usage_model``）需要它，而 ``models.py`` 末尾会 import 这两个模块 ——
    从 ``models`` 反向取会形成循环导入。
    """
    return str(uuid4())


class Base(DeclarativeBase):
    """所有 ORM 模型基类。"""


def _mark_query_start(_connection, _cursor, _statement, _parameters, context, _executemany) -> None:
    """记录语句开始时刻（挂在 SQLAlchemy 的 execution context 上，逐语句独立）。"""
    context._homeos_query_started = time.perf_counter()


def _record_query(_connection, _cursor, statement, _parameters, context, _executemany) -> None:
    """语句结束时累加计数并按需上报慢查询（``after_cursor_execute`` 回调）。"""
    started = getattr(context, "_homeos_query_started", None)
    duration_ms = (time.perf_counter() - started) * 1000.0 if started is not None else None
    record_db_query(statement, duration_ms=duration_ms)


def _configure_sqlite(dbapi_connection, _connection_record) -> None:
    """为每条新连接设置 SQLite PRAGMA（连接级生效，需逐连接执行）。"""
    cursor = dbapi_connection.cursor()
    try:
        # ``busy_timeout`` 必须**第一个**设：``journal_mode=WAL`` 在库尚未是 WAL 时
        # （全新安装 / 从备份恢复的文件）需要一把排他锁，此刻 busy_timeout 还是默认 0，
        # 任何并发写入都会让它立刻报 ``database is locked``，连接 checkout 直接 500。
        cursor.execute(f"PRAGMA busy_timeout={SQLITE_BUSY_TIMEOUT_MS}")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        # WAL 上限：大删除（清空事件日志 / 保留策略）会把 WAL 推到高水位，之后只剩
        # 完整 checkpoint 才回落。设上限让它在下次 checkpoint 时截断，避免长期占用
        # 与库文件同量级的额外磁盘。
        cursor.execute(f"PRAGMA journal_size_limit={SQLITE_WAL_SIZE_LIMIT_BYTES}")
        # ``auto_vacuum=INCREMENTAL``：删行后空闲页能被 ``PRAGMA incremental_vacuum``
        # 逐步还给文件系统（不重写整库、不长时间持锁）。对现有库这条 PRAGMA 只记下
        # 「下次 VACUUM 时切到增量模式」，不会立刻改动文件；全新库则在建表前就生效。
        # 时序表实测占库 96%（表 513 MB + 索引 333 MB），没有它删完行文件永不缩小。
        cursor.execute("PRAGMA auto_vacuum=INCREMENTAL")
        # 读侧调优：默认 page cache 只有 -2000（约 2 MB），而 /ha/entities、项目草稿这类
        # 热读会把同样的页反复从磁盘捞回内存。WAL + mmap 下提升页缓存几乎只有收益，
        # 内存代价是每连接 16 MB 上限（池 8+4，实际按需增长，不是预分配）。
        cursor.execute(f"PRAGMA cache_size=-{_sqlite_cache_size_kib()}")
        # 只读映射：让 SQLite 直接读页而不是逐次 read()，WAL 模式下对读多写少最有效。
        # 映射失败（部分网络文件系统）时 SQLite 会自动退回普通 I/O，不会报错。
        cursor.execute(f"PRAGMA mmap_size={_sqlite_mmap_bytes()}")
        # 临时表（排序 / 分组）放内存，避免 /tmp 往返。
        cursor.execute("PRAGMA temp_store=MEMORY")
    finally:
        cursor.close()


def begin_read_snapshot(session) -> None:
    """为会话开启一次只读事务快照，保证同一请求内多次 SELECT 看到同一时刻的库状态。

    对齐上游 0.9.6 ``database.begin_read_snapshot``：草稿与全局弹窗、素材版本需要一致快照，
    否则并发保存可能读到「草稿已更新、弹窗仍是旧版本」的撕裂组合。
    """
    try:
        connection = session.connection()
        driver = connection.connection.driver_connection
        if driver is not None and not getattr(driver, "in_transaction", False):
            driver.execute("BEGIN")
    except Exception:
        # 不同方言（如 Postgres）或连接已被驱动托管时无需显式 BEGIN。
        return


class Database:
    """全局 Engine + 会话工厂封装。"""

    def __init__(
        self,
        database_url: str,
        *,
        pool_size: int | None = None,
        max_overflow: int | None = None,
    ) -> None:
        self.database_url = database_url
        parsed_url = make_url(database_url)
        is_sqlite = parsed_url.get_backend_name() == "sqlite"
        connect_args: dict[str, object] = {}
        if is_sqlite:
            # FastAPI 线程池会在不同线程复用连接，关闭同线程检查。
            connect_args["check_same_thread"] = False
        # SQLite 文件库的 pre_ping 每次 checkout 都发一条 SELECT 1（指标记在
        # before_cursor_execute 之前，所以计数还看不到它）；本机文件 + 单进程不需要
        # 连接保活探测。Postgres / 内存库保留 pre_ping，避免跨网络失效连接被复用。
        is_file_sqlite = is_sqlite and parsed_url.database not in (None, "", ":memory:")
        # SQLite 内存库由 SingletonThreadPool 承载，不接受 pool_size / max_overflow /
        # pool_timeout；SQLite 文件与 Postgres 走可配的 QueuePool。
        pool_kwargs: dict[str, object] = {}
        if not (is_sqlite and parsed_url.database in (None, "", ":memory:")):
            # 显式入参（日志库等第二个库）优先于环境变量：一个进程里两个库的写入特征
            # 完全不同，用同一个 ``HOMEOS_DB_POOL_SIZE`` 同时调两个既做不到也不合理。
            pool_kwargs = {
                "pool_size": pool_size
                if pool_size is not None
                else _environment_int("HOMEOS_DB_POOL_SIZE", DEFAULT_POOL_SIZE, minimum=1),
                "max_overflow": max_overflow
                if max_overflow is not None
                else _environment_int("HOMEOS_DB_MAX_OVERFLOW", DEFAULT_MAX_OVERFLOW),
                # 回收陈旧连接，避免长期运行的进程持有已迁移/删除的库文件句柄。
                "pool_recycle": 1800,
                "pool_timeout": _environment_float(
                    "HOMEOS_DB_POOL_TIMEOUT_SECONDS",
                    DEFAULT_POOL_TIMEOUT_SECONDS,
                    minimum=0.1,
                ),
            }
        self.engine: Engine = create_engine(
            database_url,
            connect_args=connect_args,
            pool_pre_ping=not is_file_sqlite,
            **pool_kwargs,
        )
        if database_url.startswith("sqlite"):
            event.listen(self.engine, "connect", _configure_sqlite)
        # 计数与慢查询：before 只记开始时刻，after 计算耗时 —— 只在 after 里累加，
        # 语句执行失败（抛异常）时不会留下「有开始没有结束」的脏计数。
        event.listen(self.engine, "before_cursor_execute", _mark_query_start)
        event.listen(self.engine, "after_cursor_execute", _record_query)
        self.session_factory = sessionmaker(
            bind=self.engine,
            autoflush=False,
            expire_on_commit=False,
        )

    def sessions(self) -> Iterator[Session]:
        """依赖注入用的会话生成器（FastAPI ``Depends``）。"""
        with self.session_factory() as session:
            yield session

    def dispose(self) -> None:
        self.engine.dispose()
