"""Directional travel learned from HA observations only, never presentation state."""

from __future__ import annotations

import math
from collections.abc import Iterable, Iterator
from datetime import datetime
from statistics import median
from typing import Any

MAX_LEARNED_AT = 10**12
MAX_DURATION_SECONDS = 600.0
HISTORY_WINDOW_SECONDS = 604800


def percent(value: Any) -> float | None:
    """Parse a 0–100 position; bool / unknown / non-finite values become ``None``."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    if isinstance(value, str) and not value.strip():
        return None
    try:
        parsed = float(value)
    except (ValueError, OverflowError):
        return None
    if not math.isfinite(parsed) or not (0 <= parsed <= 100):
        return None
    return parsed


def timestamp(row: Any) -> float | None:
    """Parse HA's ``last_updated`` / ``updatedAt`` into epoch seconds (timezone required)."""
    if not isinstance(row, dict):
        return None
    raw = row.get("last_updated") or row.get("updatedAt")
    if not isinstance(raw, str) or not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw)
    except (TypeError, ValueError, OverflowError, OSError):
        return None
    return parsed.timestamp() if parsed.tzinfo else None


class TravelRun:
    """A stationary endpoint, an explicit departure, then a matching stationary arrival."""

    def __init__(self, inverse: bool = False) -> None:
        self.inverse = bool(inverse)
        self.last = 0.0
        self.anchor: float | None = None
        self.started: float | None = None
        self.previous: tuple[str, float] | None = None

    def feed(self, row: Any) -> tuple[str, float, float] | None:
        """Feed one chronological HA state row and return ``(direction, seconds, at)`` on arrival."""
        at = timestamp(row)
        name = row.get("state") if isinstance(row, dict) else None
        attrs = row.get("attributes") if isinstance(row, dict) else None
        pos = percent(attrs.get("current_position")) if isinstance(attrs, dict) else None
        if (
            at is None
            or pos is None
            or name not in ("open", "closed", "opening", "closing")
            or row.get("available") is False
            or attrs.get("assumed_state") not in (None, False)
        ):
            self.anchor = None
            self.started = None
            return None
        if self.inverse:
            pos = 100.0 - pos
        if at <= self.last:
            if at < self.last or (name, pos) != self.previous:
                self.anchor = None
                self.started = None
            return None
        prev = self.previous
        self.previous = (name, pos)
        self.last = at
        if name in ("open", "closed"):
            end = pos if (name, pos) in (("open", 100.0), ("closed", 0.0)) else None
            begin = self.started
            anchor = self.anchor
            self.started = None
            self.anchor = end
            if (
                begin is not None
                and end is not None
                and anchor is not None
                and end == 100.0 - anchor
                and 1 <= at - begin <= MAX_DURATION_SECONDS
            ):
                return ("open" if end else "close", round(at - begin, 3), at)
            return None
        origin = 0.0 if name == "opening" else 100.0
        previous_position = prev[1] if prev is not None else None
        wrong_way = (
            self.started is not None
            and previous_position is not None
            and (pos - previous_position) * (1 if origin == 0 else -1) < 0
        )
        if self.anchor != origin or (self.started is None and pos != origin) or wrong_way or (
            self.started is not None and at - self.started > MAX_DURATION_SECONDS
        ):
            self.started = None
            self.anchor = None
        elif self.started is None:
            self.started = at
        return None


def _valid(value: Any, minimum: float, maximum: float) -> bool:
    """Strict finite numeric check: bool is not a number, bounds are inclusive."""
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value) and minimum <= value <= maximum
    except OverflowError:
        return False


def _valid_record(record: Any) -> dict[str, Any] | None:
    if not isinstance(record, dict):
        return None
    at = record.get("at")
    recent = record.get("recent")
    if not _valid(at, 1, MAX_LEARNED_AT) or not isinstance(recent, list) or not 1 <= len(recent) <= 5:
        return None
    if not all(_valid(value, 1, MAX_DURATION_SECONDS) for value in recent):
        return None
    drift = record.get("drift", [])
    if not isinstance(drift, list) or len(drift) > 2:
        return None
    if not all(_valid(value, 1, MAX_DURATION_SECONDS) for value in drift):
        return None
    return {
        "at": float(at),
        "recent": [float(value) for value in recent],
        "drift": [float(value) for value in drift],
    }


