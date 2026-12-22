"""Template-specific logic with fake engines (no GPU needed)."""

from __future__ import annotations

import io
import json
import zipfile

import numpy as np
import pytest

import batch_inference as bi
import embedding as emb
import light_finetune as ft
from common.result import WorkerUserError


class FakeTokenizer:
    eos_token_id = 0

    def apply_chat_template(self, messages, tokenize=True, add_generation_prompt=True):
        return [1, 2] + [len(w) for w in messages[0]["content"].split()]

    def __call__(self, text, add_special_tokens=False):
        return {"input_ids": [len(w) for w in text.split()]}


# ---- batch-inference
def test_build_prompts_enforces_token_cap():
    rows = [{"id": "a", "prompt": "one two three"}]
    assert bi.build_prompts(FakeTokenizer(), rows, 10) == [[1, 2, 3, 3, 5]]
    with pytest.raises(WorkerUserError) as e:
        bi.build_prompts(FakeTokenizer(), rows, 4)
    assert e.value.code == "PROMPT_TOO_LONG"


def test_generate_chunked_completes(make_meter):
    rows = [{"id": str(i), "prompt": "p"} for i in range(10)]
    prompts = [[1, 2, 3]] * 10
    recs, counts, timed_out = bi.generate_chunked(
        lambda b: [("out", "stop", 4)] * len(b), rows, prompts, make_meter(60), chunk_size=3
    )
    assert not timed_out and len(recs) == 10
    assert counts == {"input_tokens": 30, "output_tokens": 40}
    assert recs[0] == {"id": "0", "completion": "out", "finish_reason": "stop"}


def test_generate_chunked_stops_before_deadline(make_meter, clock):
    rows = [{"id": str(i), "prompt": "p"} for i in range(100)]

    def slow(batch):
        clock.advance(10)
        return [("x", "length", 1)] * len(batch)

    recs, _, timed_out = bi.generate_chunked(slow, rows, [[1]] * 100, make_meter(30), chunk_size=10)
    assert timed_out
    assert 0 < len(recs) < 100


def test_jsonl_output_is_canonical():
    assert bi.to_jsonl([{"id": "a", "completion": "é", "finish_reason": "stop"}]) == (
        '{"id":"a","completion":"é","finish_reason":"stop"}\n'.encode()
    )


# ---- embedding
def test_embedding_serialize_formats():
    v = np.array([[0.5, -1.0], [0.25, 2.0]], dtype=np.float32)
    data, ct, name = emb.serialize(v, "json")
    assert ct == "application/json" and name == "embeddings.json"
    assert json.loads(data) == {"dim": 2, "count": 2, "vectors": [[0.5, -1.0], [0.25, 2.0]]}
    npy, ct2, name2 = emb.serialize(v, "npy")
    assert ct2 == "application/octet-stream" and name2 == "embeddings.npy"
    assert np.array_equal(np.load(io.BytesIO(npy)), v)
    assert emb.serialize(v, "npy")[0] == npy  # deterministic bytes → stable hash


def test_encode_chunked(make_meter, clock):
    texts = [f"t{i}" for i in range(10)]
    vecs, timed_out = emb.encode_chunked(lambda b: np.ones((len(b), 4)), texts, make_meter(60), batch_size=3)
    assert vecs.shape == (10, 4) and not timed_out

    def slow(b):
        clock.advance(20)
        return np.ones((len(b), 4))

    vecs, timed_out = emb.encode_chunked(slow, texts, make_meter(30), batch_size=3)
    assert timed_out and vecs.shape[0] < 10


# ---- light-finetune
def test_tokenize_rows_masks_prompt_and_drops_empty():
    tok = FakeTokenizer()
    ex = ft.tokenize_rows(tok, [{"prompt": "a b", "completion": "ccc"}], max_seq_len=64)
    ids, labels = ex[0]
    assert ids == [1, 2, 1, 1, 3, 0]
    assert labels == [-100, -100, -100, -100, 3, 0]
    with pytest.raises(WorkerUserError) as e:
        ft.tokenize_rows(tok, [{"prompt": "a b c d", "completion": "x"}], max_seq_len=3)
    assert e.value.code == "NO_TRAINABLE_TOKENS"


def test_train_loop_and_timeout(make_meter, clock):
    examples = [([1], [1])] * 20
    params = {"epochs": 2, "seed": 0}
    curve, timed_out = ft.train_loop(lambda b: 1.0, examples, params, make_meter(60), batch_size=8)
    assert not timed_out and len(curve) == 6 and curve[-1]["epoch"] == 2

    def slow(b):
        clock.advance(15)
        return 0.5

    curve, timed_out = ft.train_loop(slow, examples, params, make_meter(30), batch_size=8)
    assert timed_out and 0 < len(curve) < 6


def test_batches_are_seeded():
    ex = list(range(20))
    assert ft.batches(ex, 8, 1, 0) == ft.batches(ex, 8, 1, 0)
    assert ft.batches(ex, 8, 1, 0) != ft.batches(ex, 8, 2, 0)


def test_zip_is_deterministic():
    files = {"b.json": b"{}", "a.bin": b"\x00"}
    z1 = ft.zip_artifact(files)
    assert z1 == ft.zip_artifact(dict(reversed(files.items())))
    assert zipfile.ZipFile(io.BytesIO(z1)).namelist() == ["a.bin", "b.json"]
