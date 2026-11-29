import { getRequiredServerSupabase } from "../supabase/server";
import type {
  WhoopTokens,
  WhoopTokenResponse,
  WhoopCycle,
  WhoopRecovery,
  WhoopSleep,
  WhoopWorkout,
  WhoopPaginatedResponse,
  WhoopProfile,
  WhoopBodyMeasurement,
} from "./types";

const WHOOP_API_BASE = "https://api.prod.whoop.com";

// Get stored tokens for a specific user
export async function getStoredTokens(userId: string): Promise<WhoopTokens | null> {
  const supabase = getRequiredServerSupabase();
  const { data, error } = await supabase
    .from("whoop_tokens")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw new Error("Failed to read the WHOOP connection");
  if (!data) return null;
  return data as WhoopTokens;
}

// Store tokens for a specific user
export async function storeTokens(
  userId: string,
  accessToken: string,
  refreshToken: string,
  expiresIn: number,
  whoopUserId?: number
): Promise<void> {
  const supabase = getRequiredServerSupabase();
  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

  console.log("[Whoop] Storing tokens for user:", userId);

  // Upsert tokens for this user
  const { error } = await supabase.from("whoop_tokens").upsert(
    {
      user_id: userId,
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_at: expiresAt,
      whoop_user_id: whoopUserId || null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" }
  );

  if (error) {
    throw new Error("Failed to store the WHOOP connection");
  }

  console.log("[Whoop] Tokens stored successfully");
}

// Delete tokens for a specific user
export async function deleteTokens(userId: string): Promise<void> {
  const supabase = getRequiredServerSupabase();
  const { error } = await supabase.from("whoop_tokens").delete().eq("user_id", userId);
  if (error) throw new Error("Failed to remove the WHOOP connection");
}

// Check if token is expired
export function isTokenExpired(tokens: WhoopTokens): boolean {
  const expiresAt = new Date(tokens.expires_at).getTime();
  const now = Date.now();
  // Consider expired if less than 5 minutes remaining
  return expiresAt - now < 5 * 60 * 1000;
}

/**
 * A refresh that failed. `isInvalidGrant` separates a genuinely dead
 * authorization (the member revoked access) from a transient one (network
 * blip, WHOOP 5xx, or another process having just rotated the token).
 */
export class WhoopRefreshError extends Error {
  readonly status: number;
  readonly isInvalidGrant: boolean;

  constructor(message: string, status: number, isInvalidGrant: boolean) {
    super(message);
    this.name = "WhoopRefreshError";
    this.status = status;
    this.isInvalidGrant = isInvalidGrant;
  }
}

// Refresh access token
export async function refreshAccessToken(
  refreshToken: string
): Promise<WhoopTokenResponse> {
  const response = await fetch(`${WHOOP_API_BASE}/oauth/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: process.env.WHOOP_CLIENT_ID!,
      client_secret: process.env.WHOOP_CLIENT_SECRET!,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: string } | null;
    throw new WhoopRefreshError(
      `Failed to refresh WHOOP token (HTTP ${response.status})`,
      response.status,
      payload?.error === "invalid_grant"
    );
  }

  return response.json();
}

// Get valid access token for a user (refreshes if needed)
/**
 * A valid access token for this user, refreshing if needed.
 *
 * This used to call deleteTokens() on ANY refresh failure, which silently
 * disconnected the account and forced a manual reconnect. Two things made that
 * fire in practice:
 *
 *  * WHOOP rotates refresh tokens and they are single-use. The nightly cron,
 *    the webhook receiver and the status endpoint all call this, so two of them
 *    overlapping meant the slower one presented an already-rotated token and
 *    got invalid_grant -- and deleted a perfectly good connection.
 *  * A network blip or a WHOOP 5xx was treated identically to a revoked grant.
 *
 * Deleting was never needed to show the UI as disconnected either: the status
 * endpoint reports `connected` from whether this function returns a token, not
 * from whether a row exists. So it destroyed state for no benefit.
 *
 * Now: never delete. On a rotation race, pick up the token the other process
 * stored. On anything else, return null and let the next run retry.
 */
export async function getValidAccessToken(
  userId: string,
  isRetry = false
): Promise<string | null> {
  const tokens = await getStoredTokens(userId);
  if (!tokens) return null;

  if (!isTokenExpired(tokens)) return tokens.access_token;

  try {
    const newTokens = await refreshAccessToken(tokens.refresh_token);
    const supabase = getRequiredServerSupabase();
    const now = Date.now();
    // Use the row identity and timestamp version for compare-and-set. Sending
    // a refresh token as a PostgREST filter would put it in a request URL.
    const { data, error } = await supabase.from("whoop_tokens").update({
      access_token: newTokens.access_token,
      refresh_token: newTokens.refresh_token,
      expires_at: new Date(now + newTokens.expires_in * 1000).toISOString(),
      updated_at: new Date(Math.max(now, Date.parse(tokens.updated_at) + 1)).toISOString(),
    }).eq("user_id", userId)
      .eq("id", tokens.id)
      .eq("updated_at", tokens.updated_at)
      .eq("expires_at", tokens.expires_at)
      .select("id")
      .maybeSingle();
    if (error) throw new Error("Failed to save the WHOOP token refresh");
    if (data) return newTokens.access_token;
    // A disconnect or another authorization changed what we read. A refresh
    // may update its own row only, and cannot create or restore a connection.
    const current = await getStoredTokens(userId);
    return current && !isTokenExpired(current) ? current.access_token : null;
  } catch (err) {
    const invalidGrant = err instanceof WhoopRefreshError && err.isInvalidGrant;

    if (invalidGrant && !isRetry) {
      // Another process may have rotated the token between our read and our
      // refresh. If what is stored has changed, that refresh succeeded and we
      // simply lost the race -- use its result rather than tearing down.
      const current = await getStoredTokens(userId);
      if (current && current.refresh_token !== tokens.refresh_token) {
        console.warn("[Whoop] lost a refresh race; using the token stored by the other caller");
        return getValidAccessToken(userId, true);
      }
    }

    // Leave the stored tokens alone. A revoked grant will keep failing and the
    // UI will keep reporting disconnected; a transient failure fixes itself on
    // the next run. Either way the user's connection is not destroyed by a
    // single bad request.
    console.error(
      `[Whoop] token refresh failed for ${userId}` +
        (invalidGrant ? " (invalid_grant -- the member may have revoked access)" : " (transient)")
    );
    return null;
  }
}

class WhoopApiError extends Error {
  constructor(readonly status: number, endpoint: string) {
    super(`WHOOP API request failed (HTTP ${status}) for ${endpoint}`);
  }
}

// Generic API request helper
async function whoopFetch<T>(
  endpoint: string,
  accessToken: string,
  collectionDeadline?: AbortSignal,
): Promise<T> {
  const url = `${WHOOP_API_BASE}${endpoint}`;
  const path = endpoint.split("?")[0];
  const perRequestDeadline = AbortSignal.timeout(15_000);

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    signal: collectionDeadline ? AbortSignal.any([collectionDeadline, perRequestDeadline]) : perRequestDeadline,
  });

  if (!response.ok) {
    console.error(`[Whoop API] Error ${response.status} for ${path}`);
    throw new WhoopApiError(response.status, path);
  }

  return response.json();
}

// Fetch all pages for a paginated endpoint
async function fetchAllPages<T>(
  endpoint: string,
  accessToken: string,
  startDate: string,
  endDate: string
): Promise<T[]> {
  const allRecords: T[] = [];
  const seenTokens = new Set<string>();
  const deadline = AbortSignal.timeout(45_000);
  let nextToken: string | null = null;

  do {
    const params = new URLSearchParams({
      start: `${startDate}T00:00:00.000Z`,
      end: `${endDate}T23:59:59.999Z`,
      limit: "25",
    });

    if (nextToken) {
      params.set("nextToken", nextToken);
    }

    const response = await whoopFetch<WhoopPaginatedResponse<T>>(
      `${endpoint}?${params}`,
      accessToken,
      deadline,
    );

    if (response.records && response.records.length > 0) {
      allRecords.push(...response.records);
    }

    nextToken = response.next_token || null;
    if (nextToken) {
      if (seenTokens.has(nextToken)) throw new Error("WHOOP pagination repeated a continuation token");
      if (seenTokens.size >= 199) throw new Error("WHOOP pagination exceeded 200 pages");
      seenTokens.add(nextToken);
    }
  } while (nextToken);

  return allRecords;
}

// Fetch cycles for date range (v2 API)
export async function fetchCycles(
  accessToken: string,
  startDate: string,
  endDate: string
): Promise<WhoopCycle[]> {
  return fetchAllPages<WhoopCycle>(
    "/developer/v2/cycle",
    accessToken,
    startDate,
    endDate
  );
}

// Fetch recoveries for date range (v2 API - standalone endpoint)
export async function fetchRecoveries(
  accessToken: string,
  startDate: string,
  endDate: string
): Promise<WhoopRecovery[]> {
  return fetchAllPages<WhoopRecovery>(
    "/developer/v2/recovery",
    accessToken,
    startDate,
    endDate
  );
}

// Fetch sleep for date range (v2 API - standalone endpoint)
export async function fetchSleep(
  accessToken: string,
  startDate: string,
  endDate: string
): Promise<WhoopSleep[]> {
  return fetchAllPages<WhoopSleep>(
    "/developer/v2/activity/sleep",
    accessToken,
    startDate,
    endDate
  );
}

// Fetch workouts for date range (v2 API)
export async function fetchWorkouts(
  accessToken: string,
  startDate: string,
  endDate: string
): Promise<WhoopWorkout[]> {
  return fetchAllPages<WhoopWorkout>(
    "/developer/v2/activity/workout",
    accessToken,
    startDate,
    endDate
  );
}

/** A provider 404 is the only successful absence signal for reconciliation. */
export async function fetchWorkoutById(accessToken: string, id: string): Promise<WhoopWorkout | null> {
  try {
    return await whoopFetch<WhoopWorkout>(`/developer/v2/activity/workout/${encodeURIComponent(id)}`, accessToken);
  } catch (error) {
    if (error instanceof WhoopApiError && error.status === 404) return null;
    throw error;
  }
}

// Fetch the WHOOP profile (v2). Used to learn the WHOOP-side numeric user id,
// which is the only identifier webhooks carry.
export async function fetchProfile(accessToken: string): Promise<WhoopProfile> {
  return whoopFetch<WhoopProfile>("/developer/v2/user/profile/basic", accessToken);
}

// Fetch current body measurements (v2). Requires the read:body_measurement
// scope -- a token without it gets 401 even though other calls succeed.
export async function fetchBodyMeasurement(
  accessToken: string
): Promise<WhoopBodyMeasurement> {
  return whoopFetch<WhoopBodyMeasurement>(
    "/developer/v2/user/measurement/body",
    accessToken
  );
}
