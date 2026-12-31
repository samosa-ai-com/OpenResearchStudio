import { Button } from "@/components/ui/button";

export function StepActions({
  onBack,
  nextLabel,
  onNext,
  nextDisabled = false,
  backDisabled = false,
}: {
  onBack?: () => void;
  nextLabel: string;
  onNext: () => void;
  nextDisabled?: boolean;
  backDisabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      {onBack ? (
        <Button
          type="button"
          variant="outline"
          onClick={onBack}
          disabled={backDisabled}
        >
          Back
        </Button>
      ) : (
        <span />
      )}
      <Button type="button" onClick={onNext} disabled={nextDisabled}>
        {nextLabel}
      </Button>
    </div>
  );
}
