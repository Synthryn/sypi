function formatToolArgument(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return `${value}`;
  if (typeof value === "boolean") return value ? "true" : "false";
  return fallback;
}

function shortenPath(path: string): string {
  const home = process.env["HOME"] || process.env["USERPROFILE"] || "";
  return home && path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

export function formatTreeToolCall(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case "read": {
      const path = shortenPath(
        formatToolArgument(args["path"], formatToolArgument(args["file_path"])),
      );
      const offset = typeof args["offset"] === "number" ? args["offset"] : undefined;
      const limit = typeof args["limit"] === "number" ? args["limit"] : undefined;
      let display = path;
      if (offset !== undefined || limit !== undefined) {
        const start = offset ?? 1;
        const end = limit === undefined ? "" : start + limit - 1;
        display += `:${start}${end ? `-${end}` : ""}`;
      }
      return `[read: ${display}]`;
    }
    case "write":
    case "edit": {
      const path = shortenPath(
        formatToolArgument(args["path"], formatToolArgument(args["file_path"])),
      );
      return `[${name}: ${path}]`;
    }
    case "bash": {
      const rawCommand = formatToolArgument(args["command"]);
      const command = rawCommand
        .replace(/[\n\t]/g, " ")
        .trim()
        .slice(0, 50);
      return `[bash: ${command}${rawCommand.length > 50 ? "..." : ""}]`;
    }
    case "grep":
    case "find": {
      const pattern = formatToolArgument(args["pattern"]);
      const path = shortenPath(formatToolArgument(args["path"], "."));
      return `[${name}: ${name === "grep" ? `/${pattern}/` : pattern} in ${path}]`;
    }
    case "ls":
      return `[ls: ${shortenPath(formatToolArgument(args["path"], "."))}]`;
    default: {
      const serialized = JSON.stringify(args);
      const truncated = serialized.slice(0, 40);
      return `[${name}: ${truncated}${serialized.length > 40 ? "..." : ""}]`;
    }
  }
}
