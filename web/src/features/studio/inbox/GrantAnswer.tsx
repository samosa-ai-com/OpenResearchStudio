import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { humanizeGate, joinWords } from "@/lib/labels";
import { studioApi } from "../studioApi";
import { projectPath } from "./items";
import type { HumanRequestDTO } from "./types";

/** The gates the server lets a person hand over. Gate 5 is never one of them. */
const DELEGABLE_GATES = [
  "gate_1_direction",
  "gate_2_data_prereg",
  "gate_3_analysis_lock",
  "gate_4_journal",
];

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

  const asked = [...new Set(req.expected_artifact.split(",").map((g) => g.trim()).filter(Boolean))];
  // The server refuses the whole request when one gate in it cannot be handed over.
  const canGrant = asked.length > 0 && asked.every((gate) => DELEGABLE_GATES.includes(gate));

  if (!canGrant) {
    return (
      <div className="space-y-3">
        <p>
          This request does not name gates that an agent may pass. Skip it, and ask your agent to
          send a new one.
        </p>
        {req.project_slug && (
          <Link
            to={projectPath(req.project_slug, "pipeline")}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Look at the gates
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p>
        An agent asks to pass {joinWords(asked.map((gate) => humanizeGate(gate, true)))} without
        waiting for you.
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
