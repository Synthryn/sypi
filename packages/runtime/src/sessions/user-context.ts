/**
 * Context a user attaches to a prompt (file mentions, earlier `!` shell output) rides in the
 * submitted text after a marker, so the model sees it and the journal keeps it. The transcript
 * shows only what the user typed: `displayText` cuts at the marker.
 */
const OPEN = "\n\n<attached-context>\n";
const CLOSE = "\n</attached-context>";

/** Keeps attached bytes from closing the block they sit in. */
const escape = (text: string): string => text.replaceAll("</", "<\\/");

export const quote = (value: string): string => value.replaceAll('"', "&quot;");

export function fileBlock(input: {
  readonly path: string;
  readonly from?: number;
  readonly to?: number;
  readonly truncated: boolean;
  readonly content: string;
}): string {
  const lines = input.from === undefined ? "" : ` lines="${input.from}-${input.to ?? input.from}"`;
  const cut = input.truncated ? ' truncated="true"' : "";
  return `<attachment path="${quote(input.path)}"${lines}${cut}>\n${escape(input.content)}\n</attachment>`;
}

/** A HAR capture is attached as a queryable source: only its size is shown, the `har` tool reads it. */
export function harBlock(input: { readonly path: string; readonly entries: number }): string {
  return `<attachment path="${quote(input.path)}" kind="har" entries="${input.entries}">\nHAR capture with ${input.entries} entries. Query it with the har tool (source "${escape(input.path)}"); it is not included as text.\n</attachment>`;
}

export function shellBlock(input: {
  readonly command: string;
  readonly exitCode: number | null;
  readonly output: string;
}): string {
  const exit = input.exitCode === null ? "" : ` exit="${input.exitCode}"`;
  return `<user-shell command="${quote(input.command)}"${exit}>\n${escape(input.output)}\n</user-shell>`;
}

/** `text` followed by the attached blocks; `text` itself when there are none. */
export function withContext(text: string, blocks: readonly string[]): string {
  return blocks.length === 0 ? text : `${text}${OPEN}${blocks.join("\n")}${CLOSE}`;
}

/** What the user typed: everything before the attached-context block. */
export function displayText(stored: string): string {
  const at = stored.indexOf(OPEN);
  return at < 0 ? stored : stored.slice(0, at);
}

/** The attached-context block of a stored message, without its markers; empty when it has none. */
export function attachedContext(stored: string): string {
  const at = stored.indexOf(OPEN);
  if (at < 0) return "";
  const body = stored.slice(at + OPEN.length);
  return body.endsWith(CLOSE) ? body.slice(0, -CLOSE.length) : body;
}

const IMAGE_NAME = /<attachment-image name="([^"\n]*)" mime="image\/[a-z]+">/gu;

/** What the transcript shows of a stored message: what the user typed, then one line per attached image. */
export function shownText(stored: string): string {
  const typed = displayText(stored);
  const names = [...attachedContext(stored).matchAll(IMAGE_NAME)].map(
    ([, name]) => `▣ ${(name ?? "").replaceAll("&quot;", '"')}`,
  );
  return names.length === 0 ? typed : `${typed}\n\n${names.join("\n")}`;
}
