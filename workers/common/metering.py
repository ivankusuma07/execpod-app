"""Billing window (Decision 4): handler start → handler end, measured with time.monotonic_ns().

Model load inside the handler is billed but reported separately as load_ms; queueing and
container boot happen before the handler starts and are never billed.
"""

from __future__ import annotations

import time
from datetime import UTC, datetime

SOFT_TIMEOUT_MARGIN_SEC = 5


def iso_ms(dt: datetime) -> str:
    return dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


class Meter:
    def __init__(self, timeout_sec: int, clock=time.monotonic_ns, wall=lambda: datetime.now(UTC)):
        self._clock = clock
        self._wall = wall
        self.started_at = wall()
        self._t0 = clock()
        self._load_end: int | None = None
        self._t1: int | None = None
        self.finished_at: datetime | None = None
        # Soft deadline lets the worker return a clean `timeout` before the endpoint's execution timeout kills it.
        self._deadline = self._t0 + max(1, timeout_sec - SOFT_TIMEOUT_MARGIN_SEC) * 1_000_000_000

    def mark_loaded(self) -> None:
        if self._load_end is None:
            self._load_end = self._clock()

    def remaining_sec(self) -> float:
        return (self._deadline - self._clock()) / 1e9

    def expired(self) -> bool:
        return self._clock() >= self._deadline

    def stop(self) -> None:
        if self._t1 is None:
            self._t1 = self._clock()
            self.finished_at = self._wall()

    @property
    def duration_ms(self) -> int:
        end = self._t1 if self._t1 is not None else self._clock()
        return max(0, (end - self._t0) // 1_000_000)

    @property
    def load_ms(self) -> int:
        if self._load_end is None:
            return 0
        return min(self.duration_ms, max(0, (self._load_end - self._t0) // 1_000_000))

    @property
    def run_ms(self) -> int:
        return self.duration_ms - self.load_ms
