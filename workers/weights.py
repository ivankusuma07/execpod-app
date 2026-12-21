"""CPU-only app that downloads every allowlisted model into the weights volume at its pinned revision.

Kept separate from the GPU apps so no GPU function ever has network access.

    modal run weights.py                       # all templates
    modal run weights.py --template embedding  # one template
"""

from __future__ import annotations

import modal

from common.modal_base import WEIGHTS_ROOT, download, download_image, weights_volume
from common.spec import REPO_TEMPLATES_JSON

app = modal.App("execpod-weights")
image = download_image.add_local_file(
    str(REPO_TEMPLATES_JSON), "/root/templates.json"
).add_local_python_source("common")

TEMPLATE_IDS = ("batch-inference", "embedding", "light-finetune")


@app.function(image=image, volumes={WEIGHTS_ROOT: weights_volume}, timeout=3600, cpu=2, memory=4096)
def download_weights(template_id: str) -> list[str]:
    return download(template_id)


@app.local_entrypoint()
def main(template: str = ""):
    ids = [template] if template else list(TEMPLATE_IDS)
    for tid, paths in zip(ids, download_weights.map(ids), strict=True):
        print(tid, "->", ", ".join(paths))
