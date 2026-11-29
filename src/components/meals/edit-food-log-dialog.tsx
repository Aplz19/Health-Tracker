"use client";

import { getUnitDisplayName, getUnitShortLabel, parseAllServingSizes } from "@/lib/food/serving";

import { useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import type { Food } from "@/lib/supabase/types";

type UnitType = "serving" | "custom";

interface EditFoodLogDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  food: Food;
  currentServings: number;
  onSave: (servings: number) => Promise<void>;
}

export function EditFoodLogDialog({
  open,
  onOpenChange,
  food,
  currentServings,
  onSave,
}: EditFoodLogDialogProps) {
  const saving = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unit, setUnit] = useState<UnitType>("serving");
  const [amount, setAmount] = useState<number>(currentServings);
  const [selectedUnitIndex, setSelectedUnitIndex] = useState<number>(0);

  // Parse all available units from serving size
  const parsedServings = parseAllServingSizes(food.serving_size, food.serving_size_grams);
  const currentUnitIndex = Math.min(selectedUnitIndex, Math.max(0, parsedServings.length - 1));
  const parsedServing = parsedServings[currentUnitIndex] || null;
  const customUnitLabel = parsedServing ? getUnitShortLabel(parsedServing.unit) : "";

  const getAmountInUnit = (unitIndex: number) => currentServings * parsedServings[unitIndex].amount;

  const multiplier = unit === "custom" && parsedServing ? amount / parsedServing.amount : amount;

  const handleSave = async () => {
    if (saving.current || !Number.isFinite(multiplier) || multiplier <= 0) return;
    saving.current = true;
    setIsSaving(true);
    setError(null);
    try {
      await onSave(multiplier);
      onOpenChange(false);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the food amount. Try again.");
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(open) => { if (!saving.current) onOpenChange(open); }}>
      <DialogContent className="sm:max-w-md w-[95vw]">
        <DialogHeader>
          <DialogTitle>Edit Amount</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Food info */}
          <div className="p-3 rounded-lg bg-muted/50">
            <p className="font-medium">{food.name}</p>
            <p className="text-sm text-muted-foreground">
              1 serving = {food.serving_size}
            </p>
          </div>

          {/* Unit toggle */}
          <div className="flex gap-2 flex-wrap">
            <Button
              variant={unit === "serving" ? "default" : "outline"}
              className="flex-1 min-w-[80px]"
              onClick={() => {
                setUnit("serving");
                setAmount(currentServings);
              }}
            >
              Servings
            </Button>
            {parsedServings.length > 0 ? (
              parsedServings.map((ps, index) => (
                <Button
                  key={ps.unit}
                  variant={unit === "custom" && currentUnitIndex === index ? "default" : "outline"}
                  className="flex-1 min-w-[80px]"
                  onClick={() => {
                    setUnit("custom");
                    setSelectedUnitIndex(index);
                    // Calculate the actual amount in this unit based on current servings
                    setAmount(getAmountInUnit(index));
                  }}
                >
                  {getUnitDisplayName(ps.unit)}
                </Button>
              ))
            ) : (
              <Button
                variant="outline"
                className="flex-1 min-w-[80px]"
                disabled
                title="Serving size must include a weight (e.g., '100g', '4 oz')"
              >
                Units
              </Button>
            )}
          </div>

          {/* Amount input */}
          <div>
            <label className="text-sm font-medium">
              {unit === "serving" ? "Number of servings" : `Amount (${customUnitLabel})`}
            </label>
            <div className="relative mt-1">
              <Input
                type="number"
                value={amount === 0 ? "" : amount}
                onChange={(e) => setAmount(e.target.value === "" ? 0 : Number(e.target.value))}
                min={0}
                step={unit === "serving" ? 0.25 : (parsedServing?.unit === 'g' || parsedServing?.unit === 'ml' ? 1 : 0.1)}
                className={unit === "custom" ? "pr-12" : ""}
                autoFocus
              />
              {unit === "custom" && (
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">
                  {customUnitLabel}
                </span>
              )}
            </div>
          </div>

          {/* Calculated macros preview */}
          <div className="p-3 rounded-lg border bg-card">
            <p className="text-sm font-medium mb-2">Nutrition</p>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div>
                <p className="text-lg font-semibold">
                  {Math.round(food.calories * multiplier)}
                </p>
                <p className="text-xs text-muted-foreground">Calories</p>
              </div>
              <div>
                <p className="text-lg font-semibold">
                  {Math.round(food.protein * multiplier * 10) / 10}g
                </p>
                <p className="text-xs text-muted-foreground">Protein</p>
              </div>
              <div>
                <p className="text-lg font-semibold">
                  {Math.round(food.total_carbohydrates * multiplier * 10) / 10}g
                </p>
                <p className="text-xs text-muted-foreground">Carbs</p>
              </div>
              <div>
                <p className="text-lg font-semibold">
                  {Math.round(food.total_fat * multiplier * 10) / 10}g
                </p>
                <p className="text-xs text-muted-foreground">Fat</p>
              </div>
            </div>
          </div>

          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button onClick={handleSave} className="w-full" disabled={isSaving || !Number.isFinite(multiplier) || multiplier <= 0}>
            {isSaving ? "Saving…" : "Save"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
