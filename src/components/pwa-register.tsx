'use client';

import { useEffect } from 'react';

export function PWARegister() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    let active = true;
    let registration: ServiceWorkerRegistration | null = null;
    const updateWhenVisible = () => {
      if (document.visibilityState === "visible") {
        void registration?.update().catch(() => {});
      }
    };

    navigator.serviceWorker.register("/sw.js").then((nextRegistration) => {
      if (!active) return;
      registration = nextRegistration;
      updateWhenVisible();
      document.addEventListener("visibilitychange", updateWhenVisible);
    }).catch(() => {
      // A failed registration must not block the app; the next visit retries.
    });

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", updateWhenVisible);
    };
  }, []);

  return null;
}
