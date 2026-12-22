export type ClockFormat = "12h" | "24h";

const two = (n: number): string => String(n).padStart(2, "0");

export function clockText(at: number, format: ClockFormat, utc = false, seconds = false): string {
  const date = new Date(at);
  const hours = utc ? date.getUTCHours() : date.getHours();
  const minute =
    two(utc ? date.getUTCMinutes() : date.getMinutes()) +
    (seconds ? `:${two(utc ? date.getUTCSeconds() : date.getSeconds())}` : "");
  if (format === "24h") return `${two(hours)}:${minute}`;
  return `${hours % 12 === 0 ? 12 : hours % 12}:${minute} ${hours < 12 ? "AM" : "PM"}`;
}
