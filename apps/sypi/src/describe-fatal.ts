import { writeStderr } from "./terminal-text.ts";

/** The message plus its `cause` chain, so a fatal SyTUI failure that wraps a native error stays diagnosable. */
function describeFatal(error: unknown): string {
  const parts: string[] = [];
  for (
    let e: unknown = error;
    e !== undefined && parts.length < 5;
    e = e instanceof Error ? e.cause : undefined
  ) {
    const message = e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e);
    const code = e instanceof Error && "code" in e ? e.code : undefined;
    parts.push(
      typeof code === "string" && !message.includes(code) ? `${message} [${code}]` : message,
    );
  }
  return parts.join(" (cause: ") + ")".repeat(parts.length - 1);
}

export function exitFatal(error: unknown): never {
  writeStderr(`sypi: ${describeFatal(error)}\n`);
  process.exit(1);
}
