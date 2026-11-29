export async function disconnectWhoop(fetcher: typeof fetch = fetch): Promise<void> {
  const response = await fetcher("/api/whoop/disconnect", { method: "POST" });
  const result = await response.json().catch(() => null) as { success?: boolean } | null;
  if (!response.ok || result?.success !== true) {
    throw new Error("Could not disconnect WHOOP. Try again.");
  }
}
