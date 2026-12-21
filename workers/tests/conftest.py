from __future__ import annotations

import pytest

from common.metering import Meter


class FakeClock:
    """Deterministic monotonic clock in nanoseconds."""

    def __init__(self) -> None:
        self.t = 1_000_000_000

    def __call__(self) -> int:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t += int(seconds * 1e9)


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def make_meter(clock):
    def _make(timeout_sec: int) -> Meter:
        return Meter(timeout_sec, clock=clock)

    return _make


JOB_ID = "0x" + "ab" * 32
