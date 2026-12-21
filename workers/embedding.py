"""embedding@1.0.0 — sentence-transformers on L4, {"texts": [...]} → JSON vectors or .npy.

Deploy:   modal deploy workers/embedding.py
Weights:  modal run workers/embedding.py::download_weights
Smoke:    modal run workers/embedding.py --fixture tests/fixtures/embedding_small.json
"""

from __future__ import annotations

import io
import json
import time
from typing import Any

import modal

from common import spec
from common.inputs import parse_embedding
from common.metering import Meter
from common.modal_base import (
    OUTPUTS_ROOT,
    WEIGHTS_ROOT,
    download,
    download_image,
    finish_image,
    outputs_volume,
    weights_volume,
)
from common.result import WorkOutput
from common.runner import execute

TEMPLATE_ID = "embedding"
TPL = spec.template(TEMPLATE_ID)
BATCH_SIZE = 128

app = modal.App(TPL["modal_app"])
image = finish_image(
    modal.Image.debian_slim(python_version="3.12").uv_pip_install(
        "torch==2.16.0", "sentence-transformers==6.3.0", "transformers==5.27.1", "numpy==2.5.5"
    )
)


# ---------------------------------------------------------------- engine-agnostic logic (unit tested)
def encode_chunked(encode, texts: list[str], meter: Meter, batch_size: int = BATCH_SIZE):
    """`encode(list[str]) -> np.ndarray[float32] (n, dim)`. Returns (vectors, timed_out)."""
    import numpy as np

    parts = []
    slowest = 0.0
    timed_out = False
    for start in range(0, len(texts), batch_size):
        if meter.expired() or (slowest and meter.remaining_sec() < slowest * 1.2):
            timed_out = True
            break
        t0 = time.monotonic()
        parts.append(np.asarray(encode(texts[start : start + batch_size]), dtype=np.float32))
        slowest = max(slowest, time.monotonic() - t0)
    if not parts:
        return np.zeros((0, 0), dtype=np.float32), timed_out
    return np.concatenate(parts, axis=0), timed_out


def serialize(vectors, output_format: str) -> tuple[bytes, str, str]:
    """Canonical output bytes. JSON floats use repr of float32 values so hashes are reproducible."""
    import numpy as np

    if output_format == "npy":
        buf = io.BytesIO()
        np.save(buf, np.ascontiguousarray(vectors, dtype="<f4"), allow_pickle=False)
        return buf.getvalue(), "application/octet-stream", "embeddings.npy"
    dim = int(vectors.shape[1]) if vectors.ndim == 2 and vectors.shape[0] else 0
    body = {
        "dim": dim,
        "count": int(vectors.shape[0]),
        "vectors": [[float(x) for x in row] for row in vectors],
    }
    return json.dumps(body, separators=(",", ":")).encode(), "application/json", "embeddings.json"


def parse(data: bytes, tpl: dict[str, Any]) -> list[str]:
    return parse_embedding(data, max_bytes=tpl["max_input_bytes"], max_items=tpl["max_items"])


# ---------------------------------------------------------------- engine (GPU only)
_ENGINE: dict[str, Any] = {}


def ensure_loaded(model_id: str, revision: str) -> Any:
    key = f"{model_id}@{revision}"
    if key not in _ENGINE:
        from sentence_transformers import SentenceTransformer

        model = SentenceTransformer(
            spec.weights_dir(model_id, revision, WEIGHTS_ROOT),
            device="cuda",
            trust_remote_code=False,
            local_files_only=True,
        )
        model.max_seq_length = TPL["limits"]["max_text_tokens"]
        _ENGINE.clear()
        _ENGINE[key] = model
    return _ENGINE[key]


def work(model: Any, texts: list[str], params: dict[str, Any], meter: Meter) -> WorkOutput:
    tokenizer = model.tokenizer
    limit = TPL["limits"]["max_text_tokens"]
    truncated = sum(1 for t in texts if len(tokenizer(t, add_special_tokens=True)["input_ids"]) > limit)

    def encode(batch: list[str]):
        return model.encode(
            batch,
            batch_size=len(batch),
            normalize_embeddings=params["normalize"],
            convert_to_numpy=True,
            show_progress_bar=False,
        )

    vectors, timed_out = encode_chunked(encode, texts, meter)
    data, content_type, filename = serialize(vectors, params["output_format"])
    return WorkOutput(
        data=data,
        content_type=content_type,
        filename=filename,
        metrics={
            "items": len(texts),
            "items_completed": int(vectors.shape[0]),
            "dim": int(vectors.shape[1]) if vectors.shape[0] else 0,
            "truncated_texts": truncated,
        },
        timed_out=timed_out,
    )


# ---------------------------------------------------------------- Modal functions
@app.function(image=download_image, volumes={WEIGHTS_ROOT: weights_volume}, timeout=3600)
def download_weights() -> list[str]:
    return download(TEMPLATE_ID)


@app.function(
    image=image,
    gpu=TPL["gpu_type"],
    volumes={WEIGHTS_ROOT: weights_volume, OUTPUTS_ROOT: outputs_volume},
    block_network=True,
    timeout=TPL["hard_cap_sec"] + 60,
    scaledown_window=120,
    max_containers=10,
)
def run(job: dict) -> dict:
    return execute(
        job,
        template_id=TEMPLATE_ID,
        parse=parse,
        ensure_loaded=ensure_loaded,
        work=work,
        outputs_root=OUTPUTS_ROOT,
        commit=outputs_volume.commit,
    )


@app.local_entrypoint()
def main(fixture: str = "tests/fixtures/embedding_small.json", output_format: str = "json"):
    from pathlib import Path

    job = {
        "job_id": "0x" + "00" * 31 + "02",
        "template_version": spec.version_tag(TEMPLATE_ID),
        "model": TPL["models"][0]["id"],
        "params": {"normalize": True, "output_format": output_format},
        "input_bytes": Path(fixture).read_bytes(),
        "input_volume_path": None,
        "timeout_sec": 120,
    }
    result = run.remote(job)
    result.pop("output_inline", None)
    print(json.dumps(result, indent=2))
