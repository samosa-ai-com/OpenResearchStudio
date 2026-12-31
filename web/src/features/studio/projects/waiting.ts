import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { buildInboxItems, type InboxItem } from "../inbox/items";
import type { InboxResponse } from "../inbox/types";
import { studioApi } from "../studioApi";

/** What waits for a person in one project. */
export interface ProjectWaiting {
  /** The one to do first: whatever holds up work, if anything does. */
  next: InboxItem;
  /** How many things wait besides it. */
  more: number;
}

const projectOf = (item: InboxItem): string | null => {
  const s = item.source;
  switch (s.type) {
    case "request":
      return s.request.project_slug;
    case "gate":
      return s.gate.project_slug;
    case "pivot":
      return s.pivot.project_slug;
    case "task":
      return s.task.project_slug;
    case "papers":
      return s.papers[0].project_slug;
    case "template":
      return s.template.project_slug;
    case "comment":
      return s.comment.project_slug;
    case "phi":
      return s.dataset.project_slug;
    case "batch":
      return s.batch.project_slug;
    case "drift":
      return s.drift.project_slug;
  }
};

/** The inbox, sorted by project. `null` is for what belongs to no project. */
export function waitingByProject(items: InboxItem[]): Map<string | null, ProjectWaiting> {
  const byProject = new Map<string | null, ProjectWaiting>();
  for (const item of items) {
    const slug = projectOf(item);
    const seen = byProject.get(slug);
    if (seen) seen.more += item.count;
    else byProject.set(slug, { next: item, more: item.count - 1 });
  }
  return byProject;
}

/** Reads the same list as the inbox, so a project and the inbox never disagree. */
export function useWaitingByProject() {
  const query = useQuery({
    queryKey: ["studio", "human-requests", "open", "projects-page"],
    queryFn: () => studioApi.get<InboxResponse>("/human-requests?status=open&limit=500"),
  });
  const data = query.data;
  const waiting = useMemo(
    () => (data?.requests ? waitingByProject(buildInboxItems(data)) : new Map()),
    [data]
  ) as Map<string | null, ProjectWaiting>;
  return { waiting, failed: query.isError, retry: () => void query.refetch() };
}
