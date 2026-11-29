"use client";

import { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef } from "react";
import { User, Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase/client";
import { accountChangeDestination } from "@/lib/supabase/account-navigation";
import { clearClientCache } from "@/lib/client-cache";

interface AuthContextType {
  user: User | null;
  session: Session | null;
  isLoading: boolean;
  onboardingCompleted: boolean | null;
  onboardingError: boolean;
  retryOnboardingStatus: () => void;
  signOut: () => Promise<{ error: Error | null }>;
  completeOnboarding: (userId: string) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface OnboardingStatus {
  userId: string;
  completed: boolean | null;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [onboardingStatus, setOnboardingStatus] = useState<OnboardingStatus | null>(null);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const activeUserId = useRef<string | null | undefined>(undefined);
  const user = session?.user ?? null;
  const userId = user?.id;

  useEffect(() => {
    let navigating = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        if (navigating) return;
        const nextUserId = session?.user.id ?? null;
        const destination = accountChangeDestination(activeUserId.current, nextUserId, window.location.href);
        activeUserId.current = nextUserId;

        // Older requests can still settle after a cache clear. A fresh document
        // gives the next account a separate module cache and React tree.
        if (destination) {
          navigating = true;
          clearClientCache();
          setSession(null);
          setIsLoading(true);
          window.location.replace(destination);
          return;
        }

        setSession(session);
        setIsLoading(false);
      }
    );

    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;

    const loadOnboarding = async () => {
      let completed: boolean | null = null;
      try {
        const { data, error } = await supabase
          .from("user_profiles")
          .select("onboarding_completed")
          .eq("user_id", userId)
          .maybeSingle();
        if (!error) completed = data?.onboarding_completed ?? false;
      } catch {
        // A failed read can be retried from the app shell.
      }
      if (!cancelled && activeUserId.current === userId) {
        setOnboardingStatus({ userId, completed });
      }
    };
    void loadOnboarding();

    return () => {
      cancelled = true;
    };
  }, [userId, lookupAttempt]);

  const retryOnboardingStatus = useCallback(() => {
    setOnboardingStatus(null);
    setLookupAttempt((attempt) => attempt + 1);
  }, []);

  const signOut = useCallback(async () => {
    return supabase.auth.signOut();
  }, []);

  const completeOnboarding = useCallback((completedUserId: string) => {
    if (activeUserId.current === completedUserId) {
      setOnboardingStatus({ userId: completedUserId, completed: true });
    }
  }, []);

  const currentStatus = onboardingStatus?.userId === userId ? onboardingStatus : null;
  const onboardingCompleted = currentStatus?.completed ?? null;
  const onboardingError = currentStatus?.completed === null;
  const value = useMemo(
    () => ({
      user,
      session,
      isLoading,
      onboardingCompleted,
      onboardingError,
      retryOnboardingStatus,
      signOut,
      completeOnboarding,
    }),
    [user, session, isLoading, onboardingCompleted, onboardingError, retryOnboardingStatus, signOut, completeOnboarding]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
