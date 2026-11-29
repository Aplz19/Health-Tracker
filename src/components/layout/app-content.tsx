"use client";

import { useEffect } from "react";
import { useAuth } from "@/contexts/auth-context";
import { Header } from "@/components/layout/header";
import { TabNavigation } from "@/components/layout/tab-navigation";
import { FoodLibraryOverlay } from "@/components/food/food-library-overlay";
import { ExerciseLibraryOverlay } from "@/components/exercise/exercise-library-overlay";
import { SupplementLibraryOverlay } from "@/components/supplement/supplement-library-overlay";
import { OnboardingFlow } from "@/components/onboarding/onboarding-flow";
import { Button } from "@/components/ui/button";

export function AppContent() {
  const { user, isLoading, onboardingCompleted, onboardingError, retryOnboardingStatus, completeOnboarding } = useAuth();

  useEffect(() => {
    if (!isLoading && !user) window.location.replace("/login");
  }, [isLoading, user]);

  // Still loading auth state
  if (isLoading) {
    return (
      <div className="min-h-dvh bg-background flex items-center justify-center">
        <div className="text-muted-foreground">Loading...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-dvh bg-background flex items-center justify-center">
        <div className="text-muted-foreground">Redirecting to login...</div>
      </div>
    );
  }

  // User hasn't completed onboarding
  if (onboardingCompleted === false) {
    return (
      <OnboardingFlow
        userId={user.id}
        onComplete={() => completeOnboarding(user.id)}
      />
    );
  }

  if (onboardingError) {
    return (
      <div className="min-h-dvh bg-background flex flex-col items-center justify-center gap-3 p-4">
        <p role="alert">Could not load your onboarding status.</p>
        <Button onClick={retryOnboardingStatus}>Try again</Button>
      </div>
    );
  }

  if (onboardingCompleted === null) {
    return (
      <div className="min-h-dvh bg-background flex items-center justify-center">
        <div className="text-muted-foreground">Loading...</div>
      </div>
    );
  }

  // Normal app view
  return (
    <div className="min-h-dvh bg-background">
      <Header />
      <main className="container max-w-screen-md mx-auto pb-[env(safe-area-inset-bottom)]">
        <TabNavigation />
      </main>
      <FoodLibraryOverlay />
      <ExerciseLibraryOverlay />
      <SupplementLibraryOverlay />
    </div>
  );
}
