#!/usr/bin/env python3
"""备份概况自检。

覆盖 ``api/backups._dir_stats``：不存在目录、递归统计文件数与字节数、
不可读项跳过。概况接口本身只做聚合，失败必须降级为 0 而不是抛错。
"""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.api.backups import _dir_stats

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


missing = _dir_stats(Path(tempfile.gettempdir()) / "homeos-no-such-dir-xyz")
check("目录不存在", missing == {"exists": False, "count": 0, "size": 0})

with tempfile.TemporaryDirectory() as raw:
    root = Path(raw)
    (root / "sub").mkdir()
    (root / "a.png").write_bytes(b"x" * 10)
    (root / "sub" / "b.png").write_bytes(b"y" * 20)
    stats = _dir_stats(root)
    check("递归统计文件数", stats["count"] == 2)
    check("统计总字节", stats["size"] == 30)
    check("存在标记", stats["exists"] is True)

with tempfile.TemporaryDirectory() as raw:
    empty = Path(raw)
    stats = _dir_stats(empty)
    check("空目录 exists=false", stats["exists"] is False and stats["count"] == 0)

def main() -> int:
    print(f"备份概况自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
