import { NextRequest, NextResponse } from "next/server";
import { parseWhoopSyncInput } from "@/lib/whoop/sync-input";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { getValidAccessToken, fetchWorkouts } from "@/lib/whoop/client";
import { toCachedWhoopWorkout } from "@/lib/whoop/workouts";

function getSupabase() {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    serviceKey || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );
}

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

// POST sync workouts from Whoop API
export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json(
        { error: "Not authenticated" },
        { status: 401 }
      );
    }

    const input = await parseWhoopSyncInput(request, 30);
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
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - input.days);

    const startStr = startDate.toISOString().split("T")[0];
    const endStr = endDate.toISOString().split("T")[0];

    // Fetch workouts from Whoop API
    const workouts = await fetchWorkouts(accessToken, startStr, endStr);

    if (workouts.length === 0) {
      return NextResponse.json({
        success: true,
        synced: 0,
        message: "No workouts found for date range",
        dateRange: { start: startStr, end: endStr },
      });
    }

    // Process and store workouts
    const supabase = getSupabase();
    const processedData = workouts.map((workout) => toCachedWhoopWorkout(user.id, workout));

    // Upsert workouts into database
    const { error } = await supabase
      .from("whoop_workouts")
      .upsert(processedData, { onConflict: "user_id,whoop_workout_id" });

    if (error) {
      console.error("Database upsert error:", error);
      return NextResponse.json(
        { error: "Failed to save workouts" },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      synced: processedData.length,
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
