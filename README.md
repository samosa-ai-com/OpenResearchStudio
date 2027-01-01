<div align="center">

<img src="docs/images/openresearchstudio-logo.svg" width="84" height="84" alt="OpenResearchStudio logo" />

# OpenResearchStudio

### **The right way to do scientific research with AI.**

**Human judgment. AI execution. Zero compromise on research quality.**

[Website](https://samosa-ai.com/openresearchstudio/) · [Documentation](https://samosa-ai.com/openresearchstudio/docs/) · [Releases](https://github.com/samosa-ai-com/OpenResearchStudio/releases) · [Feedback](https://github.com/samosa-ai-com/OpenResearchStudio/issues/new)

[![Version](https://img.shields.io/badge/version-v0.24.0-2563eb?style=flat-square)](https://github.com/samosa-ai-com/OpenResearchStudio/releases)
[![License](https://img.shields.io/badge/license-AGPL--3.0-10b981?style=flat-square)](LICENSE)

</div>

OpenResearchStudio is an open-source, local-first, harness-invariant control plane for AI-assisted scientific research. It puts humans and AI in the roles each does best, from literature review and hypotheses to experiments, peer review and submission bundles, inside the coding agent you already use.

![OpenResearchStudio web app showing research projects and live MCP activity](docs/images/01-projects-portfolio.png)

## Why OpenResearchStudio is the right way to do research with AI

AI can draft a manuscript in minutes, complete with invented citations, unchecked numbers, leaked patient data and generic prose. Doing every literature sweep, citation check and formatting chore by hand wastes the hours you should spend thinking.

OpenResearchStudio refuses that trade-off. **AI does the execution:** systematic literature searches, reproducible scripts, figures, consistency audits and multi-persona peer review. **You keep the judgment:** the research question, the methods, the interpretation, your voice and the accountability.

That split is enforced in code rather than requested in a prompt. Signed approval gates stop the agent until you have reviewed the evidence, and the last one, before submission, can never be delegated. Deterministic non-LLM auditors check citations, numbers, data integrity, patient identifiers, style and consistency. Agents cannot edit your raw data, and every project keeps a git history.

## Why harness-invariant

OpenResearchStudio has no built-in chatbot, on purpose. Keep the agent, model and subscription you already have: Claude Code, Codex CLI, Cursor, Antigravity, OpenCode, Gemini CLI or Claude Desktop, all connected over the Model Context Protocol (MCP).

Your research lives in the Studio, not in a chat thread. Run the literature review in one agent, the experiments in another and an independent review in a third, and each reads the same files, history and project memory. Scoped role tokens let a reviewer agent inspect and judge the work without being able to change it.

## How it works

1. **Ask your coding agent.** It searches the literature, drafts the protocol, runs the analysis and writes the manuscript through OpenResearchStudio.
2. **Review in the browser.** Read files, figures and knowledge graphs, and pin comments that your agent reads and answers.
3. **Sign the gates.** The study moves on when you approve the evidence. How many gates hold depends on the rigor mode you choose.

## Get started

The [Getting Started guide](https://samosa-ai.com/openresearchstudio/docs/getting-started) covers Linux, macOS, Windows and Docker. To let your coding agent do the setup, point it at [docs/AGENT_INSTALL.md](docs/AGENT_INSTALL.md), which installs OpenResearchStudio and connects it with `ors setup-agent`.

Your projects stay on your computer. What a cloud agent reads is sent to the company that runs its model. Identifier scans can miss things, and OpenResearchStudio is not certified for HIPAA or GDPR.

## Documentation

- [Connecting coding agents](https://samosa-ai.com/openresearchstudio/docs/connecting-agents)
- [Pipeline and approval gates](https://samosa-ai.com/openresearchstudio/docs/workflow-and-gates)
- [Workspace and features](https://samosa-ai.com/openresearchstudio/docs/workspace-and-features)
- [Auditors and integrity](https://samosa-ai.com/openresearchstudio/docs/auditors-and-integrity)
- [Privacy and security](https://samosa-ai.com/openresearchstudio/docs/privacy-and-security)
- [CLI reference](https://samosa-ai.com/openresearchstudio/docs/cli-reference)
- [Agent install runbook](docs/AGENT_INSTALL.md) · [Behavior and MCP spec](docs/BEHAVIORAL_AND_MCP_SPEC.md) · [Contributing](CONTRIBUTING.md)

## License

Published by Samosa AI Private Limited under [AGPL-3.0-or-later](LICENSE). Official releases send anonymous usage counts with no research data; turn them off in Settings or with `DO_NOT_TRACK=1`. See [Privacy](PRIVACY.md), [Terms](TERMS.md), [Disclaimer](DISCLAIMER.md) and [Notice](NOTICE).
