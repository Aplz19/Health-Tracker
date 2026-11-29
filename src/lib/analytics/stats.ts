interface MetricStats {
  current: number;
  average: number;
  min: number;
  max: number;
  trend: number | null;
}

export function calculateStats(values: number[]): MetricStats | null {
  const recorded = values.filter(Number.isFinite);
  if (recorded.length === 0) return null;

  const mean = (sample: number[]) => sample.reduce((sum, value) => sum + value, 0) / sample.length;
  const midpoint = Math.floor(recorded.length / 2);
  const earlierAverage = midpoint === 0 ? 0 : mean(recorded.slice(0, midpoint));
  const trend = earlierAverage === 0
    ? null
    : (mean(recorded.slice(midpoint)) - earlierAverage) / Math.abs(earlierAverage) * 100;

  return {
    current: recorded[recorded.length - 1],
    average: mean(recorded),
    min: Math.min(...recorded),
    max: Math.max(...recorded),
    trend,
  };
}
