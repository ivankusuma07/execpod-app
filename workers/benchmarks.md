# Worker benchmarks

**Not measured yet.** This needs Modal access (`modal setup`) and the three apps deployed; then run
`uv run python bench.py --all --write`, which rewrites this file and sets `"measured": true` on each
template's `quote` block in `packages/shared/src/templates.json`.

Until then the quote coefficients in `templates.json` are rough estimates with `"measured": false`, and
`POST /v1/quote` returns `estimate_measured: false` so clients can see that.
