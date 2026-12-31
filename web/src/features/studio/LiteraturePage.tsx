import { useState, type DragEvent } from "react";
import { useParams } from "react-router-dom";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { pushToast } from "@/components/ui/toast";
import { agentPrompts } from "./agentPrompts";
import { FindPapers } from "./literature/FindPapers";
import { isPdfFile, useAddPdfs } from "./literature/helpers";
import { MissingPdfs } from "./literature/MissingPdfs";
import { SavedPapers } from "./literature/SavedPapers";
import { YearChart } from "./literature/YearChart";

function LiteraturePageInner({ slug }: { slug: string }) {
  const [dragging, setDragging] = useState(false);
  const { addFiles } = useAddPdfs(slug);

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) return;
    const pdfs = files.filter(isPdfFile);
    if (pdfs.length > 0) void addFiles(pdfs);
    if (pdfs.length < files.length) {
      pushToast("Only PDF files can be added here", "destructive");
    }
  };

  return (
    <div
      className="max-w-5xl space-y-10"
      onDragOver={(event) => {
        event.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={handleDrop}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1
          data-focus="page"
          tabIndex={-1}
          className="text-2xl font-semibold tracking-tight focus:outline-none"
        >
          Literature
        </h1>
        <AgentPromptButton
          prompt={agentPrompts.searchLiterature(slug)}
          label="Ask your agent to search"
          testId="ask-agent-search-literature"
        />
      </div>

      <FindPapers slug={slug} />
      <MissingPdfs slug={slug} />
      <SavedPapers slug={slug} />
      <YearChart slug={slug} />

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/85 p-4 text-center text-base font-semibold text-foreground">
          Drop PDFs to add them
        </div>
      )}
    </div>
  );
}

export default function LiteraturePage() {
  const { slug } = useParams();
  return <LiteraturePageInner key={slug ?? ""} slug={slug ?? ""} />;
}
