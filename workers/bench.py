"""Benchmark deployed workers and fit the Section 7.3 quote coefficients.

    uv run python bench.py --template embedding            # run + print
    uv run python bench.py --all --write                   # update templates.json + benchmarks.md

For each template it runs one cold call (container scaled to zero first is not guaranteed by Modal,
so the first call's load_ms is taken as the cold-load sample) and several warm calls at increasing
sizes, then fits run_ms = per_item_ms × items + per_token_ms × tokens by least squares.
Requires a Modal token (`modal setup`) and the apps deployed in the current Modal environment.
"""

from __future__ import annotations

import argparse
import json
import secrets
from datetime import UTC, datetime
from pathlib import Path

import numpy as np

from common import spec

HERE = Path(__file__).parent
SIZES = {"batch-inference": [8, 32, 128], "embedding": [64, 512, 4096], "light-finetune": [32, 128, 512]}
WORDS = "the quick brown fox jumps over a lazy dog while GPUs meter every second of work".split()


def text(n_words: int, seed: int) -> str:
    return " ".join(WORDS[(seed + i) % len(WORDS)] for i in range(n_words))


def make_input(template_id: str, n: int) -> tuple[bytes, int]:
    """Return (input bytes, rough token estimate ≈ words × 1.3)."""
    if template_id == "batch-inference":
        rows = [{"id": f"r{i}", "prompt": f"Write two sentences about: {text(12, i)}"} for i in range(n)]
        return "\n".join(json.dumps(r) for r in rows).encode(), int(n * (16 + 64) * 1.3)
    if template_id == "embedding":
        return json.dumps({"texts": [text(40, i) for i in range(n)]}).encode(), int(n * 40 * 1.3)
    rows = [{"prompt": f"Repeat: {text(10, i)}", "completion": text(20, i)} for i in range(n)]
    return "\n".join(json.dumps(r) for r in rows).encode(), int(n * 32 * 1.3)


def params(template_id: str) -> dict:
    return {"batch-inference": {"max_tokens": 64}, "embedding": {}, "light-finetune": {"epochs": 1}}[
        template_id
    ]


def bench(template_id: str) -> dict:
    import modal

    tpl = spec.template(template_id)
    fn = modal.Function.from_name(tpl["modal_app"], tpl["modal_function"])
    samples = []
    for n in SIZES[template_id]:
        data, tokens = make_input(template_id, n)
        job = {
            "job_id": "0x" + secrets.token_hex(32),
            "template_version": spec.version_tag(template_id),
            "model": tpl["models"][0]["id"],
            "params": params(template_id),
            "input_bytes": data,
            "input_volume_path": None,
            "timeout_sec": tpl["hard_cap_sec"],
        }
        r = fn.remote(job)
        if r["exit_status"] != "completed":
            raise RuntimeError(f"{template_id} n={n}: {r['exit_status']} {r['error_code']}")
        samples.append(
            {"items": n, "tokens": tokens, **{k: r[k] for k in ("duration_ms", "load_ms", "run_ms")}}
        )
        print(f"  {template_id} items={n} load={r['load_ms']}ms run={r['run_ms']}ms")
    x = np.array([[s["items"], s["tokens"]] for s in samples], dtype=float)
    y = np.array([s["run_ms"] for s in samples], dtype=float)
    coef, *_ = np.linalg.lstsq(x, y, rcond=None)
    per_item, per_token = (max(0.0, float(c)) for c in coef)
    return {
        "samples": samples,
        "load_ms": max(s["load_ms"] for s in samples),
        "per_item_ms": round(per_item, 4),
        "per_token_ms": round(per_token, 4),
    }


def write(results: dict[str, dict]) -> None:
    path = spec.REPO_TEMPLATES_JSON
    data = json.loads(path.read_text(encoding="utf-8"))
    for tid, res in results.items():
        data["templates"][tid]["quote"] = {
            "measured": True,
            "load_ms": res["load_ms"],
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
            f"\nFitted: load_ms = {res['load_ms']}, per_item_ms = {res['per_item_ms']}, "
            f"per_token_ms = {res['per_token_ms']}\n"
        )
    (HERE / "benchmarks.md").write_text("\n".join(lines), encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--template", choices=list(SIZES))
    ap.add_argument("--all", action="store_true")
    ap.add_argument(
        "--write", action="store_true", help="update templates.json quote coefficients + benchmarks.md"
    )
    a = ap.parse_args()
    ids = list(SIZES) if a.all else [a.template]
    if not ids or ids == [None]:
        ap.error("pass --template or --all")
    results = {tid: bench(tid) for tid in ids}
    print(
        json.dumps(
            {k: {kk: v for kk, v in r.items() if kk != "samples"} for k, r in results.items()}, indent=2
        )
    )
    if a.write:
        write(results)


if __name__ == "__main__":
    main()