def valid_learning(data: Any) -> dict[str, dict[str, Any]]:
    """Return only well-formed, bounded directional learning records."""
    result: dict[str, dict[str, Any]] = {}
    if not isinstance(data, dict):
        return result
    for direction in ("open", "close"):
        record = _valid_record(data.get(direction))
        if record is not None:
            result[direction] = record
    return result


def learn(data: dict[str, Any], sample: tuple[str, float, float]) -> bool:
    """Add a bounded travel sample; returns ``False`` for stale/invalid samples."""
    if not isinstance(sample, (tuple, list)) or len(sample) != 3:
        return False
    direction, duration, at = sample
    if (
        direction not in ("open", "close")
        or not _valid(duration, 1, MAX_DURATION_SECONDS)
        or not _valid(at, 1, MAX_LEARNED_AT)
    ):
        return False
    if not isinstance(data, dict):
        return False
    record = data.setdefault(direction, {"at": 0, "recent": [], "drift": []})
    if not isinstance(record, dict):
        record = {"at": 0, "recent": [], "drift": []}
        data[direction] = record
    try:
        if at <= float(record.get("at", 0)):
            return False
    except (TypeError, ValueError):
        return False
    recent = record.get("recent") if isinstance(record.get("recent"), list) else []
    drift = record.get("drift") if isinstance(record.get("drift"), list) else []
    record["recent"], record["drift"] = recent, drift
    record["at"] = at
    if not recent or abs(duration - median(recent)) <= max(0.65, median(recent) * 0.2):
        recent.append(duration)
        del recent[:-5]
        drift.clear()
    elif drift and abs(duration - median(drift)) > max(0.5, median(drift) * 0.1):
        drift.clear()
    drift.append(duration)
    if len(drift) >= (2 if len(recent) == 1 else 3):
        recent[:] = drift
        drift.clear()
    return True


def profile(data: Any) -> dict[str, float]:
    """Median learned seconds per direction from validated records."""
    return {
        direction: round(float(median(record["recent"])), 3)
        for direction, record in valid_learning(data).items()
    }


def is_dual_axis(attrs: Any) -> bool:
    """Whether the entity exposes a tilt/blade axis in addition to its rail position."""
    if not isinstance(attrs, dict):
        return False
    try:
        flags = int(attrs.get("supported_features") or 0)
    except (TypeError, ValueError, OverflowError):
        flags = 0
    return bool(flags & 240) or percent(attrs.get("current_tilt_position")) is not None


def automatic_duration(
    binding: dict[str, Any],
    service: str,
    start: float | None,
    target: float | None,
    travel: dict[str, Any] | None,
    *,
    airer: bool,
) -> float:
    """Use the physical HA direction, independently of visual or command reversal."""
    binding = binding or {}
    travel = travel or {}
    manual = binding.get("travelSeconds") if airer or binding.get("coverKind") in ("window", "door") else None
    if _valid(manual, 5, 180):
        return float(manual) * 1000
    rising = target > start if target is not None and start is not None else None
    if airer and bool(binding.get("positionReversed")) != bool(binding.get("liftReversed")):
        rising = not rising if rising is not None else None
    opening = service == "open_cover" or (service == "set_cover_position" and rising)
    raw_value = travel.get("open" if opening else "close", 20)
    try:
        seconds = float(raw_value)
    except (TypeError, ValueError):
        seconds = 20.0
    if not math.isfinite(seconds) or seconds <= 0:
        seconds = 20.0
    return seconds * 1000


def history_samples(
    rows: Iterable[dict[str, Any]],
    now: float,
    *,
    inverse: bool = False,
    since: float = 0,
) -> Iterator[tuple[str, float, float]]:
    """Yield travel samples from chronological history rows inside the bounded window."""
    run = TravelRun(inverse)
    lower = max(now - HISTORY_WINDOW_SECONDS, since / 1000)
    for row in rows:
        at = timestamp(row)
        if at is None or not (lower <= at <= now):
            run = TravelRun(inverse)
            continue
        sample = run.feed(row)
        if sample is not None:
            yield sample
