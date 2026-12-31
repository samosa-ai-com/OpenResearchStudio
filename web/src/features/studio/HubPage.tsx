import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Status } from "@/components/ui/status";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { AuthorVoicePanel } from "./AuthorVoicePanel";
import { MemoryTab } from "./hub/MemoryTab";
import { SkillsTab } from "./hub/SkillsTab";
import type { MemoryResponse, SkillsResponse } from "./hub/types";
import { isYours, yourSkillsQuery } from "./hub/yourSkills";
import { YourSkillsTab } from "./hub/YourSkillsTab";
import { studioApi } from "./studioApi";

/** The values of ?tab=. Other pages link to them. */
const TABS = [
  { id: "skills", label: "Skills", Panel: SkillsTab },
  { id: "memory", label: "Memory", Panel: MemoryTab },
  { id: "custom", label: "Your skills", Panel: YourSkillsTab },
  { id: "voice", label: "Author voice", Panel: VoiceTab },
] as const;

function VoiceTab() {
  return (
    <div role="tabpanel" aria-label="Author voice">
      <AuthorVoicePanel />
    </div>
  );
}

export default function HubPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const active = TABS.find((tab) => tab.id === searchParams.get("tab")) ?? TABS[0];

  const skillsQ = useQuery<SkillsResponse>(yourSkillsQuery);
  const memoryQ = useQuery({
    queryKey: ["studio", "memory", "counts"],
    queryFn: () => studioApi.get<MemoryResponse>("/memory?include_proposed=true&limit=1"),
  });
  const toApprove = memoryQ.data?.counts?.proposed ?? 0;
  const counts: Record<string, string | number | undefined> = {
    skills: skillsQ.data?.counts && `${skillsQ.data.counts.enabled} on`,
    memory: memoryQ.data?.counts?.total,
    custom: skillsQ.data?.skills?.filter(isYours).length,
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">Skills &amp; Memory</h1>

      <div
        role="tablist"
        aria-label="Skills and memory"
        onKeyDown={moveAndSelect}
        className="flex items-center gap-1 overflow-x-auto border-b border-border"
      >
        {TABS.map((tab) => {
          const selected = tab === active;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() =>
                setSearchParams(tab.id === "skills" ? {} : { tab: tab.id }, { replace: true })
              }
              className={cn(
                "-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                selected
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
              )}
            >
              {tab.label}
              {counts[tab.id] ? (
                <span className="text-xs font-normal tabular-nums text-muted-foreground">
                  {counts[tab.id]}
                </span>
              ) : null}
              {tab.id === "memory" && toApprove > 0 && (
                <Status tone="warning" className="tabular-nums">
                  {toApprove} to approve
                </Status>
              )}
            </button>
          );
        })}
      </div>

      <active.Panel />
    </div>
  );
}
