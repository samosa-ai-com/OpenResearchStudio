import type { DetectedFormat, ImportFormat } from "./types";

export const FORMAT_LABELS: Record<ImportFormat, string> = {
  auto: "Find out",
  mcp_servers_json: "Claude, Cursor or VS Code (JSON)",
  opencode_json: "OpenCode (JSON)",
  codex_toml: "Codex (TOML)",
};

/**
 * Extracts a raw secret value from in-memory pasted/dropped config text so it
 * can be sent in `create_secrets` during commit without ever rendering it in the DOM.
 */
export function extractSecretValueFromContent(
  rawContent: string,
  format: DetectedFormat,
  sourceKey: string,
  field: "env_refs" | "headers_refs",
  key: string
): string | null {
  if (!rawContent.trim()) return null;

  if (format === "mcp_servers_json" || format === "opencode_json") {
    try {
      const parsed = JSON.parse(rawContent) as Record<string, unknown>;
      const serversMap =
        (parsed.mcpServers as Record<string, unknown> | undefined) ??
        (parsed.servers as Record<string, unknown> | undefined) ??
        (parsed.mcp as Record<string, unknown> | undefined);
      if (!serversMap || typeof serversMap !== "object") return null;

      const serverObj = serversMap[sourceKey] as Record<string, unknown> | undefined;
      if (!serverObj || typeof serverObj !== "object") return null;

      const containerKey =
        field === "env_refs"
          ? serverObj.env
            ? "env"
            : "environment"
          : "headers";
      const mapping = serverObj[containerKey] as Record<string, unknown> | undefined;
      if (!mapping || typeof mapping !== "object") return null;

      const val = mapping[key];
      return typeof val === "string" ? val : null;
    } catch {
      return null;
    }
  }

  if (format === "codex_toml") {
    const sectionSub = field === "env_refs" ? "env" : "headers";
    const targetHeader = `[mcp_servers.${sourceKey}.${sectionSub}]`;
    const quotedHeader = `[mcp_servers."${sourceKey}".${sectionSub}]`;
    const lines = rawContent.split(/\r?\n/);
    let inSection = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("[")) {
        inSection = trimmed === targetHeader || trimmed === quotedHeader;
        continue;
      }
      if (!inSection || !trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx === -1) continue;
      const k = trimmed.slice(0, eqIdx).trim().replace(/^["']|["']$/g, "");
      if (k !== key) continue;
      const rawVal = trimmed.slice(eqIdx + 1).trim();
      if (
        (rawVal.startsWith('"') && rawVal.endsWith('"')) ||
        (rawVal.startsWith("'") && rawVal.endsWith("'"))
      ) {
        return rawVal.slice(1, -1);
      }
      return rawVal;
    }
  }

  return null;
}

/** Points a setting to another name in the vault and keeps the rest of it, such as "Bearer ". */
export function rewriteSecretRef(
  refs: Record<string, string> | undefined,
  key: string,
  newSecretName: string
): Record<string, string> {
  const next = { ...(refs ?? {}) };
  if (key in next) {
    next[key] = next[key].replace(/\$\{secret:[^}]*\}/, () => `\${secret:${newSecretName}}`);
  }
  return next;
}
