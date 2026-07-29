export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  const total = values.reduce((sum, value) => sum + value, 0);
  return total / values.length;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const total = values.reduce((sum, value) => sum + value, 0);
  return total / values.length;
}

export function spread(values: number[]): number {
  if (values.length === 0) return 0;
  const total = Math.max(...values) - Math.min(...values);
  return total;
}
