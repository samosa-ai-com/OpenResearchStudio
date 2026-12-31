import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { cn } from "@/lib/utils";
import { ItemDetail } from "./inbox/ItemDetail";
import {
  buildInboxItems,
  countByKind,
  INBOX_KINDS,
  type InboxItem,
  type InboxKind,
} from "./inbox/items";
import { ResolvedList } from "./inbox/ResolvedList";
import type { InboxResponse } from "./inbox/types";
import { studioApi, type ProjectSummary } from "./studioApi";
import { formatRelativeTime } from "./useLiveStudioStatus";

const KIND_LABELS: Record<InboxKind, string> = {
  requests: "Requests",
  gates: "Gates",
  pivots: "Pivots",
  tasks: "My Tasks",
  media: "PDFs & Templates",
  alerts: "Alerts",
};

const NO_ITEMS: InboxItem[] = [];

const selectClass =
  "h-9 min-w-0 max-w-full rounded-md border border-input bg-card px-3 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function ItemRow({
  item,
  current,
  to,
  replace,
  onOpen,
}: {
  item: InboxItem;
  current: boolean;
  to: string;
  replace: boolean;
  onOpen: () => void;
}) {
  const { Icon } = item;
  return (
    <li>
      <Link
        to={to}
        replace={replace}
        onClick={(e) => {
          // A click that opens a new tab leaves this page as it is.
          if (!e.metaKey && !e.ctrlKey && !e.shiftKey) onOpen();
        }}
        data-focus="row"
        data-id={item.id}
        aria-current={current ? "true" : undefined}
        className={cn(
          "flex items-start gap-2.5 rounded-md px-3 py-2.5 transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          current ? "lg:bg-primary/10" : "hover:bg-muted"
        )}
      >
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 break-words text-sm font-medium text-foreground">
            {item.title}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {item.project ? `${item.label} · ${item.project.name}` : item.label}
          </span>
        </span>
      </Link>
    </li>
  );
}

