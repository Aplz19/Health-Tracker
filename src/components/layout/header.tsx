"use client";

import { useState } from "react";
import { format } from "date-fns";
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Menu,
  UtensilsCrossed,
  Dumbbell,
  Settings,
  BarChart3,
  Database,
  Loader2,
  LogOut,
} from "lucide-react";
import { useDailySummary } from "@/hooks/use-daily-summary";
import { useAuth } from "@/contexts/auth-context";
import { Button } from "@/components/ui/button";
import dynamic from "next/dynamic";

// react-day-picker only renders inside the date popover — load it on demand
// instead of shipping it in the main bundle.
const Calendar = dynamic(
  () => import("@/components/ui/calendar").then((m) => m.Calendar),
  { ssr: false }
);
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDate } from "@/contexts/date-context";
import { useApp } from "@/contexts/app-context";
import { cn } from "@/lib/utils";
const SettingsModal = dynamic(
  () => import("@/components/settings/settings-modal").then((m) => m.SettingsModal)
);

export function Header() {
  const {
    selectedDate,
    setSelectedDate,
    goToPreviousDay,
    goToNextDay,
    goToToday,
  } = useDate();
  const { openFoodLibrary, openExerciseLibrary } = useApp();
  const { syncDate, isLoading: isSyncing } = useDailySummary();
  const { signOut } = useAuth();
  const [syncResult, setSyncResult] = useState<{ date: string; saved: boolean } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [signOutError, setSignOutError] = useState(false);

  const selectedDay = format(selectedDate, "yyyy-MM-dd");
  const selectedSyncResult = syncResult?.date === selectedDay ? syncResult : null;

  const handleSyncSelectedDay = async () => {
    setSyncResult(null);
    const result = await syncDate(selectedDay);
    setSyncResult({ date: selectedDay, saved: result !== null });
  };

  const handleSignOut = async () => {
    setSignOutError(false);
    try {
      const { error } = await signOut();
      setSignOutError(Boolean(error));
    } catch {
      setSignOutError(true);
    }
  };

  const isToday = selectedDay === format(new Date(), "yyyy-MM-dd");

  return (
    <>
      <header className="sticky top-0 z-50 w-full border-b bg-background/95 pt-[env(safe-area-inset-top)] backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="container flex h-14 max-w-screen-md items-center justify-between px-4 mx-auto">
          <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-10 w-10 sm:h-8 sm:w-8">
                  <Menu className="h-5 w-5" />
                  <span className="sr-only">Open menu</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-48">
                <DropdownMenuItem onClick={openFoodLibrary}>
                  <UtensilsCrossed className="h-4 w-4 mr-2" />
                  Food Library
                </DropdownMenuItem>
                <DropdownMenuItem onClick={openExerciseLibrary}>
                  <Dumbbell className="h-4 w-4 mr-2" />
                  Exercise Library
                </DropdownMenuItem>
                <DropdownMenuItem disabled>
                  <BarChart3 className="h-4 w-4 mr-2" />
                  Analytics
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleSyncSelectedDay} disabled={isSyncing}>
                  {isSyncing ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <Database className="h-4 w-4 mr-2" />
                  )}
                  {isSyncing ? "Syncing..." : selectedSyncResult?.saved === false ? "Retry Daily Summary" : "Sync Daily Summary"}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setSettingsOpen(true)}>
                  <Settings className="h-4 w-4 mr-2" />
                  Settings
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleSignOut}>
                  <LogOut className="h-4 w-4 mr-2" />
                  Sign Out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <h1 className="hidden text-lg font-semibold tracking-tight sm:block">Health Tracker</h1>
          </div>

          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-10 w-10 sm:h-8 sm:w-8"
              onClick={goToPreviousDay}
            >
              <ChevronLeft className="h-4 w-4" />
              <span className="sr-only">Previous day</span>
            </Button>

            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className={cn(
                    "h-10 px-2 text-xs justify-start text-left font-normal sm:h-8 sm:px-3 sm:text-sm",
                    !selectedDate && "text-muted-foreground"
                  )}
                >
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {format(selectedDate, "MMM d, yyyy")}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="center">
                <Calendar
                  mode="single"
                  selected={selectedDate}
                  onSelect={(date) => date && setSelectedDate(date)}
                  initialFocus
                />
              </PopoverContent>
            </Popover>

            <Button
              variant="ghost"
              size="icon"
              className="h-10 w-10 sm:h-8 sm:w-8"
              onClick={goToNextDay}
            >
              <ChevronRight className="h-4 w-4" />
              <span className="sr-only">Next day</span>
            </Button>

            {!isToday && (
              <Button
                variant="ghost"
                size="sm"
                className="h-10 px-2 text-xs sm:h-8 sm:px-3"
                onClick={goToToday}
              >
                Today
              </Button>
            )}
          </div>
        </div>
        {settingsOpen && (
          <SettingsModal open onOpenChange={setSettingsOpen} />
        )}
      </header>
      {signOutError && (
        <p role="alert" className="mx-auto max-w-screen-md px-4 pt-2 text-sm text-destructive">
          Could not sign out. Please try again.
        </p>
      )}
      {selectedSyncResult && (
        <p
          role={selectedSyncResult.saved ? "status" : "alert"}
          className={cn("mx-auto max-w-screen-md px-4 pt-2 text-sm", selectedSyncResult.saved ? "text-muted-foreground" : "text-destructive")}
        >
          {selectedSyncResult.saved
            ? `Summary synced for ${selectedDay}.`
            : `Could not sync the summary for ${selectedDay}. Try again from the menu.`}
        </p>
      )}
    </>
  );
}
