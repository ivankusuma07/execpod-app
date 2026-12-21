"""light-finetune@1.0.0 — LoRA (peft) on A10G, JSONL {"prompt","completion"} → zip(adapter + loss curve).

Deploy:   modal deploy workers/light_finetune.py
Weights:  modal run workers/light_finetune.py::download_weights
Smoke:    modal run workers/light_finetune.py --fixture tests/fixtures/finetune_small.jsonl
"""

from __future__ import annotations

import io
import json
import time
import zipfile
from pathlib import Path
from typing import Any

import modal

from common import spec
from common.inputs import parse_finetune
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

TEMPLATE_ID = "light-finetune"
TPL = spec.template(TEMPLATE_ID)
BATCH_SIZE = 8
LORA_TARGETS = ["q_proj", "k_proj", "v_proj", "o_proj"]
ZIP_DATE = (1980, 1, 1, 0, 0, 0)  # fixed timestamps keep the zip bytes (and hash) reproducible

app = modal.App(TPL["modal_app"])
image = finish_image(
    modal.Image.debian_slim(python_version="3.12").uv_pip_install(
        "torch==2.16.0", "transformers==5.27.1", "peft==0.22.0", "accelerate==1.16.0", "safetensors"
    )
)


# ---------------------------------------------------------------- engine-agnostic logic (unit tested)
def tokenize_rows(
    tokenizer: Any, rows: list[dict[str, str]], max_seq_len: int
) -> list[tuple[list[int], list[int]]]:
    """Build (input_ids, labels) with the prompt masked (-100). Rows with no completion tokens are dropped."""
    examples: list[tuple[list[int], list[int]]] = []
    for r in rows:
        prompt_ids = tokenizer.apply_chat_template(
            [{"role": "user", "content": r["prompt"]}], tokenize=True, add_generation_prompt=True
        )
        if hasattr(prompt_ids, "input_ids"):
            prompt_ids = prompt_ids["input_ids"]
        completion_ids = tokenizer(r["completion"], add_special_tokens=False)["input_ids"]
        if tokenizer.eos_token_id is not None:
            completion_ids = [*completion_ids, tokenizer.eos_token_id]
        ids = (list(prompt_ids) + list(completion_ids))[:max_seq_len]
        labels = ([-100] * len(prompt_ids) + list(completion_ids))[:max_seq_len]
        if all(x == -100 for x in labels):
            continue
        examples.append((ids, labels))
    if not examples:
        # Section 6.3 `failed_user`: rows tokenizing to zero trainable tokens, charged $0.
        raise WorkerUserError("NO_TRAINABLE_TOKENS", "no row has completion tokens within max_seq_len")
    return examples


def batches(examples: list, batch_size: int, seed: int, epoch: int) -> list[list]:
    import random

    order = list(range(len(examples)))
    random.Random(seed * 1000 + epoch).shuffle(order)  # noqa: S311 - data order, not crypto
    return [[examples[i] for i in order[s : s + batch_size]] for s in range(0, len(order), batch_size)]


def train_loop(step_fn, examples: list, params: dict[str, Any], meter: Meter, batch_size: int = BATCH_SIZE):
    """`step_fn(batch) -> loss`. Returns (loss_curve, timed_out). Stops before the soft deadline."""
    curve: list[dict[str, Any]] = []
    slowest = 0.0
    step = 0
    for epoch in range(params["epochs"]):
        for batch in batches(examples, batch_size, params["seed"], epoch):
            if meter.expired() or (slowest and meter.remaining_sec() < slowest * 1.5 + 2):
                return curve, True
            t0 = time.monotonic()
            loss = float(step_fn(batch))
            slowest = max(slowest, time.monotonic() - t0)
            step += 1
            curve.append({"step": step, "epoch": epoch + 1, "loss": round(loss, 6)})
    return curve, False


