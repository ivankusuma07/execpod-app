"""Worker result schema (Section 7.1, plus load_ms/run_ms). Validated again by the API with Zod."""

from __future__ import annotations

import base64
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .hashing import keccak256_hex
from .metering import Meter, iso_ms

# Runpod returns results through its job status API; keep them small and upload anything larger.
INLINE_OUTPUT_LIMIT = 1024 * 1024
TEXT_TYPES = ("application/jsonl", "application/json", "text/plain")


class WorkerUserError(Exception):
    """An input problem that caps could not pre-validate. Charged $0 (Section 6.3)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class WorkOutput:
    data: bytes
    content_type: str
    filename: str
    metrics: dict[str, Any] = field(default_factory=dict)
    timed_out: bool = False


def pack_output(out: WorkOutput, put: Callable[[bytes, str], None] | None = None) -> dict[str, Any]:
    """Small outputs go inline in the job result; larger ones are PUT to the job's pre-signed URL."""
    fields: dict[str, Any] = {
        "output_hash": keccak256_hex(out.data),
        "output_content_type": out.content_type,
        "output_filename": out.filename,
        "output_bytes": len(out.data),
        "output_inline": None,
        "output_encoding": None,
        "output_uploaded": False,
    }
    if len(out.data) <= INLINE_OUTPUT_LIMIT:
        if out.content_type in TEXT_TYPES:
            fields["output_inline"] = out.data.decode("utf-8")
            fields["output_encoding"] = "utf8"
        else:
            fields["output_inline"] = base64.b64encode(out.data).decode("ascii")
            fields["output_encoding"] = "base64"
        return fields
    if put is None:
        raise RuntimeError("output exceeds the inline limit and no upload URL was given")
    put(out.data, out.content_type)
    fields["output_uploaded"] = True
    return fields


def empty_output_fields() -> dict[str, Any]:
    return {
        "output_hash": None,
        "output_content_type": None,
        "output_filename": None,
        "output_bytes": None,
        "output_inline": None,
        "output_encoding": None,
        "output_uploaded": False,
    }


def build_result(
    *,
    job_id: str,
    template_version: str,
    gpu_type: str,
    meter: Meter,
    exit_status: str,
    input_hash: str,
    output_fields: dict[str, Any],
    metrics: dict[str, Any],
    error_code: str | None = None,
    error_message: str | None = None,
) -> dict[str, Any]:
    meter.stop()
    assert meter.finished_at is not None
    return {
        "job_id": job_id,
        "template_version": template_version,
        "exit_status": exit_status,
        "error_code": error_code,
        "error_message": error_message,
        "gpu_type": gpu_type,
        "started_at": iso_ms(meter.started_at),
        "finished_at": iso_ms(meter.finished_at),
        "duration_ms": meter.duration_ms,
        "load_ms": meter.load_ms,
        "run_ms": meter.run_ms,
        "input_hash": input_hash,
        **output_fields,
        "metrics": metrics,
    }
