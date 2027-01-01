# OpenResearchStudio — Research Integrity, Ethics & AI Disclaimer

Publisher: Samosa AI Private Limited
Registered office: LGF Ashirwad Building, Lakhimpur Road, Gola Gokaran Nath, Kheri - 262802, Uttar Pradesh, India
Contact: contact@samosa-ai.com
Website: https://samosa-ai.com
Effective date: 1 January 2027
Policy version: 1

This **Research Integrity, Ethics & AI Disclaimer** forms part of the OpenResearchStudio **Terms of Service**. It defines the limits of AI-assisted research tooling, automated auditors, and privacy guardrails, and clarifies your scientific, ethical, and regulatory responsibilities.

---

## 1. AI Hallucinations & Mandatory Independent Verification

Large Language Models (LLMs) and AI coding harnesses connected to OpenResearchStudio via MCP are probabilistic systems that **can fabricate or distort scientific information**, including:

- Citations, DOIs, author lists, publication dates, retraction statuses, and quoted passages.
- Statistical calculations, p-values, confidence intervals, sample sizes, and code logic.
- Mathematical derivations, proofs, counterexamples, and theoretical claims.
- Literature gap summaries, experimental interpretations, figures, and chart labels.

You must **independently verify** every claim, citation, calculation, dataset transformation, figure, and line of code against primary sources and reproducible execution before relying on, sharing, submitting, or publishing any result.

---

## 2. Deterministic Auditors & Approval Gates Are Aids, Not Guarantees

OpenResearchStudio includes six deterministic non-LLM auditors (`citation_verifier`, `numeric_diff`, `integrity_check`, `phi_scanner`, `style_lint`, and `dual_pub`), host-budget preflight checks, data write-locks, and HMAC-signed approval gates (Gates 1–5).

- These features are **workflow decision-support aids only** — they cannot catch every scientific flaw, statistical bias, methodological confound, mislabeled dataset, subtle plagiarism, or fabrication.
- Passing all auditors, checklists (e.g., PRISMA, TRIPOD+AI, CONSORT-AI), or approval gates **does not certify or guarantee** scientific validity, reproducibility, ethical compliance, patentability, regulatory approval, or peer-review/journal acceptance.

---

## 3. Human Authorship & Publisher AI-Disclosure Policies

The human researcher(s) and Principal Investigator (PI) retain **100% scientific, ethical, and legal accountability** for every study, preprint, thesis, report, grant proposal, and submitted manuscript produced with OpenResearchStudio.

- **AI systems cannot be listed as authors.** You are solely responsible for confirming authorship eligibility according to applicable standards (e.g., ICMJE, COPE, CRediT).
- You must review and comply with all applicable **institutional, funder, and publisher/journal AI-use and disclosure policies** (including Nature Portfolio, Science, IEEE, ACM, Elsevier, Springer, Wiley, PLOS, and arXiv policies) before submission.
- You remain fully responsible for ensuring no fabrication, falsification, image manipulation, or plagiarism enters your work.

---

## 4. Not Medical, Clinical, Legal, or Financial Advice (Not a Medical Device)

OpenResearchStudio is a **research-workflow software tool only**.

- It is **not** a medical device and has not been cleared, approved, or certified by the FDA, EMA, CDSCO, CE, or any other health authority for clinical diagnosis, prognosis, triage, monitoring, or treatment.
- Nothing generated, retrieved, audited, or displayed by OpenResearchStudio or connected AI agents constitutes **medical, clinical, legal, regulatory, IRB, or financial advice**.
- Never use unvalidated outputs from the Software to make patient-care or safety-critical decisions.

---

## 5. Human-Subjects Ethics (IRB/IEC), HIPAA, GDPR, FERPA & No BAA

OpenResearchStudio includes privacy tier labels (`public`, `deidentified`, `restricted-phi`), best-effort PHI pattern scanning (`phi_scanner`), and local-only egress restrictions.

- These guardrails are **best-effort technical helpers only** and **may produce false negatives or false positives** (for example, failing to detect unstructured identifiers inside images, PDFs, scanned notes, or custom file formats).
- OpenResearchStudio is **NOT** certified or attested as compliant with **HIPAA, HITECH, GDPR, UK GDPR, FERPA, DPDP, 21 CFR Part 11, GxP, SOC 2, or ISO 27001**.
- Use of OpenResearchStudio **does NOT create a Business Associate Agreement (BAA)** or Data Processing Agreement (DPA) between you and Samosa AI Private Limited.
- You are solely responsible for obtaining **IRB/IEC ethics approval**, informed consent, Data Use Agreements (DUAs), legal de-identification sign-off, and institutional IT/privacy authorization **before** placing any human-subjects, clinical, student, or personally identifiable data in the workspace.
- Never route restricted or identifiable data to third-party cloud LLMs or MCP servers unless you independently have a valid legal agreement (such as a BAA/DPA) covering that specific provider.

---

## 6. Dual-Use Research, Biosecurity & Dangerous Materials

You must **not** use OpenResearchStudio to design, optimize, synthesize, conceal, or facilitate:

- Chemical, biological, radiological, or nuclear (**CBRN**) weapons or delivery systems.
- Regulated dangerous pathogens, toxins, or unauthorized dual-use research of concern (**DURC**).
- Unlawful, non-consensual, or unethical human or animal experimentation.

If your legitimate, authorized academic research touches sensitive or dual-use domains, you are solely responsible for securing and maintaining all required biosafety, export-control, and government approvals.

---

## 7. Copyright, Paywalled Literature & Dataset Licenses

OpenResearchStudio's paywall queue is designed to keep literature acquisition ethical and **never bypasses publisher paywalls, login gates, DRM, or access controls**. You are solely responsible for:

- Holding valid personal or institutional access rights for any PDFs, books, or full-text articles you download or import.
- Complying with copyright law, text-and-data-mining (TDM) rules, and redistribution restrictions when sharing papers, excerpts, or derived datasets.
- Honoring dataset licenses, attribution requirements, embargo periods, and access-control agreements.

---

## 8. Autonomous Agent Execution, Compute & Data Safety

When you connect coding agents via MCP, delegate Gates 1–4, enable autopilot mode, or allow remote job execution (`allow_remote_job_exec`), connected agents may modify files, overwrite drafts, execute scripts, consume paid API credits, or allocate local CPU/GPU/RAM/disk resources.

- Keep **independent backups** (off-machine or versioned storage) of all critical datasets, code, and manuscripts.
- Confirm resource budgets and review generated scripts before executing on production systems, shared clusters, or billed cloud infrastructure.
- Samosa AI Private Limited is not responsible for corrupted files, overwritten drafts, runaway compute/API bills, or unverified results produced by connected agents.
