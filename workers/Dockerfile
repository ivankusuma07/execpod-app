# syntax=docker/dockerfile:1.7
# One image per locked template, for a Runpod Serverless queue endpoint. Build from the repo root:
#
#   docker build -f workers/Dockerfile --build-arg TEMPLATE=batch_inference --platform linux/amd64 \
#     -t ghcr.io/<owner>/execpod-worker-batch-inference:1.0.0 .
#
# TEMPLATE is the module name: batch_inference | embedding | light_finetune.
# Weights are not baked in: the endpoint's model cache provides the pinned revision at
# /runpod-volume/huggingface-cache/hub (see common/runpod_base.py).
FROM python:3.12-slim-bookworm

ARG TEMPLATE
RUN test -n "$TEMPLATE" || (echo "pass --build-arg TEMPLATE=<module>" && exit 1)

# VLLM_ENABLE_V1_MULTIPROCESSING=0 keeps the vLLM engine in-process (one job per worker).
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    EXECPOD_TEMPLATES_JSON=/app/templates.json \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    HF_DATASETS_OFFLINE=1 \
    VLLM_NO_USAGE_STATS=1 \
    DO_NOT_TRACK=1 \
    TOKENIZERS_PARALLELISM=false \
    USE_HUB_KERNELS=NO \
    VLLM_ENABLE_V1_MULTIPROCESSING=0

COPY --from=ghcr.io/astral-sh/uv:0.11.23 /uv /usr/local/bin/uv

# Triton (used by vLLM and torch.compile) builds a small CUDA helper with a C compiler at run time.
RUN apt-get update \
    && apt-get install -y --no-install-recommends gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY workers/requirements/common.txt workers/requirements/${TEMPLATE}.txt /tmp/req/
RUN uv pip install --system --no-cache -r /tmp/req/common.txt -r /tmp/req/${TEMPLATE}.txt \
    && rm -rf /tmp/req

COPY packages/shared/src/templates.json /app/templates.json
COPY workers/common /app/common
COPY workers/${TEMPLATE}.py /app/handler.py

# No shell entrypoint, no user code: the handler only runs the locked template. The worker user
# gets a writable home: vLLM, torch and Triton write caches under ~/.cache, and the Runpod SDK
# keeps its job-state file in the working directory. /app stays read-only to it.
RUN useradd --uid 10001 --create-home --home-dir /home/worker --shell /usr/sbin/nologin worker
USER worker
WORKDIR /home/worker
ENV HOME=/home/worker \
    XDG_CACHE_HOME=/home/worker/.cache
CMD ["python", "-u", "/app/handler.py"]
