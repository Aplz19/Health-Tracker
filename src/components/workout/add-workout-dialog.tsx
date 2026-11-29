"use client";

import { useState } from "react";
import { format, isSameDay } from "date-fns";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface AddWorkoutDialogProps {
  open: boolean;
  selectedDate: Date;
  onOpenChange: (open: boolean) => void;
  onConfirm: (name: string, startTime: string | null) => Promise<void>;
}

function getDefaultWorkoutName(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Morning Workout";
  if (hour < 17) return "Afternoon Workout";
  return "Evening Workout";
}

export function AddWorkoutDialog({
  open,
  selectedDate,
  onOpenChange,
  onConfirm,
}: AddWorkoutDialogProps) {
  const isToday = isSameDay(selectedDate, new Date());
  const defaultName = isToday ? getDefaultWorkoutName() : "Workout";
  const [name, setName] = useState(defaultName);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setIsCreating(true);
    setError(null);
    try {
      const now = new Date();
      const startTime = isSameDay(selectedDate, now) ? now.toISOString() : null;
      await onConfirm(name.trim() || defaultName, startTime);
      onOpenChange(false);
    } catch {
      setError("Could not create the workout. Try again.");
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>Add Workout</DialogTitle>
          <DialogDescription>
            Create a workout for {format(selectedDate, "EEEE, MMMM d, yyyy")}.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <Label htmlFor="name">Workout Name</Label>
            <Input
              id="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={defaultName}
              autoFocus
            />
          </div>
        </div>

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isCreating}
          >
            Cancel
          </Button>
          <Button onClick={handleConfirm} disabled={isCreating}>
            {isCreating ? "Creating..." : "Create Workout"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