export default function ActionInboxPage() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlId = searchParams.get("id");
  const urlTab = searchParams.get("tab");
  const kind = INBOX_KINDS.find((k) => k === urlTab) ?? null;
  const projectFilter = searchParams.get("project") ?? "";

  const projectsQ = useQuery({
    queryKey: ["studio", "projects"],
    queryFn: () => studioApi.get<{ projects: ProjectSummary[] }>("/projects"),
  });

  const inboxQ = useQuery({
    queryKey: ["studio", "human-requests", projectFilter],
    queryFn: () =>
      studioApi.get<InboxResponse>(
        `/human-requests${projectFilter ? `?project_id=${encodeURIComponent(projectFilter)}` : ""}`
      ),
    placeholderData: keepPreviousData,
  });

  const refresh = () => {
    for (const key of [
      "human-requests",
      "live-status",
      "tasks",
      "datasets",
      "projects",
      "project",
      "comments",
    ]) {
      void qc.invalidateQueries({ queryKey: ["studio", key] });
    }
  };

  const data = inboxQ.data;
  const items = useMemo(() => (data ? buildInboxItems(data) : NO_ITEMS), [data]);
  const counts = useMemo(() => (data ? countByKind(data, items) : null), [data, items]);
  const listed = useMemo(
    () => (kind ? items.filter((item) => item.kind === kind) : items),
    [items, kind]
  );
  const resolvedRequests = (data?.requests ?? []).filter((r) => r.status !== "open");
  const dismissedAlerts = data?.dismissed_alerts ?? [];

  // Without ?id= a wide screen shows the first item. It stays that item when a more urgent one arrives.
  const [firstShown, setFirstShown] = useState<string | null>(null);
  const selected = urlId
    ? items.find((item) => item.id === urlId)
    : (listed.find((item) => item.id === firstShown) ?? listed[0]);
  const selectedId = selected?.id ?? null;

  // Items that were opened stay in the page, hidden, so an unfinished answer is still there later.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!selectedId) return;
    if (!urlId) setFirstShown(selectedId);
    setOpened((prev) => (prev.has(selectedId) ? prev : new Set(prev).add(selectedId)));
  }, [selectedId, urlId]);

  // A link to a request that was answered before it was opened leads to the answer.
  const showResolved =
    urlTab === "resolved" ||
    (urlId !== null && !opened.has(urlId) && resolvedRequests.some((r) => r.id === urlId));

  const addressFor = (changes: Partial<Record<"id" | "tab" | "project", string | null>>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    return next;
  };
  const linkTo = (changes: { id?: string | null; tab?: string | null }) => {
    const query = addressFor(changes).toString();
    return query ? `/inbox?${query}` : "/inbox";
  };

  // Focus follows to the item that opens, or back to the row it came from.
  const pageRef = useRef<HTMLDivElement | null>(null);
  const focusNext = useRef<{ on: "item" | "row" | "page"; id: string } | null>(null);
  useEffect(() => {
    const want = focusNext.current;
    if (!want) return;
    if (want.on === "item" ? want.id !== selectedId || !urlId : urlId !== null) return;
    focusNext.current = null;
    const target = Array.from(
      pageRef.current?.querySelectorAll<HTMLElement>(`[data-focus="${want.on}"]`) ?? []
    ).find((el) => want.on === "page" || el.dataset.id === want.id);
    target?.focus();
  });

  const finish = (item: InboxItem) => {
    const at = listed.findIndex((other) => other.id === item.id);
    const next = listed[at + 1] ?? listed.find((other) => other.id !== item.id);
    // Whoever has already moved on to another item is not pulled away from it.
    if (item.id === selectedId) {
      focusNext.current = next ? { on: "item", id: next.id } : { on: "page", id: "" };
      setSearchParams(addressFor({ id: next?.id ?? null }), { replace: true });
    }
    refresh();
  };

  // On a narrow screen an open item takes the place of the list and its filters.
  const itemOpen = urlId !== null && !showResolved;
  const openCount = counts?.all ?? 0;
  const resolvedCount = resolvedRequests.length + dismissedAlerts.length;
  const groups = [
    { title: "Holding up work", items: listed.filter((item) => item.blocking) },
    { title: "When you have time", items: listed.filter((item) => !item.blocking) },
  ].filter((group) => group.items.length > 0);

  return (
    <div ref={pageRef} className="space-y-5">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <h1
            data-focus="page"
            tabIndex={-1}
            className="text-2xl font-semibold tracking-tight focus:outline-none"
          >
            Inbox
          </h1>
          <InfoTooltip
            title="Human-in-the-Loop Handoff Queue"
            content="Whenever an agent hits anti-bot/CAPTCHA downloads, credentialed portals, paywalled papers, missing API keys, or research decisions, it pauses and sends the request here. Fulfill it in 1 click here or reply directly in chat."
          />
        </div>
        <p className={cn("max-w-4xl text-sm text-muted-foreground", itemOpen && "max-lg:hidden")}>
          Everything waiting on your input, upload, login-gated download, approval gate, or secret
          across all projects.
        </p>
      </div>

      <div className={cn("flex flex-wrap items-center gap-2", itemOpen && "max-lg:hidden")}>
        <div className="flex items-center gap-1 rounded-lg border border-border bg-muted p-0.5 text-xs">
          {[
            { label: `Open (${openCount})`, pressed: !showResolved, tab: null },
            { label: `Resolved (${resolvedCount})`, pressed: showResolved, tab: "resolved" },
          ].map((view) => (
            <button
              key={view.label}
              type="button"
              aria-pressed={view.pressed}
              onClick={() =>
                setSearchParams(addressFor({ tab: view.tab, id: null }), { replace: true })
              }
              className={cn(
                "rounded-md px-2.5 py-1.5 font-medium transition-colors",
                view.pressed
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {view.label}
            </button>
          ))}
        </div>

        {!showResolved && (
          <select
            aria-label="Filter by kind"
            value={kind ?? ""}
            onChange={(e) =>
              setSearchParams(addressFor({ tab: e.target.value || null, id: null }), {
                replace: true,
              })
            }
            className={selectClass}
          >
            <option value="">All kinds</option>
            {INBOX_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]} ({counts?.[k] ?? 0})
              </option>
            ))}
          </select>
        )}

        <select
          aria-label="Filter by project"
          value={projectFilter}
          onChange={(e) => {
            setSearchParams(addressFor({ project: e.target.value, id: null }), { replace: true });
          }}
          className={selectClass}
        >
          <option value="">All projects</option>
          {(projectsQ.data?.projects ?? []).map((p) => (
            <option key={p.id} value={p.slug}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {!data ? (
        inboxQ.isError ? (
          <div className="flex flex-col items-center gap-2 py-12 text-center">
            <AlertTriangle className="h-6 w-6 text-danger" aria-hidden="true" />
            <p className="text-sm font-medium">Failed to load the inbox</p>
            <Button variant="outline" size="sm" onClick={() => void inboxQ.refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
            <Skeleton className="h-64 w-full rounded-lg" />
            <Skeleton className="hidden h-64 w-full rounded-lg lg:block" />
          </div>
        )
      ) : showResolved ? (
        <ResolvedList
          requests={resolvedRequests}
          alerts={dismissedAlerts}
          highlightId={urlId}
          onChanged={() => {
            // The row that had focus is about to go.
            pageRef.current?.querySelector<HTMLElement>('[data-focus="page"]')?.focus();
            refresh();
          }}
        />
      ) : items.length === 0 && !urlId && projectFilter ? (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <h2 className="text-base font-semibold">Nothing is waiting in this project</h2>
          <Button variant="outline" size="sm" onClick={() => setSearchParams(addressFor({ project: null }), { replace: true })}>
            Show all projects
          </Button>
        </div>
      ) : items.length === 0 && !urlId ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <CheckCircle2 className="mb-2 h-8 w-8 text-success" aria-hidden="true" />
          <h2 className="text-base font-semibold">Inbox clear — nothing waiting on you</h2>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            When an agent encounters anti-bot/CAPTCHA downloads, paywalled full text, missing API
            keys, study pivots, approval gates, or blocking tasks, they appear here.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 border-t border-border lg:grid-cols-[20rem_minmax(0,1fr)]">
          <nav
            aria-label="Waiting for you"
            className={cn(
              "space-y-5 pt-4 lg:sticky lg:top-14 lg:max-h-[calc(100vh-3.5rem)] lg:self-start lg:overflow-y-auto lg:pb-6 lg:pr-4",
              itemOpen && "hidden lg:block"
            )}
          >
            {groups.length === 0 && (
              <p className="py-4 text-sm text-muted-foreground">
                Nothing of this kind is waiting.{" "}
                <Link to={linkTo({ tab: null, id: null })} replace className={factLinkClass}>
                  Show all kinds
                </Link>
              </p>
            )}
            {groups.map((group) => (
              <section key={group.title}>
                <h2 className="px-3 pb-1 text-xs font-medium text-muted-foreground">
                  {group.title} ({group.items.reduce((sum, item) => sum + item.count, 0)})
                </h2>
                <ul className="space-y-0.5">
                  {group.items.map((item) => (
                    <ItemRow
                      key={item.id}
                      item={item}
                      current={item.id === selectedId}
                      to={linkTo({ id: item.id })}
                      replace={urlId !== null}
                      onOpen={() => {
                        focusNext.current = { on: "item", id: item.id };
                      }}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </nav>

          <div
            className={cn(
              "min-w-0 pt-4 lg:min-h-[24rem] lg:border-l lg:border-border lg:pl-8",
              !itemOpen && "hidden lg:block"
            )}
          >
            <Link
              to={linkTo({ id: null })}
              replace
              onClick={() => {
                focusNext.current = selectedId
                  ? { on: "row", id: selectedId }
                  : { on: "page", id: "" };
              }}
              className="mb-4 inline-flex min-h-9 items-center gap-1.5 rounded-md text-sm font-medium text-muted-foreground hover:text-foreground lg:hidden"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              All items
            </Link>

            {urlId && !selected && (
              <p className="text-sm text-muted-foreground">
                This is no longer waiting for you.{" "}
                {listed[0] && (
                  <Link to={linkTo({ id: listed[0].id })} replace className={factLinkClass}>
                    Open the next item
                  </Link>
                )}
              </p>
            )}

            {items
              .filter((item) => item.id === selectedId || opened.has(item.id))
              .map((item) => (
                <article key={item.id} hidden={item.id !== selectedId} className="max-w-3xl pb-6">
                  <h2
                    data-focus="item"
                    data-id={item.id}
                    tabIndex={-1}
                    className="scroll-mt-28 break-words text-xl font-semibold tracking-tight focus:outline-none"
                  >
                    {item.title}
                  </h2>
                  <div className="mb-5 mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                    {item.status && <Status tone={item.status.tone}>{item.status.text}</Status>}
                    <Tag>{item.label}</Tag>
                    {item.project && (
                      <Tag>
                        <Link to={item.project.to} className={factLinkClass}>
                          {item.project.name}
                        </Link>
                      </Tag>
                    )}
                    {item.askedBy && <Tag>by {item.askedBy}</Tag>}
                    {item.createdAt && <Tag>{formatRelativeTime(item.createdAt)}</Tag>}
                  </div>
                  <ItemDetail
                    source={item.source}
                    onDone={() => finish(item)}
                    onChanged={refresh}
                  />
                </article>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
