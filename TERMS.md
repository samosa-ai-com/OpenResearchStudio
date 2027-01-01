# OpenResearchStudio — Terms of Service

Publisher: Samosa AI Private Limited
Registered office: LGF Ashirwad Building, Lakhimpur Road, Gola Gokaran Nath, Kheri - 262802, Uttar Pradesh, India
Contact: contact@samosa-ai.com
Website: https://samosa-ai.com
Effective date: 1 January 2027
Policy version: 1

These Terms of Service ("Terms") govern your access to and use of the OpenResearchStudio desktop/local web application, Model Context Protocol (MCP) server, command-line interface (`ors`), and official prebuilt releases (collectively, the "Software") published by **Samosa AI Private Limited** ("we," "us," or "our").

By checking the acceptance box and clicking **Accept & Continue** on first launch, or by using official prebuilt releases of the Software, you agree to these Terms and our **Research Integrity, Ethics & AI Disclaimer** and **Privacy & Data Retention Policy**. If you do not agree, do not use the official release binaries and uninstall the Software.

---

## 1. Eligibility & Institutional Authority

You must be at least **18 years old** (or the age of digital consent in your jurisdiction, if higher) to accept these Terms and use OpenResearchStudio. If you use the Software on behalf of a university, research laboratory, hospital, nonprofit, government agency, or company, you represent and warrant that you have the authority to bind that organization to these Terms, and references to "you" include that organization.

---

## 2. Open-Source License Precedence (AGPL-3.0)

OpenResearchStudio source code is distributed under the **GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)** as set forth in the `LICENSE` file in the repository. Bundled scientific skill packs are distributed under the **MIT License** as documented in the `NOTICE` file.

- **Nothing in these Terms limits, modifies, or supersedes any right granted to you under AGPL-3.0-or-later** (or applicable MIT licenses for bundled skill packs) with respect to the source code.
- Trademarks, service marks, logos, and brand assets — including **OpenResearchStudio**, **Samosa AI**, and the tetrahedral hexagon logo — remain the exclusive property of Samosa AI Private Limited and are not granted under AGPL-3.0.

---

## 3. Local-First Architecture, Coding Harnesses & Third-Party Services

OpenResearchStudio runs locally on hardware you control and **intentionally contains no embedded chatbot**. You interact with your research workspace by connecting external AI coding harnesses (such as Claude Code, Codex CLI, Cursor, Antigravity, OpenCode, Gemini CLI, or Claude Desktop), Bring-Your-Own-Key (BYOK) model APIs, local inference runtimes (such as Ollama or vLLM), upstream MCP servers, and bibliographic services (such as OpenAlex, Europe PMC, PubMed, arXiv, bioRxiv, or Zotero).

- Your use of any third-party AI model, coding harness, API, MCP server, or bibliographic database is governed solely by that provider's own terms of service, licensing, and privacy policies.
- Samosa AI Private Limited does not control, endorse, or guarantee the availability, accuracy, security, or regulatory compliance of third-party services.
- Any optional Samosa AI hosted endpoints (such as future **Samosa AIR** tiers) are separate, opt-in services governed by their own supplemental terms and agreements.

---

## 4. Your Research Data & Intellectual Property

You retain **100% ownership and control** of all research projects, hypotheses, protocols, datasets, code, analyses, figures, comments, Second-Brain memories, and manuscripts that you create, import, or manage with OpenResearchStudio. Samosa AI Private Limited claims no ownership, license, or training rights over your local research workspace or outputs.

---

## 5. Research Responsibilities & Incorporation of Disclaimer

Our **Research Integrity, Ethics & AI Disclaimer** is incorporated into and forms an integral part of these Terms. In summary, you are solely responsible for:

- Independently verifying all AI-generated claims, citations, DOIs, statistics, proofs, figures, and code.
- Human authorship, academic integrity, and compliance with institutional, funder, and journal/publisher AI-disclosure policies (including ICMJE and COPE guidelines).
- Obtaining required ethics approvals (IRB/IEC), informed consent, Data Use Agreements (DUAs), and institutional privacy/IT sign-off before handling human-subjects, clinical, or regulated data.
- Reviewing and approving every research gate (Gates 1–5) and output before relying on, submitting, or publishing it.

---

## 6. Acceptable Use & Prohibited Research

You agree not to use OpenResearchStudio to:

- Violate any applicable local, national, or international law, regulation, or institutional policy.
- Commit academic misconduct, including data fabrication, falsification, plagiarism, or deceptive misrepresentation of AI-generated material as human-verified fact.
- Bypass, scrape, or circumvent publisher paywalls, authentication controls, DRM, or license agreements.
- Design, optimize, procure, or facilitate **chemical, biological, radiological, or nuclear (CBRN) weapons**, regulated dangerous pathogens or toxins, unauthorized dual-use research of concern (DURC), or illegal or unethical human or animal experimentation.
- Probe, disrupt, or gain unauthorized access to third-party networks, accounts, or systems.

---

## 7. Autonomous Agent Execution, Local Filesystem & Network Security

