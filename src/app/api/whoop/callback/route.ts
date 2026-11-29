import { NextRequest, NextResponse } from "next/server";
import { fetchProfile, storeTokens } from "@/lib/whoop/client";
import { getRequestSupabase } from "@/lib/supabase/request";
import { checkWhoopOAuthState, whoopStateCookie, whoopStateCookiePath } from "@/lib/whoop/oauth-state";
import type { WhoopTokenResponse } from "@/lib/whoop/types";

// Get the base URL for redirects
function getBaseUrl(request: NextRequest): string {
  // Use NEXT_PUBLIC_APP_URL if set, otherwise construct from request
  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL;
  }
  // Fallback to request origin
  const origin = request.nextUrl.origin;
  return origin;
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const redirect = (status: { error: string } | { connected: true }) => {
    const url = new URL("/", getBaseUrl(request));
    if ("error" in status) url.searchParams.set("whoop_error", status.error);
    else url.searchParams.set("whoop_connected", "true");
    const response = NextResponse.redirect(url);
    response.cookies.set(whoopStateCookie, "", {
      path: whoopStateCookiePath,
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      maxAge: 0,
    });
    return response;
  };

  try {
    const secret = process.env.WHOOP_CLIENT_SECRET;
    const { data: { user } } = await getRequestSupabase(request).auth.getUser();
    if (!user || !secret || !checkWhoopOAuthState(
      request.cookies.get(whoopStateCookie)?.value, params.get("state"), user.id, secret,
    )) {
      return redirect({ error: "WHOOP authorization expired or could not be verified. Start the connection again." });
    }

    const code = params.get("code");
    if (params.has("error") || !code) return redirect({ error: "WHOOP did not authorize the connection." });

    const tokenResponse = await fetch("https://api.prod.whoop.com/oauth/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: process.env.WHOOP_REDIRECT_URI!,
        client_id: process.env.WHOOP_CLIENT_ID!,
        client_secret: secret,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!tokenResponse.ok) {
      console.error("[Whoop Callback] Token exchange failed", tokenResponse.status);
      return redirect({ error: "Failed to exchange the WHOOP authorization code." });
    }

    const tokens: WhoopTokenResponse = await tokenResponse.json();
    let whoopUserId: number | undefined;
    try {
      whoopUserId = (await fetchProfile(tokens.access_token)).user_id;
    } catch {
      console.warn("[Whoop Callback] Could not fetch the WHOOP member ID.");
    }
    await storeTokens(user.id, tokens.access_token, tokens.refresh_token, tokens.expires_in, whoopUserId);
    return redirect({ connected: true });
  } catch (error) {
    const timeout = error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name);
    console.error("[Whoop Callback]", timeout ? "Request timed out" : "Authentication failed");
    return redirect({ error: timeout ? "WHOOP request timed out." : "WHOOP authentication failed." });
  }
}
