from __future__ import annotations

import pytest

from common import spec
from common.hashing import keccak256_hex
from common.inputs import parse_batch_inference, parse_embedding, parse_finetune, strict_loads
from common.metering import iso_ms
from common.result import WorkerUserError


def test_keccak_matches_known_vectors():
    assert keccak256_hex(b"") == "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
    assert keccak256_hex(b"abc") == "0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45"


def test_meter_is_monotonic_and_splits_load(make_meter, clock):
    m = make_meter(60)
    clock.advance(2.5)
    m.mark_loaded()
    clock.advance(1.25)
    m.stop()
    clock.advance(10)  # after stop nothing changes
    assert m.duration_ms == 3750
    assert m.load_ms == 2500
    assert m.run_ms == 1250
    assert m.load_ms + m.run_ms == m.duration_ms


def test_meter_soft_deadline_is_five_seconds_early(make_meter, clock):
    m = make_meter(30)
    clock.advance(24.9)
    assert not m.expired()
    clock.advance(0.2)
    assert m.expired()


def test_iso_ms_format():
    from datetime import UTC, datetime

    assert iso_ms(datetime(2026, 12, 21, 12, 0, 0, 123456, tzinfo=UTC)) == "2026-12-21T12:00:00.123Z"


def test_params_defaults_and_ranges():
    assert spec.validate_params("batch-inference", {}) == {
        "max_tokens": 256,
        "temperature": 0.7,
        "top_p": 1.0,
        "seed": 0,
    }
    for bad in (
        {"max_tokens": 2048},
        {"temperature": -0.1},
        {"top_p": 0},
        {"max_tokens": 1.5},
        {"x": 1},
        {"seed": True},
    ):
        with pytest.raises(spec.ParamError):
            spec.validate_params("batch-inference", bad)
    assert spec.validate_params("embedding", {"output_format": "npy"}) == {
        "normalize": True,
        "output_format": "npy",
    }
    with pytest.raises(spec.ParamError):
        spec.validate_params("light-finetune", {"lr": 1e-3})
    with pytest.raises(spec.ParamError):
        spec.validate_params("embedding", {"normalize": float("nan")})


def test_model_allowlist():
    assert len(spec.model_revision("batch-inference", "Qwen/Qwen2.5-7B-Instruct")) == 40
    with pytest.raises(spec.ParamError):
        spec.model_revision("batch-inference", "meta-llama/evil")


@pytest.mark.parametrize(
    "text", ['{"a": NaN}', '{"a": Infinity}', '{"a": 1e999}', '{"a": 1234567890123456789012}']
)
def test_strict_json_rejects_non_finite_and_huge(text):
    with pytest.raises(ValueError):
        strict_loads(text)


def test_batch_input_rules():
    ok = b'{"id":"a","prompt":"hi"}\n\n{"id":"b","prompt":"yo"}\n'
    assert len(parse_batch_inference(ok, max_bytes=1000, max_items=10)) == 2
    cases = [
        (b'{"id":"a","prompt":"hi"}\n{"id":"a","prompt":"x"}', "INVALID_INPUT"),
        (b"[1,2]", "INVALID_INPUT"),
        (b'{"id":"a"}', "INVALID_INPUT"),
        (b'{"id":"a","prompt":""}', "INVALID_INPUT"),
        (b"\xff\xfe", "INVALID_INPUT"),
        (b"", "INVALID_INPUT"),
        (b"x" * 2000, "INPUT_TOO_LARGE"),
        (b'{"id":"a","prompt":"1"}\n{"id":"b","prompt":"2"}\n{"id":"c","prompt":"3"}', "INPUT_TOO_LARGE"),
    ]
    for data, code in cases:
        with pytest.raises(WorkerUserError) as e:
            parse_batch_inference(data, max_bytes=1000, max_items=2)
        assert e.value.code == code, data


def test_embedding_and_finetune_inputs():
    assert parse_embedding(b'{"texts":["a","b"]}', max_bytes=100, max_items=5) == ["a", "b"]
    for bad in (b'{"texts":[]}', b'{"texts":["a",1]}', b'["a"]', b'{"texts":[""]}'):
        with pytest.raises(WorkerUserError):
            parse_embedding(bad, max_bytes=100, max_items=5)
    rows = parse_finetune(b'{"prompt":"p","completion":"c"}', max_bytes=100, max_items=5)
    assert rows == [{"prompt": "p", "completion": "c"}]
