import { useEffect, useState } from "react";
import { BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import {
  DEFAULT_ENABLED_FIELD_IDS,
  DomainPacksPicker,
} from "@/features/studio/DomainPacksPicker";
import { studioApi, type DomainPackInfo } from "@/features/studio/studioApi";

interface Step1ResearchFieldsProps {
  onNext: () => void;
}

export function Step1ResearchFields({ onNext }: Step1ResearchFieldsProps) {
  const [packs, setPacks] = useState<DomainPackInfo[]>([]);
  const [selected, setSelected] = useState<string[]>([...DEFAULT_ENABLED_FIELD_IDS]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await studioApi.get<{
          domain_packs: DomainPackInfo[];
          enabled_domain_packs?: string[];
        }>("/domain-packs");
        if (!active) return;
        setPacks(res.domain_packs ?? []);
        if (Array.isArray(res.enabled_domain_packs) && res.enabled_domain_packs.length > 0) {
          setSelected(res.enabled_domain_packs);
        }
      } catch {
        // Non-fatal: keep defaults and let the user continue.
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleSaveAndContinue = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await studioApi.put("/preferences", {
        enabled_domain_packs: selected,
        fields_onboarding_completed: true,
      });
      pushToast("Saved active research fields");
      onNext();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not save research fields. Please try again.";
      setSaveError(msg);
      pushToast(msg, "destructive");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader className="border-b border-border/60">
        <div className="flex items-center gap-2">
          <BookOpen className="h-5 w-5 text-primary" aria-hidden="true" />
          <CardTitle className="text-lg">
            Step 1 — Choose Your Active Research Fields
          </CardTitle>
        </div>
        <CardDescription>
          Select the scientific fields you want activated for skill recommendations,
          auto-detection, and journal starter packs. General Research is always enabled,
          and you can toggle any of the 12 fields anytime in Settings → Studio Defaults.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 pt-5">
        {loading ? (
          <div className="space-y-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : (
          <DomainPacksPicker
            packs={packs}
            selected={selected}
            onChange={setSelected}
            disabled={saving}
          />
        )}

        {saveError && (
          <p role="alert" className="text-xs font-medium text-danger">
            {saveError}
          </p>
        )}
        <div className="flex items-center justify-end border-t border-border/60 pt-4">
          <Button
            type="button"
            onClick={() => void handleSaveAndContinue()}
            disabled={saving}
            data-testid="step1-save-fields-btn"
          >
            {saving ? "Saving…" : "Save & Continue: Connect Agent"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
