import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { DEFAULT_ENABLED_FIELD_IDS, DomainPacksPicker } from "../DomainPacksPicker";
import { studioApi, type DomainPackInfo } from "../studioApi";

const textLink =
  "inline-flex items-center gap-1 rounded-sm text-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const SETUP_COMMAND = "ors setup-agent claude-code --verify";

function useSaveFields() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) =>
      studioApi.put("/preferences", {
        enabled_domain_packs: ids,
        fields_onboarding_completed: true,
      }),
    onSuccess: () => {
      pushToast("Saved your research fields");
      for (const key of ["domain-packs", "preferences", "skills", "journals"]) {
        void qc.invalidateQueries({ queryKey: ["studio", key] });
      }
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
}

/** First visit: which fields should the studio offer skills, journals and checklists for? */
export function ChooseFields({
  packs,
  enabledIds,
}: {
  packs: DomainPackInfo[];
  enabledIds: string[];
}) {
  const [picked, setPicked] = useState<string[] | null>(null);
  const saveM = useSaveFields();
  const selected = picked ?? enabledIds;
  return (
    <section
      aria-labelledby="choose-fields-title"
      data-testid="fields-onboarding-card"
      className="space-y-4 rounded-lg border border-border bg-card p-4 md:p-5"
    >
      <div className="space-y-1">
        <h2 id="choose-fields-title" className="text-base font-semibold">
          Welcome. Which fields do you work in?
        </h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          They decide which skills, journals and checklists you are offered. You can change them at
          any time in{" "}
          <Link to="/settings?tab=defaults" className={textLink}>
            Settings
          </Link>
          , or go through everything in the{" "}
          <Link to="/setup" className={textLink}>
            setup wizard
          </Link>
          .
        </p>
      </div>
      <DomainPacksPicker
        packs={packs}
        selected={selected}
        onChange={setPicked}
        disabled={saveM.isPending}
      />
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <Button
          disabled={saveM.isPending}
          onClick={() => saveM.mutate(selected)}
          data-testid="save-onboarding-fields-btn"
        >
          {saveM.isPending ? "Saving..." : "Save fields"}
        </Button>
        <Button
          variant="ghost"
          disabled={saveM.isPending}
          onClick={() => saveM.mutate([...DEFAULT_ENABLED_FIELD_IDS])}
          data-testid="keep-default-fields-btn"
        >
          Use the usual three (Biomedical, Mathematics, CS &amp; AI/ML)
        </Button>
      </div>
    </section>
  );
}

/** The same question, in one line, for someone who already has projects. */
export function ChooseFieldsReminder({ onDismiss }: { onDismiss: () => void }) {
  const saveM = useSaveFields();
  return (
    <div
      data-testid="fields-onboarding-card"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 border-l-2 border-primary pl-3 text-sm"
    >
      <span className="text-foreground">You have not chosen your research fields yet.</span>
      <Link to="/setup" className={textLink}>
        Choose fields
      </Link>
      <Button
        variant="ghost"
        size="sm"
        disabled={saveM.isPending}
        onClick={() => saveM.mutate([...DEFAULT_ENABLED_FIELD_IDS])}
        data-testid="keep-default-fields-btn"
      >
        Use the usual three
      </Button>
      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Dismiss" onClick={onDismiss}>
        <X className="h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}

/** Two things worth doing before the first project. */
export function GetStarted({ onDismiss }: { onDismiss: () => void }) {
  return (
    <section
      aria-labelledby="get-started-title"
      data-testid="get-started-strip"
      className="space-y-4 rounded-lg border border-border bg-card p-4 md:p-5"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 id="get-started-title" className="text-base font-semibold">
          Before your first project
        </h2>
        <Button
          variant="ghost"
          size="icon"
          className="-mr-1 -mt-1 h-8 w-8"
          aria-label="Dismiss get started guide"
          onClick={onDismiss}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <ol className="grid gap-x-10 gap-y-5 text-sm md:grid-cols-2">
        <li className="space-y-1">
          <h3 className="font-medium text-foreground">1. Check your fields and tools</h3>
          <p className="text-muted-foreground">
            Pick your fields and see which optional PDF, Word and LaTeX tools are installed.
          </p>
          <Link to="/setup" className={textLink}>
            Open setup wizard
          </Link>
        </li>
        <li className="space-y-1">
          <h3 className="font-medium text-foreground">2. Connect your agent</h3>
          <p className="text-muted-foreground">
            Run <code className="font-mono text-xs text-foreground">{SETUP_COMMAND}</code>
          </p>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
            <button
              type="button"
              onClick={() => copyToClipboard(SETUP_COMMAND, { label: "setup-agent command" })}
              className={textLink}
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              Copy command
            </button>
            <Link to="/snippets" className={textLink}>
              Other agents
            </Link>
          </div>
        </li>
      </ol>
    </section>
  );
}
