import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const quote = (value: string) => value.replace(/["\r\n]/gu, "_");

export interface Upload {
  readonly name: string;
  readonly filename: string;
  readonly type: string;
  readonly bytes: Uint8Array;
}

/** A multipart/form-data body written to a new file; the host sends it from disk. */
export function writeMultipart(
  path: string,
  fields: Readonly<Record<string, string>>,
  file: Upload,
): { readonly contentType: string } {
  const boundary = `sypi-${randomBytes(12).toString("hex")}`;
  const parts: Buffer[] = Object.entries(fields).map(([name, value]) =>
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${quote(name)}"\r\n\r\n${value}\r\n`,
    ),
  );
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${quote(file.name)}"; filename="${quote(file.filename)}"\r\nContent-Type: ${file.type}\r\n\r\n`,
    ),
    Buffer.from(file.bytes),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  writeFileSync(path, Buffer.concat(parts), { flag: "wx", mode: 0o600 });
  return { contentType: `multipart/form-data; boundary=${boundary}` };
}
