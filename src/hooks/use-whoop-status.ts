"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { disconnectWhoop } from "@/lib/whoop/disconnect-client";

interface WhoopStatus {
  connected: boolean;
  expiresAt?: string;
  isExpiringSoon?: boolean;
  error?: string;
}

export function useWhoopStatus() {
  const [status, setStatus] = useState<WhoopStatus>({ connected: false });
  const [isLoading, setIsLoading] = useState(true);

  const statusReadVersion = useRef(0);
  const disconnectPending = useRef(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);

  const checkStatus = useCallback(async () => {
    const version = ++statusReadVersion.current;
    try {
      const response = await fetch("/api/whoop/status");
      const data = await response.json();
      if (statusReadVersion.current === version) setStatus(data);
    } catch {
      if (statusReadVersion.current === version) setStatus({ connected: false, error: "Failed to check status" });
    } finally {
      setIsLoading(false);
    }
  }, []);

  const connect = useCallback(() => {
    // Redirect to OAuth flow
    window.location.href = "/api/whoop/auth";
  }, []);

  const disconnect = useCallback(async () => {
    if (disconnectPending.current) return;
    disconnectPending.current = true;
    setIsDisconnecting(true);
    try {
      await disconnectWhoop();
      statusReadVersion.current++;
      setStatus({ connected: false });
    } catch {
      statusReadVersion.current++;
      setStatus((current) => ({ ...current, error: "Could not disconnect WHOOP. Try again." }));
    } finally {
      disconnectPending.current = false;
      setIsDisconnecting(false);
    }
  }, []);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  return {
    isConnected: status.connected,
    isLoading,
    isDisconnecting,
    error: status.error,
    connect,
    disconnect,
    refetch: checkStatus,
  };
}
