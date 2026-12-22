"""CPU-only app the API calls to fetch and clean up large outputs from the outputs volume.

The Modal JS client cannot read volume files, so the API calls these functions instead.
Paths are confined to /outputs/<job_id>/.
"""

from __future__ import annotations

import re
import shutil
from pathlib import Path

import modal

from common.modal_base import OUTPUTS_ROOT, outputs_volume

app = modal.App("execpod-outputs")
image = modal.Image.debian_slim(python_version="3.12")

JOB_ID_RE = re.compile(r"^0x[0-9a-f]{64}$")
FILE_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


def _job_dir(job_id: str) -> Path:
    if not JOB_ID_RE.match(job_id):
        raise ValueError("invalid job_id")
    return Path(OUTPUTS_ROOT) / job_id


@app.function(image=image, volumes={OUTPUTS_ROOT: outputs_volume}, timeout=300, block_network=True)
def read_output(job_id: str, filename: str) -> bytes:
    if not FILE_RE.match(filename):
        raise ValueError("invalid filename")
    outputs_volume.reload()
    return (_job_dir(job_id) / filename).read_bytes()


@app.function(image=image, volumes={OUTPUTS_ROOT: outputs_volume}, timeout=120, block_network=True)
def delete_output(job_id: str) -> bool:
    d = _job_dir(job_id)
    outputs_volume.reload()
    if not d.exists():
        return False
    shutil.rmtree(d)
    outputs_volume.commit()
    return True
