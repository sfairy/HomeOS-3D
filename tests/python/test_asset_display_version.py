from __future__ import annotations

from pathlib import Path

from homeos.backend.src.api.assets import AssetCatalog


def test_display_version_uses_single_slot_cache(tmp_path: Path) -> None:
    built_in = tmp_path / "builtin"
    user = tmp_path / "user"
    built_in.mkdir()
    user.mkdir()
    catalog = AssetCatalog(built_in, user)
    calls = 0
    original = catalog._display_stamp

    def counted():
        nonlocal calls
        calls += 1
        return original()

    catalog._display_stamp = counted  # type: ignore[method-assign]
    first = catalog.display_user_version(["a"])
    second = catalog.display_user_version(["b", "c"])
    assert first == second
    assert calls == 1
    catalog._touch_user_revision()
    third = catalog.display_user_version(["d"])
    assert calls == 2
    assert third is not None
