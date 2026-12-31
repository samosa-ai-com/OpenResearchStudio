import { useState, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DEFAULT_ENABLED_FIELD_IDS,
  DomainPacksPicker,
} from "@/features/studio/DomainPacksPicker";
import { studioApi, type DomainPackInfo } from "@/features/studio/studioApi";
import { StepActions } from "./StepActions";

export function FieldsStep({
  titleRef,
  onNext,
}: {
  titleRef: RefObject<HTMLHeadingElement | null>;
  onNext: () => void;
}) {
  const queryClient = useQueryClient();
  const [selection, setSelection] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const packsQuery = useQuery({
    queryKey: ["studio", "domain-packs"],
    queryFn: () =>
      studioApi.get<{
        domain_packs: DomainPackInfo[];
        enabled_domain_packs?: string[];
      }>("/domain-packs"),
    retry: false,
  });

  const data = packsQuery.data;
  const selected =
    selection ??
    data?.enabled_domain_packs ??
    [...DEFAULT_ENABLED_FIELD_IDS];

  const handleContinue = async () => {
    if (packsQuery.isError) {
      onNext();
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await studioApi.put("/preferences", {
        enabled_domain_packs: selected,
        fields_onboarding_completed: true,
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Could not save the research fields.");
      setSaving(false);
      return;
    }
    for (const key of ["domain-packs", "preferences", "skills", "journals"]) {
      void queryClient.invalidateQueries({ queryKey: ["studio", key] });
    }
    setSaving(false);
    onNext();
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2
          ref={titleRef}
          tabIndex={-1}
          className="text-lg font-semibold focus:outline-none"
        >
          What do you work on?
        </h2>
        <p className="text-sm text-muted-foreground">
          It decides which skills, journals and checklists you see. You can change it later in
          Settings.
        </p>
      </div>

      {packsQuery.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : packsQuery.isError ? (
        <LoadError
          what="the research fields"
          error={packsQuery.error}
          onRetry={() => void packsQuery.refetch()}
        />
      ) : (
        <DomainPacksPicker
          packs={data?.domain_packs ?? []}
          selected={selected}
          onChange={setSelection}
          disabled={saving}
        />
      )}

      {saveError && (
        <p role="alert" className="text-sm text-danger">
          {saveError}
        </p>
      )}

      <StepActions
        nextLabel="Continue"
        onNext={() => void handleContinue()}
        nextDisabled={packsQuery.isLoading || saving}
      />
    </div>
  );
}
