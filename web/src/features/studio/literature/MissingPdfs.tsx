import { useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check, CircleSlash, Trash2 } from "lucide-react";
import { ActionsMenu, type MenuAction } from "@/components/ui/ActionsMenu";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Fold } from "@/components/ui/Fold";
import { LoadError } from "@/components/ui/listParts";
import { factLinkClass, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { safeExternalHref } from "@/lib/urls";
import { plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { focusPage } from "../pipeline/focusPage";
import { studioApi } from "../studioApi";
import { useAddPdfs, useLiteratureRefresh, usePaywallQueue } from "./helpers";
import type { PaywallRow } from "./types";

function MissingRow({
  slug,
  item,
  onFocusGone,
}: {
  slug: string;
  item: PaywallRow;
  onFocusGone: () => void;
}) {
  const rowRef = useRef<HTMLLIElement | null>(null);
  const refresh = useLiteratureRefresh(slug);
  const { addFiles } = useAddPdfs(slug);

  const leaveIfGone = () => {
    const row = rowRef.current;
    if (row && row.isConnected) return;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) onFocusGone();
  };

  const statusM = useMutation({
    mutationFn: (status: "resolved" | "skipped") =>
      studioApi.patch(`/projects/${slug}/paywall-queue/${item.id}`, { status }),
    onSuccess: async () => {
      await refresh();
      leaveIfGone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const deleteM = useMutation({
    mutationFn: () => studioApi.del(`/projects/${slug}/paywall-queue/${item.id}`),
    onSuccess: async () => {
      await refresh();
      leaveIfGone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const addPdf = async (file: File) => {
    const result = await addFiles([file], item.id);
    if (result.matched > 0) leaveIfGone();
  };

  const actions: MenuAction[] = [
    {
      label: "I already have it",
      Icon: Check,
      onSelect: () => statusM.mutate("resolved"),
    },
    {
      label: "I do not need it",
      Icon: CircleSlash,
      onSelect: () => statusM.mutate("skipped"),
    },
    {
      label: "Remove from the list",
      Icon: Trash2,
      danger: true,
      onSelect: () => deleteM.mutate(),
    },
  ];

  const href = safeExternalHref(
    item.publisher_url || (item.doi ? `https://doi.org/${item.doi}` : "")
  );

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3" ref={rowRef}>
      <div className="flex min-w-0 flex-1 basis-60 flex-wrap items-center gap-x-2 gap-y-1">
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(factLinkClass, "break-words text-sm font-medium text-foreground")}
          >
            {item.title}
          </a>
        ) : (
          <span className="break-words text-sm font-medium text-foreground">{item.title}</span>
        )}
        {item.status === "opened" && <Tag>Page opened</Tag>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label
          className={cn(
            buttonVariants({ variant: "outline", size: "sm" }),
            "cursor-pointer focus-within:ring-2 focus-within:ring-ring"
          )}
        >
          Add PDF
          <input
            type="file"
            accept=".pdf"
            className="sr-only"
            aria-label={`Add the PDF of ${item.title}`}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void addPdf(file);
            }}
          />
        </label>
        <ActionsMenu label={`Actions for ${item.title}`} actions={actions} />
      </div>
    </li>
  );
}

function DoneRow({
  slug,
  item,
  onFocusGone,
}: {
  slug: string;
  item: PaywallRow;
  onFocusGone: () => void;
}) {
  const rowRef = useRef<HTMLLIElement | null>(null);
  const refresh = useLiteratureRefresh(slug);

  const leaveIfGone = () => {
    const row = rowRef.current;
    if (row && row.isConnected) return;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) onFocusGone();
  };

  const deleteM = useMutation({
    mutationFn: () => studioApi.del(`/projects/${slug}/paywall-queue/${item.id}`),
    onSuccess: async () => {
      await refresh();
      leaveIfGone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const actions: MenuAction[] = [
    {
      label: "Remove from the list",
      Icon: Trash2,
      danger: true,
      onSelect: () => deleteM.mutate(),
    },
  ];

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3" ref={rowRef}>
      <div className="flex min-w-0 flex-1 basis-60 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="break-words text-sm font-medium text-foreground">{item.title}</span>
        <Tag>{item.status === "resolved" ? "Added" : "Not needed"}</Tag>
      </div>
      <ActionsMenu label={`Actions for ${item.title}`} actions={actions} />
    </li>
  );
}

export function MissingPdfs({ slug }: { slug: string }) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const refresh = useLiteratureRefresh(slug);
  const paywallQ = usePaywallQueue(slug);

  const openBatchM = useMutation({
    mutationFn: () =>
      studioApi.post<{ batch: PaywallRow[] }>(
        `/projects/${slug}/paywall-queue/next-batch?batch_size=10`
      ),
    onSuccess: async (data) => {
      const batch = data.batch ?? [];
      let attempted = 0;
      let opened = 0;
      for (const entry of batch) {
        const href = safeExternalHref(
          entry.publisher_url || (entry.doi ? `https://doi.org/${entry.doi}` : "")
        );
        if (!href) continue;
        attempted += 1;
        const win = window.open(href, "_blank");
        if (win) {
          win.opener = null;
          opened += 1;
        }
      }
      if (attempted > 0 && opened === 0) {
        pushToast("Your browser blocked the pages. Allow pop-ups for this address.", "destructive");
      } else if (opened < attempted) {
        pushToast(
          `Your browser opened only ${opened} of ${attempted} pages. Allow pop-ups for this address.`,
          "destructive"
        );
      }
      await refresh();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  if (paywallQ.isError && !paywallQ.data) {
    return (
      <LoadError
        what="the missing PDFs"
        error={paywallQ.error}
        onRetry={() => void paywallQ.refetch()}
      />
    );
  }
  const items = paywallQ.data?.items ?? [];
  if (items.length === 0) return null;

  const openItems = items.filter((item) => item.status === "queued" || item.status === "opened");
  const doneItems = items.filter((item) => item.status === "resolved" || item.status === "skipped");
  const queuedCount = items.filter((item) => item.status === "queued").length;

  const focusGone = () => {
    if (sectionRef.current) sectionRef.current.focus();
    else focusPage();
  };

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby="missing-pdfs-title"
      className="space-y-3 focus:outline-none"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60 space-y-1">
          <h2 id="missing-pdfs-title" className="text-base font-semibold">
            Missing PDFs
          </h2>
          <p className="text-sm text-muted-foreground">
            Download them with your own access, then add them here.
          </p>
        </div>
        {queuedCount > 0 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={openBatchM.isPending}
            onClick={() => openBatchM.mutate()}
          >
            Open {plural(Math.min(queuedCount, 10), "publisher page")}
          </Button>
        )}
      </div>

      {openItems.length === 0 ? (
        <p className="text-sm text-muted-foreground">None missing.</p>
      ) : (
        <ul aria-label="Missing PDFs" className="divide-y divide-border border-y border-border">
          {openItems.map((item) => (
            <MissingRow key={item.id} slug={slug} item={item} onFocusGone={focusGone} />
          ))}
        </ul>
      )}

      {doneItems.length > 0 && (
        <Fold title="Done" hint={String(doneItems.length)} className="pt-2">
          <ul aria-label="Done" className="divide-y divide-border border-y border-border">
            {doneItems.map((item) => (
              <DoneRow key={item.id} slug={slug} item={item} onFocusGone={focusGone} />
            ))}
          </ul>
        </Fold>
      )}
    </section>
  );
}
