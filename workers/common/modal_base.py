"""Modal building blocks shared by every template app."""

from __future__ import annotations

import modal

from . import spec

WEIGHTS_VOLUME = "execpod-weights"
OUTPUTS_VOLUME = "execpod-outputs"
WEIGHTS_ROOT = "/weights"
OUTPUTS_ROOT = "/outputs"

# Workers run with block_network=True, so every library must be told to stay offline.
OFFLINE_ENV = {
    "HF_HUB_OFFLINE": "1",
    "TRANSFORMERS_OFFLINE": "1",
    "HF_DATASETS_OFFLINE": "1",
    "VLLM_NO_USAGE_STATS": "1",
    "DO_NOT_TRACK": "1",
    "TOKENIZERS_PARALLELISM": "false",
}

# Weight downloads skip formats we never load (pickles, ONNX, TF/Flax).
WEIGHT_IGNORE_PATTERNS = [
    "*.bin",
    "*.pt",
    "*.pth",
    "*.onnx",
    "onnx/*",
    "*.h5",
    "*.msgpack",
    "*.ot",
    "openvino/*",
]

weights_volume = modal.Volume.from_name(WEIGHTS_VOLUME, create_if_missing=True)
outputs_volume = modal.Volume.from_name(OUTPUTS_VOLUME, create_if_missing=True)

download_image = modal.Image.debian_slim(python_version="3.12").uv_pip_install("huggingface_hub==2.8.0")


def finish_image(image: modal.Image) -> modal.Image:
    """Add the shared runtime and templates.json last (Modal requires local files at the end)."""
    return (
        image.uv_pip_install("pycryptodome==4.8.0")
        .env(OFFLINE_ENV)
        .add_local_file(str(spec.REPO_TEMPLATES_JSON), "/root/templates.json")
        .add_local_python_source("common")
    )


def download(template_id: str) -> list[str]:
    """Download every allowlisted model of a template into the weights volume at its pinned revision."""
    from huggingface_hub import snapshot_download

    done = []
    for m in spec.template(template_id)["models"]:
        target = spec.weights_dir(m["id"], m["revision"], WEIGHTS_ROOT)
        snapshot_download(
            repo_id=m["id"],
            revision=m["revision"],
            local_dir=target,
            ignore_patterns=WEIGHT_IGNORE_PATTERNS,
        )
        done.append(target)
    weights_volume.commit()
    return done
