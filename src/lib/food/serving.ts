type Unit = "g" | "oz" | "lb" | "kg" | "ml" | "l" | "fl oz";

interface ParsedServing {
  unit: Unit;
  amount: number;
}

const units: Record<string, Unit> = {
  g: "g", gram: "g", grams: "g",
  oz: "oz", ounce: "oz", ounces: "oz",
  lb: "lb", lbs: "lb", pound: "lb", pounds: "lb",
  kg: "kg",
  ml: "ml", milliliter: "ml", milliliters: "ml",
  l: "l", liter: "l", liters: "l",
  "fl oz": "fl oz", "fluid ounce": "fl oz", "fluid ounces": "fl oz",
};

const gramsPerUnit = { g: 1, oz: 28.349523125, lb: 453.59237, kg: 1000 };

const servingPattern = /(?<![\d./-])(\d+(?:\.\d+|\s+\d+\/\d+|\/\d+)?|\.\d+)\s*(fl\.?\s*oz\.?|fluid\s+ounces?|grams?|ounces?|pounds?|lbs?|kg|milliliters?|liters?|ml|oz|g|l)\b/gi;

function parseAmount(text: string): number {
  const parts = text.split(/\s+/);
  const [numerator, denominator] = parts.at(-1)!.split("/");
  if (denominator === undefined) return Number(numerator);
  return (parts.length === 2 ? Number(parts[0]) : 0) +
    Number(numerator) / Number(denominator);
}

export function parseAllServingSizes(label: string, servingGrams: number | null): ParsedServing[] {
  const measures = new Map<Unit, number>();

  for (const match of label.matchAll(servingPattern)) {
    const amount = parseAmount(match[1]);
    const token = match[2].toLowerCase().replace(/\./g, "").replace(/\s+/g, " ");
    const unit = units[token === "floz" ? "fl oz" : token];
    if (Number.isFinite(amount) && amount > 0 && !measures.has(unit)) {
      measures.set(unit, amount);
    }
  }

  const writtenMass = Array.from(measures).find(([unit]) => unit in gramsPerUnit);
  const grams = writtenMass
    ? writtenMass[1] * gramsPerUnit[writtenMass[0] as keyof typeof gramsPerUnit]
    : servingGrams;
  if (grams !== null && Number.isFinite(grams) && grams > 0) {
    if (!measures.has("g")) measures.set("g", grams);
    if (!measures.has("oz")) measures.set("oz", grams / gramsPerUnit.oz);
  }

  return Array.from(measures, ([unit, amount]) => ({ unit, amount }));
}

const unitLabels: Record<Unit, string> = {
  g: "Grams",
  oz: "Ounces",
  lb: "Pounds",
  kg: "Kilograms",
  ml: "Milliliters",
  l: "Liters",
  "fl oz": "Fluid ounces",
};

export function getUnitDisplayName(unit: Unit): string {
  return unitLabels[unit];
}

export function getUnitShortLabel(unit: Unit): string {
  return unit === "l" ? "L" : unit;
}
