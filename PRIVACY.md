# Privacy & Anonymous Usage Metrics

OpenResearchStudio is a **local-first** research studio. Your projects, papers,
datasets, manuscripts, prompts, comments, and credentials stay on your own
machine.

## Why Official Releases Include Optional Usage Metrics

Official prebuilt releases (GitHub release installers and official container
images) include minimal, **closed-vocabulary** anonymous usage metrics so
maintainers can:

- Fix crashes, migration issues, and OS-specific bugs faster.
- Understand which coding harnesses and operating systems need the best support.
- Measure real community demand for upcoming optional **Zero-Data-Retention
  (ZDR)** and **HIPAA/BAA** model endpoint tiers before building them.

Source checkouts and local builds leave telemetry configuration blank and send
zero network requests.

## What Is Collected (Closed Vocabulary Only)

Every event is validated locally and server-side against
[`openresearchstudio/telemetry/schema-1/vocab.v1.json`](openresearchstudio/telemetry/schema-1/vocab.v1.json).
Every property is strictly a boolean, bounded integer count, or word from a
fixed enum list — **free-text strings and regex patterns are forbidden**.

- `consent` — your privacy choice (`accepted` or `declined`), policy version,
  and surface (`first_run` or `settings`).
- `app_start` — OS family (`linux`, `macos`, `windows`), runtime (`wheel`,
  `container`, `source`), bind scope (`loopback`, `lan_tailnet`), and whether at
  least one project exists (`bool`).
- `app_error` — coarse component (`api`, `db`, `mcp`, `startup`, `studio`,
  `upstream`) and category (`auth`, `io`, `migration`, `network`, `permission`,
  `timeout`, `unexpected`, `validation`).
- `setup_step` — onboarding step enum and outcome (`shown`, `completed`,
  `skipped`).
- `mcp_session_active` — coding-harness family enum (e.g., `claude_code`,
  `codex`, `cursor`, `antigravity`) and `local` vs. `remote` transport.
- `project_created` — domain pack slug (from the 12 built-in packs or `other`)
  and autonomy mode enum.
- `phase_advanced` — pipeline stage enum transition.
- `gate_decided` — gate number (`gate_1`–`gate_5`) and decision enum.
- `dataset_registered` — privacy tier enum (`public`, `deidentified`,
  `restricted_phi`) and source enum (`open_download`, `local_link`, `upload`).
- `feature_used` — coarse feature enum (`lit_search`, `paywall_resolve`,
  `pilot_run`, `auditor_run`, `journal_match`, `dual_pub_export`,
  `second_brain_write`, `upstream_mcp_add`).
- `endpoint_interest_requested` — optional anonymous vote when you click
  **Request ZDR Endpoint** or **Request HIPAA/BAA Endpoint** in Settings.
- `setting_changed` — setting key enum and normalized value enum.

## What Is NEVER Collected

- Project names, descriptions, slugs, notes, briefs, or directory structures
- Paper titles, DOIs, search queries, PDFs, manuscripts, figures, or code
- Dataset names, filenames, file paths, schemas, or any raw row data
- Prompts, chat transcripts, comments, API keys, tokens, or credentials
- Names, emails, usernames, hostnames, IP addresses, or PHI

A random per-install identifier is generated upon registration and is never
linked to any account, hardware serial, or identity. You can reset it anytime in
**Settings → Privacy**.

## Full Transparency & Opt-Out Controls

1. **First-Run Terms & Privacy dialog:** Enabled by default with a clear
   disclaimer and checkbox. Uncheck it on first launch to disable telemetry
   before any registration or network request ever occurs.
2. **Settings → Privacy:** Toggle telemetry on or off anytime, inspect the
   exact allowed schema, view the literal JSON of the last 20 queued/sent
   events, or reset your anonymous install ID. When turned off, all unsent
   queued events are immediately purged and collection stops.
3. **Environment kill-switches:** Set `DO_NOT_TRACK=1` or `ORS_TELEMETRY=0` to
   hard-disable telemetry completely with zero outbound requests.
