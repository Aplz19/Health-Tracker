"use client";

import { useRef, useState } from "react";
import { format } from "date-fns";
import { Pill, ArrowRight, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SUPPLEMENT_DEFINITIONS } from "@/lib/supplements/config";
import { useTrackedItems } from "@/hooks/use-tracked-items";

interface SupplementsStepProps {
  onNext: () => void;
  onSkip: () => void;
}

export function SupplementsStep({ onNext, onSkip }: SupplementsStepProps) {
  const { supplements, isLoading, available, saveSupplementChoices, refetch } =
    useTrackedItems(format(new Date(), "yyyy-MM-dd"));
  const [changes, setChanges] = useState(new Map<string, boolean>());
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const saving = useRef(false);

  const options = SUPPLEMENT_DEFINITIONS.map((definition) => {
    const tracked = supplements.find(({ legacy_key }) => legacy_key === definition.key);
    const conflict = !tracked && supplements.some(({ name }) => name === definition.label);
    return {
      definition,
      conflict,
      selected: changes.get(definition.key) ?? tracked?.is_enabled ?? false,
      trackedEnabled: tracked?.is_enabled ?? false,
    };
  });
  const selectedCount = options.filter(({ selected }) => selected).length;

  const handleContinue = async () => {
    if (saving.current || isLoading || !available) return;
    saving.current = true;
    setIsSaving(true);
    setSaveError(null);
    try {
      await saveSupplementChoices(changes);
      onNext();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save supplements. Try again.");
      await refetch();
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="text-center space-y-2">
        <div className="mx-auto w-16 h-16 bg-purple-500/10 rounded-full flex items-center justify-center mb-4">
          <Pill className="w-8 h-8 text-purple-500" />
        </div>
        <h1 className="text-2xl font-bold">What supplements do you take?</h1>
        <p className="text-muted-foreground">
          Select the supplements you want to track daily.
        </p>
      </div>

      {/* Supplement grid */}
      <div className="grid grid-cols-2 gap-3">
        {options.map(({ definition: supplement, conflict, selected, trackedEnabled }) => {
          const Icon = supplement.icon;

          return (
            <button
              key={supplement.key}
              type="button"
              aria-pressed={selected}
              disabled={isLoading || !available || isSaving || conflict}
              onClick={() => setChanges((previous) => {
                const next = new Map(previous);
                const enabled = !selected;
                if (enabled === trackedEnabled) next.delete(supplement.key);
                else next.set(supplement.key, enabled);
                return next;
              })}
              className={`
                relative flex items-center gap-3 p-4 rounded-lg border-2 transition-all text-left
                ${selected
                  ? "border-primary bg-primary/5"
                  : "border-muted hover:border-muted-foreground/30 hover:bg-muted/50"
                }
              `}
            >
              {selected && (
                <div className="absolute top-2 right-2">
                  <Check className="w-4 h-4 text-primary" />
                </div>
              )}
              <Icon className={`w-5 h-5 ${supplement.color} shrink-0`} />
              <span className="text-left">
                <span className="block text-sm font-medium">{supplement.label}</span>
                {conflict && <span className="block text-xs text-muted-foreground">Managed in Settings</span>}
              </span>
            </button>
          );
        })}
      </div>

      {/* Selection summary */}
      <p className="text-center text-sm text-muted-foreground">
        {isLoading ? "Loading supplements…" : selectedCount === 0
          ? "No supplements selected"
          : `${selectedCount} supplement${selectedCount > 1 ? "s" : ""} selected`
        }
      </p>
      {saveError && <p role="alert" className="text-center text-sm text-destructive">{saveError}</p>}
      {!isLoading && !available && (
        <div role="alert" className="text-center text-sm text-destructive">
          Could not load supplement tracking.{" "}
          <button type="button" className="underline" onClick={() => refetch()}>Retry</button>
        </div>
      )}

      {/* Actions */}
      <div className="flex justify-between items-center pt-4">
        <Button variant="ghost" onClick={onSkip} disabled={isSaving}>
          Skip for now
        </Button>
        <Button size="lg" onClick={handleContinue} className="gap-2" disabled={isLoading || !available || isSaving}>
          {isSaving ? "Saving…" : "Continue"}
          <ArrowRight className="w-4 h-4" />
        </Button>
      </div>
    </div>
  );
}
