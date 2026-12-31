import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { TextButton } from "@/components/ui/listParts";
import { pushToast } from "@/components/ui/toast";
import { PRIVACY_TIER_LABELS, plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { LocalFsBrowserModal } from "../LocalFsBrowserModal";
import { studioApi } from "../studioApi";
import { Field, selectClass } from "../pipeline/Field";
import type { HumanRequestDTO } from "./types";

/** Files, or a local path, as the answer to a request. */
export function UploadAnswer({
  req,
  said,
  onDone,
}: {
  req: HumanRequestDTO;
  /** Text already typed beside the files. It goes with them instead of a separate note. */
  said?: string;
  onDone: () => void;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [tier, setTier] = useState<"public" | "deidentified" | "restricted-phi">(
    req.privacy_tier === "deidentified" || req.privacy_tier === "restricted-phi"
      ? req.privacy_tier
      : "public"
  );
  const [typedNote, setNote] = useState("");
  const note = said ?? typedNote;
  const [dropActive, setDropActive] = useState(false);
  const [pendingUploadCount, setPendingUploadCount] = useState(0);

  // Local filesystem browse state for dataset_download
  const [fsOpen, setFsOpen] = useState(false);
  const [pickedLocal, setPickedLocal] = useState<{
    path: string;
    name: string;
    is_dir: boolean;
  } | null>(null);
  const [localMode, setLocalMode] = useState<"link" | "copy">("link");

  const uploadM = useMutation({
    mutationFn: async (files: File[]) => {
      const fd = new FormData();
      for (const file of files) {
        fd.append("files", file);
      }
      fd.append("privacy_tier", tier);
      fd.append("destination_dir", req.destination_hint || "");
      fd.append("note", note.trim());
      return studioApi.post(`/human-requests/${req.id}/fulfill-upload`, fd);
    },
    onSuccess: (_data, files) => {
      pushToast(`Sent ${plural(files.length, "file")}`);
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
    onSettled: () => setPendingUploadCount(0),
  });

  const localM = useMutation({
    mutationFn: () => {
      if (!pickedLocal) throw new Error("Select a local file or folder first");
      return studioApi.post(`/human-requests/${req.id}/fulfill-local`, {
        local_path: pickedLocal.path,
        mode: localMode,
        privacy_tier: tier,
        name: pickedLocal.name,
        note: note.trim(),
      });
    },
    onSuccess: () => {
      pushToast("Your agents can use it now");
      setPickedLocal(null);
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const sendFiles = (files: File[]) => {
    if (uploadM.isPending) return;
    setPendingUploadCount(files.length);
    uploadM.mutate(files);
  };

  const showTier = req.kind === "dataset_download" || req.kind === "file_upload";
  const isPdf = req.kind === "paper_or_pdf";

  return (
    <div className="space-y-4 text-sm">
      {showTier && (
        <Field label="Kind of data" className="max-w-xs">
          <select
            value={tier}
            onChange={(e) =>
              setTier(e.target.value as "public" | "deidentified" | "restricted-phi")
            }
            className={selectClass}
          >
            {Object.entries(PRIVACY_TIER_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      )}

      {said === undefined && (
        <Fold title="Add a note for the agent">
          <Input
            aria-label="Note for the agent"
            value={typedNote}
            onChange={(e) => setNote(e.target.value)}
            className="max-w-md"
          />
        </Fold>
      )}

      <input
        ref={fileRef}
        data-testid="request-files"
        type="file"
        multiple
        accept={isPdf ? ".pdf,.xml,.txt" : undefined}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) sendFiles(files);
          e.target.value = "";
        }}
      />

      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!uploadM.isPending) setDropActive(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDropActive(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDropActive(false);
          if (uploadM.isPending) return;
          const files = Array.from(e.dataTransfer.files);
          if (files.length > 0) sendFiles(files);
        }}
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-dashed p-3 transition-colors",
          dropActive ? "border-primary bg-primary/8" : "border-border bg-background/60"
        )}
      >
        <p className="text-sm text-muted-foreground">
          {uploadM.isPending
            ? `Sending ${plural(pendingUploadCount, "file")}...`
            : isPdf
              ? "Drop PDFs here"
              : "Drop files here"}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={uploadM.isPending}
            onClick={() => fileRef.current?.click()}
          >
            {isPdf ? "Choose PDFs" : "Choose files"}
          </Button>
          {req.kind === "dataset_download" && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uploadM.isPending}
              onClick={() => setFsOpen(true)}
            >
              Already on this computer
            </Button>
          )}
        </div>
      </div>

      {pickedLocal && (
        <div className="space-y-2">
          <p className="break-all font-mono text-xs text-foreground">{pickedLocal.path}</p>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="How to use it"
              value={localMode}
              onChange={(e) => setLocalMode(e.target.value as "link" | "copy")}
              className={cn(selectClass, "w-auto")}
            >
              <option value="link">Use it where it is</option>
              <option value="copy">Copy it into the studio</option>
            </select>
            <Button
              type="button"
              size="sm"
              disabled={localM.isPending}
              onClick={() => localM.mutate()}
            >
              Use this
            </Button>
            <TextButton onClick={() => setPickedLocal(null)}>Choose something else</TextButton>
          </div>
        </div>
      )}

      <LocalFsBrowserModal
        open={fsOpen}
        onClose={() => setFsOpen(false)}
        title={`Choose a file for "${req.title}"`}
        onSelect={(entry) => {
          setPickedLocal(entry);
          setFsOpen(false);
        }}
      />
    </div>
  );
}
