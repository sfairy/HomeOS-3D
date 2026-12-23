"""SQLite 引擎与会话工厂。"""

from __future__ import annotations

import logging
from collections.abc import Generator
from contextlib import contextmanager

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from ...config import StoreSettings

logger = logging.getLogger("api.platform.database")

BUSY_TIMEOUT_SECONDS = 5

#: WAL 自动 checkpoint 阈值（页数，SQLite 默认 1000 页 ≈ 4MB）。显式声明，避免依赖 SQLite 编译期默认。
SQLITE_WAL_AUTOHECKPOINT_PAGES = 1000

#: WAL 文件上限（字节），与主后端 ``SQLITE_WAL_SIZE_LIMIT_BYTES`` 同值：超过后下一次 checkpoint 把 WAL 截断回该尺寸，避免大删除把 WAL 长期撑大。
SQLITE_WAL_SIZE_LIMIT_BYTES = 67108864

#: 每条连接的页缓存上限（KiB），与主后端同值：默认页缓存只有约 2MB，热读（商品目录 / 设置）会把同样的页反复从磁盘捞回内存。
SQLITE_CACHE_SIZE_KIB = 16384

#: 只读映射窗口（字节），与主后端同值：WAL 模式下对读多写少最有效；映射失败时 SQLite 自动退回普通 I/O。
SQLITE_MMAP_SIZE_BYTES = 67108864


class Base(DeclarativeBase):
    """所有 ORM 模型的基类。"""


def _set_sqlite_pragma(dbapi_connection, _record) -> None:
    """逐连接设置：外键、WAL 耐久、写锁等待与 WAL/缓存调优（与主应用 database.py 对齐）。"""
    cursor = dbapi_connection.cursor()
    try:
        # ``busy_timeout`` 必须**第一个**设：``journal_mode=WAL`` 在库尚未是 WAL 时需要一把排他锁，
        # 此刻 busy_timeout 还是默认 0，任何并发写入都会让它立刻报 ``database is locked``（同主后端注释）。
        cursor.execute(f"PRAGMA busy_timeout={BUSY_TIMEOUT_SECONDS * 1000}")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute(f"PRAGMA wal_autocheckpoint={SQLITE_WAL_AUTOHECKPOINT_PAGES}")
        cursor.execute(f"PRAGMA journal_size_limit={SQLITE_WAL_SIZE_LIMIT_BYTES}")
        cursor.execute(f"PRAGMA cache_size=-{SQLITE_CACHE_SIZE_KIB}")
        cursor.execute(f"PRAGMA mmap_size={SQLITE_MMAP_SIZE_BYTES}")
        # 临时表（排序 / 分组）放内存，避免 /tmp 往返。
        cursor.execute("PRAGMA temp_store=MEMORY")
    finally:
        cursor.close()


def create_store_engine(settings: StoreSettings) -> Engine:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    engine = create_engine(
        settings.database_url,
        future=True,
        pool_pre_ping=True,
        connect_args={"check_same_thread": False, "timeout": BUSY_TIMEOUT_SECONDS},
    )
    event.listen(engine, "connect", _set_sqlite_pragma)
    return engine


class Database:
    """轻量封装：持有 engine 并提供会话上下文。

    库结构由 ``core/schema.py`` 在启动期建好；这里不暴露 ``create_all``，避免绕过
    结构校验后带着缺表的库启动。
    """

    def __init__(self, settings: StoreSettings) -> None:
        self.settings = settings
        self.engine = create_store_engine(settings)
        self.session_factory = sessionmaker(bind=self.engine, expire_on_commit=False, future=True)

    @contextmanager
    def session(self) -> Generator[Session]:
        session = self.session_factory()
        try:
            yield session
            session.commit()
        except Exception:
            session.rollback()
            raise
        finally:
            session.close()

    def dispose(self) -> None:
        self.engine.dispose()


def checkpoint_wal(database: Database) -> None:
    """执行一次 ``PRAGMA wal_checkpoint(PASSIVE)``：把 WAL 中已提交页写回主库并按 ``journal_size_limit`` 截断。

    由支付巡检循环（每轮）与应用关闭钩子（dispose 前）调用，使 WAL 不随运行时间无限增长。
    PASSIVE 不阻塞读写；失败只记日志，不影响调用方主流程（同主后端 backup/retention 的附加维护语义）。
    """
    try:
        with database.engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
            connection.exec_driver_sql("PRAGMA wal_checkpoint(PASSIVE)")
    except Exception as error:
        logger.warning("WAL checkpoint 失败（不影响主流程）：%s", error)
