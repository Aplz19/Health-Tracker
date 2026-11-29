import { NextRequest, NextResponse } from "next/server";
import { syncDailySummary } from "@/lib/daily-summary/aggregate";
import { dateRange, isCalendarDate } from "@/lib/daily-summary/date";
import { getRequestSupabase } from "@/lib/supabase/request";

// GET - Fetch existing summary for a date
export async function GET(request: NextRequest) {
  const supabase = getRequestSupabase(request);
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const searchParams = request.nextUrl.searchParams;
  const date = searchParams.get("date");

  if (!isCalendarDate(date)) {
    return NextResponse.json({ error: "Date must be a valid YYYY-MM-DD date" }, { status: 400 });
  }

  try {
    const { data, error } = await supabase
      .from("daily_summaries")
      .select("*")
      .eq("date", date)
      .eq("user_id", user.id)
      .maybeSingle();

    if (error) throw error;

    return NextResponse.json({ summary: data || null });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to fetch summary";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// POST - Generate/update summary for a date (or date range)
export async function POST(request: NextRequest) {
  const { data: { user }, error: authError } = await getRequestSupabase(request).auth.getUser();
  if (authError || !user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Date or date range required" }, { status: 400 });
  }
  const { date, startDate, endDate } = body as Record<string, unknown>;

  try {
    if (date !== undefined) {
      if (!isCalendarDate(date)) {
        return NextResponse.json({ error: "Date must be a valid YYYY-MM-DD date" }, { status: 400 });
      }
      const data = await syncDailySummary(date, user.id);
      return NextResponse.json({ success: true, summary: data });
    }

    if (!isCalendarDate(startDate) || !isCalendarDate(endDate) || startDate > endDate) {
      return NextResponse.json({ error: "Provide valid YYYY-MM-DD range bounds in ascending order" }, { status: 400 });
    }

    let dates: string[];
    try {
      dates = dateRange(startDate, endDate);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Invalid date range";
      return NextResponse.json({ error: message }, { status: 400 });
    }
    const results = [];
    for (const day of dates) results.push(await syncDailySummary(day, user.id));
    return NextResponse.json({ success: true, count: results.length, summaries: results });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to sync summary";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
