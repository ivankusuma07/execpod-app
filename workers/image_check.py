"""Build each GPU image and import its libraries on a CPU container (no GPU billing).

Catches dependency-resolution and import errors before a GPU deploy, and warms the image cache.

    modal run image_check.py
"""

from __future__ import annotations

import modal

import batch_inference
import embedding
import light_finetune

app = modal.App("execpod-image-check")

# The container re-imports this file, which imports all three template modules (they only import
# lightweight code at module level), so every check image needs all three.
_TEMPLATES = ("batch_inference", "embedding", "light_finetune")
bi_image = batch_inference.image.add_local_python_source(*_TEMPLATES)
emb_image = embedding.image.add_local_python_source(*_TEMPLATES)
ft_image = light_finetune.image.add_local_python_source(*_TEMPLATES)


@app.function(image=bi_image, cpu=2, memory=8192, timeout=900, block_network=True)
def check_batch_inference() -> dict:
    import vllm
    from vllm import LLM, SamplingParams  # noqa: F401

    import common.runner  # noqa: F401

    return {"vllm": str(vllm.__version__)}


@app.function(image=emb_image, cpu=2, memory=4096, timeout=900, block_network=True)
def check_embedding() -> dict:
    import numpy
    import sentence_transformers
    import torch
    import transformers

    return {
        "torch": str(torch.__version__),
        "sentence_transformers": str(sentence_transformers.__version__),
        "transformers": str(transformers.__version__),
        "numpy": str(numpy.__version__),
    }


# Checks return plain str: torch.__version__ is a torch type that needs torch locally to unpickle.
@app.function(image=ft_image, cpu=2, memory=4096, timeout=900, block_network=True)
def check_light_finetune() -> dict:
    import peft
    import torch
    import transformers
    from peft import LoraConfig, get_peft_model  # noqa: F401

    return {
        "torch": str(torch.__version__),
        "transformers": str(transformers.__version__),
        "peft": str(peft.__version__),
    }


@app.local_entrypoint()
def main():
    calls = {
        "batch-inference": check_batch_inference.spawn(),
        "embedding": check_embedding.spawn(),
        "light-finetune": check_light_finetune.spawn(),
    }
    failed = False
    for name, call in calls.items():
        try:
            print(name, call.get())
        except Exception as e:  # noqa: BLE001
            failed = True
            print(name, "FAILED:", type(e).__name__, e)
    if failed:
        raise SystemExit(1)
