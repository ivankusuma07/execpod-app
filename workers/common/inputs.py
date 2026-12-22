"""Strict input parsing. The API validates first; workers re-validate as defense in depth.

Rules (Section 15): size limit before parse, strict UTF-8, no NaN/Infinity, no huge numbers,
every record must be a JSON object with the expected string fields.
"""

from __future__ import annotations

import json
from typing import Any

from .result import WorkerUserError

MAX_INT_DIGITS = 18
MAX_ID_CHARS = 128


def _reject_constant(name: str) -> Any:
    raise ValueError(f"{name} is not allowed")


def _parse_int(s: str) -> int:
    if len(s.lstrip("-")) > MAX_INT_DIGITS:
        raise ValueError("number too large")
    return int(s)


def _parse_float(s: str) -> float:
    v = float(s)
    if v != v or v in (float("inf"), float("-inf")):
        raise ValueError("number out of range")
    return v


def strict_loads(text: str) -> Any:
    return json.loads(text, parse_constant=_reject_constant, parse_int=_parse_int, parse_float=_parse_float)


def _decode(data: bytes, max_bytes: int) -> str:
    if len(data) > max_bytes:
        raise WorkerUserError("INPUT_TOO_LARGE", f"input is {len(data)} bytes; limit is {max_bytes}")
    if len(data) == 0:
        raise WorkerUserError("INVALID_INPUT", "input is empty")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as e:
        raise WorkerUserError("INVALID_INPUT", "input is not valid UTF-8") from e
    return text.removeprefix("\ufeff")


def parse_jsonl(
    data: bytes, *, max_bytes: int, max_items: int, fields: tuple[str, ...]
) -> list[dict[str, str]]:
    """Parse JSONL where every line is an object with the given non-empty string fields."""
    text = _decode(data, max_bytes)
    rows: list[dict[str, str]] = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        if len(rows) >= max_items:
            raise WorkerUserError("INPUT_TOO_LARGE", f"more than {max_items} items")
        try:
            obj = strict_loads(line)
        except ValueError as e:
            raise WorkerUserError("INVALID_INPUT", f"line {lineno}: invalid JSON ({e})") from e
        if not isinstance(obj, dict):
            raise WorkerUserError("INVALID_INPUT", f"line {lineno}: expected a JSON object")
        row: dict[str, str] = {}
        for f in fields:
            v = obj.get(f)
            if not isinstance(v, str) or not v:
                raise WorkerUserError(
                    "INVALID_INPUT", f"line {lineno}: field {f!r} must be a non-empty string"
                )
            row[f] = v
        rows.append(row)
    if not rows:
        raise WorkerUserError("INVALID_INPUT", "input has no records")
    return rows


def parse_batch_inference(data: bytes, *, max_bytes: int, max_items: int) -> list[dict[str, str]]:
    rows = parse_jsonl(data, max_bytes=max_bytes, max_items=max_items, fields=("id", "prompt"))
    seen: set[str] = set()
    for r in rows:
        if len(r["id"]) > MAX_ID_CHARS:
            raise WorkerUserError("INVALID_INPUT", f"id longer than {MAX_ID_CHARS} chars")
        if r["id"] in seen:
            raise WorkerUserError("INVALID_INPUT", f"duplicate id {r['id'][:32]!r}")
        seen.add(r["id"])
    return rows


def parse_finetune(data: bytes, *, max_bytes: int, max_items: int) -> list[dict[str, str]]:
    return parse_jsonl(data, max_bytes=max_bytes, max_items=max_items, fields=("prompt", "completion"))


def parse_embedding(data: bytes, *, max_bytes: int, max_items: int) -> list[str]:
    text = _decode(data, max_bytes)
    try:
        obj = strict_loads(text)
    except ValueError as e:
        raise WorkerUserError("INVALID_INPUT", f"invalid JSON ({e})") from e
    texts = obj.get("texts") if isinstance(obj, dict) else None
    if not isinstance(texts, list) or not texts:
        raise WorkerUserError("INVALID_INPUT", 'expected {"texts": [non-empty list of strings]}')
    if len(texts) > max_items:
        raise WorkerUserError("INPUT_TOO_LARGE", f"more than {max_items} texts")
    for i, t in enumerate(texts):
        if not isinstance(t, str) or not t:
            raise WorkerUserError("INVALID_INPUT", f"texts[{i}] must be a non-empty string")
    return texts
