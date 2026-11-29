import { NextRequest, NextResponse } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";

// Paths that don't require authentication
// /api/whoop/webhook is public because WHOOP posts to it with no app session;
// it authenticates every request itself by HMAC signature instead.
const publicPaths = new Set([
  "/login",
  "/signup",
  "/api/cron/daily-sync",
  "/api/cron/whoop-sync",
  "/api/whoop/webhook",
  "/api/admin/food-embeddings",
  "/api/admin/restaurant-import",
  "/sw.js",
  "/manifest.json",
  "/favicon.ico",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
  "/file.svg",
  "/globe.svg",
  "/next.svg",
  "/vercel.svg",
  "/window.svg",
]);
const browserAuthPaths = new Set(["/api/whoop/auth", "/api/whoop/callback"]);

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (publicPaths.has(pathname) || pathname.startsWith("/_next/")) {
    return NextResponse.next();
  }

  const cookieUpdates = new Map<string, { value: string; options: CookieOptions }>();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookies) {
          for (const { name, value, options } of cookies) {
            request.cookies.set(name, value);
            cookieUpdates.set(name, { value, options });
          }
        },
      },
    }
  );

  const { data: { user }, error } = await supabase.auth.getUser();
  let response;
  if (user && !error) {
    response = NextResponse.next({ request });
  } else if (pathname.startsWith("/api/") && !browserAuthPaths.has(pathname)) {
    response = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  } else {
    response = NextResponse.redirect(new URL("/login", request.url));
  }

  for (const [name, { value, options }] of cookieUpdates) {
    response.cookies.set(name, value, options);
  }
  if (cookieUpdates.size > 0) {
    response.headers.set("Cache-Control", "private, no-store");
  }
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
