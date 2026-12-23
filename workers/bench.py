"""Benchmark the deployed Runpod endpoints and fit the Section 7.3 quote coefficients.

    uv run python bench.py --template embedding            # run + print
    uv run python bench.py --all --write                   # update templates.json + benchmarks.md

Needs RUNPOD_API_KEY and RUNPOD_ENDPOINT_<TEMPLATE> (e.g. RUNPOD_ENDPOINT_BATCH_INFERENCE) in the
environment. Outputs above the worker's inline limit (light-finetune adapters) need --put-url, a
pre-signed PUT URL the worker may overwrite; templates that need it are skipped without one.

For each template it runs one call per size, in order, with the template's default params; the first
call's load_ms is taken as the cold-load sample (a cold worker is not guaranteed, so check the endpoint
has scaled to zero first). Then it fits run_ms = overhead_ms + per_item_ms × items (see fit()).
"""

from __future__ import annotations

import argparse
import base64
import json
import math
import os
import secrets
import time
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

import numpy as np

from common import spec

HERE = Path(__file__).parent
# Embedding sizes keep the .npy output under the 1 MiB inline limit (192 × 1024 float32 = 768 KiB).
SIZES = {"batch-inference": [8, 32, 128], "embedding": [32, 96, 192], "light-finetune": [32, 128, 512]}
NEEDS_UPLOAD = {"light-finetune"}
API = "https://api.runpod.ai/v2"
WORDS = "the quick brown fox jumps over a lazy dog while GPUs meter every second of work".split()


def text(n_words: int, seed: int) -> str:
    return " ".join(WORDS[(seed + i) % len(WORDS)] for i in range(n_words))


