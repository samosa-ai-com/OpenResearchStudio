import { useMutation } from "@tanstack/react-query";
import { TextButton } from "@/components/ui/listParts";
import { pushToast } from "@/components/ui/toast";
import { studioApi } from "../studioApi";
import { focusPage } from "./focusPage";

/** A hidden warning about the files being ahead of the project, with a way back. */
export function PhaseDriftBar({
  projectId,
  onChanged,
}: {
  projectId: string;
  onChanged: () => void;
}) {
  const restoreM = useMutation({
    mutationFn: () =>
      studioApi.del(`/alerts/acknowledge/phase_drift/${encodeURIComponent(projectId)}`),
    onSuccess: () => {
      pushToast("Warning shown again");
      focusPage();
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <div
      data-testid="phase-drift-acknowledged-bar"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground"
    >
      <span>The files are further along than the project.</span>
      <TextButton disabled={restoreM.isPending} onClick={() => restoreM.mutate()}>
        Show the warning again
      </TextButton>
    </div>
  );
}
