export function asRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
export function asString(value) {
  return typeof value === "string" ? value : undefined;
}
export function asNumber(value) {
  return typeof value === "number" ? value : undefined;
}
export function asArray(value) {
  return Array.isArray(value) ? value : undefined;
}
export function get(value, ...keys) {
  let current = value;
  for (const key of keys) {
    const record = asRecord(current);
    if (record === undefined) return undefined;
    current = record[key];
  }
  return current;
}
export function stringArray(value) {
  const items = asArray(value);
  if (items === undefined) return undefined;
  const out = [];
  for (const item of items) {
    if (typeof item !== "string") return undefined;
    out.push(item);
  }
  return out;
}
