import { NextRequest, NextResponse } from "next/server";
import { getRequestSupabase } from "@/lib/supabase/request";
import { deleteTokens } from "@/lib/whoop/client";

export async function POST(request: NextRequest) {
  const { data: { user } } = await getRequestSupabase(request).auth.getUser();
  if (!user) {
    return NextResponse.json({ success: false, error: "Not authenticated" }, { status: 401 });
  }

  try {
    await deleteTokens(user.id);
    return NextResponse.json({ success: true });
  } catch {
    console.error("Failed to remove the WHOOP connection.");
    return NextResponse.json(
      { success: false, error: "Failed to disconnect" },
      { status: 500 }
    );
  }
}
