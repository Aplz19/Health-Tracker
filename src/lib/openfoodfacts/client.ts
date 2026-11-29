import { parseAllServingSizes } from "../food/serving";
import type { OFFProductResponse, OFFProduct, TransformedOFFFood } from "./types";

// Use US subdomain for US-focused products
const OFF_API_BASE = "https://us.openfoodfacts.org/api/v2";
const OFF_WORLD_API = "https://world.openfoodfacts.org/api/v2";

const OFF_HEADERS = {
  "User-Agent": "HealthTracker/1.0 (https://github.com/Aplz19/Health-Tracker)",
};
const FETCH_TIMEOUT_MS = 5000;

export interface BarcodeResult {
  found: boolean;
  food?: TransformedOFFFood;
  error?: string;
  code?: "insufficient_nutrition";
}

class InsufficientNutritionError extends Error {
  constructor() {
    super("Open Food Facts cannot establish calories for this serving. Enter the nutrition from the package.");
  }
}

// fetch() with an abort-based timeout so a slow OFF response can't hang us
async function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { headers: OFF_HEADERS, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Look up a product by barcode
export async function lookupBarcode(barcode: string): Promise<BarcodeResult> {
  // Clean barcode - remove any spaces or dashes
  const cleanBarcode = barcode.replace(/[\s-]/g, "");

  // Try US database first
  let response = await fetchWithTimeout(`${OFF_API_BASE}/product/${cleanBarcode}.json`);
  let data: OFFProductResponse = await response.json();

  // If not found in US, try world database
  if (data.status === 0) {
    response = await fetchWithTimeout(`${OFF_WORLD_API}/product/${cleanBarcode}.json`);
    data = await response.json();
  }

  if (data.status === 0 || !data.product) {
    return {
      found: false,
      error: "Product not found in database",
    };
  }

  try {
    const food = transformProduct(data.product, cleanBarcode);
    return { found: true, food };
  } catch (err) {
    return {
      found: false,
      error: err instanceof Error ? err.message : "Failed to parse product data",
      ...(err instanceof InsufficientNutritionError && { code: "insufficient_nutrition" as const }),
    };
  }
}

// OFF represents the 100-unit baseline with the _100g suffix for both mass
// and volume. serving_quantity_unit identifies the matching dimension.
export function transformProduct(product: OFFProduct, barcode: string): TransformedOFFFood {
  const nutrients = product.nutriments;
  const label = product.serving_size?.trim() || null;
  const measures = parseAllServingSizes(label ?? "", null);
  const mass = measures.find(({ unit }) => unit === "g")?.amount ?? null;
  const milliliters = measures.find(({ unit }) => unit === "ml")?.amount ??
    ((measures.find(({ unit }) => unit === "l")?.amount ?? 0) * 1000 || null);
  const quantity = Number(product.serving_quantity);
  const normalizedUnit = product.serving_quantity_unit;
  const normalizedQuantity = (normalizedUnit === "g" || normalizedUnit === "ml") &&
    Number.isFinite(quantity) && quantity > 0 ? quantity : null;
  const hasFluidOunces = measures.some(({ unit }) => unit === "fl oz");

  // When OFF omitted the normalized quantity, only use a label that makes
  // the dimension clear. Keep a separate mass for UI weight conversions.
  const labelQuantity = hasFluidOunces && milliliters === null
    ? null
    : milliliters !== null && mass !== null ? null : mass ?? milliliters;
  const baseQuantity = label ? normalizedQuantity ?? labelQuantity : 100;
  const servingGrams = label ? mass ?? (normalizedUnit === "g" ? normalizedQuantity : null) : 100;

  const perServing = (key: string): number | null => {
    const serving = label ? nutrients[`${key}_serving`] : undefined;
    if (typeof serving === "number" && Number.isFinite(serving) && serving >= 0) return serving;

    const baseline = nutrients[`${key}_100g`];
    if (typeof baseline !== "number" || !Number.isFinite(baseline) ||
      baseline < 0 || baseQuantity === null) return null;
    return baseline * (baseQuantity / 100);
  };

  // The UI stores these micronutrients as US label percent daily values.
  // FDA reference amounts expressed in grams.
  const percentDailyValue = (key: string, dailyGrams: number) => {
    const amount = perServing(key);
    return amount === null ? null : (amount / dailyGrams) * 100;
  };
  const sodiumGrams = perServing("sodium");
  const calories = perServing("energy-kcal");
  if (calories === null) throw new InsufficientNutritionError();

  return {
    name: product.product_name_en || product.product_name || "Unknown Product",
    brand: product.brands?.trim() || null,
    serving_size: label ?? "100 g",
    serving_size_grams: servingGrams,
    calories,
    protein: perServing("proteins") ?? 0,
    total_fat: perServing("fat") ?? 0,
    saturated_fat: perServing("saturated-fat"),
    trans_fat: perServing("trans-fat"),
    polyunsaturated_fat: perServing("polyunsaturated-fat"),
    monounsaturated_fat: perServing("monounsaturated-fat"),
    sodium: sodiumGrams === null ? null : sodiumGrams * 1000,
    total_carbohydrates: perServing("carbohydrates-total") ?? perServing("carbohydrates") ?? 0,
    fiber: perServing("fiber"),
    sugar: perServing("sugars"),
    added_sugar: null,
    vitamin_a: percentDailyValue("vitamin-a", 0.0009),
    vitamin_c: percentDailyValue("vitamin-c", 0.09),
    vitamin_d: percentDailyValue("vitamin-d", 0.00002),
    calcium: percentDailyValue("calcium", 1.3),
    iron: percentDailyValue("iron", 0.018),
    barcode,
    source: "openfoodfacts",
  };
}
