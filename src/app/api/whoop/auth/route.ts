import { NextRequest, NextResponse } from "next/server";
import { getRequestSupabase } from "@/lib/supabase/request";
import { createWhoopOAuthState, whoopStateCookie, whoopStateCookiePath, whoopStateLifetimeSeconds } from "@/lib/whoop/oauth-state";

export async function GET(request: NextRequest) {
  const { data: { user } } = await getRequestSupabase(request).auth.getUser();
  if (!user) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  const clientId = process.env.WHOOP_CLIENT_ID;
  const redirectUri = process.env.WHOOP_REDIRECT_URI;

  const secret = process.env.WHOOP_CLIENT_SECRET;
  if (!clientId || !redirectUri || !secret) {
    return NextResponse.json(
      { error: "Whoop credentials not configured" },
      { status: 500 }
    );
  }

  const { state, cookie } = createWhoopOAuthState(user.id, secret);

  // Build authorization URL
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    // read:body_measurement lets us read weight, which reaches WHOOP from the
    // scale via Apple Health. Adding a scope does not upgrade an existing
    // token -- WHOOP must be disconnected and reconnected once.
    scope:
      "read:recovery read:cycles read:sleep read:workout read:profile read:body_measurement offline",
    state: state,
  });

  const authUrl = `https://api.prod.whoop.com/oauth/oauth2/auth?${params}`;

  // Redirect to Whoop authorization page
  const response = NextResponse.redirect(authUrl);
  response.cookies.set(whoopStateCookie, cookie, {
    path: whoopStateCookiePath,
    httpOnly: true,
    secure: request.nextUrl.protocol === "https:",
    sameSite: "lax",
    maxAge: whoopStateLifetimeSeconds,
  });
  return response;
}
