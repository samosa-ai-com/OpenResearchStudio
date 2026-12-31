import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { humanizeGate } from "@/lib/labels";
import { studioApi } from "../studioApi";
import { projectPath } from "./items";
import type { HumanRequestDTO } from "./types";

/** Permission for an agent to pass some gates on its own. */
export function GrantAnswer({
  req,
  onDone,
}: {
  req: HumanRequestDTO;
  onDone: () => void;
}) {
  const [note, setNote] = useState("");

  const approveAutonomyM = useMutation({
    mutationFn: () =>
      studioApi.post(`/human-requests/${req.id}/approve-autonomy`, {
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      pushToast("Agents may now pass these gates. Your decision is signed.");
      onDone();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const gates = (req.expected_artifact || "gate_1_direction..gate_4_journal")
    .replace(/gate_\d_[a-z_]+/g, (key) => humanizeGate(key, true))
    .replace("..", " to ");

  return (
    <div className="space-y-3">
      <p>
        An agent asks to pass {gates} without waiting for you.
      </p>
      <p className="text-sm text-muted-foreground">
        Gate 5, patient data leaving the studio, retracted citations, a locked preregistration and
        tasks for people always need you.
      </p>
      <Fold title="Add a note">
        <Input
          aria-label="Note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="max-w-md"
        />
      </Fold>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={approveAutonomyM.isPending}
          onClick={() => approveAutonomyM.mutate()}
        >
          Let agents pass these gates
        </Button>
        {req.project_slug && (
          <Link
            to={projectPath(req.project_slug, "pipeline")}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Look at the gates first
          </Link>
        )}
      </div>
    </div>
  );
}
