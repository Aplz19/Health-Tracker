type ReadError = { code?: string; message: string };

export function isMissingTable(error: ReadError | null): boolean {
  return error?.code === "42P01" || error?.code === "PGRST205";
}

export function isMissingNutritionQuality(error: ReadError | null): boolean {
  return (error?.code === "42703" || error?.code === "PGRST204") &&
    error.message.includes("nutrition_quality");
}
