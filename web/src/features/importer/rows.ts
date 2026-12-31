import type {
  ImportCandidate,
  ImportCommitItem,
  ImportCommitRequest,
  ImportCommitResult,
  ImportParseResponse,
  ParseOrigin,
} from "./types";
import { extractSecretValueFromContent, rewriteSecretRef } from "./utils";

/** A key or password found in the settings, and whether it goes into the vault. */
export interface FoundSecret {
  field: "env_refs" | "headers_refs";
  key: string;
  suggestedName: string;
  name: string;
  masked: string;
  alreadyStored: boolean;
  store: boolean;
}

/** A server found in the settings, and what the user wants done with it. */
export interface ImportRow {
  candidate: ImportCandidate;
  /** The studio already has a server with this short name. */
  taken: boolean;
  chosen: boolean;
  slug: string;
  secrets: FoundSecret[];
  result?: ImportCommitResult;
}

export const isDone = (row: ImportRow) => row.result?.status === "imported";

export function toRows(candidates: ImportCandidate[]): ImportRow[] {
  return candidates.map((candidate) => {
    const taken = candidate.collision_status === "collision";
    return {
      candidate,
      taken,
      chosen: candidate.default_action !== "skip",
      slug: taken
        ? (candidate.suggested_rename_slug ?? `${candidate.slug}-2`)
        : candidate.slug,
      secrets: (candidate.detected_secrets ?? []).map((secret) => ({
        field: secret.field,
        key: secret.key,
        suggestedName: secret.secret_name,
        name: secret.secret_name,
        masked: secret.masked_preview,
        alreadyStored: secret.already_in_vault,
        store: !secret.already_in_vault,
      })),
    };
  });
}

/**
 * The request that imports these rows. `unread` names the secrets whose value could not be found
 * in the pasted text, so that the page can say that they are still missing.
 */
export function buildCommit(
  rows: ImportRow[],
  parsed: ImportParseResponse,
  origin: ParseOrigin,
  testFirst: boolean
): { body: ImportCommitRequest; unread: string[] } {
  const createSecrets: NonNullable<ImportCommitRequest["create_secrets"]> = [];
  const promoteLocal: NonNullable<ImportCommitRequest["promote_local_secrets"]> = [];
  const unread: string[] = [];
  const seen = new Set<string>();

  const items = rows.map((row): ImportCommitItem => {
    const { candidate } = row;
    const refs = {
      env_refs: { ...(candidate.env_refs ?? {}) },
      headers_refs: { ...(candidate.headers_refs ?? {}) },
    };
    for (const secret of row.secrets) {
      const name = secret.name.trim();
      if (!secret.store || !name) continue;
      if (name !== secret.suggestedName) {
        refs[secret.field] = rewriteSecretRef(refs[secret.field], secret.key, name);
      }
      if (seen.has(name)) continue;
      if (origin.kind === "local_scan") {
        seen.add(name);
        promoteLocal.push({
          source_id: origin.sourceId,
          source_key: candidate.source_key,
          field: secret.field,
          key: secret.key,
          secret_name: name,
        });
        continue;
      }
      const value = extractSecretValueFromContent(
        origin.content,
        parsed.detected_format,
        candidate.source_key,
        secret.field,
        secret.key
      );
      if (value === null) {
        unread.push(name);
      } else {
        seen.add(name);
        // The reference already says "Bearer ", so the vault gets the token alone, as on the server.
        const isBearer = /^Bearer \$\{/.test(refs[secret.field][secret.key] ?? "");
        createSecrets.push({ name, value: isBearer ? value.replace(/^\s*bearer\s+/i, "").trim() : value });
      }
    }
    const slug = row.slug.trim() || candidate.slug;
    return {
      action: slug === candidate.slug ? "create" : "rename",
      slug,
      display_name: candidate.display_name,
      transport: candidate.transport,
      command: candidate.command ?? null,
      args: candidate.args ?? [],
      cwd: candidate.cwd ?? null,
      url: candidate.url ?? null,
      session_mode: candidate.session_mode,
      startup_mode: candidate.startup_mode,
      enabled: true,
      ...refs,
    };
  });

  return {
    body: {
      items,
      create_secrets: createSecrets,
      promote_local_secrets: promoteLocal,
      test_before_import: testFirst,
      commit_on_test_failure: false,
    },
    unread: unread.filter((name) => !seen.has(name)),
  };
}