def zip_artifact(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as z:
        for name in sorted(files):
            info = zipfile.ZipInfo(name, date_time=ZIP_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, files[name])
    return buf.getvalue()


def parse(data: bytes, tpl: dict[str, Any]) -> list[dict[str, str]]:
    return parse_finetune(data, max_bytes=tpl["max_input_bytes"], max_items=tpl["max_items"])


# ---------------------------------------------------------------- engine (GPU only)
_BASE: dict[str, Any] = {}


def ensure_loaded(model_id: str, revision: str) -> Any:
    """Load tokenizer + base weights once per container; each job gets a fresh LoRA on top."""
    key = f"{model_id}@{revision}"
    if key not in _BASE:
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        path = spec.weights_dir(model_id, revision, WEIGHTS_ROOT)
        tok = AutoTokenizer.from_pretrained(path, local_files_only=True, trust_remote_code=False)
        if tok.pad_token_id is None:
            tok.pad_token = tok.eos_token
        model = AutoModelForCausalLM.from_pretrained(
            path, local_files_only=True, trust_remote_code=False, dtype=torch.bfloat16
        ).to("cuda")
        _BASE.clear()
        _BASE[key] = {"tokenizer": tok, "model": model}
    return _BASE[key]


def work(engine: Any, rows: list[dict[str, str]], params: dict[str, Any], meter: Meter) -> WorkOutput:
    import tempfile

    import torch
    from peft import LoraConfig, get_peft_model

    tok, base = engine["tokenizer"], engine["model"]
    torch.manual_seed(params["seed"])
    examples = tokenize_rows(tok, rows, params["max_seq_len"])

    cfg = LoraConfig(
        r=params["rank"],
        lora_alpha=params["rank"] * 2,
        lora_dropout=0.05,
        target_modules=LORA_TARGETS,
        task_type="CAUSAL_LM",
    )
    model = get_peft_model(base, cfg)
    try:
        model.train()
        opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=params["lr"])
        pad = tok.pad_token_id

        def step_fn(batch):
            width = max(len(ids) for ids, _ in batch)
            ids = torch.full((len(batch), width), pad, dtype=torch.long)
            labels = torch.full((len(batch), width), -100, dtype=torch.long)
            mask = torch.zeros((len(batch), width), dtype=torch.long)
            for i, (x, y) in enumerate(batch):
                ids[i, : len(x)] = torch.tensor(x)
                labels[i, : len(y)] = torch.tensor(y)
                mask[i, : len(x)] = 1
            out = model(input_ids=ids.cuda(), attention_mask=mask.cuda(), labels=labels.cuda())
            out.loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            opt.zero_grad(set_to_none=True)
            return out.loss.detach().item()

        curve, timed_out = train_loop(step_fn, examples, params, meter)
        with tempfile.TemporaryDirectory() as d:
            model.save_pretrained(d, safe_serialization=True)
            files = {
                "adapter_model.safetensors": (Path(d) / "adapter_model.safetensors").read_bytes(),
                "adapter_config.json": (Path(d) / "adapter_config.json").read_bytes(),
                "loss_curve.json": json.dumps(curve, separators=(",", ":")).encode(),
            }
    finally:
        # Remove the LoRA layers so the cached base model is clean for the next job.
        base = model.unload()
        _BASE[next(iter(_BASE))]["model"] = base
        torch.cuda.empty_cache()

    return WorkOutput(
        data=zip_artifact(files),
        content_type="application/zip",
        filename="adapter.zip",
        metrics={
            "items": len(rows),
            "rows_used": len(examples),
            "steps": len(curve),
            "final_loss": curve[-1]["loss"] if curve else None,
            "loss_curve": curve,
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
def main(fixture: str = "tests/fixtures/finetune_small.jsonl"):
    job = {
        "job_id": "0x" + "00" * 31 + "03",
        "template_version": spec.version_tag(TEMPLATE_ID),
        "model": TPL["models"][0]["id"],
        "params": {"epochs": 1, "rank": 8, "lr": 2e-4, "max_seq_len": 256},
        "input_bytes": Path(fixture).read_bytes(),
        "input_volume_path": None,
        "timeout_sec": 300,
    }
    result = run.remote(job)
    result.pop("output_inline", None)
    print(json.dumps(result, indent=2))
