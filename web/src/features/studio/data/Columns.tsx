import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { askToConfirm } from "@/components/ui/ask";
import { Fold } from "@/components/ui/Fold";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { selectClass } from "../pipeline/Field";
import { studioApi, type DatasetItem } from "../studioApi";
import { refreshDatasets } from "./helpers";

type ColumnTag = "safe" | "quasi-id" | "phi";

export function Columns({ dataset }: { dataset: DatasetItem }) {
  const qc = useQueryClient();
  const [pendingColumn, setPendingColumn] = useState<string | null>(null);
  const columns = dataset.schema.columns ?? [];
  const tags = dataset.column_tags ?? {};
  const phiCount = columns.filter((c) => tags[c] === "phi").length;

  const patchM = useMutation({
    mutationFn: ({ column, value }: { column: string; value: ColumnTag }) =>
      studioApi.patch<{ dataset: DatasetItem }>(`/datasets/${dataset.id}`, {
        column_tags: { [column]: value },
      }),
    onMutate: ({ column }) => setPendingColumn(column),
    onSuccess: () => {
      pushToast("Saved");
      refreshDatasets(qc);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
    onSettled: () => setPendingColumn(null),
  });

  const change = async (column: string, value: ColumnTag) => {
    if (tags[column] === "phi" && value !== "phi") {
      const ok = await askToConfirm({
        title: `"${column}" does not hold patient data?`,
        body: "Cloud agents may then see its values.",
        confirmLabel: "Change",
        danger: true,
      });
      if (!ok) return;
    }
    patchM.mutate({ column, value });
  };

  return (
    <Fold
      title="What each column holds"
      hint={phiCount > 0 ? `${phiCount} ${phiCount === 1 ? "holds" : "hold"} patient data` : undefined}
    >
      <ul className="divide-y divide-border">
        {columns.map((column) => (
          <li
            key={column}
            className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
          >
            <span className="break-all font-mono text-xs text-foreground">{column}</span>
            <select
              aria-label={`What ${column} holds`}
              value={tags[column] ?? ""}
              disabled={pendingColumn === column}
              onChange={(e) => void change(column, e.target.value as ColumnTag)}
              className={cn(selectClass, "w-auto min-w-0 max-w-full")}
            >
              {/* Without an answer the studio does not treat a column as harmless. */}
              {!tags[column] && (
                <option value="" disabled>
                  Not set
                </option>
              )}
              <option value="safe">Nothing personal</option>
              <option value="quasi-id">Could help identify someone</option>
              <option value="phi">Patient data</option>
            </select>
          </li>
        ))}
      </ul>
    </Fold>
  );
}