def make_input(template_id: str, n: int) -> tuple[bytes, int]:
    """Return (input bytes, token estimate as the API's quote computes it: ceil(bytes / 4))."""
    if template_id == "batch-inference":
        rows = [{"id": f"r{i}", "prompt": f"Write two sentences about: {text(12, i)}"} for i in range(n)]
        data = "\n".join(json.dumps(r) for r in rows).encode()
    elif template_id == "embedding":
        data = json.dumps({"texts": [text(40, i) for i in range(n)]}).encode()
    else:
        rows = [{"prompt": f"Repeat: {text(10, i)}", "completion": text(20, i)} for i in range(n)]
        data = "\n".join(json.dumps(r) for r in rows).encode()
    return data, -(-len(data) // 4)


def params(template_id: str) -> dict:
    """Template defaults, except embedding's npy output, which keeps 192 × 1024 floats inline."""
    return {"embedding": {"output_format": "npy"}}.get(template_id, {})


def _call(method: str, url: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(  # noqa: S310 - fixed https API base
        url,
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
        headers={
            "Authorization": f"Bearer {os.environ['RUNPOD_API_KEY']}",
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=60) as r:  # noqa: S310
        return json.loads(r.read())


def run_job(endpoint_id: str, job: dict, timeout_sec: int) -> dict:
    """Submit with /run and poll /status until the job is terminal."""
    policy = {"executionTimeout": timeout_sec * 1000}
    sub = _call("POST", f"{API}/{endpoint_id}/run", {"input": job, "policy": policy})
    deadline = time.monotonic() + timeout_sec + 900  # queue + cold start allowance
    while time.monotonic() < deadline:
        st = _call("GET", f"{API}/{endpoint_id}/status/{sub['id']}")
        if st["status"] == "COMPLETED":
            return st["output"]
        if st["status"] in ("FAILED", "CANCELLED", "TIMED_OUT"):
            raise RuntimeError(f"Runpod job {sub['id']} ended {st['status']}")
        time.sleep(3)
    raise RuntimeError(f"Runpod job {sub['id']} still running after the bench deadline")


def endpoint_for(template_id: str) -> str:
    key = "RUNPOD_ENDPOINT_" + template_id.upper().replace("-", "_")
    if not os.environ.get(key):
        raise SystemExit(f"set {key} to the template's endpoint id")
    return os.environ[key]


def bench(template_id: str, put_url: str | None) -> dict:
    tpl = spec.template(template_id)
    endpoint_id = endpoint_for(template_id)
    samples = []
    for n in SIZES[template_id]:
        data, tokens = make_input(template_id, n)
        job = {
            "job_id": "0x" + secrets.token_hex(32),
            "template_version": spec.version_tag(template_id),
            "model": tpl["models"][0]["id"],
            "params": params(template_id),
            "input_b64": base64.b64encode(data).decode("ascii"),
            "input_url": None,
            "output_put_url": put_url or "https://invalid.example/no-upload",
            "timeout_sec": tpl["hard_cap_sec"],
        }
        r = run_job(endpoint_id, job, tpl["hard_cap_sec"] + 60)
        if r["exit_status"] != "completed":
            raise RuntimeError(f"{template_id} n={n}: {r['exit_status']} {r['error_code']}")
        samples.append(
            {"items": n, "tokens": tokens, **{k: r[k] for k in ("duration_ms", "load_ms", "run_ms")}}
        )
        print(f"  {template_id} items={n} load={r['load_ms']}ms run={r['run_ms']}ms")
    return {"samples": samples, **fit(samples)}


def fit(samples: list[dict]) -> dict:
    """Quote coefficients from benchmark samples.

    The benchmark inputs grow tokens in lockstep with items, so the two cannot be told apart: fitting
    both makes a near-singular system and wild coefficients (a 70 s per-row light-finetune fit). Fit
    run_ms = overhead_ms + per_item_ms × items instead.

    An AMPERE_24 worker can land on an L4, A5000 or 3090, and an estimate that is too low misleads the
    customer more than one that is too high. So take the slowest cold load, and the smallest overhead
    that leaves no sample under-quoted.
    """
    items = np.array([s["items"] for s in samples], dtype=float)
    run = np.array([s["run_ms"] for s in samples], dtype=float)
    slope = max(0.0, float(np.polyfit(items, run, 1)[0]))
    return {
        "load_ms": max(s["load_ms"] for s in samples),
        "overhead_ms": max(0, math.ceil(float(np.max(run - slope * items)))),
        "per_item_ms": round(slope, 4),
        "per_token_ms": 0.0,
    }


def write(results: dict[str, dict]) -> None:
    path = spec.REPO_TEMPLATES_JSON
    data = json.loads(path.read_text(encoding="utf-8"))
    for tid, res in results.items():
        data["templates"][tid]["quote"] = {
            "measured": True,
            "load_ms": res["load_ms"],
            "overhead_ms": res["overhead_ms"],
            "per_item_ms": res["per_item_ms"],
            "per_token_ms": res["per_token_ms"],
        }
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")

    cmd = "uv run python bench.py --all --write"
    lines = [f"# Worker benchmarks\n\nMeasured {datetime.now(UTC):%Y-%m-%d} with `{cmd}`.\n"]
    for tid, res in results.items():
        gpu = spec.template(tid)["gpu_type"]
        lines.append(
            f"\n## {spec.version_tag(tid)} ({gpu})\n\n| items | est. tokens | load ms | run ms | total ms |"
        )
        lines.append("|---:|---:|---:|---:|---:|")
        for s in res["samples"]:
            lines.append(
                f"| {s['items']} | {s['tokens']} | {s['load_ms']} | {s['run_ms']} | {s['duration_ms']} |"
            )
        lines.append(
            f"\nFitted: load_ms = {res['load_ms']}, overhead_ms = {res['overhead_ms']}, "
            f"per_item_ms = {res['per_item_ms']}, per_token_ms = {res['per_token_ms']}\n"
        )
    (HERE / "benchmarks.md").write_text("\n".join(lines), encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--template", choices=list(SIZES))
    ap.add_argument("--all", action="store_true")
    ap.add_argument(
        "--write", action="store_true", help="update templates.json quote coefficients + benchmarks.md"
    )
    ap.add_argument("--put-url", help="pre-signed PUT URL for outputs above the inline limit")
    a = ap.parse_args()
    ids = list(SIZES) if a.all else [a.template]
    if not ids or ids == [None]:
        ap.error("pass --template or --all")
    skipped = [t for t in ids if t in NEEDS_UPLOAD and not a.put_url]
    for t in skipped:
        print(f"skipping {t}: its output needs --put-url")
    results = {tid: bench(tid, a.put_url) for tid in ids if tid not in skipped}
    print(
        json.dumps(
            {k: {kk: v for kk, v in r.items() if kk != "samples"} for k, r in results.items()}, indent=2
        )
    )
    if a.write:
        write(results)


if __name__ == "__main__":
    main()
