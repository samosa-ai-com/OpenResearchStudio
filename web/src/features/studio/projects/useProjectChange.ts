import { useMutation, useQueryClient } from "@tanstack/react-query";
import { pushToast } from "@/components/ui/toast";

/** A change to the list of projects: reloads the list and what is waiting, and says what happened. */
export function useProjectChange<Input, Result>(
  change: (input: Input) => Promise<Result>,
  { message, onDone }: { message: (result: Result) => string; onDone: () => void }
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSuccess: (result) => {
      pushToast(message(result));
      onDone();
      for (const key of ["projects", "live-status", "human-requests"]) {
        void qc.invalidateQueries({ queryKey: ["studio", key] });
      }
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
}
