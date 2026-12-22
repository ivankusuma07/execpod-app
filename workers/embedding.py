"""embedding@1.0.0 — sentence-transformers on a 24 GB GPU, {"texts": [...]} → JSON vectors or .npy.

Image:    docker build -f workers/docker/embedding.Dockerfile .   (from the repo root)
Endpoint: Runpod Serverless queue endpoint, model cache = the template's pinned model
Local:    python embedding.py --test_input '{"input": {...}}'  (runpod SDK test mode, needs a GPU)
"""

from __future__ import annotations

import io
import json
import time
from typing import Any

from common import spec
from common.inputs import parse_embedding
from common.metering import Meter
from common.result import WorkOutput
from common.runpod_base import make_handler, model_path, serve

TEMPLATE_ID = "embedding"
TPL = spec.template(TEMPLATE_ID)
BATCH_SIZE = 128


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
            model_path(model_id, revision),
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


# ---------------------------------------------------------------- Runpod worker
handler = make_handler(TEMPLATE_ID, parse=parse, ensure_loaded=ensure_loaded, work=work)

if __name__ == "__main__":
    serve(handler)
