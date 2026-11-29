export function parseTrackedDose(value: string): number | null {
  if (!value.trim()) return null;
  const dose = Number(value);
  if (!Number.isFinite(dose) || dose < 0) throw new Error("Enter a dose of zero or more.");
  return dose;
}

export function parseDosesPerDay(value: string): number {
  const doses = value.trim() ? Number(value) : NaN;
  if (!Number.isInteger(doses) || doses < 0 || doses > 6) {
    throw new Error("Enter a whole number from 0 to 6. Use 0 for as needed.");
  }
  return doses;
}
