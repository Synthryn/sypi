export const BUILTIN_COMMANDS = Object.freeze([
  "settings",
  "model",
  "scoped-models",
  "export",
  "import",
  "share",
  "copy",
  "name",
  "session",
  "changelog",
  "hotkeys",
  "fork",
  "clone",
  "tree",
  "trust",
  "login",
  "logout",
  "new",
  "compact",
  "resume",
  "reload",
  "quit",
  "debug",
]);

export function parseSlashCommand(raw) {
  if (!raw.startsWith("/")) return undefined;
  const trimmed = raw.trim();
  if (trimmed.includes("\n")) return undefined;
  return /^\/([a-z0-9_:-]+)(?:\s[\s\S]*)?$/.exec(trimmed)?.[1];
}

export function isKnownCommand(name, commandNames) {
  return (
    name.startsWith("skill:") || BUILTIN_COMMANDS.includes(name) || commandNames.includes(name)
  );
}

export function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let previous = [];
  for (let index = 0; index <= n; index += 1) previous.push(index);
  for (let left = 1; left <= m; left += 1) {
    const current = [left];
    for (let right = 1; right <= n; right += 1) {
      const cost = a.charCodeAt(left - 1) === b.charCodeAt(right - 1) ? 0 : 1;
      current.push(
        Math.min(
          (previous[right] ?? 0) + 1,
          (current[right - 1] ?? 0) + 1,
          (previous[right - 1] ?? 0) + cost,
        ),
      );
    }
    previous = current;
  }
  return previous[n] ?? 0;
}

export function suggestCommand(name, candidates) {
  let best;
  let distance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const next = levenshtein(name, candidate);
    if (next < distance) {
      best = candidate;
      distance = next;
    }
  }
  return best !== undefined && distance <= Math.max(2, Math.floor(name.length / 2))
    ? best
    : undefined;
}

export default function slashguard(pi) {
  pi.on("input", (event, ctx) => {
    const name = parseSlashCommand(event.text);
    if (name === undefined) return { action: "continue" };
    const commands = pi.getCommands().map((command) => command.name);
    if (isKnownCommand(name, commands)) return { action: "continue" };
    const suggestion = suggestCommand(name, [...BUILTIN_COMMANDS, ...commands]);
    const hint =
      suggestion === undefined
        ? " - check the name, or drop the leading / to send it as a message"
        : ` - did you mean /${suggestion}?`;
    ctx.ui.notify(`unknown command /${name}${hint}`, "warning");
    return { action: "handled" };
  });
}
