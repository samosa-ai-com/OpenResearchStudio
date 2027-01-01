import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { ClipboardPaste, Copy, FolderOpen, RefreshCw } from "lucide-react";
import { ActionsMenu, type MenuAction } from "@/components/ui/ActionsMenu";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Field, selectClass } from "../pipeline/Field";
import { LoadError, SearchBox, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { focusPage } from "../pipeline/focusPage";
import { studioApi } from "../studioApi";
import {
  useAddPdfs,
  useAllPapers,
  useLiteratureRefresh,
  useProjectRoot,
  useSearchPapers,
} from "./helpers";
import { SavedPaper } from "./SavedPaper";

export function SavedPapers({ slug }: { slug: string }) {
  const navigate = useNavigate();
  const refresh = useLiteratureRefresh(slug);
  const sectionRef = useRef<HTMLElement | null>(null);
  const moreWrapRef = useRef<HTMLDivElement | null>(null);

  const [search, setSearch] = useState("");
  const [purpose, setPurpose] = useState("");
  const [limit, setLimit] = useState(10);
  const [showImport, setShowImport] = useState(false);
  const [bibText, setBibText] = useState("");

  const allQ = useAllPapers(slug);
  const searchQ = useSearchPapers(slug, search);
  const projectQ = useProjectRoot(slug);
  const { addFiles, isUploading } = useAddPdfs(slug);

  const allPapers = allQ.data?.papers;
  const total = allPapers?.length ?? 0;
  const usingSearch = search.trim() !== "";

  const counts = useMemo(() => {
    const out: Record<string, number> = {
      "core-cited": 0,
      "protocol-advisory": 0,
      background: 0,
      excluded: 0,
    };
    for (const paper of allPapers ?? []) {
      if (paper.purpose in out) out[paper.purpose] += 1;
    }
    return out;
  }, [allPapers]);

  const filtered = useMemo(
    () =>
      (usingSearch ? (searchQ.data?.papers ?? []) : (allPapers ?? [])).filter(
        (paper) => !purpose || paper.purpose === purpose
      ),
    [usingSearch, searchQ.data?.papers, allPapers, purpose]
  );

  const syncM = useMutation({
    mutationFn: () =>
      studioApi.post<{ entry_count: number }>(`/projects/${slug}/papers/sync-bib`, {}),
    onSuccess: async (data) => {
      pushToast(`references.bib has ${plural(data.entry_count, "paper")} now`);
      await refresh();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const focusMore = () => {
    const button = moreWrapRef.current?.querySelector<HTMLButtonElement>(
      'button[aria-label="More for papers"]'
    );
    if (button) button.focus();
    else sectionRef.current?.focus();
  };

  const focusSection = () => {
    if (sectionRef.current) sectionRef.current.focus();
    else focusPage();
  };

  const closeImport = () => {
    setShowImport(false);
    setBibText("");
    focusMore();
  };

  const importM = useMutation({
    mutationFn: () =>
      studioApi.post<{ imported_count: number }>(`/projects/${slug}/papers/import-bib`, {
        raw_text: bibText,
        purpose: "background",
      }),
    onSuccess: (data) => {
      pushToast(`Added ${plural(data.imported_count, "paper")}`);
      setShowImport(false);
      setBibText("");
      focusMore();
      void refresh();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const rootPath = projectQ.data?.project?.root_path ?? "";
  const pdfsPath = rootPath ? `${rootPath.replace(/\/+$/, "")}/literature/pdfs` : "";

  const moreActions: MenuAction[] = [
    {
      label: "Paste a reference list",
      Icon: ClipboardPaste,
      onSelect: () => setShowImport(true),
    },
    {
      label: "Update references.bib",
      Icon: RefreshCw,
      onSelect: () => syncM.mutate(),
    },
    {
      label: "Open the papers folder",
      Icon: FolderOpen,
      onSelect: () => navigate(`/projects/${slug}/files?dir=literature/pdfs`),
    },
    ...(pdfsPath
      ? [
          {
            label: "Copy the folder's path",
            Icon: Copy,
            onSelect: () => {
              void copyToClipboard(pdfsPath, { label: "papers folder path" });
            },
          },
        ]
      : []),
  ];

  const activeError = allQ.isError
    ? allQ.error
    : usingSearch && searchQ.isError
      ? searchQ.error
      : null;
  const loading =
    allQ.isPending || (usingSearch && searchQ.isPending && !searchQ.data);

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby="saved-papers-title"
      className="space-y-3 focus:outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="saved-papers-title" className="text-base font-semibold">
          Saved papers
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <label
            className={cn(
              buttonVariants({ variant: "outline", size: "sm" }),
              isUploading ? "pointer-events-none opacity-60" : "cursor-pointer",
              "focus-within:ring-2 focus-within:ring-ring"
            )}
          >
            {isUploading ? "Adding..." : "Add PDFs"}
            <input
              type="file"
              accept=".pdf"
              multiple
              disabled={isUploading}
              className="sr-only"
              aria-label="Add PDFs"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (files.length > 0 && !isUploading) void addFiles(files);
              }}
            />
          </label>
          <div ref={moreWrapRef}>
            <ActionsMenu label="More for papers" actions={moreActions} />
          </div>
        </div>
      </div>

      {showImport && (
        <form
          aria-label="Paste a reference list"
          className="space-y-3 pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (bibText.trim() && !importM.isPending) importM.mutate();
          }}
        >
          <Field label="BibTeX or RIS">
            <textarea
              rows={6}
              autoFocus
              value={bibText}
              onChange={(e) => setBibText(e.target.value)}
              className="block w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={!bibText.trim() || importM.isPending}
            >
              {importM.isPending ? "Adding..." : "Add papers"}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={closeImport}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {(total > 6 || search !== "" || purpose !== "") && (
        <div className="flex flex-wrap items-center gap-2 pb-1">
          <SearchBox
            value={search}
            onChange={(value) => {
              setSearch(value);
              setLimit(10);
            }}
            label="Search titles and PDFs"
          />
          <select
            aria-label="Purpose"
            value={purpose}
            onChange={(e) => {
              setPurpose(e.target.value);
              setLimit(10);
            }}
            className={cn(selectClass, "h-9 w-auto max-w-full")}
          >
            <option value="">All papers</option>
            <option value="core-cited">Key papers ({counts["core-cited"]})</option>
            <option value="protocol-advisory">
              Methods papers ({counts["protocol-advisory"]})
            </option>
            <option value="background">Background ({counts.background})</option>
            <option value="excluded">Left out ({counts.excluded})</option>
          </select>
        </div>
      )}

      {activeError ? (
        <LoadError
          what="the papers"
          error={activeError}
          onRetry={() => {
            if (allQ.isError) void allQ.refetch();
            else void searchQ.refetch();
          }}
        />
      ) : loading ? (
        <div className="space-y-2" aria-busy="true">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      ) : !usingSearch && total === 0 ? (
        <p className="text-sm text-muted-foreground">No papers saved yet.</p>
      ) : filtered.length === 0 ? (
        <p className="text-sm text-muted-foreground">No papers match.</p>
      ) : (
        <>
          <ul
            tabIndex={-1}
            aria-label="Saved papers"
            className="divide-y divide-border border-y border-border focus:outline-none"
          >
            {filtered.slice(0, limit).map((paper) => (
              <SavedPaper
                key={paper.id}
                slug={slug}
                paper={paper}
                onFocusGone={focusSection}
              />
            ))}
          </ul>
          {filtered.length > limit && (
            <div className="pt-1">
              <TextButton onClick={() => setLimit(filtered.length)}>
                Show {filtered.length - limit} more
              </TextButton>
            </div>
          )}
        </>
      )}
    </section>
  );
}
