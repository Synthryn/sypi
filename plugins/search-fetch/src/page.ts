export interface Page {
  readonly text: string;
  readonly offset: number;
  readonly totalBytes: number;
  /** Where the next page starts; absent on the last page. */
  readonly nextOffset?: number;
}

const continuation = (byte: number | undefined): boolean =>
  byte !== undefined && (byte & 0xc0) === 0x80;

/** One page of `text` by UTF-8 byte offset: never splits a character, and ends at a line break when one is near. */
export function pageOf(text: string, offset: number, maxBytes: number): Page {
  const bytes = Buffer.from(text);
  const totalBytes = bytes.length;
  if (offset > totalBytes)
    throw new Error(`offset ${offset} is past the end (${totalBytes} bytes)`);
  let start = offset;
  while (continuation(bytes[start])) start += 1;
  let end = Math.min(totalBytes, start + maxBytes);
  if (end < totalBytes) {
    while (continuation(bytes[end])) end -= 1;
    const lineBreak = bytes.lastIndexOf(0x0a, end - 1);
    if (lineBreak > start + maxBytes * 0.75) end = lineBreak + 1;
  }
  return {
    text: bytes.subarray(start, end).toString("utf8"),
    offset: start,
    totalBytes,
    ...(end < totalBytes ? { nextOffset: end } : {}),
  };
}
