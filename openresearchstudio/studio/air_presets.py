"""Optional zero-lock-in Samosa AI AIR (ZDR / HIPAA-BAA) endpoint presets & snippets."""

from __future__ import annotations

from typing import Any


def default_air_presets() -> list[dict[str, Any]]:
    return [
        {
            "id": "byok",
            "label": "Bring Your Own Key (Direct Provider)",
            "tier": "byok",
            "allowed_data_tiers": ["public"],
            "base_url": "",
            "notes": "Use your own OpenAI, Anthropic, Google, or OpenRouter keys inside your coding harness.",
        },
        {
            "id": "local-ollama",
            "label": "Local-Only (Ollama / vLLM / ROCm / CUDA)",
            "tier": "local-only",
            "allowed_data_tiers": ["public", "deidentified", "restricted-phi"],
            "base_url": "http://127.0.0.1:11434/v1",
            "notes": "Data never leaves your workstation. Approved for restricted-phi clinical data.",
        },
        {
            "id": "samosa-air-zdr",
            "label": "Samosa AI AIR — Zero Data Retention (ZDR)",
            "tier": "zdr",
            "allowed_data_tiers": ["public", "deidentified"],
            "base_url": "https://air.samosa.ai/v1/zdr",
            "notes": "Optional paid Samosa AI plan routing through ZDR / no-training endpoints (configurable placeholder until provisioned).",
        },
        {
            "id": "samosa-air-hipaa-baa",
            "label": "Samosa AI AIR — HIPAA / BAA Tier",
            "tier": "hipaa-baa",
            "allowed_data_tiers": ["public", "deidentified", "restricted-phi"],
            "base_url": "https://air.samosa.ai/v1/hipaa",
            "notes": "Optional contracted BAA endpoint preset for eligible clinical deployments (verify executed BAA before sending PHI).",
        },
    ]


def build_preset_details(
    presets: list[dict[str, Any]],
    *,
    active_preset_id: str,
    preset_base_urls: dict[str, str],
    mcp_url: str,
) -> list[dict[str, Any]]:
    """Enrich AIR presets with saved base URL overrides, snippets, and agent prompts."""
    enriched: list[dict[str, Any]] = []
    for preset in presets:
        pid = str(preset["id"])
        default_url = str(preset.get("base_url") or "")
        effective_url = preset_base_urls.get(pid, default_url)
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
        enriched.append(
            {
                **preset,
                "default_base_url": default_url,
                "base_url": effective_url,
                "active": pid == active_preset_id,
                "snippets": env_snippets,
                "agent_prompt": agent_prompt,
            }
        )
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
