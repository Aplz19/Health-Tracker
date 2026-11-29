/** Only a change from a known auth state needs a fresh browser document. */
export function accountChangeDestination(
  previousUserId: string | null | undefined,
  nextUserId: string | null,
  currentUrl: string,
): string | null {
  if (previousUserId === undefined || previousUserId === nextUserId) return null;
  return nextUserId ? currentUrl : "/login";
}
