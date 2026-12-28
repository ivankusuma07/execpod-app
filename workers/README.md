# ExecPod workers (Runpod Serverless)

One Docker image and one Runpod Serverless **queue endpoint** per locked template. Caps, params,
models and pinned revisions come from
[`packages/shared/src/templates.json`](../packages/shared/src/templates.json), the same file the API uses.

| Template | Image (`TEMPLATE` build arg) | GPU pool | Model (v1) |
|---|---|---|---|
| `batch-inference@1.0.0` | `batch_inference` | `AMPERE_24` (24 GB) | Qwen/Qwen2.5-7B-Instruct |
| `embedding@1.0.0` | `embedding` | `AMPERE_24` (24 GB) | BAAI/bge-large-en-v1.5 |
| `light-finetune@1.0.0` | `light_finetune` | `AMPERE_24` (24 GB) | Qwen/Qwen2.5-1.5B-Instruct |

`AMPERE_24` is Runpod's 24 GB pool (L4, RTX A5000, RTX 3090, RTX PRO 6000 MIG 24 GB). A job runs on any card in the pool, so
receipts record the pool id as `gpuType`.

## Guarantees

- Weights come from the endpoint's **cached model** (Runpod model cache, one model per endpoint) at
  `/runpod-volume/huggingface-cache/hub`. The handler loads only the exact revision pinned in
  `templates.json`; a missing or different revision fails as `failed_infra` ($0). Downloading a cached
  model happens before the worker starts and is not billed.
- Libraries run offline (`HF_HUB_OFFLINE` and friends). No user code, no shell, `trust_remote_code=False`,
  and the image runs as an unprivileged user.
- Unlike Modal's `block_network`, Runpod workers have network access: they fetch inputs over 6 MiB from a
  pre-signed GET URL and PUT outputs over 1 MiB to a pre-signed URL, each scoped to one object key and
  expiring with the job's payment deadline.
- Billing window: handler start → handler end (`time.monotonic_ns`). Model load inside the handler is
  billed and reported as `load_ms`; a warm worker reports `load_ms = 0`. Queueing and boot are never billed
  to the user (Runpod bills ExecPod for boot and idle seconds; the margin covers them).
- Soft timeout is `timeout_sec - 5s`. Work runs in chunks and stops before the deadline, returning partial
  output with `exit_status = "timeout"`. The endpoint's execution timeout (`timeout_sec + 300 s`, set per
  job by the API) is the hard kill, which the API treats as `failed_infra` ($0).
- Exit statuses follow the charge policy: `completed` / `timeout` are metered; `failed_user` (input errors
  caps cannot pre-validate) and `failed_infra` (anything else, including OOM) are charged $0.
- `input_hash` / `output_hash` are keccak256 of the exact bytes. Output bytes are canonical (compact JSON,
  `<f4` npy, zip with fixed timestamps), so anyone can recompute the hash from the downloaded artifact.

## Endpoint settings

| Setting | Value | Why |
|---|---|---|
| Type | Queue-based | the API uses `/run`, `/status`, `/cancel` |
| GPU | `AMPERE_24` (`light-finetune` excludes the L4 and RTX 3090 since 2026-12-28: no serverless stock), fallback `ADA_24` only after re-pricing | price in `templates.json` follows the pool |
| Model | the template's model, e.g. `Qwen/Qwen2.5-7B-Instruct` | cached model, pinned to the revision in `templates.json` |
| Min / max workers | 0 / 3 | scale to zero; no always-on cost |
| Idle timeout | 5 s | idle seconds are billed to ExecPod |
| FlashBoot | on | faster restarts, no extra charge |
| Execution timeout | template `hard_cap_sec + 300` | backstop; the API also sends it per job |

The API needs `RUNPOD_API_KEY` and `RUNPOD_ENDPOINT_BATCH_INFERENCE` / `_EMBEDDING` / `_LIGHT_FINETUNE`.

## Commands

```bash
uv sync
uv run pytest -q                 # unit tests, no GPU needed
uv run ruff check . && uv run ruff format --check .

# Build one image from the repo root (the workers-deploy workflow builds and pushes all three to GHCR)
docker build -f workers/Dockerfile --build-arg TEMPLATE=embedding --platform linux/amd64 \
  -t ghcr.io/<owner>/execpod-worker-embedding:1.0.0 .

# After the endpoints exist: measure and update quote coefficients
RUNPOD_API_KEY=... RUNPOD_ENDPOINT_EMBEDDING=... uv run python bench.py --template embedding --write
```
