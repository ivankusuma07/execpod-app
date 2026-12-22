"""Template spec loader. Reads the same templates.json as packages/shared (single source of truth)."""

from __future__ import annotations

import json
import math
import os
from functools import cache
from pathlib import Path
from typing import Any

# In the worker image EXECPOD_TEMPLATES_JSON points at the baked-in copy; locally we read it from the repo.
_CANDIDATES = (
    Path(os.environ.get("EXECPOD_TEMPLATES_JSON", "/nonexistent")),
    Path("/root/templates.json"),
    Path(__file__).resolve().parents[2] / "packages" / "shared" / "src" / "templates.json",
)

REPO_TEMPLATES_JSON = _CANDIDATES[2]


class ParamError(ValueError):
    pass


@cache
def load_spec() -> dict[str, Any]:
    for p in _CANDIDATES:
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except (FileNotFoundError, PermissionError, NotADirectoryError):
            continue
    raise FileNotFoundError("templates.json not found")


def template(template_id: str) -> dict[str, Any]:
    return load_spec()["templates"][template_id]


def version_tag(template_id: str) -> str:
    return f"{template_id}@{template(template_id)['version']}"


def model_revision(template_id: str, model_id: str) -> str:
    for m in template(template_id)["models"]:
        if m["id"] == model_id and m["enabled"]:
            return m["revision"]
    raise ParamError(f"model {model_id!r} is not allowed for {template_id}")


def weights_dir(model_id: str, revision: str, root: str = "/weights") -> str:
    return f"{root}/{model_id}/{revision}"


def validate_params(template_id: str, params: dict[str, Any]) -> dict[str, Any]:
    """Mirror of paramsSchema() in packages/shared: fills defaults, rejects unknown keys and bad ranges."""
    specs: dict[str, dict[str, Any]] = template(template_id)["params"]
    if not isinstance(params, dict):
        raise ParamError("params must be an object")
    unknown = set(params) - set(specs)
    if unknown:
        raise ParamError(f"unknown params: {sorted(unknown)}")
    out: dict[str, Any] = {}
    for name, spec in specs.items():
        v = params.get(name, spec["default"])
        t = spec["type"]
        if t == "boolean":
            if not isinstance(v, bool):
                raise ParamError(f"{name} must be a boolean")
        elif t == "string":
            if v not in spec["enum"]:
                raise ParamError(f"{name} must be one of {spec['enum']}")
        else:
            if isinstance(v, bool) or not isinstance(v, int | float) or not math.isfinite(v):
                raise ParamError(f"{name} must be a number")
            if t == "integer" and (not float(v).is_integer()):
                raise ParamError(f"{name} must be an integer")
            if "minimum" in spec and v < spec["minimum"]:
                raise ParamError(f"{name} must be >= {spec['minimum']}")
            if "exclusiveMinimum" in spec and v <= spec["exclusiveMinimum"]:
                raise ParamError(f"{name} must be > {spec['exclusiveMinimum']}")
            if v > spec["maximum"]:
                raise ParamError(f"{name} must be <= {spec['maximum']}")
            v = int(v) if t == "integer" else float(v)
        out[name] = v
    return out
