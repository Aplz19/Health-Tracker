export async function settleAnalyticsRequest<T>(
  signal: AbortSignal,
  request: Promise<T>,
  onSuccess: (data: T) => void,
  onError: (error: unknown) => void,
): Promise<void> {
  try {
    const data = await request;
    if (!signal.aborted) onSuccess(data);
  } catch (error) {
    if (!signal.aborted) onError(error);
  }
}
