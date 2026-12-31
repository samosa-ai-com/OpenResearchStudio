import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { plural } from "@/lib/labels";
import { studioApi } from "../studioApi";
import { resumeMessage } from "./labels";
import type { AiTwinInfo } from "./types";

function AiSummary({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const twinQ = useQuery({
    queryKey: ["studio", "ai-twin", slug],
    queryFn: () => studioApi.get<AiTwinInfo>(`/projects/${slug}/ai-twin`),
  });

  const rebuildM = useMutation({
    mutationFn: () => studioApi.post(`/projects/${slug}/ai-twin/rebuild`, {}),
    onSuccess: () => {
      pushToast("Summary renewed");
      void qc.invalidateQueries({ queryKey: ["studio", "ai-twin", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  if (twinQ.isPending) {
    return <Skeleton className="h-16 w-full" />;
  }
  if (twinQ.isError) {
    return (
      <LoadError
        what="the summary"
        error={twinQ.error}
        onRetry={() => void twinQ.refetch()}
      />
    );
  }

  const data = twinQ.data;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            void copyToClipboard(resumeMessage(slug), { label: "the message" });
          }}
        >
          Copy a message to go on in another tool
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={rebuildM.isPending}
          onClick={() => rebuildM.mutate()}
        >
          Renew the summary
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Tag>About {plural(data.manifest_tokens_est, "token")}</Tag>
        <Tag>{plural(data.claims_count, "claim")}</Tag>
        <Tag>{plural(data.repro_recipe.step_count, "step")} to repeat the analysis</Tag>
        <Tag className="break-all">Signing key {data.signing_key_fingerprint}...</Tag>
      </div>
    </div>
  );
}

export function ForAiTools({ slug }: { slug: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Fold
      title="For AI tools"
      hint="a summary your agents read first"
      open={open}
      onToggle={setOpen}
    >
      {open && <AiSummary slug={slug} />}
    </Fold>
  );
}
