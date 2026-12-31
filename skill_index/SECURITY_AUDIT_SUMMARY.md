# Skill Security Audit & Deduplication Summary

- **Raw skills scanned (MIT + built-in AGPL):** `1311`
- **Canonical unique skills indexed & bundled:** `1311` (all relative paths)
- **Duplicate/overlapping entries merged:** `0` (exact SHA-256 dups: `0`)
- **Verified clean:** `1303`
- **Warning hits (flagged for review, allowed with notes):** `8`
- **Quarantined in catalog:** `0` (excluded from bundling: `2`)
- **Strict YAML frontmatter errors (informational, upstream):** `4`
- **Disambiguated duplicate IDs:** `0`
- **Languages:** `{'en': 1306, 'zh': 5}` (non-English: `5`)

## Quarantined Skills (Excluded from Bundling & Catalog)
- `scientific-agent-skills:paperclip` (scientific-agent-skills): pipe_to_shell_curl
- `scientific-agent-skills:pi-agent` (scientific-agent-skills): pipe_to_shell_curl

## Warning-Level Hits (Canonical)
- `medical-research-skills:academic-poster-generator` (medical-research-skills): subprocess_shell_true
- `scientific-agent-skills:fictiv` (scientific-agent-skills): commercial_ordering_or_billing
- `scientific-agent-skills:ginkgo-cloud-lab` (scientific-agent-skills): commercial_ordering_or_billing
- `scientific-agent-skills:liteparse` (scientific-agent-skills): sudo_usage
- `medical-research-skills:paper-2-web` (medical-research-skills): sudo_usage
- `medical-research-skills:ppt-master` (medical-research-skills): sudo_usage
- `medical-research-skills:referral-letter-generator` (medical-research-skills): os_system_call
- `claude-scientific-writer:scientific-slides` (claude-scientific-writer): sudo_usage
