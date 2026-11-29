import { FOOD_CLIENT_COLUMNS, FOOD_CLIENT_V2_COLUMNS, normalizeFood } from "../food/client-food";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function findStoredBarcodeFood(admin: SupabaseClient, barcode: string) {
  const find = (catalogV2: boolean, activeOnly: boolean) => {
    let request = admin.from("foods")
      .select(catalogV2 ? FOOD_CLIENT_V2_COLUMNS : FOOD_CLIENT_COLUMNS)
      .eq("source", "openfoodfacts")
      .eq("barcode", barcode);
    if (activeOnly) request = request.eq("is_active", true);
    return request.order("created_at", { ascending: false }).order("id").limit(1).maybeSingle();
  };

  let result = await find(true, true);
  // Old deployments predate the structured catalog columns. A provider or
  // permissions error must not be mistaken for a missing catalog entry.
  if (result.error?.code === "42703" &&
      /\b(?:is_active|brand|brand_slug|search_aliases|source_category|variant_label|cholesterol|source_external_id|source_identity_key|content_hash|verified_at|supersedes_food_id)\b/.test(result.error.message)) {
    result = await find(false, true);
    if (result.error?.code === "42703" && /\bis_active\b/.test(result.error.message)) {
      result = await find(false, false);
    }
  }
  if (result.error) throw result.error;
  return result.data === null ? null : normalizeFood(result.data as unknown as Parameters<typeof normalizeFood>[0]);
}
