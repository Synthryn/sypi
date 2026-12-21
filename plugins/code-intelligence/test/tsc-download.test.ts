import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, expect, it } from "vitest";
import { currentTscPlatform, setTypescriptFolder, tscExecutable } from "../src/tsc-binary.ts";
import { downloadTypescript } from "../src/tsc-download.ts";
import { TSC_PINS, type TscPin } from "../src/tsc-pins.ts";

const servers: Server[] = [];
const folders: string[] = [];
afterEach(() => {
  setTypescriptFolder(undefined);
  for (const server of servers.splice(0)) server.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const folder = () => {
  const path = mkdtempSync(join(tmpdir(), "tsc-download-"));
  folders.push(path);
  return path;
};

/** One ustar entry; `type` "2" is a symbolic link, "1" a hard link. */
function entry(name: string, body = "", type = "0", link = ""): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100);
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${Buffer.byteLength(body).toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  header.write("        ", 148);
  header.write(type, 156);
  header.write(link, 157, 100);
  header.write("ustar\x0000", 257);
  const sum = [...header].reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const data = Buffer.from(body);
  return Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
const tarball = (...entries: Buffer[]) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

const GOOD = tarball(
  entry("package/package.json", "{}"),
  entry("package/lib/", "", "5"),
  entry("package/lib/tsc", "#!/bin/sh\necho Version 7.1.2\n"),
  entry("package/lib/lib.d.ts", "declare const x: number;\n"),
  entry("package/lib/nested/lib.es5.d.ts", "interface A {}\n"),
);

async function serve(body: Buffer, send = body): Promise<string> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-length": send.length });
    response.end(send);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/typescript.tgz`;
}

const pin = (url: string, archive: Buffer, over: Partial<TscPin> = {}): TscPin => ({
  platform: "linux-x64",
  version: "7.1.2",
  url,
  sha256: sha(archive),
  bytes: archive.length,
  ...over,
});

/** Nothing but the extracted compiler may be left in the folder. */
const leftovers = (path: string) =>
  readdirSync(path).filter((name) => name !== "lib" && name !== "version");

it("unpacks only the compiler files and makes the downloaded copy the one used", async () => {
  const target = folder();
  const progress: number[] = [];
  const path = await downloadTypescript(pin(await serve(GOOD), GOOD), target, ({ done }) =>
    progress.push(done),
  );
  expect(path).toBe(join(target, "lib", "tsc"));
  expect(statSync(path).mode & 0o111).not.toBe(0);
  expect(readFileSync(join(target, "lib", "nested", "lib.es5.d.ts"), "utf8")).toBe(
    "interface A {}\n",
  );
  expect(readFileSync(join(target, "version"), "utf8")).toBe("7.1.2");
  expect(existsSync(join(target, "package.json"))).toBe(false);
  expect(leftovers(target)).toEqual([]);
  expect(progress.at(-1)).toBe(GOOD.length);
  setTypescriptFolder(target);
  expect(tscExecutable()).toBe(currentTscPlatform() ? path : undefined);
});

it("refuses to download over a compiler that is already there", async () => {
  const target = folder();
  const good = pin(await serve(GOOD), GOOD);
  await downloadTypescript(good, target, () => undefined);
  await expect(downloadTypescript(good, target, () => undefined)).rejects.toThrow("already");
});

it("discards a download that does not match its checksum, leaving nothing behind", async () => {
  const target = folder();
  const url = await serve(GOOD);
  await expect(
    downloadTypescript(pin(url, GOOD, { sha256: "0".repeat(64) }), target, () => undefined),
  ).rejects.toThrow("does not match its checksum");
  expect(readdirSync(target)).toEqual([]);
});

it("discards a download larger than pinned and one that ends early", async () => {
  const target = folder();
  const large = Buffer.concat([GOOD, Buffer.alloc(4096, 1)]);
  await expect(
    downloadTypescript(pin(await serve(large), GOOD), target, () => undefined),
  ).rejects.toThrow("larger");
  expect(readdirSync(target)).toEqual([]);
  const truncated = GOOD.subarray(0, GOOD.length - 10);
  await expect(
    downloadTypescript(pin(await serve(GOOD, truncated), GOOD), target, () => undefined),
  ).rejects.toThrow("ended early");
  expect(readdirSync(target)).toEqual([]);
});

it("reports a server error in plain words and keeps nothing", async () => {
  const target = folder();
  const server = createServer((_request, response) => response.writeHead(404).end());
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.tgz`;
  await expect(downloadTypescript(pin(url, GOOD), target, () => undefined)).rejects.toThrow(
    "The server answered 404.",
  );
  expect(readdirSync(target)).toEqual([]);
});

const UNSAFE: readonly [string, Buffer[]][] = [
  ["a path that climbs out", [entry("package/lib/../../evil", "x")]],
  ["an absolute path", [entry("/tmp/tsc-download-evil", "x")]],
  ["a backslash path", [entry("package/lib/..\\evil", "x")]],
  [
    "a symbolic link",
    [entry("package/lib/tsc", "x"), entry("package/lib/link", "", "2", "/etc/passwd")],
  ],
  ["a hard link", [entry("package/lib/link", "", "1", "package/lib/tsc")]],
  ["a device", [entry("package/lib/dev", "", "3")]],
  ["a repeated file", [entry("package/lib/tsc", "a"), entry("package/lib/tsc", "b")]],
];

it.each(UNSAFE)("refuses an archive with %s and leaves nothing behind", async (_what, entries) => {
  const target = folder();
  const archive = tarball(...entries);
  await expect(
    downloadTypescript(pin(await serve(archive), archive), target, () => undefined),
  ).rejects.toThrow("archive");
  expect(readdirSync(target)).toEqual([]);
  expect(existsSync("/tmp/tsc-download-evil")).toBe(false);
});

it("refuses an archive without a compiler and one that unpacks to too much", async () => {
  const target = folder();
  const none = tarball(entry("package/package.json", "{}"));
  await expect(
    downloadTypescript(pin(await serve(none), none), target, () => undefined),
  ).rejects.toThrow("no compiler");
  const bomb = tarball(entry("package/lib/tsc", "x".repeat(70 * 1024 * 1024)));
  await expect(
    downloadTypescript(pin(await serve(bomb), bomb), target, () => undefined),
  ).rejects.toThrow("oversized");
  expect(readdirSync(target)).toEqual([]);
});

it("pins all four platforms to the registry tarball with a 64-hex checksum and a size", () => {
  const pins = Object.entries(TSC_PINS);
  expect(pins).toHaveLength(4);
  for (const [platform, one] of pins) {
    expect(one.url).toBe(
      `https://registry.npmjs.org/@typescript/typescript-${platform}/-/typescript-${platform}-7.1.2.tgz`,
    );
    expect(one.sha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(one.bytes).toBeGreaterThan(1e6);
  }
});

it("installs the compiler into the download folder and finds it there", async () => {
  const target = folder();
  setTypescriptFolder(target);
  await downloadTypescript(pin(await serve(GOOD), GOOD), target, () => undefined);
  expect(tscExecutable()).toBe(join(target, "lib", "tsc"));
});
