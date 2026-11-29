import { NextRequest, NextResponse } from "next/server";
import { parseWhoopSyncInput } from "@/lib/whoop/sync-input";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { getValidAccessToken } from "@/lib/whoop/client";
import { syncWhoopRange } from "@/lib/whoop/sync";
import { addDays, localDateString } from "@/lib/daily-summary/date";
import { readWhoopDays } from "@/lib/whoop/stored-days";

function getSupabase() {
  // Use service role key for server operations (bypasses RLS)
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    serviceKey || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );
}

// Helper to get user from request cookies
async function getUserFromRequest(request: NextRequest) {
  const serverSupabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return request.cookies.get(name)?.value;
        },
      },
    }
  );
  const { data: { user } } = await serverSupabase.auth.getUser();
  return user;
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json(
        { error: "Not authenticated" },
        { status: 401 }
      );
    }

    const input = await parseWhoopSyncInput(request, 7);
    if (!input) {
      return NextResponse.json({ error: "Use 1 to 730 days and a valid timezone" }, { status: 400 });
    }

    const accessToken = await getValidAccessToken(user.id);

    if (!accessToken) {
      return NextResponse.json(
        { error: "Not connected to Whoop" },
        { status: 401 }
      );
    }

    // Calculate date range
    const endStr = localDateString(new Date(), input.timeZone);
    const startStr = addDays(endStr, -input.days);

    const result = await syncWhoopRange(getSupabase(), user.id, startStr, endStr, accessToken);
    return NextResponse.json({
      success: true,
      synced: result.days,
      ...(result.days === 0 && { message: "No cycles found for date range" }),
      dateRange: { start: startStr, end: endStr },
    });
  } catch (err) {
    console.error("Sync error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Sync failed" },
      { status: 500 }
    );
  }
}

// GET endpoint to fetch cached data for a specific date
export async function GET(request: NextRequest) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return NextResponse.json(
      { error: "Not authenticated" },
      { status: 401 }
    );
  }

  const searchParams = request.nextUrl.searchParams;
  const date = searchParams.get("date");

  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json(
      { error: "Date parameter required" },
      { status: 400 }
    );
  }

  try {
    const [day] = await readWhoopDays(getSupabase(), date, date, user.id);
    return NextResponse.json({ data: day ?? null });
  } catch (err) {
    console.error("Fetch error:", err);
    return NextResponse.json(
      { error: "Failed to fetch data" },
      { status: 500 }
    );
  }
}