When you connect an AI agent via MCP, mint scoped role tokens, enable `delegated_gates` or `autopilot_to_submission`, or enable `allow_remote_job_exec`, you authorize that connected agent to read/write workspace files, create git commits, and execute scripts or tools within the permissions you grant. You are solely responsible for:

- Maintaining **independent, regular backups** of your research workspace and datasets.
- Reviewing agent edits, diffs, terminal commands, and Gate review packets before execution or publication.
- Setting a strong admin password **before** exposing OpenResearchStudio on a local network (LAN) or tailnet, configuring client IP/role allowlists, and safeguarding API keys and vault secrets.
- Ensuring your host OS, firewall, Python environment, and connected MCP servers are properly secured.

---

## 8. Privacy & Optional Anonymous Telemetry

Our collection and handling of limited telemetry data in official prebuilt releases is governed by our **Privacy & Data Retention Policy**. In short:

- **Zero research data is ever collected** (no project names, papers, manuscripts, datasets, file paths, prompts, API keys, IP addresses, or PHI).
- Official prebuilt releases enable minimal, strictly closed-vocabulary usage and crash counts by default to fix bugs, improve harness compatibility, and gauge demand for optional privacy-focused endpoints.
- You may disable telemetry at any time — on first launch, in **Settings → Privacy & Telemetry**, or by setting `DO_NOT_TRACK=1` or `ORS_TELEMETRY=0`. Source checkouts and self-compiled builds send zero telemetry.

---

## 9. Disclaimer of Warranties

TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, THE SOFTWARE AND DOCUMENTATION ARE PROVIDED **"AS IS"** AND **"AS AVAILABLE"**, WITH ALL FAULTS AND WITHOUT WARRANTY OF ANY KIND, WHETHER EXPRESS, IMPLIED, OR STATUTORY, INCLUDING WITHOUT LIMITATION IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE, NON-INFRINGEMENT, SCIENTIFIC ACCURACY, STATISTICAL VALIDITY, REGULATORY COMPLIANCE, SECURITY, OR UNINTERRUPTED OR ERROR-FREE OPERATION.

---

## 10. Limitation of Liability

TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW:

- IN NO EVENT SHALL **SAMOSA AI PRIVATE LIMITED**, ITS AFFILIATES, DIRECTORS, OFFICERS, EMPLOYEES, AGENTS, OR CONTRIBUTORS BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, EXEMPLARY, OR PUNITIVE DAMAGES, OR FOR ANY LOSS OF DATA, RESEARCH RESULTS, MANUSCRIPTS, GRANTS, FUNDING, PROFITS, GOODWILL, OR BUSINESS INTERRUPTION, ARISING OUT OF OR RELATED TO YOUR USE OF OR INABILITY TO USE THE SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGES.
- THE TOTAL AGGREGATE LIABILITY OF SAMOSA AI PRIVATE LIMITED FOR ALL CLAIMS ARISING OUT OF OR RELATING TO THESE TERMS OR THE SOFTWARE SHALL NOT EXCEED **USD $100** (OR THE EQUIVALENT AMOUNT IN YOUR LOCAL CURRENCY).

Some jurisdictions do not allow certain warranty disclaimers or liability exclusions; in those jurisdictions, liability is limited to the fullest extent permitted by applicable law, and nothing in these Terms excludes non-waivable statutory rights.

---

## 11. Indemnification

To the fullest extent permitted by applicable law, you agree to defend, indemnify, and hold harmless **Samosa AI Private Limited** and its affiliates, officers, directors, employees, and agents from and against any third-party claims, demands, damages, losses, liabilities, fines, costs, and expenses (including reasonable attorneys' fees) arising out of or relating to: (a) your use of OpenResearchStudio; (b) your research projects, datasets, analyses, publications, or handling of sensitive or regulated data; (c) your breach of these Terms or incorporated policies; or (d) your violation of any law or third-party intellectual property, privacy, or contractual right.

---

## 12. Changes to These Terms & Termination

We may update these Terms from time to time to reflect new features, legal requirements, or operational changes. When we make material updates, we update the effective date and bump `policy_version`, prompting you to review and re-accept the updated Terms in the application.

You may stop using OpenResearchStudio at any time by stopping the service and uninstalling the application; doing so does not delete your local research workspace unless you choose to delete those files. Sections relating to open-source precedence, IP ownership, research responsibilities, warranties, limitation of liability, indemnification, and governing law survive termination.

---

## 13. Governing Law & Jurisdiction

These Terms are governed by and construed in accordance with the **laws of India**, without regard to conflict-of-laws principles. Subject to any mandatory, non-waivable consumer-protection laws applicable in your country of residence, any dispute arising out of or relating to these Terms or the Software shall be subject to the exclusive jurisdiction of the competent courts in **India**.

---

## 14. Contact

Questions about these Terms or legal notices may be sent to:

- **Samosa AI Private Limited**
- Registered office: LGF Ashirwad Building, Lakhimpur Road, Gola Gokaran Nath, Kheri - 262802, Uttar Pradesh, India
- Email: `contact@samosa-ai.com`
- Website: https://samosa-ai.com
