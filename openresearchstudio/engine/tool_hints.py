"""What a server says about its own tools, such as "this one can delete things".

The catalog keeps these hints as JSON. The protocol spells them `destructiveHint`, but the Python
models of `mcp` 2 call the field `destructive_hint`, and catalogs saved by earlier versions hold
that spelling. Everything that reads the hints goes through `load_hints`, which knows both.
"""

from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel
from pydantic.alias_generators import to_camel


def dump_hints(annotations: BaseModel | None) -> str | None:
    """JSON for the catalog, spelled as in the protocol."""
    if annotations is None:
        return None
    return json.dumps(annotations.model_dump(exclude_none=True, by_alias=True), default=str)


def load_hints(raw: str | None) -> dict[str, Any] | None:
    """The saved hints, spelled as in the protocol whatever version saved them."""
    try:
        parsed = json.loads(raw) if raw else None
    except (json.JSONDecodeError, TypeError):
        return None
    if not isinstance(parsed, dict):
        return None
    return {to_camel(str(key)) if "_" in str(key) else key: value for key, value in parsed.items()}
