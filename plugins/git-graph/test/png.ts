import { inflateSync } from "node:zlib";

/** Width, height and a pixel reader for an 8-bit RGBA PNG whose rows use filter 0 (what this plugin writes). */
export function decode(bytes: Uint8Array) {
  const data = Buffer.from(bytes);
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  const parts: Buffer[] = [];
  for (let at = 8; at < data.length; at += 12 + data.readUInt32BE(at))
    if (data.toString("latin1", at + 4, at + 8) === "IDAT")
      parts.push(data.subarray(at + 8, at + 8 + data.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(parts));
  return {
    width,
    height,
    pixel: (x: number, y: number) => {
      const i = y * (width * 4 + 1) + 1 + x * 4;
      return [...raw.subarray(i, i + 4)];
    },
  };
}
