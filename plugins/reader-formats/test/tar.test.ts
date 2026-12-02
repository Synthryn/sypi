import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { scanTar, type TarEntry } from "../src/tar.ts";
import { tarHeader } from "./fixtures.ts";

const pad = (body: Buffer): Buffer =>
  Buffer.concat([body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
const file = (name: string, text: string): Buffer[] => [
  tarHeader(name, Buffer.byteLength(text)),
  pad(Buffer.from(text)),
];
const end = Buffer.alloc(1024);
/** One pax record, whose leading length counts its own digits. */
const record = (key: string, value: string): string => {
  const body = ` ${key}=${value}\n`;
  let length = body.length + 1;
  while (`${length}${body}`.length !== length) length = `${length}${body}`.length;
  return `${length}${body}`;
};
const names = async (source: Readable): Promise<TarEntry[]> => {
  const found: TarEntry[] = [];
  await scanTar(source, {
    want: () => 0,
    entry(entry) {
      found.push(entry);
      return false;
    },
  });
  return found;
};

/** An entry claiming a gigabyte, delivered forever: only the deadline or the signal can end it. */
const endless = (): Readable =>
  Readable.from(
    (async function* () {
      yield tarHeader("big", 1024 ** 3);
      for (;;) {
        yield Buffer.alloc(65536);
        await sleep(2);
      }
    })(),
  );

describe("hostile tar headers", () => {
  it("refuses a pax or long-name body over 1 MiB without reading it into memory", async () => {
    for (const type of ["x", "L"]) {
      const source = Readable.from([tarHeader("meta", 2 * 1024 * 1024, type)]);
      await expect(names(source), type).rejects.toThrow("over 1 MiB");
    }
  });

  it("still honours a pax path and a long name under the cap", async () => {
    const pax = Buffer.from(record("path", "x".repeat(300)));
    const long = Buffer.from(`${"y".repeat(150)}\0`);
    const found = await names(
      Readable.from([
        tarHeader("pax", pax.length, "x"),
        pad(pax),
        ...file("short", "a"),
        tarHeader("././@LongLink", long.length, "L"),
        pad(long),
        ...file("short2", "b"),
        end,
      ]),
    );
    expect(found.map((entry) => entry.path)).toEqual(["x".repeat(300), "y".repeat(150)]);
  });

  it("refuses an entry size that is not a safe integer or is negative", async () => {
    const huge = Buffer.from(record("size", "99999999999999999999"));
    const source = Readable.from([
      tarHeader("pax", huge.length, "x"),
      pad(huge),
      ...file("f", "a"),
    ]);
    await expect(names(source)).rejects.toThrow("bad entry size");
    const negative = Buffer.from(record("size", "-5"));
    await expect(
      names(
        Readable.from([tarHeader("pax", negative.length, "x"), pad(negative), ...file("f", "a")]),
      ),
    ).rejects.toThrow("bad entry size");
  });

  it("reads the same entries however the bytes are cut into chunks", async () => {
    const tar = Buffer.concat([...file("one.txt", "1".repeat(700)), ...file("two.txt", "2"), end]);
    const whole = await names(Readable.from([tar]));
    const crumbs = Array.from({ length: Math.ceil(tar.length / 7) }, (_, i) =>
      tar.subarray(i * 7, i * 7 + 7),
    );
    expect(await names(Readable.from(crumbs))).toEqual(whole);
    expect(whole.map((entry) => [entry.path, entry.size])).toEqual([
      ["one.txt", 700],
      ["two.txt", 1],
    ]);
  });

  it("stops an endless entry at its deadline", async () => {
    await expect(
      scanTar(endless(), { want: () => 0, entry: () => false }, { deadlineMs: 150 }),
    ).rejects.toThrow("stopped");
  });

  it("stops when the caller aborts", async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 100);
    await expect(
      scanTar(endless(), { want: () => 0, entry: () => false }, { signal: abort.signal }),
    ).rejects.toThrow("stopped");
  });
});
