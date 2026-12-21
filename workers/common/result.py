"""Worker result schema (Section 7.1, plus load_ms/run_ms). Validated again by the API with Zod."""

from __future__ import annotations

import base64
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .hashing import keccak256_hex
from .metering import Meter, iso_ms

INLINE_OUTPUT_LIMIT = 4 * 1024 * 1024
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


def pack_output(job_id: str, out: WorkOutput, outputs_root: str, commit=None) -> dict[str, Any]:
    """Small outputs go inline; larger ones are written to the outputs volume for the API to copy."""
    fields: dict[str, Any] = {
        "output_hash": keccak256_hex(out.data),
        "output_content_type": out.content_type,
        "output_filename": out.filename,
        "output_bytes": len(out.data),
        "output_inline": None,
        "output_encoding": None,
        "output_volume_path": None,
    }
    if len(out.data) <= INLINE_OUTPUT_LIMIT:
        if out.content_type in TEXT_TYPES:
            fields["output_inline"] = out.data.decode("utf-8")
            fields["output_encoding"] = "utf8"
        else:
            fields["output_inline"] = base64.b64encode(out.data).decode("ascii")
            fields["output_encoding"] = "base64"
        return fields
    job_dir = Path(outputs_root) / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    path = job_dir / out.filename
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(out.data)
    os.replace(tmp, path)
    if commit is not None:
        commit()
    fields["output_volume_path"] = str(path).replace("\\", "/")
    return fields


def empty_output_fields() -> dict[str, Any]:
    return {
        "output_hash": None,
        "output_content_type": None,
        "output_filename": None,
        "output_bytes": None,
        "output_inline": None,
        "output_encoding": None,
        "output_volume_path": None,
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
