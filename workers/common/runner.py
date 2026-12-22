"""Generic handler shared by all templates: metering, validation, charge-relevant exit status.

Template modules supply three callables:
  parse(data, tpl)                    -> parsed input (raise WorkerUserError on bad input)
  ensure_loaded(model_id, revision)   -> engine (cached per container; first call pays load time)
  work(engine, parsed, params, meter) -> WorkOutput
"""

from __future__ import annotations

import base64
import binascii
import logging
import re
import traceback
from collections.abc import Callable
from typing import Any

from . import spec
from .hashing import keccak256_hex
from .metering import Meter
from .result import WorkerUserError, WorkOutput, build_result, empty_output_fields, pack_output

log = logging.getLogger("execpod.worker")

JOB_ID_RE = re.compile(r"^0x[0-9a-f]{64}$")

Fetch = Callable[[str, int], bytes]
Upload = Callable[[str, bytes, str], None]  # (url, data, content_type)


def _read_input(job: dict[str, Any], max_bytes: int, fetch: Fetch | None) -> bytes:
    """Small inputs arrive inline as base64, larger ones as a pre-signed GET URL (/run caps at 10 MB)."""
    b64 = job.get("input_b64")
    url = job.get("input_url")
    if b64 is not None and url is not None:
        raise WorkerUserError("INVALID_INPUT", "provide input_b64 or input_url, not both")
    if b64 is not None:
        if not isinstance(b64, str) or len(b64) > (max_bytes + 2) // 3 * 4 + 4:
            raise WorkerUserError("INPUT_TOO_LARGE", f"input exceeds {max_bytes} bytes")
        try:
            data = base64.b64decode(b64, validate=True)
        except (binascii.Error, ValueError) as e:
            raise WorkerUserError("INVALID_INPUT", "input_b64 is not valid base64") from e
        if len(data) > max_bytes:
            raise WorkerUserError("INPUT_TOO_LARGE", f"input exceeds {max_bytes} bytes")
        return data
    if url is not None:
        if not isinstance(url, str) or not url.startswith("https://") and not url.startswith("http://"):
            raise WorkerUserError("INVALID_INPUT", "input_url must be an http(s) URL")
        if fetch is None:
            raise RuntimeError("no input fetcher configured")
        # A fetch failure is ours (storage or network), so it raises a plain error: failed_infra, $0.
        return fetch(url, max_bytes)
    raise WorkerUserError("INVALID_INPUT", "no input provided")


def execute(
    job: dict[str, Any],
    *,
    template_id: str,
    parse: Callable[[bytes, dict[str, Any]], Any],
    ensure_loaded: Callable[[str, str], Any],
    work: Callable[[Any, Any, dict[str, Any], Meter], WorkOutput],
    fetch: Fetch | None = None,
    upload: Upload | None = None,
    meter: Meter | None = None,
) -> dict[str, Any]:
    tpl = spec.template(template_id)
    tag = spec.version_tag(template_id)
    job_id = str(job.get("job_id", ""))
    timeout_sec = job.get("timeout_sec")
    if not isinstance(timeout_sec, int) or isinstance(timeout_sec, bool) or timeout_sec <= 0:
        timeout_sec = tpl["hard_cap_sec"]
    timeout_sec = min(timeout_sec, tpl["hard_cap_sec"])
    m = meter or Meter(timeout_sec)
    input_hash = keccak256_hex(b"")
    metrics: dict[str, Any] = {}

    def fail(status: str, code: str, message: str) -> dict[str, Any]:
        return build_result(
            job_id=job_id,
            template_version=tag,
            gpu_type=tpl["gpu_type"],
            meter=m,
            exit_status=status,
            input_hash=input_hash,
            output_fields=empty_output_fields(),
            metrics=metrics,
            error_code=code,
            error_message=message,
        )

    try:
        if not JOB_ID_RE.match(job_id):
            raise WorkerUserError("INVALID_REQUEST", "job_id must be lowercase 0x-prefixed bytes32 hex")
        if job.get("template_version") != tag:
            raise WorkerUserError("INVALID_REQUEST", f"template_version must be {tag}")
        data = _read_input(job, tpl["max_input_bytes"], fetch)
        input_hash = keccak256_hex(data)
        try:
            params = spec.validate_params(template_id, job.get("params") or {})
            revision = spec.model_revision(template_id, str(job.get("model", "")))
        except spec.ParamError as e:
            raise WorkerUserError("PARAM_OUT_OF_RANGE", str(e)) from e
        parsed = parse(data, tpl)
        engine = ensure_loaded(str(job["model"]), revision)
        m.mark_loaded()
        if m.expired():
            # Model load consumed the whole budget: the user's cap was hit, so it is a timeout.
            metrics["items_completed"] = 0
            return build_result(
                job_id=job_id,
                template_version=tag,
                gpu_type=tpl["gpu_type"],
                meter=m,
                exit_status="timeout",
                input_hash=input_hash,
                output_fields=empty_output_fields(),
                metrics=metrics,
                error_code="TIMEOUT_DURING_LOAD",
                error_message="model load used the whole time budget",
            )
        out = work(engine, parsed, params, m)
        m.stop()
        metrics.update(out.metrics)
        put_url = job.get("output_put_url")
        put = (lambda b, ct: upload(str(put_url), b, ct)) if upload and put_url else None
        fields = pack_output(out, put)
        return build_result(
            job_id=job_id,
            template_version=tag,
            gpu_type=tpl["gpu_type"],
            meter=m,
            exit_status="timeout" if out.timed_out else "completed",
            input_hash=input_hash,
            output_fields=fields,
            metrics=metrics,
        )
    except WorkerUserError as e:
        return fail("failed_user", e.code, e.message)
    except Exception as e:  # noqa: BLE001 - any other error is ours: charged $0
        # Log the traceback for ops, never the input contents.
        log.error("worker infra failure job=%s: %s\n%s", job_id, type(e).__name__, traceback.format_exc())
        return fail("failed_infra", "WORKER_ERROR", type(e).__name__)
