export interface ConsoleEntry {
  level: string;
  text: string;
}
const ENTRY_CHARS = 500;

/** The newest console messages and page errors of one tab; the oldest are dropped past `limit`. */
export class ConsoleLog {
  private entries: ConsoleEntry[] = [];
  dropped = 0;
  constructor(private readonly limit: () => number) {}
  add(level: string, text: string): void {
    this.entries.push({ level, text: text.slice(0, ENTRY_CHARS) });
    const over = this.entries.length - this.limit();
    if (over > 0) {
      this.entries.splice(0, over);
      this.dropped += over;
    }
  }
  /** What was recorded since the last clear; `clear` forgets it afterwards. */
  read(clear: boolean): { entries: ConsoleEntry[]; dropped: number } {
    const result = { entries: [...this.entries], dropped: this.dropped };
    if (clear) this.clear();
    return result;
  }
  clear(): void {
    this.entries = [];
    this.dropped = 0;
  }
}

type Params = Record<string, unknown>;
const object = (value: unknown): Params =>
  typeof value === "object" && value !== null ? (value as Params) : {};

/** `Runtime.consoleAPICalled` arguments as one line: primitives by value, objects by description. */
export function consoleText(args: unknown): string {
  return (Array.isArray(args) ? args : [])
    .map((arg) => {
      const item = object(arg);
      const value = item["value"] ?? item["description"] ?? item["type"];
      return typeof value === "string" ? value : JSON.stringify(value);
    })
    .join(" ");
}

/** `Runtime.exceptionThrown` details as one line: the error's own description, else the engine's text. */
export function exceptionText(details: unknown): string {
  const failure = object(details);
  const description = object(failure["exception"])["description"];
  const where =
    typeof failure["url"] === "string"
      ? ` (${failure["url"]}:${String(failure["lineNumber"])})`
      : "";
  const text =
    typeof description === "string"
      ? description
      : typeof failure["text"] === "string"
        ? failure["text"]
        : "error";
  return `${text.split("\n")[0]}${where}`;
}
