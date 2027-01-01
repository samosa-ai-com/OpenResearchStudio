# OpenResearchStudio — Privacy & Data Retention Policy

Publisher: Samosa AI Private Limited
Registered office: LGF Ashirwad Building, Lakhimpur Road, Gola Gokaran Nath, Kheri - 262802, Uttar Pradesh, India
Contact: contact@samosa-ai.com
Website: https://samosa-ai.com
Effective date: 1 January 2027
Policy version: 1

OpenResearchStudio is a **local-first** research studio. Your projects, papers, datasets, manuscripts, prompts, comments, Second-Brain memories, and credentials stay on your own machine under your control.

---

## 1. Local-First Storage & Data Locations

When you run OpenResearchStudio, all workspace data is stored locally in your OS data directory (by default `~/.local/share/openresearchstudio` on Linux, or the path configured via `ORS_DATA_DIR`):

- SQLite application database (`state.db`), including project metadata, gates, comments, memories, preferences, and audit logs.
- Project workspace directories, git history, uploaded datasets, downloaded PDFs, generated figures, and manuscripts.
- Local telemetry queue (if enabled in an official release), inspectable directly inside **Settings → Privacy & Telemetry**.

Samosa AI Private Limited cannot access, read, recover, or back up files stored on your machine.

---

## 2. Write-Only Secrets Vault

API keys and tokens entered into **Settings → Secrets Vault** are stored locally using your operating system keyring (or a Fernet-encrypted local vault fallback when no OS keyring is available). Secret values are **write-only**: raw values are never returned to the web UI, never written into logs, and never transmitted to Samosa AI.

---

## 3. Third-Party Model Providers, Harnesses & Bibliographic APIs

OpenResearchStudio connects directly from your machine (or your chosen coding harness) to external services only when you configure or trigger them:

- **Coding harnesses & BYOK LLM APIs** (e.g., Claude Code, Codex, Cursor, Antigravity, OpenCode, Gemini CLI, Anthropic, OpenAI, Google, OpenRouter) receive whatever context your harness sends them under their own terms and privacy policies.
- **Bibliographic search** (OpenAlex, Europe PMC/PubMed, arXiv, bioRxiv) receives the search queries or identifiers you request.
- **Local models** (Ollama / vLLM) and `restricted-phi` privacy mode keep data on your machine and block cloud egress through Studio guardrails.

Review each third-party provider's data-retention and compliance posture independently before sending sensitive research material.

---

## 4. Optional Anonymous Usage Telemetry (Official Releases Only)

Official prebuilt releases (GitHub release installers and official container images) include minimal, **closed-vocabulary** anonymous usage telemetry (`samosa-telemetry`) so maintainers can:

- Fix crashes, migration issues, and OS-specific bugs faster.
- Understand which coding harnesses and operating systems need the best support.
- Measure real community demand for upcoming optional **Zero-Data-Retention (ZDR)** and **HIPAA/BAA** model endpoint tiers before building them.

**Source checkouts and self-compiled local builds** leave telemetry endpoint configuration blank and send **zero network requests**.

### What IS Collected (Closed Vocabulary Only)

Every event is validated locally and server-side against [`openresearchstudio/telemetry/schema-1/vocab.v2.json`](openresearchstudio/telemetry/schema-1/vocab.v2.json). Every property is strictly a boolean, bounded integer count, or word from a fixed enum list — **free-text strings and regex patterns are forbidden**:

- `consent` — your choice (`accepted` or `declined`), `policy_version`, and surface (`first_run` or `settings`).
- `app_start` — OS family (`linux`, `macos`, `windows`), runtime (`wheel`, `container`, `source`), bind scope (`loopback`, `lan_tailnet`), and whether at least one project exists (`bool`).
- `app_error` — coarse component (`api`, `db`, `mcp`, `startup`, `studio`, `upstream`) and category (`auth`, `io`, `migration`, `network`, `permission`, `timeout`, `unexpected`, `validation`).
- `setup_step` — onboarding step enum and outcome (`shown`, `completed`, `skipped`).
- `mcp_session_active` — coding-harness family enum (e.g., `claude_code`, `codex`, `cursor`, `antigravity`) and `local` vs. `remote` transport.
- `project_created` — domain pack slug (from the 12 built-in packs or `other`), autonomy mode enum, and platform.
- `phase_advanced`, `gate_decided`, `dataset_registered`, `feature_used`, `setting_changed` — strictly enum categories and coarse counters.
- `endpoint_interest_requested` — sent only when you click **Request ZDR** or **Request HIPAA/BAA Endpoint** in **Settings → Model Endpoints**, recording only the requested tier enum and coarse primary domain pack slug.
- `ui_feedback` — sent only when you click a quick thumbs-up or thumbs-down control, recording only the UI `surface` enum, `sentiment` (`up` or `down`), and optional closed-vocabulary `reason` (`bug`, `clear`, `confusing`, `helpful`, `missing_feature`, `slow`).

