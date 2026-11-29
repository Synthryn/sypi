const TOKEN = /\{(time:(?:12|24)|left:\d{1,16})\}/gu;

const two = (n: number): string => String(n).padStart(2, "0");

/**
 * Expands the time tokens a package may put in a status segment: `{time:24}` (`14:05`), `{time:12}`
 * (`2:05 PM`) and `{left:<end epoch ms>}` (`12m`, then `done`). `minute` says the text moves with
 * the wall clock, so the host redraws it once a minute while the segment is visible; nothing else
 * does, and a segment without a token costs no timer.
 */
export function expandTemplate(
  text: string,
  now: number,
): { readonly text: string; readonly minute: boolean } {
  let minute = false;
  const expanded = text.replaceAll(TOKEN, (_all, token: string) => {
    minute = true;
    const [kind, value = ""] = token.split(":");
    if (kind === "left") {
      const remaining = Number(value) - now;
      return remaining <= 0 ? "done" : `${Math.ceil(remaining / 60_000)}m`;
    }
    const date = new Date(now);
    const hours = date.getHours();
    return value === "24"
      ? `${two(hours)}:${two(date.getMinutes())}`
      : `${hours % 12 === 0 ? 12 : hours % 12}:${two(date.getMinutes())} ${hours < 12 ? "AM" : "PM"}`;
  });
  return { text: expanded, minute };
}
