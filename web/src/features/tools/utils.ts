import type {
  AccessRuleDTO,
  AccessRuleInputDTO,
  CapabilityType,
  JsonSchemaProperty,
} from "./types";

export function formatTokens(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined || Number.isNaN(tokens)) {
    return "—";
  }
  if (tokens >= 1000) {
    const k = (tokens / 1000).toFixed(1).replace(/\.0$/, "");
    return `about ${k}k`;
  }
  return `about ${tokens}`;
}

const HINT_WORDS: Record<string, string> = {
  destructiveHint: "Can delete or overwrite",
  readOnlyHint: "Only reads",
  idempotentHint: "Safe to run twice",
  openWorldHint: "Reaches the internet or other services",
};

/** What a server says about its own tool. Nobody checks these claims. */
export function getHints(annotations: Record<string, unknown> | null | undefined): {
  destructive: boolean;
  known: string[];
  other: string[];
} {
  const hints = Object.entries(annotations ?? {});
  return {
    destructive: annotations?.destructiveHint === true,
    known: hints.filter(([key, value]) => HINT_WORDS[key] && value === true).map(([key]) => HINT_WORDS[key]),
    other: hints
      .filter(([key, value]) => !HINT_WORDS[key] && value !== null && value !== false)
      .map(([key, value]) => (value === true ? key : `${key}: ${String(value)}`)),
  };
}

export interface SchemaFieldSpec {
  name: string;
  kind: "string" | "number" | "integer" | "boolean" | "enum" | "json";
  required: boolean;
  /** Written as JSON with square brackets. */
  isList: boolean;
  description?: string;
  enumValues?: string[];
  defaultValue?: unknown;
}

function resolvePrimaryType(typeField: string | string[] | undefined): string {
  if (Array.isArray(typeField)) {
    const nonNull = typeField.find((t) => t !== "null");
    return nonNull ?? "string";
  }
  return typeField ?? "string";
}

export function parseSchemaFields(
  inputSchema: Record<string, unknown> | undefined
): SchemaFieldSpec[] {
  if (!inputSchema || typeof inputSchema !== "object") return [];
  const rawProps = inputSchema.properties;
  if (!rawProps || typeof rawProps !== "object") return [];

  const requiredSet = new Set<string>(
    Array.isArray(inputSchema.required)
      ? inputSchema.required.filter((x): x is string => typeof x === "string")
      : []
  );

  return Object.entries(rawProps as Record<string, JsonSchemaProperty>).map(
    ([name, prop]) => {
      const safeProp = prop && typeof prop === "object" ? prop : {};
      const primaryType = resolvePrimaryType(safeProp.type);

      let kind: SchemaFieldSpec["kind"] = "json";
      let enumValues: string[] | undefined;

      if (Array.isArray(safeProp.enum) && safeProp.enum.length > 0) {
        kind = "enum";
        enumValues = safeProp.enum.map((v) => String(v));
      } else if (primaryType === "boolean") {
        kind = "boolean";
      } else if (primaryType === "integer") {
        kind = "integer";
      } else if (primaryType === "number") {
        kind = "number";
      } else if (primaryType === "string") {
        kind = "string";
      } else {
        kind = "json";
      }

      return {
        name,
        kind,
        required: requiredSet.has(name),
        isList: primaryType === "array",
        description:
          typeof safeProp.description === "string"
            ? safeProp.description
            : undefined,
        enumValues,
        defaultValue: safeProp.default,
      };
    }
  );
}

export type FormFieldState = Record<string, string | boolean>;

export function buildInitialFormState(fields: SchemaFieldSpec[]): FormFieldState {
  const state: FormFieldState = {};
  for (const field of fields) {
    if (field.kind === "boolean") {
      state[field.name] =
        typeof field.defaultValue === "boolean" ? field.defaultValue : false;
    } else if (field.kind === "json") {
      state[field.name] =
        field.defaultValue !== undefined
          ? JSON.stringify(field.defaultValue, null, 2)
          : "";
    } else if (field.defaultValue !== undefined) {
      state[field.name] = String(field.defaultValue);
    } else if (field.kind === "enum" && field.required && field.enumValues?.[0]) {
      state[field.name] = field.enumValues[0];
    } else {
      state[field.name] = "";
    }
  }
  return state;
}

export function formStateToArguments(
  fields: SchemaFieldSpec[],
  state: FormFieldState
): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  const args: Record<string, unknown> = {};

  for (const field of fields) {
    const raw = state[field.name];

    if (field.kind === "boolean") {
      if (typeof raw === "boolean") {
        // Left out means the default, so switching a default off has to be said.
        if (raw || field.required || field.defaultValue === true) {
          args[field.name] = raw;
        }
      }
      continue;
    }

    const strVal = typeof raw === "string" ? raw : "";
    const trimmed = strVal.trim();

    if (trimmed === "") {
      if (field.required) {
        return {
          ok: false,
          error: `Fill in ${field.name}.`,
        };
      }
      continue;
    }

    if (field.kind === "number" || field.kind === "integer") {
      const num = Number(trimmed);
      if (Number.isNaN(num)) {
        return {
          ok: false,
          error: `${field.name} has to be a number.`,
        };
      }
      if (field.kind === "integer" && !Number.isInteger(num)) {
        return {
          ok: false,
          error: `${field.name} has to be a whole number.`,
        };
      }
      args[field.name] = num;
    } else if (field.kind === "json") {
      try {
        args[field.name] = JSON.parse(trimmed);
      } catch {
        return {
          ok: false,
          error: `${field.name} is not valid JSON.`,
        };
      }
    } else {
      args[field.name] = strVal;
    }
  }

  return { ok: true, args };
}

export function argumentsToFormState(
  fields: SchemaFieldSpec[],
  args: Record<string, unknown>
): FormFieldState {
  const state: FormFieldState = {};
  for (const field of fields) {
    const val = args[field.name];
    if (val === undefined) {
      state[field.name] = field.kind === "boolean" ? false : "";
      continue;
    }
    if (field.kind === "boolean") {
      state[field.name] = Boolean(val);
    } else if (field.kind === "json") {
      state[field.name] = JSON.stringify(val, null, 2);
    } else {
      state[field.name] = String(val);
    }
  }
  return state;
}

export function tryFormatJsonText(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

export function buildUpdatedServerRules(
  existingAgentRules: AccessRuleDTO[],
  serverId: string,
  capabilityType: CapabilityType,
  targetPattern: string,
  nextAllowed: boolean
): AccessRuleInputDTO[] {
  const serverRules = existingAgentRules
    .filter(
      (r) =>
        r.server_id === serverId &&
        !(
          r.capability_type === capabilityType &&
          r.target_pattern === targetPattern
        )
    )
    .map<AccessRuleInputDTO>((r) => ({
      server_id: r.server_id,
      capability_type: r.capability_type,
      target_pattern: r.target_pattern,
      effect: r.effect,
    }));

  serverRules.push({
    server_id: serverId,
    capability_type: capabilityType,
    target_pattern: targetPattern,
    effect: nextAllowed ? "allow" : "deny",
  });

  return serverRules;
}