### Explicit User-Initiated Feedback (`POST /v1/feedback`)

When you explicitly open **Send Feedback** (sidebar footer, **Settings → Send Feedback**, or **Settings → Privacy & Telemetry**) and click **Submit Feedback**, Studio's local backend forwards that single form to `POST /v1/feedback` — never through the background `/v1/events` stream. It contains only:

- Your typed feedback message (3–2,000 characters — please do not paste PHI, secrets, or unpublished research data).
- The selected category (`bug`, `feature_request`, `ux`, `praise`, `other`), optional sentiment (`up`, `down`, `neutral`), current UI surface slug, OS family, and app version.
- Never your project names, files, papers, comments, datasets, API keys, or IP address.

If you have opted out of background usage telemetry, submitting the feedback form does **not** enable telemetry or register an install ID.

Install registration assigns a **random install ID** (not derived from hardware IDs, MAC addresses, usernames, or hostnames). The telemetry edge derives at most a coarse country/region code transiently in memory; **IP addresses are never logged or stored**.

### What Is NEVER Collected

- Project names, descriptions, slugs, notes, briefs, or folder structures.
- Paper titles, DOIs, search queries, PDFs, manuscripts, figures, or source code.
- Dataset names, file names, file paths, schemas, or row/record contents.
- Prompts, chat transcripts, comments, Second-Brain memories, API keys, tokens, or secrets.
- Names, email addresses, usernames, hostnames, IP addresses, or Protected Health Information (PHI).

### Your Choices & Opt-Out Controls

Telemetry is **on by default** in official prebuilt releases to help improve reliability and guide privacy-proxy priorities, and you have complete control to turn it off at any time:

- **First-run dialog:** Uncheck *"Help improve OpenResearchStudio"* before clicking **Accept & Continue**. Zero outbound network requests are made.
- **Settings → Privacy & Telemetry:** Toggle telemetry off at any time (immediately purges any unsent queue), inspect the exact recent JSON payloads, or click **Reset Anonymous Install ID** to generate a fresh random ID.
- **Environment variables:** Set `DO_NOT_TRACK=1` or `ORS_TELEMETRY=0` before launching OpenResearchStudio to hard-disable telemetry across the process.

---

## 5. Data Retention & Deletion

- **Local workspace data:** Retained on your machine until you delete individual projects/files, run `ors` uninstall steps, or remove your `ORS_DATA_DIR` directory.
- **Anonymous telemetry events:** Retained by Samosa AI Private Limited in aggregated, non-PII form for product reliability, compatibility, and roadmap analysis.
- **Consent records:** Anonymous consent state events (`policy_version`, `surface`, `terms`, `usage_data`) are retained to document compliance with user preferences.
- **Deletion requests:** Because telemetry uses a random install ID with no email or name attached, you can immediately disconnect your local device in **Settings → Privacy & Telemetry → Reset Anonymous Install ID** or contact `contact@samosa-ai.com` with your preview ID if you wish to request erasure of a specific record.

---

## 6. Regional Privacy Rights (EEA/UK GDPR, California CCPA/CPRA, India DPDP)

Depending on where you live, you may have statutory rights over personal data, including under the **EU/UK GDPR**, the **California Consumer Privacy Act / California Privacy Rights Act (CCPA/CPRA)**, and India's **Digital Personal Data Protection Act (DPDP)**:

- **We do NOT sell personal information**, and we do **NOT** share personal information for cross-context behavioral advertising.
- To the extent any limited data processed by Samosa AI Private Limited (such as direct support emails sent to us) constitutes personal data, you may request **access, correction, deletion, restriction, portability, or objection**, and you may **withdraw consent** (for telemetry, directly inside **Settings → Privacy & Telemetry** at any time without penalty).
- We will not discriminate against you for exercising your privacy rights.
- You also have the right to lodge a complaint with your local data protection authority.

---

## 7. Children's Privacy

OpenResearchStudio is intended for researchers and professionals aged **18 years or older** (or the applicable age of digital consent in your jurisdiction). We do not knowingly collect personal information from children.

---

## 8. Changes & Contact

We may update this Privacy & Data Retention Policy when features or legal requirements change. Material updates bump `policy_version` and prompt review in the application.

For privacy questions or rights requests:

- **Samosa AI Private Limited**
- Registered office: LGF Ashirwad Building, Lakhimpur Road, Gola Gokaran Nath, Kheri - 262802, Uttar Pradesh, India
- Email: `contact@samosa-ai.com`
- Website: https://samosa-ai.com
