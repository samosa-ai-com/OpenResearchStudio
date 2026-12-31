import { cn } from "@/lib/utils";
import { moveAndSelect } from "@/lib/moveFocus";
import { getBaseName } from "./fileTreeUtils";

export type Pane = "files" | "file" | "comments";

/** Where the tree, the file and its comments do not fit side by side, one of them shows at a time. */
export function PaneSwitch({
  pane,
  onChange,
  fileName,
  commentCount,
}: {
  pane: Pane;
  onChange: (pane: Pane) => void;
  fileName: string;
  commentCount: number;
}) {
  const panes: Array<[Pane, string]> = [
    ["files", "Files"],
    ["file", fileName ? getBaseName(fileName) : "No file"],
    ["comments", commentCount > 0 ? `Comments ${commentCount}` : "Comments"],
  ];
  return (
    <div
      role="tablist"
      aria-label="What to show"
      data-pane-switch
      onKeyDown={moveAndSelect}
      className="flex h-full min-w-0 flex-1 items-stretch gap-1"
    >
      {panes.map(([id, label]) => {
        const active = pane === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            id={`files-tab-${id}`}
            aria-selected={active}
            aria-controls={`files-pane-${id}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(id)}
            className={cn(
              "border-b-2 px-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              id === "file" ? "min-w-0 truncate" : "shrink-0",
              active
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
