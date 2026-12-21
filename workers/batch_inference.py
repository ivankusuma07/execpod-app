"""batch-inference@1.0.0 — vLLM on L4, JSONL {"id","prompt"} → JSONL {"id","completion","finish_reason"}.

Deploy:   modal deploy workers/batch_inference.py
Weights:  modal run workers/batch_inference.py::download_weights
Smoke:    modal run workers/batch_inference.py --fixture tests/fixtures/batch_small.jsonl
"""

from __future__ import annotations

import json
import time
from typing import Any

import modal

from common import spec
from common.inputs import parse_batch_inference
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
from common.result import WorkerUserError, WorkOutput
from common.runner import execute

TEMPLATE_ID = "batch-inference"
TPL = spec.template(TEMPLATE_ID)
MAX_MODEL_LEN = 8192
CHUNK_SIZE = 64

app = modal.App(TPL["modal_app"])
image = finish_image(
    modal.Image.debian_slim(python_version="3.12")
    .uv_pip_install("vllm==0.35.0")
    # Keep the engine in-process: no local ZMQ sockets needed under block_network.
    .env({"VLLM_ENABLE_V1_MULTIPROCESSING": "0"})
)


# ---------------------------------------------------------------- engine-agnostic logic (unit tested)
def build_prompts(tokenizer: Any, rows: list[dict[str, str]], max_prompt_tokens: int) -> list[list[int]]:
    """Apply the chat template and enforce the per-prompt token cap (cannot be pre-validated by the API)."""
    out: list[list[int]] = []
    for r in rows:
        ids = tokenizer.apply_chat_template(
            [{"role": "user", "content": r["prompt"]}], tokenize=True, add_generation_prompt=True
        )
        if hasattr(ids, "input_ids"):
            ids = ids["input_ids"]
        if len(ids) > max_prompt_tokens:
            raise WorkerUserError(
                "PROMPT_TOO_LONG",
                f"prompt {r['id'][:32]!r} is {len(ids)} tokens; limit is {max_prompt_tokens}",
            )
        out.append(list(ids))
    return out


def generate_chunked(
    generate,
    rows: list[dict[str, str]],
    prompts: list[list[int]],
    meter: Meter,
    chunk_size: int = CHUNK_SIZE,
) -> tuple[list[dict[str, Any]], dict[str, int], bool]:
    """Generate in chunks and stop before the soft deadline. Returns (records, token counts, timed_out).

    `generate(prompt_token_ids)` returns a list of (text, finish_reason, output_token_count).
    """
    records: list[dict[str, Any]] = []
    counts = {"input_tokens": 0, "output_tokens": 0}
    slowest = 0.0
    for start in range(0, len(rows), chunk_size):
        # Stop if the next chunk would likely overrun the deadline (based on the slowest chunk so far).
        if meter.expired() or (slowest and meter.remaining_sec() < slowest * 1.2):
            return records, counts, True
        t0 = time.monotonic()
        batch = prompts[start : start + chunk_size]
        results = generate(batch)
        slowest = max(slowest, time.monotonic() - t0)
        for row, ids, (text, finish, n_out) in zip(
            rows[start : start + chunk_size], batch, results, strict=True
        ):
            records.append({"id": row["id"], "completion": text, "finish_reason": finish})
            counts["input_tokens"] += len(ids)
            counts["output_tokens"] += n_out
    return records, counts, False


def to_jsonl(records: list[dict[str, Any]]) -> bytes:
    return "".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n" for r in records).encode()


def parse(data: bytes, tpl: dict[str, Any]) -> list[dict[str, str]]:
    return parse_batch_inference(data, max_bytes=tpl["max_input_bytes"], max_items=tpl["max_items"])


# ---------------------------------------------------------------- vLLM engine (GPU only)
_ENGINE: dict[str, Any] = {}


def ensure_loaded(model_id: str, revision: str) -> Any:
    key = f"{model_id}@{revision}"
    if key not in _ENGINE:
        from vllm import LLM

        llm = LLM(
            model=spec.weights_dir(model_id, revision, WEIGHTS_ROOT),
            tokenizer=spec.weights_dir(model_id, revision, WEIGHTS_ROOT),
            dtype="bfloat16",
            max_model_len=MAX_MODEL_LEN,
            gpu_memory_utilization=0.92,
            trust_remote_code=False,
            enforce_eager=False,
            seed=0,
        )
        _ENGINE.clear()
        _ENGINE[key] = llm
    return _ENGINE[key]


def work(llm: Any, rows: list[dict[str, str]], params: dict[str, Any], meter: Meter) -> WorkOutput:
    from vllm import SamplingParams

    prompts = build_prompts(llm.get_tokenizer(), rows, TPL["limits"]["max_prompt_tokens"])
    sampling = SamplingParams(
        max_tokens=params["max_tokens"],
        temperature=params["temperature"],
        top_p=params["top_p"],
        seed=params["seed"],
    )

    def generate(batch: list[list[int]]):
        outs = llm.generate([{"prompt_token_ids": ids} for ids in batch], sampling, use_tqdm=False)
        return [
            (o.outputs[0].text, o.outputs[0].finish_reason or "stop", len(o.outputs[0].token_ids))
            for o in outs
        ]

    records, counts, timed_out = generate_chunked(generate, rows, prompts, meter)
    return WorkOutput(
        data=to_jsonl(records),
        content_type="application/jsonl",
        filename="output.jsonl",
        metrics={"items": len(rows), "items_completed": len(records), **counts},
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
    # Hard kill at the template cap plus startup headroom; per-job timeouts are enforced in the handler.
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
def main(fixture: str = "tests/fixtures/batch_small.jsonl", timeout_sec: int = 120):
    from pathlib import Path

    job = {
        "job_id": "0x" + "00" * 31 + "01",
        "template_version": spec.version_tag(TEMPLATE_ID),
        "model": TPL["models"][0]["id"],
        "params": {"max_tokens": 64, "temperature": 0.2},
        "input_bytes": Path(fixture).read_bytes(),
        "input_volume_path": None,
        "timeout_sec": timeout_sec,
    }
    result = run.remote(job)
    result.pop("output_inline", None)
    print(json.dumps(result, indent=2))
