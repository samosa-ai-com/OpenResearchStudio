/**
 * Centralized prompt builders for OpenResearchStudio handoffs to connected AI
 * coding harnesses (Claude Code, Codex, Cursor, OpenCode, Antigravity).
 *
 * Every prompt names exact `studio__*` MCP tools, asks the agent to gather
 * missing user details before acting, and preserves human-only gates and PHI
 * privacy boundaries.
 */
export const agentPrompts = {
  createProject(): string {
    return [
      "Help me plan and initialize a new OpenResearchStudio research project.",
      "1. First inspect existing projects with `studio__list_projects` and search Second Brain memory with `studio__memory_search` so we reuse lab conventions and do not duplicate slugs or past pitfalls.",
      "2. Ask me for any missing details before creating anything: project title, short description, domain pack (`auto` to auto-detect primary + secondary subjects from my active fields, or any of the 12 installed fields plus `general`), optional `secondary_domain_packs`, deliverable type (paper, benchmark, protocol, report), `rigor_mode` (`exploratory`, `standard`, or `preregistered_clinical`), gate autonomy preference (`supervised` by default, or `delegated_gates` / `autopilot_to_submission` for G1–G4 — Gate 5 is always human-only), privacy tier of planned data (`public`, `deidentified`, or `restricted-phi`) and required machine clearance, and whether I have an initial target journal.",
      "3. Once confirmed, load applicable workflow skills with `studio__skills_recommend`, call `studio__create_project` with the agreed parameters (passing `requested_autonomy_mode` / `requested_delegated_gates` if I asked for delegated progression — it always starts in `supervised` and creates a 1-click `gate_autonomy_grant` request in Action Inbox for my HMAC approval), and record durable setup context with `studio__memory_record` (`lab_context`, `lessons_learned`, `preferences`, or `study_summaries`). Do not assume PHI clearance, silently downgrade rigor, or skip human approval gates.",
    ].join("\n");
  },

  addDataset(projectSlug?: string): string {
    const scope = projectSlug
      ? `for project \`${projectSlug}\``
      : "for my OpenResearchStudio workspace";
    return [
      `Help me discover, independently verify, and register a dataset ${scope}.`,
      projectSlug
        ? `1. Check project context with \`studio__project_overview\` (project: \`${projectSlug}\`), existing datasets with \`studio__list_datasets_metadata\`, and prior lab notes with \`studio__memory_search\`.`
        : "1. Check existing projects with `studio__list_projects`, existing datasets with `studio__list_datasets_metadata`, and prior lab notes with `studio__memory_search`.",
      "2. Ask me whether we are (a) downloading a public benchmark via `studio__download_open_dataset`, (b) linking a Studio host path via `studio__link_local_dataset` (remote agents require admin-approved `allowed_data_roots`), or (c) uploading from my machine / a credentialed DUA portal via `studio__request_human_action(kind=\"dataset_download\")`, plus the intended privacy tier (`public`, `deidentified`, or `restricted-phi`).",
      "3. If searching externally, run `studio__discover_datasets` (and delegate independent dataset provenance/schema verification across multiple candidates to parallel sub-agents if supported). For local files, inspect schema safely and run `studio__scan_phi` BEFORE registering or sending sample rows to any cloud model. Never create raw `ln -s` symlinks.",
      "4. Independently verify license, sample counts, split/group-ID structure, and checksums. Never transmit restricted-PHI rows to cloud models, and record durable dataset caveats via `studio__memory_record` (`lessons_learned` or `lab_context`).",
    ].join("\n");
  },

  gradeDataset(projectSlug: string, datasetName?: string): string {
    const target = datasetName ? `dataset \`${datasetName}\` in ` : "";
    return [
      `Independently audit and grade data quality, provenance, PHI risk, and readiness of ${target}project \`${projectSlug}\`.`,
      `1. Call \`studio__list_datasets_metadata\`, \`studio__get_dataset_info\`, and \`studio__memory_search\` for project \`${projectSlug}\` to inspect registered metadata, hashes, schema, and past caveats.`,
      "2. Ask me which dataset(s) and research question/analysis protocol to evaluate against if multiple datasets are linked or the outcome column is unclear.",
      "3. Run `studio__scan_phi` to check for identifiers and verify privacy tier alignment. Independently verify row counts, class balance, missingness, duplicate/leakage keys (subject/group IDs), and source provenance. For collection batches, log quality metrics with `studio__log_collection_batch_qc` and run `studio__run_pilot_dry_run` if a pilot script exists.",
      "4. Report readiness issues, leakage/bias risks, privacy tier recommendations, record reusable dataset lessons with `studio__memory_record` (`lessons_learned`), and confirm whether to request human gate review via `studio__request_gate_review`.",
    ].join("\n");
  },

  reviewComments(projectSlug: string, filePath?: string): string {
    const fileFocus = filePath
      ? ` on \`${filePath}\` (and any closely related threads)`
      : "";
    return [
      `Review and help resolve my open anchored comments${fileFocus} in project \`${projectSlug}\`.`,
      filePath
        ? `1. Search Second Brain context with \`studio__memory_search\`, then call \`studio__list_comments\` (project: \`${projectSlug}\`) focusing first on open and stale-anchor threads for \`${filePath}\`, and inspect each thread with \`studio__get_comment_thread\`.`
        : `1. Search Second Brain context with \`studio__memory_search\`, then call \`studio__list_comments\` (project: \`${projectSlug}\`) to fetch open and stale-anchor threads and inspect each relevant thread with \`studio__get_comment_thread\`.`,
      "2. Read the referenced files using `studio__read_artifact` so you verify current line numbers, citations, and hashes (flag any `stale_anchor` threads carefully). When comments affect multiple independent sections, delegate parallel read-only checks to sub-agents if supported.",
      "3. Ask me before editing any substantive scientific claim, statistical method, or manuscript section if multiple valid fixes exist.",
      "4. Apply agreed edits via `studio__write_project_file` (respecting human typing locks), reply with a concise summary using `studio__reply_to_comment`, resolve only confirmed threads with `studio__resolve_comment`, and record durable reviewer preferences or recurring fixes via `studio__memory_record` (`preferences` or `lessons_learned`).",
    ].join("\n");
  },

  addComment(projectSlug: string, filePath?: string): string {
    const fileRef = filePath ? ` on \`${filePath}\`` : "";
    return [
      `Add a grounded, anchored review comment${fileRef} in project \`${projectSlug}\`.`,
      filePath
        ? `1. Read \`${filePath}\` with \`studio__read_artifact\` (project: \`${projectSlug}\`) so the comment anchor and quote match the live file.`
        : `1. List artifacts with \`studio__list_artifacts\` (project: \`${projectSlug}\`) and ask me which file and section/lines to comment on.`,
      "2. Ask me for the comment goal, severity (`note`, `suggestion`, `issue`, or `blocker`), and any evidence or citation I want referenced if I have not already provided it.",
      "3. Check existing threads with `studio__list_comments` to avoid duplicates, then post the comment via `studio__add_comment` with an accurate anchor object and concise, actionable wording.",
    ].join("\n");
  },

  manageGates(projectSlug: string, gateKey?: string): string {
    const gateRef = gateKey ? ` (focusing on gate \`${gateKey}\`)` : "";
    return [
      `Inspect the phase gates and prepare any required review packet for project \`${projectSlug}\`${gateRef}.`,
      `1. Call \`studio__project_overview\`, \`studio__get_gate_status\`, \`studio__get_human_ai_plan\`, and \`studio__memory_search\` for \`${projectSlug}\`.`,
      "2. Independently verify deliverables, full-text literature coverage (no unresolved paywall blind spots if core papers lack PDFs), dataset provenance, and deterministic auditor status. Delegate independent artifact verification to parallel sub-agents if supported.",
      "3. Ask me to confirm before calling `studio__request_gate_review` or `studio__advance_phase`, and record gate summary decisions/lessons with `studio__memory_record` (`study_summaries` or `lessons_learned`). If I want pre-authorized progression across G1–G4, file `studio__request_human_action(kind=\"gate_autonomy_grant\")` for my 1-click HMAC approval in Action Inbox.",
      "4. Note: Gate 5 (Pre-Submission Sign-Off), PHI blocks, locked preregistration files, and final HMAC-signed approvals/rejections are strictly human-only actions in the OpenResearchStudio UI. Never claim to approve a gate on my behalf.",
    ].join("\n");
  },

  syncProjectPhaseAndGates(projectSlug: string, summary: string): string {
    return [
      `Sync workspace progress, git status, phase state, and pending approval gates for project \`${projectSlug}\`.`,
      `Detected drift: ${summary}`,
      `1. Call \`studio__project_overview("${projectSlug}")\`, \`studio__get_gate_status("${projectSlug}", include_details=True)\`, \`studio__list_artifacts("${projectSlug}")\`, and \`studio__workspace_git_ops("${projectSlug}", action="status")\` (works both locally and remotely — never assume direct host disk access).`,
      "2. Inspect any drifted files with `studio__read_artifact`, write/sync canonical outputs via `studio__write_project_file` / `studio__save_paper`, or link approved external non-dataset outputs read-only via `studio__link_workspace_artifact` (never raw `ln -s`, never overwrite historical runs or write raw data into `data/`).",
      "3. Call `studio__advance_phase` for any ungated stages already completed (`init` -> `lit_review` -> `gap_hypothesis`, etc.).",
      "4. For every milestone whose required artifacts are complete while its gate is still `locked`, create/update a concise review brief in `briefs/` and call `studio__request_gate_review` — then STOP and share the `review_url` for human HMAC sign-off. Never bypass locked gates or claim to approve a gate yourself.",
    ].join("\n");
  },

  manageTasks(projectSlug: string): string {
    return [
      `Review and organize the Human/AI task plan for project \`${projectSlug}\`.`,
      `1. Call \`studio__get_human_ai_plan\`, \`studio__project_overview\`, and \`studio__memory_search\` for \`${projectSlug}\` to inspect pending human tasks, AI tasks, active blockers, and prior lab lessons.`,
      "2. Ask me which tasks are blocked, completed, or newly needed, and whether any task should be owned by `human` or `ai` (identify independent AI tasks that can be delegated to parallel sub-agents when supported).",
      "3. Recommend next concrete actions grouped by owner and phase, plus any relevant skills via `studio__skills_recommend`. Check with me before writing task or plan artifacts via `studio__write_project_file` and capture recurring workflow lessons with `studio__memory_record` (`lessons_learned` or `preferences`).",
    ].join("\n");
  },

  proposePivot(projectSlug: string): string {
    return [
      `Help me draft a documented study pivot / protocol revision for project \`${projectSlug}\`.`,
      `1. First inspect \`studio__project_overview\`, \`studio__get_gate_status\`, and \`studio__list_artifacts\` for \`${projectSlug}\` so the revision accounts for existing commitments and hashes.`,
      "2. Ask me for any missing details before proposing: pivot title, trigger/rationale, impact class (`Class A` major hypothesis/cohort redesign — reopens G1+G2 on approval, `Class B` methodological — reopens G2 on approval, `Class C` minor wording/metadata — reopens 0 gates), and at least two alternative options with trade-offs.",
      "3. Once I confirm the details, record the proposal using `studio__propose_study_pivot` and remind me that approval requires a human-signed decision in the Pipeline & Gates view.",
    ].join("\n");
  },

  searchLiterature(projectSlug: string): string {
    return [
      `Run a comprehensive literature search, full-text reading, and screening pass for project \`${projectSlug}\`.`,
      `1. First check \`studio__query_literature_cache\`, \`studio__project_overview\`, and \`studio__memory_search\` for \`${projectSlug}\` to inspect existing papers and prior search strategies without duplicates.`,
      "2. Ask me for my research question, key search terms, date range, inclusion/exclusion criteria, and target scope (for systematic or journal-grade reviews, aim for ≥50–100+ screened candidate papers across OpenAlex, Europe PMC/PubMed, and arXiv — not just a handful of top hits).",
      "3. Run broad multi-query searches with `studio__search_literature` (use generous limits/pagination and delegate parallel query facets or screening batches to sub-agents when supported). Save verified papers with `studio__save_paper` (check DOIs/PMIDs; never hallucinate citations).",
      "4. Prioritize FULL-TEXT PDFs over abstracts: fetch open-access PDFs and read key methods/results sections (flag papers with only abstracts). Place high-priority paywalled papers into the human retrieval queue via `studio__queue_paywalled_papers`, inspect batches with `studio__get_paywall_batch`, and clear completed entries with `studio__resolve_paywalled_papers` (or via the Literature UI) once uploaded.",
      "5. Present a concise screening table (total screened, saved, full-text PDFs read vs abstract-only, paywall queue items, and key evidence gaps) and record reusable search/domain lessons via `studio__memory_record` (`lessons_learned` or `study_summaries`).",
    ].join("\n");
  },

  matchJournal(projectSlug: string): string {
    return [
      `Evaluate and recommend target journals and reporting standards for project \`${projectSlug}\`.`,
      `1. Inspect \`studio__project_overview\` and read the abstract/draft artifacts via \`studio__list_artifacts\` and \`studio__read_artifact\` for \`${projectSlug}\`.`,
      "2. Ask me about any constraints before narrowing down: preferred format (LaTeX/Word), open-access requirement, timeline, scope priorities, and reporting guideline expectations (e.g., CONSORT, STROBE, TRIPOD-AI, PRISMA).",
      "3. Call `studio__match_journals` with refined keywords and summarize top matches (scope fit, formatting constraints, checklists). If a template is needed, confirm with me before calling `studio__queue_journal_template`.",
    ].join("\n");
  },

  runAuditors(projectSlug: string): string {
    return [
      `Run the deterministic pre-submission auditors for project \`${projectSlug}\` and help triage findings.`,
      `1. Search \`studio__memory_search\` for known project caveats/waivers, then call \`studio__run_deterministic_auditors\` for \`${projectSlug}\` (citation verification, numeric diff, integrity, PHI scan, style lint, dual consistency).`,
      "2. Also inspect `studio__scan_phi` on any manuscript or exported result directory that may not be covered, and independently verify any cited full-text paper numbers against saved PDFs (flag abstract-only citations).",
      "3. Group findings by severity (blocking integrity/PHI/citation errors vs warnings/style notes), read affected lines with `studio__read_artifact` (delegate independent citation/numeric cross-checks to parallel sub-agents when supported), and ask me before modifying reported numbers or claims.",
      "4. Record durable recurring audit lessons via `studio__memory_record` (`lessons_learned`). Do not call `studio__export_submission_bundle` until blocking checks pass and I explicitly confirm.",
    ].join("\n");
  },

  preparePeerReview(projectSlug: string): string {
    return [
      `Prepare a mock multi-reviewer peer-review packet and coordinate independent read-only critiques for project \`${projectSlug}\`.`,
      `1. First run \`studio__run_deterministic_auditors\`, check \`studio__get_gate_status\`, and search \`studio__memory_search\` for \`${projectSlug}\` to catch integrity, citation, or PHI issues before review.`,
      "2. Ask me which reviewer perspectives to simulate (e.g., methods/biostatistics, domain expert, journal editor) and whether to create a formal review round.",
      "3. After confirmation, call `studio__prepare_review_packet`. Do NOT call `studio__submit_review_report` as `lead-researcher` — instead, spawn independent read-only reviewer sub-agents using the scoped `reviewer` token so each persona inspects the manuscript via `studio__read_artifact` and submits its structured verdict and itemized findings via `studio__submit_review_report`. (Note: read-only `reviewer` tokens cannot call `studio__add_comment`.) Flag anything unverified or abstract-only honestly, and synthesize consensus themes via `studio__memory_record` (`study_summaries` or `lessons_learned`).",
    ].join("\n");
  },

  curateSkills(): string {
    return [
      "Audit and curate my OpenResearchStudio skill catalog to find the highest-value skills and flag clutter or duplicates.",
      "1. Search across domains and phases using `studio__skills_search` and check `studio__skills_recommend` for active workflow stages. Respect quarantine status — never load or recommend quarantined skills.",
      "2. Ask me what research domains, coding stacks, and writing standards I actively use before proposing what to enable, ignore, or replace with lab overlays.",
      "3. Produce a concise curation plan listing: (a) essential skills to keep enabled, (b) overlapping/redundant skills to ignore, (c) non-English skills that should be translated or ignored, and (d) gaps worth filling with a custom lab skill.",
    ].join("\n");
  },

  useSkill(skillId: string, skillName: string): string {
    return [
      `Load and apply the OpenResearchStudio skill **${skillName}** (\`${skillId}\`).`,
      `1. Call \`studio__skills_load\` with \`skill_id: "${skillId}"\` (use a section filter or appropriate \`max_chars\` if it is long). If it is quarantined, STOP and report the block to me.`,
      "2. Summarize its core rules, checklist items, and any rigidity requirements.",
      "3. Ask me which active project (`studio__list_projects`) and task/file I want to apply this skill to before making edits or running commands.",
    ].join("\n");
  },

  translateSkillToEnglish(skillId: string, skillName: string): string {
    return [
      `Translate the non-English skill **${skillName}** (\`${skillId}\`) into clear, faithful English as a custom lab overlay.`,
      `1. Load the original skill content using \`studio__skills_load\` with \`skill_id: "${skillId}"\` (request \`max_chars: 24000\`, and inspect sections if truncated). If it is quarantined, STOP and report that to me.`,
      "2. Ask me to confirm the target overlay name, domain, and phase before saving.",
      "3. Produce a complete, accurate English translation preserving YAML frontmatter, technical terminology, code blocks, warnings, and structure (never omit safety rules or invent new requirements). Once I approve, save it directly as a custom lab overlay via `studio__create_custom_skill` so the original remains untouched.",
    ].join("\n");
  },

  recordMemory(projectSlug?: string): string {
    const scopeLine = projectSlug
      ? `2. Ask me for any missing details: concise title, actionable lesson, category (\`lab_context\`, \`lessons_learned\`, \`preferences\`, or \`study_summaries\`), \`applies_when\` trigger, and tags. Default to this project (\`scope: "project"\`, \`project_id: "${projectSlug}"\`) unless I ask for General lab-wide memory (\`scope: "lab"\`).`
      : "2. Ask me for any missing details: concise title, actionable lesson, category (`lab_context`, `lessons_learned`, `preferences`, or `study_summaries`), scope (`lab` or specific project), `applies_when` trigger, and tags.";
    return [
      projectSlug
        ? `Help me record a durable lesson learned in OpenResearchStudio's Second-Brain Memory for project \`${projectSlug}\`.`
        : "Help me record a durable lesson learned in OpenResearchStudio's Research Second-Brain Memory.",
      projectSlug
        ? `1. First search existing entries with \`studio__memory_search(project_id="${projectSlug}")\` to avoid duplicates or conflicting guidance.`
        : "1. First search existing entries with `studio__memory_search` to avoid duplicates or conflicting guidance.",
      scopeLine,
      "3. Verify the lesson contains ZERO PHI, credentials, or private participant data (the PHI firewall will block it otherwise). Once I confirm, call `studio__memory_record`.",
    ].join("\n");
  },

  createCustomSkill(): string {
    return [
      "Help me author a clean, reusable custom lab skill overlay (`SKILL.md`) for OpenResearchStudio.",
      "1. Search existing skills with `studio__skills_search` and memory with `studio__memory_search` to confirm we are not duplicating an existing skill.",
      "2. Ask me for: skill name, short trigger description, domain, workflow phase, rigidity (`flexible` or `strict`), step-by-step instructions, pitfalls to avoid, and whether it should be a lab-wide overlay or project-specific overlay.",
      "3. Draft a concise, security-clean `SKILL.md` with valid frontmatter (no hardcoded secrets, no risky shell instructions) and ask for my approval before saving it directly via `studio__create_custom_skill`.",
    ].join("\n");
  },

  addUpstreamServer(): string {
    return [
      "Help me discover and configure a new upstream MCP server in OpenResearchStudio's gateway.",
      "1. First inspect what is already installed and available via `studio__list_recommended_mcps`, `studio__list_upstream_servers`, and `studio__list_vault_secrets` (metadata only; never plaintext values).",
      "2. Ask me which upstream MCP tool/server I want to connect, its transport (`stdio` or `streamable_http`/`sse`), URL or preset ID, required API keys, and which agent roles should have access.",
      "3. Use `studio__install_mcp_preset` for curated zero-key or secret-ready presets (note: presets needing host filesystem paths must be configured in the Studio UI on MCP Servers). For custom public remote HTTP/SSE endpoints, call `studio__add_upstream_server` referencing stored secrets via `${secret:NAME}` in `headers_refs` (arbitrary `stdio` registration over MCP is blocked for host safety).",
      "4. Never ask me to paste raw secrets into chat or server configs — if a required secret is missing from the vault, call `studio__request_human_action(kind=\"credential_or_secret\", expected_artifact=\"NAME\")` so I can store it safely in Secrets Vault.",
    ].join("\n");
  },

  selfConfigureHarness(
    mcpUrl: string,
    roleName?: string,
    hasToken?: boolean,
    options?: {
      token?: string;
      serverName?: string;
      isLoopbackUrl?: boolean;
    }
  ): string {
    const serverName = options?.serverName?.trim() || "openresearchstudio";
    const tomlKey = serverName.replace(/[^a-zA-Z0-9_]/g, "_");
    const roleClause = roleName ? ` for role \`${roleName}\`` : "";
    const rawToken = options?.token?.trim() || "";
    const tokenPlaceholder = rawToken || "<YOUR_ORS_TOKEN>";
    const authLine = rawToken
      ? `- Bearer Token: \`${rawToken}\` (SECRET: never echo this token back in chat, never commit it to git, and set \`chmod 600\` on any config file you write.)`
      : hasToken
        ? "- Auth: I will provide or paste my scoped bearer token securely (never print or commit it to git, and set `chmod 600` on config files)."
        : "- Auth: I need a scoped role token from Step 1 / Access & Roles (`<YOUR_ORS_TOKEN>`) — ask me before editing any config file and never commit tokens to git.";
    const loopbackWarn = options?.isLoopbackUrl
      ? "- Note: This URL uses localhost. If you are running on a separate machine over Tailscale or LAN, ask me for the Tailscale IP URL instead."
      : "";
    return [
      `Configure this AI coding harness to connect to OpenResearchStudio's MCP gateway${roleClause} automatically.`,
      `- Server Name: \`${serverName}\``,
      `- Gateway MCP URL: \`${mcpUrl}\``,
      authLine,
      loopbackWarn,
      "",
      "### Step 1 — Detect & Configure This Harness (preserve existing servers)",
      "Inspect the active harness config file first without overwriting unrelated MCP entries:",
      `- **Claude Code:** \`claude mcp add --transport http ${serverName} ${mcpUrl} --header "Authorization: Bearer ${tokenPlaceholder}"\` (or edit \`~/.claude.json\`).`,
      `- **Antigravity (\`agy\`):** \`~/.gemini/antigravity/mcp_config.json\` -> \`mcpServers.${serverName}\` with \`"serverUrl": "${mcpUrl}"\` and \`"headers": {"Authorization": "Bearer ${tokenPlaceholder}"}\`.`,
      `- **Gemini CLI:** \`~/.gemini/settings.json\` -> \`mcpServers.${serverName}\` with \`"httpUrl": "${mcpUrl}"\` and \`"headers": {"Authorization": "Bearer ${tokenPlaceholder}"}\`.`,
      `- **Codex CLI:** \`~/.codex/config.toml\` -> \`[mcp_servers.${tomlKey}]\` with \`url = "${mcpUrl}"\` and \`[mcp_servers.${tomlKey}.http_headers]\` (\`Authorization = "Bearer ${tokenPlaceholder}"\`) or \`bearer_token_env_var = "ORS_TOKEN"\`.`,
      `- **Cursor / Claude Desktop / Windsurf:** \`~/.cursor/mcp.json\` (or harness MCP JSON) -> \`mcpServers.${serverName}\` with \`"url": "${mcpUrl}"\` and \`"headers": {"Authorization": "Bearer ${tokenPlaceholder}"}\`.`,
      `- **OpenCode:** \`~/.config/opencode/opencode.json\` -> \`mcp.${serverName}\` with \`"type": "remote"\`, \`"url": "${mcpUrl}"\`, \`"headers": {"Authorization": "Bearer ${tokenPlaceholder}"}\`, and \`"enabled": true\`.`,
      "",
      "### Step 2 — Verify Connectivity",
      "- Test the MCP HTTP handshake against the URL above (with `Authorization: Bearer <TOKEN>`), then reload MCP tools if needed and call `studio__list_projects` and `studio__get_host_resources`.",
      "",
      "### Step 3 — Remote-Agent Operating Rules",
      "- All research files, PDFs, and datasets live on the Studio host — NEVER try to open Studio file paths directly on this local machine, and NEVER create raw `ln -s` symlinks.",
      "- Always use the Studio MCP tools: `studio__list_artifacts`, `studio__read_artifact` (text, PDFs with `page_start`/`page_end`, DOCX/XLSX/ZIP, and `mode=\"image\"` for visual figures/PDF page checks), `studio__write_project_file` (canonical Studio-first outputs, supports surgical `edits=[...]`), `studio__link_workspace_artifact` (read-only links to approved external results/figures/src/notes/briefs/scratch), `studio__search_workspace`, `studio__get_diagnostics_summary`, `studio__list_vault_secrets`, `studio__update_project` (metadata/domain updates & rigor upgrades only), `studio__download_open_dataset`, `studio__run_project_job` (sandboxed host script/pytest/venv execution; remote machines require admin opt-in in Settings -> Studio Defaults), `studio__compile_manuscript`, `studio__manage_papers`, `studio__manage_checklists`, `studio__list_reviews`, and `studio__workspace_git_ops`.",
      "- Note on compute scope: `studio__get_host_resources` and `studio__check_preflight_budget` measure the Studio HOST machine ONLY (for Studio host-side jobs). If you run experiments locally on this separate machine, check this machine's own CPU/RAM/GPU/disk directly.",
      "- Start each session with `studio__project_overview`, `studio__get_human_ai_plan`, and `studio__memory_search`, and respect human-only approval gates and PHI privacy tiers.",
    ]
      .filter((line) => line !== "")
      .join("\n");
  },

  configureModelPreset(
    presetLabel: string,
    tier: string,
    baseUrl: string
  ): string {
    return [
      `Help me configure and verify the **${presetLabel}** model preset in my AI coding harness.`,
      `- Tier: \`${tier}\``,
      `- Endpoint / Base URL: \`${baseUrl}\``,
      "1. First inspect current Studio config with `studio__get_studio_config` and check `studio__get_host_resources` / `studio__check_preflight_budget` ONLY if the model runs on the Studio host machine (remote agents running local models must inspect their own machine's CPU/RAM/GPU directly).",
      "2. Ask me which harness (Claude Code, Codex, Cursor, OpenCode, etc.), target project privacy tier (`public`, `deidentified`, or `restricted-phi`), and model ID I want to configure.",
      "3. Respect privacy boundaries: never route `restricted-phi` data to external cloud endpoints. Confirm before updating Studio defaults via `studio__update_studio_config` and verify no API keys are echoed or committed.",
    ].join("\n");
  },

  configureStudioDefaults(): string {
    return [
      "Help me review and safely configure my OpenResearchStudio defaults and security posture.",
      "1. Inspect current preferences with `studio__get_studio_config`, Studio host capacity with `studio__get_host_resources` (measures the Studio HOST machine only), and existing projects with `studio__list_projects`.",
      "2. Ask me about: (a) MCP-configurable preferences (`active_model_preset`, `preset_base_url`, `default_domain_pack`, `enabled_domain_packs`, `include_non_english_skills` via `studio__update_studio_config`), and (b) admin-UI-only settings (LAN bind/password, `allowed_data_roots`, remote-exec opt-in, backup schedule, client device CIDR/PHI clearance in Settings).",
      "3. Recommend safe, least-privilege defaults (keep loopback bind unless LAN is needed, rotate exposed tokens, keep human-only gates enabled, maintain periodic declarative YAML backups). Ask me before making any edits.",
    ].join("\n");
  },

  mineLiteratureDatasets(projectSlug?: string): string {
    const scope = projectSlug ? ` for project \`${projectSlug}\`` : "";
    return [
      `Find and independently verify open-source benchmark datasets already used by similar published papers${scope}.`,
      projectSlug
        ? `1. Search prior notes with \`studio__memory_search\`, then call \`studio__mine_literature_datasets\` with \`project_id: "${projectSlug}"\` and \`include_saved_papers: true\` (plus relevant topic keywords). Aim to inspect full-text PDFs (queue paywalled papers for human retrieval) and >=50–100+ screened papers where feasible.`
        : "1. Search prior notes with `studio__memory_search`, then call `studio__mine_literature_datasets` with our research topic keywords.",
      "2. Load skill `ors:baseline-comparison-and-replication` via `studio__skills_load`.",
      "3. Rank shared benchmark datasets by paper count, direct download availability, and whether code repos exist for Tier 1 re-execution vs. Tier 2 re-implementation vs. Tier 3 audited reported-baseline comparison. Delegate independent dataset link/license/schema verification to parallel sub-agents when supported.",
      "4. Summarize candidate datasets, split/leakage caveats, and ask me which dataset(s) to ingest: use `studio__download_open_dataset` for allowlisted public benchmarks, `studio__link_local_dataset` for Studio host paths inside `allowed_data_roots`, or `studio__request_human_action(kind=\"dataset_download\")` for credentialed/DUA or manual downloads (record durable findings via `studio__memory_record`).",
    ].join("\n");
  },

  debugDiagnostics(diagnosticsDir: string): string {
    return [
      "Inspect my OpenResearchStudio diagnostic logs to diagnose recent failures, tool bugs, or behavioral issues:",
      "1. Preferred (remote-safe & local): call `studio__get_diagnostics_summary(include_markdown_digest=True)` (pass `project_id` to scope to one project).",
      `2. Optional local-host fallback only (if running directly on the Studio host): read \`${diagnosticsDir}/LATEST_SUMMARY.md\` and the tail of \`${diagnosticsDir}/incidents.jsonl\`.`,
      "3. Group root causes (backend/MCP bug, missing capability, gate/policy friction, slow/looping tool).",
      "4. Propose minimal, tested fixes without modifying project scientific data.",
    ].join("\n");
  },

  resumeAfterHumanRequest(req: {
    id: string;
    title: string;
    status: string;
    projectSlug?: string | null;
    responseArtifact?: string;
    responseText?: string;
  }): string {
    const scope = req.projectSlug ? ` for project \`${req.projectSlug}\`` : "";
    return [
      `I have ${req.status} the Action Inbox request "${req.title}" (\`${req.id}\`)${scope}.`,
      req.responseArtifact ? `- Artifact / reference: \`${req.responseArtifact}\`` : "",
      req.responseText ? `- Note: ${req.responseText}` : "",
      "1. Call `studio__list_human_requests` to verify the updated status and artifact reference.",
      "2. Resume the paused research step cleanly (never assume unverified values or skip human approval gates).",
    ]
      .filter(Boolean)
      .join("\n");
  },

  explainVisually(projectSlug: string, topic?: string): string {
    const scope = topic
      ? `for "${topic}" in project \`${projectSlug}\``
      : `for project \`${projectSlug}\``;
    return [
      `Create a clear, self-contained visual brief ${scope}.`,
      "1. Load skill `ors:visual-research-briefs` with `studio__skills_load`.",
      `2. Inspect the workspace via \`studio__list_artifacts\` and read only the relevant files with \`studio__read_artifact\` (project: \`${projectSlug}\`). Never include restricted-PHI rows or invent numbers/citations.`,
      "3. Write an offline single-file interactive HTML brief (`briefs/<topic>.html`, NO external CDN/script/image URLs — inline CSS/SVG/JS only) OR a rich Markdown brief (`briefs/<topic>.md` with Mermaid diagrams, KaTeX math, callouts, and relative `![...](../figures/...)` plots) using `studio__write_project_file`.",
      "4. If this prepares a human gate review, pass `brief_path=\"briefs/<topic>.html\"` (or `.md`) to `studio__request_gate_review`.",
      `5. Share the direct Studio deep link \`/projects/${projectSlug}/files?path=briefs/<topic>.html\` (or \`.md\`) and summarize the 3–5 key decisions I should review.`,
    ].join("\n");
  },

  refineAuthorVoice(projectSlug?: string): string {
    const scope = projectSlug ? ` using edits from project \`${projectSlug}\`` : "";
    return [
      `Help me refine my Science-First Author Voice profile${scope}.`,
      "1. Load `ors:author-voice-and-minimal-edit` and `lab:my-author-voice` (if present) via `studio__skills_load`.",
      "2. Remember strict Science-First precedence: scientific accuracy, statistics, reporting checklists, clarity, and ICMJE AI-use disclosure ALWAYS override personal voice habits. Never imitate grammar mistakes, run-ons, or overclaiming phrases.",
      "3. Ask me which writing samples I want included and how to weight them (`sole_author`, `first_author_sections` with exact sections I drafted, or `co_authored_shared`), then summarize concrete, clean style rules to add in Studio → Skills & Memory → Author Voice.",
    ].join("\n");
  },
};

export type AgentPrompts = typeof agentPrompts;
