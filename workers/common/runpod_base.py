"""Runpod Serverless building blocks shared by every template worker.

Each template image runs one queue-based endpoint. The API submits a job with `POST /run`
(`{"input": <workerJobSchema>}`); this module turns that into the generic `runner.execute` call and
returns the worker result as the job's output.

Weights: the endpoint caches its model through Runpod's model cache (one model per endpoint). The
handler loads only the exact pinned revision from templates.json; a missing or different revision is
an infra failure (charged $0), never a silent fallback to another revision.
"""

from __future__ import annotations

import os
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

from . import spec
from .runner import execute

# Libraries must never download or phone home at run time: weights come from the model cache.
OFFLINE_ENV = {
    "HF_HUB_OFFLINE": "1",
    "TRANSFORMERS_OFFLINE": "1",
    "HF_DATASETS_OFFLINE": "1",
    "VLLM_NO_USAGE_STATS": "1",
    "DO_NOT_TRACK": "1",
    "TOKENIZERS_PARALLELISM": "false",
    # transformers 5 swaps in layers fetched from the Hub "kernels" repos; offline that fails.
    "USE_HUB_KERNELS": "NO",
}
for _k, _v in OFFLINE_ENV.items():
    os.environ.setdefault(_k, _v)

# Runpod's model cache (Hugging Face cache layout) and an optional baked-in fallback.
HF_CACHE_ROOT = os.environ.get("EXECPOD_HF_CACHE", "/runpod-volume/huggingface-cache/hub")
BAKED_WEIGHTS_ROOT = os.environ.get("EXECPOD_WEIGHTS_ROOT", "/weights")

FETCH_TIMEOUT_SEC = 60
REFRESH_WORKER_KEY = "refresh_worker"
UPLOAD_TIMEOUT_SEC = 300


def model_path(model_id: str, revision: str) -> str:
    """Local directory holding `model_id` at exactly `revision`."""
    org, _, name = model_id.partition("/")
    candidates = [
        Path(HF_CACHE_ROOT) / f"models--{org}--{name}" / "snapshots" / revision,
        Path(spec.weights_dir(model_id, revision, BAKED_WEIGHTS_ROOT)),
    ]
    for c in candidates:
        if (c / "config.json").is_file():
            return str(c)
    raise RuntimeError(f"weights for {model_id}@{revision[:12]} are not on this worker")


def fetch(url: str, max_bytes: int) -> bytes:
    """Download a pre-signed input URL, refusing anything over the template's input cap."""
    req = urllib.request.Request(url, method="GET")  # noqa: S310 - http(s) checked by the runner
    with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT_SEC) as r:  # noqa: S310
        declared = r.headers.get("Content-Length")
        if declared is not None and int(declared) > max_bytes:
            raise RuntimeError("input object larger than the template cap")
        data = r.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise RuntimeError("input object larger than the template cap")
    return data


def upload(url: str, data: bytes, content_type: str) -> None:
    """PUT a large output to the job's pre-signed URL (one object key, short-lived)."""
    if not url.startswith(("https://", "http://")):
        raise RuntimeError("output_put_url must be http(s)")
    req = urllib.request.Request(  # noqa: S310
        url, data=data, method="PUT", headers={"Content-Type": content_type}
    )
    with urllib.request.urlopen(req, timeout=UPLOAD_TIMEOUT_SEC) as r:  # noqa: S310
        if r.status // 100 != 2:
            raise RuntimeError(f"output upload failed with HTTP {r.status}")


def make_handler(
    template_id: str,
    *,
    parse: Callable[[bytes, dict[str, Any]], Any],
    ensure_loaded: Callable[[str, str], Any],
    work: Callable[..., Any],
) -> Callable[[dict[str, Any]], dict[str, Any]]:
    """Runpod handler: `event["input"]` is the job; the returned dict is the job's output."""

    def handler(event: dict[str, Any]) -> dict[str, Any]:
        job = event.get("input") or {}
        result = execute(
            job,
            template_id=template_id,
            parse=parse,
            ensure_loaded=ensure_loaded,
            work=work,
            fetch=fetch,
            upload=upload,
        )
        # After an infra failure the GPU state is unknown (a half-loaded model can hold all of
        # its memory), so ask Runpod to replace this worker. The SDK strips the flag from the
        # output before returning it, so the job result keeps its exact shape.
        if result.get("exit_status") == "failed_infra":
            return {**result, REFRESH_WORKER_KEY: True}
        return result

    return handler


def serve(handler: Callable[[dict[str, Any]], dict[str, Any]]) -> None:
    """Start the Runpod worker loop (imported lazily so unit tests need no runpod package)."""
    import runpod

    runpod.serverless.start({"handler": handler})
