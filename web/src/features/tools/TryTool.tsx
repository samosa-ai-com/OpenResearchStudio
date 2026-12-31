import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { TextButton } from "@/components/ui/listParts";
import { Status } from "@/components/ui/status";
import { selectClass } from "@/features/studio/pipeline/Field";
import { api, ApiClientError } from "@/lib/api";
import type { ToolCatalogItemDTO, ToolInvokeRequestDTO, ToolInvokeResponseDTO } from "./types";
import {
  argumentsToFormState,
  buildInitialFormState,
  formStateToArguments,
  getHints,
  parseSchemaFields,
  tryFormatJsonText,
  type SchemaFieldSpec,
} from "./utils";

const areaClass =
  "w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Fill in what a tool asks for and run it. */
export function TryTool({
  tool,
  role,
}: {
  tool: ToolCatalogItemDTO;
  role: { id: string; name: string } | null;
}) {
  const fields = useMemo(() => parseSchemaFields(tool.input_schema), [tool.input_schema]);
  const [form, setForm] = useState(() => buildInitialFormState(fields));
  /** Text instead of the form, for people who have the input at hand. */
  const [json, setJson] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asRole, setAsRole] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const runM = useMutation({
    mutationFn: (request: ToolInvokeRequestDTO) =>
      api.post<ToolInvokeResponseDTO>("/api/v1/tools/invoke", request),
  });

  const run = async () => {
    setProblem(null);
    let args: Record<string, unknown> | null;
    if (json !== null) {
      args = parseObject(json);
      if (!args) {
        setProblem('This is not valid JSON. It has to look like {"name": "value"}.');
        return;
      }
    } else {
      const converted = formStateToArguments(fields, form);
      if (!converted.ok) {
        setProblem(converted.error);
        setMoreOpen(true);
        return;
      }
      args = converted.args;
    }
    if (
      getHints(tool.annotations).destructive &&
      !(await askToConfirm({
        title: `Run ${tool.original_name}?`,
        body: "It runs for real and can delete or overwrite things.",
        confirmLabel: "Run it",
        danger: true,
      }))
    ) {
      return;
    }
    runM.mutate({
      exposed_name: tool.exposed_name,
      arguments: args,
      simulate_agent_id: role && asRole ? role.id : null,
    });
  };

  const switchInput = () => {
    setProblem(null);
    if (json === null) {
      const converted = formStateToArguments(fields, form);
      setJson(JSON.stringify(converted.ok ? converted.args : {}, null, 2));
      return;
    }
    const args = parseObject(json);
    if (!args) {
      setProblem("Correct the JSON first, so that nothing you typed is lost.");
      return;
    }
    setForm(argumentsToFormState(fields, args));
    setJson(null);
  };

  const required = fields.filter((field) => field.required);
  const optional = fields.filter((field) => !field.required);
  const foldOptional = required.length > 0 ? optional.length > 1 : optional.length > 3;
  const control = (field: SchemaFieldSpec) => (
    <ToolField
      key={field.name}
      field={field}
      value={form[field.name]}
      onChange={(value) => setForm((was) => ({ ...was, [field.name]: value }))}
    />
  );

  return (
    <section aria-labelledby="try-title" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h3 id="try-title" className="text-sm font-semibold">
          Try it
        </h3>
        {fields.length > 0 && (
          <TextButton onClick={switchInput}>
            {json === null ? "Write the input as JSON" : "Use the form"}
          </TextButton>
        )}
      </div>

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
        className="space-y-4"
      >
        {json !== null ? (
          <textarea
            aria-label="Input as JSON"
            rows={8}
            value={json}
            onChange={(e) => setJson(e.target.value)}
            spellCheck={false}
            className={areaClass}
          />
        ) : (
          <>
            {required.map(control)}
            {foldOptional ? (
              <Fold
                title="More choices"
                hint={`${optional.length} optional`}
                open={moreOpen}
                onToggle={setMoreOpen}
              >
                <div className="space-y-4">{optional.map(control)}</div>
              </Fold>
            ) : (
              optional.map(control)
            )}
          </>
        )}

        {role && (
          <label className="flex w-fit items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={asRole}
              onChange={(e) => setAsRole(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
            Only with what {role.name} may do
          </label>
        )}
        {problem && (
          <p role="alert" className="text-sm text-danger">
            {problem}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={runM.isPending}>
            <Play className="h-4 w-4" aria-hidden="true" />
            {runM.isPending ? "Running..." : "Run"}
          </Button>
          <span className="text-sm text-muted-foreground">This runs the tool for real.</span>
        </div>
      </form>

      {!runM.isPending && runM.isError && <RunError error={runM.error} />}
      {!runM.isPending && runM.data && <RunResult result={runM.data} />}
    </section>
  );
}

function ToolField({
  field,
  value,
  onChange,
}: {
  field: SchemaFieldSpec;
  value: string | boolean | undefined;
  onChange: (value: string | boolean) => void;
}) {
  const id = `tool-arg-${field.name}`;
  const text = typeof value === "string" ? value : "";
  const helpId = field.description ? `${id}-help` : undefined;
  const help = field.description && (
    <p id={helpId} className="text-sm text-muted-foreground">
      {field.description}
    </p>
  );
  if (field.kind === "boolean") {
    return (
      <div className="space-y-1">
        <label className="flex w-fit items-center gap-2">
          <input
            type="checkbox"
            checked={Boolean(value)}
            aria-describedby={helpId}
            onChange={(e) => onChange(e.target.checked)}
            className="h-4 w-4 accent-primary"
          />
          <span className="font-mono text-xs font-medium">{field.name}</span>
        </label>
        {help}
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block font-mono text-xs font-medium">
        {field.name}
      </label>
      {help}
      {field.kind === "enum" ? (
        <select
          id={id}
          value={text}
          aria-describedby={helpId}
          onChange={(e) => onChange(e.target.value)}
          className={selectClass}
        >
          {!field.required && <option value="">Not set</option>}
          {field.enumValues?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : field.kind === "json" ? (
        <textarea
          id={id}
          rows={2}
          value={text}
          aria-describedby={helpId}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.isList ? '["one", "two"]' : '{"name": "value"}'}
          spellCheck={false}
          className={areaClass}
        />
      ) : (
        <Input
          id={id}
          type={field.kind === "string" ? "text" : "number"}
          step={field.kind === "integer" ? "1" : "any"}
          value={text}
          aria-describedby={helpId}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.defaultValue == null ? undefined : String(field.defaultValue)}
        />
      )}
    </div>
  );
}

function Output({ text }: { text: string }) {
  return (
    <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 font-mono text-xs">
      {text}
    </pre>
  );
}

function RunError({ error }: { error: Error }) {
  return (
    <div role="alert" className="space-y-2">
      <p className="text-sm text-danger">Could not run it. {error.message}</p>
      {error instanceof ApiClientError && (
        <Fold title="Details">
          <Output
            text={[
              `${error.code} (HTTP ${error.status})`,
              ...(Object.keys(error.details).length > 0
                ? [JSON.stringify(error.details, null, 2)]
                : []),
            ].join("\n")}
          />
        </Fold>
      )}
    </div>
  );
}

function RunResult({ result }: { result: ToolInvokeResponseDTO }) {
  const content = result.content ?? [];
  const data = result.structured_content;
  const outputs = content.map((block) =>
    block.type === "text" && typeof block.text === "string"
      ? tryFormatJsonText(block.text)
      : JSON.stringify(block, null, 2)
  );
  // Many servers send the same answer twice, as text and as data, or as {"result": the text}.
  if (data) {
    const asText = JSON.stringify(data, null, 2);
    const wraps =
      Object.keys(data).join() === "result" && content.some((block) => block.text === data.result);
    if (!wraps && !outputs.includes(asText)) outputs.push(asText);
  }
  const worked = result.status === "ok" && !result.is_error;
  return (
    <div role="status" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3">
        <Status tone={worked ? "success" : result.status === "timeout" ? "warning" : "danger"}>
          {worked
            ? "It worked"
            : result.status === "timeout"
              ? "It took too long"
              : "The tool reported a problem"}
        </Status>
        <span className="text-xs text-muted-foreground">
          {result.duration_ms} ms, log entry {result.audit_id}
        </span>
      </div>
      {result.error_message && (
        <p className="break-words text-sm text-danger">{result.error_message}</p>
      )}
      {outputs.map((text, i) => (
        <Output key={i} text={text} />
      ))}
    </div>
  );
}
