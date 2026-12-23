# Worker benchmarks

Measured 2026-12-23 with `uv run python bench.py --all --write`.


## batch-inference@1.0.0 (AMPERE_24)

| items | est. tokens | load ms | run ms | total ms |
|---:|---:|---:|---:|---:|
| 8 | 226 | 93457 | 980 | 94437 |
| 32 | 910 | 1 | 1555 | 1556 |
| 128 | 3653 | 2 | 3745 | 3747 |

Fitted: load_ms = 93457, overhead_ms = 820, per_item_ms = 22.9762, per_token_ms = 0.0


## embedding@1.0.0 (AMPERE_24)

| items | est. tokens | load ms | run ms | total ms |
|---:|---:|---:|---:|---:|
| 32 | 1627 | 14418 | 381 | 14799 |
| 96 | 4875 | 0 | 266 | 266 |
| 192 | 9747 | 1 | 501 | 502 |

Fitted: load_ms = 14418, overhead_ms = 353, per_item_ms = 0.884, per_token_ms = 0.0


## light-finetune@1.0.0 (AMPERE_24)

| items | est. tokens | load ms | run ms | total ms |
|---:|---:|---:|---:|---:|
| 32 | 1512 | 14119 | 2683 | 16802 |
| 128 | 6048 | 1 | 3371 | 3372 |
| 512 | 24192 | 4 | 9611 | 9615 |
| 32 (earlier run) | — | 13574 | 2778 | 16352 |
| 128 (earlier run) | — | 0 | 3434 | 3434 |
| 512 (earlier run) | — | 0 | 10480 | 10480 |
| 32 (paid testnet job, L4) | 522 | 17225 | 3554 | 20779 |

The last four rows were added by hand: `bench.py --write` replaces this file with its own run only.

Fitted: load_ms = 17225, overhead_ms = 3070, per_item_ms = 15.1462, per_token_ms = 0.0
