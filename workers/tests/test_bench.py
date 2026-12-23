"""The benchmark fit must give sane quote coefficients from real (collinear) benchmark samples."""

import bench


def _samples(load_ms: int, rows: list[tuple[int, int]]) -> list[dict]:
    out = []
    for i, (items, run_ms) in enumerate(rows):
        load = load_ms if i == 0 else 0
        out.append({"items": items, "tokens": items * 42, "load_ms": load, "run_ms": run_ms})
    return out


def test_light_finetune_samples_fit_per_row_and_overhead():
    # Measured on 2026-12-23; the old two-feature fit turned these into 70221 ms per row.
    fit = bench.fit(_samples(13574, [(32, 2778), (128, 3434), (512, 10480)]))
    assert 14 < fit["per_item_ms"] < 18
    assert fit["per_token_ms"] == 0.0
    # Cold load plus a ~1-2.5 s fixed trainer overhead.
    assert 13574 + 1000 < fit["load_ms"] < 13574 + 2500


def test_negative_fit_parts_clamp_to_zero():
    fit = bench.fit(_samples(17115, [(32, 375), (96, 256), (192, 514)]))
    assert fit["per_item_ms"] >= 0 and fit["load_ms"] >= 17115


def test_token_estimate_matches_the_api_quote():
    data, tokens = bench.make_input("embedding", 8)
    assert tokens == -(-len(data) // 4)
