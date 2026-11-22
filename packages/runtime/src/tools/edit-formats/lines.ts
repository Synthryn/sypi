/** Text split into lines for line-addressed edits, remembering what it takes to join it back. */
export interface LineText {
  readonly lines: string[];
  readonly crlf: boolean;
  readonly finalNewline: boolean;
}

export type EditOutcome =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string };

export const refuse = (reason: string): EditOutcome => ({ ok: false, reason });

export function splitLines(text: string): LineText {
  const crlf = text.includes("\r\n");
  const normal = crlf ? text.replaceAll("\r\n", "\n") : text;
  const lines = normal.split("\n");
  const finalNewline = lines.length > 1 && lines[lines.length - 1] === "";
  if (finalNewline) lines.pop();
  // An empty file has no lines at all, not one empty line.
  if (normal === "") lines.length = 0;
  return { lines, crlf, finalNewline };
}

export function joinLines(source: LineText, lines: readonly string[]): string {
  const body = lines.join("\n") + (source.finalNewline && lines.length > 0 ? "\n" : "");
  return source.crlf ? body.replaceAll("\n", "\r\n") : body;
}

/** Payload text with the line endings the model happened to use made uniform. */
export const payloadLines = (payload: string): string[] =>
  payload.replaceAll("\r\n", "\n").split("\n");
