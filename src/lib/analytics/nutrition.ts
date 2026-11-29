const nutrientColumns = {
  calories: "calories",
  protein: "protein",
  carbs: "total_carbohydrates",
  fat: "total_fat",
  saturatedFat: "saturated_fat",
  transFat: "trans_fat",
  polyunsaturatedFat: "polyunsaturated_fat",
  monounsaturatedFat: "monounsaturated_fat",
  sodium: "sodium",
  fiber: "fiber",
  sugar: "sugar",
  addedSugar: "added_sugar",
  vitaminA: "vitamin_a",
  vitaminC: "vitamin_c",
  vitaminD: "vitamin_d",
  calcium: "calcium",
  iron: "iron",
} as const;

type Metric = keyof typeof nutrientColumns;
type FoodColumn = (typeof nutrientColumns)[Metric];
type FoodValues = Partial<Record<FoodColumn, number | null>>;
export type DailyNutrition = { date: string } & Record<Metric, number | null>;
const metrics = Object.keys(nutrientColumns) as Metric[];

interface AnalyticsFoodLog {
  date: string;
  servings: number;
  food: FoodValues | FoodValues[] | null;
}

export function aggregateNutrition(logs: AnalyticsFoodLog[], excluded: Set<string>): DailyNutrition[] {
  const byDay = new Map<string, DailyNutrition>();
  for (const log of logs) {
    if (excluded.has(log.date)) continue;
    const food = Array.isArray(log.food) ? log.food[0] : log.food;
    const previous = byDay.get(log.date);
    const day = { date: log.date } as DailyNutrition;
    for (const metric of metrics) {
      const value = food?.[nutrientColumns[metric]];
      const total = previous ? previous[metric] : 0;
      day[metric] = total !== null && typeof value === "number" && Number.isFinite(value)
        ? total + value * log.servings
        : null;
    }
    byDay.set(log.date, day);
  }
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function nutritionSeries(days: DailyNutrition[], metric: Metric): { date: string; value: number }[] {
  const points: { date: string; value: number }[] = [];
  for (const day of days) {
    const value = day[metric];
    if (value !== null && Number.isFinite(value)) points.push({ date: day.date, value });
  }
  return points;
}
