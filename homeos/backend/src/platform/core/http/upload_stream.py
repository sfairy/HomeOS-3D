"""请求体落盘：把「边收边写」的流式上传收成一个可复用的原语（上游 `upload_stream.py`）。

## 为什么要有这个模块

之前每个上传接口各写一段 ``async for chunk in request.stream:...``：

- ``api/assets.py``（图片）在写入时累加计数、超限删文件、失败清目录；
- ``api/fonts.py``（字体）把整个体积塞进 ``bytearray`` 再落盘；
- ``api/studio3d.py``（装饰 GLB）与交互模块又各抄一遍。

四份实现意味着四套边界：有的漏了「客户端中途断开要删半截文件」，有的漏了
「超限后必须先停止再清盘」，还有的把整份文件读进内存（32 MB 字体 + 并发上传
就把家用设备的常驻内存顶满）。

上游收敛成 ``spool_upload`` 一个函数，本模块按同一口径实现：

1. **边收边写**，内存里只有一个 chunk；
2. **超限立刻中止**，删掉临时文件再抛错，不留半截；
3. **先写同目录临时名再 ``os.replace``**，读者要么看到旧文件要么看到完整新文件；
4. **中断/异常一律清理**（``close_on_failure`` 语义），调用方不必再写 try/finally；
5. **写满后 ``flush + fsync``**：家用设备的 eMMC 掉电会让「返回成功但文件是空的」发生。

调用方仍然负责：鉴权、配额统计、解码校验、登记到目录表。
"""

from __future__ import annotations

import asyncio
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

#: 单次从请求体读出的块大小。64 KiB 与 uvicorn/starlette 的常见分片量级一致，再小会让大文件上传变成 syscall 噪声，再大对内存没意义（反正只持有一块）。
DEFAULT_CHUNK_SIZE = 64 * 1024


@dataclass(slots=True)
class SpoolResult:
    """落盘结果。``bytes_written`` 是**实际写入**的字节数（不是 Content-Length）。"""

    path: Path
    bytes_written: int


def _limit_detail(limit: int) -> str:
    megabytes = max(1, limit // (1024 * 1024))
    return f"文件过大，最大允许 {megabytes} MB。"


def _discard(*paths: Path) -> None:
    for path in paths:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            # 清理失败不能盖掉原始错误：上层要报「超限/中断」而不是「删不掉」。
            pass


async def spool_upload(
    request: Any,
    target: Path,
    *,
    limit: int,
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    allow_empty: bool = False,
    empty_detail: str = "请求体为空。",
) -> SpoolResult:
    """把 ``request`` 的请求体流式写到 ``target``，返回写入字节数。

    失败语义（全部保证「目标路径不存在」）：

    - 超过 ``limit``：``413``，文案带上限；
    - 请求体为空且未允许空文件：``422``；
    - 读流中断（客户端断开）或写盘出错：异常原样上抛，临时文件已清理。

    ``chunk_size`` 保留给需要「按块回调」的调用方（例如边写边算摘要），
    本实现按框架给的块处理，不做二次切分。
    """
    del chunk_size  # 契约参数；当前实现直接消费框架分片
    target = Path(target)
    await asyncio.to_thread(target.parent.mkdir, parents=True, exist_ok=True)
    temporary = target.parent / f".{target.name}.{uuid4().hex}.part"
    written = 0
    sink: Any = None
    try:
        sink = await asyncio.to_thread(temporary.open, "wb")
        async for chunk in request.stream():
            if not chunk:
                continue
            written += len(chunk)
            if written > limit:
                raise HTTPException(status_code=413, detail=_limit_detail(limit))
            await asyncio.to_thread(sink.write, chunk)
        await asyncio.to_thread(sink.flush)
        # 只有确认写成功才同步：中途失败时这份数据本来就要丢掉。
        await asyncio.to_thread(os.fsync, sink.fileno())
        await asyncio.to_thread(sink.close)
        sink = None
        if written == 0 and not allow_empty:
            raise HTTPException(status_code=422, detail=empty_detail)
        # 同目录 replace 是原子的：读者要么看到旧文件，要么看到完整新文件。
        await asyncio.to_thread(os.replace, temporary, target)
    except BaseException:
        if sink is not None:
            try:
                await asyncio.to_thread(sink.close)
            except Exception:
                pass
        await asyncio.to_thread(_discard, temporary)
        raise
    return SpoolResult(path=target, bytes_written=written)


__all__ = ["DEFAULT_CHUNK_SIZE", "SpoolResult", "spool_upload"]
