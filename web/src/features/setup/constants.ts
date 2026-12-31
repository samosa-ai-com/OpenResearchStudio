import type { WizardStep } from "./types";

export const STEPS: Array<{ step: WizardStep; name: string }> = [
  { step: 1, name: "Research fields" },
  { step: 2, name: "Your agent" },
  { step: 3, name: "This computer" },
  { step: 4, name: "Network & tools" },
];

export const AGENT_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex CLI" },
  { id: "antigravity", label: "Antigravity" },
  { id: "cursor", label: "Cursor" },
  { id: "opencode", label: "OpenCode" },
  { id: "gemini", label: "Gemini CLI" },
  { id: "claude-desktop", label: "Claude Desktop" },
];

const CHECK_NAMES: Record<string, string> = {
  python: "Python",
  uv: "uv",
  git: "Git",
  node_npx: "Node.js",
  bundled_assets: "Skills and pages",
  vault: "Secrets",
  database: "Database",
};

export function checkName(name: string): string {
  return CHECK_NAMES[name] ?? name;
}
