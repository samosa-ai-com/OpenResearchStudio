import { useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { TextButton } from "@/components/ui/listParts";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import { cn } from "@/lib/utils";
import type { ImportFormat } from "./types";
import { FORMAT_LABELS } from "./utils";

/** Takes settings as pasted text or as a file. The file is read here in the browser. */
export function PasteConfig({
  busy,
  error,
  onRead,
}: {
  busy: boolean;
  error: string | null;
  onRead: (content: string, format: ImportFormat) => void;
}) {
  const [content, setContent] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [format, setFormat] = useState<ImportFormat>("auto");
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const takeFile = async (file: File | undefined) => {
    if (!file) return;
    setFileError(null);
    try {
      setContent(await file.text());
      setFileName(file.name);
    } catch {
      setFileError(`Could not read ${file.name}.`);
    }
  };
  const problem = fileError ?? error;

  return (
    <section aria-labelledby="paste-title" className="space-y-3">
      <h2 id="paste-title" className="text-base font-semibold">
        From a file
      </h2>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (content.trim()) onRead(content, format);
        }}
      >
        <textarea
          aria-label="Settings to import"
          data-testid="importer-drop-zone"
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            setFileName(null);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            const file = e.dataTransfer?.files?.[0];
            setOver(false);
            // Dragged text goes in the usual way.
            if (!file) return;
            e.preventDefault();
            void takeFile(file);
          }}
          rows={5}
          spellCheck={false}
          placeholder="Paste the settings, or drop a .json or .toml file here"
          className={cn(
            "w-full resize-y rounded-md border border-input bg-background p-3 font-mono text-xs text-foreground placeholder:font-sans placeholder:text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            over && "border-primary ring-2 ring-primary"
          )}
        />
        {problem && (
          <p role="alert" className="text-sm text-danger">
            {problem}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={busy || !content.trim()}>
            {busy ? "Reading..." : "Choose servers"}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,.toml,.txt,application/json,text/plain"
            className="hidden"
            aria-label="Settings file"
            onChange={(e) => {
              void takeFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <Button type="button" variant="outline" onClick={() => fileRef.current?.click()}>
            <FileUp className="h-4 w-4" aria-hidden="true" />
            Open a file
          </Button>
          {fileName && <span className="break-all text-sm text-muted-foreground">{fileName}</span>}
          {content && (
            <TextButton
              disabled={busy}
              onClick={() => {
                setContent("");
                setFileName(null);
                setFileError(null);
              }}
            >
              Clear
            </TextButton>
          )}
        </div>
        <Fold title="More choices" hint="format">
          <Field label="Format">
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as ImportFormat)}
              className={cn(selectClass, "max-w-xs")}
            >
              {Object.entries(FORMAT_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        </Fold>
      </form>
    </section>
  );
}
