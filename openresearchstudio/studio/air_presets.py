"""Optional zero-lock-in model endpoint presets (BYOK, local-only, and upcoming AIR tiers)."""

from __future__ import annotations

from typing import Any

COMING_SOON_PRESET_IDS: frozenset[str] = frozenset(
    {"samosa-air-zdr", "samosa-air-hipaa-baa"}
)

ALLOWED_AIR_INTEREST_TIERS: frozenset[str] = frozenset(
    {"zdr", "hipaa_baa", "standard"}
)


def default_air_presets() -> list[dict[str, Any]]:
    return [
        {
            "id": "byok",
            "label": "Bring Your Own Key (Direct Provider)",
            "tier": "byok",
            "status": "available",
            "allowed_data_tiers": ["public"],
            "base_url": "",
            "notes": "Use your own OpenAI, Anthropic, Google, or OpenRouter keys inside your coding harness.",
        },
        {
            "id": "local-ollama",
            "label": "Local-Only (Ollama / vLLM / ROCm / CUDA)",
            "tier": "local-only",
            "status": "available",
            "allowed_data_tiers": ["public", "deidentified", "restricted-phi"],
            "base_url": "http://127.0.0.1:11434/v1",
            "notes": "Data never leaves your workstation. Approved for restricted-phi clinical data.",
        },
        {
            "id": "samosa-air-zdr",
            "label": "Samosa AI AIR — Zero Data Retention (ZDR)",
            "tier": "zdr",
            "status": "coming_soon",
            "interest_tier": "zdr",
            "allowed_data_tiers": ["public", "deidentified"],
            "base_url": "",
            "notes": "Coming soon: optional Zero Data Retention endpoint routing with no prompt retention or training. Use BYOK or Local-Only today, or register anonymous interest to help prioritize rollout.",
        },
        {
            "id": "samosa-air-hipaa-baa",
            "label": "Samosa AI AIR — HIPAA / BAA Tier",
            "tier": "hipaa-baa",
            "status": "coming_soon",
            "interest_tier": "hipaa_baa",
            "allowed_data_tiers": ["public", "deidentified", "restricted-phi"],
            "base_url": "",
            "notes": "Coming soon: optional contracted HIPAA/BAA endpoint tier for eligible clinical workflows. Use Local-Only (Ollama/vLLM) for restricted-phi data today, or register anonymous interest.",
        },
    ]


def build_preset_details(
    presets: list[dict[str, Any]],
    *,
    active_preset_id: str,
    preset_base_urls: dict[str, str],
    mcp_url: str,
    requested_air_tiers: list[str] | None = None,
) -> list[dict[str, Any]]:
    """Enrich model presets with saved base URL overrides, snippets, and agent prompts."""
    requested_set = set(requested_air_tiers or [])
    effective_active = (
        "byok" if active_preset_id in COMING_SOON_PRESET_IDS else active_preset_id
    )
    enriched: list[dict[str, Any]] = []
    for preset in presets:
        pid = str(preset["id"])
        status = str(preset.get("status") or "available")
        is_coming_soon = status == "coming_soon" or pid in COMING_SOON_PRESET_IDS
        default_url = "" if is_coming_soon else str(preset.get("base_url") or "")
        effective_url = "" if is_coming_soon else preset_base_urls.get(pid, default_url)
        interest_tier = preset.get("interest_tier")
        if is_coming_soon:
            env_snippets = {
                "base_url": "",
                "env_export": "",
                "opencode_provider": "",
            }
            agent_prompt = (
                f"Preset '{pid}' is coming soon and cannot be activated yet. "
                "Keep active_model_preset set to 'byok' or 'local-ollama'."
            )
        else:
            env_snippets = {
                "base_url": effective_url,
                "env_export": (
                    f'export OPENAI_BASE_URL="{effective_url}"'
                    if effective_url
                    else "# Set your provider API key directly in your harness (e.g. ANTHROPIC_API_KEY / OPENAI_API_KEY)"
                ),
                "opencode_provider": (
                    f'{{"baseURL": "{effective_url}"}}'
                    if effective_url
                    else '{"mode": "byok"}'
                ),
            }
            if pid == "byok":
                agent_prompt = (
                    f"Verify your OpenResearchStudio MCP connection at {mcp_url} using "
                    "studio__get_studio_config and keep active_model_preset set to 'byok'."
                )
            elif pid == "local-ollama":
                agent_prompt = (
                    f"Configure OpenResearchStudio preset 'local-ollama' to {effective_url or 'http://127.0.0.1:11434/v1'} "
                    "by calling studio__update_studio_config(active_model_preset='local-ollama', "
                    f"preset_base_url='{effective_url or 'http://127.0.0.1:11434/v1'}'). "
                    "Verify local model availability before touching restricted-phi datasets."
                )
            else:
                agent_prompt = (
                    f"Update OpenResearchStudio model endpoint preset '{pid}' to '{effective_url}' "
                    f"via studio__update_studio_config(active_model_preset='{pid}', preset_base_url='{effective_url}'). "
                    "Confirm the tier's allowed_data_tiers before running analysis."
                )
        item: dict[str, Any] = {
            **preset,
            "status": "coming_soon" if is_coming_soon else "available",
            "default_base_url": default_url,
            "base_url": effective_url,
            "active": (not is_coming_soon) and (pid == effective_active),
            "interest_requested": bool(interest_tier and str(interest_tier) in requested_set),
            "snippets": env_snippets,
            "agent_prompt": agent_prompt,
        }
        enriched.append(item)
    return enriched


def build_harness_snippets(mcp_url: str, token_placeholder: str = "<YOUR_ORS_TOKEN>") -> dict[str, str]:
    """Generate copy-paste config blocks for major MCP coding harnesses."""
    import json

    http_block = json.dumps(
        {
            "mcpServers": {
                "openresearchstudio": {
                    "type": "streamable-http",
                    "url": mcp_url,
                    "headers": {"Authorization": f"Bearer {token_placeholder}"},
                }
            }
        },
        indent=2,
    )
    cursor_block = json.dumps(
        {
            "mcpServers": {
                "openresearchstudio": {
                    "url": mcp_url,
                    "headers": {"Authorization": f"Bearer {token_placeholder}"},
                }
            }
        },
        indent=2,
    )
    claude_code_cmd = (
        f'claude mcp add --transport http openresearchstudio "{mcp_url}" '
        f'--header "Authorization: Bearer {token_placeholder}"'
    )
    codex_toml = (
        "[mcp_servers.openresearchstudio]\n"
        f'url = "{mcp_url}"\n'
        f'http_headers = {{ Authorization = "Bearer {token_placeholder}" }}\n'
    )
    stdio_bridge = json.dumps(
        {
            "mcpServers": {
                "openresearchstudio": {
                    "command": "ors",
                    "args": ["connect", "--url", mcp_url],
                    "env": {"ORS_TOKEN": token_placeholder},
                }
            }
        },
        indent=2,
    )
    curl_check = (
        f'curl -sS -X POST "{mcp_url}" \\\n'
        f'  -H "Authorization: Bearer {token_placeholder}" \\\n'
        f'  -H "Content-Type: application/json" \\\n'
        f'  -d \'{{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{{}}}}\''
    )
    return {
        "claude_code": claude_code_cmd,
        "claude_desktop_stdio": stdio_bridge,
        "cursor": cursor_block,
        "opencode": http_block,
        "codex_toml": codex_toml,
        "curl": curl_check,
    }
