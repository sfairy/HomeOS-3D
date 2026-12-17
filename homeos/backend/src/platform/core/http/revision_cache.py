"""有界修订号缓存：把「按文件身份算出的版本号」收敛成一份共享 LRU (上游 `revision_cache.py`)。

## 背景

同一件东西的版本号会被多处需要：

- ``frontend_resources`` 要给后端拼出来的 URL 补 ``?v=``；
- ``api/projects`` 的 revision 探测、``api/backups`` 的恢复前后比对；
- ``api/go2rtc`` 的摄像头配置指纹；
- ``modules/interaction3d/scene_cache`` 的场景同步键。

里它们是**各自的 dict**，且都不设上限：每次请求读盘算一次哈希、键随文件
身份增长，长期运行就是「内存只涨不落」。抽成一个带容量上限的 LRU，
键失效靠 ``file_identity``（``st_dev/st_ino/st_size/st_mtime_ns``）自然完成 ——
文件被替换或改写，键就变了，旧条目随 LRU 淘汰。

## 契约

- ``get_or_compute(key, factory)``：命中直接返回；否则调用 ``factory`` 并缓存结果。
  ``factory`` 抛错时**不缓存**（下一次重新尝试，避免把一次偶发 IO 失败钉成永久值）。
- 容量满时按插入顺序淘汰最旧一条（``OrderedDict.move_to_end``），读也移到队尾，
  所以是真正的 LRU 而不是 FIFO。
- 线程安全：后端在同步路由（线程池）里也会访问，锁必须覆盖读写。
"""

from __future__ import annotations

import threading
from collections import OrderedDict
from collections.abc import Callable, Hashable
from typing import Any, Generic, TypeVar

#: 类型参数。这里刻意不用 PEP 695 的 ``class RevisionCache[Key, Value]:`` 方括号语法：
#: 镜像构建链把后端源码交给 Cython 3.3 编译成 ``.so``，而 Cython 解析不了方括号形式的
#: 泛型声明（``CompileError: Expected ':', found '['``），加密后端会直接构建失败。
#: 与 ``platform/core/db/pagination.py`` 是同一约束。
_KeyT = TypeVar("_KeyT", bound=Hashable)
_ValueT = TypeVar("_ValueT")

#: 默认容量。四类调用方（前端资源、项目修订、摄像头、场景）合计几十个键，
#: 512 足够覆盖「多项目 × 多楼层」而不会长期占用内存。
DEFAULT_LIMIT = 512


class RevisionCache(Generic[_KeyT, _ValueT]):
    """容量有上限的修订号缓存（LRU）。"""

    __slots__ = ("_entries", "_limit", "_lock")

    def __init__(self, limit: int = DEFAULT_LIMIT) -> None:
        self._entries: OrderedDict[_KeyT, _ValueT] = OrderedDict()
        self._limit = max(1, int(limit))
        self._lock = threading.Lock()

    def get(self, key: _KeyT) -> _ValueT | None:
        with self._lock:
            value = self._entries.get(key)
            if value is None:
                return None
            # 读也算一次使用：否则热点键会被后来的冷键按插入顺序挤掉。
            self._entries.move_to_end(key)
            return value

    def put(self, key: _KeyT, value: _ValueT) -> _ValueT:
        with self._lock:
            self._entries[key] = value
            self._entries.move_to_end(key)
            while len(self._entries) > self._limit:
                self._entries.popitem(last=False)
        return value

    def get_or_compute(self, key: _KeyT, factory: Callable[[], _ValueT]) -> _ValueT:
        cached = self.get(key)
        if cached is not None:
            return cached
        # 计算放在锁外：``factory`` 可能读盘几十毫秒，持锁会把其它请求全串起来。
        # 代价是并发首算可能重复一次，但结果幂等，可以接受。
        return self.put(key, factory())

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)


#: 前端资源版本：``(绝对路径, st_mtime_ns, st_size) -> FrontendResourceVersion``。
#: 这是本仓库当前唯一的使用者（``platform.core.http.frontend_resources``）。
frontend_revision_cache: RevisionCache[Any, Any] = RevisionCache()


__all__ = ["DEFAULT_LIMIT", "RevisionCache", "frontend_revision_cache"]
