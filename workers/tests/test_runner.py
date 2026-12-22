"""Runner tests: happy path, timeout path, malformed-after-validation path, infra failure, outputs."""

from __future__ import annotations

import base64
import json
from pathlib import Path

from common import spec
from common.hashing import keccak256_hex
from common.result import INLINE_OUTPUT_LIMIT, WorkerUserError, WorkOutput
from common.runner import execute
from tests.conftest import JOB_ID

FIXTURES = Path(__file__).parent / "fixtures"
RESULT_KEYS = json.loads((FIXTURES / "worker_result_keys.json").read_text())

TPL_ID = "batch-inference"
MODEL = "Qwen/Qwen2.5-7B-Instruct"


def job(**kw):
    base = {
        "job_id": JOB_ID,
        "template_version": spec.version_tag(TPL_ID),
        "model": MODEL,
        "params": {},
        "input_bytes": (FIXTURES / "batch_small.jsonl").read_bytes(),
        "input_volume_path": None,
        "timeout_sec": 60,
    }
    base.update(kw)
    return base


def parse(data, tpl):
    from batch_inference import parse as p

    return p(data, tpl)


def run(clock, meter, j, *, load_s=2.0, work_s=1.0, work=None, tmp_path=None, commit=None):
    def ensure_loaded(model_id, revision):
        clock.advance(load_s)
        return "engine"

    def default_work(engine, rows, params, m):
        clock.advance(work_s)
        body = "".join(
            json.dumps({"id": r["id"], "completion": "ok", "finish_reason": "stop"}) + "\n" for r in rows
        )
        return WorkOutput(body.encode(), "application/jsonl", "output.jsonl", {"items": len(rows)})

    return execute(
        j,
        template_id=TPL_ID,
        parse=parse,
        ensure_loaded=ensure_loaded,
        work=work or default_work,
        outputs_root=str(tmp_path or "/nonexistent"),
        commit=commit,
        meter=meter,
    )


def test_happy_path(clock, make_meter):
    j = job()
    r = run(clock, make_meter(60), j)
    assert r["exit_status"] == "completed"
    assert set(r) == set(RESULT_KEYS)
    assert r["duration_ms"] == 3000 and r["load_ms"] == 2000 and r["run_ms"] == 1000
    assert r["input_hash"] == keccak256_hex(j["input_bytes"])
    assert r["output_hash"] == keccak256_hex(r["output_inline"].encode())
    assert r["output_encoding"] == "utf8"
    assert r["template_version"] == "batch-inference@1.0.0"
    assert r["gpu_type"] == "L4"


def test_warm_container_pays_no_load(clock, make_meter):
    r = run(clock, make_meter(60), job(), load_s=0)
    assert r["load_ms"] == 0 and r["run_ms"] == 1000


def test_timeout_during_load_is_a_charged_timeout(clock, make_meter):
    r = run(clock, make_meter(30), job(timeout_sec=30), load_s=40)
    assert r["exit_status"] == "timeout"
    assert r["error_code"] == "TIMEOUT_DURING_LOAD"
    assert r["output_hash"] is None


def test_partial_output_on_timeout(clock, make_meter):
    def work(engine, rows, params, m):
        clock.advance(1)
        return WorkOutput(
            b'{"id":"q1"}\n', "application/jsonl", "output.jsonl", {"items_completed": 1}, timed_out=True
        )

    r = run(clock, make_meter(60), job(), work=work)
    assert r["exit_status"] == "timeout"
    assert r["output_inline"] == '{"id":"q1"}\n'
    assert r["metrics"]["items_completed"] == 1


def test_malformed_after_validation_is_failed_user(clock, make_meter):
    def work(engine, rows, params, m):
        raise WorkerUserError("PROMPT_TOO_LONG", "too long")

    r = run(clock, make_meter(60), job(), work=work)
    assert r["exit_status"] == "failed_user" and r["error_code"] == "PROMPT_TOO_LONG"


def test_bad_inputs_and_params_are_failed_user(clock, make_meter):
    cases = [
        job(input_bytes=b'{"id":1}'),
        job(params={"max_tokens": 99999}),
        job(model="not/allowed"),
        job(template_version="batch-inference@0.9.0"),
        job(job_id="0x1234"),
        job(input_bytes=None),
        job(input_bytes=None, input_volume_path="/etc/passwd"),
    ]
    for j in cases:
        r = run(clock, make_meter(60), j)
        assert r["exit_status"] == "failed_user", j
        assert set(r) == set(RESULT_KEYS)


def test_unexpected_exception_is_failed_infra_without_leaking_input(clock, make_meter, caplog):
    def work(engine, rows, params, m):
        raise RuntimeError("CUDA out of memory: " + rows[0]["prompt"])

    r = run(clock, make_meter(60), job(), work=work)
    assert r["exit_status"] == "failed_infra"
    assert r["error_message"] == "RuntimeError"
    assert "hash function" not in (r["error_message"] or "")


def test_timeout_is_clamped_to_template_hard_cap(monkeypatch):
    import common.runner as runner

    seen = []

    class SpyMeter(runner.Meter):
        def __init__(self, timeout_sec, **kw):
            seen.append(timeout_sec)
            super().__init__(timeout_sec, **kw)

    monkeypatch.setattr(runner, "Meter", SpyMeter)
    for bogus in (10**9, -5, "60", True, None):
        execute(
            job(timeout_sec=bogus),
            template_id=TPL_ID,
            parse=parse,
            ensure_loaded=lambda *a: None,
            work=lambda *a: WorkOutput(b"", "text/plain", "o.txt", {}),
        )
    assert seen == [600, 600, 600, 600, 600]


def test_large_output_goes_to_volume(clock, make_meter, tmp_path):
    big = b"x" * (INLINE_OUTPUT_LIMIT + 1)
    commits = []

    def work(engine, rows, params, m):
        return WorkOutput(big, "application/octet-stream", "embeddings.npy", {})

    r = run(clock, make_meter(60), job(), work=work, tmp_path=tmp_path, commit=lambda: commits.append(1))
    assert r["output_inline"] is None
    assert r["output_volume_path"].endswith(f"{JOB_ID}/embeddings.npy")
    assert Path(r["output_volume_path"]).read_bytes() == big
    assert r["output_hash"] == keccak256_hex(big)
    assert commits == [1]


def test_small_binary_output_is_base64(clock, make_meter):
    def work(engine, rows, params, m):
        return WorkOutput(b"\x00\x01", "application/zip", "adapter.zip", {})

    r = run(clock, make_meter(60), job(), work=work)
    assert r["output_encoding"] == "base64"
    assert base64.b64decode(r["output_inline"]) == b"\x00\x01"
    assert r["output_hash"] == keccak256_hex(b"\x00\x01")
