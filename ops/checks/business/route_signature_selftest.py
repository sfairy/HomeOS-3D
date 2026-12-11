#!/usr/bin/env python3
"""路由签名自检：依赖里的 ``*args / **kwargs`` 一律不允许当请求参数。

背景（真实事故）：把 ``Annotated[User, Depends(...)]`` 类型的聚合别名直接传给
``Depends()``（``Depends(OwnerOnlyUser)``）时，FastAPI 取不到可调用签名，会兜底成
``(*args, **kwargs)``，于是这条路由凭空多出两个**必填 query 参数** ``args`` /
``kwargs`` —— 所有调用都会 422「字段 (args) 不能为空」。

这种错在 typecheck / ruff / biome 里全都看不见（类型完全合法），只有真打一次接口
才会暴露。这里把「有没有 args/kwargs 形状的请求参数」做成可执行断言，并把本轮新增
的关键路由一起钉住，防止注册漏掉。
"""

from __future__ import annotations

import importlib
import pkgutil
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import homeos.backend.src.api as api_pkg
import homeos.backend.src.modules.interaction3d.api as interaction3d_api

CHECKS: list[str] = []

#: 出现在请求参数里就说明依赖签名被兜底了。
_BOGUS_PARAMS = frozenset({"args", "kwargs"})

#: 本轮新增的路由：必须真实存在（拼错前缀 / 忘记 include 都能被这条抓住）。
REQUIRED_ROUTES = (
    ("/setup/discovery/subnets", "GET"),
    ("/setup/discovery/homeassistant", "GET"),
    ("/setup/discovery/homeassistant/cancel", "POST"),
    ("/setup/discovery/homeassistant/test-and-sync", "POST"),
    ("/agent/model/test", "POST"),
    ("/agent/wake-words/{voice_device_id}", "PUT"),
    ("/backups/stats", "GET"),
    ("/auth/profile", "PATCH"),
    ("/auth/profile/avatar", "PATCH"),
)


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


def _routers() -> list[Any]:
    """收集所有暴露 ``router`` 的 API 模块（含交互 3D 数据面）。"""
    found: list[Any] = [interaction3d_api.router]
    for module_info in pkgutil.walk_packages(api_pkg.__path__, prefix=f"{api_pkg.__name__}."):
        module = importlib.import_module(module_info.name)
        for attr in ("router", "runtime_router", "wecom_router"):
            router = getattr(module, attr, None)
            if router is not None and hasattr(router, "routes"):
                found.append(router)
    return found


def _bad_params(dependant: Any, sink: list[str]) -> None:
    """递归收集依赖树里 ``args`` / ``kwargs`` 形状的请求参数。"""
    for field in (*dependant.query_params, *dependant.body_params, *dependant.path_params):
        if field.name in _BOGUS_PARAMS:
            sink.append(field.name)
    for sub in dependant.dependencies:
        _bad_params(sub, sink)


def main() -> int:
    routers = _routers()
    total = 0
    offenders: list[str] = []
    seen: set[tuple[str, str]] = set()
    for router in routers:
        prefix = str(getattr(router, "prefix", "") or "")
        for route in getattr(router, "routes", []):
            dependant = getattr(route, "dependant", None)
            if dependant is None:
                continue
            total += 1
            bad: list[str] = []
            _bad_params(dependant, bad)
            raw_path = str(getattr(route, "path", ""))
            # ``APIRouter.add_api_route`` 已经把 router prefix 拼进 route.path；
            # 只有确实没带前缀时才补，否则会拼成 ``/setup/discovery/setup/discovery/...``。
            path = raw_path if not prefix or raw_path.startswith(prefix) else prefix.rstrip("/") + raw_path
            methods = sorted(str(m) for m in (getattr(route, "methods", None) or []))
            for method in methods:
                seen.add((path, method))
            if bad:
                offenders.append(f"{methods} {path} → {sorted(set(bad))}")
    check("扫描到路由", total > 200, f"仅 {total} 条，路由器收集可能漏了")
    check("无依赖签名兜底的 args/kwargs 参数", not offenders, "；".join(offenders[:5]))

    missing = [f"{method} {path}" for path, method in REQUIRED_ROUTES if (path, method) not in seen]
    check("本轮新增路由均已注册", not missing, "；".join(missing))

    print(f"路由签名自检通过：{len(CHECKS)} 项（{total} 条路由）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
