"""batch-inference@1.0.0 — vLLM, JSONL {"id","prompt"} → JSONL {"id","completion","finish_reason"}.

Image:    docker build -f workers/docker/batch-inference.Dockerfile .   (from the repo root)
Endpoint: Runpod Serverless queue endpoint, model cache = the template's pinned model
Local:    python batch_inference.py --test_input '{"input": {...}}'  (runpod SDK test mode, needs a GPU)
"""

from __future__ import annotations

import json
import time
from typing import Any

from common import spec
from common.inputs import parse_batch_inference
from common.metering import Meter
from common.result import WorkerUserError, WorkOutput
from common.runpod_base import make_handler, model_path, serve

TEMPLATE_ID = "batch-inference"
TPL = spec.template(TEMPLATE_ID)
MAX_MODEL_LEN = 8192
CHUNK_SIZE = 64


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
            model=model_path(model_id, revision),
            tokenizer=model_path(model_id, revision),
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


# ---------------------------------------------------------------- Runpod worker
handler = make_handler(TEMPLATE_ID, parse=parse, ensure_loaded=ensure_loaded, work=work)

if __name__ == "__main__":
    serve(handler)
