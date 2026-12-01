#!/usr/bin/env python3
"""流式上传落盘：成功、超限、空体、中断四条路径都必须「不留半截文件」。

回归背景：图片 / 字体 / 装饰模型三类上传此前各写一段 ``async for chunk in
request.stream()``，边界语义各不相同：

- 有的在 ``413`` 之前已经把超限那一段写进盘，只删了 ``path`` 却留下临时文件；
- 有的把整份文件读进内存（32 MB 字体 + 并发 = 常驻内存被顶满）；
- 客户端中途断开时没人清理，下次上传撞到残留文件就报「已存在」。

0.9.1 收敛成 ``spool_upload``。这里钉住它的四条契约：
1. 正常写入：字节数准确、目标存在、**没有**残留 ``.part``；
2. 超限：抛 413，目标与临时文件都不存在；
3. 空体：抛 422，目标不存在；
4. 中断：异常原样上抛，目标与临时文件都不存在。
"""

from __future__ import annotations

import asyncio
import tempfile
from pathlib import Path

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from fastapi import HTTPException

from homeos.backend.src.platform.core.http.upload_stream import spool_upload


class FakeRequest:
    """最小的「带 ``stream()`` 的请求」：只按块吐出给定字节。"""

    def __init__(self, chunks: list[bytes], *, fail_after: int | None = None) -> None:
        self._chunks = chunks
        self._fail_after = fail_after

    async def stream(self):
        for position, chunk in enumerate(self._chunks):
            if self._fail_after is not None and position >= self._fail_after:
                raise ConnectionResetError("客户端断开")
            # 让出事件循环：真实上传会有多个 await 点，这里保持同样节奏。
            await asyncio.sleep(0)
            yield chunk


def _residue(directory: Path) -> list[str]:
    """目录里除了我们期望的目标之外的所有文件（含 ``.part`` 临时文件）。"""
    return sorted(path.name for path in directory.iterdir())


def _run(chunks: list[bytes], *, limit: int, fail_after: int | None = None, allow_empty: bool = False):
    with tempfile.TemporaryDirectory() as raw_directory:
        directory = Path(raw_directory)
        target = directory / "uploaded.bin"
        request = FakeRequest(chunks, fail_after=fail_after)

        async def go():
            return await spool_upload(request, target, limit=limit, allow_empty=allow_empty)

        outcome: dict[str, object] = {}
        try:
            result = asyncio.run(go())
            outcome["result"] = result
        except BaseException as error:
            outcome["error"] = error
        outcome["exists"] = target.exists()
        outcome["content"] = target.read_bytes() if target.exists() else b""
        outcome["residue"] = _residue(directory)
    return outcome


def test_success() -> None:
    outcome = _run([b"abc", b"defg"], limit=1024)
    result = outcome.get("result")
    check("成功路径不抛错", result is not None, repr(outcome.get("error")))
    assert result is not None
    check("字节数等于实际写入", result.bytes_written == 7, str(result.bytes_written))
    check("目标文件存在", outcome["exists"] is True)
    check("内容完整", outcome["content"] == b"abcdefg", repr(outcome["content"]))
    check("没有临时文件残留", outcome["residue"] == ["uploaded.bin"], repr(outcome["residue"]))


def test_limit() -> None:
    outcome = _run([b"x" * 8, b"y" * 8], limit=10)
    error = outcome.get("error")
    check("超限抛 HTTPException", isinstance(error, HTTPException), repr(error))
    assert isinstance(error, HTTPException)
    check("超限状态码 413", error.status_code == 413, str(error.status_code))
    check("超限文案带上限", "MB" in str(error.detail), str(error.detail))
    check("超限后目标不存在", outcome["exists"] is False)
    check("超限后无残留", outcome["residue"] == [], repr(outcome["residue"]))


def test_empty() -> None:
    outcome = _run([], limit=1024)
    error = outcome.get("error")
    check("空体抛 HTTPException", isinstance(error, HTTPException), repr(error))
    assert isinstance(error, HTTPException)
    check("空体状态码 422", error.status_code == 422, str(error.status_code))
    check("空体后目标不存在", outcome["exists"] is False)
    check("空体后无残留", outcome["residue"] == [], repr(outcome["residue"]))


def test_empty_allowed() -> None:
    outcome = _run([], limit=1024, allow_empty=True)
    result = outcome.get("result")
    check("允许空体时不抛错", result is not None, repr(outcome.get("error")))
    assert result is not None
    check("允许空体时字节数为 0", result.bytes_written == 0)
    check("允许空体时目标存在", outcome["exists"] is True)


def test_interrupted() -> None:
    outcome = _run([b"a" * 4, b"b" * 4, b"c" * 4], limit=1024, fail_after=2)
    error = outcome.get("error")
    check("中断异常原样上抛", isinstance(error, ConnectionResetError), repr(error))
    check("中断后目标不存在", outcome["exists"] is False)
    check("中断后无残留", outcome["residue"] == [], repr(outcome["residue"]))


def test_overwrite_existing() -> None:
    """覆盖已有文件：写成功之后才 replace，失败时旧文件必须原样保留。"""
    with tempfile.TemporaryDirectory() as raw_directory:
        directory = Path(raw_directory)
        target = directory / "keep.bin"
        target.write_bytes(b"old")

        async def go(chunks: list[bytes], limit: int):
            return await spool_upload(FakeRequest(chunks), target, limit=limit)

        asyncio.run(go([b"new"], 16))
        check("成功覆盖", target.read_bytes() == b"new", repr(target.read_bytes()))
        try:
            asyncio.run(go([b"z" * 32], 8))
        except HTTPException:
            pass
        check("失败时旧文件保持原样", target.read_bytes() == b"new", repr(target.read_bytes()))
        check("失败时无残留", _residue(directory) == ["keep.bin"], repr(_residue(directory)))


def main() -> int:
    test_success()
    test_limit()
    test_empty()
    test_empty_allowed()
    test_interrupted()
    test_overwrite_existing()
    report("流式上传落盘")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
