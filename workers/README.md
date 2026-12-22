# ExecPod workers (Modal)

One Modal app per locked template. Caps, params, models and pinned revisions come from
[`packages/shared/src/templates.json`](../packages/shared/src/templates.json), the same file the API uses.

| Template | App | GPU | Model (v1) |
|---|---|---|---|
| `batch-inference@1.0.0` | `execpod-batch-inference` | L4 | Qwen/Qwen2.5-7B-Instruct |
| `embedding@1.0.0` | `execpod-embedding` | L4 | BAAI/bge-large-en-v1.5 |
| `light-finetune@1.0.0` | `execpod-light-finetune` | A10G | Qwen/Qwen2.5-1.5B-Instruct |

## Guarantees

- Weights are downloaded by a separate CPU-only app (`weights.py`), so no GPU function has network access.
- GPU functions run with `block_network=True`. Weights are read from the `execpod-weights` volume and
  inputs arrive as function arguments. No user code, no shell, `trust_remote_code=False`.
- Billing window: handler start → handler end (`time.monotonic_ns`). Model load inside the handler is
  billed and reported as `load_ms`; a warm container reports `load_ms = 0`. Queueing and boot are never billed.
- Soft timeout is `timeout_sec - 5s`. Work runs in chunks and stops before the deadline, returning partial
  output with `exit_status = "timeout"`. The caller's `timeout_sec` is clamped to the template hard cap.
- Exit statuses follow the charge policy: `completed` / `timeout` are metered; `failed_user` (input errors
  caps cannot pre-validate) and `failed_infra` (anything else, including OOM) are charged $0.
- `input_hash` / `output_hash` are keccak256 of the exact bytes. Output bytes are canonical (compact JSON,
  `<f4` npy, zip with fixed timestamps), so anyone can recompute the hash from the downloaded artifact.
- Outputs ≤ 4 MB come back inline (`utf8` or `base64`); larger ones go to the `execpod-outputs` volume at
  `/outputs/<job_id>/<file>` for the API to copy to object storage.

## Commands

```bash
uv sync
uv run pytest -q                 # unit tests, no GPU needed
uv run ruff check . && uv run ruff format --check .

modal setup                      # once, stores a Modal token
modal run weights.py              # CPU-only app: downloads every model at its pinned revision
modal deploy batch_inference.py
modal run batch_inference.py --fixture tests/fixtures/batch_small.jsonl   # smoke test

uv run python bench.py --all --write   # measure and update quote coefficients
```

Use `MODAL_ENVIRONMENT=testnet` / `mainnet` to deploy to the per-network Modal environments.
